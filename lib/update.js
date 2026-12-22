// dsh-remote — self-update support.
//
// dsh-remote is a zero-build plugin: the host half (lib/index.js) is loaded
// straight from the installed package, so "updating" = replacing the package
// files with the newer npm tarball. This module owns the version check and the
// tarball apply:
//
//   • fetchLatestVersion() — query npm latest, falling back to an official stable GitHub release;
//   • applyUpdate() — download the tarball, extract package/{lib,package.json,
//     cordis.patch.yml} with a minimal tar reader, verify the version, then
//     replace the installed files atomically (temp file + rename, never a
//     half-written lib/*.js) and remove managed files the new tarball dropped,
//     so the tree ends up exactly what shipped. A failure rolls back EVERY
//     file it touched — the tree is always fully old or fully new, never
//     half-applied (the #164 promise, completed). A `.dsh-remote-updated`
//     marker records the version that landed; the host half removes it once
//     that version is the code it is actually running (see LOADED_VERSION), so
//     the marker means "restart still required" rather than "an update once
//     happened".
//   • reloadSelf() — swap the RUNNING host half to the code now on disk: drop
//     Node's module caches for this package's own files, then dispose + re-init
//     the loader entry so apply() runs again from the fresh module. Without it
//     an update only takes effect on the next process start, which is what left
//     the served client half newer than the loaded host half.
//
// Every failure aborts without touching the installed files (a bad download or
// a version mismatch must never break the running plugin).

import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib'
// Update-only proxy support uses builtins so partial-install self-healing
// never needs to import an unavailable package or missing sibling module.
const CAP = 32 * 1024 * 1024

export function updateProxyFor(url, env = process.env) {
  const target = new URL(url)
  const bypass = env.no_proxy ?? env.NO_PROXY ?? ''
  const host = target.hostname.toLowerCase()
  for (const item of bypass.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)) {
    if (item === '*') return ''
    const match = /^(.*?)(?::(\d+))?$/.exec(item)
    if (match[2] && match[2] !== (target.port || '443')) continue
    const domain = match[1].replace(/^\*?\./, '')
    if (host === domain || host.endsWith('.' + domain)) return ''
  }
  return env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || ''
}

export async function requestThroughProxy(url, options, proxyUrl) {
  const target = new URL(url), proxy = new URL(proxyUrl)
  if (target.protocol !== 'https:' || !['http:', 'https:'].includes(proxy.protocol)) throw new Error('Update HTTPS proxy must use http:// or https://')
  if (options.signal?.aborted) throw new DOMException('Update request aborted', 'AbortError')
  return new Promise((resolve, reject) => {
    let socket, secure, request, agent, done = false
    const cleanup = () => { options.signal?.removeEventListener('abort', abort); agent?.destroy(); request?.destroy(); secure?.destroy(); socket?.destroy(); tunnel.destroy() }
    const fail = error => { if (done) return; done = true; cleanup(); reject(error) }
    const abort = () => fail(new DOMException('Update request aborted', 'AbortError'))
    const headers = { host: target.host }
    if (proxy.username || proxy.password) headers['proxy-authorization'] = 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')
    const transport = proxy.protocol === 'https:' ? https : http
    const tunnel = transport.request({ hostname: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), method: 'CONNECT', path: target.host.includes(':') ? target.host : target.host + ':443', headers })
    tunnel.on('error', fail)
    tunnel.on('connect', (response, connected, head) => {
      socket = connected
      if (response.statusCode !== 200) { fail(Object.assign(new Error('HTTPS proxy CONNECT returned HTTP ' + response.statusCode), { code: 'PROXY_HTTP_' + response.statusCode })); return }
      if (head.length) socket.unshift(head)
      secure = tls.connect({ socket, servername: target.hostname, ...(options.ca ? { ca: options.ca } : {}) })
      secure.on('error', fail)
      secure.once('secureConnect', () => {
        agent = new https.Agent({ keepAlive: false }); agent.createConnection = () => secure
        request = https.request(target, { method: options.method || 'GET', headers: options.headers, agent }, response => {
          const chunks = []; let size = 0
          response.on('error', fail)
          response.on('aborted', () => fail(new Error('Update response interrupted')))
          response.on('data', chunk => { size += chunk.length; if (size > CAP) fail(new Error('Update response exceeds size limit')); else chunks.push(chunk) })
          response.on('end', () => {
            if (done) return
            try {
              let bytes = Buffer.concat(chunks)
              const encoding = response.headers['content-encoding']
              if (encoding === 'gzip') bytes = gunzipSync(bytes, { maxOutputLength: CAP })
              else if (encoding === 'deflate') bytes = inflateSync(bytes, { maxOutputLength: CAP })
              else if (encoding === 'br') bytes = brotliDecompressSync(bytes, { maxOutputLength: CAP })
              done = true; cleanup()
              resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, headers: new Headers(response.headers), json: async () => JSON.parse(bytes.toString('utf8')), arrayBuffer: async () => bytes })
            } catch (error) { fail(error) }
          })
        })
        request.on('error', fail); request.end()
      })
    })
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort(); else tunnel.end()
  })
}

export async function fetchUpdate(url, options = {}, hops = 0) {
  const proxy = updateProxyFor(url)
  // Unit tests retain their injected global fetch and never contact production.
  if (!proxy || process.env.NODE_TEST_CONTEXT) return fetch(url, options)
  const response = await requestThroughProxy(url, options, proxy)
  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')) {
    if (hops >= 5) throw new Error('Too many update redirects')
    const next = new URL(response.headers.get('location'), url)
    if (next.protocol !== 'https:') throw new Error('Update redirect must retain HTTPS')
    const headers = new Headers(options.headers)
    if (next.origin !== new URL(url).origin) { headers.delete('authorization'); headers.delete('cookie') }
    return fetchUpdate(next.href, { ...options, headers: Object.fromEntries(headers) }, hops + 1)
  }
  return response
}

// Official release fallback only. Never install an unchecked mirror response.
const REPO = 'https://api.github.com/repos/flymysql/dsh-remote/releases/'
export const stableVersion = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
export async function fetchRelease(version, fetchImpl = fetchUpdate, timeoutMs = 8000) {
  if (version !== undefined && !stableVersion(version)) throw new Error('Invalid stable release version')
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchImpl(REPO + (version ? 'tags/v' + version : 'latest'), { signal: controller.signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-remote-updater' } })
    if (!response.ok) throw new Error('GitHub Release HTTP ' + response.status)
    const release = await response.json()
    const found = String(release?.tag_name || '').replace(/^v/, '')
    if (!stableVersion(found) || version && found !== version || release.draft !== false || release.prerelease !== false) throw new Error('GitHub Release is not the requested stable release')
    const filename = 'dsh-remote-' + found + '.tgz'
    const asset = release.assets?.find(a => a.name === filename && a.state === 'uploaded')
    if (!asset || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '') || !Number.isFinite(asset.size) || asset.size <= 0 || asset.size > 32 * 1024 * 1024) throw new Error('GitHub Release has no verified installation archive')
    return { version: found, source: 'github', url: 'https://github.com/flymysql/dsh-remote/releases/download/v' + found + '/' + filename, integrity: 'sha256-' + Buffer.from(asset.digest.slice(7), 'hex').toString('base64') }
  } finally { clearTimeout(timer) }
}

export async function downloadReleaseBytes(url, fetchImpl = fetchUpdate, timeoutMs = 60000) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { signal: controller.signal })
    if (!response.ok) throw new Error('download failed (HTTP ' + response.status + ')')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > 32 * 1024 * 1024) throw new Error('Update archive exceeds size limit')
    return bytes
  } finally { clearTimeout(timer) }
}

const NPM_PACKAGE = 'dsh-remote'
const REGISTRY_URL = 'https://registry.npmjs.org/' + NPM_PACKAGE + '/latest'

/** Absolute directory holding this plugin's installed files (lib/ + package.json). */
export function selfDir() {
  try {
    return path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  } catch {
    return path.dirname(path.dirname(process.argv[1] || ''))
  }
}

/**
 * 本插件是否装在 `node_modules` 之下（即真正的"安装副本"）。
 *
 * ★ 为什么必须有这道判断（实测依据，不是防御性猜测）：
 *   `selfDir()` 基于 `import.meta.url`，而 **Node 的 ESM 解析会对符号链接做
 *   realpath**（已实测：经由 symlink 导入时 `import.meta.url` 报告的是
 *   `/real/mod.mjs` 而不是 `/link/mod.mjs`）。于是当插件以 `link:` / 开发模式
 *   安装时，`selfDir()` 指向的是**用户的源码仓库**，而不是安装副本。
 *   一旦 `auto` 更新落地，`applyUpdate` 就会拿 npm 包覆盖那份源码
 *   （丢改动、脏工作树）。默认改成 `auto` 之后这个风险从"手点才触发"
 *   变成"自动发生"，所以在此拦下：不在 node_modules 下就不自更新。
 *
 * 代价：少数把插件放在非标准路径的部署不会被自动更新——他们仍可手动更新。
 * 这个方向的取舍是正确的：宁可少更新，也不能悄悄毁掉源码。
 * @param dir - 要判定的目录（默认本插件的 selfDir()）。
 */
export function isInstalledCopy(dir = selfDir()) {
  // 同时认 `/` 与 `\`：本函数要对两种平台的路径都给出正确答案，而调用方
  // （尤其测试）会传另一种分隔符的路径。先前只按 path.sep 切分，导致
  // 在 Linux 上判断 Windows 风格路径时误判为"非安装副本"（CI 直接红了）。
  const normalized = String(dir).replace(/\\/g, '/').toLowerCase()
  return normalized.includes('/node_modules/')
}

/** Read the installed package.json version; "0.0.0" when unreadable. */
export function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(selfDir(), 'package.json'), 'utf8'))
    return String(pkg.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

/** Version of the code this process actually loaded (snapshot at import time).
 *  `readVersion()` reads package.json from disk, so after an update lands it
 *  reports the NEW version while the running module is still the old one —
 *  comparing the two is the only way to tell "applied" from "active". */
export const LOADED_VERSION = readVersion()

/** Package version currently on disk (may be newer than {@link LOADED_VERSION}). */
export function diskVersion() {
  return readVersion()
}

/** Compare dotted versions; returns true when a > b. */
export function gtVersion(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] || 0
    const db = pb[i] || 0
    if (da !== db) return da > db
  }
  return false
}

/**
 * 查询 npm registry 的最新版本。
 *
 * 返回 `{ version }` 或 `{ error }`（**不再把一切失败压成 null**）。
 *
 * 为什么要区分失败原因：原先任何失败都返回 `null`，调用方只能笼统报
 * "无法连接 npm registry"。实测踩过：本机被 npm 限流（`/latest` 返回 **429**，
 * 而同一时刻 registry 根路径是 200、CI 从另一个出口 IP 也能正常取到），
 * 却被显示成"连不上"——把"等一下就好"误导成"网络坏了"。429/超时/离线
 * 三者的处置完全不同，必须让用户看到真实原因。
 * @param timeoutMs - 超时（看门狗只负责中止，不影响进程存活）。
 */
async function fetchNpmLatestVersion(timeoutMs = 8000, fetchImpl = fetchUpdate) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    // 纯看门狗：调用方并不 await 它，所以必须 unref，否则这一段超时窗口
    // 会拖住事件循环、让本该退出的短命进程（脚本、测试）多挂数秒。
    if (typeof timer.unref === 'function') timer.unref()
    let res
    try {
      res = await fetchImpl(REGISTRY_URL, { signal: controller.signal, headers: { accept: 'application/json' } })
      if (res.status === 429) {
        return { error: 'npm registry 限流（HTTP 429）——请求过于频繁，稍后会自动恢复', reason: 'rate-limited', status: 429 }
      }
      if (!res.ok) {
        return { error: `npm registry 返回 HTTP ${res.status}`, reason: 'http', status: res.status }
      }
      const data = await res.json().catch(error => { if (error?.name === 'AbortError') throw error; return null })
      const version = stableVersion(data?.version) ? data.version : null
      if (!version) return { error: 'npm registry 响应里没有可用的版本号', reason: 'malformed' }
      return { version }
    } finally { clearTimeout(timer) }
  } catch (err) {
    const aborted = err?.name === 'AbortError'
    return {
      error: aborted ? `连接 npm registry 超时（${timeoutMs}ms）` : '无法连接 npm registry',
      reason: aborted ? 'timeout' : 'network',
      ...((err?.cause?.code || err?.code) ? { networkCode: String(err.cause?.code || err.code) } : {}),
    }
  }
}

/** npm preferred; a registry outage does not disable official GitHub releases. */
export async function fetchLatestVersion(timeoutMs = 8000, { fetchImpl = fetchUpdate } = {}) {
  const primary = await fetchNpmLatestVersion(timeoutMs, fetchImpl)
  if (!primary.error) return primary
  try {
    const release = await fetchRelease(undefined, fetchImpl, timeoutMs)
    return { version: release.version, source: release.source }
  } catch (error) {
    return { ...primary, error: primary.error + (primary.networkCode ? '（' + primary.networkCode + '）' : '') + '；GitHub 备用来源也不可用', fallbackError: String(error.message || error) }
  }
}

/**
 * Fetch the npm metadata for one exact published version and return its
 * `dist.integrity` (issue #169) — the SRI string the registry itself computed
 * over the tarball bytes. This is the root of trust `applyUpdate` verifies
 * the downloaded bytes against: TLS protects the transport, not the content.
 *
 * @param {string} version - exact published version.
 * @param {Function} [fetchImpl] - fetch stand-in (tests inject here).
 * @param {number} [timeoutMs] - watchdog budget; the caller does not await the timer.
 * @returns {Promise<string>} the SRI string ("sha512-…").
 */
export async function fetchDistIntegrity(version, fetchImpl = fetchUpdate, timeoutMs = 15000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const res = await fetchImpl(`https://registry.npmjs.org/${NPM_PACKAGE}/${encodeURIComponent(version)}`, {
      signal: controller.signal,
      headers: { accept: 'application/vnd.npm.install-v1+json' },
    })
    if (!res.ok) throw new Error(`registry metadata returned HTTP ${res.status}`)
    const data = await res.json().catch(error => { if (error?.name === 'AbortError') throw error; return null })
    const integrity = data?.dist?.integrity
    if (typeof integrity !== 'string' || !/^(sha512|sha256)-[A-Za-z0-9+/=]+$/.test(integrity)) {
      throw new Error('registry metadata carries no usable dist.integrity')
    }
    return integrity
  } finally { clearTimeout(timer) }
}

/**
 * Verify downloaded bytes against an npm `dist.integrity` SRI string.
 * Throws (never returns false) so a mismatch aborts the update before the
 * tar is even gunzipped.
 * @param {Buffer} buf - the downloaded tarball bytes.
 * @param {string} integrity - SRI string from the registry metadata.
 */
export function assertIntegrity(buf, integrity) {
  const [alg, expected] = String(integrity || '').split('-')
  if ((alg !== 'sha512' && alg !== 'sha256') || !expected) {
    throw new Error(`unsupported dist.integrity: ${integrity}`)
  }
  const actual = createHash(alg).update(buf).digest('base64')
  if (actual !== expected) throw new Error(`tarball integrity mismatch: expected ${alg}-${expected}, got ${alg}-${actual}`)
}

const MAX_TAR_BYTES = 64 * 1024 * 1024
// A hot swap evicts this module too. Share the transaction and outcome
// across module instances, scoped to the installation and current process.
const updateState = globalThis[Symbol.for('dsh-remote.updateState.v1')] ??= {
  active: new Set(), pending: new Map(), results: new Map(),
}
const { active: inFlightUpdateDirs, pending: pendingRollbacks, results: reloadResults } = updateState

/** Minimal POSIX ustar reader (regular files only) — npm tarballs are gzipped tar. */
export function parseTar(buf) {
  const files = []
  let off = 0
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    if (!name) break
    const sizeStr = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim()
    const size = sizeStr ? parseInt(sizeStr, 8) : 0
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`invalid tar entry size for ${name}`)
    }
    const type = String.fromCharCode(header[156] || 48)
    off += 512
    if (off + size > buf.length) {
      throw new Error(`truncated tar entry for ${name}`)
    }
    const data = type === '0' ? Buffer.from(buf.subarray(off, off + size)) : null
    if (data) files.push({ name, data })
    off += Math.ceil(size / 512) * 512
  }
  return files
}

/**
 * Download the given version's tarball and atomically replace the installed
 * package files (lib/**, cordis.patch.yml, package.json), removing managed
 * files the new tarball no longer ships so the tree is exactly what shipped.
 * On success writes `.dsh-remote-updated` in the install dir and returns
 * `{ok, to, changed, removed}`; throws on any failure after attempting to
 * roll back every touched file (the tree ends up old, never half-applied).
 * @param targetVersion - exact npm version to install (e.g. "0.8.0").
 */
export async function applyUpdate(targetVersion, options = {}) {
  // 拒绝对非安装副本自更新：`auto` 默认开启后，一次自动更新就会覆盖
  // `selfDir()` 指向的目录，而以 link:/开发模式安装时那正是用户的源码仓库
  // （见 isInstalledCopy 的实测说明）。测试用 options.dir 指向临时目录，
  // 因此不受此限（options.dir 存在即视为显式指定，跳过检查）。
  if (!options.dir && !isInstalledCopy()) {
    throw new Error('refusing to self-update: this copy is not under node_modules (link/dev install) — update it from its source repo instead')
  }
  const tarballUrl = `https://registry.npmjs.org/${NPM_PACKAGE}/-/${NPM_PACKAGE}-${targetVersion}.tgz`
  const dir = path.resolve(options.dir || selfDir())
  if (inFlightUpdateDirs.has(dir) || pendingRollbacks.has(dir)) {
    throw new Error('update already in progress')
  }
  inFlightUpdateDirs.add(dir)
  const doFetch = options.fetchImpl || fetchUpdate
  const writeAtomic = options.writeFileAtomic || writeFileAtomic
  const restoreFile = options.restoreFile || copyFileSync
  const tmpRoot = path.join(dir, `.dsh-remote-update-${randomUUID()}`)
  const tmpPkg = path.join(tmpRoot, 'package')
  let preserveBackup = false
  try {
    let buf
    if (options.tarballPath) {
      // Offline repair must not contact the registry at all.
      buf = readFileSync(options.tarballPath)
    } else {
      if (!stableVersion(targetVersion)) throw new Error('Invalid stable update version')
      let integrity, registryFailure
      try {
        integrity = options.integrity ?? await fetchDistIntegrity(targetVersion, doFetch)
        buf = await downloadReleaseBytes(tarballUrl, doFetch)
      } catch (error) { registryFailure = error }
      if (registryFailure) {
        // A malformed integrity response is not a connectivity failure: do not
        // turn a failed trust check into a less strict installation path.
        if (/no usable dist\.integrity|unsupported dist\.integrity/i.test(registryFailure.message)) throw registryFailure
        try {
          const release = await fetchRelease(targetVersion, doFetch)
          integrity = release.integrity
          buf = await downloadReleaseBytes(release.url, doFetch)
        } catch (fallback) {
          throw new Error(String(registryFailure.message) + '; GitHub fallback failed: ' + String(fallback.message))
        }
      }
      // Hash mismatches never trigger source switching and never touch files.
      assertIntegrity(buf, integrity)
    }
    // npm tarballs are gzipped tar; extract the package/ directory.
    const { gunzipSync } = await import('node:zlib')
    const maxTarBytes = Number(options.maxTarBytes) > 0 ? Number(options.maxTarBytes) : MAX_TAR_BYTES
    const tar = gunzipSync(buf, { maxOutputLength: maxTarBytes })
    const files = parseTar(tar)
    mkdirSync(tmpPkg, { recursive: true })
    let extracted = 0
    for (const f of files) {
      const rel = f.name.replace(/^package\//, '').replace(/\\/g, '/')
      if (!rel || rel === 'package/' || rel.endsWith('/')) continue
      if (rel !== 'package.json' && rel !== 'cordis.patch.yml' && !rel.startsWith('lib/')) continue
      const unsafe = rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').includes('..')
      if (unsafe) throw new Error(`unsafe tarball path: ${f.name}`)
      const dest = path.resolve(tmpPkg, rel)
      if (dest !== tmpPkg && !dest.startsWith(tmpPkg + path.sep)) {
        throw new Error(`unsafe tarball path: ${f.name}`)
      }
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, f.data)
      extracted++
    }
    if (extracted === 0) throw new Error('tarball contained no package files')
    // Verify the downloaded package.json matches the requested version.
    const newPkg = JSON.parse(readFileSync(path.join(tmpPkg, 'package.json'), 'utf8'))
    if (newPkg.version !== targetVersion) throw new Error(`tarball version mismatch: ${newPkg.version}`)
    // Issue #474: self-update only replaces package.json, cordis.patch.yml and
    // lib/** — it never installs dependencies or unpacks bundled node_modules/.
    // Refuse before touching disk if declared dependencies or bundled package
    // versions changed, instead of advancing the version marker over a stale
    // dependency tree.
    const depDrift = detectUpdateDependencyDrift(dir, newPkg, files)
    if (depDrift.changed) {
      const err = new Error(
        `dependency change requires reinstall (${depDrift.reasons.join(', ')}); `
        + 'run `dsh plugin add dsh-remote` to update dependencies and bundled packages',
      )
      err.code = 'UPDATE_REQUIRES_REINSTALL'
      throw err
    }
    // Sanity: the new host half must at least parse (a corrupt index.js would
    // break the next boot — check the file size and that it is not empty).
    const newIndex = path.join(tmpPkg, 'lib', 'index.js')
    if (!existsSync(newIndex) || statSize(newIndex) < 100) throw new Error('tarball missing lib/index.js')
    // Swap the installed files one at a time: atomic, and idempotent. The
    // manifest also makes the whole operation transactional: a failed write or
    // a silent content mismatch restores the previous tree instead of leaving
    // a half-applied package that cannot import itself.
    const installLib = path.join(dir, 'lib')
    const tmpLib = path.join(tmpPkg, 'lib')
    const manifest = []
    for (const rel of listFilesRecursive(tmpLib)) {
      manifest.push({ src: path.join(tmpLib, rel), dest: path.join(installLib, rel) })
    }
    for (const rel of ['package.json', 'cordis.patch.yml']) {
      const src = path.join(tmpPkg, rel)
      if (existsSync(src)) manifest.push({ src, dest: path.join(dir, rel) })
    }

    const backupRoot = path.join(tmpRoot, 'backup')
    const backups = new Map()
    const changed = []
    let mutationStarted = false
    let rollbackError = ''
    const backup = (dest) => {
      if (backups.has(dest)) return
      const existed = existsSync(dest)
      let backupPath = ''
      if (existed) {
        backupPath = path.join(backupRoot, String(backups.size))
        mkdirSync(path.dirname(backupPath), { recursive: true })
        copyFileSync(dest, backupPath)
      }
      backups.set(dest, { existed, path: backupPath })
    }
    const install = (src, dest) => {
      const bytes = readFileSync(src)
      backup(dest)
      if (sameFileContent(dest, bytes)) return
      try { mkdirSync(path.dirname(dest), { recursive: true }) } catch {}
      mutationStarted = true
      writeAtomic(dest, bytes)
      changed.push(path.relative(dir, dest).split(path.sep).join('/'))
    }
    // Completing #164 (commit 25e0e95): its promise is that a failed update
    // can never leave a half-applied tree, so the rollback must attempt EVERY
    // file — stopping at the first restore failure strands the files behind
    // it and produces exactly the mixed tree this function exists to prevent.
    // Verified shape: an old tree shipping the extension-less file `lib/tui`
    // met a tarball adding `lib/tui/helper.js`; the install died ENOTDIR
    // after lib/index.js landed, the reverse-order restore hit the
    // never-existed helper.js first (rmSync ENOTDIR, its parent still being
    // the old file), and the old `break` left index.js NEW while
    // package.json stayed OLD — auto-update then retried the doomed swap
    // forever. Keep the FIRST failure in the message (the backup is retained
    // either way) but keep restoring, so the tree ends fully old even when
    // some restores keep failing.
    const rollback = () => {
      if (!mutationStarted) return
      for (const [dest, saved] of [...backups].reverse()) {
        try {
          try { mkdirSync(path.dirname(dest), { recursive: true }) } catch {}
          if (saved.existed) restoreFile(saved.path, dest)
          else rmSync(dest, { force: true })
        } catch (error) {
          if (!rollbackError) {
            rollbackError = `rollback failed at ${path.relative(dir, dest)}: ${(error && error.message) || error}; backup retained at ${backupRoot}`
          }
        }
      }
    }
    // Files the new tarball no longer ships must not outlive the swap: the
    // marker names the version whose tree is on disk, so a leftover
    // lib/legacy-helper.js makes the install claim a version whose tree is
    // not what shipped (verified: a dropped file survived every update, and
    // the repairInstall path drives this same code, so a repaired tree must
    // drop the leftovers too). The walk stays bounded to the surface this
    // updater manages — everything under lib/ plus cordis.patch.yml — so
    // package-local state it must not own (update-mode, the marker, README…)
    // is never touched. Each removal joins the SAME transaction: the file is
    // backed up first, so a later failure resurrects it through the ordinary
    // rollback and the tree returns fully old. Best-effort per file; removals
    // that landed are reported in the `removed` list.
    const removeStale = () => {
      const wanted = new Set(manifest.map((entry) => entry.dest))
      const stale = []
      for (const rel of listFilesRecursive(installLib)) {
        const dest = path.join(installLib, rel)
        if (!wanted.has(dest)) stale.push(dest)
      }
      const patchYml = path.join(dir, 'cordis.patch.yml')
      if (existsSync(patchYml) && !wanted.has(patchYml)) stale.push(patchYml)
      const removed = []
      for (const dest of stale) {
        try {
          backup(dest)
          rmSync(dest, { force: true })
          mutationStarted = true
          removed.push(path.relative(dir, dest).split(path.sep).join('/'))
        } catch { /* best-effort: one undeletable leftover must not fail the swap */ }
      }
      return removed
    }

    try {
      for (const { src, dest } of manifest) install(src, dest)
      // Completing the transaction also means clearing what the new tarball
      // dropped; the removals share the backup table the rollback restores.
      const removed = removeStale()
      // Do not trust the writes alone: verify every selected tarball file after
      // the install, including nested .cjs/.js files and package metadata.
      for (const { src, dest } of manifest) {
        const expected = readFileSync(src)
        let actual
        try { actual = readFileSync(dest) } catch (error) {
          throw new Error(`applied file missing: ${path.relative(dir, dest)} (${(error && error.message) || error})`)
        }
        if (!actual.equals(expected)) throw new Error(`applied file mismatch: ${path.relative(dir, dest)}`)
      }
      const marker = path.join(dir, '.dsh-remote-updated')
      backup(marker)
      mutationStarted = true
      writeAtomic(marker, Buffer.from(String(targetVersion)))
      if (options.retainRollback) {
        // Keep only the backup snapshot until reloadSelf finishes or rolls back
        // (issue #475); drop the extracted staging tree right away.
        try { rmSync(tmpPkg, { recursive: true, force: true }) } catch {}
        preserveBackup = true
        const cleanup = () => {
          if (pendingRollbacks.get(dir)?.tmpRoot === tmpRoot) pendingRollbacks.delete(dir)
          try { rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
        }
        pendingRollbacks.set(dir, {
          to: targetVersion,
          tmpRoot,
          rollback: () => {
            rollbackError = ''
            rollback()
            if (rollbackError) {
              pendingRollbacks.delete(dir) // retain the backup on disk for manual recovery
              throw new Error(rollbackError)
            }
            cleanup()
          },
          cleanup,
        })
      }
      return { ok: true, to: targetVersion, changed, removed }
    } catch (error) {
      rollback()
      if (rollbackError) {
        preserveBackup = true
        throw new Error(`${(error && error.message) || error}; ${rollbackError}`)
      }
      throw error
    }
  } catch (err) {
    const wrapped = new Error('update failed: ' + ((err && err.message) || err))
    if (err && err.code) wrapped.code = err.code
    throw wrapped
  } finally {
    inFlightUpdateDirs.delete(dir)
    if (!preserveBackup) { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch {} }
  }
}

function normalizedDepMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out = {}
  for (const k of Object.keys(obj).sort()) out[k] = String(obj[k])
  return out
}

function normalizedBundledList(pkg) {
  const raw = Array.isArray(pkg?.bundleDependencies)
    ? pkg.bundleDependencies
    : Array.isArray(pkg?.bundledDependencies)
      ? pkg.bundledDependencies
      : []
  return [...new Set(raw.map((x) => String(x)))].sort()
}

/**
 * Check whether applying `newPkg` / `tarFiles` over `dir` would leave
 * `dependencies`, `optionalDependencies`, `bundleDependencies`, or any bundled
 * `node_modules/<pkg>` version out of sync (issue #474).
 *
 * @param {string} dir - installed package directory.
 * @param {object} newPkg - parsed package.json from the candidate tarball.
 * @param {Array<{name: string, data: Buffer}>} tarFiles - parsed tar entries.
 * @returns {{changed: boolean, reasons: string[]}}
 */
export function detectUpdateDependencyDrift(dir, newPkg, tarFiles = []) {
  const oldPkgPath = path.join(dir, 'package.json')
  let oldPkg
  try {
    oldPkg = JSON.parse(readFileSync(oldPkgPath, 'utf8'))
  } catch {
    return { changed: true, reasons: ['unreadable installed package.json'] }
  }
  const reasons = []
  for (const field of ['dependencies', 'optionalDependencies']) {
    const prev = normalizedDepMap(oldPkg[field])
    const next = normalizedDepMap(newPkg?.[field])
    const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
    for (const k of [...keys].sort()) {
      if (prev[k] !== next[k]) reasons.push(`${field}.${k}: ${prev[k] ?? '(none)'} -> ${next[k] ?? '(removed)'}`)
    }
  }
  const prevBundled = normalizedBundledList(oldPkg)
  const nextBundled = normalizedBundledList(newPkg)
  if (JSON.stringify(prevBundled) !== JSON.stringify(nextBundled)) {
    reasons.push(`bundleDependencies: [${prevBundled.join(', ')}] -> [${nextBundled.join(', ')}]`)
  }
  // Also catch bundled package upgrades whose semver range in package.json did
  // not change (e.g. ssh2 1.16.0 -> 1.16.1 under "^1.16.0").
  for (const f of tarFiles) {
    const rel = String(f.name || '').replace(/^package\//, '').replace(/\\/g, '/')
    if (!/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)+package\.json$/.test(rel)) continue
    const pkgName = rel.slice('node_modules/'.length, -'/package.json'.length)
    if (rel.split('/').some(part => part === '.' || part === '..' || part.includes(':'))) {
      reasons.push('invalid bundled package path')
      continue
    }
    try {
      const tarVer = JSON.parse(f.data.toString('utf8')).version
      const installed = JSON.parse(readFileSync(path.join(dir, rel), 'utf8')).version
      if (!tarVer || typeof tarVer !== 'string' || installed !== tarVer) {
        reasons.push(`bundled ${pkgName}: ${installed || '(unknown)'} -> ${tarVer || '(unknown)'}`)
      }
    } catch {
      reasons.push(`bundled ${pkgName}: missing or unreadable manifest`)
    }
  }
  return { changed: reasons.length > 0, reasons }
}

/** File size helper (missing/unreadable → 0). */
function statSize(p) {
  try {
    return statSync(p).size
  } catch {
    return 0
  }
}

/**
 * List the regular files under `dir`, recursively, as POSIX-style paths
 * relative to it. Used to install and to evict whatever the package ships
 * under `lib/` — both used to look only at top-level names, which missed
 * `.cjs` helpers and subdirectories such as `lib/tui/`.
 *
 * @param dir - directory to walk.
 * @param prefix - internal recursion state; callers omit it.
 * @returns relative paths, `[]` when the directory cannot be read.
 */
function listFilesRecursive(dir, prefix = '') {
  const out = []
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFilesRecursive(path.join(dir, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

/**
 * Write `data` to `dest` atomically: the bytes land in a sibling temp file and
 * are then renamed over the target, so a concurrent reader (the client-half HMR
 * poll, or the next boot) never observes a truncated file. Falls back to an
 * in-place copy if the platform refuses the replace, and never leaves the temp
 * file behind.
 * @param dest - absolute destination path.
 * @param data - bytes to write.
 */
export function writeFileAtomic(dest, data) {
  const tmp = `${dest}.dsh-tmp-${process.pid}-${Date.now().toString(36)}`
  writeFileSync(tmp, data)
  try {
    renameSync(tmp, dest)
    return
  } catch {
    try {
      copyFileSync(tmp, dest)
    } finally {
      try { rmSync(tmp, { force: true }) } catch {}
    }
  }
}

/** Whether the file at `p` already holds exactly `bytes` (missing/short → false). */
function sameFileContent(p, bytes) {
  try {
    return readFileSync(p).equals(bytes)
  } catch {
    return false
  }
}

// ── hot swap of the running host half ─────────────────────────────────────

/** Loader entry ids this package can own. */
const SELF_ENTRY_NAMES = ['dsh-remote']

/**
 * Find our own loader entry (by id, then by module specifier). Returns undefined
 * when the tree does not contain us (e.g. a test loader, or a renamed row).
 * @param loader - the cordis Loader service (`ctx.loader`).
 */
function findSelfEntry(loader) {
  let entries = []
  try {
    entries = [...(loader?.entries?.() ?? [])]
  } catch {
    return undefined
  }
  for (const want of SELF_ENTRY_NAMES) {
    const byId = entries.find((entry) => entry?.options?.id === want)
    if (byId) return byId
  }
  for (const want of SELF_ENTRY_NAMES) {
    const byName = entries.find((entry) => entry?.options?.name === want)
    if (byName) return byName
  }
  return undefined
}

/**
 * Drop Node's module caches for this package's own files, so the next import of
 * the plugin actually re-reads disk instead of handing back the cached module.
 * Both caches matter: the ESM `loadCache` (a plain Map on Node 22/23, a
 * `LoadCache extends Map` on Node 24 — hence the explicit `Map.prototype` calls)
 * and, for CJS modules pulled in through `import()`, `require.cache`.
 * @param loader - the cordis Loader service.
 * @param dir - package directory whose `lib/` to evict (defaults to this
 *   package's own install dir; overridable so the swap can be exercised against
 *   a fixture install).
 * @returns how many ESM entries were dropped.
 */
export function clearSelfModuleCache(loader, dir = selfDir()) {
  const libDir = path.join(dir, 'lib')
  const loadCache = loader?.internal?.loadCache
  const req = (() => {
    try { return createRequire(import.meta.url) } catch { return undefined }
  })()
  let cleared = 0
  for (const rel of listFilesRecursive(libDir)) {
    // `.cjs` matters as much as `.js` here: `posix-shell.cjs` is imported from
    // `web-attach.js` and would otherwise survive a hot swap in both caches.
    if (!/\.(js|cjs|mjs)$/.test(rel)) continue
    const url = pathToFileURL(path.join(libDir, rel)).href
    try {
      if (loadCache && Map.prototype.has.call(loadCache, url)) {
        Map.prototype.delete.call(loadCache, url)
        cleared += 1
      }
    } catch {}
    try {
      const file = fileURLToPath(url)
      if (req?.cache && req.cache[file]) delete req.cache[file]
    } catch {}
  }
  return cleared
}

/**
 * Swap the RUNNING host half to the code now on disk: clear the module caches
 * for our own files, dispose our loader entry (tools, JSON routes, SSH pools and
 * every `ctx.effect` disposer go with the fiber), then re-init it so `apply()`
 * runs again from the freshly imported module.
 *
 * Callers must not depend on this plugin after a successful reload — the fiber
 * that served the current request is gone. Schedule it (see
 * {@link scheduleSelfReload}) rather than awaiting it from a request handler.
 * @param loader - the cordis Loader service (`ctx.loader`).
 * @returns a small result object; never throws.
 */
export async function reloadSelf(loader, options = {}) {
  const dir = path.resolve(options.dir || selfDir())
  if (inFlightUpdateDirs.has(dir)) return { ok: false, reason: 'update already in progress' }
  inFlightUpdateDirs.add(dir)
  try {
    const result = await swapEntry(loader, dir, options)
    reloadResults.set(dir, result)
    return result
  } finally {
    inFlightUpdateDirs.delete(dir)
  }
}

async function swapEntry(loader, dir, options) {
  const entry = findSelfEntry(loader)
  const candidateVersion = (() => {
    try { return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '' } catch { return '' }
  })()
  const savedRollback = typeof options.rollback === 'function'
    ? { rollback: options.rollback, cleanup: () => {} }
    : pendingRollbacks.get(dir)
  if (savedRollback?.to && savedRollback.to !== candidateVersion) {
    savedRollback.cleanup()
    return { ok: false, reason: 'installed version changed before reload' }
  }
  const oldFiber = entry?.fiber
  const startEntry = async () => {
    await entry.init()
    // Cordis can log an import failure and resolve init() without creating
    // a replacement fiber. A disposed fiber has uid=null.
    if ((oldFiber && !entry.fiber) || entry.fiber?.uid === null) {
      throw new Error('loader did not start a replacement plugin fiber')
    }
    await entry.fiber?.await?.()
  }
  const disabledBefore = entry?.options?.disabled === true
  const restoreEnabled = () => {
    if (!disabledBefore && entry.options?.disabled === true) {
      const legacy = { ...entry.options }
      delete entry.options.disabled
      const tree = entry.parent?.tree
      // Loader 1.1 (DSH 0.2.2) replaced write() with a change journal.
      // Without committing the restored flag its persisted unload mutation
      // arrives later and disables the newly started plugin again.
      if (typeof tree?.commit === 'function') tree.commit({ id: entry.options.id, group: entry.parent, options: entry.options, legacy })
      else tree?.write?.()
    }
  }
  let disposed = false
  try {
    if (!entry) throw new Error('own loader entry not found')
    const cleared = clearSelfModuleCache(loader, dir)
    // ★ 卸载必须走 entry.fiber.dispose()。
    //
    // 原实现找 `entry._dispose` / `entry.dispose`，但 cordis 的 Entry **两个都没有**
    // （0.2.0 实测方法集只有 constructor/disabledOf/evaluate/_patchContext/refresh/
    // update/_commitVolatile/init/_init），所以这里每次都直接返回
    // "entry exposes no dispose hook" —— 热切换从未真正执行过，而
    // scheduleSelfReload 里的 `.catch(() => {})` 把它彻底吞掉，
    // UI 于是永远停在"已落盘但未切换"（用户报的 0.8.35 -> 0.8.36）。
    //
    // 也不能用 entry.refresh()：它是 `if (this.fiber) return; await this.init()`，
    // fiber 还活着时直接返回，等于没重启。真正卸载 fiber 的地方在 Entry.update()
    // 里（`this.fiber?.dispose()`），这里照它做。
    //
    // 保留对 _dispose/dispose 的探测：那是宿主可能提供的扩展钩子，有则优先用，
    // 没有就用 fiber.dispose()——两条路都必须能真正卸载，否则应如实报错。
    // DSH 0.2 的 loader 在 fiber 被卸载时把 entry.options.disabled 写成 true
    // 并写回配置树。客户端扫描会跳过禁用行，于是热切换之后宿主能起来、
    // 设置页的 client 不再下发。这里记下卸载前的状态：只有 loader 在
    // dispose 期间新打上的禁用才清掉。用户本来就禁用的行不要重新打开。
    if (typeof entry._dispose === 'function') await entry._dispose()
    else if (typeof entry.dispose === 'function') await entry.dispose()
    else if (entry.fiber && typeof entry.fiber.dispose === 'function') await entry.fiber.dispose()
    else throw new Error('entry exposes no dispose hook')
    disposed = true
    restoreEnabled()
    await startEntry()
    if (savedRollback) savedRollback.cleanup()
    return { ok: true, cleared, version: candidateVersion }
  } catch (err) {
    const reason = String((err && err.message) || err)
    // Issue #475: once dispose() has torn down the old fiber, a failed init()
    // leaves the plugin unloaded with broken code on disk. If we retained a
    // pre-update backup, restore the old tree and re-init so the plugin comes
    // back online instead of staying dead.
    const failure = { ok: false, version: candidateVersion, reason }
    if (!savedRollback) return { ...failure, ...(disposed ? { unloaded: true } : {}) }
    // The restored plugin may start its timer inside init(), before the
    // original scheduleSelfReload promise settles.
    reloadResults.set(dir, failure)
    let rolledBack = false
    try {
      await savedRollback.rollback()
      rolledBack = true
      clearSelfModuleCache(loader, dir)
      if (disposed) {
        if (entry.fiber && entry.fiber !== oldFiber) await entry.fiber.dispose?.()
        restoreEnabled()
        await startEntry()
      }
      return { ...failure, rolledBack, recovered: true }
    } catch (recErr) {
      return {
        ...failure, rolledBack, recovered: false, unloaded: disposed,
        rollbackError: String((recErr && recErr.message) || recErr),
      }
    }
  }
}

/**
 * Fire-and-forget {@link reloadSelf} after a short delay, so the caller can
 * finish answering an HTTP request (or an update check) before its own module is
 * torn down. If a swap fails after `dispose()` and a pre-update backup was
 * retained, {@link reloadSelf} restores the previous files and re-initializes
 * the old version; otherwise it records `unloaded: true` in {@link lastSelfReload}.
 *
 * We DO record the outcome, though. Silently discarding it is precisely how the
 * "entry exposes no dispose hook" defect stayed invisible: the panel reported a
 * scheduled swap, the swap never ran, and nothing anywhere said so.
 * {@link lastSelfReload} exposes the result for diagnostics (the settings panel
 * and `/dsh-remote/update-check` surface it), and a non-ok result is logged once.
 *
 * @param loader - the cordis Loader service (`ctx.loader`).
 * @param delayMs - grace period before the swap (default 300 ms).
 * @param options - forwarded to {@link reloadSelf}.
 * @returns true when the swap was scheduled.
 */
export function scheduleSelfReload(loader, delayMs = 300, options = {}) {
  const timer = setTimeout(() => {
    void reloadSelf(loader, options).then(
      (res) => { if (res && res.ok === false) console.warn('[dsh-remote] self-update swap failed:', res.reason) },
      (err) => { console.warn('[dsh-remote] self-update swap threw:', String(err?.message || err)) },
    )
  }, Math.max(0, delayMs))
  if (typeof timer.unref === 'function') timer.unref()
  return true
}

/** Outcome of the last swap in this process, including after module eviction. */
export function lastSelfReload(dir = selfDir()) {
  return reloadResults.get(path.resolve(dir)) || null
}

/** Write the persisted update-mode override (settings UI). */
export function persistUpdateMode(mode) {
  if (!['manual', 'auto', 'off'].includes(mode)) return false
  try {
    writeFileSync(path.join(selfDir(), 'update-mode'), mode)
    return true
  } catch {
    return false
  }
}

/** Read a persisted update-mode override, or null when absent/invalid. */
export function readUpdateMode() {
  try {
    const m = readFileSync(path.join(selfDir(), 'update-mode'), 'utf8').trim()
    return ['manual', 'auto', 'off'].includes(m) ? m : null
  } catch {
    return null
  }
}
