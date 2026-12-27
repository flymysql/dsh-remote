// Host-neutral capability and authorization lease model.
//
// Zero DSH host dependencies. Capabilities are derived explicitly from the
// caller's policy and never inherited implicitly across different agents.

export const CAPABILITIES = Object.freeze({
  FILES_READ: 'files.read',
  FILES_WRITE: 'files.write',
  EXEC_RUN: 'exec.run',
  JOBS_INSPECT: 'jobs.inspect',
  JOBS_MANAGE: 'jobs.manage',
  GIT_READ: 'git.read',
  GIT_WRITE: 'git.write',
  RUNTIME_DOCKER: 'runtime.docker',
  WORKTREES_MANAGE: 'worktrees.manage',
  HANDOFF_ISSUE: 'handoff.issue',
})

const VALID_POLICIES = new Set(['read-only', 'workspace-write', 'danger-full-access'])

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'passphrase',
  'privatekey',
  'privatekeypath',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'cookie',
  'authorization',
])

/**
 * Derive normalized capabilities from a host policy. Fail-closed on unknown
 * policies or when an official execution backend restricts plugin mutations.
 */
export function capabilitiesForPolicy(policy, { official = false, bound = true, local = false } = {}) {
  if (!bound) return []
  if (local) return [CAPABILITIES.FILES_READ, CAPABILITIES.GIT_READ]
  if (official) return [CAPABILITIES.FILES_READ, CAPABILITIES.GIT_READ]
  if (!VALID_POLICIES.has(policy)) return []
  if (policy === 'read-only') {
    return [CAPABILITIES.FILES_READ, CAPABILITIES.GIT_READ, CAPABILITIES.JOBS_INSPECT]
  }
  if (policy === 'workspace-write') {
    return [
      CAPABILITIES.FILES_READ,
      CAPABILITIES.FILES_WRITE,
      CAPABILITIES.EXEC_RUN,
      CAPABILITIES.JOBS_INSPECT,
      CAPABILITIES.JOBS_MANAGE,
      CAPABILITIES.GIT_READ,
      CAPABILITIES.GIT_WRITE,
      CAPABILITIES.HANDOFF_ISSUE,
    ]
  }
  // danger-full-access
  return [
    CAPABILITIES.FILES_READ,
    CAPABILITIES.FILES_WRITE,
    CAPABILITIES.EXEC_RUN,
    CAPABILITIES.JOBS_INSPECT,
    CAPABILITIES.JOBS_MANAGE,
    CAPABILITIES.GIT_READ,
    CAPABILITIES.GIT_WRITE,
    CAPABILITIES.RUNTIME_DOCKER,
    CAPABILITIES.WORKTREES_MANAGE,
    CAPABILITIES.HANDOFF_ISSUE,
  ]
}

/**
 * Create a sanitized, non-secret authorization lease record.
 */
export function createAuthLease({
  principalRef = 'local-user',
  hostAdapter = 'unknown',
  policy = 'read-only',
  official = false,
  bound = true,
  local = false,
  grantRef = null,
  capabilities = null,
  expiresAt = null,
} = {}) {
  const normalizedPolicy = VALID_POLICIES.has(policy) ? policy : 'read-only'
  const caps = Array.isArray(capabilities)
    ? [...new Set(capabilities.filter((c) => typeof c === 'string' && c.trim()))].sort()
    : capabilitiesForPolicy(normalizedPolicy, { official, bound, local }).sort()
  const parsedExpiry = expiresAt == null ? null : Number(expiresAt)
  if (parsedExpiry !== null && (!Number.isFinite(parsedExpiry) || parsedExpiry <= 0)) {
    throw new Error('Invalid authLease.expiresAt timestamp')
  }
  return {
    principalRef: String(principalRef || 'local-user'),
    hostAdapter: String(hostAdapter || 'unknown'),
    policy: normalizedPolicy,
    official: Boolean(official),
    grantRef: grantRef ? String(grantRef) : null,
    capabilities: caps,
    expiresAt: parsedExpiry,
  }
}

export function isLeaseActive(lease, now = Date.now()) {
  if (!lease || typeof lease !== 'object') return false
  if (lease.expiresAt == null) return true
  return now < lease.expiresAt
}

export function hasCapability(lease, capability, now = Date.now()) {
  return isLeaseActive(lease, now) && Array.isArray(lease.capabilities) && lease.capabilities.includes(capability)
}

/**
 * Recursively verify that a descriptor/summary object carries no secret fields.
 */
export function assertNoSecrets(value, pathPrefix = '') {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertNoSecrets(value[i], `${pathPrefix}[${i}]`)
    return
  }
  for (const [key, entry] of Object.entries(value)) {
    const lower = key.toLowerCase()
    if (FORBIDDEN_SECRET_KEYS.has(lower)) {
      throw new Error(`Forbidden secret field in workspace descriptor: ${pathPrefix ? pathPrefix + '.' : ''}${key}`)
    }
    assertNoSecrets(entry, pathPrefix ? `${pathPrefix}.${key}` : key)
  }
}
