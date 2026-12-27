import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseDocument } from 'yaml'

const server = { command: 'unidock', args: ['mcp'] }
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

function addClaude(source) {
  let config
  try { config = JSON.parse(source) } catch { conflict() }
  const isObject = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!isObject(config)) conflict()
  // Locate the target object by source offset, so unrelated formatting, escapes and
  // large integer literals survive byte-for-byte. Reject duplicate keys.
  const doc = parseDocument(source, { schema: 'json', uniqueKeys: true })
  if (doc.errors.length) conflict()
  const hasServers = Object.hasOwn(config, 'mcpServers')
  if (hasServers && !isObject(config.mcpServers)) conflict()
  if (hasServers && Object.hasOwn(config.mcpServers, 'unidock')) {
    const existing = config.mcpServers.unidock
    if (existing?.command === server.command && JSON.stringify(existing.args) === JSON.stringify(server.args)) return source
    conflict()
  }
  const target = hasServers ? doc.get('mcpServers', true) : doc.contents
  const start = target?.range?.[0]
  if (source[start] !== '{') conflict()
  const addition = hasServers ? { unidock: server } : { mcpServers: { unidock: server } }
  const field = JSON.stringify(addition).slice(1, -1)
  return source.slice(0, start + 1) + field + (target.items.length ? ',' : '') + source.slice(start + 1)
}

// Replace only a regular file that still matches the preview. Never follow a config symlink.
export function setup(client, apply = false) {
  const codex = client === 'codex'
  if (!codex && client !== 'claude') throw Object.assign(new Error('Unknown client'), { code: 'INVALID_ARGUMENTS' })
  const file = codex
    ? path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'config.toml')
    : path.resolve('.mcp.json')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) conflict()
  const source = stat ? readFileSync(file, 'utf8') : codex ? '' : '{}'
  const next = codex ? addCodex(source) : addClaude(source)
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
    preview: changed ? (codex ? toml : JSON.stringify({ mcpServers: { unidock: server } }, null, 2)) : '',
  }
}
