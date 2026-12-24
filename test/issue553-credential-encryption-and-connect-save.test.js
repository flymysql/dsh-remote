// Issue #553: credential-encryption transitions in upsertMachineRecord() and
// privateKeyPath / keychain preservation in rw_connect.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost, machine } from './harness/plugin-host.js'

test('#553: enabling encryptPassword on a plaintext machine without re-typing never leaves plaintext in machines.json under refuse fallback', async (t) => {
  const m = machine({ id: 'm-plain', host: '10.0.0.5', username: 'dev', password: 'secret-value', credentialBackend: 'plain' })
  const host = await createHost({ machines: [m], currentId: null, config: { credentialFallback: 'refuse' } })
  t.after(() => host.dispose())

  const res = await host.call('/dsh-remote/machines', {
    body: { action: 'update', id: m.id, host: m.host, port: 22, username: m.username, password: '', encryptPassword: true },
  })
  assert.equal(res.status, 200)
  const saved = host.readMachines().find((x) => x.id === m.id)
  assert.equal(saved.password, '', 'plaintext must never remain on disk when credentialBackend is keychain')
  assert.notEqual(saved.credentialBackend, 'plain')
})

test('#553: failed keychain-to-plain migration (encryptPassword: false or credentialBackend: plain) preserves prev credentialBackend instead of orphaning', async (t) => {
  const m = machine({ id: 'm-kc', host: '10.0.0.6', username: 'dev', password: '', credentialBackend: 'keychain', secretStored: true })
  const host = await createHost({ machines: [m], currentId: null })
  t.after(() => host.dispose())

  // Simulate UI unchecking "encryptPassword" (sends encryptPassword: false, no credentialBackend).
  // In a test host with no real OS keychain entry for m-kc, lookup returns null -> must keep 'keychain'.
  const r1 = await host.call('/dsh-remote/machines', {
    body: { action: 'update', id: m.id, host: m.host, port: 22, username: m.username, password: '', encryptPassword: false },
  })
  assert.equal(r1.status, 200)
  const s1 = host.readMachines().find((x) => x.id === m.id)
  assert.equal(s1.credentialBackend, 'keychain', 'failed migration must restore previous keychain backend')
  assert.equal(s1.secretStored, true)

  // Same when credentialBackend: 'plain' is passed explicitly.
  const r2 = await host.call('/dsh-remote/machines', {
    body: { action: 'update', id: m.id, host: m.host, port: 22, username: m.username, password: '', credentialBackend: 'plain' },
  })
  assert.equal(r2.status, 200)
  const s2 = host.readMachines().find((x) => x.id === m.id)
  assert.equal(s2.credentialBackend, 'keychain')
  assert.equal(s2.secretStored, true)
})

test('#553: rw_connect preserves existing privateKeyPath when omitted and does not downgrade a keychain machine to plaintext', async (t) => {
  const mKey = machine({ id: 'm-key', host: '127.0.0.19', port: 1, username: 'dev', privateKeyPath: '/home/dev/.ssh/id_ed25519' })
  const mKc = machine({ id: 'm-kc2', host: '127.0.0.20', port: 1, username: 'dev', password: '', credentialBackend: 'keychain', secretStored: true })
  const host = await createHost({
    machines: [mKey, mKc],
    currentId: null,
    config: { connectTimeoutMs: 200, commandTimeoutMs: 200, credentialFallback: 'refuse' },
  })
  t.after(() => host.dispose())

  // Calling rw_connect without privateKeyPath must NOT wipe the saved key path.
  await host.run('rw_connect', { host: '127.0.0.19', port: 1, username: 'dev' }).catch(() => {})
  const savedKey = host.readMachines().find((x) => x.id === 'm-key')
  assert.equal(savedKey.privateKeyPath, '/home/dev/.ssh/id_ed25519')

  // Calling rw_connect with a password on a keychain machine under refuse fallback must NOT dump plaintext into machines.json.
  await host.run('rw_connect', { host: '127.0.0.20', port: 1, username: 'dev', password: 'new-secret-password' }).catch(() => {})
  const savedKc = host.readMachines().find((x) => x.id === 'm-kc2')
  assert.equal(savedKc.password, '', 'plaintext must not be written to machines.json for a keychain machine')
  assert.notEqual(savedKc.credentialBackend, 'plain')
})
