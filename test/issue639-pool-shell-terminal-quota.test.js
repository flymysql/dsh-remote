// Issue #639: ActivePool.shell() rejects cleanly on openssh backend, and closed
// terminal sessions do not count against TERMINAL_MAX_SESSIONS.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ActivePool } from '../lib/pool.js'
import { createTerminalManager, TERMINAL_MAX_SESSIONS } from '../lib/terminal.js'

test('#639: ActivePool.shell() returns a clear rejection on openssh backend instead of TypeError', async () => {
  const pool = new ActivePool({ host: 'h', port: 22, username: 'u', backend: 'openssh' })
  await assert.rejects(() => pool.shell({ cols: 80, rows: 24 }), /interactive shell is not supported/)
  pool.close()
})

test('#639: closed terminal sessions do not exhaust TERMINAL_MAX_SESSIONS', async () => {
  const tm = createTerminalManager()
  const makePool = () => ({
    async shell() {
      const s = Object.assign(new EventEmitter(), { write() {}, end() {}, close() {}, setWindow() {} })
      return s
    },
  })
  try {
    for (let i = 0; i < TERMINAL_MAX_SESSIONS; i++) {
      const stream = Object.assign(new EventEmitter(), { write() {}, end() {}, close() {}, setWindow() {} })
      const opened = await tm.open({ pool: { async shell() { return stream } }, machine: 'm1' })
      assert.equal(opened.ok, true)
      // Simulate remote shell exit without calling tm.close()
      stream.emit('close')
    }
    const extra = await tm.open({ pool: makePool(), machine: 'm1' })
    assert.equal(extra.ok, true, 'exited sessions must not block opening new terminals')
  } finally {
    tm.dispose()
  }
})
