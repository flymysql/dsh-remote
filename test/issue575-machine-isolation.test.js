// Issue #575 — cross-machine isolation.
//
// Three independent leaks, all of the same shape (one machine's state attributed
// to another):
//   2. applyMachine() inherited the PREVIOUS machine's `config.workspace` when the
//      new record had none — switching to a workspace-less machine silently reused
//      another host's remote path.
//   3. poolKey() ignored the ~/.ssh/config ALIAS, so two aliases reaching the SAME
//      private address through DIFFERENT jump hosts shared one pool (and one
//      terminal fence / `@` file index) and tore each other's connection down.
//   4a. forgetRemotePath() cleared every machine whose path matched, so deleting
//      host A's /srv/app also forgot host B's identical path; and delete through a
//      symlinked $DSH_HOME matched only the realpath, leaving the workspace
//      registered forever.
//   4c. hostApi.listDir(), addressed to the ACTIVE machine, did not notice the
//      active machine being switched while detect()/sftp() were awaiting and
//      answered a listing labelled with the machine it had resolved before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyMachine } from '../lib/registry.js'
import { applyConnectTarget } from '../lib/connect-target.js'
import { poolKey, resolveMirror } from '../lib/binding.js'
import { createHostApi } from '../lib/host-api.js'
import { createHost, machine } from './harness/plugin-host.js'
import { MemFs, makeSftp, seed } from './helpers.js'

// ── 2) applyMachine: the workspace belongs to one machine ────────────────────

test('applyMachine: switching to a machine WITHOUT a workspace does not inherit the previous host path', () => {
  const config = { host: 'a.example', port: 22, username: 'root', workspace: '/srv/app' }
  applyMachine(config, { host: 'b.example', port: 22, username: 'root' })
  assert.equal(config.workspace, '', "machine A's remote path must not become machine B's workspace")

  // Re-applying the SAME machine (POST /current on every picker keystroke) keeps
  // the live workspace: it still belongs to that machine.
  const same = { host: 'a.example', port: 22, username: 'root', workspace: '/srv/app' }
  applyMachine(same, { host: 'a.example', port: 22, username: 'root' })
  assert.equal(same.workspace, '/srv/app')

  // A record that HAS a workspace still wins.
  applyMachine(same, { host: 'b.example', port: 22, username: 'root', workspace: '/srv/b' })
  assert.equal(same.workspace, '/srv/b')

  // A pre-seeded workspace on a config with no machine yet is the plugin's own
  // default, not another machine's leftovers: it survives the first apply.
  const fresh = { host: '', workspace: '/seed' }
  applyMachine(fresh, { host: 'c.example' })
  assert.equal(fresh.workspace, '/seed')
})

// ── 3) poolKey: the ssh-config alias is part of the identity ────────────────

test('poolKey: two aliases to the same private address through different jump hosts never share a pool', () => {
  // What the issue describes: two ~/.ssh/config aliases whose HostName is the
  // same 10.0.1.5:22 but whose ProxyJump differs. The mirror records the resolved
  // address PLUS the alias, and that alias is the only thing distinguishing them.
  const alpha = { host: '10.0.1.5', port: 22, username: 'root', alias: 'jump-alpha' }
  const beta = { host: '10.0.1.5', port: 22, username: 'root', alias: 'jump-beta' }
  assert.notEqual(poolKey(alpha), poolKey(beta), 'same endpoint + different alias must be a different pool')
  assert.equal(poolKey(alpha), poolKey({ ...alpha }), 'the same identity still shares one pool')
  // Literal machines keep the historic key byte-for-byte (no alias → no suffix).
  assert.equal(poolKey({ host: 'h', username: 'u' }), 'u@h:22')
  assert.equal(poolKey({ host: 'h', username: 'u', alias: '' }), 'u@h:22')
})

test('poolKey: two real mirrors for different aliases of the same address get different keys', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-mirrors-'))
  try {
    const meta = (alias) => JSON.stringify({ host: '10.0.1.5', port: 22, username: 'root', remotePath: '/srv/app', alias })
    const dirA = path.join(root, 'a-root-22', 'app')
    const dirB = path.join(root, 'b-root-22', 'app')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    writeFileSync(path.join(dirA, '.dsh-remote-meta.json'), meta('jump-alpha'))
    writeFileSync(path.join(dirB, '.dsh-remote-meta.json'), meta('jump-beta'))
    const mirA = resolveMirror(dirA, root)
    const mirB = resolveMirror(dirB, root)
    assert.equal(mirA.machine.alias, 'jump-alpha')
    assert.equal(mirB.machine.alias, 'jump-beta')
    assert.notEqual(poolKey(mirA.machine), poolKey(mirB.machine),
      'the two mirrors must not resolve to one shared ActivePool')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ── 4a) deleting one machine's workspace must not clear another's ───────────

test('deleteRemoteWorkspace forgets the path on ITS machine only', async () => {
  const host = await createHost({
    machines: [
      machine({ id: 'm-a', name: 'host-a', host: '10.0.0.9', recentWorkspaces: ['/srv/app'], workspace: '/srv/app' }),
      machine({ id: 'm-b', name: 'host-b', host: '10.0.0.10', recentWorkspaces: ['/srv/app'], workspace: '/srv/app' }),
    ],
    currentId: 'm-a',
  })
  try {
    const ensured = await host.api.ensureRemoteWorkspace({ machineId: 'm-a', remotePath: '/srv/app', register: false })
    const result = await host.api.deleteRemoteWorkspace({ localMirror: ensured.localMirror, force: true })
    assert.equal(result.removedMirror, true)
    assert.equal(result.removedRecents, 1)
    assert.equal(result.clearedMachineWorkspace, 1)

    const [a, b] = host.readMachines()
    assert.deepEqual(a.recentWorkspaces, [], "host A's own entry is forgotten")
    assert.equal(a.workspace, '', "host A's own current workspace is cleared")
    assert.deepEqual(b.recentWorkspaces, ['/srv/app'], "host B's identical path must survive")
    assert.equal(b.workspace, '/srv/app', "host B's current workspace must survive")
  } finally { await host.dispose() }
})

test('deleteRemoteWorkspace drops a registration recorded through a symlinked $DSH_HOME', async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-link-'))
  try {
    const realHome = path.join(base, 'real-home')
    const mirrorReal = path.join(realHome, 'remote-workspaces', 'host-user-22', 'proj')
    mkdirSync(mirrorReal, { recursive: true })
    writeFileSync(path.join(mirrorReal, '.dsh-remote-meta.json'),
      JSON.stringify({ host: '10.0.0.9', port: 22, username: 'root', remotePath: '/srv/proj' }))
    const linkHome = path.join(base, 'home-link')
    try {
      symlinkSync(realHome, linkHome, 'dir')
    } catch (err) {
      t.skip('this host cannot create a directory symlink: ' + err.message)
      return
    }
    // The spelling ensureMirror() would have registered: it builds from the
    // $DSH_HOME string, which runs through the symlink.
    const mirrorRootLink = path.join(linkHome, 'remote-workspaces')
    const mirrorLink = path.join(mirrorRootLink, 'host-user-22', 'proj')
    const registry = {
      records: [{ id: 'w-link', path: mirrorLink, title: 'host-proj' }],
      list() { return [...this.records] },
      async resolveByPath(p) { return this.records.find((w) => w.path === p) || null },
      async delete(id) {
        const i = this.records.findIndex((w) => w.id === id)
        if (i < 0) return false
        this.records.splice(i, 1)
        return true
      },
    }
    const api = createHostApi({
      workspaceRoot: () => mirrorRootLink,
      sessionsRoot: () => path.join(realHome, 'sessions'),
      workspaceRegistry: () => registry,
      forgetRemotePath: async () => ({ recents: 0, current: 0 }),
      listRemoteProjects: () => [],
      listMachinesView: () => ({ machines: [], currentId: null }),
      isSessionLive: () => false,
      listLiveWorkspaceSessions: () => [],
    })
    const result = await api.deleteRemoteWorkspace({ localMirror: mirrorLink, force: true, deleteSessions: false })
    assert.equal(result.removedRegistration, true,
      'a symlinked $DSH_HOME must not leave the workspace registered forever')
    assert.deepEqual(registry.records, [])
    assert.equal(existsSync(mirrorReal), false, 'the mirror itself is still deleted')
  } finally { rmSync(base, { recursive: true, force: true }) }
})

// ── 4c) listDir must notice the active machine changing under it ────────────

function listDirRaceDeps(switchDuring) {
  const state = { machine: 'm-1' }
  const fs = new MemFs()
  seed(fs, { '/srv/proj/a.txt': 'x' })
  const pool = {
    platform: 'posix',
    config: {},
    async detect() {
      if (switchDuring === 'detect') state.machine = 'm-2'
      return 'posix'
    },
    async sftp() {
      if (switchDuring === 'sftp') state.machine = 'm-2'
      return makeSftp(fs)
    },
  }
  const snapshot = () => (state.machine === 'm-1'
    ? { currentId: 'm-1', host: '10.0.0.9', port: 22, username: 'root', connected: true, platform: 'posix' }
    : { currentId: 'm-2', host: '10.0.0.10', port: 22, username: 'root', connected: true, platform: 'posix' })
  return createHostApi({
    statusSnapshot: () => snapshot(),
    resolveDirBinding: async () => ({
      pool,
      ws: '/srv/proj',
      bound: false,
      machine: { id: 'm-1', name: 'host-a', host: '10.0.0.9', port: 22, username: 'root' },
    }),
  })
}

test('listDir refuses a listing when the ACTIVE machine switches during detect()', async () => {
  const api = listDirRaceDeps('detect')
  await assert.rejects(api.listDir({ path: '/srv/proj' }), (err) => err.code === 'NO_ACTIVE_MACHINE')
})

test('listDir refuses a listing when the ACTIVE machine switches during sftp()', async () => {
  const api = listDirRaceDeps('sftp')
  await assert.rejects(api.listDir({ path: '/srv/proj' }), (err) => err.code === 'NO_ACTIVE_MACHINE')
})

test('listDir addressed to an explicit machine does not care about the active machine', async () => {
  const api = listDirRaceDeps('detect')
  const listing = await api.listDir({ machineId: 'm-1', path: '/srv/proj' })
  assert.equal(listing.machine.id, 'm-1')
  assert.ok(listing.items.some((item) => item.name === 'a.txt'))
})

test('listDir still fences active-pool calls when sessionId is passed and after Windows drive listing', async () => {
  const api = listDirRaceDeps('detect')
  await assert.rejects(api.listDir({ sessionId: 's-1', path: '/srv/proj' }), (err) => err.code === 'NO_ACTIVE_MACHINE')

  const state = { machine: 'm-1' }
  const winApi = createHostApi({
    statusSnapshot: () => (state.machine === 'm-1'
      ? { currentId: 'm-1', host: 'win-a', port: 22, username: 'dev', connected: true, platform: 'windows' }
      : { currentId: 'm-2', host: 'win-b', port: 22, username: 'dev', connected: true, platform: 'windows' }),
    resolveDirBinding: async () => ({
      pool: {
        platform: 'windows',
        config: {},
        async detect() { return 'windows' },
        async exec() {
          state.machine = 'm-2'
          return { code: 0, stdout: 'Drives: C:\\ D:\\\r\n', stderr: '' }
        },
      },
      ws: '',
      bound: false,
      machine: { id: 'm-1', name: 'win-a', host: 'win-a', port: 22, username: 'dev' },
    }),
  })
  await assert.rejects(winApi.listDir({ path: '/' }), (err) => err.code === 'NO_ACTIVE_MACHINE')
})

test('applyMachine preserves workspace across OpenSSH alias re-apply and clears it across distinct aliases sharing an IP', () => {
  const cfg = { host: '', port: 22, username: '', workspace: '' }
  const alpha = { host: '10.0.1.5', port: 22, username: 'dev', sshAlias: 'jump-alpha', useSshConfig: true, backend: 'openssh', workspace: '/srv/alpha' }
  applyMachine(cfg, alpha)
  applyConnectTarget(cfg, alpha)
  assert.equal(cfg.host, 'jump-alpha')
  assert.equal(cfg.username, '')

  // Re-applying the SAME alias record (with empty workspace) must NOT lose /srv/alpha.
  applyMachine(cfg, { ...alpha, workspace: '' })
  assert.equal(cfg.workspace, '/srv/alpha', 'same OpenSSH alias keeps its live workspace')

  // Switching to a DIFFERENT alias that resolves to the SAME IP must clear /srv/alpha.
  const beta = { host: '10.0.1.5', port: 22, username: 'dev', sshAlias: 'jump-beta', backend: 'native', workspace: '' }
  applyMachine(cfg, beta)
  assert.equal(cfg.workspace, '', 'distinct alias sharing the same IP must not inherit previous workspace')
})
