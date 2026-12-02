// Issue #351 — two targets behind the SAME bastion.
//
// The reported symptom: a host configured with `ProxyJump` connects, while its
// sibling behind the same bastion, configured with `ProxyCommand`, ends in
// "Timed out while waiting for handshake" against its private address. A
// ProxyCommand is an arbitrary LOCAL command; the native (ssh2) backend cannot
// execute it, so it used to drop the directive and dial the resolved address
// directly.
//
// The resolver now flags such a host with `requiresSystemSsh`, and the plugin
// pins that machine to the system-OpenSSH backend, which dials the NAME and
// lets ssh run the user's own ProxyCommand (including a ProxyCommand chain).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hasProxyCommand,
  resolveLiteralSshConfig,
  resolveMachineSshConfig,
} from '../lib/sshconfig.js'
import { backendFor, nativeUsableCredential, probeBackendFor } from '../lib/backend-choice.js'
import { applyConnectTarget, connectTargetFor } from '../lib/connect-target.js'
import { applyMachine } from '../lib/registry.js'

const CONFIG = `
Host bastion
  HostName 203.0.113.10
  Port 22225
  User jump

Host via-jump
  HostName 198.51.100.10
  User user1
  IdentityFile ~/.ssh/id_target
  ProxyJump bastion

Host via-command
  HostName 198.51.100.11
  Port 22
  User user1
  IdentityFile ~/.ssh/id_target
  ProxyCommand ssh -W %h:%p bastion

Host command-chain
  HostName 198.51.100.12
  User user1
  ProxyCommand ssh via-command -W %h:%p

Host both
  HostName 198.51.100.13
  User user1
  ProxyJump bastion
  ProxyCommand ssh -W %h:%p bastion

Host no-proxy
  HostName 198.51.100.14
  ProxyCommand none

Host plain
  HostName 198.51.100.15
  User user1
`

const aliasTarget = (alias, extra = {}) => resolveMachineSshConfig(
  { host: alias, useSshConfig: true, ...extra },
  { text: CONFIG },
)

test('#351: ProxyJump still resolves to a jump host and stays on the native backend', () => {
  const target = aliasTarget('via-jump')
  assert.equal(target.proxy && target.proxy.host, '203.0.113.10')
  assert.ok(!target.requiresSystemSsh, 'ProxyJump is representable as a native proxy')
  assert.equal(target.warnings.length, 0)
})

test('#351: ProxyCommand marks the host as requiring the system ssh backend', () => {
  const target = aliasTarget('via-command')
  assert.equal(target.proxy, undefined, 'a ProxyCommand is not a jump host the native pool can dial')
  assert.equal(target.requiresSystemSsh, true)
  assert.equal(target.proxyCommand, 'ssh -W %h:%p bastion', 'the command is preserved for the ssh backend')
  assert.equal(
    target.warnings.some((w) => /not supported/i.test(w)),
    false,
    'the obsolete "not supported" warning must be gone',
  )
  assert.ok(
    target.warnings.some((w) => /system OpenSSH backend/i.test(w)),
    'the user must be told the ssh backend will run it',
  )
})

test('#351: a ProxyCommand chain (through another ProxyCommand host) also needs system ssh', () => {
  assert.equal(aliasTarget('command-chain').requiresSystemSsh, true)
})

test('#351: ProxyCommand wins over ProxyJump — and the jump proxy is dropped', () => {
  const target = aliasTarget('both')
  assert.equal(target.requiresSystemSsh, true)
  assert.equal(target.proxyCommand, 'ssh -W %h:%p bastion')
  assert.equal(target.proxy, undefined, 'ssh ignores ProxyJump when ProxyCommand is set; so must the resolver')
  assert.ok(
    target.warnings.some((w) => /takes precedence over ProxyJump/i.test(w)),
    'the ignored jump host must be reported',
  )
  assert.ok(target.warnings.some((w) => /system OpenSSH backend/i.test(w)))
})

test('#351: a ProxyCommand host is dialed as the ALIAS and carries no proxy', () => {
  // The regression the review asked for: go through the real applyMachine() →
  // connect-target fold, not just the resolver flag.
  const resolved = resolveMachineSshConfig(
    { host: 'both', useSshConfig: true },
    { text: CONFIG },
  )
  assert.equal(resolved.proxy, undefined, 'the RESOLVED record must not carry the ProxyJump proxy')

  // What withSshConfig() returns for such a machine (the backend override and
  // the alias fields are part of that contract; the resolver only reports
  // requiresSystemSsh + the resolved identity).
  const eff = {
    host: resolved.host,
    useSshConfig: true,
    sshAlias: resolved.alias,
    sshConfigMatched: resolved.matched,
    username: resolved.username,
    privateKeyPath: resolved.privateKeyPath,
    proxy: resolved.proxy,
    requiresSystemSsh: true,
    backend: 'openssh',
  }

  // 1. The connect target hands the alias to ssh, with no jump proxy.
  const target = connectTargetFor(eff)
  assert.equal(target.aliasNative, true)
  assert.equal(target.host, 'both', 'ssh must match the Host block by its alias')
  assert.equal(target.username, '', 'ssh_config User wins; no -l is emitted')
  assert.equal(target.proxy, undefined)

  // 2. Folding it into the pool config (the active-machine path) leaves no
  //    proxy behind and dials the alias, not the resolved address.
  const config = { host: '203.0.113.99', port: 2022, username: 'root', privateKeyPath: '/k' }
  applyMachine(config, eff)
  assert.equal(config.proxy, undefined, 'applyMachine must not reintroduce a proxy')
  applyConnectTarget(config, eff)
  assert.equal(config.host, 'both')
  assert.equal(config.port, 22)
  assert.equal(config.username, '')
  assert.equal(config.privateKeyPath, '')
  assert.equal(config.proxy, undefined)
})

test('#351: the connectivity probe takes its backend from the resolved target', () => {
  const cred = { backend: 'native', privateKeyPath: '/home/u/.ssh/id_ed25519' }
  const viaCommand = resolveMachineSshConfig({ host: 'via-command', useSshConfig: true }, { text: CONFIG })
  const viaJump = resolveMachineSshConfig({ host: 'via-jump', useSshConfig: true }, { text: CONFIG })

  // ProxyCommand host: the probe must switch to ssh (it used to be computed
  // before the override and stayed on the resolved address).
  assert.equal(probeBackendFor(cred, viaCommand, {}), 'openssh')
  // ProxyJump host keeps the native transport.
  assert.equal(probeBackendFor(cred, viaJump, {}), 'native')
  // No resolution at all falls back to the ordinary policy.
  assert.equal(probeBackendFor({}, null, {}), 'openssh')
  assert.equal(probeBackendFor(cred, null, {}), 'native')
})

test('#351: "ProxyCommand none" is a disabled proxy, not a reason to switch backends', () => {
  const target = aliasTarget('no-proxy')
  assert.ok(!target.requiresSystemSsh)
  assert.equal(target.warnings.length, 0, 'none must not warn about an unsupported command')
})

test('#351: a host with neither directive is unaffected', () => {
  const target = aliasTarget('plain')
  assert.equal(target.proxy, undefined)
  assert.ok(!target.requiresSystemSsh)
  assert.equal(target.proxyCommand, '')
})

test('#351: a literal machine whose host a ProxyCommand block names gets the same flag', () => {
  const literal = resolveLiteralSshConfig({ host: 'via-command' }, { text: CONFIG })
  assert.ok(literal && literal.matched)
  assert.equal(literal.requiresSystemSsh, true)
})

test('#351: hasProxyCommand treats empty and "none" as no command', () => {
  assert.equal(hasProxyCommand(''), false)
  assert.equal(hasProxyCommand(undefined), false)
  assert.equal(hasProxyCommand('none'), false)
  assert.equal(hasProxyCommand('  NONE  '), false)
  assert.equal(hasProxyCommand('ssh -W %h:%p bastion'), true)
})

test('#351: the reported pair resolves the way the plugin must now dial it', () => {
  // The reporter's layout, with addresses and aliases replaced by documentation
  // values: two targets behind one bastion, one ProxyJump and one ProxyCommand.
  const config = `
Host jump-bastion
  HostName 203.0.113.10
  Port 22225
  User jump

Host via-jump
  HostName 198.51.100.20
  Port 23982
  User user1
  IdentityFile ~/.ssh/id_a
  ProxyJump jump-bastion

Host via-command
  HostName 198.51.100.21
  Port 22
  User user1
  IdentityFile ~/.ssh/id_b
  ProxyCommand ssh -W %h:%p jump-bastion
`
  const viaJump = resolveMachineSshConfig({ host: 'via-jump', useSshConfig: true }, { text: config })
  const viaCommand = resolveMachineSshConfig({ host: 'via-command', useSshConfig: true }, { text: config })

  assert.ok(!viaJump.requiresSystemSsh)
  assert.equal(viaJump.proxy.host, '203.0.113.10')

  // Before the fix this was `proxy: undefined, requiresSystemSsh: false`, so the
  // native pool dialed the private address directly and timed out.
  assert.equal(viaCommand.proxy, undefined)
  assert.equal(viaCommand.requiresSystemSsh, true)
  assert.equal(viaCommand.host, '198.51.100.21')

  // …and the backend policy must act on it. The ProxyJump host keeps the fast
  // native transport; the ProxyCommand host is pinned to `ssh`, which runs the
  // user's ProxyCommand.
  assert.equal(backendFor(viaJump, {}), 'native')
  assert.equal(backendFor(viaCommand, {}), 'openssh')
})

test('#351: backendFor only overrides native when the machine cannot be dialed natively', () => {
  const key = { privateKeyPath: '/home/u/.ssh/id_ed25519' }

  // Baseline behaviour (issue #51) is unchanged.
  assert.equal(backendFor({ ...key, backend: 'native' }, {}), 'native')
  assert.equal(backendFor({}, {}), 'openssh', 'no credential -> ssh, which may use agent/default keys')
  assert.equal(backendFor({ useAgent: true }, {}), 'native')
  assert.equal(backendFor({ keyboardInteractive: true }, {}), 'native')
  assert.equal(backendFor({ secretStored: true }, {}), 'native', 'keychain-backed password')
  assert.equal(backendFor({ backend: 'openssh' }, {}), 'openssh', 'explicit choice wins')
  assert.equal(backendFor({}, { backend: 'openssh' }), 'openssh', 'config-level choice wins')

  // A ProxyCommand is a local command: no credential makes native able to run it.
  assert.equal(backendFor({ ...key, requiresSystemSsh: true }, {}), 'openssh')
  assert.equal(backendFor({ password: 'hunter2', requiresSystemSsh: true }, {}), 'openssh')
})

test('#351: nativeUsableCredential reports exactly what ssh2 can authenticate with', () => {
  assert.equal(nativeUsableCredential({ password: 'x' }), true)
  assert.equal(nativeUsableCredential({ privateKeyPath: '/k' }), true)
  assert.equal(nativeUsableCredential({ useAgent: true }), true)
  assert.equal(nativeUsableCredential({ keyboardInteractive: true }), true)
  assert.equal(nativeUsableCredential({ credentialBackend: 'dpapi' }), true)
  assert.equal(nativeUsableCredential({}), false)
  assert.equal(nativeUsableCredential({ password: '   ' }), false)
  assert.equal(nativeUsableCredential(null), false)
})
