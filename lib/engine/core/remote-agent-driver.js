// Pluggable Remote Headless Coding Agent Driver Registry (RFC #737).
//
// Zero DSH host dependencies. Mirrors the pluggable driver architecture in
// `lib/engine/collab/dispatch.js`, targeting detached POSIX execution under
// `lib/studio/monitor.py`.
//
// Built-in drivers (Phase 1):
//   - `dsh-headless`: `dsh --profile headless --json --approval-policy never`
//   - `pi`:           Pi coding agent (earendil-works, https://docs.earendil.com/pi/latest/json)
//                     invoked as `pi -p --mode json`
//
// Security invariants:
//   - Strict argv arrays only — prompts and options are never shell-interpolated.
//   - Prompts are delivered over stdin (never leaked via argv / ps).
//   - Unattended runs always fail-fast on approval prompts (`--approval-policy never`);
//     never hang waiting for an interactive approval channel.
//   - `--add-dir` is explicit per-task opt-in (never enabled by default).
//   - API keys are never placed in argv.
//   - Parsed event summaries and walkthroughs are secret-redacted before clipping.

import { scanSecretsRedacted } from './secret-scan.js'

const SAFE_PERMISSION_RE = /^[a-z][a-z0-9-]{0,63}$/
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/
const SAFE_DRIVER_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
const MAX_SUMMARY_CHARS = 800

export class RemoteAgentDriverError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'RemoteAgentDriverError'
    this.code = code
  }
}

function redactSummary(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  // Scan before clipping so a secret straddling the clip boundary cannot slip through.
  const hits = scanSecretsRedacted(raw)
  if (hits.length > 0) return `[redacted: ${hits.map(h => h.rule).join(', ')}]`
  return raw.length > MAX_SUMMARY_CHARS ? raw.slice(0, MAX_SUMMARY_CHARS) + '…' : raw
}

function requirePrompt(prompt) {
  const value = String(prompt || '')
  if (!value.trim()) {
    throw new RemoteAgentDriverError('PROMPT_REQUIRED', 'A non-empty task prompt is required')
  }
  return value
}

function validateAddDirs(addDirs) {
  if (!addDirs) return []
  if (!Array.isArray(addDirs)) {
    throw new RemoteAgentDriverError('INVALID_OPTION', 'addDirs must be an array of absolute POSIX paths')
  }
  const out = []
  for (const raw of addDirs) {
    const dir = String(raw || '').trim()
    if (!dir || !dir.startsWith('/') || dir.includes('\0') || dir.split('/').includes('..')) {
      throw new RemoteAgentDriverError('INVALID_OPTION', `Invalid addDir "${raw}": must be a clean absolute POSIX path`)
    }
    if (!out.includes(dir)) out.push(dir)
  }
  return out
}

function parseJsonLine(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed || trimmed[0] !== '{') return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function extractFileFromArgs(args) {
  if (!args || typeof args !== 'object') return ''
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key].trim()
  }
  return ''
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const inputTokens = Number(raw.inputTokens ?? raw.input_tokens ?? raw.input ?? raw.prompt_tokens ?? 0) || 0
  const outputTokens = Number(raw.outputTokens ?? raw.output_tokens ?? raw.output ?? raw.completion_tokens ?? 0) || 0
  const totalTokens = Number(raw.totalTokens ?? raw.total_tokens ?? raw.total ?? (inputTokens + outputTokens)) || 0
  const costUsd = Number(raw.costUsd ?? raw.cost_usd ?? raw.cost?.total ?? 0) || 0
  if (!inputTokens && !outputTokens && !totalTokens && !costUsd) return null
  return { inputTokens, outputTokens, totalTokens, costUsd }
}

const DSH_HEADLESS_DRIVER = Object.freeze({
  id: 'dsh-headless',
  label: 'DSH Headless',
  binary: 'dsh',
  supportedProtocols: Object.freeze(['deepseek', 'openai', 'anthropic', 'google']),
  probeArgv: Object.freeze(['dsh', '--version']),
  installSpec: Object.freeze({
    packageName: '@deepseek-ai/dsh',
    defaultSelected: true,
    extraBinPaths: Object.freeze(['$HOME/.dsh/bin/dsh']),
    fallbackInstallUrl: 'https://get.dsh.dev/install.sh',
  }),
  resumeSemantics: Object.freeze({
    sessionAnchor: '--session-id',
    preserves: Object.freeze(['conversation-history', 'tool-context', 'workspace-files']),
    doesNotPreserve: Object.freeze(['approval-policy', 'permission-mode', 'add-dir-grants', 'ephemeral-provider-env']),
    requiredFlagsOnResume: Object.freeze(['--approval-policy never', '--permission-mode <mode>', '--add-dir <dir>']),
  }),

  buildLaunchSpec({ prompt, sessionId = '', permissionMode = '', addDirs = [], providerMaterial = null } = {}) {
    const taskPrompt = requirePrompt(prompt)
    // Approval timing is launch-time only: headless runs always pass
    // `--approval-policy never` (including on `--session-id` resume) so
    // unapproved actions fail-fast and are recorded as blocked instead of hanging.
    const argv = ['dsh', '--profile', 'headless', '--json']
    if (permissionMode) {
      const mode = String(permissionMode).trim()
      if (!SAFE_PERMISSION_RE.test(mode)) {
        throw new RemoteAgentDriverError('INVALID_OPTION', `Invalid permissionMode "${permissionMode}"`)
      }
      argv.push('--permission-mode', mode)
    }
    argv.push('--approval-policy', 'never')
    for (const dir of validateAddDirs(addDirs)) {
      argv.push('--add-dir', dir)
    }
    if (sessionId) {
      const sid = String(sessionId).trim()
      if (!SAFE_SESSION_ID_RE.test(sid)) {
        throw new RemoteAgentDriverError('INVALID_OPTION', `Invalid sessionId "${sessionId}"`)
      }
      argv.push('--session-id', sid)
    }
    // `-` tells dsh-headless to read the prompt verbatim from stdin.
    argv.push('-')
    return {
      argv,
      stdin: taskPrompt,
      env: { ...(providerMaterial?.env || {}) },
      files: Array.isArray(providerMaterial?.files) ? providerMaterial.files.map(f => ({ ...f })) : [],
    }
  },

  parseEvent(line) {
    const obj = parseJsonLine(line)
    if (!obj) {
      const text = redactSummary(line)
      return text ? { kind: 'log', summary: text } : null
    }
    const type = String(obj.type || '')
    const data = obj.data && typeof obj.data === 'object' ? obj.data : obj
    const timestamp = typeof obj.time === 'number' ? obj.time : (typeof obj.timestamp === 'number' ? obj.timestamp : null)
    if (type === 'tool/call' || type === 'tool_call') {
      const tool = String(data.name || data.tool || '')
      const file = extractFileFromArgs(data.input || data.args)
      return { kind: 'tool-start', timestamp, tool, file, summary: tool ? `Tool: ${tool}` : '' }
    }
    if (type === 'tool/result' || type === 'tool_result') {
      const tool = String(data.name || data.tool || '')
      const code = String(data.code || data.errorCode || '')
      const msg = String(data.error || data.summary || '')
      const blocked = Boolean(data.blocked) || /approval|permission_denied|not_allowed|policy/i.test(code + ' ' + msg)
      const isError = Boolean(data.isError || data.error)
      return {
        kind: blocked ? 'blocked' : 'tool-end',
        timestamp,
        tool,
        isError,
        blocked,
        summary: redactSummary(msg),
      }
    }
    if (type === 'approval/denied' || type === 'permission/denied' || type === 'blocked') {
      return {
        kind: 'blocked',
        timestamp,
        tool: String(data.name || data.tool || ''),
        blocked: true,
        summary: redactSummary(data.reason || data.message || 'Action blocked by unattended approval policy'),
      }
    }
    if (type === 'turn/end' || type === 'result' || type === 'final') {
      const reason = data.reason && typeof data.reason === 'object' ? data.reason : null
      const reasonKind = String(reason?.kind || data.reasonKind || (data.error ? 'error' : 'completed'))
      const failed = reasonKind === 'error' || Boolean(data.error)
      const summary = redactSummary(
        reason?.error?.message || data.error?.message || data.text || data.output || data.summary || '',
      )
      return {
        kind: failed ? 'error' : 'final',
        reasonKind,
        settled: true,
        timestamp,
        summary,
        usage: normalizeUsage(data.usage),
      }
    }
    if (type === 'assistant/message' || type === 'message') {
      const text = typeof data.text === 'string' ? data.text : (typeof data.content === 'string' ? data.content : '')
      return text ? { kind: 'message', timestamp, summary: redactSummary(text), usage: normalizeUsage(data.usage) } : null
    }
    if (type === 'error') {
      return { kind: 'error', timestamp, summary: redactSummary(data.message || data.error || '') }
    }
    return { kind: 'event', timestamp, type, summary: '' }
  },
})

const PI_DRIVER = Object.freeze({
  id: 'pi',
  label: 'Pi Coding Agent',
  binary: 'pi',
  supportedProtocols: Object.freeze(['anthropic', 'openai', 'google', 'deepseek']),
  probeArgv: Object.freeze(['pi', '--version']),
  installSpec: Object.freeze({
    packageName: '@earendil-works/pi-coding-agent',
    defaultSelected: false,
    extraBinPaths: Object.freeze([]),
    fallbackInstallUrl: '',
  }),
  resumeSemantics: Object.freeze({
    sessionAnchor: '--session-dir',
    preserves: Object.freeze(['session-directory-transcripts', 'workspace-files']),
    doesNotPreserve: Object.freeze(['ephemeral-models-json', 'provider-env-vars', 'runtime-process-state']),
    requiredFlagsOnResume: Object.freeze(['--session-dir <prior-task-session-dir>', '--provider <name>', '--model <id>']),
  }),

  buildLaunchSpec({ prompt, sessionDir = '', providerMaterial = null } = {}) {
    const taskPrompt = requirePrompt(prompt)
    const argv = ['pi', '-p', '--mode', 'json']
    const providerName = String(providerMaterial?.providerName || '').trim()
    const model = String(providerMaterial?.model || '').trim()
    if (providerName) argv.push('--provider', providerName)
    if (model) argv.push('--model', model)
    if (sessionDir) argv.push('--session-dir', String(sessionDir))
    const env = {
      PI_SKIP_VERSION_CHECK: '1',
      PI_TELEMETRY: '0',
      ...(providerMaterial?.env || {}),
    }
    const files = Array.isArray(providerMaterial?.files) ? providerMaterial.files.map(f => ({ ...f })) : []
    return {
      argv,
      stdin: taskPrompt,
      env,
      files,
      // Keep pi sessions confined inside the 0700 task directory unless an
      // explicit sessionDir was already passed by the caller.
      ...(!sessionDir ? { agentSessionDirFlag: '--session-dir' } : {}),
      // When models.json is emitted under `pi-agent/models.json`, monitor.py
      // points PI_CODING_AGENT_DIR at `<taskDir>/pi-agent`.
      ...(files.some(f => f.relPath === 'pi-agent/models.json') ? { agentConfigSubdir: 'pi-agent', agentConfigEnvVar: 'PI_CODING_AGENT_DIR' } : {}),
    }
  },

  parseEvent(line) {
    const obj = parseJsonLine(line)
    if (!obj) {
      const text = redactSummary(line)
      return text ? { kind: 'log', summary: text } : null
    }
    const type = String(obj.type || '')
    const timestamp = typeof obj.timestamp === 'number' ? obj.timestamp : null
    if (type === 'tool_execution_start') {
      const tool = String(obj.toolName || obj.name || '')
      const file = extractFileFromArgs(obj.args)
      return { kind: 'tool-start', timestamp, tool, file, summary: tool ? `Tool: ${tool}` : '' }
    }
    if (type === 'tool_execution_end') {
      const tool = String(obj.toolName || obj.name || '')
      const errText = String(obj.result?.error || '')
      const blocked = Boolean(obj.blocked) || /approval|permission|blocked|denied/i.test(errText)
      const isError = Boolean(obj.isError)
      return {
        kind: blocked ? 'blocked' : 'tool-end',
        timestamp,
        tool,
        isError,
        blocked,
        summary: redactSummary(errText),
      }
    }
    if (type === 'message_end') {
      const msg = obj.message && typeof obj.message === 'object' ? obj.message : null
      if (!msg || msg.role !== 'assistant') return null
      let text = ''
      if (typeof msg.content === 'string') text = msg.content
      else if (Array.isArray(msg.content)) {
        text = msg.content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
      }
      return text ? { kind: 'message', timestamp, summary: redactSummary(text), usage: normalizeUsage(msg.usage) } : null
    }
    // Per Pi JSON docs (https://docs.earendil.com/pi/latest/json), `agent_end`
    // may still be followed by retry or compaction; only `agent_settled` marks
    // the true terminal state.
    if (type === 'agent_settled') {
      const summary = redactSummary(obj.summary || obj.error || '')
      return {
        kind: obj.error ? 'error' : 'final',
        reasonKind: obj.error ? 'error' : 'completed',
        settled: true,
        timestamp,
        summary,
        usage: normalizeUsage(obj.usage),
      }
    }
    if (type === 'agent_end' || type === 'turn_end') {
      const summary = redactSummary(obj.summary || obj.error || '')
      return {
        kind: obj.error ? 'error' : 'turn-end',
        settled: false,
        timestamp,
        summary,
        usage: normalizeUsage(obj.usage),
      }
    }
    if (type === 'error') {
      return { kind: 'error', timestamp, summary: redactSummary(obj.message || obj.error || '') }
    }
    return { kind: 'event', timestamp, type, summary: '' }
  },
})

const REGISTRY = new Map([
  [DSH_HEADLESS_DRIVER.id, DSH_HEADLESS_DRIVER],
  [PI_DRIVER.id, PI_DRIVER],
])

export function registerRemoteAgentDriver(driver) {
  if (!driver || typeof driver !== 'object') {
    throw new RemoteAgentDriverError('INVALID_DRIVER', 'Driver must be an object')
  }
  const id = String(driver.id || '').trim()
  if (!SAFE_DRIVER_ID_RE.test(id)) {
    throw new RemoteAgentDriverError('INVALID_DRIVER', `Invalid driver id "${id}"`)
  }
  if (typeof driver.buildLaunchSpec !== 'function' || typeof driver.parseEvent !== 'function') {
    throw new RemoteAgentDriverError('INVALID_DRIVER', `Driver "${id}" must implement buildLaunchSpec() and parseEvent()`)
  }
  REGISTRY.set(id, Object.freeze({ ...driver, id }))
  return REGISTRY.get(id)
}

export function unregisterRemoteAgentDriver(id) {
  if (id === DSH_HEADLESS_DRIVER.id || id === PI_DRIVER.id) return false
  return REGISTRY.delete(String(id || ''))
}

export function hasRemoteAgentDriver(id) {
  return REGISTRY.has(String(id || '').trim())
}

export function getRemoteAgentDriver(id) {
  const key = String(id || '').trim()
  const driver = REGISTRY.get(key)
  if (!driver) {
    throw new RemoteAgentDriverError(
      'UNKNOWN_DRIVER',
      `Unknown remote agent driver "${key}" (available: ${[...REGISTRY.keys()].join(', ')})`,
    )
  }
  return driver
}

export function listRemoteAgentDrivers() {
  return [...REGISTRY.values()].map(d => ({
    id: d.id,
    label: d.label || d.id,
    binary: d.binary || d.id,
    supportedProtocols: [...(d.supportedProtocols || [])],
    probeArgv: [...(d.probeArgv || [d.binary || d.id, '--version'])],
    installable: Boolean(d.installSpec?.packageName || d.installSpec?.fallbackInstallUrl),
    defaultSelected: Boolean(d.installSpec?.defaultSelected),
    packageName: String(d.installSpec?.packageName || ''),
    resumeSemantics: d.resumeSemantics ? {
      sessionAnchor: String(d.resumeSemantics.sessionAnchor || ''),
      preserves: [...(d.resumeSemantics.preserves || [])],
      doesNotPreserve: [...(d.resumeSemantics.doesNotPreserve || [])],
      requiredFlagsOnResume: [...(d.resumeSemantics.requiredFlagsOnResume || [])],
    } : null,
  }))
}

/**
 * Derive the unattended terminal outcome from process status, exit code, and
 * parsed event semantics:
 *   - `running` / `cancelled` / `launch-failed`
 *   - `timed-out` (hard or idle watchdog)
 *   - `completed` (exit 0 + settled + no blocked actions)
 *   - `completed-with-blocked` (exit 0 + settled + >=1 blocked action)
 *   - `crashed` (non-zero exit, error event, or exited 0 without settled final)
 */
export function classifyRemoteAgentOutcome({ status, exitCode, launchFailed = false, parsed = null } = {}) {
  if (launchFailed || status === 'launch-failed') return 'launch-failed'
  if (status === 'starting' || status === 'running' || status === 'stopping') return 'running'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'timed-out') return 'timed-out'
  if (status === 'succeeded' && exitCode === 0) {
    if (parsed && parsed.finalReasonKind && parsed.finalReasonKind !== 'completed') return 'crashed'
    if (parsed && parsed.hasTerminalSignal && !parsed.settled) return 'crashed'
    if (parsed && parsed.blockedCount > 0) return 'completed-with-blocked'
    return 'completed'
  }
  return 'crashed'
}

/**
 * Parse newline-delimited output from a remote headless agent into a bounded,
 * secret-redacted summary, usage tally, blocked-action list, and walkthrough.
 */
export function parseRemoteAgentOutput(driverId, text, { maxEvents = 200 } = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const lines = String(text || '').split(/\r?\n/)
  const events = []
  const files = new Set()
  const blockedActions = []
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }
  let hasUsage = false
  let toolCalls = 0
  let lastMessage = ''
  let finalSummary = ''
  let lastError = ''
  let settled = false
  let hasTerminalSignal = false
  let finalReasonKind = ''

  for (const line of lines) {
    if (!line.trim()) continue
    const ev = driver.parseEvent(line)
    if (!ev) continue
    if (ev.usage) {
      hasUsage = true
      usage.inputTokens += ev.usage.inputTokens || 0
      usage.outputTokens += ev.usage.outputTokens || 0
      usage.totalTokens += ev.usage.totalTokens || 0
      usage.costUsd += ev.usage.costUsd || 0
    }
    if (ev.kind === 'tool-start') {
      toolCalls += 1
      if (ev.file) files.add(ev.file)
    } else if (ev.kind === 'blocked') {
      blockedActions.push({
        tool: ev.tool || '',
        reason: ev.summary || 'blocked',
      })
    } else if (ev.kind === 'message' && ev.summary) {
      lastMessage = ev.summary
    } else if (ev.kind === 'turn-end') {
      hasTerminalSignal = true
      if (ev.summary) lastMessage = ev.summary
    } else if (ev.kind === 'final') {
      hasTerminalSignal = true
      if (ev.settled !== false) settled = true
      if (ev.reasonKind) finalReasonKind = ev.reasonKind
      if (ev.summary) finalSummary = ev.summary
    } else if (ev.kind === 'error') {
      hasTerminalSignal = true
      if (ev.reasonKind) finalReasonKind = ev.reasonKind
      if (ev.summary) lastError = ev.summary
    }
    if (events.length < maxEvents) events.push(ev)
  }

  return {
    driver: driver.id,
    events,
    toolCalls,
    filesTouched: [...files],
    blockedCount: blockedActions.length,
    blockedActions,
    settled,
    hasTerminalSignal,
    finalReasonKind,
    usage: hasUsage ? usage : null,
    summary: finalSummary || lastMessage || lastError || '',
    error: lastError,
  }
}
