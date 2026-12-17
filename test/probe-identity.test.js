// Saved machines and discovered aliases have different identity semantics.
// Connectivity checks are explicit, single-shot row actions — never an automatic retry sweep.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveMachineSshConfig, resolveLiteralSshConfig } from '../lib/sshconfig.js'

const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function section(start, end) {
  const a = src.indexOf(start)
  assert.ok(a >= 0, `missing marker: ${start}`)
  const b = src.indexOf(end, a)
  assert.ok(b > a, `missing marker: ${end}`)
  return src.slice(a, b)
}
const helperFactory = new Function(
  section('    const identityKeyOf', '    function RemoteWorkspacePage() {')
  + '\nreturn { identityKeyOf, hostIdentityKey, discoveredConfigKey, dedupeHostEntries, savedSshIdentitySets, dedupeDiscoveredForSaved, shouldProbeMachine }',
)
const H = helperFactory()
const alias = (name, hostName = 'host-a', identityFile = '', proxyJump = '') => ({
  alias: name, hostName, user: 'root', port: 2222, identityFile, proxyJump, proxyCommand: '',
})

test('discovered aliases dedupe only on effective config and prefer the canonical name', () => {
  const short = alias('short')
  const canonical = alias('host-a')
  const otherKey = alias('other-key', 'host-a', '/different/key')
  const otherProxy = alias('other-proxy', 'host-a', '', 'jump.example')
  const rows = H.dedupeHostEntries([short, canonical, otherKey, otherProxy])
  assert.equal(rows.length, 3, 'only the fully identical aliases collapse')
  assert.deepEqual(rows.map((h) => h.alias).sort(), ['host-a', 'other-key', 'other-proxy'])
  assert.equal(rows.filter((h) => h.alias === 'host-a').length, 1, 'canonical HostName alias wins')
  assert.equal(H.dedupeHostEntries([alias('git', 'github.com')]).length, 0, 'git-only discovered hosts are hidden')
  assert.equal(H.shouldProbeMachine({ host: 'github.com' }), false, 'saved GitHub remains unprobed')
  assert.equal(H.shouldProbeMachine({ host: 'alias', sshConfigResolved: { host: 'github.com' } }), false, 'resolved GitHub is unprobed too')
  assert.equal(H.shouldProbeMachine({ host: 'example.com' }), true, 'ordinary saved hosts are probed')
})

test('saved suppression uses resolved identity or exact alias, never raw endpoint fallback', () => {
  assert.equal(H.dedupeDiscoveredForSaved([alias('box'), alias('host-a')], [{ id: 'saved', host: 'box', useSshConfig: true }]).length, 0,
    'unresolved saved alias suppresses its whole config group, including the canonical sibling')
  assert.equal(H.dedupeDiscoveredForSaved([alias('other', '10.0.0.7')], [{ id: 'literal', host: '10.0.0.7' }]).length, 1,
    'a literal saved host with no resolved metadata must not be guessed into the same identity')
  const savedResolved = [{ id: 'resolved', host: 'box', useSshConfig: true,
    sshConfigResolved: { matched: true, host: '10.0.0.7', port: 2222, username: 'root' } }]
  assert.equal(H.dedupeDiscoveredForSaved([alias('dg', '10.0.0.7'), alias('host-b', '10.0.0.7')], savedResolved).length, 0,
    'a resolved saved identity takes ownership of matching discovered aliases')
  const otherKeyConfig = [
    'Host box dg',
    '  HostName 10.0.0.7',
    '  User root',
    '  Port 2222',
    '  IdentityFile /saved/key',
    '  ProxyCommand ssh gateway',
    'Host other',
    '  HostName 10.0.0.7',
    '  User root',
    '  Port 2222',
    '  IdentityFile /other/key',
  ].join('\n')
  const savedOtherKey = [resolveMachineSshConfig({ host: 'box', useSshConfig: true }, { text: otherKeyConfig })]
  assert.equal(savedOtherKey[0].identityFile, '/saved/key', 'the real resolver preserves raw IdentityFile')
  assert.equal(savedOtherKey[0].proxyCommand, 'ssh gateway', 'the real resolver preserves ProxyCommand')
  assert.equal(H.dedupeDiscoveredForSaved([alias('dg', '10.0.0.7', '/other/key')], savedOtherKey).length, 1,
    'same endpoint with a different IdentityFile is not hidden by saved suppression')
  const literalResolved = resolveLiteralSshConfig({ host: 'box' }, { text: otherKeyConfig })
  assert.equal(literalResolved.identityFile, '/saved/key', 'literal resolver gets the same raw fields')
  assert.equal(H.dedupeDiscoveredForSaved([alias('dg', '10.0.0.7', '/other/key')], [literalResolved]).length, 1,
    'literal resolved config also respects key-specific identity')
})

test('client has only explicit single-shot probe paths and no automatic retry worker', () => {
  const hits = [...src.matchAll(/\/dsh-remote\/test-connect/g)]
  assert.equal(hits.length, 2, 'only the edit-form button and the explicit row click may request a probe')
  assert.doesNotMatch(src, /isProbeTimeout/)
  assert.doesNotMatch(src, /probeSignature/)
  assert.doesNotMatch(src, /async function worker\(\)/)
  const runProbe = section('      const runProbe = (key) => {', '      const refreshHosts =')
  assert.match(runProbe, /if \(!target \|\| probeInFlight\.current\.has\(key\)\) return/, 'duplicate clicks while pending must not start another probe')
  assert.match(runProbe, /api\('POST', '\/dsh-remote\/test-connect', target\.body, controller\.signal\)/)
  assert.doesNotMatch(runProbe, /attempt|retry|isProbeTimeout/, 'one click must be one request, with no client timeout retry')
})
