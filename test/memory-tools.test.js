// End-to-end coverage of the rw_memory_* tool surface through the plugin host
// harness — the same path the model drives. The hub lives in the isolated
// DSH_HOME, so these tests also pin the on-disk layout.
//
// Session-bound behaviour (project/machine scope, recall injection) is driven
// with a hand-built mirror + exec context, the same pattern the remote-skills
// integration tests use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'
import { createMemoryStore } from '../lib/memory-store.js'
import { shortHash } from '../lib/paths.js'

const mirrorMeta = (dir, extra = {}) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: 1, username: 'root', remotePath: '/home/root/proj', ...extra,
  }, null, 2))
}
const execFor = (cwd, id = 's-1') => ({ agent: { id, session: { id, header: { cwd } } } })

test('rw_memory_write/search/list round-trip a global entry in the isolated hub', async () => {
  const host = await createHost()
  try {
    const w = await host.run('rw_memory_write', { content: 'prefer -j32 for kvstore builds', tags: 'build,make' })
    assert.match(w.text, /Memory saved: \d{8}-\d{6}-[0-9a-f]{6} \(scope=global/)
    assert.match(w.text, /tags=build,make/)

    const hubDir = path.join(process.env.DSH_HOME, 'remote-memory')
    const files = readdirSync(path.join(hubDir, 'global')).filter((f) => f.endsWith('.md'))
    assert.equal(files.length, 1)

    const s = await host.run('rw_memory_search', { query: 'kvstore build' })
    assert.match(s.text, /prefer -j32/)
    assert.match(s.text, /pools: global=1/)

    const l = await host.run('rw_memory_list', {})
    assert.match(l.text, /prefer -j32/)
    assert.match(l.text, /1 of 1 entries/)
  } finally { await host.dispose() }
})

test('rw_memory_write refuses credentials and bad scopes with actionable errors', async () => {
  const host = await createHost()
  try {
    await assert.rejects(
      () => host.run('rw_memory_write', { content: 'deploy with password: hunter2secret' }),
      (e) => /credentials/.test(e.message) && /credential-assignment/.test(e.message),
    )
    await assert.rejects(
      () => host.run('rw_memory_write', { content: 'x', scope: 'nonsense' }),
      (e) => /scope must be one of/.test(e.message),
    )
    // No caller context + no active machine → project scope has no identity.
    await assert.rejects(
      () => host.run('rw_memory_write', { content: 'x', scope: 'project' }),
      (e) => /needs a remote workspace/.test(e.message),
    )
  } finally { await host.dispose() }
})

test('memory.enabled=false refuses the tool surface', async () => {
  const host = await createHost({ config: { memory: { enabled: false } } })
  try {
    await assert.rejects(() => host.run('rw_memory_write', { content: 'x' }), (e) => /disabled/.test(e.message))
    await assert.rejects(() => host.run('rw_memory_search', { query: 'x' }), (e) => /disabled/.test(e.message))
  } finally { await host.dispose() }
})

test('a session bound to a mirror writes project memories under the DECLARED project id', async () => {
  const host = await createHost()
  try {
    const mirror = path.join(process.env.DSH_HOME, 'remote-workspaces', 'h-u-1', 'proj')
    mirrorMeta(mirror)
    // The declaration rides rw_sync down to the mirror — that is the pinning
    // mechanism for a machine-independent project identity.
    mkdirSync(path.join(mirror, '.dsh-memory'), { recursive: true })
    writeFileSync(path.join(mirror, '.dsh-memory', 'project.json'), JSON.stringify({ project: 'My_Proj.01' }))

    const w = await host.tool('rw_memory_write').execute(
      { content: 'kvstore needs devtoolset-11 on this cluster', scope: 'project', tags: 'build' },
      execFor(mirror),
    )
    assert.match(w.text, /scope=project, project=my_proj.01/)

    // The identity is cached into the mirror meta for OFFLINE recall later.
    const meta = JSON.parse(readFileSync(path.join(mirror, '.dsh-remote-meta.json'), 'utf8'))
    assert.equal(meta.projectId, 'my_proj.01')

    const s = await host.tool('rw_memory_search').execute({ query: 'devtoolset' }, execFor(mirror))
    assert.match(s.text, /devtoolset-11/)
    assert.match(s.text, /project=1/)

    // Machine scope keys on the mirror identity (no alias here → user@host-port).
    const mw = await host.tool('rw_memory_write').execute(
      { content: 'this box has 96 cores', scope: 'machine' },
      execFor(mirror),
    )
    assert.match(mw.text, /scope=machine, machine=root@127.0.0.1-1/)
  } finally { await host.dispose() }
})

test('supersedes hides the replaced entry from search and list', async () => {
  const host = await createHost()
  try {
    const a = await host.run('rw_memory_write', { content: 'use make' })
    const idA = a.text.match(/Memory saved: (\S+) /)[1]
    await host.run('rw_memory_write', { content: 'use bazel now', supersedes: idA })
    const s = await host.run('rw_memory_search', { query: 'use' })
    assert.ok(!s.text.includes('use make'), 'the superseded entry is hidden')
    assert.match(s.text, /use bazel now/)
    const l = await host.run('rw_memory_list', {})
    assert.match(l.text, new RegExp('supersedes ' + idA))
  } finally { await host.dispose() }
})

function recallText(host, mirror, id) {
  const messages = []
  const { agent } = execFor(mirror, id)
  agent.inbox = { prepend: (_, msg) => messages.push(msg.content[0].text) }
  for (const fn of host.listeners.get('agent/created') || []) fn({ agent })
  return messages.join('\n')
}

test('offline project memories follow the SSH workspace across sessions, never an ambiguous legacy pool', async t => {
  const host = await createHost({ config: { commandTimeoutMs: 800, connectTimeoutMs: 800 } })
  t.after(() => host.dispose())
  const store = createMemoryStore({ hubDir: path.join(process.env.DSH_HOME, 'remote-memory') })
  const legacy = 'ws-' + shortHash('/home/root/proj')
  store.write({ scope: 'project', project: legacy, content: 'ambiguous path-only entry' })
  const mirror = path.join(host.root, 'machine', 'proj')
  mirrorMeta(mirror) // loopback port 1, no declaration and no reachable Git server
  const call = (name, args = {}, dir = mirror) => host.tool(name).execute({ scope: 'project', ...args }, execFor(dir, 'fresh'))
  const saved = await host.tool('rw_memory_write').execute({ content: 'Offline build uses ninja' }, execFor(mirror))
  const key = saved.text.match(/scope=project, project=(ws-[0-9a-f]{24})/)[1]
  assert.match(saved.text, /Temporary project identity for this SSH workspace/)
  assert.match(saved.text, /Older path-only entries are not imported/)
  assert.equal(JSON.parse(readFileSync(path.join(mirror, '.dsh-remote-meta.json'))).projectId, undefined)
  assert.match((await call('rw_memory_search', { query: 'ninja' })).text, /Offline build uses ninja/)
  const list = (await call('rw_memory_list')).text
  assert.match(list, /Offline build uses ninja/)
  assert.doesNotMatch(list, /ambiguous/)
  assert.match(recallText(host, mirror, 'reopened'), /Offline build uses ninja/)

  for (const [field, value] of Object.entries({ host: '127.0.0.2', username: 'other', port: 2, alias: 'different', remotePath: '/elsewhere' })) {
    const other = path.join(host.root, 'other-' + field, 'proj')
    mirrorMeta(other, { [field]: value })
    assert.match((await call('rw_memory_list', {}, other)).text, /total=0/)
    assert.doesNotMatch((await call('rw_memory_search', { query: 'ninja' }, other)).text, /Offline build/)
    assert.equal(recallText(host, other, 'other-' + field), '')
  }
  mkdirSync(path.join(mirror, '.dsh-memory'))
  writeFileSync(path.join(mirror, '.dsh-memory', 'project.json'), JSON.stringify({ project: 'declared' }))
  const changed = (await call('rw_memory_list')).text
  assert.match(changed, /total=0/)
  assert.match(changed, /Earlier workspace memories remain separate/)
  assert.ok(changed.includes(key))
  assert.match((await call('rw_memory_write', { content: 'Shared build convention' })).text, /project=declared/)
  const current = recallText(host, mirror, 'declared')
  assert.match(current, /Shared build convention/)
  assert.doesNotMatch(current, /Offline build|ambiguous/)
  assert.equal(store.list({ scope: 'project', project: key }).total, 1)
  assert.equal(store.list({ scope: 'project', project: legacy }).total, 1)
})

test('no-Git SSH workspace recalls offline, then adopts a Git origin without moving earlier entries', async t => {
  let gitUrl = '', probes = 0
  const ssh = await startFakeSsh({
    onExec(cmd) {
      if (!cmd.includes('remote get-url origin')) return
      probes++
      return gitUrl ? { stdout: gitUrl + '\n' } : { code: 128, stderr: 'not a git repository' }
    },
  })
  t.after(() => ssh.close())
  const m = machine({ host: '127.0.0.1', port: ssh.port, username: 'root', password: 'pw', hostKeyMode: 'off' })
  const host = await createHost({ machines: [m], currentId: m.id })
  t.after(() => host.dispose())
  const mirror = path.join(host.root, 'ssh', 'proj')
  mirrorMeta(mirror, { port: ssh.port })
  const call = (name, args = {}) => host.tool(name).execute({ scope: 'project', ...args }, execFor(mirror))
  assert.match((await call('rw_memory_write', { content: 'SVN working copy' })).text, /project=ws-/)
  assert.equal(probes, 1)
  gitUrl = 'git@example.org:team/new.git'
  assert.match(recallText(host, mirror, 'before-git'), /SVN working copy/)
  assert.match((await call('rw_memory_search', { query: 'SVN' })).text, /SVN working copy/)
  assert.equal(probes, 1, 'recall and search do not probe Git')
  const after = (await call('rw_memory_write', { content: 'Git instructions' })).text
  assert.match(after, /project=example.org-team-new/)
  assert.match(after, /remain separate/)
  assert.equal(probes, 2)
  const current = (await call('rw_memory_list')).text
  assert.match(current, /Git instructions/)
  assert.doesNotMatch(current, /SVN working copy/)
  assert.equal(probes, 2)
  mkdirSync(path.join(mirror, '.dsh-memory'))
  writeFileSync(path.join(mirror, '.dsh-memory', 'project.json'), '{"project":"override"}')
  assert.match((await call('rw_memory_write', { content: 'Explicit declaration' })).text, /project=override/)
  assert.doesNotMatch((await call('rw_memory_list')).text, /Git instructions|SVN working copy/)
  assert.equal(probes, 2)
})

test('a workspace rebound during Git discovery cannot inherit the old origin or receive its entry', async t => {
  const ssh = await startFakeSsh({
    onExec(cmd) {
      if (!cmd.includes('remote get-url origin')) return
      mirrorMeta(mirror, { host: '127.0.0.2', port: ssh.port })
      return { stdout: 'git@example.org:team/old.git\n' }
    },
  })
  t.after(() => ssh.close())
  const m = machine({ host: '127.0.0.1', port: ssh.port, username: 'root', password: 'pw', hostKeyMode: 'off' })
  const host = await createHost({ machines: [m], currentId: m.id })
  t.after(() => host.dispose())
  const mirror = path.join(host.root, 'ssh', 'proj')
  mirrorMeta(mirror, { port: ssh.port })
  await assert.rejects(host.tool('rw_memory_write').execute({ content: 'from old host' }, execFor(mirror)), /changed during lookup/)
  assert.equal(JSON.parse(readFileSync(path.join(mirror, '.dsh-remote-meta.json'))).projectId, undefined)
  assert.equal(existsSync(path.join(process.env.DSH_HOME, 'remote-memory', 'projects')), false)
})

test('agent/created injects a recall message into a remote-bound session (offline identity only)', async () => {
  const host = await createHost({ config: { memory: { recallLimit: 3 } } })
  try {
    const mirror = path.join(process.env.DSH_HOME, 'remote-workspaces', 'h-u-1', 'proj')
    mirrorMeta(mirror)
    mkdirSync(path.join(mirror, '.dsh-memory'), { recursive: true })
    writeFileSync(path.join(mirror, '.dsh-memory', 'project.json'), JSON.stringify({ project: 'pinned' }))
    // Seed the hub with one project memory + one machine memory.
    await host.tool('rw_memory_write').execute({ content: 'project memory one', scope: 'project' }, execFor(mirror))
    await host.tool('rw_memory_write').execute({ content: 'machine memory one', scope: 'machine' }, execFor(mirror))

    const injected = []
    const agent = {
      id: 'agent-1',
      session: { id: 'agent-1', header: { cwd: mirror } },
      inbox: { prepend: (slot, msg) => injected.push({ slot, msg }) },
    }
    for (const fn of host.listeners.get('agent/created') || []) fn({ agent })
    assert.equal(injected.length, 1, 'exactly one recall message, next-step slot')
    const text = injected[0].msg.content[0].text
    assert.match(text, /project memory one/)
    assert.match(text, /machine memory one/)
    assert.equal(injected[0].msg.source.kind, 'dsh-remote-memory')

    // Second dispatch for the same agent+project is a no-op (once per session).
    for (const fn of host.listeners.get('agent/created') || []) fn({ agent })
    assert.equal(injected.length, 1)

    // A LOCAL session gets no injection at all.
    const localAgent = {
      id: 'agent-2',
      session: { id: 'agent-2', header: { cwd: path.join(tmpdir()) } },
      inbox: { prepend: (slot, msg) => injected.push({ slot, msg }) },
    }
    for (const fn of host.listeners.get('agent/created') || []) fn({ agent: localAgent })
    assert.equal(injected.length, 1)
  } finally { await host.dispose() }
})

test('the exec-count digest suggestion fires once per remote session, gated by config', async () => {
  const host = await createHost({ config: { memory: { digestSuggestAfter: 2 } } })
  try {
    const mirror = path.join(process.env.DSH_HOME, 'remote-workspaces', 'h-u-1', 'proj')
    mirrorMeta(mirror)
    mkdirSync(path.join(mirror, '.dsh-memory'), { recursive: true })
    writeFileSync(path.join(mirror, '.dsh-memory', 'project.json'), JSON.stringify({ project: 'pinned' }))
    const injected = []
    const agent = {
      id: 'agent-1',
      session: { id: 'agent-1', header: { cwd: mirror } },
      inbox: { prepend: (slot, msg) => injected.push({ slot, msg }) },
    }
    const fire = () => { for (const fn of host.listeners.get('tools/result') || []) fn({ name: 'rw_exec' }, { name: 'rw_exec', agent }) }

    fire()
    assert.equal(injected.length, 0, 'below the threshold')
    fire()
    assert.equal(injected.length, 1, 'at the threshold')
    fire()
    fire()
    assert.equal(injected.length, 1, 'once per session')
    assert.match(injected[0].msg.content[0].text, /rw_memory_write/)
    assert.equal(injected[0].msg.source.form, 'memory-suggest')
  } finally { await host.dispose() }
})
