// A persistent PowerShell worker for Windows remotes (issue #352).
//
// One process owns one runspace: `cd`, environment variables, modules and
// background services started by earlier commands survive into later calls.
// JSON-lines on stdin, Base64-framed markers on stdout. The marker protocol
// keeps command output from being mistaken for a result frame.
import { spawn } from 'node:child_process'

export const POWERSHELL_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Continue'
function Emit-Result($id, $code, $stdout, $stderr) {
  $json = @{ id = $id; code = $code; stdout = $stdout; stderr = $stderr } | ConvertTo-Json -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  Write-Output ('__DSH_PWSH_RESULT__' + [Convert]::ToBase64String($bytes))
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  try {
    $job = $line | ConvertFrom-Json
    $stdout = & $job.command 2>&1 | Out-String
    $code = $LASTEXITCODE
    if ($code -eq $null) { $code = 0 }
  } catch {
    $stdout = $_.Exception.Message
    $code = 1
  }
  Emit-Result $job.id $code $stdout ''
}
`

const closedResult = (reason) => ({ code: -1, signal: 'CLOSED', stdout: '', stderr: reason })

/** One live worker, with bounded command results and deterministic teardown. */
export class PersistentPowerShellSession {
  constructor({ spawn: spawnImpl = spawn, command = 'ssh', args = [] }) {
    this.spawn = spawnImpl
    this.command = command
    this.args = args
    this.child = null
    this.pending = new Map()
    this.buffer = ''
    this.nextId = 0
  }

  _failPending(reason) {
    for (const entry of this.pending.values()) entry.finish(closedResult(reason))
    this.pending.clear()
  }

  _ensureChild() {
    if (this.child) return this.child
    this.buffer = ''
    const child = this.spawn(this.command, this.args)
    this.child = child
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8')
      for (;;) {
        const end = this.buffer.indexOf('\n')
        if (end < 0) break
        const line = this.buffer.slice(0, end)
        this.buffer = this.buffer.slice(end + 1)
        this._handleLine(line)
      }
    })
    child.stderr.on('data', () => { /* protocol stays on stdout */ })
    child.on('error', (error) => this._failPending(String(error?.message || error)))
    child.on('close', (code) => {
      this.child = null
      this._failPending(`PowerShell worker exited (code ${code})`)
    })
    return child
  }

  _handleLine(line) {
    if (!line.startsWith('__DSH_PWSH_RESULT__')) return
    let payload
    try {
      payload = JSON.parse(Buffer.from(line.slice('__DSH_PWSH_RESULT__'.length), 'base64').toString('utf8'))
    } catch {
      // A command's own output can reach stdout raw and begin with the marker:
      // Write-Host / [Console]::Write bypass the `Out-String` capture, and a log
      // or diff that contains this file prints the literal prefix. That is
      // OUTPUT, not a corrupt frame — failing every pending call over it would
      // lose the command's real result and report a JSON error nobody can act
      // on (issue #373). Ignoring the line keeps the protocol intact.
      return
    }
    // Only a frame that names a command we are waiting for is a result; anything
    // else is stray output that happens to look like a frame.
    const entry = this.pending.get(payload && payload.id)
    if (!entry) return
    this.pending.delete(payload.id)
    entry.finish({ code: Number(payload.code) || 0, stdout: String(payload.stdout || ''), stderr: String(payload.stderr || ''), signal: null })
  }

  async exec(command, { timeoutMs = 20000, signal, onData } = {}) {
    if (signal?.aborted) return { code: -1, signal: 'ABORTED', stdout: '', stderr: '' }
    const child = this._ensureChild()
    const id = ++this.nextId
    return new Promise((resolve) => {
      const entry = {
        finish: (result) => {
          // Every settle path owns the deadline: answered, aborted, timed out or
          // failed. A timer left armed would fire at its original deadline and
          // call close(), killing whatever worker exists THEN — a later command,
          // or a background job promoted out of this one (issue #373).
          if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
          if (onData) {
            try { if (result.stdout) onData('stdout', result.stdout) } catch { /* tap is not the command */ }
            try { if (result.stderr) onData('stderr', result.stderr) } catch { /* tap is not the command */ }
          }
          resolve(result)
        },
        timer: timeoutMs > 0 ? setTimeout(() => {
          entry.finish({ code: -1, signal: 'TIMEOUT', stdout: '', stderr: '' })
          this.close()
        }, timeoutMs) : null,
      }
      this.pending.set(id, entry)
      if (signal) {
        if (signal.aborted) {
          this.pending.delete(id)
          entry.finish({ code: -1, signal: 'ABORTED', stdout: '', stderr: '' })
          return
        }
        signal.addEventListener('abort', () => {
          this.pending.delete(id)
          this.close()
          entry.finish({ code: -1, signal: 'ABORTED', stdout: '', stderr: '' })
        }, { once: true })
      }
      child.stdin.write(JSON.stringify({ id, command }) + '\n')
    })
  }

  close() {
    const child = this.child
    this.child = null
    if (child) { try { child.kill() } catch { /* already gone */ } }
    this._failPending('PowerShell session closed')
  }
}
