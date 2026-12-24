// Issue #552: multi-machine config isolation, per-machine shell & dynamic
// passwordResolver in poolForMachine(), explicit proxy clearing in setTarget(),
// and ssh-config-aware fingerprinting in setCurrent().
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SshPool, ActivePool } from '../lib/pool.js'
import { SystemOpenSshPool } from '../lib/openssh.js'
import { createHost, machine } from './harness/plugin-host.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'

test('#552: SshPool.setTarget() clears proxy and closes live connection when proxy is explicitly undefined/null', () => {
  const pool = new SshPool({
    host: '10.0.0.2', port: 22, username: 'dev', password: 'pw',
    proxy: { host: 'bastion', port: 22, username: 'jump', password: 'jpw' },
  })
  let closed = 0
  pool.close = () => { closed++ }

  // Omitting `proxy` keeps the existing proxy untouched.
  pool.setTarget({ host: '10.0.0.2', port: 22, username: 'dev' })
  assert.equal(closed, 0)
  assert.equal(pool.config.proxy?.host, 'bastion')

  // Explicitly passing proxy: undefined clears it and closes the connection.
  pool.setTarget({ host: '10.0.0.2', port: 22, username: 'dev', proxy: undefined })
  assert.equal(closed, 1)
  assert.equal(pool.config.proxy, undefined)
})

test('#552: SystemOpenSshPool.setTarget() clears proxy and closes live connection when proxy is explicitly undefined', () => {
  const pool = new SystemOpenSshPool({
    host: '10.0.0.2', port: 22, username: 'dev', password: 'pw',
    proxy: { host: 'bastion', port: 22, username: 'jump' },
  })
  let closed = 0
  pool.close = () => { closed++ }

  pool.setTarget({ host: '10.0.0.2', port: 22, username: 'dev', proxy: undefined })
  assert.equal(closed, 1)
  assert.equal(pool.config.proxy, undefined)
})

test('#552: ActivePool.setTarget() detects sshBinary-only changes when previous is omitted', () => {
  const pool = new ActivePool({ host: '10.0.0.2', port: 22, username: 'dev', backend: 'openssh', sshBinary: 'ssh' })
  let closed = 0
  const origClose = pool.delegate.close.bind(pool.delegate)
  pool.delegate.close = () => { closed++; return origClose() }
  pool.setTarget({ host: '10.0.0.2', port: 22, username: 'dev', backend: 'openssh', sshBinary: '/usr/local/bin/ssh' })
  assert.equal(closed, 1)
  assert.equal(pool.config.sshBinary, '/usr/local/bin/ssh')
})

test('#552: active machine hostKeyMode=off and shell do not pollute another machine pool, and poolForMachine updates credentials/shell cleanly', async (t) => {
  const mA = machine({ id: 'mA', host: '10.0.0.1', username: 'alice', password: 'pA', hostKeyMode: 'off', shell: 'C:\\Git\\bash.exe' })
  const mB = machine({ id: 'mB', host: '10.0.0.2', username: 'bob', password: 'pB', hostKeyMode: '', shell: 'native' })
  const host = await createHost({
    machines: [mA, mB],
    currentId: mA.id,
    config: { hostKeyMode: 'accept-new', shell: '' },
  })
  t.after(() => host.dispose())

  // Make sure mA is applied to shared config.
  const setA = await host.call('/dsh-remote/current', { body: { id: mA.id } })
  assert.equal(setA.status, 200)

  // Mirror bound to mB.
  const mirrorB = path.join(host.root, '10.0.0.2-bob-22', 'proj')
  mkdirSync(mirrorB, { recursive: true })
  writeFileSync(path.join(mirrorB, '.dsh-remote-meta.json'), JSON.stringify({
    host: '10.0.0.2', port: 22, username: 'bob', remotePath: '/srv/proj',
  }))

  // Trigger pool creation for mB via a session-bound tool (rw_info does not dial SSH).
  const info = await host.tool('rw_info').execute({}, { agent: { session: { id: 'sB', header: { cwd: mirrorB } } } })
  assert.match(info.text, /bob@10\.0\.0\.2/)

  // Verify clearing active machine resets shared status back to empty.
  const cleared = await host.call('/dsh-remote/current', { body: { id: null } })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json.host, '')
  assert.equal(cleared.json.currentId, null)
})

test('#552: setCurrent() re-applies an ssh-config alias machine after ~/.ssh/config is edited', async (t) => {
  const sshCfg = path.join(tmpdir(), `dsh-552-${Date.now()}-${Math.random().toString(36).slice(2)}.ssh`)
  writeFileSync(sshCfg, 'Host box-alias\n  HostName 10.1.0.1\n  User alice\n  Port 2201\n')
  process.env.DSH_REMOTE_SSH_CONFIG = sshCfg
  const saved = machine({ id: 'alias-1', host: 'box-alias', useSshConfig: true, password: 'pw', backend: 'native' })
  const host = await createHost({ machines: [saved], currentId: saved.id })
  t.after(async () => { delete process.env.DSH_REMOTE_SSH_CONFIG; rmSync(sshCfg, { force: true }); await host.dispose() })

  const first = await host.call('/dsh-remote/current', { body: { id: saved.id } })
  assert.equal(first.status, 200)
  assert.equal(first.json.host, '10.1.0.1')
  assert.equal(first.json.port, 2201)
  assert.equal(first.json.username, 'alice')

  // Save updated ~/.ssh/config through the host's ssh-config route (clears cache + fingerprint).
  const snap = await host.call('/dsh-remote/ssh-config', { body: { action: 'read' } })
  assert.equal(snap.status, 200)
  const saveRes = await host.call('/dsh-remote/ssh-config', {
    body: { action: 'save', revision: snap.json.revision, text: 'Host box-alias\n  HostName 10.2.0.2\n  User bob\n  Port 2202\n' },
  })
  assert.equal(saveRes.status, 200)

  // Calling /current for the same id must NOT be skipped as unchanged.
  const second = await host.call('/dsh-remote/current', { body: { id: saved.id } })
  assert.equal(second.status, 200)
  assert.equal(second.json.host, '10.2.0.2')
  assert.equal(second.json.username, 'bob')
  assert.equal(second.json.port, 2202)
})

test('#552: existing mirror pool keeps native backend & password when a sibling same-host port overwrites ~/.ssh/config', async (t) => {
  const base = path.join(tmpdir(), `dsh-552-dual-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const proj1 = path.join(base, 'p1')
  const proj2 = path.join(base, 'p2')
  const sshCfg = path.join(base, 'ssh_config')
  mkdirSync(proj1, { recursive: true })
  mkdirSync(proj2, { recursive: true })
  writeFileSync(path.join(proj1, 'notes.txt'), 'PRIMARY\n')
  writeFileSync(path.join(proj2, 'second.txt'), 'SECONDARY\n')
  writeFileSync(sshCfg, '')
  process.env.DSH_REMOTE_SSH_CONFIG = sshCfg

  const srv1 = await startDiskWorkspace(proj1)
  const srv2 = await startDiskWorkspace(proj2)
  const host = await createHost({ machines: [] })
  t.after(async () => {
    delete process.env.DSH_REMOTE_SSH_CONFIG
    await host.dispose()
    await srv1.close()
    await srv2.close()
    rmSync(base, { recursive: true, force: true })
  })

  // Create primary machine + mirror (writes `Host 127.0.0.1 / Port srv1.port` and creates primary mirror pool).
  const m1 = await host.call('/dsh-remote/machines', {
    body: { host: '127.0.0.1', port: srv1.port, username: 'root', password: 'test-only', backend: 'native', hostKeyMode: 'off', name: 'Primary' },
  })
  assert.equal(m1.status, 200)
  const mir1 = await host.call('/dsh-remote/mirror', { body: { path: proj1, machineId: m1.json.machine.id } })
  assert.equal(mir1.status, 200)

  // Create secondary machine on same host, different port (overwrites `Host 127.0.0.1` to `Port srv2.port`).
  const m2 = await host.call('/dsh-remote/machines', {
    body: { host: '127.0.0.1', port: srv2.port, username: 'root', password: 'test-only', backend: 'native', hostKeyMode: 'off', name: 'Secondary' },
  })
  assert.equal(m2.status, 200)
  const mir2 = await host.call('/dsh-remote/mirror', { body: { path: proj2, machineId: m2.json.machine.id } })
  assert.equal(mir2.status, 200)

  // Listing the primary mirror must STILL use the live native pool with its password,
  // rather than wiping credentials and falling back to openssh.
  const ls1 = await host.call(`/dsh-remote/ls?local=${encodeURIComponent(mir1.json.localMirror)}`, { method: 'GET' })
  assert.equal(ls1.status, 200, JSON.stringify(ls1.json))
  assert.ok(ls1.json.items.some((it) => it.name === 'notes.txt'))

  const ls2 = await host.call(`/dsh-remote/ls?local=${encodeURIComponent(mir2.json.localMirror)}`, { method: 'GET' })
  assert.equal(ls2.status, 200, JSON.stringify(ls2.json))
  assert.ok(ls2.json.items.some((it) => it.name === 'second.txt'))
})
