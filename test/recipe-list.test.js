import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { listRecipeTasks } from '../lib/engine/core/ssh-recipe.js'

test('task history scopes filters, reads old receipts, and isolates broken entries', t => {
  const home = mkdtempSync(join(tmpdir(), 'unidock-list-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'recipe-plans')
  mkdirSync(dir)
  const add = (createdAt, machineRef, sourceRoot, status, extra = {}) => {
    const planId = randomUUID()
    const file = join(dir, planId + '.json')
    const digest = '0'.repeat(64)
    const task = { planId, digest, target: { transport: 'ssh', machineRef, sourceRoot },
      peer: { account: 'private-account' }, artifact: 'private.txt', ...extra }
    writeFileSync(file, JSON.stringify({ digest, task, expiresAt: createdAt + 600000 }))
    if (status) writeFileSync(file + '.receipt', JSON.stringify({ status, exitCode: null, tail: 'private-output' }))
    return planId
  }
  const oldest = add(1, 'dev', '/alpha', 'RUNNING')
  const middle = add(2, 'dev', '/beta', 'UNCONFIRMED')
  const newest = add(3, 'other', '/alpha', 'STOPPING')
  add(4, 'dev', '/beta', null)
  add(5, 'dev', '/beta', 'VERIFIED', { digest: 'invalid' })
  add(6, 'dev', '/beta', 'unknown')
  add(7, 'dev', '/alpha', 'RUNNING', { recipeId: 'bad\ntext' })
  writeFileSync(join(dir, randomUUID() + '.json'), 'null')
  if (process.platform !== 'win32') symlinkSync(join(dir, oldest + '.json'), join(dir, randomUUID() + '.json'))
  const all = listRecipeTasks({ home })
  assert.equal(all.skipped, process.platform === 'win32' ? 4 : 5)
  assert.doesNotMatch(JSON.stringify(all), /private|peer|artifact|digest|tail/)
  assert.deepEqual(all.tasks.map(t => t.planId), [newest, middle, oldest])
  assert.equal(all.tasks[0].recipeId, null)
  assert.equal(all.tasks[0].observedAt, null)
  const page = listRecipeTasks({ home, limit: 1, offset: 1 })
  assert.equal(page.total, 3)
  assert.deepEqual(page.tasks.map(t => t.planId), [middle])
  const ids = filters => listRecipeTasks({ home, ...filters }).tasks.map(t => t.planId)
  assert.deepEqual(ids({ target: 'dev', source: '/alpha' }), [oldest])
  assert.deepEqual(ids({ source: '/alp' }), [])
  assert.deepEqual(ids({ status: 'UNCONFIRMED' }), [middle])
  assert.deepEqual(ids({ since: 2 }), [newest, middle])
})
