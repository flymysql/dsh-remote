// Issue #573 (5c)(5d): `/dsh-remote/home` must keep a home directory that
// contains spaces, and the Desktop (Connection Fetch) transport must forward
// the request headers to `/dsh-remote/local-pick` like it already does for
// `/dsh-remote/studio` — otherwise the #384 remote-browser check sees no
// proxy headers and every tunneled browser is treated as local.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceRoutes } from '../lib/routes-workspace.js'
import { connectionRoute } from '../lib/http-transport.js'
import { pickRequestIsRemote } from '../lib/local-pick.js'

/** Drive /home with a stub pool whose `echo ~` prints `stdout`. */
async function askHome(stdout) {
  let reply = null
  const routes = createWorkspaceRoutes({
    sendJson: (_res, status, json) => { reply = { status, json } },
    readBody: async () => '{}',
    parseJsonObject: (raw) => JSON.parse(raw || '{}'),
    config: { commandTimeoutMs: 5000 },
    pool: { exec: async () => ({ stdout, code: 0 }) },
    applyRequestedMachine: async () => true,
  })
  const route = routes.find((r) => r.path === '/dsh-remote/home')
  assert.ok(route, '/home must stay registered')
  await route.handler({ method: 'POST', url: '/dsh-remote/home', headers: {} }, {})
  return reply
}

test('/home keeps the spaces inside a home directory and only trims the line end', async () => {
  const posix = await askHome('/Users/John Doe\n')
  assert.equal(posix.json.ok, true)
  assert.equal(posix.json.home, '/Users/John Doe', 'removing whitespace corrupted the path')
  const windows = await askHome('C:\\Users\\John Doe\r\n')
  assert.equal(windows.json.home, 'C:\\Users\\John Doe')
  const noisy = await askHome('  /home/JohnDoe  \n')
  assert.equal(noisy.json.home, '/home/JohnDoe')
})

test('the Fetch transport forwards headers to /local-pick so the #384 check can see a proxy hop', async () => {
  for (const routePath of ['/dsh-remote/local-pick', '/dsh-remote/studio']) {
    let seen = null
    const adapted = connectionRoute({
      path: routePath,
      async handler(req, res) {
        seen = req.headers
        res.statusCode = 200
        res.end('{"ok":true}')
      },
    })
    const response = await adapted.fetch(new Request('dsh-app://app/api' + routePath, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' },
      body: '{}',
    }))
    assert.equal(response.status, 200)
    assert.ok(seen, routePath + ': the handler must receive the request headers')
    assert.equal(seen['x-forwarded-for'], '203.0.113.7')
    assert.equal(
      pickRequestIsRemote({ headers: seen, socket: { remoteAddress: '127.0.0.1' } }),
      true,
      routePath + ': a proxied browser must be recognised as remote',
    )
  }
})
