// Issue #516: GET /dsh-remote/local-list matched /path=([^&]*)/ and called bare
// decodeURIComponent(), so an earlier param ending in `path` hijacked the value
// and malformed percent-encoding threw URIError (HTTP 500).

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createWorkspaceRoutes } from '../lib/routes-workspace.js'

function makeHarness() {
  const seen = []
  let reply = null
  const routes = createWorkspaceRoutes({
    sendJson: (_res, status, json) => { reply = { status, json } },
    readBody: async () => '',
    parseJsonObject: (s) => JSON.parse(s || '{}'),
    config: {},
    pool: {},
    backendFor: () => 'native',
    status: () => ({}),
    isRemoteDir: async () => true,
    persistWorkspace: () => {},
    ensureMirror: () => '',
    aliasOf: () => '',
    activeMachine: () => null,
    activeMirrorOrigin: () => ({}),
    startAutoPush: () => {},
    applyRequestedMachine: async () => true,
    registerMirroredWorkspace: async () => {},
    localPickCapability: async () => ({
      kind: 'browse',
      list: async (dir) => { seen.push(dir); return { path: dir || '/home/user', entries: [] } },
    }),
    pickLocalNative: async () => ({ cancelled: true }),
    listLocalDrives: () => [],
    probeMachineRecord: async () => ({ ok: true }),
    setCurrent: async () => true,
    knownHostsFile: () => '',
  })
  const route = routes.find((r) => r.path === '/dsh-remote/local-list')
  return {
    seen,
    async get(url) {
      reply = null
      await route.handler({ method: 'GET', url }, {})
      return reply
    },
  }
}

test('local-list reads exact `path` query parameter and ignores earlier *path params', async () => {
  const h = makeHarness()
  const r = await h.get('/dsh-remote/local-list?subpath=%2Fwrong&path=%2Freal%2Fdir%2Ba')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.deepEqual(h.seen, ['/real/dir+a'])
})

test('local-list handles malformed percent-encoding without throwing 500 URIError', async () => {
  const h = makeHarness()
  const r = await h.get('/dsh-remote/local-list?path=%E0%A4%A')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(h.seen.length, 1)
})

test('local-list omits path argument when absent so backend lists home directory', async () => {
  const h = makeHarness()
  const r = await h.get('/dsh-remote/local-list?subpath=%2Fignored')
  assert.equal(r.status, 200)
  assert.deepEqual(h.seen, [undefined])
})
