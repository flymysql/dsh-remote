// Issue #529: WebAttach & routes-web-attach lifecycle fixes.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { WebAttach } from '../lib/web-attach.js'
import { createWebAttachRoutes } from '../lib/routes-web-attach.js'

function makeFakePool() {
  const client = new EventEmitter()
  client.forwardOut = (_sh, _sp, _dh, _dp, cb) => cb(new Error('unused'))
  const pool = {
    connect: async () => client,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
  }
  return { pool, client }
}

test('WebAttach with localPortStart: 0 records the OS-assigned ephemeral port', async (t) => {
  const { pool } = makeFakePool()
  const attach = new WebAttach({ localPortStart: 0, trackPool: false })
  t.after(() => attach.close())

  const info = await attach.open({ pool, machineId: 'm1', existingUrl: 'http://127.0.0.1:4123/?token=tok1' })
  assert.ok(info.localPort > 0, `expected ephemeral port > 0, got ${info.localPort}`)
  assert.equal(attach.localPort, info.localPort)
  assert.equal(attach.url, `http://127.0.0.1:${info.localPort}/?token=tok1`)
})

test('existingUrl session clears lastError and connectionLost upon reconnect', async (t) => {
  const { pool, client } = makeFakePool()
  const attach = new WebAttach({ localPortStart: 0, trackPool: false })
  t.after(() => attach.close())

  await attach.open({ pool, machineId: 'm1', existingUrl: 'http://127.0.0.1:4123/?token=tok1' })
  client.emit('close')
  assert.equal(attach.describe().error, 'ssh connection closed')

  const nextClient = new EventEmitter()
  attach._attach(nextClient)
  assert.equal(attach.connectionLost, false)
  assert.equal(attach.describe().error, '')
})

test('_restartRemote preserves dshHome/profile and stops newly spawned PID on timeout failure', async () => {
  const cmds = []
  const attach = new WebAttach({ localPortStart: 0, trackPool: false })
  attach.command = 'dsh'
  attach.profile = 'custom-prof'
  attach.dshHome = '/srv/custom-dsh'
  attach.logPath = '.dsh-remote-web-test.log'
  attach.remotePid = 111

  const exec = async (cmd) => {
    cmds.push(cmd)
    if (cmds.length === 1) return { code: 0, stdout: '__DSH_PID__=222\n__DSH_TAIL__\nno url here', stderr: '' }
    return { code: 0, stdout: '__DSH_STOP_OK__', stderr: '' }
  }

  await assert.rejects(() => attach._restartRemote(exec), /could not be restarted/)
  assert.match(cmds[0], /DSH_HOME="\/srv\/custom-dsh"/, 'restart must preserve dshHome')
  assert.match(cmds[0], /--profile custom-prof/, 'restart must preserve profile')
  assert.equal(cmds.length, 2, 'must stop the orphaned newly spawned PID on restart timeout')
  assert.match(cmds[1], /222/)
})

test('close() sets closed=true before awaiting so in-flight _refreshRemotePort never respawns', async () => {
  let resolveAlive
  let restarted = false
  const attach = new WebAttach({ localPortStart: 0, trackPool: false })
  attach.connectionLost = true
  attach.logPath = '.dsh-remote-web-test.log'
  attach.remotePid = 111
  attach.localPort = 3999
  attach.client = new EventEmitter()
  attach.pool = { exec: async () => ({ code: 0, stdout: '', stderr: '' }) }
  attach._remoteProcessAlive = () => new Promise((r) => { resolveAlive = r })
  attach._restartRemote = async () => { restarted = true; return { port: 4000, token: 't', restarted: true } }

  const refreshPromise = attach._refreshRemotePort()
  const closePromise = attach.close()
  resolveAlive(false)
  await Promise.all([refreshPromise, closePromise])
  assert.equal(restarted, false, 'must not restart remote process after close() started')
})

test('routes-web-attach: concurrent open during close is not deleted, and invalid JSON returns 400', async () => {
  const webAttaches = new Map()
  let releaseClose
  const attach1 = {
    active: true,
    remotePid: 123,
    cleanUrl: 'http://127.0.0.1:3088/',
    async close() {
      this.active = false
      await new Promise((r) => { releaseClose = r })
      return { stopOutcome: 'verified' }
    },
  }
  const attach2 = { active: true, remotePid: 456, cleanUrl: 'http://127.0.0.1:3089/' }
  webAttaches.set('m1', attach1)

  const routes = createWebAttachRoutes({
    sendJson: (_res, status, json) => ({ status, json }),
    readBody: async (req) => req.rawBody,
    parseJsonObject: (s) => {
      try {
        const v = JSON.parse(s || '{}')
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('JSON object required'), { httpStatus: 400 })
        return v
      } catch (e) {
        if (!e.httpStatus) e.httpStatus = 400
        throw e
      }
    },
    machines: [{ id: 'm1', host: 'h', port: 22, username: 'u' }],
    currentId: () => 'm1',
    config: {},
    webAttaches,
    poolForMachine: () => ({ exec: async () => ({ code: 0, stdout: '' }) }),
    identityOf: (m) => m,
    audit: () => {},
  })
  const route = routes[0]

  // 1) Invalid JSON body must return 400, not 500.
  const bad = await route.handler({ method: 'POST', rawBody: '{not json' }, {})
  assert.equal(bad.status, 400)

  // 2) Concurrent replacement during close must survive close completion.
  const closing = route.handler({ method: 'POST', rawBody: JSON.stringify({ action: 'close', machineId: 'm1', stopRemote: true }) }, {})
  await new Promise((r) => setImmediate(r))
  webAttaches.set('m1', attach2)
  releaseClose()
  const res = await closing
  assert.equal(res.status, 200)
  assert.equal(webAttaches.get('m1'), attach2, 'close must not delete a concurrently opened replacement attach')
})
