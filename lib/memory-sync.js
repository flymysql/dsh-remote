// dsh-remote — memory hub synchronization (design §5).
//
// Two transports, both opt-in, both riding EXISTING channels (no new ports, no
// remote daemon):
//
//   • gitSyncHub (P2, "multiple local hosts"): the hub itself is a git repo.
//     After writes: pull --rebase + push. Entries are append-only immutable
//     files, so a rebase can only ever meet a UNION — there is no conflicting
//     hunk to resolve. Runs the LOCAL git binary; the remote hosts are not
//     involved at all.
//
//   • peerPush / peerPull (P3, "remote autonomous agent", e.g. web-attach):
//     copy entry files over the session's SFTP channel to/from
//     `~/.dsh/memory` on the remote machine. A per-scope `manifest.json`
//     (name → hash+size) makes the delta cheap; both directions COPY MISSING
//     FILES ONLY, so the merge is a union again. A same-name/different-content
//     pair is kept as BOTH files (store.adoptPeerFile renames the peer copy) —
//     entry ids carry random suffixes, so this only happens on a true edit
//     race.
//
// Machine-scope entries default to NOT syncing: they carry host-specific
// facts (topology, addresses) that the user may not want pushed around
// (config.memory.syncMachineScope overrides).

import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs'
import path from 'node:path'
import { buildManifest, contentHash, isEntryFile, MEMORY_ENTRY_MAX_BYTES, MEMORY_MANIFEST, sanitizeSegment, scanSecrets } from './memory-store.js'
import { joinRemotePath, joinRemoteRel, mkdirRemoteDirs } from './paths.js'

// ── git hub sync ───────────────────────────────────────────────────────────

/** Default spawn: local git, promisified, with a timeout. */
const spawnGit = (args, opts = {}) => new Promise((resolve) => {
  try {
    execFile('git', args, { cwd: opts.cwd, timeout: opts.timeoutMs || 20000, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error && typeof error.code === 'number' ? error.code : (error ? 1 : 0), stdout: String(stdout || ''), stderr: String(stderr || ''), error })
    })
  } catch (error) {
    resolve({ code: 1, stdout: '', stderr: String((error && error.message) || error), error })
  }
})

/** Errors that mean "nothing to pull yet" — an empty remote on first push is
 *  the normal bootstrap state, not a failure. */
const pullTolerated = /couldn't find remote ref|does not appear to be a git repository|no such file or directory|fatal: couldn't find remote|unable to access|timed out/i

/** The git dir a stopped rebase leaves behind (absent = no rebase in progress). */
const pendingRebaseDir = (hub) => ['rebase-merge', 'rebase-apply']
  .map((d) => path.join(hub, '.git', d))
  .find((p) => existsSync(p)) || ''

// Do not abort a user's interactive rebase or git am in a custom hub.
// Only the syncer's own pull can leave this marker on interruption.
function interruptedPull(marker) {
  try {
    const pid = Number(readFileSync(marker, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid < 1) return false
    try { process.kill(pid, 0) } catch (error) { return error.code === 'ESRCH' }
  } catch { /* no marker */ }
  return false
}

function validateGitRemote(remote) {
  if (remote == null || remote === '') return ''
  if (typeof remote !== 'string' || remote !== remote.trim() ||
    remote.startsWith('-') || /[\x00-\x1f\x7f]/.test(remote)) return null
  // Permit built-in Git transports and scp syntax. Avoid invoking arbitrary
  // remote helpers. An ordinary local filesystem path can contain spaces.
  if (/^[a-z]:(?:\\|\/(?!\/))/i.test(remote)) return remote
  if (/^[^:/\\[\]]+::/.test(remote)) return null
  if (/^[^:/\\]+:\/\//.test(remote) && !/^(?:https?|ssh|git|file):\/\//i.test(remote)) return null
  if (/^[^:/\\]+:/.test(remote) && /\s/.test(remote)) return null
  return remote
}

function validateGitBranch(branch) {
  // Keep Unicode names and nested branches, while rejecting option-like
  // names, refspecs and ambiguous revisions before any Git process starts.
  if (typeof branch !== 'string' || !branch || branch.startsWith('-') || branch === 'HEAD' ||
    branch.includes('..') || branch.includes('@{') || branch.endsWith('.') ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(branch)) return null
  if (branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) return null
  return branch
}

/**
 * Serialized git sync for one hub. One queue entry at a time — two concurrent
 * tool writes must not interleave `git add` with each other's `commit`.
 *
 * @param {object} p
 * @param {string} p.hubDir
 * @param {string} p.remote - git URL (required for sync(); init/commit still run without one).
 * @param {string} [p.branch='main']
 * @param {(args: string[], opts?: object) => Promise<{code:number,stdout:string,stderr:string}>} [p.spawn]
 * @returns {{ sync(): Promise<{ok: boolean, actions: string[], error?: string}>, busy(): boolean }}
 */
export function createGitSyncer({ hubDir, remote, branch = 'main', spawn = spawnGit } = {}) {
  const hub = String(hubDir || '')
  let queue = Promise.resolve({ ok: true, actions: [] })
  let pending = 0
  const run = (args, opts = {}) => spawn(args, { cwd: hub, ...opts })

  const syncOnce = async () => {
    const actions = []
    if (!hub) return { ok: false, actions, error: 'no hub dir' }
    const safeBranch = validateGitBranch(branch)
    if (!safeBranch) return { ok: false, actions, error: 'unsafe git branch' }
    const safeRemote = validateGitRemote(remote)
    if (safeRemote === null) return { ok: false, actions, error: 'unsafe git remote' }
    try { mkdirSync(hub, { recursive: true }) } catch { /* reported below */ }
    // 1. repo + branch
    if (!existsSync(path.join(hub, '.git'))) {
      let r = await run(['init', '-b', safeBranch])
      if (r.code !== 0) r = await run(['init']) // git < 2.28: default branch from config
      if (r.code !== 0) return { ok: false, actions, error: 'git init failed: ' + r.stderr.trim() }
      actions.push('init')
    }
    const marker = path.join(hub, '.git', 'dsh-remote-memory-pull')
    const interrupted = interruptedPull(marker)
    if (pendingRebaseDir(hub)) {
      if (!interrupted || (await run(['rebase', '--abort'])).code !== 0) {
        return { ok: false, actions, error: 'A Git operation is still in progress in the memory hub. Resolve it before syncing.' }
      }
      actions.push('rebase-recover')
    }
    if (interrupted) rmSync(marker, { force: true })
    else if (existsSync(marker)) return { ok: false, actions, error: 'Another memory pull is in progress.' }
    // 2. remote wiring
    if (safeRemote) {
      const cur = await run(['remote', 'get-url', 'origin'])
      if (cur.code !== 0) {
        const add = await run(['remote', 'add', '--', 'origin', safeRemote])
        if (add.code !== 0) return { ok: false, actions, error: 'git remote add failed: ' + add.stderr.trim() }
        actions.push('remote-add')
      } else if (String(cur.stdout).trim() !== safeRemote) {
        const update = await run(['remote', 'set-url', '--', 'origin', safeRemote])
        if (update.code !== 0) return { ok: false, actions, error: 'git remote set-url failed' }
        actions.push('remote-update')
      }
    }
    // 3. commit local entries (identity via -c: never mutates user gitconfig)
    const staged = await run(['add', '-A'])
    if (staged.code !== 0) return { ok: false, actions, error: 'git add failed: ' + staged.stderr.trim() }
    // Derived bookkeeping is regenerated locally and conflicts on every peer
    // (issue #576): keep the per-scope manifest.json and atomic-write temp
    // files out of the shared history. `rm --cached` also un-tracks copies an
    // older version committed; the working-tree files stay untouched.
    const excluded = await run(['rm', '--cached', '--ignore-unmatch', '-q', '--', ':(glob)**/manifest.json', ':(glob)**/*.tmp-*'])
    if (excluded.code !== 0) return { ok: false, actions, error: 'Could not exclude memory bookkeeping: ' + excluded.stderr.trim() }
    const commit = await run(['-c', 'user.name=dsh-remote', '-c', 'user.email=memory@dsh-remote.invalid', 'commit', '-m', 'memory ' + new Date().toISOString()])
    if (commit.code === 0) actions.push('commit')
    // "nothing added to commit but untracked files present" is the normal state
    // once only excluded bookkeeping (manifest.json / *.tmp-*) differs — the
    // sync itself succeeds, there is simply nothing of ours to commit.
    else if (!/nothing to commit|nothing added to commit|no changes added/i.test(commit.stdout + commit.stderr)) {
      return { ok: false, actions, error: 'git commit failed: ' + (commit.stderr || commit.stdout).trim() }
    }
    // 4. pull --rebase (union semantics), then push
    if (safeRemote) {
      let marked = false
      try {
        writeFileSync(marker, String(process.pid), { flag: 'wx', mode: 0o600 })
        marked = true
      } catch (error) {
        // Worktrees have a .git file, not a private directory for our marker.
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) return { ok: false, actions, error: 'Could not start memory pull: ' + error.message }
      }
      let pull
      try {
        pull = await run(['pull', '--rebase', '--autostash', '--', 'origin', safeBranch])
        const stopped = pendingRebaseDir(hub)
        if (pull.code !== 0 && (stopped || !pullTolerated.test(pull.stderr + pull.stdout))) {
          // A failed abort must leave the conflict for manual recovery. Never
          // quit and stage unresolved files on the next sync.
          const aborted = stopped && (await run(['rebase', '--abort'])).code === 0
          if (aborted) actions.push('rebase-abort')
          return { ok: false, actions, error: 'git pull failed' + (aborted ? ' (rebase aborted)' : '') + ': ' + (pull.stderr || pull.stdout).trim() }
        }
      } finally {
        if (marked) rmSync(marker, { force: true })
      }
      if (pull.code === 0) actions.push('pull')
      const push = await run(['push', '-u', '--', 'origin', safeBranch])
      if (push.code !== 0) return { ok: false, actions, error: 'git push failed: ' + (push.stderr || push.stdout).trim() }
      actions.push('push')
    }
    return { ok: true, actions }
  }

  return {
    busy: () => pending > 0,
    /** Queued sync — callers never run two git sequences at once. */
    sync() {
      pending += 1
      const next = queue.then(syncOnce, syncOnce).finally(() => { pending -= 1 })
      // Keep the chain alive even when a caller forgets to catch.
      queue = next.catch(() => ({ ok: false, actions: [], error: 'sync crashed' }))
      return next
    },
  }
}

// ── SFTP peer sync (union merge, manifest-driven) ───────────────────────────

/** mkdir -p over the promisified sftp surface (segments, EEXIST-tolerant).
 *  Uses the cross-platform helper: a naive '/'-split rewrote a Windows peer
 *  dir (`C:\Users\me\.dsh\memory`) as `/C:\Users\me\.dsh\memory`, so every
 *  mkdir failed (issue #576). */
export async function ensureRemoteDir(sftp, dir) {
  const target = String(dir || '')
  if (!target) return
  await mkdirRemoteDirs(sftp, target)
}

async function readRemoteManifest(sftp, dir) {
  try {
    const buf = await sftp.readFile(joinRemotePath(dir, MEMORY_MANIFEST))
    const parsed = JSON.parse(buf.toString('utf8'))
    if (parsed && parsed.files && typeof parsed.files === 'object') return parsed.files
  } catch { /* missing/foreign → empty */ }
  return {}
}

async function writeRemoteManifest(sftp, dir, files) {
  await sftp.writeFile(joinRemotePath(dir, MEMORY_MANIFEST), Buffer.from(JSON.stringify({ version: 1, files }, null, 2), 'utf8'))
}

const machineScope = (rel) => rel.startsWith('machines/')

/**
 * Push local hub entries to the remote peer directory (missing/different
 * files only). Returns per-scope counts.
 *
 * @param {object} p
 * @param {object} p.sftp - promisified sftp surface (pool.sftp()).
 * @param {object} p.store - from createMemoryStore().
 * @param {string} p.remoteDir - absolute remote dir (e.g. /root/.dsh/memory).
 * @param {boolean} [p.includeMachine=false]
 */
export async function peerPush({ sftp, store, remoteDir, includeMachine = false }) {
  const result = { scopes: [], pushed: 0, skippedMachine: [] }
  for (const rel of store.scopeDirs()) {
    if (machineScope(rel) && !includeMachine) { result.skippedMachine.push(rel); continue }
    const files = store.entryFiles(rel)
    if (!files.length) continue
    const remoteBase = joinRemoteRel(remoteDir, rel)
    await ensureRemoteDir(sftp, remoteBase)
    const remoteFiles = await readRemoteManifest(sftp, remoteBase)
    let pushed = 0
    // Union merge: preserve remote-only entries already in the remote manifest
    // so pushing local files never wipes the peer's own entries (issue #493).
    const nextFiles = {}
    for (const [k, v] of Object.entries(remoteFiles)) {
      if (isEntryFile(k)) nextFiles[k] = v
    }
    for (const { name, bytes } of files) {
      const h = contentHash(bytes)
      nextFiles[name] = { h, s: bytes.length }
      // The remote may hold entries the manifest does not know (first sync,
      // interrupted write): hash-compare via a direct stat only when cheap.
      if (remoteFiles[name] && remoteFiles[name].h === h) continue
      await sftp.writeFile(joinRemotePath(remoteBase, name), bytes)
      pushed++
    }
    await writeRemoteManifest(sftp, remoteBase, nextFiles)
    result.scopes.push({ scope: rel, pushed })
    result.pushed += pushed
  }
  return result
}

/**
 * Pull remote peer entries into the local hub (union: missing/different files
 * are adopted; a same-name collision keeps BOTH copies).
 */
export async function peerPull({ sftp, store, remoteDir, includeMachine = false }) {
  const result = { scopes: [], pulled: 0, collisions: 0, skippedMachine: [] }
  const visit = async (rel) => {
    const remoteBase = joinRemoteRel(remoteDir, rel)
    const remoteFiles = await readRemoteManifest(sftp, remoteBase)
    // Entries beyond the manifest (peer wrote without updating it) are still
    // discovered by listing the directory.
    let names = Object.keys(remoteFiles)
    try {
      const listing = await sftp.readdir(remoteBase)
      for (const item of listing) if (/\.md$/i.test(String(item.filename || ''))) names.push(String(item.filename))
    } catch { /* unreadable → manifest only */ }
    names = [...new Set(names)].filter(isEntryFile)
    const cleanManifest = {}
    // Only record entries actually accepted by this hub.
    let pulled = 0
    let collisions = 0
    for (const name of names) {
      const rp = joinRemotePath(remoteBase, name)
      let bytes
      try {
        bytes = typeof sftp.readPartial === 'function'
          ? await sftp.readPartial(rp, 0, MEMORY_ENTRY_MAX_BYTES + 1)
          : await sftp.readFile(rp)
      } catch { continue }
      if (!bytes || bytes.length === 0 || bytes.length > MEMORY_ENTRY_MAX_BYTES) continue
      const text = bytes.toString('utf8')
      if (!/^---\r?\n/.test(text)) continue
      // Red line on the way IN as well: a peer (or an attacker who reached the
      // peer dir) must not be able to plant credentials into the hub.
      if (scanSecrets(text).length) continue
      const adopted = store.adoptPeerFile(rel, name, bytes)
      if (!adopted.stored) continue
      const h = contentHash(bytes)
      cleanManifest[name] = { h, s: bytes.length }
      if (adopted.collision) collisions++
      pulled++
    }
    result.scopes.push({ scope: rel, pulled, collisions })
    result.pulled += pulled
    result.collisions += collisions
    // Persist the refreshed manifest locally (cheap bookkeeping, best-effort).
    try {
      const localManifestDir = path.join(store.hubDir, rel)
      mkdirSync(localManifestDir, { recursive: true })
      const file = path.join(localManifestDir, MEMORY_MANIFEST)
      writeFileSync(file, JSON.stringify({ version: 1, files: cleanManifest }, null, 2))
      try { chmodSync(file, 0o600) } catch { /* cosmetic */ }
    } catch { /* manifest write is advisory */ }
  }
  const isSafePeerSegment = (raw) => {
    const name = String(raw || '')
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return false
    return sanitizeSegment(name) === name
  }
  await visit('global')
  try {
    for (const item of await sftp.readdir(joinRemotePath(remoteDir, 'projects'))) {
      if (item.attrs && typeof item.attrs.isDirectory === 'function' && !item.attrs.isDirectory()) continue
      const seg = String(item.filename || '')
      if (!isSafePeerSegment(seg)) continue
      await visit('projects/' + seg)
    }
  } catch { /* no projects dir on the peer */ }
  if (includeMachine) {
    try {
      for (const item of await sftp.readdir(joinRemotePath(remoteDir, 'machines'))) {
        if (item.attrs && typeof item.attrs.isDirectory === 'function' && !item.attrs.isDirectory()) continue
        const seg = String(item.filename || '')
        if (!isSafePeerSegment(seg)) continue
        await visit('machines/' + seg)
      }
    } catch { /* none */ }
  } else {
    result.skippedMachine.push('machines/*')
  }
  return result
}

/** Render `.dsh/MEMORY.md` — the portable export of one project's memories. */
export function renderMemoryExport(entries, { project } = {}) {
  const lines = [
    `# Project memory — ${project || ''}`,
    '',
    `> Exported from the dsh-remote memory hub (${entries.length} entries, newest first).`,
    '> Generated by `rw_memory_export`; edits here are NOT synced back — the hub is the source of truth.',
    ''
  ]
  const sorted = [...entries].sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')))
  for (const e of sorted) {
    lines.push(`## ${e.created || ''} — ${String(e.content || '').split('\n')[0].slice(0, 80)}`)
    if ((e.tags || []).length) lines.push(`tags: ${e.tags.join(', ')}  `)
    lines.push('')
    lines.push(String(e.content || '').trim())
    lines.push('')
  }
  return lines.join('\n')
}
