// dsh-remote — three-way conflict-aware mirror sync (remote ⇄ local mirror).
//
// Why three-way: plain rsync-style pull/push silently clobbers whichever side
// changed while the other side was edited. We keep a per-mirror snapshot of the
// last-synced remote state (`.dsh-remote-sync-state.json`: relPath →
// {mtime,size}) and compare remote (R), local (L) and last-synced (S):
//
//   R==S && L==S          → unchanged, skip
//   R!=S && L==S          → remote changed → pull it (or push when pushing)
//   R==S && L!=S          → local changed, remote untouched
//                            • pull (rw_sync): would clobber local edit → conflict
//                            • push (rw_push): normal upload
//   R!=S && L!=S && R==L  → both changed to the same bytes → skip
//   R!=S && L!=S && R!=L  → BOTH changed differently → conflict (never clobber)
//
// `force: true` downgrades every conflict to a plain overwrite (rsync behavior).
// `dryRun: true` computes the full plan without writing anything.
// After a successful pull the local mtime is aligned to the remote mtime, and
// after a successful push the local mtime is aligned to the remote mtime the
// server assigned — so the invariant L==R==S holds and the next run is cheap.
import { randomBytes } from 'node:crypto'
import { readdirSync, statSync, lstatSync, existsSync, mkdirSync, readFileSync, writeFileSync, utimesSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { assertDownloadHasNoSymlinks, mirrorDownloadTarget } from './mirror-paths.js'
import { joinRemotePath, joinRemoteRel, mkdirRemoteDirs, relPathUnder, remoteDirname } from './paths.js'

function transferFiles(items, maxFiles, stats, transfer, isCancelled = () => false) {
  const workerCount = Math.min(4, items.length)
  let next = 0
  let inFlight = 0
  const worker = async () => {
    // Reserve a slot before processing the candidate. If it doesn't transfer,
    // this worker can reuse the slot for the next candidate. A cancelled run
    // (#258) stops reserving new work; already in-flight items finish.
    while (next < items.length && stats.files + inFlight < maxFiles && !isCancelled()) {
      const item = items[next++]
      inFlight++
      try {
        if (await transfer(item)) stats.files++
      } catch {
        // Per-item errors are the transfer's concern.
      } finally {
        inFlight--
      }
    }
  }
  const workers = []
  for (let w = 0; w < workerCount; w++) workers.push(worker())
  return Promise.all(workers)
}

const keyOf = (size, mtime) => `${size}:${Math.floor(mtime || 0)}`
const localKey = (st) => (st ? keyOf(st.size, st.mtimeMs / 1000) : null)
const remoteKey = (st) => (st ? keyOf(st.size, st.mtime) : null)
const isChannelError = (err) => /sftp (?:channel closed|operation timed out)/i.test(String((err && err.message) || err))

/** The mirror's own bookkeeping files never take part in a sync. Matched
 *  case-insensitively: on Windows/macOS a differently-cased copy IS the same
 *  file, and syncing it would overwrite the local mirror's binding marker
 *  (issue #576). */
function isMirrorMetaName(name) {
  const n = String(name || '').toLowerCase()
  return n === '.dsh-remote-meta.json'
    || n === '.dsh-remote-sync-state.json'
    || n.startsWith('.dsh-remote-sync-state.json.tmp')
}

/** Only a COMPLETE scan may prune snapshot entries: a truncated / cancelled /
 *  aborted run (or one entry that failed) cannot tell "deleted remotely" from
 *  "not visited yet", and pruning then would throw away three-way protection
 *  (issue #576). */
const isCompleteScan = (stats) => !stats.cancelled && !stats.truncated && !stats.abortedError && stats.failed === 0

/** Drop snapshot entries the scan no longer saw, counting them under `field`
 *  (`staleRemote` / `staleLocal`). Leftover entries made both stale counters
 *  read 0 forever and later produced phantom conflicts when a path was
 *  recreated (issue #576). */
function pruneStaleEntries(nextState, state, seen, complete, field, stats, isIgnored) {
  if (!complete) return
  for (const rel of Object.keys(state)) {
    // A filtered path is unobserved. Keep its baseline if the ignore rule is later removed.
    if (seen.has(rel) || isIgnored(rel, false)) continue
    delete nextState[rel]
    stats[field]++
  }
}

function downloadFileStat(root, file) {
  assertDownloadHasNoSymlinks(root, file)
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (info && !info.isFile()) throw new Error('The sync destination must be a regular file')
  return info
}

/** Recursively pull remote → local mirror (three-way, ignore-aware). */
export async function syncTree(sftp, remoteDir, localDir, opts = {}) {
  const {
    maxDepth = opts.depth ?? 8,
    maxFiles = 2000,
    maxFileBytes = 0,
    isIgnored = () => false,
    dryRun = false,
    force = false,
    state = {},
    getSftp = null,
    maxReconnects = 2,
    isCancelled = () => false,
  } = opts
  const stats = {
    files: 0,
    dirs: 0,
    skippedUnchanged: 0,
    skippedLarge: 0,
    failed: 0,
    abortedError: '',
    conflicts: [],
    staleRemote: 0,
    touched: [],
    truncated: false,
    cancelled: false,
  }
  const nextState = { ...state }
  const seen = new Set() // rel paths this walk actually found on the remote
  let curSftp = sftp
  let channelDead = false
  let reconnects = 0
  let reconnecting = null

  const reconnectSftp = async (failedSurface) => {
    if (typeof getSftp !== 'function' || reconnects >= maxReconnects) return null
    if (curSftp && curSftp !== failedSurface) return curSftp
    if (!reconnecting) {
      reconnecting = (async () => {
        reconnects++
        const next = await getSftp()
        if (next) curSftp = next
        return next
      })().finally(() => { reconnecting = null })
    }
    return reconnecting
  }

  const callSftp = async (fn) => {
    if (channelDead) throw new Error(stats.abortedError || 'sftp channel closed')
    const surface = curSftp
    try {
      return await fn(surface)
    } catch (err) {
      if (!isCancelled() && isChannelError(err)) {
        try {
          const next = await reconnectSftp(surface)
          if (next && !isCancelled()) return await fn(next)
        } catch (retryErr) {
          if (isChannelError(retryErr)) err = retryErr
          else throw retryErr
        }
        if (!isCancelled()) {
          channelDead = true
          if (!stats.abortedError) stats.abortedError = String((err && err.message) || err)
        }
      }
      throw err
    }
  }

  const remotePath = /^(?:[a-z]:[\\/]|\\\\)/i.test(remoteDir) ? path.win32 : path.posix
  const localRoot = path.resolve(localDir)
  const downloadEntry = (parent, name, isDir) => {
    try {
      if (!name || remotePath.basename(name) !== name || name.includes('\0')) throw new Error('Invalid remote entry name')
      const rp = remotePath.join(parent, name)
      const rel = relPathUnder(remoteDir, rp) || name
      if (isMirrorMetaName(name)) return null
      if (isIgnored(rel, isDir)) return null
      if (!isDir) seen.add(rel)
      const lp = mirrorDownloadTarget(localRoot, remoteDir, rp)
      assertDownloadHasNoSymlinks(localRoot, lp)
      return { rp, lp, rel }
    } catch {
      stats.failed++
      return null
    }
  }

  const walk = async (rDir, lDir, depth) => {
    if (channelDead || isCancelled()) return
    let entries
    try {
      entries = (await callSftp((s) => s.readdir(rDir))) || []
      assertDownloadHasNoSymlinks(localRoot, lDir)
      const existing = lstatSync(lDir, { throwIfNoEntry: false })
      if (existing && !existing.isDirectory()) throw new Error('The sync destination must be a directory')
      if (!dryRun && !existing) mkdirSync(lDir, { recursive: true })
    } catch {
      stats.failed++
      return
    }
    if (isCancelled()) return
    if (!dryRun && !existsSync(lDir)) mkdirSync(lDir, { recursive: true })

    // Sync files in the current directory BEFORE recursing into subdirectories,
    // so shallow/root-level files are never starved when a deep subtree hits
    // maxFiles or an SFTP timeout.
    const files = entries.filter(
      (e) => !(e.attrs && e.attrs.isDirectory && e.attrs.isDirectory()) &&
        !(e.attrs && e.attrs.isSymbolicLink && e.attrs.isSymbolicLink()) &&
        !(typeof e.attrs?.isFile === 'function' && !e.attrs.isFile()) &&
        String(e.filename) !== '.' && String(e.filename) !== '..',
    )
    await transferFiles(files, maxFiles, stats, async (e) => {
      if (channelDead) return
      if (stats.files >= maxFiles) { stats.truncated = true; return }
      // #258: a cancelled run must not preflight a NOT-yet-started entry.
      if (isCancelled()) return
      const target = downloadEntry(rDir, String(e.filename ?? ''), false)
      if (!target) return
      const { rp, lp, rel } = target
      let r, lk
      try {
        r = await callSftp((s) => (typeof s.lstat === 'function' ? s.lstat(rp) : s.stat(rp)))
        lk = localKey(downloadFileStat(localRoot, lp))
      } catch {
        stats.failed++
        return
      }
      if (isCancelled()) return
      if ((r.isSymbolicLink && r.isSymbolicLink()) || (typeof r.isFile === 'function' && !r.isFile())) {
        return
      }
      if (maxFileBytes > 0 && r.size > maxFileBytes) { stats.skippedLarge++; return }
      const rk = remoteKey(r)
      const sk = state[rel] ? keyOf(state[rel].size, state[rel].mtime) : null
      if (sk && rk === sk && lk && lk === sk) { stats.skippedUnchanged++; return }
      if (!force && sk && rk !== sk && lk && lk !== sk && rk !== lk) {
        stats.conflicts.push({ path: rp, reason: 'both-modified（远端与本地都改过，跳过不覆盖）' })
        return
      }
      if (!force && sk && rk === sk && lk && lk !== sk) {
        // Pull would clobber a local edit; the remote never changed.
        stats.conflicts.push({ path: rp, reason: 'local-modified（本地改过而远端未变；如需覆盖请用 force / rw_push）' })
        return
      }
      if (dryRun) {
        stats.touched.push(rp)
        nextState[rel] = { size: r.size, mtime: r.mtime }
        return true
      }
      try {
        const buf = await callSftp((s) => (
          maxFileBytes > 0 && typeof s.readPartial === 'function'
            ? s.readPartial(rp, 0, (Number.isSafeInteger(r.size) && r.size >= 0 ? r.size : maxFileBytes) + 1)
            : s.readFile(rp)
        ))
        if (maxFileBytes > 0 && buf.length > maxFileBytes) { stats.skippedLarge++; return }
        if (maxFileBytes > 0 && Number.isSafeInteger(r.size) && r.size >= 0 && buf.length !== r.size) {
          throw new Error('file size changed during sync')
        }
        downloadFileStat(localRoot, lp)
        writeFileSync(lp, buf)
        try { utimesSync(lp, new Date(r.mtime * 1000), new Date(r.mtime * 1000)) } catch {}
        stats.touched.push(rp)
        nextState[rel] = { size: r.size, mtime: r.mtime }
        return true
      } catch {
        stats.failed++
      }
    })
    if (channelDead || isCancelled()) return
    if (stats.files >= maxFiles) { stats.truncated = true; return }

    // Subdirectories next (sequential, depth-bounded). Local directories are
    // only created after their remote readdir succeeds, never when SFTP is dead.
    for (const e of entries) {
      if (channelDead || isCancelled()) break
      const name = String(e.filename)
      if (name === '.' || name === '..') continue
      const isDir = !!(e.attrs && e.attrs.isDirectory && e.attrs.isDirectory())
      if (!isDir || e.attrs.isSymbolicLink?.()) continue
      if (depth <= 0 || stats.files >= maxFiles) {
        stats.truncated = true
        continue
      }
      const target = downloadEntry(rDir, name, true)
      if (!target) continue
      await walk(target.rp, target.lp, depth - 1)
      if (!channelDead && !isCancelled()) stats.dirs++
      if (stats.files >= maxFiles) { stats.truncated = true; break }
    }
  }

  await walk(remoteDir, localRoot, maxDepth)
  stats.cancelled = isCancelled()
  if (stats.files >= maxFiles) stats.truncated = true
  // Remote entries in the snapshot that no longer exist remotely: report them
  // and drop them, so a file recreated under the same name is not compared to
  // an ancient size/mtime pair.
  pruneStaleEntries(nextState, state, seen, !channelDead && isCompleteScan(stats), 'staleRemote', stats, isIgnored)
  return { stats, nextState }
}

/** Recursively push local mirror → remote (three-way, ignore-aware). */
export async function pushTree(sftp, localDir, remoteDir, opts = {}) {
  const {
    maxFiles = 2000,
    maxFileBytes = 0,
    isIgnored = () => false,
    dryRun = false,
    force = false,
    state = {},
    isCancelled = () => false,
  } = opts
  const stats = { files: 0, dirs: 0, skippedUnchanged: 0, skippedLarge: 0, failed: 0, conflicts: [], staleLocal: 0, pushed: [], truncated: false, cancelled: false }
  const nextState = { ...state }
  const seen = new Set() // rel paths this walk actually found in the local mirror

  const walk = async (lDir, rDir) => {
    if (isCancelled()) return
    const entries = readdirSync(lDir, { withFileTypes: true }).filter((e) => !isMirrorMetaName(e.name))
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (stats.files >= maxFiles) break
      const rp = joinRemotePath(rDir, e.name)
      const rel = relPathUnder(remoteDir, rp) || e.name
      if (isIgnored(rel, true)) continue
      if (!dryRun) {
        try { await sftp.mkdir(rp) } catch { /* already exists */ }
      }
      stats.dirs++
      await walk(path.join(lDir, e.name), rp)
      if (isCancelled()) return
      if (stats.files >= maxFiles) break
    }
    if (stats.files >= maxFiles) { stats.truncated = true; return }

    const files = entries.filter((e) => !e.isDirectory() && !e.isSymbolicLink())
    await transferFiles(files, maxFiles, stats, async (e) => {
      if (stats.files >= maxFiles) { stats.truncated = true; return }
      // #258: a cancelled run must not even preflight a NOT-yet-started entry
      // (the cancel test asserts no new sftp.stat after cancellation).
      if (isCancelled()) return
      const lp = path.join(lDir, e.name)
      const rp = joinRemotePath(rDir, e.name)
      const rel = relPathUnder(remoteDir, rp) || e.name
      if (isIgnored(rel, false)) return
      seen.add(rel)
      let l
      try { l = lstatSync(lp) } catch {
        stats.failed++
        return
      }
      if (l.isSymbolicLink() || !l.isFile()) return
      if (maxFileBytes > 0 && l.size > maxFileBytes) { stats.skippedLarge++; return }
      const lk = localKey(l)
      let r = null
      try { r = await sftp.stat(rp) } catch { /* absent → upload */ }
      if (isCancelled()) return
      const rk = remoteKey(r)
      const sk = state[rel] ? keyOf(state[rel].size, state[rel].mtime) : null
      if (r && sk && lk === sk && rk === sk) { stats.skippedUnchanged++; return }
      if (r && !force && sk && rk !== sk && lk !== sk && rk !== lk) {
        stats.conflicts.push({ path: rp, reason: 'both-modified（远端与本地都改过，跳过不覆盖）' })
        return
      }
      if (r && !force && sk && rk !== sk && lk === sk) {
        stats.conflicts.push({ path: rp, reason: 'remote-modified（远端改过而本地未变；如需覆盖请用 force / 先 rw_sync）' })
        return
      }
      if (r && !force && sk && rk === sk && lk && lk !== sk) {
        // Normal case: local edited since sync, remote untouched → push.
      }
      if (dryRun) {
        stats.pushed.push(rp)
        return true
      }
      try {
        const buf = readFileSync(lp)
        await sftp.writeFile(rp, buf)
        // Finalize a started upload even if cancelled. The server mtime keeps
        // the local file and its snapshot aligned with the completed upload.
        let r2 = null
        try { r2 = await sftp.stat(rp) } catch {}
        const rmt = r2 ? r2.mtime : Math.floor(Date.now() / 1000)
        try { utimesSync(lp, new Date(rmt * 1000), new Date(rmt * 1000)) } catch {}
        stats.pushed.push(rp)
        nextState[rel] = { size: l.size, mtime: rmt }
        return true
      } catch {
        stats.failed++
      }
    })
  }

  await walk(localDir, remoteDir)
  stats.cancelled = isCancelled()
  if (stats.files >= maxFiles) stats.truncated = true
  // Local entries in the snapshot that no longer exist in the mirror: report
  // them and drop them (same rationale as syncTree).
  pruneStaleEntries(nextState, state, seen, isCompleteScan(stats), 'staleLocal', stats, isIgnored)
  return { stats, nextState }
}

/**
 * Read the sync-state snapshot from a mirror dir, distinguishing a legitimate
 * first-sync absence ('missing') from a corrupt or unreadable snapshot
 * ('corrupt' / 'read-error') so callers can fail closed instead of silently
 * disabling three-way conflict protection (issue #477).
 *
 * @returns {{state: Record<string, {size: number, mtime: number}>, status: 'ok'|'missing'|'corrupt'|'read-error', error: string}}
 */
export function readSyncState(localDir) {
  const target = path.resolve(localDir, '.dsh-remote-sync-state.json')
  let info
  try {
    info = downloadFileStat(localDir, target)
  } catch (err) {
    return { state: {}, status: 'read-error', error: String((err && err.message) || err) }
  }
  if (!info) return { state: {}, status: 'missing', error: '' }
  let raw
  try {
    raw = readFileSync(target, 'utf8')
  } catch (err) {
    return { state: {}, status: 'read-error', error: String((err && err.message) || err) }
  }
  try {
    const j = JSON.parse(raw)
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      for (const entry of Object.values(j)) {
        if (!Number.isSafeInteger(entry?.size) || entry.size < 0 || !Number.isFinite(entry.mtime)) {
          return { state: {}, status: 'corrupt', error: 'invalid sync state file size or mtime' }
        }
      }
      return { state: j, status: 'ok', error: '' }
    }
    return { state: {}, status: 'corrupt', error: 'sync state JSON must be an object' }
  } catch (err) {
    return { state: {}, status: 'corrupt', error: String((err && err.message) || err) }
  }
}

/** Load the sync-state snapshot from a mirror dir (or {}). */
export function loadSyncState(localDir) {
  return readSyncState(localDir).state
}

/**
 * Persist the snapshot atomically (sibling tmp + rename) and report any failure
 * instead of silently swallowing it (issue #477).
 *
 * @returns {{ok: boolean, error?: string}}
 */
export function saveSyncState(localDir, state) {
  const target = path.resolve(localDir, '.dsh-remote-sync-state.json')
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    downloadFileStat(localDir, target)
    downloadFileStat(localDir, tmp)
    mkdirSync(localDir, { recursive: true })
    writeFileSync(tmp, JSON.stringify(state, null, 1), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, target)
    return { ok: true }
  } catch (err) {
    try { rmSync(tmp, { force: true }) } catch { /* already gone */ }
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/** Push ONE local mirror file back to the remote (used by auto-push).
 * Same three-way guard as pushTree: never clobbers a remote change. Returns
 * { status: 'pushed'|'unchanged'|'conflict'|'skipped'|'missing' } and the
 * updated state delta ({rel: {size, mtime}} when pushed). */
export async function pushOneFile(sftp, localDir, remoteDir, rel, opts = {}) {
  const { maxFileBytes = 0, isIgnored = () => false, force = false, state = {} } = opts
  const root = path.resolve(localDir)
  const lp = path.resolve(root, String(rel || '').replace(/\\/g, '/'))
  const relBack = path.relative(root, lp)
  if (!relBack || relBack === '..' || relBack.startsWith('..' + path.sep) || path.isAbsolute(relBack)) {
    return { status: 'skipped' }
  }
  // The snapshot is keyed by the canonical POSIX relative path pushTree/syncTree
  // store, so index and return it under that same key. Using the RAW argument
  // (a Windows `sub\a.txt`, or `./sub/a.txt` from the watcher) missed the
  // three-way guard and wrote a duplicate key, silently overwriting a remote
  // change (issue #576).
  const normalizedRel = relBack.split(path.sep).join('/')
  if (isMirrorMetaName(path.posix.basename(normalizedRel))) return { status: 'skipped' }
  if (isIgnored(normalizedRel, false)) return { status: 'skipped' }
  try { assertDownloadHasNoSymlinks(root, lp) } catch { return { status: 'skipped' } }
  const rp = joinRemoteRel(remoteDir, normalizedRel)
  let l
  try { l = lstatSync(lp) } catch { return { status: 'missing' } }
  if (l.isSymbolicLink() || !l.isFile()) return { status: 'skipped' }
  if (maxFileBytes > 0 && l.size > maxFileBytes) return { status: 'skipped' }
  const lk = localKey(l)
  let r = null
  try { r = await sftp.stat(rp) } catch { /* absent → upload */ }
  const rk = remoteKey(r)
  const sk = state[normalizedRel] ? keyOf(state[normalizedRel].size, state[normalizedRel].mtime) : null
  if (r && sk && lk === sk && rk === sk) return { status: 'unchanged' }
  if (r && !force && sk && rk !== sk && lk !== sk && rk !== lk) {
    return { status: 'conflict', reason: 'both-modified' }
  }
  if (r && !force && sk && rk !== sk && lk === sk) {
    return { status: 'conflict', reason: 'remote-modified' }
  }
  // A file created inside a brand-new local subdirectory is exactly what
  // auto-push sees first, and sftp writeFile does not create missing remote
  // parents (issue #576).
  if (!r) {
    try { await mkdirRemoteDirs(sftp, remoteDirname(rp)) } catch { /* the write below reports it */ }
  }
  try {
    await sftp.writeFile(rp, readFileSync(lp))
    let r2 = null
    try { r2 = await sftp.stat(rp) } catch {}
    const rmt = r2 ? r2.mtime : Math.floor(Date.now() / 1000)
    try { utimesSync(lp, new Date(rmt * 1000), new Date(rmt * 1000)) } catch {}
    return { status: 'pushed', state: { [normalizedRel]: { size: l.size, mtime: rmt } } }
  } catch (e) {
    return { status: 'skipped', error: String((e && e.message) || e) }
  }
}
