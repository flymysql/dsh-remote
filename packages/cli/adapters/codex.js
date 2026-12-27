import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument } from 'yaml'

const mcpServers = { key: 'mcpServers', server: { command: 'unidock', args: ['mcp'] } }
const openCode = { key: 'mcp', server: { type: 'local', command: ['unidock', 'mcp'], enabled: true } }
const toml = '[mcp_servers.unidock]\ncommand = "unidock"\nargs = ["mcp"]\n'

// Show the isolated context explicitly. Setup files and project instructions
// are never changed by activation.
export function formatActivation({ agent, instanceDir, review, dryRun }) {
  const client = { codex: 'Codex', claude: 'Claude', dsh: 'DSH' }[agent]
  const levels = review.compatibility[agent]
  const assets = Object.entries(review.assets)
    .filter(([, ids]) => ids.length)
    .map(([bucket, ids]) => ids.length + ' ' + bucket + ' (' + levels[bucket] + ')')
  return [
    [client, ...assets].join(' · '),
    instanceDir ? '✓ Instance: ' + instanceDir : dryRun ? 'Dry run · no instance created' : '⚠ Activation blocked',
  ].join('\n')
}

function conflict() {
  throw Object.assign(new Error('Check the existing MCP configuration.'), { code: 'CONFIG_CONFLICT' })
}

function addCodex(source) {
  // Only append a fresh table. Leave custom entries and ambiguous inline tables alone.
  if (('\n' + source.replaceAll('\r\n', '\n')).includes('\n' + toml)) return source
  if (/^(?!\s*#).*?\bmcp_servers\b.*\bunidock\b|^\s*["']?mcp_servers["']?\s*=|^\s*["']?unidock["']?\s*=/im.test(source)
    || source.includes('"""') || source.includes("'''")) conflict()
  return source + (source && !source.endsWith('\n') ? '\n' : '') + toml
}

function addJson(source, key, server) {
  let config
  try { config = JSON.parse(source) } catch { conflict() }
  const isObject = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!isObject(config)) conflict()
  // Locate the target object by source offset, so unrelated formatting, escapes and
  // large integer literals survive byte-for-byte. Reject duplicate keys.
  const doc = parseDocument(source, { schema: 'json', uniqueKeys: true })
  if (doc.errors.length) conflict()
  const hasServers = Object.hasOwn(config, key)
  if (hasServers && !isObject(config[key])) conflict()
  if (hasServers && Object.hasOwn(config[key], 'unidock')) {
    const existing = config[key].unidock
    if (Object.entries(server).every(([field, value]) => isDeepStrictEqual(existing?.[field], value))) return source
    conflict()
  }
  const target = hasServers ? doc.get(key, true) : doc.contents
  const start = target?.range?.[0]
  if (source[start] !== '{') conflict()
  const addition = hasServers ? { unidock: server } : { [key]: { unidock: server } }
  const field = JSON.stringify(addition).slice(1, -1)
  return source.slice(0, start + 1) + field + (target.items.length ? ',' : '') + source.slice(start + 1)
}

function configFile(client) {
  switch (client) {
    case 'codex': return path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'config.toml')
    case 'claude': return path.resolve('.mcp.json')
    case 'cursor': return path.resolve(process.env.CURSOR_HOME || path.join(homedir(), '.cursor'), 'mcp.json')
    case 'opencode': return path.resolve(process.env.OPENCODE_CONFIG_DIR || path.join(homedir(), '.config', 'opencode'), 'opencode.json')
    default: throw Object.assign(new Error('Unknown client'), { code: 'INVALID_ARGUMENTS' })
  }
}

function setupAll(apply) {
  const detected = ['codex', 'claude', 'cursor', 'opencode'].filter(client => {
    const file = configFile(client)
    // Claude's project directory always exists. Only .mcp.json indicates a configured project.
    if (client === 'claude') return lstatSync(file, { throwIfNoEntry: false })
    return statSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory()
  })
  const clients = detected.length ? detected : ['codex', 'claude']
  const results = clients.map(client => {
    try {
      return { client, ...setup(client, apply) }
    } catch (err) {
      if (err.code !== 'CONFIG_CONFLICT') throw err
      return { client, error: err.code }
    }
  })
  return {
    client: 'all', results,
    changed: results.some(r => r.changed),
    applied: results.some(r => r.applied),
    preview: results.filter(r => r.preview).map(r => r.client + '\n' + r.preview).join('\n'),
  }
}

// Replace only a regular file that still matches the preview. Never follow a config symlink.
export function setup(client, apply = false) {
  if (client === 'all') return setupAll(apply)
  const file = configFile(client)
  const codex = client === 'codex'
  const { key, server } = client === 'opencode' ? openCode : mcpServers
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) conflict()
  const source = stat ? readFileSync(file, 'utf8') : codex ? '' : '{}'
  const next = codex ? addCodex(source) : addJson(source, key, server)
  const changed = source !== next
  if (apply && changed) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const options = { mode: 0o600, flag: 'wx' }
    if (!stat) writeFileSync(file, next, options)
    else {
      const tmp = file + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(tmp, next, options)
        if (!lstatSync(file).isFile() || readFileSync(file, 'utf8') !== source) conflict()
        renameSync(tmp, file)
      } finally { rmSync(tmp, { force: true }) }
    }
  }
  return {
    file, changed, applied: apply && changed,
    preview: changed ? (codex ? toml : JSON.stringify({ [key]: { unidock: server } }, null, 2)) : '',
  }
}
