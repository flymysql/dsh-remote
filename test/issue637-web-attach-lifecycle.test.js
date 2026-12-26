// Issue #637: WebAttach probe timeout closes late channels, _listen() failure
// stops remotePid, closed instances ignore pool reconnect hooks, and close route
// reuses attach.pool and passes target to audit().
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { WebAttach } from '../lib/web-attach.js'

test('#637: _probeRemoteWeb closes late forwardOut channel after timeout', async () => {
  const attach = new WebAttach({ probeTimeoutMs: 10 })
  let lateCb = null
  attach.client = {
    forwardOut(_sh, _sp, _dh, _dp, cb) { lateCb = cb },
  }
  const ok = await attach._probeRemoteWeb(12345)
  assert.equal(ok, false)
  let closed = false
  lateCb(null, { close() { closed = true }, destroy() { closed = true } })
  assert.equal(closed, true, 'late channel arriving after timeout must be closed immediately')
})

test('#637: closed WebAttach ignores _attach and _clientLost on shared pool reconnect', () => {
  const attach = new WebAttach({})
  attach.closed = true
  const client = new EventEmitter()
  attach._attach(client)
  assert.equal(attach.client, null)
  assert.equal(client.listenerCount('close'), 0)
  attach._clientLost('drop')
  assert.equal(attach.connectionLost, false)
})

test('#637: open() stops launched remotePid when _listen() fails', async () => {
  const cmds = []
  const attach = new WebAttach({
    net: {
      createServer() {
        const s = new EventEmitter()
        s.listen = () => setImmediate(() => s.emit('error', Object.assign(new Error('EADDRINUSE'), { code: 'EADDRINUSE' })))
        s.close = (cb) => cb && cb()
        return s
      },
    },
    localPortMax: 1,
  })
  const pool = {
    async connect() { return new EventEmitter() },
    async exec(cmd) {
      cmds.push(cmd)
      if (cmd.includes('nohup')) {
        return { code: 0, stdout: '__DSH_PID__=7788\ndsh web: http://127.0.0.1:43129/?token=tok\n__DSH_TAIL__\n', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  await assert.rejects(attach.open({ pool, machineId: 'm1' }), /EADDRINUSE|bind|port/i)
  assert.equal(cmds.length, 2, 'must send stop command when _listen fails after remote launch')
  assert.ok(cmds[1].includes('7788'))
})
