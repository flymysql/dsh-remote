import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectRemoteGit } from '../lib/remote-git.js'

function makeRemoteBinding(worktreeListOut = '') {
  const calls = []
  const pool = {
    local: false,
    platform: 'linux',
    async detect() {},
    async exec(cmd) {
      calls.push(cmd)
      if (cmd.includes('worktree')) {
        return { code: 0, stdout: worktreeListOut, stderr: '' }
      }
      if (cmd.includes('--is-inside-work-tree')) {
        const target = cmd.includes('/srv/wt-feature') ? '/srv/wt-feature' : '/srv/app'
        return { code: 0, stdout: `${target}\n/srv/app/.git\ntrue\n`, stderr: '' }
      }
      if (cmd.includes('rev-parse')) {
        return { code: 0, stdout: '/srv/wt-feature\n\n', stderr: '' }
      }
      if (cmd.includes('status')) {
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  return { binding: { bound: true, pool, ws: '/srv/app' }, calls }
}

test('inspectRemoteGit refuses foreign repoPath outside the bound workspace and its worktrees', async () => {
  const { binding } = makeRemoteBinding('worktree /srv/app\nHEAD abc\nbranch refs/heads/main\n\n')
  await assert.rejects(
    () => inspectRemoteGit(binding, { action: 'status', repoPath: '/etc/other-repo' }),
    (err) => err.httpStatus === 403 && /worktrees/i.test(err.message),
  )
})

test('inspectRemoteGit allows a repoPath that belongs to a linked Git worktree of the workspace', async () => {
  const wt = [
    'worktree /srv/app',
    'HEAD 1111111',
    'branch refs/heads/main',
    '',
    'worktree /srv/wt-feature',
    'HEAD 2222222',
    'branch refs/heads/feature',
    '',
  ].join('\n')
  const { binding } = makeRemoteBinding(wt)
  const res = await inspectRemoteGit(binding, { action: 'status', repoPath: '/srv/wt-feature' })
  assert.equal(res.ok, true)
  assert.equal(res.available, true)
})
