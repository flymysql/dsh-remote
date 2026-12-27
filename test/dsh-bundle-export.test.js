// Unit tests for DSH Workspace -> Unidock AgentBundle v1 exporter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  discoverWorkspaceBundleCandidates,
  exportWorkspaceBundle,
} from '../lib/adapters/dsh/bundle-export.js'
import { describeWorkspace } from '../lib/engine/core/workspace.js'
import { inspectBundleDirectory } from '../lib/engine/core/bundle-manifest.js'
import { BundleError } from '../lib/engine/core/bundle.js'

test('discoverWorkspaceBundleCandidates collects project-only assets and strips machine/origin fields', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-export-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, '.agents', 'skills', 'build-api'), { recursive: true })
  writeFileSync(path.join(dir, '.agents', 'skills', 'build-api', 'SKILL.md'), '---\nname: build-api\ndescription: Build API\n---\nRun tests.\n')
  writeFileSync(path.join(dir, 'AGENTS.md'), '# Project Rules\nKeep tests green.\n')
  mkdirSync(path.join(dir, '.dsh', 'runbooks'), { recursive: true })
  writeFileSync(path.join(dir, '.dsh', 'runbooks', 'debug-latency.md'), '# Debug Latency\nInspect metrics.\n')

  const descriptor = describeWorkspace(
    { alias: 'corp-box', host: '10.99.88.77', port: 22, username: 'alice', ws: '/home/alice/repo' },
    { kind: 'docker', instanceId: 'deadbeef1234', os: 'linux', arch: 'amd64', portableImageName: 'api-dev', imageDigest: 'sha256:' + 'b'.repeat(64) },
  )
  const memories = [
    { id: 'mem-proj', scope: 'project', content: 'Always run make check before push.', origin: { host: '10.99.88.77' } },
    { id: 'mem-mach', scope: 'machine', content: 'Machine specific SSH quirk on 10.99.88.77' },
    { id: 'mem-glob', scope: 'global', content: 'Personal preference' },
  ]

  const discovered = discoverWorkspaceBundleCandidates({ workspaceDir: dir, descriptor, projectMemories: memories })
  assert.equal(discovered.candidates.skills.length, 1)
  assert.equal(discovered.candidates.instructions.length, 1)
  assert.equal(discovered.candidates.runbooks.length, 1)
  // Only project-scoped memory is eligible
  assert.equal(discovered.candidates.knowledge.length, 1)
  assert.equal(discovered.candidates.knowledge[0].id, 'mem-proj')

  const outDir = path.join(dir, 'exported', 'api-bundle.ubundle')
  const dry = exportWorkspaceBundle({
    workspaceDir: dir,
    descriptor,
    projectMemories: memories,
    name: 'api-bundle',
    includeKnowledge: ['mem-proj'],
    dryRun: true,
    outDir,
  })
  assert.equal(dry.dryRun, true)
  assert.equal(existsSync(outDir), false)

  const real = exportWorkspaceBundle({
    workspaceDir: dir,
    descriptor,
    projectMemories: memories,
    name: 'api-bundle',
    includeKnowledge: ['mem-proj'],
    dryRun: false,
    outDir,
  })
  assert.equal(real.bundleDigest, dry.bundleDigest)
  const inspected = inspectBundleDirectory(outDir)
  assert.equal(inspected.verified, true)
  assert.equal(inspected.runtime.kind, 'docker')
  assert.equal(inspected.runtime.image.name, 'api-dev')
  assert.equal(JSON.stringify(inspected).includes('10.99.88.77'), false)
  assert.equal(JSON.stringify(inspected).includes('alice'), false)
})

test('exportWorkspaceBundle refuses secrets in project assets without leaking raw token', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-export-secret-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'AGENTS.md'), 'Use token=ghp_1234567890abcdef1234567890abcdef\n')

  assert.throws(
    () => exportWorkspaceBundle({ workspaceDir: dir, name: 'leaky', dryRun: true }),
    (err) => err instanceof BundleError && err.code === 'BUNDLE_SENSITIVE_CONTENT' && !err.message.includes('ghp_'),
  )
})
