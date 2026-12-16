import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHost } from './harness/plugin-host.js'

function callChunked(host, method, url, chunks, { emitEvent } = {}) {
  const pathOnly = url.split('?')[0]
  const route = host.routes.get(pathOnly)
  assert.ok(route, `route ${pathOnly} must be registered`)
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:8080' }
  let resumed = false
  req.resume = () => { resumed = true }
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code, hdrs = {}) { this.statusCode = code; Object.assign(this.headers, hdrs) },
    end(s = '') { this.body += s },
  }
  const p = route.handler(req, res)
  queueMicrotask(() => {
    for (const c of chunks) req.emit('data', c)
    if (emitEvent === 'error') req.emit('error', new Error('socket reset'))
    else if (emitEvent === 'aborted') req.emit('aborted')
    else req.emit('end')
  })
  return p.then(() => ({
    status: res.statusCode,
    resumed,
    json: res.body ? JSON.parse(res.body) : null,
  }))
}

test('oversized POST /dsh-remote/current returns 413 instead of clearing the active machine', async () => {
  const host = await createHost()
  try {
    const added = await host.call('/dsh-remote/machines', {
      method: 'POST',
      body: { action: 'add', name: 'prod', host: '10.0.0.1', port: 22, username: 'alice' },
    })
    assert.equal(added.status, 200)
    const id = added.json.machine.id
    const set = await host.call('/dsh-remote/current', { method: 'POST', body: { id } })
    assert.equal(set.status, 200)

    const huge = Buffer.alloc(1024 * 1024 + 64, 0x61)
    const res = await callChunked(host, 'POST', '/dsh-remote/current', [huge])
    assert.equal(res.status, 413)
    assert.equal(res.resumed, true)
    assert.equal(res.json.ok, false)
    assert.match(res.json.error, /too large/i)

    const st = await host.call('/dsh-remote/status', { method: 'GET' })
    assert.equal(st.json.currentId, id, 'active machine must remain intact after 413')
  } finally {
    await host.dispose()
  }
})

test('oversized POST /dsh-remote/ls and /dsh-remote/term-secret return 413', async () => {
  const host = await createHost()
  try {
    const huge = Buffer.alloc(1024 * 1024 + 16, 0x78)
    const ls = await callChunked(host, 'POST', '/dsh-remote/ls', [huge])
    assert.equal(ls.status, 413)
    assert.match(ls.json.error, /too large/i)

    const secret = await callChunked(host, 'POST', '/dsh-remote/term-secret', [huge])
    assert.equal(secret.status, 413)
    assert.equal(secret.json.ok, false)
    assert.match(secret.json.error, /too large/i)
  } finally {
    await host.dispose()
  }
})

test('readBody preserves multi-byte UTF-8 characters split across Buffer chunks', async () => {
  const host = await createHost()
  try {
    const payload = Buffer.from(JSON.stringify({
      action: 'add',
      name: '中文开发主机🚀',
      host: '10.0.0.2',
      port: 22,
      username: 'bob',
    }), 'utf8')
    // Split into 1-byte chunks so every multi-byte UTF-8 sequence crosses chunk boundaries.
    const singleBytes = Array.from(payload, (b) => Buffer.from([b]))
    const res = await callChunked(host, 'POST', '/dsh-remote/machines', singleBytes)
    assert.equal(res.status, 200)
    assert.equal(res.json.machine.name, '中文开发主机🚀')
  } finally {
    await host.dispose()
  }
})

test('readBody rejects cleanly on req error or aborted instead of hanging', async () => {
  const host = await createHost()
  try {
    const errRes = await callChunked(host, 'POST', '/dsh-remote/current', [Buffer.from('{"id":')], { emitEvent: 'error' })
    assert.equal(errRes.status, 500)
    assert.match(errRes.json.error, /socket reset/)

    const abortedRes = await callChunked(host, 'POST', '/dsh-remote/current', [Buffer.from('{"id":')], { emitEvent: 'aborted' })
    assert.equal(abortedRes.status, 400)
    assert.match(abortedRes.json.error, /aborted/i)
  } finally {
    await host.dispose()
  }
})
