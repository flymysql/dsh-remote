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
