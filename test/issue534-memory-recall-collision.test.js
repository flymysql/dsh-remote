// Issue #534:
//  1) recall() must hide entries superseded by a newer entry
//  2) adoptPeerFile() collision copies must use valid ID_RE filenames and unique
//     frontmatter ids so list(), search(), and recall() see both copies

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createMemoryStore, isEntryFile, parseEntry } from '../lib/memory-store.js'
import { peerPull } from '../lib/memory-sync.js'

test('recall() hides superseded entries and does not waste recall slots on them', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-534-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })

  const oldEntry = store.write({ content: 'old wrong build command', scope: 'project', project: 'proj-a', now: new Date(Date.UTC(2026, 10, 1)) })
  const other = store.write({ content: 'other valid fact', scope: 'project', project: 'proj-a', now: new Date(Date.UTC(2026, 10, 2)) })
  const replacement = store.write({
    content: 'new right build command',
    scope: 'project',
    project: 'proj-a',
    supersedes: oldEntry.id,
    now: new Date(Date.UTC(2026, 10, 3)),
  })

  const recalled = store.recall({ project: 'proj-a', projectLimit: 2, machineLimit: 0, globalLimit: 0 })
  assert.deepEqual(recalled.map((e) => e.id), [replacement.id, other.id])
  assert.equal(recalled.some((e) => e.id === oldEntry.id), false)
})

test('adoptPeerFile() and peerPull() converge on one readable collision copy', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-534-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })

  const first = store.write({ content: 'local-version fact', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  const name = first.id + '.md'
  const raw = readFileSync(path.join(dir, 'global', name), 'utf8')
  const diverged = Buffer.from(raw.replace('local-version fact', 'peer-version fact'), 'utf8')

  const adopted = store.adoptPeerFile('global', name, diverged)
  assert.equal(adopted.collision, true)
  assert.equal(isEntryFile(adopted.stored), true, `collision filename ${adopted.stored} must satisfy isEntryFile`)
  assert.deepEqual(store.adoptPeerFile('global', name, diverged), adopted, 'direct retries must reuse the same collision copy')

  const sftp = {
    async readdir(remoteDir) {
      if (remoteDir === '/remote/global') return [{ filename: name, attrs: { isDirectory: () => false } }]
      throw new Error('ENOENT')
    },
    async readFile(filePath) {
      if (filePath.endsWith('/manifest.json')) throw new Error('ENOENT')
      assert.equal(filePath, `/remote/global/${name}`)
      return diverged
    },
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const pulled = await peerPull({ store, sftp, remoteDir: '/remote' })
    assert.equal(pulled.pulled, 1)
    assert.equal(pulled.collisions, 1)
    assert.deepEqual(store.adoptPeerFile('global', name, diverged), adopted, 'peerPull retries must not create another id')
  }
  assert.equal(store.entryFiles('global').length, 2, 'push must see only the original and one adopted copy')

  const listed = store.list({ scope: 'global' }).entries
  assert.equal(listed.length, 2, 'list() must include both local and adopted peer copies')
  assert.ok(listed.some((e) => e.content === 'local-version fact'))
  assert.ok(listed.some((e) => e.content === 'peer-version fact'))

  const found = store.search({ query: 'peer-version', scope: 'global' }).entries
  assert.equal(found.length, 1)
  assert.equal(found[0].content, 'peer-version fact')

  const recalled = store.recall({ globalLimit: 5, projectLimit: 0, machineLimit: 0 })
  assert.equal(recalled.length, 2, 'recall() must not deduplicate local and peer collision copies')
})

test('adoptPeerFile() preserves unknown frontmatter, metadata, and body bytes', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-534-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })
  const first = store.write({ content: 'local', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  const supersedes = '20261030-101010-abcdef'
  const raw = `---\nid: ${first.id}\nscope: global\ntags: [build, peer]\ncreated: 2026-11-01T00:00:00.000Z\nsupersedes: ${supersedes}\norigin:\n  machine: builder\n  details:\n    attempt: 2\nx-future: keep-this\nx-nested:\n  unknown: also-keep\n---\n\nPeer body with trailing spaces  \n\n  indented body stays indented\n\n`
  const diverged = Buffer.from(raw, 'utf8')

  const adopted = store.adoptPeerFile('global', first.id + '.md', diverged)
  const peerId = adopted.stored.replace(/\.md$/, '')
  const storedRaw = readFileSync(path.join(dir, 'global', adopted.stored), 'utf8')
  assert.equal(storedRaw, raw.replace(`id: ${first.id}`, `id: ${peerId}`), 'only the original frontmatter id may change')
  assert.equal(isEntryFile(adopted.stored), true)
  assert.match(storedRaw, new RegExp(`^id: ${peerId}$`, 'm'), 'frontmatter id must match the collision filename')

  const copy = store.list({ scope: 'global' }).entries.find((entry) => entry.id === peerId)
  assert.ok(copy)
  assert.deepEqual(copy.tags, ['build', 'peer'])
  assert.equal(copy.supersedes, supersedes)
  assert.deepEqual(copy.origin, { machine: 'builder', details: { attempt: 2 } })
  assert.match(storedRaw, /^x-future: keep-this$/m)
  assert.match(storedRaw, /^  indented body stays indented$/m)
})

test('adoptPeerFile() keeps a readable folded-id collision copy and deduplicates peer pulls', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-534-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })
  const first = store.write({ content: 'local', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  const name = first.id + '.md'
  const supersedes = '20261030-101010-abcdef'
  const raw = `---\nid: >-\n  ${first.id}\nscope: global\ntags: [folded, peer]\ncreated: ${first.created}\nsupersedes: ${supersedes}\norigin:\n  machine: builder\n---\n\nPeer folded body\n`
  const diverged = Buffer.from(raw, 'utf8')

  const parsed = parseEntry(name, raw)
  assert.ok(parsed, 'the folded scalar fixture must be genuinely parseable')
  assert.equal(parsed.id, first.id)
  assert.equal(parsed.content, 'Peer folded body')

  const adopted = store.adoptPeerFile('global', name, diverged)
  assert.equal(adopted.collision, true)
  assert.equal(isEntryFile(adopted.stored), true)
  const peerId = adopted.stored.replace(/\.md$/, '')
  const storedRaw = readFileSync(path.join(dir, 'global', adopted.stored), 'utf8')
  const copy = parseEntry(adopted.stored, storedRaw)
  assert.ok(copy)
  assert.equal(copy.id, peerId, 'frontmatter id must match the collision filename')
  assert.equal(copy.scope, 'global')
  assert.deepEqual(copy.tags, ['folded', 'peer'])
  assert.equal(copy.created, first.created)
  assert.equal(copy.supersedes, supersedes)
  assert.deepEqual(copy.origin, { machine: 'builder' })
  assert.equal(copy.content, 'Peer folded body')

  const sftp = {
    async readdir(remoteDir) {
      if (remoteDir === '/remote/global') return [{ filename: name, attrs: { isDirectory: () => false } }]
      throw new Error('ENOENT')
    },
    async readFile(filePath) {
      if (filePath.endsWith('/manifest.json')) throw new Error('ENOENT')
      assert.equal(filePath, `/remote/global/${name}`)
      return diverged
    },
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const pulled = await peerPull({ store, sftp, remoteDir: '/remote' })
    assert.equal(pulled.pulled, 1)
    assert.equal(pulled.collisions, 1)
    assert.deepEqual(store.adoptPeerFile('global', name, diverged), adopted)
  }
  assert.equal(store.entryFiles('global').length, 2, 'repeated pulls must reuse the folded-id collision copy')
  const listed = store.list({ scope: 'global' }).entries
  assert.equal(listed.length, 2)
  assert.ok(listed.some((entry) => entry.id === peerId && entry.content === 'Peer folded body'))
})

test('adoptPeerFile() does not store an unreadable collision copy', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-534-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createMemoryStore({ hubDir: dir })
  const first = store.write({ content: 'local', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  const name = first.id + '.md'
  const unreadable = Buffer.from('---\nscope: global\n---\nmissing id\n', 'utf8')

  assert.deepEqual(store.adoptPeerFile('global', name, unreadable), { stored: null, collision: false })
  assert.deepEqual(store.entryFiles('global').map((file) => file.name), [name])
  assert.equal(store.list({ scope: 'global' }).total, 1)
})
