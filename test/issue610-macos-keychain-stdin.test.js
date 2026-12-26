// Issue #610: macOS keychain saveSecret must feed the hex password over stdin
// via `security -i`, never as a CLI argument in argv, and safeReason must scrub hex too.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#610: saveSecret uses `security -i` via stdin on darwin and scrubs hex in safeReason', () => {
  const src = readFileSync(new URL('../lib/credential.js', import.meta.url), 'utf8')
  assert.ok(src.includes("await run('security', ['-i'], cmd)"), 'darwin saveSecret must pass command via stdin to `security -i`')
  assert.ok(!src.includes("await run('security', ['add-generic-password'"), 'darwin saveSecret must not pass -X <hex> in argv')
  const safeReasonStart = src.indexOf('function safeReason(')
  const safeReasonEnd = src.indexOf('export function platformBackend', safeReasonStart)
  const safeReasonBody = src.slice(safeReasonStart, safeReasonEnd)
  assert.ok(safeReasonBody.includes(".toString('hex')"), 'safeReason must also redact hex-encoded secrets')
})
