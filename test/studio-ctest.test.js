import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { workerSource } from '../lib/studio-worker.js'

const posix = { skip: process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0, timeout: 45000 }
const installed = spawnSync('ctest', ['--version'], { encoding: 'utf8' }).stdout?.match(/ctest version (\d+)\.(\d+)/)
const hasTools = installed && (+installed[1] > 3 || +installed[1] === 3 && +installed[2] >= 21) &&
  spawnSync('cmake', ['--version']).status === 0

function project(t, real = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio ctest-')))
  const cwd = join(home, "checkout ' #")
  const tools = join(home, 'tools')
  const state = join(home, '.dsh-remote-studio')
  mkdirSync(cwd)
  mkdirSync(tools)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { PATH: (real ? '' : tools + ':') + process.env.PATH, HOME: home, FAKE_PROVIDER_TOKEN: 'do-not-forward' }
  const write = (name, data) => writeFileSync(join(cwd, name), data)
  write('CMakeLists.txt', 'cmake_minimum_required(VERSION 3.21)\nproject(fixture NONE)\nenable_testing()\n')
  const tool = (name, script) => writeFileSync(join(tools, name), '#!/bin/sh\nset -eu\n' + script, { mode: 0o755 })
  if (!real) {
    tool('cmake', 'test -z "${FAKE_PROVIDER_TOKEN:-}"\ntest -f src/CMakeLists.txt\nmkdir -p build\n')
    tool('ctest', 'exit 0')
  }
  function run(op, params = {}, scope = 'session-a', hook = '') {
    const input = workerSource({ op, scope, ...params })
    const output = execFileSync('python3', ['-I', '-'], {
      cwd, env, stdio: 'pipe', timeout: 10000, input: hook ? input.replace('def dispatch(req):', hook + '\ndef dispatch(req):') : input,
      encoding: 'utf8',
    })
    const result = JSON.parse(output)
    if (!result.ok) throw Object.assign(new Error(result.error), { replan: result.replan })
    return result
  }
  const start = (id, opts) => run('ctestStart', { jobId: id, digest: run('ctestPlan').digest, ...opts })
  async function finish(id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = run('ctestReview', { id })
      if (result.job && !['starting', 'running', 'stopping'].includes(result.job.status)) {
        const directory = join(state, readdirSync(state)[0], 'jobs', id)
        assert.equal(existsSync(join(directory, 'check')), false, 'private build and source must be gone')
        return result
      }
      await sleep(100)
    }
    throw new Error('CTest task did not finish')
  }
  return { home, cwd, state, tools, write, tool, run, start, finish }
}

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

const report = '<testsuite tests="1"><testcase name="safe" status="run"/></testsuite>'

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

test('CTest requires fresh, complete case data and cleans up cancelled or changed copies', posix, async t => {
  const { run, start, finish, tool } = project(t)
  for (const [name, script] of [
    ['summary', 'echo "100% tests passed"'],
    ['partial', 'echo \'<testsuite tests="1"/>\' > results.xml'],
    ['unknown', 'echo \'<testsuite tests="1"><testcase name="x" status="other"/></testsuite>\' > results.xml'],
    ['link', 'ln -s src/CMakeLists.txt results.xml'],
    ['changed', `echo '${report}' > results.xml; echo x >> src/CMakeLists.txt`],
    ['bad-exit', `echo '${report}' > results.xml; exit 2`],
  ]) {
    tool('ctest', script)
    start(name)
    assert.equal((await finish(name)).tests, null, name)
  }
  tool('ctest', 'sleep 25')
  start('cancel')
  run('cancel', { id: 'cancel' })
  const cancelled = await finish('cancel')
  assert.equal(cancelled.job.status, 'cancelled')
  assert.equal(cancelled.tests, null)
})

// The worker removes the build copy on exit. Keep a small, redacted account
// of the disposable fixture in the test log before the after-hook removes HOME.
function ctestEvidence({ state, home }) {
  const safe = value => String(value).split(home).join('<fixture>')
    .replace(/(?:\b(?:authorization|[\w-]*(?:password|token|secret|api[_-]?key))\s*[:=]\s*)[^\r\n]*/gi, '[redacted]')
    .replaceAll('do-not-forward', '[redacted]').slice(-4096)
  const read = (dir, name) => {
    try {
      const path = join(dir, name)
      const stat = lstatSync(path)
      return stat.isFile() && stat.size <= 65536 ? readFileSync(path, 'utf8') : ''
    } catch { return '' }
  }
  const jobs = []
  for (const scope of existsSync(state) ? readdirSync(state) : []) {
    const root = join(state, scope, 'jobs')
    if (!existsSync(root)) continue
    for (const id of readdirSync(root).sort()) {
      const dir = join(root, id)
      if (!lstatSync(dir).isDirectory()) continue
      const progress = read(dir, 'progress')
      const receipt = {}
      try {
        const json = JSON.parse(progress)
        for (const k of ['status', 'exitCode', 'heartbeat', 'started', 'tests', 'bytes', 'truncated', 'error']) {
          if (json[k] !== undefined) receipt[k] = k === 'error' ? safe(json[k]) : json[k]
        }
      } catch { receipt.unreadable = true }
      jobs.push({ id, ...receipt, failure: safe(read(dir, 'failure')), output: safe(read(dir, 'output')) })
    }
  }
  const versions = Object.fromEntries(['cmake', 'ctest', 'python3'].map(bin => [bin,
    spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 2000 }).stdout?.split('\n')[0]]))
  return { platform: process.platform, arch: process.arch, versions, jobs }
}

async function checkRealFixture(t, fixture, check) {
  try {
    await check(fixture)
  } catch (error) {
    try {
      t.diagnostic('CTest fixture failure ' + JSON.stringify(ctestEvidence(fixture)))
    } catch (diagnosticError) {
      t.diagnostic('Could not collect CTest evidence (' + (diagnosticError.code || 'invalid fixture') + ')')
    }
    throw error
  }
}

test('a failing fixture reports redacted worker evidence before cleanup and keeps the original error', posix, async t => {
  const fixture = project(t)
  fixture.tool('ctest', 'echo fixture-marker; echo "API_KEY=do-not-forward"; exit 9')
  fixture.start('broken')
  const result = await fixture.finish('broken')
  assert.equal(result.job.status, 'failed')
  const messages = []
  const failure = new Error('expected failure')
  await assert.rejects(checkRealFixture({ diagnostic: text => messages.push(text) }, fixture,
    () => { throw failure }), error => error === failure)
  assert.equal(messages.length, 1)
  assert.doesNotMatch(messages[0], /do-not-forward|API_KEY/)
  assert.ok(!messages[0].includes(fixture.home))
  const data = JSON.parse(messages[0].slice('CTest fixture failure '.length))
  assert.equal(data.jobs[0].id, 'broken')
  assert.equal(data.jobs[0].exitCode, 9)
  assert.match(data.jobs[0].output, /fixture-marker/)
  assert.match(data.versions.python3, /Python/)
})

test('real CMake/CTest distinguishes pass, fail, skip, disabled, zero tests and invalid configurations',
  { ...posix, skip: posix.skip || !hasTools }, async t => {
    await checkRealFixture(t, project(t, true), async ({ cwd, write, start, finish }) => {
      const base = readFileSync(join(cwd, 'CMakeLists.txt'), 'utf8')
      const pass = 'add_test(NAME yes COMMAND "${CMAKE_COMMAND}" -E true)\n'
      start('empty')
      const empty = await finish('empty')
      assert.notEqual(empty.job.status, 'succeeded')
      assert.ok(!empty.tests?.total)
      write('CMakeLists.txt', base + pass)
      start('pass')
      const first = await finish('pass')
      assert.equal(first.current, true)
      assert.equal(first.job.status, 'succeeded')
      assert.deepEqual(first.tests, { total: 1, passed: 1, failed: 0, skipped: 0 })
      write('CMakeLists.txt', base + pass + [
        'add_test(NAME no COMMAND "${CMAKE_COMMAND}" -E false)',
        'add_test(NAME skipped COMMAND "${CMAKE_COMMAND}" -E false)',
        'set_tests_properties(skipped PROPERTIES SKIP_RETURN_CODE 1)',
        'add_test(NAME disabled COMMAND "${CMAKE_COMMAND}" -E true)',
        'set_tests_properties(disabled PROPERTIES DISABLED TRUE)',
      ].join('\n'))
      start('mixed')
      const mixed = await finish('mixed')
      assert.equal(mixed.job.status, 'failed')
      assert.deepEqual(mixed.tests, { total: 4, passed: 1, failed: 1, skipped: 2 })
      write('CMakeLists.txt', base + 'invalid_command()')
      start('invalid')
      const invalid = await finish('invalid')
      assert.equal(invalid.job.status, 'failed')
      assert.equal(invalid.tests, null)
    })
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
