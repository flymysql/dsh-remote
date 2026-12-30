import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { withFileLock } from '../lib/engine/core/file-lock.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'unidock-receipt-lock-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const lock = join(home, 'receipt.lock')
  writeFileSync(lock, 'other writer')
  return lock
}

test('receipt lock contention times out without entering or removing another writer’s lock', { timeout: 15000 }, t => {
  const lock = fixture(t)
  const timeout = new Error('receipt busy')
  // Hold the lock for the whole acquisition budget. This exercises the wait
  // path even on a runner that executes ordinary CLI operations sequentially.
  assert.throws(() => withFileLock(lock, () => assert.fail('concurrent write'), () => timeout),
    error => error === timeout)
  assert.equal(readFileSync(lock, 'utf8'), 'other writer')
})

test('an abandoned receipt lock can be replaced and is released even after a write error', t => {
  const lock = fixture(t)
  const stale = new Date(Date.now() - 60000)
  utimesSync(lock, stale, stale)
  const failure = new Error('write failed')
  const timeout = () => new Error('unexpected lock timeout')
  assert.throws(() => withFileLock(lock, () => {
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, process.pid)
    throw failure
  }, timeout), error => error === failure)
  assert.equal(existsSync(lock), false)
  assert.equal(withFileLock(lock, () => 42, timeout), 42)
  assert.equal(existsSync(lock), false)
})
