import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { posix, project, report } from './harness/ctest-project.js'

test('CTest plan and lookup are read only, hash untracked bytes, and refuse unsafe inputs', posix, t => {
  const { cwd, state, home, write, tool, run } = project(t)
  tool('cmake', 'touch "$HOME/executed"')
  assert.equal(run('ctestReview').job, null)
  write('untouched', 'one')
  mkdirSync(join(cwd, 'build'))
  mkdirSync(join(cwd, '.git'))
  const plan = run('ctestPlan')
  assert.equal(plan.files, 2)
  assert.match(plan.command, /^cmake -S src -B build && cmake --build build && ctest --test-dir build .*--output-junit/)
  write('.git/index', 'ignore')
  write('build/old-cache', 'ignore')
  assert.equal(run('ctestPlan').digest, plan.digest)
  assert.equal(existsSync(state), false)
  write('untouched', 'two')
  assert.notEqual(run('ctestPlan').digest, plan.digest)
  assert.throws(() => run('ctestStart', { jobId: 'stale', digest: plan.digest }), /inputs changed/)
  assert.equal(existsSync(join(home, 'executed')), false)
  symlinkSync(home, join(cwd, 'link'))
  assert.throws(() => run('ctestPlan'), /links/)
  rmSync(join(cwd, 'link'))
  linkSync(join(cwd, 'untouched'), join(cwd, 'another'))
  assert.throws(() => run('ctestPlan'), /links/)
  rmSync(join(cwd, 'another'))
  write('.env.local', 'do not include')
  assert.throws(() => run('ctestPlan'), /Sensitive/)
  rmSync(join(cwd, '.env.local'))
  truncateSync(join(cwd, 'untouched'), 16 * 1024 * 1024)
  assert.throws(() => run('ctestPlan'), /16 MiB/)
})

test('CTest jobs bind one reviewed snapshot, survive reconnect, and cannot be faked by ordinary launch', posix, async t => {
  const { home, cwd, write, tool, run, start, finish } = project(t)
  write('untracked', 'original')
  tool('ctest', `test "$(cat src/untracked)" = original
echo start >> "$HOME/count"
sleep 0.5
echo '${report}' > results.xml`)
  const job = start('verified', { command: 'touch BAD', container: 'ignored', directory: '/' })
  assert.equal(job.kind, 'task')
  assert.equal(job.container, null)
  assert.equal(run('ctestReview', {}, 'session-b').job, null)
  assert.equal(run('ctestReview', { id: 'not-found' }).job, null)
  for (let i = 0; i < 100 && !existsSync(join(home, 'count')); i++) await sleep(50)
  assert.ok(existsSync(join(home, 'count')), 'supervisor has started testing the private copy')
  write('untracked', 'new value')
  const replay = run('ctestStart', { jobId: job.id, digest: job.ctest.digest })
  assert.equal(replay.created, job.created)
  const result = await finish(job.id)
  assert.equal(result.current, false)
  assert.equal(result.job.status, 'succeeded')
  assert.deepEqual(result.tests, { total: 1, passed: 1, failed: 0, skipped: 0 })
  assert.equal(readFileSync(join(home, 'count'), 'utf8'), 'start\n')
  assert.equal(existsSync(join(cwd, 'build')), false)
  assert.equal(existsSync(join(cwd, 'BAD')), false)
  write('untracked', 'original')
  assert.equal(run('ctestReview').current, true)
  write('.env', 'new secret')
  assert.equal(run('ctestReview').current, null)
  const regular = run('launch', { jobId: 'normal', label: 'CTest', command: 'echo passed', ctest: job.ctest })
  assert.equal(regular.ctest, undefined)
  assert.equal(run('ctestReview', { id: regular.id }).job, null)
  assert.equal(run('ctestReview').job.id, job.id)
  assert.throws(() => run('ctestStart', { jobId: regular.id, digest: job.ctest.digest }), /identity mismatch/)
})

test('CTest cancellation removes the private copy and leaves no test results', posix, async t => {
  const { run, start, finish, tool } = project(t)
  tool('ctest', 'sleep 25')
  start('cancel')
  run('cancel', { id: 'cancel' })
  const cancelled = await finish('cancel')
  assert.equal(cancelled.job.status, 'cancelled')
  assert.equal(cancelled.tests, null)
})

// Deterministic worker-only hooks keep timing-sensitive races off the clock.
test('CTest catches an in-place edit to an earlier nested input while scanning later files', posix, async t => {
  const { run, cwd, start, finish, tool, write } = project(t)
  mkdirSync(join(cwd, 'earlier'))
  write('earlier/data', 'original')
  write('z', 'last input')
  tool('ctest', `echo '${report}' > results.xml`)
  const job = start('baseline')
  assert.equal((await finish(job.id)).current, true)
  const modifyEarlier = `
original_stat = os.stat
def stat_during_scan(path, *args, **kwargs):
    if path == "z" and kwargs.get("dir_fd") is not None:
        os.stat = original_stat
        with open("earlier/data", "a") as stream:
            stream.write("!")
    return original_stat(path, *args, **kwargs)
os.stat = stat_during_scan
`
  const raced = run('ctestReview', { id: job.id }, 'session-a', modifyEarlier)
  assert.equal(raced.current, null)
  assert.equal(run('ctestReview').current, false)
  const { digest } = run('ctestPlan')
  assert.throws(() => run('ctestStart', { jobId: 'stale', digest }, 'session-a', modifyEarlier),
    { message: /inputs changed/, replan: true })
  assert.equal(run('ctestReview', { id: 'stale' }).job, null)
})

test('CTest supervisor alone creates the copy and rechecks approval after SSH handoff', posix, async t => {
  const { state, home, run, finish, tool } = project(t)
  tool('cmake', 'touch "$HOME/executed"')
  const { digest } = run('ctestPlan')
  const hook = line => `
original_popen = subprocess.Popen
def interrupt_at_handoff(argv, **kwargs):
    if MONITOR in argv:
        ${line}
    return original_popen(argv, **kwargs)
subprocess.Popen = interrupt_at_handoff
`
  // SSH process disappears before any monitor can clean up. A partial source
  // copy would otherwise survive forever in an unconfirmed job directory.
  assert.throws(() => run('ctestStart', { jobId: 'lost', digest }, 'session-a', hook('os._exit(9)')), { status: 9 })
  const task = join(state, readdirSync(state)[0], 'jobs', 'lost')
  assert.deepEqual(readdirSync(task), ['meta'])
  const job = run('ctestStart', { jobId: 'handoff', digest }, 'session-a', hook('Path("late.c").write_text("edit")'))
  assert.equal(job.replan, undefined)
  const result = await finish(job.id)
  assert.equal(result.job.status, 'failed')
  assert.match(result.job.error, /inputs changed/)
  assert.equal(result.tests, null)
  assert.equal(existsSync(join(home, 'executed')), false)
})
