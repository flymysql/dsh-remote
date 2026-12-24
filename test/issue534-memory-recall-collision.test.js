// Issue #534:
//  1) recall() must hide entries superseded by a newer entry
//  2) adoptPeerFile() collision copies must use valid ID_RE filenames and unique
//     frontmatter ids so list(), search(), and recall() see both copies

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createMemoryStore, isEntryFile } from '../lib/memory-store.js'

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

test('adoptPeerFile() collision copy uses a valid entry filename and is visible to list/search/recall', (t) => {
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
