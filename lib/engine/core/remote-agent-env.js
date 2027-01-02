// Persistent remote development environment preflight & fingerprinting (M2.3).
//
// Aligns with Droid Computers' persistent-dev-machine model:
//   - Dependencies and login state survive across tasks on the remote host.
//   - Declarative `setupSteps` run idempotently (`checkCommand` first; only runs
//     `setupCommand` when the check fails and `checkOnly` is false, then re-checks).
//   - Captures a deterministic environment fingerprint (OS, arch, tool versions,
//     git branch/HEAD) as a typed `env-fingerprint` artifact / first event.
//
// Zero DSH host dependencies. All step outputs pass `scanSecretsRedacted`
// before clipping.

import { createHash } from 'node:crypto'
import { scanSecretsRedacted } from './secret-scan.js'

export const MAX_SETUP_STEPS = 20

export function normalizeSetupSteps(steps) {
  if (!steps) return []
  if (!Array.isArray(steps)) {
    throw new Error('setupSteps must be an array of { name, checkCommand, setupCommand?, timeoutSec? }')
  }
  if (steps.length > MAX_SETUP_STEPS) {
    throw new Error(`setupSteps cannot exceed ${MAX_SETUP_STEPS} entries`)
  }
  return steps.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`setupSteps[${idx}] must be an object`)
    }
    const name = String(raw.name || `step-${idx + 1}`).trim().slice(0, 100)
    const checkCommand = String(raw.checkCommand || '').trim()
    const setupCommand = String(raw.setupCommand || '').trim()
    if (!checkCommand && !setupCommand) {
      throw new Error(`setupSteps[${idx}] ("${name}") requires checkCommand or setupCommand`)
    }
    const timeoutSec = raw.timeoutSec == null ? 120 : Number(raw.timeoutSec)
    if (!Number.isInteger(timeoutSec) || timeoutSec < 5 || timeoutSec > 600) {
      throw new Error(`setupSteps[${idx}] timeoutSec must be an integer between 5 and 600`)
    }
    return { name, checkCommand, setupCommand, timeoutSec }
  })
}

/**
 * Build a remote POSIX script that collects the persistent host's environment
 * fingerprint and evaluates (or executes) declarative `setupSteps`.
 */
export function remoteAgentEnvSetupScript({ cwd, setupSteps = [], checkOnly = false } = {}) {
  const dir = String(cwd || '').trim()
  if (!dir || !dir.startsWith('/')) {
    throw new Error('env_prepare requires an absolute POSIX cwd')
  }
  const steps = normalizeSetupSteps(setupSteps)
  const payload = JSON.stringify({ cwd: dir, checkOnly: Boolean(checkOnly), steps })
  return "python3 -I - <<'PY'\n" + `
import getpass, json, os, platform, shutil, socket, subprocess, time
req = json.loads(${JSON.stringify(payload)})
cwd = req["cwd"]

def probe_cmd(argv, timeout=5):
    try:
        res = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        if res.returncode != 0:
            return ""
        lines = (res.stdout or res.stderr or "").strip().splitlines()
        return lines[0][:120] if lines else ""
    except Exception:
        return ""

fingerprint = dict(
    os=platform.system(),
    release=platform.release(),
    arch=platform.machine(),
    hostname=socket.gethostname(),
    user=getpass.getuser(),
    cwd=cwd,
    node=probe_cmd(["node", "--version"]) if shutil.which("node") else "",
    python3=probe_cmd(["python3", "--version"]) if shutil.which("python3") else "",
    git=probe_cmd(["git", "--version"]) if shutil.which("git") else "",
    gitBranch=probe_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"]) if shutil.which("git") else "",
    gitHead=probe_cmd(["git", "rev-parse", "--short", "HEAD"]) if shutil.which("git") else "",
)

def run_shell(cmd, timeout):
    t0 = time.time()
    try:
        res = subprocess.run(["/bin/sh", "-c", cmd], cwd=cwd, capture_output=True, text=True, timeout=timeout)
        out = (res.stdout or "") + (("\\n" + res.stderr) if res.stderr else "")
        return dict(ok=(res.returncode == 0), exitCode=res.returncode, timedOut=False, durationMs=int((time.time() - t0) * 1000), output=out[-8192:])
    except subprocess.TimeoutExpired as exc:
        out = ((exc.stdout or b"") if isinstance(exc.stdout, (bytes, bytearray)) else str(exc.stdout or "").encode()).decode("utf-8", errors="replace")
        return dict(ok=False, exitCode=None, timedOut=True, durationMs=int((time.time() - t0) * 1000), output=out[-8192:])

step_results = []
for step in req["steps"]:
    chk = step["checkCommand"]
    setup = step["setupCommand"]
    timeout = step["timeoutSec"]
    if chk:
        pre = run_shell(chk, timeout)
        if pre["ok"]:
            step_results.append(dict(name=step["name"], status="already-ready", durationMs=pre["durationMs"], output=pre["output"]))
            continue
        if req["checkOnly"] or not setup:
            step_results.append(dict(name=step["name"], status="needs-setup", exitCode=pre["exitCode"], timedOut=pre["timedOut"], durationMs=pre["durationMs"], output=pre["output"]))
            continue
    elif req["checkOnly"]:
        step_results.append(dict(name=step["name"], status="needs-setup", output="no checkCommand; setup skipped in checkOnly mode"))
        continue
    run = run_shell(setup, timeout)
    if not run["ok"]:
        step_results.append(dict(name=step["name"], status="failed", exitCode=run["exitCode"], timedOut=run["timedOut"], durationMs=run["durationMs"], output=run["output"]))
        continue
    if chk:
        post = run_shell(chk, timeout)
        if not post["ok"]:
            step_results.append(dict(name=step["name"], status="failed", exitCode=post["exitCode"], timedOut=post["timedOut"], durationMs=run["durationMs"] + post["durationMs"], output=post["output"]))
            continue
    step_results.append(dict(name=step["name"], status="prepared", durationMs=run["durationMs"], output=run["output"]))

print(json.dumps(dict(checkOnly=req["checkOnly"], fingerprint=fingerprint, steps=step_results)))
PY
`
}

function redactStepOutput(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const hits = scanSecretsRedacted(text)
  if (hits.length > 0) return `[redacted: ${hits.map(h => h.rule).join(', ')}]`
  return text.length > 2000 ? text.slice(-2000) : text
}

export function buildEnvFingerprintEvent(fingerprint) {
  const fp = fingerprint && typeof fingerprint === 'object' ? { ...fingerprint } : {}
  const hashInput = JSON.stringify([
    fp.os || '',
    fp.arch || '',
    fp.hostname || '',
    fp.cwd || '',
    fp.node || '',
    fp.python3 || '',
    fp.git || '',
    fp.gitBranch || '',
    fp.gitHead || '',
  ])
  const fingerprintSha256 = createHash('sha256').update(hashInput, 'utf8').digest('hex')
  return {
    type: 'env-fingerprint',
    fingerprintSha256,
    fingerprint: { ...fp, fingerprintSha256 },
    observedAt: Date.now(),
  }
}

export function parseRemoteAgentEnvSetupResult(rawOutput) {
  const text = String(rawOutput || '').trim()
  const lines = text.split(/\r?\n/).filter(Boolean)
  const data = JSON.parse(lines[lines.length - 1])
  const envEvent = buildEnvFingerprintEvent(data.fingerprint || {})
  const steps = (Array.isArray(data.steps) ? data.steps : []).map(s => ({
    name: String(s.name || ''),
    status: String(s.status || 'failed'),
    exitCode: s.exitCode ?? null,
    timedOut: Boolean(s.timedOut),
    durationMs: Number(s.durationMs) || 0,
    output: redactStepOutput(s.output),
  }))
  const ok = steps.every(s => s.status !== 'failed')
  const ready = steps.every(s => s.status === 'already-ready' || s.status === 'prepared')
  const artifact = {
    type: 'env-fingerprint',
    ok,
    ready,
    checkOnly: Boolean(data.checkOnly),
    fingerprintSha256: envEvent.fingerprintSha256,
    fingerprint: envEvent.fingerprint,
    steps,
    observedAt: envEvent.observedAt,
  }
  return { ok, ready, checkOnly: Boolean(data.checkOnly), fingerprint: envEvent.fingerprint, steps, artifact }
}
