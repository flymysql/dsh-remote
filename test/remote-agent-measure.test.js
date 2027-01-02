import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildChecklistProtocolNote,
  parseTaskChecklist,
  normalizeMeasurementSpec,
  remoteAgentMeasureScript,
  parseRemoteAgentMeasureResult,
} from '../lib/engine/core/remote-agent-job.js'
import {
  createRemoteAgentPlan,
  claimRemoteAgentPlan,
  updateRemoteAgentReceipt,
  buildCompletionNotification,
} from '../lib/engine/core/remote-agent-plan.js'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

test('buildChecklistProtocolNote and parseTaskChecklist track evolving TASK.md progress', () => {
  const note = buildChecklistProtocolNote({
    jobId: 'a'.repeat(32),
    acceptance: ['All unit tests pass', 'No lint errors'],
  })
  assert.match(note, /\[Evolving TASK\.md & Checkpoint Protocol\]/)
  assert.match(note, /- \[ \] All unit tests pass/)
  assert.match(note, /\[agent-job:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa checkpoint:<n>\]/)

  const parsed = parseTaskChecklist('# TASK\n- [x] All unit tests pass\n- [ ] No lint errors\n* [X] Docs updated\n')
  assert.equal(parsed.total, 3)
  assert.equal(parsed.completed, 2)
  assert.equal(parsed.pending, 1)
})

test('parseRemoteAgentMeasureResult computes drift, enforces tolerance, and redacts secrets before clipping', () => {
  const specs = [
    { name: 'bundle-kb', command: 'echo 105', baseline: 100, unit: 'KB', tolerancePct: 10 },
    { name: 'latency-ms', command: 'echo 150', baseline: 100, unit: 'ms', tolerancePct: 20 },
    { name: 'secret-leak', command: 'echo sk-ant-api03-1234567890abcdef1234567890abcdef', baseline: 1 },
  ]
  const raw = JSON.stringify({
    results: [
      { name: 'bundle-kb', command: 'echo 105', ok: true, exitCode: 0, timedOut: false, durationMs: 12, output: '105' },
      { name: 'latency-ms', command: 'echo 150', ok: true, exitCode: 0, timedOut: false, durationMs: 15, output: '150' },
      { name: 'secret-leak', command: 'echo ...', ok: true, exitCode: 0, timedOut: false, durationMs: 5, output: 'token=sk-ant-api03-1234567890abcdef1234567890abcdef' },
    ],
  })
  const artifact = parseRemoteAgentMeasureResult(specs, raw)
  assert.equal(artifact.type, 'measurements')
  assert.equal(artifact.ok, false) // latency-ms drifted +50% > 20% tolerance

  assert.equal(artifact.results[0].value, 105)
  assert.equal(artifact.results[0].delta, 5)
  assert.equal(artifact.results[0].driftPct, 5)
  assert.equal(artifact.results[0].withinTolerance, true)
  assert.equal(artifact.results[0].ok, true)

  assert.equal(artifact.results[1].value, 150)
  assert.equal(artifact.results[1].driftPct, 50)
  assert.equal(artifact.results[1].withinTolerance, false)
  assert.equal(artifact.results[1].ok, false)

  assert.match(artifact.results[2].output, /^\[redacted:/)
  assert.equal(artifact.results[2].value, null)
})

test('remoteAgentMeasureScript executes measurements end-to-end on POSIX', { skip: process.platform === 'win32' || !hasPython3 }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-measure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const specs = [
    normalizeMeasurementSpec({ name: 'file-count', command: 'echo 42', baseline: 40, tolerancePct: 10 }),
  ]
  const script = remoteAgentMeasureScript({ cwd: dir, measurements: specs, timeout: 30 })
  const stdout = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
  const artifact = parseRemoteAgentMeasureResult(specs, stdout)
  assert.equal(artifact.ok, true)
  assert.equal(artifact.results[0].value, 42)
  assert.equal(artifact.results[0].driftPct, 5)
})

test('buildCompletionNotification produces secret-safe outbound payload for terminal and waiting states', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-notify-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const plan = createRemoteAgentPlan({
    home,
    target: 'devbox',
    cwd: '/srv/app',
    driverId: 'dsh-headless',
    prompt: 'optimize build',
    measurements: [{ name: 'build-sec', command: 'echo 12', baseline: 10, unit: 's', tolerancePct: 25 }],
  })
  claimRemoteAgentPlan(plan.planId, plan.digest, { prompt: 'optimize build', target: 'devbox', cwd: '/srv/app', home })
  const updated = updateRemoteAgentReceipt(plan.planId, {
    outcome: 'completed-with-blocked',
    exitCode: 0,
    walkthrough: {
      summary: 'Built successfully; push blocked by policy',
      filesTouched: ['src/a.js', 'src/b.js'],
      blockedCount: 1,
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, costUsd: 0.02 },
    },
    appendArtifact: { type: 'verify', ok: true },
  }, { home })
  const note = buildCompletionNotification(updated)
  assert.equal(note.event, 'waiting_for_user')
  assert.equal(note.blockedCount, 1)
  assert.equal(note.filesTouchedCount, 2)
  assert.equal(note.verifyOk, true)
  assert.equal(note.usage.totalTokens, 1200)
})
