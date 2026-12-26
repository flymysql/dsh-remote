// Issue #640: store.refresh() updates store.currentId from disk, and setCurrent()
// only updates store.currentId after saveMachines() succeeds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openMachineRegistry } from '../lib/registry.js'

test('#640: store.refresh() synchronizes store.currentId from external edits', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-640-'))
  try {
    const file = path.join(dir, 'machines.json')
    writeFileSync(file, JSON.stringify({
      version: 1,
      currentId: 'm1',
      list: [{ id: 'm1', host: 'a.internal', username: 'u', port: 22 }, { id: 'm2', host: 'b.internal', username: 'u', port: 22 }],
    }))
    const store = openMachineRegistry(file)
    assert.equal(store.currentId, 'm1')
    writeFileSync(file, JSON.stringify({
      version: 1,
      currentId: 'm2',
      list: [{ id: 'm1', host: 'a.internal', username: 'u', port: 22 }, { id: 'm2', host: 'b.internal', username: 'u', port: 22 }],
    }))
    store.refresh()
    assert.equal(store.currentId, 'm2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('#640: setCurrent persists before mutating store.currentId', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  const start = src.indexOf('const setCurrent = async (id) => {')
  const end = src.indexOf('const clearActiveMachine = async () => {', start)
  assert.ok(start > 0 && end > start)
  const body = src.slice(start, end)
  assert.ok(body.indexOf('saveMachines(machines, id)') < body.indexOf('store.currentId = id'))
  assert.ok(body.indexOf('saveMachines(machines, null)') < body.indexOf('store.currentId = null'))
})
