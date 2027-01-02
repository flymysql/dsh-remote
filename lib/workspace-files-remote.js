// dsh-remote — serve the core `workspaceFiles` Remote from the REMOTE origin
// for mirror sessions (issue #194).
//
// The core service (@deepseek-ai/dsh-api-workspace-files) resolves every
// read/readBytes/stat/list against the session header's cwd. For a remote
// Session that cwd is the LOCAL MIRROR, so the core file surfaces answered
// from the mirror — silently stale whenever the remote changed outside this
// plugin's own writes, and `list` showed a tree that could lag arbitrarily
// behind the real workspace. The two surfaces the plugin already owns
// (NATIVE_LINK file links and the sidebar explorer) never had the bug; this
// closes the remaining consumers: the `file` resource provider's stat/read,
// byte windows, workspace listings, and any third-party Remote client.
//
// There is no provider vocabulary on this service (unlike `skills`): a second
// cordis Service under the same name throws, and the wire descriptor stays
// bound to the core instance. The Gateway resolves methods with Reflect.get on
// the LIVE service at call time, so the supported seam is an instance-method
// wrapper — installed inject-scoped, keyed strictly on the mirror binding, and
// exactly reversible on dispose:
//
//   • read / readBytes / stat / list / search use the remote workspace.
//     The core owns the changes stream. We only normalize local Windows
//     addresses for that stream, preserving its synchronous iterable return.
//   • a call is served remotely ONLY when its workspaceFileScope resolves to
//     a usable mirror binding (meta-recorded host/port/user; a mirror whose
//     meta is missing is skipped, never guessed — the resolveMirror rule).
//     Every other scope falls through to the core implementation untouched.
//   • errors propagate with the core's `workspace-file/*` codes — no silent
//     fallback to the stale mirror, which is exactly the bug being fixed.
//     RemoteError is constructed STRUCTURALLY (isDSHRemoteError marker), the
//     same cross-bundle identification the protocol itself uses, so no new
//     peer dependency on the typert package is required.
//   • path mapping reuses resolveRemoteWorkspacePath, the rw_* tools' proven
//     rule: workspace-relative paths join onto the mirror's remotePath, a
//     local path INSIDE the mirror maps to the same remote file, any other
//     absolute path belongs to the remote, except unambiguous Windows links
//     outside a Windows mirror of a POSIX workspace (#458).
//
// The remote side enforces the same caps the core deployment configures
// (read off the live service instance when present): maxBytes per page,
// maxLines per page, maxFileBytes for complete reads, maxEntries per listing.
// One deliberate addition: paging to a far line requires scanning from byte 0,
// cheap on a local disk but a slow SFTP round-trip stream remotely — the scan
// is bounded by maxFileBytes, so an offset deep into a giant file fails fast
// with `workspace-file/too-large` instead of grinding the connection.

import { win32 } from 'node:path'
import { listDirStructured } from './remote-fs.js'
import { missingRemoteFile } from './remote-write.js'
import { detectEncoding, ENCODING_SAMPLE_BYTES } from './text-encoding.js'
import {
  normalizeRemotePath, joinRemoteRel, remoteDirname, relPathUnder, resolveRemoteWorkspacePath, shq, toShellPath,
} from './paths.js'

// Defaults mirror dsh-api-workspace-files' Config so behavior holds even when
// the live instance hides its config (a future host build may).
const DEFAULT_CAPS = Object.freeze({
  maxBytes: 2 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxLines: 5000,
  maxEntries: 2000,
})

/** Structural RemoteError — see the header; never `instanceof` across bundles. */
function remoteError(code, message, details = {}) {
  return Object.assign(new Error(message), {
    name: 'RemoteError', isDSHRemoteError: true, code, details,
  })
}

const badRequest = (message) => remoteError('gateway/bad-request', message, {})
const notFound = (path) => remoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
const notRegularFile = (path, kind) =>
  remoteError('workspace-file/not-regular-file', `"${path}" is a ${kind}`, { path, kind })
const notText = (path) =>
  remoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path })
const tooLarge = (path, message, limit) =>
  remoteError('workspace-file/too-large', message, { path, limit })
const notDirectory = (path, kind) =>
  remoteError('workspace-file/not-directory', `"${path}" is a ${kind}`, { path, kind })
const outsideWorkspace = (path) =>
  remoteError('workspace-file/outside-workspace', `"${path}" is outside the workspace`, { path })
const searchFailed = (message) =>
  remoteError('workspace-file/search-failed', message, {})

const NUL = String.fromCharCode(0)
const isMissingError = (error) =>
  missingRemoteFile(error) || /no such file|not found|does not exist|enoent|not a directory|enotdir/i.test(String((error && error.message) || error))

function throwIfAborted(signal) {
  if (!signal || signal.aborted !== true) return
  throw signal.reason || Object.assign(new Error('remote workspace file read aborted'), { name: 'AbortError' })
}

/** ssh2 Stats → the core's entry vocabulary ('symlink' is the link itself). */
function attrKind(attrs) {
  if (!attrs || typeof attrs !== 'object') return 'other'
  if (typeof attrs.isDirectory === 'function' && attrs.isDirectory()) return 'directory'
  if (typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink()) return 'symlink'
  if (typeof attrs.isFile === 'function' && attrs.isFile()) return 'file'
  return 'other'
}

/**
 * Opaque freshness token for one remote stat. mtime has second resolution on
 * plain SFTP, so two same-size writes within one second share a version — the
 * client then skips one re-stat of an already-superseded preview. Coarser than
 * the local backend's token, but the honest remote identity available without
 * hashing the whole file.
 */
function versionOf(attrs) {
  const mtime = typeof attrs?.mtime === 'number' ? attrs.mtime : 0
  const size = typeof attrs?.size === 'number' ? attrs.size : 0
  return `sftp:${mtime}:${size}`
}

/** Caps of the live core service, falling back to the core defaults. */
function capsOf(service) {
  const config = service && typeof service === 'object' ? service.config : undefined
  if (!config || typeof config !== 'object') return DEFAULT_CAPS
  const pick = (key) => Number.isFinite(Number(config[key])) && Number(config[key]) > 0 ? Number(config[key]) : DEFAULT_CAPS[key]
  return { maxBytes: pick('maxBytes'), maxFileBytes: pick('maxFileBytes'), maxLines: pick('maxLines'), maxEntries: pick('maxEntries') }
}

/**
 * Map one incoming path onto the session's remote execution world. Returns the
 * absolute remote path (rw_* semantics, see the header); an EMPTY input is an
 * error the caller reports before mapping.
 */
function remoteTargetOf(binding, path) {
  const raw = String(path ?? '')
  if (!raw) throw badRequest('path is required')
  if (raw.includes(NUL)) throw badRequest('path must not contain NUL')
  return resolveRemoteWorkspacePath(binding.remotePath, raw, binding.mirrorDir)
}

function isWorkspaceLocation(value) {
  return Boolean(value && typeof value === 'object' && typeof value.path === 'string')
}

function resolveMirrorBinding(resolveBinding, rootDir) {
  if (typeof rootDir !== 'string' || !rootDir) return null
  let binding = null
  try { binding = resolveBinding(rootDir) || null } catch { binding = null }
  if (!binding || !binding.machine || !binding.remotePath || !binding.mirrorDir) return null
  return binding
}

// Compare using the filesystem's path syntax, independent of the running OS.
function routingPath(value) {
  if (typeof value !== 'string' || !value) return ''
  if (/^(?:\/?[a-z]:[\\/]|[\\/]{2})/i.test(value)) {
    return win32.normalize(value.replace(/^\/(?=[a-z]:[\\/])/i, ''))
      .replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  }
  return value.startsWith('/') ? normalizeRemotePath(value) : ''
}

function owningRoot(entries, key, target) {
  let owner = null
  let length = 0
  for (const entry of entries) {
    const root = routingPath(entry[key])
    if (!root || root.length < length) continue
    if (target !== root && !target.startsWith(root === '/' ? root : root + '/')) continue
    // The same remote root may exist on several different machines.
    owner = root.length === length && key === 'remotePath' ? null : entry
    length = root.length
  }
  return owner
}

/**
 * The mirror binding for one wire scope, or null when the scope is not ours.
 *
 * Supports both legacy `scope.workspaceRoot` (DSH <= 0.4.0-alpha.1) and the
 * `scope.roots` binding list (DSH >= 0.4.0-alpha.2). Explicit remote
 * `location.hostId` or `host.kind !== 'local'` roots belong to DSH's native
 * exec-host router and are left untouched.
 */
function bindingOf(resolveBinding, scope, location, warnUnknownScope) {
  if (!scope || typeof scope !== 'object') return null
  if (location?.hostId !== undefined) return null
  if (typeof scope.workspaceRoot === 'string' && scope.workspaceRoot) {
    return resolveMirrorBinding(resolveBinding, scope.workspaceRoot)
  }
  if (Array.isArray(scope.roots)) {
    const target = routingPath(location?.path)
    const roots = scope.roots.filter(entry => typeof entry?.rootDir === 'string' && entry.rootDir
      && (!entry.host || entry.host.kind === 'local'))
    // A local directory in a mixed workspace owns its files even when another
    // root is a mirror. Resolve the most specific root before testing for SSH.
    const owner = owningRoot(roots, 'rootDir', target)
    if (owner) return resolveMirrorBinding(resolveBinding, owner.rootDir)
    // Absolute remote addresses do not start with a local mirror directory.
    // Preserve single-mirror reads outside the project, but never guess between hosts.
    const mirrors = roots.map(entry => resolveMirrorBinding(resolveBinding, entry.rootDir)).filter(Boolean)
    return mirrors.length === 1 ? mirrors[0] : owningRoot(mirrors, 'remotePath', target)
  }
  if (typeof warnUnknownScope === 'function') warnUnknownScope(scope)
  return null
}

async function sftpFor(poolForMachine, binding) {
  return poolForMachine(binding.machine).sftp()
}

/** lstat the final component (the core refuses to read through a symlink). */
async function lstatEntry(sftp, remote, path) {
  try {
    return await sftp.lstat(remote)
  } catch (error) {
    if (isMissingError(error)) throw notFound(path)
    throw error
  }
}

/** stat (follows links) for identity, size and version. */
async function statEntry(sftp, remote, path) {
  try {
    return await sftp.stat(remote)
  } catch (error) {
    if (isMissingError(error)) throw notFound(path)
    throw error
  }
}

/** The core's locateFile gates: lstat must see a regular file, stat confirms. */
async function locateRemoteFile(sftp, remote, path) {
  const entry = await lstatEntry(sftp, remote, path)
  if (attrKind(entry) !== 'file') throw notRegularFile(path, attrKind(entry))
  const attrs = await statEntry(sftp, remote, path)
  if (attrKind(attrs) !== 'file') throw notRegularFile(path, attrKind(attrs))
  return attrs
}

/**
 * Refuse a directory whose PHYSICAL location is outside the workspace.
 *
 * relPathUnder() is a lexical check: it normalizes .., but a symlink INSIDE
 * the workspace may point anywhere on the remote host and the SFTP side
 * follows it, so list('escape') enumerated /etc when
 * <workspace>/escape -> /etc (issue #578). Resolve both ends with realpath
 * and compare the physical paths; a workspace root that is itself a symlink
 * still accepts its own tree. A surface without realpath (an old adapter)
 * keeps the lexical rule — every shipped backend exposes it.
 */
async function assertPhysicalContainment(sftp, binding, remote, path) {
  if (typeof sftp.realpath !== 'function') return
  let target
  try {
    target = await sftp.realpath(remote)
  } catch (error) {
    if (isMissingError(error)) throw notFound(path)
    throw error
  }
  let root
  try {
    root = await sftp.realpath(binding.remotePath)
  } catch {
    root = binding.remotePath // the root was already lstat'ed/verified above
  }
  if (!root || relPathUnder(root, target) === null) throw outsideWorkspace(path)
}

/** Page defaults and caps, the core's resolvePage rules. */
function resolvePage(range, caps) {
  const rawOffset = range?.offset
  const offset = rawOffset === undefined ? 1 : Math.trunc(Number(rawOffset))
  if (rawOffset !== undefined && (!Number.isFinite(offset) || offset < 1 || Number(rawOffset) !== offset)) {
    throw badRequest('offset must be a positive integer')
  }
  const rawLimit = range?.limit
  const limit = rawLimit === undefined ? caps.maxLines : Math.trunc(Number(rawLimit))
  if (rawLimit !== undefined && (!Number.isFinite(limit) || limit < 1 || Number(rawLimit) !== limit)) {
    throw badRequest('limit must be a positive integer')
  }
  if (limit > caps.maxLines) throw badRequest(`limit must be at most ${caps.maxLines}`)
  return { offset, limit }
}

/** Byte-window defaults and cap, the core's resolveWindow rules. */
function resolveWindow(range, caps, path) {
  const rawOffset = range?.offset
  const offset = rawOffset === undefined ? 0 : Math.trunc(Number(rawOffset))
  const rawLength = range?.length
  const length = rawLength === undefined ? caps.maxBytes : Math.trunc(Number(rawLength))
  if (rawOffset !== undefined && (!Number.isFinite(offset) || offset < 0 || Number(rawOffset) !== offset)) throw badRequest('offset must be a non-negative integer')
  if (rawLength !== undefined && (!Number.isFinite(length) || length < 1 || Number(rawLength) !== length)) throw badRequest('length must be a positive integer')
  if (offset + length > Number.MAX_SAFE_INTEGER) throw badRequest('offset plus length must stay a safe integer')
  if (length > caps.maxBytes) throw tooLarge(path, `${length} bytes of "${path}" exceed the ${caps.maxBytes} byte cap`, caps.maxBytes)
  return { offset, length }
}

function decoderLabel(encoding) {
  switch (encoding) {
    case 'gbk':
    case 'gb2312':
    case 'gb18030':
    case 'utf-16le':
    case 'utf-16be':
    case 'big5':
      return encoding === 'gb2312' ? 'gbk' : encoding
    case 'shift_jis': return 'shift_jis'
    case 'windows-1252': return 'windows-1252'
    case 'iso-8859-1': return 'iso-8859-1'
    case 'euc-kr': return 'euc-kr'
    default: return 'utf-8'
  }
}

/**
 * Decoded remote text as a chunk stream. A bounded head sample is reused as
 * the first chunk to auto-detect the file encoding (UTF-8 / UTF-8 BOM / GBK /
 * GB18030 / UTF-16 BOM) without an extra SFTP round-trip; the rest of the file
 * streams through an incremental fatal decoder, so the file is never held whole
 * and invalid sequences fail as `workspace-file/not-text` exactly like the
 * core's streamText.
 */
async function* remoteTextChunks(sftp, remote, size, { chunkBytes = 128 * 1024, maxScanBytes, signal } = {}) {
  let decoder = new TextDecoder('utf-8', { fatal: true })
  let offset = 0
  let scanned = 0
  let first = null
  if (size > 0) {
    throwIfAborted(signal)
    const sampleLen = Math.min(size, ENCODING_SAMPLE_BYTES)
    const raw = await sftp.readPartial(remote, 0, sampleLen)
    throwIfAborted(signal)
    const sample = raw && raw.length ? raw : Buffer.alloc(0)
    if (sample.length > 0) {
      offset = sample.length
      scanned = sample.length
      if (maxScanBytes && scanned > maxScanBytes) {
        throw tooLarge(remote, `scanning "${remote}" past ${maxScanBytes} bytes while seeking a page exceeds the full-file cap`, maxScanBytes)
      }
      const detection = detectEncoding(sample, { truncated: sample.length < size })
      if (detection.binary) throw notText(remote)
      const encoding = detection.reliable && detection.encoding ? detection.encoding : 'utf-8'
      const bomLength = detection.bom ? (encoding === 'utf-8' ? 3 : 2) : 0
      decoder = new TextDecoder(decoderLabel(encoding), { fatal: true })
      first = sample.length > bomLength ? sample.subarray(bomLength) : null
    }
  }
  const decode = (chunk) => {
    try { return decoder.decode(chunk, { stream: true }) } catch { throw notText(remote) }
  }
  if (first) {
    const text = decode(first)
    if (text) yield text
  }
  while (offset < size) {
    // Issue #578: a cancelled read must stop the SFTP window loop instead of
    // draining the rest of the file. The per-call checks above only covered the
    // window before the generator started, so a mid-stream cancel kept issuing
    // chunk reads until the file (or the scan cap) ended.
    throwIfAborted(signal)
    const length = Math.min(chunkBytes, size - offset)
    const buf = await sftp.readPartial(remote, offset, length)
    throwIfAborted(signal)
    if (!buf || buf.length === 0) break
    offset += buf.length
    scanned += buf.length
    if (maxScanBytes && scanned > maxScanBytes) {
      throw tooLarge(remote, `scanning "${remote}" past ${maxScanBytes} bytes while seeking a page exceeds the full-file cap`, maxScanBytes)
    }
    const text = decode(buf)
    if (text) yield text
  }
  let tail
  try {
    tail = decoder.decode()
  } catch {
    throw notText(remote)
  }
  if (tail) yield tail
}

/**
 * Cut lines offset..offset+limit-1 from decoded chunks. A port of the core's
 * cutPage: lines before the page are counted, not kept; the page is refused the
 * moment its bytes exceed maxBytes (a giant line cannot grow memory past the
 * cap either); the loop stops at the first character past the page.
 */
async function cutPage(chunks, offset, limit, maxBytes, path) {
  const last = offset + limit - 1
  const lines = []
  let current = ''
  let bytes = 0
  let lineNumber = 1
  const admit = (size) => {
    bytes += size
    if (bytes > maxBytes) {
      throw tooLarge(path, `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`, maxBytes)
    }
  }
  const complete = () => {
    if (lines.length > 0) admit(1)
    lines.push(current)
    current = ''
  }
  for await (const chunk of chunks) {
    let position = 0
    while (position < chunk.length) {
      if (lineNumber > last) return { text: lines.join('\n'), lines: lines.length, eof: false }
      const newline = chunk.indexOf('\n', position)
      const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline)
      if (lineNumber >= offset) {
        admit(Buffer.byteLength(segment, 'utf8'))
        current += segment
      }
      if (newline === -1) break
      if (lineNumber >= offset) complete()
      lineNumber += 1
      position = newline + 1
    }
  }
  if (current.length > 0) complete()
  return { text: lines.join('\n'), lines: lines.length, eof: true }
}

/**
 * Whether the remote exec channel can run the POSIX `rg`/`find` enumeration
 * script. A Windows remote hands the command to cmd.exe or PowerShell — or,
 * with `persistentPowerShell`, to a PowerShell runspace — unless the pool
 * resolved Git Bash and no persistent PowerShell was requested (issue #578).
 * An undetected platform keeps the historical POSIX script.
 */
function posixExecCapable(pool) {
  if (!pool || typeof pool !== 'object' || pool.platform !== 'windows') return true
  if (pool.config && pool.config.persistentPowerShell === true) return false
  return Boolean(pool.gitBashPath)
}

/**
 * Enumerate workspace-relative FILE paths over SFTP — the Windows fallback for
 * the POSIX `rg`/`find` script (issue #578). The caller's admit() applies the
 * entry cap (and aborts the shared stop signal), symlinks are never traversed
 * (the shell tools do not follow them without a flag either), and hidden or
 * excluded subtrees are skipped like the fallback's own filter. Returns true
 * when a BUDGET (deadline or entry cap) stopped the walk, false when it
 * finished or the caller cancelled.
 */
async function walkRemoteFiles(sftp, root, { deadline, includeHidden, excluded, signal, stop, admit }) {
  const dirs = ['']
  const isExcluded = (rel) => excluded.some((p) => rel === p || rel.startsWith(p + '/'))
  for (let cursor = 0; cursor < dirs.length; cursor += 1) {
    if (stop.signal.aborted) return true
    if (signal.aborted) return false
    if (Date.now() > deadline) return true
    const rel = dirs[cursor]
    const remote = rel ? joinRemoteRel(root, rel) : root
    let listing
    try {
      listing = await listDirStructured(sftp, remote)
    } catch (error) {
      // The root itself was verified above; an unreadable subtree is skipped
      // (rg reports it as a nonzero exit and still lists the rest).
      if (rel === '') throw error
      continue
    }
    if (!listing || listing.missing) {
      if (rel === '') throw notFound(root)
      continue
    }
    for (const item of listing.items) {
      if (stop.signal.aborted) return true
      if (signal.aborted) return false
      const name = String(item.name || '')
      if (!name) continue
      const path = rel ? rel + '/' + name : name
      if (item.link) continue
      if (!includeHidden && name.startsWith('.')) continue
      if (isExcluded(path)) continue
      if (item.type === 'dir') { dirs.push(path); continue }
      if (!admit(path)) return true
      if (Date.now() > deadline) return true
    }
  }
  return false
}

/** The four remote implementations. Each takes (binding, args-after-scope, service, deps). */
const remoteImpl = {
  async read(binding, [path, range, signal], service, deps) {
    const caps = capsOf(service)
    const { offset, limit } = resolvePage(range, caps)
    throwIfAborted(signal)
    const sftp = await sftpFor(deps.poolForMachine, binding)
    const remote = remoteTargetOf(binding, path)
    const attrs = await locateRemoteFile(sftp, remote, path)
    throwIfAborted(signal)
    const page = await cutPage(
      remoteTextChunks(sftp, remote, typeof attrs.size === 'number' ? attrs.size : 0, { maxScanBytes: caps.maxFileBytes, signal }),
      offset, limit, caps.maxBytes, path,
    )
    if (page.text.includes(NUL)) throw notText(path)
    return {
      absolutePath: remote,
      version: versionOf(attrs),
      ...(typeof attrs.size === 'number' ? { bytes: attrs.size } : {}),
      offset,
      text: page.text,
      lines: page.lines,
      eof: page.eof,
    }
  },

  async readBytes(binding, [path, options, signal], service, deps) {
    const caps = capsOf(service)
    options = options || {}
    throwIfAborted(signal)
    const sftp = await sftpFor(deps.poolForMachine, binding)
    let target = path
    if (options.baseFile !== undefined) {
      // The core resolves a relative target against the BASE file's directory,
      // and the base file must itself be a locatable regular file.
      const base = remoteTargetOf(binding, options.baseFile)
      await locateRemoteFile(sftp, base, options.baseFile)
      const raw = String(path ?? '')
      if (!raw) throw badRequest('path is required')
      if (raw.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(raw) || /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw)) {
        throw badRequest('path must be relative when baseFile is provided')
      }
      target = normalizeRemotePath(joinRemoteRel(remoteDirname(base), raw))
    }
    const remote = remoteTargetOf(binding, target)
    const attrs = await locateRemoteFile(sftp, remote, path)
    throwIfAborted(signal)
    if (options.range === undefined) {
      const limit = caps.maxFileBytes
      if (typeof attrs.size === 'number' && attrs.size > limit) {
        throw tooLarge(path, `"${path}" exceeds the ${limit} byte full-file cap`, limit)
      }
      const want = typeof attrs.size === 'number' ? attrs.size : 0
      const data = want > 0 ? await sftp.readPartial(remote, 0, want) : Buffer.alloc(0)
      return {
        absolutePath: remote,
        version: versionOf(attrs),
        ...(typeof attrs.size === 'number' ? { bytes: attrs.size } : {}),
        offset: 0,
        data: data || Buffer.alloc(0),
        eof: true,
      }
    }
    const { offset, length } = resolveWindow(options.range, caps, path)
    const data = await sftp.readPartial(remote, offset, length)
    const got = data ? data.length : 0
    const eof = typeof attrs.size === 'number' ? offset + got >= attrs.size : got < length
    return {
      absolutePath: remote,
      version: versionOf(attrs),
      ...(typeof attrs.size === 'number' ? { bytes: attrs.size } : {}),
      offset,
      data: data || Buffer.alloc(0),
      eof,
    }
  },

  async stat(binding, [path, signal], service, deps) {
    throwIfAborted(signal)
    const sftp = await sftpFor(deps.poolForMachine, binding)
    const remote = remoteTargetOf(binding, path)
    const attrs = await locateRemoteFile(sftp, remote, path)
    return {
      absolutePath: remote,
      version: versionOf(attrs),
      ...(typeof attrs.size === 'number' ? { bytes: attrs.size } : {}),
    }
  },

  async list(binding, [path, signal], service, deps) {
    const caps = capsOf(service)
    throwIfAborted(signal)
    const sftp = await sftpFor(deps.poolForMachine, binding)
    const remote = remoteTargetOf(binding, path)
    // Directories stay workspace-scoped, exactly like the core's confine().
    const workspacePath = relPathUnder(binding.remotePath, remote)
    if (workspacePath === null) throw outsideWorkspace(path)
    const entry = await lstatEntry(sftp, remote, path)
    const kind = attrKind(entry)
    if (kind !== 'directory' && kind !== 'symlink') throw notDirectory(path, kind)
    if (kind === 'symlink') {
      const attrs = await statEntry(sftp, remote, path)
      if (attrKind(attrs) !== 'directory') throw notDirectory(path, 'symlink')
    }
    // Issue #578: a symlinked directory inside the workspace could be listed
    // through to an arbitrary path on the remote host. The lexical check above
    // cannot see that; verify the physical location before readdir.
    await assertPhysicalContainment(sftp, binding, remote, path)
    throwIfAborted(signal)
    const listing = await listDirStructured(sftp, remote)
    if (!listing || listing.missing) throw notFound(path)
    const entries = [...listing.items]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((item) => ({
        name: item.name,
        type: item.type === 'dir' ? 'directory' : 'file',
        // listDirStructured already resolved symlinks to their destination's
        // type and degrades dangling links to 'file'; sockets/devices also
        // report 'file' (the core's 'other' bucket) — an approximation that
        // only affects display, never read authority.
        ...(item.type === 'file' && typeof item.size === 'number' ? { size: item.size } : {}),
      }))
    return {
      path: workspacePath,
      entries: entries.slice(0, caps.maxEntries),
      truncated: entries.length > caps.maxEntries,
    }
  },

  /**
   * Issue #228: the core `search` (added on the host after #194) lists files
   * under the LOCAL MIRROR with ripgrep, so a remote file that has not been
   * synced yet is invisible to the core workspace search. Serve the same
   * query shape from the remote: enumerate with `rg --files` over the remote
   * root, admit name/path matches exactly as the core does (case-insensitive
   * substring; with `/` the query matches the relative path), infer ancestor
   * directories, and answer { matches, truncated, incomplete } in the core's
   * vocabulary. Paths in the result are workspace-relative, never remote
   * absolutes.
   */
  async search(binding, [request, signal, locationPath], service, deps) {
    throwIfAborted(signal)
    const query = String(request && request.query || '').trim()
    if (!query) throw badRequest('query is required')
    const excluded = Array.isArray(request && request.excludedPaths) ? request.excludedPaths.map(String) : []
    const includeHidden = !!(request && request.includeHidden)
    const respectGitignore = !request || request.respectGitignore !== false
    const limits = (service && service.config && service.config.search) || {}
    const maxResults = Number.isFinite(Number(limits.maxResults)) && Number(limits.maxResults) > 0 ? Number(limits.maxResults) : 200
    const maxEntries = Number.isFinite(Number(limits.maxEntries)) && Number(limits.maxEntries) > 0 ? Number(limits.maxEntries) : 20000
    const graceMs = Number.isFinite(Number(limits.graceMs)) && Number(limits.graceMs) > 0 ? Number(limits.graceMs) : 2000
    const timeoutMs = Number.isFinite(Number(limits.timeoutMs)) && Number(limits.timeoutMs) > 0 ? Number(limits.timeoutMs) : 30000

    // Confirm the workspace root (or requested subdirectory in 0.4.0+) itself.
    const pool = deps.poolForMachine(binding.machine)
    // Platform detection decides HOW to enumerate: a Windows remote whose exec
    // channel is cmd.exe/PowerShell (or a persistent PowerShell runspace)
    // cannot run the POSIX rg/find script at all (issue #578). detect() is
    // cached, so the POSIX path pays nothing extra: pool.exec() below triggers
    // the same probe anyway.
    if (typeof pool.detect === 'function') {
      try { await pool.detect() } catch { /* an unanswering host stays unknown */ }
      throwIfAborted(signal)
    }
    const sftp = await pool.sftp()
    const root = locationPath !== undefined ? remoteTargetOf(binding, locationPath) : binding.remotePath
    if (locationPath !== undefined) {
      if (relPathUnder(binding.remotePath, root) === null) throw outsideWorkspace(locationPath)
    }
    const rootEntry = await lstatEntry(sftp, root, locationPath ?? root)
    if (attrKind(rootEntry) === 'symlink') {
      const resolved = await statEntry(sftp, root, locationPath ?? root)
      if (attrKind(resolved) !== 'directory') throw notDirectory(locationPath ?? root, 'symlink')
    } else if (attrKind(rootEntry) !== 'directory') throw notDirectory(locationPath ?? root, attrKind(rootEntry))
    if (locationPath !== undefined) {
      await assertPhysicalContainment(sftp, binding, root, locationPath)
    }

    // Enumerate with ripgrep when present (the core's own vocabulary); fall
    // back to `find` on hosts without rg — the same file set, but native
    // ignore rules only apply where rg exists, so the fallback reports itself
    // incomplete whenever the caller asked for them.
    const excludeGlobs = excluded.map((p) => `--glob=!${shq(p.includes('/') ? '/' + p : p)}`).join(' ')
    const rgFlags = ['--files', '--sort=path', '--null', '--path-separator=/',
      includeHidden ? '--hidden' : '',
      respectGitignore ? '' : '--no-ignore',
      excludeGlobs,
    ].filter(Boolean).join(' ')
    // A Git Bash login shell cannot `cd` a native quoted backslash path, so a
    // Windows remote is enumerated from its POSIX mount form (issue #578).
    const shellRoot = pool.platform === 'windows' ? toShellPath(root) : root
    const rgScript = `cd ${shq(shellRoot)} && if command -v rg >/dev/null 2>&1; then rg ${rgFlags}; else printf 'DSH_REMOTE_SEARCH_FALLBACK\\n' >&2; find . -type f -print0; fi`

    // The pool truncates buffered stdout at maxOutputChars (200k by default),
    // and parsing that blob silently loses every record past the cut while
    // still reporting incomplete=false. Consume the stream instead and stop one
    // record past maxEntries, which also makes the entry cap honest.
    const stop = new AbortController()
    const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
    const records = []
    let listed = 0
    let capped = false
    let streamed = false
    let pending = ''
    // Network chunks are byte framing, not UTF-8 character boundaries. Decode
    // incrementally so a CJK/emoji filename split across two onData calls is
    // reassembled instead of becoming U+FFFD replacement characters.
    const decoder = new TextDecoder('utf-8')
    const admit = (record) => {
      if (!record) return true
      listed += 1
      if (listed > maxEntries) { capped = true; stop.abort(); return false }
      records.push(record)
      return true
    }
    const consume = (chunk) => {
      streamed = true
      pending += decoder.decode(Buffer.from(chunk), { stream: true })
      let end
      while (!capped && (end = pending.indexOf('\u0000')) !== -1) {
        const record = pending.slice(0, end)
        pending = pending.slice(end + 1)
        if (!admit(record)) return
      }
    }
    // stderr is tapped separately: the fallback marker is printed BEFORE a
    // potentially endless `find`, and once the entry cap aborts the stream the
    // final res.stderr is never filled in. Losing the marker made a capped
    // fallback silently skip its hidden/excluded filtering (issue #578).
    let stderrText = ''
    let walked = false
    let res = { code: 0, signal: null, stdout: '', stderr: '' }
    if (posixExecCapable(pool)) {
      try {
        res = await pool.exec(rgScript, {
          timeoutMs: Math.min(timeoutMs, 600000),
          signal: combined,
          onData: (channel, chunk) => {
            if (channel === 'stdout') consume(chunk)
            else if (channel === 'stderr' && stderrText.length < 4096) stderrText += Buffer.from(chunk).toString('utf8')
          },
        })
      } catch (error) {
        // A backstop that rejects on abort is fine once the cap already fired.
        if (!(capped && stop.signal.aborted)) throw error
        res = { code: null, signal: 'ABORTED', stdout: '', stderr: '' }
      }
    } else {
      // Windows without a POSIX exec shell: enumerate over SFTP with the same
      // caps and filters (issue #578). `find` does not exist there at all, and
      // cmd.exe/PowerShell parse the POSIX script as a syntax error.
      walked = true
      if (await walkRemoteFiles(sftp, root, {
        deadline: Date.now() + Math.min(timeoutMs, 600000),
        includeHidden,
        excluded,
        signal: combined,
        stop,
        admit,
      })) capped = true
    }
    if (!capped) {
      if (signal && signal.aborted) throwIfAborted(signal)
      if (stop.signal.aborted) throw searchFailed('workspace file search was aborted')
      if (res.signal === 'ABORTED') {
        if (signal && signal.aborted) throwIfAborted(signal)
        if (!stop.signal.aborted) throw searchFailed('workspace file search was aborted')
      }
      if (res.signal === 'TIMEOUT') throw searchFailed(`workspace file search timed out after ${timeoutMs}ms`)
      if (streamed) {
        pending += decoder.decode()
        if (pending) admit(pending)
      } else {
        // Older adapters (and the unit harness) hand back buffered stdout and
        // never tap onData; accept the same two separators there.
        for (const record of String(res.stdout || '').split(/\r?\n|\u0000/)) {
          if (!admit(record)) break
        }
      }
      if (res.code !== null && res.code !== 0 && res.code !== 1 && res.code !== 2) {
        throw searchFailed(`workspace file search failed (exit ${res.code}): ${String(res.stderr || '').trim().slice(0, 200)}`)
      }
    }
    const fallback = walked || /DSH_REMOTE_SEARCH_FALLBACK/.test(stderrText || String(res.stderr || ''))
    const incomplete = capped || res.code === 2 || (fallback && respectGitignore)

    const needle = query.toLowerCase()
    const byPath = query.includes('/')
    const entries = new Map()
    const isHidden = (path) => path.split('/').some((part) => part.startsWith('.'))
    const isExcluded = (path) => excluded.some((p) => path === p || path.startsWith(p + '/'))
    for (const record of records) {
      // rg and find both print paths relative to the root we cd into; other
      // adapters may hand back absolute or './'-prefixed ones. The ancestor
      // walk below must never see a leading slash (lastIndexOf('/', 0) would
      // keep returning 0 and loop forever).
      const cleaned = record.replace(/^\.\//, '').trim()
      if (!cleaned) continue
      const relative = cleaned.startsWith(root + '/') ? cleaned.slice(root.length + 1) : cleaned
      if (!relative) continue
      // rg applied --hidden/--glob itself; only the find fallback needs the
      // local filter (it cannot express those flags portably).
      if (fallback && ((!includeHidden && isHidden(relative)) || isExcluded(relative))) continue
      entries.set(relative, { path: relative, type: 'file' })
      let end = relative.lastIndexOf('/')
      while (end > 0) {
        entries.set(relative.slice(0, end), { path: relative.slice(0, end), type: 'directory' })
        end = relative.lastIndexOf('/', end - 1)
      }
    }
    const matches = [...entries.values()].filter((entry) => {
      const candidate = byPath ? entry.path : entry.path.slice(entry.path.lastIndexOf('/') + 1)
      return candidate.toLowerCase().includes(needle)
    }).sort((a, b) => {
      const da = a.path.split('/').length, db = b.path.split('/').length
      return da !== db ? da - db : (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    })
    return {
      matches: matches.slice(0, maxResults),
      truncated: matches.length > maxResults,
      incomplete,
    }
  },
}

/** Methods wrapped, and the wire's positional arguments after the scope. */
const WRAPPED_METHODS = ['read', 'readBytes', 'stat', 'list', 'search', 'changes']

/**
 * Wrap the core `workspaceFiles` service so mirror sessions are served from
 * their remote origin. Inert (returns a no-op handle) when the service is
 * absent or exposes none of the expected methods — a composition without the
 * file service keeps whatever behavior it already had.
 *
 * @param {object} ctx - host plugin context.
 * @param {object} opts
 * @param {(local: string) => {mirrorDir: string|null, remotePath: string, machine: object|null}} opts.resolveBinding
 * @param {(machine: object) => object} opts.poolForMachine
 * @param {object} [opts.logger]
 * @returns {{dispose: () => void}}
 */
export function installWorkspaceFilesRemote(ctx, opts = {}) {
  const { resolveBinding, poolForMachine, logger } = opts
  const noop = { dispose() {} }
  if (typeof ctx?.inject !== 'function' || typeof resolveBinding !== 'function' || typeof poolForMachine !== 'function') return noop
  let installed = null
  let unregistered = false
  let warnedUnknownScope = false
  const warnUnknownScope = (scope) => {
    if (warnedUnknownScope) return
    warnedUnknownScope = true
    const keys = Object.keys(scope || {}).join(', ')
    const msg = `[dsh-remote] workspaceFiles received an unrecognized WorkspaceFileScope shape (keys: ${keys || 'none'}); remote file routing skipped.`
    if (typeof logger?.warn === 'function') logger.warn(msg)
    else console.warn(msg)
  }
  ctx.inject(['workspaceFiles'], (scope) => {
    const service = typeof scope?.get === 'function' ? scope.get('workspaceFiles') : scope?.workspaceFiles
    if (!service || typeof service !== 'object' || unregistered) return
    const wrapped = new Map()
    for (const name of WRAPPED_METHODS) {
      const original = service[name]
      if (typeof original !== 'function') continue
      const hadOwn = Object.hasOwn(service, name)
      const routed = (...args) => routeRemote(name, service, original, args, { resolveBinding, poolForMachine, warnUnknownScope })
      try {
        service[name] = routed
        wrapped.set(name, { original, routed, hadOwn })
      } catch {
        // A frozen or readonly service face (an older host build): leave it be.
      }
    }
    if (!wrapped.size) return
    const restore = () => {
      for (const [name, { original, routed, hadOwn }] of wrapped) {
        if (service[name] !== routed) continue // someone else replaced it; theirs wins
        if (hadOwn) service[name] = original
        else delete service[name]
      }
      wrapped.clear()
    }
    const registration = { restore }
    installed = registration
    if (typeof scope.effect === 'function') {
      // cordis runs an effect body immediately and keeps its RETURN VALUE as
      // the disposer. Running restore() in the body undid every wrapper in the
      // same tick, so the seam never actually served a mirror session.
      scope.effect(() => () => {
        // Issue #578: this disposer also runs when the service RESTARTS (its
        // fiber unloading). Treating that as permanent unregistration left the
        // replacement instance unwrapped, so mirror sessions went back to the
        // stale local mirror. Restore only THIS instance; the inject callback
        // re-runs for the new service. `unregistered` stays reserved for the
        // plugin's own dispose() below.
        if (installed === registration) installed = null
        restore()
      })
    }
  })
  return {
    dispose() {
      unregistered = true
      if (installed) installed.restore()
      installed = null
    },
  }
}

// A Windows mirror identifies the host filesystem even in a browser running
// elsewhere. Only a POSIX remote makes a drive or UNC address unambiguous.
// Match remotePathForCoreAddress in the classic client before attempting SSH.
function windowsFileRoute(binding, value) {
  if (typeof value !== 'string' || value.includes(NUL)) return null
  if (!/^\/(?!\/|[a-z]:[\\/])/i.test(binding.remotePath)) return null
  if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(binding.mirrorDir)) return null
  let local
  if (/^\/?[a-z]:[\\/]/i.test(value)) local = value.replace(/^\//, '')
  else if (/^[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+/.test(value)) local = value.replaceAll('/', '\\')
  else return null
  const rel = win32.relative(binding.mirrorDir, local)
  if (win32.isAbsolute(rel) || rel === '..' || rel.startsWith('..\\')) return { local }
  return { remote: joinRemoteRel(binding.remotePath, rel) }
}

// Keep this synchronous: changes() returns an AsyncIterable, not a Promise.
function routeRemote(name, service, original, args, deps) {
  const location = isWorkspaceLocation(args[1]) ? args[1] : null
  const rawPath = location ? location.path : args[1]
  if (name === 'changes' && (typeof rawPath !== 'string' || !/^(?:\/[a-z]:[\\/]|\/\/)/i.test(rawPath))) {
    return Reflect.apply(original, service, args)
  }
  // DSH resolves a relative byte resource on the host of its absolute base file.
  const hasBase = name === 'readBytes' && args[2]?.baseFile !== undefined
  const target = hasBase && location ? { ...location, path: args[2].baseFile } : location
  const binding = bindingOf(deps.resolveBinding, args[0], target, deps.warnUnknownScope)
  if (!binding) return Reflect.apply(original, service, args)
  if (name === 'search') {
    if (location) {
      const route = windowsFileRoute(binding, location.path)
      if (route?.local) return Reflect.apply(original, service, args)
      const searchPath = route?.remote ?? location.path
      return remoteImpl.search(binding, [args[2], args[3], searchPath], service, deps)
    }
    return remoteImpl.search(binding, args.slice(1), service, deps)
  }

  // A relative resource (for example an image in Markdown) belongs to its
  // base document. Let the owning backend validate the path and apply caps.
  const route = windowsFileRoute(binding, hasBase ? args[2].baseFile : rawPath)
  if (route) {
    const path = route.local ?? route.remote
    if (hasBase) args[2] = { ...args[2], baseFile: path }
    else if (name !== 'changes' || route.local) {
      args[1] = location ? { ...location, path } : path
    }
  }
  if (route?.local || name === 'changes') return Reflect.apply(original, service, args)
  const forwardedArgs = location ? [args[1].path, ...args.slice(2)] : args.slice(1)
  return remoteImpl[name](binding, forwardedArgs, service, deps)
}
