// Single-use launch-consent plan & offline receipt state machine for detached
// remote headless agents (RFC #737).
//
// Directly reuses the authorization and recovery pattern from `ssh-recipe.js`:
//   plan (SHA-256 content digest + 10-min TTL + target lock)
//     -> human review (launch consent)
//     -> single-use atomic claim (writes UNCONFIRMED receipt before SSH dispatch)
//     -> receipt state machine (RUNNING / COMPLETED / COMPLETED_WITH_BLOCKED /
//        TIMED_OUT / CANCELLED / FAILED / UNCONFIRMED / TARGET_CHANGED)
//     -> offline enumeration (`listRemoteAgentPlans`) without touching SSH.
//
// Security invariants:
//   - API keys are NEVER written into plan or receipt files.
//   - A lost SSH reply never triggers a double-dispatch (single-use claim).
//   - Walkthrough summaries stored in receipts are secret-redacted.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { withFileLock } from './file-lock.js'
import { privateBundleDirectory } from './bundle-bindings.js'
import { defaultUnidockHome } from './task-ref.js'
import { scanSecretsRedacted } from './secret-scan.js'
import { DEFAULT_TIMEOUT, DEFAULT_IDLE_TIMEOUT } from './remote-agent-job.js'

export const PLAN_LIFETIME_MS = 600_000
export const DEFAULT_REPAIR_LIMIT = 0 // Auto-repair is strictly opt-in (default OFF)
export const MAX_REPAIR_LIMIT = 10
export const RECEIPT_STATES = Object.freeze(new Set([
  'COMPLETED',
  'WAITING_FOR_USER',
  'COMPLETED_WITH_BLOCKED',
  'FAILED',
  'UNCONFIRMED',
  'TARGET_CHANGED',
  'RUNNING',
  'STOPPING',
  'IDLE',
  'CANCELLED',
  'TIMED_OUT',
]))

const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const SHA256_RE = /^[0-9a-f]{64}$/

export class RemoteAgentPlanError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'RemoteAgentPlanError'
    this.code = code
  }
}

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex')

function atomicWriteJson(file, value) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
}

function planFileFor(home, planId, create = false) {
  if (typeof planId !== 'string' || !UUID_RE.test(planId)) {
    throw new RemoteAgentPlanError('AGENT_PLAN_INVALID', 'Invalid remote-agent planId')
  }
  return path.join(privateBundleDirectory(home, 'agent-plans', create), planId + '.json')
}

function readJsonRecord(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > 131072) {
    throw new RemoteAgentPlanError('AGENT_PLAN_INVALID', 'Review a fresh remote-agent plan')
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object') return parsed
  } catch { /* corrupt record */ }
  throw new RemoteAgentPlanError('AGENT_PLAN_INVALID', 'Review a fresh remote-agent plan')
}

function redactPreview(text, maxChars = 240) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  const hits = scanSecretsRedacted(raw)
  if (hits.length > 0) return `[redacted: ${hits.map(h => h.rule).join(', ')}]`
  return raw.length > maxChars ? raw.slice(0, maxChars) + '…' : raw
}

export function outcomeToReceiptState(outcome, rawStatus = '') {
  const value = String(outcome || '').trim().toLowerCase()
  if (value === 'completed') return 'COMPLETED'
  // Soft terminal state: completed with blocked actions awaits human decision
  // at zero token cost (Waiting-on-you inbox).
  if (value === 'completed-with-blocked' || value === 'waiting_for_user') return 'WAITING_FOR_USER'
  if (value === 'timed-out') return 'TIMED_OUT'
  if (value === 'cancelled') return 'CANCELLED'
  if (value === 'idle') return 'IDLE'
  if (value === 'running') return rawStatus === 'stopping' ? 'STOPPING' : 'RUNNING'
  if (value === 'crashed' || value === 'launch-failed') return 'FAILED'
  return 'UNCONFIRMED'
}

/**
 * Create a single-use launch-consent plan pinned to `(target, cwd, driver,
 * policy, timeouts, providerSummary, promptDigest)` with a 10-minute TTL.
 */
export function createRemoteAgentPlan({
  home = defaultUnidockHome(),
  target,
  cwd,
  driverId,
  label = '',
  prompt,
  timeout = DEFAULT_TIMEOUT,
  idleTimeout = DEFAULT_IDLE_TIMEOUT,
  permissionMode = '',
  addDirs = [],
  sessionId = '',
  acceptance = [],
  verify = '',
  measurements = [],
  repairLimit = DEFAULT_REPAIR_LIMIT,
  providerSummary = { source: 'remote-own' },
  now = Date.now(),
} = {}) {
  const targetRef = String(target || '').trim()
  const workDir = String(cwd || '').trim()
  const driver = String(driverId || '').trim()
  const taskPrompt = String(prompt || '')
  if (!targetRef || !workDir || !driver || !taskPrompt.trim()) {
    throw new RemoteAgentPlanError('AGENT_PLAN_INVALID', 'target, cwd, driverId, and prompt are required to create a plan')
  }
  const cleanAddDirs = Array.isArray(addDirs) ? addDirs.map(d => String(d || '').trim()).filter(Boolean) : []
  const cleanAcceptance = Array.isArray(acceptance) ? acceptance.map(a => String(a || '').trim()).filter(Boolean) : []
  const cleanVerify = String(verify || '').trim()
  const cleanMeasurements = Array.isArray(measurements)
    ? measurements.map((m) => {
      if (m && typeof m === 'object' && !Array.isArray(m)) {
        const command = String(m.command || '').trim()
        if (!command) return null
        const name = String(m.name || command).trim().slice(0, 120)
        const baseline = m.baseline !== undefined && m.baseline !== null && m.baseline !== '' && Number.isFinite(Number(m.baseline))
          ? Number(m.baseline)
          : null
        const tolerancePct = m.tolerancePct !== undefined && m.tolerancePct !== null && m.tolerancePct !== '' && Number.isFinite(Number(m.tolerancePct))
          ? Math.max(0, Number(m.tolerancePct))
          : null
        return {
          name,
          command,
          ...(baseline !== null ? { baseline } : {}),
          ...(m.unit ? { unit: String(m.unit).trim().slice(0, 32) } : {}),
          ...(tolerancePct !== null ? { tolerancePct } : {}),
        }
      }
      const text = String(m || '').trim()
      return text || null
    }).filter(Boolean)
    : []
  const safeRepairLimit = Number.isInteger(Number(repairLimit))
    ? Math.max(0, Math.min(MAX_REPAIR_LIMIT, Number(repairLimit)))
    : DEFAULT_REPAIR_LIMIT
  const sanitizedProvider = {
    source: String(providerSummary?.source || 'remote-own'),
    ...(providerSummary?.protocol ? { protocol: String(providerSummary.protocol) } : {}),
    ...(providerSummary?.providerName ? { providerName: String(providerSummary.providerName) } : {}),
    ...(providerSummary?.model ? { model: String(providerSummary.model) } : {}),
    ...(providerSummary?.baseURL ? { baseURL: String(providerSummary.baseURL) } : {}),
  }
  const planId = randomUUID()
  const jobId = randomBytes(16).toString('hex')
  const promptDigest = sha256(taskPrompt)
  const digest = sha256(JSON.stringify([
    targetRef,
    workDir,
    driver,
    String(permissionMode || ''),
    'never',
    cleanAddDirs,
    String(sessionId || ''),
    Number(timeout),
    Number(idleTimeout),
    sanitizedProvider,
    cleanAcceptance,
    cleanVerify,
    cleanMeasurements,
    safeRepairLimit,
    promptDigest,
  ]))
  const createdAt = Number(now)
  const expiresAt = createdAt + PLAN_LIFETIME_MS
  const plan = {
    planId,
    jobId,
    digest,
    createdAt,
    expiresAt,
    target: targetRef,
    cwd: workDir,
    driver,
    label: String(label || `${driver} task`).slice(0, 100),
    approvalPolicy: 'never',
    permissionMode: String(permissionMode || ''),
    addDirs: cleanAddDirs,
    sessionId: String(sessionId || ''),
    timeout: Number(timeout),
    idleTimeout: Number(idleTimeout),
    acceptance: cleanAcceptance,
    verify: cleanVerify,
    measurements: cleanMeasurements,
    repairLimit: safeRepairLimit,
    provider: sanitizedProvider,
    promptDigest,
    promptPreview: redactPreview(taskPrompt),
  }
  const file = planFileFor(home, planId, true)
  atomicWriteJson(file, plan)
  return { ...plan, status: 'PLANNED', sessionCount: 0, repairRounds: 0, artifacts: [] }
}

/**
 * Atomically claim a reviewed plan for single-use dispatch.
 * Writes an initial `UNCONFIRMED` receipt before any SSH call so a lost reply
 * never causes a duplicate dispatch.
 */
export function claimRemoteAgentPlan(planId, expectedDigest, {
  prompt,
  target = '',
  cwd = '',
  home = defaultUnidockHome(),
  now = Date.now(),
} = {}) {
  const file = planFileFor(home, planId, false)
  return withFileLock(file + '.lock', () => {
    const plan = readJsonRecord(file)
    if (!SHA256_RE.test(String(plan.digest || '')) || plan.digest !== expectedDigest) {
      throw new RemoteAgentPlanError('AGENT_PLAN_DIGEST_MISMATCH', 'Plan digest does not match the reviewed plan')
    }
    // Enforce prompt integrity BEFORE claiming so a tampered prompt cannot
    // execute under an approved plan digest or consume the single-use plan.
    if (prompt === undefined || sha256(String(prompt)) !== plan.promptDigest) {
      throw new RemoteAgentPlanError('AGENT_PLAN_PROMPT_MISMATCH', 'Prompt does not match the reviewed plan promptDigest')
    }
    if ((target && String(target).trim() !== plan.target) || (cwd && String(cwd).trim() !== plan.cwd)) {
      throw new RemoteAgentPlanError('AGENT_PLAN_TARGET_CHANGED', `Target changed: expected ${plan.target}:${plan.cwd}`)
    }
    const receiptFile = file + '.receipt'
    if (lstatSync(receiptFile, { throwIfNoEntry: false })) {
      throw new RemoteAgentPlanError('AGENT_PLAN_ALREADY_CLAIMED', 'This single-use plan has already been dispatched')
    }
    if (Number(now) >= Number(plan.expiresAt)) {
      throw new RemoteAgentPlanError('AGENT_PLAN_EXPIRED', 'Plan expired after 10 minutes; review a fresh plan')
    }
    const initialReceipt = {
      status: 'UNCONFIRMED',
      exitCode: null,
      observedAt: Number(now),
      sessionCount: 1,
      repairRounds: 0,
      artifacts: [],
    }
    atomicWriteJson(receiptFile, initialReceipt)
    return { plan, receipt: initialReceipt }
  })
}

/**
 * Persist an updated receipt state (and redacted walkthrough / typed artifacts)
 * for a claimed plan. Automatically transitions to `TARGET_CHANGED` when the
 * observed host or workspace directory no longer matches the planned target.
 */
export function updateRemoteAgentReceipt(planId, update, { home = defaultUnidockHome(), now = Date.now() } = {}) {
  const file = planFileFor(home, planId, false)
  return withFileLock(file + '.lock', () => {
    const plan = readJsonRecord(file)
    const receiptFile = file + '.receipt'
    if (!lstatSync(receiptFile, { throwIfNoEntry: false })) {
      throw new RemoteAgentPlanError('AGENT_PLAN_UNCLAIMED', 'Cannot update receipt for an unclaimed plan')
    }
    const prior = readJsonRecord(receiptFile)
    const targetDrifted = Boolean(
      (update.observedTarget && String(update.observedTarget).trim() !== plan.target)
      || (update.observedCwd && String(update.observedCwd).trim() !== plan.cwd),
    )
    const nextState = targetDrifted
      ? 'TARGET_CHANGED'
      : (update.status && RECEIPT_STATES.has(update.status)
        ? update.status
        : (update.outcome !== undefined || update.rawStatus !== undefined
          ? outcomeToReceiptState(update.outcome, update.rawStatus)
          : (prior.status || 'UNCONFIRMED')))
    const sessionCount = Number.isInteger(update.sessionCount)
      ? update.sessionCount
      : (Number(prior.sessionCount) || 1) + (update.newSession ? 1 : 0)
    const repairRounds = Number.isInteger(update.repairRounds)
      ? update.repairRounds
      : (Number(prior.repairRounds) || 0) + (update.incrementRepairRound ? 1 : 0)
    const priorArtifacts = Array.isArray(prior.artifacts) ? prior.artifacts : []
    const artifacts = Array.isArray(update.artifacts)
      ? update.artifacts
      : (update.appendArtifact ? [...priorArtifacts, update.appendArtifact] : priorArtifacts)
    const receipt = {
      status: nextState,
      exitCode: update.exitCode === undefined ? prior.exitCode ?? null : update.exitCode,
      observedAt: Number(update.observedAt ?? now),
      sessionCount,
      repairRounds,
      artifacts,
      ...(update.launchFailed === true ? { launchFailed: true } : {}),
      ...(update.timeoutReason ? { timeoutReason: String(update.timeoutReason) } : {}),
      ...(update.sessionDir ? { sessionDir: String(update.sessionDir) } : (prior.sessionDir ? { sessionDir: prior.sessionDir } : {})),
      ...(update.walkthrough ? { walkthrough: update.walkthrough } : (prior.walkthrough ? { walkthrough: prior.walkthrough } : {})),
    }
    atomicWriteJson(receiptFile, receipt)
    return { ...plan, ...receipt }
  })
}

/**
 * Read the offline status of one plan/receipt without touching SSH.
 */
export function getRemoteAgentPlanStatus(planId, { home = defaultUnidockHome(), now = Date.now() } = {}) {
  const file = planFileFor(home, planId, false)
  const plan = readJsonRecord(file)
  const receiptFile = file + '.receipt'
  if (!lstatSync(receiptFile, { throwIfNoEntry: false })) {
    return { ...plan, status: Number(now) >= Number(plan.expiresAt) ? 'EXPIRED' : 'PLANNED' }
  }
  const receipt = readJsonRecord(receiptFile)
  return { ...plan, ...receipt }
}

/**
 * Offline enumeration of claimed remote-agent plans/receipts (or all plans when
 * `includeUnclaimed: true`), sorted newest-first.
 */
export function listRemoteAgentPlans({
  home = defaultUnidockHome(),
  target = '',
  cwd = '',
  status = '',
  since = 0,
  includeUnclaimed = false,
  limit = 25,
  offset = 0,
  now = Date.now(),
} = {}) {
  const dir = privateBundleDirectory(home, 'agent-plans', false)
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    return { plans: [], total: 0, offline: true }
  }
  const sinceTs = Number(since) || 0
  const items = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    const planId = name.slice(0, -5)
    if (!UUID_RE.test(planId)) continue
    try {
      const info = getRemoteAgentPlanStatus(planId, { home, now })
      if (!includeUnclaimed && !RECEIPT_STATES.has(info.status)) continue
      if (target && info.target !== target) continue
      if (cwd && info.cwd !== cwd) continue
      if (status && info.status !== status) continue
      if (sinceTs > 0 && Number(info.observedAt || info.createdAt || 0) < sinceTs) continue
      items.push(info)
    } catch { /* skip corrupt record */ }
  }
  items.sort((a, b) => (Number(b.observedAt || b.createdAt) || 0) - (Number(a.observedAt || a.createdAt) || 0))
  return {
    plans: items.slice(offset, offset + limit),
    total: items.length,
    offline: true,
  }
}

/**
 * Waiting-on-you inbox: offline queue of tasks requiring human decision
 * (soft-terminal WAITING_FOR_USER, UNCONFIRMED, or TARGET_CHANGED).
 */
export function listWaitingOnYou({ home = defaultUnidockHome(), target = '', cwd = '', since = 0, now = Date.now() } = {}) {
  const { plans } = listRemoteAgentPlans({ home, target, cwd, since, limit: 100, now })
  const waiting = plans.filter(p => p.status === 'WAITING_FOR_USER' || p.status === 'UNCONFIRMED' || p.status === 'TARGET_CHANGED')
  return { items: waiting, total: waiting.length, offline: true }
}

/**
 * Format a completed remote headless agent Walkthrough into a concise Markdown
 * knowledge note suitable for writing into the shared `rw_memory_*` hub.
 */
export function formatWalkthroughMemory({ job, plan = null, extraNotes = '' } = {}) {
  const driver = job?.driver || plan?.driver || 'remote-agent'
  const id = job?.id || plan?.jobId || ''
  const outcome = job?.outcome || job?.walkthrough?.outcome || 'completed'
  const files = job?.filesTouched || job?.walkthrough?.filesTouched || []
  const blocked = job?.blockedActions || job?.walkthrough?.blockedActions || []
  const summary = redactPreview(job?.summary || job?.walkthrough?.summary || '', 1200)
  const lines = [
    `Detached ${driver} run (${id}, outcome: ${outcome})`,
  ]
  if (plan?.cwd) lines.push(`Workspace: ${plan.cwd}`)
  if (summary) lines.push(`\nSummary:\n${summary}`)
  if (files.length) lines.push(`\nFiles touched: ${files.join(', ')}`)
  if (blocked.length) lines.push(`\nBlocked actions: ${blocked.map(b => b.tool || b.reason).join(', ')}`)
  if (extraNotes && String(extraNotes).trim()) lines.push(`\nNotes:\n${redactPreview(extraNotes, 600)}`)
  return lines.join('\n')
}

/**
 * Build a secret-safe completion or soft-terminal notification payload for
 * outbound delivery (M1.3: Codex notify / Antigravity Inbox style).
 */
export function buildCompletionNotification(receipt) {
  if (!receipt || typeof receipt !== 'object') return null
  const status = String(receipt.status || '').trim()
  const eventMap = {
    COMPLETED: 'completed',
    VERIFIED: 'completed',
    WAITING_FOR_USER: 'waiting_for_user',
    FAILED: 'failed',
    TIMED_OUT: 'timed_out',
    CANCELLED: 'cancelled',
    TARGET_CHANGED: 'target_changed',
  }
  const event = eventMap[status]
  if (!event) return null
  const artifacts = Array.isArray(receipt.artifacts) ? receipt.artifacts : []
  const lastVerify = [...artifacts].reverse().find(a => a && a.type === 'verify') || null
  const lastMeasure = [...artifacts].reverse().find(a => a && a.type === 'measurements') || null
  const wt = receipt.walkthrough || {}
  return {
    event,
    planId: String(receipt.planId || ''),
    jobId: String(receipt.jobId || ''),
    driver: String(receipt.driver || ''),
    target: String(receipt.target || ''),
    cwd: String(receipt.cwd || ''),
    status,
    exitCode: receipt.exitCode ?? wt.exitCode ?? null,
    sessionCount: Number(receipt.sessionCount) || 1,
    repairRounds: Number(receipt.repairRounds) || 0,
    repairLimit: Number(receipt.repairLimit) || 0,
    blockedCount: Number(wt.blockedCount) || 0,
    filesTouchedCount: Array.isArray(wt.filesTouched) ? wt.filesTouched.length : 0,
    usage: wt.usage || null,
    verifyOk: lastVerify ? Boolean(lastVerify.ok) : null,
    measurementsOk: lastMeasure ? Boolean(lastMeasure.ok) : null,
    summary: redactPreview(wt.summary || receipt.label || '', 320),
    observedAt: Number(receipt.observedAt || Date.now()),
  }
}

/**
 * Evaluate whether a plan receipt should trigger a bounded watch-and-fix
 * repair round (M1.4). Auto-repair is strictly opt-in (`repairLimit > 0`
 * approved in launch consent) and stops once checks pass or budget is reached.
 */
export function evaluateWatchFix(receipt) {
  const repairLimit = Number(receipt?.repairLimit) || 0
  const repairRounds = Number(receipt?.repairRounds) || 0
  const artifacts = Array.isArray(receipt?.artifacts) ? receipt.artifacts : []
  const lastVerify = [...artifacts].reverse().find(a => a && a.type === 'verify') || null
  const lastMeasure = [...artifacts].reverse().find(a => a && a.type === 'measurements') || null
  const verifyOk = lastVerify ? Boolean(lastVerify.ok) : null
  const measurementsOk = lastMeasure ? Boolean(lastMeasure.ok) : null

  if (repairLimit <= 0) {
    return { shouldRepair: false, stopReason: 'disabled', repairRounds, repairLimit, verifyOk, measurementsOk, failureReasons: [] }
  }
  const failureReasons = []
  if (verifyOk === false) {
    failureReasons.push(`verify failed (exit=${lastVerify.exitCode ?? 'timeout'}): ${lastVerify.command || 'verify'}`)
  }
  if (measurementsOk === false) {
    const failedMetrics = (Array.isArray(lastMeasure.results) ? lastMeasure.results : [])
      .filter(r => !r.ok)
      .map(r => `${r.name}${r.driftPct !== null ? ` (drift ${r.driftPct >= 0 ? '+' : ''}${r.driftPct}%)` : ' (failed)'}`)
    failureReasons.push(`measurements failed/drifted: ${failedMetrics.join(', ') || 'measurements'}`)
  }
  if (verifyOk === null && measurementsOk === null) {
    return { shouldRepair: false, stopReason: 'not-evaluated', repairRounds, repairLimit, verifyOk, measurementsOk, failureReasons: [] }
  }
  if (failureReasons.length === 0) {
    return { shouldRepair: false, stopReason: 'passed', repairRounds, repairLimit, verifyOk, measurementsOk, failureReasons: [] }
  }
  if (repairRounds >= repairLimit) {
    return { shouldRepair: false, stopReason: 'budget-exhausted', repairRounds, repairLimit, verifyOk, measurementsOk, failureReasons }
  }
  return {
    shouldRepair: true,
    stopReason: '',
    nextRound: repairRounds + 1,
    repairRounds,
    repairLimit,
    verifyOk,
    measurementsOk,
    failureReasons,
    lastVerify,
    lastMeasure,
  }
}
