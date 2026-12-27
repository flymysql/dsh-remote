#!/usr/bin/env node
import {
  accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { setup } from '../adapters/codex.js'
import {
  callTool, home, inspectBundleDirectory, packBundleDirectory, safeCode, safeJson, schemaFor, serve, version,
} from '../mcp-server/index.js'

const help = [
  'unidock ' + version + '  •  Portable AgentBundles and shared team sessions',
  'Usage: unidock <command> [options]',
  '  --version | --help',
  '  init [--force]                         Create unidock.yaml',
  '  doctor                                 Check Node, SSH config, home, grants and teams',
  '  pack [--dir DIR] [--out DIR] [--dry-run]   Default output: DIR/.ubundle',
  '  inspect BUNDLE_DIR                     Verify and show agent compatibility',
  '  setup codex|claude [--dry-run|--apply] Preview or add the local MCP server',
  '  mcp                                    Serve MCP over stdio',
  '',
  'Team commands (SESSION and TASK are the IDs returned by create and task)',
  '  team create --workspace ID --title TEXT [--agent ID --host HOST --role ROLE]',
  '  team join SESSION --agent ID [--host HOST --role ROLE --worktree NAME]',
  '  team list [--workspace ID]',
  '  team status SESSION',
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

function teamCommand([action, ...args]) {
  const tool = ['task', 'claim', 'update'].includes(action)
    ? 'team_task_' + (action === 'task' ? 'create' : action) : 'team_' + action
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
    agent: fields.actorId ? 'actorId' : 'agentId', from: 'fromAgentId', to: 'toAgentId',
    paths: fields.targetPaths ? 'targetPaths' : 'claimedPaths',
  }
  for (const [alias, key] of Object.entries(aliases)) if (Object.hasOwn(fields, key)) keys.set(alias, key)
  for (const key of keys.keys()) options[key] = option
  const ids = ['sessionId', 'taskId'].filter(key => schema.required.includes(key))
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
    case 'setup': {
      const { positionals, values } = parse(args, { apply: flag, 'dry-run': flag }, 1)
      if (values.apply && values['dry-run']) fail()
      const result = setup(positionals[0], values.apply)
      const label = result.applied ? 'Updated' : result.changed ? 'Preview (use --apply to write)' : 'Already configured'
      return output(result, label + ' ' + result.file + '\n' + result.preview)
    }
    case 'team': return output(teamCommand(args))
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
  const exit = exits[code] ?? (/^(BUNDLE_|ERR_PARSE_ARGS_|INVALID_|COLLAB_|CONFIG_|CLAIM_)/.test(code) ? 2 : 6)
  const hints = {
    CONFIG_CONFLICT: 'Existing configuration is ambiguous or conflicts with unidock. No changes written.',
    ENOTEMPTY: 'Output directory is not empty. Choose a new --out directory.',
    EEXIST: command === 'init' ? 'unidock.yaml exists. Use --force to replace it.' : 'Destination already exists.',
    CLAIM_CONFLICT: 'Check team status for the owner or use a separate worktree.',
    COLLAB_DEPENDENCY_PENDING: 'Complete the upstream tasks before claiming this task.',
    COLLAB_SECRET_REJECTED: 'Remove credential-like material before sharing.',
  }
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
