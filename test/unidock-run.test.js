import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { recipeStatus } from '../lib/engine/core/ssh-recipe.js'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadBundleBinding, resolveSlotBindings, saveBundleBinding } from '../lib/engine/core/bundle-bindings.js'
import { packBundleDirectory } from '../lib/engine/core/bundle-manifest.js'
import { runBundle } from '../lib/engine/core/bundle-runner.js'
import { serializeBundleYaml } from '../lib/engine/core/bundle.js'

const token = 'ghp_' + 'a123456789'.repeat(3)
const owner = { provider: 'ssh-agent', ref: 'developer' }
const api = { provider: 'env', ref: 'INTEGRATION_KEY' }
const read = (...parts) => readFileSync(path.join(...parts), 'utf8')
const mode = file => statSync(file).mode & 0o777

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'unidock-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const projectDir = path.join(root, 'project')
  const bundleDir = path.join(root, 'project.ubundle')
  const unidockHome = path.join(root, 'home')
  const target = { transport: 'local', machineRef: 'laptop', sourceRoot: projectDir }
  const env = { PATH: process.env.PATH, INTEGRATION_KEY: token }
  const spec = {
    apiVersion: 'unidock/v1', kind: 'AgentBundle',
    metadata: { name: 'sample', version: '1.0.0' }, source: { project: 'sample', vcs: 'none' },
    runtime: {
      kind: 'host', os: process.platform === 'win32' ? 'windows' : process.platform,
      arch: process.arch === 'arm64' ? 'arm64' : 'amd64', tools: [{ name: 'node', version: '>=22' }],
    },
    slots: [
      { id: 'owner', kind: 'identity', consumer: 'runtime', required: true },
      { id: 'api', kind: 'secret', consumer: 'recipe.integration', required: true },
    ],
    assets: { skills: ['build'], instructions: ['project'], runbooks: ['debug'], knowledge: ['notes'] },
    recipes: [
      { id: 'test', kind: 'test', argv: ['node', 'test.cjs', 'a && echo nope', '$(echo nope)'] },
      { id: 'integration', kind: 'test', argv: ['node', 'integration.cjs'] },
      { id: 'fail', kind: 'check', argv: ['node', '-e', 'process.exit(2)'] },
    ],
    verification: [{ recipe: 'test', expectExit: 7 }, { recipe: 'fail', expectExit: 0 }],
  }
  const files = {
    'unidock.yaml': serializeBundleYaml(spec),
    'AGENTS.md': 'keep codex', 'CLAUDE.md': 'keep claude',
    'assets/skills/build/SKILL.md': '# Build',
    'assets/instructions/project.md': '# Instructions',
    'assets/runbooks/debug.md': '# Debug', 'assets/knowledge/notes.md': '# Notes',
    'test.cjs': `require('node:fs').writeFileSync('ran', JSON.stringify(process.argv.slice(2)))
      process.exit(process.env.INTEGRATION_KEY ? 3 : 7)`,
    'integration.cjs': 'console.error(process.env.INTEGRATION_KEY); process.exit(process.env.INTEGRATION_KEY ? 0 : 1)',
  }
  for (const [name, bytes] of Object.entries(files)) {
    const file = path.join(projectDir, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  const { bundleDigest } = packBundleDirectory({ projectDir, outDir: bundleDir })
  const bind = (slots, override = target) => saveBundleBinding('sample', { target: override, slots }, { unidockHome })
  const run = options => runBundle({ bundleDir, unidockHome, env, ...options })
  return { root, projectDir, unidockHome, target, bundleDir, bundleDigest, spec, bind, run }
}

test('pack → bind → run creates private per-agent contexts without touching the project', t => {
  const { bind, run, unidockHome, bundleDigest, projectDir, target } = fixture(t)
  bind({ owner, api })
  const dir = path.join(unidockHome, 'bindings')
  const file = path.join(dir, 'sample.json')
  assert.deepEqual(JSON.parse(read(file)), { target, slots: { owner, api } })
  assert.deepEqual(loadBundleBinding('sample', { unidockHome }), { target, slots: { owner, api } })
  if (process.platform !== 'win32') {
    assert.equal(mode(dir), 0o700)
    assert.equal(mode(file), 0o600)
  }
  const instances = new Set()
  for (const [agent, skills, instructions] of [
    ['codex', '.agents', 'AGENTS.md'], ['claude', '.claude', 'CLAUDE.md'], ['dsh', '.dsh', 'instructions/project.md'],
  ]) {
    const report = run({ agent })
    assert.equal(report.status, 'READY')
    assert.equal(report.preflight.status, 'compatible')
    assert.equal(report.workspace.source.machineRef, 'laptop')
    assert.deepEqual(report.workspace.bundleRef, { name: 'sample', version: '1.0.0', digest: bundleDigest })
    assert.equal(report.workspace.authLease.hostAdapter, agent)
    assert.equal(report.review.compatibility[agent].instructions, agent === 'dsh' ? 'NATIVE' : 'ADAPTED')
    assert.ok(!JSON.stringify(report).includes(token))
    const instance = report.instanceDir
    instances.add(instance)
    assert.equal(path.dirname(instance), path.join(unidockHome, 'instances'))
    if (process.platform !== 'win32') assert.equal(mode(instance), 0o700)
    assert.equal(read(instance, instructions), '# Instructions')
    assert.equal(read(instance, skills, 'skills/build/SKILL.md'), '# Build')
    assert.equal(read(instance, 'runbooks/debug.md'), '# Debug')
    assert.equal(read(instance, 'knowledge/notes.md'), '# Notes')
    const activation = read(instance, 'activation.json')
    assert.deepEqual(JSON.parse(activation).workspace, report.workspace)
    assert.ok(!activation.includes(token) && !activation.includes(api.ref))
  }
  assert.equal(instances.size, 3)
  assert.equal(read(projectDir, 'AGENTS.md'), 'keep codex')
  assert.equal(read(projectDir, 'CLAUDE.md'), 'keep claude')
  assert.ok(!existsSync(path.join(projectDir, 'ran')))
})

test('missing required identity or failed preflight blocks activation and confirmed recipes', t => {
  const { run, bind, unidockHome, projectDir, spec } = fixture(t)
  const options = { recipeId: 'test', confirmRecipe: true }
  const blocked = run(options)
  assert.equal(blocked.status, 'BLOCKED')
  assert.equal(blocked.recipe.confirmed, false)
  assert.equal(blocked.instanceDir, null)
  assert.ok(!existsSync(unidockHome))
  bind({ owner, api })
  for (const [probe, expected] of [
    [() => ({ os: spec.runtime.os, arch: spec.runtime.arch }), 'missing'],
    [() => ({ os: 'other', arch: 'other', tools: { node: true } }), 'incompatible'],
  ]) {
    const report = run({ ...options, probe })
    assert.equal(report.preflight.status, expected)
    assert.equal(report.status, 'BLOCKED')
    assert.equal(report.recipe.confirmed, false)
  }
  assert.equal(run({ ...options, dryRun: true }).recipe.confirmed, false)
  assert.deepEqual(readdirSync(unidockHome), ['bindings'])
  assert.ok(!existsSync(path.join(projectDir, 'ran')))
})

test('missing env disables only its recipe and never exposes the value or reference', t => {
  const { run, bind, spec, unidockHome } = fixture(t)
  bind({ owner, api })
  const env = { PATH: process.env.PATH, INTEGRATION_KEY: '' }
  const limited = run({ env, dryRun: true })
  assert.equal(limited.status, 'READY_WITH_LIMITATIONS')
  assert.deepEqual(limited.disabledRecipes, ['integration'])
  assert.throws(() => run({ env, recipeId: 'integration', confirmRecipe: true }), { code: 'BUNDLE_SLOT_MISSING' })
  assert.deepEqual(readdirSync(unidockHome), ['bindings'])
  assert.equal(run({ env, recipeId: 'test', confirmRecipe: true }).recipe.verified, true)
  const resolved = resolveSlotBindings(spec, { slots: { owner, api } }, { env: { INTEGRATION_KEY: token } })
  assert.equal(resolved.status, 'READY')
  assert.ok(!JSON.stringify(resolved).includes(token) && !JSON.stringify(resolved).includes(api.ref))
  const integration = run({ recipeId: 'integration', confirmRecipe: true })
  assert.equal(integration.recipe.verified, true)
  assert.ok(!JSON.stringify(integration).includes(token))
})

test('rejects raw fields, secret references, tampered bindings and path escapes', t => {
  const { bind, target, run, unidockHome } = fixture(t)
  for (const attempt of [
    () => bind({ owner: { ...owner, password: 'short' } }),
    () => bind({ owner }, { ...target, privateKey: 'private' }),
    () => bind({ api: { provider: 'keychain', ref: token } }),
    () => bind({ api: { provider: 'env', ref: token } }),
    () => bind({ owner }, { ...target, machineRef: token }),
  ]) assert.throws(attempt, err => err.code === 'BUNDLE_SENSITIVE_CONTENT' && !err.message.includes(token.slice(0, 9)))
  assert.throws(() => bind({ owner: { provider: 'raw', ref: 'abc' } }), { code: 'BUNDLE_BINDING_INVALID' })
  assert.throws(() => saveBundleBinding('../escape', { target }, { unidockHome }), { code: 'BUNDLE_BINDING_INVALID' })
  assert.ok(!existsSync(unidockHome))
  bind({ token: api })
  assert.deepEqual(loadBundleBinding('sample', { unidockHome }).slots.token, api)
  bind({ owner })
  const file = path.join(unidockHome, 'bindings/sample.json')
  assert.throws(() => bind({ api: { ...api, token } }))
  assert.deepEqual(JSON.parse(read(file)).slots, { owner })
  writeFileSync(file, JSON.stringify({ target, token }))
  assert.throws(() => run(), { code: 'BUNDLE_SENSITIVE_CONTENT' })
})

test('recipe is a literal argv plan until confirmed, then checks actual exit against expectExit', t => {
  const { bind, run, projectDir, spec } = fixture(t)
  bind({ owner, api })
  const plan = run({ recipeId: 'test' }).recipe
  assert.equal(plan.confirmed, false)
  assert.deepEqual(plan.argv, spec.recipes[0].argv)
  assert.equal(plan.cwd, projectDir)
  assert.ok(!existsSync(path.join(projectDir, 'ran')))
  const result = run({ recipeId: 'test', confirmRecipe: true }).recipe
  assert.equal(result.exitCode, 7)
  assert.equal(result.status, 'VERIFIED')
  assert.equal(result.verified, true)
  assert.deepEqual(JSON.parse(read(projectDir, 'ran')), plan.argv.slice(2))
  assert.equal(run({ recipeId: 'fail', confirmRecipe: true }).recipe.verified, false)
  assert.throws(() => run({ recipeId: 'unknown' }), { code: 'BUNDLE_RECIPE_NOT_FOUND' })
})

test('SSH uses injected capabilities and never executes on the local machine', t => {
  const { bind, run, projectDir, spec, target } = fixture(t)
  bind({ owner, api }, { ...target, transport: 'ssh', machineRef: 'dev' })
  const options = { recipeId: 'test', confirmRecipe: true }
  assert.equal(run(options).status, 'BLOCKED')
  const probe = ({ workspace }) => {
    assert.equal(workspace.source.kind, 'ssh')
    return { ...spec.runtime, tools: { node: true } }
  }
  const changed = run({ ...options, target: 'other', probe })
  assert.equal(changed.workspace.source.machineRef, 'other')
  assert.equal(changed.status, 'BLOCKED', 'target changes must not inherit credential bindings')
  assert.equal(changed.slots[0].bound, false)
  const report = run({ ...options, target: 'dev', probe })
  assert.equal(report.status, 'READY')
  assert.equal(report.recipe.confirmed, false)
  assert.ok(!existsSync(path.join(projectDir, 'ran')))
})

test('container probes check the image digest and cannot route a recipe to the host', t => {
  const { bind, run, spec, projectDir, bundleDir, target } = fixture(t)
  const image = { name: 'test-image', digest: 'sha256:' + 'a'.repeat(64) }
  spec.runtime = { ...spec.runtime, kind: 'docker', image }
  writeFileSync(path.join(projectDir, 'unidock.yaml'), serializeBundleYaml(spec))
  packBundleDirectory({ projectDir, outDir: bundleDir })
  bind({ owner, api }, { ...target, container: 'container-id' })
  const options = { recipeId: 'test', confirmRecipe: true }
  const capabilities = { ...spec.runtime, runtimes: ['docker'], tools: { node: true } }
  assert.equal(run(options).status, 'BLOCKED')
  const mismatch = run({ ...options, probe: () => ({ ...capabilities, imageDigest: 'other' }) })
  assert.equal(mismatch.status, 'BLOCKED')
  assert.equal(mismatch.preflight.incompatible[0].field, 'runtime.image.digest')
  const ready = run({ ...options, probe: () => ({ ...capabilities, imageDigest: image.digest }) })
  assert.equal(ready.status, 'READY')
  assert.equal(ready.workspace.runtime.instanceId, 'container-id')
  assert.equal(ready.recipe.confirmed, false)
  assert.ok(!existsSync(path.join(projectDir, 'ran')))
})

test('activation and recipe planning use only the bytes verified before probing', t => {
  const { run, bind, bundleDir, spec } = fixture(t)
  bind({ owner, api })
  const report = run({ recipeId: 'test', probe: () => {
    writeFileSync(path.join(bundleDir, 'assets/instructions/project.md'), 'changed')
    writeFileSync(path.join(bundleDir, 'unidock.yaml'), 'changed')
    return { ...spec.runtime, tools: { node: true } }
  } })
  assert.equal(read(report.instanceDir, 'AGENTS.md'), '# Instructions')
  assert.deepEqual(report.recipe.argv, spec.recipes[0].argv)
})

test('rejects tampering before probing and refuses symlinked private storage', t => {
  const { run, bind, bundleDir, projectDir, unidockHome } = fixture(t)
  bind({ owner })
  if (process.platform !== 'win32') {
    symlinkSync(projectDir, path.join(unidockHome, 'instances'))
    assert.throws(() => run(), { code: 'BUNDLE_BINDING_INVALID' })
  }
  writeFileSync(path.join(bundleDir, 'assets/instructions/project.md'), 'changed')
  assert.throws(() => run({ probe: () => assert.fail('unexpected probe') }), { code: 'BUNDLE_INTEGRITY_FAILED' })
})

function remoteRecipe(t) {
  const f = fixture(t)
  const target = { transport: 'ssh', machineRef: 'dev', sourceRoot: '/srv/project' }
  f.bind({ owner, api }, target)
  const probe = () => ({ ...f.spec.runtime, tools: { node: true } })
  const identity = 'builder\ndev\n192.0.2.1 22\n/srv/project'
  const dispatches = []
  const sshExec = (bin, args, options) => {
    assert.equal(bin, 'ssh')
    assert.equal(options.shell, false)
    assert.equal(options.env.INTEGRATION_KEY, undefined)
    for (const opt of ['BatchMode=yes', 'ForwardAgent=no', 'StrictHostKeyChecking=yes', 'ControlPath=none']) {
      assert.ok(args.includes(opt))
    }
    assert.ok(!args.join(' ').includes('test.cjs'))
    if (options.timeout === 8000) return identity
    dispatches.push(options.input)
    return 'exit 7\n'
  }
  const run = extra => f.run({ probe, sshExec, recipeId: 'test', ...extra })
  const plan = () => run({ planSsh: true }).recipe.planId
  const confirm = (sshPlan, extra) => run({ sshPlan, confirmRecipe: true, ...extra }).recipe
  const status = id => recipeStatus(id, f.unidockHome)
  return { ...f, dispatches, plan, run, confirm, status, identity }
}

test('SSH approval requires an eligible host, explicit review and a compatible runtime', t => {
  const { run, confirm, dispatches, unidockHome, projectDir } = remoteRecipe(t)
  assert.equal(run({ dryRun: true }).recipe.confirmed, false)
  assert.equal(run({ confirmRecipe: true }).recipe.confirmed, false)
  assert.equal(run({ planSsh: true, probe: () => ({ reachable: false }) }).status, 'BLOCKED')
  for (const options of [
    { dryRun: true }, { container: 'build' }, { recipeId: 'integration' }, { confirmRecipe: true },
  ]) assert.throws(() => run({ planSsh: true, ...options }), { code: 'BUNDLE_PLAN_INVALID' })
  assert.throws(() => confirm('../escape'), { code: 'BUNDLE_PLAN_INVALID' })
  assert.throws(() => confirm('id', { target: 'local', sourceRoot: projectDir }), { code: 'BUNDLE_PLAN_INVALID' })
  assert.equal(dispatches.length, 0)
  assert.ok(!existsSync(path.join(unidockHome, 'recipe-plans')))
})

test('SSH approval pins bundle, agent, recipe and peer, persists once and expires', t => {
  const { confirm, plan, identity, dispatches, status, projectDir, root, unidockHome, spec } = remoteRecipe(t)
  const id = plan()
  assert.equal(status(id).status, 'PLANNED')
  spec.metadata.version = '1.1.0'
  writeFileSync(path.join(projectDir, 'unidock.yaml'), serializeBundleYaml(spec))
  const bundleDir = path.join(root, 'other.ubundle')
  packBundleDirectory({ projectDir, outDir: bundleDir })
  for (const options of [
    { agent: 'dsh' }, { recipeId: 'fail' }, { bundleDir }, { sshExec: () => identity + '-moved' },
  ]) assert.throws(() => confirm(id, options), { code: 'BUNDLE_PLAN_INVALID' })
  assert.equal(dispatches.length, 0)
  assert.equal(confirm(id).verified, true)
  assert.equal(status(id).status, 'VERIFIED')
  assert.throws(() => confirm(id), { code: 'BUNDLE_PLAN_INVALID' })
  assert.equal(dispatches.length, 1)
  const expired = plan()
  const dir = path.join(unidockHome, 'recipe-plans')
  writeFileSync(path.join(dir, expired + '.json'), JSON.stringify({ ...status(expired), expiresAt: 1 }))
  assert.equal(status(expired).status, 'EXPIRED')
  assert.throws(() => confirm(expired), { code: 'BUNDLE_PLAN_INVALID' })
  for (const file of readdirSync(dir)) {
    assert.doesNotMatch(read(dir, file), /test\.cjs|192\.0\.2|INTEGRATION_KEY/)
    if (process.platform !== 'win32') assert.equal(mode(path.join(dir, file)), 0o600)
  }
})

test('lost replies, target drift and nonmatching exits consume SSH approval without leaking output', t => {
  const { confirm, plan, status, identity } = remoteRecipe(t)
  for (const [reply, expected] of [
    [null, 'UNCONFIRMED'], [token, 'UNCONFIRMED'], ['exit 255\n', 'FAILED'], ['changed\n', 'TARGET_CHANGED'],
  ]) {
    const id = plan()
    const sshExec = (bin, args, options) => {
      if (options.timeout === 8000) return identity
      if (!reply) throw Object.assign(new Error(token), { status: 255 })
      return reply
    }
    const result = confirm(id, { sshExec })
    assert.equal(result.verified, false)
    assert.equal(result.status, expected)
    assert.equal(status(id).status, expected)
    assert.ok(!JSON.stringify([result, status(id)]).includes(token))
    assert.throws(() => confirm(id), { code: 'BUNDLE_PLAN_INVALID' })
  }
})

test('POSIX SSH script preserves literal argv and checks physical directory at dispatch', {
  skip: process.platform === 'win32',
}, t => {
  const { run, bind, projectDir, spec, root } = remoteRecipe(t)
  const sourceRoot = path.join(root, "remote ' dir")
  mkdirSync(sourceRoot)
  bind({ owner, api }, { transport: 'ssh', machineRef: 'dev', sourceRoot })
  spec.recipes[0].argv = ['sh', 'check.sh', "a' $(touch injected)"]
  writeFileSync(path.join(sourceRoot, 'check.sh'), 'echo "$1" >> ran; test -z "$HOME" || exit 1; exit 7')
  writeFileSync(path.join(projectDir, 'unidock.yaml'), serializeBundleYaml(spec))
  const bundleDir = path.join(root, 'literal.ubundle')
  packBundleDirectory({ projectDir, outDir: bundleDir })
  for (const drift of [true, false]) {
    const sshExec = (bin, args, options) => execFileSync('/bin/sh', ['-s'], {
      ...options, env: { SSH_CONNECTION: '127.0.0.1 1234 127.0.0.1 ' + (drift && options.timeout > 8000 ? 23 : 22) },
    })
    const { planId } = run({ planSsh: true, sshExec, bundleDir }).recipe
    const { status } = run({ sshPlan: planId, confirmRecipe: true, sshExec, bundleDir }).recipe
    assert.equal(status, drift ? 'TARGET_CHANGED' : 'VERIFIED')
  }
  assert.equal(read(sourceRoot, 'ran'), "a' $(touch injected)\n")
  assert.ok(!existsSync(path.join(sourceRoot, 'injected')))
})
