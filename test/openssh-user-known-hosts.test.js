// The openssh backend promises to check host keys WITH SSH ITSELF, against the
// user's own known_hosts (lib/openssh.js header, docs/reference.zh.md). It used
// to override UserKnownHostsFile with a plugin-owned file on every connection,
// so a key the user had already pinned was never consulted: first contact was
// silently accepted and pinned into a file nothing in the UI could clear.
//
// Production now opts out of the override with an explicit null. The distinction
// has to be explicit — a plain `??` fallback would hand ssh the native backend's
// JSON registry instead, which is issue #118.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ActivePool } from '../lib/pool.js'
import { SystemOpenSshPool, baseSshArgs } from '../lib/openssh.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const baseConfig = (over = {}) => ({
  host: 'example.internal',
  port: 22,
  username: 'root',
  password: '',
  privateKeyPath: '',
  passphrase: '',
  useAgent: false,
  keyboardInteractive: false,
  hostKeyMode: 'accept-new',
  connectTimeoutMs: 10000,
  commandTimeoutMs: 5000,
  maxOutputChars: 10000,
  backend: 'openssh',
  ...over,
})

const JSON_REGISTRY = () => '/registry/known_hosts.json'

test('an explicit null keeps ssh on the user\'s own known_hosts', () => {
  const pool = new SystemOpenSshPool(baseConfig(), {
    knownHostsFile: JSON_REGISTRY,
    opensshKnownHostsFile: null,
  })
  try {
    assert.equal(pool._argConfig().knownHostsFile, undefined, 'no override may reach the CLI')
    assert.equal(baseSshArgs(pool._argConfig()).join(' ').includes('UserKnownHostsFile'), false)
    // Host-key checking itself must still be configured.
    assert.match(baseSshArgs(pool._argConfig()).join(' '), /StrictHostKeyChecking=accept-new/)
  } finally {
    pool.close()
  }
})

test('an omitted option still falls back, so #118 cannot come back', () => {
  // Direct construction with only the JSON registry: the documented legacy path.
  const legacy = new SystemOpenSshPool(baseConfig(), { knownHostsFile: JSON_REGISTRY })
  try {
    assert.equal(legacy._argConfig().knownHostsFile, '/registry/known_hosts.json')
  } finally {
    legacy.close()
  }
})

test('ActivePool forwards the opt-out to the openssh delegate', () => {
  const pool = new ActivePool(baseConfig(), { knownHostsFile: JSON_REGISTRY, opensshKnownHostsFile: null })
  try {
    assert.equal(pool.delegate._argConfig().knownHostsFile, undefined)
  } finally {
    pool.close()
  }
})

test('the production wiring passes the opt-out, not a plugin-owned path', () => {
  const source = readFileSync(path.join(root, 'lib', 'main.js'), 'utf8')
  assert.match(source, /const opensshKnownHostsFile = null/,
    'lib/main.js must opt out of UserKnownHostsFile for the openssh backend')
  assert.equal(/opensshKnownHostsFile = \(\) =>/.test(source), false,
    'a function value would override the user\'s known_hosts again')
  const passes = source.match(/opensshKnownHostsFile \}/g) || []
  assert.ok(passes.length >= 3, 'every pool construction must carry the opt-out, found ' + passes.length)
})
