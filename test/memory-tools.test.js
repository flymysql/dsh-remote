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
import { createHost } from './harness/plugin-host.js'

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

test('project scope without a declaration falls back to the workspace hash and says so', async () => {
  const host = await createHost({ config: { commandTimeoutMs: 800, connectTimeoutMs: 800 } })
  try {
    const mirror = path.join(process.env.DSH_HOME, 'remote-workspaces', 'h-u-1', 'proj')
    mirrorMeta(mirror) // no .dsh-memory/project.json, host:port 1 refuses fast
    const w = await host.tool('rw_memory_write').execute(
      { content: 'fact', scope: 'project' },
      execFor(mirror),
    )
    assert.match(w.text, /scope=project, project=ws-/)
    assert.match(w.text, /fell back to a path hash/, 'the tool tells the model how to pin the identity')
  } finally { await host.dispose() }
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
