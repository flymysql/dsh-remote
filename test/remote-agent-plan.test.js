import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PLAN_LIFETIME_MS,
  createRemoteAgentPlan,
  claimRemoteAgentPlan,
  updateRemoteAgentReceipt,
  getRemoteAgentPlanStatus,
  listRemoteAgentPlans,
  listWaitingOnYou,
  formatWalkthroughMemory,
  RemoteAgentPlanError,
} from '../lib/engine/core/remote-agent-plan.js'

test('single-use plan lifecycle: plan -> digest verify -> atomic claim -> receipt update -> offline list', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-plan-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const t0 = 1_700_000_000_000

  const plan = createRemoteAgentPlan({
    home,
    target: 'prod-web',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    label: 'Fix build',
    prompt: 'Fix main.c and run ctest',
    permissionMode: 'workspace-write',
    addDirs: ['/srv/app/.git'],
    providerSummary: { source: 'remote-own' },
    now: t0,
  })
  assert.equal(plan.status, 'PLANNED')
  assert.equal(plan.approvalPolicy, 'never')
  assert.equal(plan.expiresAt, t0 + PLAN_LIFETIME_MS)

  // Unclaimed plans do not appear in default claimed-tasks list
  assert.equal(listRemoteAgentPlans({ home, now: t0 }).total, 0)

  // Wrong digest is rejected
  assert.throws(
    () => claimRemoteAgentPlan(plan.planId, '0'.repeat(64), { prompt: 'Fix main.c and run ctest', home, now: t0 + 1000 }),
    (err) => err instanceof RemoteAgentPlanError && err.code === 'AGENT_PLAN_DIGEST_MISMATCH',
  )

  // Tampered prompt is rejected WITHOUT consuming the single-use plan
  assert.throws(
    () => claimRemoteAgentPlan(plan.planId, plan.digest, { prompt: 'DROP TABLE users', home, now: t0 + 1500 }),
    (err) => err instanceof RemoteAgentPlanError && err.code === 'AGENT_PLAN_PROMPT_MISMATCH',
  )

  // Target mismatch on claim is rejected WITHOUT consuming the single-use plan
  assert.throws(
    () => claimRemoteAgentPlan(plan.planId, plan.digest, { prompt: 'Fix main.c and run ctest', target: 'other-host', cwd: '/srv/app', home, now: t0 + 1600 }),
    (err) => err instanceof RemoteAgentPlanError && err.code === 'AGENT_PLAN_TARGET_CHANGED',
  )

  // Claim with matching prompt & target writes initial UNCONFIRMED receipt before dispatch
  const claimed = claimRemoteAgentPlan(plan.planId, plan.digest, {
    prompt: 'Fix main.c and run ctest',
    target: 'prod-web',
    cwd: '/srv/app',
    home,
    now: t0 + 2000,
  })
  assert.equal(claimed.receipt.status, 'UNCONFIRMED')

  // Second claim of the same plan is refused (single-use)
  assert.throws(
    () => claimRemoteAgentPlan(plan.planId, plan.digest, { prompt: 'Fix main.c and run ctest', home, now: t0 + 3000 }),
    (err) => err instanceof RemoteAgentPlanError && err.code === 'AGENT_PLAN_ALREADY_CLAIMED',
  )

  // Update receipt with completed-with-blocked walkthrough -> soft terminal WAITING_FOR_USER
  const updated = updateRemoteAgentReceipt(plan.planId, {
    outcome: 'completed-with-blocked',
    exitCode: 0,
    artifacts: [{ type: 'walkthrough', files: ['src/main.c'] }],
    walkthrough: {
      outcome: 'completed-with-blocked',
      summary: 'Fixed build; git push was blocked by policy.',
      filesTouched: ['src/main.c'],
      toolCalls: 3,
      blockedCount: 1,
      blockedActions: [{ tool: 'bash', reason: 'approval denied' }],
    },
  }, { home, now: t0 + 5000 })
  assert.equal(updated.status, 'WAITING_FOR_USER')
  assert.equal(updated.sessionCount, 1)
  assert.equal(updated.artifacts.length, 1)

  // Offline status, since incremental filter, and Waiting-on-you inbox work without SSH
  const status = getRemoteAgentPlanStatus(plan.planId, { home, now: t0 + 6000 })
  assert.equal(status.status, 'WAITING_FOR_USER')
  assert.deepEqual(status.walkthrough.filesTouched, ['src/main.c'])

  const listed = listRemoteAgentPlans({ home, target: 'prod-web', cwd: '/srv/app', since: t0 + 4000, now: t0 + 6000 })
  assert.equal(listed.offline, true)
  assert.equal(listed.total, 1)
  assert.equal(listRemoteAgentPlans({ home, since: t0 + 6000, now: t0 + 6000 }).total, 0)

  const inbox = listWaitingOnYou({ home, now: t0 + 6000 })
  assert.equal(inbox.total, 1)
  assert.equal(inbox.items[0].planId, plan.planId)

  // Walkthrough distills cleanly into a memory-hub note
  const note = formatWalkthroughMemory({ job: status.walkthrough, plan })
  assert.match(note, /dsh-headless/)
  assert.match(note, /src\/main\.c/)
  assert.match(note, /Blocked actions: bash/)

  // Observed host drift transitions receipt into TARGET_CHANGED
  const drifted = updateRemoteAgentReceipt(plan.planId, {
    outcome: 'completed',
    observedTarget: 'different-host',
    observedCwd: '/srv/app',
  }, { home, now: t0 + 7000 })
  assert.equal(drifted.status, 'TARGET_CHANGED')
})

test('expired plan cannot be claimed and prompt secrets are redacted in plan preview', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-plan-exp-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const t0 = 1_700_000_000_000

  const plan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/proj',
    driverId: 'pi',
    prompt: 'Use sk-1234567890abcdef12345678 to test',
    now: t0,
  })
  const rawPlanFile = readFileSync(path.join(home, 'agent-plans', plan.planId + '.json'), 'utf8')
  assert.equal(rawPlanFile.includes('sk-1234567890abcdef12345678'), false, 'raw secret must not be stored in plan preview')

  assert.equal(getRemoteAgentPlanStatus(plan.planId, { home, now: t0 + PLAN_LIFETIME_MS }).status, 'EXPIRED')
  assert.throws(
    () => claimRemoteAgentPlan(plan.planId, plan.digest, { prompt: 'Use sk-1234567890abcdef12345678 to test', home, now: t0 + PLAN_LIFETIME_MS }),
    (err) => err instanceof RemoteAgentPlanError && err.code === 'AGENT_PLAN_EXPIRED',
  )
})
