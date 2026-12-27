import { posix } from 'node:path'
import { computeTargetRevision, normalizeMounts, normalizeWorkspaceRoot } from '../core/identity.js'

function targetError(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code })
}

function absolutePath(value) {
  if (typeof value !== 'string' || !posix.isAbsolute(value) || value.includes('\0') ||
      value.split('/').includes('..')) return ''
  return normalizeWorkspaceRoot(posix.normalize(value))
}

function contains(root, path) {
  return root === '/' || path === root || path.startsWith(root + '/')
}

export function resolveContainerWorkspaceMount(hostWorkspaceRoot, mounts) {
  const root = absolutePath(hostWorkspaceRoot)
  const binds = normalizeMounts(mounts).filter(m => absolutePath(m.source) && absolutePath(m.target))
  const candidates = binds.filter(m => root && contains(m.source, root))
    .sort((a, b) => b.source.length - a.source.length)
  for (const mount of candidates) {
    const containerCwd = posix.join(mount.target, posix.relative(mount.source, root))
    // A second bind can hide a subdirectory of a broader mapping.
    if (binds.some(m => m.target !== mount.target && contains(mount.target, m.target) &&
        contains(m.target, containerCwd))) continue
    const { readOnly } = mount
    return {
      matched: true, containerCwd, mount, readOnly,
      warning: readOnly ? 'The workspace bind mount is read-only.' : '',
    }
  }
  return {
    matched: false, containerCwd: '', mount: null, readOnly: false,
    warning: 'No matching workspace bind mount. The container may have different source files.',
  }
}

function dockerNetwork({ id, ports }) {
  return {
    kind: 'container',
    namespaceRef: id,
    accessVia: 'ssh-host',
    publishedPorts: Array.isArray(ports) ? ports.filter(p => validPort(p?.hostPort)) : [],
  }
}

export function buildDockerRuntimeTarget(containerInspect, hostWorkspaceRoot, { cwdOverride } = {}) {
  const { id, name, image, imageDigest, workingDir } = containerInspect
  if (typeof id !== 'string' || !id.trim()) throw new Error('Container ID required')
  const mounts = normalizeMounts(containerInspect.mounts)
  const mapping = resolveContainerWorkspaceMount(hostWorkspaceRoot, mounts)
  const cwd = absolutePath(cwdOverride || mapping.containerCwd || workingDir || '/')
  if (!cwd) throw new Error('Absolute container directory required (no ".." components)')
  const mountVerified = mapping.matched && cwd === mapping.containerCwd
  const runtime = {
    kind: 'docker',
    instanceId: id,
    name: name || '',
    image: image || '',
    imageDigest: imageDigest || '',
    cwd,
    mounts,
    mountVerified,
    mountWarning: mapping.matched && !mountVerified
      ? 'The selected directory differs from the mapped workspace. Source files may differ.'
      : mapping.warning,
  }
  const network = dockerNetwork(containerInspect)
  return { runtime, network, targetRevision: computeTargetRevision(runtime, network) }
}

/** Verify a pinned execution directory against a fresh worker inspection. */
export function verifyDockerTargetConsistency(savedTarget, liveInspect) {
  const { runtime, network, targetRevision } = savedTarget
  if (!runtime?.instanceId || runtime.instanceId !== liveInspect?.id) {
    throw targetError('CONTAINER_REPLACED', 'Container ID changed. Rebind the execution target.')
  }
  if (liveInspect.running !== true || (liveInspect.status && liveInspect.status !== 'running')) {
    throw targetError('CONTAINER_NOT_RUNNING', 'The bound container is not running.')
  }
  if (JSON.stringify(normalizeMounts(runtime.mounts)) !== JSON.stringify(normalizeMounts(liveInspect.mounts))) {
    throw targetError('MOUNT_DRIFT', 'Container bind mounts changed. Recheck the workspace mapping.')
  }
  // The chosen exec cwd may differ from the image's default WorkingDir.
  const liveRuntime = { kind: 'docker', instanceId: liveInspect.id, cwd: runtime.cwd, mounts: liveInspect.mounts }
  if (!network || computeTargetRevision(runtime, network) !== targetRevision ||
      computeTargetRevision(liveRuntime, dockerNetwork(liveInspect)) !== targetRevision) {
    throw targetError('TARGET_REVISION_CHANGED', 'The execution target changed. Rebind before running.')
  }
  return { ok: true, targetRevision }
}

function validPort(value) {
  return (typeof value === 'number' || typeof value === 'string') &&
    /^[0-9]{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535
}

// Studio's SSH forward connects to 127.0.0.1 on the host, over TCP only.
export function resolveContainerPreviewPort(containerInspect, containerPort) {
  if (!validPort(containerPort)) return { reachable: false, reason: 'Invalid container port.' }
  const { networkMode, ports, running, status } = containerInspect
  if (running === false || (status && status !== 'running')) {
    return { reachable: false, reason: 'The container is not running.' }
  }
  if (networkMode === 'host') return { reachable: true, hostPort: Number(containerPort) }
  const binding = Array.isArray(ports) && ports.find(p =>
    p?.protocol === 'tcp' && validPort(p.containerPort) && Number(p.containerPort) === Number(containerPort) &&
    (p.hostIp === '127.0.0.1' || p.hostIp === '0.0.0.0') && validPort(p.hostPort))
  if (binding) return { reachable: true, hostPort: Number(binding.hostPort) }
  return { reachable: false, reason: 'No TCP port published on the host IPv4 loopback interface.' }
}
