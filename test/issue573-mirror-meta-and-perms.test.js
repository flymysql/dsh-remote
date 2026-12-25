// Issue #573 (1)(2): the mirror binding record must be unreachable through a
// case variant on EVERY host, and adopting a mirror created by an older build
// must tighten the registry root and the machine directory too.
//
// macOS is case-insensitive by default: `.DSH-REMOTE-META.JSON` is the SAME
// file as `.dsh-remote-meta.json` there, so a remote tree could overwrite the
// local host/remotePath record that decides which SSH host a session binds to.
// The old fence only lowercased the name on Windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mirrorConstrainLocalTarget, mirrorDirectory, mirrorDownloadTarget } from '../lib/mirror-paths.js'

const posix = process.platform !== 'win32'
const modeOf = (p) => statSync(p).mode & 0o777
const forbidden = (fn) => assert.throws(fn, (error) => error.httpStatus === 403)

test('a case variant of the mirror record is refused in the remote-derived download path', () => {
  for (const name of ['.DSH-REMOTE-META.JSON', '.Dsh-Remote-Meta.json', '.dsh-REMOTE-meta.JSON']) {
    forbidden(() => mirrorDownloadTarget('/mirror', '/project', '/project/' + name, path.posix))
    forbidden(() => mirrorDownloadTarget('C:\\mirror', 'D:\\project', 'D:\\project\\' + name, path.win32))
  }
  // The genuine record was already refused before the fix; keep pinning it.
  forbidden(() => mirrorDownloadTarget('/mirror', '/project', '/project/.dsh-remote-meta.json', path.posix))
  // A lookalike that is NOT the record is still a regular file.
  assert.equal(
    mirrorDownloadTarget('/mirror', '/project', '/project/.dsh-remote-meta.json.bak', path.posix),
    '/mirror/.dsh-remote-meta.json.bak',
  )
  assert.equal(
    mirrorDownloadTarget('/mirror', '/project', '/project/src/.DSH-REMOTE-META.JSON', path.posix),
    '/mirror/src/.DSH-REMOTE-META.JSON',
    'only the record AT THE MIRROR ROOT determines the binding',
  )
})

test('a case variant of the mirror record is refused in an explicit local target too', () => {
  forbidden(() => mirrorConstrainLocalTarget('/mirror', '/mirror/.DSH-REMOTE-META.JSON', path.posix))
  forbidden(() => mirrorConstrainLocalTarget('C:\\mirror', 'C:\\mirror\\.Dsh-Remote-Meta.Json', path.win32))
  forbidden(() => mirrorConstrainLocalTarget('/mirror', '/mirror/.dsh-remote-meta.json', path.posix))
  assert.equal(mirrorConstrainLocalTarget('/mirror', '/mirror/report.txt', path.posix), '/mirror/report.txt')
})

test('re-opening an existing mirror tightens the mirror root and the machine directory', { skip: !posix }, (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-573-mirrorperm-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'remote-workspaces')
  const dir = mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  // Simulate the tree an older build left behind (0755 everywhere).
  chmodSync(root, 0o755)
  chmodSync(path.dirname(dir), 0o755)
  chmodSync(dir, 0o755)
  const again = mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  assert.equal(again, dir, 'the existing mirror is adopted, not duplicated')
  assert.equal(modeOf(root), 0o700, 'the registry root holding every mirror is private')
  assert.equal(modeOf(path.dirname(dir)), 0o700, 'the machine directory is private')
  assert.equal(modeOf(dir), 0o700, 'the workspace copy stays private')
})

test('creating a new mirror inside an existing 0755 machine directory tightens the machine directory', { skip: !posix }, (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-573-groupperm-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'remote-workspaces')
  const first = mirrorDirectory(root, '/srv/app-one', 'db.internal', 'deploy', 22, { create: true })
  const group = path.dirname(first)
  chmodSync(group, 0o755)
  const second = mirrorDirectory(root, '/srv/app-two', 'db.internal', 'deploy', 22, { create: true })
  assert.equal(path.dirname(second), group)
  assert.equal(modeOf(group), 0o700, 'existing machine directory is tightened when creating a sibling mirror')
  assert.equal(modeOf(second), 0o700)
})
