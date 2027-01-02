// Sidebar file routes: /ls /read /write /fs.
//
// Machine-scoped callers (workspace picker, settings) omit sessionId and use
// the active-machine pool. Session-scoped callers (explorer / file tab) MUST
// pass sessionId (or local=mirror cwd); those requests resolve through the
// same mirror binding as rw_* tools and never fall back to the active machine.
// URLSearchParams already decodes query paths. Another decoding pass corrupts
// literal percent characters and names containing sequences such as `%2F`.
import { mkdirSync, existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { mirrorDownloadTarget, assertDownloadHasNoSymlinks } from './mirror-paths.js'
export { mirrorDownloadTarget } from './mirror-paths.js'
import { createLocalCopyRoutes, localCopyInfo } from './local-copy.js'
import {
  normalizeRemotePath, joinRemotePath, remoteDirname, mkdirRemoteDirs, toDisplayPath, shq,
} from './paths.js'
import { requestSessionHint } from './binding.js'
import { captureRemoteFile, atomicRemoteWrite, remoteRevision, missingRemoteFile } from './remote-write.js'
import { listDirStructured, listRemoteDrives, removeRemoteTree, previewRemoteFile, resolveRemoteWriteEncoding } from './remote-fs.js'
import { detectTextMeta } from './text-edit.js'
import { encodeForTarget, lossyEncodingError, readTextBuffer } from './text-encoding.js'

/** Explicit `encoding` request field; empty/`auto` means detect. */
function requestEncoding(body) {
  const raw = body && body.encoding != null ? String(body.encoding).trim() : ''
  return !raw || /^auto$/i.test(raw) ? undefined : raw
}

function requestBom(body) {
  return body && typeof body.bom === 'boolean' ? body.bom : undefined
}

function encodeOrThrow(content, target) {
  const encoded = encodeForTarget(content, target)
  if (!encoded.ok) throw lossyEncodingError(target.encoding)
  return encoded
}

/**
 * RFC 6266/5987 attachment header: an ASCII fallback plus the UTF-8 name, so a
 * file called `报告 2026.pdf` keeps its name in every browser while a quote or a
 * CR/LF inside the path can never break out of the header.
 */
function contentDisposition(name) {
  const raw = String(name || 'download')
  const ascii = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  const encoded = encodeURIComponent(raw).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** Resolve once the response can take more bytes, or reject when the client left. */
function responseDrained(res) {
  // A client can abort between two chunks. The response is already
  // destroyed/closed then, so no 'drain'/'close'/'error' will ever follow and
  // this promise would stay pending forever, keeping the in-flight 1 MiB
  // chunk (and the SFTP handle) alive long after the browser left.
  if (res.destroyed || res.closed || res.writableEnded) {
    return Promise.reject(Object.assign(new Error('download aborted by the client'), { code: 'CLIENT_GONE' }))
  }
  return new Promise((resolve, reject) => {
    const done = (err) => {
      res.removeListener('drain', ok)
      res.removeListener('close', closed)
      res.removeListener('error', fail)
      if (err) reject(err)
      else resolve()
    }
    const ok = () => done()
    const closed = () => done(Object.assign(new Error('download aborted by the client'), { code: 'CLIENT_GONE' }))
    const fail = (err) => done(err)
    res.once('drain', ok)
    res.once('close', closed)
    res.once('error', fail)
  })
}

// The SFTP surface exposes no read stream. Read one 1 MiB range at a time
// so both response transports can drive reads with their own backpressure.
async function downloadStat(sftp, file) {
  try {
    return await (typeof sftp.lstat === 'function' ? sftp.lstat(file) : sftp.stat(file))
  } catch (error) {
    if (missingRemoteFile(error)) return null
    throw error
  }
}

async function* downloadChunks(sftp, remotePath, size, verifySize) {
  const CHUNK = 1024 * 1024
  if (typeof sftp.readPartial !== 'function') {
    // Surface without bounded reads (tests, older adapters): one full read is
    // still better than fastGet, which would park the bytes on the host's disk.
    const buf = await sftp.readFile(remotePath)
    if (verifySize && (buf?.length || 0) !== size) throw new Error('file size changed during download')
    if (buf && buf.length) yield buf
    return
  }
  let offset = 0
  while (offset < size) {
    const buf = await sftp.readPartial(remotePath, offset, Math.min(CHUNK, size - offset))
    if (!buf || !buf.length) break
    offset += buf.length
    yield buf
  }
  if (verifySize && offset !== size) throw new Error('file size changed during download')
}

async function streamFileToResponse(sftp, remotePath, size, res) {
  const waitForDrain = typeof sftp.readPartial === 'function'
  // The response already carries Content-Length: a remote file that shrank
  // mid-download must ABORT the response, not end it silently short.
  for await (const buf of downloadChunks(sftp, remotePath, size, true)) {
    if (!res.write(buf) && waitForDrain) await responseDrained(res)
  }
  res.end()
}

function listingMachine(b) {
  const target = b.pool.config || {}
  return {
    host: String(target.host || b.host || ''),
    port: Number(target.port) || Number(b.port) || 22,
    username: String(target.username || b.username || ''),
  }
}

export function createFsRoutes({
  sendJson,
  readBody,
  resolveRequestBinding,
  audit,
  config,
  mirrorDirFor,
  ensureBoundMirror,
  onRemoteMutation = () => {},
  openLocalPath,
  mirrorRoot,
}) {
  const bindOrReply = async (req, res, body = {}) => {
    try {
      return await resolveRequestBinding(req, body)
    } catch (err) {
      sendJson(res, (err && err.httpStatus) || 500, { ok: false, error: String((err && err.message) || err) })
      return null
    }
  }

  const checkExpectedRevision = (body, snapshot, local = false) => {
    if (body.expectedRevision != null) {
      if (typeof body.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedRevision)) {
        throw Object.assign(new Error('expectedRevision must be a SHA-256 revision returned by a complete file preview'), { httpStatus: 400 })
      }
      if (!snapshot.stat || !snapshot.bytes || remoteRevision(snapshot.bytes) !== body.expectedRevision) {
        throw Object.assign(new Error(local ? '本地文件已变化，已放弃保存。请重新读取并比较后重试。' : '远端文件已变化，已放弃保存。请重新读取并比较后重试。'), { httpStatus: 409, code: 'REMOTE_FILE_CONFLICT' })
      }
    }
    if (body.expectedMtime != null) {
      if (!Number.isFinite(Number(body.expectedMtime))) throw Object.assign(new Error('expectedMtime must be a finite timestamp'), { httpStatus: 400 })
      if (!snapshot.stat || snapshot.stat.mtime !== Number(body.expectedMtime)) {
        throw Object.assign(new Error(local ? '本地文件已变化，已放弃保存。请重新读取并比较后重试。' : '远端文件已变化，已放弃保存。请重新读取并比较后重试。'), { httpStatus: 409, code: 'REMOTE_FILE_CONFLICT' })
      }
    }
  }

  return [
    ...createLocalCopyRoutes({ sendJson, readBody, resolveRequestBinding, config, audit, onRemoteMutation }),
    {
      kind: 'exact',
      path: '/dsh-remote/ls',
      handler: async (req, res) => {
        try {
          // A POST body counts. This route used to read the session hint from the
          // QUERY STRING only, so `POST /ls {sessionId}` silently listed the ACTIVE
          // machine instead of the caller's — the wrong-host hazard issue #25 is
          // about, reachable through the API even though the browser always uses
          // GET. `/read`, `/write` and `/fs` already honoured the body; now this one
          // does too, and `path` may come from either place.
          let body = {}
          if (req.method === 'POST') {
            const raw = await readBody(req)
            try { body = JSON.parse(raw || '{}') } catch { body = {} }
          }
          const hint = requestSessionHint(req, body)
          const b = await bindOrReply(req, res, { ...body, ...hint })
          if (!b) return
          // Identity echo (external-switch defense): name the machine this
          // listing is answered for, straight from the pool's target — the
          // picker validates every listing against the machine it INTENDED and
          // re-switches on mismatch (the settings page can change the active
          // machine under a memoized picker).
          // Read it AFTER every await below: a concurrent /current switch moves
          // the ACTIVE pool's target, and stamping the new host's listing with
          // the OLD identity is exactly the mismatch this echo must expose.
          let machine = listingMachine(b)
          await b.pool.detect()
          machine = listingMachine(b)
          const q = new URL(req.url, 'http://localhost').searchParams
          const raw = q.get('path')
            ? q.get('path')
            : (body.path ? String(body.path) : (b.ws || ''))
          const canon = normalizeRemotePath(raw)
          const win = b.pool.platform === 'windows'
          if (!b.local && (canon === '/' || raw === '' || raw === '/')) {
            if (win || b.pool.platform !== 'posix') {
              const drives = await listRemoteDrives(b.pool)
              machine = listingMachine(b)
              if (drives.length) return sendJson(res, 200, { path: '', platform: 'windows', items: drives, bound: b.bound, machine })
            }
            if (win) return sendJson(res, 200, { path: '', platform: 'windows', items: [], bound: b.bound, machine })
          }
          const sftp = await b.pool.sftp()
          machine = listingMachine(b)
          const out = await listDirStructured(sftp, canon)
          const currentPlatform = b.pool.platform
          const items = out.items.map((it) => ({
            ...it,
            path: toDisplayPath(joinRemotePath(canon, it.name), currentPlatform),
          }))
          return sendJson(res, 200, {
            path: toDisplayPath(out.path, currentPlatform),
            platform: currentPlatform === 'windows' ? 'windows' : 'posix',
            items,
            missing: !!out.missing,
            bound: b.bound,
            machine,
          })
        } catch (err) {
          return sendJson(res, err.httpStatus || 500, { error: String((err && err.message) || err) })
        }
      },
    },
    {
      // Bytes for the machine running the BROWSER, not for the harness host.
      //
      // `fs op=download` writes the file into the DSH host's local mirror, which
      // is the wrong machine as soon as the page is opened from another desktop:
      // the file lands next to the harness and the browser is handed a path. This
      // route answers the bytes themselves — GET, so the browser's own download
      // manager owns progress, resume and cancel.
      //
      // The binding is the usual session one (query `sessionId`, plus
      // `workspace=local` for a local workspace) and resolveWorkbenchBinding
      // fences this route like /read, so a click in one session's explorer can
      // never pull a file from another session's host, nor read outside a local
      // workspace's root.
      kind: 'exact',
      path: '/dsh-remote/download',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        let streaming = false
        try {
          const q = new URL(req.url, 'http://localhost').searchParams
          const requested = q.get('path') || ''
          if (!requested) return sendJson(res, 400, { ok: false, error: 'path is required' })
          const b = await bindOrReply(req, res, {})
          if (!b) return
          const p = normalizeRemotePath(requested)
          if (!p || p === '/') return sendJson(res, 400, { ok: false, error: 'path is required' })
          const sftp = await b.pool.sftp()
          const st = await downloadStat(sftp, p)
          if (!st) return sendJson(res, 404, { ok: false, error: 'not found' })
          if (st.isDirectory?.()) return sendJson(res, 400, { ok: false, error: 'download requires a file' })
          if (st.isSymbolicLink?.() || (typeof st.isFile === 'function' && !st.isFile())) {
            return sendJson(res, 415, { ok: false, error: 'download requires a regular file' })
          }
          const size = Number(st.size) || 0
          if (config.maxFileBytes > 0 && size > config.maxFileBytes) {
            return sendJson(res, 400, { ok: false, error: `file is ${size} bytes (over ${config.maxFileBytes} cap)` })
          }
          const name = String(p).split(/[\\/]/).filter(Boolean).pop() || 'download'
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('Content-Disposition', contentDisposition(name))
          res.setHeader('Content-Length', String(size))
          res.setHeader('Cache-Control', 'no-store')
          // Read by the UI to name the saved file: Content-Disposition parsing
          // differs per browser, a plain field does not.
          res.setHeader('X-Dsh-Download-Name', encodeURIComponent(name))
          if (!b.local) audit('download', `download ${p} (to browser)`, 0, b)
          // Fetch consumers can receive a body without Content-Length after
          // carrier forwarding. Explicitly fail if the file ends early.
          if (typeof res.stream === 'function') return res.stream(downloadChunks(sftp, p, size, true))
          streaming = true
          await streamFileToResponse(sftp, p, size, res)
        } catch (err) {
          if (streaming) { try { res.destroy(err) } catch { /* already gone */ } return }
          return sendJson(res, err.httpStatus || 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/read',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const q = new URL(req.url, 'http://localhost').searchParams
          let p = q.get('path') ? q.get('path') : ''
          let encoding = ''
          let maxBytes = 256 * 1024
          let body = {}
          if (req.method === 'POST') {
            body = JSON.parse((await readBody(req)) || '{}')
            if (!p) p = String(body.path || '')
            if (body.encoding != null) encoding = requestEncoding(body) || ''
            if (body.maxBytes) maxBytes = Number(body.maxBytes)
          }
          if (q.get('maxBytes')) maxBytes = Number(q.get('maxBytes'))
          if (!encoding && q.get('encoding') != null) encoding = requestEncoding({ encoding: q.get('encoding') }) || ''
          if (!p) return sendJson(res, 400, { ok: false, error: 'path is required' })
          const b = await bindOrReply(req, res, body)
          if (!b) return
          const target = normalizeRemotePath(p)
          let sftp
          try {
            sftp = await b.pool.sftp()
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: 'sftp unavailable: ' + ((err && err.message) || err) })
          }
          try {
            const preview = await previewRemoteFile(sftp, target, {
              maxBytes,
              explicitEncoding: encoding || undefined,
              encoding: config.encoding,
            })
            return sendJson(res, 200, preview)
          } catch (err) {
            if (missingRemoteFile(err)) {
              if (b.local) return sendJson(res, 404, { ok: false, source: 'local', path: target, code: 'LOCAL_FILE_NOT_FOUND', error: '本地项目中不存在此文件。' })
              const localCopy = await localCopyInfo(b, target)
              return sendJson(res, 404, { ok: false, source: 'remote', path: target,
                code: localCopy ? 'REMOTE_FILE_MISSING_LOCAL_COPY' : 'REMOTE_FILE_NOT_FOUND',
                error: localCopy ? '远端不存在此文件。本地镜像有同名副本，但尚未确认上传；可只读查看后显式上传。' : '远端不存在此文件。',
                ...(localCopy ? { localCopy } : {}),
              })
            }
            return sendJson(res, err.httpStatus || 500, { ok: false, error: 'read failed: ' + ((err && err.message) || err), ...(err.code ? { code: err.code } : {}) })
          }
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/write',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const body = JSON.parse((await readBody(req)) || '{}')
          const p = normalizeRemotePath(String(body.path || ''))
          if (!p || p === '/') return sendJson(res, 400, { ok: false, error: 'path is required' })
          const b = await bindOrReply(req, res, body)
          if (!b) return
          const sftp = await b.pool.sftp()
          const before = await captureRemoteFile(sftp, p, { read: body.expectedRevision != null, maxReadBytes: 2 * 1024 * 1024 })
          checkExpectedRevision(body, before, b.local)
          const targetEncoding = await resolveRemoteWriteEncoding({
            sftp, target: p, snapshot: before,
            explicitEncoding: requestEncoding(body), explicitBom: requestBom(body),
            fallbackEncoding: config.encoding,
          })
          const content = String(body.content ?? '')
          const encoded = encodeOrThrow(content, targetEncoding)
          const buf = encoded.bytes
          if (!before.stat) await mkdirRemoteDirs(sftp, remoteDirname(p))
          await atomicRemoteWrite(sftp, before, buf)
          if (!b.local) audit('write', `write ${p}`, 0, b)
          if (!b.local) onRemoteMutation()
          const st2 = await sftp.stat(p).catch(() => null)
          const { eol } = detectTextMeta(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content)
          return sendJson(res, 200, {
            ok: true, bytes: buf.byteLength, mtime: st2 ? st2.mtime : Math.floor(Date.now() / 1000),
            revision: remoteRevision(buf), encoding: encoded.encoding, bom: encoded.bom, eol,
          })
        } catch (err) {
          return sendJson(res, err.httpStatus || 500, { ok: false, error: String((err && err.message) || err), ...(err.code ? { code: err.code } : {}) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/fs',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const body = JSON.parse((await readBody(req)) || '{}')
          const op = String(body.op || '')
          const b = await bindOrReply(req, res, body)
          if (!b) return
          if (b.local && op === 'download') return sendJson(res, 400, { ok: false, error: 'Local files are already on this host; no mirror download is needed' })
          if (op === 'pickerMkdir') {
            const { parent, name, machine } = body
            if (b.local || typeof parent !== 'string' || !parent || /[\x00-\x1f]/.test(parent) ||
                typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || /[\\/\x00-\x1f]/.test(name)) {
              return sendJson(res, 400, { ok: false, error: 'Expected a remote parent and a single folder name' })
            }
            // Never replay a write against a different active machine, even if
            // settings changed while the user was entering the folder name.
            const current = listingMachine(b)
            if (!machine?.host || Object.keys(current).some(k => current[k] !== machine[k])) {
              return sendJson(res, 409, { ok: false, error: 'SSH target changed. Browse the directory again.' })
            }
            const windows = b.pool.platform === 'windows'
            if (windows ? !/^(?:[a-z]:[\\/]|\\\\)/i.test(parent) : !parent.startsWith('/')) {
              return sendJson(res, 400, { ok: false, error: 'Absolute directory required' })
            }
            const dest = windows ? joinRemotePath(parent, name) : parent.replace(/\/+$/, '') + '/' + name
            if (windows) {
              // Windows OpenSSH may use cmd or PowerShell; never send POSIX quoting there.
              const sftp = await b.pool.sftp()
              const connected = listingMachine(b)
              if (Object.keys(current).some(k => connected[k] !== current[k])) {
                return sendJson(res, 409, { ok: false, error: 'SSH target changed. Browse the directory again.' })
              }
              try { await sftp.mkdir(dest) } catch (err) {
                if (err.code === 3 || err.code === 11) {
                  return sendJson(res, err.code === 3 ? 403 : 409, { ok: false, error: String(err.message || err) })
                }
                throw err
              }
            } else {
              if (b.pool.platform !== 'posix') return sendJson(res, 409, { ok: false, error: 'Browse the SSH target again before creating a folder' })
              const result = await b.pool.exec(`mkdir -- ${shq(dest)}`, { timeoutMs: config.commandTimeoutMs || 20000 })
              if (result.code !== 0 || result.signal) {
                const error = String(result.stderr || '').trim() || `mkdir failed (${result.signal || result.code})`
                const status = /permission denied|operation not permitted/i.test(error) ? 403 : /file exists/i.test(error) ? 409 : 500
                return sendJson(res, status, { ok: false, error })
              }
            }
            audit('mkdir', `mkdir ${dest}`, 0, b)
            onRemoteMutation()
            return sendJson(res, 200, { ok: true, path: toDisplayPath(dest, b.pool.platform) })
          }
          if (op === 'revealLocal') {
            // Issue #207: "download to local mirror" used to end in a file the
            // user could not find — no path picker is involved by design, and
            // the explorer discarded the response entirely. The UI now offers
            // "show in folder", backed by this op. The target is ALWAYS fenced
            // to the plugin's own mirror tree; arbitrary local paths are
            // refused (this is not a file launcher).
            if (typeof openLocalPath !== 'function' || typeof mirrorRoot !== 'function') {
              return sendJson(res, 501, { ok: false, error: 'reveal is not available on this host' })
            }
            const resolved = path.resolve(String(body.path || ''))
            const rootDir = path.resolve(mirrorRoot())
            // `$DSH_HOME` itself may be a symlink or a junction (users relocate
            // ~/.dsh), so the mirror root and the path the client holds can be
            // two spellings of the SAME tree. Accept a target contained in
            // either spelling and walk symlinks against the pair that matched;
            // a path outside both is still refused, and a link below the
            // mirror is still refused (see assertDownloadHasNoSymlinks).
            const views = [{ root: rootDir, target: resolved }]
            try {
              const physicalRoot = realpathSync(rootDir)
              if (physicalRoot !== rootDir) {
                let physicalTarget = resolved
                try { physicalTarget = realpathSync(resolved) } catch { /* missing: 404 below */ }
                views.push({ root: physicalRoot, target: physicalTarget })
              }
            } catch { /* the mirror root does not exist yet → lexical fence only */ }
            const inside = views.find(({ root, target }) => {
              const rel = path.relative(root, target)
              return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
            })
            if (!inside) return sendJson(res, 400, { ok: false, error: 'revealLocal only accepts paths inside the local mirror tree' })
            assertDownloadHasNoSymlinks(inside.root, inside.target)
            if (!existsSync(inside.target)) return sendJson(res, 404, { ok: false, error: 'not found' })
            const r = await openLocalPath(inside.target, 'reveal')
            if (!r.ok) return sendJson(res, r.httpStatus || 500, { ok: false, error: r.error, path: inside.target })
            return sendJson(res, 200, { ok: true, path: inside.target, how: r.how })
          }
          const sftp = await b.pool.sftp()
          if (op === 'mkdir') {
            const p = normalizeRemotePath(String(body.path || ''))
            if (!p || p === '/') return sendJson(res, 400, { ok: false, error: 'path required' })
            if (b.local) await b.pool.mkdirTree(p)
            else await mkdirRemoteDirs(sftp, p)
            if (!b.local) audit('mkdir', `mkdir ${p}`, 0, b)
            if (!b.local) onRemoteMutation()
            return sendJson(res, 200, { ok: true })
          }
          if (op === 'rename') {
            if (![body.path, body.dest].every(v => typeof v === 'string' && v.trim())) {
              return sendJson(res, 400, { ok: false, error: 'path and dest required' })
            }
            // Validate emptiness without trimming meaningful filename spaces.
            const p = normalizeRemotePath(body.path)
            const d = normalizeRemotePath(body.dest)
            if (remoteDirname(p) === p || remoteDirname(d) === d) return sendJson(res, 400, { ok: false, error: 'path and dest required' })
            await sftp.rename(p, d)
            if (!b.local) audit('move', `move ${p} → ${d}`, 0, b)
            if (!b.local) onRemoteMutation()
            return sendJson(res, 200, { ok: true })
          }
          if (op === 'remove') {
            const p = normalizeRemotePath(String(body.path || ''))
            // A recursive remove must never target a filesystem root: POSIX '/'
            // (covered by remoteDirname too), a Windows drive ('C:\\'), or an
            // UNC share root ('\\\\server\\share'). `rename` already uses this
            // comparison; delete was the one place still allowing the root.
            if (!p || remoteDirname(p) === p) return sendJson(res, 400, { ok: false, error: 'path required' })
            const st = await sftp.lstat(p).catch(error => { if (missingRemoteFile(error)) return null; throw error })
            if (!st) return sendJson(res, 404, { ok: false, error: 'not found' })
            if (st.isDirectory?.()) {
              if (b.local) await b.pool.removeTree(p)
              else {
                const result = await removeRemoteTree(sftp, p)
                if (result.error) {
                  audit('remove', result.error, 1, b)
                  if (result.removed) onRemoteMutation()
                  return sendJson(res, result.failed ? 500 : 409, { ok: false, code: 'REMOTE_REMOVE_INCOMPLETE', ...result })
                }
              }
            } else {
              await sftp.unlink(p)
            }
            if (!b.local) audit('remove', `remove ${p}`, 0, b)
            if (!b.local) onRemoteMutation()
            return sendJson(res, 200, { ok: true })
          }
          if (op === 'write' || op === 'append') {
            const p = normalizeRemotePath(String(body.path || ''))
            if (!p || p === '/') return sendJson(res, 400, { ok: false, error: 'path required' })
            const before = await captureRemoteFile(sftp, p, {
              read: op === 'append' || body.expectedRevision != null,
              maxReadBytes: config.maxFileBytes > 0 ? Math.min(config.maxFileBytes, 2 * 1024 * 1024) : 2 * 1024 * 1024,
            })
            checkExpectedRevision(body, before, b.local)
            const targetEncoding = await resolveRemoteWriteEncoding({
              sftp, target: p, snapshot: before,
              explicitEncoding: requestEncoding(body), explicitBom: requestBom(body),
              fallbackEncoding: config.encoding,
            })
            let content = String(body.content ?? '')
            if (op === 'append' && before.bytes && before.bytes.length) {
              // Decode the existing bytes in the SAME encoding the combined
              // text will be written back with, so appending never mixes UTF-8
              // and GBK bytes inside one file.
              const existing = readTextBuffer(before.bytes, { explicitEncoding: targetEncoding.encoding, fallbackEncoding: config.encoding })
              content = existing.text + content
            }
            const encoded = encodeOrThrow(content, targetEncoding)
            const buf = encoded.bytes
            if (op === 'write' && !before.stat) await mkdirRemoteDirs(sftp, remoteDirname(p))
            await atomicRemoteWrite(sftp, before, buf)
            if (!b.local) audit(op, `${op} ${p}`, 0, b)
            if (!b.local) onRemoteMutation()
            const { eol } = detectTextMeta(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content)
            return sendJson(res, 200, {
              ok: true, bytes: buf.byteLength, revision: remoteRevision(buf),
              encoding: encoded.encoding, bom: encoded.bom, eol,
            })
          }
          if (op === 'download') {
            const p = normalizeRemotePath(String(body.path || ''))
            const ws = b.ws
            if (!p || p === '/') return sendJson(res, 400, { ok: false, error: 'path required' })
            if (!ws) return sendJson(res, 400, { ok: false, error: 'no remote workspace set' })
            const base = b.mirrorDir || mirrorDirFor(ws, b.host, b.username, b.port, b.alias)
            const target = mirrorDownloadTarget(base, ws, p)
            const st = await downloadStat(sftp, p)
            if (!st) return sendJson(res, 404, { ok: false, error: 'not found' })
            if (st.isDirectory?.()) return sendJson(res, 400, { ok: false, error: 'download requires a file' })
            if (st.isSymbolicLink?.() || (typeof st.isFile === 'function' && !st.isFile())) {
              return sendJson(res, 415, { ok: false, error: 'download requires a regular file' })
            }
            if (config.maxFileBytes > 0 && st.size > config.maxFileBytes) {
              return sendJson(res, 400, { ok: false, error: `file is ${st.size} bytes (over ${config.maxFileBytes} cap)` })
            }
            const mirror = b.bound ? base : ensureBoundMirror(ws, b)
            const local = mirror === base ? target : mirrorDownloadTarget(mirror, ws, p)
            assertDownloadHasNoSymlinks(mirror, local)
            mkdirSync(path.dirname(local), { recursive: true })
            await sftp.fastGet(p, local)
            if (!b.local) audit('download', `download ${p}`, 0, b)
            return sendJson(res, 200, { ok: true, bytes: st.size, local })
          }
          return sendJson(res, 400, { ok: false, error: 'unknown op' })
        } catch (err) {
          return sendJson(res, err.httpStatus || 500, { ok: false, error: String((err && err.message) || err), ...(err.code ? { code: err.code } : {}) })
        }
      },
    },
  ]
}
