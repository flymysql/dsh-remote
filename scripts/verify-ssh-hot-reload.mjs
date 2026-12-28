// Run only in a disposable Node process with --expose-internals. The old
// updater owns the first eviction. A fresh process cannot reproduce #672.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { startFakeSsh } from '../test/harness/fake-ssh.js'

export async function verifyHotSsh(dir, update) {
  const require = createRequire(import.meta.url)
  const internal = require('internal/modules/esm/loader').getOrInitializeCascadedLoader()
  const url = file => pathToFileURL(path.join(dir, 'lib', file)).href
  const server = await startFakeSsh({ users: { fixture: { password: 'test-only' } } })
  let previous
  async function probe(label) {
    const { SshPool } = await import(url('pool.js'))
    const { loadSftpEngine } = await import(url('openssh.js'))
    const engine = loadSftpEngine()
    assert.equal(typeof engine, 'function')
    assert.notEqual(previous?.SshPool, SshPool, 'pool.js was not reloaded')
    assert.notEqual(previous?.engine, engine, 'stale vendored SFTP implementation')
    const pool = new SshPool({
      backend: 'native', host: '127.0.0.1', port: server.port, hostKeyMode: 'off',
      username: 'fixture', password: 'test-only', useAgent: false,
      commandTimeoutMs: 5000, connectTimeoutMs: 5000,
    })
    try {
      const client = await pool.connect()
      assert.notEqual(previous?.client.constructor, client.constructor, 'stale SSH client')
      const sftp = await pool.sftp()
      await sftp.writeFile('/probe', Buffer.from(label))
      assert.equal((await sftp.readFile('/probe')).toString(), label)
      previous = { SshPool, engine, client }
    } finally {
      pool.close()
    }
  }
  try {
    // Also warm the ESM wrapper used by 2.2.x and 2.3.0 on a current checkout.
    await import(url('vendor/ssh2/lib/index.js'))
    const old = await import(url('update.js'))
    await probe('before')
    const result = await update()
    for (const label of ['after', 'again']) {
      const owner = label === 'after' ? old : await import(url('update.js'))
      assert.ok(owner.clearSelfModuleCache({ internal }, dir) > 0)
      await probe(label)
    }
    assert.equal(server.connections, 3)
    return result
  } finally {
    await server.close()
  }
}
