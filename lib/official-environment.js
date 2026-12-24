// alpha.4 official Environment mapping. Only a mirror created through the SAME
// concrete SSH config alias is eligible; display names and path strings alone
// are never treated as host identity.
import { normalizeRemotePath } from './paths.js'

export const OFFICIAL_TOOL_NAME = 'rw_environment'

export function officialHandleForAlias(alias) {
  const value = String(alias || '').trim()
  return value && !/[\s*?!,]/.test(value) ? 'ssh-' + value : ''
}

/** Canonical comparison spelling for a POSIX remote directory. The official
 * daemon returns realpath; macOS's /var ↔ /private/var alias must not reject
 * an otherwise identical workspace. Other symlink spellings fail closed. */
export function canonicalOfficialDirectory(value) {
  const normalized = normalizeRemotePath(String(value || '').trim())
  if (!normalized.startsWith('/')) return ''
  return normalized === '/private/var' || normalized.startsWith('/private/var/')
    ? normalized.slice('/private'.length)
    : normalized
}

export function evaluateOfficialBinding({ binding, selection, hosts = [], aliasMatched = true } = {}) {
  const fail = (code, message) => ({ supported: false, code, message })
  if (!binding?.bound || !binding.ws) return fail('OFFICIAL_BINDING_REQUIRED', 'Open the session in a dsh-remote mirror before selecting official execution.')
  const alias = String(binding.alias || '').trim()
  if (!alias) return fail('OFFICIAL_ALIAS_REQUIRED', 'Official execution currently supports only a mirror bound through the same SSH config alias.')
  const handle = officialHandleForAlias(alias)
  if (!handle) return fail('OFFICIAL_ALIAS_INVALID', 'The workspace SSH alias is not a concrete Host name supported by official Environment.')
  if (!aliasMatched) return fail('OFFICIAL_ALIAS_UNKNOWN', `SSH config no longer resolves the workspace alias "${alias}".`)
  if (!hosts.some(host => !host.local && host.handle === handle)) return fail('OFFICIAL_HOST_MISSING', `Official Environment does not register "${handle}" for this workspace alias.`)
  const workspace = canonicalOfficialDirectory(binding.ws)
  const cwd = canonicalOfficialDirectory(selection?.cwd || binding.ws)
  if (!workspace || !cwd) return fail('OFFICIAL_DIRECTORY_UNSUPPORTED', 'Official execution requires an absolute POSIX workspace directory.')
  if (selection?.host && selection.host !== handle) return fail('OFFICIAL_HOST_MISMATCH', `Official host "${selection.host}" does not match the workspace alias "${alias}".`)
  if (workspace !== cwd) return fail('OFFICIAL_DIRECTORY_MISMATCH', `Official directory "${selection.cwd}" does not match the bound workspace "${binding.ws}".`)
  return { supported: true, handle, cwd: selection?.cwd || binding.ws, workspace: binding.ws, alias }
}

/**
 * Resolve the host's official remote-execution service across DSH lines:
 * - 0.2.3-alpha.4: `toolEnvironments`
 * - 0.3.0-rc.*:    `toolExecHosts`
 * - 0.4.0-alpha.*: `execHostPolicy` + `execHosts`
 *
 * Normalizes the 0.4.0 `execHostPolicy` + `execHosts` pair onto the same
 * `{ hosts(), selectionOf(session), set(session, target, agent) }` shape.
 */
export function resolveOfficialService(ctx) {
  if (!ctx || typeof ctx.get !== 'function') return null
  const legacy = ctx.get('toolExecHosts') ?? ctx.get('toolEnvironments')
  if (legacy) return legacy
  const policy = ctx.get('execHostPolicy')
  if (!policy) return null
  const execHosts = ctx.get('execHosts')
  return {
    hosts() {
      const local = { handle: policy.localAlias || 'local', local: true }
      const remote = typeof execHosts?.list === 'function'
        ? execHosts.list().map(h => ({ handle: String(h.handle), displayName: h.displayName, local: false }))
        : []
      return [local, ...remote]
    },
    selectionOf(session) {
      const current = policy.currentHost(session)
      if (!current || current.kind !== 'exec-host') return undefined
      return { host: String(current.id), cwd: String(current.cwd || '') }
    },
    async set(session, target, agent) {
      const liveAgent = agent || ctx.get('agents')?.get?.(session?.id)
      if (!liveAgent) throw new Error('A live agent is required to switch execution host.')
      const previousAllowed = typeof policy.allowedHosts === 'function' ? policy.allowedHosts(session) : null
      const nextHost = target
        ? { kind: 'exec-host', id: target.host, cwd: target.cwd }
        : { kind: 'local' }
      policy.setAllowedHosts(session, [nextHost])
      try {
        await policy.setCurrentHost(liveAgent, nextHost)
      } catch (error) {
        if (Array.isArray(previousAllowed) && previousAllowed.length) {
          try { policy.setAllowedHosts(session, previousAllowed) } catch { /* best-effort rollback */ }
        }
        throw error
      }
      return target ? { host: target.host, cwd: target.cwd } : undefined
    },
  }
}
