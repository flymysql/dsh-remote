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
