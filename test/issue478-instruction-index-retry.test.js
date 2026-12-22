// Issue #478: note() returned as soon as the cache had ANY entry, including the
// negative entry written when a scan fails. A mirror that was offline during one
// prompt assembly therefore never got scanned again, so its AGENTS.md /
// CLAUDE.md stayed missing until the user ran rw_sync by hand.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createInstructionIndex } from '../lib/instructions.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const WS = '/home/u/proj'
// Match keyOfDir()'s path.resolve() on both POSIX and Windows.
const MIRROR = path.resolve(tmpdir(), 'mirror-478')

function failingPool(counter) {
  return { sftp: async () => { counter.calls += 1; throw new Error('offline') } }
}

test('a failed scan is retried once the retry window has passed', async () => {
  const index = createInstructionIndex()
  const counter = { calls: 0 }
  const pool = failingPool(counter)

  index.note({ pool, ws: WS, mirrorDir: MIRROR })
  await sleep(40)
  assert.equal(counter.calls, 1, 'the first note() must attempt a scan')

  const cached = index._cache.get(MIRROR)
  assert.ok(cached && typeof cached.failedAt === 'number', 'a failure is negative-cached')

  // Inside the window: no new attempt (an offline machine must not be dialled on
  // every prompt assembly).
  index.note({ pool, ws: WS, mirrorDir: MIRROR })
  await sleep(40)
  assert.equal(counter.calls, 1, 'the negative cache still holds inside the window')

  // Past the window: note() must try again instead of skipping forever.
  cached.failedAt = Date.now() - 61 * 1000
  index.note({ pool, ws: WS, mirrorDir: MIRROR })
  await sleep(40)
  assert.equal(counter.calls, 2, 'a stale failure must be retried')
})

test('a completed scan is still reused without re-scanning', async () => {
  const index = createInstructionIndex()
  const counter = { calls: 0 }
  const pool = failingPool(counter)
  index._cache.set(MIRROR, { scannedAt: Date.now(), files: [] })

  index.note({ pool, ws: WS, mirrorDir: MIRROR })
  await sleep(40)
  assert.equal(counter.calls, 0, 'a cached index must not trigger a new scan')
})

test('a failed root listing retries even when opening SFTP succeeded', async () => {
  const index = createInstructionIndex()
  let offline = true
  const pool = { sftp: async () => ({ readdir: async () => {
    if (offline) throw new Error('offline')
    return []
  } }) }
  const input = { pool, ws: WS, mirrorDir: MIRROR }
  assert.equal(await index.refresh(input), null)
  offline = false
  index._cache.get(MIRROR).failedAt -= 61000
  index.note(input)
  assert.deepEqual((await index.refresh(input)).files, [])
})
