// Issue #621: formatAuditLine must sanitize newlines and control chars in user, host, and op.
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatAuditLine } from '../lib/audit.js'

test('#621: formatAuditLine prevents log line injection via user, host, and op', () => {
  const line = formatAuditLine({
    op: 'exec\nforged',
    cmd: 'echo hi',
    code: 0,
    user: 'alice\r\n2099-01-01T00:00:00.000Z | root@host:22 | fake | 0 | ok',
    host: 'box\nnext',
    port: 22,
    now: new Date('2026-01-01T00:00:00.000Z'),
  })
  const lines = line.split('\n').filter(Boolean)
  assert.equal(lines.length, 1, 'audit entry must always be a single line')
  assert.ok(!line.slice(0, -1).includes('\r'))
  assert.ok(!line.slice(0, -1).includes('\n'))
})
