// Issue #351: two targets behind the SAME bastion must both connect on the
// system-OpenSSH backend. `-J` starts an inner ssh that does not inherit our
// host-key/batch options, so the second target used to end in a handshake
// timeout. An explicit ProxyCommand carries the same options to the bastion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { SystemOpenSshPool } from '../lib/openssh.js'
import { createValidHostKey, startFakeSsh } from './harness/fake-ssh.js'

const { utils } = ssh2

test('system OpenSSH connects two targets through the same bastion', {
  skip: process.platform === 'win32' ? 'requires POSIX ssh and key-file permissions' : false,
}, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-openssh-two-targets-'))
  const privateKey = createValidHostKey()
  const privateKeyPath = path.join(dir, 'id_ed25519')
  writeFileSync(privateKeyPath, privateKey)
  chmodSync(privateKeyPath, 0o600)
  const publicKey = utils.parseKey(privateKey).getPublicSSH().toString('base64')
  const users = { root: { publicKey } }
  const bastion = await startFakeSsh({ users })
  const target1 = await startFakeSsh({ users })
  const target2 = await startFakeSsh({ users })
  t.after(async () => {
    await bastion.close()
    await target1.close()
    await target2.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const mkPool = (port) => new SystemOpenSshPool({
    host: '127.0.0.1', port, username: 'root', privateKeyPath,
    proxy: { host: '127.0.0.1', port: bastion.port, username: 'root', privateKeyPath },
    knownHostsFile: path.join(dir, 'known_hosts'),
    hostKeyMode: 'off', backend: 'openssh', sshBinary: 'ssh',
    connectTimeoutMs: 4000, commandTimeoutMs: 4000, maxOutputChars: 10000,
  })

  for (const [name, target] of [['one', target1], ['two', target2]]) {
    const pool = mkPool(target.port)
    try {
      const result = await pool.exec(`echo ${name}`)
      assert.equal(result.code, 0, `${name} must connect through the bastion: ${result.stderr}`)
      assert.equal(result.stdout, `${name}\n`)
    } finally {
      pool.close()
    }
  }
})
