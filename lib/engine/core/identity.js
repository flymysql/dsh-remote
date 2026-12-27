// Host-neutral workspace and execution-target identity primitives.
//
// Zero DSH host dependencies: this module must load cleanly in plain Node
// (both inside `dsh-remote` and inside the standalone `unidock` CLI/MCP).
import { createHash } from 'node:crypto'

/**
 * Normalize a POSIX or Windows workspace path without collapsing roots.
 */
export function normalizeWorkspaceRoot(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  if (value === '/') return '/'
  // Preserve Windows drive roots like `C:\` or `C:/`.
  if (/^[a-zA-Z]:[\\/]+$/.test(value)) return value.slice(0, 2) + '\\'
  if (/^[a-zA-Z]:[\\/]/.test(value)) return value.replace(/[\\/]+$/, '')
  return value.replace(/\/+$/, '') || '/'
}

/**
 * Build a human-readable, non-secret machine reference string.
 * Distinct SSH aliases targeting the same private IP stay distinct.
 */
export function normalizeMachineRef(origin = {}) {
  const alias = String(origin.alias || '').trim()
  const host = String(origin.host || '').trim()
  const username = String(origin.username || '').trim()
  const port = Number(origin.port || 0)
  if (alias) return alias
  if (!host) return 'local'
  const userPrefix = username ? `${username}@` : ''
  const portSuffix = port && port !== 22 ? `:${port}` : ''
  return `${userPrefix}${host}${portSuffix}`
}

/**
 * Canonical mount list for deterministic hashing and comparison.
 */
export function normalizeMounts(mounts) {
  if (!Array.isArray(mounts)) return []
  return mounts
    .filter((m) => m && typeof m.source === 'string' && typeof m.target === 'string')
    .map((m) => ({
      source: normalizeWorkspaceRoot(m.source),
      target: normalizeWorkspaceRoot(m.target),
      readOnly: Boolean(m.readOnly),
    }))
    .sort((a, b) => a.target.localeCompare(b.target) || a.source.localeCompare(b.source))
}

/**
 * Compute a stable, host-neutral workspace identifier (`ws_<24-hex>`).
 *
 * Unlike the legacy Studio scope hash, `workspaceId` does NOT include any host
 * `sessionId` so the same remote checkout resolves to the same workspace across
 * DSH sessions and across external Coding Agents (`unidock`).
 *
 * Different SSH aliases (e.g., two jump hosts reaching the same private IP)
 * and different worktree roots always yield distinct `workspaceId` values.
 */
export function computeWorkspaceId(source = {}) {
  const kind = String(source.kind || 'ssh')
  const alias = String(source.alias || '').trim()
  const host = String(source.host || '').trim()
  const port = Number(source.port || (kind === 'ssh' ? 22 : 0))
  const username = String(source.username || '').trim()
  const root = normalizeWorkspaceRoot(source.root)
  const worktreeRoot = normalizeWorkspaceRoot(source.worktreeRoot || root)
  const payload = JSON.stringify([1, kind, alias, host, port, username, root, worktreeRoot])
  return 'ws_' + createHash('sha256').update(payload).digest('hex').slice(0, 24)
}

/**
 * Compute a revision hash (`rev_<16-hex>`) for the bound runtime & network.
 * Changing container instance ID, cwd, mounts, or network namespace changes
 * `targetRevision`, allowing callers to fail closed on recreated containers.
 */
export function computeTargetRevision(runtime = {}, network = {}) {
  const payload = JSON.stringify([
    1,
    String(runtime.kind || 'ssh'),
    String(runtime.instanceId || ''),
    normalizeWorkspaceRoot(runtime.cwd || ''),
    normalizeMounts(runtime.mounts),
    String(network.kind || 'ssh-host'),
    String(network.namespaceRef || ''),
    String(network.accessVia || 'ssh-host'),
  ])
  return 'rev_' + createHash('sha256').update(payload).digest('hex').slice(0, 16)
}

/**
 * Preserve byte-for-byte compatibility with v2.1 `studio-worker.js` scope hashes
 * (`~/.dsh-remote-studio/<scope>/`). Never alter tuple order or field types.
 */
export function legacyStudioScope(binding, sessionId) {
  return createHash('sha256')
    .update(JSON.stringify([sessionId, binding.alias, binding.host, binding.port, binding.username, binding.ws]))
    .digest('hex')
}
