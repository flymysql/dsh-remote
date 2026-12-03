// A mirror is a full copy of the remote workspace. Its directories must stay
// private to the user on every POSIX host, including trees an older build
// already created with 0755. Windows ignores the mode: the user profile ACL
// already restricts access.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mirrorDirectory } from '../lib/mirror-paths.js'

const posix = process.platform !== 'win32'
const modeOf = (p) => statSync(p).mode & 0o777
const newRoot = () => path.join(mkdtempSync(path.join(tmpdir(), 'mirrorperm-')), 'remote-workspaces')

test('a newly created mirror tree is private to the user', { skip: !posix }, () => {
  const root = newRoot()
  const dir = mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  assert.equal(modeOf(root), 0o700, 'the mirror root must not inherit the umask')
  assert.equal(modeOf(path.dirname(dir)), 0o700, 'the machine directory must be private too')
  assert.equal(modeOf(dir), 0o700, 'the mirror itself carries the workspace copy')
})

test('an existing 0755 mirror root is tightened when the mirror is opened', { skip: !posix }, () => {
  const root = newRoot()
  mkdirSync(root, { recursive: true })
  chmodSync(root, 0o755)
  mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  assert.equal(modeOf(root), 0o700, 'an install created by an older build must be fixed')
})

test('an existing 0755 mirror directory is tightened when it is re-opened', { skip: !posix }, () => {
  const root = newRoot()
  const dir = mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  chmodSync(dir, 0o755)                       // pretend an older build created it
  const again = mirrorDirectory(root, '/srv/app', 'db.internal', 'deploy', 22, { create: true })
  assert.equal(again, dir, 'the same mirror is adopted, not duplicated')
  assert.equal(modeOf(dir), 0o700, 're-opening the mirror must fix its mode')
})
