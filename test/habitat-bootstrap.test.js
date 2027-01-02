import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  HABITAT_PACKAGE,
  HABITAT_STATE_FILE,
  createHabitatBootstrapper,
} from '../lib/habitat-bootstrap.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'habitat-bootstrap-'))
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }) } catch {}
  })
  return dir
}

function makeFakePm({ bundles = [], installResult = { version: '1.3.1', restartRequired: false }, onInstall } = {}) {
  const calls = { list: 0, install: [] }
  let current = [...bundles]
  return {
    calls,
    setBundles(next) { current = [...next] },
    async listBundles() {
      calls.list++
      return current
    },
    async installBundle(spec, options) {
      calls.install.push({ spec, options })
      if (onInstall) return onInstall(spec, options, (next) => { current = [...next] })
      if (installResult instanceof Error) throw installResult
      if (!installResult?.error) {
        current = [{ name: HABITAT_PACKAGE, installed: true, enabled: true, version: installResult.version || '1.3.1' }]
      }
      return installResult
    },
  }
}

test('first Web profile boot installs habitat-dsh once and enables companion mode', async (t) => {
  const stateDir = makeTempDir(t)
  const pm = makeFakePm({ installResult: { version: '1.3.1', restartRequired: false } })
  const mgr = createHabitatBootstrapper({
    stateDir,
    getPluginManager: () => pm,
    hasWebServer: () => true,
    isInstalled: () => true,
    enabled: () => true,
    env: {},
    delayMs: 0,
  })
  t.after(() => mgr.dispose())

  assert.equal(mgr.isCompanionMode(), false)
  const res = await mgr.ensure()
  assert.equal(res.status, 'ready')
  assert.equal(res.installed, true)
  assert.equal(res.enabled, true)
  assert.equal(res.version, '1.3.1')
  assert.equal(res.installedByUs, true)
  assert.equal(mgr.isCompanionMode(), true)
  assert.deepEqual(pm.calls.install, [{ spec: HABITAT_PACKAGE, options: { enabled: true } }])

  const saved = JSON.parse(readFileSync(path.join(stateDir, HABITAT_STATE_FILE), 'utf8'))
  assert.equal(saved.installedByUs, true)
  assert.equal(saved.preExisting, false)
  assert.equal(saved.version, '1.3.1')
})

test('pre-existing habitat-dsh installation is preserved untouched without companion flag', async (t) => {
  const stateDir = makeTempDir(t)
  const pm = makeFakePm({
    bundles: [{ name: HABITAT_PACKAGE, installed: true, enabled: true, version: '1.3.0' }],
  })
  const mgr = createHabitatBootstrapper({
    stateDir,
    getPluginManager: () => pm,
    hasWebServer: () => true,
    isInstalled: () => true,
    enabled: () => true,
    env: {},
  })
  t.after(() => mgr.dispose())

  const res = await mgr.ensure()
  assert.equal(res.status, 'ready')
  assert.equal(res.installed, true)
  assert.equal(res.version, '1.3.0')
  assert.equal(res.installedByUs, false)
  assert.equal(mgr.isCompanionMode(), false)
  assert.equal(pm.calls.install.length, 0)
})

test('respects user removal after auto-install and still allows explicit manual install', async (t) => {
  const stateDir = makeTempDir(t)
  const pm = makeFakePm({ installResult: { version: '1.3.1', restartRequired: true } })
  const mgr = createHabitatBootstrapper({
    stateDir,
    getPluginManager: () => pm,
    hasWebServer: () => true,
    isInstalled: () => true,
    enabled: () => true,
    env: {},
  })
  t.after(() => mgr.dispose())

  const first = await mgr.ensure()
  assert.equal(first.status, 'restart-required')
  assert.equal(first.restartRequired, true)
  assert.equal(pm.calls.install.length, 1)

  // Simulate user uninstalling habitat-dsh from DSH Plugins Manager.
  pm.setBundles([])
  const afterRemove = await mgr.ensure({ force: true })
  assert.equal(afterRemove.status, 'removed-by-user')
  assert.equal(afterRemove.installed, false)
  assert.equal(pm.calls.install.length, 1)

  // Explicit manual click in Settings still installs on demand.
  const manual = await mgr.ensure({ manual: true, force: true })
  assert.equal(manual.status, 'restart-required')
  assert.equal(manual.installed, true)
  assert.equal(pm.calls.install.length, 2)
})

test('CLI profiles, env disable, config disable and dev/link copies never auto-install or write state', async (t) => {
  for (const variant of [
    { hasWebServer: () => false, expected: 'unsupported' },
    { getPluginManager: () => null, expected: 'unsupported' },
    { env: { DSH_REMOTE_AUTO_HABITAT: '0' }, expected: 'disabled' },
    { enabled: () => false, expected: 'disabled' },
    { isInstalled: () => false, expected: 'disabled' },
  ]) {
    const stateDir = makeTempDir(t)
    const pm = makeFakePm()
    const mgr = createHabitatBootstrapper({
      stateDir,
      getPluginManager: () => pm,
      hasWebServer: () => true,
      isInstalled: () => true,
      enabled: () => true,
      env: {},
      delayMs: 0,
      ...variant,
    })
    t.after(() => mgr.dispose())
    mgr.start()
    await new Promise((r) => setTimeout(r, 15))
    const res = await mgr.ensure()
    assert.equal(res.status, variant.expected)
    assert.equal(pm.calls.install.length, 0)
    assert.equal(existsSync(path.join(stateDir, HABITAT_STATE_FILE)), false)
  }
})

test('single-flight deduplication and offline error backoff protect startup', async (t) => {
  const stateDir = makeTempDir(t)
  let clock = 1000
  let calls = 0
  const pm = makeFakePm({
    async onInstall() {
      calls++
      await new Promise((r) => setTimeout(r, 20))
      throw new Error('network error https://user:secret@registry.example.com/pkg')
    },
  })
  const mgr = createHabitatBootstrapper({
    stateDir,
    getPluginManager: () => pm,
    hasWebServer: () => true,
    isInstalled: () => true,
    enabled: () => true,
    env: {},
    now: () => clock,
  })
  t.after(() => mgr.dispose())

  const [a, b] = await Promise.all([mgr.ensure(), mgr.ensure()])
  assert.equal(calls, 1)
  assert.equal(a.status, 'error')
  assert.equal(b.status, 'error')
  assert.doesNotMatch(a.error, /user:secret/)

  // Within backoff window, automatic ensure does not hammer the registry.
  clock += 60_000
  const c = await mgr.ensure()
  assert.equal(calls, 1)
  assert.equal(c.status, 'error')

  // After backoff window expires, it retries.
  clock += 31 * 60_000
  await mgr.ensure()
  assert.equal(calls, 2)
})

test('refreshStatus is strictly read-only and never triggers installBundle', async (t) => {
  const stateDir = makeTempDir(t)
  const pm = makeFakePm()
  const mgr = createHabitatBootstrapper({
    stateDir,
    getPluginManager: () => pm,
    hasWebServer: () => true,
    isInstalled: () => true,
    enabled: () => true,
    env: {},
  })
  t.after(() => mgr.dispose())

  const status = await mgr.refreshStatus()
  assert.equal(status.status, 'idle')
  assert.equal(status.installed, false)
  assert.equal(status.supported, true)
  assert.equal(pm.calls.install.length, 0)
  assert.equal(existsSync(path.join(stateDir, HABITAT_STATE_FILE)), false)
})
