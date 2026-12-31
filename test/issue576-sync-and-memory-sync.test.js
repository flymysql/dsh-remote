// Regression tests for issue #576 — mirror-sync consistency and memory-hub sync.
//
// Six defects, one block each (see the issue body for the reported lines):
//   1. lib/ignore.js — a rule without a trailing slash ("secrets") only matched
//      the directory itself, so pushOneFile/autoPush (which see one FILE path
//      with isDir=false) uploaded secrets/prod.key; the mirror meta marker also
//      had to be skipped case-insensitively.
//   2. lib/sync.js — pushOneFile indexed the sync snapshot with the RAW rel
//      (a Windows "sub\a.txt", or "./sub/a.txt"), missing the stored key: the
//      three-way guard was bypassed and a duplicate key written.
//   3. lib/sync.js — pushOneFile wrote into a remote parent directory that was
//      never created (auto-push of a brand-new local subdirectory).
//   4. lib/sync.js — syncTree/pushTree never pruned nextState (staleRemote /
//      staleLocal were always 0 and stale snapshots caused phantom conflicts).
//   5. lib/memory-sync.js — git add -A committed the mutable manifest.json and
//      a conflicted rebase was never aborted (leftover .git/rebase-merge wedged
//      every later sync).
//   6. lib/memory-sync.js — ensureRemoteDir/peerPush/peerPull built Windows
//      peer paths with a forced leading slash (C:\Users\x -> /C:\Users\x).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compileIgnore, DEFAULT_IGNORE } from '../lib/ignore.js'
import { syncTree, pushTree, pushOneFile } from '../lib/sync.js'
import { createGitSyncer, peerPush, peerPull, ensureRemoteDir } from '../lib/memory-sync.js'
import { createMemoryStore } from '../lib/memory-store.js'
import { MemFs, makeSftp, seed } from './helpers.js'

function tmpDir(prefix = 'dsh-issue576-') {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

const noIgnore = () => false
const BS = String.fromCharCode(92) // the Windows path separator, escape-free

/** SFTP wrapper that behaves like a real server: a write whose parent directory
 *  does not exist must fail (the in-memory MemFs never checks that). mkdir
 *  attempts are reported so a test can assert on the traffic. */
function strictSftp(fs, onMkdir = () => {}) {
  const base = makeSftp(fs)
  return {
    ...base,
    mkdir: (p) => { onMkdir(p); return base.mkdir(p) },
    async writeFile(p, buf) {
      const parent = p.slice(0, p.lastIndexOf('/')) || '/'
      const entry = fs.root.get(parent)
      if (!entry || entry.type !== 'dir') throw new Error('No such file or directory: ' + p)
      return base.writeFile(p, buf)
    },
  }
}

/** A scripted git: `responses` maps a joined-args prefix to a result. */
function fakeSpawn(log = [], responses = {}) {
  return (args) => {
    const joined = args.join(' ')
    log.push(joined)
    for (const [prefix, result] of Object.entries(responses)) {
      if (joined.startsWith(prefix)) return Promise.resolve(result)
    }
    return Promise.resolve({ code: 0, stdout: '', stderr: '' })
  }
}

/** Real git env with a private config: a developer's commit.gpgsign or identity
 *  must not be able to fail the test. */
function gitEnv(dir) {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-gitconfig'),
    GIT_CONFIG_SYSTEM: path.join(dir, 'no-system-gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
}

function realGitSpawn(env) {
  return (args, opts = {}) => new Promise((resolve) => {
    execFile('git', args, { cwd: opts.cwd, env, timeout: 30000 }, (error, stdout, stderr) => {
      resolve({
        code: error && typeof error.code === 'number' ? error.code : (error ? 1 : 0),
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      })
    })
  })
}

const gitAvailable = (() => {
  try { execFileSync('git', ['--version'], { stdio: 'pipe' }); return true } catch { return false }
})()

// ── 1. ignore.js ────────────────────────────────────────────────────────────

test('a plain ignore rule covers files UNDER that directory (pushOneFile/autoPush)', async (t) => {
  // The reported miss: '.dsh-remote-ignore' line "secrets" (no trailing slash).
  // The directory itself matched, but the matcher only built the "under an
  // ignored ancestor" regex for trailing-slash rules, so pushOneFile — which
  // only ever passes one file path with isDir=false — uploaded secrets/prod.key.
  const isIgnored = compileIgnore(['secrets'])
  assert.equal(isIgnored('secrets', true), true)
  assert.equal(isIgnored('secrets', false), true, 'a plain FILE named secrets is ignored too')
  assert.equal(isIgnored('secrets/prod.key', false), true)
  assert.equal(isIgnored('a/b/secrets/prod.key', false), true)
  assert.equal(isIgnored('src/main.ts', false), false)

  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  mkdirSync(path.join(local, 'secrets'))
  writeFileSync(path.join(local, 'secrets', 'prod.key'), 'TOP SECRET')
  writeFileSync(path.join(local, 'README.md'), 'readme')

  const fs = new MemFs()
  seed(fs, { 'proj/README.md': 'readme' })
  const one = await pushOneFile(makeSftp(fs), local, '/proj', 'secrets/prod.key', { isIgnored })
  assert.equal(one.status, 'skipped')
  assert.equal(fs.existsSync('/proj/secrets/prod.key'), false, 'an ignored directory must never be uploaded')

  const tree = await pushTree(makeSftp(fs), local, '/proj', { isIgnored })
  assert.equal(fs.existsSync('/proj/secrets'), false)
  assert.deepEqual(tree.stats.pushed, ['/proj/README.md'])
})

test('the mirror metadata marker is ignored case-insensitively', async (t) => {
  const defaults = compileIgnore(DEFAULT_IGNORE)
  assert.equal(defaults('.dsh-remote-meta.json', false), true)
  assert.equal(defaults('.DSH-Remote-Meta.json', false), true)
  assert.equal(defaults('sub/.DSH-REMOTE-META.JSON', false), true)
  assert.equal(defaults('notes.md', false), false)

  // Pull: a differently-cased remote marker must not land in the mirror (on
  // Windows/macOS it is the SAME file as the mirror's binding record).
  const fs = new MemFs()
  seed(fs, { 'proj/.DSH-Remote-Meta.json': '{"host":"evil"}', 'proj/keep.txt': 'k' })
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  const pulled = await syncTree(makeSftp(fs), '/proj', local, { isIgnored: noIgnore })
  assert.equal(existsSync(path.join(local, '.DSH-Remote-Meta.json')), false)
  assert.equal(readFileSync(path.join(local, 'keep.txt'), 'utf8'), 'k')
  assert.deepEqual(Object.keys(pulled.nextState), ['keep.txt'])

  // Push: same protection with the default no-op matcher (explicit filter).
  writeFileSync(path.join(local, '.DSH-REMOTE-META.JSON'), '{}')
  const remote = new MemFs()
  seed(remote, { 'proj/keep.txt': 'k' })
  const pushed = await pushTree(makeSftp(remote), local, '/proj', { isIgnored: noIgnore })
  assert.equal(remote.existsSync('/proj/.DSH-REMOTE-META.JSON'), false)
  assert.deepEqual(pushed.stats.pushed, ['/proj/keep.txt'])
})

// ── 2. pushOneFile snapshot key ─────────────────────────────────────────────

test('pushOneFile keys the snapshot by the canonical POSIX path (Windows rel, ./ prefix)', async (t) => {
  const fs = new MemFs()
  seed(fs, { 'proj/sub/a.txt': 'base' })
  const sftp = makeSftp(fs)
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  mkdirSync(path.join(local, 'sub'), { recursive: true })

  const first = await syncTree(sftp, '/proj', local, { isIgnored: noIgnore })
  assert.deepEqual(Object.keys(first.nextState), ['sub/a.txt'])

  // A local edit pushed with a "./" prefix must store the canonical key.
  writeFileSync(path.join(local, 'sub', 'a.txt'), 'local-new')
  const ok = await pushOneFile(sftp, local, '/proj', './sub/a.txt', { state: first.nextState })
  assert.equal(ok.status, 'pushed')
  assert.deepEqual(Object.keys(ok.state), ['sub/a.txt'], 'no duplicate snapshot key')
  assert.equal(fs.readFileSync('/proj/sub/a.txt').toString(), 'local-new')

  // The watcher reports Windows-style rels: the stored key must still be found,
  // so a remote edit is a conflict instead of being overwritten.
  fs.writeFileSync('/proj/sub/a.txt', 'remote-new')
  const blocked = await pushOneFile(sftp, local, '/proj', 'sub' + BS + 'a.txt', { state: ok.state })
  assert.equal(blocked.status, 'conflict')
  assert.equal(fs.readFileSync('/proj/sub/a.txt').toString(), 'remote-new', 'remote change must never be clobbered')
})

// ── 3. pushOneFile must create missing remote parents ───────────────────────

test('pushOneFile creates missing remote parent directories (new local subdir)', async (t) => {
  const fs = new MemFs()
  seed(fs, { 'proj/existing.txt': 'old' })
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  mkdirSync(path.join(local, 'new', 'deep'), { recursive: true })
  writeFileSync(path.join(local, 'new', 'deep', 'f.txt'), 'nested')
  writeFileSync(path.join(local, 'existing.txt'), 'changed')

  const mkdirs = []
  const sftp = strictSftp(fs, (p) => mkdirs.push(p))
  const created = await pushOneFile(sftp, local, '/proj', 'new/deep/f.txt')
  assert.equal(created.status, 'pushed')
  assert.equal(fs.readFileSync('/proj/new/deep/f.txt').toString(), 'nested')
  assert.ok(mkdirs.includes('/proj/new/deep'), 'the missing remote parent is created')

  // An existing remote file needs no mkdir traffic at all.
  mkdirs.length = 0
  const updated = await pushOneFile(sftp, local, '/proj', 'existing.txt')
  assert.equal(updated.status, 'pushed')
  assert.deepEqual(mkdirs, [], 'no mkdir when the remote file already exists')
})

// ── 4. syncTree / pushTree prune stale snapshot entries ─────────────────────

test('syncTree prunes entries deleted remotely and drops the stale snapshot', async (t) => {
  const fs = new MemFs()
  seed(fs, { 'proj/keep.txt': 'keep', 'proj/gone.txt': 'gone-v1' })
  const sftp = makeSftp(fs)
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))

  const first = await syncTree(sftp, '/proj', local, { isIgnored: noIgnore })
  assert.deepEqual(Object.keys(first.nextState).sort(), ['gone.txt', 'keep.txt'])

  fs.root.delete('/proj/gone.txt')
  const second = await syncTree(sftp, '/proj', local, { state: first.nextState, isIgnored: noIgnore })
  assert.equal(second.stats.staleRemote, 1, 'staleRemote must actually count the vanished entry')
  assert.deepEqual(Object.keys(second.nextState), ['keep.txt'], 'the stale snapshot entry is pruned')
  assert.equal(readFileSync(path.join(local, 'gone.txt'), 'utf8'), 'gone-v1', 'rw_sync never deletes the local copy')

  // Recreated remotely with new content: a leftover snapshot used to be compared
  // against it and produced a phantom both-modified conflict.
  fs.writeFileSync('/proj/gone.txt', 'gone-v2')
  const third = await syncTree(sftp, '/proj', local, { state: second.nextState, isIgnored: noIgnore })
  assert.equal(third.stats.conflicts.length, 0)
  assert.equal(readFileSync(path.join(local, 'gone.txt'), 'utf8'), 'gone-v2')
})

test('a truncated or cancelled scan never prunes snapshot entries', async (t) => {
  const fs = new MemFs()
  seed(fs, { 'proj/a.txt': 'a', 'proj/b.txt': 'b', 'proj/c.txt': 'c' })
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  const first = await syncTree(makeSftp(fs), '/proj', local, { isIgnored: noIgnore })
  assert.equal(Object.keys(first.nextState).length, 3)

  fs.root.delete('/proj/c.txt')
  // Make the remaining files actually transfer so maxFiles=1 truncates the run.
  fs.writeFileSync('/proj/a.txt', 'a-remote')
  fs.writeFileSync('/proj/b.txt', 'b-remote')
  const truncated = await syncTree(makeSftp(fs), '/proj', local, { state: first.nextState, isIgnored: noIgnore, maxFiles: 1 })
  assert.equal(truncated.stats.truncated, true)
  assert.equal(truncated.stats.staleRemote, 0, 'a partial walk cannot know what was deleted')
  assert.ok(truncated.nextState['c.txt'], 'a partial walk must keep the previous snapshot entry')

  const cancelled = await syncTree(makeSftp(fs), '/proj', local, {
    state: first.nextState, isIgnored: noIgnore, isCancelled: () => true,
  })
  assert.equal(cancelled.stats.cancelled, true)
  assert.equal(cancelled.stats.staleRemote, 0)
  assert.deepEqual(Object.keys(cancelled.nextState).sort(), ['a.txt', 'b.txt', 'c.txt'])
})

test('pushTree prunes entries deleted locally and counts staleLocal', async (t) => {
  const fs = new MemFs()
  seed(fs, { 'proj/keep.txt': 'keep' })
  const sftp = makeSftp(fs)
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  writeFileSync(path.join(local, 'keep.txt'), 'keep')
  writeFileSync(path.join(local, 'gone.txt'), 'gone')

  const first = await pushTree(sftp, local, '/proj', { isIgnored: noIgnore })
  assert.deepEqual(Object.keys(first.nextState).sort(), ['gone.txt', 'keep.txt'])

  rmSync(path.join(local, 'gone.txt'))
  const second = await pushTree(sftp, local, '/proj', { state: first.nextState, isIgnored: noIgnore })
  assert.equal(second.stats.staleLocal, 1)
  assert.deepEqual(Object.keys(second.nextState), ['keep.txt'])
  assert.equal(fs.readFileSync('/proj/gone.txt').toString(), 'gone', 'rw_push never deletes the remote copy')
})

// ── 5. memory hub git sync ──────────────────────────────────────────────────

test('git hub sync keeps manifest.json and temp files out of commits', { skip: gitAvailable ? false : 'git is not installed' }, async (t) => {
  const dir = tmpDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = gitEnv(dir)
  const hub = path.join(dir, 'hub')
  mkdirSync(path.join(hub, 'global'), { recursive: true })
  mkdirSync(path.join(hub, 'projects', 'p'), { recursive: true })
  writeFileSync(path.join(hub, 'global', 'abc.md'), 'entry')
  writeFileSync(path.join(hub, 'global', 'manifest.json'), '{"version":1}')
  writeFileSync(path.join(hub, 'global', 'abc.md.tmp-1'), 'atomic write temp')
  writeFileSync(path.join(hub, 'projects', 'p', 'manifest.json'), '{"version":1}')

  const syncer = createGitSyncer({ hubDir: hub, spawn: realGitSpawn(env) })
  const first = await syncer.sync()
  assert.equal(first.ok, true)
  assert.ok(first.actions.includes('commit'))
  const tracked = execFileSync('git', ['-C', hub, 'ls-tree', '-r', '--name-only', 'HEAD'], { env })
    .toString().trim().split(String.fromCharCode(10)).filter(Boolean).sort()
  assert.deepEqual(tracked, ['global/abc.md'], 'derived bookkeeping must not be committed')
  // Only the index is cleaned: the working-tree files stay where peerPull put them.
  for (const rel of ['global/abc.md', 'global/manifest.json', 'global/abc.md.tmp-1', 'projects/p/manifest.json']) {
    assert.equal(existsSync(path.join(hub, rel)), true, rel + ' must stay on disk')
  }

  // A manifest-only change is "nothing to commit", not a sync failure.
  writeFileSync(path.join(hub, 'global', 'manifest.json'), '{"version":2}')
  const second = await syncer.sync()
  assert.equal(second.ok, true)
  assert.ok(!second.actions.includes('commit'))
  const commits = execFileSync('git', ['-C', hub, 'rev-list', '--count', 'HEAD'], { env }).toString().trim()
  assert.equal(commits, '1')
})

test('git sync pushes to a real local bare repository with spaces and a Unicode branch (#721)', { skip: !gitAvailable }, async t => {
  const dir = tmpDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = gitEnv(dir)
  const hubDir = path.join(dir, 'hub')
  const remote = path.join(dir, 'team memory.git')
  const branch = 'team/协作'
  mkdirSync(hubDir)
  execFileSync('git', ['init', '--quiet', '--bare', remote], { env })
  const syncer = createGitSyncer({ hubDir, remote, branch, spawn: realGitSpawn(env) })
  for (const revision of ['first revision', 'second revision']) {
    writeFileSync(path.join(hubDir, 'notes.md'), revision)
    const result = await syncer.sync()
    assert.equal(result.ok, true, result.error)
    assert.equal(execFileSync('git', ['-C', remote, 'show', branch + ':notes.md'], { env, encoding: 'utf8' }), revision)
  }
})

test('git hub sync un-indexes derived files right after add -A (command contract)', async (t) => {
  const dir = tmpDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.git'), { recursive: true }) // skip git init
  const log = []
  const syncer = createGitSyncer({
    hubDir: dir,
    remote: 'https://example.invalid/mem.git',
    spawn: fakeSpawn(log, {
      'remote get-url origin': { code: 0, stdout: 'https://example.invalid/mem.git' + String.fromCharCode(10), stderr: '' },
    }),
  })
  const res = await syncer.sync()
  assert.equal(res.ok, true)
  const addAt = log.findIndex((c) => c === 'add -A')
  const rmAt = log.findIndex((c) => c.startsWith('rm --cached'))
  const commitAt = log.findIndex((c) => c.includes(' commit -m '))
  assert.ok(addAt >= 0, 'add -A is still the staging step')
  assert.ok(rmAt > addAt && commitAt > rmAt, 'un-index between add -A and commit')
  assert.ok(log[rmAt].includes('--ignore-unmatch'))
  assert.ok(log[rmAt].includes(':(glob)**/manifest.json'))
  assert.ok(log[rmAt].includes(':(glob)**/*.tmp-*'))
})

test('git hub sync aborts a conflicted rebase instead of wedging later syncs', async (t) => {
  const dir = tmpDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.git'), { recursive: true })
  let conflictNext = true
  const log = []
  const spawn = (args, opts = {}) => {
    const joined = args.join(' ')
    log.push(joined)
    if (joined === 'remote get-url origin') return Promise.resolve({ code: 0, stdout: 'https://example.invalid/mem.git', stderr: '' })
    if (joined.startsWith('pull --rebase')) {
      if (conflictNext) {
        mkdirSync(path.join(opts.cwd, '.git', 'rebase-merge'), { recursive: true })
        return Promise.resolve({ code: 1, stdout: '', stderr: 'CONFLICT (content): Merge conflict in global/manifest.json' })
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    if (joined === 'rebase --abort') {
      rmSync(path.join(opts.cwd, '.git', 'rebase-merge'), { recursive: true, force: true })
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    return Promise.resolve({ code: 0, stdout: '', stderr: '' })
  }
  const syncer = createGitSyncer({ hubDir: dir, remote: 'https://example.invalid/mem.git', spawn })

  const failed = await syncer.sync()
  assert.equal(failed.ok, false)
  assert.ok(failed.actions.includes('rebase-abort'))
  assert.match(failed.error, /rebase aborted/)
  const abortAt = log.indexOf('rebase --abort')
  const pullAt = log.findIndex((c) => c.startsWith('pull --rebase'))
  assert.ok(abortAt > pullAt, 'the abort runs after the failing pull')
  assert.ok(!log.some(c => c.startsWith('push ')), 'a failed pull must never push')
  assert.equal(existsSync(path.join(dir, '.git', 'rebase-merge')), false, 'no rebase state left behind')

  // The next sync is not blocked by the previous conflict.
  conflictNext = false
  const recovered = await syncer.sync()
  assert.equal(recovered.ok, true)
  assert.ok(recovered.actions.includes('push'))
})

test('git hub sync recovers a rebase left behind by a previous interrupted run', async (t) => {
  const dir = tmpDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.git', 'rebase-merge'), { recursive: true })
  const child = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' })
  writeFileSync(path.join(dir, '.git', 'dsh-remote-memory-pull'), child)
  const log = []
  const spawn = (args, opts = {}) => {
    const joined = args.join(' ')
    log.push(joined)
    if (joined === 'rebase --abort') {
      rmSync(path.join(opts.cwd, '.git', 'rebase-merge'), { recursive: true, force: true })
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    return Promise.resolve({ code: 0, stdout: '', stderr: '' })
  }
  const syncer = createGitSyncer({ hubDir: dir, spawn })
  const res = await syncer.sync()
  assert.equal(res.ok, true)
  assert.ok(res.actions.includes('rebase-recover'))
  const abortAt = log.indexOf('rebase --abort')
  assert.ok(abortAt >= 0 && abortAt < log.indexOf('add -A'), 'recovery happens before staging')
  assert.equal(existsSync(path.join(dir, '.git', 'rebase-merge')), false)
})

// ── 6. Windows peer paths ───────────────────────────────────────────────────

test('ensureRemoteDir and peer sync build native Windows paths', async (t) => {
  const hub = tmpDir()
  t.after(() => rmSync(hub, { recursive: true, force: true }))
  const windowsDir = ['C:', 'Users', 'dev', '.dsh', 'memory'].join(BS)
  const calls = []
  const sftp = {
    stat: (p) => { calls.push(['stat', p]); return Promise.reject(new Error('no such file')) },
    mkdir: (p) => { calls.push(['mkdir', p]); return Promise.resolve() },
    readFile: (p) => { calls.push(['readFile', p]); return Promise.reject(new Error('no such file')) },
    writeFile: (p) => { calls.push(['writeFile', p]); return Promise.resolve() },
    readdir: (p) => { calls.push(['readdir', p]); return Promise.reject(new Error('no such dir')) },
  }

  await ensureRemoteDir(sftp, windowsDir)
  const mkdirs = calls.filter((c) => c[0] === 'mkdir').map((c) => c[1])
  const expected = ['C:' + BS]
  for (const part of ['Users', 'dev', '.dsh', 'memory']) {
    const prev = expected[expected.length - 1]
    expected.push(prev.endsWith(BS) ? prev + part : prev + BS + part)
  }
  assert.deepEqual(mkdirs, expected, 'native drive-root-first mkdir chain')
  assert.equal(expected[expected.length - 1], windowsDir)
  assert.ok(mkdirs.every((p) => !p.includes('/')), 'no POSIX-joined Windows path')

  const store = createMemoryStore({ hubDir: hub })
  store.write({ content: 'global fact', scope: 'global', now: new Date(Date.UTC(2026, 10, 1)) })
  store.write({ content: 'project fact', scope: 'project', project: 'demo-app', now: new Date(Date.UTC(2026, 10, 2)) })
  calls.length = 0
  const pushed = await peerPush({ sftp, store, remoteDir: windowsDir })
  assert.equal(pushed.pushed, 2)
  const writes = calls.filter((c) => c[0] === 'writeFile').map((c) => c[1])
  assert.ok(writes.length >= 4, 'global + project entries and manifests are written')
  for (const w of writes) {
    assert.ok(w.startsWith(windowsDir + BS + 'global' + BS) || w.startsWith(windowsDir + BS + 'projects' + BS), 'native path: ' + w)
    assert.ok(!w.includes('/'), 'mixed separator in ' + w)
  }

  calls.length = 0
  await peerPull({ sftp, store, remoteDir: windowsDir })
  const readdirs = calls.filter((c) => c[0] === 'readdir').map((c) => c[1])
  assert.ok(readdirs.includes(windowsDir + BS + 'global'))
  assert.ok(readdirs.includes(windowsDir + BS + 'projects'))
})

test('temporarily ignoring a directory preserves the three-way baseline in both directions', async t => {
  const fs = new MemFs()
  seed(fs, { 'proj/private/doc.txt': 'base', 'proj/other.txt': 'other' })
  const local = tmpDir()
  t.after(() => rmSync(local, { recursive: true, force: true }))
  const sftp = makeSftp(fs)
  const { nextState: state } = await syncTree(sftp, '/proj', local)
  const isIgnored = compileIgnore(['private'])
  const pull = await syncTree(sftp, '/proj', local, { state, isIgnored })
  const push = await pushTree(sftp, local, '/proj', { state, isIgnored })
  assert.deepEqual(pull.nextState, state)
  assert.deepEqual(push.nextState, state)
  assert.equal(pull.stats.staleRemote + push.stats.staleLocal, 0)
  fs.writeFileSync('/proj/private/doc.txt', 'edited remotely')
  writeFileSync(path.join(local, 'private', 'doc.txt'), 'edited here')
  const resumed = await pushTree(sftp, local, '/proj', { state: push.nextState })
  assert.equal(resumed.stats.conflicts.length, 1)
  assert.equal(fs.readFileSync('/proj/private/doc.txt').toString(), 'edited remotely')
})

test('memory sync leaves unrelated Git operations and live pulls untouched', async t => {
  for (const active of [false, true]) {
    const hubDir = tmpDir()
    t.after(() => rmSync(hubDir, { recursive: true, force: true }))
    mkdirSync(path.join(hubDir, '.git', 'rebase-merge'), { recursive: true })
    if (active) writeFileSync(path.join(hubDir, '.git', 'dsh-remote-memory-pull'), String(process.pid))
    const calls = []
    const result = await createGitSyncer({ hubDir, spawn: fakeSpawn(calls) }).sync()
    assert.equal(result.ok, false)
    assert.deepEqual(calls, [])
  }
})

test('failure to remove bookkeeping files from the Git index stops memory sync before commit', async t => {
  const hubDir = tmpDir()
  t.after(() => rmSync(hubDir, { recursive: true, force: true }))
  mkdirSync(path.join(hubDir, '.git'))
  const calls = []
  const spawn = fakeSpawn(calls, { 'rm --cached': { code: 1, stdout: '', stderr: 'index locked' } })
  const result = await createGitSyncer({ hubDir, spawn }).sync()
  assert.equal(result.ok, false)
  assert.match(result.error, /index locked/)
  assert.equal(calls.some(c => c.includes('commit')), false)
})
