import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_REPAIR_LIMIT,
  createRemoteAgentPlan,
  claimRemoteAgentPlan,
  updateRemoteAgentReceipt,
  evaluateWatchFix,
} from '../lib/engine/core/remote-agent-plan.js'
import { buildRepairHandoffPrompt } from '../lib/engine/core/remote-agent-job.js'
import { createRemoteAgentRoutes } from '../lib/routes-remote-agents.js'

test('evaluateWatchFix defaults to OFF (repairLimit=0) and enforces bounded repair budget', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-watchfix-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  // 1. Default plan has repairLimit=0 (auto-repair OFF)
  const disabledPlan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'fix bug',
    verify: 'npm test',
  })
  assert.equal(disabledPlan.repairLimit, DEFAULT_REPAIR_LIMIT)
  assert.equal(disabledPlan.repairLimit, 0)
  claimRemoteAgentPlan(disabledPlan.planId, disabledPlan.digest, { prompt: 'fix bug', target: 'devbox', cwd: '/srv/app', home })
  const disabledReceipt = updateRemoteAgentReceipt(disabledPlan.planId, {
    outcome: 'completed',
    exitCode: 0,
    appendArtifact: { type: 'verify', ok: false, exitCode: 1, command: 'npm test', output: '1 failing' },
  }, { home })
  const d0 = evaluateWatchFix(disabledReceipt)
  assert.equal(d0.shouldRepair, false)
  assert.equal(d0.stopReason, 'disabled')

  // 2. Explicit opt-in repairLimit=2 triggers repair on failed verify, then stops when budget exhausted
  const optIn = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'fix bug',
    verify: 'npm test',
    repairLimit: 2,
  })
  assert.equal(optIn.repairLimit, 2)
  claimRemoteAgentPlan(optIn.planId, optIn.digest, { prompt: 'fix bug', target: 'devbox', cwd: '/srv/app', home })
  let rec = updateRemoteAgentReceipt(optIn.planId, {
    outcome: 'completed',
    exitCode: 0,
    appendArtifact: { type: 'verify', ok: false, exitCode: 1, command: 'npm test', output: 'AssertionError' },
  }, { home })

  const d1 = evaluateWatchFix(rec)
  assert.equal(d1.shouldRepair, true)
  assert.equal(d1.nextRound, 1)
  assert.equal(d1.repairLimit, 2)

  const prompt = buildRepairHandoffPrompt({ plan: optIn, receipt: rec, verifyArtifact: d1.lastVerify, round: 1, repairLimit: 2 })
  assert.match(prompt, /repair round 1\/2/)
  assert.match(prompt, /AssertionError/)
  assert.match(prompt, /privileged CI workflows holding secrets/)

  // Exhaust budget
  rec = updateRemoteAgentReceipt(optIn.planId, { repairRounds: 2, outcome: 'completed', exitCode: 0 }, { home })
  const dExhausted = evaluateWatchFix(rec)
  assert.equal(dExhausted.shouldRepair, false)
  assert.equal(dExhausted.stopReason, 'budget-exhausted')

  // Passing verify stops repair immediately
  rec = updateRemoteAgentReceipt(optIn.planId, {
    repairRounds: 1,
    outcome: 'completed',
    exitCode: 0,
    appendArtifact: { type: 'verify', ok: true, exitCode: 0, command: 'npm test', output: 'ok' },
  }, { home })
  const dPassed = evaluateWatchFix(rec)
  assert.equal(dPassed.shouldRepair, false)
  assert.equal(dPassed.stopReason, 'passed')
})

test('POST /dsh-remote/remote-agents action="watch_fix" dispatches bounded repair round and records artifact + notification', async (t) => {
  const planDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-watchfix-route-'))
  t.after(() => rmSync(planDir, { recursive: true, force: true }))
  const notifications = []
  let verifyPass = false
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    planHome: () => planDir,
    resolveLocalProvider: () => null,
    onCompletionNotification: (note) => notifications.push(note),
    resolveSessionBinding: () => ({
      machine: { alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async (script) => {
          if (script.includes('subprocess.run(["/bin/sh", "-c", req["command"]]')) {
            return {
              code: 0,
              stdout: JSON.stringify({ ok: verifyPass, exitCode: verifyPass ? 0 : 1, timedOut: false, durationMs: 12, output: verifyPass ? 'all green' : 'FAIL test.js' }),
              stderr: '',
            }
          }
          return {
            code: 0,
            stdout: JSON.stringify({ id: 'e'.repeat(32), status: 'starting', agentDriver: 'dsh-headless', agentProvider: { source: 'remote-own' } }),
            stderr: '',
          }
        },
      },
    }),
  })

  const planRes = {}
  await route.handler({
    method: 'POST',
    url: '/dsh-remote/remote-agents',
    body: { action: 'plan', driver: 'dsh-headless', prompt: 'implement feature', verify: 'npm test', repairLimit: 2 },
  }, planRes)
  const { planId, digest } = planRes.data.plan

  const execRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'execute_plan', planId, digest, prompt: 'implement feature' } }, execRes)
  assert.equal(execRes.status, 200)

  // Round 1: verify fails -> dispatches repair round 1/2
  const wf1 = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'watch_fix', planId } }, wf1)
  assert.equal(wf1.status, 200)
  assert.equal(wf1.data.action, 'dispatched')
  assert.equal(wf1.data.round, 1)
  assert.equal(wf1.data.repairLimit, 2)

  const planAfter1 = {}
  await route.handler({ method: 'GET', url: `/dsh-remote/remote-agents?planId=${planId}` }, planAfter1)
  assert.equal(planAfter1.data.plan.repairRounds, 1)
  assert.ok(planAfter1.data.plan.artifacts.some(a => a.type === 'repair-round' && a.round === 1))

  // Now verify passes -> watch_fix stops with stopReason='passed'
  verifyPass = true
  const wf2 = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'watch_fix', planId } }, wf2)
  assert.equal(wf2.status, 200)
  assert.equal(wf2.data.action, 'stopped')
  assert.equal(wf2.data.stopReason, 'passed')
  assert.ok(notifications.length >= 1)
})
