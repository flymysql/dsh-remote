// Issue #491: createLocalWorkspacePool() has no pool.exec(), so calling
// listRemoteCheckouts() on a local non-Git root threw TypeError. Also,
// inspectRemoteGit() ran `git -C <repoPath> rev-parse` before pool.checkPath().

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createLocalWorkspacePool } from '../lib/local-workspace.js'
import { inspectRemoteGit, listRemoteCheckouts } from '../lib/remote-git.js'

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], {
  encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
})

test('listRemoteCheckouts discovers nested Git repos in a local non-Git workspace without pool.exec', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-local-git-491-'))
  try {
    const subA = path.join(dir, 'packages', 'alpha')
    const subB = path.join(dir, 'beta')
    mkdirSync(subA, { recursive: true })
    mkdirSync(subB, { recursive: true })
    for (const repo of [subA, subB]) {
      git(repo, 'init', '-q', '-b', 'main')
      writeFileSync(path.join(repo, 'README.md'), '# hi\n')
      git(repo, 'add', '--all')
      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init')
    }
    const pool = await createLocalWorkspacePool(dir)
    const res = await listRemoteCheckouts({ pool, ws: dir, bound: true })
    assert.equal(res.ok, true)
    assert.equal(res.available, true)
    const norm = (p) => (process.platform === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p)
    const found = res.entries.map((e) => norm(e.path)).sort()
    assert.deepEqual(found, [norm(realpathSync(subA)), norm(realpathSync(subB))].sort())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('inspectRemoteGit checks pool.checkPath BEFORE invoking git for a local workspace', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-local-git-491-fence-'))
  const outside = mkdtempSync(path.join(tmpdir(), 'dsh-local-git-491-out-'))
  try {
    const pool = await createLocalWorkspacePool(dir)
    let gitCalls = 0
    const origExecFile = pool.execFile
    pool.execFile = (...args) => {
      gitCalls += 1
      return origExecFile(...args)
    }
    await assert.rejects(
      () => inspectRemoteGit({ pool, ws: dir, bound: true }, { action: 'status', repoPath: outside }),
      (err) => err.httpStatus === 403 && err.code === 'LOCAL_WORKSPACE_PATH',
    )
    assert.equal(gitCalls, 0, 'git must not be spawned on an unchecked foreign repoPath')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
