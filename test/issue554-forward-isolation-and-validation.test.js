// Issue #554: rw_forward & rw_disconnect session/machine isolation,
// cross-machine forward collision protection, and strict port validation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'

test('#554: rw_forward and rw_disconnect refuse local sessions', async (t) => {
  const mA = machine({ id: 'mA', host: '10.0.0.1', username: 'alice', password: 'pw' })
  const host = await createHost({ machines: [mA], currentId: mA.id })
  t.after(() => host.dispose())
  await host.call('/dsh-remote/current', { body: { id: mA.id } })

  const localExec = { agent: { session: { id: 'local-1', header: { cwd: '/tmp' } } } }
  await assert.rejects(
    () => host.tool('rw_forward').execute({ listenPort: 8080, targetPort: 8080 }, localExec),
    /this session is LOCAL/,
  )
  await assert.rejects(
    () => host.tool('rw_disconnect').execute({}, localExec),
    /this session is LOCAL/,
  )
})

test('#554: rw_forward refuses cross-machine calls from a session bound to another machine', async (t) => {
  const mA = machine({ id: 'mA', host: '10.0.0.1', username: 'alice', password: 'pw' })
  const mB = machine({ id: 'mB', host: '10.0.0.2', username: 'bob', password: 'pw' })
  const host = await createHost({ machines: [mA, mB], currentId: mB.id })
  t.after(() => host.dispose())
  await host.call('/dsh-remote/current', { body: { id: mB.id } })

  const mirrorA = path.join(host.root, '10.0.0.1-alice-22', 'proj')
  mkdirSync(mirrorA, { recursive: true })
  writeFileSync(path.join(mirrorA, '.dsh-remote-meta.json'), JSON.stringify({
    host: '10.0.0.1', port: 22, username: 'alice', remotePath: '/srv/proj',
  }))

  const execA = { agent: { session: { id: 'sA', header: { cwd: mirrorA } } } }
  await assert.rejects(
    () => host.tool('rw_forward').execute({ listenPort: 8080, targetPort: 8080 }, execA),
    /not the currently active machine/,
  )
})

test('#554: rw_forward rejects non-integer or out-of-range listenPort/targetPort and scopes remove by machineId', async (t) => {
  const mA = machine({ id: 'mA', host: '10.0.0.1', username: 'alice', password: 'pw' })
  const mB = machine({ id: 'mB', host: '10.0.0.2', username: 'bob', password: 'pw' })
  const host = await createHost({ machines: [mA, mB], currentId: mA.id })
  t.after(() => host.dispose())

  // Define a forward on mA via HTTP route.
  await host.call('/dsh-remote/current', { body: { id: mA.id } })
  const defined = await host.call('/dsh-remote/forwards', {
    body: { action: 'define', direction: 'local', listenPort: 9100, targetHost: '127.0.0.1', targetPort: 9100 },
  })
  assert.equal(defined.status, 200)

  // Switch active machine to mB.
  await host.call('/dsh-remote/current', { body: { id: mB.id } })

  // Invalid ports must be refused before defining anything.
  await assert.rejects(() => host.tool('rw_forward').execute({ listenPort: 8080.5 }, {}), /integer/)
  await assert.rejects(() => host.tool('rw_forward').execute({ listenPort: 70000 }, {}), /valid integer listenPort/)
  await assert.rejects(() => host.tool('rw_forward').execute({ listenPort: 8080, targetPort: -1 }, {}), /targetPort must be an integer/)
  await assert.rejects(() => host.tool('rw_forward').execute({ listenPort: 8080, targetPort: 70000 }, {}), /targetPort must be an integer/)
  await assert.rejects(() => host.tool('rw_forward').execute({ listenPort: 8080, targetPort: 8080.5 }, {}), /integer/)

  // Calling remove on mB for port 9100 must NOT delete mA's forward definition.
  const rmRes = await host.tool('rw_forward').execute({ listenPort: 9100, remove: true }, {})
  assert.match(rmRes.text, /no forward on port 9100/)
  const list = await host.call('/dsh-remote/forwards', { method: 'GET' })
  assert.equal(list.json.forwards.length, 1, 'mA forward must remain untouched')
  assert.equal(list.json.forwards[0].machineId, mA.id)
})

test('#554: a stale mirror with no registry match cannot remove the current machine’s forward', async t => {
  const active = machine({ id: 'current', host: '127.0.0.2', username: 'dev', password: 'pw' })
  const host = await createHost({ machines: [active], currentId: active.id })
  t.after(() => host.dispose())
  const cwd = path.join(host.root, 'old', 'mirror')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: 22, username: 'dev', remotePath: '/old',
  }))
  const exec = { agent: { session: { id: 'removed', header: { cwd } } } }
  await assert.rejects(host.tool('rw_forward').execute({ listenPort: 9100, remove: true }, exec), /not the currently active machine/)
})
