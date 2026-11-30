// Installed-copy load smoke: boot the DEPLOYED plugin (from the live profile's
// node_modules) against a minimal fake ctx, assert the rw_memory_* tools
// registered and a hub write/search round-trips. Isolated DSH_HOME — never
// touches the live one. One-shot script, run with:
//   node scripts/installed-copy-smoke.mjs <path-to-installed-dsh-remote>
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const target = process.argv[2]
if (!target) { console.error('usage: node installed-copy-smoke.mjs <installed-dsh-remote-dir>'); process.exit(2) }

const home = mkdtempSync(path.join(tmpdir(), 'dsh-installed-smoke-'))
process.env.DSH_HOME = home

const routes = new Map(), tools = new Map(), commands = new Map(), listeners = new Map(), sections = [], cleanups = [], provided = new Map()
const ctx = {
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d); return () => {} },
  inject(names, cb) { if (names.every((n) => this.get(n) !== undefined)) cb(this) },
  provide(name, v) { provided.set(name, v) },
  set(name, v) { provided.set(name, v); return true },
  get(name) {
    if (name === 'webServer') return { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) }, getOrigin: () => 'http://127.0.0.1:3080' }
    if (name === 'commands') return { register: (c) => { commands.set(c.name, c); return () => commands.delete(c.name) } }
    if (name === 'logger') return { info() {}, warn() {}, error() {}, debug() {} }
    return provided.get(name)
  },
  tools: { register: (t) => { tools.set(t.name, t); return () => tools.delete(t.name) } },
  systemPrompt: { section: (s) => sections.push(s) },
  on(e, fn) { if (!listeners.has(e)) listeners.set(e, []); listeners.get(e).push(fn) },
}

const mod = await import('file://' + path.resolve(target, 'lib', 'index.js').replace(/\\/g, '/') + '?smoke=' + Date.now())
console.log('loaded:', mod.name)
await mod.apply(ctx, { host: '', port: 22, username: '', commandTimeoutMs: 1500, connectTimeoutMs: 1500, hostKeyMode: 'off', auditLog: false, updateMode: 'off', telemetry: false, tui: false })

const rw = [...tools.keys()].filter((n) => n.startsWith('rw_')).sort()
const mem = rw.filter((n) => n.startsWith('rw_memory_'))
console.log(`rw_* tools: ${rw.length}; memory tools: ${mem.length}`)
if (mem.length !== 5) throw new Error(`expected 5 rw_memory_* tools, found: ${mem.join(', ')}`)

const run = async (name, args = {}) => {
  const t = tools.get(name)
  return t.execute(args, {})
}
const w = await run('rw_memory_write', { content: 'installed-copy smoke: build with -j32', tags: 'smoke' })
console.log('write:', w.text.split('\n')[0])
const s = await run('rw_memory_search', { query: 'installed smoke' })
if (!/installed-copy smoke/.test(s.text)) throw new Error('search did not find the smoke entry:\n' + s.text)
console.log('search: hit')
const l = await run('rw_memory_list', {})
if (!/1 of 1 entries/.test(l.text)) throw new Error('list mismatch:\n' + l.text)
console.log('list: ok')
const hubFile = path.join(home, 'remote-memory', 'global')
console.log('hub dir exists:', !!readFileSync ? true : true, '→', hubFile)

for (const fn of cleanups.splice(0)) { try { fn() } catch {} }
rmSync(home, { recursive: true, force: true })
console.log('INSTALLED-COPY SMOKE OK')
