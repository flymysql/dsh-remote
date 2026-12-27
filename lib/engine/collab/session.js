// Multi-Agent Shared Session & Team Collaboration Engine.
//
// Zero DSH host dependencies. Allows heterogeneous AI Coding Agents
// (DSH, Codex, Claude Code, Cursor, OpenCode, or parallel sub-agents)
// to share a single workspace session like an engineering team:
//   - Member roster with roles, hosts, worktrees, and scoped capabilities
//   - Shared task board with dependencies and file/path ownership claims
//   - Conflict guard preventing two agents on the same worktree from clobbering files
//   - Secret-scanned message board (@mentions, blockers, decisions, reviews)
//   - Scoped, expiring task handoffs between agents
//
// Persisted atomically with lockfile coordination so independent processes
// (e.g. DSH Web + Codex CLI + Claude Code) can safely collaborate in real time.
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { scanSecretsRedacted } from '../core/secret-scan.js'

const SESSION_ID_RE = /^col_[0-9a-f]{16}$/
const AGENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/
const ROLE_RE = /^[a-z][a-z0-9_-]{0,31}$/
const HOSTS = new Set(['dsh', 'codex', 'claude', 'cursor', 'opencode', 'gemini', 'custom'])
const TASK_STATUSES = new Set(['open', 'claimed', 'in_progress', 'review', 'blocked', 'done', 'failed'])
const ACTIVE_CLAIM_STATUSES = new Set(['claimed', 'in_progress', 'review'])
const MESSAGE_KINDS = new Set(['note', 'question', 'decision', 'blocker', 'review', 'handoff'])

export class CollabError extends Error {
  constructor(code, message, details = null) {
    super(message)
    this.name = 'CollabError'
    this.code = code
    if (details) this.details = details
  }
}

function assertCleanText(text, maxLen, label) {
  const s = String(text ?? '').trim()
  if (!s || s.length > maxLen) {
    throw new CollabError('COLLAB_INVALID_INPUT', `${label} must be 1–${maxLen} characters`)
  }
  const secretHits = scanSecretsRedacted(s)
  if (secretHits.length) {
    throw new CollabError(
      'COLLAB_SECRET_REJECTED',
      `${label} contains secret-like material (${secretHits.map((h) => h.rule).join(', ')}); refused to write to shared session`,
      { rules: secretHits.map((h) => h.rule) },
    )
  }
  return s
}

/**
 * Normalize a claimed path or prefix pattern (POSIX-style relative path).
 */
export function normalizeClaimPath(raw) {
  const cleaned = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!cleaned || cleaned.startsWith('/') || cleaned.split('/').includes('..')) {
    throw new CollabError('COLLAB_INVALID_INPUT', `Claimed path must be a safe workspace-relative path: "${raw}"`)
  }
  return cleaned
}

/**
 * Check whether two workspace-relative claim patterns overlap
 * (exact match, directory prefix containment, or wildcard suffix `*`).
 */
export function claimPathsOverlap(aRaw, bRaw) {
  const stripWild = (p) => p.replace(/\/\*+$/, '').replace(/\*+$/, '').replace(/\/+$/, '')
  const aWild = aRaw.includes('*')
  const bWild = bRaw.includes('*')
  const a = stripWild(aRaw)
  const b = stripWild(bRaw)
  if (!a || !b) return true
  if (a === b) return true
  if (a.startsWith(b + '/') || b.startsWith(a + '/')) return true
  if (aWild && b.startsWith(a)) return true
  if (bWild && a.startsWith(b)) return true
  return false
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(arr, 0, 0, ms)
}

function withFileLock(lockPath, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + timeoutMs
  let acquired = false
  while (!acquired) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 })
      acquired = true
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      try {
        const st = statSync(lockPath)
        if (Date.now() - st.mtimeMs > staleMs) {
          rmSync(lockPath, { force: true })
          continue
        }
      } catch { continue }
      if (Date.now() >= deadline) {
        throw new CollabError('COLLAB_LOCK_TIMEOUT', 'Timed out acquiring shared session lock')
      }
      sleepSync(20)
    }
  }
  try {
    return fn()
  } finally {
    try { rmSync(lockPath, { force: true }) } catch {}
  }
}

/**
 * Create a file-backed, cross-process Multi-Agent Shared Session store.
 */
export function createCollabStore({ rootDir } = {}) {
  if (!rootDir) throw new CollabError('COLLAB_INVALID_INPUT', 'rootDir is required')
  const sessionsDir = path.resolve(rootDir)

  const sessionPath = (sessionId) => {
    if (!SESSION_ID_RE.test(String(sessionId || ''))) {
      throw new CollabError('COLLAB_NOT_FOUND', `Invalid shared session id "${sessionId}"`)
    }
    return path.join(sessionsDir, `${sessionId}.json`)
  }

  const readUnlocked = (sessionId) => {
    const file = sessionPath(sessionId)
    if (!existsSync(file)) throw new CollabError('COLLAB_NOT_FOUND', `Shared session "${sessionId}" not found`)
    return JSON.parse(readFileSync(file, 'utf8'))
  }

  const writeUnlocked = (session) => {
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
    const file = sessionPath(session.sessionId)
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, JSON.stringify(session, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
    return session
  }

  const mutate = (sessionId, fn) => {
    const file = sessionPath(sessionId)
    return withFileLock(`${file}.lock`, () => {
      const session = readUnlocked(sessionId)
      const result = fn(session)
      session.updatedAt = Date.now()
      writeUnlocked(session)
      return result
    })
  }

  const normalizeMember = ({ agentId, host = 'custom', role = 'worker', worktree = 'main', capabilities = ['files.read'] }) => {
    if (!AGENT_ID_RE.test(String(agentId || ''))) {
      throw new CollabError('COLLAB_INVALID_INPUT', `Invalid agentId "${agentId}"`)
    }
    const cleanHost = HOSTS.has(host) ? host : null
    if (!cleanHost) throw new CollabError('COLLAB_INVALID_INPUT', `Unsupported agent host "${host}"`)
    if (!ROLE_RE.test(String(role || ''))) {
      throw new CollabError('COLLAB_INVALID_INPUT', `Invalid role "${role}"`)
    }
    const cleanWorktree = String(worktree || 'main').trim().slice(0, 128) || 'main'
    const caps = Array.isArray(capabilities)
      ? [...new Set(capabilities.filter((c) => typeof c === 'string' && c.trim()))].sort()
      : []
    return {
      agentId: String(agentId),
      host: cleanHost,
      role: String(role),
      worktree: cleanWorktree,
      capabilities: caps,
      status: 'active',
      joinedAt: Date.now(),
      heartbeatAt: Date.now(),
    }
  }

  const appendMessage = (session, { fromAgentId, to = ['all'], kind = 'note', taskId = null, text, artifacts = [] }) => {
    if (!MESSAGE_KINDS.has(kind)) throw new CollabError('COLLAB_INVALID_INPUT', `Invalid message kind "${kind}"`)
    const cleanText = assertCleanText(text, 8192, 'message text')
    const recipients = Array.isArray(to) && to.length
      ? [...new Set(to.map((r) => String(r).trim()).filter(Boolean))]
      : ['all']
    const seq = ++session.seq
    const msg = {
      id: `msg_${seq}`,
      seq,
      at: Date.now(),
      fromAgentId: String(fromAgentId),
      to: recipients,
      kind,
      taskId: taskId || null,
      text: cleanText,
      artifacts: Array.isArray(artifacts) ? artifacts.slice(0, 16).map(String) : [],
    }
    session.messages.push(msg)
    if (session.messages.length > 500) session.messages.splice(0, session.messages.length - 500)
    return msg
  }

  return {
    createSession({
      title,
      workspaceId,
      targetRevision = '',
      bundleRef = null,
      creator = { agentId: 'dsh-lead', host: 'dsh', role: 'coordinator', worktree: 'main', capabilities: ['files.read', 'files.write'] },
    } = {}) {
      const cleanTitle = assertCleanText(title, 200, 'session title')
      if (!workspaceId || typeof workspaceId !== 'string') {
        throw new CollabError('COLLAB_INVALID_INPUT', 'workspaceId is required')
      }
      const sessionId = 'col_' + randomBytes(8).toString('hex')
      const member = normalizeMember(creator)
      const now = Date.now()
      const session = {
        schemaVersion: 1,
        sessionId,
        title: cleanTitle,
        workspaceId,
        targetRevision: String(targetRevision || ''),
        bundleRef: bundleRef || null,
        createdAt: now,
        updatedAt: now,
        seq: 0,
        members: [member],
        tasks: [],
        handoffs: [],
        messages: [],
      }
      appendMessage(session, {
        fromAgentId: member.agentId,
        to: ['all'],
        kind: 'decision',
        text: `Shared team session opened for "${cleanTitle}" (${member.host}/${member.role})`,
      })
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
      const file = sessionPath(sessionId)
      return withFileLock(`${file}.lock`, () => writeUnlocked(session))
    },

    joinSession(sessionId, memberInput) {
      return mutate(sessionId, (session) => {
        const next = normalizeMember(memberInput)
        const idx = session.members.findIndex((m) => m.agentId === next.agentId)
        if (idx >= 0) {
          session.members[idx] = { ...session.members[idx], ...next, joinedAt: session.members[idx].joinedAt, heartbeatAt: Date.now() }
        } else {
          if (session.members.length >= 24) throw new CollabError('COLLAB_LIMIT', 'Maximum 24 agents per shared session')
          session.members.push(next)
          appendMessage(session, {
            fromAgentId: next.agentId,
            to: ['all'],
            kind: 'note',
            text: `Joined shared session as ${next.host} (${next.role}) on worktree "${next.worktree}"`,
          })
        }
        return session.members.find((m) => m.agentId === next.agentId)
      })
    },

    createTask(sessionId, { actorId, title, description = '', roleHint = '', dependsOn = [], targetPaths = [] } = {}) {
      return mutate(sessionId, (session) => {
        if (!session.members.some((m) => m.agentId === actorId)) {
          throw new CollabError('COLLAB_UNKNOWN_MEMBER', `Agent "${actorId}" must join the session first`)
        }
        if (session.tasks.length >= 128) throw new CollabError('COLLAB_LIMIT', 'Maximum 128 tasks per shared session')
        const cleanTitle = assertCleanText(title, 200, 'task title')
        const cleanDesc = description ? assertCleanText(description, 4000, 'task description') : ''
        const deps = Array.isArray(dependsOn) ? [...new Set(dependsOn.map(String))] : []
        for (const depId of deps) {
          if (!session.tasks.some((t) => t.taskId === depId)) {
            throw new CollabError('COLLAB_INVALID_INPUT', `Unknown dependency task "${depId}"`)
          }
        }
        const task = {
          taskId: 'task_' + randomBytes(4).toString('hex'),
          title: cleanTitle,
          description: cleanDesc,
          roleHint: roleHint && ROLE_RE.test(roleHint) ? roleHint : '',
          dependsOn: deps,
          targetPaths: Array.isArray(targetPaths) ? targetPaths.map(normalizeClaimPath) : [],
          claimedPaths: [],
          worktree: '',
          owner: null,
          status: 'open',
          artifacts: [],
          verification: null,
          createdBy: actorId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }
        session.tasks.push(task)
        return task
      })
    },

    claimTask(sessionId, { taskId, agentId, claimedPaths = null, worktree = '' } = {}) {
      return mutate(sessionId, (session) => {
        const member = session.members.find((m) => m.agentId === agentId)
        if (!member) throw new CollabError('COLLAB_UNKNOWN_MEMBER', `Agent "${agentId}" must join the session first`)
        const task = session.tasks.find((t) => t.taskId === taskId)
        if (!task) throw new CollabError('COLLAB_NOT_FOUND', `Task "${taskId}" not found`)
        if (task.owner && task.owner !== agentId && ACTIVE_CLAIM_STATUSES.has(task.status)) {
          throw new CollabError('CLAIM_CONFLICT', `Task "${taskId}" is already owned by "${task.owner}"`, {
            owner: task.owner,
            taskId,
          })
        }
        // Check upstream dependencies are satisfied before claiming work.
        const pendingDeps = task.dependsOn.filter((depId) => {
          const dep = session.tasks.find((t) => t.taskId === depId)
          return dep && dep.status !== 'done'
        })
        if (pendingDeps.length) {
          throw new CollabError('COLLAB_DEPENDENCY_PENDING', `Task "${taskId}" is blocked on unfinished dependencies: ${pendingDeps.join(', ')}`, {
            pendingDeps,
          })
        }

        const effectiveWorktree = String(worktree || member.worktree || 'main').trim() || 'main'
        const paths = (claimedPaths ?? task.targetPaths ?? []).map(normalizeClaimPath)

        // Enforce file/path ownership isolation on the SAME worktree.
        for (const other of session.tasks) {
          if (other.taskId === taskId) continue
          if (!ACTIVE_CLAIM_STATUSES.has(other.status)) continue
          if ((other.worktree || 'main') !== effectiveWorktree) continue
          for (const p of paths) {
            for (const op of other.claimedPaths || []) {
              if (claimPathsOverlap(p, op)) {
                throw new CollabError(
                  'CLAIM_CONFLICT',
                  `Path "${p}" conflicts with active claim "${op}" held by "${other.owner}" (${other.taskId}) on worktree "${effectiveWorktree}"`,
                  { conflictingTaskId: other.taskId, owner: other.owner, path: p, conflictingPath: op, worktree: effectiveWorktree },
                )
              }
            }
          }
        }

        task.owner = agentId
        task.status = 'claimed'
        task.worktree = effectiveWorktree
        task.claimedPaths = paths
        task.updatedAt = Date.now()
        member.heartbeatAt = Date.now()
        return task
      })
    },

    updateTask(sessionId, { taskId, agentId, status, note = '', artifacts = null, verification = null } = {}) {
      return mutate(sessionId, (session) => {
        const member = session.members.find((m) => m.agentId === agentId)
        if (!member) throw new CollabError('COLLAB_UNKNOWN_MEMBER', `Agent "${agentId}" must join the session first`)
        const task = session.tasks.find((t) => t.taskId === taskId)
        if (!task) throw new CollabError('COLLAB_NOT_FOUND', `Task "${taskId}" not found`)
        if (task.owner && task.owner !== agentId && member.role !== 'coordinator' && member.role !== 'reviewer') {
          throw new CollabError('COLLAB_FORBIDDEN', `Task "${taskId}" is owned by "${task.owner}"`)
        }
        if (status !== undefined) {
          if (!TASK_STATUSES.has(status)) throw new CollabError('COLLAB_INVALID_INPUT', `Invalid task status "${status}"`)
          task.status = status
          if (status === 'done' || status === 'failed' || status === 'open') {
            task.claimedPaths = []
          }
        }
        if (Array.isArray(artifacts)) {
          task.artifacts = [...new Set([...task.artifacts, ...artifacts.map(String)])].slice(0, 32)
        }
        if (verification && typeof verification === 'object') {
          task.verification = {
            command: String(verification.command || '').slice(0, 512),
            exitCode: Number.isInteger(verification.exitCode) ? verification.exitCode : null,
            sha: String(verification.sha || '').slice(0, 64),
            verifiedAt: Date.now(),
          }
        }
        task.updatedAt = Date.now()
        member.heartbeatAt = Date.now()
        if (note) {
          appendMessage(session, {
            fromAgentId: agentId,
            to: ['all'],
            kind: task.status === 'blocked' ? 'blocker' : 'note',
            taskId,
            text: `[${task.status}] ${note}`,
            artifacts: artifacts || [],
          })
        }
        return task
      })
    },

    handoffTask(sessionId, {
      taskId,
      fromAgentId,
      toAgentId,
      summary,
      nextAction = 'review',
      grantCapabilities = ['files.read', 'jobs.inspect'],
      ttlMinutes = 15,
    } = {}) {
      return mutate(sessionId, (session) => {
        const from = session.members.find((m) => m.agentId === fromAgentId)
        const to = session.members.find((m) => m.agentId === toAgentId)
        if (!from || !to) {
          throw new CollabError('COLLAB_UNKNOWN_MEMBER', 'Both fromAgentId and toAgentId must be members of the shared session')
        }
        const task = session.tasks.find((t) => t.taskId === taskId)
        if (!task) throw new CollabError('COLLAB_NOT_FOUND', `Task "${taskId}" not found`)
        const cleanSummary = assertCleanText(summary, 4000, 'handoff summary')
        const ttl = Math.max(1, Math.min(120, Number(ttlMinutes || 15)))
        const now = Date.now()
        const handoff = {
          handoffId: 'hoff_' + randomBytes(4).toString('hex'),
          taskId,
          fromAgentId,
          toAgentId,
          summary: cleanSummary,
          nextAction: String(nextAction || 'review').slice(0, 64),
          grantCapabilities: [...new Set((grantCapabilities || []).map(String))].sort(),
          createdAt: now,
          expiresAt: now + ttl * 60_000,
          status: 'pending',
        }
        session.handoffs.push(handoff)
        task.status = nextAction === 'review' ? 'review' : 'claimed'
        task.owner = toAgentId
        task.updatedAt = now
        appendMessage(session, {
          fromAgentId,
          to: [toAgentId],
          kind: 'handoff',
          taskId,
          text: `Handoff (${handoff.nextAction}) -> @${toAgentId}: ${cleanSummary}`,
        })
        return handoff
      })
    },

    postMessage(sessionId, payload) {
      return mutate(sessionId, (session) => {
        if (!session.members.some((m) => m.agentId === payload?.fromAgentId)) {
          throw new CollabError('COLLAB_UNKNOWN_MEMBER', `Agent "${payload?.fromAgentId}" must join the session first`)
        }
        return appendMessage(session, payload)
      })
    },

    getSessionState(sessionId) {
      return readUnlocked(sessionId)
    },

    getInbox(sessionId, { agentId, sinceSeq = 0 } = {}) {
      const session = readUnlocked(sessionId)
      const minSeq = Number(sinceSeq || 0)
      const messages = session.messages.filter(
        (m) => m.seq > minSeq && (!agentId || m.to.includes('all') || m.to.includes(agentId)),
      )
      const now = Date.now()
      const activeHandoffs = session.handoffs.filter(
        (h) => h.status === 'pending' && h.expiresAt > now && (!agentId || h.toAgentId === agentId),
      )
      return { sessionId, latestSeq: session.seq, messages, activeHandoffs }
    },

    listSessions({ workspaceId = '' } = {}) {
      if (!existsSync(sessionsDir)) return []
      const out = []
      for (const name of readdirSync(sessionsDir)) {
        if (!/^col_[0-9a-f]{16}\.json$/.test(name)) continue
        try {
          const s = JSON.parse(readFileSync(path.join(sessionsDir, name), 'utf8'))
          if (workspaceId && s.workspaceId !== workspaceId) continue
          out.push({
            sessionId: s.sessionId,
            title: s.title,
            workspaceId: s.workspaceId,
            members: s.members.length,
            tasks: s.tasks.length,
            updatedAt: s.updatedAt,
          })
        } catch { /* ignore unreadable files */ }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt)
    },
  }
}
