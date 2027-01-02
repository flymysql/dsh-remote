// Multi-select remote headless sub-agent installer (RFC #737 follow-up).
//
// Supports installing or probing one or more registered headless Coding Agent
// drivers on a bound remote POSIX host (single-select or multi-select), with
// `dsh-headless` (`dsh`) selected by default when the caller omits a list.
//
// Zero DSH host dependencies. All remote commands use strict package names
// from the driver registry (never arbitrary shell strings from user input).

import { getRemoteAgentDriver, listRemoteAgentDrivers } from './remote-agent-driver.js'

export const DEFAULT_INSTALL_DRIVERS = Object.freeze(['dsh-headless'])

const FRIENDLY_ALIASES = Object.freeze({
  dsh: 'dsh-headless',
  'dsh-headless': 'dsh-headless',
  pi: 'pi',
})

const SAFE_BINARY_RE = /^[a-zA-Z0-9._-]{1,64}$/
const SAFE_PKG_RE = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._-]+)?$/i

export class RemoteAgentInstallError extends Error {
  constructor(category, message, nextStep = '') {
    super(message)
    this.name = 'RemoteAgentInstallError'
    this.category = category
    this.nextStep = nextStep
  }
}

/**
 * Normalize a single driver string, comma-separated string, or array of driver
 * ids into a deduplicated, validated array of registered driver ids.
 * Defaults to `['dsh-headless']` when empty/omitted.
 */
export function normalizeInstallSelection(input) {
  let rawList = []
  if (Array.isArray(input)) {
    rawList = input
  } else if (typeof input === 'string' && input.trim()) {
    rawList = input.split(',')
  }
  const normalized = []
  for (const item of rawList) {
    const token = String(item || '').trim().toLowerCase()
    if (!token) continue
    const mapped = FRIENDLY_ALIASES[token] || token
    // Validate against the live registry so unknown drivers fail fast.
    const driver = getRemoteAgentDriver(mapped)
    if (!normalized.includes(driver.id)) normalized.push(driver.id)
  }
  if (normalized.length === 0) {
    const defaults = listRemoteAgentDrivers().filter(d => d.defaultSelected).map(d => d.id)
    return defaults.length > 0 ? defaults : [...DEFAULT_INSTALL_DRIVERS]
  }
  return normalized
}

/**
 * Build a newline-joined POSIX shell probe script that locates a driver binary
 * on PATH, common user/system prefixes, and npm/pnpm global bin directories.
 */
export function buildDriverProbeScript(driverId) {
  const driver = getRemoteAgentDriver(driverId)
  const bin = String(driver.binary || driver.id).trim()
  if (!SAFE_BINARY_RE.test(bin)) {
    throw new RemoteAgentInstallError('invalid-driver', `Unsafe binary name "${bin}" for driver "${driver.id}"`)
  }
  const extraPaths = Array.isArray(driver.installSpec?.extraBinPaths) ? driver.installSpec.extraBinPaths : []
  const candidates = [
    ...extraPaths,
    `"$HOME/.local/bin/${bin}"`,
    `"/usr/local/bin/${bin}"`,
    `"/opt/homebrew/bin/${bin}"`,
  ].map(p => (p.startsWith('"') ? p : `"${p}"`)).join(' ')
  return [
    'report() { echo "FOUND:$1"; "$1" --version 2>/dev/null | head -1; exit 0; }',
    `if command -v ${bin} >/dev/null 2>&1; then report "$(command -v ${bin})"; fi`,
    `for p in ${candidates}; do`,
    '  if [ -x "$p" ]; then report "$p"; fi',
    'done',
    'if command -v npm >/dev/null 2>&1; then',
    '  d="$(npm prefix -g 2>/dev/null)"',
    `  for p in "$d/bin/${bin}" "$d/${bin}"; do if [ -x "$p" ]; then report "$p"; fi; done`,
    'fi',
    'if command -v pnpm >/dev/null 2>&1; then',
    '  d="$(pnpm bin -g 2>/dev/null)"',
    `  if [ -x "$d/${bin}" ]; then report "$d/${bin}"; fi`,
    'fi',
    'exit 1',
  ].join('\n')
}

export function parseDriverProbeOutput(stdout, exitCode) {
  const text = String(stdout || '')
  const found = /^FOUND:(.+)$/m.exec(text)
  if (exitCode !== 0 || !found) return null
  const version = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('FOUND:'))
    .pop() || 'unknown'
  return { path: found[1].trim(), version }
}

/**
 * Choose an install command for a registered driver given detected package
 * managers on the remote host.
 */
export function buildDriverInstallCommand(driverId, { hasNpm = false, hasPnpm = false, hasNode = false, hasCurl = false, hasWget = false, version = '' } = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const spec = driver.installSpec || {}
  const basePkg = String(spec.packageSpec || spec.packageName || '').trim()
  const pin = String(version || '').trim()
  const pkg = basePkg && pin && !/@[^/]+$/.test(basePkg) ? `${basePkg}@${pin}` : basePkg
  const fallbackUrl = String(spec.fallbackInstallUrl || '').trim()
  if (pkg && !SAFE_PKG_RE.test(pkg)) {
    throw new RemoteAgentInstallError('invalid-driver', `Unsafe package name "${pkg}" for driver "${driver.id}"`)
  }
  if (pkg && hasNpm) return `npm install -g ${pkg}`
  if (pkg && hasPnpm) return `pnpm add -g ${pkg}`
  if (fallbackUrl && hasNode && (hasCurl || hasWget)) {
    const fetcher = hasCurl ? 'curl -fsSL' : 'wget -qO-'
    return `${fetcher} ${fallbackUrl} | sh`
  }
  throw new RemoteAgentInstallError(
    'not-found',
    `no npm or pnpm${fallbackUrl ? ' (or node+curl/wget)' : ''} found on the remote to install ${driver.label || driver.id} (${pkg || driver.binary})`,
    hasNode ? 'install npm/pnpm (or curl) on the remote and retry' : 'install Node.js (with npm) on the remote and retry',
  )
}

export function categorizeInstallFailure(output, exitCode) {
  const text = String(output || '').trim()
  if (/permission denied|eacces|eperm/i.test(text)) {
    return {
      category: 'permission',
      message: `installer failed: ${text.slice(0, 240)}`,
      nextStep: 'check write permission on the global npm/pnpm prefix (or use a user-level prefix)',
    }
  }
  if (/etimedout|econnreset|econnrefused|enotfound|eai_again|network|tls|timed out|connection refused|could not resolve/i.test(text)) {
    return {
      category: 'network',
      message: `installer could not reach the registry: ${text.slice(0, 240)}`,
      nextStep: 'check registry reachability from the remote and any required HTTP(S) proxy',
    }
  }
  return {
    category: 'install-failed',
    message: `installer failed (exit ${exitCode}): ${text.slice(0, 400)}`,
    nextStep: 'inspect the remote output above and retry',
  }
}

/**
 * Probe and optionally install one or more selected headless agent drivers on
 * a remote POSIX host. Idempotent: already-installed drivers are reported
 * without re-running package managers.
 */
export async function installRemoteAgents({
  drivers,
  versions = null,
  runRemote,
  probeOnly = false,
  installTimeoutMs = 180000,
  onInstalled = null,
} = {}) {
  const selected = normalizeInstallSelection(drivers)
  let pmCaps = null
  const results = []

  const detectPm = async () => {
    if (pmCaps) return pmCaps
    const pm = await runRemote('command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget')
    const out = String(pm?.stdout || '')
    pmCaps = {
      hasNpm: /\/npm\b/.test(out),
      hasPnpm: /\/pnpm\b/.test(out),
      hasNode: /\/node\b/.test(out),
      hasCurl: /\/curl\b/.test(out),
      hasWget: /\/wget\b/.test(out),
    }
    return pmCaps
  }

  for (const driverId of selected) {
    const driver = getRemoteAgentDriver(driverId)
    const probeScript = buildDriverProbeScript(driverId)
    const preProbe = await runRemote(probeScript)
    const existing = parseDriverProbeOutput(preProbe?.stdout, preProbe?.code)
    if (existing) {
      let recorded = false
      if (typeof onInstalled === 'function') {
        recorded = Boolean(await onInstalled(driverId, existing))
      }
      results.push({
        driver: driverId,
        label: driver.label || driverId,
        binary: driver.binary || driverId,
        status: 'already-installed',
        path: existing.path,
        version: existing.version,
        recorded,
      })
      continue
    }

    if (probeOnly) {
      results.push({
        driver: driverId,
        label: driver.label || driverId,
        binary: driver.binary || driverId,
        status: 'not-installed',
        path: '',
        version: '',
      })
      continue
    }

    let installCmd
    try {
      const caps = await detectPm()
      const version = versions && typeof versions === 'object' ? String(versions[driverId] || '').trim() : ''
      installCmd = buildDriverInstallCommand(driverId, { ...caps, version })
    } catch (err) {
      results.push({
        driver: driverId,
        label: driver.label || driverId,
        binary: driver.binary || driverId,
        status: 'failed',
        category: err?.category || 'not-found',
        error: String(err?.message || err),
        nextStep: err?.nextStep || '',
      })
      continue
    }

    const res = await runRemote(installCmd, { timeoutMs: installTimeoutMs })
    if (!res || res.code !== 0) {
      const failure = categorizeInstallFailure(res?.stderr || res?.stdout || '', res?.code ?? 1)
      results.push({
        driver: driverId,
        label: driver.label || driverId,
        binary: driver.binary || driverId,
        status: 'failed',
        command: installCmd,
        ...failure,
      })
      continue
    }

    const postProbe = await runRemote(probeScript)
    const installed = parseDriverProbeOutput(postProbe?.stdout, postProbe?.code)
    if (!installed) {
      results.push({
        driver: driverId,
        label: driver.label || driverId,
        binary: driver.binary || driverId,
        status: 'failed',
        category: 'verification',
        command: installCmd,
        error: `installer completed (${installCmd}) but ${driver.binary} is not runnable or locatable afterwards`,
        nextStep: 'check `npm prefix -g` / `pnpm bin -g` on the remote and add its bin directory to PATH',
      })
      continue
    }

    let recorded = false
    if (typeof onInstalled === 'function') {
      recorded = Boolean(await onInstalled(driverId, installed))
    }
    results.push({
      driver: driverId,
      label: driver.label || driverId,
      binary: driver.binary || driverId,
      status: 'installed',
      command: installCmd,
      path: installed.path,
      version: installed.version,
      recorded,
    })
  }

  const ok = results.every(r => r.status !== 'failed')
  return { ok, selected, results }
}
