import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guardRoute } from '../lib/http-transport.js'

function invoke(headers, socket) {
  let called = false
  let status = 200
  const wrapped = guardRoute({
    kind: 'exact',
    path: '/dsh-remote/read',
    handler(_req, res) { called = true; res.end('ok') },
  }, () => undefined)
  const req = { method: 'GET', url: '/dsh-remote/read', headers, socket }
  const res = {
    writeHead(code) { status = code },
    end() {},
  }
  return wrapped.handler(req, res).then(() => ({ status, called }))
}

test('fallback fence rejects same-site cross-port requests and permits same-origin / none', async () => {
  const sameSite = await invoke({ host: 'localhost:3000', 'sec-fetch-site': 'same-site' })
  assert.equal(sameSite.status, 403)
  assert.equal(sameSite.called, false)

  const sameOrigin = await invoke({ host: 'localhost:3000', 'sec-fetch-site': 'same-origin' })
  assert.equal(sameOrigin.status, 200)
  assert.equal(sameOrigin.called, true)

  const none = await invoke({ host: 'localhost:3000', 'sec-fetch-site': 'none' })
  assert.equal(none.status, 200)
  assert.equal(none.called, true)
})

test('fallback fence rejects Origin without Host and socket requests missing Host', async () => {
  const originNoHost = await invoke({ origin: 'http://localhost:8080' })
  assert.equal(originNoHost.status, 403)
  assert.equal(originNoHost.called, false)

  const socketNoHost = await invoke({ 'user-agent': 'curl/8' }, { remoteAddress: '127.0.0.1' })
  assert.equal(socketNoHost.status, 403)
  assert.equal(socketNoHost.called, false)
})
