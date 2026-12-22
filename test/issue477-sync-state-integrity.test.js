// Issue #477: loadSyncState() swallowed every error and returned {}, while
// saveSyncState() ignored write failures. When .dsh-remote-sync-state.json was
// corrupt or unreadable, three-way conflict tracking silently disappeared and
// rw_sync / rw_push / auto-push overwrote changes without warning.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readSyncState, saveSyncState } from '../lib/sync.js'
import { syncInstructionsToMirror } from '../lib/instructions.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('readSyncState distinguishes missing, ok, corrupt JSON, non-object JSON, and read-error', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sync-state-'))
  try {
    const file = path.join(dir, '.dsh-remote-sync-state.json')

    const missing = readSyncState(dir)
    assert.equal(missing.status, 'missing')
    assert.deepEqual(missing.state, {})

    writeFileSync(file, JSON.stringify({ 'a.txt': { size: 3, mtime: 100 } }))
    const ok = readSyncState(dir)
    assert.equal(ok.status, 'ok')
    assert.deepEqual(ok.state, { 'a.txt': { size: 3, mtime: 100 } })

    writeFileSync(file, '{not valid json')
    const corrupt = readSyncState(dir)
    assert.equal(corrupt.status, 'corrupt')
    assert.ok(corrupt.error.length > 0)

    writeFileSync(file, '["array", "not", "object"]')
    const nonObj = readSyncState(dir)
    assert.equal(nonObj.status, 'corrupt')
    assert.match(nonObj.error, /object/i)

    for (const bad of [null, {}, { size: -1, mtime: 1 }, { size: 2, mtime: 'bad' }]) {
      writeFileSync(file, JSON.stringify({ 'a.txt': bad }))
      assert.equal(readSyncState(dir).status, 'corrupt')
    }

    rmSync(file)
    mkdirSync(file)
    const isDir = readSyncState(dir)
    assert.equal(isDir.status, 'read-error')
    assert.ok(isDir.error.length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSyncState refuses a symlinked sync-state file as read-error', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-sync-state-sym-'))
  try {
    const dir = path.join(base, 'mirror')
    const outside = path.join(base, 'outside.json')
    mkdirSync(dir, { recursive: true })
    writeFileSync(outside, '{}')
    try { symlinkSync(outside, path.join(dir, '.dsh-remote-sync-state.json')) } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return
      throw err
    }
    const r = readSyncState(dir)
    assert.equal(r.status, 'read-error')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('saveSyncState writes atomically and returns { ok: false, error } on failure', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sync-save-'))
  try {
    const ok = saveSyncState(dir, { 'x.txt': { size: 1, mtime: 10 } })
    assert.deepEqual(ok, { ok: true })
    assert.deepEqual(readdirSync(dir), ['.dsh-remote-sync-state.json'])

    // Make the destination a directory so saveSyncState must fail and report it.
    rmSync(path.join(dir, '.dsh-remote-sync-state.json'))
    mkdirSync(path.join(dir, '.dsh-remote-sync-state.json'))
    const fail = saveSyncState(dir, { 'x.txt': { size: 2, mtime: 20 } })
    assert.equal(fail.ok, false)
    assert.ok(fail.error && fail.error.length > 0)
    assert.deepEqual(readdirSync(dir), ['.dsh-remote-sync-state.json'], 'no temp file left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('syncInstructionsToMirror never overwrites a corrupt sync-state file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sync-inst-'))
  try {
    const stateFile = path.join(dir, '.dsh-remote-sync-state.json')
    writeFileSync(stateFile, '{corrupt')
    syncInstructionsToMirror(
      [{ rel: 'AGENTS.md', remote: '/ws/AGENTS.md', size: 5, mtime: 100, content: 'hello' }],
      dir,
    )
    assert.equal(readFileSync(stateFile, 'utf8'), '{corrupt', 'corrupt sync state must remain intact for rw_sync/rw_push to detect')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rw_sync, rw_push and auto-push fail closed when sync state is corrupt', () => {
  const src = readFileSync(path.join(root, 'lib', 'main.js'), 'utf8')
  assert.match(src, /rw_sync: sync state file \(\.dsh-remote-sync-state\.json\) is/)
  assert.match(src, /rw_push: sync state file \(\.dsh-remote-sync-state\.json\) is/)
  assert.match(src, /auto-push-state-error/)
  assert.match(src, /Failed to save sync state/)
})
