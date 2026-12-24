// Issue #527: sshconfig managed-block `keyword=value` handling, IPv6
// ProxyJump parsing, relative non-glob Include fallback, and `%l` full hostname.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname as osHostname, tmpdir } from 'node:os'
import path from 'node:path'

import {
  expandSshTokens,
  loadSshConfigText,
  parseProxyJump,
  removeManagedHostBlock,
  upsertManagedHostBlock,
} from '../lib/sshconfig.js'

test('managed block upsert and remove do not swallow following Host= or Match= blocks', () => {
  const raw = [
    '# dsh-remote: managed',
    'Host box1',
    '  HostName=10.0.0.1',
    '  User=olduser',
    '  Port=2222',
    '  ForwardAgent yes',
    'Host=other',
    '  HostName 10.0.0.2',
    '  User bob',
    'Match=all',
    '  ServerAliveInterval 30',
    '',
  ].join('\n')

  const updated = upsertManagedHostBlock(raw, { alias: 'box1', hostName: '10.0.0.9', user: 'alice', port: 22 })
  assert.equal(updated.status, 'updated')
  assert.match(updated.text, /Host=other\n  HostName 10\.0\.0\.2\n  User bob/, 'unmanaged Host= block must stay intact')
  assert.match(updated.text, /Match=all\n  ServerAliveInterval 30/, 'unmanaged Match= block must stay intact')
  assert.equal(updated.text.includes('Port=2222'), false, 'old Port= directive inside managed block must be replaced')
  assert.match(updated.text, /ForwardAgent yes/, 'custom line inside managed block must be preserved')

  const removed = removeManagedHostBlock(updated.text, 'box1')
  assert.equal(removed.status, 'removed')
  assert.match(removed.text, /Host=other\n  HostName 10\.0\.0\.2\n  User bob/, 'removing managed block must not delete Host=other')
  assert.match(removed.text, /Match=all\n  ServerAliveInterval 30/)
})

test('upsertManagedHostBlock detects conflict with unmanaged Host=alias', () => {
  const raw = 'Host=prod\n  HostName 10.0.0.5\n'
  const res = upsertManagedHostBlock(raw, { alias: 'prod', hostName: '10.0.0.9', user: 'root', port: 22 })
  assert.equal(res.status, 'conflict')
  assert.equal(res.text, raw)
})

test('parseProxyJump parses bracketed IPv6 hops with optional user and port', () => {
  assert.deepEqual(
    parseProxyJump('alice@[2001:db8::1]:2222,[::1],bob@bastion.local:2200'),
    [
      { user: 'alice', host: '2001:db8::1', port: 2222 },
      { user: '', host: '::1', port: 0 },
      { user: 'bob', host: 'bastion.local', port: 2200 },
    ],
  )
})

test('non-glob relative Include falls back to callerDir when absent from ~/.ssh', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshcfg-527-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mainCfg = path.join(dir, 'config')
  const extraCfg = path.join(dir, 'extra-unique-527.conf')
  writeFileSync(extraCfg, 'Host from-extra\n  HostName 10.10.10.10\n', 'utf8')
  writeFileSync(mainCfg, 'Include extra-unique-527.conf\n', 'utf8')

  const loaded = loadSshConfigText(mainCfg)
  assert.match(loaded, /Host from-extra/)
  assert.match(loaded, /HostName 10\.10\.10\.10/)
})

test('expandSshTokens expands %l to full hostname and %L to short hostname', () => {
  const full = osHostname()
  const short = full.split('.')[0]
  assert.equal(expandSshTokens('%l|%L', {}), `${full}|${short}`)
})
