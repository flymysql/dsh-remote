// A persistent PowerShell worker for Windows remotes (issue #352).
//
// One process owns one runspace: `cd`, environment variables, modules and
// background services started by earlier commands survive into later calls.
// JSON-lines on stdin, Base64-framed markers on stdout. The marker protocol
// keeps command output from being mistaken for a result frame.
import { spawn } from 'node:child_process'

export const POWERSHELL_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Continue'
try { [Console]::InputEncoding = [Text.Encoding]::UTF8 } catch {}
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
    # A command with arguments or a Set-Location prefix is a script, not
    # one executable name. Avoid inheriting a previous native exit code.
    $global:LASTEXITCODE = 0
    $records = & ([ScriptBlock]::Create([string]$job.command)) 2>&1
    $ok = $?
    $code = $LASTEXITCODE
    # A non-terminating cmdlet error can leave the enclosing script successful.
    # Inspect the merged error stream before formatting discards its types.
    foreach ($record in $records) {
      if ($record -is [System.Management.Automation.ErrorRecord] -and
          $record.FullyQualifiedErrorId -notlike 'NativeCommandError*') { $ok = $false; break }
    }
    $stdout = $records | Out-String
    $records = $null
    if ($code -eq $null) { $code = 0 }
    if ($code -eq 0 -and -not $ok) { $code = 1 }
  } catch {
    $stdout = $_.Exception.Message
    $code = 1
  }
  Emit-Result $job.id $code $stdout ''
}
`

const MAX_BUFFER_CHARS = 8 * 1024 * 1024
const DEFAULT_MAX_OUTPUT_CHARS = 2 * 1024 * 1024

const closedResult = (reason) => ({ code: -1, signal: 'CLOSED', stdout: '', stderr: reason })

/** One live worker, with bounded command results and deterministic teardown. */
export class PersistentPowerShellSession {
  constructor({ spawn: spawnImpl = spawn, command = 'ssh', args = [], spawnOptions = undefined }) {
    this.spawn = spawnImpl
    this.command = command
    this.args = args
    this.spawnOptions = spawnOptions
    this.child = null
    this.pending = new Map()
    this.buffer = ''
    this.nextId = 0
  }

  _retire(child, reason, exited = false) {
    if (!child || this.child !== child) return
    this.child = null
    if (!exited) { try { child.kill() } catch { /* already gone */ } }
    // onData can immediately submit a retry on a new worker. Only settle the
    // commands pending at the time this worker stopped.
    for (const [id, entry] of [...this.pending]) this._settle(id, entry, closedResult(reason))
  }

  /** Settle a command exactly once AND disarm its deadline. #373: an aborted,
   *  timed-out or crashed command must never leave a live timer that later
   *  fires into the NEXT command's worker (closing it and its promoted
   *  background jobs) — every settle path funnels through this cleanup. */
  _settle(id, entry, result) {
    if (!this.pending.has(id)) return
    this.pending.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.cleanupAbort) entry.cleanupAbort()
    entry.finish(result)
  }

  _ensureChild() {
    if (this.child) return this.child
    this.buffer = ''
    const child = this.spawnOptions ? this.spawn(this.command, this.args, this.spawnOptions) : this.spawn(this.command, this.args)
    this.child = child
    // Guard child.stdin against async EPIPE (issue #514, same class as #118):
    // a dying remote worker leaves stdin broken, and an unhandled stream error
    // would terminate the whole DSH host process.
    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', (error) => {
        this._retire(child, `PowerShell worker stdin error: ${String(error?.message || error)}`)
      })
    }
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return
      this.buffer += chunk.toString('utf8')
      if (this.buffer.length > MAX_BUFFER_CHARS) {
        this._retire(child, `PowerShell worker output exceeded ${MAX_BUFFER_CHARS} chars`)
        return
      }
      for (;;) {
        const end = this.buffer.indexOf('\n')
        if (end < 0) break
        const line = this.buffer.slice(0, end)
        this.buffer = this.buffer.slice(end + 1)
        this._handleLine(line)
      }
    })
    child.stderr.on('data', () => { /* protocol stays on stdout */ })
    child.on('error', (error) => {
      this._retire(child, String(error?.message || error))
    })
    child.on('close', (code) => {
      // A replaced child's delayed close must never wipe the live worker or
      // fail commands running on it (issue #514).
      this._retire(child, `PowerShell worker exited (code ${code})`, true)
    })
    return child
  }

  _handleLine(line) {
    if (!line.startsWith('__DSH_PWSH_RESULT__')) return
    let result
    try {
      const payload = JSON.parse(Buffer.from(line.slice('__DSH_PWSH_RESULT__'.length), 'base64').toString('utf8'))
      const entry = this.pending.get(payload.id)
      if (!entry) return
      let stdout = String(payload.stdout || '')
      if (stdout.length > DEFAULT_MAX_OUTPUT_CHARS) {
        stdout = stdout.slice(0, DEFAULT_MAX_OUTPUT_CHARS) + `\n…[truncated: ${stdout.length - DEFAULT_MAX_OUTPUT_CHARS} more chars]`
      }
      this._settle(payload.id, entry, { code: Number(payload.code) || 0, stdout, stderr: String(payload.stderr || ''), signal: null })
    } catch (error) {
      // #373 second defect: a marker-prefixed line can also be RAW command
      // output (Write-Host / [Console]::Write bypass Out-String collection).
      // Such a line is not a result frame for ANY pending id — fail only the
      // command that produced it, never the whole session, so a well-formed
      // result frame that follows still resolves the other pending commands.
      const pendingIds = [...this.pending.keys()]
      if (pendingIds.length === 1) {
        const entry = this.pending.get(pendingIds[0])
        this._settle(pendingIds[0], entry, { code: -1, signal: 'CLOSED', stdout: '', stderr: `invalid PowerShell result frame: ${error.message}` })
      }
    }
  }

  async exec(command, { timeoutMs = 20000, signal, onData } = {}) {
    if (signal?.aborted) return { code: -1, signal: 'ABORTED', stdout: '', stderr: '' }
    const child = this._ensureChild()
    const id = ++this.nextId
    return new Promise((resolve) => {
      const entry = {
        finish: (result) => {
          if (onData) {
            try { if (result.stdout) onData('stdout', result.stdout) } catch { /* tap is not the command */ }
            try { if (result.stderr) onData('stderr', result.stderr) } catch { /* tap is not the command */ }
          }
          resolve(result)
        },
        timer: timeoutMs > 0 ? setTimeout(() => {
          this._settle(id, entry, { code: -1, signal: 'TIMEOUT', stdout: '', stderr: '' })
          this._retire(child, 'PowerShell session closed')
        }, timeoutMs) : null,
        cleanupAbort: null,
      }
      this.pending.set(id, entry)
      if (signal) {
        if (signal.aborted) {
          this._settle(id, entry, { code: -1, signal: 'ABORTED', stdout: '', stderr: '' })
          return
        }
        const onAbort = () => {
          if (!this.pending.has(id)) return
          this._settle(id, entry, { code: -1, signal: 'ABORTED', stdout: '', stderr: '' })
          this._retire(child, 'PowerShell session closed')
        }
        entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        child.stdin.write(JSON.stringify({ id, command }) + '\n')
      } catch (error) {
        this._retire(child, `PowerShell worker write failed: ${String(error?.message || error)}`)
      }
    })
  }

  close() {
    this._retire(this.child, 'PowerShell session closed')
  }
}
