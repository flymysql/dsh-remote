import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listRemoteAgentDrivers } from '../lib/engine/core/remote-agent-driver.js'
import {
  normalizeSetupSteps,
  remoteAgentEnvSetupScript,
  parseRemoteAgentEnvSetupResult,
} from '../lib/engine/core/remote-agent-env.js'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

test('M2.1 every built-in driver declares explicit resumeSemantics (preserves, doesNotPreserve, requiredFlagsOnResume)', () => {
  const drivers = listRemoteAgentDrivers()
  for (const d of drivers) {
    assert.ok(d.resumeSemantics, `${d.id} must declare resumeSemantics`)
    assert.ok(d.resumeSemantics.sessionAnchor, `${d.id} must declare sessionAnchor`)
    assert.ok(d.resumeSemantics.preserves.length > 0)
    assert.ok(d.resumeSemantics.doesNotPreserve.length > 0)
    assert.ok(d.resumeSemantics.requiredFlagsOnResume.length > 0)
  }
  const dsh = drivers.find(d => d.id === 'dsh-headless')
  assert.ok(dsh.resumeSemantics.requiredFlagsOnResume.includes('--approval-policy never'))
  const pi = drivers.find(d => d.id === 'pi')
  assert.equal(pi.resumeSemantics.sessionAnchor, '--session-dir')
})

test('normalizeSetupSteps validates declarative setup steps', () => {
  const steps = normalizeSetupSteps([{ name: 'deps', checkCommand: 'test -d node_modules', setupCommand: 'npm ci', timeoutSec: 180 }])
  assert.equal(steps.length, 1)
  assert.equal(steps[0].timeoutSec, 180)
  assert.throws(() => normalizeSetupSteps([{ name: 'empty' }]), /requires checkCommand or setupCommand/)
  assert.throws(() => normalizeSetupSteps([{ name: 'bad-to', checkCommand: 'true', timeoutSec: 2 }]), /between 5 and 600/)
})

test('remoteAgentEnvSetupScript captures environment fingerprint and runs idempotent setupSteps', { skip: process.platform === 'win32' || !hasPython3 }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-env-prep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const marker = path.join(dir, '.env-ready')

  const setupSteps = [
    { name: 'create-marker', checkCommand: `test -f "${marker}"`, setupCommand: `touch "${marker}"` },
  ]

  // 1. checkOnly reports needs-setup without mutating workspace
  const checkOut = execFileSync('/bin/sh', ['-c', remoteAgentEnvSetupScript({ cwd: dir, setupSteps, checkOnly: true })], { encoding: 'utf8' })
  const checkRes = parseRemoteAgentEnvSetupResult(checkOut)
  assert.equal(checkRes.ok, true)
  assert.equal(checkRes.ready, false)
  assert.equal(checkRes.steps[0].status, 'needs-setup')
  assert.match(checkRes.fingerprint.fingerprintSha256, /^[0-9a-f]{64}$/)
  assert.equal(existsSync(marker), false)

  // 2. Full prepare executes setupCommand and verifies via checkCommand -> prepared
  const prepOut = execFileSync('/bin/sh', ['-c', remoteAgentEnvSetupScript({ cwd: dir, setupSteps, checkOnly: false })], { encoding: 'utf8' })
  const prepRes = parseRemoteAgentEnvSetupResult(prepOut)
  assert.equal(prepRes.ok, true)
  assert.equal(prepRes.ready, true)
  assert.equal(prepRes.steps[0].status, 'prepared')
  assert.equal(existsSync(marker), true)

  // 3. Re-running is idempotent -> already-ready
  const secondOut = execFileSync('/bin/sh', ['-c', remoteAgentEnvSetupScript({ cwd: dir, setupSteps, checkOnly: false })], { encoding: 'utf8' })
  const secondRes = parseRemoteAgentEnvSetupResult(secondOut)
  assert.equal(secondRes.steps[0].status, 'already-ready')
  assert.equal(secondRes.fingerprint.fingerprintSha256, prepRes.fingerprint.fingerprintSha256)
})

test('parseRemoteAgentEnvSetupResult redacts secrets in setup step output', () => {
  const raw = JSON.stringify({
    checkOnly: false,
    fingerprint: { os: 'Linux', arch: 'x86_64', hostname: 'box', cwd: '/srv/app' },
    steps: [{ name: 'auth-check', status: 'failed', exitCode: 1, output: 'leaked sk-ant-api03-1234567890abcdef1234567890abcdef' }],
  })
  const parsed = parseRemoteAgentEnvSetupResult(raw)
  assert.equal(parsed.ok, false)
  assert.match(parsed.steps[0].output, /^\[redacted:/)
})
