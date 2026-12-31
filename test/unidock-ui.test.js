import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createCollabStore } from '../lib/engine/collab/session.js'
import { createCollabDispatcher } from '../lib/engine/collab/dispatch.js'
import { saveBundleBinding } from '../lib/engine/core/bundle-bindings.js'
import { startUiServer } from '../packages/cli/ui/server.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unidock-ui-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch {
      // Best-effort cleanup on Windows when a cancelled child handle lags.
    }
  })
  return dir
}

test('unidock ui serves loopback minimalist board with CSP, live sessions, bindings and CSRF-protected cancel', async (t) => {
  const dir = makeTempDir(t)
  const unidockHome = path.join(dir, '.unidock')
  const sessionsDir = path.join(unidockHome, 'sessions')
  const workDir = path.join(dir, 'repo')
  mkdirSync(workDir, { recursive: true })

  const team = createCollabStore({ rootDir: sessionsDir })
  const session = team.createSession({
    workspaceId: 'ws_ui_1',
    title: 'UI Live Board Team',
    creator: { agentId: 'codex-lead', host: 'codex', role: 'lead' },
  })
  const task = team.createTask(session.sessionId, { actorId: 'codex-lead', title: 'Review API contract' })

  let fakeCodex
  if (process.platform === 'win32') {
    const jsPath = path.join(dir, 'fake-codex.cjs')
    fakeCodex = path.join(dir, 'fake-codex.cmd')
    writeFileSync(jsPath, 'setInterval(() => {}, 500)\n')
    writeFileSync(fakeCodex, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`)
  } else {
    fakeCodex = path.join(dir, 'fake-codex')
    writeFileSync(fakeCodex, '#!/usr/bin/env node\nsetInterval(() => {}, 500)\n', { mode: 0o755 })
    chmodSync(fakeCodex, 0o755)
  }

  const dispatcher = createCollabDispatcher({
    collabStore: team,
    rootDir: sessionsDir,
    unidockHome,
    env: { ...process.env, UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
  })
  t.after(() => dispatcher.dispose())

  const started = await dispatcher.dispatch({
    sessionId: session.sessionId,
    host: 'codex',
    agentId: 'codex-rev',
    role: 'reviewer',
    taskId: task.taskId,
    cwd: workDir,
    background: true,
    prompt: 'Check contract',
  })

  saveBundleBinding('billing-api', {
    target: { transport: 'ssh', machineRef: 'gpu-box', sourceRoot: '/srv/repo/billing' },
    slots: {},
  }, { unidockHome })

  const ui = await startUiServer({
    unidockHome,
    port: 0,
    version: '0.2.0',
    env: { ...process.env, UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
  })
  t.after(() => ui.close())

  assert.match(ui.url, /^http:\/\/127\.0\.0\.1:\d+\/$/)

  // HTML page has strict CSP and zero external CDN references
  const htmlRes = await fetch(ui.url)
  assert.equal(htmlRes.status, 200)
  assert.match(htmlRes.headers.get('content-security-policy') || '', /default-src 'none'/)
  const html = await htmlRes.text()
  assert.match(html, /Unidock/)
  assert.match(html, /\/api\/state/)

  // Live JSON state reflects real collab session, running dispatch, and saved binding
  const stateRes = await fetch(ui.url + 'api/state')
  assert.equal(stateRes.status, 200)
  const state = await stateRes.json()
  assert.equal(state.sessions.length, 1)
  assert.equal(state.sessions[0].title, 'UI Live Board Team')
  assert.equal(state.sessions[0].runs[0].runId, started.run.runId)
  assert.equal(state.sessions[0].runs[0].status, 'running')
  assert.equal(state.bindings.length, 1)
  assert.equal(state.bindings[0].name, 'billing-api')

  // CSRF header guard on /api/cancel
  const forbidden = await fetch(ui.url + 'api/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: session.sessionId, runId: started.run.runId }),
  })
  assert.equal(forbidden.status, 403)

  const host = '127.0.0.1:' + ui.port
  const rawReq = (reqPath, headers, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: ui.port, path: reqPath,
      method: body ? 'POST' : 'GET', headers }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end(body)
  })
  const cancel = JSON.stringify({ sessionId: session.sessionId, runId: started.run.runId })
  for (const headers of [
    { Host: 'example.invalid:' + ui.port }, { Host: 'localhost' },
    { Host: host, Origin: 'http://localhost:' + ui.port },
    { Host: host, Origin: 'http://example.invalid' }, { Host: host, Origin: 'null' },
    { Host: host, 'Sec-Fetch-Site': 'cross-site' }, { Host: host, 'Sec-Fetch-Site': 'same-site' },
  ]) {
    assert.equal(await rawReq('/', headers), 403)
    assert.equal(await rawReq('/api/state', headers), 403)
    assert.equal(await rawReq('/api/cancel', { ...headers, 'X-Unidock-UI': '1', 'Content-Type': 'application/json' }, cancel), 403)
  }
  assert.equal(dispatcher.getRun(session.sessionId, started.run.runId).status, 'running')
  for (const name of ['localhost', '[::1]', '127.0.0.1']) {
    const alias = name + ':' + ui.port
    assert.equal(await rawReq('/api/state', { Host: alias, Origin: 'http://' + alias, 'Sec-Fetch-Site': 'same-origin' }), 200)
  }

  // Reading a shortened tail must still account for its original context.
  writeFileSync(started.run.logFile, 'ghp_' + 'abcdefgh12345678'.repeat(2) + ' '.repeat(2380))
  const redacted = await (await fetch(ui.url + 'api/state')).json()
  assert.equal(redacted.sessions[0].runs[0].logTailRedacted, true)
  assert.doesNotMatch(JSON.stringify(redacted), /abcdefgh12345678/)
  writeFileSync(started.run.logFile, 'normal output')
  const normal = await (await fetch(ui.url + 'api/state')).json()
  assert.equal(normal.sessions[0].runs[0].logTail, 'normal output')

  // Authorized cancel terminates the live worker cleanly
  const cancelled = await fetch(ui.url + 'api/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Unidock-UI': '1', Origin: 'http://' + host },
    body: JSON.stringify({ sessionId: session.sessionId, runId: started.run.runId }),
  })
  assert.equal(cancelled.status, 200)
  const cancelBody = await cancelled.json()
  assert.equal(cancelBody.ok, true)
  assert.equal(cancelBody.cancelled, true)
})
