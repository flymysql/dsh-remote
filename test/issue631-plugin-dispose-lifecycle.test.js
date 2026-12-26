// Issue #631: Plugin dispose/reload must cancel queued/running tasks, clear
// webServer retry timers, register terminalController on inner ctx, and guard boot restore.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TaskManager } from '../lib/tasks.js'

test('#631: TaskManager.dispose() cancels queued and running tasks without running remaining queue items', async () => {
  const tm = new TaskManager()
  let ranSecond = false
  let releaseFirst
  const first = tm.start('sync', 'first', async (ctx) => {
    await new Promise((r) => { releaseFirst = r })
    return { cancelled: ctx.cancelled }
  })
  const second = tm.start('sync', 'second', async () => {
    ranSecond = true
    return {}
  })
  while (!releaseFirst) await new Promise((r) => setImmediate(r))
  tm.dispose()
  assert.throws(() => tm.start('sync', 'late', async () => {}), /disposed/)
  assert.equal(second.status, 'cancelled')
  assert.equal(first.cancelled, true)
  releaseFirst()
  await new Promise((r) => setImmediate(r))
  assert.equal(ranSecond, false)
})

test('#631: main.js disposes tasks, clears webServer timer, guards boot restore, and scopes terminalController to inner', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  assert.ok(src.includes("tasks.dispose()"))
  assert.ok(src.includes("if (pluginDisposed) return"))
  assert.ok(src.includes("if (timer) clearTimeout(timer)"))
  assert.ok(src.includes("installTerminalShell(inner, inner.get('terminalController')"))
})
