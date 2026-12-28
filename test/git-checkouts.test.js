// Issue #353: checkout discovery and repoPath-scoped Git inspection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { inspectRemoteGit, listRemoteCheckouts } from '../lib/remote-git.js'
import { SshPool } from '../lib/pool.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } })
const commit = (root, file, content, message) => {
  fs.writeFileSync(path.join(root, file), content)
  git(root, 'add', '--all')
  git(root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message)
}

async function setup(t) {
  // Parallel Node matrices must not share a sibling checkout or its cleanup.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkouts-'))
  const directory = path.join(base, 'main')
  const worktree = path.join(base, 'wt-feature')
  fs.mkdirSync(directory)
  git(directory, 'init', '-q', '-b', 'main')
  commit(directory, 'a.txt', 'one\n', 'first commit')
  git(directory, 'worktree', 'add', worktree, '-b', 'feature')
  const server = await startDiskWorkspace(directory)
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only', hostKeyMode: 'off', connectTimeoutMs: 5000, commandTimeoutMs: 5000, maxOutputChars: 40000 })
  t.after(async () => {
    pool.close(); await server.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  // macOS exposes /var as a symlink to /private/var. The remote `pwd` is
  // canonical, so compare against real paths rather than the mkdtemp spelling.
  return { root: fs.realpathSync(directory), worktree: fs.realpathSync(worktree), pool, binding: { pool, ws: directory, bound: true } }
}

test('#353: a repository and its worktrees are listed with one common object database', { skip: process.platform === 'win32' }, async (t) => {
  const { root, worktree, binding } = await setup(t)
  const result = await listRemoteCheckouts(binding)
  assert.equal(result.ok, true)
  assert.equal(result.available, true)
  assert.equal(result.entries.length, 2)
  const paths = result.entries.map((entry) => entry.path)
  assert.ok(paths.includes(root))
  assert.ok(paths.includes(worktree))
  assert.equal(result.entries[0].commonDir, result.entries[1].commonDir, 'worktrees share the main .git common dir')
  assert.ok(result.entries.some((entry) => entry.branch === 'main'))
  assert.ok(result.entries.some((entry) => entry.branch === 'feature'))
})

test('#353: a non-repository root finds nested independent repositories', { skip: process.platform === 'win32' }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkouts-nested-'))
  const nested = path.join(directory, 'vendor/demo')
  fs.mkdirSync(nested, { recursive: true })
  git(nested, 'init', '-q', '-b', 'main')
  commit(nested, 'readme.md', '# demo\n', 'nested initial')
  const server = await startDiskWorkspace(directory)
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only', hostKeyMode: 'off', connectTimeoutMs: 5000, commandTimeoutMs: 5000, maxOutputChars: 40000 })
  t.after(async () => { pool.close(); await server.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  const result = await listRemoteCheckouts({ pool, ws: directory, bound: true })
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].path, fs.realpathSync(nested))
})

test('#353: status/diff/graph honor repoPath instead of the workspace root', { skip: process.platform === 'win32' }, async (t) => {
  const { root, worktree, binding } = await setup(t)
  commit(worktree, 'feature.txt', 'feature\n', 'feature commit')
  fs.appendFileSync(path.join(worktree, 'feature.txt'), 'dirty\n')
  const status = await inspectRemoteGit(binding, { action: 'status', repoPath: worktree })
  assert.equal(status.repo, worktree)
  assert.ok(status.files.some((file) => file.path === 'feature.txt'), 'the worktree change is visible through repoPath')
  const graph = await inspectRemoteGit(binding, { action: 'graph', repoPath: worktree, count: 5 })
  assert.equal(graph.repo, worktree)
  assert.ok(graph.entries.some((entry) => entry.subject === 'feature commit'))
  const rootStatus = await inspectRemoteGit(binding, { action: 'status', repoPath: root })
  assert.ok(!rootStatus.files.some((file) => file.path === 'feature.txt'), 'the root view stays independent')
})
