// Issue #574 — remote Git, remote file preview/capture, local workspace and
// literal edits. Each test reproduces one reported failure:
//   1. a Windows remote driven by `persistentPowerShell` received POSIX-quoted
//      Git scripts: every Git endpoint answered 500, and a quote in the
//      workspace path was injectable there;
//   2. `graph`/`commit` leaked the outer repository's commits and diffs when the
//      workspace was a subdirectory of a wider repository;
//   3. `listRemoteDrives` invented `S:\` from the English "Drives:" label,
//      trusted failed probes and lost non-C: drives under Git Bash;
//   4. a file literally named `png` was previewed as an image, and a FIFO or
//      device could block (or unbounded-read) the shared SFTP channel;
//   5. one vanished entry turned an existing local directory into "missing",
//      and rename failed on pure case changes / hard-link-less filesystems;
//   6. literal replacement silently rewrote a bare CR into LF.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { inspectRemoteGit, listRemoteCheckouts } from '../lib/remote-git.js'
import { listDirStructured, listRemoteDrives, previewRemoteFile } from '../lib/remote-fs.js'
import { captureRemoteFile } from '../lib/remote-write.js'
import { createLocalWorkspacePool } from '../lib/local-workspace.js'
import { planLiteralReplacement } from '../lib/text-edit.js'
import { SshPool } from '../lib/pool.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'
import { MemFs, makeSftp, seed } from './helpers.js'

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], {
  encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
})
const commitAll = (root, message) => {
  git(root, 'add', '--all')
  git(root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message)
  return git(root, 'rev-parse', 'HEAD').trim()
}
async function tempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}
const DRIVE = (letter) => letter + ':\\'

// ── 1. persistentPowerShell ────────────────────────────────────────────────

test('#574: Git inspection declines a Windows remote whose shell is a persistent PowerShell', async () => {
  const calls = []
  const pool = {
    local: false,
    platform: 'windows',
    gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    config: { persistentPowerShell: true, commandTimeoutMs: 5000 },
    detect: async () => {},
    exec: async (command) => { calls.push(command); return { code: 0, stdout: '', stderr: '' } },
  }
  const binding = { pool, ws: "C:\\work\\it's", bound: true }
  // persistentPowerShell wins over gitBashPath, so a POSIX-quoted Git script is
  // parsed by PowerShell — where a workspace path containing `'` injects.
  assert.deepEqual(await inspectRemoteGit(binding), { ok: true, available: false, reason: 'unsupported-shell' })
  assert.deepEqual(await listRemoteCheckouts(binding), { ok: true, available: false, reason: 'unsupported-shell' })
  assert.deepEqual(calls, [], 'no POSIX-quoted Git script may reach a PowerShell remote')
})

test('#574: a Git Bash Windows remote still runs Git (the guard targets persistentPowerShell only)', async () => {
  const pool = {
    local: false,
    platform: 'windows',
    gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    config: { persistentPowerShell: false },
    detect: async () => {},
    exec: async () => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository' }),
  }
  assert.deepEqual(await inspectRemoteGit({ pool, ws: 'C:\\work', bound: true }), { ok: true, available: false, reason: 'not-repository' })
})

// ── 2. graph/commit inside a subdirectory workspace ────────────────────────

async function subdirectoryFixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'dsh-574-git-'))
  git(directory, 'init', '-q', '-b', 'main')
  writeFileSync(path.join(directory, 'root.txt'), 'root\n')
  commitAll(directory, 'root commit')
  mkdirSync(path.join(directory, 'ws'))
  writeFileSync(path.join(directory, 'ws', 'inside.txt'), 'inside one\n')
  const insideCommit = commitAll(directory, 'inside commit')
  mkdirSync(path.join(directory, 'sibling'))
  writeFileSync(path.join(directory, 'sibling', 'secret.txt'), 'sibling secret\n')
  const siblingCommit = commitAll(directory, 'sibling commit')
  writeFileSync(path.join(directory, 'sibling', 'secret.txt'), 'sibling secret two\n')
  commitAll(directory, 'sibling commit two')
  const server = await startDiskWorkspace(directory)
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only', hostKeyMode: 'off', connectTimeoutMs: 5000, commandTimeoutMs: 5000, maxOutputChars: 40000 })
  t.after(async () => { pool.close(); await server.close(); rmSync(directory, { recursive: true, force: true }) })
  return { binding: { pool, ws: path.join(directory, 'ws'), bound: true }, insideCommit, siblingCommit }
}

test('#574: graph and commit stay inside a subdirectory workspace', { skip: process.platform === 'win32' }, async (t) => {
  const { binding, insideCommit, siblingCommit } = await subdirectoryFixture(t)
  const graph = await inspectRemoteGit(binding, { action: 'graph', count: 50 })
  assert.deepEqual(graph.entries.map((entry) => entry.subject), ['inside commit'], 'commits that never touched the workspace must not leak')
  const outside = await inspectRemoteGit(binding, { action: 'commit', hash: siblingCommit })
  assert.deepEqual(outside.files, [], 'a sibling-only commit shows no files')
  assert.equal(outside.patch, '', 'and no patch from sibling directories')
  const inside = await inspectRemoteGit(binding, { action: 'commit', hash: insideCommit })
  assert.deepEqual(inside.files.map((file) => file.path), ['ws/inside.txt'])
  assert.match(inside.patch, /\+inside one/)
  // status keeps its own (already scoped) behaviour
  assert.equal((await inspectRemoteGit(binding)).ok, true)
})

test('#574: a local subdirectory workspace cannot reach the outer repository through graph/commit', async (t) => {
  const directory = await tempDir(t, 'dsh-574-local-git-')
  git(directory, 'init', '-q', '-b', 'main')
  await fs.mkdir(path.join(directory, 'ws'))
  await fs.writeFile(path.join(directory, 'ws', 'inside.txt'), 'inside\n')
  await fs.writeFile(path.join(directory, 'outside.txt'), 'outside\n')
  const hash = commitAll(directory, 'two files')
  await fs.writeFile(path.join(directory, 'ws', 'inside.txt'), 'inside changed\n')
  await fs.writeFile(path.join(directory, 'outside.txt'), 'outside changed\n')
  const ws = path.join(directory, 'ws')
  const pool = await createLocalWorkspacePool(ws)
  const binding = { pool, ws, bound: true }
  // The local workspace adapter is a jail: `-C <outer repo>` would leave it.
  await assert.rejects(() => inspectRemoteGit(binding, { action: 'graph' }), (error) => error.httpStatus === 403 && error.code === 'LOCAL_WORKSPACE_PATH')
  await assert.rejects(() => inspectRemoteGit(binding, { action: 'commit', hash }), (error) => error.httpStatus === 403)
  const status = await inspectRemoteGit(binding)
  assert.equal(status.ok, true)
  assert.deepEqual(status.files.map((file) => file.path), ['ws/inside.txt'])
})

// ── 3. listRemoteDrives ────────────────────────────────────────────────────

function drivePool({ platform = 'windows', gitBashPath = '', respond }) {
  const calls = []
  const pool = {
    platform,
    gitBashPath,
    config: { commandTimeoutMs: 5000 },
    exec: async (script, options) => { calls.push(script); assert.equal(options.timeoutMs, 5000); return respond(script) },
  }
  return { pool, calls }
}

test('#574: drive listing does not invent S:\\ from the "Drives:" label', async () => {
  const { pool, calls } = drivePool({ respond: () => ({ code: 0, stdout: 'Drives: C:\\ D:\\ E:\\ \r\n' }) })
  assert.deepEqual((await listRemoteDrives(pool)).map((drive) => drive.name), [DRIVE('C'), DRIVE('D'), DRIVE('E')])
  assert.deepEqual(calls, ['cmd /c fsutil fsinfo drives'])
})

test('#574: drive listing ignores a failed probe instead of parsing its error text', async () => {
  const { pool, calls } = drivePool({ respond: (script) => script.startsWith('cmd') ? { code: 1, stdout: 'Drives: Z:\\ \r\n' } : { code: 0, stdout: '/c\n' } })
  assert.deepEqual((await listRemoteDrives(pool)).map((drive) => drive.name), [DRIVE('C')])
  assert.equal(calls.length, 2)
})

test('#574: a Git Bash remote lists mounted drive roots first', async () => {
  const { pool, calls } = drivePool({
    gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    // MSYS2 rewrites the `/c` switch into a Windows path, so the native probe
    // only prints an error — text the old regex parsed as the C: drive, which
    // then suppressed the fallback for every other drive.
    respond: (script) => script.startsWith('cmd')
      ? { code: 1, stdout: "'C:' is not recognized as an internal or external command" }
      : { code: 0, stdout: '/c\n/d\n/e\n' },
  })
  assert.deepEqual((await listRemoteDrives(pool)).map((drive) => drive.name), [DRIVE('C'), DRIVE('D'), DRIVE('E')])
  assert.deepEqual(calls, ['ls -d /[a-z] 2>/dev/null'], 'a Git Bash remote must not start with the mangled cmd probe')
})

test('#574: a non-Windows remote is asked for mount points first', async () => {
  const { pool, calls } = drivePool({ platform: 'unknown', respond: () => ({ code: 0, stdout: '/c\n/d\n' }) })
  assert.deepEqual((await listRemoteDrives(pool)).map((drive) => drive.name), [DRIVE('C'), DRIVE('D')])
  assert.deepEqual(calls, ['ls -d /[a-z] 2>/dev/null'])
})

// ── 4. previewRemoteFile / captureRemoteFile ───────────────────────────────

test('#574: only a real extension makes a remote file an image', async () => {
  const memfs = new MemFs()
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 0)])
  seed(memfs, { 'proj/png': png, 'proj/svg': Buffer.from('<svg/>'), 'proj/pic.png': png })
  const sftp = makeSftp(memfs)
  const bare = await previewRemoteFile(sftp, '/proj/png', { maxBytes: 1024 })
  assert.equal(bare.image, undefined, 'a file literally named "png" has no extension')
  assert.equal(bare.binary, true)
  const svg = await previewRemoteFile(sftp, '/proj/svg', { maxBytes: 1024 })
  assert.equal(svg.image, undefined)
  assert.equal(svg.content, '<svg/>')
  const real = await previewRemoteFile(sftp, '/proj/pic.png', { maxBytes: 1024 })
  assert.equal(real.image, true)
  assert.equal(real.mime, 'image/png')
})

test('#574: preview and capture refuse a non-regular remote file without opening a read', async () => {
  const reads = []
  const sftp = {
    stat: async () => ({ size: 0, mtime: 1, isFile: () => false, isDirectory: () => false }),
    realpath: async (target) => target,
    lstat: async () => ({ isSymbolicLink: () => false }),
    readPartial: async () => { reads.push('readPartial'); return Buffer.alloc(0) },
    readFile: async () => { reads.push('readFile'); return Buffer.alloc(0) },
  }
  await assert.rejects(previewRemoteFile(sftp, '/dev/zero'), (error) => error.httpStatus === 415)
  await assert.rejects(captureRemoteFile(sftp, '/dev/zero'), (error) => error.httpStatus === 415)
  assert.deepEqual(reads, [], 'a FIFO/device must never be opened')
})

test('#574: preview reads a bounded range even when stat() reports a tiny file', async () => {
  const reads = []
  const sftp = {
    stat: async () => ({ size: 10, mtime: 1, isFile: () => true }),
    readFile: async () => { throw new Error('unbounded readFile must never run') },
    readPartial: async (_target, offset, length) => { reads.push([offset, length]); return Buffer.alloc(length, 0x61) },
  }
  const result = await previewRemoteFile(sftp, '/dev/growing', { maxBytes: 1024 })
  assert.deepEqual(reads, [[0, 1025]], 'exactly one bounded read, one byte past the cap')
  assert.equal(result.truncated, true)
  assert.equal(result.content, 'a'.repeat(1024) + '\n…[truncated: 0 more bytes]')
  assert.equal(result.revision, undefined)
})

// ── 5. local-workspace readdir / rename ────────────────────────────────────

test('#574: one vanished local entry does not turn an existing directory into "missing"', async (t) => {
  const root = await tempDir(t, 'dsh-574-readdir-')
  await fs.writeFile(path.join(root, 'keep.txt'), 'keep')
  await fs.writeFile(path.join(root, 'temp.tmp'), 'temp')
  await fs.writeFile(path.join(root, 'locked.bin'), 'locked')
  const pool = await createLocalWorkspacePool(root)
  const sftp = await pool.sftp()
  const original = fs.lstat
  fs.lstat = async (target) => {
    const name = String(target).split(path.sep).pop()
    if (name === 'temp.tmp') throw Object.assign(new Error('ENOENT: vanished between readdir and lstat'), { code: 'ENOENT' })
    if (name === 'locked.bin') throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    return original(target)
  }
  try {
    const listing = await listDirStructured(sftp, root)
    assert.equal(listing.missing, undefined, 'a directory that exists must never be reported missing')
    assert.deepEqual(listing.items.map((item) => item.name), ['keep.txt'])
  } finally { fs.lstat = original }
})

test('#574: a pure case rename succeeds and still never clobbers', async (t) => {
  const root = await tempDir(t, 'dsh-574-rename-case-')
  await fs.writeFile(path.join(root, 'readme.md'), 'content')
  await fs.writeFile(path.join(root, 'other.txt'), 'other')
  const pool = await createLocalWorkspacePool(root)
  const sftp = await pool.sftp()
  // On macOS/Windows (case-insensitive) link(2) reports EEXIST because the new
  // name resolves to the source itself; on Linux this is an ordinary rename.
  await sftp.rename(path.join(root, 'readme.md'), path.join(root, 'README.md'))
  assert.deepEqual((await fs.readdir(root)).sort(), ['README.md', 'other.txt'])
  await assert.rejects(() => sftp.rename(path.join(root, 'README.md'), path.join(root, 'other.txt')), (error) => error.code === 'EEXIST')
  assert.equal(await fs.readFile(path.join(root, 'other.txt'), 'utf8'), 'other')
})

test('#574: rename falls back when the filesystem cannot hard-link (exFAT/SMB)', async (t) => {
  const root = await tempDir(t, 'dsh-574-rename-nohardlink-')
  await fs.writeFile(path.join(root, 'a.txt'), 'a')
  await fs.writeFile(path.join(root, 'taken.txt'), 'taken')
  const pool = await createLocalWorkspacePool(root)
  const sftp = await pool.sftp()
  const original = fs.link
  fs.link = async () => { throw Object.assign(new Error('hard links are not supported'), { code: 'EPERM' }) }
  try {
    await sftp.rename(path.join(root, 'a.txt'), path.join(root, 'b.txt'))
    assert.deepEqual((await fs.readdir(root)).sort(), ['b.txt', 'taken.txt'])
    assert.equal(await fs.readFile(path.join(root, 'b.txt'), 'utf8'), 'a')
    await assert.rejects(() => sftp.rename(path.join(root, 'b.txt'), path.join(root, 'taken.txt')), (error) => error.code === 'EEXIST')
    assert.equal(await fs.readFile(path.join(root, 'taken.txt'), 'utf8'), 'taken')
  } finally { fs.link = original }
})

test('#574: rename does not swallow unlink EPERM as EEXIST and rolls back the new hard link', async (t) => {
  const root = await tempDir(t, 'dsh-574-rename-unlink-eperm-')
  await fs.writeFile(path.join(root, 'a.txt'), 'a')
  const pool = await createLocalWorkspacePool(root)
  const sftp = await pool.sftp()
  const originalUnlink = fs.unlink
  fs.unlink = async (target) => {
    if (String(target).endsWith('a.txt')) throw Object.assign(new Error('busy'), { code: 'EPERM' })
    return originalUnlink(target)
  }
  try {
    await assert.rejects(() => sftp.rename(path.join(root, 'a.txt'), path.join(root, 'b.txt')), (error) => error.code === 'EPERM')
    assert.deepEqual((await fs.readdir(root)).sort(), ['a.txt'])
  } finally { fs.unlink = originalUnlink }
})

test('#574: listRemoteDrives probes fsutil first when persistentPowerShell is enabled with gitBashPath', async () => {
  const seen = []
  const drives = await listRemoteDrives({
    platform: 'windows',
    gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    config: { persistentPowerShell: true },
    async exec(cmd) {
      seen.push(cmd)
      return { code: 0, stdout: 'Drives: C:\\ D:\\\r\n', stderr: '' }
    },
  })
  assert.match(seen[0], /fsutil/i, 'persistentPowerShell runs fsutil first instead of POSIX ls')
  assert.deepEqual(drives.map((d) => d.name), ['C:\\', 'D:\\'])
})

// ── 6. literal edits and bare CR ───────────────────────────────────────────

test('#574: literal replacement keeps a bare CR instead of rewriting it to LF', () => {
  // rw_read_file/previewRemoteFile only normalize CRLF, so matching must do the
  // same: a bare CR is content. Treating it as a line break silently rewrote
  // stored bytes and let text from another "line" match.
  const bare = planLiteralReplacement('first\rsecond\rthird', 'first\nsecond', 'x')
  assert.equal(bare.ok, false, 'a bare CR is not an LF for matching')
  assert.equal(bare.reason, 'not-found')
  const literal = planLiteralReplacement('first\rsecond\rthird', 'first\rsecond', 'one\rTWO')
  assert.equal(literal.ok, true)
  assert.equal(literal.out, 'one\rTWO\rthird', 'the bare CR in match AND replacement survives')
  const crlf = planLiteralReplacement('a\r\nb\r\n', 'a\nb', 'x')
  assert.equal(crlf.ok, true)
  assert.equal(crlf.out, 'x\r\n', 'CRLF matching is unchanged')
})
