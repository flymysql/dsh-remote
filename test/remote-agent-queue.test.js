import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createRemoteAgentPlan,
  getRemoteAgentPlanStatus,
} from '../lib/engine/core/remote-agent-plan.js'
import {
  buildQueueEnvelope,
  validateQueueEnvelope,
  queueSubmit,
  queueClaimAtomically,
  queueReadStatus,
} from '../lib/engine/core/remote-agent-queue.js'
import {
  resolvePersistentWorkerId,
  runWorkerOnce,
} from '../lib/engine/core/remote-agent-worker.js'
import { createRemoteAgentRoutes } from '../lib/routes-remote-agents.js'

function setupBareQueueRepos(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-git-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bare = path.join(root, 'remote.git')
  const controller = path.join(root, 'controller')
  const workerA = path.join(root, 'worker-a')
  const workerB = path.join(root, 'worker-b')
  execFileSync('git', ['init', '--bare', bare], { stdio: 'ignore' })
  execFileSync('git', ['clone', bare, controller], { stdio: 'ignore' })
  execFileSync('git', ['clone', bare, workerA], { stdio: 'ignore' })
  execFileSync('git', ['clone', bare, workerB], { stdio: 'ignore' })
  return { root, bare, controller, workerA, workerB }
}

test('validateQueueEnvelope rejects inherit mode, embedded apiKey, secret prompts, and tampered prompts', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-q-val-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  // 1. Phase 1 red line: inherit is strictly forbidden on Git queue
  const inheritPlan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'run tests',
    providerSummary: { source: 'inherit', protocol: 'deepseek', model: 'deepseek-chat' },
  })
  assert.throws(
    () => buildQueueEnvelope({ plan: inheritPlan, prompt: 'run tests' }),
    (err) => err.code === 'QUEUE_INHERIT_FORBIDDEN',
  )

  // 2. Secret-like prompt text is rejected before entering Git
  const secretPrompt = 'use token sk-ant-api03-1234567890abcdef1234567890abcdef to deploy'
  const secretPlan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: secretPrompt,
    providerSummary: { source: 'remote-own' },
  })
  assert.throws(
    () => buildQueueEnvelope({ plan: secretPlan, prompt: secretPrompt }),
    (err) => err.code === 'QUEUE_SECRET_DETECTED',
  )

  // 3. Valid remote-own envelope passes, but tampered prompt fails promptDigest check
  const okPlan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'refactor parser',
    providerSummary: { source: 'remote-own' },
  })
  const env = buildQueueEnvelope({ plan: okPlan, prompt: 'refactor parser' })
  assert.equal(validateQueueEnvelope(env).planId, okPlan.planId)
  assert.throws(
    () => validateQueueEnvelope({ ...env, prompt: 'rm -rf /' }),
    (err) => err.code === 'QUEUE_PROMPT_MISMATCH',
  )
  assert.throws(
    () => validateQueueEnvelope({ ...env, provider: { source: 'remote-own', apiKey: 'sk-leak' } }),
    (err) => err.code === 'QUEUE_SECRET_FORBIDDEN',
  )
})

test('Git ref CAS allows exactly one worker to claim refs/cas/claims/<planId>', (t) => {
  const { controller, workerA, workerB } = setupBareQueueRepos(t)
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-q-cas-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const plan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'run build',
  })
  queueSubmit({ repoDir: controller, plan, prompt: 'run build' })

  const claimA = queueClaimAtomically({ repoDir: workerA, planId: plan.planId, workerId: 'worker-alpha', cwd: '/srv/app' })
  assert.equal(claimA.claimed, true)
  assert.equal(claimA.claim.workerId, 'worker-alpha')

  // Second worker trying to push the same ref without --force MUST lose CAS
  const claimB = queueClaimAtomically({ repoDir: workerB, planId: plan.planId, workerId: 'worker-beta', cwd: '/srv/app' })
  assert.equal(claimB.claimed, false)
  assert.equal(claimB.reason, 'already-claimed')

  const status = queueReadStatus({ repoDir: controller, planId: plan.planId })
  assert.equal(status.queued, true)
  assert.equal(status.claimed, true)
  assert.equal(status.claim.workerId, 'worker-alpha')
})

test('end-to-end outbound worker loop via routes: queue_submit -> worker claim/execute -> queue_status + notification', async (t) => {
  const { root, controller, workerA } = setupBareQueueRepos(t)
  const planHome = path.join(root, 'plans')
  const workerState = path.join(root, 'worker-state')
  const notifications = []

  const persistedId1 = resolvePersistentWorkerId({ stateDir: workerState })
  const persistedId2 = resolvePersistentWorkerId({ stateDir: workerState })
  assert.equal(persistedId1, persistedId2, 'worker identity must persist across restarts')

  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    planHome: () => planHome,
    onCompletionNotification: (note) => notifications.push(note),
    resolveSessionBinding: () => ({
      machine: { alias: 'cloud-gpu-1', host: '10.0.0.9' },
      ws: '/srv/project',
      pool: { exec: async () => ({ code: 0, stdout: '{}', stderr: '' }) },
    }),
  })

  // 1. Controller creates a single-use plan (remote-own)
  const planRes = {}
  await route.handler({
    method: 'POST',
    url: '/dsh-remote/remote-agents',
    body: { action: 'plan', driver: 'dsh-headless', prompt: 'train eval script' },
  }, planRes)
  assert.equal(planRes.status, 200)
  const { planId, digest } = planRes.data.plan

  // 2. Controller submits plan to Git queue (no SSH required)
  const submitRes = {}
  await route.handler({
    method: 'POST',
    url: '/dsh-remote/remote-agents',
    body: { action: 'queue_submit', planId, digest, prompt: 'train eval script', queueRepo: controller },
  }, submitRes)
  assert.equal(submitRes.status, 200)
  assert.equal(submitRes.data.ok, true)

  // 3. Outbound worker polls, validates, claims via CAS, executes, and publishes receipt
  const runRes = await runWorkerOnce({
    repoDir: workerA,
    workerId: persistedId1,
    targetFilter: 'cloud-gpu-1',
    executeEnvelope: async (env) => ({
      status: 'COMPLETED',
      outcome: 'completed',
      jobId: env.jobId,
      exitCode: 0,
      walkthrough: { summary: 'Eval passed with 99.1% accuracy', filesTouched: ['eval.py'], blockedCount: 0 },
    }),
  })
  assert.equal(runRes.claimed, true)
  assert.equal(runRes.planId, planId)
  assert.equal(runRes.receipt.status, 'COMPLETED')

  // 4. Controller polls queue_status -> syncs local receipt and fires completion notification
  const statusRes = {}
  await route.handler({
    method: 'POST',
    url: '/dsh-remote/remote-agents',
    body: { action: 'queue_status', planId, queueRepo: controller },
  }, statusRes)
  assert.equal(statusRes.status, 200)
  assert.equal(statusRes.data.claimed, true)
  assert.equal(statusRes.data.receipt.status, 'COMPLETED')
  assert.equal(statusRes.data.receipt.workerId, persistedId1)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].event, 'completed')

  const localReceipt = getRemoteAgentPlanStatus(planId, { home: planHome })
  assert.equal(localReceipt.status, 'COMPLETED')
  assert.match(localReceipt.walkthrough.summary, /99\.1%/)
})
