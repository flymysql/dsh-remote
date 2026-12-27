// Host-neutral bundle activation. Only the final, explicitly confirmed local
// recipe may start project code. Probing never invokes the declared tools.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BundleError, parseBundleYaml, validateBundleSpec } from './bundle.js'
import { buildBundleManifest, expectedAssetPaths, inspectBundleDirectory } from './bundle-manifest.js'
import {
  loadBundleBinding, privateBundleDirectory, resolveSlotBindings, validateBundleTarget,
} from './bundle-bindings.js'
import { scanSecretsRedacted } from './secret-scan.js'
import { defaultUnidockHome } from './task-ref.js'
import { checkWorkspaceCompatibility, createWorkspaceDescriptor } from './workspace.js'

const hosts = {
  codex: { skills: '.agents', instructions: 'AGENTS.md' },
  claude: { skills: '.claude', instructions: 'CLAUDE.md' },
  dsh: { skills: '.dsh' },
}

// inspect deliberately omits argv and file contents. Pin the bytes used for
// both execution and projection to its digest before trusting any of them.
function snapshot(bundleDir, review) {
  const assets = expectedAssetPaths(review)
  const entries = ['unidock.yaml', ...assets.map(item => item.bundlePath)]
    .map(name => ({ path: name, bytes: readFileSync(path.join(bundleDir, name)) }))
  if (buildBundleManifest(entries).bundleDigest !== review.bundleDigest) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'Bundle changed during review')
  }
  const spec = validateBundleSpec(parseBundleYaml(entries[0].bytes.toString('utf8')))
  return { spec, assets: assets.map((item, i) => ({ ...item, bytes: entries[i + 1].bytes })) }
}

function bindTarget(saved, target, sourceRoot, container) {
  if (target != null && typeof target !== 'string' && (typeof target !== 'object' || Array.isArray(target))) {
    throw new BundleError('BUNDLE_BINDING_INVALID', 'Expected a machine reference or target')
  }
  const explicit = typeof target === 'string' ? { machineRef: target } : target
  const machineRef = explicit?.machineRef ?? saved?.machineRef ?? 'local'
  const sameMachine = machineRef === saved?.machineRef
  const inferred = ['local', 'localhost'].includes(machineRef) ? 'local' : 'ssh'
  const transport = explicit?.transport ?? (sameMachine ? saved.transport : inferred)
  return validateBundleTarget({
    ...explicit, transport, machineRef,
    sourceRoot: sourceRoot ?? explicit?.sourceRoot ?? saved?.sourceRoot ?? (transport === 'local' ? process.cwd() : ''),
    container: container ?? explicit?.container ?? (sameMachine ? saved.container : undefined),
  })
}

function describeTarget(target, review, agent) {
  const { transport, machineRef, sourceRoot, container } = target
  const { runtime, metadata, bundleDigest } = review
  return createWorkspaceDescriptor({
    source: { kind: transport, alias: machineRef, machineRef, root: sourceRoot },
    runtime: {
      ...runtime, kind: runtime.kind === 'docker' || container ? 'docker' : transport,
      name: container, instanceId: container, image: '', portableImageName: runtime.image?.name,
      imageDigest: runtime.image?.digest, cwd: sourceRoot,
    },
    authLease: { hostAdapter: agent, policy: 'read-only' },
    bundleRef: { ...metadata, digest: bundleDigest },
  })
}

function localProbe({ workspace, runtime }, env) {
  // Local facts cannot attest to an SSH host or to a container image.
  if (workspace.source.kind !== 'local' || workspace.runtime.kind !== 'local') return { runtimes: [] }
  const tools = Object.create(null)
  const windows = process.platform === 'win32'
  const which = windows ? path.join(process.env.SystemRoot, 'System32', 'where.exe') : '/usr/bin/which'
  const search = { PATH: env.PATH ?? process.env.PATH }
  if (windows) search.PATHEXT = process.env.PATHEXT
  for (const { name } of runtime.tools || []) {
    try {
      execFileSync(which, [name], { shell: false, stdio: 'ignore', env: search })
      tools[name] = true
    } catch { tools[name] = false }
  }
  return {
    runtimes: ['host'], os: windows ? 'windows' : process.platform,
    arch: process.arch === 'x64' ? 'amd64' : process.arch, tools,
  }
}

function activate(home, report, assets) {
  const host = hosts[report.agent]
  const dir = privateBundleDirectory(home, 'instances', true)
  const instanceDir = mkdtempSync(path.join(dir, report.review.metadata.name + '-'))
  function write(name, bytes) {
    const file = path.join(instanceDir, name)
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
  }
  try {
    const instructions = []
    for (const { bucket, id, bytes } of assets) {
      if (bucket === 'skills') write(host.skills + '/skills/' + id + '/SKILL.md', bytes)
      else if (bucket === 'instructions' && host.instructions) instructions.push(bytes.toString('utf8'))
      else write(bucket + '/' + id + '.md', bytes)
    }
    if (host.instructions) write(host.instructions, instructions.join('\n\n'))
    const { agent, workspace, status, disabledRecipes } = report
    write('activation.json', JSON.stringify({ agent, workspace, status, disabledRecipes }, null, 2) + '\n')
    return instanceDir
  } catch (err) {
    rmSync(instanceDir, { recursive: true, force: true })
    throw err
  }
}

function planRecipe(spec, recipeId, cwd, disabledRecipes) {
  const recipe = spec.recipes?.find(item => item.id === recipeId)
  if (!recipe) throw new BundleError('BUNDLE_RECIPE_NOT_FOUND', 'Unknown recipe')
  if (disabledRecipes.includes(recipeId)) {
    throw new BundleError('BUNDLE_SLOT_MISSING', 'Recipe requires an unbound slot')
  }
  // Scan decoded arguments too, including escapes in noncanonical YAML.
  if (recipe.argv.some(arg => scanSecretsRedacted(arg).length)) {
    throw new BundleError('BUNDLE_SENSITIVE_CONTENT', 'Credentials are forbidden in recipe arguments')
  }
  const expectExit = spec.verification?.find(item => item.recipe === recipeId)?.expectExit ?? 0
  return { id: recipeId, argv: recipe.argv, cwd, expectExit, confirmed: false }
}

function executeRecipe(plan, spec, binding, env) {
  // Pass only basic process settings and env slots scoped to this consumer.
  // Never include process output (including error stderr) in a report.
  const keys = new Set(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG'])
  for (const slot of Object.values(binding?.slots || {})) {
    if (slot.provider === 'env') keys.delete(slot.ref)
  }
  for (const { id, consumer } of spec.slots || []) {
    const slot = binding?.slots[id]
    if (consumer === 'recipe.' + plan.id && slot?.provider === 'env') keys.add(slot.ref)
  }
  const childEnv = Object.fromEntries([...keys].filter(key => Object.hasOwn(env, key)).map(key => [key, env[key]]))
  let exitCode = 0
  try {
    execFileSync(plan.argv[0], plan.argv.slice(1), { cwd: plan.cwd, env: childEnv, shell: false, stdio: 'ignore' })
  } catch (err) {
    exitCode = Number.isInteger(err.status) ? err.status : null
  }
  const verified = exitCode === plan.expectExit
  return { ...plan, confirmed: true, exitCode, verified, status: verified ? 'VERIFIED' : 'FAILED' }
}

export function runBundle({
  bundleDir, target, sourceRoot, container, agent = 'codex', unidockHome = defaultUnidockHome(),
  env = process.env, probe = context => localProbe(context, env), recipeId, confirmRecipe = false, dryRun = false,
} = {}) {
  const review = inspectBundleDirectory(bundleDir)
  if (typeof agent !== 'string' || !Object.hasOwn(hosts, agent)) {
    throw new BundleError('BUNDLE_AGENT_UNSUPPORTED', 'Unsupported agent')
  }
  const { spec, assets } = snapshot(bundleDir, review)
  const saved = loadBundleBinding(spec.metadata.name, { unidockHome })
  const selected = bindTarget(saved?.target, target, sourceRoot, container)
  // Saved credential references are scoped to the bound execution target.
  const changed = saved && ['machineRef', 'transport', 'sourceRoot', 'container']
    .some(key => selected[key] !== saved.target[key])
  const binding = changed ? null : saved
  const workspace = describeTarget(selected, review, agent)

  const capabilities = probe({ workspace, target: selected, runtime: spec.runtime })
  const preflight = checkWorkspaceCompatibility(spec.runtime, capabilities)
  if (selected.transport === 'local' && !statSync(selected.sourceRoot, { throwIfNoEntry: false })?.isDirectory()) {
    preflight.missing.push({ field: 'source.root', required: 'directory' })
    if (preflight.status === 'compatible') preflight.status = 'missing'
  }
  const resolution = resolveSlotBindings(spec, binding, { env })
  const status = preflight.status === 'compatible' ? resolution.status : 'BLOCKED'
  const report = { ...resolution, status, agent, review, workspace, preflight, dryRun, instanceDir: null }
  if (recipeId != null) report.recipe = planRecipe(spec, recipeId, selected.sourceRoot, resolution.disabledRecipes)
  if (dryRun || status === 'BLOCKED') return report

  report.instanceDir = activate(unidockHome, report, assets)
  if (report.recipe && confirmRecipe === true && selected.transport === 'local' && workspace.runtime.kind === 'local') {
    report.recipe = executeRecipe(report.recipe, spec, binding, env)
  }
  return report
}
