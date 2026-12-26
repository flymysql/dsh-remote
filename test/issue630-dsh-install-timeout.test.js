// Issue #630: rw_dsh_install must give the installer at least 120s instead of
// clamping it down to default commandTimeoutMs (20s) via Math.min.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#630: rw_dsh_install uses Math.max(..., 120000) for installer timeout', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  const start = src.indexOf("name: 'rw_dsh_install'")
  const end = src.indexOf('const installed = await probeDsh()', start)
  assert.ok(start > 0 && end > start)
  const block = src.slice(start, end)
  assert.ok(block.includes('Math.max(config.commandTimeoutMs || 0, 120000)'), 'installer timeout must be at least 120s')
  assert.ok(!block.includes('Math.min(config.commandTimeoutMs || 120000, 120000)'), 'must not clamp installer timeout to 20s default')
})
