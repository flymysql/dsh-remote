// Unit tests for PR 2: host-neutral Workspace 4-tuple descriptors,
// identity invariants, fail-closed capabilities, and DSH binding adapter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  computeTargetRevision,
  computeWorkspaceId,
  legacyStudioScope,
  normalizeMachineRef,
  normalizeWorkspaceRoot,
} from '../lib/engine/core/identity.js'
import {
  CAPABILITIES,
  assertNoSecrets,
  capabilitiesForPolicy,
  createAuthLease,
  hasCapability,
  isLeaseActive,
} from '../lib/engine/core/capabilities.js'
import {
  WORKSPACE_SCHEMA_VERSION,
  checkWorkspaceCompatibility,
  createWorkspaceDescriptor,
  describeWorkspace,
  hasTargetDrift,
  projectRuntimeRequirements,
  summarizeWorkspaceDescriptor,
} from '../lib/engine/core/workspace.js'
import { attachWorkspaceDescriptor, descriptorFromDshBinding } from '../lib/adapters/dsh/binding.js'
import { fingerprint } from '../lib/studio-worker.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('Engine Core loads cleanly in a standalone Node process without any DSH host modules', () => {
  const out = execFileSync(process.execPath, [
    '--input-type=module',
    '-e',
    `
      import { createWorkspaceDescriptor } from './lib/engine/core/workspace.js'
      const d = createWorkspaceDescriptor({
        source: { kind: 'ssh', alias: 'devbox', host: '10.0.0.8', port: 22, username: 'dev', root: '/home/dev/app/' },
        authLease: { hostAdapter: 'unidock', policy: 'read-only' },
      })
      process.stdout.write(JSON.stringify({ id: d.workspaceId, rev: d.targetRevision, root: d.source.root }))
    `,
  ], { cwd: repoRoot, encoding: 'utf8' })
  const parsed = JSON.parse(out)
  assert.match(parsed.id, /^ws_[0-9a-f]{24}$/)
  assert.match(parsed.rev, /^rev_[0-9a-f]{16}$/)
  assert.equal(parsed.root, '/home/dev/app')
})

test('workspaceId is stable across sessions, normalizes trailing slashes, and isolates aliases and worktrees', () => {
  const base = { kind: 'ssh', alias: 'devbox', host: '10.0.0.8', port: 22, username: 'dev', root: '/home/dev/app' }
  const trailing = { ...base, root: '/home/dev/app/' }
  const diffAliasSameIp = { ...base, alias: 'devbox-jump-2' }
  const literalSameIp = { ...base, alias: '' }
  const diffWorktree = { ...base, worktreeRoot: '/home/dev/app-wt2' }

  assert.equal(computeWorkspaceId(base), computeWorkspaceId(trailing))
  assert.notEqual(computeWorkspaceId(base), computeWorkspaceId(diffAliasSameIp))
  assert.notEqual(computeWorkspaceId(base), computeWorkspaceId(literalSameIp))
  assert.notEqual(computeWorkspaceId(base), computeWorkspaceId(diffWorktree))
  assert.equal(normalizeWorkspaceRoot('/'), '/')
  assert.equal(normalizeWorkspaceRoot('C:\\dev\\app\\'), 'C:\\dev\\app')
  assert.equal(normalizeWorkspaceRoot('C:\\'), 'C:\\')
  assert.equal(normalizeMachineRef(base), 'devbox')
  assert.equal(normalizeMachineRef(literalSameIp), 'dev@10.0.0.8')
  assert.equal(normalizeMachineRef({ ...literalSameIp, port: 2222 }), 'dev@10.0.0.8:2222')
})

test('targetRevision invalidates when container instanceId, mounts, cwd, or network namespace changes', () => {
  const rt1 = {
    kind: 'docker',
    instanceId: 'cid-aaa111',
    cwd: '/workspace',
    mounts: [{ source: '/home/dev/app', target: '/workspace' }],
  }
  const net1 = { kind: 'container', namespaceRef: 'cid-aaa111', accessVia: 'ssh-host' }
  const rev1 = computeTargetRevision(rt1, net1)
  const revSame = computeTargetRevision({ ...rt1, cwd: '/workspace/' }, net1)
  const revRecreated = computeTargetRevision({ ...rt1, instanceId: 'cid-bbb222' }, { ...net1, namespaceRef: 'cid-bbb222' })
  const revMountChanged = computeTargetRevision({ ...rt1, mounts: [{ source: '/home/dev/other', target: '/workspace' }] }, net1)

  assert.equal(rev1, revSame)
  assert.notEqual(rev1, revRecreated)
  assert.notEqual(rev1, revMountChanged)
})

test('capabilities fail closed on unknown policy, official mode, local workspace, unbound session, or expired lease', () => {
  assert.deepEqual(capabilitiesForPolicy('unknown-policy'), [])
  assert.deepEqual(capabilitiesForPolicy('danger-full-access', { bound: false }), [])
  assert.deepEqual(capabilitiesForPolicy('danger-full-access', { official: true }), [
    CAPABILITIES.FILES_READ,
    CAPABILITIES.GIT_READ,
  ])
  assert.deepEqual(capabilitiesForPolicy('danger-full-access', { local: true }), [
    CAPABILITIES.FILES_READ,
    CAPABILITIES.GIT_READ,
  ])
  assert.ok(capabilitiesForPolicy('workspace-write').includes(CAPABILITIES.FILES_WRITE))
  assert.ok(!capabilitiesForPolicy('workspace-write').includes(CAPABILITIES.RUNTIME_DOCKER))
  assert.ok(capabilitiesForPolicy('danger-full-access').includes(CAPABILITIES.RUNTIME_DOCKER))

  const lease = createAuthLease({ policy: 'workspace-write', expiresAt: 1000 })
  assert.equal(isLeaseActive(lease, 999), true)
  assert.equal(isLeaseActive(lease, 1000), false)
  assert.equal(hasCapability(lease, CAPABILITIES.FILES_WRITE, 999), true)
  assert.equal(hasCapability(lease, CAPABILITIES.FILES_WRITE, 1000), false)
})

test('workspace descriptors reject secret fields and produce sanitized summaries', () => {
  assert.throws(
    () => createWorkspaceDescriptor({ source: { kind: 'ssh', host: '10.0.0.8', password: 'secret' } }),
    /Forbidden secret field/,
  )
  assert.throws(
    () => assertNoSecrets({ nested: { privateKey: '-----BEGIN-----' } }),
    /Forbidden secret field/,
  )

  const descriptor = createWorkspaceDescriptor({
    source: { kind: 'ssh', alias: 'devbox', host: '10.0.0.8', port: 22, username: 'dev', root: '/home/dev/app' },
    runtime: { kind: 'docker', instanceId: 'c123', name: 'dev-api', image: 'node:22', cwd: '/workspace', mounts: [{ source: '/home/dev/app', target: '/workspace' }] },
    authLease: { hostAdapter: 'dsh', policy: 'danger-full-access', grantRef: 'dsh:s1' },
    bundleRef: { name: 'payments-dev', version: '1.0.0', digest: 'sha256:abc' },
  })
  assert.equal(descriptor.schemaVersion, WORKSPACE_SCHEMA_VERSION)
  assert.equal(descriptor.network.kind, 'container')
  assert.equal(hasTargetDrift(descriptor, '/home/dev/app'), false)
  assert.equal(hasTargetDrift(descriptor, '/home/dev/app-wt2'), true)

  const summary = summarizeWorkspaceDescriptor(descriptor)
  assert.equal(summary.workspaceId, descriptor.workspaceId)
  assert.equal(summary.source.machineRef, 'devbox')
  assert.equal(summary.bundleRef.name, 'payments-dev')
  assert.equal('host' in summary.source, false)
})

test('DSH binding adapter attaches descriptor without breaking legacy binding fields or studio scope hashes', () => {
  const legacyBinding = {
    pool: { marker: true },
    ws: '/home/dev/project',
    host: '10.0.0.8',
    username: 'dev',
    port: 22,
    alias: 'devbox',
    mirrorDir: '/tmp/mirror',
    bound: true,
    local: false,
  }
  const enriched = attachWorkspaceDescriptor(legacyBinding, {
    sessionId: 'sess-a',
    policy: 'workspace-write',
    official: false,
  })
  assert.equal(enriched.pool, legacyBinding.pool)
  assert.equal(enriched.ws, legacyBinding.ws)
  assert.equal(enriched.mirrorDir, legacyBinding.mirrorDir)
  assert.equal(enriched.legacyScope, fingerprint(legacyBinding, 'sess-a'))
  assert.equal(enriched.legacyScope, legacyStudioScope(legacyBinding, 'sess-a'))

  // Same remote checkout in a second DSH session gets a DIFFERENT legacyScope
  // (session-isolated storage) but the SAME host-neutral workspaceId.
  const second = descriptorFromDshBinding(legacyBinding, { sessionId: 'sess-b', policy: 'workspace-write' })
  assert.equal(second.workspaceId, enriched.workspaceId)
  assert.notEqual(legacyStudioScope(legacyBinding, 'sess-b'), enriched.legacyScope)
})

test('bundleRef does not affect workspaceId or legacy fingerprint and projectRuntimeRequirements strips machine specifics', () => {
  const digest = 'sha256:' + 'a'.repeat(64)
  const binding = {
    alias: 'corp-jump-prod',
    host: '10.88.12.34',
    port: 2222,
    username: 'alice',
    ws: '/home/alice/secret-repo',
    bound: true,
    local: false,
  }
  const rt = {
    kind: 'docker',
    instanceId: '9f8e7d6c5b4a',
    name: 'alice-dev-container',
    image: 'registry.corp.internal:5000/team/payment-dev:latest',
    portableImageName: 'payment-dev',
    imageDigest: digest,
    os: 'linux',
    arch: 'amd64',
    cwd: '/workspace',
    tools: [{ name: 'node', version: '>=22 <25' }],
  }
  const withoutBundle = describeWorkspace(binding, rt)
  const withBundle = describeWorkspace(binding, rt, {
    bundleRef: { name: 'payment-api', version: '1.0.0', digest },
  })
  assert.equal(withoutBundle.bundleRef, null)
  assert.equal(withBundle.workspaceId, withoutBundle.workspaceId)
  assert.equal(withBundle.targetRevision, withoutBundle.targetRevision)

  const projected = projectRuntimeRequirements(withBundle)
  assert.deepEqual(projected, {
    kind: 'docker',
    os: 'linux',
    arch: 'amd64',
    image: { name: 'payment-dev', digest },
    tools: [{ name: 'node', version: '>=22 <25' }],
  })
  const serialized = JSON.stringify(projected)
  for (const forbidden of ['10.88.12.34', 'corp-jump-prod', 'alice', '/home/alice', '9f8e7d6c5b4a', 'registry.corp.internal']) {
    assert.equal(serialized.includes(forbidden), false, `projected requirements leaked ${forbidden}`)
  }

  assert.equal(
    checkWorkspaceCompatibility(projected, { runtimes: ['host', 'docker'], os: 'linux', arch: 'amd64', imageDigest: digest, tools: { node: '22.14.0' } }).status,
    'compatible',
  )
  const missingCheck = checkWorkspaceCompatibility(projected, { runtimes: ['host'], os: 'linux', arch: 'amd64', tools: {} })
  assert.equal(missingCheck.status, 'missing')
  assert.ok(missingCheck.missing.some((m) => m.field === 'runtime.kind'))
  assert.ok(missingCheck.missing.some((m) => m.field === 'runtime.tools.node'))

  const badArch = checkWorkspaceCompatibility(projected, { runtimes: ['host', 'docker'], os: 'linux', arch: 'arm64', imageDigest: digest, tools: { node: '22.14.0' } })
  assert.equal(badArch.status, 'incompatible')
  assert.equal(badArch.incompatible[0].field, 'runtime.arch')
})
