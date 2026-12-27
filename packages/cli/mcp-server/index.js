import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const engine = new URL(existsSync(new URL('../engine/', import.meta.url)) ? '../engine/' : '../../../lib/engine/', import.meta.url)
const { createCollabStore } = await import(new URL('collab/session.js', engine))
const {
  AGENT_DRIVERS,
  assessCollabOpportunity,
  createCollabDispatcher,
  formatProactiveCollabGuidance,
} = await import(new URL('collab/dispatch.js', engine))
const { createTaskHandoffStore, defaultUnidockHome } = await import(new URL('core/task-ref.js', engine))
const { scanSecretsRedacted } = await import(new URL('core/secret-scan.js', engine))
export const { packBundleDirectory, inspectBundleDirectory } = await import(new URL('core/bundle-manifest.js', engine))
export const { saveBundleBinding } = await import(new URL('core/bundle-bindings.js', engine))
export const { runBundle } = await import(new URL('core/bundle-runner.js', engine))
export const home = defaultUnidockHome()
const rootDir = path.join(home, 'sessions')
const team = createCollabStore({ rootDir })
const dispatcher = createCollabDispatcher({
  collabStore: team, rootDir, unidockHome: home,
  spawnImpl(binary, args, options) {
    const child = spawn(binary, args, options)
    // Another CLI can cancel by PID. Mark the owning dispatcher before its close
    // handler overwrites the persisted cancellation with a failed exit.
    child.once('close', (_, signal) => {
      if (child.killed || !child.pid) return
      const { UNIDOCK_COLLAB_SESSION: sessionId, UNIDOCK_DISPATCH_RUN: runId } = options.env
      try {
        if (signal === 'SIGTERM' || dispatcher.getRun(sessionId, runId).status === 'cancelled') {
          dispatcher.cancel(sessionId, runId)
        }
      } catch { /* Let the engine finalize even if the run record was removed. */ }
    })
    return child
  },
})
export const disposeDispatcher = dispatcher.dispose
const grants = createTaskHandoffStore()

// Use the same closed schemas for discovery, MCP calls and CLI team commands.
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const string = (maxLength, pattern) => ({ type: 'string', minLength: 1, maxLength, pattern })
const choices = (...values) => ({ type: 'string', enum: values })
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const boolean = { type: 'boolean' }
const list = (items, maxItems) => ({ type: 'array', items, maxItems })
const workspaceId = string(256)
const sessionId = string(20, '^col_[0-9a-f]{16}$')
const runId = string(20, '^run_[0-9a-f]{16}$')
const taskId = string(13, '^task_[0-9a-f]{8}$')
const agentId = string(64, '^[a-zA-Z0-9][a-zA-Z0-9._:-]*$')
const role = string(32, '^[a-z][a-z0-9_-]*$')
const worktree = string(128)
const capabilities = list(string(64, '^[a-z][a-z0-9._-]*$'), 32)
const driverHosts = Object.keys(AGENT_DRIVERS)
const member = { agentId, host: choices('dsh', ...driverHosts, 'cursor', 'custom'), role, worktree, capabilities }
const title = string(200)
const paths = list(string(512), 128)
const artifacts = list(string(512), 16)
const grantInput = object({
  grantId: string(22, '^grant_[0-9a-f]{16}$'), expectedTargetRevision: string(256),
}, ['grantId'])

function fail(code) {
  throw Object.assign(new Error(code), { code })
}

function validate(schema, value, checkSecrets) {
  const invalid = () => fail('INVALID_ARGUMENTS')
  switch (schema.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
      for (const key of schema.required) if (!Object.hasOwn(value, key)) invalid()
      for (const [key, field] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) invalid()
        validate(schema.properties[key], field, checkSecrets)
      }
      break
    case 'array':
      if (!Array.isArray(value) || value.length > schema.maxItems) invalid()
      for (const item of value) validate(schema.items, item, checkSecrets)
      break
    case 'integer':
      if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) invalid()
      break
    case 'boolean':
      if (typeof value !== 'boolean') invalid()
      break
    case 'string':
      if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > schema.maxLength
        || (schema.pattern && !new RegExp(schema.pattern).test(value))
        || (schema.enum && !schema.enum.includes(value))) invalid()
      if (checkSecrets && scanSecretsRedacted(value).length) fail('COLLAB_SECRET_REJECTED')
      break
    default: invalid()
  }
}

function authorized({ grantId, expectedTargetRevision }, ...capabilities) {
  // Never cache a snapshot across calls, even on an initialized connection.
  const r = grants.readAuthorized(grantId, { expectedTargetRevision })
  if (r.schemaVersion !== 1 || r.grantId !== grantId || r.revokedAt !== null ||
      !Number.isSafeInteger(r.expiresAt) || r.expiresAt <= Date.now() ||
      !Number.isSafeInteger(r.updatedAt) || !Array.isArray(r.capabilities) ||
      !capabilities.some(c => r.capabilities.includes(c))) fail('HANDOFF_FORBIDDEN')
  if (expectedTargetRevision && r.targetRevision !== expectedTargetRevision) fail('HANDOFF_TARGET_CHANGED')
  return r
}

function statusFields(record) {
  const { grantId, workspaceId, taskId, targetRevision, label, status, exitCode, updatedAt,
    expiresAt, collabSessionId, stale, staleSeconds } = record
  return { grantId, workspaceId, taskId, targetRevision, label, status, exitCode, updatedAt,
    expiresAt, collabSessionId, stale, staleSeconds }
}

function logTail(args) {
  const r = authorized(args, 'task.log.read')
  if (typeof r.logTail !== 'string') fail('HANDOFF_FORBIDDEN')
  const withheld = scanSecretsRedacted(r.logTail).length > 0
  return {
    grantId: r.grantId, taskId: r.taskId, stale: r.stale, staleSeconds: r.staleSeconds,
    logTail: withheld ? '[log tail withheld by secret redline]' : r.logTail.slice(-65536),
    truncated: withheld || r.truncated || r.logTail.length > 65536,
  }
}

function activeGrants(filter) {
  const active = []
  for (const { grantId } of grants.listActive(filter)) {
    if (typeof grantId !== 'string' || !/^grant_[0-9a-f]{16}$/.test(grantId)) continue
    try {
      const record = authorized({ grantId }, 'task.inspect', 'task.log.read')
      if (filter.workspaceId && filter.workspaceId !== record.workspaceId) continue
      active.push(record.capabilities.includes('task.inspect')
        ? statusFields(record) : { grantId, expiresAt: record.expiresAt })
    } catch { /* Ignore unreadable, revoked or out-of-scope snapshots. */ }
  }
  return { grants: active }
}

const tools = new Map()
function tool(name, description, inputSchema, run, annotations) {
  tools.set(name, { definition: { name, description, inputSchema, annotations }, run })
}
tool('bundle_inspect', 'Verify a local .ubundle directory without running recipes.',
  object({ bundleDir: string(4096) }, ['bundleDir']), ({ bundleDir }) => inspectBundleDirectory(bundleDir))
tool('bundle_run_plan', 'Review a local .ubundle, preflight its target and preview a recipe without writing files or running project code.',
  object({
    bundleDir: string(4096), agent: choices('codex', 'claude', 'dsh'), target: string(256),
    sourceRoot: string(4096), container: string(256), recipeId: string(48, '^[a-z][a-z0-9-]*$'),
  }, ['bundleDir']), args => runBundle({ ...args, dryRun: true }), { readOnlyHint: true, openWorldHint: false })
tool('handoff_list', 'List active task or log grants, optionally by workspace.', object({ workspaceId }), activeGrants)
tool('task_status', 'Read a granted status snapshot and its age in seconds.', grantInput,
  args => statusFields(authorized(args, 'task.inspect')))
tool('task_log_tail', 'Read a granted, secret-filtered log tail.', grantInput, logTail)

tool('team_list', 'List shared sessions, optionally by workspace.', object({ workspaceId }),
  args => ({ sessions: team.listSessions(args) }))
tool('team_create', 'Open a shared workspace session with an optional founding member.',
  object({ title, workspaceId, targetRevision: string(256), bundleRef: string(512),
    creator: object(member, ['agentId']) }, ['title', 'workspaceId']), args => team.createSession(args))

function sessionTool(name, description, properties, required, run) {
  tool(name, description, object({ sessionId, ...properties }, ['sessionId', ...required]),
    ({ sessionId, ...args }) => run(sessionId, args))
}
sessionTool('team_status', 'Read members, board, handoffs and messages.', {}, [], team.getSessionState)
sessionTool('team_join', 'Join a session or refresh member details.', member, ['agentId'], team.joinSession)
sessionTool('team_task_create', 'Add work with optional dependencies and workspace-relative paths.',
  { actorId: agentId, title, description: string(4000), roleHint: role, dependsOn: list(taskId, 128), targetPaths: paths },
  ['actorId', 'title'], team.createTask)
sessionTool('team_task_claim', 'Claim work after checking dependencies and overlapping paths on this worktree.',
  { taskId, agentId, claimedPaths: paths, worktree }, ['taskId', 'agentId'], team.claimTask)
sessionTool('team_task_update', 'Update task state and record evidence. Verification commands are never run.',
  { taskId, agentId, status: choices('open', 'claimed', 'in_progress', 'review', 'blocked', 'done', 'failed'),
    note: string(8000), artifacts, verification: object({
      command: string(512), exitCode: integer(-2147483648, 2147483647), sha: string(64),
    }) }, ['taskId', 'agentId', 'status'], team.updateTask)
sessionTool('team_handoff', 'Pass a task to a member with a time-limited handoff.',
  { taskId, fromAgentId: agentId, toAgentId: agentId, summary: string(4000), nextAction: string(64),
    grantCapabilities: capabilities, ttlMinutes: integer(1, 120) },
  ['taskId', 'fromAgentId', 'toAgentId', 'summary'], team.handoffTask)
sessionTool('team_post', 'Post to specific members using to, or broadcast by omitting to.',
  { fromAgentId: agentId, to: list(agentId, 24), kind: choices('note', 'question', 'decision', 'blocker', 'review', 'handoff'),
    taskId, text: string(8192), artifacts }, ['fromAgentId', 'text'], team.postMessage)
sessionTool('team_inbox', 'Read new messages and pending unexpired handoffs for a member.',
  { agentId, sinceSeq: integer(0, Number.MAX_SAFE_INTEGER) }, ['agentId'], team.getInbox)
tool('team_drivers', 'List supported local agent CLIs, their availability, detected binaries, and proactive collaboration opportunity.',
  object({}), () => {
    const drivers = dispatcher.listDrivers()
    return {
      drivers,
      opportunity: assessCollabOpportunity({
        detectedDrivers: drivers,
        activeSessions: team.listSessions(),
        workspaceKind: 'local',
        policy: 'workspace-write',
      }),
    }
  }, { readOnlyHint: true })
tool('team_dispatch', 'Launch a local agent in a shared session. Defaults to the current directory, auto-join and a 300s timeout. Set background to return the run ID immediately.',
  object({
    sessionId, host: choices(...driverHosts), agentId, role, worktree, taskId, prompt: string(8192),
    cwd: string(4096), model: string(256), timeoutSec: integer(5, 900), background: boolean, autoJoin: boolean,
  }, ['sessionId', 'host']), args => dispatcher.dispatch({ ...args, cwd: args.cwd ?? process.cwd() }))
sessionTool('team_dispatch_status', 'List dispatched runs or read one run with its secret-filtered log tail.',
  { runId }, [], (sessionId, { runId }) => {
    if (!runId) return { runs: dispatcher.listRuns(sessionId) }
    const run = dispatcher.getRun(sessionId, runId)
    if (scanSecretsRedacted(run.logTail).length) run.logTail = '[log tail withheld by secret redline]'
    return { run }
  })
sessionTool('team_dispatch_cancel', 'Cancel a running worker in a shared session.',
  { runId }, ['runId'], (sessionId, { runId }) => dispatcher.cancel(sessionId, runId))

export function schemaFor(name) {
  return tools.get(name)?.definition.inputSchema
}

export function callTool(name, args) {
  const entry = tools.get(name)
  if (!entry) fail('UNKNOWN_TOOL')
  validate(entry.definition.inputSchema, args, name.startsWith('team_'))
  return entry.run(args)
}

export function safeJson(value, indent) {
  return JSON.stringify(value, (_, v) =>
    typeof v === 'string' && scanSecretsRedacted(v).length ? '[redacted]' : v, indent)
}

// Never forward exception messages, YAML excerpts, paths or credential samples.
export function safeCode(error) {
  return /^(?:BUNDLE_|HANDOFF_|COLLAB_|DISPATCH_|CONFIG_|ERR_PARSE_ARGS_|E)[A-Z_]+$/.test(error?.code)
    || ['CLAIM_CONFLICT', 'INVALID_ARGUMENTS', 'UNKNOWN_TOOL'].includes(error?.code)
    ? error.code : 'OPERATION_FAILED'
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

async function dispatch(request) {
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string'
    || (Object.hasOwn(request, 'id') && request.id !== null && !['string', 'number'].includes(typeof request.id))) {
    return rpcError(null, -32600, 'Invalid Request')
  }
  const { id, method, params = {} } = request
  if (id === undefined) return null // Includes notifications/initialized. Never mutate on notifications.
  if (!params || typeof params !== 'object' || Array.isArray(params)) return rpcError(id, -32602, 'Invalid params')
  const success = result => ({ jsonrpc: '2.0', id, result })
  switch (method) {
    case 'initialize': {
      const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
      const opportunity = assessCollabOpportunity({
        detectedDrivers: dispatcher.listDrivers(),
        activeSessions: team.listSessions(),
        workspaceKind: 'local',
        policy: 'workspace-write',
      })
      const instructions = formatProactiveCollabGuidance(opportunity, { surface: 'mcp' })
      return success({
        protocolVersion: supported.includes(params.protocolVersion) ? params.protocolVersion : supported[0],
        serverInfo: { name, version },
        capabilities: { tools: {} },
        ...(instructions ? { instructions } : {}),
      })
    }
    case 'ping': return success({})
    case 'tools/list': return success({ tools: Array.from(tools.values(), entry => entry.definition) })
    case 'tools/call': {
      if (!tools.has(params.name)) return rpcError(id, -32602, 'Unknown tool')
      try {
        const value = await callTool(params.name, params.arguments === undefined ? {} : params.arguments)
        const text = safeJson(value)
        return success({ content: [{ type: 'text', text }], structuredContent: JSON.parse(text) })
      } catch (err) {
        const code = safeCode(err)
        return success({ isError: true, content: [{ type: 'text', text: JSON.stringify({ code }) }] })
      }
    }
    default: return rpcError(id, -32601, 'Method not found')
  }
}

export async function serve(input = process.stdin, output = process.stdout) {
  const stop = () => {
    dispatcher.dispose()
    input.push(null)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await serveRequests(input, output)
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    dispatcher.dispose()
  }
}

// Frame by bytes so a split UTF-8 character cannot desynchronize subsequent requests.
const maxBody = 1024 * 1024
async function serveRequests(input, output) {
  let buffer = Buffer.alloc(0)
  let length = null
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length) {
      let body
      const framed = length !== null
      if (framed) {
        if (buffer.length < length) break
        body = buffer.subarray(0, length)
        buffer = buffer.subarray(length)
        length = null
      } else {
        const lf = buffer.indexOf(10)
        if (lf === -1) {
          if (buffer.length > maxBody) return
          break
        }
        const line = buffer.toString('utf8', 0, lf).trim()
        if (/^Content-Length:/i.test(line)) {
          const header = buffer.toString('latin1', 0, 8192)
          const separator = /\r?\n\r?\n/.exec(header)
          if (!separator) {
            if (buffer.length >= 8192) return
            break
          }
          const match = /^Content-Length:\s*(\d+)$/i.exec(line)
          if (!match || Number(match[1]) > maxBody || Number(match[1]) === 0) return
          length = Number(match[1])
          buffer = buffer.subarray(separator.index + separator[0].length)
          continue
        }
        if (lf > maxBody) return
        buffer = buffer.subarray(lf + 1)
        if (!line) continue
        body = line
      }
      let reply
      try { reply = await dispatch(JSON.parse(body.toString())) }
      catch { reply = rpcError(null, -32700, 'Parse error') }
      if (!reply) continue
      const json = JSON.stringify(reply)
      const wire = framed ? 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json : json + '\n'
      if (!output.write(wire)) await once(output, 'drain')
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await serve()
