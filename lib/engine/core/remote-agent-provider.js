// Pure zero-dependency provider resolution and secret-safe material builder
// for detached remote headless Coding Agents (RFC #737).
//
// Security invariants:
//   - Default mode is `remote-own` (zero local credentials leave the host).
//   - `inherit` mode requires explicit opt-in (`allowInherit: true`).
//   - API keys are NEVER placed in CLI argv, task metadata, or receipts.
//   - Protocol compatibility is validated before any remote launch occurs.

export const PROVIDER_MODES = Object.freeze(['remote-own', 'task', 'inherit'])
export const SUPPORTED_PROTOCOLS = Object.freeze(['deepseek', 'openai', 'anthropic', 'google'])

const PROTOCOL_ENV_MAP = Object.freeze({
  deepseek: { key: 'DEEPSEEK_API_KEY', baseUrl: 'DEEPSEEK_BASE_URL' },
  openai: { key: 'OPENAI_API_KEY', baseUrl: 'OPENAI_BASE_URL' },
  anthropic: { key: 'ANTHROPIC_API_KEY', baseUrl: 'ANTHROPIC_BASE_URL' },
  google: { key: 'GEMINI_API_KEY', baseUrl: 'GOOGLE_GEMINI_BASE_URL' },
})

const PI_API_FORMAT = Object.freeze({
  deepseek: 'openai-completions',
  openai: 'openai-completions',
  anthropic: 'anthropic-messages',
  google: 'google-generative-ai',
})

const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/

export class RemoteAgentProviderError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'RemoteAgentProviderError'
    this.code = code
  }
}

function normalizeProtocol(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw) return ''
  if (raw === 'openai-compatible' || raw === 'openai-completions') return 'openai'
  if (raw === 'gemini') return 'google'
  return raw
}

function validateUrl(value, fieldName) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', `Invalid ${fieldName}: must be a valid http(s) URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', `Invalid ${fieldName}: only http and https URLs are supported`)
  }
  if (parsed.username || parsed.password) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', `Invalid ${fieldName}: embedded URI credentials are not allowed`)
  }
  return raw
}

function validateModel(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw.length > 200 || !SAFE_ID_RE.test(raw)) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', 'Invalid model identifier')
  }
  return raw
}

function validateProviderSpec(spec, source, supportedProtocols) {
  if (!spec || typeof spec !== 'object') {
    throw new RemoteAgentProviderError('PROVIDER_INCOMPLETE', `Provider configuration is required for mode "${source}"`)
  }
  const protocol = normalizeProtocol(spec.protocol)
  if (!protocol || !SUPPORTED_PROTOCOLS.includes(protocol)) {
    throw new RemoteAgentProviderError(
      'PROTOCOL_UNSUPPORTED',
      `Unsupported provider protocol "${spec.protocol || ''}" (expected one of: ${SUPPORTED_PROTOCOLS.join(', ')})`,
    )
  }
  if (Array.isArray(supportedProtocols) && supportedProtocols.length > 0 && !supportedProtocols.includes(protocol)) {
    throw new RemoteAgentProviderError(
      'PROTOCOL_UNSUPPORTED',
      `Target remote agent driver does not support protocol "${protocol}"`,
    )
  }
  const apiKey = String(spec.apiKey || '').trim()
  if (!apiKey) {
    throw new RemoteAgentProviderError('PROVIDER_INCOMPLETE', `Provider "${protocol}" requires a non-empty apiKey for mode "${source}"`)
  }
  const baseURL = validateUrl(spec.baseURL, 'baseURL')
  const model = validateModel(spec.model)
  const providerName = spec.providerName ? String(spec.providerName).trim() : protocol
  if (providerName && !/^[A-Za-z0-9._-]+$/.test(providerName)) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', 'Invalid providerName')
  }
  return { source, protocol, providerName, model, baseURL, apiKey }
}

/**
 * Resolve the effective provider configuration using three-tier precedence:
 *   1. `task`       — explicit per-task provider override
 *   2. `remote-own` — default; use whatever provider is configured on the remote host
 *   3. `inherit`    — opt-in inheritance from the local DSH session provider
 *
 * @param {object} [opts]
 * @param {'remote-own'|'task'|'inherit'} [opts.mode]
 * @param {object|null} [opts.taskProvider]
 * @param {object|null} [opts.remoteProfile]
 * @param {object|null} [opts.localProvider]
 * @param {boolean} [opts.allowInherit=false]
 * @param {string[]} [opts.supportedProtocols]
 */
export function resolveRemoteProvider({
  mode,
  taskProvider = null,
  remoteProfile = null,
  localProvider = null,
  allowInherit = false,
  supportedProtocols = [],
} = {}) {
  const effectiveMode = mode || (taskProvider ? 'task' : 'remote-own')
  if (!PROVIDER_MODES.includes(effectiveMode)) {
    throw new RemoteAgentProviderError(
      'INVALID_PROVIDER_MODE',
      `Unsupported provider mode "${effectiveMode}" (expected: ${PROVIDER_MODES.join(', ')})`,
    )
  }
  if (effectiveMode === 'task') {
    return validateProviderSpec(taskProvider, 'task', supportedProtocols)
  }
  if (effectiveMode === 'inherit') {
    if (allowInherit !== true) {
      throw new RemoteAgentProviderError(
        'INHERIT_NOT_AUTHORIZED',
        'Inheriting local agent credentials requires explicit opt-in (allowInherit: true)',
      )
    }
    return validateProviderSpec(localProvider, 'inherit', supportedProtocols)
  }
  // Default: remote-own — never export local credentials.
  const protocol = normalizeProtocol(remoteProfile?.protocol)
  const model = validateModel(remoteProfile?.model)
  const providerName = remoteProfile?.providerName ? String(remoteProfile.providerName).trim() : protocol
  if (providerName && !/^[A-Za-z0-9._-]+$/.test(providerName)) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', 'Invalid remoteProfile.providerName')
  }
  return {
    source: 'remote-own',
    protocol,
    providerName,
    model,
    baseURL: '',
    apiKey: '',
  }
}

/**
 * Translate a resolved provider into ephemeral secret material (env vars and/or
 * private 0600 config files) for a specific remote headless driver.
 *
 * API keys are placed ONLY in `env` or `files` (mode 0o600), NEVER in CLI argv.
 *
 * @param {string} driverId
 * @param {ReturnType<typeof resolveRemoteProvider>} resolved
 * @returns {{env: Record<string, string>, files: Array<{relPath: string, mode: number, content: string}>, providerName: string, model: string}}
 */
export function buildDriverProviderMaterial(driverId, resolved) {
  const base = {
    env: {},
    files: [],
    providerName: resolved?.providerName || '',
    model: resolved?.model || '',
  }
  if (driverId === 'pi') {
    base.env.PI_SKIP_VERSION_CHECK = '1'
    base.env.PI_TELEMETRY = '0'
  }
  if (!resolved || resolved.source === 'remote-own') return base

  const mapping = PROTOCOL_ENV_MAP[resolved.protocol]
  if (!mapping) {
    throw new RemoteAgentProviderError('PROTOCOL_UNSUPPORTED', `No env mapping for protocol "${resolved.protocol}"`)
  }

  if (driverId === 'dsh-headless') {
    base.env[mapping.key] = resolved.apiKey
    if (resolved.baseURL) base.env[mapping.baseUrl] = resolved.baseURL
    return base
  }

  if (driverId === 'pi') {
    if (resolved.baseURL) {
      // Custom gateway / OpenAI-compatible or Anthropic-compatible endpoint:
      // emit a task-private 0600 models.json under PI_CODING_AGENT_DIR and
      // reference the API key through an ephemeral env var rather than argv.
      const customProviderName = resolved.providerName || `dsh-${resolved.protocol}`
      const apiFormat = PI_API_FORMAT[resolved.protocol] || 'openai-completions'
      const modelId = resolved.model || 'default'
      base.env.DSH_REMOTE_AGENT_API_KEY = resolved.apiKey
      base.providerName = customProviderName
      base.model = modelId
      base.files.push({
        relPath: 'pi-agent/models.json',
        mode: 0o600,
        content: JSON.stringify({
          providers: {
            [customProviderName]: {
              baseUrl: resolved.baseURL,
              api: apiFormat,
              // Pi's models.json schema requires a `$NAME` prefix for env-var
              // interpolation; without `$`, the string is sent as a literal key.
              apiKey: '$DSH_REMOTE_AGENT_API_KEY',
              models: [{ id: modelId }],
            },
          },
        }, null, 2) + '\n',
      })
      return base
    }
    base.env[mapping.key] = resolved.apiKey
    return base
  }

  // Generic fallback for future drivers: supply standard protocol env vars.
  base.env[mapping.key] = resolved.apiKey
  if (resolved.baseURL) base.env[mapping.baseUrl] = resolved.baseURL
  return base
}

/**
 * Strip secret fields before persisting a provider summary in task metadata or
 * local receipts.
 */
export function sanitizeProviderForReceipt(resolved) {
  if (!resolved || typeof resolved !== 'object') return { source: 'remote-own' }
  return {
    source: String(resolved.source || 'remote-own'),
    ...(resolved.protocol ? { protocol: String(resolved.protocol) } : {}),
    ...(resolved.providerName ? { providerName: String(resolved.providerName) } : {}),
    ...(resolved.model ? { model: String(resolved.model) } : {}),
    ...(resolved.baseURL ? { baseURL: String(resolved.baseURL) } : {}),
  }
}
