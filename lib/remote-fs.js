// Shared remote SFTP helpers used by both rw_* tools and the sidebar HTTP routes.
import { joinRemotePath, normalizeRemotePath } from './paths.js'
import { detectTextMeta } from './text-edit.js'
import { remoteRevision } from './remote-write.js'
import {
  ENCODING_SAMPLE_BYTES, detectEncoding, readTextBuffer, isAutoEncoding, resolveWriteEncoding,
} from './text-encoding.js'

/** Structured listing: name + type + size + mtime + mode (SFTP protocol-level). */
export async function listDirStructured(sftp, p) {
  const target = normalizeRemotePath(p || '/')
  let list
  try {
    list = await sftp.readdir(target)
  } catch (err) {
    const msg = String((err && err.message) || err)
    if (/no such file|not found|does not exist|ENOENT/i.test(msg)) {
      return { path: target, items: [], missing: true }
    }
    throw new Error('browse failed: ' + msg)
  }
  const items = []
  const symIdx = []
  for (const e of list) {
    const name = String(e.filename)
    if (name === '.' || name === '..' || !name) continue
    const a = e.attrs || {}
    let type
    if (a.isSymbolicLink && a.isSymbolicLink()) {
      type = 'symlink'
      symIdx.push(items.length)
    } else if (a.isDirectory && a.isDirectory()) {
      type = 'dir'
    } else {
      type = 'file'
    }
    items.push({
      type,
      name,
      size: typeof a.size === 'number' ? a.size : 0,
      mtime: typeof a.mtime === 'number' ? a.mtime : 0,
      mode: typeof a.mode === 'number' ? a.mode.toString(8) : '',
    })
  }
  if (symIdx.length) {
    // Resolve what each symlink POINTS TO. This must be stat (follows links),
    // not lstat: lstat describes the link itself, so a symlink to a directory
    // was misclassified as 'file' and the workspace picker refused to enter
    // it (issue #59). A dangling link fails stat and degrades to 'file'.
    await Promise.all(symIdx.map(async (i) => {
      const full = joinRemotePath(target, items[i].name)
      try {
        const st = await sftp.stat(full)
        items[i].type = st && st.isDirectory && st.isDirectory() ? 'dir' : 'file'
        items[i].link = true
      } catch { items[i].type = 'file' /* dangling link: degrade to file */ }
    }))
  }
  return { path: target, items }
}

/** Windows drive letters as display-form dir entries ("This PC" root view). */
export async function listRemoteDrives(sshPool) {
  const letters = []
  const add = (values) => {
    for (const value of values) {
      const letter = String(value).toUpperCase()
      if (/^[A-Z]$/.test(letter) && !letters.includes(letter)) letters.push(letter)
    }
  }
  const timeoutMs = Math.min(Number(sshPool.config?.commandTimeoutMs) || 8000, 8000)
  // `fsutil fsinfo drives` is the authoritative native list (including drives
  // attached after the shell started); `ls -d /[a-z]` lists the drive roots a
  // POSIX-style shell has mounted (/c, /d, ...).
  const fsutil = async () => {
    const res = await sshPool.exec('cmd /c fsutil fsinfo drives', { timeoutMs })
    // A failed probe prints an error, not drives: only parse a successful one.
    if (res.code !== 0) return
    // fsutil prints e.g. "Drives: C:\ D:\ E:\". The label itself ends in `s:`,
    // so only a letter that STARTS a token may name a drive, or the English
    // output invents `S:\`.
    add([...String(res.stdout || '').matchAll(/(?:^|\s)([a-zA-Z]):\\?(?=\s|$)/g)].map((mm) => mm[1]))
  }
  // Mount-point probe: the drive roots a POSIX-style shell has mounted (/c, /d).
  const mounted = async () => {
    const res = await sshPool.exec('ls -d /[a-z] 2>/dev/null', { timeoutMs })
    if (res.code !== 0) return
    add(String(res.stdout || '').split(/\s+/).map((s) => s.replace(/^\/+|\/+$/g, '')))
  }
  // Execution order follows the shell. MSYS2 rewrites the `/c` switch of a
  // `cmd /c` call into a Windows path, so on a Git Bash remote that probe only
  // prints an error — text the old code parsed as the C: drive, which in turn
  // suppressed the fallback and lost every other drive. Ask the mounted roots
  // first there, and the native probe first on a native Windows shell. A probe
  // that fails (or throws) hands over to the next one.
  const nativeShell = sshPool.platform === 'windows' && (!sshPool.gitBashPath || !!sshPool.config?.persistentPowerShell)
  const probes = nativeShell ? [fsutil, mounted] : [mounted, fsutil]
  for (const probe of probes) {
    if (letters.length) break
    try { await probe() } catch { /* try the next probe */ }
  }
  return letters.sort().map((l) => ({ name: l + ':\\', path: l + ':\\', type: 'dir', drive: true, size: 0, mtime: 0 }))
}

/** Remove entries bottom-up, budgeting each file or directory once, including the root. */
export async function removeRemoteTree(sftp, p, maxEntries = 2000) {
  let visited = 0
  let removed = 0
  let failed = 0
  let limited = false
  let firstFailure = ''
  const recordFailure = (op, target, error) => {
    failed++
    firstFailure ||= `${op} ${target} (${error?.message || error})`
    return false
  }
  const remove = async (op, target) => {
    try {
      await sftp[op](target)
      removed++
      return true
    } catch (error) {
      return recordFailure(op, target, error)
    }
  }
  const walk = async (target, isDirectory) => {
    if (visited >= maxEntries) {
      limited = true
      return false
    }
    visited++
    if (!isDirectory) return remove('unlink', target)
    let entries
    try { entries = await sftp.readdir(target) }
    catch (error) { return recordFailure('readdir', target, error) }
    let complete = true
    for (const { filename, attrs } of entries) {
      if (!filename || filename === '.' || filename === '..') continue
      if (!await walk(joinRemotePath(target, filename), attrs?.isDirectory?.())) complete = false
      if (limited) break
    }
    // An unfinished child already accounts for the failure or limit on this branch.
    return complete && remove('rmdir', target)
  }
  const complete = await walk(p, true)
  const reasons = []
  if (limited) reasons.push(`reached the ${maxEntries}-entry limit`)
  if (failed) reasons.push(`${failed} SFTP ${failed === 1 ? 'operation' : 'operations'} failed. First failure was ${firstFailure}`)
  const error = complete ? null : `incomplete removal of ${p} after removing ${removed} ${removed === 1 ? 'entry' : 'entries'}. ${reasons.join('. ')}`
  return { removed, failed, limited, error }
}

/** MIME types for image formats the preview panel can render inline. */
const IMAGE_MIME_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
}

/**
 * Bounded head sample for encoding detection when the full bytes were not
 * captured (no expectedRevision, or larger than the capture cap). A UTF-16 BOM
 * / GBK character at the cut is handled by the detector's truncated mode.
 */
export async function readRemoteEncodingSample(sftp, target, stat, max = ENCODING_SAMPLE_BYTES) {
  if (typeof sftp.readPartial === 'function') {
    const raw = await sftp.readPartial(target, 0, max + 1)
    let buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || [])
    const truncated = buf.length > max || Number(stat?.size || 0) > max
    if (buf.length > max) buf = buf.subarray(0, max)
    return { bytes: buf, truncated }
  }
  const raw = await sftp.readFile(target)
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || [])
  const truncated = buf.length > max || Number(stat?.size || 0) > max
  return { bytes: truncated ? buf.subarray(0, max) : buf, truncated }
}

/**
 * Shared save-encoding decision for the HTTP routes and rw_* tools: explicit
 * request wins, an existing file keeps its detected encoding, a new file uses
 * the configured non-auto encoding or UTF-8, and an undecodable existing file
 * is refused instead of silently rewritten.
 */
export async function resolveRemoteWriteEncoding({
  sftp, target, snapshot, explicitEncoding, explicitBom, fallbackEncoding = 'utf-8',
}) {
  if (explicitEncoding) {
    return resolveWriteEncoding({
      explicitEncoding, explicitBom, isNew: !snapshot.stat,
    })
  }
  if (!snapshot.stat) {
    return resolveWriteEncoding({ isNew: true, fallbackEncoding })
  }
  if (!isAutoEncoding(fallbackEncoding)) {
    return resolveWriteEncoding({ fallbackEncoding, existingBytes: snapshot.bytes, isNew: false })
  }
  const sample = snapshot.bytes
    ? { bytes: snapshot.bytes, truncated: false }
    : await readRemoteEncodingSample(sftp, target, snapshot.stat)
  return resolveWriteEncoding({
    existingBytes: sample.bytes, existingTruncated: sample.truncated, fallbackEncoding,
  })
}

/**
 * Read a remote file for the sidebar/editor. Oversized files use a range read
 * (`readPartial`) so we never `fastGet` the whole blob onto disk.
 *
 * Images are the exception (issue #66): a PREFIX of an image is a broken
 * picture, not a preview, so for a recognised image extension the caller's
 * text-oriented cap is skipped and the file is read whole up to the hard 2MB
 * ceiling; the panel renders it inline as `<img src="data:…">`. An image past
 * the ceiling degrades to the plain binary stub + download button rather than
 * shipping a guaranteed-broken half render. (`<img>` is also the safe sink
 * for SVG: unlike inline markup it cannot run the file's scripts.)
 */
export async function previewRemoteFile(sftp, target, opts = {}) {
  const {
    maxBytes = 256 * 1024,
    encoding = 'utf-8',
    explicitEncoding,
    defaultEncoding,
  } = opts
  // `explicitEncoding` is a user/request choice (query/body). The legacy
  // `encoding` option remains an explicit override when it names a non-UTF-8
  // encoding; plain UTF-8 is the auto-detect default.
  const explicit = explicitEncoding || (!isAutoEncoding(encoding) ? encoding : undefined)
  const fallbackEncoding = defaultEncoding || encoding || 'utf-8'
  const hardCap = 2 * 1024 * 1024
  const name = String(target).split(/[\\/]/).pop() || ''
  // Only a real `.ext` suffix names a format: a file literally called `png` has
  // no extension and must not be rendered as an image (issue #574).
  const dot = name.lastIndexOf('.')
  const imageMime = dot > 0 ? IMAGE_MIME_TYPES[name.slice(dot + 1).toLowerCase()] : undefined
  const cap = imageMime ? hardCap : Math.min(Math.max(Number(maxBytes) || 256 * 1024, 1024), hardCap)
  const st = await sftp.stat(target)
  // FIFOs, devices and sockets have no end: a read sized from stat() blocks the
  // shared sftp-server until the channel is declared dead. Refuse anything that
  // is not a regular file before opening a read handle (issue #574).
  if (st && typeof st.isFile === 'function' && !st.isFile()) throw Object.assign(new Error('Only regular files can be previewed'), { httpStatus: 415 })
  const mtime = st && typeof st.mtime === 'number' ? st.mtime : 0
  const size = st && typeof st.size === 'number' ? st.size : 0
  const mode = st && typeof st.mode === 'number' ? st.mode : null
  // Mode bits are only a hint (root/ACLs can still deny or allow writes), but a
  // file with no write bit at all should not offer encoding conversion saves.
  const readOnly = mode !== null && (mode & 0o222) === 0
  let buf
  let truncated = false
  if (typeof sftp.readPartial === 'function') {
    // Always bounded, even when stat() calls the file small: stat is a hint, and
    // `/dev/zero` or a growing file is unbounded. One byte past the cap also
    // reveals growth that stat() missed.
    const raw = await sftp.readPartial(target, 0, cap + 1)
    buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    if (buf.length > cap) { truncated = true; buf = buf.subarray(0, cap) }
    else if (size > cap) truncated = true
  } else if (size > cap) {
    truncated = true
    const full = await sftp.readFile(target)
    buf = full.subarray(0, cap)
  } else {
    buf = await sftp.readFile(target)
  }
  if (imageMime && !truncated) {
    return { ok: true, binary: false, image: true, mime: imageMime, content: buf.toString('base64'), truncated, size, mtime }
  }
  const detection = detectEncoding(buf, { truncated })
  if (detection.binary) {
    return {
      ok: true, binary: true, size, mtime,
      head: buf.slice(0, Math.min(buf.length, 4096)).toString('base64'),
      truncated,
    }
  }
  // Decode using an explicit choice when supplied, otherwise auto-detect the
  // file's own encoding (UTF-8 / UTF-8 BOM / GBK / GB18030 / UTF-16 BOM).
  // The BOM is returned as metadata and never leaks into the displayed text.
  const decoded = readTextBuffer(buf, { explicitEncoding: explicit, fallbackEncoding, truncated, detection })
  const text = decoded.text
  // Empty/no-newline files default to LF for future edits. A bare CR is kept
  // in the conservative 'mixed' bucket: clients must not rewrite it silently.
  // One implementation, shared with the rw_read_file/rw_edit tools, so the
  // model and the editor are never told different things about a file.
  const { eol } = detectTextMeta(text)
  let content = text.replace(/\r\n/g, '\n')
  if (!truncated && content.length > cap) {
    truncated = true
    content = content.slice(0, cap)
  }
  if (truncated) content += `\n…[truncated: ${Math.max(0, size - cap)} more bytes]`
  return {
    ok: true, binary: false, content, truncated, size, mtime,
    encoding: decoded.encoding, bom: decoded.bom,
    ...(decoded.decodeLossy ? { decodeLossy: true } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    ...(!truncated ? { revision: remoteRevision(buf), eol } : {}),
  }
}
