// Issue #513: ForwardManager._save() overwrote forwards.json in place, and
// _handleTcpip() could call net.connect({ port: 0 }) or leak a sync throw into
// ssh2's event loop when a reverse entry raced with teardown.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs, { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { ForwardManager } from '../lib/forwards.js'

test('ForwardManager._save writes forwards.json atomically and leaves no temp files', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-fwd-513-'))
  try {
    const file = path.join(dir, 'forwards.json')
    const mgr = new ForwardManager({ connect: async () => { throw new Error('unused') } }, { file })
    mgr.define({ direction: 'local', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80 })
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(saved.defs.length, 1)
    assert.equal(saved.defs[0].listenPort, 8080)
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(readdirSync(dir), ['forwards.json'], 'no temp file may remain')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failed replacement leaves the previous forwards file intact and removes the staging file', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-fwd-save-'))
  const file = path.join(dir, 'forwards.json')
  const original = '{"defs":[]}'
  writeFileSync(file, original)
  const mgr = new ForwardManager({}, { file })
  let staged
  const rename = t.mock.method(fs, 'renameSync', (tmp) => {
    staged = JSON.parse(readFileSync(tmp, 'utf8'))
    throw new Error('replacement failed')
  })
  try {
    syncBuiltinESMExports()
    mgr.define({ direction: 'local', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80 })
    assert.equal(staged.defs[0].listenPort, 8080)
    assert.equal(readFileSync(file, 'utf8'), original)
    assert.deepEqual(readdirSync(dir), ['forwards.json'])
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('atomic saves preserve a symlinked forwards file', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-fwd-link-'))
  try {
    const target = path.join(dir, 'target.json')
    const file = path.join(dir, 'forwards.json')
    writeFileSync(target, '{"defs":[]}')
    symlinkSync('target.json', file)
    const mgr = new ForwardManager({}, { file })
    mgr.define({ direction: 'local', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80 })
    assert.ok(lstatSync(file).isSymbolicLink())
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).defs[0].listenPort, 8080)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('_handleTcpip rejects before accept() when the entry definition has no valid targetPort', () => {
  let connectCalled = false
  let accepted = false
  let rejected = false
  const mgr = new ForwardManager(
    { connect: async () => { throw new Error('unused') } },
    { net: { connect: () => { connectCalled = true; throw new Error('should not connect') } } },
  )
  // Simulate a live reverse entry whose definition was already removed.
  mgr.servers.set('orphaned', { kind: 'reverse', listenPort: 9000, connections: new Set(), client: {} })
  mgr._handleTcpip({ destPort: 9000 }, () => { accepted = true; return new EventEmitter() }, () => { rejected = true })
  assert.equal(accepted, false, 'must not accept a channel with no valid targetPort')
  assert.equal(rejected, true, 'must reject the inbound tcpip request cleanly')
  assert.equal(connectCalled, false)
})

test('_handleTcpip closes the accepted channel when net.connect throws synchronously', () => {
  let channelClosed = false
  const channel = new EventEmitter()
  channel.close = () => { channelClosed = true }
  channel.pipe = () => {}
  const mgr = new ForwardManager(
    { connect: async () => { throw new Error('unused') } },
    { net: { connect: () => { throw new Error('sync connect error') } } },
  )
  const def = mgr.define({ direction: 'reverse', listenPort: 9001, targetHost: '127.0.0.1', targetPort: 3000 })
  mgr.servers.set(def.id, { kind: 'reverse', listenPort: 9001, connections: new Set(), client: {} })
  assert.doesNotThrow(() => {
    mgr._handleTcpip({ destPort: 9001 }, () => channel, () => {})
  })
  assert.equal(channelClosed, true, 'accepted channel must be closed when net.connect throws')
  channel.emit('error', new Error('late channel error'))
  assert.equal(mgr.servers.get(def.id).connections.size, 0)
})

test('_handleTcpip does not connect when the inbound channel disappeared before accept', () => {
  let attempts = 0
  const mgr = new ForwardManager({}, { net: { connect: () => { attempts++ } } })
  const def = mgr.define({ direction: 'reverse', listenPort: 9001, targetHost: '127.0.0.1', targetPort: 3000 })
  mgr.servers.set(def.id, { kind: 'reverse', listenPort: 9001, connections: new Set(), client: {} })
  mgr._handleTcpip({ destPort: 9001 }, () => { throw new Error('gone') }, () => {})
  mgr._handleTcpip({ destPort: 9001 }, () => undefined, () => {})
  assert.equal(attempts, 0)
})
