// Keep the optional CLI under UNIDOCK_HOME, outside the plugin dependency tree.
// Only an installed plugin may bootstrap. Existing host MCP settings and user
// binaries belong to the user. Configure hosts explicitly with unidock setup.
import { execFile } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { defaultUnidockHome } from './engine/core/task-ref.js'

export const MIN_UNIDOCK_VERSION = '0.4.0'
const RETRY_BACKOFF_MS = 15 * 60 * 1000
const LOCK_STALE_MS = 10 * 60 * 1000

// Only stable versions are eligible for automatic use.
const stableVersion = /^v?(\d+)\.(\d+)\.(\d+)(?:\+[A-Za-z0-9.-]+)?$/

export function compareSemver(a, b) {
  const parse = (v) => {
    const m = stableVersion.exec(String(v || '').trim())
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return -1
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

function isExecutableFile(filePath) {
  if (!filePath) return false
  try {
    accessSync(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

// Node cannot execute Windows batch shims directly. Keep paths and package
// specs out of the cmd.exe command string, including spaces and literal % signs.
export function execBootstrapFile(file, args, options, callback) {
  if (process.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(file)) {
    return execFile(file, args, options, callback)
  }
  const env = { ...options.env }
  const words = [file, ...args].map((value, index) => {
    if (/["\r\n\0]/.test(value)) throw new Error('Invalid Windows batch argument')
    const name = 'DSH_UNIDOCK_ARG_' + index
    env[name] = value
    return '"%' + name + '%"'
  })
  // /s strips the outer quotes. /v:off preserves exclamation marks.
  return execFile(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', '"' + words.join(' ') + '"'], {
    ...options, env, windowsVerbatimArguments: true, shell: false,
  }, callback)
}

function execFileAsync(execFileImpl, file, args, options) {
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout
        err.stderr = stderr
        reject(err)
      } else {
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      }
    })
  })
}

function candidateBinaries({ env = process.env, unidockHome = defaultUnidockHome(), homeDir = os.homedir() } = {}) {
  const base = path.resolve(unidockHome)
  const isWin = process.platform === 'win32'
  const names = isWin ? ['unidock.cmd', 'unidock.exe', 'unidock'] : ['unidock']
  const list = []
  if (env.UNIDOCK_BIN) list.push(path.resolve(env.UNIDOCK_BIN))
  for (const n of names) {
    list.push(path.join(base, 'bin', n))
    list.push(path.join(base, 'runtime', 'node_modules', '.bin', n))
  }
  const sep = isWin ? ';' : ':'
  const pathDirs = (env.PATH || '').split(sep).filter(Boolean)
  const extraDirs = isWin ? [] : [path.join(homeDir, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const dir of [...pathDirs, ...extraDirs]) {
    for (const n of names) list.push(path.join(dir, n))
  }
  return [...new Set(list)]
}

function withNodeOnPath(env) {
  const sep = process.platform === 'win32' ? ';' : ':'
  const nodeDir = path.dirname(process.execPath)
  const cur = String(env.PATH || '').split(sep).filter(Boolean)
  return {
    ...env,
    PATH: [...new Set([...cur, nodeDir])].join(sep),
  }
}

/**
 * Locate an existing `unidock` executable and verify its version.
 */
export async function findInstalledUnidock({
  env = process.env,
  unidockHome = defaultUnidockHome(),
  homeDir = os.homedir(),
  minVersion = MIN_UNIDOCK_VERSION,
  execFileImpl = execBootstrapFile,
  candidates = candidateBinaries({ env, unidockHome, homeDir }),
  signal,
} = {}) {
  const probeEnv = withNodeOnPath(env)
  let best = null
  for (const bin of candidates) {
    if (signal?.aborted) break
    if (!isExecutableFile(bin)) continue
    try {
      const { stdout } = await execFileAsync(execFileImpl, bin, ['--version'], {
        env: probeEnv,
        timeout: 2500,
        signal,
        shell: false,
        windowsHide: true,
      })
      const version = stdout.trim()
      if (stableVersion.test(version)) {
        const upToDate = compareSemver(version, minVersion) >= 0
        if (upToDate) return { found: true, binary: bin, version, upToDate: true }
        if (!best || compareSemver(version, best.version) > 0) {
          best = { found: true, binary: bin, version, upToDate: false }
        }
      }
    } catch {
      // Skip broken shims and continue searching.
    }
  }
  return best || { found: false, binary: null, version: null, upToDate: false }
}

function linkPrivateBinary(targetBin, binDir) {
  if (process.platform === 'win32') return
  try {
    mkdirSync(binDir, { recursive: true, mode: 0o700 })
    if (!lstatSync(binDir).isDirectory()) return
    // symlinkSync fails atomically if a file or link already occupies the name.
    symlinkSync(targetBin, path.join(binDir, 'unidock'))
  } catch {
    // The dispatcher also searches the private runtime's node_modules/.bin.
  }
}

function acquireLock(lockFile) {
  const dir = path.dirname(lockFile)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a private runtime directory')
  const lease = JSON.stringify({ pid: process.pid, at: Date.now() })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockFile, lease, { flag: 'wx', mode: 0o600 })
      return () => {
        try {
          if (lstatSync(lockFile).isFile() && readFileSync(lockFile, 'utf8') === lease) rmSync(lockFile)
        } catch { /* Another process may have recovered a stale lock. */ }
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      try {
        const st = lstatSync(lockFile)
        if (st.isFile() && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          rmSync(lockFile, { force: true })
          continue
        }
      } catch (error) {
        if (error.code === 'ENOENT') continue
        throw error
      }
      return null
    }
  }
  return null
}

/**
 * Create a single-flight, offline-safe companion bootstrapper for `unidock`.
 */
export function createUnidockBootstrapper({
  unidockHome = defaultUnidockHome(),
  homeDir = os.homedir(),
  minVersion = MIN_UNIDOCK_VERSION,
  packageSpec = 'unidock@latest',
  isInstalled = () => false,
  enabled = () => true,
  delayMs = 1500,
  env = process.env,
  execFileImpl = execBootstrapFile,
  logger = null,
} = {}) {
  const base = path.resolve(unidockHome)
  const runtimeDir = path.join(base, 'runtime')
  const installedBin = path.join(runtimeDir, 'node_modules', '.bin',
    process.platform === 'win32' ? 'unidock.cmd' : 'unidock')
  const controller = new AbortController()
  const { signal } = controller
  const canInstall = () => !signal.aborted && env.DSH_REMOTE_AUTO_UNIDOCK !== '0' && enabled() && isInstalled()

  let state = { status: 'idle', binary: null, version: null, installedByUs: false, error: '', checkedAt: 0 }
  let inflight = null
  let timer = null

  const getStatus = () => ({ ...state, autoInstall: canInstall() })
  const finish = (status, { binary = null, version = null, installedByUs = false, error = '' } = {}) => {
    state = { status, binary, version, installedByUs, error, checkedAt: Date.now() }
    return getStatus()
  }
  const probe = (candidates) => findInstalledUnidock({
    env, unidockHome: base, homeDir, minVersion, execFileImpl, signal, candidates,
  })

  const check = async () => {
    state = { ...state, status: 'checking', error: '' }
    const existing = await probe()
    if (signal.aborted) return finish('disabled')
    if (existing.upToDate) {
      return finish('ready', { ...existing, installedByUs: state.installedByUs && existing.binary === state.binary })
    }
    // A disabled or development copy may reuse a working CLI but must never
    // create a directory, acquire the install lock, or run npm, even on force.
    if (!canInstall()) return finish('disabled')

    const releaseLock = acquireLock(path.join(runtimeDir, '.install.lock'))
    if (!releaseLock) return finish('skipped', { error: 'Another unidock install is in progress' })
    try {
      // Another process might have finished between the initial scan and lock.
      const current = await probe([installedBin])
      if (!canInstall()) return finish('disabled')
      if (current.upToDate) return finish('ready', current)
      state = { ...state, status: 'installing' }
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
      // Cached dist-tags can still point at the incompatible version we just
      // detected. Revalidate latest only when an installation is necessary.
      await execFileAsync(execFileImpl, npmBin, [
        'install', '--prefix', runtimeDir, packageSpec,
        '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-online',
        '--fetch-retries=0', '--fetch-timeout=10000',
      ], {
        cwd: runtimeDir,
        env: { ...withNodeOnPath(env), UNIDOCK_HOME: base },
        timeout: 20000,
        signal,
        shell: false,
        windowsHide: true,
      })

      // Verify the actual installed artifact, never a fallback found on PATH.
      const verified = await probe([installedBin])
      if (!canInstall()) return finish('disabled')
      if (!verified.upToDate) return finish('error', { error: 'Private unidock CLI failed version verification' })
      linkPrivateBinary(installedBin, path.join(base, 'bin'))
      logger?.info?.('[dsh-remote] unidock@' + verified.version + ' ready')
      return finish('ready', { ...verified, installedByUs: true })
    } finally {
      releaseLock()
    }
  }

  const ensure = async ({ force = false } = {}) => {
    if (signal.aborted) return getStatus()
    if (inflight) return inflight
    if (!force && state.status === 'ready' && isExecutableFile(state.binary)) return getStatus()
    if (!force && state.status === 'error' && canInstall() && Date.now() - state.checkedAt < RETRY_BACKOFF_MS) {
      return getStatus()
    }
    inflight = check().catch(err => {
      if (signal.aborted) return finish('disabled')
      // npm stderr can contain private registry URLs and credentials.
      const error = err?.killed ? 'Install timed out' : err?.code != null
        ? 'Unidock installation failed (' + err.code + ')' : 'Unidock installation failed'
      logger?.debug?.('[dsh-remote] ' + error)
      return finish('error', { error })
    }).finally(() => { inflight = null })
    return inflight
  }

  const start = () => {
    if (timer || !canInstall() || env.NODE_TEST_CONTEXT) return
    timer = setTimeout(() => {
      timer = null
      if (canInstall()) void ensure().catch(() => {})
    }, Math.max(0, Number(delayMs) || 0))
    timer.unref?.()
  }

  const dispose = () => {
    controller.abort()
    if (timer) clearTimeout(timer)
    timer = null
  }

  return { start, ensure, getStatus, dispose }
}
