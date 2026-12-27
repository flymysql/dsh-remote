// Issue #638: OpenSshConnection.reverseForward() tolerates SSH login banners
// on stderr and forwardOut() applies read backpressure to child.stdout.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { OpenSshConnection } from '../lib/openssh.js'

test('#638: reverseForward does not kill healthy tunnel on enterprise SSH login banner', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill() { this.killed = true },
  })
  const conn = new OpenSshConnection({
    destination: () => 'host.internal',
    _argConfig: () => ({ host: 'host.internal', port: 22, username: 'u', hostKeyMode: 'off' }),
  }, { sshBinary: 'ssh' })
  conn.spawnSsh = () => child

  const p = conn.reverseForward({ listenPort: 8080, targetPort: 3000 })
  child.stderr.write('WARNING: Authorized users only. Unauthorized access is denied and not permitted.\n')
  const fwd = await p
  assert.equal(child.killed, false)
  fwd.close()
})

test('#638: forwardOut pauses child.stdout when channel.push returns false and resumes on read()', async () => {
  let paused = 0
  let resumed = 0
  const stdout = Object.assign(new PassThrough(), {
    pause() { paused++; return PassThrough.prototype.pause.call(this) },
    resume() { resumed++; return PassThrough.prototype.resume.call(this) },
  })
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout,
    stderr: new PassThrough(),
    kill() {},
  })
  const conn = new OpenSshConnection({
    destination: () => 'host.internal',
    _argConfig: () => ({ host: 'host.internal', port: 22, username: 'u', hostKeyMode: 'off' }),
  }, { sshBinary: 'ssh' })
  conn.spawnSsh = () => child

  const channel = await new Promise((resolve, reject) => {
    conn.forwardOut('127.0.0.1', 0, '127.0.0.1', 80, (err, ch) => err ? reject(err) : resolve(ch))
  })
  // Write > highWaterMark without draining to trigger backpressure.
  stdout.emit('data', Buffer.alloc(64 * 1024, 'a'))
  assert.ok(paused >= 1, 'child.stdout must be paused when channel.push returns false')
  channel._read()
  assert.ok(resumed >= 1, 'child.stdout must resume when channel.read() is called')
  channel.close()
})
