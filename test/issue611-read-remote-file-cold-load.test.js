// Issue #611: readRemoteFile must construct withSessionBody() inside
// ensureMirrors().then(...) so cold-load local workspace reads carry workspace:'local'.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#611: readRemoteFile builds withSessionBody inside ensureMirrors().then', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const start = src.indexOf('function readRemoteFile(')
  const end = src.indexOf('function listRemoteDir(', start)
  assert.ok(start > 0 && end > start)
  const fn = src.slice(start, end)
  const ensureIdx = fn.indexOf('ensureMirrors().then(')
  const bodyIdx = fn.indexOf('withSessionBody(')
  assert.ok(ensureIdx > 0 && bodyIdx > ensureIdx, 'withSessionBody must run after ensureMirrors() resolves')
})
