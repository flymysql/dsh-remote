// Scoped, time-limited, revocable cross-agent task handoff store.
//
// Zero DSH host dependencies. Used by `lib/adapters/dsh/handoff.js` to publish
// authorized read-only task/log snapshots for local external agents (`unidock mcp`),
// and by `packages/cli/mcp-server/index.js` to read them fail-closed.
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { scanSecretsRedacted } from './secret-scan.js'

const GRANT_ID_RE = /^grant_[0-9a-f]{16}$/

export function defaultUnidockHome() {
  return process.env.UNIDOCK_HOME
    ? path.resolve(process.env.UNIDOCK_HOME)
    : path.join(homedir(), '.unidock')
}

export class HandoffError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'HandoffError'
    this.code = code
  }
}

/**
 * Create a file-backed store for scoped cross-agent task handoff grants.
 */
export function createTaskHandoffStore({ grantsDir = path.join(defaultUnidockHome(), 'grants') } = {}) {
  const dir = path.resolve(grantsDir)

  const fileFor = (grantId) => {
    if (!GRANT_ID_RE.test(String(grantId || ''))) {
      throw new HandoffError('HANDOFF_INVALID_GRANT', 'Invalid handoff grant ID')
    }
    return path.join(dir, `${grantId}.json`)
  }

  const writeAtomic = (grantId, payload) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = fileFor(grantId)
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
    return payload
  }

  return {
    grantsDir: dir,

    /**
     * Issue a new time-limited read-only task handoff grant (default TTL 15 min).
     */
    issue({
      workspaceId,
      targetRevision = '',
      taskId,
      label = 'Task',
      status = 'unknown',
      exitCode = null,
      logTail = '',
      truncated = false,
      capabilities = ['task.inspect', 'task.log.read'],
      ttlMinutes = 15,
      collabSessionId = null,
    } = {}) {
      if (!workspaceId || !taskId) {
        throw new HandoffError('HANDOFF_INVALID_INPUT', 'workspaceId and taskId are required')
      }
      const ttl = Math.max(1, Math.min(120, Number(ttlMinutes || 15)))
      const safeLog = String(logTail || '').slice(-65536)
      const secretHits = scanSecretsRedacted(safeLog)
      const redactedLog = secretHits.length
        ? `[log tail withheld by secret redline: ${secretHits.map((h) => h.rule).join(', ')}]`
        : safeLog
      const now = Date.now()
      const grantId = 'grant_' + randomBytes(8).toString('hex')
      const record = {
        schemaVersion: 1,
        grantId,
        workspaceId: String(workspaceId),
        targetRevision: String(targetRevision || ''),
        taskId: String(taskId),
        label: String(label || 'Task').slice(0, 100),
        status: String(status || 'unknown'),
        exitCode: Number.isInteger(exitCode) ? exitCode : null,
        logTail: redactedLog,
        truncated: Boolean(truncated),
        capabilities: [...new Set((capabilities || []).map(String))].sort(),
        collabSessionId: collabSessionId ? String(collabSessionId) : null,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + ttl * 60_000,
        revokedAt: null,
      }
      return writeAtomic(grantId, record)
    },

    /**
     * Atomically refresh status/log tail of an active grant.
     */
    refresh(grantId, { status, exitCode, logTail, truncated, targetRevision } = {}) {
      const file = fileFor(grantId)
      if (!existsSync(file)) throw new HandoffError('HANDOFF_NOT_FOUND', 'Handoff grant not found')
      const current = JSON.parse(readFileSync(file, 'utf8'))
      if (current.revokedAt) throw new HandoffError('HANDOFF_REVOKED', 'Handoff grant was revoked')
      if (Date.now() >= current.expiresAt) throw new HandoffError('HANDOFF_EXPIRED', 'Handoff grant expired')
      if (targetRevision && current.targetRevision && targetRevision !== current.targetRevision) {
        current.revokedAt = Date.now()
        writeAtomic(grantId, current)
        throw new HandoffError('HANDOFF_TARGET_CHANGED', 'Target environment changed; grant revoked')
      }
      if (status !== undefined) current.status = String(status)
      if (exitCode !== undefined) current.exitCode = Number.isInteger(exitCode) ? exitCode : null
      if (logTail !== undefined) {
        const safeLog = String(logTail || '').slice(-65536)
        const secretHits = scanSecretsRedacted(safeLog)
        current.logTail = secretHits.length
          ? `[log tail withheld by secret redline: ${secretHits.map((h) => h.rule).join(', ')}]`
          : safeLog
      }
      if (truncated !== undefined) current.truncated = Boolean(truncated)
      current.updatedAt = Date.now()
      return writeAtomic(grantId, current)
    },

    revoke(grantId) {
      const file = fileFor(grantId)
      if (!existsSync(file)) return { grantId, revoked: false }
      const current = JSON.parse(readFileSync(file, 'utf8'))
      current.revokedAt = Date.now()
      current.logTail = ''
      writeAtomic(grantId, current)
      return { grantId, revoked: true }
    },

    /**
     * Read and verify a grant fail-closed (enforcing expiry, revocation, and
     * optional expected targetRevision). Adds staleness metadata for consumers.
     */
    readAuthorized(grantId, { now = Date.now(), expectedTargetRevision = '' } = {}) {
      const file = fileFor(grantId)
      if (!existsSync(file)) throw new HandoffError('HANDOFF_NOT_FOUND', 'Unauthorized or unknown task handoff grant')
      const record = JSON.parse(readFileSync(file, 'utf8'))
      if (record.revokedAt) throw new HandoffError('HANDOFF_REVOKED', 'Handoff grant has been revoked')
      if (now >= record.expiresAt) throw new HandoffError('HANDOFF_EXPIRED', 'Handoff grant has expired')
      if (expectedTargetRevision && record.targetRevision && expectedTargetRevision !== record.targetRevision) {
        throw new HandoffError('HANDOFF_TARGET_CHANGED', 'Workspace execution target changed since grant was issued')
      }
      const staleMs = Math.max(0, now - Number(record.updatedAt || record.createdAt || now))
      return {
        ...record,
        stale: staleMs > 60_000,
        staleSeconds: Math.floor(staleMs / 1000),
      }
    },

    listActive({ now = Date.now(), workspaceId = '' } = {}) {
      if (!existsSync(dir)) return []
      const out = []
      for (const name of readdirSync(dir)) {
        if (!/^grant_[0-9a-f]{16}\.json$/.test(name)) continue
        try {
          const rec = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
          if (rec.revokedAt || now >= rec.expiresAt) continue
          if (workspaceId && rec.workspaceId !== workspaceId) continue
          out.push({
            grantId: rec.grantId,
            workspaceId: rec.workspaceId,
            taskId: rec.taskId,
            label: rec.label,
            status: rec.status,
            updatedAt: rec.updatedAt,
            expiresAt: rec.expiresAt,
            collabSessionId: rec.collabSessionId || null,
          })
        } catch { /* ignore unreadable grant files */ }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt)
    },

    purgeExpired({ now = Date.now() } = {}) {
      if (!existsSync(dir)) return 0
      let removed = 0
      for (const name of readdirSync(dir)) {
        if (!/^grant_[0-9a-f]{16}\.json$/.test(name)) continue
        const full = path.join(dir, name)
        try {
          const rec = JSON.parse(readFileSync(full, 'utf8'))
          if (rec.revokedAt || now >= rec.expiresAt) {
            rmSync(full, { force: true })
            removed++
          }
        } catch { /* ignore */ }
      }
      return removed
    },
  }
}
