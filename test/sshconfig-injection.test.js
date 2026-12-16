import { test } from 'node:test'
import assert from 'node:assert/strict'
import { upsertManagedHostBlock } from '../lib/sshconfig.js'

test('upsertManagedHostBlock refuses newlines and control characters in every field', () => {
  const base = 'Host existing\n  HostName 10.0.0.1\n'
  const cases = [
    { alias: 'dev', hostName: '10.0.0.2\nProxyCommand id', user: 'alice' },
    { alias: 'dev', hostName: '10.0.0.2', user: 'alice\nLocalCommand id' },
    { alias: 'dev', hostName: '10.0.0.2', user: 'alice', identityFile: '/tmp/k\r\nProxyCommand id' },
    { alias: 'dev', hostName: '10.0.0.2\0evil', user: 'alice' },
  ]
  for (const fields of cases) {
    const res = upsertManagedHostBlock(base, fields)
    assert.equal(res.status, 'invalid')
    assert.equal(res.text, base)
  }

  // Legitimate values (including spaces in IdentityFile) continue to work.
  const ok = upsertManagedHostBlock(base, {
    alias: 'dev',
    hostName: '10.0.0.2',
    user: 'alice',
    identityFile: '/Users/my user/.ssh/id_ed25519',
  })
  assert.equal(ok.status, 'appended')
  assert.match(ok.text, /IdentityFile "\/Users\/my user\/\.ssh\/id_ed25519"/)
})
