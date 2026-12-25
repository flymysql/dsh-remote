// Issue #575 — 「测试连接」 leaks SAVED secrets to a NEW endpoint.
//
// The probe has to be a MERGE of form-over-stored (see saved-credentials.test.js),
// but that merge used to be unconditional: editing a saved machine's `host` — or
// its jump host — and leaving the password box empty still posted the OLD password
// to the NEW address, through the lazy `passwordResolver` at dial time as well as
// in the pure merge. An explicit `proxy: null` / `privateKeyPath: ''` was answered
// with the saved value, so "remove the bastion / remove the key" could not be
// tested at all.
//
// The pure tests pin the identity-scoped merge; the route-level test drives the
// REAL /dsh-remote/test-connect against a fake SSH server that accepts exactly one
// password — the worst case, where the old secret WOULD work on the new host.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveProbeCredentials } from '../lib/registry.js'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const OLD_PASSWORD = 'old-saved-pw-9f'

// ── the pure merge is identity-scoped ───────────────────────────────────────

test('probe credentials: a CHANGED target host never receives the saved password', () => {
  const rec = { host: 'old.example', port: 22, username: 'root', password: 'stored', credentialBackend: 'plain' }
  const c = resolveProbeCredentials({ host: 'new.example', port: 22, username: 'root', password: '' }, rec, 'stored')
  assert.equal(c.password, '', 'the saved password belongs to old.example, not new.example')
  assert.equal(c.identityMatched, false)
  assert.equal(c.usedSavedCredential, false, 'and the UI must not claim a saved credential was used')
})

test('probe credentials: a changed port or user is a different endpoint too', () => {
  const rec = { host: 'h', port: 22, username: 'root' }
  assert.equal(resolveProbeCredentials({ host: 'h', port: 2222, username: 'root', password: '' }, rec, 'pw').password, '')
  assert.equal(resolveProbeCredentials({ host: 'h', port: 22, username: 'other', password: '' }, rec, 'pw').password, '')
  // The unchanged endpoint keeps working: an edit that touches nothing credential-
  // relevant must still test with the saved secret (the #credential fix).
  const same = resolveProbeCredentials({ host: 'h', port: 22, username: 'root', password: '' }, rec, 'pw')
  assert.equal(same.password, 'pw')
  assert.equal(same.identityMatched, true)
})

test('probe credentials: a REPLACED jump host does not receive the saved bastion password', () => {
  const rec = { proxy: { host: 'bastion-old', port: 2222, username: 'jump', password: 'jump-pw' } }
  const c = resolveProbeCredentials({
    host: 'target',
    proxy: { host: 'bastion-new', port: 2222, username: 'jump', password: '' },
  }, rec, '')
  assert.equal(c.proxy.host, 'bastion-new')
  assert.equal(c.proxy.password, '', 'the saved bastion password must not follow a DIFFERENT bastion')
})

test('probe credentials: the SAME jump host still inherits (editing a bastion-protected machine keeps working)', () => {
  const rec = { proxy: { host: 'bastion', port: 2222, username: 'jump', password: 'jump-pw' } }
  const c = resolveProbeCredentials({
    host: 'target',
    proxy: { host: 'bastion', port: 2222, username: 'jump', password: '' },
  }, rec, '')
  assert.equal(c.proxy.password, 'jump-pw')
})

test('probe credentials: an explicit null jump host clears the stored one', () => {
  const rec = { host: 'h', proxy: { host: 'bastion', username: 'jump', password: 'jump-pw' } }
  const cleared = resolveProbeCredentials({ host: 'h', proxy: null }, rec, '')
  assert.equal(cleared.proxy, undefined, 'proxy: null means REMOVE the jump host, not "keep the saved one"')
  // …while an omitted key still means "the form said nothing" (the TUI sends partial bodies).
  const omitted = resolveProbeCredentials({ host: 'h' }, rec, '')
  assert.equal(omitted.proxy.host, 'bastion')
  assert.equal(omitted.proxy.password, 'jump-pw')
})

test('probe credentials: an explicit empty privateKeyPath clears the saved key', () => {
  const rec = { host: 'h', privateKeyPath: '/home/u/.ssh/id_ed25519' }
  const cleared = resolveProbeCredentials({ host: 'h', privateKeyPath: '' }, rec, '')
  assert.equal(cleared.privateKeyPath, '')
  assert.equal(cleared.privateKeyPathProvided, true)
  const omitted = resolveProbeCredentials({ host: 'h' }, rec, '')
  assert.equal(omitted.privateKeyPath, '/home/u/.ssh/id_ed25519', 'an omitted key still falls back to the saved record')
  const undef = resolveProbeCredentials({ host: 'h', privateKeyPath: undefined, proxy: undefined }, { ...rec, proxy: { host: 'bastion', username: 'jump', password: 'jpw' } }, '')
  assert.equal(undef.privateKeyPath, '/home/u/.ssh/id_ed25519')
  assert.equal(undef.proxy.host, 'bastion')
})

test('probe credentials: changing the jump host also withholds the saved target password', () => {
  const rec = { host: '10.0.1.5', port: 22, username: 'dev', proxy: { host: 'bastion-a', port: 22, username: 'jump', password: 'jpw' } }
  const moved = resolveProbeCredentials({
    host: '10.0.1.5', port: 22, username: 'dev', password: '',
    proxy: { host: 'bastion-b', port: 22, username: 'jump', password: '' },
  }, rec, 'target-pw')
  assert.equal(moved.password, '', 'changing jump hosts may reach a different private network')
  assert.equal(moved.identityMatched, false)
})

// ── the settings form must be able to SAY "no jump host" ─────────────────────

test('the settings page posts an explicit null proxy when the jump-host box is empty', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const start = src.indexOf('      const testConn = () => {')
  assert.ok(start >= 0, 'client.js: testConn not found')
  const end = src.indexOf('      const refresh = () =>', start)
  assert.ok(end > start, 'client.js: testConn block not found')
  const block = src.slice(start, end)
  assert.match(block, /proxy: form\.proxyHost \? \{[\s\S]*?\} : null,/, 'an empty jump-host box must send proxy: null')
  assert.doesNotMatch(block, /proxy: form\.proxyHost \?[\s\S]*?: undefined,/, 'undefined drops the key and the host falls back to the SAVED jump host')
})

// ── the real route: the leak the report saw ────────────────────────────────

test('test-connect: an edited endpoint no longer dials the saved password', async () => {
  const sshConfigDir = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-sshcfg-'))
  const sshConfigFile = path.join(sshConfigDir, 'config')
  writeFileSync(sshConfigFile, '', 'utf8')
  const priorConfig = process.env.DSH_REMOTE_SSH_CONFIG
  process.env.DSH_REMOTE_SSH_CONFIG = sshConfigFile
  // The fake host accepts ONLY the saved (old) password: if the probe leaks it to
  // this NEW endpoint, the dial SUCCEEDS and the defect is unmistakable.
  const srv = await startFakeSsh({ users: { u: { password: OLD_PASSWORD } } })
  const host = await createHost({
    machines: [machine({ id: 'm-moved', host: '127.0.0.1', port: 1, username: 'u', password: OLD_PASSWORD })],
    // A missing ssh binary keeps the credential-less fallback fast and identifiable
    // instead of touching the developer's real ssh.
    config: { sshBinary: 'definitely-not-an-ssh-binary-575' },
  })
  try {
    // Guard: the SAME endpoint still merges the saved password — that contract
    // (编辑已连接机器 → 测试连接 works) must not regress with the new identity rule.
    const same = await host.call('/dsh-remote/test-connect', {
      body: { id: 'm-moved', host: '127.0.0.1', port: 1, username: 'u', password: '' },
    })
    assert.equal(same.json.ok, false)
    assert.doesNotMatch(String(same.json.error), /缺少凭据|no credentials/,
      'the saved password must still be merged for the SAME endpoint — got: ' + same.json.error)

    // The reported edit: same host, NEW endpoint (port changed), password box empty.
    const moved = await host.call('/dsh-remote/test-connect', {
      body: { id: 'm-moved', host: '127.0.0.1', port: srv.port, username: 'u', password: '' },
    })
    assert.equal(moved.status, 200)
    assert.equal(moved.json.ok, false,
      'the fake host accepts ONLY the old password, so ok:true means the saved secret leaked — got: ' + moved.raw)
    assert.match(String(moved.json.error), /system-OpenSSH backend needs|ssh failed|ENOENT/i,
      'with no usable credential the probe must fall back to the local ssh, got: ' + moved.json.error)
  } finally {
    await host.dispose()
    await srv.close()
    if (priorConfig === undefined) delete process.env.DSH_REMOTE_SSH_CONFIG
    else process.env.DSH_REMOTE_SSH_CONFIG = priorConfig
    rmSync(sshConfigDir, { recursive: true, force: true })
  }
})
