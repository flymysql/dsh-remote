// Remote sandbox parity — a confined session must not be able to reach a
// remote host and mutate it freely.
//
// The gap: local tools run under `ctx.sandboxPolicy`, but every rw_* tool ran
// remote operations with NO policy. A `read-only` session could `rw_write_file`
// anywhere on any reachable host — not because the sandbox was bypassed, but
// because it had no say over a different machine.
//
// `ctx.sandbox.confine()` cannot close this: it wraps argv for a spawn on THIS
// machine, and our process runs on the far side of an SSH channel (the core
// docs say remote execution REPLACES the surrounding seam). So the fence lives
// at the tool boundary with the OFFICIAL denial shape, and its threat model is
// stated honestly: containment, not a security boundary.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRemotePath } from '../lib/paths.js'
import {
  isInsideRemote, checkRemoteSandbox, remoteSandboxDenial, REMOTE_SANDBOX_MODES,
  isPosixAbsolute,
} from '../lib/remote-sandbox.js'

// ── containment predicate ──────────────────────────────────────────────────

test('isInsideRemote is separator-aware (no /tmp/foo vs /tmp/foobar trap)', () => {
  assert.equal(isInsideRemote('/tmp/foo/a.txt', '/tmp/foo'), true)
  assert.equal(isInsideRemote('/tmp/foo', '/tmp/foo'), true, 'the root itself is inside')
  assert.equal(isInsideRemote('/tmp/foobar/a.txt', '/tmp/foo'), false, 'a sibling prefix must NOT count')
  assert.equal(isInsideRemote('/tmp/foo/../etc/passwd', '/tmp/foo'), false, 'normalization kills .. escapes')
  assert.equal(isInsideRemote('/tmp/foo/sub/../../etc', '/tmp/foo'), false)
  assert.equal(isInsideRemote('/tmp/foo/', '/tmp/foo'), true, 'trailing separators are irrelevant')
})

test('a Windows workspace root fences both separator spellings (issue #399)', () => {
  const BS = String.fromCharCode(92)
  const posixRoot = '/D:/Workspace/my-project'
  const nativeRoot = 'D:' + BS + 'Workspace' + BS + 'my-project'
  // The mirror stores the root POSIX-style while tool arguments keep the native
  // shape; comparing the two strings literally denied every native path.
  assert.equal(isInsideRemote('D:' + BS + 'Workspace' + BS + 'my-project' + BS + '.tmp' + BS + 'a.txt', posixRoot), true)
  assert.equal(isInsideRemote('/D:/Workspace/my-project/.tmp/a.txt', posixRoot), true)
  assert.equal(isInsideRemote('D:' + BS + 'Workspace' + BS + 'my-project' + BS + 'x', nativeRoot), true)
  // A Windows-native spelling lets the drive letter lose its case; a purely
  // POSIX spelling must keep it, because `/c:/work` is a legal directory name on
  // a case-sensitive host.
  assert.equal(isInsideRemote('d:' + BS + 'Workspace' + BS + 'my-project' + BS + 'a.txt', posixRoot), true, 'a native spelling folds the drive letter')
  assert.equal(isInsideRemote('/c:/work/x', '/C:/work'), false, 'a POSIX path keeps its case')
  assert.equal(isInsideRemote('D:' + BS + 'Workspace' + BS + 'my-project', posixRoot), true, 'the root itself is inside')
  assert.equal(isInsideRemote('D:/Workspace/my-project/file', posixRoot), true)
  assert.equal(isInsideRemote('/D:\\Workspace\\my-project\\file', posixRoot), true)
  assert.equal(isInsideRemote('/D:/Workspace/my-project/..\\other', posixRoot), false)
  assert.equal(isInsideRemote('E:/Workspace/my-project/file', posixRoot), false)
  assert.equal(isInsideRemote('/d/Workspace/my-project/file', posixRoot), false)
  assert.equal(isInsideRemote('/c:/work/x\\y', '/C:/work'), false)
  // …without loosening the fence itself.
  assert.equal(isInsideRemote('D:' + BS + 'Workspace' + BS + 'my-project2' + BS + 'x', posixRoot), false, 'a sibling drive dir must NOT count')
  assert.equal(isInsideRemote('D:' + BS + 'Workspace' + BS + 'my-project' + BS + '..' + BS + 'escape' + BS + 'x', posixRoot), false, 'normalization kills .. escapes')
})

test('a filesystem-root workspace contains everything (issue #60 setup stays usable)', () => {
  assert.equal(isInsideRemote('/anything/at/all', '/'), true)
  assert.equal(isInsideRemote('/etc/passwd', '/'), true)
})

test('non-string / relative inputs never claim containment', () => {
  assert.equal(isInsideRemote(null, '/tmp/foo'), false)
  assert.equal(isInsideRemote('/tmp/foo/a', null), false)
  assert.equal(isInsideRemote('/tmp/foo/a', 'tmp/foo'), false, 'a relative root cannot prove anything')
})

// ── the decision table ─────────────────────────────────────────────────────

const ROOT = '/srv/proj'

test('danger-full-access permits every remote operation', () => {
  for (const op of ['read', 'write', 'exec', 'tunnel', 'connect']) {
    const v = checkRemoteSandbox({ mode: 'danger-full-access', operation: op, path: '/etc/passwd', workspaceRoot: ROOT })
    assert.equal(v.allowed, true, `${op} must be allowed`)
  }
})

test('read-only refuses remote MUTATION but still reads and connects', () => {
  const w = checkRemoteSandbox({ mode: 'read-only', operation: 'write', path: '/srv/proj/a.txt', workspaceRoot: ROOT })
  assert.equal(w.allowed, false, 'read-only must refuse a remote write even inside the workspace')
  assert.equal(w.mode, 'read-only')
  const e = checkRemoteSandbox({ mode: 'read-only', operation: 'exec', workspaceRoot: ROOT })
  assert.equal(e.allowed, false, 'read-only must refuse running remote commands')
  assert.equal(e.subject, 'command')
  const t = checkRemoteSandbox({ mode: 'read-only', operation: 'tunnel', workspaceRoot: ROOT })
  assert.equal(t.allowed, false, 'read-only must refuse opening a remote tunnel')
  // Reads and connections change no remote state, so they stay available —
  // otherwise a read-only session could not even inspect the machine.
  for (const op of ['read', 'connect']) {
    assert.equal(checkRemoteSandbox({ mode: 'read-only', operation: op, workspaceRoot: ROOT }).allowed, true, op)
  }
})

test('workspace-write fences writes to the workspace, allows exec/tunnel/read', () => {
  const inside = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: '/srv/proj/src/a.c', workspaceRoot: ROOT })
  assert.equal(inside.allowed, true)
  const outside = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: '/etc/passwd', workspaceRoot: ROOT })
  assert.equal(outside.allowed, false)
  assert.match(outside.reason, /only permits changes inside \/srv\/proj/)
  const sibling = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: '/srv/proj-evil/x', workspaceRoot: ROOT })
  assert.equal(sibling.allowed, false, 'the prefix trap must not open a hole')
  // Commands and tunnels run: a lexical fence cannot bound what a shell does,
  // and pretending otherwise would be worse than documenting the limit.
  assert.equal(checkRemoteSandbox({ mode: 'workspace-write', operation: 'exec', workspaceRoot: ROOT }).allowed, true)
  assert.equal(checkRemoteSandbox({ mode: 'workspace-write', operation: 'tunnel', workspaceRoot: ROOT }).allowed, true)
})

test('workspace-write with no resolvable root fails closed', () => {
  const v = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: '/srv/proj/a', workspaceRoot: '' })
  assert.equal(v.allowed, false)
  assert.match(v.reason, /needs a remote workspace root/)
})

test('an unknown mode falls back to read-only (fail closed)', () => {
  const v = checkRemoteSandbox({ mode: 'sudo-everything', operation: 'write', path: '/x', workspaceRoot: ROOT })
  assert.equal(v.allowed, false)
  assert.equal(v.mode, 'read-only')
})

test('the three official mode names are exactly what we accept', () => {
  assert.deepEqual(REMOTE_SANDBOX_MODES, ['read-only', 'workspace-write', 'danger-full-access'])
})

// ── denial shape ───────────────────────────────────────────────────────────

test('the denial carries the official markers so escalation affordances still work', () => {
  const err = remoteSandboxDenial({ mode: 'workspace-write', subject: 'operation', reason: 'outside the workspace' })
  assert.equal(err.code, 'FS_SANDBOX_DENIED')
  assert.match(err.message, /^\[sandbox: workspace-write\]/)
  assert.match(err.message, /outside the workspace/)
  assert.match(err.message, /\[escalation: .*operation.*\]/, 'the same-turn escalation hint must ride along')
  assert.deepEqual(err.remoteSandbox, { mode: 'workspace-write', subject: 'operation' })
})

test('a command denial names the command subject', () => {
  const err = remoteSandboxDenial({ mode: 'read-only', subject: 'command', reason: 'no commands' })
  assert.match(err.message, /\[escalation: .*command.*\]/)
})

test('workspace-write admits a native Windows path through the public fence (issue #399)', () => {
  const BS = String.fromCharCode(92)
  const root = '/D:/Workspace/my-project'
  const inside = 'D:' + BS + 'Workspace' + BS + 'my-project' + BS + '.tmp' + BS + 'path-test' + BS + 'f.txt'
  const verdict = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: inside, workspaceRoot: root })
  assert.equal(verdict.allowed, true, 'the exact path from the report must pass')
  assert.equal(verdict.mode, 'workspace-write')
  const sibling = 'D:' + BS + 'Workspace' + BS + 'my-project-2' + BS + 'f.txt'
  const denied = checkRemoteSandbox({ mode: 'workspace-write', operation: 'write', path: sibling, workspaceRoot: root })
  assert.equal(denied.allowed, false, 'the fence still denies a sibling directory')
  assert.match(denied.reason, /only permits changes inside \/D:\/Workspace\/my-project/)
})

// The fence previously compared normalized strings literally; the fix only
// changes how Windows spellings are unified. On POSIX inputs the two must
// agree for every pair, or the fix silently widened (or narrowed) the fence.
test('POSIX containment is identical to the pre-fix predicate', () => {
  const legacy = (target, root) => {
    if (typeof target !== 'string' || typeof root !== 'string') return false
    if (!isPosixAbsolute(root)) return false
    const t = normalizeRemotePath(target)
    let r = normalizeRemotePath(root)
    if (r === '/' || r === '') return true
    r = r.replace(/\/+$/, '')
    if (t === r) return true
    return t.startsWith(r + '/')
  }
  const corpus = [
    '/', '/a', '/a/', '/a/b', '/a/b/', '/a/b/c', '/a/bb', '/ab', '/tmp/foo',
    '/tmp/foo/', '/tmp/foobar', '/tmp/foo/a.txt', '/tmp/foo/../bar', '../x',
    'tmp/rel', '/a/b/c/../../..', '/a//b', '/a/./b', '/x', '/x/y', '/中文/文件',
  ]
  const mismatches = []
  for (const root of corpus) {
    for (const target of corpus) {
      if (isInsideRemote(target, root) !== legacy(target, root)) mismatches.push(`${target} in ${root}`)
    }
  }
  assert.deepEqual(mismatches, [], 'POSIX containment must not change')
})

test('UNC roots keep segment-aware containment', () => {
  const BS = String.fromCharCode(92)
  const root = BS + BS + 'server' + BS + 'share' + BS + 'work'
  assert.equal(isInsideRemote(root + BS + 'a.txt', root), true)
  assert.equal(isInsideRemote(root, root), true)
  assert.equal(isInsideRemote(BS + BS + 'server' + BS + 'share' + BS + 'work2' + BS + 'a', root), false, 'a sibling share path must NOT count')
})
