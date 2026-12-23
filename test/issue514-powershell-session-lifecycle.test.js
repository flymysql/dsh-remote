// Issue #514: PersistentPowerShellSession must survive stdin EPIPE errors,
// remove AbortSignal listeners when a command settles, and ignore late
// close/error events from an already-replaced child process.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'

import { PersistentPowerShellSession } from '../lib/powershell-session.js'

function makeFakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdin = new EventEmitter()
  child.writes = []
  child.killed = false
  child.stdin.write = (line) => {
    child.writes.push(JSON.parse(String(line).trim()))
    return true
  }
  child.kill = () => { child.killed = true }
  child.emitResult = (id, { code = 0, stdout = '', stderr = '' } = {}) => {
    const b64 = Buffer.from(JSON.stringify({ id, code, stdout, stderr }), 'utf8').toString('base64')
    child.stdout.emit('data', Buffer.from(`__DSH_PWSH_RESULT__${b64}\n`))
  }
  return child
}

test('stdin EPIPE settles the pending command cleanly instead of throwing uncaught', async () => {
  const child = makeFakeChild()
  const session = new PersistentPowerShellSession({ spawn: () => child })
  const p = session.exec('Get-Date', { timeoutMs: 5000 })
  assert.equal(child.stdin.listenerCount('error'), 1, 'stdin error listener must be installed')
  child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
  const res = await p
  assert.equal(res.signal, 'CLOSED')
  assert.match(res.stderr, /EPIPE/)
  assert.equal(child.killed, true)
})

test('a late abort on an already-settled command signal never kills a later live worker', async () => {
  const children = []
  const session = new PersistentPowerShellSession({
    spawn: () => {
      const c = makeFakeChild()
      children.push(c)
      return c
    },
  })
  const ac1 = new AbortController()
  const p1 = session.exec('echo first', { timeoutMs: 5000, signal: ac1.signal })
  const c1 = children[0]
  c1.emitResult(c1.writes[0].id, { stdout: 'first\n' })
  assert.equal((await p1).stdout, 'first\n')
  assert.equal(getEventListeners(ac1.signal, 'abort').length, 0)

  // Start a second command on the same live worker, then abort the OLD signal.
  const p2 = session.exec('echo second', { timeoutMs: 5000 })
  ac1.abort()
  assert.equal(c1.killed, false, 'aborting an already-settled command signal must not kill the worker')
  c1.emitResult(c1.writes[1].id, { stdout: 'second\n' })
  const r2 = await p2
  assert.equal(r2.code, 0)
  assert.equal(r2.stdout, 'second\n')
  session.close()
})

test('a replaced old child emitting close late never wipes or fails the new worker', async () => {
  const children = []
  const session = new PersistentPowerShellSession({
    spawn: () => {
      const c = makeFakeChild()
      children.push(c)
      return c
    },
  })
  const p1 = session.exec('cmd1', { timeoutMs: 5000 })
  const oldChild = children[0]
  session.close()
  assert.equal((await p1).signal, 'CLOSED')

  // Spawn a fresh worker for cmd2, then deliver the old child's delayed close.
  const p2 = session.exec('cmd2', { timeoutMs: 5000 })
  const newChild = children[1]
  oldChild.emit('close', 1)
  oldChild.emit('error', new Error('late old error'))
  assert.equal(session.child, newChild, 'late close from old child must not null out the new worker')
  newChild.emitResult(newChild.writes[0].id, { stdout: 'alive\n' })
  const r2 = await p2
  assert.equal(r2.code, 0)
  assert.equal(r2.stdout, 'alive\n')
  session.close()
})

test('synchronous write failure retires the worker and releases all listeners', async () => {
  const child = makeFakeChild()
  const session = new PersistentPowerShellSession({ spawn: () => child })
  const ac = new AbortController()
  const first = session.exec('first', { signal: ac.signal })
  child.stdin.write = () => { throw new Error('broken pipe') }
  const second = session.exec('second', { signal: ac.signal })
  assert.equal((await first).signal, 'CLOSED')
  assert.match((await second).stderr, /broken pipe/)
  assert.equal(session.child, null)
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
})

test('an immediate retry in the failure callback belongs to the next worker', async () => {
  const old = makeFakeChild()
  const fresh = makeFakeChild()
  const children = [old, fresh]
  const session = new PersistentPowerShellSession({ spawn: () => children.shift() })
  let retry
  try {
    const first = session.exec('first', { onData: () => { retry = session.exec('retry') } })
    old.emit('error', new Error('worker stopped'))
    assert.equal((await first).signal, 'CLOSED')
    assert.equal(session.child, fresh)
    const id = fresh.writes[0].id
    old.emitResult(id, { stdout: 'obsolete' })
    old.emit('close', 1)
    fresh.emitResult(id, { stdout: 'ok' })
    assert.equal((await retry).stdout, 'ok')
  } finally {
    session.close()
  }
})
