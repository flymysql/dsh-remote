// Issue #514: PersistentPowerShellSession must survive stdin EPIPE errors,
// remove AbortSignal listeners when a command settles, and ignore late
// close/error events from an already-replaced child process.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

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
