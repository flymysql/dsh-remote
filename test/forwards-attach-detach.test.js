import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ForwardManager } from '../lib/forwards.js'

test('ForwardManager.attach detaches the previous client and ignores stale close events', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-fwd-attach-'))
  try {
    const fm = new ForwardManager(path.join(dir, 'forwards.json'), { currentMachine: () => 'm1' })
    const clientA = new EventEmitter()
    const clientB = new EventEmitter()

    fm.attach(clientA, 'm1')
    assert.equal(clientA.listenerCount('close'), 1)
    assert.equal(clientA.listenerCount('tcp connection'), 1)
    assert.equal(clientA.listenerCount('tcpip'), 1)

    // Attach a new client without an explicit detach() first.
    fm.attach(clientB, 'm1')
    assert.equal(clientA.listenerCount('close'), 0, 'old client close listener must be removed')
    assert.equal(clientA.listenerCount('tcp connection'), 0)
    assert.equal(clientA.listenerCount('tcpip'), 0)
    assert.equal(fm.client, clientB)

    // Simulate an active forward registered on clientB.
    let stoppedB = false
    fm.defs.push({ id: 'fwd-1' })
    fm.servers.set('fwd-1', { kind: 'local', server: { close: () => { stoppedB = true } }, sockets: new Set() })

    // A late close from clientA must not tear down clientB or its forwards.
    clientA.emit('close')
    assert.equal(fm.client, clientB)
    assert.equal(stoppedB, false)
    assert.equal(fm.servers.has('fwd-1'), true)

    // Closing the active clientB still tears down its forwards as expected.
    clientB.emit('close')
    assert.equal(fm.client, null)
    assert.equal(stoppedB, true)
    assert.equal(fm.servers.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
