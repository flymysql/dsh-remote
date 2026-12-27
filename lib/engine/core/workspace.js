// Host-neutral Workspace 4-tuple descriptor (`source`, `runtime`, `network`, `authLease`).
//
// Zero DSH host dependencies. Used by both `dsh-remote` and standalone `unidock`.
import {
  computeTargetRevision,
  computeWorkspaceId,
  normalizeMachineRef,
  normalizeMounts,
  normalizeWorkspaceRoot,
} from './identity.js'
import { assertNoSecrets, createAuthLease } from './capabilities.js'

export const WORKSPACE_SCHEMA_VERSION = 1

const SOURCE_KINDS = new Set(['ssh', 'local'])
const RUNTIME_KINDS = new Set(['ssh', 'local', 'docker', 'k8s', 'slurm'])
const NETWORK_KINDS = new Set(['ssh-host', 'local', 'container', 'pod'])

/**
 * Construct a versioned, secret-free Workspace 4-tuple descriptor.
 */
export function createWorkspaceDescriptor({
  source = {},
  runtime = null,
  network = null,
  authLease = {},
  bundleRef = null,
} = {}) {
  assertNoSecrets({ source, runtime, network, authLease, bundleRef })

  const sourceKind = SOURCE_KINDS.has(source.kind) ? source.kind : 'ssh'
  const root = normalizeWorkspaceRoot(source.root)
  const worktreeRoot = normalizeWorkspaceRoot(source.worktreeRoot || root)
  const cleanSource = {
    kind: sourceKind,
    machineRef: String(source.machineRef || normalizeMachineRef(source)),
    alias: String(source.alias || '').trim(),
    host: String(source.host || '').trim(),
    port: Number(source.port || (sourceKind === 'ssh' ? 22 : 0)),
    username: String(source.username || '').trim(),
    root,
    worktreeRoot,
  }

  const defaultRuntimeKind = sourceKind === 'local' ? 'local' : 'ssh'
  const rawRuntime = runtime || {}
  const runtimeKind = RUNTIME_KINDS.has(rawRuntime.kind) ? rawRuntime.kind : defaultRuntimeKind
  const cleanRuntime = {
    kind: runtimeKind,
    instanceId: String(rawRuntime.instanceId || ''),
    name: String(rawRuntime.name || ''),
    image: String(rawRuntime.image || ''),
    imageDigest: String(rawRuntime.imageDigest || ''),
    portableImageName: String(rawRuntime.portableImageName || ''),
    os: String(rawRuntime.os || ''),
    arch: String(rawRuntime.arch || ''),
    tools: Array.isArray(rawRuntime.tools)
      ? rawRuntime.tools
        .filter((t) => t && typeof t.name === 'string' && t.name.trim())
        .map((t) => ({ name: String(t.name).trim(), version: String(t.version || '').trim() }))
      : [],
    cwd: normalizeWorkspaceRoot(rawRuntime.cwd || root),
    mounts: normalizeMounts(rawRuntime.mounts),
  }

  const defaultNetworkKind = runtimeKind === 'docker' ? 'container' : (sourceKind === 'local' ? 'local' : 'ssh-host')
  const rawNetwork = network || {}
  const networkKind = NETWORK_KINDS.has(rawNetwork.kind) ? rawNetwork.kind : defaultNetworkKind
  const cleanNetwork = {
    kind: networkKind,
    namespaceRef: String(rawNetwork.namespaceRef || (runtimeKind === 'docker' ? cleanRuntime.instanceId : cleanSource.machineRef)),
    accessVia: String(rawNetwork.accessVia || (sourceKind === 'local' ? 'local' : 'ssh-host')),
  }

  const cleanLease = createAuthLease({
    ...authLease,
    local: sourceKind === 'local',
  })

  const workspaceId = computeWorkspaceId(cleanSource)
  const targetRevision = computeTargetRevision(cleanRuntime, cleanNetwork)

  const descriptor = {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    workspaceId,
    targetRevision,
    source: cleanSource,
    runtime: cleanRuntime,
    network: cleanNetwork,
    authLease: cleanLease,
    bundleRef: bundleRef && typeof bundleRef === 'object'
      ? {
        name: String(bundleRef.name || '').trim(),
        version: String(bundleRef.version || '').trim(),
        digest: String(bundleRef.digest || '').trim(),
      }
      : null,
  }
  return descriptor
}

/**
 * Convenience host-neutral constructor for callers holding a plain binding and
 * optional runtime/network metadata.
 */
export function describeWorkspace(binding = {}, runtime = null, extra = {}) {
  const local = Boolean(binding.local)
  return createWorkspaceDescriptor({
    source: {
      kind: local ? 'local' : 'ssh',
      alias: binding.alias || '',
      host: binding.host || '',
      port: binding.port || (local ? 0 : 22),
      username: binding.username || '',
      root: binding.ws || binding.root || '',
      worktreeRoot: extra.worktreeRoot || binding.ws || binding.root || '',
    },
    runtime,
    network: extra.network || null,
    authLease: extra.authLease || {
      principalRef: 'local-user',
      hostAdapter: extra.hostAdapter || 'unidock',
      policy: extra.policy || 'read-only',
      official: Boolean(extra.official),
      bound: binding.bound !== false,
    },
    bundleRef: extra.bundleRef || null,
  })
}

const PORTABLE_IMAGE_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/
const SHA256_DIGEST_RE = /^sha256:[a-f0-9]{64}$/
const PORTABLE_OS = new Set(['linux', 'darwin', 'windows'])
const PORTABLE_ARCH = new Set(['amd64', 'arm64'])

/**
 * Strict whitelist projection of a Workspace descriptor into portable Unidock
 * Bundle runtime requirements. Never propagates hostnames, usernames, local
 * paths, real container IDs, internal registry URLs, or credentials.
 */
export function projectRuntimeRequirements(workspace) {
  if (!workspace || typeof workspace !== 'object') {
    throw new Error('Workspace descriptor is required')
  }
  const rt = workspace.runtime || {}
  const kind = rt.kind === 'docker' ? 'docker' : 'host'
  const out = {
    kind,
    os: PORTABLE_OS.has(rt.os) ? rt.os : 'linux',
    arch: PORTABLE_ARCH.has(rt.arch) ? rt.arch : 'amd64',
  }
  if (kind === 'docker') {
    const logicalName = PORTABLE_IMAGE_NAME_RE.test(rt.portableImageName || '')
      ? rt.portableImageName
      : ''
    const digest = SHA256_DIGEST_RE.test(rt.imageDigest || '') ? rt.imageDigest : ''
    if (logicalName || digest) {
      out.image = {
        ...(logicalName ? { name: logicalName } : {}),
        ...(digest ? { digest } : {}),
      }
    }
  }
  if (Array.isArray(rt.tools) && rt.tools.length) {
    out.tools = rt.tools
      .filter((t) => t && PORTABLE_IMAGE_NAME_RE.test(t.name || ''))
      .map((t) => ({ name: t.name, ...(t.version ? { version: String(t.version).slice(0, 64) } : {}) }))
  }
  return out
}

/**
 * Compare portable runtime requirements against probed target capabilities.
 * Returns structured `{ status: 'compatible' | 'missing' | 'incompatible', missing, incompatible }`.
 */
export function checkWorkspaceCompatibility(requirements = {}, capabilities = {}) {
  const missing = []
  const incompatible = []

  const reqKind = requirements.kind || 'host'
  const availKinds = new Set(Array.isArray(capabilities.runtimes) ? capabilities.runtimes : ['host'])
  if (!availKinds.has(reqKind)) missing.push({ field: 'runtime.kind', required: reqKind })

  if (requirements.os && capabilities.os && requirements.os !== capabilities.os) {
    incompatible.push({ field: 'runtime.os', required: requirements.os, actual: capabilities.os })
  } else if (requirements.os && !capabilities.os) {
    missing.push({ field: 'runtime.os', required: requirements.os })
  }

  if (requirements.arch && capabilities.arch && requirements.arch !== capabilities.arch) {
    incompatible.push({ field: 'runtime.arch', required: requirements.arch, actual: capabilities.arch })
  } else if (requirements.arch && !capabilities.arch) {
    missing.push({ field: 'runtime.arch', required: requirements.arch })
  }

  if (reqKind === 'docker' && requirements.image?.digest) {
    const actualDigest = capabilities.imageDigest || ''
    if (!actualDigest) {
      missing.push({ field: 'runtime.image.digest', required: requirements.image.digest })
    } else if (actualDigest !== requirements.image.digest) {
      incompatible.push({ field: 'runtime.image.digest', required: requirements.image.digest, actual: actualDigest })
    }
  }

  const availTools = capabilities.tools && typeof capabilities.tools === 'object' ? capabilities.tools : {}
  for (const tool of requirements.tools || []) {
    if (!tool?.name) continue
    if (!availTools[tool.name]) {
      missing.push({ field: `runtime.tools.${tool.name}`, required: tool.version || 'any' })
    }
  }

  const status = incompatible.length ? 'incompatible' : (missing.length ? 'missing' : 'compatible')
  return { status, missing, incompatible }
}

/**
 * Produce a safe, compact summary suitable for UI target bars, HTTP context
 * endpoints, and CLI/MCP inspection without exposing internal paths or secrets.
 */
export function summarizeWorkspaceDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') return null
  assertNoSecrets(descriptor)
  const { workspaceId, targetRevision, source, runtime, network, authLease, bundleRef } = descriptor
  return {
    schemaVersion: descriptor.schemaVersion || WORKSPACE_SCHEMA_VERSION,
    workspaceId,
    targetRevision,
    source: {
      kind: source.kind,
      machineRef: source.machineRef,
      root: source.root,
      worktreeRoot: source.worktreeRoot,
    },
    runtime: {
      kind: runtime.kind,
      instanceId: runtime.instanceId,
      name: runtime.name,
      image: runtime.image,
      cwd: runtime.cwd,
      mounts: runtime.mounts,
    },
    network: {
      kind: network.kind,
      namespaceRef: network.namespaceRef,
      accessVia: network.accessVia,
    },
    authLease: {
      principalRef: authLease.principalRef,
      hostAdapter: authLease.hostAdapter,
      policy: authLease.policy,
      official: authLease.official,
      grantRef: authLease.grantRef,
      capabilities: [...authLease.capabilities],
      expiresAt: authLease.expiresAt,
    },
    bundleRef: bundleRef || null,
  }
}

/**
 * Detect whether a user's currently browsed directory/worktree differs from
 * the workspace descriptor's bound execution source root.
 */
export function hasTargetDrift(descriptor, browsingRoot) {
  if (!descriptor?.source?.root || !browsingRoot) return false
  return normalizeWorkspaceRoot(browsingRoot) !== normalizeWorkspaceRoot(descriptor.source.root)
}
