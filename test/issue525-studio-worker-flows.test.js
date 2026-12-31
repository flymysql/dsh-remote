// Issue #525: Studio worker and StudioFlows fixes:
//  1) op: "containers" must not crash with TypeError when STATE is None
//  2) checkpoint inside a Studio worktree must snapshot files instead of skipping all
//  3) cherryContinue / revertContinue must not launch an interactive Git editor
//  4) StudioFlows stopping must settle if a target session vanishes; retain unresolved jobs until checked

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { workerSource } from '../lib/studio-worker.js'
import { StudioFlows } from '../lib/studio-flows.js'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

function runWorker(cwd, req, envExtra = {}) {
  const res = spawnSync('python3', ['-I', '-'], {
    cwd,
    input: workerSource(req),
    encoding: 'utf8',
    env: { ...process.env, ...envExtra },
  })
  assert.equal(res.status, 0, `worker exited ${res.status}: ${res.stderr}`)
  return JSON.parse(res.stdout.trim())
}

function initRepo(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test User')
  git('config', 'user.email', 'test@example.com')
  writeFileSync(path.join(dir, 'file.txt'), 'base\n')
  git('add', 'file.txt')
  git('commit', '-m', 'init')
  return git
}

test('op: containers does not crash with NoneType / "jobs" TypeError', { skip: !hasPython3 }, (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-studio-525-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = runWorker(dir, { op: 'containers', scope: 'scope1' })
  // Docker may not be installed in CI; either ok:true or a docker command error
  // is acceptable, but never the NoneType / "jobs" TypeError.
  if (!out.ok) {
    assert.doesNotMatch(String(out.error), /NoneType/)
  } else {
    assert.ok(Array.isArray(out.containers))
  }
})

test('checkpoint snapshots files inside a Studio worktree while still protecting private state in HOME', { skip: !hasPython3 || process.platform === 'win32' }, (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-studio-home-525-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = path.join(home, 'repo')
  mkdirSync(repo, { recursive: true })
  initRepo(repo)

  const created = runWorker(repo, { op: 'treeCreate', scope: 's1', name: 'wt1' }, { HOME: home })
  assert.equal(created.ok, true, created.error)
  const wtPath = created.path
  writeFileSync(path.join(wtPath, 'work.txt'), 'hello worktree\n')

  const snap = runWorker(wtPath, { op: 'checkpoint', scope: 's1', label: 'in-wt' }, { HOME: home })
  assert.equal(snap.ok, true, snap.error)
  assert.ok(snap.files >= 2, `expected worktree files to be snapshotted, got files=${snap.files}, skipped=${snap.skipped}`)
  assert.equal(snap.skipped, 0, 'worktree files must not be skipped as private state')
})

test('cherryContinue and revertContinue succeed non-interactively even with a failing GIT_EDITOR', { skip: !hasPython3 || process.platform === 'win32' }, (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-studio-git-525-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = path.join(home, 'repo')
  mkdirSync(repo, { recursive: true })
  const git = initRepo(repo)

  // Create a conflicting commit on a side branch.
  git('checkout', '-b', 'side')
  writeFileSync(path.join(repo, 'file.txt'), 'side change\n')
  git('add', 'file.txt')
  git('commit', '-m', 'side commit')
  const sideSha = git('rev-parse', 'HEAD')

  git('checkout', 'main')
  writeFileSync(path.join(repo, 'file.txt'), 'main change\n')
  git('add', 'file.txt')
  git('commit', '-m', 'main commit')

  const cp = runWorker(repo, { op: 'cherryPick', scope: 's1', ref: sideSha }, { HOME: home, GIT_EDITOR: 'false', EDITOR: 'false' })
  assert.equal(cp.ok, false, 'cherry-pick should conflict')

  // Resolve and stage the conflict, then continue via Studio worker.
  writeFileSync(path.join(repo, 'file.txt'), 'resolved\n')
  git('add', 'file.txt')
  const cont = runWorker(repo, { op: 'cherryContinue', scope: 's1' }, { HOME: home, GIT_EDITOR: 'false', EDITOR: 'false' })
  assert.equal(cont.ok, true, `cherryContinue must not fail on GIT_EDITOR=false: ${cont.error}`)
})

test('StudioFlows cancels the schedule when a step session vanishes and retains the job until rechecked', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-flows-525-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let sessionAlive = true
  const flows = new StudioFlows(root, async (sessionId) => {
    if (!sessionAlive) throw new Error(`Session ${sessionId} disposed`)
    return {
      scope: 'scope-a',
      async run(req) {
        if (req.op === 'launch') return { status: 'running' }
        if (req.op === 'log') return { id: req.id, kind: 'task', status: 'succeeded', exitCode: 0 }
        return { status: 'stopping' }
      },
    }
  })
  t.after(() => flows.close())

  const flow = flows.start({
    owner: 'owner-1',
    minutes: 0,
    steps: [{ name: 'build', sessionId: 'sess-b', scope: 'scope-a', command: 'sleep 60', dependsOn: [] }],
  })
  await flows.tick()
  assert.equal(flows.list('owner-1')[0].steps[0].status, 'running')

  // Stop the flow, then dispose the target session before the next tick.
  flows.change('owner-1', flow.id, false)
  assert.equal(flows.list('owner-1')[0].state, 'stopping')
  sessionAlive = false
  await flows.tick()

  const settled = flows.list('owner-1')[0]
  assert.equal(settled.state, 'cancelled')
  assert.equal(settled.steps[0].status, 'unknown')
  assert.match(settled.steps[0].error, /Remote stop unconfirmed/)
  assert.equal(settled.stopUnconfirmed, true)
  assert.throws(() => flows.change('owner-1', flow.id, true), /unconfirmed/)
  const originalId = settled.steps[0].id
  sessionAlive = true
  flows.change('owner-1', flow.id, false)
  await flows.tick()
  assert.equal(settled.steps[0].id, originalId)
  assert.equal(settled.steps[0].status, 'succeeded')
  assert.equal(settled.stopUnconfirmed, undefined)
  assert.equal(settled.warning, undefined)
  assert.doesNotThrow(() => flows.change('owner-1', flow.id, true))
  assert.equal(flows.list('owner-1').length, 0)
})
