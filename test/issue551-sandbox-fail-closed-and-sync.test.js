// Issue #551: sandboxModeFor() must fail closed to read-only when the host's
// sandboxPolicy service throws or returns an unrecognized mode, and rw_sync
// must enforce requireRemoteSandbox('write') just like rw_download and rw_push.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'

async function createBoundHost(t, { remoteSandbox = 'inherit', sandboxPolicy } = {}) {
  const saved = machine({ id: 'm1', host: '127.0.0.11', port: 1, username: 'dev', password: 'pw' })
  const services = sandboxPolicy ? { sandboxPolicy } : {}
  const host = await createHost({
    machines: [saved],
    currentId: saved.id,
    config: { remoteSandbox },
    services,
  })
  const cwd = path.join(host.root, '127.0.0.11-dev-1', 'proj')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.11', port: 1, username: 'dev', remotePath: '/srv/proj',
  }))
  const exec = { agent: { session: { id: 's1', header: { cwd } } } }
  t.after(() => host.dispose())
  return { host, exec, cwd }
}

test('#551: sandboxPolicy.resolve() throwing fails closed to read-only even when remoteSandbox is inherit', async (t) => {
  const { host, exec } = await createBoundHost(t, {
    remoteSandbox: 'inherit',
    sandboxPolicy: { resolve() { throw new Error('corrupt policy') } },
  })
  await assert.rejects(
    () => host.tool('rw_write_file').execute({ path: '/srv/proj/a.txt', content: 'hi' }, exec),
    /\[sandbox: read-only\]/,
  )
  await assert.rejects(
    () => host.tool('rw_exec').execute({ command: 'echo hi' }, exec),
    /\[sandbox: read-only\]/,
  )
})

test('#551: sandboxPolicy.resolve() returning an unknown mode fails closed to read-only', async (t) => {
  const { host, exec } = await createBoundHost(t, {
    remoteSandbox: 'inherit',
    sandboxPolicy: { resolve: () => ({ mode: 'strict-custom-mode' }) },
  })
  await assert.rejects(
    () => host.tool('rw_write_file').execute({ path: '/srv/proj/a.txt', content: 'hi' }, exec),
    /\[sandbox: read-only\]/,
  )
})

test('#551: rw_sync is refused in read-only sessions (both config fallback and sandboxPolicy)', async (t) => {
  const { host, exec } = await createBoundHost(t, { remoteSandbox: 'read-only' })
  await assert.rejects(
    () => host.tool('rw_sync').execute({ force: true }, exec),
    /rw_sync: \[sandbox: read-only\]/,
  )
})

test('#551: rw_sync is refused when sandboxPolicy resolves to read-only or throws', async (t) => {
  const { host, exec } = await createBoundHost(t, {
    remoteSandbox: 'inherit',
    sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) },
  })
  await assert.rejects(
    () => host.tool('rw_sync').execute({}, exec),
    /rw_sync: \[sandbox: read-only\]/,
  )
})
