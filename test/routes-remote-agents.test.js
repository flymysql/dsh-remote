import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHost } from './harness/plugin-host.js'
import { createRemoteAgentRoutes } from '../lib/routes-remote-agents.js'

test('GET /dsh-remote/remote-agents lists pluggable drivers including dsh-headless and pi', async () => {
  const host = await createHost()
  try {
    const res = await host.call('/dsh-remote/remote-agents', { method: 'GET' })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    const ids = res.json.drivers.map(d => d.id)
    assert.ok(ids.includes('dsh-headless'))
    assert.ok(ids.includes('pi'))
  } finally {
    await host.dispose()
  }
})

test('POST /dsh-remote/remote-agents rejects unbound sessions and invalid methods with structured JSON', async () => {
  const host = await createHost()
  try {
    const res = await host.call('/dsh-remote/remote-agents', {
      method: 'POST',
      body: { action: 'launch', driver: 'pi', prompt: 'hi' },
    })
    assert.equal(res.status, 400)
    assert.equal(res.json.ok, false)
    assert.match(res.json.error, /no remote workspace bound/)

    const listRes = await host.call('/dsh-remote/remote-agents?action=list', { method: 'GET' })
    assert.equal(listRes.status, 400)
    assert.match(listRes.json.error, /no remote workspace bound/)

    const del = await host.call('/dsh-remote/remote-agents', { method: 'DELETE' })
    assert.equal(del.status, 405)
  } finally {
    await host.dispose()
  }
})

test('rw_remote_agent tool is registered and answers action="drivers"', async () => {
  const host = await createHost()
  try {
    const tool = host.tools.get('rw_remote_agent')
    assert.ok(tool, 'rw_remote_agent must be registered')
    assert.equal(Object.hasOwn(tool.parameters || {}, 'apiKey'), false, 'apiKey must never be a model-visible tool parameter')
    const out = await tool.execute({ action: 'drivers' }, {})
    assert.match(out.text, /dsh-headless/)
    assert.match(out.text, /pi/)

    const offlinePlans = await host.call('/dsh-remote/remote-agents?action=plans', { method: 'GET' })
    assert.equal(offlinePlans.status, 200)
    assert.equal(offlinePlans.json.offline, true)
    assert.deepEqual(offlinePlans.json.plans, [])

    const inbox = await host.call('/dsh-remote/remote-agents?action=inbox', { method: 'GET' })
    assert.equal(inbox.status, 200)
    assert.equal(inbox.json.offline, true)
    assert.deepEqual(inbox.json.items, [])
  } finally {
    await host.dispose()
  }
})

test('launch and plan without allowInherit=true never invoke resolveLocalProvider (zero credential reads)', async (t) => {
  const planDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-route-spy-'))
  t.after(() => rmSync(planDir, { recursive: true, force: true }))
  let localProviderCalls = 0
  const execCalls = []
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    planHome: () => planDir,
    resolveLocalProvider: () => {
      localProviderCalls += 1
      return { protocol: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-local-should-not-leak-123456' }
    },
    resolveSessionBinding: () => ({
      machine: { alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async (script) => {
          execCalls.push(script)
          return { code: 0, stdout: JSON.stringify({ id: 'a'.repeat(32), status: 'starting', agentDriver: 'dsh-headless', agentProvider: { source: 'remote-own' } }), stderr: '' }
        },
      },
    }),
  })

  // 1. plan without allowInherit=true must NOT read local provider
  const planRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'plan', driver: 'dsh-headless', prompt: 'run tests', model: 'deepseek-chat' } }, planRes)
  assert.equal(planRes.status, 200)
  assert.equal(planRes.data.plan.provider.source, 'remote-own')
  assert.equal(localProviderCalls, 0, 'plan without allowInherit=true must never call resolveLocalProvider')

  // 2. launch without allowInherit=true (even with providerMode="auto") must NOT read local provider
  const launchRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'launch', driver: 'dsh-headless', prompt: 'run tests', providerMode: 'auto' } }, launchRes)
  assert.equal(launchRes.status, 200)
  assert.equal(localProviderCalls, 0, 'launch without allowInherit=true must never call resolveLocalProvider')
  assert.equal(execCalls[0].includes('sk-local-should-not-leak'), false, 'no local API key may appear in launch script')

  // 3. launch WITH explicit allowInherit=true + providerMode="inherit" reads local provider once
  const optInRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'launch', driver: 'dsh-headless', prompt: 'run tests', providerMode: 'inherit', allowInherit: true } }, optInRes)
  assert.equal(optInRes.status, 200)
  assert.equal(localProviderCalls, 1, 'explicit allowInherit=true invokes resolveLocalProvider exactly once')
})

test('pi revise(resume) automatically carries forward prior task sessionDir via planId or jobId', async (t) => {
  const planDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-pi-resume-'))
  t.after(() => rmSync(planDir, { recursive: true, force: true }))
  const execCalls = []
  const priorSessionDir = '/tmp/remote-agents/jobs/' + 'b'.repeat(32) + '/session'
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    planHome: () => planDir,
    resolveLocalProvider: () => null,
    resolveSessionBinding: () => ({
      machine: { alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async (script) => {
          execCalls.push(script)
          return {
            code: 0,
            stdout: JSON.stringify({
              id: 'b'.repeat(32),
              status: 'starting',
              agentDriver: 'pi',
              agentProvider: { source: 'remote-own' },
              agentSessionDir: priorSessionDir,
            }),
            stderr: '',
          }
        },
      },
    }),
  })

  // 1. plan + execute_plan persists agentSessionDir on the receipt
  const planRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'plan', driver: 'pi', prompt: 'fix tests' } }, planRes)
  assert.equal(planRes.status, 200)
  const { planId, digest } = planRes.data.plan

  const execRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'execute_plan', planId, digest, prompt: 'fix tests' } }, execRes)
  assert.equal(execRes.status, 200)
  assert.equal(execRes.data.job.sessionDir, priorSessionDir)

  // 2. revise(resume) with only planId automatically carries forward priorSessionDir
  const reviseRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'revise', driver: 'pi', planId, prompt: 'address review comment' } }, reviseRes)
  assert.equal(reviseRes.status, 200)
  assert.ok(execCalls[1].includes(priorSessionDir), 'pi revise(resume) must pass prior sessionDir automatically')

  // 3. revise(resume) with only jobId (no planId) wires resumeFromJobId into remote script
  const jobIdReviseRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'revise', driver: 'pi', jobId: 'c'.repeat(32), prompt: 'continue' } }, jobIdReviseRes)
  assert.equal(jobIdReviseRes.status, 200)
  assert.ok(execCalls[2].includes('resumeFromJobId') && execCalls[2].includes('c'.repeat(32)), 'pi revise(resume) by jobId must wire resumeFromJobId')
})

test('POST /dsh-remote/remote-agents action="install" supports single-select, multi-select, and defaults to dsh-headless', async () => {
  const persisted = []
  const installed = new Set()
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    resolveSessionBinding: () => null,
    resolveMachineBinding: (machineId) => (machineId === 'm1' ? {
      machine: { id: 'm1', alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async (script) => {
          if (script.includes('command -v dsh')) {
            return installed.has('dsh')
              ? { code: 0, stdout: 'FOUND:/usr/local/bin/dsh\n0.4.0\n', stderr: '' }
              : { code: 1, stdout: '', stderr: '' }
          }
          if (script.includes('command -v pi')) {
            return installed.has('pi')
              ? { code: 0, stdout: 'FOUND:/usr/local/bin/pi\n1.0.0\n', stderr: '' }
              : { code: 1, stdout: '', stderr: '' }
          }
          if (script.includes('command -v npm')) return { code: 0, stdout: '/usr/bin/npm\n', stderr: '' }
          if (script === 'npm install -g @deepseek-ai/dsh') { installed.add('dsh'); return { code: 0, stdout: '', stderr: '' } }
          if (script === 'npm install -g @earendil-works/pi-coding-agent') { installed.add('pi'); return { code: 0, stdout: '', stderr: '' } }
          return { code: 1, stdout: '', stderr: 'unexpected' }
        },
      },
    } : null),
    persistDshPath: (m, p) => { persisted.push([m.id, p]); return true },
  })

  // Default (no drivers specified) installs dsh-headless only and records webAttachCommand
  const defRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'install', machineId: 'm1' } }, defRes)
  assert.equal(defRes.status, 200)
  assert.equal(defRes.data.ok, true)
  assert.deepEqual(defRes.data.selected, ['dsh-headless'])
  assert.equal(defRes.data.results[0].status, 'installed')
  assert.deepEqual(persisted, [['m1', '/usr/local/bin/dsh']])

  // Multi-select installs pi while reporting dsh-headless already-installed
  const multiRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'install', machineId: 'm1', drivers: ['dsh-headless', 'pi'] } }, multiRes)
  assert.equal(multiRes.status, 200)
  assert.equal(multiRes.data.ok, true)
  assert.deepEqual(multiRes.data.selected, ['dsh-headless', 'pi'])
  assert.equal(multiRes.data.results[0].status, 'already-installed')
  assert.equal(multiRes.data.results[1].status, 'installed')
})

test('POST /dsh-remote/remote-agents action="measure" executes plan measurements and appends drift artifact', async (t) => {
  const planDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-measure-route-'))
  t.after(() => rmSync(planDir, { recursive: true, force: true }))
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    planHome: () => planDir,
    resolveLocalProvider: () => null,
    resolveSessionBinding: () => ({
      machine: { alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async () => ({
          code: 0,
          stdout: JSON.stringify({
            results: [{ name: 'tests', command: 'echo 102', ok: true, exitCode: 0, timedOut: false, durationMs: 10, output: '102' }],
          }),
          stderr: '',
        }),
      },
    }),
  })

  const planRes = {}
  await route.handler({
    method: 'POST',
    url: '/dsh-remote/remote-agents',
    body: {
      action: 'plan',
      driver: 'dsh-headless',
      prompt: 'add tests',
      measurements: [{ name: 'tests', command: 'echo 102', baseline: 100, tolerancePct: 5 }],
    },
  }, planRes)
  assert.equal(planRes.status, 200)
  const { planId, digest } = planRes.data.plan

  const execRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'execute_plan', planId, digest, prompt: 'add tests' } }, execRes)
  assert.equal(execRes.status, 200)

  const measureRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'measure', planId } }, measureRes)
  assert.equal(measureRes.status, 200)
  assert.equal(measureRes.data.measurements.type, 'measurements')
  assert.equal(measureRes.data.measurements.ok, true)
  assert.equal(measureRes.data.measurements.results[0].driftPct, 2)

  const statusRes = {}
  await route.handler({ method: 'GET', url: `/dsh-remote/remote-agents?planId=${planId}` }, statusRes)
  assert.equal(statusRes.status, 200)
  assert.ok(statusRes.data.plan.artifacts.some(a => a.type === 'measurements'))
})

test('status parses remote TASK.md checklist and fires onCompletionNotification once per transition', async (t) => {
  const planDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-taskmd-route-'))
  t.after(() => rmSync(planDir, { recursive: true, force: true }))
  const notifications = []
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
        exec: async () => ({
          code: 0,
          stdout: JSON.stringify({
            id: 'd'.repeat(32),
            status: 'succeeded',
            exitCode: 0,
            agentDriver: 'dsh-headless',
            taskChecklistText: '# TASK\n- [x] Build\n- [x] Test\n- [ ] Deploy\n',
          }),
          stderr: '',
        }),
      },
    }),
  })

  const planRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'plan', driver: 'dsh-headless', prompt: 'ship it', acceptance: ['Build', 'Test', 'Deploy'] } }, planRes)
  const { planId, digest } = planRes.data.plan

  const execRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'execute_plan', planId, digest, prompt: 'ship it' } }, execRes)
  assert.equal(execRes.status, 200)
  assert.equal(notifications.length, 1, 'terminal transition fires completion notification once')
  assert.equal(notifications[0].event, 'completed')

  // Repeated status poll with same VERIFIED state reads TASK.md checklist without duplicate notification
  const pollRes = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'status', jobId: 'd'.repeat(32), planId } }, pollRes)
  assert.equal(pollRes.status, 200)
  assert.equal(pollRes.data.job.checklist.total, 3)
  assert.equal(pollRes.data.job.checklist.completed, 2)
  assert.equal(pollRes.data.job.checklist.pending, 1)
  assert.equal(notifications.length, 1, 'repeated status poll in same state must not duplicate notification')
})

test('status with sync=true invokes incremental mirror sync and degrades gracefully on sync errors', async () => {
  let syncCalls = 0
  let shouldFail = false
  const [route] = createRemoteAgentRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => JSON.stringify(req.body || {}),
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    syncBindingToMirror: async () => {
      syncCalls += 1
      if (shouldFail) throw new Error('sftp offline')
      return { ok: true, files: 3, skippedUnchanged: 12, conflicts: 0 }
    },
    resolveSessionBinding: () => ({
      machine: { alias: 'devbox', host: '10.0.0.5' },
      ws: '/srv/app',
      pool: {
        exec: async () => ({
          code: 0,
          stdout: JSON.stringify({ id: 'f'.repeat(32), status: 'running', agentDriver: 'dsh-headless' }),
          stderr: '',
        }),
      },
    }),
  })

  // Without sync=true, syncBindingToMirror is not called
  const noSync = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'status', jobId: 'f'.repeat(32) } }, noSync)
  assert.equal(noSync.status, 200)
  assert.equal(syncCalls, 0)
  assert.equal(noSync.data.sync, undefined)

  // POST status with sync=true runs incremental mirror sync
  const withSync = {}
  await route.handler({ method: 'POST', url: '/dsh-remote/remote-agents', body: { action: 'status', jobId: 'f'.repeat(32), sync: true } }, withSync)
  assert.equal(withSync.status, 200)
  assert.equal(syncCalls, 1)
  assert.deepEqual(withSync.data.sync, { ok: true, files: 3, skippedUnchanged: 12, conflicts: 0 })

  // GET status with sync=1 degrades gracefully if sync throws (never breaks status)
  shouldFail = true
  const failSync = {}
  await route.handler({ method: 'GET', url: `/dsh-remote/remote-agents?jobId=${'f'.repeat(32)}&sync=1` }, failSync)
  assert.equal(failSync.status, 200)
  assert.equal(failSync.data.ok, true)
  assert.equal(failSync.data.sync.ok, false)
  assert.match(failSync.data.sync.error, /sftp offline/)
})
