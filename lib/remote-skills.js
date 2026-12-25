// dsh-remote — discover project skills on the REMOTE workspace (issue #120).
//
// The core filesystem skill provider scans the LOCAL MIRROR. This provider
// supplements it with the authoritative remote roots, so a mirror does not have
// to be synced before `.dsh/skills` / `.agents/skills` can be discovered and
// loaded. Local sessions return no candidates and keep the core behavior.

import { parse as parseYaml } from 'yaml'
import { joinRemotePath, joinRemoteRel, normalizeRemotePath, relPathUnder, toDisplayPath } from './paths.js'

export const REMOTE_SKILL_PROVIDER = 'dsh-remote'
// A synced mirror is a COPY. Prefer the remote candidate over the local
// filesystem provider's same-named copy (core ranks 100/200), while preserving
// .dsh > .agents and runtime/user precedence.
const DSH_RANK = 90
const AGENTS_RANK = 190
const MAX_ENTRIES_PER_ROOT = 200
const MAX_SKILL_BYTES = 256 * 1024
const DEFAULT_REFRESH_MS = 5 * 60 * 1000
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const ROOTS = [
  { suffix: '.dsh/skills', source: 'project-dsh', rank: DSH_RANK },
  { suffix: '.agents/skills', source: 'project-agents', rank: AGENTS_RANK },
]

/** HOME-level roots sort after project roots but before the local mirror's
 * stale copies. Absolute custom roots are explicit opt-in only. */
function userRoots(home, dirs) {
  const roots = []
  for (const [index, raw] of dirs.entries()) {
    const dir = String(raw || '').trim()
    if (!dir) continue
    const absolute = absoluteRemoteDir(dir)
    // A relative entry is HOME-confined, and without a resolved HOME there is
    // no base to join it to. Joining '' would scan the entry relative to the
    // remote root, so it is skipped instead (issue #578).
    if (!absolute && !home) continue
    const root = absolute ? absolute : joinRemoteRel(home, dir)
    // Relative entries are HOME-confined. An absolute custom root is an
    // explicit opt-in; a relative `..` escape is silently skipped, never
    // scanned as if it were part of the user's skill tree.
    if (!absolute && relPathUnder(home, root) === null) continue
    const isDefaultDsh = dir === '.dsh/skills'
    const isDefaultAgents = dir === '.agents/skills'
    roots.push({
      root,
      source: isDefaultDsh ? 'user-dsh' : isDefaultAgents ? 'user-agents' : 'user-custom',
      rank: isDefaultDsh ? 380 : isDefaultAgents ? 480 : 480 + 100 * (index + 1),
    })
  }
  return roots
}

function absoluteRemoteDir(value) {
  const p = String(value || '').trim()
  if (!p || p === '/' || p.includes('\0')) return ''
  // normalizeRemotePath() intentionally makes every relative path absolute,
  // so absoluteness must be decided from the ORIGINAL spelling, not from its
  // normalized result (otherwise `../outside` would look like an opt-in root).
  const windowsDrive = p.length > 2 && p[1] === ':' && (p[2] === '/' || p.charCodeAt(2) === 92)
  const unc = p.startsWith(String.fromCharCode(92, 92))
  if (!p.startsWith('/') && !windowsDrive && !unc) return ''
  const normalized = normalizeRemotePath(p)
  if (normalized === '/' || normalized === String.fromCharCode(92)) return ''
  return normalized
}

/**
 * The command that reports the login user's HOME. A Windows remote probes
 * natively: cmd.exe/PowerShell cannot run printf, and a persistent PowerShell
 * runspace only understands PowerShell (issue #578).
 */
function homeProbeCommand(pool, windows) {
  if (!windows) return 'printf \'%s\\n\' "$HOME"'
  if (pool.config && pool.config.persistentPowerShell) return '$env:USERPROFILE'
  if (pool.gitBashPath) return 'printf \'%s\\n\' "$HOME"'
  return pool.defaultShell === 'powershell' ? '$env:USERPROFILE' : 'echo %USERPROFILE%'
}

/**
 * Normalize a probed HOME for the SFTP side. A Git Bash login shell reports
 * the mount form /c/Users/<user>, which Win32-OpenSSH's SFTP reads as a
 * literal c: directory and cannot resolve; the drive form it understands is
 * /C:/Users/<user>, and toDisplayPath() bridges the two (issue #578).
 */
function remoteHomeFor(windows, raw) {
  const value = String(raw || '').trim()
  if (!windows || !value) return value
  // /c/... is the Git Bash mount form; /C:/... is already the SFTP drive form.
  if (/^\/[a-zA-Z](\/|$)/.test(value)) return toDisplayPath(value, 'windows')
  return value
}

function throwIfAborted(signal) {
  if (!signal || signal.aborted !== true) return
  throw signal.reason || Object.assign(new Error('remote skill discovery aborted'), { name: 'AbortError' })
}

function isMissing(error) {
  return /no such file|not found|does not exist|enoent|not directory|enotdir/i.test(String((error && error.message) || error))
}

function parseBoolean(data, key) {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') switch (value.toLowerCase()) {
    case 'true': case 'yes': case 'on': return true
    case 'false': case 'no': case 'off': return false
  }
  throw new TypeError(`frontmatter field "${key}" must be a boolean`)
}

function invocationOf(data) {
  // Match dsh-skill-filesystem exactly, including rejection of legacy keys.
  for (const [legacy, canonical] of [
    ['disableModelInvocation', 'disable-model-invocation'],
    ['modelInvocable', 'disable-model-invocation'],
    ['userInvocable', 'user-invocable'],
  ]) {
    if (Object.hasOwn(data, legacy)) throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
  }
  return {
    modelInvocable: parseBoolean(data, 'disable-model-invocation') !== true,
    userInvocable: parseBoolean(data, 'user-invocable') !== false,
  }
}

/** Parse the core's YAML-frontmatter shape, including CRLF files. */
export function parseRemoteSkill(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '')
  const firstLineEnd = text.indexOf('\n')
  if (firstLineEnd < 0 || text.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  const start = firstLineEnd + 1
  let closing = null
  for (let lineStart = start; lineStart <= text.length;) {
    const nextNewline = text.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? text.length : nextNewline
    if (text.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      closing = { start: lineStart, bodyStart: nextNewline < 0 ? text.length : nextNewline + 1 }
      break
    }
    if (nextNewline < 0) break
    lineStart = nextNewline + 1
  }
  if (!closing) return undefined
  const data = parseYaml(text.slice(start, closing.start))
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  if (typeof data.name !== 'string' || !SKILL_NAME.test(data.name)) return undefined
  if (typeof data.description !== 'string' || data.description.length === 0) return undefined
  // Invocation errors are deliberately fatal to this FILE, not the whole scan.
  const invocation = invocationOf(data)
  return {
    name: data.name,
    description: data.description,
    ...(typeof data.whenToUse === 'string' && data.whenToUse.length > 0 ? { whenToUse: data.whenToUse } : {}),
    invocation,
    ...(data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata) ? { metadata: data.metadata } : {}),
    content: text.slice(closing.bodyStart).trim(),
  }
}

function resourceBase(directory) {
  return {
    kind: 'opaque',
    description: `Remote workspace directory: ${directory}. Resolve/read adjacent resources with rw_list_dir / rw_read_file using remote paths relative to this directory; do not use local filesystem tools on this path.`,
  }
}

/**
 * Create the remote provider. Dependencies are injected to keep this module
 * testable without a live DSH composition.
 */
export function createRemoteSkillProvider(control, {
  resolveBinding,
  poolForMachine,
  logger,
  refreshMs = DEFAULT_REFRESH_MS,
  maxEntriesPerRoot = MAX_ENTRIES_PER_ROOT,
  maxSkillBytes = MAX_SKILL_BYTES,
  remoteUserSkillDirs = ['.dsh/skills', '.agents/skills'],
} = {}) {
  let disposed = false
  let timer = null
  const warn = (message) => {
    try { if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-remote] ${message}`) } catch { /* logging only */ }
  }
  const invalidate = () => {
    if (disposed) return
    try { control.invalidate() } catch { /* a replaced registration owns no cache */ }
  }
  const armRefresh = () => {
    if (disposed || timer || !Number.isFinite(refreshMs) || refreshMs <= 0) return
    timer = setInterval(() => {
      // No SFTP work here: the next normal skill lookup decides what to read.
      if (!disposed) invalidate()
    }, refreshMs)
    if (typeof timer.unref === 'function') timer.unref()
  }
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (timer) clearInterval(timer)
    timer = null
  }
  if (control && control.signal && typeof control.signal.addEventListener === 'function') {
    control.signal.addEventListener('abort', dispose, { once: true })
  }

  // One HOME lookup per machine/pool, never per root. Only a POSITIVE result
  // is cached: caching a cancelled or transiently failing probe as '' disabled
  // every user skill root for that pool permanently (issue #578).
  const homeCache = new WeakMap()
  async function resolveHome(pool, binding, signal) {
    if (homeCache.has(pool)) return homeCache.get(pool)
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    if (typeof pool.detect === 'function') {
      try { await pool.detect() } catch { /* an unanswering host stays unknown */ }
    }
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    const windows = pool.platform === 'windows'
    let home = ''
    const chunks = []
    try {
      const result = await pool.exec(homeProbeCommand(pool, windows), {
        timeoutMs: 10000,
        signal,
        onData: (channel, chunk) => { if (channel === 'stdout') chunks.push(Buffer.from(chunk)) },
      })
      // Real SSH pools resolve with `{ code: -1, signal: 'ABORTED' }` instead
      // of throwing when aborted; re-check before falling back to SFTP probes.
      throwIfAborted(control && control.signal)
      throwIfAborted(signal)
      // Some pool adapters return an empty buffered stdout; the stream is the
      // authoritative copy in that case (issue #349).
      const streamed = Buffer.concat(chunks).toString('utf8')
      const output = streamed || String(result.stdout || '')
      home = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
    } catch (error) {
      // Cancellation is a host-connection fact, not a HOME fact: rethrow it
      // here (the catch would otherwise swallow it) and leave the cache alone.
      throwIfAborted(control && control.signal)
      throwIfAborted(signal)
      /* fall through to the login-user directory probes */
    }
    home = remoteHomeFor(windows, home)
    if (!absoluteRemoteDir(home)) {
      const username = String(binding.machine.username || pool.config?.username || '')
      const candidates = windows
        ? [`C:/Users/${username}`]
        : username === 'root' ? ['/root', `/home/${username}`] : [`/home/${username}`, `/Users/${username}`]
      for (const candidate of candidates) {
        throwIfAborted(control && control.signal)
        throwIfAborted(signal)
        if (!username || !absoluteRemoteDir(candidate)) continue
        try {
          const sftp = await pool.sftp()
          throwIfAborted(control && control.signal)
          throwIfAborted(signal)
          const stat = await sftp.stat(candidate)
          throwIfAborted(control && control.signal)
          throwIfAborted(signal)
          if (stat && stat.isDirectory?.()) { home = candidate; break }
        } catch {
          throwIfAborted(control && control.signal)
          throwIfAborted(signal)
          /* try the next conventional login-user directory */
        }
      }
    }
    home = absoluteRemoteDir(home)
    // A failed or empty probe must be retried, never remembered.
    if (home) homeCache.set(pool, home)
    return home
  }

  async function readSkillText(sftp, target, signal) {
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    let st
    // lstat describes SKILL.md itself. Following (stat) let a symlinked skill
    // file point anywhere on the remote host, and a directory reached through
    // the link then failed readFile as a confusing transport error (issue #578).
    // Surfaces without lstat keep the previous behavior.
    try {
      st = typeof sftp.lstat === 'function' ? await sftp.lstat(target) : await sftp.stat(target)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    if (st && typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) return undefined
    if (st && typeof st.isFile === 'function' && !st.isFile()) return undefined
    const size = st && typeof st.size === 'number' ? st.size : 0
    if (size > maxSkillBytes) {
      const error = new Error(`skill file ${target} exceeds ${maxSkillBytes} bytes`)
      error.code = 'SKILL_TOO_LARGE'
      throw error
    }
    const buf = await sftp.readFile(target)
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    return Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf)
  }

  function candidateFor(parsed, spec, locator) {
    return {
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
      invocation: parsed.invocation,
      provider: REMOTE_SKILL_PROVIDER,
      source: spec.source,
      rank: spec.rank,
      locator,
      resourceBase: resourceBase(locator.directory),
      path: locator.path,
      ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
    }
  }

  async function discoverRoot(pool, binding, spec, signal) {
    const remoteRoot = normalizeRemotePath(binding.remotePath)
    const root = spec.root || joinRemoteRel(remoteRoot, spec.suffix)
    let entries
    try { entries = await pool.sftp().then((sftp) => sftp.readdir(root)) } catch (error) {
      if (isMissing(error)) return { candidates: [], complete: true }
      throw error
    }
    throwIfAborted(control && control.signal)
    throwIfAborted(signal)
    const names = entries.map((entry) => String(entry.filename || ''))
      .filter((name) => name && name !== '.' && name !== '..')
      .sort((a, b) => a.localeCompare(b))
    let complete = true
    if (names.length > maxEntriesPerRoot) {
      complete = false
      warn(`skill root ${root} has ${names.length} entries; only the first ${maxEntriesPerRoot} were scanned`)
    }
    const candidates = []
    for (const name of names.slice(0, maxEntriesPerRoot)) {
      throwIfAborted(control && control.signal)
      throwIfAborted(signal)
      const entry = entries.find((item) => String(item.filename || '') === name)
      const attrs = (entry && entry.attrs) || {}
      // Never follow links out of the workspace. Regular files/directories only.
      if (attrs.isSymbolicLink && attrs.isSymbolicLink()) continue
      const isDirectory = !!(attrs.isDirectory && attrs.isDirectory())
      const locator = isDirectory
        ? { path: joinRemotePath(joinRemotePath(root, name), 'SKILL.md'), directory: joinRemotePath(root, name) }
        : name.endsWith('.md')
          ? { path: joinRemotePath(root, name), directory: root }
          : null
      if (!locator) continue
      locator.machine = binding.machine
      locator.remotePath = binding.remotePath
      let parsed
      try {
        const text = await readSkillText(await pool.sftp(), locator.path, signal)
        if (text === undefined) continue
        parsed = parseRemoteSkill(text)
      } catch (error) {
        throwIfAborted(control && control.signal)
        throwIfAborted(signal)
        if (error && error.code === 'SKILL_TOO_LARGE') {
          complete = false
          warn(error.message)
          continue
        }
        warn(`skill file ${locator.path} ignored: ${(error && error.message) || error}`)
        continue
      }
      if (!parsed) {
        warn(`skill file ${locator.path} ignored: missing/invalid frontmatter`)
        continue
      }
      candidates.push(candidateFor(parsed, spec, locator))
    }
    return { candidates, complete }
  }

  async function list(options = {}) {
    throwIfAborted(control && control.signal)
    throwIfAborted(options.signal)
    if (disposed) return []
    const binding = options.cwd ? resolveBinding(String(options.cwd)) : null
    if (!binding || !binding.remotePath || !binding.machine) return []
    armRefresh()
    const candidates = []
    let complete = true
    for (const spec of ROOTS) {
      throwIfAborted(control && control.signal)
      throwIfAborted(options.signal)
      try {
        const pool = poolForMachine(binding.machine)
        const result = await discoverRoot(pool, binding, spec, options.signal)
        candidates.push(...result.candidates)
        if (!result.complete) complete = false
      } catch (error) {
        throwIfAborted(control && control.signal)
        throwIfAborted(options.signal)
        complete = false
        warn(`remote skill discovery failed for ${spec.suffix}: ${(error && error.message) || error}`)
      }
    }
    // Optional HOME-level roots. `[]` disables them. A missing/invalid HOME
    // only skips this machine's user roots; it never scans `/` or an unrelated
    // directory, and it is not treated as an authoritative failure.
    if (remoteUserSkillDirs.length) {
      const pool = poolForMachine(binding.machine)
      const home = await resolveHome(pool, binding, options.signal)
      // Absolute custom roots are explicit opt-in and do not depend on HOME, so
      // they are still scanned when the probe failed (the old if (home) gate
      // skipped them too — issue #578). Relative roots are skipped inside
      // userRoots() when there is no HOME to confine them.
      for (const spec of userRoots(home, remoteUserSkillDirs)) {
        throwIfAborted(control && control.signal)
        throwIfAborted(options.signal)
        try {
          const result = await discoverRoot(pool, binding, spec, options.signal)
          candidates.push(...result.candidates)
          if (!result.complete) complete = false
        } catch (error) {
          throwIfAborted(control && control.signal)
          throwIfAborted(options.signal)
          complete = false
          warn(`remote user skill discovery failed for ${spec.root}: ${(error && error.message) || error}`)
        }
      }
    }
    // A failed scan must never become a cached, authoritative "no skills".
    return complete ? candidates : { candidates, complete: false }
  }

  async function get(candidate, options = {}) {
    throwIfAborted(control && control.signal)
    throwIfAborted(options.signal)
    if (disposed) return undefined
    const locator = candidate && candidate.locator
    if (!locator || !locator.machine || !locator.path) return undefined
    const pool = poolForMachine(locator.machine)
    const text = await readSkillText(await pool.sftp(), locator.path, options.signal)
    if (text === undefined) return undefined
    const parsed = parseRemoteSkill(text)
    if (!parsed) return undefined
    return {
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
      invocation: parsed.invocation,
      source: candidate.source,
      provider: REMOTE_SKILL_PROVIDER,
      resourceBase: resourceBase(locator.directory),
      path: locator.path,
      ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
      content: parsed.content,
    }
  }

  return { name: REMOTE_SKILL_PROVIDER, list, get, invalidate, dispose }
}

/** Register on every Skills service instance; older hosts stay as-is.
 *
 * `skills` is optional and is not a hard dependency of the plugin. A reactive
 * child fiber therefore owns the registration: it waits when the service is
 * absent, and Cordis re-runs the callback when a restarted service appears.
 * The stable handle lets mutation hooks invalidate whichever provider is live.
 */
export function registerRemoteSkills(ctx, dependencies) {
  let current
  let disposed = false
  const clear = (registration) => {
    if (current !== registration) return
    current = undefined
  }
  const register = (inner) => {
    if (disposed) return
    const skills = typeof inner.get === 'function' ? inner.get('skills') : inner.skills
    if (typeof skills?.registerProvider !== 'function') return
    const registration = { provider: undefined, unregister: undefined }
    current = registration
    registration.unregister = skills.registerProvider((control) => {
      const provider = createRemoteSkillProvider(control, dependencies)
      registration.provider = provider
      return provider
    })
    // registerProvider() is itself bound to this child fiber. This effect only
    // clears the stable handle; the registry owns the actual unregistration.
    inner.effect(() => () => clear(registration), 'dsh-remote.remote-skills-handle')
  }
  const fiber = typeof ctx.inject === 'function' ? ctx.inject(['skills'], register) : (register(ctx), null)
  return {
    // A thenable for tests/embedders that need the initial registration settled.
    // It remains pending while the optional service is absent.
    ready: fiber,
    get provider() { return current?.provider },
    invalidate() { current?.provider?.invalidate() },
    dispose() {
      if (disposed) return
      disposed = true
      const registration = current
      clear(registration)
      // Keep the child fiber owned by its parent. Disposing it here would make
      // an immediate re-register wait behind asynchronous Cordis teardown.
      try { registration?.unregister?.() } catch { /* already disposed by the service */ }
    },
  }
}
