// Issue #628: PersistentPowerShellSession sets UTF-8 InputEncoding, propagates
// cmdlet failure ($?), and bounds stdout/buffer size.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { POWERSHELL_WORKER_SCRIPT, PersistentPowerShellSession } from '../lib/powershell-session.js'

test('#628: POWERSHELL_WORKER_SCRIPT configures UTF-8 InputEncoding and checks $? for cmdlet failures', () => {
  assert.ok(POWERSHELL_WORKER_SCRIPT.includes('[Console]::InputEncoding = [Text.Encoding]::UTF8'))
  assert.ok(POWERSHELL_WORKER_SCRIPT.includes('$ok = $?'))
  assert.ok(POWERSHELL_WORKER_SCRIPT.includes('if ($code -eq 0 -and -not $ok) { $code = 1 }'))
})

test('#628: PersistentPowerShellSession retires worker when raw stdout buffer exceeds cap', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill() { this.killed = true },
  })
  const sess = new PersistentPowerShellSession({ spawn: () => child })
  const p = sess.exec('Write-Output big', { timeoutMs: 2000 })
  // Push > 8 MiB without a newline to trigger buffer cap.
  const chunk = Buffer.alloc(1024 * 1024, 'x')
  for (let i = 0; i < 9; i++) child.stdout.write(chunk)
  const res = await p
  assert.equal(res.signal, 'CLOSED')
  assert.match(res.stderr, /exceeded/)
  assert.equal(child.killed, true)
})
