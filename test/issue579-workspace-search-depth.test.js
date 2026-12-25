// Issue #579 — workspace search stability.
//
// Two defects are pinned here:
//
//   1. The walk used `job.truncated` as its stop signal, so the FIRST branch
//      that reached `maxDepth` set it and ended the WHOLE breadth-first walk:
//      the rest of that directory's entries, every queued sibling branch and
//      every not-yet-visited directory were dropped. A depth cut must prune
//      one branch, not the search.
//   2. A content search queued every non-directory entry for reading without
//      checking `isFile()`, so a FIFO/device was opened with `readPartial`:
//      the read waits for a writer that never comes until the operation times
//      out, and that timeout marks the SHARED SFTP channel dead for every
//      session on the pool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WorkspaceSearches } from '../lib/workspace-search.js'

const dir = name => ({ filename: name, attrs: { isDirectory: () => true, size: 0 } })
const file = (name, size = 20) => ({ filename: name, attrs: { isDirectory: () => false, size } })
const binding = (sftp, ws = '/project') => ({ bound: true, host: 'fixture', port: 22, username: 'dev', ws, pool: { sftp: async () => sftp } })
const finish = async (manager, start) => { const job = manager.jobs.get(start.id); await job.promise; return manager.get(job.owner, job.id) }

test('a branch reaching maxDepth does not abort the rest of the walk', async () => {
  const tree = {
    '/project': [dir('deep'), dir('later'), file('match-root.txt')],
    '/project/deep': [dir('sub'), file('match-deep.txt')],
    '/project/deep/sub': [file('match-sub.txt')],
    '/project/later': [file('match-later.txt')],
  }
  const visits = []
  const sftp = { readdir: async p => { visits.push(p); return tree[p] || [] } }
  const manager = new WorkspaceSearches({ maxDepth: 1 })
  const result = await finish(manager, manager.start('a', binding(sftp), { query: 'match' }))
  // Before the fix the depth cut inside /project/deep stopped everything that
  // had not run yet: the queued sibling /project/later and the remaining entry
  // of /project/deep itself never produced a result.
  assert.deepEqual(result.results.map(r => r.relative).sort(),
    ['deep/match-deep.txt', 'later/match-later.txt', 'match-root.txt'])
  assert.ok(visits.includes('/project/later'), 'the queued sibling branch is still visited')
  assert.equal(visits.includes('/project/deep/sub'), false, 'the too-deep branch itself is pruned')
  // Dropped depth is still reported honestly.
  assert.equal(result.truncated, true)
  assert.equal(result.reason, 'depth')
  assert.equal(result.status, 'partial')
  manager.dispose()
})

test('content matches in other branches survive a depth cut', async () => {
  const tree = {
    '/project': [dir('deep'), dir('later')],
    '/project/deep': [dir('sub'), file('needle-deep.txt', 10)],
    '/project/deep/sub': [file('needle-sub.txt', 10)],
    '/project/later': [file('needle-later.txt', 10)],
  }
  const sftp = {
    readdir: async p => tree[p] || [],
    readPartial: async p => Buffer.from('needle ' + p),
  }
  const manager = new WorkspaceSearches({ maxDepth: 1 })
  const result = await finish(manager, manager.start('a', binding(sftp), { query: 'needle', mode: 'content' }))
  assert.deepEqual(result.results.map(r => r.relative).sort(),
    ['deep/needle-deep.txt', 'later/needle-later.txt'])
  assert.equal(result.truncated, true)
  manager.dispose()
})

test('content search never opens a FIFO advertised by readdir attrs', async () => {
  const opened = []
  const fifo = { filename: 'fifo', attrs: { size: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false } }
  const regular = { filename: 'plain.txt', attrs: { size: 12, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false } }
  const sftp = {
    readdir: async () => [fifo, regular],
    readPartial: async p => { opened.push(p); return Buffer.from('needle in plain.txt') },
  }
  const manager = new WorkspaceSearches()
  const result = await finish(manager, manager.start('a', binding(sftp), { query: 'needle', mode: 'content' }))
  assert.deepEqual(opened, ['/project/plain.txt'], 'only the regular file is opened')
  assert.deepEqual(result.results.map(r => r.relative), ['plain.txt'])
  assert.equal(result.skipped, 1, 'the FIFO is skipped, not read')
  assert.equal(result.status, 'completed')
  assert.equal(result.errors, 0)
  manager.dispose()
})

test('content search skips a special file found through the stat fallback', async () => {
  const opened = []
  // readdir attrs without a size force the per-file stat before reading; the
  // stat then reveals a device, which must not be opened either.
  const sftp = {
    readdir: async () => [{ filename: 'dev', attrs: { isDirectory: () => false } }],
    stat: async () => ({ size: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false }),
    readPartial: async p => { opened.push(p); return Buffer.from('needle') },
  }
  const manager = new WorkspaceSearches()
  const result = await finish(manager, manager.start('a', binding(sftp), { query: 'needle', mode: 'content' }))
  assert.deepEqual(opened, [], 'the special file is never opened')
  assert.equal(result.skipped, 1)
  assert.equal(result.status, 'completed')
  manager.dispose()
})

test('hitting maxResults on a maxDepth directory preserves reason "results" instead of overwriting with "depth"', async () => {
  const sftp = {
    readdir: async () => [dir('hit-1'), dir('hit-2')],
  }
  const manager = new WorkspaceSearches({ maxDepth: 0, maxResults: 1 })
  const result = await finish(manager, manager.start('a', binding(sftp), { query: 'hit', mode: 'directories' }))
  assert.equal(result.results.length, 1)
  assert.equal(result.truncated, true)
  assert.equal(result.reason, 'results')
  manager.dispose()
})
