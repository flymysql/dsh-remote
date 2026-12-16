import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SshPool } from '../lib/pool.js'

test('SshPool._sftp counts consecutive open timeouts toward invalidate self-healing', async () => {
  const pool = new SshPool({ host: '127.0.0.1', port: 22, username: 'u', commandTimeoutMs: 25 })
  let invalidated = 0
  const origInvalidate = pool.invalidate.bind(pool)
  pool.invalidate = () => { invalidated += 1; origInvalidate() }
  pool.connect = async () => ({
    sftp() { /* never calls back — simulates wedged connection */ },
  })

  await assert.rejects(() => pool.sftp(), /ssh sftp open timed out/)
  assert.equal(invalidated, 0, 'first timeout only increments streak')
  await assert.rejects(() => pool.sftp(), /ssh sftp open timed out/)
  assert.equal(invalidated, 1, 'second consecutive open timeout must invalidate the dead connection')
})
