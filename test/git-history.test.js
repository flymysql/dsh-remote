// Git history: paginated graph listing, topology order, and one-commit details.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { inspectRemoteGit } from '../lib/remote-git.js'
import { SshPool } from '../lib/pool.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], {
  encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
})

async function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-git-history-'))
  git(directory, 'init', '-q', '-b', 'main')
  const commit = (file, content, message) => {
    fs.writeFileSync(path.join(directory, file), content)
    git(directory, 'add', '--all')
    git(directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message)
  }
  commit('a.txt', 'one\n', 'root commit')
  commit('b.txt', 'two\n', 'main: add b')
  git(directory, 'checkout', '-q', '-b', 'feature')
  commit('c.txt', 'three\n', 'feature: add c')
  git(directory, 'checkout', '-q', 'main')
  commit('d.txt', 'four\n', 'main: add d')
  git(directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'merge', '--no-ff', '-m', 'merge feature', 'feature')
  const server = await startDiskWorkspace(directory)
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only', hostKeyMode: 'off', connectTimeoutMs: 5000, commandTimeoutMs: 5000, maxOutputChars: 40000 })
  t.after(async () => { pool.close(); await server.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  return { root: directory, pool, binding: { pool, ws: directory, bound: true } }
}

test('history graph pages with skip/hasMore and lists every parent after its child', { skip: process.platform === 'win32' }, async (t) => {
  const { binding } = await setup(t)
  const first = await inspectRemoteGit(binding, { action: 'graph', count: 2 })
  assert.equal(first.entries.length, 2)
  assert.equal(first.hasMore, true)
  assert.equal(first.skip, 0)
  const second = await inspectRemoteGit(binding, { action: 'graph', count: 2, skip: 2 })
  assert.equal(second.entries.length, 2)
  assert.equal(second.skip, 2)
  const all = await inspectRemoteGit(binding, { action: 'graph', count: 50 })
  assert.equal(all.entries.length, 5)
  assert.equal(all.hasMore, false)
  assert.deepEqual([...first.entries, ...second.entries].map(e => e.hashFull), all.entries.slice(0, 4).map(e => e.hashFull),
    'skip pages continue the same topological list')
  const index = new Map(all.entries.map((entry, i) => [entry.hashFull, i]))
  for (const entry of all.entries) {
    for (const parent of entry.parents) {
      if (index.has(parent)) assert.ok(index.get(parent) > index.get(entry.hashFull),
        `parent ${parent.slice(0, 8)} is listed after child ${entry.hashFull.slice(0, 8)}`)
    }
  }
  assert.ok(all.entries[0].parents.length === 2, 'the merge commit leads the history')
})

test('action=commit returns metadata, changed files and patch for a regular commit', { skip: process.platform === 'win32' }, async (t) => {
  const { binding } = await setup(t)
  const all = await inspectRemoteGit(binding, { action: 'graph', count: 50 })
  const entry = all.entries.find(e => e.subject === 'main: add b')
  assert.ok(entry, 'the fixture commit is in the history')
  const detail = await inspectRemoteGit(binding, { action: 'commit', hash: entry.hash })
  assert.equal(detail.ok, true)
  assert.equal(detail.commit.hashFull, entry.hashFull)
  assert.equal(detail.commit.subject, 'main: add b')
  assert.equal(detail.commit.author, 'fixture')
  assert.equal(detail.commit.parents.length, 1)
  assert.deepEqual(detail.files.map(f => [f.path, f.status]), [['b.txt', 'A']])
  assert.match(detail.patch, /diff --git a\/b\.txt b\/b\.txt/)
  assert.match(detail.patch, /\+two/)
  assert.equal(detail.firstParentDiff, false)
  assert.equal(detail.truncated, false)
})

test('action=commit handles root commits and merge commits against the first parent', { skip: process.platform === 'win32' }, async (t) => {
  const { binding } = await setup(t)
  const all = await inspectRemoteGit(binding, { action: 'graph', count: 50 })
  const merge = all.entries.find(e => e.parents.length === 2)
  const merged = await inspectRemoteGit(binding, { action: 'commit', hash: merge.hash })
  assert.equal(merged.firstParentDiff, true)
  assert.ok(merged.files.some(f => f.path === 'c.txt' && f.status === 'A'), 'the feature side is diffed against the first parent')
  assert.ok(!merged.files.some(f => f.path === 'd.txt'), 'the first parent own change is not part of the merge diff')

  const root = all.entries.find(e => e.parents.length === 0)
  const rootDetail = await inspectRemoteGit(binding, { action: 'commit', hash: root.hash })
  assert.equal(rootDetail.commit.parents.length, 0)
  assert.ok(rootDetail.files.some(f => f.path === 'a.txt'), 'the root commit lists its initial file')
  assert.match(rootDetail.patch, /\+one/)
})

test('action=commit rejects a malformed hash and reports a missing commit', { skip: process.platform === 'win32' }, async (t) => {
  const { binding } = await setup(t)
  await assert.rejects(inspectRemoteGit(binding, { action: 'commit', hash: '--format=evil' }), e => e.httpStatus === 400)
  await assert.rejects(inspectRemoteGit(binding, { action: 'commit', hash: '' }), e => e.httpStatus === 400)
  await assert.rejects(inspectRemoteGit(binding, { action: 'commit', hash: 'deadbeefdeadbeef' }), e => e.httpStatus === 404)
})
