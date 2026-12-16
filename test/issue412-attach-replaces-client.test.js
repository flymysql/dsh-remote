// Issue #412 — attach() replaced the live client without detaching the old one.
//
// `ForwardManager.attach(client, machineId)` only short-circuits when the client
// is the SAME object. Attaching a second connection overwrote `this.client`,
// `this.onTcpip` and `this.onClose` without calling `detach()` first, so:
//
//   1. the old client kept every listener this manager had registered on it
//      (`tcp connection`, `tcpip`, `close`) — they leaked for the life of that
//      socket, and
//   2. the old `onClose` closure never checked whether it still spoke for the
//      live client. When the replaced connection finally closed — a network
//      drop, a keepalive timeout, the user closing the old terminal — it ran
//      `_cancelAllStarts()`, `stopAll()` and `this.client = null`, tearing down
//      every forward running on the NEW connection and leaving the manager with
//      no client at all.
//
// The tests below drive the real manager with a fake `net` (the seam the
// constructor exposes for exactly this) and EventEmitter clients, so no SSH
// connection and no listening port is involved.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ForwardManager } from '../lib/forwards.js'

/** A `node:net` double: `createServer` hands back a listener that never binds. */
function fakeNet(closed) {
  return {
    createServer() {
      const server = new EventEmitter()
      server.listening = false
      server.listen = (port, host, callback) => {
        server.listening = true
        server.port = port
        if (callback) callback()
      }
      server.close = () => {
        if (!server.listening) return
        server.listening = false
        closed.push(server)
      }
      server.address = () => ({ port: server.port })
      return server
    },
  }
}

/**
 * A pool double. `connect()` hands back whatever connection the pool currently
 * holds, which the tests swap when they attach a second one — the same thing a
 * real pool does after a reconnect.
 */
function makeManager(client, closed) {
  const pool = { client, connect: async () => pool.client }
  const manager = new ForwardManager(pool, { file: null, net: fakeNet(closed), currentMachine: () => 'm1' })
  return { manager, pool }
}

const def = (id, listenPort) => ({
  id,
  direction: 'local',
  listenPort,
  targetHost: '127.0.0.1',
  targetPort: 5432,
  machineId: 'm1',
  autoStart: false,
})

test('attaching a new client detaches the old one first', () => {
  const closed = []
  const clientA = new EventEmitter()
  const clientB = new EventEmitter()
  const { manager } = makeManager(clientA, closed)

  manager.attach(clientA, 'm1')
  manager.attach(clientB, 'm1')

  // The replaced connection must carry none of this manager's listeners: a
  // stale `close` is what tore the new connection's forwards down.
  assert.equal(clientA.listenerCount('close'), 0)
  assert.equal(clientA.listenerCount('tcp connection'), 0)
  assert.equal(clientA.listenerCount('tcpip'), 0)
  assert.equal(clientB.listenerCount('close'), 1)
})

test('a replaced connection closing leaves the live connection and its forwards alone', async () => {
  const closed = []
  const clientA = new EventEmitter()
  const clientB = new EventEmitter()
  const { manager, pool } = makeManager(clientA, closed)

  manager.attach(clientA, 'm1')
  // `start()` only accepts a definition the manager owns, so register both
  // rows the way forwards.json would.
  const f1 = def('f1', 15432)
  const f2 = def('f2', 15433)
  manager.defs.push(f1, f2)
  const first = await manager.start(f1)
  assert.equal(first.ok, true)

  // The reporter's sequence: attach the second connection WITHOUT detaching,
  // then start a forward on it.
  pool.client = clientB
  manager.attach(clientB, 'm1')
  const second = await manager.start(f2)
  assert.equal(second.ok, true)

  // The old connection now dies.
  clientA.emit('close')

  assert.equal(manager.client, clientB, 'the live client handle survived the old connection closing')
  assert.ok(manager.servers.has('f2'), 'the forward started on the live connection is still registered')
  assert.equal(closed.length, 1, 'only the replaced connection’s own listener was closed')
})
