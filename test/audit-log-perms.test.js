// The audit log carries the command text of every remote operation — including
// credentials typed inline — so it must not be world-readable. Every other
// secret-bearing file the plugin writes is 0600; this pins the same rule here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { appendAuditLine, formatAuditLine, rotateIfNeeded } from '../lib/audit.js'

const modeOf = (file) => statSync(file).mode & 0o777
const line = formatAuditLine({ op: 'exec', cmd: 'export API_KEY=abc123', code: 0, user: 'root', host: 'h', port: 22 })

test('a freshly created audit log is private to the user', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auditperm-'))
  const file = path.join(dir, 'audit.log')
  appendAuditLine(file, line)
  assert.equal(modeOf(file), 0o600, 'audit.log must not inherit the process umask')
  assert.match(readFileSync(file, 'utf8'), /export API_KEY=abc123/)
})

test('an existing world-readable audit log is tightened on the next append', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auditperm-'))
  const file = path.join(dir, 'audit.log')
  writeFileSync(file, 'old line\n', 'utf8')
  try { chmodSync(file, 0o644) } catch { /* platform without chmod */ }
  appendAuditLine(file, line)
  assert.equal(modeOf(file), 0o600, 'a pre-existing 0644 log must be fixed, not left readable')
})

test('rotation keeps the private mode on the rotated file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auditperm-'))
  const file = path.join(dir, 'audit.log')
  appendAuditLine(file, line)
  writeFileSync(file, 'x'.repeat(64))
  assert.equal(rotateIfNeeded(file, 8), true)
  assert.ok(existsSync(file + '.1'))
  assert.equal(modeOf(file + '.1'), 0o600, 'audit.log.1 keeps the evidence and the mode')
})
