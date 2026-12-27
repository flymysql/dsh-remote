// Issue #607: SystemOpenSshPool persistent SFTP must refill outgoing.window
// when child.stdin.write() returns true (so Node never emits 'drain').
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#607: _openSftpChannel schedules window refill when stdin.write() returns true without drain', () => {
  const src = readFileSync(new URL('../lib/openssh.js', import.meta.url), 'utf8')
  const start = src.indexOf('channelData(_id, data)')
  const end = src.indexOf('child.stdin.on(\'drain\', onStdinDrain)', start)
  assert.ok(start > 0 && end > start)
  const block = src.slice(start, end)
  assert.ok(block.includes('if (child.stdin.write(data)) scheduleGrant()'), 'channelData must schedule refill when write() returns true')
  assert.ok(block.includes('child.stdin.writableNeedDrain'), 'scheduled grant must still respect pipe backpressure')
  assert.ok(block.includes('chan.sftp._waitWindow'), 'scheduled grant must wake stalled SFTP engine')
})
