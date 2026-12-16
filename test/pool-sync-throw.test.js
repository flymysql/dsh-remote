import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { SshPool } from '../lib/pool.js'

function fakeStream(out = 'ok\n') {
  const s = new EventEmitter()
  s.stderr = new EventEmitter()
  s.close = () => {}
  queueMicrotask(() => {
    s.emit('data', Buffer.from(out, 'utf8'))
    s.emit('exit', 0, null)
    s.emit('close', 0, null)
  })
  return s
}

test('SshPool._execRaw retries once when c.exec throws synchronously (Not connected)', async () => {
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u', maxOutputChars: 65536, commandTimeoutMs: 5000 })
  let calls = 0
  pool.invalidate = () => {}
  pool.connect = async () => {
    calls += 1
    if (calls === 1) {
      return {
        exec() { throw new Error('Not connected') },
      }
    }
    return {
      exec(_cmd, _opts, cb) { cb(null, fakeStream('recovered')) },
    }
  }
  const res = await pool._execRaw('echo hi')
  assert.equal(calls, 2)
  assert.equal(res.code, 0)
  assert.equal(res.stdout, 'recovered')
})

test('SshPool._execRaw rejects without unhandledRejection when fresh.exec also throws synchronously', async () => {
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u', maxOutputChars: 65536, commandTimeoutMs: 5000 })
  const unhandled = []
  const onUnhandled = (err) => unhandled.push(err)
  process.on('unhandledRejection', onUnhandled)
  try {
    let calls = 0
    pool.invalidate = () => {}
    pool.connect = async () => {
      calls += 1
      return {
        exec(_cmd, _opts, cb) {
          if (calls === 1) return cb(new Error('Channel open failure'))
          throw new Error('Not connected')
        },
      }
    }
    await assert.rejects(() => pool._execRaw('echo hi'), /ssh exec failed: Not connected/)
    await new Promise((r) => setImmediate(r))
    assert.equal(calls, 2)
    assert.deepEqual(unhandled, [])
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }
})

test('SshPool.shell retries once on sync Not connected and rejects cleanly if retry also throws', async () => {
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u', maxOutputChars: 65536, commandTimeoutMs: 5000 })
  const unhandled = []
  const onUnhandled = (err) => unhandled.push(err)
  process.on('unhandledRejection', onUnhandled)
  try {
    let calls = 0
    const liveStream = new EventEmitter()
    pool.invalidate = () => {}
    pool.connect = async () => {
      calls += 1
      if (calls === 1) return { shell() { throw new Error('Not connected') } }
      return { shell(_w, _o, cb) { cb(null, liveStream) } }
    }
    const s = await pool.shell()
    assert.equal(s, liveStream)
    assert.equal(calls, 2)

    calls = 0
    pool.connect = async () => {
      calls += 1
      return {
        shell(_w, _o, cb) {
          if (calls === 1) return cb(new Error('Session termination'))
          throw new Error('Not connected')
        },
      }
    }
    await assert.rejects(() => pool.shell(), /ssh shell failed: Not connected/)
    await new Promise((r) => setImmediate(r))
    assert.equal(calls, 2)
    assert.deepEqual(unhandled, [])
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }
})
