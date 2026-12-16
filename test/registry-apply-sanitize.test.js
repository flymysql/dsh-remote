import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMachine, sanitizeMachine } from '../lib/registry.js'

test('applyMachine resets useAgent and keyboardInteractive when the next record omits them', () => {
  const config = {}
  applyMachine(config, {
    host: 'a.example',
    port: 22,
    username: 'alice',
    useAgent: true,
    keyboardInteractive: true,
  })
  assert.equal(config.useAgent, true)
  assert.equal(config.keyboardInteractive, true)

  applyMachine(config, { host: 'b.example', port: 22, username: 'bob' })
  assert.equal(config.useAgent, false)
  assert.equal(config.keyboardInteractive, false)
})

test('sanitizeMachine strips proxy passphrase and nested multi-hop proxy secrets', () => {
  const clean = sanitizeMachine({
    id: 'm1',
    host: 'target',
    password: 'p0',
    passphrase: 'k0',
    proxy: {
      host: 'hop1',
      password: 'p1',
      passphrase: 'k1',
      proxy: {
        host: 'hop2',
        password: 'p2',
        passphrase: 'k2',
      },
    },
  })
  assert.equal(clean.password, undefined)
  assert.equal(clean.passphrase, undefined)
  assert.equal(clean.proxy.password, '')
  assert.equal(clean.proxy.passwordSet, true)
  assert.equal(clean.proxy.passphrase, '')
  assert.equal(clean.proxy.passphraseSet, true)
  assert.equal(clean.proxy.proxy.password, '')
  assert.equal(clean.proxy.proxy.passwordSet, true)
  assert.equal(clean.proxy.proxy.passphrase, '')
  assert.equal(clean.proxy.proxy.passphraseSet, true)
})
