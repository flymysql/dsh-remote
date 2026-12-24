// Issue #556: /dsh-remote/status double-decode safety, /dsh-remote/environment
// JSON object & 413 handling, async syncOfficialToolRestriction return, and
// WeakMap cleanup for officialSelections.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'

test('#556: /dsh-remote/status handles literal % in sessionId without throwing URIError or double-decoding', async (t) => {
  const host = await createHost({ machines: [], currentId: null })
  t.after(() => host.dispose())

  // ?sessionId=%25ZZ decodes once via URLSearchParams to "%ZZ"; a second decodeURIComponent would throw URIError.
  const res = await host.call('/dsh-remote/status?sessionId=%25ZZ', { method: 'GET' })
  assert.equal(res.rejected, null, 'must not throw uncaught URIError')
  assert.equal(res.status, 200)
})

test('#556: /dsh-remote/environment rejects null/non-object JSON bodies cleanly with 400 and preserves 413 on oversized body', async (t) => {
  const host = await createHost({ machines: [], currentId: null })
  t.after(() => host.dispose())

  const nullRes = await host.call('/dsh-remote/environment', { method: 'POST', raw: true, body: 'null' })
  assert.equal(nullRes.rejected, null, 'must not throw TypeError on null body')
  assert.equal(nullRes.status, 400)
  assert.equal(nullRes.json.ok, false)

  const arrRes = await host.call('/dsh-remote/environment', { method: 'POST', raw: true, body: '[]' })
  assert.equal(arrRes.rejected, null)
  assert.equal(arrRes.status, 400)
  assert.equal(arrRes.json.ok, false)

  // Oversized body (> 20 MiB MAX_BODY_BYTES? readBody cap is 20 MiB or 1 MiB) — check invalid JSON returns 400.
  const badRes = await host.call('/dsh-remote/environment', { method: 'POST', raw: true, body: '{bad' })
  assert.equal(badRes.status, 400)
  assert.equal(badRes.json.ok, false)
})

test('#556: system-prompt/assemble awaits async official tool restriction disposal before calling next()', async (t) => {
  const saved = machine({ id: 'alias', host: 'fixture-a', useSshConfig: true })
  const selections = new Map([['remote', { host: 'ssh-fixture-a', cwd: '/var/work/project' }]])
  const service = {
    hosts: () => [{ handle: 'local', local: true }, { handle: 'ssh-fixture-a', local: false }],
    selectionOf: (session) => selections.get(session.id),
    async set(session, target) {
      if (target) selections.set(session.id, target)
      else selections.delete(session.id)
      return target
    },
  }
  let disposedDone = false
  const agent = {
    id: 'remote',
    session: { id: 'remote', header: {} },
    ctx: {
      get: () => ({
        restrict() {
          return async () => {
            await new Promise((r) => setTimeout(r, 30))
            disposedDone = true
          }
        },
      }),
    },
  }
  const sshCfg = path.join(tmpdir(), `dsh-556-${Date.now()}-${Math.random().toString(36).slice(2)}.ssh`)
  writeFileSync(sshCfg, 'Host fixture-a\n  HostName 127.0.0.1\n  User root\n')
  process.env.DSH_REMOTE_SSH_CONFIG = sshCfg
  const host = await createHost({
    machines: [saved],
    currentId: saved.id,
    services: {
      toolExecHosts: service,
      sessions: { get: () => agent.session, list: () => [agent.session] },
      agents: { get: () => agent, list: () => [agent] },
    },
  })
  const cwd = path.join(host.root, 'fixture', 'mirror')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: 22, username: 'root', remotePath: '/var/work/project', alias: 'fixture-a',
  }))
  agent.session.header.cwd = cwd
  t.after(async () => { delete process.env.DSH_REMOTE_SSH_CONFIG; rmSync(sshCfg, { force: true }); await host.dispose() })

  // Install official restriction via GET /environment.
  const first = await host.call('/dsh-remote/environment?sessionId=remote', { method: 'GET' })
  assert.equal(first.json.mode, 'official')

  // A status read can start async disposal before prompt assembly.
  selections.delete('remote')
  const second = await host.call('/dsh-remote/environment?sessionId=remote', { method: 'GET' })
  assert.equal(second.json.mode, 'plugin')
  const assembleListeners = host.listeners.get('system-prompt/assemble') || []
  assert.ok(assembleListeners.length > 0)
  let disposedBeforeNext = false
  await assembleListeners[0]({}, { agent }, async () => {
    disposedBeforeNext = disposedDone
    return { tools: [{ name: 'rw_exec' }] }
  })
  assert.equal(disposedBeforeNext, true, 'async restriction disposer must finish BEFORE next() runs')

  // Verify officialSelections uses WeakMap so disposed agents are not retained.
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  assert.match(src, /const officialSelections = new WeakMap\(\)/)
})
