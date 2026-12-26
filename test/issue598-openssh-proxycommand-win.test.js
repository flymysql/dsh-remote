// Issue #598: Windows OpenSSH ProxyCommand quoting, custom sshBinary, and multi-hop proxy.
import test from 'node:test'
import assert from 'node:assert/strict'
import { baseSshArgs } from '../lib/openssh.js'

const BASE = {
  host: 'target.internal',
  port: 22,
  username: 'alice',
  hostKeyMode: 'off',
}

test('#598: Windows ProxyCommand rejects cmd.exe metacharacters in proxy.privateKeyPath and knownHostsFile', () => {
  assert.throws(() => baseSshArgs({
    ...BASE,
    proxy: { host: 'bastion.internal', username: 'jump', privateKeyPath: 'C:\\keys\\id" & calc.exe & "' },
  }, { platform: 'win32' }), /unsafe Windows ProxyCommand argument/)

  assert.throws(() => baseSshArgs({
    ...BASE,
    proxy: { host: 'bastion.internal', username: 'jump', privateKeyPath: 'C:\\keys\\%COMSPEC%' },
  }, { platform: 'win32' }), /unsafe Windows ProxyCommand argument/)

  assert.throws(() => baseSshArgs({
    ...BASE,
    knownHostsFile: 'C:\\Users\\a" & whoami\\known_hosts',
    proxy: { host: 'bastion.internal', username: 'jump' },
  }, { platform: 'win32' }), /unsafe Windows ProxyCommand argument/)
})

test('#598: ProxyCommand uses custom sshBinary instead of hardcoded ssh', () => {
  const args = baseSshArgs({
    ...BASE,
    sshBinary: '/opt/custom/bin/ssh',
    proxy: { host: 'bastion.internal', username: 'jump' },
  }, { platform: 'linux' })
  const pc = args.find((a) => a.startsWith('ProxyCommand='))
  assert.ok(pc, 'ProxyCommand must be present')
  assert.ok(pc.startsWith("ProxyCommand='/opt/custom/bin/ssh' -W %h:%p "), `expected custom sshBinary in ${pc}`)
})

test('#598: ProxyCommand preserves nested multi-hop proxy chains and caps depth', () => {
  const args = baseSshArgs({
    ...BASE,
    proxy: {
      host: 'hop2.internal',
      username: 'u2',
      proxy: { host: 'hop1.internal', username: 'u1' },
    },
  }, { platform: 'linux' })
  const pc = args.find((a) => a.startsWith('ProxyCommand='))
  assert.ok(pc && pc.includes('hop2.internal') && pc.includes('hop1.internal'), `expected both hops in ${pc}`)

  let deep = { host: 'h0.internal', username: 'u' }
  for (let i = 1; i <= 5; i++) deep = { host: `h${i}.internal`, username: 'u', proxy: deep }
  assert.throws(() => baseSshArgs({ ...BASE, proxy: deep }, { platform: 'linux' }), /maximum depth/)
})
