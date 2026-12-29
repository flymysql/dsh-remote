#!/usr/bin/env node
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { formatActivation, setup } from '../adapters/codex.js'
import { startUiServer } from '../ui/server.js'
import {
  callTool, disposeDispatcher, home, inspectBundleDirectory, listRecipeTasks, packBundleDirectory, recipeStatus, remoteRecipeStatus, runBundle, safeCode,
  safeJson, saveBundleBinding, schemaFor, serve, version,
} from '../mcp-server/index.js'

const help = [
  'unidock ' + version + '  •  Portable AgentBundles and shared team sessions',
  'Usage: unidock <command> [options]',
  '  --version | --help',
  '  init [--force]                         Create unidock.yaml',
  '  doctor                                 Check Node, SSH config, home, grants and teams',
  '  pack [--dir DIR] [--out DIR] [--dry-run]   Default output: DIR/.ubundle',
  '  inspect BUNDLE_DIR                     Verify and show agent compatibility',
  '  bind NAME --transport local|ssh --target REF --source PATH [--container ID]',
  '       [--slot ID:PROVIDER:REF ...]      Use ssh-agent, keychain, env or local references only',
  '  run BUNDLE_DIR [--agent codex|claude|dsh] [--target REF] [--source PATH] [--container ID]',
  '      [--recipe ID] [--confirm-recipe] [--dry-run]   Recipes are plan-only by default',
  '      [--plan-ssh | --confirm-recipe --ssh-plan ID]  Review or consume a single-use SSH plan',
  '      [--background [--artifact RELPATH]]  Keep a supervised task and bounded logs on the remote host',
  '  recipe-list [--target ALIAS] [--source DIR] [--status STATE] [--since YYYY-MM-DD] [--limit N] [--offset N]',
  '                                          Offline background SSH tasks, newest first (UTC)',
  '  recipe-status ID [--remote [--tail] [--out FILE] [--cancel]]  Offline unless --remote is specified',
  '  setup codex|claude|cursor|opencode|all [--dry-run|--apply]  Preview or add the local MCP server',
  '  ui [--port PORT] [--open]              Launch the minimalist local live board (127.0.0.1)',
  '  mcp                                    Serve MCP over stdio',
  '',
  'Team commands (SESSION and TASK are the IDs returned by create and task)',
  '  team create --workspace ID --title TEXT [--agent ID --host HOST --role ROLE]',
  '  team join SESSION --agent ID [--host HOST --role ROLE --worktree NAME]',
  '  team list [--workspace ID]',
  '  team status SESSION',
  '  team drivers                           Detect local agent CLIs',
  '  team dispatch SESSION --host codex|claude|opencode|gemini [--agent ID] [--role ROLE]',
  '       [--task TASK] [--prompt TEXT] [--cwd DIR] [--model MODEL] [--timeout SEC] [--bg]',
  '       Defaults to the current directory and 300 seconds (5–900). --bg returns a run ID immediately.',
  '  team runs SESSION [--run RUN]          List runs or show one run with its log tail',
  '  team cancel SESSION RUN                Stop a dispatched worker',
  '  team task SESSION --agent ID --title TEXT [--paths a,b --depends-on TASK,...]',
  '  team claim SESSION TASK --agent ID [--paths a,b --worktree NAME]',
  '  team update SESSION TASK --agent ID --status STATE [--note TEXT --artifacts a,b]',
  '  team handoff SESSION TASK --from ID --to ID --summary TEXT [--ttl-minutes N]',
  '  team post SESSION --from ID --text TEXT [--to ID,... --kind KIND --task-id TASK]',
  '  team inbox SESSION --agent ID [--since-seq N]',
  '  States: open, claimed, in_progress, review, blocked, done, failed',
  '',
  'Use --json for machine-readable output. UNIDOCK_HOME defaults to ~/.unidock.',
].join('\n')

const template = [
  'apiVersion: unidock/v1',
  'kind: AgentBundle',
  'metadata:',
  '  name: my-project',
  '  version: 0.1.0',
  'source:',
  '  project: my-project',
  '  vcs: none',
  'runtime:',
  '  kind: host',
  '  os: ' + ({ darwin: 'darwin', win32: 'windows' }[process.platform] || 'linux'),
  '  arch: ' + (process.arch === 'arm64' ? 'arm64' : 'amd64'),
  '',
].join('\n')

function fail(code = 'INVALID_ARGUMENTS') {
  throw Object.assign(new Error(code), { code })
}

const flag = { type: 'boolean' }
const option = { type: 'string' }
function parse(args, options = {}, min = 0, max = min) {
  const { values, positionals } = parseArgs({ args, options: { ...options, json: flag }, allowPositionals: true })
  if (positionals.length < min || positionals.length > max ||
      Object.values(values).some(v => typeof v === 'string' && !v.trim())) fail()
  return { values, positionals }
}

function doctor() {
  const nodeSupported = Number(process.versions.node.split('.')[0]) >= 22
  let sshConfigReadable = false
  try {
    const file = path.join(homedir(), '.ssh', 'config')
    accessSync(file, constants.R_OK)
    sshConfigReadable = statSync(file).isFile()
  } catch { /* SSH aliases are optional for local sessions. */ }
  let permissions = 'unavailable'
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const st = statSync(home)
    accessSync(home, constants.R_OK | constants.W_OK | constants.X_OK)
    if (st.isDirectory()) permissions = process.platform !== 'win32' && (st.mode & 0o077) ? 'shared' : 'ok'
  } catch { /* Report an inaccessible home without reading any records. */ }
  const available = permissions !== 'unavailable'
  return {
    node: process.version, nodeSupported, sshConfigReadable, home, permissions,
    activeGrants: available ? callTool('handoff_list', {}).grants.length : null,
    teamSessions: available ? callTool('team_list', {}).sessions.length : null,
  }
}

function pack(values) {
  const projectDir = path.resolve(values.dir || '.')
  const outDir = values.out ? path.resolve(values.out) : path.join(projectDir, '.ubundle')
  const dryRun = Boolean(values['dry-run'])
  // The engine replaces its destination recursively. Give it only a private staging path.
  let staging
  try {
    if (!dryRun) {
      mkdirSync(path.dirname(outDir), { recursive: true })
      staging = mkdtempSync(path.join(path.dirname(outDir), '.unidock-'))
    }
    const { bundleDigest, stats, spec } = packBundleDirectory({
      projectDir, outDir: staging && path.join(staging, 'bundle'), dryRun,
    })
    if (!dryRun) {
      const existing = lstatSync(outDir, { throwIfNoEntry: false })
      if (existing && !existing.isDirectory()) fail('EEXIST')
      if (existing && readdirSync(outDir).length) fail('ENOTEMPTY')
      renameSync(path.join(staging, 'bundle'), outDir)
    }
    return { dryRun, outDir: dryRun ? null : outDir, metadata: spec.metadata, bundleDigest, stats }
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true })
  }
}

function formatInspection(info) {
  const { metadata, runtime, bundleDigest, slots, compatibility } = info
  const labels = { dsh: 'DSH', codex: 'Codex', claude: 'Claude' }
  const row = cells => cells.map(cell => cell.padEnd(15)).join('').trimEnd()
  return [
    metadata.name + '@' + metadata.version + '  ' + [runtime.kind, runtime.os, runtime.arch].join('/'),
    'Verified digest: ' + bundleDigest,
    'Required slots: ' + (slots.filter(s => s.required).map(s => s.id + ' (' + s.kind + ', ' + s.consumer + ')').join(', ') || 'none'),
    row(['Agent', ...Object.keys(compatibility.dsh)]),
    ...Object.entries(compatibility).map(([agent, levels]) => row([labels[agent], ...Object.values(levels)])),
  ].join('\n')
}

function bind(name, { transport, target, source, container, slot = [] }) {
  if (!transport || !target || !source) fail()
  const slots = Object.create(null)
  for (const item of slot) {
    const match = /^([^:]+):([^:]+):(.+)$/.exec(item)
    if (!match || Object.hasOwn(slots, match[1])) fail()
    slots[match[1]] = { provider: match[2], ref: match[3] }
  }
  saveBundleBinding(name, { target: { transport, machineRef: target, sourceRoot: source, container }, slots })
  return { bundleName: name, bound: true, slots: Object.keys(slots) }
}

function formatRun(report) {
  const { review, workspace, preflight, slots, disabledRecipes, recipe } = report
  return [
    review.metadata.name + '@' + review.metadata.version + '  ' + report.status.replaceAll('_', ' '),
    '✓ Bundle integrity verified ' + review.bundleDigest,
    'Target: ' + workspace.source.kind + ' ' + workspace.source.machineRef + ' · ' + workspace.source.root,
    ...(preflight.status === 'compatible' ? ['✓ Runtime compatible'] : []),
    ...preflight.missing.map(item => '⚠ Missing ' + item.field + ' (' + item.required + ')'),
    ...preflight.incompatible.map(item => '⚠ Incompatible ' + item.field + ' (need ' + item.required + ', found ' + item.actual + ')'),
    ...slots.map(slot => (slot.bound ? '✓ Bound ' : '⚠ Missing ') + slot.id + ' (' + slot.consumer + ')'),
    ...disabledRecipes.map(id => '⚠ Disabled recipe: ' + id),
    formatActivation(report),
    ...(recipe ? [
      'Recipe ' + recipe.id + ' · cwd ' + recipe.cwd + ' · argv ' + safeJson(recipe.argv),
      ...(recipe.peer ? [
        'SSH peer: ' + safeJson(recipe.peer) + ' · expected exit ' + recipe.expectExit,
        'Plan ' + recipe.planId + ' · sha256:' + recipe.digest + ' · expires ' + new Date(recipe.expiresAt).toISOString(),
      ] : []),
      ...(recipe.background ? ['Remote task · logs retained on host · timeout 1h · artifact ' + (recipe.artifact || 'none')] : []),
      ...(recipe.launchFailed ? ['Command failed to start'] : []),
      recipe.confirmed ? recipe.status + ' (exit ' + (recipe.exitCode ?? 'unavailable') + ', expected ' + recipe.expectExit + ')'
        : 'Plan only · no code executed',
    ] : []),
  ].join('\n')
}

function dispatchWorker(input) {
  process.once('SIGINT', disposeDispatcher)
  process.once('SIGTERM', disposeDispatcher)
  process.once('exit', disposeDispatcher)
  return callTool('team_dispatch', input)
}

// Keep the dispatcher's pipes, timeout and final record writer alive after --bg returns.
function dispatchInBackground(input) {
  return new Promise((resolve, reject) => {
    const worker = fork(process.argv[1], ['--dispatch-worker'], { detached: true, stdio: 'ignore', execArgv: [] })
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('Dispatch worker exited before startup')))
    worker.once('message', ({ result, code }) => {
      worker.unref()
      if (code) reject(Object.assign(new Error(code), { code }))
      else resolve(result)
    })
    worker.send(input)
  })
}

function teamCommand([action, ...args]) {
  const actions = {
    task: 'task_create', claim: 'task_claim', update: 'task_update',
    runs: 'dispatch_status', cancel: 'dispatch_cancel',
  }
  const tool = 'team_' + (actions[action] || action)
  const schema = schemaFor(tool)
  if (!schema) fail()
  const fields = { ...schema.properties, ...schema.properties.creator?.properties }
  delete fields.creator
  const options = {}
  const keys = new Map()
  for (const key of Object.keys(fields)) {
    const flagName = key.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase())
    keys.set(flagName, key)
  }
  const aliases = {
    workspace: 'workspaceId', session: 'sessionId', task: 'taskId',
    run: 'runId', bg: 'background', timeout: 'timeoutSec',
    agent: fields.actorId ? 'actorId' : 'agentId', from: 'fromAgentId', to: 'toAgentId',
    paths: fields.targetPaths ? 'targetPaths' : 'claimedPaths',
  }
  for (const [alias, key] of Object.entries(aliases)) if (Object.hasOwn(fields, key)) keys.set(alias, key)
  for (const [arg, key] of keys) options[arg] = fields[key].type === 'boolean' ? flag : option
  const ids = ['sessionId', 'taskId', 'runId'].filter(key => schema.required.includes(key))
  const { values, positionals } = parse(args, options, 0, ids.length)
  const input = {}
  for (const [arg, value] of Object.entries(values)) {
    if (arg === 'json') continue
    const key = keys.get(arg)
    if (Object.hasOwn(input, key)) fail()
    switch (fields[key].type) {
      case 'array': input[key] = value.split(',').map(item => item.trim()); break
      case 'integer': input[key] = Number(value); break
      case 'object':
        try { input[key] = JSON.parse(value) } catch { fail() }
        break
      default: input[key] = value
    }
  }
  for (const key of ids) if (!input[key] && positionals.length) input[key] = positionals.shift()
  if (positionals.length) fail()
  if (action === 'create') {
    for (const key of Object.keys(schema.properties.creator.properties)) {
      if (!Object.hasOwn(input, key)) continue
      input.creator ||= { role: 'coordinator' }
      input.creator[key] = input[key]
      delete input[key]
    }
  }
  if (tool === 'team_dispatch') return input.background ? dispatchInBackground(input) : dispatchWorker(input)
  return callTool(tool, input)
}

const [command, ...args] = process.argv.slice(2)
const json = args.includes('--json')
function output(result, display) {
  console.log(json ? safeJson(result) : display ?? safeJson(result, 2))
}

async function main() {
  switch (command) {
    case undefined:
    case '--help':
    case '-h': return console.log(help)
    case '--version':
    case '-v': return console.log(version)
    case 'init': {
      const { values } = parse(args, { force: flag })
      const file = path.resolve('unidock.yaml')
      if (values.force && lstatSync(file, { throwIfNoEntry: false })) {
        if (!lstatSync(file).isFile()) fail('EEXIST')
        const tmp = mkdtempSync(path.resolve('.unidock-init-'))
        try {
          writeFileSync(path.join(tmp, 'template'), template)
          renameSync(path.join(tmp, 'template'), file)
        } finally { rmSync(tmp, { recursive: true, force: true }) }
      } else writeFileSync(file, template, { flag: 'wx' })
      return output({ file }, 'Created unidock.yaml')
    }
    case 'doctor': {
      parse(args)
      const info = doctor()
      if (!info.nodeSupported || info.permissions === 'unavailable') process.exitCode = 6
      return output(info, [
        'Node ' + info.node + (info.nodeSupported ? ' (supported)' : ' (requires >=22)'),
        'SSH config: ' + (info.sshConfigReadable ? 'readable' : 'missing or unreadable (optional)'),
        'UNIDOCK_HOME: ' + info.home + ' (' + info.permissions + ')',
        'Active grants: ' + info.activeGrants, 'Team sessions: ' + info.teamSessions,
      ].join('\n'))
    }
    case 'pack': {
      const { values } = parse(args, { dir: option, out: option, 'dry-run': flag })
      const result = pack(values)
      return output(result, (result.dryRun ? 'Dry run' : 'Packed ' + result.outDir) + '\n' + result.bundleDigest)
    }
    case 'inspect': {
      const { positionals } = parse(args, {}, 1)
      if (!statSync(positionals[0]).isDirectory()) fail('ENOTDIR')
      const info = inspectBundleDirectory(positionals[0])
      return output(info, formatInspection(info))
    }
    case 'bind': {
      const { positionals, values } = parse(args, {
        transport: option, target: option, source: option, container: option, slot: { ...option, multiple: true },
      }, 1)
      const result = bind(positionals[0], values)
      return output(result, 'Bound ' + result.bundleName + ' (' + result.slots.length + ' slot references)')
    }
    case 'recipe-list': {
      const { values } = parse(args, { target: option, source: option, status: option, since: option, limit: option, offset: option })
      const { target, source, status, since, limit, offset } = values
      if ([limit, offset].some(v => v !== undefined && !/^\d+$/.test(v))) fail()
      const start = since === undefined ? 0 : Date.parse(since + 'T00:00:00Z')
      if (!Number.isFinite(start) || (since && new Date(start).toISOString().slice(0, 10) !== since)) fail()
      const result = listRecipeTasks({ target, source, status: status?.toUpperCase(), since: start,
        limit: limit === undefined ? undefined : Number(limit), offset: Number(offset ?? 0) })
      return output(result, [
        'Offline SSH tasks: ' + result.tasks.length + ' of ' + result.total + ' · skipped ' + result.skipped,
        ...result.tasks.map(t => [new Date(t.createdAt).toISOString(), t.planId, t.status,
          t.target, t.source, t.recipeId, t.exitCode == null ? null : 'exit ' + t.exitCode,
          t.observedAt == null ? 'observation time unknown' : 'observed ' + new Date(t.observedAt).toISOString(),
        ].filter(Boolean).join(' · ')),
        'Refresh one task with unidock recipe-status ID --remote',
      ].join('\n'))
    }
    case 'recipe-status': {
      const { positionals, values } = parse(args, { remote: flag, tail: flag, out: option, cancel: flag }, 1)
      if (!values.remote && (values.cancel || values.tail || values.out != null)) fail()
      const result = values.remote ? remoteRecipeStatus(positionals[0], values) : recipeStatus(positionals[0])
      if (values.remote && (['FAILED', 'UNCONFIRMED', 'TARGET_CHANGED', 'TIMED_OUT', 'CANCELLED'].includes(result.status) ||
          (values.out && !result.artifact?.saved))) process.exitCode = 1
      return output(result, [result.planId + ' ' + result.status + ' · exit ' + (result.exitCode ?? 'unavailable'),
        result.launchFailed && 'Command failed to start', result.artifact && safeJson(result.artifact), result.tail].filter(Boolean).join('\n'))
    }
    case 'run': {
      const { positionals, values } = parse(args, {
        agent: option, target: option, source: option, container: option, recipe: option,
        'confirm-recipe': flag, 'dry-run': flag, 'plan-ssh': flag, 'ssh-plan': option, background: flag, artifact: option,
      }, 1)
      if (values['confirm-recipe'] && !values.recipe) fail()
      const report = runBundle({
        bundleDir: positionals[0], agent: values.agent, target: values.target, sourceRoot: values.source,
        background: values.background, artifact: values.artifact, planSsh: values['plan-ssh'], sshPlan: values['ssh-plan'],
        container: values.container, recipeId: values.recipe, confirmRecipe: values['confirm-recipe'], dryRun: values['dry-run'],
      })
      if ((values['plan-ssh'] && !report.recipe?.planId) || (report.recipe?.verified === false && report.recipe.status !== 'RUNNING') ||
          (values['confirm-recipe'] && !report.dryRun && !report.recipe.confirmed)) {
        process.exitCode = 1
      }
      return output(report, formatRun(report))
    }
    case 'setup': {
      const { positionals, values } = parse(args, { apply: flag, 'dry-run': flag }, 1)
      if (values.apply && values['dry-run']) fail()
      const result = setup(positionals[0], values.apply)
      if (Array.isArray(result.results)) {
        const lines = result.results.map(r => {
          if (r.error) return '✗ ' + r.client + ': ' + r.error
          const st = r.applied ? 'Updated' : r.changed ? 'Preview (use --apply)' : 'Already configured'
          return '✓ ' + r.client + ' · ' + st + ' · ' + r.file
        })
        return output(result, lines.join('\n') + (result.preview ? '\n' + result.preview : ''))
      }
      const label = result.applied ? 'Updated' : result.changed ? 'Preview (use --apply to write)' : 'Already configured'
      return output(result, label + ' ' + result.file + '\n' + result.preview)
    }
    case 'ui': {
      const { values } = parse(args, { port: option, open: flag })
      const requestedPort = values.port === undefined ? 0 : Number(values.port)
      if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) fail()
      const ui = await startUiServer({ unidockHome: home, port: requestedPort, version })
      const shutdown = () => { void ui.close().then(() => process.exit(0)) }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
      if (values.open) {
        const opener = process.platform === 'darwin' ? ['open', [ui.url]]
          : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', ui.url]]
            : ['xdg-open', [ui.url]]
        try {
          const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', shell: false })
          child.unref()
        } catch {}
      }
      console.log(json ? safeJson({ url: ui.url, port: ui.port, unidockHome: home }) : 'Unidock Live Board: ' + ui.url + ' (Ctrl+C to stop)')
      await new Promise(() => {})
      return
    }
    case 'team': {
      if (args.includes('--help') || args.includes('-h')) return console.log(help)
      const result = await teamCommand(args)
      if (result.background === false && result.run.status !== 'completed') process.exitCode = 1
      return output(result)
    }
    case '--dispatch-worker': {
      if (!process.send) fail()
      const [input] = await once(process, 'message')
      try {
        const result = await dispatchWorker(input)
        process.send({ result })
      } catch (err) {
        process.send({ code: safeCode(err) })
      } finally {
        process.disconnect()
      }
      return
    }
    case 'mcp':
      if (args.length) fail()
      return serve()
    default: fail()
  }
}

try {
  await main()
} catch (err) {
  const code = safeCode(err)
  const exits = {
    BUNDLE_SENSITIVE_CONTENT: 3, BUNDLE_INTEGRITY_FAILED: 4,
    BUNDLE_VERSION_UNSUPPORTED: 5, BUNDLE_ASSET_MISMATCH: command === 'inspect' ? 4 : 6,
  }
  const exit = exits[code] ?? (/^(BUNDLE_|ERR_PARSE_ARGS_|INVALID_|COLLAB_|DISPATCH_|CONFIG_|CLAIM_)/.test(code) ? 2 : 6)
  const hints = {
    BUNDLE_BINDING_INVALID: 'Check the target and slot provider references. Never supply credential values.',
    BUNDLE_PLAN_INVALID: 'Check recipe-status first. Use --plan-ssh on an SSH host with an absolute directory and no recipe slots.',
    BUNDLE_SLOT_MISSING: 'Recipe disabled. Bind the missing slot with unidock bind.',
    BUNDLE_RECIPE_NOT_FOUND: 'Check available recipes with unidock inspect --json.',
    CONFIG_CONFLICT: 'Existing configuration is ambiguous or conflicts with unidock. No changes written.',
    ENOTEMPTY: 'Output directory is not empty. Choose a new --out directory.',
    EEXIST: command === 'init' ? 'unidock.yaml exists. Use --force to replace it.' : 'Destination already exists.',
    CLAIM_CONFLICT: 'Check team status for the owner or use a separate worktree.',
    COLLAB_DEPENDENCY_PENDING: 'Complete the upstream tasks before claiming this task.',
    COLLAB_SECRET_REJECTED: 'Remove credential-like material before sharing.',
    DISPATCH_DRIVER_UNAVAILABLE: 'Check installed agents with unidock team drivers.',
    DISPATCH_INVALID_CWD: 'Choose an existing working directory with --cwd.',
    DISPATCH_NOT_FOUND: 'Check the session and run IDs with unidock team runs.',
  }
  if (err.artifactWrite) {
    const { status, exitCode, artifact } = err.outcome
    const message = 'Cannot save artifact. Check the directory and retry --out with a new file.'
    console.error(json ? JSON.stringify({ code, message, status, exitCode, verified: status === 'VERIFIED',
      artifact: { ...artifact, saved: false } }) : status + ' · ' + code + ' · ' + message)
    process.exitCode = 6
  } else {
    const message = hints[code] ?? {
      2: 'Check the input schema or command arguments (--help).',
      3: 'Bundle rejected by the portable content policy.',
      4: 'Bundle integrity check failed.',
      5: 'Unsupported bundle version. Expected unidock/v1.',
      6: 'Check file paths and permissions.',
    }[exit]
    console.error(json ? JSON.stringify({ code, message }) : code + ': ' + message)
    process.exitCode = exit
  }
}
