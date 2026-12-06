// `/dsh-remote/local-pick` must not spawn an OS folder dialog for a browser that
// is not on the host: the dialog is painted on the HOST's display, so a remote
// operator can neither see nor click it and the request hangs until
// PICK_TIMEOUT_MS (issue #384). These tests pin the origin decision and the two
// answers it produces.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from './harness/plugin-host.js'
import { isLoopbackAddress, localPickFallback, pickRequestIsRemote } from '../lib/local-pick.js'

const browseCapability = {
  kind: 'browse',
  list: async () => ({ path: '/', home: '/', crumbs: [], entries: [] }),
  createDirectory: async (parent, name) => `${parent}/${name}`.replace('//', '/'),
}

/** The shape `ctx.directoryPicker` exposes: `capability()` returns the backend. */
const browseService = { capability: () => browseCapability }

test('loopback detection covers IPv4, IPv6 and mapped peers, and treats "unknown" as local', () => {
  for (const address of ['127.0.0.1', '127.1.2.3', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '', undefined, null]) {
    assert.equal(isLoopbackAddress(address), true, `${String(address)} must count as loopback`)
  }
  for (const address of ['203.0.113.7', '10.0.0.9', '192.168.1.5', '::ffff:10.0.0.9', 'fe80::1']) {
    assert.equal(isLoopbackAddress(address), false, `${address} must count as remote`)
  }
})

test('a proxied browser is remote even though the tunnel dials the host from loopback', () => {
  // The peer is loopback (cloudflared/reverse proxy), but the client is not.
  const proxied = { headers: { 'cf-connecting-ip': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.1' } }
  assert.equal(pickRequestIsRemote(proxied), true)
  assert.equal(pickRequestIsRemote({ headers: { 'x-forwarded-for': '203.0.113.7, 127.0.0.1' } }), true)
  assert.equal(pickRequestIsRemote({ headers: { 'x-real-ip': '203.0.113.7' } }), true)
  // A local proxy hop that reports itself loopback is still a local browser.
  assert.equal(pickRequestIsRemote({ headers: { 'x-forwarded-for': '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }), false)
  // A LAN browser says nothing in headers; the peer address carries it.
  assert.equal(pickRequestIsRemote({ headers: {}, socket: { remoteAddress: '192.168.1.5' } }), true)
  // No headers and no socket (the harness' default) is local, never a false positive.
  assert.equal(pickRequestIsRemote({ headers: {} }), false)
})

test('the escape hatch restores the OS dialog for display-forwarding setups', () => {
  const req = { headers: { 'cf-connecting-ip': '203.0.113.7' } }
  assert.equal(pickRequestIsRemote(req, { DSH_REMOTE_ALLOW_REMOTE_DIALOG: '1' }), false)
  assert.equal(pickRequestIsRemote(req, { DSH_REMOTE_ALLOW_REMOTE_DIALOG: '0' }), true)
  assert.equal(pickRequestIsRemote(req, {}), true)
})

test('the fallback keeps the OS dialog for local browsers and browses for remote ones', () => {
  assert.equal(localPickFallback({ remoteClient: false, capability: null }), 'dialog')
  assert.equal(localPickFallback({ remoteClient: false, capability: browseCapability }), 'dialog')
  assert.equal(localPickFallback({ remoteClient: true, capability: browseCapability }), 'browse')
  assert.equal(localPickFallback({ remoteClient: true, capability: null }), 'path-required')
  // A capability that cannot list is not a usable in-app browser.
  assert.equal(localPickFallback({ remoteClient: true, capability: { kind: 'browse' } }), 'path-required')
})

test('POST /local-pick serves the in-app browser to a proxied request with no OS dialog spawned', async () => {
  const host = await createHost({ services: { directoryPicker: browseService } })
  try {
    const r = await host.call('/dsh-remote/local-pick', { headers: { 'cf-connecting-ip': '203.0.113.7' } })
    assert.equal(r.rejected, null, `route rejected: ${r.rejected && r.rejected.message}`)
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.json.ok, true, r.raw)
    assert.equal(r.json.kind, 'browse', 'a remote browser must get the in-app browser')
    assert.equal(r.json.via, 'browse')
  } finally {
    await host.dispose()
  }
})

test('a remote peer is enough: no proxy header still gets the in-app browser', async () => {
  const host = await createHost({ services: { directoryPicker: browseService } })
  try {
    const r = await host.call('/dsh-remote/local-pick', { headers: {}, socket: { remoteAddress: '192.168.1.5' } })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.json.kind, 'browse', r.raw)
  } finally {
    await host.dispose()
  }
})

test('a remote browser with no browse backend fails fast instead of hanging on a host dialog', async () => {
  const saved = process.env.DSH_REMOTE_NO_NATIVE_DIALOG
  // Belt and braces: if this route ever regressed to spawning the OS dialog, the
  // suite must fail in milliseconds instead of waiting out PICK_TIMEOUT_MS.
  process.env.DSH_REMOTE_NO_NATIVE_DIALOG = '1'
  const host = await createHost()
  try {
    const r = await host.call('/dsh-remote/local-pick', { headers: { 'x-forwarded-for': '203.0.113.7' } })
    assert.equal(r.rejected, null)
    assert.equal(r.status, 409, `expected a fast, honest failure, got ${r.status}: ${r.raw}`)
    assert.equal(r.json.ok, false)
    assert.equal(r.json.code, 'remote-client-needs-path')
    assert.match(String(r.json.error), /在本机打开/, 'the reason must say why the dialog is unreachable')
  } finally {
    await host.dispose()
    if (saved === undefined) delete process.env.DSH_REMOTE_NO_NATIVE_DIALOG
    else process.env.DSH_REMOTE_NO_NATIVE_DIALOG = saved
  }
})

test('a local browser keeps the existing behaviour: no browse answer while the OS dialog is available', async () => {
  const saved = process.env.DSH_REMOTE_NO_NATIVE_DIALOG
  process.env.DSH_REMOTE_NO_NATIVE_DIALOG = '1'
  const host = await createHost({ services: { directoryPicker: browseService } })
  try {
    const r = await host.call('/dsh-remote/local-pick', { headers: {} })
    // With the dialog disabled the route still falls back to the browse backend;
    // what matters here is that a LOCAL request never hits the remote fast-fail.
    assert.notEqual(r.status, 409, `a local browser must not be told the dialog is unreachable: ${r.raw}`)
    assert.equal(r.json.kind, 'browse', r.raw)
  } finally {
    await host.dispose()
    if (saved === undefined) delete process.env.DSH_REMOTE_NO_NATIVE_DIALOG
    else process.env.DSH_REMOTE_NO_NATIVE_DIALOG = saved
  }
})

test('a remote browser never waits for the host\'s own NATIVE picker either (DSH Desktop koffi dialog)', async () => {
  // The native capability paints its panel on the HOST\'s display exactly like
  // our own OS dialog, so a remote browser must skip it too and fail fast
  // instead of hanging until PICK_TIMEOUT_MS (follow-up to #384).
  let pickCalls = 0
  const nativeService = {
    capability: () => ({
      kind: 'native',
      // Must never be reached: if it were, the request would hang on a dialog
      // nobody can see (the test would time out, not just fail).
      pick: async () => { pickCalls += 1; return '/host/choice' },
    }),
  }
  const host = await createHost({ services: { directoryPicker: nativeService } })
  try {
    const r = await host.call('/dsh-remote/local-pick', { headers: { 'x-forwarded-for': '203.0.113.7' } })
    assert.equal(r.rejected, null, `route rejected: ${r.rejected && r.rejected.message}`)
    assert.equal(r.status, 409, `expected the fast remote failure, got ${r.status}: ${r.raw}`)
    assert.equal(r.json.code, 'remote-client-needs-path', r.raw)
    assert.equal(pickCalls, 0, 'the native picker must not be spawned for a remote browser')
  } finally {
    await host.dispose()
  }
  // The escape hatch keeps the native picker for display-forwarding setups.
  const saved = process.env.DSH_REMOTE_ALLOW_REMOTE_DIALOG
  process.env.DSH_REMOTE_ALLOW_REMOTE_DIALOG = '1'
  const host2 = await createHost({ services: { directoryPicker: nativeService } })
  try {
    const r = await host2.call('/dsh-remote/local-pick', { headers: { 'x-forwarded-for': '203.0.113.7' } })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.json.path, '/host/choice', r.raw)
    assert.equal(pickCalls, 1, 'the escape hatch restores the native picker')
  } finally {
    await host2.dispose()
    if (saved === undefined) delete process.env.DSH_REMOTE_ALLOW_REMOTE_DIALOG
    else process.env.DSH_REMOTE_ALLOW_REMOTE_DIALOG = saved
  }
})