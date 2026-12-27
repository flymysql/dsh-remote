import { createWorkspaceDescriptor } from '../core/workspace.js'

// Use the same normalization and revision rules as a full SSH workspace.
export function buildHostRuntimeTarget({ cwd, os, arch, tools, machineRef } = {}) {
  const { runtime, network, targetRevision } = createWorkspaceDescriptor({
    source: { kind: 'ssh', root: cwd, machineRef },
    runtime: { kind: 'ssh', os, arch, tools },
  })
  return { runtime, network, targetRevision }
}

export function createHostRuntime({ cwd, os, arch, tools } = {}) {
  return buildHostRuntimeTarget({ cwd, os, arch, tools }).runtime
}

export function createHostNetwork({ machineRef } = {}) {
  return buildHostRuntimeTarget({ machineRef }).network
}
