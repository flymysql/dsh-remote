// Host-neutral activation. Only explicit confirmation may start project code.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BundleError, parseBundleYaml, validateBundleSpec } from './bundle.js'
import { buildBundleManifest, expectedAssetPaths, inspectBundleDirectory } from './bundle-manifest.js'
import {
  loadBundleBinding, privateBundleDirectory, resolveSlotBindings, validateBundleTarget,
} from './bundle-bindings.js'
import { scanSecretsRedacted } from './secret-scan.js'
import { shellArg, sshOptions, sshRecipe, systemPath } from './ssh-recipe.js'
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

// Never execute an arbitrary executable named by a bundle, even with --version.
// Only known version queries run, from / with no project PATH or startup variables.
const versionCommands = new Map([
  ...'node git python python3 gcc clang cmake make ninja rustc cargo ruby bash tar curl docker rg jq deno bun'.split(' ')
    .map(name => [name, name + ' --version']),
  ['go', 'go version'], ['java', 'java -XX:-UsePerfData -version 2>&1'], ['javac', 'javac -J-XX:-UsePerfData -version'],
  ['npm', 'npm --no-update-notifier --logs-max=0 --version'],
])

function remoteChecks(tools, container) {
  const checks = [
    'set -e', 'cd /', 'os=$(uname -s)', 'arch=$(uname -m)',
    'printf "platform %s %s\\n" "$os" "$arch"',
  ]
  for (const { name } of tools) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(name)) throw new Error('Invalid tool')
    const query = versionCommands.get(name)
    checks.push(
      `if command -v ${name} >/dev/null 2>&1; then`,
      query ? `  v=$(${query}) || v=""` : '  v=""',
      `  printf "tool ${name} %s\\n" "$v" | head -n 1 | cut -c 1-160`,
      'fi',
    )
  }
  checks.push('echo unidock-end')
  const probe = `env -i PATH=${systemPath} LC_ALL=C sh -c ${shellArg(checks.join('\n'))}`
  const setup = `set -e\ncd /\nexport PATH=${systemPath}\n`
  if (!container) return setup + probe
  // Pin both the running instance and its immutable image, never a movable tag.
  return setup + [
    `ids=$(docker inspect --type=container --format '{{.Id}} {{.Image}}' ${shellArg(container)})`,
    'set -- $ids',
    '[ "$#" = 2 ]',
    'docker image inspect --format \'{{range .RepoDigests}}{{println .}}{{end}}\' "$2"',
    `docker exec -w / "$1" ${probe}`,
  ].join('\n')
}

export function createSshPreflightProbe({
  machineRef, container = '', sshBinary = 'ssh', timeoutMs = 8000, execFileImpl = execFileSync,
} = {}) {
  return ({ runtime = {} } = {}) => {
    const failed = error => ({ reachable: false, error, runtimes: [] })
    if (typeof machineRef !== 'string' || !/^(?!-)[\w.@:[\]-]+$/.test(machineRef) ||
        typeof container !== 'string' || (container && !/^[a-zA-Z0-9][\w.-]*$/.test(container))) {
      return failed('Invalid SSH destination or container')
    }
    if (runtime.kind === 'docker' && !container) return failed('Docker preflight requires a container binding')
    const required = runtime.tools || []
    let stdout
    try {
      const script = remoteChecks(required, container)
      stdout = String(execFileImpl(sshBinary, [
        ...sshOptions, machineRef, '--', 'sh', '-lc', shellArg(script),
      ], { shell: false, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'pipe'] }))
    } catch (error) {
      // execFileSync errors can contain the whole command and untrusted stderr.
      if (error.code === 'ETIMEDOUT') return failed('SSH preflight timed out')
      if (error.code === 'ENOENT') return failed('SSH executable not found')
      if (error.status === 255 || /permission denied|password/i.test(error.stderr || error.message)) {
        return failed('SSH connection failed. Check reachability, host key and non-interactive authentication')
      }
      return failed('SSH preflight failed. Check connectivity, batch authentication and remote runtime')
    }
    const platform = /^platform ([\w.-]+) ([\w.-]+)$/m.exec(stdout)
    if (!platform || !stdout.trimEnd().endsWith('\nunidock-end')) return failed('Incomplete SSH preflight response')
    const os = platform[1].toLowerCase()
    const arch = platform[2].toLowerCase()
    const tools = Object.create(null)
    const toolVersions = Object.create(null)
    for (const [, name, banner] of stdout.matchAll(/^tool ([a-z][a-z0-9-]*) (.*)$/gm)) {
      tools[name] = true
      const version = banner.match(/\d+\.\d+(?:\.\d+)?|\b\d+\b/)?.[0]
      if (version) toolVersions[name] = version
    }
    const digests = [...stdout.matchAll(/@(sha256:[a-f0-9]{64})$/gm)].map(match => match[1])
    return {
      reachable: true, runtimes: [container ? 'docker' : 'host'], os,
      arch: arch === 'x86_64' ? 'amd64' : arch === 'aarch64' ? 'arm64' : arch,
      tools, toolVersions,
      ...(container ? { imageDigest: digests.find(d => d === runtime.image?.digest) || digests[0] || '' } : {}),
    }
  }
}

// Bundle version expressions are whitespace-separated numeric comparisons.
function matchesVersion(actual, expression) {
  const parts = actual.split('.').map(Number)
  return [...expression.matchAll(/(>=|<=|>|<|=)?\s*(\d+(?:\.\d+){0,2})/g)].every(([, op, value]) => {
    const expected = value.split('.').map(Number)
    const delta = (parts[0] - expected[0]) || ((parts[1] || 0) - (expected[1] || 0)) ||
      ((parts[2] || 0) - (expected[2] || 0))
    if (op === '>=') return delta >= 0
    if (op === '<=') return delta <= 0
    if (op === '>') return delta > 0
    if (op === '<') return delta < 0
    return delta === 0
  })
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
  env = process.env, probe, recipeId, confirmRecipe = false, dryRun = false, planSsh = false, sshPlan, sshExec, background = false, artifact,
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

  const sshReview = planSsh || sshPlan != null
  if ((artifact != null && !background) || (background && !sshReview)) {
    throw new BundleError('BUNDLE_PLAN_INVALID', 'Background execution requires SSH review')
  }
  if (sshReview && (dryRun || !recipeId || selected.transport !== 'ssh' || workspace.runtime.kind !== 'ssh' ||
      (planSsh ? confirmRecipe || sshPlan != null : confirmRecipe !== true) ||
      spec.slots?.some(slot => slot.consumer === 'recipe.' + recipeId))) {
    throw new BundleError('BUNDLE_PLAN_INVALID', 'Expected an SSH host recipe without credential slots')
  }
  const inspect = probe ?? (selected.transport === 'ssh'
    ? createSshPreflightProbe(selected)
    : context => localProbe(context, env))
  const capabilities = inspect({ workspace, target: selected, runtime: spec.runtime })
  const preflight = checkWorkspaceCompatibility(spec.runtime, capabilities)
  if (capabilities.reachable === false) {
    preflight.missing.push({ field: 'target.reachable', required: capabilities.error || 'Reachable target' })
    preflight.status = 'missing'
  } else if (capabilities.toolVersions) {
    for (const { name, version } of spec.runtime.tools || []) {
      if (!capabilities.tools?.[name] || !version) continue
      const actual = capabilities.toolVersions[name]
      const field = 'runtime.tools.' + name
      if (!actual) preflight.missing.push({ field, required: version })
      else if (!matchesVersion(actual, version)) preflight.incompatible.push({ field, required: version, actual })
    }
    if (preflight.incompatible.length) preflight.status = 'incompatible'
    else if (preflight.missing.length) preflight.status = 'missing'
  }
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
  if (sshReview) {
    report.recipe = sshRecipe({
      home: unidockHome, target: selected, recipe: report.recipe, agent, bundleDigest: review.bundleDigest,
      planId: sshPlan, execFile: sshExec, background, artifact,
    })
  }
  return report
}
