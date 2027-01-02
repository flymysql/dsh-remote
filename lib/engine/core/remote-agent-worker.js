// Outbound pull-based remote worker loop (M2.2).
//
// Runs on a remote/NAT/cloud host with pure outbound Git connectivity (zero
// inbound ports). Polls the Git queue branch, validates untrusted envelopes,
// atomically claims via Git ref CAS (`refs/cas/claims/<planId>`), executes
// via the existing detached `monitor.py` + driver registry with `allowInherit:
// false`, and publishes redacted receipts back to the queue branch.

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_QUEUE_BRANCH,
  DEFAULT_QUEUE_REMOTE,
  validateQueueEnvelope,
  queueListPending,
  queueClaimAtomically,
  queuePublishReceipt,
} from './remote-agent-queue.js'
import {
  remoteAgentLaunchScript,
  remoteAgentStatusScript,
  parseRemoteAgentJobResult,
} from './remote-agent-job.js'

/**
 * Load or create a persistent worker identity stored in `<stateDir>/worker-id`
 * so restarts preserve the same acceptor identity (Devin Outposts pattern).
 */
export function resolvePersistentWorkerId({ workerId = '', stateDir = path.join(os.homedir(), '.dsh-remote-worker') } = {}) {
  const explicit = String(workerId || '').trim()
  if (explicit) return explicit
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const file = path.join(stateDir, 'worker-id')
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim()
    if (existing) return existing
  }
  const generated = `worker-${os.hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 32)}-${randomUUID().slice(0, 8)}`
  writeFileSync(file, generated + '\n', { mode: 0o600 })
  return generated
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function defaultExecuteEnvelope(envelope, { pollIntervalMs = 1000, env = process.env } = {}) {
  // Phase 1 red line: outbound worker NEVER allows `inherit` (always false).
  const launch = remoteAgentLaunchScript({
    jobId: envelope.jobId || undefined,
    driverId: envelope.driver,
    label: envelope.label || `${envelope.driver} queued`,
    prompt: envelope.prompt,
    cwd: envelope.cwd,
    timeout: envelope.timeout,
    idleTimeout: envelope.idleTimeout,
    permissionMode: envelope.permissionMode,
    addDirs: envelope.addDirs,
    acceptance: envelope.acceptance,
    providerMode: envelope.provider?.source || 'remote-own',
    remoteProfile: envelope.provider?.source === 'remote-own' ? envelope.provider : null,
    allowInherit: false,
  })
  const launchOut = execFileSync('/bin/sh', ['-c', launch.script], { encoding: 'utf8', timeout: 30000, env })
  let job = parseRemoteAgentJobResult(envelope.driver, launchOut)
  const jobId = job.id || launch.jobId

  // Wait for detached `monitor.py` to reach a terminal state before publishing
  // the queue receipt (otherwise `receipts/<planId>.json` would freeze at RUNNING).
  const deadline = Date.now() + (Math.max(10, Number(envelope.timeout) || 3600) + 30) * 1000
  const metaPollScript = remoteAgentStatusScript({ jobId, tail: false, cancel: false })
  while (job.outcome === 'running' && Date.now() < deadline) {
    await sleep(Math.max(50, Number(pollIntervalMs) || 1000))
    const pollOut = execFileSync('/bin/sh', ['-c', metaPollScript], { encoding: 'utf8', timeout: 15000, env })
    job = parseRemoteAgentJobResult(envelope.driver, pollOut)
  }

  // Final read with log tail + remote TASK.md checklist to assemble full walkthrough.
  const finalOut = execFileSync(
    '/bin/sh',
    ['-c', remoteAgentStatusScript({ jobId, tail: true, cancel: false, cwd: envelope.cwd })],
    { encoding: 'utf8', timeout: 15000, env },
  )
  job = parseRemoteAgentJobResult(envelope.driver, finalOut)

  return {
    status: job.outcome === 'completed' ? 'COMPLETED'
      : job.outcome === 'completed-with-blocked' ? 'WAITING_FOR_USER'
        : job.outcome === 'timed-out' ? 'TIMED_OUT'
          : job.outcome === 'running' ? 'RUNNING'
            : 'FAILED',
    outcome: job.outcome,
    jobId: job.id,
    exitCode: job.exitCode,
    sessionDir: job.sessionDir,
    walkthrough: job.walkthrough,
  }
}

/**
 * Execute one poll-validate-claim-run-publish cycle of the outbound worker.
 */
export async function runWorkerOnce({
  repoDir,
  remote = DEFAULT_QUEUE_REMOTE,
  branch = DEFAULT_QUEUE_BRANCH,
  workerId,
  targetFilter = '',
  allowedCwd = '',
  fetch = true,
  push = true,
  executeEnvelope = defaultExecuteEnvelope,
  now = Date.now(),
} = {}) {
  const id = resolvePersistentWorkerId({ workerId })
  const pending = queueListPending({ repoDir, remote, branch, fetch })
  const rejected = []
  const skipped = []

  for (const envelope of pending) {
    const planId = String(envelope?.planId || '')
    try {
      validateQueueEnvelope(envelope, { now, checkExpiry: true })
    } catch (err) {
      rejected.push({ planId, code: err?.code || 'QUEUE_INVALID_ENVELOPE', error: String(err?.message || err) })
      continue
    }
    if (targetFilter && envelope.target !== targetFilter) {
      skipped.push({ planId, reason: 'target-mismatch' })
      continue
    }
    if (allowedCwd && envelope.cwd !== allowedCwd) {
      skipped.push({ planId, reason: 'cwd-mismatch' })
      continue
    }
    const claimRes = queueClaimAtomically({
      repoDir,
      remote,
      planId: envelope.planId,
      workerId: id,
      cwd: envelope.cwd,
      leaseSec: Math.max(300, Number(envelope.timeout) || 3600),
      now,
    })
    if (!claimRes.claimed) {
      skipped.push({ planId, reason: claimRes.reason || 'already-claimed' })
      continue
    }
    let receipt
    try {
      receipt = await executeEnvelope(envelope, { workerId: id, claim: claimRes.claim })
    } catch (err) {
      receipt = {
        status: 'FAILED',
        outcome: 'crashed',
        exitCode: 1,
        error: String((err && err.message) || err).slice(0, 400),
      }
    }
    const published = queuePublishReceipt({
      repoDir,
      remote,
      branch,
      planId: envelope.planId,
      workerId: id,
      receipt,
      push,
      now: Date.now(),
    })
    return {
      workerId: id,
      claimed: true,
      planId: envelope.planId,
      claim: claimRes.claim,
      receipt: published.receipt,
      rejected,
      skipped,
    }
  }

  return { workerId: id, claimed: false, planId: '', rejected, skipped }
}
