// Session → remote-binding resolution.
//
// A session's remote target is derived from its own workspace mirror, never
// from the plugin's mutable active-machine state. That is what keeps concurrent
// sessions on different hosts independent: with a single shared connection and
// a single shared workspace value, one session switching machines redirected
// every other session's commands to the wrong host (issue #25).
//
// The mirror directory is the durable record of that binding: `ensureMirror()`
// writes `.dsh-remote-meta.json` with the remote origin (`host`/`port`/
// `username`/`remotePath`) when the workspace is picked, so a session's cwd
// alone identifies both the machine to connect to and the workspace root.

import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

/** Separator-aware containment, with Windows drive and case handling from path.relative. */
const isUnder = (base, dir) => {
  const rel = path.relative(dir, base)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

const tryRealpath = (p, realpath = realpathSync.native) => { try { return realpath(p) } catch { return null } }

/**
 * Normalized UNC share root (`//server/share`, or `//server/` for a bare UNC
 * host) for Windows UNC / WSL paths (`\\wsl.localhost\Ubuntu\...`,
 * `\\wsl$\Ubuntu\...`, `\\server\share\...`, `\\?\UNC\server\share\...`), or
 * `''` for non-UNC paths (including `\\?\C:\...` / `\\.\C:\...` local device
 * paths and POSIX paths).
 */
export function uncShareRoot(p) {
  const raw = String(p || '')
  if (!raw) return ''
  // Extended-length UNC: \\?\UNC\server\share or //?/UNC/server/share
  const extUnc = raw.match(/^(?:\\\\|\/\/)[?.][\\/]UNC[\\/]([^\\/]+)(?:[\\/]([^\\/]+))?/i)
  if (extUnc) return `//${extUnc[1].toLowerCase()}/${(extUnc[2] || '').toLowerCase()}`
  // Extended-length local drive/device path (\\?\C:\... or \\.\C:\...) is not UNC
  if (/^(?:\\\\|\/\/)[?.][\\/]/.test(raw)) return ''
  // Backslash UNC (\\server\share, \\wsl.localhost\Ubuntu, \\wsl$\Ubuntu)
  const winUnc = raw.match(/^\\\\([^\\/]+)(?:\\([^\\/]+))?/)
  if (winUnc) return `//${winUnc[1].toLowerCase()}/${(winUnc[2] || '').toLowerCase()}`
  // Forward-slash UNC on Windows (//wsl.localhost/Ubuntu/...)
  if (process.platform === 'win32') {
    const slashUnc = raw.match(/^\/\/([^\\/]+)(?:\/([^\\/]+))?/)
    if (slashUnc) return `//${slashUnc[1].toLowerCase()}/${(slashUnc[2] || '').toLowerCase()}`
  }
  return ''
}

/** Path depth, used to pick the deepest matching physical mirror. */
const depth = (p) => p.split(path.sep).filter(Boolean).length

/** Keep the cwd's spelling when its matching ancestor is the registered mirror. */
function mirrorSpelling(base, baseReal, dir, dirReal, realpath = realpathSync.native) {
  if (isUnder(base, dir)) return dir
  const levels = depth(path.relative(dirReal, baseReal))
  let candidate = base
  for (let i = 0; i < levels; i++) candidate = path.dirname(candidate)
  // A nested link can change the depth below the mirror between spellings.
  const candidateReal = tryRealpath(candidate, realpath)
  return candidateReal && path.relative(dirReal, candidateReal) === '' ? candidate : dir
}

/**
 * Resolve which remote workspace a LOCAL path belongs to by scanning the mirror
 * registry for the mirror that contains it.
 *
 * Mirrors live exactly one level under the registry root as
 * `<host>-<user>-<port>/<basename>`, and `mirrorDirFor()` appends a short hash
 * when two remote paths share a basename, so containment is unambiguous. The
 * longest containing path still wins, which keeps the result stable if a
 * future layout ever nests them.
 *
 * A mirror whose meta is missing, unparsable, or has no `host` is skipped
 * rather than guessed at: reporting no binding makes the caller refuse loudly,
 * while guessing would send commands to an unintended host.
 *
 * @param {string} local - absolute local path, typically a session's cwd.
 * @param {string} root - the mirror registry root (`$DSH_HOME/remote-workspaces`).
 * @param {{realpath?: (p: string) => string}} [opts] - optional test hook for realpath.
 * @returns {{mirrorDir: string|null, remotePath: string, machine: {host: string, port: number, username: string, alias: string}|null}}
 *   `machine` is the mirror-recorded origin (`alias` is the ~/.ssh/config alias
 *   it was created through, '' when the machine uses literal values), or null
 *   when `local` is not inside a usable mirror (in which case `remotePath` is
 *   empty too).
 */
export function resolveMirror(local, root, opts = {}) {
  let mirrorDir = null
  let remotePath = ''
  let machine = null
  if (!local || !root) return { mirrorDir, remotePath, machine }
  // Issue #734: a UNC / WSL path (e.g. \\wsl.localhost\Ubuntu\...) cannot live
  // under a local-drive mirror root (or a different UNC share). Short-circuit
  // before realpathSync.native(local) so idle WSL / network shares never block
  // the host main thread for seconds.
  if (uncShareRoot(local) !== uncShareRoot(root)) return { mirrorDir, remotePath, machine }
  const mirrors = mirrorsUnder(path.resolve(root))
  if (mirrors.length === 0) return { mirrorDir, remotePath, machine }
  const realpath = (opts && typeof opts.realpath === 'function') ? opts.realpath : realpathSync.native
  const base = path.resolve(local)
  let realBase
  try {
    // Resolve the original spelling before any lexical normalization.
    realBase = realpath(local)
  } catch (error) {
    // Keep lexical matching for a cwd that has not been created yet.
    if (error.code !== 'ENOENT') return { mirrorDir, remotePath, machine }
  }
  let bestDepth = -1
  for (const { dir, metaPath } of mirrors) {
    const realDir = tryRealpath(dir, realpath)
    if (!realDir) continue
    // A registry symlink or junction may give the same mirror two spellings.
    // For an existing cwd, only the physical paths determine containment.
    const containsCwd = realBase ? isUnder(realBase, realDir) : isUnder(base, dir) || isUnder(base, realDir)
    if (!containsCwd) continue
    const candidateDepth = depth(realDir)
    if (candidateDepth <= bestDepth) continue
    let meta
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    } catch { continue /* unparsable meta → not a usable binding */ }
    if (!meta || !meta.host) continue
    mirrorDir = mirrorSpelling(base, realBase || base, dir, realDir, realpath)
    bestDepth = candidateDepth
    remotePath = String(meta.remotePath || '')
    machine = {
      host: String(meta.host),
      port: Number(meta.port) || 22,
      username: String(meta.username || ''),
      // The ~/.ssh/config alias this mirror was created through, when the
      // machine was saved as one (issue #38): it keeps the mirror bound to
      // its machine even if that alias's HostName/port later change.
      alias: String(meta.alias || ''),
    }
  }
  return { mirrorDir, remotePath, machine }
}

/** Every mirror directory (one that carries a meta file) directly under `root`. */
function mirrorsUnder(root) {
  const found = []
  let hostDirs
  try {
    hostDirs = readdirSync(root)
  } catch {
    return found
  }
  for (const hostDir of hostDirs) {
    const hostPath = path.join(root, hostDir)
    if (!statSync(hostPath, { throwIfNoEntry: false })?.isDirectory?.()) continue
    let entries
    try {
      entries = readdirSync(hostPath)
    } catch {
      continue
    }
    for (const entry of entries) {
      const dir = path.join(hostPath, entry)
      const metaPath = path.join(dir, '.dsh-remote-meta.json')
      if (existsSync(metaPath)) found.push({ dir, metaPath })
    }
  }
  return found
}

/**
 * Stable pool key for a remote identity. Two sessions on the same machine
 * produce the same key and therefore share one SSH connection; sessions on
 * different machines never collide.
 * Issue #575: the ~/.ssh/config ALIAS is part of the identity. Two aliases can
 * resolve to the SAME private address through DIFFERENT jump hosts; keyed by
 * host/port/user alone they shared one pool, and switching one session tore the
 * other session's live connection down (plus collided terminals and `@` file
 * indexes). The alias is appended only when there is one, so literal machines
 * keep the historic `user@host:port` key byte-for-byte.
 * @param {{host: string, port?: number|string, username?: string, alias?: string}} m - the remote identity.
 * @returns {string} the canonical `user@host:port` key, plus the alias when known.
 */
export function poolKey(m) {
  const identity = `${(m && m.username) || ''}@${(m && m.host) || ''}:${Number(m && m.port) || 22}`
  const alias = m && m.alias ? String(m.alias) : ''
  return alias ? `${identity}\u0000${alias}` : identity
}

/** Safe path segment for a session id (mirror of DSH's `encodeSegment`).
 *
 * DSH stores a session log under `<sessions>/<projectKey>/<encodeSegment(id)>`,
 * where safe code units stay literal and everything else (including `~`)
 * becomes `~XXXX` (UTF-16 code unit, uppercase hex, at least four digits);
 * `.` and `..` are special-cased so a segment can never traverse. The old
 * `[^A-Za-z0-9._-] → '_'` mapping looked up the wrong directory for any other
 * id AND collided distinct ids (`a/b` and `a_b`) onto one directory, so one
 * session could be handed another session's workspace binding.
 *
 * @param {string} id - the session id.
 * @returns {string} a single filesystem-safe segment.
 */
export function encodeSegmentSafe(id) {
  const value = String(id === undefined || id === null ? '' : id)
  if (value.length === 0) return 'session'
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

function sessionHeaderLine(file, buf, partial = false) {
  if (/\.z(?:st|std)$/.test(file)) buf = zlib.zstdDecompressSync(buf)
  else if (/\.gz$/.test(file)) {
    buf = zlib.gunzipSync(buf, partial ? { finishFlush: zlib.constants.Z_SYNC_FLUSH } : undefined)
  }
  const nl = buf.indexOf(10)
  return nl < 0 ? '' : buf.subarray(0, nl).toString('utf8')
}

function readSessionHeader(file) {
  try {
    const fd = openSync(file, 'r')
    try {
      // The first JSONL line or compressed frame usually fits in the prefix.
      const prefix = Buffer.allocUnsafe(8192)
      const size = readSync(fd, prefix, 0, prefix.length, 0)
      let line
      if (size < prefix.length) {
        line = sessionHeaderLine(file, prefix.subarray(0, size))
      } else {
        try { line = sessionHeaderLine(file, prefix, true) } catch { /* frame extends past the prefix */ }
        if (!line) line = sessionHeaderLine(file, readFileSync(fd))
      }
      return line ? JSON.parse(line) : undefined
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}

/** Read the cwd from a session log header (JSONL / .gz / zstd first frame). */
export function readSessionHeaderCwd(file) {
  const header = readSessionHeader(file)
  return typeof header?.cwd === 'string' ? header.cwd : ''
}

/** Read session logs written by any DSH release: `session.<format>.jsonl[.zst|.gz]`.
 *  The format segment (`v4`, `v3`, …) changes between releases, so a fixed name
 *  list silently stopped finding the cwd of every newer session. */
const SESSION_LOG_RE = /^session(\.[A-Za-z0-9]+)*\.jsonl(\.zst|\.zstd|\.gz)?$/

/** Newest session log in a session directory, or '' when there is none. */
function sessionLogFile(sessDir) {
  try {
    const names = readdirSync(sessDir).filter((n) => SESSION_LOG_RE.test(n))
    if (!names.length) return ''
    // Highest format version first, compressed before raw; only the header line
    // matters, so the first readable file is enough.
    const rank = (n) => {
      const version = /\.v(\d+)\./.exec(n)
      return [version ? Number(version[1]) : 0, /\.(zst|zstd|gz)$/.test(n) ? 1 : 0]
    }
    names.sort((a, b) => {
      const [av, ac] = rank(a)
      const [bv, bc] = rank(b)
      return bv - av || bc - ac || a.localeCompare(b)
    })
    return names.map((n) => path.join(sessDir, n)).find((p) => existsSync(p)) || ''
  } catch { return '' }
}

/** Read a persisted session's cwd for ownership checks in its own directory. */
export function readStoredSessionCwd(dir, id) {
  const file = sessionLogFile(dir)
  if (!file) return ''
  try {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return ''
    const header = readSessionHeader(file)
    if (header?.type !== 'session' || header.id !== id) return ''
    return typeof header.cwd === 'string' ? header.cwd : ''
  } catch {
    return ''
  }
}

/**
 * Resolve a session's workspace cwd from the live sessions service, then from
 * durable session logs under `$DSH_HOME/sessions`.
 */
export function lookupSessionCwd(sessionId, { sessions, dshHome } = {}) {
  if (!sessionId) return ''
  try {
    if (sessions && typeof sessions.get === 'function') {
      const s = sessions.get(sessionId)
      const cwd = s && s.header && s.header.cwd
      if (cwd) return String(cwd)
    }
  } catch { /* sessions service unavailable */ }
  if (!dshHome) return ''
  try {
    const sessionsRoot = path.join(dshHome, 'sessions')
    if (!existsSync(sessionsRoot)) return ''
    const targetDir = encodeSegmentSafe(sessionId)
    for (const projDir of readdirSync(sessionsRoot)) {
      const projPath = path.join(sessionsRoot, projDir)
      // lstat, not stat: a link planted in session storage must not redirect
      // this lookup into another session's (or another user's) directory.
      if (!lstatSync(projPath, { throwIfNoEntry: false })?.isDirectory?.()) continue
      const sessDir = path.join(projPath, targetDir)
      if (!lstatSync(sessDir, { throwIfNoEntry: false })?.isDirectory?.()) continue
      const logFile = sessionLogFile(sessDir)
      if (!logFile) continue
      if (!lstatSync(logFile, { throwIfNoEntry: false })?.isFile?.()) continue
      const header = readSessionHeader(logFile)
      // The directory belongs to this session only when its log says so: a
      // copied/mis-named log must never hand another session's workspace (and
      // with it another host binding) to the caller. Logs written by older DSH
      // releases predate the `id` field and stay readable.
      if (!header || header.type !== 'session' || (header.id !== undefined && header.id !== sessionId)) continue
      const cwd = typeof header.cwd === 'string' ? header.cwd : ''
      if (cwd) return cwd
    }
  } catch { /* session log scan failed */ }
  return ''
}

/** Pull sessionId / local from a JSON HTTP request (query string + body). */
export function requestSessionHint(req, body = {}) {
  let sessionId = ''
  let local = ''
  try {
    const q = new URL(req.url || '', 'http://localhost').searchParams
    // URLSearchParams has already decoded these values. Decoding twice can
    // discard a literal '%' in a mirror path and lose its machine binding.
    sessionId = q.get('sessionId') || ''
    local = q.get('local') || ''
  } catch { /* malformed url */ }
  if (!sessionId && body && body.sessionId) sessionId = String(body.sessionId)
  if (!local && body && body.local) local = String(body.local)
  return { sessionId: String(sessionId || '').trim(), local: String(local || '').trim() }
}
