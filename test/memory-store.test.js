// Pure-logic coverage for lib/memory-store.js — the memory hub domain.
//
// The store is deliberately free of dsh services (that is what keeps the sync
// layer and the tools thin), so everything here runs against a temp hub dir.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createMemoryStore, parseEntry, serializeEntry, newEntryId, isEntryFile,
  sanitizeSegment, memoryMachineId, normalizeGitRemoteUrl, declaredProjectSlug,
  resolveProjectIdentity, scanSecrets, scoreEntry,
  buildMemoryRecallMessage, buildMemoryDigestSuggestionMessage,
  MEMORY_MESSAGE_KIND, MEMORY_ENTRY_MAX_BYTES, MEMORY_SCOPE_LIMIT,
} from '../lib/memory-store.js'

const hub = () => mkdtempSync(path.join(tmpdir(), 'dsh-memory-store-'))

test('newEntryId is sortable, id-shaped and unique within a second', () => {
  const now = new Date('2026-11-30T10:00:03Z')
  const a = newEntryId(now)
  const b = newEntryId(now)
  assert.match(a, /^\d{8}-\d{6}-[0-9a-f]{6}$/)
  assert.notEqual(a, b, 'same second must not collide (random suffix)')
  assert.ok(a.startsWith('20261130-100003-'))
  assert.equal(isEntryFile(a + '.md'), true)
  assert.equal(isEntryFile('manifest.json'), false)
  assert.equal(isEntryFile('notes.md'), false)
})

test('serialize/parse round-trips an entry', () => {
  const entry = {
    id: '20261130-100003-abc123',
    scope: 'project',
    project: 'myproj',
    tags: ['build', 'gcc'],
    created: '2026-11-30T10:00:03.000Z',
    supersedes: '20261101-090000-fff000',
    origin: { agent: 'dsh', session: 's1', host: 'build238', path: '/root/w' },
    content: 'kvstore needs devtoolset-11:\n  scl enable devtoolset-11 bash',
  }
  const text = serializeEntry(entry)
  const back = parseEntry(entry.id + '.md', text)
  assert.equal(back.id, entry.id)
  assert.equal(back.scope, 'project')
  assert.equal(back.project, 'myproj')
  assert.deepEqual(back.tags, entry.tags)
  assert.equal(back.supersedes, entry.supersedes)
  assert.deepEqual(back.origin, entry.origin)
  assert.equal(back.content, entry.content)
})

test('parseEntry rejects corrupt/foreign files instead of throwing', () => {
  assert.equal(parseEntry('x.md', 'no frontmatter'), null)
  assert.equal(parseEntry('x.md', '---\nscope: global\n'), null) // unterminated
  assert.equal(parseEntry('x.md', '---\nid: not-an-id\nscope: global\n---\n\nbody\n'), null)
  assert.equal(parseEntry('x.md', '---\nid: 20261130-100003-abc123\nscope: weird\n---\n\nbody\n'), null)
  assert.notEqual(parseEntry('x.md', '---\nid: 20261130-100003-abc123\nscope: global\n---\n\nbody\n'), null)
})

test('sanitizeSegment is a safe cross-platform directory name', () => {
  assert.equal(sanitizeSegment('My Project!'), 'my-project')
  assert.equal(sanitizeSegment('..'), '')
  assert.equal(sanitizeSegment('a/b\\c:d'), 'a-b-c-d')
  assert.equal(sanitizeSegment('foo.'), 'foo')
  assert.equal(sanitizeSegment(''), '')
  assert.ok(sanitizeSegment('x'.repeat(300)).length <= 96)
})

test('memoryMachineId prefers the alias (rebinds keep memories attached)', () => {
  assert.equal(memoryMachineId({ alias: 'Build_238!', host: '10.0.0.1', username: 'root', port: 22 }), 'alias-build_238')
  assert.equal(memoryMachineId({ host: '10.0.0.1', username: 'root', port: 36000 }), 'root@10.0.0.1-36000')
})

test('normalizeGitRemoteUrl maps every spelling to one project key', () => {
  assert.equal(normalizeGitRemoteUrl('git@github.com:foo/bar.git'), 'github.com-foo-bar')
  assert.equal(normalizeGitRemoteUrl('ssh://git@github.com/foo/bar.git'), 'github.com-foo-bar')
  assert.equal(normalizeGitRemoteUrl('https://github.com/foo/bar.git'), 'github.com-foo-bar')
  assert.equal(normalizeGitRemoteUrl('https://user:pass@github.com/foo/bar'), 'github.com-foo-bar')
  assert.equal(normalizeGitRemoteUrl(''), '')
})

test('resolveProjectIdentity order: declared > git > workspace identity, never path alone', () => {
  const workspaceId = 'ws_' + 'a'.repeat(24)
  const gitUrl = 'https://x/y.git'
  assert.deepEqual(resolveProjectIdentity({ declared: 'myproj', gitUrl, workspaceId }), { id: 'myproj', source: 'declared' })
  assert.deepEqual(resolveProjectIdentity({ declared: '!!!', gitUrl, workspaceId }), { id: 'x-y', source: 'git' })
  assert.deepEqual(resolveProjectIdentity({ workspaceId }), { id: 'ws-' + 'a'.repeat(24), source: 'fallback' })
  assert.deepEqual(resolveProjectIdentity({ workspaceBase: '/root/work/proj' }), { id: '', source: 'none' })
  assert.deepEqual(resolveProjectIdentity({ workspaceId: 'ws_bad' }), { id: '', source: 'none' })
  assert.deepEqual(resolveProjectIdentity({}), { id: '', source: 'none' })
  assert.equal(declaredProjectSlug('My_Proj-01'), 'my_proj-01')
  assert.equal(declaredProjectSlug('no spaces'), 'no-spaces')
})

test('scanSecrets catches credentials but not prose', () => {
  assert.deepEqual(scanSecrets('the build needs a newer gcc'), [])
  assert.deepEqual(scanSecrets('password field is required in the config'), [], 'bare key words without a value are prose')
  assert.ok(scanSecrets('password: hunter2secret').some((h) => h.name === 'credential-assignment'))
  assert.ok(scanSecrets('api_key = "abcdEFGH1234"').length > 0)
  assert.ok(scanSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIB').some((h) => h.name === 'private-key'))
  assert.ok(scanSecrets('token: <your-token-here>').length === 0, 'placeholder values are filtered')
  assert.ok(scanSecrets('Authorization: Bearer abcdefghijklmnop').some((h) => h.name === 'bearer-token'))
  assert.ok(scanSecrets('see docs', ['docs']).some((h) => h.name.startsWith('custom:')))
})

test('write stores atomically with 0600 and a parseable file', () => {
  const dir = hub()
  const store = createMemoryStore({ hubDir: dir })
  const entry = store.write({ content: 'fact one', scope: 'global', tags: 'a, b', now: new Date('2026-11-30T10:00:00Z') })
  const file = path.join(dir, 'global', entry.id + '.md')
  assert.ok(existsSync(file))
  const text = readFileSync(file, 'utf8')
  assert.equal(parseEntry(entry.id + '.md', text).content, 'fact one')
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600)
  }
  rmSync(dir, { recursive: true, force: true })
})

test('write validates scope, identity and size', () => {
  const store = createMemoryStore({ hubDir: hub() })
  assert.throws(() => store.write({ content: 'x', scope: 'nonsense' }), /scope must be one of/)
  assert.throws(() => store.write({ content: '', scope: 'global' }), /content is required/)
  assert.throws(() => store.write({ content: 'x', scope: 'project' }), /project scope needs a project identity/)
  assert.throws(() => store.write({ content: 'x', scope: 'machine' }), /machine scope needs a machine identity/)
  assert.throws(() => store.write({ content: 'x'.repeat(MEMORY_ENTRY_MAX_BYTES + 1), scope: 'global' }), /exceeds/)
})

test('a full pool reports file and visible counts and never recommends another superseding write', (t) => {
  const dir = hub()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })
  const pool = path.join(dir, 'global')
  mkdirSync(pool)
  let previous = ''
  // Seed an immutable chain directly, avoiding 2,000 quadratic scans.
  for (let i = 0; i < MEMORY_SCOPE_LIMIT - 1; i++) {
    const id = '20261130-100003-' + i.toString(16).padStart(6, '0')
    writeFileSync(path.join(pool, id + '.md'),
      `---\nid: ${id}\nscope: global\nsupersedes: "${previous}"\n---\n\nentry ${i}\n`)
    previous = id
  }
  const last = store.write({ scope: 'global', content: 'newest', supersedes: previous })
  assert.throws(() => store.write({ scope: 'global', content: 'replacement', supersedes: last.id }), (err) => {
    assert.match(err.message, new RegExp('files: ' + MEMORY_SCOPE_LIMIT + ', visible entries: 1'))
    assert.match(err.message, /back up the hub/)
    assert.doesNotMatch(err.message, /rw_memory_list|supersedes first/)
    return true
  })
  assert.equal(readdirSync(pool).length, MEMORY_SCOPE_LIMIT)
  assert.equal(existsSync(path.join(pool, last.id + '.md')), true)
})

test('search scores tags above body and hides superseded entries', () => {
  const dir = hub()
  const store = createMemoryStore({ hubDir: dir })
  const now = new Date('2026-11-30T10:00:00Z')
  const a = store.write({ content: 'build with make -j32', scope: 'project', project: 'p', tags: ['build'], now })
  store.write({ content: 'the build directory is ./out', scope: 'project', project: 'p', tags: ['misc'], now: new Date('2026-11-29T10:00:00Z') })
  const { entries } = store.search({ query: 'build', project: 'p' })
  assert.equal(entries[0].id, a.id, 'the tagged entry outranks the body-only match')
  // Supersede the winner → it disappears from search and list.
  const b = store.write({ content: 'build with bazel now', scope: 'project', project: 'p', tags: ['build'], supersedes: a.id, now: new Date('2026-12-01T10:00:00Z') })
  const after = store.search({ query: 'build', project: 'p' })
  assert.ok(after.entries.some((e) => e.id === b.id))
  assert.ok(!after.entries.some((e) => e.id === a.id), 'superseded entries are hidden')
  assert.ok(!store.list({ project: 'p' }).entries.some((e) => e.id === a.id))
  // Still retrievable by id for verification.
  assert.equal(store.get(a.id).id, a.id)
  rmSync(dir, { recursive: true, force: true })
})

test('search without terms is a recency ranking, clamped to the limit', () => {
  const store = createMemoryStore({ hubDir: hub() })
  for (let i = 0; i < 7; i++) {
    store.write({ content: 'entry ' + i, scope: 'global', now: new Date(Date.UTC(2026, 10, 1 + i)) })
  }
  const { entries } = store.search({ query: '', limit: 3 })
  assert.equal(entries.length, 3)
  assert.equal(entries[0].content, 'entry 6')
})

test('search pools stay isolated: project memories do not leak into other projects', () => {
  const store = createMemoryStore({ hubDir: hub() })
  store.write({ content: 'shared fact about projA', scope: 'project', project: 'proja' })
  const other = store.search({ query: 'projA', project: 'projb' })
  assert.equal(other.entries.length, 0)
})

test('list paginates newest first', () => {
  const store = createMemoryStore({ hubDir: hub() })
  for (let i = 0; i < 5; i++) store.write({ content: 'e' + i, scope: 'global', now: new Date(Date.UTC(2026, 10, 1 + i)) })
  const page = store.list({ limit: 2, offset: 2 })
  assert.equal(page.total, 5)
  assert.deepEqual(page.entries.map((e) => e.content), ['e2', 'e1'])
})

test('recall merges project + machine + global pools, deduped', () => {
  const store = createMemoryStore({ hubDir: hub() })
  store.write({ content: 'p1', scope: 'project', project: 'p', now: new Date(Date.UTC(2026, 10, 1)) })
  store.write({ content: 'm1', scope: 'machine', machine: 'root@h-22', now: new Date(Date.UTC(2026, 10, 2)) })
  store.write({ content: 'g1', scope: 'global', now: new Date(Date.UTC(2026, 10, 3)) })
  const entries = store.recall({ project: 'p', machine: 'root@h-22' })
  assert.deepEqual(entries.map((e) => e.content), ['p1', 'm1', 'g1'], 'project first, machine, then global')
  const capped = store.recall({ project: 'p', machine: 'root@h-22', projectLimit: 0, globalLimit: 1 })
  assert.deepEqual(capped.map((e) => e.content), ['m1', 'g1'])
})

test('buildMemoryRecallMessage renders one identified user message with its own kind', () => {
  const entries = [
    { id: 'x', scope: 'project', project: 'p', created: '2026-11-30T10:00:00Z', tags: ['build'], content: 'use -j32' },
    { id: 'y', scope: 'machine', machine: 'm', created: '2026-11-29T10:00:00Z', tags: [], content: 'no ' + 'z'.repeat(9000) },
  ]
  const msg = buildMemoryRecallMessage(entries)
  assert.ok(msg)
  assert.equal(msg.role, 'user')
  assert.ok(msg.id, 'session restore requires message.id')
  assert.equal(msg.source.kind, MEMORY_MESSAGE_KIND)
  assert.match(msg.content[0].text, /use -j32/)
  assert.ok(Buffer.byteLength(msg.content[0].text, 'utf8') < 9 * 1024, 'oversized entries are budget-trimmed')
  assert.equal(buildMemoryRecallMessage([]), null)

  const custom = buildMemoryRecallMessage(entries, {
    createUserMessage: ({ content, source }) => ({ role: 'user', content, source, id: 'stamped' }),
  })
  assert.equal(custom.id, 'stamped')
})

test('buildMemoryDigestSuggestionMessage is a one-shot nudge with its own kind', () => {
  const msg = buildMemoryDigestSuggestionMessage()
  assert.equal(msg.source.kind, MEMORY_MESSAGE_KIND)
  assert.equal(msg.source.form, 'memory-suggest')
  assert.match(msg.content[0].text, /rw_memory_write/)
})

test('adoptPeerFile keeps both sides of a same-name edit race', () => {
  const dir = hub()
  const store = createMemoryStore({ hubDir: dir })
  const first = store.write({ content: 'v1', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  const rel = 'global'
  const name = first.id + '.md'
  const same = readFileSync(path.join(dir, rel, name))
  assert.deepEqual(store.adoptPeerFile(rel, name, same), { stored: name, collision: false })
  const diverged = Buffer.from(same.toString('utf8').replace('v1', 'v2-from-peer'))
  const adopted = store.adoptPeerFile(rel, name, diverged)
  assert.equal(adopted.collision, true)
  const files = readdirSync(path.join(dir, rel)).filter((f) => f.endsWith('.md'))
  assert.equal(files.length, 2, 'the peer copy is kept under a distinct name')
  rmSync(dir, { recursive: true, force: true })
})
