// Issue #578: a session whose recorded cwd is a mirror subdirectory that has
// been deleted since must stay visible to every ownership check — the cleanup
// index, deleteSessionsFor, and the WORKSPACE_BUSY live-session guard.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  MIRROR_META_FILE, deleteSessionsFor, encodeSegment, isWorkspaceSessionCwd, listSessionDirs, projectKey,
} from '../lib/workspace-cleanup.js'

function tempHome() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-remote-578-cleanup-'))
}

function seedMirror(home, name = 'proj') {
  const dir = path.join(home, 'remote-workspaces', '10.0.0.9-root-22', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, MIRROR_META_FILE), JSON.stringify({
    host: '10.0.0.9', port: 22, username: 'root', remotePath: '/srv/' + name,
  }))
  return dir
}

function seedSession(sessionsRoot, cwd, id) {
  const dir = path.join(sessionsRoot, projectKey(cwd), encodeSegment(id))
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({ type: 'session', version: 0, id, cwd, createdAt: 0 }) + '\n')
  return dir
}

test('#578: listSessionDirs keeps a session whose mirror subdirectory was deleted', () => {
  const home = tempHome()
  try {
    const cwd = seedMirror(home)
    const sessionsRoot = path.join(home, 'sessions')
    const deep = path.join(cwd, 'src', 'deep')
    mkdirSync(deep, { recursive: true })
    seedSession(sessionsRoot, deep, 'session-deleted-cwd')
    rmSync(path.join(cwd, 'src'), { recursive: true, force: true })
    assert.equal(existsSync(deep), false,
      'the scenario requires the recorded cwd to be gone')
    assert.deepEqual(
      listSessionDirs({ sessionsRoot, cwd }).map((session) => session.id),
      ['session-deleted-cwd'],
      'a deleted subdirectory must not hide the session from the cleanup index',
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('#578: deleteSessionsFor removes the deleted-cwd session and leaves a sibling mirror alone', async () => {
  const home = tempHome()
  try {
    const cwd = seedMirror(home)
    const sessionsRoot = path.join(home, 'sessions')
    const deep = path.join(cwd, 'src', 'deep')
    mkdirSync(deep, { recursive: true })
    const doomed = seedSession(sessionsRoot, deep, 'session-deleted-cwd')
    const other = seedMirror(home, 'proj-other')
    const kept = seedSession(sessionsRoot, path.join(other, 'src'), 'session-other-mirror')
    rmSync(path.join(cwd, 'src'), { recursive: true, force: true })
    const report = await deleteSessionsFor({ sessionsRoot, cwd })
    assert.deepEqual(report.removed, ['session-deleted-cwd'])
    assert.equal(existsSync(doomed), false, 'the session of the deleted subdirectory is removed')
    assert.equal(existsSync(kept), true, 'a session belonging to ANOTHER mirror is never touched')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('#578: isWorkspaceSessionCwd still recognises a deleted subdirectory cwd', () => {
  const home = tempHome()
  try {
    const cwd = seedMirror(home)
    const other = seedMirror(home, 'proj-other')
    const deep = path.join(cwd, 'src', 'deep')
    mkdirSync(deep, { recursive: true })
    rmSync(path.join(cwd, 'src'), { recursive: true, force: true })
    assert.equal(isWorkspaceSessionCwd(cwd, deep), true,
      'the live-session guard (WORKSPACE_BUSY) must still see this session')
    assert.equal(isWorkspaceSessionCwd(other, deep), false,
      'a deleted path under another mirror never matches')
    assert.equal(isWorkspaceSessionCwd(cwd, path.join(other, 'gone', 'deep')), false,
      'an unrelated deleted path is not adopted')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('#578: isWorkspaceSessionCwd refuses a dangling symlink inside the mirror', (t) => {
  const home = tempHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = seedMirror(home)
  const link = path.join(cwd, 'escape')
  try {
    symlinkSync(path.join(home, 'outside-deleted-target'), link)
  } catch {
    return t.skip('this OS refuses symlinks')
  }
  assert.equal(isWorkspaceSessionCwd(cwd, link), false,
    'a dangling symlink pointing outside the mirror must not climb into the mirror')
})
