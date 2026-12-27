// Compatibility guardrails pinned before the v2.2 engine extraction.
// Any unintended drift in public exports, root runtime/bundled dependency
// closures, historical Studio scope fingerprints, mirror resolution, or
// StudioFlows persistence must fail loudly here before reaching users.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveMirror } from '../lib/binding.js'
import { fingerprint } from '../lib/studio-worker.js'
import { StudioFlows } from '../lib/studio-flows.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('root package preserves public exports and frozen runtime/bundled dependency baseline', () => {
  assert.deepEqual(Object.keys(pkg.exports).sort(), [
    '.',
    './client',
    './cordis.patch.yml',
    './deck-bridge',
    './package.json',
  ])
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    '@deepseek-ai/schemastery',
    'iconv-lite',
    'ssh2',
    'yaml',
  ])
  assert.deepEqual([...pkg.bundleDependencies].sort(), [
    'asn1',
    'bcrypt-pbkdf',
    'ssh2',
    'tweetnacl',
  ])
  assert.deepEqual(pkg.files, ['lib', 'cordis.patch.yml'])
})

test('studio-worker fingerprint stays byte-for-byte compatible with legacy scope hashes', () => {
  const binding = {
    alias: 'devbox',
    host: '10.0.0.8',
    port: 22,
    username: 'dev',
    ws: '/home/dev/project',
  }
  const sessionId = 'sess-legacy-01'
  const expected = createHash('sha256')
    .update(JSON.stringify([sessionId, binding.alias, binding.host, binding.port, binding.username, binding.ws]))
    .digest('hex')
  assert.equal(fingerprint(binding, sessionId), expected)

  // Distinct SSH aliases targeting the same private IP must never collide.
  const otherJump = { ...binding, alias: 'devbox-jump-b' }
  assert.notEqual(fingerprint(otherJump, sessionId), expected)
})

test('resolveMirror preserves alias and literal-host identity from .dsh-remote-meta.json', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-engine-compat-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const mirror = path.join(root, 'devbox-dev-22', 'project')
  mkdirSync(path.join(mirror, 'src'), { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '10.0.0.8',
    port: 22,
    username: 'dev',
    alias: 'devbox',
    remotePath: '/home/dev/project',
  }))

  const resolved = resolveMirror(path.join(mirror, 'src'), root)
  assert.equal(resolved.mirrorDir, mirror)
  assert.equal(resolved.remotePath, '/home/dev/project')
  assert.deepEqual(resolved.machine, {
    host: '10.0.0.8',
    port: 22,
    username: 'dev',
    alias: 'devbox',
  })
})

test('StudioFlows reloads persisted legacy flow plans from disk intact', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-flows-compat-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const flowId = '11111111-2222-3333-4444-555555555555'
  const dir = path.join(home, 'studio-flows')
  mkdirSync(dir, { recursive: true })
  const saved = {
    id: flowId,
    owner: 'sess-legacy-01',
    minutes: 0,
    state: 'completed',
    started: 1700000000000,
    steps: [{
      id: 'aaaa-bbbb',
      name: 'build',
      sessionId: 'sess-legacy-01',
      scope: 'deadbeef',
      command: 'make test',
      dependsOn: [],
      target: '10.0.0.8:/home/dev/project',
      status: 'completed',
    }],
  }
  writeFileSync(path.join(dir, `${flowId}.json`), JSON.stringify(saved))

  const flows = new StudioFlows(home, async () => { throw new Error('should not resolve during reload') })
  t.after(() => flows.close())
  assert.equal(flows.plans.size, 1)
  assert.deepEqual(flows.plans.get(flowId), saved)
})
