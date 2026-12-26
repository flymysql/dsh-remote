// Issue #629: execWithOptionalPromotion must rethrow pool.exec() transport/auth
// exceptions instead of returning a successful tool result with result: null.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execWithOptionalPromotion } from '../lib/exec-job.js'

test('#629: execWithOptionalPromotion rethrows pool.exec() errors when promoted registry is present', async () => {
  const jobs = new Map()
  const registry = {
    start({ label, run }) {
      const id = 'job-1'
      const rec = { id, label, status: 'running', detail: '', chunks: [] }
      jobs.set(id, rec)
      const handle = run({ append(text) { rec.chunks.push({ text }) } })
      rec.done = handle.done.then((outcome) => {
        rec.status = outcome.status
        rec.detail = outcome.detail
      })
      return id
    },
    async wait(id) {
      const rec = jobs.get(id)
      await rec.done
      return rec
    },
    read(id) { return jobs.get(id) },
    remove(id) { jobs.delete(id) },
    kill() {},
  }
  const pool = {
    async exec() { throw new Error('ECONNREFUSED: ssh dial failed') },
  }
  await assert.rejects(
    execWithOptionalPromotion({
      registry,
      pool,
      command: 'echo hi',
      label: 'echo hi',
      owner: 's1',
      timeoutMs: 2000,
      formatResult: () => '(no output)',
    }),
    /ECONNREFUSED: ssh dial failed/,
  )
})
