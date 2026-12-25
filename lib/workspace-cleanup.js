// Local-mirror workspace cleanup — the filesystem half of the TUI's
// "彻底删除工作区 / 只删除对话" actions.
//
// Two rules drive everything here:
//   1. NEVER delete outside `$DSH_HOME/remote-workspaces/<host>-<user>-<port>/<name>`.
//      The mirror root is the only tree this module accepts, the target must be
//      exactly two levels below it, and its `.dsh-remote-meta.json` must parse —
//      a symlinked or half-typed path is refused instead of guessed at.
//   2. Session logs live at `$DSH_HOME/sessions/<project-key(cwd)>/<encoded id>`
//      (the layout of `@deepseek-ai/dsh-session-persistence-jsonl`). The key and
//      segment encoders below mirror that package's `projectKey()` /
//      `encodeSegment()`. A project key is a lossy index. The stored cwd
//      must resolve to the physical mirror or a directory within it.
//
// Deletion is intentionally synchronous: the caller runs it from a maintenance
// action (not a hot path), and it must finish before the UI reports success.

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { readStoredSessionCwd } from './binding.js'

/** Name of the per-mirror binding file (`ensureMirror()` writes it). */
export const MIRROR_META_FILE = '.dsh-remote-meta.json'

/** Encode an arbitrary string as one path segment (mirror of DSH's encoder).
 *
 * Safe code units stay literal; everything else (including `~`) becomes
 * `~XXXX` (UTF-16 code unit, uppercase hex, at least four digits). `.`/`..`
 * are special-cased so a segment can never traverse.
 *
 * @param {string} raw - non-empty string (session id).
 * @returns {string} a single filesystem-safe segment.
 */
export function encodeSegment(raw) {
  const value = String(raw === undefined || raw === null ? '' : raw)
  if (value.length === 0) throw new Error('cannot encode an empty path segment')
  if (value === '.') return '~002E'
  if (value === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Decode one `encodeSegment()` result back to the original string.
 *
 * @param {string} segment - encoded path segment.
 * @returns {string} the decoded value (unknown escapes are left verbatim).
 */
export function decodeSegment(segment) {
  const value = String(segment === undefined || segment === null ? '' : segment)
  let out = ''
  for (let i = 0; i < value.length;) {
    if (value[i] === '~' && /^[0-9A-Fa-f]{4}$/.test(value.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(value.slice(i + 1, i + 5), 16))
      i += 5
      continue
    }
    out += value[i]
    i += 1
  }
  return out
}

/** The project directory key DSH gives a session cwd (mirror of its encoder).
 *
 * Separators (`/`, `\`, `:`) collapse into one `-`; unsafe units escape as
 * `~XXXX`; the whole key is wrapped in `--` and capped at 251 characters.
 *
 * @param {string} cwd - absolute project directory.
 * @returns {string} the directory name under the sessions root.
 */
export function projectKey(cwd) {
  const value = String(cwd === undefined || cwd === null ? '' : cwd)
  if (value.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/** True when `target` is a strict descendant of `root` (separator-aware). */
export function isUnder(root, target) {
  if (!root || !target) return false
  const rel = path.relative(path.resolve(String(root)), path.resolve(String(target)))
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function realDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return ''
  try {
    const real = realpathSync(dir)
    return statSync(real, { throwIfNoEntry: false })?.isDirectory() ? real : ''
  } catch {
    return ''
  }
}

/**
 * Physical path of `dir`, resolved through the deepest EXISTING ancestor when
 * the path itself no longer exists.
 *
 * A session's recorded cwd is often a mirror SUBDIRECTORY, and the remote side
 * (or a local cleanup) can delete it while the session history survives.
 * realpathSync then throws ENOENT, so every ownership check — listSessionDirs,
 * deleteSessionsFor, and the WORKSPACE_BUSY live-session guard — silently
 * forgot that session (issue #578). The deepest existing ancestor is
 * realpath'ed (links are still resolved) and the missing tail is re-appended
 * lexically, which is the same physical path the deleted entry had. Returns
 * '' when no ancestor exists or the deepest existing one is not a directory.
 */
function realPathOrAncestor(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return ''
  let current = path.resolve(dir)
  const tail = []
  while (true) {
    try {
      const real = realpathSync(current)
      if (!statSync(real, { throwIfNoEntry: false })?.isDirectory()) return ''
      return tail.length ? path.join(real, ...tail.reverse()) : real
    } catch (err) {
      // Only climb past genuinely absent path segments; refuse dangling
      // symlinks (lstatSync succeeds) and permission/IO errors.
      if (!err || err.code !== 'ENOENT') return ''
      if (lstatSync(current, { throwIfNoEntry: false })) return ''
      const parent = path.dirname(current)
      if (!parent || parent === current) return ''
      tail.push(path.basename(current))
      current = parent
    }
  }
}

function containsCwd(mirror, cwd) {
  return Boolean(cwd) && (path.relative(mirror, cwd) === '' || isUnder(mirror, cwd))
}

/** Whether a cwd is the physical mirror itself or a directory within it. */
export function isWorkspaceSessionCwd(mirror, cwd) {
  const realMirror = realDirectory(mirror)
  return Boolean(realMirror) && containsCwd(realMirror, realPathOrAncestor(cwd))
}

/** Parse a mirror's `.dsh-remote-meta.json`; undefined when absent/unusable.
 *
 * @param {string} localMirror - candidate mirror directory.
 * @returns {{host: string, port: number, username: string, remotePath: string, alias: string}|undefined}
 */
export function readMirrorMeta(localMirror) {
  const file = path.join(String(localMirror || ''), MIRROR_META_FILE)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return undefined
    if (!parsed.host) return undefined
    return {
      host: String(parsed.host),
      port: Number(parsed.port) || 22,
      username: String(parsed.username || ''),
      remotePath: String(parsed.remotePath || ''),
      alias: String(parsed.alias || ''),
    }
  } catch {
    return undefined
  }
}

/** Validate that `localMirror` is a real mirror exactly two levels under the root.
 *
 * @param {object} input
 * @param {string} input.mirrorRoot - `$DSH_HOME/remote-workspaces`.
 * @param {string} input.localMirror - candidate directory.
 * @returns {{real: string, meta: object}} resolved path + parsed meta.
 * @throws {Error} `code: 'VALIDATION'` when the path is not a usable mirror.
 */
export function validateMirror({ mirrorRoot, localMirror } = {}) {
  const invalid = (message) => {
    const error = new Error(message)
    error.code = 'VALIDATION'
    return error
  }
  if (!mirrorRoot || !existsSync(mirrorRoot)) throw invalid('远程工作区根目录不存在')
  if (!localMirror || !path.isAbsolute(String(localMirror))) throw invalid('必须是绝对路径')
  let realRoot
  let real
  try {
    realRoot = realpathSync(String(mirrorRoot))
  } catch {
    throw invalid('远程工作区根目录不可读')
  }
  try {
    real = realpathSync(String(localMirror))
  } catch {
    throw invalid('目录不存在或已删除')
  }
  if (!isUnder(realRoot, real)) throw invalid('不是远程工作区镜像（不在 remote-workspaces 下）')
  const parts = path.relative(realRoot, real).split(path.sep).filter(Boolean)
  if (parts.length !== 2) throw invalid('不是远程工作区镜像（层级不符）')
  const meta = readMirrorMeta(real)
  if (!meta) throw invalid('缺少 .dsh-remote-meta.json，拒绝删除')
  return { real, meta }
}

/** Every mirror found under the registry root (read-only scan, no SSH). */
export function listMirrorEntries(mirrorRoot) {
  const entries = []
  if (!mirrorRoot || !existsSync(mirrorRoot)) return entries
  let hostDirs = []
  try {
    hostDirs = readdirSync(mirrorRoot, { withFileTypes: true })
  } catch {
    return entries
  }
  for (const hostDir of hostDirs) {
    if (!hostDir.isDirectory()) continue
    const hostPath = path.join(mirrorRoot, hostDir.name)
    let children = []
    try {
      children = readdirSync(hostPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of children) {
      if (!child.isDirectory()) continue
      const localMirror = path.join(hostPath, child.name)
      const meta = readMirrorMeta(localMirror)
      if (!meta) continue
      entries.push({ localMirror, mirrorName: child.name, hostDir: hostDir.name, ...meta })
    }
  }
  return entries
}

/** Sum a tree's bytes, capped so a huge mirror cannot stall the UI. */
export function dirSizeBytes(dir, limit = 5000) {
  let bytes = 0
  let files = 0
  let truncated = false
  const walk = (current, depth) => {
    if (truncated || depth > 24) return
    let list
    try {
      list = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of list) {
      if (entry.name === '.git') continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
        if (truncated) return
        continue
      }
      files += 1
      if (files > limit) {
        truncated = true
        return
      }
      try {
        bytes += statSync(full).size
      } catch { /* unreadable file: skip */ }
    }
  }
  walk(String(dir || ''), 0)
  return { bytes, truncated }
}

/** The project directory DSH groups one cwd's sessions under. */
export function sessionsDirFor(sessionsRoot, cwd) {
  return path.join(String(sessionsRoot), projectKey(String(cwd)))
}

function directoriesUnder(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function storedSessionRealCwd(dir, id) {
  if (realDirectory(dir) !== dir) return ''
  // The recorded cwd can be a subdirectory deleted since the session started.
  return realPathOrAncestor(readStoredSessionCwd(dir, id))
}

/**
 * One session's header facts, cached for the life of the process.
 *
 * The session log's FIRST line is written once, when the session is created
 * (a resumed session gets its own directory, UUID-named and never reused), so
 * `{ id, cwd }` cannot change for a given directory. Caching it turns the
 * repeated index builds (the workspaces page polls; deleteWorkspace runs the
 * same scan) from "open + decompress + parse every session log" into
 * readdir + stat, which is what the scan was actually paying for on Windows
 * (~1.3 ms per session for 460 sessions, measured).
 *
 * `modifiedAt` is deliberately NOT cached: a directory's mtime changes when
 * its log rotates, and the UI shows it as last activity.
 */
const sessionHeaderCache = new Map()
const SESSION_HEADER_CACHE_MAX = 20000

/**
 * @param {string} dir - a session directory the caller already knows is REAL
 *   (built from a readdir dirent under a realpath'd root), so the symlink
 *   check `storedSessionRealCwd` repeats is not needed on this path.
 * @returns {{ id: string, cwd: string }} the header facts for one session dir.
 */
function cachedSessionHeader(dir, name) {
  let header = sessionHeaderCache.get(dir)
  if (header) return header
  const id = decodeSegment(name)
  header = { id, cwd: readStoredSessionCwd(dir, id) }
  // Do NOT cache a miss: a session directory can be created before its first
  // log line is durable. Caching that empty result would hide the session
  // forever after the header lands. Successful headers are immutable and safe
  // to cache; a miss simply gets retried on the next scan.
  if (header.cwd) {
    if (sessionHeaderCache.size >= SESSION_HEADER_CACHE_MAX) sessionHeaderCache.clear()
    sessionHeaderCache.set(dir, header)
  }
  return header
}

/** Gather history for the requested mirrors in one pass over the session store. */
export function listWorkspaceSessionDirs({ sessionsRoot, cwds = [] } = {}) {
  const groups = new Map(cwds.map((cwd) => [cwd, []]))
  // One realpath per distinct spelling: the same mirror is usually passed by
  // several callers, and realpathSync is the expensive call on Windows.
  const realPaths = new Map()
  const realOf = (p) => {
    if (!p) return ''
    if (!realPaths.has(p)) realPaths.set(p, realDirectory(p))
    return realPaths.get(p)
  }
  // Session cwds may be mirror subdirectories deleted since the session
  // started; resolve them through their deepest EXISTING ancestor so the
  // session stays attached to its mirror (issue #578).
  const resolvedCwds = new Map()
  const resolvedOf = (p) => {
    if (!p) return ''
    if (!resolvedCwds.has(p)) resolvedCwds.set(p, realPathOrAncestor(p))
    return resolvedCwds.get(p)
  }
  const mirrors = [...groups].flatMap(([cwd, sessions]) => {
    const real = realOf(cwd)
    return real ? [{ real, sessions }] : []
  })
  const root = realOf(sessionsRoot)
  if (!root || !mirrors.length) return groups

  // Descendant sessions have their own buckets. A cwd can also be written
  // through an alias, so verify each candidate using its log header.
  //
  // `directoriesUnder` only yields REAL directories (a symlink is not
  // `isDirectory()` in a readdir dirent), and the root is already its own
  // realpath, so a session directory built from these names needs no second
  // realpath check here — the header read below keeps its own.
  for (const project of directoriesUnder(root)) {
    const projectDir = path.join(root, project)
    for (const name of directoriesUnder(projectDir)) {
      const dir = path.join(projectDir, name)
      const { id, cwd } = cachedSessionHeader(dir, name)
      if (!cwd) continue
      // Session cwds repeat (one mirror, its subdirectories): resolve each
      // distinct spelling once per call instead of once per session.
      const realCwd = resolvedOf(cwd)
      const owners = mirrors.filter(({ real }) => containsCwd(real, realCwd))
      if (!owners.length) continue
      let modifiedAt = 0
      try { modifiedAt = statSync(dir).mtimeMs || 0 } catch { /* keep 0 */ }
      for (const { sessions } of owners) sessions.push({ id, name, dir, modifiedAt })
    }
  }
  return groups
}

/** Session directories whose recorded cwd belongs to the given mirror. */
export function listSessionDirs({ sessionsRoot, cwd } = {}) {
  return listWorkspaceSessionDirs({ sessionsRoot, cwds: [cwd] }).get(cwd)
}

/** Delete one mirror tree, refusing anything that is not a validated mirror.
 *
 * @param {object} input
 * @param {string} input.mirrorRoot - registry root.
 * @param {string} input.localMirror - mirror to remove.
 * @returns {boolean} true when removed.
 */
export function deleteMirrorTree({ mirrorRoot, localMirror } = {}) {
  const { real } = validateMirror({ mirrorRoot, localMirror })
  rmSync(real, { recursive: true, force: true })
  return true
}

/** Delete the verified session directories of one mirror.
 *
 * `isLive(sessionId, dir)` is consulted per session; live ones are skipped and
 * reported so the caller can tell the person to stop them first. With
 * `force: true` they are deleted anyway (the confirmation text says so).
 *
 * @param {object} input
 * @param {string} input.sessionsRoot - `$DSH_HOME/sessions`.
 * @param {string} input.cwd - the local mirror directory.
 * @param {(id: string, dir: string) => boolean|Promise<boolean>} [input.isLive]
 * @param {boolean} [input.force]
 * @returns {Promise<{removed: string[], skippedLive: string[]}>}
 */
export async function deleteSessionsFor({ sessionsRoot, cwd, isLive, force = false } = {}) {
  const removed = []
  const skippedLive = []
  const emptiedProjects = new Set()
  const mirror = realDirectory(cwd)
  if (!mirror) return { removed, skippedLive }
  for (const session of listSessionDirs({ sessionsRoot, cwd: mirror })) {
    const ownsSession = () => containsCwd(mirror, storedSessionRealCwd(session.dir, session.id))
    if (!ownsSession()) continue
    if (!force && typeof isLive === 'function') {
      let live = false
      try {
        live = await isLive(session.id, session.dir) === true
      } catch { /* the liveness probe is best-effort */ }
      if (live) {
        skippedLive.push(session.id)
        continue
      }
      // The session directory or header may have changed during the probe.
      if (!ownsSession()) continue
    }
    try {
      rmSync(session.dir, { recursive: true, force: true })
      removed.push(session.id)
      emptiedProjects.add(path.dirname(session.dir))
    } catch { /* unreadable dir: leave it and let the caller report fewer removals */ }
  }
  for (const project of emptiedProjects) {
    try {
      if (realDirectory(project) === project) rmdirSync(project)
    } catch { /* still holds something */ }
  }
  return { removed, skippedLive }
}
