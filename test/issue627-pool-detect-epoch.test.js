// Issue #627: SshPool.detect() and SystemOpenSshPool.detect() must check epoch
// before writing cached platform fields so a target switch cannot be overwritten.
import test from 'node:test'
import assert from 'node:assert/strict'
import { SshPool } from '../lib/pool.js'
import { SystemOpenSshPool } from '../lib/openssh.js'

test('#627: SshPool.detect() discards stale platform result after setTarget()', async () => {
  const cfg = { host: 'win.internal', port: 22, username: 'u', commandTimeoutMs: 2000 }
  const pool = new SshPool(cfg)
  let release
  pool._execRaw = async (cmd) => {
    if (cmd === 'uname -s') {
      await new Promise((r) => { release = r })
      return { code: 0, stdout: 'Linux\n', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: '' }
  }
  const p = pool.detect()
  while (!release) await new Promise((r) => setImmediate(r))
  pool.setTarget({ ...cfg }, { ...cfg, host: 'other.internal' })
  release()
  await p
  assert.equal(pool.platform, 'unknown', 'stale detect() must not write platform after target change')
  pool.close()
})

test('#627: SystemOpenSshPool.detect() discards stale platform result after setTarget()', async () => {
  const cfg = { host: 'win.internal', port: 22, username: 'u', backend: 'openssh', commandTimeoutMs: 2000 }
  const pool = new SystemOpenSshPool(cfg)
  let release
  pool._runSsh = async (args) => {
    if (args[args.length - 1] === 'uname -s') {
      await new Promise((r) => { release = r })
      return { code: 0, stdout: 'Linux\n', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: '' }
  }
  const p = pool.detect()
  while (!release) await new Promise((r) => setImmediate(r))
  pool.setTarget({ ...cfg }, { ...cfg, host: 'other.internal' })
  release()
  await p
  assert.equal(pool.platform, 'unknown', 'stale detect() must not write platform after target change')
  pool.close()
})

for (const Pool of [SshPool, SystemOpenSshPool]) {
  test(Pool.name + ' discards an in-flight login PATH when the target changes', async t => {
    const cfg = { host: 'old.internal', username: 'u', port: 22 }
    const pool = new Pool(cfg)
    t.after(() => pool.close())
    pool.platform = 'posix'
    pool.detect = async () => {}
    let release
    pool._runSsh = pool._execRaw = () => new Promise(resolve => { release = resolve })
    const pending = pool.detectUserPath()
    await new Promise(resolve => setImmediate(resolve))
    pool.setTarget({ ...cfg }, { ...cfg, host: 'new.internal' })
    release({ code: 0, stdout: '__DSH_REMOTE_PATH_START__bash\x1f/old/bin__DSH_REMOTE_PATH_END__' })
    assert.deepEqual(await pending, { shell: '', path: '' })
    assert.equal(pool.remoteUserPath, '')
  })
}
