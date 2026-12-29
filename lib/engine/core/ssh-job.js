// Use the same remote disk format, monitor and cancellation protocol as Studio.
// The standalone CLI ships just these Python resources, never the DSH host.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { scanSecretsRedacted } from './secret-scan.js'

const source = name => readFileSync(new URL('../../studio/' + name + '.py', import.meta.url), 'utf8')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// This also catches a replaced checkout at the same physical path and a
// switched branch. Advancing the tip of the reviewed branch is permitted.
const identity = `
import os, subprocess, sys, json, hashlib
assert sys.version_info >= (3, 9)
def revision():
    d = os.stat(".")
    def git(*args):
        return subprocess.run(["git", "--no-optional-locks", *args], capture_output=True, timeout=4).stdout.strip()
    branch = root = b""
    try:
        root = git("rev-parse", "--absolute-git-dir")
        if root:
            branch = git("symbolic-ref", "-q", "HEAD") or git("rev-parse", "HEAD")
    except FileNotFoundError:
        pass
    return hashlib.sha256(repr((d.st_dev, d.st_ino, root, branch)).encode()).hexdigest()
`
export const revisionProbe = "python3 -I - <<'PY'\n" + identity + "print(revision(), end='')\nPY\n"

export function jobScript({ planId, digest, revision, artifact }, { command, cancel, tail, download }) {
  const data = JSON.stringify({ id: planId, digest, revision, artifact, command, cancel, tail, download })
  const launch = !!command
  // A lookup never supplies a launch request, even for a missing receipt.
  return "python3 -I - <<'PY'\n" + identity + source('core') + '\n' + source('jobs') + '\n' +
    'MONITOR = ' + JSON.stringify(launch ? source('monitor') : '') + '\n' +
    'req = json.loads(' + JSON.stringify(data) + ')\n' + `
if revision() != req["revision"]:
    print("changed")
    sys.exit()
ident = key(req["id"])
STATE = state_for("recipe-" + ident)
label = req["digest"]
` + (launch ? `
meta = jobs(dict(op="launch", jobId=ident, label=label, command="recipe", timeout=3600,
                 headLimit=1024, tailLimit=32768), recipe=req["command"])
` : `
meta = jobs(dict(op="log", id=ident, metadataOnly=True))
require(meta["label"] == label and meta["id"] == ident, "Task mismatch")
if req.get("cancel") and meta["status"] in ("starting", "running", "stopping"):
    meta = jobs(dict(op="cancel", id=ident, expectedKind="task", expectedContainer=None))
if req.get("tail"):
    meta = jobs(dict(op="log", id=ident, tail=True))
`) + `
require(meta["label"] == label and meta["id"] == ident, "Task mismatch")
result = dict(status=meta["status"], code=meta.get("exitCode"), chunk=meta.get("chunk", ""))
if meta.get("launchFailed"):
    result["status"] = "launch-failed"
elif meta.get("error"):
    result["status"] = "unknown"
if req.get("artifact") and result["status"] in ("succeeded", "failed"):
    # Walk from the pinned checkout with openat, never traversing a symlink.
    try:
        parts = req["artifact"].split("/")
        rel(req["artifact"])
        fd = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
        for part in parts[:-1]:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        f = os.open(parts[-1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=fd)
        with os.fdopen(f, "rb") as stream:
            require(stat.S_ISREG(os.fstat(f).st_mode), "Expected a file")
            data = stream.read(1048577)
            require(len(data) <= 1048576, "Artifact too large")
            result["sha256"] = digest(data)
            if req.get("download"):
                result["bytes"] = base64.b64encode(data).decode()
    except (ValueError, OSError):
        result["unavailable"] = True
print(json.dumps(result))
PY
`
}

const states = { starting: 'RUNNING', running: 'RUNNING', stopping: 'STOPPING',
  cancelled: 'CANCELLED', 'timed-out': 'TIMED_OUT', unknown: 'UNCONFIRMED' }

export function jobResult(response, task, { tail, out, download }) {
  if (response === 'changed\n') return { status: 'TARGET_CHANGED', exitCode: null }
  const data = JSON.parse(response)
  const result = { status: 'UNCONFIRMED', exitCode: null }
  if (['succeeded', 'failed'].includes(data.status) && Number.isInteger(data.code)) {
    result.exitCode = data.code
    result.status = data.code === task.expectExit ? 'VERIFIED' : 'FAILED'
  } else if (Object.hasOwn(states, data.status)) result.status = states[data.status]
  if (tail) {
    const log = Buffer.from(data.chunk || '', 'base64').toString('utf8')
    result.tail = scanSecretsRedacted(log).length ? '[redacted]' : log.slice(-8192).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
  }
  if (data.status === 'launch-failed') return { status: 'FAILED', exitCode: null, launchFailed: true }
  if (task.artifact && ['VERIFIED', 'FAILED'].includes(result.status)) {
    result.artifact = { path: task.artifact, available: false }
    if (typeof data.sha256 === 'string' && /^[0-9a-f]{64}$/.test(data.sha256)) {
      Object.assign(result.artifact, { available: true, sha256: data.sha256 })
      if ((out || download) && typeof data.bytes === 'string') {
        const bytes = Buffer.from(data.bytes, 'base64')
        if (bytes.length <= 1048576 && sha(bytes) === data.sha256) {
          if (download) {
            result.artifact.bytes = bytes.toString('base64')
            return result
          }
          try {
            writeFileSync(out, bytes, { flag: 'wx', mode: 0o600 })
          } catch (error) {
            throw Object.assign(error, { artifactWrite: true, outcome: result })
          }
          result.artifact.saved = true
        }
      }
    }
  }
  return result
}
