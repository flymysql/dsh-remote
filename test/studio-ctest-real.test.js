import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkRealFixture } from './harness/ctest-evidence.js'
import { posix, project } from './harness/ctest-project.js'

const installed = spawnSync('ctest', ['--version'], { encoding: 'utf8' }).stdout?.match(/ctest version (\d+)\.(\d+)/)
const hasTools = installed && (+installed[1] > 3 || +installed[1] === 3 && +installed[2] >= 21) &&
  spawnSync('cmake', ['--version']).status === 0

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
