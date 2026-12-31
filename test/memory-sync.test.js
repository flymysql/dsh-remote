// Coverage for lib/memory-sync.js — the two opt-in hub transports.
//
// git sync runs against an injected spawn (the SEQUENCE is the contract: the
// union-merge argument depends on pull --rebase before push, and on never
// running two sequences at once); peer sync runs against the in-memory SFTP
// surface from test/helpers.js, same as the sync/search suites.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMemoryStore, buildManifest, contentHash, MEMORY_MANIFEST } from '../lib/memory-store.js'
import { createGitSyncer, peerPush, peerPull, ensureRemoteDir, renderMemoryExport } from '../lib/memory-sync.js'
import { MemFs, makeSftp } from './helpers.js'

const hub = () => mkdtempSync(path.join(tmpdir(), 'dsh-memory-sync-'))

// ── git hub sync ───────────────────────────────────────────────────────────

/** A scripted git: `responses` maps a joined-args prefix → result. */
function fakeSpawn(log = [], responses = {}) {
  return (args) => {
    const joined = args.join(' ')
    log.push(joined)
    for (const [prefix, result] of Object.entries(responses)) {
      if (joined.startsWith(prefix)) return Promise.resolve(result)
    }
    return Promise.resolve({ code: 0, stdout: '', stderr: '' })
  }
}

test('git sync bootstraps a repo, wires the remote, then pull --rebase + push', async () => {
  const dir = hub()
  const log = []
  const syncer = createGitSyncer({
    hubDir: dir,
    remote: 'https://example.invalid/mem.git',
    spawn: fakeSpawn(log, { 'remote get-url origin': { code: 1, stdout: '', stderr: 'error: no such remote' } }),
  })
  const res = await syncer.sync()
  assert.equal(res.ok, true)
  assert.deepEqual(res.actions, ['init', 'remote-add', 'commit', 'pull', 'push'])
  // The exact sequence the union-merge depends on:
  assert.equal(log[0], 'init -b main')
  const addAt = log.findIndex((c) => c === 'add -A')
  const commitAt = log.findIndex((c) => c.includes(' commit -m '))
  assert.ok(addAt >= 0 && commitAt > addAt, 'add -A strictly before commit')
  const pull = log.findIndex((c) => c.startsWith('pull --rebase'))
  const push = log.findIndex((c) => c === 'push -u -- origin main')
  assert.ok(pull >= 0 && push > pull, 'pull --rebase strictly before push')
  assert.ok(log.some((c) => c.includes('user.name=dsh-remote')), 'commit identity via -c, never the user gitconfig')
  rmSync(dir, { recursive: true, force: true })
})

test('git sync tolerates nothing-to-commit and an empty remote on first push', async () => {
  const dir = hub()
  const log = []
  const syncer = createGitSyncer({
    hubDir: dir,
    remote: 'https://example.invalid/mem.git',
    spawn: (args) => {
      const joined = args.join(' ')
      log.push(joined)
      if (joined === 'remote get-url origin') return Promise.resolve({ code: 0, stdout: 'https://example.invalid/mem.git\n', stderr: '' })
      if (joined.includes(' commit ')) return Promise.resolve({ code: 1, stdout: 'nothing to commit, working tree clean', stderr: '' })
      if (joined.startsWith('pull --rebase')) return Promise.resolve({ code: 1, stdout: '', stderr: "fatal: couldn't find remote ref refs/heads/main" })
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    },
  })
  const res = await syncer.sync()
  assert.equal(res.ok, true, 'nothing-to-commit + empty remote is the normal first-push bootstrap')
  assert.deepEqual(res.actions, ['init', 'push'], 'no commit action on a clean tree; a tolerated pull records nothing')
  assert.ok(!log.some((c) => c.startsWith('remote add') || c.startsWith('remote set-url')), 'the matching remote is left alone')
  rmSync(dir, { recursive: true, force: true })
})

test('git sync updates a changed remote url and reports a hard push failure', async () => {
  const dir = hub()
  mkdirSync(path.join(dir, '.git'), { recursive: true }) // skip init
  const setUrl = []
  let syncer = createGitSyncer({
    hubDir: dir,
    remote: 'https://new.invalid/mem.git',
    spawn: (args) => {
      const joined = args.join(' ')
      if (joined === 'remote get-url origin') return Promise.resolve({ code: 0, stdout: 'https://old.invalid/mem.git\n', stderr: '' })
      if (joined.startsWith('remote set-url')) { setUrl.push(joined); return Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    },
  })
  assert.equal((await syncer.sync()).ok, true)
  assert.deepEqual(setUrl, ['remote set-url -- origin https://new.invalid/mem.git'])

  syncer = createGitSyncer({
    hubDir: dir,
    remote: 'https://example.invalid/mem.git',
    spawn: fakeSpawn([], {
      'remote get-url origin': { code: 0, stdout: 'https://example.invalid/mem.git\n', stderr: '' },
      'push -u': { code: 128, stdout: '', stderr: 'ERROR: permission denied' },
    }),
  })
  const failed = await syncer.sync()
  assert.equal(failed.ok, false)
  assert.match(failed.error, /permission denied/)
  rmSync(dir, { recursive: true, force: true })
})

test('git sync rejects option-like and dangerous-protocol remote/branch values (#721)', async () => {
  const dir = hub()
  const called = []
  const spawn = (args) => { called.push(args); return Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
  for (const remote of ['--upload-pack=id', 'ext::sh -c id', 'fd::3/repo', 'helper::repo',
    'unapproved://service', 'bad\n', ' leading', 'ssh://invalid host/memory', 'external_helper::repo', {}]) {
    const res = await createGitSyncer({ hubDir: dir, remote, spawn }).sync()
    assert.equal(res.ok, false)
    assert.match(res.error, /unsafe git remote/)
  }
  for (const branch of ['--upload-pack=id', '../escape', 'bad.lock', 'tmp.lock/nested',
    'name/.hidden', 'name/rev.', 'name//branch', 'local:remote', 'HEAD', 'name@{0}', 'a b', {}]) {
    const res = await createGitSyncer({ hubDir: dir, remote: 'https://example.invalid/mem.git', branch, spawn }).sync()
    assert.equal(res.ok, false)
    assert.match(res.error, /unsafe git branch/)
  }
  assert.equal(called.length, 0)
  rmSync(dir, { recursive: true, force: true })
})

test('git sync preserves legitimate paths and branches as separate operands (#721)', async t => {
  const dir = hub()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const branch = '_team/协作'
  for (const remote of ['ssh://git@example.invalid/team/hub', 'git@example.invalid:team/hub', 'git@[::1]:team/hub',
    'https://example.invalid/hub', 'C:\\Team Work\\hub', '../Team Work/hub', '/tmp/记忆 同步.git']) {
    const calls = []
    const spawn = async args => {
      calls.push(args)
      return { code: args[1] === 'get-url' ? 1 : 0, stdout: '', stderr: '' }
    }
    const result = await createGitSyncer({ hubDir: dir, remote, branch, spawn }).sync()
    assert.equal(result.ok, true, remote)
    assert.deepEqual(calls.find(a => a[1] === 'add'), ['remote', 'add', '--', 'origin', remote])
    assert.deepEqual(calls.find(a => a[0] === 'pull').slice(-3), ['--', 'origin', branch])
    assert.deepEqual(calls.at(-1), ['push', '-u', '--', 'origin', branch])
  }
})

test('git sync refuses to pull or push to the old remote after a failed update (#721)', async t => {
  const dir = hub()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = []
  const spawn = fakeSpawn(log, { 'remote set-url': { code: 1, stdout: '', stderr: 'denied' } })
  const result = await createGitSyncer({ hubDir: dir, remote: 'new', spawn }).sync()
  assert.equal(result.ok, false)
  assert.match(result.error, /set-url failed/)
  assert.equal(log.some(cmd => /^(pull|push) /.test(cmd)), false)
})

test('git sync serializes: queued syncs never interleave their sequences', async () => {
  const dir = hub()
  let active = 0
  let maxActive = 0
  const spawn = async (args) => {
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise((r) => setTimeout(r, 5))
    active--
    return { code: 0, stdout: '', stderr: '' }
  }
  const syncer = createGitSyncer({ hubDir: dir, remote: 'https://example.invalid/mem.git', spawn })
  await Promise.all([syncer.sync(), syncer.sync(), syncer.sync()])
  assert.equal(maxActive, 1, 'one git command in flight at a time')
  rmSync(dir, { recursive: true, force: true })
})

// ── SFTP peer sync ─────────────────────────────────────────────────────────

function storeWithEntries(dir) {
  const store = createMemoryStore({ hubDir: dir })
  const now = new Date(Date.UTC(2026, 10, 1))
  store.write({ content: 'global fact', scope: 'global', tags: ['g'], now })
  store.write({ content: 'project fact', scope: 'project', project: 'p', tags: ['p'], now: new Date(Date.UTC(2026, 10, 2)) })
  store.write({ content: 'machine fact (host topology)', scope: 'machine', machine: 'root@h-22', now: new Date(Date.UTC(2026, 10, 3)) })
  return store
}

test('peerPush copies entries + manifest, and skips the machine pool by default', async () => {
  const dir = hub()
  const store = storeWithEntries(dir)
  const fs = new MemFs()
  const sftp = makeSftp(fs)
  const res = await peerPush({ sftp, store, remoteDir: '/root/.dsh/memory' })
  assert.equal(res.pushed, 2, 'global + project only')
  assert.deepEqual(res.skippedMachine, ['machines/root@h-22'])
  assert.ok(existsSync(path.join(dir, 'global')) && fs.readFileSync('/root/.dsh/memory/global/' + readdirSync(path.join(dir, 'global')).find((f) => f.endsWith('.md'))).length > 0)
  const manifest = JSON.parse(fs.readFileSync('/root/.dsh/memory/global/' + MEMORY_MANIFEST).toString('utf8'))
  assert.equal(Object.keys(manifest.files).length, 1)
  // Second push is a no-op (hash match).
  const again = await peerPush({ sftp, store, remoteDir: '/root/.dsh/memory' })
  assert.equal(again.pushed, 0)
  rmSync(dir, { recursive: true, force: true })
})

test('peerPush honours includeMachine for the machine pool', async () => {
  const dir = hub()
  const store = storeWithEntries(dir)
  const fs = new MemFs()
  const res = await peerPush({ sftp: makeSftp(fs), store, remoteDir: '/root/.dsh/memory', includeMachine: true })
  assert.equal(res.pushed, 3)
  rmSync(dir, { recursive: true, force: true })
})

test('peerPull adopts peer entries (union) and refuses planted credentials', async () => {
  const localDir = hub()
  const store = createMemoryStore({ hubDir: localDir })
  store.write({ content: 'local fact', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })

  const peerFs = new MemFs()
  const peerStore = createMemoryStore({ hubDir: mkdtempSync(path.join(tmpdir(), 'dsh-memory-peer-')) })
  const entry = peerStore.write({ content: 'peer fact', scope: 'global', now: new Date(Date.UTC(2026, 10, 2)) })
  const evil = peerStore.write({ content: 'password: supersecret123', scope: 'global', now: new Date(Date.UTC(2026, 10, 3)) })
  const peerSftp = makeSftp(peerFs)
  await peerPush({ sftp: peerSftp, store: peerStore, remoteDir: '/root/.dsh/memory' })

  const res = await peerPull({ sftp: peerSftp, store, remoteDir: '/root/.dsh/memory' })
  assert.equal(res.pulled, 1, 'the credential entry is refused at the red line')
  const { entries } = store.list({ scope: 'global' })
  assert.ok(entries.some((e) => e.content === 'peer fact'))
  assert.ok(entries.some((e) => e.content === 'local fact'), 'union keeps local entries')
  assert.ok(!entries.some((e) => e.id === evil.id))
  assert.equal(entry.id, entry.id)
  rmSync(localDir, { recursive: true, force: true })
})

test('peerPull keeps both files on a same-name divergence', async () => {
  const localDir = hub()
  const store = createMemoryStore({ hubDir: localDir })
  const local = store.write({ content: 'v1', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })

  const peerFs = new MemFs()
  const peerStore = createMemoryStore({ hubDir: mkdtempSync(path.join(tmpdir(), 'dsh-memory-peer-')) })
  const peerEntry = peerStore.write({ content: 'v1-peer-edited', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  // Force the same file NAME with different content (an edit race the random
  // id suffix normally makes impossible).
  const peerFile = path.join(peerStore.hubDir, 'global', peerEntry.id + '.md')
  const renamed = peerFile.replace(peerEntry.id, local.id)
  const text = readFileSync(peerFile, 'utf8').replace('id: ' + peerEntry.id, 'id: ' + local.id).replace('v1-peer-edited', 'v2-peer-edited')
  writeFileSync(renamed, text)
  rmSync(peerFile, { force: true })
  const sftp = makeSftp(peerFs)
  await peerPush({ sftp, store: peerStore, remoteDir: '/root/.dsh/memory' })

  const res = await peerPull({ sftp, store, remoteDir: '/root/.dsh/memory' })
  assert.equal(res.collisions, 1)
  const files = readdirSync(path.join(localDir, 'global')).filter((f) => f.endsWith('.md'))
  assert.equal(files.length, 2, 'local original + peer copy both kept')
  rmSync(localDir, { recursive: true, force: true })
})

test('ensureRemoteDir mkdir -p over sftp without clobbering existing dirs', async () => {
  const fs = new MemFs()
  fs.mkdirSync('/root')
  const sftp = makeSftp(fs)
  await ensureRemoteDir(sftp, '/root/.dsh/memory/projects/p')
  assert.ok(fs.existsSync('/root/.dsh/memory/projects/p'))
  await ensureRemoteDir(sftp, '/root/.dsh/memory/projects/p') // idempotent
  assert.ok(fs.existsSync('/root/.dsh/memory/projects/p'))
})

test('renderMemoryExport renders a readable, newest-first document', () => {
  const entries = [
    { scope: 'project', project: 'p', created: '2026-11-01T00:00:00Z', tags: ['old'], content: 'old fact' },
    { scope: 'project', project: 'p', created: '2026-11-30T00:00:00Z', tags: ['new'], content: 'new fact' },
  ]
  const md = renderMemoryExport(entries, { project: 'p' })
  assert.match(md, /# Project memory — p/)
  assert.match(md, /NOT synced back/)
  assert.ok(md.indexOf('new fact') < md.indexOf('old fact'), 'newest first')
  assert.equal(renderMemoryExport([], { project: 'p' }).includes('0 entries'), true)
})

test('buildManifest hashes every file', () => {
  const files = [{ name: 'a.md', bytes: Buffer.from('hello') }]
  const m = buildManifest(files)
  assert.equal(m.files['a.md'].h, contentHash(Buffer.from('hello')))
  assert.equal(m.files['a.md'].s, 5)
})
