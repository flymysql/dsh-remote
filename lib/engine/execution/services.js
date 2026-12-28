// Host-neutral service lifecycle, ownership validation, and preview-port safety rules.
//
// Zero DSH host dependencies. Ensures runtime panels only manage processes owned
// by the current workspace/plugin and never confuse container vs SSH-host localhost.

const SERVICE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

/**
 * Validate a user-confirmed development service launch specification.
 */
export function validateServiceSpec(spec = {}) {
  if (!spec || typeof spec !== 'object') throw new Error('Service specification is required')
  const name = String(spec.name || spec.label || '').trim()
  if (!SERVICE_NAME_RE.test(name)) {
    throw new Error('Service name must be 1–64 alphanumeric/._- characters starting with a letter or digit')
  }
  const command = String(spec.command || '').trim()
  if (!command || command.length > 8192 || /[\0]/.test(command)) {
    throw new Error('Invalid service command')
  }
  const port = spec.port == null || spec.port === '' ? null : Number(spec.port)
  if (port !== null && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error('Service port must be an integer between 1024 and 65535')
  }
  const timeout = spec.timeout == null ? 86400 : Number(spec.timeout)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 604800) {
    throw new Error('Service timeout must be between 1 and 604800 seconds')
  }
  return {
    name,
    command,
    port,
    timeout,
    container: spec.container ? String(spec.container).trim() : '',
    containerId: spec.containerId ? String(spec.containerId).trim() : '',
    directory: spec.directory ? String(spec.directory).trim() : '',
  }
}

/**
 * Enforce strict process ownership: only services launched by the current
 * workspace scope (kind === 'service' and owned === true) may be stopped or
 * restarted directly from the runtime panel.
 */
export function assertManagedService(record) {
  if (!record || typeof record !== 'object') {
    throw new Error('Unknown service record')
  }
  if (record.kind !== 'service' || record.owned !== true) {
    throw new Error('Refusing to control an external or unowned process')
  }
  return record
}

/**
 * Normalize discovered listening ports and determine whether each port has a
 * verifiable loopback preview target on the SSH host.
 *
 * When the workspace runtime is Docker, container-local ports are ONLY previewable
 * if explicitly published on the SSH host (or if networkMode === 'host').
 */
export function resolvePreviewCandidates({
  listeningPorts = [],
  runtime = { kind: 'ssh' },
  containerPublishedPorts = [],
  containerNetworkMode = '',
} = {}) {
  const isDocker = runtime?.kind === 'docker'
  const hostMode = isDocker && containerNetworkMode === 'host'

  const publishedByContainerPort = new Map()
  for (const p of containerPublishedPorts || []) {
    if (!p || (p.protocol && p.protocol !== 'tcp')) continue
    const cPort = Number(p.containerPort)
    const hPort = Number(p.hostPort)
    if (!Number.isInteger(cPort) || !Number.isInteger(hPort)) continue
    const hostIp = String(p.hostIp || '127.0.0.1')
    const reachableHost = hostIp === '0.0.0.0' || hostIp === '127.0.0.1'
    if (reachableHost && !publishedByContainerPort.has(cPort)) {
      publishedByContainerPort.set(cPort, { hostPort: hPort, hostIp })
    }
  }

  const out = []
  const seen = new Set()
  for (const entry of listeningPorts || []) {
    const port = Number(entry.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    const key = `${entry.scope || (isDocker ? 'container' : 'host')}:${port}`
    if (seen.has(key)) continue
    seen.add(key)

    const processName = String(entry.process || '').slice(0, 64)
    const pid = entry.pid != null ? Number(entry.pid) : null
    const bind = String(entry.bind || '127.0.0.1')
    const owned = Boolean(entry.owned)

    if (!isDocker || hostMode || entry.scope === 'host') {
      const loopback = ['127.0.0.1', '0.0.0.0', '*'].includes(bind)
      const safePort = port >= 1024 && port <= 65535 && loopback
      out.push({
        port,
        targetPort: safePort ? port : null,
        bind,
        process: processName,
        pid,
        owned,
        scope: isDocker && hostMode ? 'host-network' : 'host',
        previewable: safePort,
        reason: safePort ? '' : loopback ? 'Privileged port (<1024)' : 'Not listening on IPv4 loopback',
      })
      continue
    }

    const mapped = publishedByContainerPort.get(port)
    if (mapped && mapped.hostPort >= 1024 && mapped.hostPort <= 65535) {
      out.push({
        port,
        targetPort: mapped.hostPort,
        bind,
        process: processName,
        pid,
        owned,
        scope: 'container-published',
        previewable: true,
        reason: '',
      })
    } else {
      out.push({
        port,
        targetPort: null,
        bind,
        process: processName,
        pid,
        owned,
        scope: 'container-private',
        previewable: false,
        reason: 'Container port is not published to the SSH host; refusing to confuse container localhost with host localhost',
      })
    }
  }
  return out.sort((a, b) => a.port - b.port)
}
