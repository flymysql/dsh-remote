// Issue #580 — ManualStudio's compiler-log jump.
//
// The log panel turns `path:line:col: error:` lines into buttons that open the
// file. A compiler may print an ABSOLUTE path (GCC/MSVC do for files outside the
// build dir); the old handler unconditionally prefixed `info.workspace + '/'`,
// producing `/srv/app/srv/app/x.c` and a 404 instead of the file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function studioDiagnosticPath(workspace, path) {')
const end = source.indexOf('    const studioTargets = new Map()')

/** The pure path decision `jump()` uses, lifted out of the bundle. */
const diagnosticPath = new Function(source.slice(start, end) + '\nreturn studioDiagnosticPath')()

test('the helper is reachable as a named function', () => {
  assert.ok(start > 0 && end > start, 'studioDiagnosticPath exists in lib/client.js')
  assert.equal(typeof diagnosticPath, 'function')
})

test('a relative diagnostic is joined onto the workspace once', () => {
  assert.equal(diagnosticPath('/srv/app', 'src/main.c'), '/srv/app/src/main.c')
  assert.equal(diagnosticPath('/srv/app/', 'src/main.c'), '/srv/app/src/main.c')
  assert.equal(diagnosticPath('/', 'src/main.c'), '/src/main.c')
  assert.equal(diagnosticPath('C:\\', 'src\\main.c'), 'C:\\src\\main.c')
})

test('an absolute diagnostic is kept as written instead of being prefixed again', () => {
  // This is the reported defect: the compiler named the file itself.
  assert.equal(diagnosticPath('/srv/app', '/srv/app/src/main.c'), '/srv/app/src/main.c')
  assert.equal(diagnosticPath('/srv/app', '/usr/include/stdio.h'), '/usr/include/stdio.h')
  assert.equal(diagnosticPath('/srv/app', '/build/gen/parser.c'), '/build/gen/parser.c')
})

test('a Windows remote keeps drive-absolute diagnostics and its own separator', () => {
  assert.equal(diagnosticPath('D:\\srv\\app', 'C:\\build\\gen.c'), 'C:\\build\\gen.c')
  assert.equal(diagnosticPath('D:\\srv\\app', 'src\\main.c'), 'D:\\srv\\app\\src\\main.c')
})

test('a path already rooted at the workspace is not duplicated', () => {
  assert.equal(diagnosticPath('/srv/app', '/srv/app/src/main.c'), '/srv/app/src/main.c')
  assert.equal(diagnosticPath('/srv/app', 'srv/app/src/main.c'), '/srv/app/srv/app/src/main.c')
})

test('a missing workspace leaves the diagnostic untouched (no leading slash invented)', () => {
  assert.equal(diagnosticPath('', 'src/main.c'), 'src/main.c')
  assert.equal(diagnosticPath(null, 'src/main.c'), 'src/main.c')
  assert.equal(diagnosticPath('/srv/app', ''), '')
})

test('the log panel jump uses this helper', () => {
  const jump = source.slice(source.indexOf('      const jump = (path, line) =>'), source.indexOf('      const showLog = (id, flow = false) =>'))
  assert.match(jump, /studioDiagnosticPath\(/, 'jump() must not concatenate the workspace by hand')
})
