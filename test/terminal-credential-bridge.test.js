import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import child from '../lib/remote-shell-child.cjs'

const machine = { host: 'example.invalid', username: 'tester', port: 2222, alias: 'test', password: 'fixture-password' }

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-probe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function payload(dir, value) {
  writeFileSync(path.join(dir, 'term-secret.json'), JSON.stringify(value))
}

async function bridge(t, dir, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  const url = `http://127.0.0.1:${server.address().port}`
  payload(dir, { url, token: 'fixture-token' })
  return server
}

test('bridge probe sends the bearer and machine identity, and returns no secret', async (t) => {
  const dir = fixture(t)
  let received
  await bridge(t, dir, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    received = { method: req.method, path: req.url, token: req.headers.authorization, body: JSON.parse(body) }
    res.end(JSON.stringify({ ok: true, password: 'saved-fixture-secret' }))
  })
  assert.deepEqual(await child.probeBridge(machine, dir), { ok: true, reason: '' })
  assert.deepEqual(received, {
    method: 'POST', path: '/dsh-remote/term-secret', token: 'Bearer fixture-token',
    body: { host: machine.host, port: 2222, username: 'tester', alias: 'test' },
  })
})

test('bridge probe explains HTTP failures without waiting for the response body', async (t) => {
  const dir = fixture(t)
  for (const status of [401, 403, 404, 500]) {
    await bridge(t, dir, (_req, res) => { res.writeHead(status); res.flushHeaders() })
    assert.deepEqual(await child.probeBridge(machine, dir), { ok: false, reason: `bridge answered HTTP ${status}` })
  }
})

test('bridge probe rejects malformed answers and empty or missing passwords', async (t) => {
  const dir = fixture(t)
  for (const [body, reason] of [
    ['not json', 'bridge answered malformed JSON'],
    ['null', 'bridge returned no password'],
    ['{"ok":true,"password":""}', 'bridge returned no password'],
    ['{"ok":true}', 'bridge returned no password'],
    ['{"ok":false,"password":"secret"}', 'bridge returned no password'],
    ['x'.repeat(65537), 'bridge response too large'],
  ]) {
    await bridge(t, dir, (_req, res) => res.end(body))
    assert.deepEqual(await child.probeBridge(machine, dir), { ok: false, reason })
  }
})

test('unreadable or invalid bridge payloads fail safely', async (t) => {
  const dir = fixture(t)
  assert.equal((await child.probeBridge(machine, dir)).reason, 'credential payload unreadable')
  writeFileSync(path.join(dir, 'term-secret.json'), '{')
  assert.equal((await child.probeBridge(machine, dir)).reason, 'credential payload unreadable')
  for (const value of [null, {}, { url: 'http://127.0.0.1' }, { token: 'token' }]) {
    payload(dir, value)
    assert.equal((await child.probeBridge(machine, dir)).reason, 'credential payload incomplete')
  }
  payload(dir, { url: 'not a URL', token: 'token' })
  assert.equal((await child.probeBridge(machine, dir)).reason, 'credential payload has an invalid url')
  payload(dir, { url: 'http://127.0.0.1', token: 'invalid\nheader' })
  assert.equal((await child.probeBridge(machine, dir)).reason, 'credential payload has invalid request options')
  payload(dir, { url: 'https://127.0.0.1', token: 'token' })
  assert.equal((await child.probeBridge(machine, dir)).ok, false)
})

test('bridge probe handles refused connections and interrupted responses', async (t) => {
  const dir = fixture(t)
  const server = await bridge(t, dir, (_req, res) => {
    res.writeHead(200, { 'content-length': '1000' })
    res.write('{')
    setImmediate(() => res.destroy())
  })
  assert.deepEqual(await child.probeBridge(machine, dir), { ok: false, reason: 'bridge response interrupted' })
  await new Promise(resolve => server.close(resolve))
  const refused = await child.probeBridge(machine, dir)
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /^bridge unreachable:/)
})

test('the whole bridge probe times out even when the response keeps sending data', { timeout: 10000 }, async (t) => {
  const dir = fixture(t)
  await bridge(t, dir, (_req, res) => {
    res.writeHead(200)
    const interval = setInterval(() => res.write(' '), 50)
    res.on('close', () => clearInterval(interval))
  })
  assert.deepEqual(await child.probeBridge(machine, dir), { ok: false, reason: 'bridge timed out' })
})

test('main uses plain login when the bridge fails and keeps automatic cd when it succeeds', async (t) => {
  const dir = fixture(t)
  writeFileSync(path.join(dir, '.dsh-remote-meta.json'), JSON.stringify({
    host: machine.host, port: machine.port, username: machine.username, remotePath: '/srv/project',
  }))
  const registry = path.join(dir, 'machines.json')
  writeFileSync(registry, JSON.stringify({ list: [machine] }))
  let status = 401
  await bridge(t, dir, (_req, res) => {
    res.statusCode = status
    res.end(JSON.stringify({ ok: true, password: machine.password }))
  })
  for (status of [401, 200]) {
    const lines = []
    const calls = []
    const sentinel = {}
    const result = await child.main(['--machines', registry], {
      cwd: dir, stdin: { isTTY: true }, platform: 'linux',
      env: { DSH_TERM_DIR: dir, DSH_REMOTE_TERMINAL_DEBUG: '1' },
      write: line => lines.push(line),
      handover: (...args) => { calls.push(args); return sentinel },
    })
    assert.equal(result, sentinel)
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'ssh')
    assert.ok(calls[0][1].includes('tester@example.invalid'))
    if (status === 401) {
      assert.equal(calls[0].length, 2, 'no forced askpass environment on failure')
      assert.deepEqual(calls[0][1], ['-tt', '-p', '2222', 'tester@example.invalid'],
        'bridge failure must use plain login without a remote command')
      assert.ok(!calls[0][1].includes(child.remoteCommand('/srv/project')))
      assert.match(lines.join(''), /HTTP 401.*falling back to the interactive prompt/)
      assert.match(lines.join(''), /without changing directory/)
      assert.match(lines.join(''), /未自动切换目录/)
    } else {
      assert.deepEqual(calls[0][1], ['-tt', '-p', '2222', 'tester@example.invalid', child.remoteCommand('/srv/project')],
        'a usable bridge must retain automatic cd')
      assert.equal(calls[0][2].SSH_ASKPASS_REQUIRE, 'force')
      assert.equal(calls[0][2].SSH_ASKPASS, path.join(dir, 'term-askpass'))
      assert.match(lines.join(''), /using saved credentials/)
    }
    assert.ok(!lines.join('').includes(machine.password), 'diagnostics must not expose the password')
    assert.ok(!lines.join('').includes('fixture-token'), 'diagnostics must not expose the bearer')
  }
})
