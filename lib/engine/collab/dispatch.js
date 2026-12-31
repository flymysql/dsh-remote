// Cross-Agent Auto-Dispatch Engine.
//
// Zero DSH host dependencies. Enables a lead Agent (DSH, Codex, Claude Code, etc.)
// to automatically wake up and drive sibling local Coding Agents on a shared
// Unidock team session (`col_*`) without manual window-switching or copy-pasting.
//
// Security invariants:
//   - Never invokes a shell (`shell: false` always)
//   - Explicit pluggable driver registry (codex, claude, opencode, gemini)
//   - Secret-scans outgoing prompts and redacts worker summaries before writing to board
//   - Strips sensitive DSH/SSH askpass env vars from child processes
//   - Persists run records atomically under `<rootDir>/<sessionId>.dispatches/`
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { scanSecretsRedacted } from '../core/secret-scan.js'
import { CollabError } from './session.js'

const RUN_ID_RE = /^run_[0-9a-f]{16}$/
const SESSION_ID_RE = /^col_[0-9a-f]{16}$/
const MAX_LOG_BYTES = 1024 * 1024 // 1 MiB bounded capture per run
const MAX_SUMMARY_CHARS = 1200
const WIN_BATCH_UNSAFE_ARG_RE = /[\x00-\x1f\x7f"&|<>^!%()]/

/**
 * Resolve a Windows `.cmd` / `.bat` shim to a direct executable invocation
 * (`shell: false`) so `cmd.exe` never parses untrusted prompt/title arguments.
 * Recognizes direct `"<exe>" "<script>" %*` wrappers and npm `cmd-shim` files.
 */
export function resolveWinBatchShim(
  batchPath,
  { env = process.env, exists = existsSync, readText = (p) => readFileSync(p, 'utf8') } = {},
) {
  let content
  try {
    content = readText(batchPath)
  } catch {
    return null
  }
  const dir = path.dirname(batchPath)
  const direct = content.match(/^\s*"([^"\r\n]+)"\s+"([^"\r\n]+)"\s+%\*\s*$/m)
  if (direct) {
    const [, bin, script] = direct
    if (!bin.includes('%') && !script.includes('%') && exists(bin) && exists(script)) {
      return { bin, prefixArgs: [script] }
    }
  }
  const npmShim = content.match(/"%_prog%"\s+"%dp0%\\([^"\r\n]+)"\s+%\*/i)
  if (npmShim) {
    const script = path.resolve(dir, npmShim[1].replace(/\\/g, path.sep))
    if (exists(script)) {
      const localNode = path.join(dir, 'node.exe')
      const nodeBin = exists(localNode) ? localNode : (searchPathForBin('node', env) || process.execPath)
      return { bin: nodeBin, prefixArgs: [script] }
    }
  }
  return null
}

/**
 * Build safe `spawn()` arguments for an agent driver binary.
 * Never passes untrusted metacharacters to `cmd.exe` via `shell: true`.
 */
export function prepareDriverSpawn(
  binary,
  argv,
  { platform = process.platform, env = process.env, resolveShim = resolveWinBatchShim } = {},
) {
  const isWinBatch = platform === 'win32' && /\.(?:cmd|bat)$/i.test(binary)
  if (!isWinBatch) {
    return { bin: binary, argv, shell: false }
  }
  const resolved = resolveShim(binary, { env })
  if (resolved) {
    return { bin: resolved.bin, argv: [...resolved.prefixArgs, ...argv], shell: false }
  }
  for (const arg of argv) {
    if (WIN_BATCH_UNSAFE_ARG_RE.test(String(arg))) {
      throw new CollabError(
        'COLLAB_UNSAFE_BATCH_ARGS',
        `Refusing to invoke unrecognized Windows batch shim "${path.basename(binary)}" with cmd.exe metacharacters; point the driver env override to the underlying executable instead`,
      )
    }
  }
  const spawnBin = /\s/.test(binary) ? `"${binary}"` : binary
  const spawnArgv = argv.map((a) => (/\s/.test(String(a)) ? `"${String(a)}"` : String(a)))
  return { bin: spawnBin, argv: spawnArgv, shell: true }
}

const MAC_CODEX_APP_BIN = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

function isExecutable(filePath) {
  if (!filePath) return false
  try {
    accessSync(filePath, fsConstants.X_OK)
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function searchPathForBin(binName, env = process.env) {
  const pathStr = env.PATH || ''
  const sep = process.platform === 'win32' ? ';' : ':'
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const extraDirs = process.platform === 'win32'
    ? []
    : [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  const dirs = [...pathStr.split(sep).filter(Boolean), ...extraDirs]
  const seen = new Set()
  for (const dir of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    for (const ext of exts) {
      const candidate = path.join(dir, binName + ext)
      if (isExecutable(candidate)) return candidate
    }
  }
  return null
}

/**
 * Built-in local Agent CLI drivers.
 * Each driver returns `{ bin, args }` for `spawn(bin, args, { shell: false })`.
 */
export const AGENT_DRIVERS = Object.freeze({
  codex: {
    host: 'codex',
    label: 'Codex CLI',
    envOverride: 'UNIDOCK_AGENT_CODEX_BIN',
    detect(env = process.env) {
      if (env.UNIDOCK_AGENT_CODEX_BIN && isExecutable(env.UNIDOCK_AGENT_CODEX_BIN)) {
        return { binary: env.UNIDOCK_AGENT_CODEX_BIN, source: 'env' }
      }
      const onPath = searchPathForBin('codex', env)
      if (onPath) return { binary: onPath, source: 'path' }
      if (process.platform === 'darwin' && isExecutable(MAC_CODEX_APP_BIN)) {
        return { binary: MAC_CODEX_APP_BIN, source: 'chatgpt-app' }
      }
      return null
    },
    buildArgs({ prompt, cwd, model, lastMessageFile }) {
      const args = ['exec', '--skip-git-repo-check', '-C', cwd]
      if (model) args.push('--model', String(model))
      if (lastMessageFile) args.push('-o', lastMessageFile)
      args.push(prompt)
      return args
    },
  },
  claude: {
    host: 'claude',
    label: 'Claude Code CLI',
    envOverride: 'UNIDOCK_AGENT_CLAUDE_BIN',
    detect(env = process.env) {
      if (env.UNIDOCK_AGENT_CLAUDE_BIN && isExecutable(env.UNIDOCK_AGENT_CLAUDE_BIN)) {
        return { binary: env.UNIDOCK_AGENT_CLAUDE_BIN, source: 'env' }
      }
      const onPath = searchPathForBin('claude', env)
      return onPath ? { binary: onPath, source: 'path' } : null
    },
    buildArgs({ prompt, model }) {
      const args = ['-p', prompt, '--output-format', 'text']
      if (model) args.push('--model', String(model))
      return args
    },
  },
  opencode: {
    host: 'opencode',
    label: 'OpenCode CLI',
    envOverride: 'UNIDOCK_AGENT_OPENCODE_BIN',
    detect(env = process.env) {
      if (env.UNIDOCK_AGENT_OPENCODE_BIN && isExecutable(env.UNIDOCK_AGENT_OPENCODE_BIN)) {
        return { binary: env.UNIDOCK_AGENT_OPENCODE_BIN, source: 'env' }
      }
      const onPath = searchPathForBin('opencode', env)
      return onPath ? { binary: onPath, source: 'path' } : null
    },
    buildArgs({ prompt, model }) {
      const args = ['run']
      if (model) args.push('--model', String(model))
      args.push(prompt)
      return args
    },
  },
  gemini: {
    host: 'gemini',
    label: 'Gemini CLI',
    envOverride: 'UNIDOCK_AGENT_GEMINI_BIN',
    detect(env = process.env) {
      if (env.UNIDOCK_AGENT_GEMINI_BIN && isExecutable(env.UNIDOCK_AGENT_GEMINI_BIN)) {
        return { binary: env.UNIDOCK_AGENT_GEMINI_BIN, source: 'env' }
      }
      const onPath = searchPathForBin('gemini', env)
      return onPath ? { binary: onPath, source: 'path' } : null
    },
    buildArgs({ prompt, model }) {
      const args = ['-p', prompt]
      if (model) args.push('--model', String(model))
      return args
    },
  },
})

/**
 * Detect which supported external coding agent CLIs are installed on this host.
 */
export function detectAgentDrivers({ env = process.env, drivers = AGENT_DRIVERS } = {}) {
  return Object.values(drivers).map((driver) => {
    const found = driver.detect(env)
    return {
      host: driver.host,
      label: driver.label,
      available: Boolean(found),
      binary: found?.binary || null,
      source: found?.source || null,
    }
  })
}

/**
 * Observe local agent CLIs + workspace state to determine whether the lead agent
 * can proactively offer multi-agent collaboration without waiting for the user.
 */
export function assessCollabOpportunity({
  currentHost = '',
  env = process.env,
  drivers = AGENT_DRIVERS,
  detectedDrivers = null,
  activeSessions = [],
  workspaceKind = 'remote',
  policy = 'workspace-write',
} = {}) {
  const list = Array.isArray(detectedDrivers) ? detectedDrivers : detectAgentDrivers({ env, drivers })
  const availableDrivers = list.filter((d) => d.available)
  const siblings = availableDrivers.filter((d) => d.host !== currentHost)
  const writable = policy === 'workspace-write' || policy === 'danger-full-access'
  const first = Array.isArray(activeSessions) && activeSessions.length ? activeSessions[0] : null
  return {
    available: Boolean(writable && availableDrivers.length > 0),
    writable,
    workspaceKind,
    drivers: availableDrivers.map((d) => ({ host: d.host, label: d.label, source: d.source })),
    siblings: siblings.map((d) => d.host),
    activeSession: first
      ? {
          sessionId: first.sessionId,
          title: first.title || '',
          memberCount: Array.isArray(first.members) ? first.members.length : (first.memberCount || 0),
        }
      : null,
  }
}

/**
 * Format concise, non-intrusive system prompt guidance so a lead agent proactively
 * asks the user once on complex multi-part tasks whether to auto-wake sibling agents.
 */
export function formatProactiveCollabGuidance(opportunity, { surface = 'dsh' } = {}) {
  if (!opportunity?.available || !opportunity.drivers?.length) return ''
  const names = opportunity.drivers.map((d) => `${d.label} (${d.host})`).join(', ')
  const activeHint = opportunity.activeSession
    ? `Active team session detected: "${opportunity.activeSession.title}" (${opportunity.activeSession.sessionId}). `
    : ''
  const toolsHint = surface === 'mcp'
    ? 'team_create, team_task_create, team_dispatch, team_dispatch_status, team_get'
    : 'rw_studio (collabCreate, collabTaskCreate, collabDispatch, collabDispatchStatus, collabState)'
  return (
    '## Proactive Multi-Agent Collaboration\n' +
    `Detected local coding agents on this machine: ${names}. ${activeHint}` +
    'Proactively observe the local agents and the current workspace/remote task scope: ' +
    'when the user gives a complex, multi-part, cross-module, or review-worthy task (such as multi-file implementation + testing, frontend/backend split, or debugging + independent code review) and no team session is active yet, ' +
    'briefly ask the user ONCE in one short sentence whether they would like you to automatically wake up one of the detected agents to collaborate in parallel or review. ' +
    'Do NOT ask for simple questions, single-file quick edits, or after the user declined in this session. ' +
    `If the user agrees, immediately coordinate and auto-wake the agent via ${toolsHint} without asking the user to switch windows or run CLI commands.`
  )
}

/**
 * Build a concise, structured prompt brief for a woken-up worker agent.
 */
export function buildWorkerPrompt({
  session,
  task = null,
  agentId,
  host,
  role = 'worker',
  prompt = '',
  unidockHome = '',
  workspaceContext = null,
}) {
  const lines = [
    `You have been automatically dispatched as "${agentId}" (${host}, role: ${role}) into Unidock shared team session "${session.sessionId}" (${session.title}).`,
  ]
  if (unidockHome) lines.push(`Shared state home: UNIDOCK_HOME=${unidockHome}`)
  if (workspaceContext) {
    const parts = []
    if (workspaceContext.remoteHost && workspaceContext.remotePath) {
      parts.push(`remote=${workspaceContext.remoteHost}:${workspaceContext.remotePath}`)
    }
    if (workspaceContext.mirrorDir) parts.push(`localMirror=${workspaceContext.mirrorDir}`)
    if (workspaceContext.dockerContainer) parts.push(`docker=${workspaceContext.dockerContainer}`)
    if (parts.length) lines.push(`Workspace context: ${parts.join(' | ')}`)
    if (workspaceContext.grantIds?.length) {
      lines.push(`Active read-only task grants: ${workspaceContext.grantIds.join(', ')} (inspect via handoff_read)`)
    }
  }
  if (task) {
    lines.push('', `Assigned task: ${task.taskId} — ${task.title} (status: ${task.status})`)
    if (task.claimedPaths?.length) lines.push(`Claimed paths: ${task.claimedPaths.join(', ')}`)
    if (task.dependsOn?.length) lines.push(`Dependencies: ${task.dependsOn.join(', ')}`)
  }
  const pendingHandoffs = (session.handoffs || []).filter(
    (hf) => hf.status === 'pending' && hf.toAgentId === agentId && hf.expiresAt > Date.now(),
  )
  if (pendingHandoffs.length) {
    lines.push('', 'Pending handoffs for you:')
    for (const hf of pendingHandoffs.slice(-3)) {
      lines.push(`- [${hf.handoffId}] from ${hf.fromAgentId} (${hf.nextAction}): ${hf.summary}`)
    }
  }
  if (prompt && String(prompt).trim()) {
    lines.push('', 'Instructions from lead agent:', String(prompt).trim())
  }
  lines.push(
    '',
    'Collaboration protocol:',
    `1. Use Unidock MCP tools (team_get, team_task_claim, team_task_update, team_post, team_handoff) or CLI with collabSessionId="${session.sessionId}" and agentId="${agentId}".`,
    '2. Keep changes strictly within your assigned paths/scope. Never write secrets, tokens, or private keys to the board.',
    '3. When finished, update your task status (done/review/blocked) and leave a concise summary message for the lead agent.',
  )
  return lines.join('\n')
}

function sanitizeSummary(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const clipped = text.length > MAX_SUMMARY_CHARS ? text.slice(0, MAX_SUMMARY_CHARS) + '…' : text
  const hits = scanSecretsRedacted(clipped)
  if (hits.length) {
    return `[Summary redacted: detected secret-like pattern (${hits.map((h) => h.rule).join(', ')})]`
  }
  return clipped
}

function buildChildEnv(baseEnv, { unidockHome, sessionId, agentId, runId }) {
  const out = {}
  for (const [k, v] of Object.entries(baseEnv || process.env)) {
    if (v === undefined) continue
    if (/PASSWORD|PASSPHRASE|SSH_ASKPASS|SECRET_KEY|AUTH_TOKEN/i.test(k) && /^DSH_|^RW_/i.test(k)) continue
    out[k] = v
  }
  if (unidockHome) out.UNIDOCK_HOME = unidockHome
  out.UNIDOCK_COLLAB_SESSION = sessionId
  out.UNIDOCK_AGENT_ID = agentId
  out.UNIDOCK_DISPATCH_RUN = runId
  // Ensure ~/.unidock/bin, ~/.unidock/runtime/node_modules/.bin and ~/.local/bin
  // are on PATH so child agent MCP can always spawn `unidock` even without global npm PATH.
  const sep = process.platform === 'win32' ? ';' : ':'
  const homeBase = path.resolve(unidockHome || path.join(os.homedir(), '.unidock'))
  const extraDirs = [
    path.join(homeBase, 'bin'),
    path.join(homeBase, 'runtime', 'node_modules', '.bin'),
    ...(process.platform === 'win32' ? [] : [path.join(os.homedir(), '.local', 'bin')]),
  ]
  const curPath = (out.PATH || '').split(sep).filter(Boolean)
  out.PATH = [...new Set([...extraDirs, ...curPath])].join(sep)
  return out
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

/**
 * Create a cross-agent auto-dispatcher bound to a CollabStore and persistence root.
 */
export function createCollabDispatcher({
  collabStore,
  rootDir,
  unidockHome = '',
  drivers = AGENT_DRIVERS,
  spawnImpl = spawn,
  onValidated,
  env = process.env,
} = {}) {
  if (!collabStore) throw new CollabError('DISPATCH_INVALID_INPUT', 'collabStore is required')
  if (!rootDir) throw new CollabError('DISPATCH_INVALID_INPUT', 'rootDir is required')

  const baseDir = path.resolve(rootDir)
  const active = new Map() // runId -> { sessionId, stop }

  const runsDir = (sessionId) => {
    if (!SESSION_ID_RE.test(String(sessionId || ''))) {
      throw new CollabError('COLLAB_NOT_FOUND', `Invalid shared session id "${sessionId}"`)
    }
    return path.join(baseDir, `${sessionId}.dispatches`)
  }

  const runFile = (sessionId, runId) => {
    if (!RUN_ID_RE.test(String(runId || ''))) {
      throw new CollabError('DISPATCH_NOT_FOUND', `Invalid dispatch run id "${runId}"`)
    }
    return path.join(runsDir(sessionId), `${runId}.json`)
  }

  const writeRun = (sessionId, record) => {
    const dir = runsDir(sessionId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = runFile(sessionId, record.runId)
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
    return record
  }

  // Only the supervisor may signal its own child and publish a final result.
  // A request is separate from the run file so a late writer cannot clobber
  // completion. The private run directory and random run ID scope the request.
  const requestPath = (sessionId, runId) => runFile(sessionId, runId) + '.cancel'
  const clearRequest = file => {
    try { unlinkSync(file) } catch { /* terminal records take precedence */ }
  }

  const readRun = (sessionId, runId) => {
    const file = runFile(sessionId, runId)
    if (!existsSync(file)) throw new CollabError('DISPATCH_NOT_FOUND', `Dispatch run "${runId}" not found`)
    const load = () => JSON.parse(readFileSync(file, 'utf8'))
    const record = load()
    // The child can exit before its supervisor drains the pipes and saves the
    // final result. A CLI/MCP reader must not race that writer or overwrite it.
    if (record.status === 'running' && !active.has(runId) &&
        !isPidAlive(record.supervisorPid) && !isPidAlive(record.pid)) {
      // The supervisor may have committed a terminal result and exited
      // between our first read and the liveness checks.
      const latest = load()
      if (latest.status !== 'running' || latest.pid !== record.pid || latest.supervisorPid !== record.supervisorPid) return latest
      record.status = 'failed'
      record.endedAt = record.endedAt || Date.now()
      record.error = record.error || 'Worker process exited unexpectedly'
    }
    if (record.status === 'running' && record.cancelProtocol === 1 &&
        (active.get(runId)?.cancelling || existsSync(requestPath(sessionId, runId)))) {
      record.status = isPidAlive(record.supervisorPid) ? 'cancelling' : 'unconfirmed'
      if (record.status === 'unconfirmed') record.error = 'Cancellation supervisor unavailable'
    }
    return record
  }

  const listRuns = (sessionId) => {
    const dir = runsDir(sessionId)
    if (!existsSync(dir)) return []
    const items = []
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      const runId = name.slice(0, -5)
      if (!RUN_ID_RE.test(runId)) continue
      try {
        items.push(readRun(sessionId, runId))
      } catch {}
    }
    return items.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
  }

  const getRun = (sessionId, runId, { tailChars = 4000 } = {}) => {
    const record = readRun(sessionId, runId)
    let logTail = ''
    let logTailRedacted = false
    if (record.logFile && existsSync(record.logFile)) {
      try {
        const raw = readFileSync(record.logFile, 'utf8')
        const tail = raw.length > tailChars ? raw.slice(-tailChars) : raw
        const hits = scanSecretsRedacted(tail)
        if (hits.length) {
          logTailRedacted = true
          logTail = `[Log tail redacted: matched secret-like pattern (${hits.map((h) => h.rule).join(', ')})]`
        } else {
          logTail = tail
        }
      } catch {}
    }
    return { ...record, logTail, ...(logTailRedacted ? { logTailRedacted: true } : {}) }
  }

  const safePostBoard = (sessionId, fromAgentId, kind, text, taskId = null) => {
    const clean = sanitizeSummary(text)
    if (!clean) return
    try {
      collabStore.postMessage(sessionId, {
        fromAgentId,
        to: ['all'],
        kind,
        taskId,
        text: clean,
      })
    } catch {}
  }

  const dispatch = async ({
    sessionId,
    host,
    agentId = '',
    role = 'worker',
    worktree = 'main',
    taskId = null,
    prompt = '',
    cwd,
    model = '',
    timeoutSec = 300,
    background = false,
    signal,
    autoJoin = true,
    workspaceContext = null,
  } = {}) => {
    signal?.throwIfAborted()
    const cleanHost = String(host || '').trim().toLowerCase()
    const driver = drivers[cleanHost]
    if (!driver) {
      throw new CollabError(
        'DISPATCH_UNSUPPORTED_HOST',
        `Unsupported agent host "${host}". Supported: ${Object.keys(drivers).join(', ')}`,
      )
    }

    const detected = driver.detect(env)
    if (!detected?.binary) {
      const available = detectAgentDrivers({ env, drivers }).filter((d) => d.available).map((d) => d.host)
      throw new CollabError(
        'DISPATCH_DRIVER_UNAVAILABLE',
        `Agent CLI "${cleanHost}" is not installed on this machine. Available drivers: ${available.join(', ') || 'none'}`,
        { host: cleanHost, available },
      )
    }

    const resolvedCwd = path.resolve(String(cwd || ''))
    if (!cwd || !existsSync(resolvedCwd) || !statSync(resolvedCwd).isDirectory()) {
      throw new CollabError('DISPATCH_INVALID_CWD', `Working directory does not exist: "${cwd}"`)
    }

    if (prompt) {
      const hits = scanSecretsRedacted(String(prompt))
      if (hits.length) {
        throw new CollabError(
          'COLLAB_SECRET_REJECTED',
          `Dispatch prompt contains secret-like material (${hits.map((h) => h.rule).join(', ')}); refused`,
          { rules: hits.map((h) => h.rule) },
        )
      }
    }

    const session = collabStore.getSessionState(sessionId)
    const workerId = String(agentId || `${cleanHost}-${role}`).trim()
    const assignedTask = taskId ? (session.tasks || []).find((t) => t.taskId === taskId) || null : null
    if (taskId && !assignedTask) {
      throw new CollabError('COLLAB_NOT_FOUND', `Task "${taskId}" not found in session "${sessionId}"`)
    }

    if (autoJoin) {
      collabStore.joinSession(sessionId, {
        agentId: workerId,
        host: cleanHost,
        role,
        worktree,
        capabilities: ['files.read', 'files.write', 'exec'],
      })
    }

    onValidated?.()
    signal?.throwIfAborted()
    const freshSession = collabStore.getSessionState(sessionId)
    const runId = `run_${randomBytes(8).toString('hex')}`
    const dir = runsDir(sessionId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const logFile = path.join(dir, `${runId}.log`)
    const lastMessageFile = path.join(dir, `${runId}.last.txt`)
    writeFileSync(logFile, '', { mode: 0o600 })

    const workerPrompt = buildWorkerPrompt({
      session: freshSession,
      task: assignedTask,
      agentId: workerId,
      host: cleanHost,
      role,
      prompt,
      unidockHome: unidockHome || path.dirname(baseDir),
      workspaceContext,
    })

    const argv = driver.buildArgs({
      prompt: workerPrompt,
      cwd: resolvedCwd,
      model: model ? String(model).trim() : '',
      lastMessageFile,
    })

    const boundedTimeoutMs = Math.max(5, Math.min(900, Number(timeoutSec) || 300)) * 1000
    const childEnv = buildChildEnv(env, {
      unidockHome: unidockHome || path.dirname(baseDir),
      sessionId,
      agentId: workerId,
      runId,
    })

    signal?.throwIfAborted()
    const startedAt = Date.now()
    const record = writeRun(sessionId, {
      runId,
      sessionId,
      agentId: workerId,
      host: cleanHost,
      role,
      taskId: assignedTask?.taskId || null,
      cwd: resolvedCwd,
      binary: detected.binary,
      model: model ? String(model).trim() : null,
      status: 'running',
      supervisorPid: process.pid,
      cancelProtocol: 1,
      pid: null,
      startedAt,
      endedAt: null,
      exitCode: null,
      summary: '',
      error: '',
      logFile,
      lastMessageFile,
    })

    const launch = prepareDriverSpawn(detected.binary, argv, { env })
    // CLI launchers may wait on a nested worker that inherits the output pipes.
    // Give native POSIX launches a private process group so cancellation reaches both.
    const processGroup = process.platform !== 'win32' && spawnImpl === spawn
    const child = spawnImpl(launch.bin, launch.argv, {
      cwd: resolvedCwd,
      env: childEnv,
      detached: processGroup,
      shell: launch.shell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    record.pid = child.pid || null
    writeRun(sessionId, record)

    safePostBoard(
      sessionId,
      workerId,
      'note',
      `已自动唤起 ${workerId} (${cleanHost})${assignedTask ? ` 处理任务「${assignedTask.title}」` : ''}`,
      assignedTask?.taskId || null,
    )

    const chunks = []
    let loggedBytes = 0
    const onChunk = (buf) => {
      if (loggedBytes >= MAX_LOG_BYTES) return
      const slice = loggedBytes + buf.length > MAX_LOG_BYTES ? buf.subarray(0, MAX_LOG_BYTES - loggedBytes) : buf
      loggedBytes += slice.length
      chunks.push(slice)
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)

    const donePromise = new Promise((resolve) => {
      let settled = false
      let stopping = ''
      const request = requestPath(sessionId, runId)
      const group = processGroup && child.pid > 1 ? -child.pid : null
      let forceTimer
      let forcedAt = 0
      const groupAlive = () => {
        if (!group) return false
        try { process.kill(group, 0); return true }
        catch (err) { return err.code !== 'ESRCH' }
      }
      const terminate = sig => {
        try {
          if (group) process.kill(group, sig)
          else child.kill(sig)
        } catch { /* never infer success from sending a signal */ }
      }
      const stop = (reason = 'cancelled') => {
        if (settled || stopping) return
        stopping = reason
        clearTimeout(timer)
        clearInterval(poll)
        forceTimer = setTimeout(() => {
          forcedAt = Date.now()
          terminate('SIGKILL')
        }, 2000)
        terminate('SIGTERM')
      }
      const poll = setInterval(() => {
        if (existsSync(request) && (child.exitCode == null && child.signalCode == null || groupAlive())) stop()
      }, 125)
      poll.unref?.()
      const timer = setTimeout(() => stop('timeout'), boundedTimeoutMs)
      timer.unref?.()
      const onAbort = () => stop()
      const finalize = (code, spawnErr) => {
        if (settled) return
        // Older CLI clients directly marked the record and signalled the
        // launcher. Honour an exact match even when a TERM handler exits 0.
        if (!stopping) {
          try {
            const disk = JSON.parse(readFileSync(runFile(sessionId, runId), 'utf8'))
            if (disk?.status === 'cancelled' && disk.pid === record.pid &&
                disk.supervisorPid === record.supervisorPid && disk.runId === runId) {
              if (groupAlive()) stop()
              else stopping = 'cancelled'
            }
          } catch { /* use observed process outcome */ }
        }
        // The launcher may close before descendants which ignored TERM.
        // Keep the escalation timer alive even with no inherited pipes.
        if (stopping && groupAlive()) {
          if (!forcedAt || Date.now() - forcedAt < 1500) {
            setTimeout(() => finalize(code, spawnErr), 50)
            return
          }
          stopping = 'unconfirmed'
        }
        settled = true
        clearInterval(poll)
        clearTimeout(timer)
        clearTimeout(forceTimer)
        if (!background) signal?.removeEventListener('abort', onAbort)
        active.delete(runId)

        const rawLog = Buffer.concat(chunks).toString('utf8')
        try { writeFileSync(logFile, rawLog, { mode: 0o600 }) } catch {}

        let summarySrc = ''
        if (existsSync(lastMessageFile)) {
          try { summarySrc = readFileSync(lastMessageFile, 'utf8').trim() } catch {}
        }
        if (!summarySrc) {
          summarySrc = rawLog.trim().slice(-MAX_SUMMARY_CHARS)
        }
        const summary = sanitizeSummary(summarySrc)
        const status = stopping || (!spawnErr && code === 0 ? 'completed' : 'failed')

        const updated = writeRun(sessionId, {
          ...record,
          status,
          endedAt: Date.now(),
          exitCode: typeof code === 'number' ? code : null,
          summary,
          error: status === 'unconfirmed' ? 'Could not confirm worker process group exit' : spawnErr ? String(spawnErr.message || spawnErr) : (status === 'timeout' ? `Timed out after ${boundedTimeoutMs / 1000}s` : ''),
        })

        clearRequest(request)
        const boardMsg = status === 'unconfirmed'
          ? `${workerId} 无法确认进程组退出，请核查`
          : status === 'completed'
          ? `${workerId} 执行完成${summary ? `：${summary.split('\n')[0].slice(0, 180)}` : ''}`
          : status === 'cancelled'
            ? `${workerId} 已被中止`
            : `${workerId} 执行${status === 'timeout' ? '超时' : '失败'} (exit=${updated.exitCode ?? 'err'})`
        safePostBoard(sessionId, workerId, status === 'completed' ? 'note' : 'blocker', boardMsg, assignedTask?.taskId || null)

        resolve(updated)
      }

      active.set(runId, { sessionId, stop, get cancelling() { return stopping === 'cancelled' } })
      child.on('error', (err) => finalize(null, err))
      child.on('close', (code) => finalize(code, null))
      if (!background && signal) {
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      }
    })

    if (background) {
      return {
        run: record,
        background: true,
      }
    }

    const finished = await donePromise
    signal?.throwIfAborted()
    return {
      run: finished,
      background: false,
      session: collabStore.getSessionState(sessionId),
    }
  }

  const cancel = (sessionId, runId) => {
    const record = readRun(sessionId, runId)
    const live = active.get(runId)
    if (live && live.sessionId === sessionId) {
      live.stop()
      return { cancelled: true, runId, status: 'cancelling' }
    }
    if (record.status === 'cancelling') return { cancelled: true, runId, status: record.status }
    if (record.status === 'running') {
      if (record.cancelProtocol !== 1 || !isPidAlive(record.supervisorPid)) {
        return { cancelled: false, runId, status: 'unconfirmed', error: 'Cancel in the original host or check the worker manually' }
      }
      // A launcher can exit while its descendants still hold the pipes.
      // The live supervisor knows whether its child group still exists.
      const file = requestPath(sessionId, runId)
      try { writeFileSync(file, '', { flag: 'wx', mode: 0o600 }) }
      catch (err) { if (err.code !== 'EEXIST') throw err }
      const latest = readRun(sessionId, runId)
      if (latest.status !== 'cancelling') clearRequest(file)
      return { cancelled: ['cancelling', 'cancelled'].includes(latest.status), runId, status: latest.status }
    }
    return { cancelled: false, runId, status: record.status }
  }

  const dispose = () => {
    for (const live of active.values()) live.stop()
  }

  return {
    listDrivers: () => detectAgentDrivers({ env, drivers }),
    dispatch,
    listRuns,
    getRun,
    cancel,
    dispose,
  }
}
