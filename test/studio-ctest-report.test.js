import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posix, project, report } from './harness/ctest-project.js'

// Each case launches a real supervisor. Keep workspaces and watchdogs
// independent so a slow case cannot consume another case's timeout.
for (const [name, script] of [
  ['summary', 'echo "100% tests passed"'],
  ['partial', 'echo \'<testsuite tests="1"/>\' > results.xml'],
  ['unknown', 'echo \'<testsuite tests="1"><testcase name="x" status="other"/></testsuite>\' > results.xml'],
  ['link', 'ln -s src/CMakeLists.txt results.xml'],
  ['changed', `echo '${report}' > results.xml; echo x >> src/CMakeLists.txt`],
  ['bad-exit', `echo '${report}' > results.xml; exit 2`],
]) {
  test(`CTest rejects untrusted case data and removes the copy (${name})`, posix, async t => {
    const { start, finish, tool } = project(t)
    tool('ctest', script)
    start(name)
    assert.equal((await finish(name)).tests, null, name)
  })
}
