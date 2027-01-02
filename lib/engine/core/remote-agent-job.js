// Remote detached headless agent job protocol (RFC #737).
//
// Parallels `lib/engine/core/ssh-job.js`: reuses Studio's `core.py`, `jobs.py`,
// and `monitor.py` so headless Coding Agents (`dsh-headless`, `pi`, etc.) run
// in a detached POSIX supervisor that survives SSH disconnects and local host
// shutdown, while keeping inherited provider secrets out of argv/meta/receipts.
//
// All remote-agent jobs for a workspace share `state_for("remote-agents")` so
// they remain discoverable via `remoteAgentListScript()` even after a local
// reboot loses any in-memory jobId.

import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import {
  getRemoteAgentDriver,
  parseRemoteAgentOutput,
  classifyRemoteAgentOutcome,
} from './remote-agent-driver.js'
import {
  resolveRemoteProvider,
  buildDriverProviderMaterial,
  sanitizeProviderForReceipt,
} from './remote-agent-provider.js'
import { scanSecretsRedacted } from './secret-scan.js'

const source = (name) => readFileSync(new URL('../../studio/' + name + '.py', import.meta.url), 'utf8')
export const DEFAULT_TIMEOUT = 3600
export const MAX_TIMEOUT = 86400
export const DEFAULT_IDLE_TIMEOUT = 600
const REMOTE_AGENT_SCOPE = 'remote-agents'

export const STEER_QUEUE_PROTOCOL_NOTE =
  '\n\n[Unattended Supervision Protocol]\n' +
  'If the environment variable DSH_REMOTE_CONTROL_QUEUE points to a readable file, ' +
  'check it before each tool call for appended JSONL steer/queue messages ' +
  '({"ts":...,"kind":"steer"|"queue","message":"..."}). Apply any new instructions ' +
  'and truncate/remove consumed lines so they are not re-applied.'

/**
 * Build an evolving TASK.md checklist + checkpoint commit anchor protocol note
 * when acceptance criteria are supplied (M1.2).
 */
export function buildChecklistProtocolNote({ jobId = '', acceptance = [] } = {}) {
  const items = Array.isArray(acceptance) ? acceptance.map(a => String(a || '').trim()).filter(Boolean) : []
  if (items.length === 0) return ''
  const lines = items.map(item => `- [ ] ${item}`).join('\n')
  const anchor = jobId ? `[agent-job:${jobId} checkpoint:<n>]` : '[agent-job:<id> checkpoint:<n>]'
  return '\n\n[Evolving TASK.md & Checkpoint Protocol]\n' +
    'Maintain a concise TASK.md checklist in the task workspace tracking these acceptance criteria:\n' +
    `${lines}\n` +
    `As each item completes, check it off (- [x]) and include the event anchor "${anchor}" in checkpoint commit messages.`
}

/**
 * Parse a Markdown TASK.md checklist into structured progress counts.
 */
export function parseTaskChecklist(markdown) {
  const items = []
  for (const rawLine of String(markdown || '').split(/\r?\n/)) {
    const m = /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(rawLine)
    if (!m) continue
    items.push({ done: m[1].toLowerCase() === 'x', text: m[2] })
  }
  const completed = items.filter(i => i.done).length
  return { total: items.length, completed, pending: items.length - completed, items }
}

function newJobId() {
  return randomBytes(16).toString('hex')
}

function validateTimeout(value, fallback = DEFAULT_TIMEOUT) {
  const n = Number(value == null ? fallback : value)
  if (!Number.isInteger(n) || n < 10 || n > MAX_TIMEOUT) {
    throw new Error(`timeout must be an integer between 10 and ${MAX_TIMEOUT} seconds`)
  }
  return n
}

function validateIdleTimeout(value) {
  if (value == null) return DEFAULT_IDLE_TIMEOUT
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > MAX_TIMEOUT) {
    throw new Error(`idleTimeout must be an integer between 0 and ${MAX_TIMEOUT} seconds`)
  }
  return n
}

/**
 * Build a read-only pre-flight readiness probe script for a remote POSIX host.
 * Checks binary existence, version, and credential readiness:
 *   - `pi`: runs `pi auth check --json` (exit 0=ready, 1=not_ready, 2=invalid)
 *   - `dsh-headless`: inspects launch env, `<cwd>/.env`, and `$DSH_HOME/.env`
 */
export function remoteAgentProbeScript(driverId, { cwd = '' } = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const payload = JSON.stringify({
    driver: driver.id,
    binary: driver.binary || driver.id,
    probeArgv: driver.probeArgv || [driver.binary || driver.id, '--version'],
    cwd: cwd ? String(cwd) : '',
  })
  return "python3 -I - <<'PY'\n" + `
import json, os, shutil, subprocess
from pathlib import Path
req = json.loads(${JSON.stringify(payload)})
binary = shutil.which(req["binary"])
out = dict(driver=req["driver"], available=bool(binary), binaryPath=binary or "", version="", authStatus="unknown", authReady=False)
if binary:
    try:
        res = subprocess.run([binary, *req["probeArgv"][1:]], capture_output=True, text=True, timeout=5)
        text = (res.stdout or res.stderr or "").strip().splitlines()
        out["version"] = text[0][:120] if text else ""
    except Exception as exc:
        out["error"] = str(exc)[:200]
    if req["driver"] == "pi":
        try:
            auth = subprocess.run([binary, "auth", "check", "--json"], capture_output=True, text=True, timeout=5)
            if auth.returncode == 0:
                out["authStatus"] = "ready"
                out["authReady"] = True
            elif auth.returncode == 1:
                out["authStatus"] = "not_ready"
            elif auth.returncode == 2:
                out["authStatus"] = "invalid"
        except Exception:
            pass
    elif req["driver"] == "dsh-headless":
        key_vars = ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY")
        has_env_key = any(bool(os.environ.get(k, "").strip()) for k in key_vars)
        dsh_home = Path(os.environ.get("DSH_HOME") or (Path.home() / ".dsh"))
        cwd_path = Path(req["cwd"]) if req.get("cwd") else Path.cwd()
        has_dotenv = (cwd_path / ".env").is_file() or (dsh_home / ".env").is_file()
        if has_env_key or has_dotenv:
            out["authStatus"] = "ready"
            out["authReady"] = True
        else:
            out["authStatus"] = "not_ready"
print(json.dumps(out))
PY
`
}

/**
 * Build a detached launch (or revise/follow-up) script for a remote headless
 * agent under `monitor.py`. Ephemeral provider secrets travel ONLY inside the
 * JSON payload piped to `monitor.py` over stdin (never in argv, task meta, or
 * local receipts).
 */
export function remoteAgentLaunchScript({
  jobId = newJobId(),
  driverId,
  label = '',
  prompt,
  cwd = '',
  timeout = DEFAULT_TIMEOUT,
  idleTimeout = DEFAULT_IDLE_TIMEOUT,
  permissionMode = '',
  addDirs = [],
  sessionId = '',
  sessionDir = '',
  resumeFromJobId = '',
  acceptance = [],
  journalMaxBytes = 0,
  injectSteerProtocol = true,
  providerMode,
  taskProvider = null,
  remoteProfile = null,
  localProvider = null,
  tierPolicy = null,
  allowInherit = false,
} = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const safeTimeout = validateTimeout(timeout)
  const safeIdleTimeout = validateIdleTimeout(idleTimeout)
  const resolved = resolveRemoteProvider({
    mode: providerMode,
    taskProvider,
    remoteProfile,
    localProvider,
    tierPolicy,
    allowInherit,
    supportedProtocols: driver.supportedProtocols,
  })
  const material = buildDriverProviderMaterial(driver.id, resolved)
  const checklistNote = buildChecklistProtocolNote({ jobId, acceptance })
  let effectivePrompt = String(prompt || '')
  if (checklistNote && !effectivePrompt.includes('[Evolving TASK.md & Checkpoint Protocol]')) {
    effectivePrompt += checklistNote
  }
  if (injectSteerProtocol && !effectivePrompt.includes('DSH_REMOTE_CONTROL_QUEUE')) {
    effectivePrompt += STEER_QUEUE_PROTOCOL_NOTE
  }
  const launchSpec = driver.buildLaunchSpec({
    prompt: effectivePrompt,
    permissionMode,
    addDirs,
    sessionId,
    sessionDir,
    providerMaterial: material,
  })
  const providerSummary = sanitizeProviderForReceipt(resolved)
  const safeLabel = String(label || `${driver.id} task`).slice(0, 100)
  const payload = JSON.stringify({
    id: jobId,
    scope: REMOTE_AGENT_SCOPE,
    label: safeLabel,
    timeout: safeTimeout,
    agent: {
      driver: driver.id,
      argv: launchSpec.argv,
      stdin: launchSpec.stdin,
      env: launchSpec.env,
      files: launchSpec.files,
      cwd: cwd ? String(cwd) : '',
      idleTimeout: safeIdleTimeout,
      ...(Number.isInteger(Number(journalMaxBytes)) && Number(journalMaxBytes) > 0 ? { journalMaxBytes: Number(journalMaxBytes) } : {}),
      agentConfigSubdir: launchSpec.agentConfigSubdir || '',
      agentConfigEnvVar: launchSpec.agentConfigEnvVar || '',
      agentSessionDirFlag: launchSpec.agentSessionDirFlag || '',
      sessionDir: sessionDir ? String(sessionDir) : '',
      resumeFromJobId: (!sessionDir && driver.id === 'pi' && resumeFromJobId) ? String(resumeFromJobId) : '',
      providerSummary,
    },
  })
  const script = "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ' + JSON.stringify(source('monitor')) + '\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for(req["scope"])
agent_req = req["agent"]
resume_from = str(agent_req.get("resumeFromJobId") or "").strip()
if resume_from and not agent_req.get("sessionDir") and agent_req.get("agentSessionDirFlag"):
    prev_session = STATE / "jobs" / key(resume_from) / "session"
    prev_session.mkdir(parents=True, exist_ok=True, mode=0o700)
    agent_req["argv"] = list(agent_req["argv"]) + [str(agent_req["agentSessionDirFlag"]), str(prev_session)]
    agent_req["sessionDir"] = str(prev_session)
    agent_req["agentSessionDirFlag"] = ""
meta = jobs(dict(op="launch", jobId=ident, label=req["label"], command="remote-agent",
                 timeout=req["timeout"], headLimit=262144, tailLimit=262144), agent=agent_req)
print(json.dumps(meta))
PY
`
  return { script, jobId, driver: driver.id, providerSummary }
}

/**
 * Build a discovery script that lists all detached remote-agent jobs under the
 * workspace's shared `remote-agents` scope (and sweeps any stale SIGKILL
 * ephemeral credential files on finished tasks).
 */
export function remoteAgentListScript() {
  const payload = JSON.stringify({ scope: REMOTE_AGENT_SCOPE })
  return "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ""\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
STATE = state_for(req["scope"], create=False)
if not STATE.exists() or not (STATE / "jobs").exists():
    print(json.dumps(dict(jobs=[])))
else:
    res = jobs(dict(op="jobs"))
    rows = [item for item in res.get("jobs", []) if item.get("agentDriver")]
    print(json.dumps(dict(jobs=rows)))
PY
`
}

/**
 * Build a status / log-tail / cancel script for an existing detached remote
 * headless agent job.
 */
export function remoteAgentStatusScript({ jobId, tail = true, cancel = false, cwd = '' } = {}) {
  const payload = JSON.stringify({ id: String(jobId || ''), scope: REMOTE_AGENT_SCOPE, tail: !!tail, cancel: !!cancel, cwd: cwd ? String(cwd) : '' })
  return "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ""\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for(req["scope"])
meta = jobs(dict(op="log", id=ident, metadataOnly=True))
if req.get("cancel") and meta.get("status") in ("starting", "running", "stopping"):
    meta = jobs(dict(op="cancel", id=ident, expectedKind="task", expectedContainer=None))
if req.get("tail"):
    meta = jobs(dict(op="log", id=ident, tail=True))
cwd_dir = str(req.get("cwd") or "").strip()
if cwd_dir:
    try:
        task_md = Path(cwd_dir) / "TASK.md"
        if task_md.is_file():
            meta["taskChecklistText"] = task_md.read_text("utf-8", errors="replace")[:32768]
    except Exception:
        pass
print(json.dumps(meta))
PY
`
}

/**
 * Append a non-interrupting steer/queue message to a running remote-agent
 * task's `control-queue.jsonl` so the agent can consume it at its next
 * tool-call boundary.
 */
export function remoteAgentSteerScript({ jobId, message, kind = 'steer' } = {}) {
  const text = String(message || '').trim()
  if (!text) throw new Error('steer message must be non-empty')
  const mode = kind === 'queue' ? 'queue' : 'steer'
  const payload = JSON.stringify({ id: String(jobId || ''), scope: REMOTE_AGENT_SCOPE, kind: mode, message: text })
  return "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ""\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for(req["scope"], create=False)
task = STATE / "jobs" / ident
info = summary(task)
require(info.get("status") in ("starting", "running"), "Cannot steer a task that is not running")
qfile = task / "control-queue.jsonl"
entry = json.dumps(dict(ts=time.time(), kind=req["kind"], message=req["message"])) + "\\n"
fd = os.open(qfile, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
try:
    os.write(fd, entry.encode("utf-8"))
finally:
    os.close(fd)
print(json.dumps(dict(ok=True, id=ident, kind=req["kind"], queued=True)))
PY
`
}

/**
 * Build a focused handoff prompt for `revise(mode="handoff")` referencing the
 * prior immutable task's walkthrough summary, touched files, and blocked items.
 */
export function buildHandoffPrompt({ previousJob = null, previousPlan = null, instruction = '' } = {}) {
  const followUp = String(instruction || '').trim()
  if (!followUp) throw new Error('handoff instruction must be non-empty')
  const prevId = previousJob?.id || previousPlan?.jobId || ''
  const prevSummary = previousJob?.summary || previousJob?.walkthrough?.summary || ''
  const files = previousJob?.filesTouched || previousJob?.walkthrough?.filesTouched || []
  const blocked = previousJob?.blockedActions || previousJob?.walkthrough?.blockedActions || []
  const sections = [
    `Handoff from previous remote task${prevId ? ` (${prevId})` : ''}:`,
  ]
  if (prevSummary) sections.push(`Previous summary:\n${prevSummary}`)
  if (files.length) sections.push(`Previously touched files: ${files.join(', ')}`)
  if (blocked.length) sections.push(`Previously blocked actions: ${blocked.map(b => b.tool || b.reason).join(', ')}`)
  sections.push(`\nNew instruction:\n${followUp}`)
  return sections.join('\n')
}

/**
 * Build a bounded watch-and-fix repair handoff prompt referencing the failed
 * independent `verify` / `measurements` artifacts (M1.4). Explicitly preserves
 * the privileged-CI red line.
 */
export function buildRepairHandoffPrompt({
  plan = null,
  receipt = null,
  verifyArtifact = null,
  measureArtifact = null,
  round = 1,
  repairLimit = 3,
} = {}) {
  const details = [`Bounded watch-and-fix repair round ${round}/${repairLimit}.`]
  if (verifyArtifact && !verifyArtifact.ok) {
    details.push(`Independent verify FAILED (exit=${verifyArtifact.exitCode ?? 'timeout'}): ${verifyArtifact.command}`)
    if (verifyArtifact.output) details.push(`Verify output:\n${String(verifyArtifact.output).slice(-1600)}`)
  }
  if (measureArtifact && !measureArtifact.ok) {
    const failed = (Array.isArray(measureArtifact.results) ? measureArtifact.results : [])
      .filter(r => !r.ok)
      .map(r => `- ${r.name}: value=${r.value ?? 'n/a'} baseline=${r.baseline ?? 'n/a'} drift=${r.driftPct ?? 'n/a'}%`)
    if (failed.length) details.push(`Independent measurements FAILED/DRIFTED:\n${failed.join('\n')}`)
  }
  details.push('Fix the root cause in this workspace so independent verification and measurements pass. Do NOT bypass checks or trigger privileged CI workflows holding secrets.')
  return buildHandoffPrompt({
    previousJob: receipt?.walkthrough || null,
    previousPlan: plan || receipt,
    instruction: details.join('\n\n'),
  })
}

/**
 * Build an independent verification script that executes a reviewed `verify`
 * command in a clean subprocess on the remote host (never trusting the main
 * agent's self-reported test result).
 */
export function remoteAgentVerifyScript({ cwd, command, timeout = 300 } = {}) {
  const cmd = String(command || '').trim()
  const dir = String(cwd || '').trim()
  if (!cmd) throw new Error('verify command must be non-empty')
  if (!dir || !dir.startsWith('/')) throw new Error('verify requires an absolute POSIX cwd')
  const safeTimeout = validateTimeout(timeout, 300)
  const payload = JSON.stringify({ cwd: dir, command: cmd, timeout: safeTimeout })
  return "python3 -I - <<'PY'\n" + `
import json, subprocess, time
req = json.loads(${JSON.stringify(payload)})
t0 = time.time()
try:
    res = subprocess.run(["/bin/sh", "-c", req["command"]], cwd=req["cwd"], capture_output=True, text=True, timeout=req["timeout"])
    out = (res.stdout or "") + (("\\n" + res.stderr) if res.stderr else "")
    print(json.dumps(dict(ok=(res.returncode == 0), exitCode=res.returncode, timedOut=False, durationMs=int((time.time() - t0) * 1000), output=out[-16384:])))
except subprocess.TimeoutExpired as exc:
    out = ((exc.stdout or b"") if isinstance(exc.stdout, (bytes, bytearray)) else str(exc.stdout or "").encode()).decode("utf-8", errors="replace")
    print(json.dumps(dict(ok=False, exitCode=None, timedOut=True, durationMs=int((time.time() - t0) * 1000), output=out[-16384:])))
PY
`
}

/**
 * Parse and secret-redact the output of `remoteAgentVerifyScript()` into a
 * typed `{ type: 'verify', ... }` receipt artifact.
 */
export function parseRemoteAgentVerifyResult(command, rawOutput) {
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const rawOut = String(data.output || '').trim()
  const hits = scanSecretsRedacted(rawOut)
  const output = hits.length > 0
    ? `[redacted: ${hits.map(h => h.rule).join(', ')}]`
    : (rawOut.length > 4000 ? rawOut.slice(-4000) : rawOut)
  return {
    type: 'verify',
    ok: Boolean(data.ok),
    exitCode: data.exitCode ?? null,
    timedOut: Boolean(data.timedOut),
    durationMs: Number(data.durationMs) || 0,
    command: String(command || ''),
    output,
    observedAt: Date.now(),
  }
}

/**
 * Normalize a measurement entry (string command or structured spec) into a
 * uniform measurement descriptor for independent execution and drift tracking.
 */
export function normalizeMeasurementSpec(entry, index = 0) {
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const command = String(entry.command || '').trim()
    if (!command) throw new Error(`measurement[${index}] command must be non-empty`)
    const baseline = entry.baseline !== undefined && entry.baseline !== null && entry.baseline !== '' && Number.isFinite(Number(entry.baseline))
      ? Number(entry.baseline)
      : null
    const tolerancePct = entry.tolerancePct !== undefined && entry.tolerancePct !== null && entry.tolerancePct !== '' && Number.isFinite(Number(entry.tolerancePct))
      ? Math.max(0, Number(entry.tolerancePct))
      : null
    return {
      name: String(entry.name || command).trim().slice(0, 120),
      command,
      baseline,
      unit: entry.unit ? String(entry.unit).trim().slice(0, 32) : '',
      tolerancePct,
    }
  }
  const command = String(entry || '').trim()
  if (!command) throw new Error(`measurement[${index}] command must be non-empty`)
  return { name: command.slice(0, 120), command, baseline: null, unit: '', tolerancePct: null }
}

/**
 * Build an independent measurements runner script that re-executes each
 * measurement command on the remote host (M1.5: Cursor orchestrate pattern).
 */
export function remoteAgentMeasureScript({ cwd, measurements = [], timeout = 300 } = {}) {
  const dir = String(cwd || '').trim()
  if (!dir || !dir.startsWith('/')) throw new Error('measure requires an absolute POSIX cwd')
  if (!Array.isArray(measurements) || measurements.length === 0) {
    throw new Error('measurements must be a non-empty array')
  }
  const specs = measurements.map((m, i) => normalizeMeasurementSpec(m, i))
  const safeTimeout = validateTimeout(timeout, 300)
  const payload = JSON.stringify({ cwd: dir, timeout: safeTimeout, specs: specs.map(s => ({ name: s.name, command: s.command })) })
  return "python3 -I - <<'PY'\n" + `
import json, subprocess, time
req = json.loads(${JSON.stringify(payload)})
results = []
for spec in req["specs"]:
    t0 = time.time()
    try:
        res = subprocess.run(["/bin/sh", "-c", spec["command"]], cwd=req["cwd"], capture_output=True, text=True, timeout=req["timeout"])
        out = (res.stdout or "") + (("\\n" + res.stderr) if res.stderr else "")
        results.append(dict(name=spec["name"], command=spec["command"], ok=(res.returncode == 0), exitCode=res.returncode, timedOut=False, durationMs=int((time.time() - t0) * 1000), output=out[-8192:]))
    except subprocess.TimeoutExpired as exc:
        out = ((exc.stdout or b"") if isinstance(exc.stdout, (bytes, bytearray)) else str(exc.stdout or "").encode()).decode("utf-8", errors="replace")
        results.append(dict(name=spec["name"], command=spec["command"], ok=False, exitCode=None, timedOut=True, durationMs=int((time.time() - t0) * 1000), output=out[-8192:]))
print(json.dumps(dict(results=results)))
PY
`
}

function extractLastNumber(text) {
  const matches = [...String(text || '').matchAll(/-?\d+(?:\.\d+)?/g)]
  if (matches.length === 0) return null
  const val = Number(matches[matches.length - 1][0])
  return Number.isFinite(val) ? val : null
}

/**
 * Parse and secret-redact the output of `remoteAgentMeasureScript()` into a
 * typed `{ type: 'measurements', ok, results, observedAt }` receipt artifact
 * with baseline drift calculation.
 */
export function parseRemoteAgentMeasureResult(measurements, rawOutput) {
  const specs = (Array.isArray(measurements) ? measurements : []).map((m, i) => normalizeMeasurementSpec(m, i))
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const rawResults = Array.isArray(data.results) ? data.results : []
  const results = rawResults.map((row, idx) => {
    const spec = specs[idx] || { name: row.name || '', command: row.command || '', baseline: null, unit: '', tolerancePct: null }
    const rawOut = String(row.output || '').trim()
    const hits = scanSecretsRedacted(rawOut)
    const redacted = hits.length > 0
    const output = redacted
      ? `[redacted: ${hits.map(h => h.rule).join(', ')}]`
      : (rawOut.length > 2000 ? rawOut.slice(-2000) : rawOut)
    const value = redacted ? null : extractLastNumber(rawOut)
    let delta = null
    let driftPct = null
    let withinTolerance = null
    if (value !== null && spec.baseline !== null) {
      delta = Number((value - spec.baseline).toFixed(6))
      driftPct = spec.baseline !== 0
        ? Number((((value - spec.baseline) / Math.abs(spec.baseline)) * 100).toFixed(2))
        : (delta === 0 ? 0 : null)
      if (spec.tolerancePct !== null && driftPct !== null) {
        withinTolerance = Math.abs(driftPct) <= spec.tolerancePct
      }
    }
    const ok = Boolean(row.ok) && (withinTolerance !== false)
    return {
      name: spec.name,
      command: spec.command,
      ok,
      exitCode: row.exitCode ?? null,
      timedOut: Boolean(row.timedOut),
      durationMs: Number(row.durationMs) || 0,
      value,
      baseline: spec.baseline,
      unit: spec.unit,
      delta,
      driftPct,
      withinTolerance,
      output,
    }
  })
  return {
    type: 'measurements',
    ok: results.length > 0 && results.every(r => r.ok),
    results,
    observedAt: Date.now(),
  }
}

/**
 * Build a read-only paginated replay script for a detached remote-agent task's
 * append-only `events.jsonl` journal (M2.4: eliminates head/tail middle-event
 * loss on long runs).
 */
export function remoteAgentJournalScript({ jobId, offset = 0, limit = 200 } = {}) {
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0))
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 200)))
  const payload = JSON.stringify({ id: String(jobId || ''), scope: REMOTE_AGENT_SCOPE, offset: safeOffset, limit: safeLimit })
  return "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ""\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for(req["scope"])
res = jobs(dict(op="journal", id=ident, offset=req["offset"], limit=req["limit"]))
print(json.dumps(res))
PY
`
}

/**
 * Parse and secret-redact a page of append-only journal entries returned by
 * `remoteAgentJournalScript()`. Scans EVERY line before clipping so secrets
 * can never leak through replay/export paths.
 */
export function parseRemoteAgentJournalResult(driverId, rawOutput) {
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const effectiveDriver = driverId || data.agentDriver || 'dsh-headless'
  const driver = getRemoteAgentDriver(effectiveDriver)
  const rawLines = Array.isArray(data.lines) ? data.lines : []
  const entries = rawLines.map((line, idx) => {
    let seq = (Number(data.offset) || 0) + idx + 1
    let ts = null
    let raw = String(line || '')
    try {
      const obj = JSON.parse(raw)
      if (obj && typeof obj === 'object' && typeof obj.raw === 'string') {
        seq = Number(obj.seq) || seq
        ts = obj.ts ?? null
        raw = obj.raw
      }
    } catch { /* plain line fallback */ }
    const hits = scanSecretsRedacted(raw)
    if (hits.length > 0) {
      return {
        seq,
        ts,
        redacted: true,
        event: null,
        raw: `[redacted: ${hits.map(h => h.rule).join(', ')}]`,
      }
    }
    const event = driver.parseEvent(raw)
    return {
      seq,
      ts,
      redacted: false,
      event,
      raw: raw.length > 1000 ? raw.slice(0, 1000) + '…' : raw,
    }
  })
  return {
    id: String(data.id || ''),
    driver: effectiveDriver,
    status: String(data.status || 'unknown'),
    offset: Number(data.offset) || 0,
    totalLines: Number(data.totalLines) || 0,
    nextOffset: Number(data.nextOffset) || 0,
    hasMore: Boolean(data.hasMore),
    entries,
  }
}

/**
 * Parse the JSON output from `remoteAgentListScript()`.
 */
export function parseRemoteAgentListResult(rawOutput) {
  const text = String(rawOutput || '').trim()
  if (!text) return []
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const rows = Array.isArray(data.jobs) ? data.jobs : []
  return rows.map((row) => ({
    id: String(row.id || ''),
    label: String(row.label || ''),
    driver: String(row.agentDriver || ''),
    provider: row.agentProvider || { source: 'remote-own' },
    status: row.launchFailed ? 'launch-failed' : String(row.status || 'unknown'),
    outcome: classifyRemoteAgentOutcome({ status: row.status, exitCode: row.exitCode ?? null, launchFailed: Boolean(row.launchFailed) }),
    exitCode: row.exitCode ?? null,
    created: row.created ?? null,
    heartbeat: row.heartbeat ?? null,
    timeoutReason: row.timeoutReason || '',
    sessionDir: String(row.agentSessionDir || ''),
  }))
}

/**
 * Parse the JSON output from `remoteAgentLaunchScript` or `remoteAgentStatusScript`,
 * normalize any captured stdout JSONL events via the driver, classify the
 * four-state unattended outcome, and assemble a structured walkthrough receipt.
 */
export function parseRemoteAgentJobResult(driverId, rawOutput) {
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const effectiveDriver = driverId || data.agentDriver || 'dsh-headless'
  const decodedChunk = data.chunk ? Buffer.from(String(data.chunk), 'base64').toString('utf8') : ''
  const parsed = decodedChunk ? parseRemoteAgentOutput(effectiveDriver, decodedChunk) : {
    driver: effectiveDriver,
    events: [],
    toolCalls: 0,
    filesTouched: [],
    blockedCount: 0,
    blockedActions: [],
    settled: false,
    hasTerminalSignal: false,
    finalReasonKind: '',
    usage: null,
    summary: '',
    error: '',
  }
  const rawStatus = data.launchFailed ? 'launch-failed' : String(data.status || 'unknown')
  const exitCode = data.exitCode ?? null
  const outcome = classifyRemoteAgentOutcome({
    status: rawStatus,
    exitCode,
    launchFailed: Boolean(data.launchFailed),
    parsed,
  })
  const rawChecklist = data.taskChecklistText ? parseTaskChecklist(data.taskChecklistText) : null
  const checklist = rawChecklist && rawChecklist.total > 0 ? rawChecklist : null
  const walkthrough = {
    outcome,
    summary: parsed.summary,
    filesTouched: parsed.filesTouched,
    toolCalls: parsed.toolCalls,
    blockedCount: parsed.blockedCount,
    blockedActions: parsed.blockedActions,
    exitCode,
    timeoutReason: data.timeoutReason || '',
    usage: parsed.usage,
    ...(checklist ? { checklist } : {}),
  }
  return {
    id: data.id || '',
    driver: effectiveDriver,
    provider: data.agentProvider || { source: 'remote-own' },
    sessionDir: String(data.agentSessionDir || ''),
    status: rawStatus,
    outcome,
    exitCode,
    timeoutReason: data.timeoutReason || '',
    truncated: Boolean(data.truncated),
    launchFailed: Boolean(data.launchFailed),
    error: data.error || parsed.error || '',
    summary: parsed.summary,
    toolCalls: parsed.toolCalls,
    filesTouched: parsed.filesTouched,
    blockedCount: parsed.blockedCount,
    blockedActions: parsed.blockedActions,
    usage: parsed.usage,
    ...(checklist ? { checklist } : {}),
    walkthrough,
    events: parsed.events,
  }
}
