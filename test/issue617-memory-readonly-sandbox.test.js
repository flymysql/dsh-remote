// Issue #617: rw_memory_write and rw_memory_peer(action="pull") must honor read-only sandbox mode.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#617: rw_memory_write and rw_memory_peer unconditionally enforce requireRemoteSandboxMode', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  const writeStart = src.indexOf("name: 'rw_memory_write'")
  const writeEnd = src.indexOf("name: 'rw_memory_search'", writeStart)
  assert.ok(writeStart > 0 && writeEnd > writeStart)
  assert.ok(src.slice(writeStart, writeEnd).includes("requireRemoteSandboxMode(exec, 'rw_memory_write')"))

  const peerStart = src.indexOf("name: 'rw_memory_peer'")
  const peerEnd = src.indexOf("defineTool({", peerStart + 20)
  assert.ok(peerStart > 0)
  const peerBody = src.slice(peerStart, peerEnd > peerStart ? peerEnd : peerStart + 2500)
  assert.ok(peerBody.includes("requireRemoteSandboxMode(exec, 'rw_memory_peer')"))
  assert.ok(!peerBody.includes("if (action === 'push') requireRemoteSandboxMode"))
})
