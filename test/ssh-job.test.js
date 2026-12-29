import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sshRecipe, recipeStatus, remoteRecipeStatus } from '../lib/engine/core/ssh-recipe.js'
import { jobResult } from '../lib/engine/core/ssh-job.js'

const posix = { skip: process.platform === 'win32', timeout: 30000 }
const invalid = { code: 'BUNDLE_PLAN_INVALID' }

function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'ssh-task-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: home, stdio: 'ignore' })
  git('init', '-q')
  const target = { transport: 'ssh', machineRef: 'dev', sourceRoot: home }
  const recipe = { id: 'test', argv: ['sh', 'run.sh'], cwd: home, expectExit: 7, confirmed: false }
  const execFile = (file, args, options) => execFileSync('/bin/sh', ['-s'], {
    ...options, env: { HOME: home, SSH_CONNECTION: '127.0.0.1 321 127.0.0.1 22' },
  })
  const run = extra => sshRecipe({ home, target, recipe, execFile, background: true, artifact: 'report', ...extra })
  const read = (id, options) => remoteRecipeStatus(id, { home, execFile, ...options })
  async function wait(id, options) {
    for (let i = 0; i < 20; i++) {
      const r = read(id, options)
      if (!['RUNNING', 'STOPPING'].includes(r.status)) return r
      await sleep(100)
    }
    assert.fail('no terminal status')
  }
  return { home, git, execFile, run, read, wait }
}

test('recover a detached SSH task after losing its launch reply without a second dispatch', posix, async t => {
  const { home, git, execFile, run, read, wait } = fixture(t)
  writeFileSync(path.join(home, 'run.sh'), 'echo once >> count; echo done; echo result > report; exit 7')
  for (const artifact of ['../file', '.git/config', '/absolute', 'a//file']) {
    assert.throws(() => run({ artifact }), invalid)
  }
  const { planId } = run()
  assert.throws(() => read(planId), invalid)
  assert.throws(() => run({ planId, artifact: 'other' }), invalid)
  const lost = run({ planId, execFile(...args) {
    const reply = execFile(...args)
    if (args[2].timeout === 30000) throw Error('lost reply')
    return reply
  } })
  assert.equal(lost.status, 'UNCONFIRMED')
  assert.throws(() => run({ planId }), invalid)
  const out = path.join(home, 'copy')
  const result = await wait(planId, { tail: true, out })
  assert.equal(result.status, 'VERIFIED')
  assert.equal(result.exitCode, 7)
  assert.equal(result.tail, 'done\n')
  assert.equal(result.artifact.saved, true)
  assert.equal(readFileSync(out, 'utf8'), 'result\n')
  assert.throws(() => read(planId, { out }), { code: 'EEXIST' })
  assert.equal(read(planId).tail, undefined)
  assert.equal(readFileSync(path.join(home, 'count'), 'utf8'), 'once\n')
  rmSync(path.join(home, 'report'))
  symlinkSync(out, path.join(home, 'report'))
  assert.equal(read(planId).artifact.available, false)
  git('symbolic-ref', 'HEAD', 'refs/heads/different')
  assert.equal(read(planId).status, 'TARGET_CHANGED')
  assert.equal(recipeStatus(planId, home).status, 'VERIFIED')
})

test('remote cancellation rechecks task identity and never replays a task', posix, async t => {
  const { home, run, read, wait } = fixture(t)
  writeFileSync(path.join(home, 'run.sh'), 'sleep 12; touch unexpected')
  const { planId } = run()
  assert.equal(run({ planId }).status, 'RUNNING')
  assert.equal(recipeStatus(planId, home).status, 'RUNNING')
  assert.equal(read(planId, { cancel: true }).status, 'STOPPING')
  assert.equal(recipeStatus(planId, home).status, 'STOPPING')
  assert.equal((await wait(planId)).status, 'CANCELLED')
  assert.equal(recipeStatus(planId, home).status, 'CANCELLED')
  assert.equal(read(planId, { cancel: true }).status, 'CANCELLED')
  assert.ok(!existsSync(path.join(home, 'unexpected')))
})

test('background dispatch persists TARGET_CHANGED and propagates local artifact write errors', posix, async t => {
  const { home, execFile, run, read, wait } = fixture(t)
  writeFileSync(path.join(home, 'run.sh'), 'echo ok > report; exit 7')
  const { planId } = run()
  const drifted = run({ planId, execFile(...args) {
    if (args[2].timeout === 30000) return 'changed\n'
    return execFile(...args)
  } })
  assert.equal(drifted.status, 'TARGET_CHANGED')
  assert.equal(recipeStatus(planId, home).status, 'TARGET_CHANGED')
  const second = run()
  run({ planId: second.planId })
  assert.equal((await wait(second.planId)).status, 'VERIFIED')
  assert.throws(() => read(second.planId, { out: path.join(home, 'missing', 'report') }), { code: 'ENOENT' })
})

test('only explicit tail requests return text and detected credentials suppress the whole tail', () => {
  const chunk = Buffer.from('output ghp_' + 'a'.repeat(32)).toString('base64')
  const reply = JSON.stringify({ status: 'failed', code: 2, chunk })
  assert.deepEqual(jobResult(reply, {}, {}), { status: 'FAILED', exitCode: 2 })
  assert.equal(jobResult(reply, {}, { tail: true }).tail, '[redacted]')
  assert.equal(jobResult('{"status":"unknown","code":0}', { expectExit: 0 }, {}).status, 'UNCONFIRMED')
})
