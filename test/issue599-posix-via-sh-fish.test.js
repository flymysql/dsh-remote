// Issue #599: posixViaSh() must not break out of single quotes on fish when
// the wrapped command contains backslashes (e.g. `\'` or trailing `\`).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { posixViaSh, quotePosix } = require('../lib/posix-shell.cjs')

test('#599: posixViaSh keeps plain single-quote wrapper when command has no backslashes', () => {
  const wrapped = posixViaSh("printf '%s' 'hello world'")
  assert.match(wrapped, /^sh -c '/)
  assert.ok(wrapped.endsWith("'"))
  assert.ok(wrapped.includes('hello world'))
})

test('#599: posixViaSh avoids backslashes inside outer single quotes for fish compatibility and executes identically in sh', () => {
  const payload = "printf '%s' " + quotePosix("dir\\name\\'tail\\")
  const wrapped = posixViaSh(payload)
  assert.match(wrapped, /^sh -c '/)
  assert.ok(wrapped.endsWith("'"))
  const inner = wrapped.slice("sh -c '".length, -1)
  assert.ok(!inner.includes('\\'), 'outer single-quoted wrapper must not contain backslashes that fish unescapes')
  assert.ok(!inner.includes("'"), 'outer single-quoted wrapper must not contain embedded single quotes')

  const out = execFileSync('sh', ['-c', wrapped], { encoding: 'utf8' })
  assert.equal(out, "dir\\name\\'tail\\")
})
