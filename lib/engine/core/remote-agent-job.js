// Remote detached headless agent job protocol (RFC #737).
//
// Parallels `lib/engine/core/ssh-job.js`: reuses Studio's `core.py`, `jobs.py`,
// and `monitor.py` so headless Coding Agents (`dsh-headless`, `pi`, etc.) run
// in a detached POSIX supervisor that survives SSH disconnects and local host
// shutdown, while keeping inherited provider secrets out of argv/meta/receipts.

import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { getRemoteAgentDriver, parseRemoteAgentOutput } from './remote-agent-driver.js'
import { resolveRemoteProvider, buildDriverProviderMaterial, sanitizeProviderForReceipt } from './remote-agent-provider.js'

const source = (name) => readFileSync(new URL('../../studio/' + name + '.py', import.meta.url), 'utf8')
const DEFAULT_TIMEOUT = 3600
const MAX_TIMEOUT = 86400

function newJobId() {
  return randomBytes(16).toString('hex')
}

function validateTimeout(value) {
  const n = Number(value == null ? DEFAULT_TIMEOUT : value)
  if (!Number.isInteger(n) || n < 10 || n > MAX_TIMEOUT) {
    throw new Error(`timeout must be an integer between 10 and ${MAX_TIMEOUT} seconds`)
  }
  return n
}

/**
 * Build a read-only probe script to check whether a headless agent CLI is
 * installed on the remote POSIX host and report its version.
 */
export function remoteAgentProbeScript(driverId) {
  const driver = getRemoteAgentDriver(driverId)
  const payload = JSON.stringify({
    driver: driver.id,
    binary: driver.binary || driver.id,
    probeArgv: driver.probeArgv || [driver.binary || driver.id, '--version'],
  })
  return "python3 -I - <<'PY'\n" + `
import json, shutil, subprocess
req = json.loads(${JSON.stringify(payload)})
binary = shutil.which(req["binary"])
out = dict(driver=req["driver"], available=bool(binary), binaryPath=binary or "", version="")
if binary:
    try:
        res = subprocess.run([binary, *req["probeArgv"][1:]], capture_output=True, text=True, timeout=5)
        text = (res.stdout or res.stderr or "").strip().splitlines()
        out["version"] = text[0][:120] if text else ""
    except Exception as exc:
        out["error"] = str(exc)[:200]
print(json.dumps(out))
PY
`
}

/**
 * Build a detached launch script for a remote headless agent under `monitor.py`.
 * Ephemeral provider secrets travel ONLY inside the JSON payload piped to
 * `monitor.py` over stdin (never in argv, `.dsh-remote-meta.json`, or receipts).
 */
export function remoteAgentLaunchScript({
  jobId = newJobId(),
  driverId,
  label = '',
  prompt,
  cwd = '',
  timeout = DEFAULT_TIMEOUT,
  permissionMode = '',
  sessionId = '',
  providerMode,
  taskProvider = null,
  remoteProfile = null,
  localProvider = null,
  allowInherit = false,
} = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const safeTimeout = validateTimeout(timeout)
  const resolved = resolveRemoteProvider({
    mode: providerMode,
    taskProvider,
    remoteProfile,
    localProvider,
    allowInherit,
    supportedProtocols: driver.supportedProtocols,
  })
  const material = buildDriverProviderMaterial(driver.id, resolved)
  const launchSpec = driver.buildLaunchSpec({
    prompt,
    permissionMode,
    sessionId,
    providerMaterial: material,
  })
  const providerSummary = sanitizeProviderForReceipt(resolved)
  const safeLabel = String(label || `${driver.id} task`).slice(0, 100)
  const payload = JSON.stringify({
    id: jobId,
    label: safeLabel,
    timeout: safeTimeout,
    agent: {
      driver: driver.id,
      argv: launchSpec.argv,
      stdin: launchSpec.stdin,
      env: launchSpec.env,
      files: launchSpec.files,
      cwd: cwd ? String(cwd) : '',
      agentConfigSubdir: launchSpec.agentConfigSubdir || '',
      agentConfigEnvVar: launchSpec.agentConfigEnvVar || '',
      providerSummary,
    },
  })
  const script = "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ' + JSON.stringify(source('monitor')) + '\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for("remote-agent-" + ident)
meta = jobs(dict(op="launch", jobId=ident, label=req["label"], command="remote-agent",
                 timeout=req["timeout"], headLimit=262144, tailLimit=262144), agent=req["agent"])
print(json.dumps(meta))
PY
`
  return { script, jobId, driver: driver.id, providerSummary }
}

/**
 * Build a status / log-tail / cancel script for an existing detached remote
 * headless agent job.
 */
export function remoteAgentStatusScript({ jobId, tail = true, cancel = false } = {}) {
  const payload = JSON.stringify({ id: String(jobId || ''), tail: !!tail, cancel: !!cancel })
  return "python3 -I - <<'PY'\n" + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ""\n' +
    'req = json.loads(' + JSON.stringify(payload) + ')\n' + `
ident = key(req["id"])
STATE = state_for("remote-agent-" + ident)
meta = jobs(dict(op="log", id=ident, metadataOnly=True))
if req.get("cancel") and meta.get("status") in ("starting", "running", "stopping"):
    meta = jobs(dict(op="cancel", id=ident, expectedKind="task", expectedContainer=None))
if req.get("tail"):
    meta = jobs(dict(op="log", id=ident, tail=True))
print(json.dumps(meta))
PY
`
}

/**
 * Parse the JSON output from `remoteAgentLaunchScript` or `remoteAgentStatusScript`
 * and normalize any captured stdout JSONL events via the driver.
 */
export function parseRemoteAgentJobResult(driverId, rawOutput) {
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const effectiveDriver = driverId || data.agentDriver || 'dsh-headless'
  const decodedChunk = data.chunk ? Buffer.from(String(data.chunk), 'base64').toString('utf8') : ''
  const parsed = decodedChunk ? parseRemoteAgentOutput(effectiveDriver, decodedChunk) : {
    driver: effectiveDriver, events: [], toolCalls: 0, filesTouched: [], summary: '', error: '',
  }
  return {
    id: data.id || '',
    driver: effectiveDriver,
    provider: data.agentProvider || { source: 'remote-own' },
    status: data.launchFailed ? 'launch-failed' : String(data.status || 'unknown'),
    exitCode: data.exitCode ?? null,
    truncated: Boolean(data.truncated),
    launchFailed: Boolean(data.launchFailed),
    error: data.error || parsed.error || '',
    summary: parsed.summary,
    toolCalls: parsed.toolCalls,
    filesTouched: parsed.filesTouched,
    events: parsed.events,
  }
}
