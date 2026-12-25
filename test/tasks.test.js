import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TaskManager } from '../lib/tasks.js'

test('task runs to done and exposes its result', async () => {
  const tm = new TaskManager()
  const t = tm.start('sync', 'sync /x', async (ctx) => {
    ctx.progress({ files: 1 })
    await new Promise((r) => setTimeout(r, 5))
    return { text: 'done' }
  })
  // start() pumps synchronously up to the first await → the task is running.
  assert.equal(t.status, 'running')
  await new Promise((r) => setTimeout(r, 50))
  const done = tm.get(t.id)
  assert.equal(done.status, 'done')
  assert.deepEqual(done.result, { text: 'done' })
  assert.deepEqual(done.progress, { files: 1 })
})

test('tasks run one at a time (single flight)', async () => {
  const tm = new TaskManager()
  const order = []
  const t1 = tm.start('a', 'a', async () => { order.push('a-start'); await new Promise((r) => setTimeout(r, 30)); order.push('a-end') })
  const t2 = tm.start('b', 'b', async () => { order.push('b-start'); order.push('b-end') })
  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end'])
  assert.equal(tm.get(t2.id).status, 'done')
})

test('failed task records the error', async () => {
  const tm = new TaskManager()
  const t = tm.start('x', 'x', async () => { throw new Error('boom') })
  await new Promise((r) => setTimeout(r, 20))
  const done = tm.get(t.id)
  assert.equal(done.status, 'failed')
  assert.match(done.error, /boom/)
})

test('queued + running tasks can be cancelled', async () => {
  const tm = new TaskManager()
  const t1 = tm.start('slow', 'slow', async (ctx) => {
    await new Promise((r) => setTimeout(r, 50))
    if (ctx.cancelled) throw new Error('cancelled')
    return { ok: true }
  })
  const t2 = tm.start('queued', 'queued', async () => ({ ok: true }))
  assert.equal(tm.cancel(t2.id), true) // queued → immediate cancel
  assert.equal(tm.cancel(t1.id), true) // running → cooperative flag
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(tm.get(t1.id).status, 'cancelled')
  assert.equal(tm.get(t2.id).status, 'cancelled')
})

test('finished tasks expire and the retained registry stays bounded', async () => {
  const tm = new TaskManager({ retentionMs: 60_000, maxRetained: 2 })
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const first = tm.start('x', 'x', async () => ({ text: 'one' }))
  await wait(10)
  tm.start('x', 'x', async () => ({ text: 'two' }))
  await wait(10)
  tm.start('x', 'x', async () => ({ text: 'three' }))
  await wait(30)
  assert.equal(tm.tasks.size, 2, 'the completed history is capped while running tasks stay visible')
  assert.equal(tm.get(first.id), null, 'the oldest finished task is the one dropped')
  tm.prune(Date.now() + 61_000)
  assert.equal(tm.tasks.size, 0, 'finished tasks expire after the retention window')
})

test('a burst of queued tasks trims finished history even when no more tasks start', async () => {
  const tm = new TaskManager({ maxRetained: 2 })
  let release
  const first = tm.start('sync', 'first', () => new Promise(resolve => { release = resolve }))
  const rest = Array.from({ length: 5 }, (_, i) => tm.start('push', String(i), async () => i))
  assert.equal(tm.cancel(rest[1].id), true)
  assert.equal(tm.get(first.id), first)
  assert.equal(tm.get(rest[4].id).status, 'queued')
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(tm.list().map(t => t.id), rest.slice(-2).map(t => t.id))
  assert.equal(tm.get(rest[4].id).result, 4)
  tm.retentionMs = -1
  assert.equal(tm.get(rest[4].id), null)
  assert.deepEqual(tm.list(), [])
})
