// Git-as-queue + Git ref CAS atomic claim transport for outbound remote workers
// (M2.2 — Devin Outposts / copilotd / Droid Computers outbound-only pattern).
//
// Zero new daemon infrastructure and zero inbound ports:
//   - Queue branch (default `dsh-agent-queue`) stores reviewed task envelopes
//     under `plans/<planId>.json` and redacted receipts under `receipts/<planId>.json`.
//   - Atomic claim uses a non-forced Git push to `refs/cas/claims/<planId>`:
//     first worker wins; concurrent contenders fail with non-fast-forward and
//     move on without any server-side coordination logic.
//   - Phase 1 strict credential red line: `provider.source === 'inherit'` and
//     any secret-bearing prompt/envelope are unconditionally rejected so no
//     local API key ever enters a Git repository.

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { scanSecretsRedacted } from './secret-scan.js'

export const DEFAULT_QUEUE_BRANCH = 'dsh-agent-queue'
export const DEFAULT_QUEUE_REMOTE = 'origin'
export const CLAIM_REF_PREFIX = 'refs/cas/claims/'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_RE = /^[0-9a-f]{64}$/i
const SAFE_BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/
const SAFE_REMOTE_RE = /^[A-Za-z0-9._-]{1,64}$/
const SAFE_WORKER_ID_RE = /^[A-Za-z0-9._:-]{1,96}$/

export class RemoteAgentQueueError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'RemoteAgentQueueError'
    this.code = code
  }
}

function sha256(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

function assertSafePlanId(planId) {
  const id = String(planId || '').trim()
  if (!UUID_RE.test(id)) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_PLAN_ID', `Invalid planId "${planId}"`)
  }
  return id
}

function assertSafeBranch(branch) {
  const b = String(branch || DEFAULT_QUEUE_BRANCH).trim()
  if (!SAFE_BRANCH_RE.test(b) || b.includes('..') || b.startsWith('-') || b.startsWith('/')) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_BRANCH', `Invalid queue branch "${branch}"`)
  }
  return b
}

function assertSafeRemote(remote) {
  const r = String(remote || DEFAULT_QUEUE_REMOTE).trim()
  if (!SAFE_REMOTE_RE.test(r) || r.startsWith('-')) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_REMOTE', `Invalid git remote "${remote}"`)
  }
  return r
}

function assertSafeWorkerId(workerId) {
  const w = String(workerId || '').trim()
  if (!SAFE_WORKER_ID_RE.test(w) || w.startsWith('-')) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_WORKER_ID', `Invalid workerId "${workerId}"`)
  }
  return w
}

function git(repoDir, args, { allowFail = false, input = undefined, env = null } = {}) {
  try {
    const stdout = execFileSync('git', args, {
      cwd: repoDir,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
    })
    return { ok: true, code: 0, stdout: String(stdout || ''), stderr: '' }
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        code: typeof err.status === 'number' ? err.status : 1,
        stdout: String(err.stdout || ''),
        stderr: String(err.stderr || err.message || ''),
      }
    }
    throw new RemoteAgentQueueError(
      'QUEUE_GIT_ERROR',
      `git ${args[0] || ''} failed: ${String(err.stderr || err.message || err).trim().slice(0, 400)}`,
    )
  }
}

function hasObjectKeyDeep(obj, forbiddenKey) {
  if (!obj || typeof obj !== 'object') return false
  if (Object.hasOwn(obj, forbiddenKey) && obj[forbiddenKey]) return true
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && hasObjectKeyDeep(val, forbiddenKey)) return true
  }
  return false
}

/**
 * Strictly validate a queued task envelope before submission or execution.
 * Treats queue repository content as untrusted data:
 *   - Enforces Phase 1 no-inherit rule (no local credentials may enter Git)
 *   - Rejects any embedded `apiKey` field or secret-like prompt text
 *   - Enforces `sha256(prompt) === promptDigest` and SHA-256 `digest`
 *   - Checks plan expiration when `checkExpiry: true`
 */
export function validateQueueEnvelope(envelope, { now = Date.now(), checkExpiry = true } = {}) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_ENVELOPE', 'Queue envelope must be a JSON object')
  }
  const planId = assertSafePlanId(envelope.planId)
  if (!SHA256_RE.test(String(envelope.digest || ''))) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_DIGEST', `Plan ${planId} has invalid digest`)
  }
  if (!SHA256_RE.test(String(envelope.promptDigest || ''))) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_PROMPT_DIGEST', `Plan ${planId} has invalid promptDigest`)
  }
  const prompt = String(envelope.prompt || '')
  if (!prompt.trim()) {
    throw new RemoteAgentQueueError('QUEUE_EMPTY_PROMPT', `Plan ${planId} has empty prompt`)
  }
  if (sha256(prompt) !== envelope.promptDigest) {
    throw new RemoteAgentQueueError('QUEUE_PROMPT_MISMATCH', `Plan ${planId} prompt does not match promptDigest`)
  }
  const providerSource = String(envelope.provider?.source || 'remote-own').trim().toLowerCase()
  if (providerSource === 'inherit') {
    throw new RemoteAgentQueueError(
      'QUEUE_INHERIT_FORBIDDEN',
      'Phase 1 forbids provider.source="inherit" on the Git queue; use remote-own or pre-configured remote credentials',
    )
  }
  if (hasObjectKeyDeep(envelope, 'apiKey')) {
    throw new RemoteAgentQueueError('QUEUE_SECRET_FORBIDDEN', 'Queue envelopes must never contain an apiKey field')
  }
  const hits = scanSecretsRedacted(prompt)
  if (hits.length > 0) {
    throw new RemoteAgentQueueError(
      'QUEUE_SECRET_DETECTED',
      `Refused to queue/execute prompt containing credential-like content (${hits.map(h => h.rule).join(', ')})`,
    )
  }
  if (checkExpiry && Number(envelope.expiresAt) > 0 && Number(now) >= Number(envelope.expiresAt)) {
    throw new RemoteAgentQueueError('QUEUE_PLAN_EXPIRED', `Plan ${planId} expired before claim`)
  }
  if (!String(envelope.target || '').trim() || !String(envelope.cwd || '').trim() || !String(envelope.driver || '').trim()) {
    throw new RemoteAgentQueueError('QUEUE_INVALID_ENVELOPE', 'Queue envelope requires target, cwd, and driver')
  }
  return envelope
}

/**
 * Build a validated queue envelope from a reviewed single-use plan + prompt.
 */
export function buildQueueEnvelope({ plan, prompt, now = Date.now() } = {}) {
  if (!plan || typeof plan !== 'object') {
    throw new RemoteAgentQueueError('QUEUE_INVALID_ENVELOPE', 'A reviewed plan is required')
  }
  const envelope = {
    schemaVersion: 1,
    planId: String(plan.planId || ''),
    jobId: String(plan.jobId || ''),
    digest: String(plan.digest || ''),
    promptDigest: String(plan.promptDigest || ''),
    prompt: String(prompt || ''),
    createdAt: Number(plan.createdAt || now),
    expiresAt: Number(plan.expiresAt || 0),
    queuedAt: Number(now),
    target: String(plan.target || ''),
    cwd: String(plan.cwd || ''),
    driver: String(plan.driver || ''),
    label: String(plan.label || ''),
    approvalPolicy: 'never',
    permissionMode: String(plan.permissionMode || ''),
    addDirs: Array.isArray(plan.addDirs) ? [...plan.addDirs] : [],
    timeout: Number(plan.timeout || 3600),
    idleTimeout: Number(plan.idleTimeout ?? 600),
    acceptance: Array.isArray(plan.acceptance) ? [...plan.acceptance] : [],
    verify: String(plan.verify || ''),
    measurements: Array.isArray(plan.measurements) ? [...plan.measurements] : [],
    repairLimit: Number(plan.repairLimit || 0),
    provider: {
      source: String(plan.provider?.source || 'remote-own'),
      ...(plan.provider?.protocol ? { protocol: String(plan.provider.protocol) } : {}),
      ...(plan.provider?.providerName ? { providerName: String(plan.provider.providerName) } : {}),
      ...(plan.provider?.model ? { model: String(plan.provider.model) } : {}),
      ...(plan.provider?.baseURL ? { baseURL: String(plan.provider.baseURL) } : {}),
    },
  }
  return validateQueueEnvelope(envelope, { now, checkExpiry: true })
}

function ensureGitIdentityEnv() {
  return {
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'dsh-remote-queue',
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'queue@dsh-remote.local',
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || 'dsh-remote-queue',
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || 'queue@dsh-remote.local',
  }
}

/**
 * Ensure the local queue checkout is positioned on the dedicated orphan/queue
 * branch without disturbing any main code branch.
 */
export function ensureQueueBranch(repoDir, { remote = DEFAULT_QUEUE_REMOTE, branch = DEFAULT_QUEUE_BRANCH, fetch = true } = {}) {
  const safeRemote = assertSafeRemote(remote)
  const safeBranch = assertSafeBranch(branch)
  if (!existsSync(repoDir)) {
    throw new RemoteAgentQueueError('QUEUE_REPO_MISSING', `Queue repo directory does not exist: ${repoDir}`)
  }
  if (fetch) {
    git(repoDir, ['fetch', safeRemote, `refs/heads/${safeBranch}:refs/remotes/${safeRemote}/${safeBranch}`], { allowFail: true })
  }
  const hasRemoteBranch = git(repoDir, ['rev-parse', '--verify', `refs/remotes/${safeRemote}/${safeBranch}`], { allowFail: true }).ok
  const hasLocalBranch = git(repoDir, ['rev-parse', '--verify', `refs/heads/${safeBranch}`], { allowFail: true }).ok
  if (hasLocalBranch) {
    git(repoDir, ['checkout', safeBranch])
    if (hasRemoteBranch) {
      git(repoDir, ['pull', '--rebase', safeRemote, safeBranch], { allowFail: true, env: ensureGitIdentityEnv() })
    }
  } else if (hasRemoteBranch) {
    git(repoDir, ['checkout', '-B', safeBranch, `refs/remotes/${safeRemote}/${safeBranch}`])
  } else {
    git(repoDir, ['checkout', '--orphan', safeBranch])
    git(repoDir, ['rm', '-rf', '--ignore-unmatch', '.'], { allowFail: true })
  }
  return { remote: safeRemote, branch: safeBranch }
}

/**
 * Submit a reviewed single-use plan envelope to the Git queue branch and push.
 */
export function queueSubmit({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  branch = DEFAULT_QUEUE_BRANCH,
  plan,
  prompt,
  push = true,
  now = Date.now(),
} = {}) {
  const envelope = buildQueueEnvelope({ plan, prompt, now })
  const { remote: safeRemote, branch: safeBranch } = ensureQueueBranch(repoDir, { remote, branch, fetch: push })
  const plansDir = path.join(repoDir, 'plans')
  mkdirSync(plansDir, { recursive: true })
  const relPath = path.posix.join('plans', `${envelope.planId}.json`)
  const fullPath = path.join(plansDir, `${envelope.planId}.json`)
  writeFileSync(fullPath, JSON.stringify(envelope, null, 2) + '\n', { mode: 0o600 })
  git(repoDir, ['add', relPath])
  const env = ensureGitIdentityEnv()
  git(repoDir, ['commit', '-m', `queue: submit plan ${envelope.planId}`], { env })
  if (push) {
    const firstPush = git(repoDir, ['push', safeRemote, `refs/heads/${safeBranch}`], { allowFail: true })
    if (!firstPush.ok) {
      git(repoDir, ['pull', '--rebase', safeRemote, safeBranch], { env })
      git(repoDir, ['push', safeRemote, `refs/heads/${safeBranch}`])
    }
  }
  return { ok: true, planId: envelope.planId, branch: safeBranch, path: relPath, envelope }
}

/**
 * Atomically claim a queued plan using Git ref CAS: pushes a lightweight claim
 * commit to `refs/cas/claims/<planId>` WITHOUT `--force`. First worker wins;
 * any concurrent contender gets a non-fast-forward rejection and returns
 * `{ claimed: false, reason: 'already-claimed' }`.
 */
export function queueClaimAtomically({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  planId,
  workerId,
  cwd = '',
  leaseSec = 3600,
  now = Date.now(),
} = {}) {
  const safePlanId = assertSafePlanId(planId)
  const safeWorkerId = assertSafeWorkerId(workerId)
  const safeRemote = assertSafeRemote(remote)
  const claimRef = `${CLAIM_REF_PREFIX}${safePlanId}`
  const claimBody = JSON.stringify({
    planId: safePlanId,
    workerId: safeWorkerId,
    cwd: String(cwd || ''),
    claimedAt: Number(now),
    leaseUntil: Number(now) + Math.max(60, Number(leaseSec) || 3600) * 1000,
  })
  const env = ensureGitIdentityEnv()
  // Build an orphan empty-tree commit carrying the claim metadata in its commit
  // message so claiming never touches the working tree or queue branch history.
  const emptyTree = git(repoDir, ['mktree'], { input: '' }).stdout.trim()
  const commitSha = git(repoDir, ['commit-tree', emptyTree, '-m', claimBody], { env }).stdout.trim()
  const pushRes = git(repoDir, ['push', safeRemote, `${commitSha}:${claimRef}`], { allowFail: true })
  if (!pushRes.ok) {
    // Check whether an existing claim's lease has expired; if so, atomically
    // take over via `--force-with-lease=<claimRef>:<expiredSha>`.
    const existing = queueReadClaim({ repoDir, remote: safeRemote, planId: safePlanId, fetch: true })
    if (existing && existing.commitSha && Number(existing.leaseUntil) > 0 && Number(now) > Number(existing.leaseUntil)) {
      const takeover = git(
        repoDir,
        ['push', `--force-with-lease=${claimRef}:${existing.commitSha}`, safeRemote, `${commitSha}:${claimRef}`],
        { allowFail: true },
      )
      if (takeover.ok) {
        return {
          claimed: true,
          tookOverExpiredLease: true,
          previousWorkerId: existing.workerId || '',
          planId: safePlanId,
          workerId: safeWorkerId,
          claimRef,
          commitSha,
          claim: JSON.parse(claimBody),
        }
      }
    }
    return {
      claimed: false,
      planId: safePlanId,
      workerId: safeWorkerId,
      claimRef,
      reason: 'already-claimed',
      detail: pushRes.stderr.trim().slice(0, 240),
    }
  }
  return {
    claimed: true,
    planId: safePlanId,
    workerId: safeWorkerId,
    claimRef,
    commitSha,
    claim: JSON.parse(claimBody),
  }
}

/**
 * Read the CAS claim record for `planId` from the remote (if any).
 */
export function queueReadClaim({ repoDir, remote = DEFAULT_QUEUE_REMOTE, planId, fetch = true } = {}) {
  const safePlanId = assertSafePlanId(planId)
  const safeRemote = assertSafeRemote(remote)
  const claimRef = `${CLAIM_REF_PREFIX}${safePlanId}`
  const localRef = `refs/remotes/${safeRemote}/cas-claims/${safePlanId}`
  if (fetch) {
    const res = git(repoDir, ['fetch', safeRemote, `+${claimRef}:${localRef}`], { allowFail: true })
    if (!res.ok) return null
  }
  const shaRes = git(repoDir, ['rev-parse', localRef], { allowFail: true })
  const commitSha = shaRes.ok ? shaRes.stdout.trim() : ''
  const show = git(repoDir, ['show', '-s', '--format=%B', localRef], { allowFail: true })
  if (!show.ok || !show.stdout.trim()) return null
  try {
    return { ...JSON.parse(show.stdout.trim()), ...(commitSha ? { commitSha } : {}) }
  } catch {
    return { raw: show.stdout.trim(), ...(commitSha ? { commitSha } : {}) }
  }
}

/**
 * List pending queued plans on the queue branch that do not yet have a receipt
 * file under `receipts/<planId>.json`.
 */
export function queueListPending({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  branch = DEFAULT_QUEUE_BRANCH,
  fetch = true,
} = {}) {
  ensureQueueBranch(repoDir, { remote, branch, fetch })
  const plansDir = path.join(repoDir, 'plans')
  const receiptsDir = path.join(repoDir, 'receipts')
  if (!existsSync(plansDir)) return []
  const pending = []
  for (const name of readdirSync(plansDir).sort()) {
    if (!name.endsWith('.json')) continue
    const planId = name.slice(0, -5)
    if (!UUID_RE.test(planId)) continue
    if (existsSync(path.join(receiptsDir, `${planId}.json`))) continue
    try {
      const raw = JSON.parse(readFileSync(path.join(plansDir, name), 'utf8'))
      pending.push(raw)
    } catch { /* skip unreadable file */ }
  }
  return pending
}

/**
 * Publish a redacted worker receipt back to `receipts/<planId>.json` on the
 * queue branch (retrying once with pull --rebase on concurrent push).
 */
export function queuePublishReceipt({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  branch = DEFAULT_QUEUE_BRANCH,
  planId,
  workerId,
  receipt,
  push = true,
  now = Date.now(),
} = {}) {
  const safePlanId = assertSafePlanId(planId)
  const safeWorkerId = assertSafeWorkerId(workerId)
  const { remote: safeRemote, branch: safeBranch } = ensureQueueBranch(repoDir, { remote, branch, fetch: push })
  if (hasObjectKeyDeep(receipt, 'apiKey')) {
    throw new RemoteAgentQueueError('QUEUE_SECRET_FORBIDDEN', 'Worker receipt must never contain an apiKey field')
  }
  const receiptsDir = path.join(repoDir, 'receipts')
  mkdirSync(receiptsDir, { recursive: true })
  const relPath = path.posix.join('receipts', `${safePlanId}.json`)
  const record = {
    schemaVersion: 1,
    planId: safePlanId,
    workerId: safeWorkerId,
    publishedAt: Number(now),
    ...receipt,
  }
  writeFileSync(path.join(receiptsDir, `${safePlanId}.json`), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
  git(repoDir, ['add', relPath])
  const env = ensureGitIdentityEnv()
  git(repoDir, ['commit', '-m', `queue: receipt ${safePlanId} (${record.status || 'UPDATED'})`], { env })
  if (push) {
    const firstPush = git(repoDir, ['push', safeRemote, `refs/heads/${safeBranch}`], { allowFail: true })
    if (!firstPush.ok) {
      git(repoDir, ['pull', '--rebase', safeRemote, safeBranch], { env })
      git(repoDir, ['push', safeRemote, `refs/heads/${safeBranch}`])
    }
  }
  return { ok: true, planId: safePlanId, workerId: safeWorkerId, path: relPath, receipt: record }
}

/**
 * Controller-side read of a queued plan's envelope, CAS claim, and published
 * worker receipt.
 */
export function queueReadStatus({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  branch = DEFAULT_QUEUE_BRANCH,
  planId,
  fetch = true,
} = {}) {
  const safePlanId = assertSafePlanId(planId)
  ensureQueueBranch(repoDir, { remote, branch, fetch })
  const planPath = path.join(repoDir, 'plans', `${safePlanId}.json`)
  const receiptPath = path.join(repoDir, 'receipts', `${safePlanId}.json`)
  const envelope = existsSync(planPath) ? JSON.parse(readFileSync(planPath, 'utf8')) : null
  const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null
  const claim = queueReadClaim({ repoDir, remote, planId: safePlanId, fetch })
  return {
    planId: safePlanId,
    queued: Boolean(envelope),
    claimed: Boolean(claim),
    claim,
    envelope,
    receipt,
  }
}
