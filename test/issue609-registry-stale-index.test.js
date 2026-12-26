// Issue #609: upsertMachineRecord and rw_connect must re-resolve the machine
// array index after awaiting OS keychain I/O instead of writing to a stale `i`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#609: upsertMachineRecord and rw_connect re-resolve machineIndex after await', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  const upsertStart = src.indexOf('const upsertMachineRecord = async')
  const upsertEnd = src.indexOf('saveMachines(machines, store.currentId, false)', upsertStart)
  assert.ok(upsertStart > 0 && upsertEnd > upsertStart)
  const upsertBody = src.slice(upsertStart, upsertEnd)
  assert.ok(upsertBody.includes('const idx = machineIndex(id)'), 'upsertMachineRecord must re-resolve index via machineIndex(id)')
  assert.ok(!upsertBody.includes('machines[i] = rec'), 'upsertMachineRecord must not assign to stale index i')

  const connectStart = src.indexOf("name: 'rw_connect'")
  const connectEnd = src.indexOf("name: 'rw_machines'", connectStart)
  assert.ok(connectStart > 0 && connectEnd > connectStart)
  const connectBody = src.slice(connectStart, connectEnd)
  assert.ok(connectBody.includes('const idx = machineIndex(prev.id)'), 'rw_connect must re-resolve index via machineIndex(prev.id)')
  assert.ok(!connectBody.includes('machines[i] = {'), 'rw_connect must not assign to stale index i')
})
