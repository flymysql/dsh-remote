// Protocol and lifecycle tests for the persistent PowerShell worker (#352).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PersistentPowerShellSession } from '../lib/powershell-session.js'

/** A deterministic stand-in for the remote pwsh worker: it keeps runspace state. */
function fakePowerShell() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.state = { cwd: '/root', env: {} }
  child.killed = false
  child.stdin = {
    write(line) {
      const job = JSON.parse(line)
      setImmediate(() => {
        let code = 0, stdout = ''
        const [verb, ...rest] = job.command.split(' ')
        const arg = rest.join(' ')
        if (verb === 'cd') child.state.cwd = arg
        else if (verb === 'setx') child.state.env[arg.split('=')[0]] = arg.split('=').slice(1).join('=')
        else if (verb === 'pwd') stdout = child.state.cwd + '\n'
        else if (verb === 'echo') stdout = (arg.startsWith('$env:') ? child.state.env[arg.slice(5)] : arg) + '\n'
        else if (verb === 'fail') { code = 1; stdout = 'boom\n' }
        else if (verb === 'sleep') return // never answer: exercise the timeout
        const payload = Buffer.from(JSON.stringify({ id: job.id, code, stdout, stderr: '' })).toString('base64')
        child.stdout.emit('data', Buffer.from('__DSH_PWSH_RESULT__' + payload + '\n'))
      })
      return true
    },
  }
  child.kill = () => { child.killed = true; child.emit('close', 0) }
  return child
}

test('one worker preserves cwd and environment across exec calls', async () => {
  const children = []
  const session = new PersistentPowerShellSession({ spawn: (...args) => { const child = fakePowerShell(); children.push(child); return child } })
  await session.exec('cd /work')
  await session.exec('setx FOO=bar')
  const cwd = await session.exec('pwd')
  const foo = await session.exec('echo $env:FOO')
  assert.equal(cwd.stdout, '/work\n')
  assert.equal(foo.stdout, 'bar\n')
  assert.equal(children.length, 1, 'the runspace is reused, not respawned per command')
  session.close()
})

test('a timeout kills the worker and the next command gets a fresh one', async () => {
  const children = []
  const session = new PersistentPowerShellSession({ spawn: () => { const child = fakePowerShell(); children.push(child); return child } })
  const timedOut = await session.exec('sleep 60', { timeoutMs: 15 })
  assert.equal(timedOut.signal, 'TIMEOUT')
  assert.equal(children[0].killed, true)
  const next = await session.exec('echo ok')
  assert.equal(next.stdout, 'ok\n')
  assert.equal(children.length, 2, 'a timed-out runspace is replaced, not reused in a bad state')
  session.close()
})

test('an aborted call never dispatches a command', async () => {
  const child = fakePowerShell()
  const session = new PersistentPowerShellSession({ spawn: () => child })
  const result = await session.exec('echo should-not-run', { signal: AbortSignal.abort() })
  assert.equal(result.signal, 'ABORTED')
  assert.equal(child.state.cwd, '/root')
  session.close()
})

test('result markers in command output cannot create a second result frame', async () => {
  const session = new PersistentPowerShellSession({ spawn: () => fakePowerShell() })
  const result = await session.exec('echo __DSH_PWSH_RESULT__fake')
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '__DSH_PWSH_RESULT__fake\n')
  session.close()
})

test('close kills the worker and settles a pending command as CLOSED', async () => {
  const child = fakePowerShell()
  const session = new PersistentPowerShellSession({ spawn: () => child })
  const pending = session.exec('sleep 60')
  session.close()
  const result = await pending
  assert.equal(result.signal, 'CLOSED')
  assert.equal(child.killed, true)
})

// --- #373: a settled command's deadline must never reach a later command ---

test('an aborted command leaves no deadline that kills the next command (#373)', async () => {
  const children = []
  const session = new PersistentPowerShellSession({ spawn: () => { const child = fakePowerShell(); children.push(child); return child } })
  const ac = new AbortController()
  const first = session.exec('sleep 60', { timeoutMs: 40, signal: ac.signal })
  ac.abort()
  assert.equal((await first).signal, 'ABORTED')
  // The aborted command's 40 ms deadline is disarmed. The next command runs on
  // a fresh worker with NO deadline of its own (a promoted background job) and
  // must still be running long after the old timer would have fired.
  let settled = false
  const next = session.exec('sleep 60', { timeoutMs: 0 }).then((r) => { settled = true; return r })
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(settled, false, 'the old deadline must not settle the next command')
  session.close()
  assert.equal((await next).signal, 'CLOSED')
})

test('a crashed worker leaves no deadline that kills the next command (#373)', async () => {
  const children = []
  const session = new PersistentPowerShellSession({ spawn: () => { const child = fakePowerShell(); children.push(child); return child } })
  const first = session.exec('sleep 60', { timeoutMs: 40 })
  children[0].emit('close', 1) // worker crash → pending settled as CLOSED
  assert.equal((await first).signal, 'CLOSED')
  let settled = false
  const next = session.exec('sleep 60', { timeoutMs: 0 }).then((r) => { settled = true; return r })
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(settled, false, "the crashed command deadline must not settle the next command")
  session.close()
  assert.equal((await next).signal, 'CLOSED')
})

test('a marker-prefixed garbage line fails only its own command, not the session (#373)', async () => {
  const child = fakePowerShell()
  const session = new PersistentPowerShellSession({ spawn: () => child })
  // Write-Host-style raw stdout bypasses Out-String framing and can begin with
  // the marker prefix. It is not a valid result frame for the pending command;
  // that command fails honestly, but the SESSION stays usable.
  const pending = session.exec('sleep 60', { timeoutMs: 5000 })
  child.stdout.emit('data', Buffer.from('__DSH_PWSH_RESULT__not-a-frame\n'))
  const result = await pending
  assert.equal(result.signal, 'CLOSED')
  assert.match(result.stderr, /invalid PowerShell result frame/)
  const next = await session.exec('echo alive')
  assert.equal(next.stdout, 'alive\n', 'the next command still works after a garbage marker line')
  session.close()
})
