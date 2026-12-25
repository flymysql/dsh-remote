import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

async function fixture(t, machines = [], config = {}) {
  const previous = process.env.DSH_REMOTE_SSH_CONFIG
  // Do not consult the developer's SSH configuration, including at boot.
  process.env.DSH_REMOTE_SSH_CONFIG = path.join(process.cwd(), '.no-ssh-config-for-572')
  const host = await createHost({ machines, config })
  process.env.DSH_REMOTE_SSH_CONFIG = path.join(host.home, 'config')
  t.after(async () => {
    await host.dispose()
    if (previous === undefined) delete process.env.DSH_REMOTE_SSH_CONFIG
    else process.env.DSH_REMOTE_SSH_CONFIG = previous
  })
  return host
}

const save = async (host, body) => {
  const response = await host.call('/dsh-remote/machines', { body })
  assert.equal(response.status, 200, response.raw)
  return response.json
}

test('#572: native preference survives an alias reselect and becomes effective when a key is added', async t => {
  const host = await fixture(t)
  writeFileSync(process.env.DSH_REMOTE_SSH_CONFIG, 'Host devbox\n  HostName 127.0.0.1\n  User alice\n')
  const adopt = { action: 'from-ssh-config', alias: 'devbox' }
  const { machine: alias } = await save(host, adopt)
  assert.equal(alias.backend, 'openssh')
  const edit = { action: 'update', id: alias.id, host: alias.host, username: 'alice', useSshConfig: true }
  const choice = await save(host, { ...edit, backend: 'native', privateKeyPath: '' })
  assert.equal(choice.machine.backend, 'native')
  assert.equal(choice.machines[0].effectiveBackend, 'openssh')
  assert.equal((await save(host, adopt)).machine.backend, 'native')
  assert.match((await host.run('rw_machines')).text, /\[openssh\]/)
  const keyed = await save(host, { ...edit, privateKeyPath: '/fixture/id_test' })
  assert.equal(keyed.machines[0].effectiveBackend, 'native')
  assert.match((await host.run('rw_machines')).text, /\[native\]/)
})

test('#572: selecting a saved machine uses the edited registry, including external additions and removals', async t => {
  const server = await startFakeSsh({ users: { alice: { password: 'fixture' } } })
  t.after(() => server.close())
  const record = machine({ id: 'target', host: '127.0.0.1', port: 1, username: 'alice', backend: 'openssh' })
  const host = await fixture(t, [record, machine({ id: 'removed' })])
  const edited = { ...record, port: server.port, backend: 'native', password: 'fixture', hostKeyMode: 'off' }
  const added = machine({ id: 'added', privateKeyPath: '/fixture/new' })
  host.writeMachines([edited, added])
  const result = await host.run('rw_connect', { machineId: record.id })
  assert.deepEqual(host.readRegistry(), { list: [edited, added], currentId: 'target' })
  assert.match(result.text, /connected/i)
  await assert.rejects(host.run('rw_connect', { machineId: 'removed' }), /no saved machine/)
})

test('#572: a settings edit merges unrelated changes made on disk without dropping other machines', async t => {
  const a = machine({ id: 'a', host: 'a', username: 'alice', backend: 'native', privateKeyPath: '/fixture/old' })
  const b = machine({ id: 'b', host: 'b' })
  const host = await fixture(t, [a, b])
  const edited = { ...a, privateKeyPath: '/fixture/new', backend: 'openssh' }
  host.writeMachines([edited, { ...b, name: 'outside' }, machine({ id: 'c' })], 'b')
  await save(host, { ...a, action: 'update', name: 'inside' })
  const registry = host.readRegistry()
  assert.equal(registry.currentId, 'b')
  assert.equal(registry.list[0].name, 'inside')
  assert.equal(registry.list[0].privateKeyPath, '/fixture/new')
  assert.equal(registry.list[0].backend, 'openssh')
  assert.equal(registry.list[1].name, 'outside')
  assert.equal(registry.list[2].id, 'c')
})

test('#572: do not overwrite or quarantine a registry still being edited during a save', async t => {
  const host = await fixture(t, [machine({ id: 'a', host: 'a' })])
  const partial = '{"list": ['
  writeFileSync(host.registryFile, partial)
  const r = await host.call('/dsh-remote/machines', { body: { action: 'update', id: 'a', host: 'a', name: 'new name' } })
  assert.equal(r.json.ok, false)
  assert.equal(readFileSync(host.registryFile, 'utf8'), partial)
})

test('#572: key import expands alias tokens, honors the plugin default and keeps ProxyCommand on OpenSSH', async t => {
  const host = await fixture(t, [], { backend: 'openssh' })
  writeFileSync(process.env.DSH_REMOTE_SSH_CONFIG, 'Host devbox\n  HostName 127.0.0.1\n  IdentityFile ~/.ssh/%n\nHost tunnel\n  ProxyCommand fixture\n')
  const config = await host.call('/dsh-remote/ssh-config', { method: 'GET' })
  const key = config.json.entries.find(e => e.alias === 'devbox').privateKeyPath
  assert.ok(path.isAbsolute(key))
  assert.equal(path.basename(key), 'devbox')
  const adopted = await save(host, { action: 'from-ssh-config', alias: 'devbox' })
  assert.equal(adopted.machine.privateKeyPath, key)
  assert.equal(adopted.machine.backend, 'openssh')
  const tunnel = await save(host, { action: 'add', host: 'tunnel', useSshConfig: true, backend: 'native', privateKeyPath: key })
  assert.equal(tunnel.machine.backend, 'native')
  assert.equal(tunnel.machines.find(m => m.host === 'tunnel').effectiveBackend, 'openssh')
})

test('#572: simultaneous changes to the same field are reported instead of overwritten', async t => {
  const record = machine({ id: 'a', host: 'a', name: 'old' })
  const host = await fixture(t, [record])
  host.writeMachines([{ ...record, name: 'from disk' }])
  const response = await host.call('/dsh-remote/machines', { body: { ...record, action: 'update', name: 'in app' } })
  assert.equal(response.status, 409)
  assert.equal(host.readMachines()[0].name, 'from disk')
  assert.match((await host.run('rw_machines')).text, /from disk/)
})
