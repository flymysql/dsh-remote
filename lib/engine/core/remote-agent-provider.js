// Pure zero-dependency provider resolution and secret-safe material builder
// for detached remote headless Coding Agents (RFC #737).
//
// Security invariants:
//   - Default mode is `remote-own` (zero local credentials leave the host).
//   - `inherit` mode requires explicit opt-in (`allowInherit: true`).
//   - API keys are NEVER placed in CLI argv, task metadata, or receipts.
//   - Protocol compatibility is validated before any remote launch occurs.

export const PROVIDER_MODES = Object.freeze(['auto', 'remote-own', 'task', 'inherit'])
export const SUPPORTED_PROTOCOLS = Object.freeze(['deepseek', 'openai', 'anthropic', 'google'])
export const TIER_STRATEGIES = Object.freeze(['single', 'high-low'])
export const MODEL_TIERS = Object.freeze(['high', 'low'])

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

/**
 * Parse simple KEY=VALUE lines from a `.env` file without mutating process.env.
 */
export function parseDotEnvText(text) {
  const out = {}
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = line.slice(idx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

/**
 * Extract the active local DSH session's model/provider/gateway configuration
 * from `agent.model.current()`, `process.env`, and `$DSH_HOME/.env`.
 *
 * Returns `null` when no exportable API key is available locally (for example,
 * GUI-only OAuth sign-in), allowing `auto` mode to fall back to `remote-own`.
 */
export function extractLocalDshProvider({ selection = null, env = process.env, dotenvText = '' } = {}) {
  const dotenv = dotenvText ? parseDotEnvText(dotenvText) : {}
  const lookup = (name) => {
    const fromEnv = env && env[name] !== undefined ? String(env[name]).trim() : ''
    if (fromEnv) return fromEnv
    return dotenv[name] ? String(dotenv[name]).trim() : ''
  }
  const sel = selection && typeof selection === 'object' ? selection : null
  const selProvider = String(sel?.provider || sel?.providerName || '').trim()
  const selProtocol = normalizeProtocol(sel?.protocol || selProvider)
  const candidates = selProtocol && SUPPORTED_PROTOCOLS.includes(selProtocol)
    ? [selProtocol]
    : (selProvider ? ['openai', ...SUPPORTED_PROTOCOLS] : [...SUPPORTED_PROTOCOLS])

  for (const proto of candidates) {
    const map = PROTOCOL_ENV_MAP[proto]
    if (!map) continue
    const apiKey = String(sel?.apiKey || '').trim() || lookup(map.key)
    if (!apiKey) continue
    const baseURL = String(sel?.baseURL || sel?.baseUrl || '').trim() || lookup(map.baseUrl)
    const model = String(sel?.model || '').trim()
    return {
      protocol: proto,
      providerName: selProvider || proto,
      model,
      baseURL,
      apiKey,
    }
  }
  return null
}

/**
 * Normalize an optional high/low model tiering policy (DSH "高低搭配" strategy).
 */
export function normalizeTierPolicy(raw) {
  if (!raw || typeof raw !== 'object') return null
  const strategy = String(raw.strategy || 'single').trim().toLowerCase()
  if (!TIER_STRATEGIES.includes(strategy)) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', `Unsupported tier strategy "${strategy}"`)
  }
  const selectedTier = raw.selectedTier ? String(raw.selectedTier).trim().toLowerCase() : ''
  if (selectedTier && !MODEL_TIERS.includes(selectedTier)) {
    throw new RemoteAgentProviderError('INVALID_PROVIDER_CONFIG', `Unsupported selectedTier "${selectedTier}"`)
  }
  const cleanTier = (entry) => {
    if (!entry || typeof entry !== 'object') return null
    const protocol = normalizeProtocol(entry.protocol)
    const model = validateModel(entry.model)
    const baseURL = validateUrl(entry.baseURL, 'tier.baseURL')
    const apiKey = entry.apiKey ? String(entry.apiKey).trim() : ''
    return { ...(protocol ? { protocol } : {}), ...(model ? { model } : {}), ...(baseURL ? { baseURL } : {}), ...(apiKey ? { apiKey } : {}) }
  }
  return {
    strategy,
    ...(selectedTier ? { selectedTier } : {}),
    ...(raw.high ? { high: cleanTier(raw.high) } : {}),
    ...(raw.low ? { low: cleanTier(raw.low) } : {}),
  }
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
  tierPolicy = null,
  allowInherit = false,
  supportedProtocols = [],
} = {}) {
  const normalizedTier = normalizeTierPolicy(tierPolicy)
  const applyTier = (spec) => {
    if (!spec || !normalizedTier || normalizedTier.strategy !== 'high-low' || !normalizedTier.selectedTier) return spec
    const tierCfg = normalizedTier[normalizedTier.selectedTier]
    if (!tierCfg) return spec
    return {
      ...spec,
      ...(tierCfg.protocol ? { protocol: tierCfg.protocol } : {}),
      ...(tierCfg.model ? { model: tierCfg.model } : {}),
      ...(tierCfg.baseURL ? { baseURL: tierCfg.baseURL } : {}),
      ...(tierCfg.apiKey ? { apiKey: tierCfg.apiKey } : {}),
    }
  }
  const effectiveMode = mode || (taskProvider ? 'task' : 'remote-own')
  if (!PROVIDER_MODES.includes(effectiveMode)) {
    throw new RemoteAgentProviderError(
      'INVALID_PROVIDER_MODE',
      `Unsupported provider mode "${effectiveMode}" (expected: ${PROVIDER_MODES.join(', ')})`,
    )
  }
  if (effectiveMode === 'task') {
    const out = validateProviderSpec(applyTier(taskProvider), 'task', supportedProtocols)
    return normalizedTier ? { ...out, tierPolicy: normalizedTier } : out
  }
  if (effectiveMode === 'auto') {
    if (allowInherit === true && localProvider) {
      const out = validateProviderSpec(applyTier(localProvider), 'inherit', supportedProtocols)
      return normalizedTier ? { ...out, tierPolicy: normalizedTier } : out
    }
    // Fall back gracefully to remote-own when no local exportable provider exists.
  }
  if (effectiveMode === 'inherit') {
    if (allowInherit !== true) {
      throw new RemoteAgentProviderError(
        'INHERIT_NOT_AUTHORIZED',
        'Inheriting local agent credentials requires explicit opt-in (allowInherit: true)',
      )
    }
    const out = validateProviderSpec(applyTier(localProvider), 'inherit', supportedProtocols)
    return normalizedTier ? { ...out, tierPolicy: normalizedTier } : out
  }
  // Default / fallback: remote-own — never export local credentials.
  const tieredRemote = applyTier(remoteProfile || {})
  const protocol = normalizeProtocol(tieredRemote?.protocol)
  const model = validateModel(tieredRemote?.model)
  const providerName = tieredRemote?.providerName ? String(tieredRemote.providerName).trim() : protocol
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
    ...(normalizedTier ? { tierPolicy: normalizedTier } : {}),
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
  const cleanTier = resolved.tierPolicy ? {
    strategy: resolved.tierPolicy.strategy,
    ...(resolved.tierPolicy.selectedTier ? { selectedTier: resolved.tierPolicy.selectedTier } : {}),
  } : null
  return {
    source: String(resolved.source || 'remote-own'),
    ...(resolved.protocol ? { protocol: String(resolved.protocol) } : {}),
    ...(resolved.providerName ? { providerName: String(resolved.providerName) } : {}),
    ...(resolved.model ? { model: String(resolved.model) } : {}),
    ...(resolved.baseURL ? { baseURL: String(resolved.baseURL) } : {}),
    ...(cleanTier ? { tierPolicy: cleanTier } : {}),
  }
}
