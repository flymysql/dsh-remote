import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { canonicalOfficialDirectory, evaluateOfficialBinding, officialHandleForAlias } from '../lib/official-environment.js'
import { createHost, machine } from './harness/plugin-host.js'
import { mountClient } from './harness/render.js'

const hosts = [{ handle: 'local', local: true }, { handle: 'ssh-fixture-a', local: false }, { handle: 'ssh-fixture-b', local: false }]
const binding = { bound: true, ws: '/var/work/project', alias: 'fixture-a' }

test('official mapping accepts only the same concrete alias and canonical workspace', () => {
  assert.equal(officialHandleForAlias('fixture-a'), 'ssh-fixture-a')
  assert.equal(officialHandleForAlias('bad alias'), '')
  assert.equal(canonicalOfficialDirectory('/private/var/work/project/'), '/var/work/project')
  assert.deepEqual(evaluateOfficialBinding({ binding, selection: { host: 'ssh-fixture-a', cwd: '/private/var/work/project' }, hosts }), {
    supported: true, handle: 'ssh-fixture-a', cwd: '/private/var/work/project', workspace: '/var/work/project', alias: 'fixture-a',
  })
  for (const [selection, code] of [
    [{ host: 'ssh-fixture-b', cwd: '/var/work/project' }, 'OFFICIAL_HOST_MISMATCH'],
    [{ host: 'ssh-fixture-a', cwd: '/var/other/project' }, 'OFFICIAL_DIRECTORY_MISMATCH'],
  ]) {
    const result = evaluateOfficialBinding({ binding, selection, hosts })
    assert.equal(result.supported, false)
    assert.equal(result.code, code)
  }
  assert.equal(evaluateOfficialBinding({ binding: { ...binding, alias: '' }, hosts }).code, 'OFFICIAL_ALIAS_REQUIRED')
  assert.equal(evaluateOfficialBinding({ binding, hosts, aliasMatched: false }).code, 'OFFICIAL_ALIAS_UNKNOWN')
})

async function setup(t, { alias = 'fixture-a', externalSelection, serviceName = 'toolExecHosts' } = {}) {
  const saved = alias ? machine({ id: 'alias', host: alias, useSshConfig: true }) : machine({ id: 'literal', host: '127.0.0.1' })
  const selections = new Map()
  const calls = []
  if (externalSelection) selections.set('remote', externalSelection)
  const service = {
    hosts: () => hosts,
    selectionOf: session => selections.get(session.id),
    async set(session, target) {
      calls.push({ session: session.id, target })
      if (target) selections.set(session.id, target)
      else selections.delete(session.id)
      return target
    },
  }
  const restrictions = []
  const agent = { id: 'remote', session: { id: 'remote', header: {} }, ctx: { get: () => ({ restrict(filter) { restrictions.push(filter); return () => { restrictions.push({ dispose: true }) } } }) } }
  const config = path.join(tmpdir(), `dsh-official-${Math.random().toString(36).slice(2)}.ssh`)
  writeFileSync(config, 'Host fixture-a fixture-b\n  HostName 127.0.0.1\n  User root\n')
  process.env.DSH_REMOTE_SSH_CONFIG = config
  const host = await createHost({
    machines: [saved], currentId: saved.id,
    services: {
      // 0.3.0 exec-host service name; older lines fall back to toolEnvironments.
      [serviceName]: service,
      sessions: { get: () => agent.session, list: () => [agent.session] },
      agents: { get: () => agent, list: () => [agent] },
    },
  })
  const cwd = path.join(host.root, 'fixture', 'mirror')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({ host: saved.host === 'fixture-a' ? '127.0.0.1' : saved.host, port: 22, username: 'root', remotePath: '/var/work/project', ...(alias ? { alias } : {}) }))
  agent.session.header.cwd = cwd
  t.after(async () => { delete process.env.DSH_REMOTE_SSH_CONFIG; rmSync(config, { force: true }); await host.dispose() })
  return { host, agent, service, selections, calls, restrictions }
}

for (const serviceName of ['toolEnvironments', 'toolExecHosts']) test(serviceName + ': explicit switch validates and records official selection, hides legacy tools, then restores them', async (t) => {
  const h = await setup(t, { serviceName })
  const initial = await h.host.call('/dsh-remote/environment?sessionId=remote', { method: 'GET' })
  assert.equal(initial.json.mode, 'plugin')
  assert.equal(initial.json.canUseOfficial, true, initial.raw)
  let waited = false
  h.agent.status = 'running'
  h.agent.whenIdle = async () => { waited = true; h.agent.status = 'idle' }
  const official = await h.host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'official' } })
  assert.equal(official.status, 200, official.raw)
  assert.equal(official.json.mode, 'official')
  assert.equal(official.json.host, 'ssh-fixture-a')
  assert.equal(waited, true, 'UI switching waits for the previous turn')
  assert.deepEqual(h.calls, [{ session: 'remote', target: { host: 'ssh-fixture-a', cwd: '/var/work/project' } }])
  assert.equal(h.restrictions.filter(filter => filter.deny).length, 1)
  const deny = h.restrictions.find(filter => filter.deny).deny
  assert.ok(deny.includes('rw_exec') && deny.includes('rw_read_file') && deny.includes('rw_memory_peer'))
  assert.equal(deny.includes('rw_environment'), false)
  assert.equal(h.host.tools.has('rw_environment'), true)
  assert.match(h.host.sections[0].text({ agent: h.agent }), /Official SSH execution environment/)

  const plugin = await h.host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'plugin' } })
  assert.equal(plugin.status, 200, plugin.raw)
  assert.equal(plugin.json.mode, 'plugin')
  assert.equal(h.service.selectionOf(h.agent.session), undefined)
  assert.ok(h.restrictions.some(filter => filter.dispose))
  h.agent.status = 'running'
  await assert.rejects(
    h.host.tool('rw_environment').execute({ action: 'official' }, { agent: h.agent }),
    error => error.code === 'OFFICIAL_SWITCH_BUSY',
    'an in-turn model switch is rejected instead of changing target mid-turn',
  )
})

test('an externally selected mismatched target fails closed without changing the binding', async (t) => {
  const h = await setup(t, { externalSelection: { host: 'ssh-fixture-b', cwd: '/var/other/project' } })
  const status = await h.host.call('/dsh-remote/environment?sessionId=remote', { method: 'GET' })
  assert.equal(status.json.mode, 'official')
  assert.equal(status.json.supported, false)
  assert.equal(status.json.code, 'OFFICIAL_HOST_MISMATCH', status.raw)
  assert.equal(status.json.workspace, '/var/work/project')
  assert.ok(h.restrictions.some(filter => filter.deny?.includes('rw_exec')))
  assert.match(h.host.sections[0].text({ agent: h.agent }), /Legacy rw_\* tools are disabled/)
})

test('execution chip shows the backend and performs an explicit switch', async () => {
  const calls = []
  const ui = mountClient({ fetch: async (url, options) => {
    // Apply the browser's RequestInit checks, including AbortSignal branding (#701).
    new Request(new URL(url, 'http://localhost'), options)
    calls.push({ url, options })
    const official = options?.method === 'POST'
    return { ok: true, status: 200, json: async () => ({ ok: true, bound: true, mode: official ? 'official' : 'plugin', backend: official ? 'official' : 'dsh-remote', host: official ? 'ssh-fixture-a' : '', cwd: official ? '/srv/project' : '', workspace: '/srv/project', canUseOfficial: true, canUsePlugin: true }) }
  } })
  try {
    const body = ui.body('conversation.session.header.utilities')
    let tree = await ui.settleComponent(body, { sessionId: 'remote' })
    assert.match(tree.props.title, /目录：\/srv\/project/)
    await ui.button(tree, /改用官方 SSH/).el.props.onClick()
    tree = await ui.settleComponent(body, { sessionId: 'remote' })
    assert.ok(ui.button(tree, /切回 dsh-remote/))
    assert.equal(tree.props['data-rw-execution'], 'official')
    assert.match(ui.textOf(tree), /官方 SSH/)
    assert.match(tree.props.title, /文件树和终端保持原绑定/)
    assert.ok(calls.some(call => call.url === '/dsh-remote/environment' && JSON.parse(call.options.body).action === 'official'))
  } finally { ui.dispose() }
})

test('workspaces without an available official backend do not add a header control', async (t) => {
  const ui = mountClient({
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ bound: true, mode: 'plugin', canUseOfficial: false }),
    }),
  })
  t.after(() => ui.dispose())
  const tree = await ui.settleComponent(ui.body('conversation.session.header.utilities'), { sessionId: 'remote' })
  assert.equal(tree, null)
})

test('literal SSH bindings are not offered official execution', async (t) => {
  const h = await setup(t, { alias: '' })
  const result = await h.host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'official' } })
  assert.equal(result.status, 409)
  assert.equal(result.json.code, 'OFFICIAL_ALIAS_REQUIRED')
  assert.equal(h.calls.length, 0)
})

test('execHostPolicy + execHosts (DSH 0.4.0): explicit switch updates allowed/current hosts and rolls back on error', async (t) => {
  const saved = machine({ id: 'alias', host: 'fixture-a', useSshConfig: true })
  const allowed = new Map()
  const current = new Map()
  let failNextSetCurrent = false
  const policy = {
    localAlias: 'local',
    allowedHosts: (session) => allowed.get(session.id) || [{ kind: 'local' }],
    setAllowedHosts: (session, list) => { allowed.set(session.id, list) },
    currentHost: (session) => current.get(session.id) || { kind: 'local' },
    async setCurrentHost(agent, target) {
      if (failNextSetCurrent) { failNextSetCurrent = false; throw new Error('WORKTREE_HOST_UNSUPPORTED') }
      current.set(agent.session.id, target)
    },
  }
  const execHosts = {
    list: () => [
      { handle: 'ssh-fixture-a', displayName: 'fixture-a' },
      { handle: 'ssh-fixture-b', displayName: 'fixture-b' },
    ],
  }
  const restrictions = []
  const agent = { id: 'remote', session: { id: 'remote', header: {} }, ctx: { get: () => ({ restrict(filter) { restrictions.push(filter); return () => { restrictions.push({ dispose: true }) } } }) } }
  const config = path.join(tmpdir(), `dsh-official-040-${Math.random().toString(36).slice(2)}.ssh`)
  writeFileSync(config, 'Host fixture-a fixture-b\n  HostName 127.0.0.1\n  User root\n')
  process.env.DSH_REMOTE_SSH_CONFIG = config
  const host = await createHost({
    machines: [saved], currentId: saved.id,
    services: {
      execHostPolicy: policy,
      execHosts,
      sessions: { get: () => agent.session, list: () => [agent.session] },
      agents: { get: () => agent, list: () => [agent] },
    },
  })
  const cwd = path.join(host.root, 'fixture', 'mirror')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({ host: '127.0.0.1', port: 22, username: 'root', remotePath: '/var/work/project', alias: 'fixture-a' }))
  agent.session.header.cwd = cwd
  t.after(async () => { delete process.env.DSH_REMOTE_SSH_CONFIG; rmSync(config, { force: true }); await host.dispose() })

  const initial = await host.call('/dsh-remote/environment?sessionId=remote', { method: 'GET' })
  assert.equal(initial.json.mode, 'plugin')
  assert.equal(initial.json.canUseOfficial, true, initial.raw)
  assert.match(host.tool('rw_environment').description, /\b0\.4\.0-alpha\.1\b/)

  // Failed setCurrentHost must roll back allowedHosts so the session stays usable locally.
  failNextSetCurrent = true
  const failed = await host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'official' } })
  assert.equal(failed.status, 500)
  assert.deepEqual(policy.allowedHosts(agent.session), [{ kind: 'local' }])
  assert.deepEqual(policy.currentHost(agent.session), { kind: 'local' })

  const official = await host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'official' } })
  assert.equal(official.status, 200, official.raw)
  assert.equal(official.json.mode, 'official')
  assert.equal(official.json.host, 'ssh-fixture-a')
  assert.deepEqual(policy.allowedHosts(agent.session), [{ kind: 'exec-host', id: 'ssh-fixture-a', cwd: '/var/work/project' }])
  assert.deepEqual(policy.currentHost(agent.session), { kind: 'exec-host', id: 'ssh-fixture-a', cwd: '/var/work/project' })
  assert.equal(restrictions.filter(filter => filter.deny).length, 1)

  const plugin = await host.call('/dsh-remote/environment', { body: { sessionId: 'remote', action: 'plugin' } })
  assert.equal(plugin.status, 200, plugin.raw)
  assert.equal(plugin.json.mode, 'plugin')
  assert.deepEqual(policy.allowedHosts(agent.session), [{ kind: 'local' }])
  assert.deepEqual(policy.currentHost(agent.session), { kind: 'local' })
  assert.ok(restrictions.some(filter => filter.dispose))
})
