import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSshConfig, importableEntries, findSshAliasForTarget } from '../lib/sshconfig.js'

const SAMPLE = `
# comment
Host build
  HostName 9.134.186.191
  User mmdev
  Port 36000
  IdentityFile ~/.ssh/build_key
  ProxyJump jump.example.com

Host prod-*
  HostName 10.0.0.1

Host deploy
  HostName 10.0.0.2
  User ops
`

test('parseSshConfig extracts blocks', () => {
  const entries = parseSshConfig(SAMPLE)
  assert.equal(entries.length, 3)
  const build = entries[0]
  assert.equal(build.host, 'build')
  assert.equal(build.hostName, '9.134.186.191')
  assert.equal(build.user, 'mmdev')
  assert.equal(build.port, 36000)
  assert.equal(build.identityFile, '~/.ssh/build_key')
  assert.equal(build.proxyJump, 'jump.example.com')
})

test('importableEntries skips wildcards and empty blocks', () => {
  const entries = importableEntries(SAMPLE)
  const names = entries.map((e) => e.host)
  assert.ok(names.includes('build'))
  assert.ok(names.includes('deploy'))
  assert.ok(!names.includes('prod-*'))
})

test('empty / missing text yields no entries', () => {
  assert.deepEqual(parseSshConfig(''), [])
  assert.deepEqual(importableEntries('# only a comment\n'), [])
})

// Continues the ssh-config alias line (#38 import, #211 alias backend): the
// importer feeds the same parser shapes real ssh accepts (verified with
// `ssh -G`), so a Match section must not bleed into the Host block above and
// the `keyword=value` form must not be dropped.

test('parseSshConfig: a Match section never leaks into the Host block above', () => {
  const text = [
    'Host a',
    '  User alice',
    '',
    'Match host b',
    '  HostName 5.6.7.8',
    '  Port 2222',
  ].join('\n')
  const entries = parseSshConfig(text)
  const a = entries.find((e) => e.host === 'a')
  assert.equal(a.hostName, '', 'HostName under Match must not leak into Host a')
  assert.equal(a.port, 22, 'Port under Match must not leak either')
  assert.ok(!entries.some((e) => e.host === 'b'), 'a Match section is not an importable Host line')
})

test('parseSshConfig: the keyword=value form is parsed like the spaced form', () => {
  const text = [
    'Host c',
    '  HostName=1.2.3.4',
    '  Port=2300',
    '  User = ops',
  ].join('\n')
  const c = parseSshConfig(text)[0]
  assert.equal(c.hostName, '1.2.3.4')
  assert.equal(c.port, 2300)
  assert.equal(c.user, 'ops')
})

test('findSshAliasForTarget: matches unique concrete alias by hostName, port and user', () => {
  const text = `
Host build
  HostName 9.134.186.191
  User mmdev
  Port 36000

Host prod-any
  HostName 10.0.0.5

Host prod-root
  HostName 10.0.0.5
  User root

Host dup-a
  HostName 10.0.0.8
  User ubuntu

Host dup-b
  HostName 10.0.0.8
  User ubuntu

Host 10.0.0.9
  User ubuntu

Host *
  ServerAliveInterval 60
`
  assert.equal(findSshAliasForTarget({ host: '9.134.186.191', port: 36000, username: 'mmdev' }, { text }), 'build')
  assert.equal(findSshAliasForTarget({ host: '9.134.186.191', port: 22, username: 'mmdev' }, { text }), '')
  // Exact user match wins over user-less Host block on the same host+port
  assert.equal(findSshAliasForTarget({ host: '10.0.0.5', port: 22, username: 'root' }, { text }), 'prod-root')
  // Falls back to user-less Host block when username has no exact match
  assert.equal(findSshAliasForTarget({ host: '10.0.0.5', port: 22, username: 'ubuntu' }, { text }), 'prod-any')
  // Ambiguous duplicate aliases return ''
  assert.equal(findSshAliasForTarget({ host: '10.0.0.8', port: 22, username: 'ubuntu' }, { text }), '')
  // Literal self-host Host block is not treated as an alias
  assert.equal(findSshAliasForTarget({ host: '10.0.0.9', port: 22, username: 'ubuntu' }, { text }), '')
})
