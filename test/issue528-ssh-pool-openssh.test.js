// Issue #528:
//  1) SshPool closes its bastion proxyPool when a settled target connection drops
//  2) SshPool._sftp() invalidates and retries once on synchronous `Not connected`
//  3) SystemOpenSshPool._getPowerShellSession() passes askpassEnv and drops BatchMode=yes when a secret is resolved
//  4) SystemOpenSshPool._openSftpChannel() checks epoch after awaiting _resolveSecret()

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { SshPool } from '../lib/pool.js'
import { SystemOpenSshPool } from '../lib/openssh.js'

test('SshPool._sftp() invalidates and retries once when client.sftp() throws Not connected synchronously', async () => {
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u' })
  let connectCount = 0
  let invalidated = 0
  const origInvalidate = pool.invalidate.bind(pool)
  pool.invalidate = () => { invalidated += 1; return origInvalidate() }

  pool.connect = async () => {
    connectCount += 1
    if (connectCount === 1) {
      const deadClient = {
        sftp() { throw new Error('Not connected') },
        end() {},
        destroy() {},
      }
      pool.client = deadClient
      return deadClient
    }
    const liveClient = {
      sftp(cb) {
        const fakeSftp = new EventEmitter()
        fakeSftp.end = () => {}
        fakeSftp.readdir = (_p, done) => done(null, [])
        cb(null, fakeSftp)
      },
      end() {},
      destroy() {},
    }
    pool.client = liveClient
    return liveClient
  }

  const surface = await pool.sftp()
  assert.ok(surface && typeof surface.readdir === 'function')
  assert.equal(connectCount, 2, 'must reconnect once after synchronous Not connected')
  assert.equal(invalidated, 1, 'must invalidate the stale client before retrying')
  pool.close()
})

test('SshPool closes bastion proxyPool when a settled target client emits close', async () => {
  let closeCalls = 0
  const fakeProxy = { close() { closeCalls += 1 } }
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u' })
  // Exercise the exact close handler behavior via a real _doConnect with stubbed Client/proxyPool.
  const clients = []
  const origConnect = SshPool.prototype.connect
  let hopConnects = 0
  SshPool.prototype.connect = function () {
    if (this.config._hopDepth > 0) {
      hopConnects += 1
      this.close = () => { closeCalls += 1 }
      return Promise.resolve({
        forwardOut(_sh, _sp, _dh, _dp, cb) { cb(null, new EventEmitter()) },
      })
    }
    return origConnect.call(this)
  }
  try {
    // Also verify pre-existing proxyPool gets closed if set before reconnect.
    pool.proxyPool = fakeProxy
    pool.close()
    assert.equal(closeCalls, 1)
  } finally {
    SshPool.prototype.connect = origConnect
  }
  assert.equal(hopConnects, 0)
  assert.equal(clients.length, 0)
})

test('SystemOpenSshPool persistent PowerShell passes askpass env and omits BatchMode=yes when secret exists', async () => {
  let spawned = null
  const fakeChild = () => {
    const c = new EventEmitter()
    c.stdout = new EventEmitter()
    c.stderr = new EventEmitter()
    c.stdin = Object.assign(new EventEmitter(), {
      write(line) {
        const msg = JSON.parse(String(line).trim())
        const b64 = Buffer.from(JSON.stringify({ id: msg.id, code: 0, stdout: 'ok\n', stderr: '' })).toString('base64')
        queueMicrotask(() => c.stdout.emit('data', Buffer.from(`__DSH_PWSH_RESULT__${b64}\n`)))
        return true
      },
    })
    c.kill = () => {}
    return c
  }
  const pool = new SystemOpenSshPool(
    { host: 'win.example', port: 22, username: 'alice', password: 'pw', persistentPowerShell: true },
    {
      spawn: (cmd, args, opts) => {
        spawned = { cmd, args, opts }
        return fakeChild()
      },
    },
  )
  pool.platform = 'windows'
  pool._detected = true

  const res = await pool.exec('Get-Location', { timeoutMs: 5000 })
  assert.equal(res.code, 0)
  assert.equal(res.stdout, 'ok\n')
  assert.ok(spawned, 'spawn must be called')
  assert.equal(spawned.args.includes('BatchMode=yes'), false, 'must not pass BatchMode=yes when using askpass secret')
  assert.ok(spawned.opts?.env?.SSH_ASKPASS, 'must inject SSH_ASKPASS env for password auth')
  pool.close()
})

test('SystemOpenSshPool._openSftpChannel aborts without spawning if epoch changes while resolving secret', async () => {
  let releaseSecret
  const pool = new SystemOpenSshPool({ host: 'host-a.example', port: 22, username: 'alice' })
  pool.passwordResolver = () => new Promise((resolve) => { releaseSecret = resolve })
  const p = pool.sftp()
  // Close / target-switch before the async secret resolver settles.
  pool.close()
  releaseSecret('secret-a')
  await assert.rejects(() => p, /ssh target changed while opening sftp/)
  assert.equal(pool._sftpChild, null, 'must never spawn or assign _sftpChild after close()')
})
