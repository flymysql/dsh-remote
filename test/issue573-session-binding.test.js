// Issue #573 (6): `encodeSegmentSafe` must mirror DSH's `encodeSegment`
// (`~XXXX` escapes, `.`/`..` special-cased) instead of `'_'`, and
// `lookupSessionCwd` must only read a session directory that (a) is a real
// directory, not a link, and (b) whose log header names THE SAME session.
// Otherwise one session is handed another session's workspace — and with it
// another SSH host binding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { encodeSegmentSafe, lookupSessionCwd } from '../lib/binding.js'

const home = () => mkdtempSync(path.join(tmpdir(), 'dsh-573-binding-'))
const sessionDir = (root, project, encoded) => path.join(root, 'sessions', project, encoded)
/** Write one DSH-shaped session log (`session.<format>.jsonl`). */
function writeLog(dir, header, name = 'session.v4.jsonl') {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, name), JSON.stringify(header) + '\n')
}

test('encodeSegmentSafe mirrors DSH encodeSegment for every unsafe code unit', () => {
  assert.equal(encodeSegmentSafe('session-abc'), 'session-abc')
  assert.equal(encodeSegmentSafe('0f6e1926-7b3b-4ba0-ba35-d156119b9ae3'), '0f6e1926-7b3b-4ba0-ba35-d156119b9ae3')
  // DSH special-cases the two traversing segments; the old '_' mapping left
  // them as literal '.'/'..' path segments.
  assert.equal(encodeSegmentSafe('.'), '~002E')
  assert.equal(encodeSegmentSafe('..'), '~002E~002E')
  // Unsafe units (including '~' itself) escape as uppercase ~XXXX.
  assert.equal(encodeSegmentSafe('a/b'), 'a~002Fb')
  assert.equal(encodeSegmentSafe('a_b'), 'a_b')
  assert.notEqual(encodeSegmentSafe('a/b'), encodeSegmentSafe('a_b'), 'distinct ids must not share a directory')
  assert.equal(encodeSegmentSafe('a~b'), 'a~007Eb')
  assert.equal(encodeSegmentSafe('中文'), '~4E2D~6587')
})

test('lookupSessionCwd refuses a log that names a different session', (t) => {
  const root = home()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = sessionDir(root, '--project--', encodeSegmentSafe('session-target'))
  // The directory is spelled for session-target, but its log belongs to
  // another session (copied/moved storage).
  writeLog(dir, { type: 'session', version: 4, id: 'session-other', cwd: '/other/secret' })
  assert.equal(lookupSessionCwd('session-target', { dshHome: root }), '',
    'another session\'s cwd must never become this session\'s host binding')
  // The same storage is accepted again once the header names this session.
  writeLog(dir, { type: 'session', version: 4, id: 'session-target', cwd: '/work/project' })
  assert.equal(lookupSessionCwd('session-target', { dshHome: root }), '/work/project')
})

test('lookupSessionCwd keeps reading legacy logs that precede the id field', (t) => {
  const root = home()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeLog(sessionDir(root, '--project--', encodeSegmentSafe('session-legacy')), { type: 'session', cwd: '/work/legacy' }, 'session.jsonl')
  assert.equal(lookupSessionCwd('session-legacy', { dshHome: root }), '/work/legacy')
})

test('lookupSessionCwd does not follow a link planted as a session directory', (t) => {
  const root = home()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const other = sessionDir(root, '--elsewhere--', 'some-session-id')
  writeLog(other, { type: 'session', version: 4, id: 'session-linked', cwd: '/leaked/project' })
  const planted = sessionDir(root, '--project--', encodeSegmentSafe('session-linked'))
  mkdirSync(path.dirname(planted), { recursive: true })
  try {
    symlinkSync(other, planted, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return t.skip('this OS refuses directory links')
  }
  assert.equal(lookupSessionCwd('session-linked', { dshHome: root }), '',
    'a symlinked session directory is not session storage')
})

test('lookupSessionCwd refuses a symlinked session log file and non-session header types', (t) => {
  const root = home()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const outside = path.join(root, 'outside.jsonl')
  writeFileSync(outside, JSON.stringify({ type: 'session', version: 4, id: 'session-filelink', cwd: '/leaked/file' }) + '\n')
  const dir = sessionDir(root, '--project--', encodeSegmentSafe('session-filelink'))
  mkdirSync(dir, { recursive: true })
  try {
    symlinkSync(outside, path.join(dir, 'session.v4.jsonl'))
  } catch {
    return t.skip('this OS refuses file symlinks')
  }
  assert.equal(lookupSessionCwd('session-filelink', { dshHome: root }), '', 'symlinked log file must not be followed')

  const badTypeDir = sessionDir(root, '--project--', encodeSegmentSafe('session-badtype'))
  writeLog(badTypeDir, { type: 'other', version: 4, id: 'session-badtype', cwd: '/wrong/type' })
  assert.equal(lookupSessionCwd('session-badtype', { dshHome: root }), '', 'non-session log header must be ignored')
})
