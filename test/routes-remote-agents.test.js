import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from './harness/plugin-host.js'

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
