// DSH host adapter for constructing host-neutral Workspace descriptors from
// DSH session bindings while preserving legacy `studio-worker` scope hashes.
import { createWorkspaceDescriptor, summarizeWorkspaceDescriptor } from '../../engine/core/workspace.js'
import { legacyStudioScope, normalizeMachineRef } from '../../engine/core/identity.js'

/**
 * Build a host-neutral Workspace 4-tuple descriptor from a DSH binding object.
 * Does not mutate or drop any existing binding fields expected by legacy callers.
 */
export function descriptorFromDshBinding(binding, {
  sessionId = '',
  policy = 'read-only',
  official = false,
  runtime = null,
  network = null,
  worktreeRoot = '',
  bundleRef = null,
} = {}) {
  if (!binding || typeof binding !== 'object') {
    throw new Error('Cannot build workspace descriptor without a binding')
  }
  const local = Boolean(binding.local)
  const source = local
    ? {
      kind: 'local',
      machineRef: 'local',
      alias: '',
      host: '',
      port: 0,
      username: '',
      root: binding.ws || '',
      worktreeRoot: worktreeRoot || binding.ws || '',
    }
    : {
      kind: 'ssh',
      machineRef: normalizeMachineRef(binding),
      alias: binding.alias || '',
      host: binding.host || '',
      port: Number(binding.port || 22),
      username: binding.username || '',
      root: binding.ws || '',
      worktreeRoot: worktreeRoot || binding.ws || '',
    }

  const descriptor = createWorkspaceDescriptor({
    source,
    runtime,
    network,
    bundleRef,
    authLease: {
      principalRef: 'local-user',
      hostAdapter: 'dsh',
      policy,
      official,
      bound: Boolean(binding.bound),
      local,
      grantRef: sessionId ? `dsh:${sessionId}` : null,
    },
  })

  return descriptor
}

/**
 * Attach descriptor metadata onto a DSH binding object without breaking
 * existing property consumers (`pool`, `ws`, `host`, `alias`, `bound`, `local`).
 */
export function attachWorkspaceDescriptor(binding, options = {}) {
  if (!binding || typeof binding !== 'object') return binding
  const descriptor = descriptorFromDshBinding(binding, options)
  const summary = summarizeWorkspaceDescriptor(descriptor)
  const scope = (!binding.local && options.sessionId)
    ? legacyStudioScope(binding, options.sessionId)
    : null
  return {
    ...binding,
    workspaceId: descriptor.workspaceId,
    targetRevision: descriptor.targetRevision,
    descriptor,
    descriptorSummary: summary,
    ...(scope ? { legacyScope: scope } : {}),
  }
}
