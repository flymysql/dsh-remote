// Automatic companion bootstrapper for `unidock` inside `dsh-remote`.
//
// Zero changes to root `package.json` runtime dependencies or `bundleDependencies`
// (preserving the frozen DSH self-update contract). When `dsh-remote` runs as an
// installed plugin, this module silently ensures `unidock` (>= MIN_UNIDOCK_VERSION)
// is installed in a private user-owned prefix (`~/.unidock/runtime/`), exposes
// `<unidockHome>/bin/unidock` (and best-effort `~/.local/bin/unidock`), and safely
// configures MCP for any already-installed sibling agent hosts (Codex / Cursor /
// OpenCode) via `unidock setup all --apply`.
import { execFile } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { defaultUnidockHome } from './engine/core/task-ref.js'

export const MIN_UNIDOCK_VERSION = '0.2.0'
const RETRY_BACKOFF_MS = 15 * 60 * 1000
const LOCK_STALE_MS = 10 * 60 * 1000

export function compareSemver(a, b) {
  const parse = (v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim())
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

function withNodeOnPath(env = process.env, extraDirs = []) {
  const sep = process.platform === 'win32' ? ';' : ':'
  const nodeDir = path.dirname(process.execPath)
  const cur = String(env.PATH || '').split(sep).filter(Boolean)
  return {
    ...env,
    PATH: [...new Set([...extraDirs, ...cur, nodeDir])].join(sep),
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
  execFileImpl = execFile,
} = {}) {
  const candidates = candidateBinaries({ env, unidockHome, homeDir })
  const probeEnv = withNodeOnPath(env)
  let best = null
  for (const bin of candidates) {
    if (!isExecutableFile(bin)) continue
    try {
      const { stdout } = await execFileAsync(execFileImpl, bin, ['--version'], {
        env: probeEnv,
        timeout: 4000,
        shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
        windowsHide: true,
      })
      const version = stdout.trim().split(/\s+/)[0]
      if (/^\d+\.\d+\.\d+/.test(version)) {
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

function linkBinary(targetBin, linkPath) {
  try {
    mkdirSync(path.dirname(linkPath), { recursive: true, mode: 0o700 })
    const existing = lstatSync(linkPath, { throwIfNoEntry: false })
    if (existing) {
      if (existing.isSymbolicLink()) {
        const prev = readlinkSync(linkPath)
        if (prev === targetBin) return true
        if (!prev.includes('unidock')) return false
        rmSync(linkPath, { force: true })
      } else {
        return false // Never overwrite a non-symlink file owned by the user.
      }
    }
    symlinkSync(targetBin, linkPath)
    return true
  } catch {
    return false
  }
}

function hasAnySiblingHostConfig({ env = process.env, homeDir = os.homedir() } = {}) {
  const dirs = [
    env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(homeDir, '.codex'),
    env.CURSOR_HOME ? path.resolve(env.CURSOR_HOME) : path.join(homeDir, '.cursor'),
    env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(homeDir, '.config', 'opencode'),
  ]
  return dirs.some((dir) => existsSync(dir))
}

function acquireLock(lockFile) {
  mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 })
      return () => { try { rmSync(lockFile, { force: true }) } catch {} }
    } catch (err) {
      if (err.code !== 'EEXIST') return null
      try {
        const st = statSync(lockFile)
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          rmSync(lockFile, { force: true })
          continue
        }
      } catch {
        continue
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
  enabled = () => process.env.DSH_REMOTE_AUTO_UNIDOCK !== '0',
  autoSetup = true,
  delayMs = 1500,
  env = process.env,
  execFileImpl = execFile,
  logger = null,
} = {}) {
  const base = path.resolve(unidockHome)
  const runtimeDir = path.join(base, 'runtime')
  const binDir = path.join(base, 'bin')

  let state = {
    status: 'idle',
    binary: null,
    version: null,
    installedByUs: false,
    setupApplied: false,
    error: '',
    checkedAt: 0,
  }
  let inflight = null
  let timer = null
  let disposed = false

  const getStatus = () => ({ ...state })

  const runSetupIfNeeded = async (binary) => {
    if (!autoSetup || !binary || !hasAnySiblingHostConfig({ env, homeDir })) return false
    try {
      const extraDirs = [
        binDir,
        path.join(runtimeDir, 'node_modules', '.bin'),
        ...(process.platform === 'win32' ? [] : [path.join(homeDir, '.local', 'bin')]),
      ]
      const childEnv = withNodeOnPath({ ...env, UNIDOCK_HOME: base }, extraDirs)
      const { stdout } = await execFileAsync(execFileImpl, binary, ['setup', 'all', '--apply', '--json'], {
        env: childEnv,
        timeout: 10000,
        shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binary),
        windowsHide: true,
      })
      const parsed = JSON.parse(stdout || '{}')
      return Boolean(parsed.applied)
    } catch {
      return false
    }
  }

  const ensure = async ({ force = false, setupHosts = autoSetup } = {}) => {
    if (disposed) return getStatus()
    if (inflight) return inflight
    if (!force && state.status === 'ready' && state.binary && isExecutableFile(state.binary)) {
      return getStatus()
    }
    if (!force && state.status === 'error' && Date.now() - state.checkedAt < RETRY_BACKOFF_MS) {
      return getStatus()
    }

    inflight = (async () => {
      state = { ...state, status: 'checking', error: '' }
      const existing = await findInstalledUnidock({ env, unidockHome: base, homeDir, minVersion, execFileImpl })
      if (existing.found && existing.upToDate) {
        const setupApplied = setupHosts ? await runSetupIfNeeded(existing.binary) : false
        state = {
          status: 'ready',
          binary: existing.binary,
          version: existing.version,
          installedByUs: state.installedByUs,
          setupApplied: state.setupApplied || setupApplied,
          error: '',
          checkedAt: Date.now(),
        }
        return getStatus()
      }

      const releaseLock = acquireLock(path.join(runtimeDir, '.install.lock'))
      if (!releaseLock) {
        state = { ...state, status: 'skipped', error: 'Another unidock install is in progress', checkedAt: Date.now() }
        return getStatus()
      }

      try {
        state = { ...state, status: 'installing', error: '' }
        mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
        const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
        await execFileAsync(execFileImpl, npmBin, [
          'install',
          '--prefix', runtimeDir,
          packageSpec,
          '--no-audit',
          '--no-fund',
          '--ignore-scripts',
        ], {
          env: withNodeOnPath({ ...env, UNIDOCK_HOME: base }),
          timeout: 90000,
          shell: process.platform === 'win32',
          windowsHide: true,
        })

        const installedBin = path.join(
          runtimeDir,
          'node_modules',
          '.bin',
          process.platform === 'win32' ? 'unidock.cmd' : 'unidock',
        )
        let activeBin = installedBin
        if (process.platform !== 'win32' && isExecutableFile(installedBin)) {
          const privateLink = path.join(binDir, 'unidock')
          if (linkBinary(installedBin, privateLink)) activeBin = privateLink
          // Best-effort expose in ~/.local/bin so terminals & MCP hosts find `unidock` directly.
          linkBinary(installedBin, path.join(homeDir, '.local', 'bin', 'unidock'))
        }

        const verified = await findInstalledUnidock({
          env: { ...env, UNIDOCK_BIN: activeBin },
          unidockHome: base,
          homeDir,
          minVersion,
          execFileImpl,
        })
        if (!verified.found) {
          throw new Error('unidock installed but executable verification failed')
        }

        const setupApplied = setupHosts ? await runSetupIfNeeded(verified.binary) : false
        state = {
          status: 'ready',
          binary: verified.binary,
          version: verified.version,
          installedByUs: true,
          setupApplied,
          error: '',
          checkedAt: Date.now(),
        }
        logger?.info?.(`[dsh-remote] unidock@${verified.version} ready at ${verified.binary}`)
        return getStatus()
      } catch (err) {
        const msg = String(err?.message || err).slice(0, 400)
        state = {
          status: 'error',
          binary: existing.binary || null,
          version: existing.version || null,
          installedByUs: false,
          setupApplied: false,
          error: msg,
          checkedAt: Date.now(),
        }
        logger?.debug?.(`[dsh-remote] unidock auto-install skipped: ${msg}`)
        return getStatus()
      } finally {
        releaseLock()
      }
    })().finally(() => {
      inflight = null
    })

    return inflight
  }

  const start = () => {
    if (disposed || timer || !enabled() || !isInstalled()) return
    if (process.env.NODE_TEST_CONTEXT) return
    timer = setTimeout(() => {
      timer = null
      if (!disposed && enabled() && isInstalled()) {
        void ensure().catch(() => {})
      }
    }, Math.max(0, Number(delayMs) || 0))
    timer.unref?.()
  }

  const dispose = () => {
    disposed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return { start, ensure, getStatus, dispose }
}
