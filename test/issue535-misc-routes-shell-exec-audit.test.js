// Issue #535: Regression tests for IPv6 askpass, pre-aborted execWithOptionalPromotion,
// readAuditTail newline boundary, and HTTP route validation (fs rename, term-secret, forwards define).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { askpassHelperSource } from '../lib/remote-shell.js'
import { execWithOptionalPromotion } from '../lib/exec-job.js'
import { readAuditTail } from '../lib/audit.js'
import { createFsRoutes } from '../lib/routes-fs.js'
import { createMiscRoutes } from '../lib/routes-misc.js'
import { createForwardRoutes } from '../lib/routes-forwards.js'

test('askpassHelperSource passes URL directly to http.request so IPv6 [::1] works', () => {
  const src = askpassHelperSource()
  assert.match(src, /http\.request\(url,\s*\{/)
  assert.doesNotMatch(src, /host:\s*url\.hostname/)
})

test('execWithOptionalPromotion does not dispatch pool.exec when signal is already aborted', async () => {
  let execCalls = 0
  let startCalls = 0
  const ac = new AbortController()
  ac.abort('already cancelled')
  const res = await execWithOptionalPromotion({
    registry: { start() { startCalls += 1; throw new Error('must not start') } },
    pool: { exec() { execCalls += 1; throw new Error('must not exec') } },
    command: 'echo hi',
    label: 'echo hi',
    owner: 'sess-1',
    timeoutMs: 5000,
    signal: ac.signal,
    formatResult: (r) => String(r.signal || ''),
  })
  const noRegistry = await execWithOptionalPromotion({
    pool: { exec() { execCalls++ } }, signal: ac.signal, formatResult: r => r.signal,
  })
  assert.equal(noRegistry.result.signal, 'ABORTED')
  assert.equal(startCalls, 0)
  assert.equal(execCalls, 0)
  assert.equal(res.promoted, false)
  assert.equal(res.result.signal, 'ABORTED')
})

test('readAuditTail does not drop a complete line when chunk boundary lands on \\n or \\r\\n', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-audit-535-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const lf = path.join(dir, 'lf.log')
  writeFileSync(lf, 'line0\nline1\n', 'utf8')
  assert.deepEqual(readAuditTail(lf, 1, { chunkBytes: 7 }), ['line1'])

  const crlf = path.join(dir, 'crlf.log')
  writeFileSync(crlf, 'line0\r\nline1\r\n', 'utf8')
  assert.deepEqual(readAuditTail(crlf, 1, { chunkBytes: 9 }), ['line1'])
  assert.deepEqual(readAuditTail(crlf, 1, { chunkBytes: 8 }), ['line1'])
})

test('POST /dsh-remote/fs rename returns 400 when path or dest is missing', async () => {
  let renameCalled = false
  const routes = createFsRoutes({
    sendJson: (_res, status, json) => ({ status, json }),
    readBody: async (req) => req.rawBody,
    parseJsonObject: (s) => JSON.parse(s || '{}'),
    resolveRequestBinding: async () => ({
      bound: true,
      local: false,
      ws: '/srv',
      pool: { sftp: async () => ({ rename: async () => { renameCalled = true } }) },
    }),
    audit: () => {},
  })
  const fsRoute = routes.find((r) => r.path === '/dsh-remote/fs')
  const r1 = await fsRoute.handler({ method: 'POST', rawBody: JSON.stringify({ op: 'rename', path: '/srv/a.txt' }) }, {})
  const r2 = await fsRoute.handler({ method: 'POST', rawBody: JSON.stringify({ op: 'rename', dest: '/srv/b.txt' }) }, {})
  assert.equal(r1.status, 400)
  assert.equal(r2.status, 400)
  assert.equal(renameCalled, false)
})

test('POST /dsh-remote/term-secret rejects null body with 400 and catches machinePassword rejections', async () => {
  const routes = createMiscRoutes({
    ctx: { get: () => null },
    sendJson: (_res, status, json) => ({ status, json }),
    readBody: async (req) => req.rawBody,
    machines: [{ id: 'm1', host: 'h1', port: 22, username: 'u1', useSshConfig: false }],
    termSecretFile: () => '/nonexistent/term-secret.json',
    writeTermSecretPayload: () => {},
    termSecretOk: () => true,
    machinePassword: async () => { throw new Error('keychain locked') },
    getHostApi: () => null,
    status: () => ({}),
    audit: () => {},
  })
  const route = routes.find((r) => r.path === '/dsh-remote/term-secret')
  const headers = { authorization: 'Bearer test-token' }
  const nullBody = await route.handler({ method: 'POST', headers, rawBody: 'null' }, {})
  assert.equal(nullBody.status, 400)

  const errRes = await route.handler({ method: 'POST', headers, rawBody: JSON.stringify({ host: 'h1', port: 22, username: 'u1' }) }, {})
  assert.equal(errRes.status, 500)
  assert.match(errRes.json.error, /keychain locked/)
})

test('POST /dsh-remote/forwards define rejects targetPort 0 and non-numeric targetPort with 400', async () => {
  let defined = false
  const routes = createForwardRoutes({
    sendJson: (_res, status, json) => ({ status, json }),
    readBody: async (req) => req.rawBody,
    forwards: { list: () => [], define: () => { defined = true; return {} } },
    store: { list: [{ id: 'm1' }], currentId: 'm1' },
    activeMachineId: () => 'm1',
    audit: () => {},
  })
  const route = routes[0]
  const r0 = await route.handler({ method: 'POST', rawBody: JSON.stringify({ action: 'define', listenPort: 8080, targetPort: 0 }) }, {})
  const rBad = await route.handler({ method: 'POST', rawBody: JSON.stringify({ action: 'define', listenPort: 8080, targetPort: 'abc' }) }, {})
  assert.equal(r0.status, 400)
  assert.equal(rBad.status, 400)
  assert.equal(defined, false)
})
