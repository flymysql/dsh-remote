// Companion bootstrapper for `habitat-dsh` (Habitat 3D AI Seaside Studio).
//
// Keeps `dsh-remote`'s package.json dependency tree clean so existing installs
// can self-update in place without hitting UPDATE_REQUIRES_REINSTALL, while
// automatically installing `habitat-dsh` through DSH's own `pluginManager` on
// Web profiles and respecting every user choice:
//   • Only runs on DSH Web profiles (`webServer` + `pluginManager` present).
//   • Only auto-installs for installed copies (under `node_modules/`), never
//     link/dev checkouts, never during `NODE_TEST_CONTEXT`, and never when
//     `autoInstallHabitat` is false or `DSH_REMOTE_AUTO_HABITAT=0`.
//   • If the user already installed `habitat-dsh` before us, records
//     `preExisting: true` and never alters its configuration or companion flag.
//   • If we auto-installed `habitat-dsh` once and the user later removes it,
//     records `installedByUs: true` from the original install and NEVER
//     re-installs it automatically (an explicit manual click in Settings still
//     works).
//   • When `habitat-dsh` was auto-installed by us, signals companion mode
//     (`__HABITAT_DSH_COMPANION__ = true`) so Habitat never hijacks DSH's
//     default chat view and shows only its gentle one-time dismissible tip.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

export const HABITAT_PACKAGE = 'habitat-dsh'
export const HABITAT_STATE_FILE = 'habitat-companion.json'
const RETRY_BACKOFF_MS = 30 * 60 * 1000

function readCompanionState(stateFile) {
  if (!stateFile) return null
  try {
    if (!existsSync(stateFile)) return null
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeCompanionState(stateFile, data) {
  if (!stateFile) return false
  const dir = path.dirname(stateFile)
  const tmp = `${stateFile}.tmp-${randomUUID()}`
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(tmp, stateFile)
    return true
  } catch {
    try { rmSync(tmp, { force: true }) } catch {}
    return false
  }
}

async function findHabitatBundle(pm) {
  if (!pm || typeof pm.listBundles !== 'function') return null
  let bundles
  try {
    bundles = await pm.listBundles({ names: [HABITAT_PACKAGE] })
  } catch {
    bundles = await pm.listBundles()
  }
  if (!Array.isArray(bundles)) return null
  return bundles.find((item) => item && item.name === HABITAT_PACKAGE) || null
}

function needsRestart(result) {
  if (!result || typeof result !== 'object') return false
  if (result.restartRequired === true) return true
  if (Array.isArray(result.restartReasons) && result.restartReasons.length > 0) return true
  return false
}

function summarizeError(errOrResult) {
  const code = errOrResult?.error?.code || errOrResult?.code || ''
  if (code === 'incompatible-version') return 'Current DSH version is not compatible with habitat-dsh'
  if (code === 'unsupported-platform') return 'Current platform is not supported by habitat-dsh'
  const raw = errOrResult?.error?.diagnostic || errOrResult?.message || ''
  if (typeof raw === 'string' && raw.trim()) {
    // Keep status messages brief and avoid leaking registry credentials.
    return raw.trim().replace(/https?:\/\/[^@\s]+@/g, 'https://***@').slice(0, 220)
  }
  return code ? `Habitat installation failed (${code})` : 'Habitat installation failed'
}

/**
 * Create a single-flight, offline-safe companion bootstrapper for `habitat-dsh`.
 */
export function createHabitatBootstrapper({
  stateDir = '',
  stateFile = stateDir ? path.join(path.resolve(stateDir), HABITAT_STATE_FILE) : '',
  getPluginManager = () => null,
  hasWebServer = () => false,
  isInstalled = () => false,
  enabled = () => true,
  packageSpec = HABITAT_PACKAGE,
  delayMs = 2000,
  env = process.env,
  now = Date.now,
  logger = null,
} = {}) {
  const controller = new AbortController()
  const { signal } = controller
  const canUseManager = () => {
    const pm = getPluginManager?.()
    return !!(hasWebServer?.() && pm && typeof pm.listBundles === 'function' && typeof pm.installBundle === 'function')
  }
  const canAutoInstall = () => (
    !signal.aborted
    && env.DSH_REMOTE_AUTO_HABITAT !== '0'
    && enabled() !== false
    && isInstalled() === true
    && canUseManager()
  )

  let state = {
    status: 'idle',
    installed: false,
    enabled: false,
    version: '',
    installedByUs: false,
    restartRequired: false,
    error: '',
    checkedAt: 0,
  }
  let inflight = null
  let timer = null

  const getStatus = () => ({ ...state, autoInstall: canAutoInstall(), supported: canUseManager() })
  const finish = (status, patch = {}) => {
    state = {
      ...state,
      status,
      installed: false,
      enabled: false,
      version: '',
      installedByUs: false,
      restartRequired: false,
      error: '',
      ...patch,
      checkedAt: now(),
    }
    return getStatus()
  }

  /**
   * True only when `habitat-dsh` was auto-installed by this companion helper
   * (never for pre-existing user installations).
   */
  const isCompanionMode = () => {
    const saved = readCompanionState(stateFile)
    return saved?.installedByUs === true && saved?.preExisting !== true
  }

  /**
   * Read-only status probe — never writes files or triggers installation.
   */
  const refreshStatus = async () => {
    if (inflight) return getStatus()
    if (signal.aborted) return finish('disabled')
    if (!canUseManager()) return finish('unsupported')
    try {
      const bundle = await findHabitatBundle(getPluginManager())
      if (signal.aborted) return finish('disabled')
      const saved = readCompanionState(stateFile)
      if (bundle?.installed) {
        const installedByUs = saved?.installedByUs === true && saved?.preExisting !== true
        const restartRequired = state.restartRequired === true && state.version === String(bundle.version || '')
        return finish(
          restartRequired ? 'restart-required' : bundle.enabled ? 'ready' : 'disabled-by-user',
          {
            installed: true,
            enabled: bundle.enabled !== false,
            version: String(bundle.version || ''),
            installedByUs,
            restartRequired,
          },
        )
      }
      if (saved?.installedByUs === true) {
        return finish('removed-by-user')
      }
      if (!canAutoInstall()) {
        return finish('disabled')
      }
      return finish(state.status === 'error' ? 'error' : 'idle', { error: state.status === 'error' ? state.error : '' })
    } catch (err) {
      if (signal.aborted) return finish('disabled')
      return finish('error', { error: summarizeError(err) })
    }
  }

  const runEnsure = async ({ manual = false } = {}) => {
    if (signal.aborted) return finish('disabled')
    if (!canUseManager()) return finish('unsupported')
    const pm = getPluginManager()
    state = { ...state, status: 'checking', error: '' }
    const existing = await findHabitatBundle(pm)
    if (signal.aborted) return finish('disabled')
    const saved = readCompanionState(stateFile)
    if (existing?.installed) {
      const installedByUs = saved?.installedByUs === true && saved?.preExisting !== true
      if (!saved && stateFile) {
        // Remember pre-existing installations so we never inject companion mode
        // or interfere with how the user chose to configure Habitat.
        writeCompanionState(stateFile, {
          installedByUs: false,
          preExisting: true,
          version: String(existing.version || ''),
          seenAt: now(),
        })
      }
      return finish(existing.enabled ? 'ready' : 'disabled-by-user', {
        installed: true,
        enabled: existing.enabled !== false,
        version: String(existing.version || ''),
        installedByUs,
      })
    }

    if (!manual) {
      if (saved?.installedByUs === true) {
        // The user explicitly removed our companion install — never reinstall.
        return finish('removed-by-user')
      }
      if (!canAutoInstall()) {
        return finish('disabled')
      }
    }

    state = { ...state, status: 'installing', error: '' }
    let res
    try {
      res = await pm.installBundle(packageSpec, { enabled: true })
    } catch (err) {
      if (signal.aborted) return finish('disabled')
      if (err?.code === 'already-installed') {
        const after = await findHabitatBundle(pm)
        if (after?.installed) {
          return finish(after.enabled ? 'ready' : 'disabled-by-user', {
            installed: true,
            enabled: after.enabled !== false,
            version: String(after.version || ''),
            installedByUs: saved?.installedByUs === true && saved?.preExisting !== true,
          })
        }
      }
      const message = summarizeError(err)
      logger?.debug?.('[dsh-remote] habitat companion install skipped: ' + message)
      return finish('error', { error: message })
    }

    if (signal.aborted) return finish('disabled')
    if (res?.error) {
      if (res.error.code === 'already-installed') {
        const after = await findHabitatBundle(pm)
        if (after?.installed) {
          return finish(after.enabled ? 'ready' : 'disabled-by-user', {
            installed: true,
            enabled: after.enabled !== false,
            version: String(after.version || ''),
            installedByUs: saved?.installedByUs === true && saved?.preExisting !== true,
          })
        }
      }
      const message = summarizeError(res)
      logger?.debug?.('[dsh-remote] habitat companion install failed: ' + message)
      return finish('error', { error: message })
    }

    const version = String(res?.version || '')
    const restartRequired = needsRestart(res)
    if (stateFile) {
      writeCompanionState(stateFile, {
        installedByUs: true,
        preExisting: false,
        version,
        installedAt: now(),
      })
    }
    logger?.info?.(
      '[dsh-remote] habitat-dsh'
      + (version ? '@' + version : '')
      + (restartRequired ? ' installed (restart required)' : ' ready'),
    )
    return finish(restartRequired ? 'restart-required' : 'ready', {
      installed: true,
      enabled: true,
      version,
      installedByUs: true,
      restartRequired,
    })
  }

  const ensure = async ({ force = false, manual = false } = {}) => {
    if (signal.aborted) return getStatus()
    if (inflight) return inflight
    if (!force && !manual && state.status === 'ready' && state.installed) return getStatus()
    if (!force && !manual && state.status === 'error' && now() - state.checkedAt < RETRY_BACKOFF_MS) {
      return getStatus()
    }
    inflight = runEnsure({ manual })
      .catch((err) => {
        if (signal.aborted) return finish('disabled')
        const message = summarizeError(err)
        logger?.debug?.('[dsh-remote] ' + message)
        return finish('error', { error: message })
      })
      .finally(() => { inflight = null })
    return inflight
  }

  const start = () => {
    if (timer || !canAutoInstall() || env.NODE_TEST_CONTEXT) return
    timer = setTimeout(() => {
      timer = null
      if (canAutoInstall()) void ensure().catch(() => {})
    }, Math.max(0, Number(delayMs) || 0))
    timer.unref?.()
  }

  const dispose = () => {
    controller.abort()
    if (timer) clearTimeout(timer)
    timer = null
  }

  return { start, ensure, refreshStatus, getStatus, isCompanionMode, dispose }
}
