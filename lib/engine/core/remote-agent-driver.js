// Pluggable Remote Headless Coding Agent Driver Registry (RFC #737).
//
// Zero DSH host dependencies. Mirrors the pluggable driver architecture in
// `lib/engine/collab/dispatch.js`, targeting detached POSIX execution under
// `lib/studio/monitor.py`.
//
// Built-in drivers (Phase 1):
//   - `dsh-headless`: `dsh --profile headless --json`
//   - `pi`:           `@mariozechner/pi-coding-agent` (`pi -p --mode json`)
//
// Security invariants:
//   - Strict argv arrays only — prompts and options are never shell-interpolated.
//   - Prompts are delivered over stdin (never leaked via argv / ps).
//   - API keys are never placed in argv.
//   - Parsed event summaries are secret-redacted via `scanSecretsRedacted`.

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

const DSH_HEADLESS_DRIVER = Object.freeze({
  id: 'dsh-headless',
  label: 'DSH Headless',
  binary: 'dsh',
  supportedProtocols: Object.freeze(['deepseek', 'openai', 'anthropic', 'google']),
  probeArgv: Object.freeze(['dsh', '--version']),

  buildLaunchSpec({ prompt, sessionId = '', permissionMode = '', providerMaterial = null } = {}) {
    const taskPrompt = requirePrompt(prompt)
    const argv = ['dsh', '--profile', 'headless', '--json']
    if (permissionMode) {
      const mode = String(permissionMode).trim()
      if (!SAFE_PERMISSION_RE.test(mode)) {
        throw new RemoteAgentDriverError('INVALID_OPTION', `Invalid permissionMode "${permissionMode}"`)
      }
      argv.push('--permission-mode', mode)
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
      const isError = Boolean(data.isError || data.error)
      return { kind: 'tool-end', timestamp, tool, isError, summary: redactSummary(data.summary || data.error || '') }
    }
    if (type === 'turn/end' || type === 'result' || type === 'final') {
      const reason = data.reason && typeof data.reason === 'object' ? data.reason : null
      const failed = reason?.kind === 'error' || Boolean(data.error)
      const summary = redactSummary(
        reason?.error?.message || data.error?.message || data.text || data.output || data.summary || '',
      )
      return { kind: failed ? 'error' : 'final', timestamp, summary, usage: data.usage || null }
    }
    if (type === 'assistant/message' || type === 'message') {
      const text = typeof data.text === 'string' ? data.text : (typeof data.content === 'string' ? data.content : '')
      return text ? { kind: 'message', timestamp, summary: redactSummary(text) } : null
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
      // When models.json is emitted under `pi-agent/models.json`, the monitor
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
      const isError = Boolean(obj.isError)
      return { kind: 'tool-end', timestamp, tool, isError, summary: redactSummary(obj.result?.error || '') }
    }
    if (type === 'message_end') {
      const msg = obj.message && typeof obj.message === 'object' ? obj.message : null
      if (!msg || msg.role !== 'assistant') return null
      let text = ''
      if (typeof msg.content === 'string') text = msg.content
      else if (Array.isArray(msg.content)) {
        text = msg.content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
      }
      return text ? { kind: 'message', timestamp, summary: redactSummary(text), usage: msg.usage || null } : null
    }
    if (type === 'agent_end' || type === 'turn_end') {
      const summary = redactSummary(obj.summary || obj.error || '')
      return { kind: obj.error ? 'error' : 'final', timestamp, summary, usage: obj.usage || null }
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
  }))
}

/**
 * Parse newline-delimited output from a remote headless agent into a bounded,
 * secret-redacted summary suitable for Studio UI and offline receipts.
 */
export function parseRemoteAgentOutput(driverId, text, { maxEvents = 200 } = {}) {
  const driver = getRemoteAgentDriver(driverId)
  const lines = String(text || '').split(/\r?\n/)
  const events = []
  const files = new Set()
  let toolCalls = 0
  let lastMessage = ''
  let finalSummary = ''
  let lastError = ''

  for (const line of lines) {
    if (!line.trim()) continue
    const ev = driver.parseEvent(line)
    if (!ev) continue
    if (ev.kind === 'tool-start') {
      toolCalls += 1
      if (ev.file) files.add(ev.file)
    } else if (ev.kind === 'message' && ev.summary) {
      lastMessage = ev.summary
    } else if (ev.kind === 'final' && ev.summary) {
      finalSummary = ev.summary
    } else if (ev.kind === 'error' && ev.summary) {
      lastError = ev.summary
    }
    if (events.length < maxEvents) events.push(ev)
  }

  return {
    driver: driver.id,
    events,
    toolCalls,
    filesTouched: [...files],
    summary: finalSummary || lastMessage || lastError || '',
    error: lastError,
  }
}
