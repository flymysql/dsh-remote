// Machine-registry pure logic for dsh-remote.
//
// Issue #13: a SAVED machine is only a standby connection — it must never
// silently become the "active remote context" of every session. The registry
// therefore keeps `currentId` as an EXPLICIT user choice:
//   • loadMachines never falls back to the first saved machine,
//   • a stale currentId (machine deleted meanwhile) resolves to null,
//   • add/update never auto-activate; only an explicit "set current" does,
//   • deleting the current machine leaves NO current (no auto-promotion).
// Keeping this logic in one module makes the guarantee unit-testable and
// shared between the HTTP routes and the tools (rw_connect).

import { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/** Normalize persisted hidden ~/.ssh/config alias names. */
export function normalizeHiddenAliases(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    const alias = String(item || '').trim()
    if (!alias || seen.has(alias)) continue
    seen.add(alias)
    out.push(alias)
  }
  return out.sort((a, b) => a.localeCompare(b))
}

/** The fail-safe empty registry every failure path returns. */
const emptyRegistry = () => ({ list: [], currentId: null, explicitNone: false })

/**
 * Move a torn registry aside (same directory, original bytes) so the evidence
 * survives and the next save starts clean. Only for CONTENT damage — see
 * loadMachines() for why a read error must not come here.
 */
function quarantineMachines(file) {
  if (!existsSync(file)) return
  try { renameSync(file, file + '.corrupt-' + Date.now()) } catch { /* locked/unmovable — still fail safe */ }
}

/** Load { list, currentId, explicitNone } from the registry file. */
export function loadMachines(file) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    // A READ error is not corruption. Antivirus, a sync client, an editor or a
    // network home produce EBUSY/EPERM/EIO on a perfectly good file, and the
    // old single catch renamed it aside — the UI showed every machine gone and
    // the next save wrote an empty registry over a transient lock. Leave the
    // bytes for the next attempt and say what happened. A missing file is a
    // fresh install, not an incident.
    if (!error || error.code !== 'ENOENT') {
      try {
        console.warn(`[dsh-remote] machines.json could not be read (${(error && error.message) || error}); `
          + 'using an empty registry for now — the file was left in place')
      } catch { /* logging must never break boot */ }
    }
    return emptyRegistry()
  }
  let j
  try {
    j = JSON.parse(raw)
  } catch {
    // Content damage — classically a machines.json torn by a crash mid-write
    // (the atomic saveMachines below prevents fresh tears). The corrupt bytes
    // are the only evidence of what was lost, so preserve them before failing
    // safe. This continues the #171 machines.json hardening.
    quarantineMachines(file)
    return emptyRegistry()
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !Array.isArray(j.list)) return emptyRegistry()
  const list = j.list
  // Explicit choice only — no fallback to the first machine, no activation
  // of a stale/deleted id (issue #13).
  const currentId = j.currentId && list.some((m) => m.id === j.currentId) ? j.currentId : null
  // A persisted `currentId: null` is a deliberate "active remote = none"
  // (the user cleared the current machine). It must survive restarts so a
  // config-level default host cannot silently reactivate a context the user
  // explicitly turned off. `explicitNone` is true when the file carries an
  // explicit null (vs. a fresh file where currentId is simply absent).
  const explicitNone = Object.prototype.hasOwnProperty.call(j, 'currentId') && j.currentId == null
  const hiddenAliases = normalizeHiddenAliases(j.hiddenAliases)
  return hiddenAliases.length ? { list, currentId, explicitNone, hiddenAliases } : { list, currentId, explicitNone }
}

/**
 * Keep one live array for the routes, tools and in-process API. An editor or
 * another host may change machines.json while this host is running (#572).
 * Compare against the last snapshot, so a status update never writes stale
 * connection settings back over an external edit.
 */
export function openMachineRegistry(file) {
  const store = loadMachines(file)
  if (!Array.isArray(store.hiddenAliases)) store.hiddenAliases = []
  const { list, hiddenAliases } = store
  let baseline = structuredClone(list)
  let baselineHidden = structuredClone(hiddenAliases)
  const conflict = () => Object.assign(new Error('machines.json changed on disk. Reload the machine list and retry.'), { httpStatus: 409 })

  // Unlike boot recovery, never quarantine or replace a partial editor save.
  const readCurrent = () => {
    let data
    try { data = JSON.parse(readFileSync(file, 'utf8')) }
    catch (error) {
      // A temporary gap during replacement is not a deletion of every
      // machine. An explicit empty list still removes all saved records.
      if (error.code === 'ENOENT') {
        const fallback = { list: structuredClone(baseline) }
        if (baselineHidden.length) fallback.hiddenAliases = structuredClone(baselineHidden)
        return fallback
      }
      throw conflict()
    }
    if (!Array.isArray(data?.list) || data.list.some(m => !m?.id)
      || new Set(data.list.map(m => m.id)).size !== data.list.length) throw conflict()
    return data
  }
  const adopt = (records, nextHidden = null) => {
    list.splice(0, list.length, ...records)
    baseline = structuredClone(records)
    if (nextHidden !== null) {
      const normalized = normalizeHiddenAliases(nextHidden)
      hiddenAliases.splice(0, hiddenAliases.length, ...normalized)
      baselineHidden = structuredClone(normalized)
    }
  }
  store.refresh = () => {
    const data = readCurrent()
    const latest = data.list
    const latestHidden = normalizeHiddenAliases(data.hiddenAliases)
    if (!isDeepStrictEqual(latest, baseline) || !isDeepStrictEqual(latestHidden, baselineHidden)) {
      adopt(latest, latestHidden)
    }
    if (Object.prototype.hasOwnProperty.call(data, 'currentId')) {
      const id = typeof data.currentId === 'string' && data.currentId ? data.currentId : null
      store.currentId = id && latest.some((m) => m.id === id) ? id : null
    }
  }
  store.save = (records, currentId, select = true) => {
    if (records !== list) throw new Error('Expected the live machine registry')
    try {
      const disk = readCurrent()
      const before = new Map(baseline.map(m => [m.id, m]))
      const latest = new Map(disk.list.map(m => [m.id, m]))
      for (const record of list) {
        const old = before.get(record.id)
        const current = latest.get(record.id)
        before.delete(record.id)
        if (isDeepStrictEqual(record, old)) continue
        if (!old) {
          if (current) throw conflict()
          latest.set(record.id, record)
          continue
        }
        if (!current) throw conflict()
        for (const key of new Set([...Object.keys(old), ...Object.keys(record)])) {
          if (isDeepStrictEqual(record[key], old[key])) continue
          if (!isDeepStrictEqual(current[key], old[key]) && !isDeepStrictEqual(current[key], record[key])) throw conflict()
          if (Object.hasOwn(record, key)) current[key] = record[key]
          else delete current[key]
        }
      }
      // Only records removed by this host are candidates for deletion.
      for (const [id, old] of before) {
        if (latest.has(id) && !isDeepStrictEqual(latest.get(id), old)) throw conflict()
        latest.delete(id)
      }
      if (select && currentId && !latest.has(currentId)) throw conflict()
      disk.list = [...latest.values()]
      const diskHidden = normalizeHiddenAliases(disk.hiddenAliases)
      const nextHidden = normalizeHiddenAliases(hiddenAliases)
      // Merge only this writer's changes, preserving concurrent toggles of other aliases.
      const mergedHidden = new Set(diskHidden)
      for (const alias of baselineHidden) if (!nextHidden.includes(alias)) mergedHidden.delete(alias)
      for (const alias of nextHidden) if (!baselineHidden.includes(alias)) mergedHidden.add(alias)
      const finalHidden = normalizeHiddenAliases([...mergedHidden])
      if (finalHidden.length) disk.hiddenAliases = finalHidden
      else delete disk.hiddenAliases
      if (select) disk.currentId = currentId
      writeRegistry(file, disk)
      adopt(disk.list, finalHidden)
    } catch (error) {
      adopt(baseline, baselineHidden)
      throw error
    }
  }
  return store
}

/** Persist { list, currentId }. `currentId` may be null → active remote = none.
 *  Pass `keepCurrentKey: false` (add/update a machine without touching the
 *  current selection) to PRESERVE whatever `currentId` the file already holds
 *  — so merely saving a machine never flips a fresh registry into "explicit
 *  none", nor clears an explicit choice. When no previous file exists the
 *  `currentId` key is omitted entirely (fresh registry = "no choice yet"). */
export function saveMachines(file, list, currentId, keepCurrentKey = true) {
  let stored = currentId
  let hasStored = keepCurrentKey
  if (!keepCurrentKey) {
    try {
      const prev = JSON.parse(readFileSync(file, 'utf8'))
      if (prev && Object.prototype.hasOwnProperty.call(prev, 'currentId')) {
        stored = prev.currentId
        hasStored = true
      }
    } catch { /* no previous file → omit the key */ }
  }
  const payload = { list }
  if (hasStored) payload.currentId = stored
  writeRegistry(file, payload)
}

function writeRegistry(file, payload) {
  mkdirSync(path.dirname(file), { recursive: true })
  // Atomic replace, continuing the #171 machines.json hardening: write a
  // sibling temp file, then rename() it over the registry. The old bare
  // writeFileSync() opened the LIVE file with O_TRUNC first, so a crash
  // mid-write left a torn JSON that loadMachines() silently read as an empty
  // registry — every saved machine vanished, and the next save erased the
  // evidence. rename() within one directory is atomic, so a reader (or a
  // crash) sees either the old bytes or the new ones, never a half-written
  // file.
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
  try {
    // 0600 from the first byte: the temp file carries the same plaintext
    // credentials as the registry, so it must never exist world-readable.
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  } catch (err) {
    try { rmSync(tmp, { force: true }) } catch { /* best-effort cleanup; never mask the real error */ }
    throw err
  }
  // This file can carry plaintext credentials (password / passphrase under
  // the default 'plain' backend), so keep it user-private — the same rule
  // term-secret.json (main.js) and the ssh-config writer (routes-machines.js)
  // already follow. A pre-existing looser mode is tightened on every save.
  try { chmodSync(file, 0o600) } catch { /* Windows: the parent dir is already user-private */ }
}

/**
 * Does this record actually HAVE a password the plugin can use?
 *
 * `passwordSet` used to be `!!m.password`, i.e. "a PLAINTEXT password exists in
 * machines.json". A machine whose password lives in the OS keychain stores
 * `password: ''` (by design — issue #30), so it reported `passwordSet: false`
 * and the settings page showed an empty password box with no indication that a
 * credential was saved. That is the difference between "the plugin forgot my
 * password" and "the plugin has it and will not echo it".
 *
 * `secretStored` is written by the save route from the keychain result, so new
 * records carry the truth. Records saved before that flag existed only carry the
 * backend name, which is the best evidence available for them (a non-plain
 * backend means a secret was meant to live in the OS store).
 *
 * @param {object} m - a registry record.
 * @returns {boolean}
 */
export function hasStoredPassword(m) {
  if (!m) return false
  if (m.password) return true
  if (m.secretStored === true) return true
  if (m.secretStored === undefined && m.credentialBackend && m.credentialBackend !== 'plain') return true
  return false
}

/** Strip secrets before sending a machine to the client.
 *
 *  Secrets never round-trip to the browser: a password is replaced by
 *  `passwordSet`, and the private-key `passphrase` — which IS stored in the
 *  record — is replaced by `passphraseSet`. Both flags exist so the settings form
 *  can say "已保存（••••••••），留空 = 不修改" instead of showing an empty box that
 *  looks like the plugin lost the value. */
function sanitizeProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return proxy
  const { password, passphrase, proxy: nextHop, ...rest } = proxy
  const out = {
    ...rest,
    password: password ? '' : undefined,
    passwordSet: !!(password && String(password).length),
    passphrase: passphrase ? '' : undefined,
    passphraseSet: !!(passphrase && String(passphrase).length),
  }
  if (nextHop) out.proxy = sanitizeProxy(nextHop)
  return out
}

export function sanitizeMachine(m) {
  if (!m) return m
  const { password, passphrase, proxy, ...rest } = m
  const out = {
    ...rest,
    passwordSet: hasStoredPassword(m),
    passphraseSet: !!(passphrase && String(passphrase).length),
  }
  if (proxy) out.proxy = sanitizeProxy(proxy)
  return out
}

/**
 * Resolve the credentials a TEST probe must dial with (issue: "编辑已连接机器 → 测试
 * 连接" always failed with `no credentials`).
 *
 * The settings form never receives stored secrets, so an edit-then-test posted an
 * EMPTY password while a real connect (which resolves the keychain/plain secret
 * through the pool's `passwordResolver`) worked fine. The probe therefore has to
 * be a MERGE: the form is an override layer, and anything it leaves blank falls
 * back to what is stored for that machine.
 *
 * Rules, deliberately one-way (a form value never gets discarded):
 *   · a non-empty form string wins;
 *   · an empty/absent form string keeps the stored value;
 *   · booleans (`useAgent`, `keyboardInteractive`) are taken from the form when
 *     the form actually supplied a boolean, otherwise from the record — the
 *     probe must exercise the SAME auth method the machine will use;
 *   · a jump-host (`proxy`) password the form did not re-supply is carried over
 *     from the stored proxy, otherwise a bastion-protected machine "fails to
 *     test" for a reason that has nothing to do with the target.
 *
 * Issue #575 — the merge is now IDENTITY-SCOPED, because merging unconditionally
 * leaked secrets across machines: an edit that changed `host` (or the jump host)
 * and left the password box empty still posted the OLD saved password to the NEW
 * address. So:
 *   · the target password is inherited only while the form dials the SAME
 *     host/port/user the record was saved for;
 *   · the jump-host password likewise only when the target's jump host is the
 *     SAME host/port/user as the stored one;
 *   · an explicit `proxy: null` clears the jump host instead of falling back;
 *   · an explicit `privateKeyPath: ''` clears the key the same way.
 *
 * @param {object} body - the probe request body (form values).
 * @param {object|null} rec - the saved machine record, if any.
 * @param {string} [storedPassword] - the record's resolvable password (may come
 *   from the OS keychain, hence the separate argument).
 * @returns {{password:string,passphrase:string,privateKeyPath:string,useAgent:boolean,
 *   keyboardInteractive:boolean,hostKeyMode:string,sshBinary:string,backend:string,
 *   proxy:object|undefined,usedSavedCredential:boolean,identityMatched:boolean,
 *   privateKeyPathProvided:boolean}}
 */
export function resolveProbeCredentials(body = {}, rec = null, storedPassword = '') {
  const form = body || {}
  const saved = rec || {}
  const str = (v) => (v === undefined || v === null ? '' : String(v))
  const pick = (formVal, storedVal) => {
    const f = str(formVal).trim()
    return f !== '' ? str(formVal) : str(storedVal)
  }
  const pickBool = (formVal, storedVal) => (typeof formVal === 'boolean' ? formVal : !!storedVal)
  const has = (key) => Object.prototype.hasOwnProperty.call(form, key)
  // The endpoint a credential belongs to. Host alone is not the identity: a
  // different port or user is a different login (possibly another service), so
  // a stored secret must not follow a change to any of the three.
  const sameEndpoint = (a, b) => !!a && !!b
    && str(a.host).trim().toLowerCase() === str(b.host).trim().toLowerCase()
    && (Number(a.port) || 22) === (Number(b.port) || 22)
    && str(a.username).trim() === str(b.username).trim()

  const formPassword = str(form.password)
  const formProxy = form.proxy && typeof form.proxy === 'object' && str(form.proxy.host).trim() !== ''
    ? form.proxy
    : null
  const savedProxy = saved.proxy && saved.proxy.host ? saved.proxy : null
  // An explicit `proxy: null` (or a proxy object with no host) is the form saying
  // "no jump host": honour it. A MISSING or `undefined` key still means "the form
  // said nothing" — in-process callers (the TUI) send partial bodies.
  const proxyCleared = has('proxy') && form.proxy !== undefined && !formProxy
  const baseProxy = formProxy || (proxyCleared ? null : savedProxy)
  // The bastion credential is inherited when the probe ends up using the SAME
  // jump host it was saved for — either because the form re-supplied it, or
  // because the form said nothing and the stored jump host is the effective one.
  const proxyIdentityMatched = !!savedProxy && !!baseProxy && sameEndpoint(baseProxy, savedProxy)
  const sameProxyRoute = (!savedProxy && !baseProxy) || proxyIdentityMatched
  const identityMatched = sameEndpoint(form, saved) && sameProxyRoute
  // Issue #575: only the endpoint + jump route the password was saved FOR may receive it.
  const password = formPassword !== ''
    ? formPassword
    : (identityMatched ? str(storedPassword) : '')
  const proxy = baseProxy
    ? {
        host: str(baseProxy.host),
        port: Number(baseProxy.port) || 22,
        username: str(baseProxy.username),
        password: formProxy && str(formProxy.password) !== ''
          ? str(formProxy.password)
          // Same rule for the bastion: the jump password travels only to the
          // jump host it was saved for.
          : (proxyIdentityMatched ? str(savedProxy.password) : ''),
        privateKeyPath: str(baseProxy.privateKeyPath),
      }
    : undefined

  // An explicit empty `privateKeyPath` (the field is in the payload and the user
  // cleared it) must CLEAR the key; only a field the form omitted (or passed as
  // undefined) falls back to the saved one.
  const privateKeyPathProvided = has('privateKeyPath') && form.privateKeyPath !== undefined
  const privateKeyPath = privateKeyPathProvided ? str(form.privateKeyPath) : str(saved.privateKeyPath)

  return {
    password,
    passphrase: pick(form.passphrase, saved.passphrase),
    privateKeyPath,
    privateKeyPathProvided,
    useAgent: pickBool(form.useAgent, saved.useAgent),
    keyboardInteractive: pickBool(form.keyboardInteractive, saved.keyboardInteractive),
    hostKeyMode: pick(form.hostKeyMode, saved.hostKeyMode),
    sshBinary: pick(form.sshBinary, saved.sshBinary),
    backend: pick(form.backend, saved.backend) || 'native',
    proxy,
    // True when the form still dials the record's own endpoint. Callers use it to
    // keep lazy/keychain credential resolution on the same identity.
    identityMatched,
    // True when the form could not supply the credential and the stored one had
    // to be used — the UI says so, because "测试成功" with an empty password box
    // is otherwise indistinguishable from a form-only probe.
    usedSavedCredential: formPassword === '' && password !== '',
  }
}

/** Machine grouping metadata (host organisation).
 *
 *  A flat list does not survive contact with reality: once a user has a dozen
 *  machines (prod/staging/GPU boxes/laptops) "pick the right one" becomes the
 *  dominant failure mode, and picking the WRONG one on a destructive tool is
 *  how accidents happen. These four fields are pure LABELS — they change no
 *  connection behaviour — so they live beside it and can be edited freely.
 *
 *  Normalization is deliberately conservative: a bad value is dropped (not
 *  coerced into something surprising), and every field is optional so existing
 *  registries keep loading byte-for-byte.
 *
 *  @param {object} raw - a (possibly partial) group patch.
 *  @returns {{environment?: string, location?: string, description?: string, tags?: string[]}}
 */
export function normalizeMachineGroup(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  const str = (v, max) => {
    const s = typeof v === 'string' ? v.trim() : ''
    return s ? s.slice(0, max) : ''
  }
  const env = str(raw.environment, 40)
  if (env) out.environment = env
  const loc = str(raw.location, 40)
  if (loc) out.location = loc
  const desc = str(raw.description, 200)
  if (desc) out.description = desc
  // Tags: accept an array or a comma/space separated string (what a UI text box
  // naturally produces), then de-duplicate case-insensitively while KEEPING the
  // first spelling so the display stays stable.
  let tags = raw.tags
  if (typeof tags === 'string') tags = tags.split(/[,\s]+/)
  if (Array.isArray(tags)) {
    const seen = new Set()
    const kept = []
    for (const t of tags) {
      const s = str(t, 32)
      if (!s) continue
      const k = s.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      kept.push(s)
      if (kept.length >= 12) break // a dozen labels is already too many to scan
    }
    if (kept.length) out.tags = kept
  }
  return out
}

/**
 * Select machines by group metadata — the predicate behind "run this on every
 * staging box". All supplied filters must match (AND); tags are OR within
 * themselves (any requested tag qualifies) which is how people read a tag row.
 *
 * @param {Array<object>} machines
 * @param {{environment?: string, location?: string, tags?: string[]|string, query?: string}} filter
 * @returns {Array<object>}
 */
export function filterMachinesByGroup(machines, filter = {}) {
  const list = Array.isArray(machines) ? machines : []
  const env = typeof filter.environment === 'string' ? filter.environment.trim().toLowerCase() : ''
  const loc = typeof filter.location === 'string' ? filter.location.trim().toLowerCase() : ''
  let wantTags = filter.tags
  if (typeof wantTags === 'string') wantTags = wantTags.split(/[,\s]+/)
  wantTags = (Array.isArray(wantTags) ? wantTags : []).map((t) => String(t).trim().toLowerCase()).filter(Boolean)
  const query = typeof filter.query === 'string' ? filter.query.trim().toLowerCase() : ''
  return list.filter((m) => {
    if (!m) return false
    if (env && String(m.environment || '').toLowerCase() !== env) return false
    if (loc && String(m.location || '').toLowerCase() !== loc) return false
    if (wantTags.length) {
      const have = (Array.isArray(m.tags) ? m.tags : []).map((t) => String(t).toLowerCase())
      if (!wantTags.some((t) => have.includes(t))) return false
    }
    if (query) {
      const hay = [m.name, m.host, m.username, m.environment, m.location, m.description, ...(Array.isArray(m.tags) ? m.tags : [])]
        .filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(query)) return false
    }
    return true
  })
}

/** Does this record describe the endpoint the config is already pointing at?
 *  Used by applyMachine() to decide whether the live `workspace` still belongs to
 *  the incoming machine (same alias when either side is an ssh-config alias, or
 *  same host/port/user for literal endpoints). */
function sameMachineIdentity(config, m) {
  const prevAlias = String(config.sshAlias || '').trim()
  const nextAlias = String(m.sshAlias || m.alias || (m.useSshConfig ? m.host : '') || '').trim()
  if (prevAlias || nextAlias) return prevAlias === nextAlias
  return String(config.host || '').trim().toLowerCase() === String(m.host || '').trim().toLowerCase()
    && (Number(config.port) || 22) === (Number(m.port) || 22)
    && String(config.username || '').trim() === String(m.username || '').trim()
}

/** Apply a machine's fields onto the live config object (pool + tools read it). */
export function applyMachine(config, m) {
  if (!m) return
  // Issue #575: `workspace` belongs to ONE machine, so its ownership has to be
  // decided BEFORE the host below is overwritten. The old
  // `m.workspace || (config.workspace || '')` carried machine A's remote path
  // onto machine B whenever B's record had no workspace of its own — a switch to
  // a machine WITHOUT a workspace silently reused another host's directory.
  // A config with no host yet has no previous machine whose workspace could
  // leak: a value there is the pre-seeded default (the plugin's own config), so
  // it stays. Only a real A→B switch loses it.
  const hasPrevious = !!String(config.host || '').trim() || !!String(config.sshAlias || '').trim()
  const sameOwner = !hasPrevious || sameMachineIdentity(config, m)
  config.host = m.host
  config.port = Number(m.port) || 22
  config.username = m.username || ''
  config.sshAlias = String(m.sshAlias || m.alias || (m.useSshConfig ? m.host : '') || '').trim()
  config.password = m.password || ''
  config.privateKeyPath = m.privateKeyPath || ''
  config.passphrase = m.passphrase || ''
  // IdentityAgent / IdentitiesOnly from ~/.ssh/config (set by withSshConfig).
  config.agentSocket = m.agentSocket || ''
  config.identitiesOnly = !!m.identitiesOnly
  config.workspace = m.workspace ? String(m.workspace) : (sameOwner ? String(config.workspace || '') : '')
  // Continuing #206: an apply must fully own the per-machine policy fields.
  // These assigns used to run only when the record carried the field, so a
  // bare record — rw_connect's minimal {host, port} upsert, or a machines.json
  // row saved before a field existed — left the PREVIOUS machine's values in
  // the shared config: after machine A (backend openssh + hostKeyMode off) the
  // next machine silently inherited A's backend and its DISABLED host-key
  // verification. A record that omits one of these fields (or stores it empty
  // — lib/hostkey.js and backendFor() already treat '' as the default) now
  // resets it to the schema default declared in lib/main.js: hostKeyMode
  // 'accept-new', backend 'native', shell '', sshBinary ''.
  config.hostKeyMode = m.hostKeyMode || 'accept-new'
  config.useAgent = !!m.useAgent
  config.keyboardInteractive = !!m.keyboardInteractive
  // Issue #51: the transport backend is PER MACHINE. An enterprise box that only
  // accepts Kerberos must go through the system OpenSSH backend while every
  // other machine can stay on the native one, so this cannot be a purely global
  // default.
  config.backend = m.backend || 'native'
  config.sshBinary = typeof m.sshBinary === 'string' ? m.sshBinary : ''
  // Issue #206: the per-machine `shell` (a bash.exe path or wrapper on Windows
  // remotes) was declared in the schema and read by both backends' detection,
  // but never copied here — a hand-edited value was dead on arrival.
  config.shell = typeof m.shell === 'string' ? m.shell : ''
  config.proxy = m.proxy && m.proxy.host ? m.proxy : undefined
}

/** Mint a fresh machine id. */
export function machineId() {
  return 'm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
}
