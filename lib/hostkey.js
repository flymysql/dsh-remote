// dsh-remote — host-key fingerprint helpers (TOFU). Pure functions split out
// of lib/index.js so the ssh2 hostVerifier contract (raw Buffer blob since
// ssh2 v1.17) is unit-tested against the REAL wire shape — the v0.6.7 bug
// class ("mock object hid a contract drift") must not regress.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { withFileLock } from './engine/core/file-lock.js'

/**
 * Extract the SSH host-key algorithm name from a raw SSH host-key blob
 * (SSH wire format: `uint32 len` + algorithm string + key data).
 */
export function blobAlgorithm(blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 4) return ''
  try {
    const len = blob.readUInt32BE(0)
    return blob.toString('utf8', 4, 4 + len)
  } catch {
    return ''
  }
}

/**
 * SHA-256 fingerprint (base64) of an ssh2 host-key blob, like `SHA256:…`
 * in a known_hosts file (without the `SHA256:` prefix).
 *
 * ssh2 v1.17 passes hostVerifier the RAW host-key blob Buffer (the SSH
 * wire-format `string(algo) string(keydata)`), NOT the old `{ algo, hash }`
 * object. Fingerprinting `key.hash` on a raw Buffer crashed with "The 'data'
 * argument must be of type string or an instance of Buffer…" on EVERY connect
 * (v0.6.6 bug). Accept both shapes defensively.
 */
export function keyFingerprint(key) {
  const blob = Buffer.isBuffer(key) ? key : (key && key.hash)
  if (!blob) throw new Error('host key missing (hostVerifier received no key blob)')
  return createHash('sha256').update(blob).digest('base64')
}

// ── known_hosts trust store: durable writes, visible incidents ──────────────
//
// Continues the "never a half-written file" line lib/update.js writeFileAtomic
// established for installed files (0.8.24, 2d7d9de): createHostKeyGuard used a
// bare writeFileSync, so a crash mid-write could truncate the store, and
// loadKnownHosts swallowed ANY parse failure into {} — a truncated store then
// made isHostKeyKnown false for everything, and a DIFFERENT key (simulated
// MITM) was silently accepted via accept-new with no signal at all. The store
// is now written atomically, and an existing-but-unparseable store is an
// INCIDENT: moved aside as evidence and surfaced through guard.lastError +
// lastKnownHostsCorruption() + one console.warn (the same "an incident nothing
// can observe is indistinguishable from one that never happened" rule
// lib/update.js lastSelfReload enforces), while TOFU keeps accepting unknown
// hosts — the ssh2 hostVerifier boolean contract is unchanged.

/** Most recent known_hosts corruption incident, for diagnostics. */
let lastCorruptIncident = null

/** @returns the latest known_hosts corruption incident
 *  (`{ file, error, at, movedTo, moveError? }`, `movedTo` empty when the
 *  move-aside failed), or null when none occurred in this process. */
export function lastKnownHostsCorruption() {
  return lastCorruptIncident
}

/** Last warning printed per trust-store file, so a persistent failure does not
 *  re-log on every read (a connect reads the store two or three times). */
const warnedIncidents = new Map()

/**
 * Record one trust-store incident.
 *
 * `move` is the whole distinction this function exists for: only CONTENT
 * damage (unparseable JSON, wrong shape) may move the file aside — a READ
 * error (EBUSY from a sync client, EPERM, EIO) says nothing about the bytes,
 * and renaming a perfectly good trust store would silently discard every
 * pinned host key (the next connect would TOFU-accept whatever is presented).
 * With `move: false` the file stays put and the incident is still recorded.
 *
 * The warning is printed once per (file, reason): when the move fails the
 * failure repeats on every read, and a log line per keystroke-level connect is
 * noise, not observability.
 */
function recordKnownHostsIncident(file, reason, { move = true } = {}) {
  const incident = { file, error: reason, kind: move ? 'corrupt' : 'read', at: new Date().toISOString(), movedTo: '' }
  if (move) {
    try {
      const stamp = incident.at.replace(/[:.]/g, '-')
      let movedTo = `${file}.corrupt-${stamp}`
      for (let n = 1; existsSync(movedTo); n++) movedTo = `${file}.corrupt-${stamp}-${n}`
      renameSync(file, movedTo)
      incident.movedTo = movedTo
    } catch (error) {
      incident.moveError = String((error && error.message) || error)
    }
  }
  lastCorruptIncident = incident
  // The next connect usually SUCCEEDS (TOFU restarts), so no failure path will
  // print this for us — say it once here, like scheduleSelfReload does.
  if (warnedIncidents.get(file) === reason) return incident
  warnedIncidents.set(file, reason)
  console.warn(
    `[dsh-remote] known_hosts trust store ${move ? 'is corrupt' : 'could not be read'} (${reason}); ` +
    (incident.movedTo ? `moved aside to ${incident.movedTo}` : move ? `could not move it aside: ${incident.moveError}` : 'the file was left in place') +
    (move ? ' — stored host keys were lost; review the moved-aside file before trusting new keys' : ''),
  )
  return incident
}

/**
 * Read + parse the JSON trust store. A MISSING file is the normal TOFU start
 * (`{ hosts: {} }`); an EXISTING file that cannot be read or parsed as a plain
 * object is an incident — quarantined and reported through `incident` — while
 * `hosts` stays `{}` so every boolean caller (isHostKeyKnown, the ssh2
 * hostVerifier) keeps its exact contract.
 */
function readKnownHosts(file, locked = false) {
  if (!file) return { hosts: {} }
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return { hosts: {} }
    // Read error: report it, never move the file (see recordKnownHostsIncident).
    return { hosts: {}, incident: recordKnownHostsIncident(file, `unreadable (${(error && error.message) || error})`, { move: false }) }
  }
  // Quarantine moves the live file. A reader must recheck the damage under
  // the writer lock so it never moves a different process's repaired store.
  const damaged = reason => {
    if (locked) return { hosts: {}, incident: recordKnownHostsIncident(file, reason) }
    try {
      return withStoreLock(file, () => readKnownHosts(file, true))
    } catch (error) {
      return { hosts: {}, incident: recordKnownHostsIncident(file, error.message, { move: false }) }
    }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return damaged(`invalid JSON (${(error && error.message) || error})`)
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { hosts: parsed }
  const shape = parsed === null ? 'null' : Array.isArray(parsed) ? 'an array' : typeof parsed
  return damaged(`not a JSON object (${shape})`)
}

function withStoreLock(file, fn) {
  if (!file) return fn()
  return withFileLock(file + '.lock', fn, () => new Error('known_hosts trust store is busy'))
}

/** Best-effort known_hosts read: the host map only (corrupt stores are
 *  quarantined inside — see readKnownHosts). */
export function loadKnownHosts(file) {
  return readKnownHosts(file).hosts
}

export function isHostKeyKnown(file, host, port) {
  return Object.prototype.hasOwnProperty.call(loadKnownHosts(file), `${host}:${port}`)
}

/**
 * Write the trust store atomically: the bytes land in a sibling temp file and
 * are renamed over the target, so a crash mid-write leaves the previous store
 * intact. An in-place copy on a failed rename could truncate the live file.
 *
 * Deliberately NOT lib/update.js writeFileAtomic re-imported: this module is a
 * low-level helper on the SSH connect path, and importing the self-update
 * module (network/proxy machinery, an import-time LOADED_VERSION snapshot)
 * here would invert the dependency direction and couple every connect to the
 * updater.
 */
function writeKnownHostsAtomic(file, data) {
  const tmp = `${file}.dsh-tmp-${process.pid}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
  // Only clean up files we created, including after an incomplete write.
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, data) } finally { closeSync(fd) }
    renameSync(tmp, file)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch {}
    throw error
  }
}

/** Build an ssh2 `hostVerifier` bound to the current config + known_hosts file. */
export function createHostKeyGuard(config, knownHostsFile) {
  const id = () => `${config.host}:${config.port}`
  const mode = config.hostKeyMode === 'verify' || config.hostKeyMode === 'off'
    ? config.hostKeyMode
    : 'accept-new'
  let incidentNote = ''
  let incidentKind = ''
  const read = (locked = false) => {
    const { hosts, incident } = readKnownHosts(knownHostsFile, locked)
    incidentKind = incident ? incident.kind : ''
    incidentNote = incident
      ? incident.kind === 'read'
        ? `known_hosts trust store could not be read (${incident.error}); refusing to trust NEW host keys until it can be read`
        : `known_hosts trust store was corrupt (${incident.error}); ` +
          (incident.movedTo ? `moved aside to ${incident.movedTo}` : `move-aside failed (${incident.moveError})`) +
          ' — every stored host key was lost, so keys presented now are accepted as NEW (TOFU restart)'
      : ''
    // Surface the incident through the guard's existing reporting channel
    // (pool.js classifies guard.lastError on connect failure).
    //
    // `lastError` keeps its FIRST cause: the store incident is recorded on
    // every read, and overwriting a real connection/verification error with it
    // would make the failure diagnosis say "trust store" instead of why THIS
    // attempt failed. `lastIncident` is the incident-only channel.
    if (incident) {
      guard.lastIncident = incidentNote
      if (!guard.lastError) guard.lastError = incidentNote
    }
    return hosts
  }
  const write = (kh) => {
    if (!knownHostsFile) return
    writeKnownHostsAtomic(knownHostsFile, JSON.stringify(kh, null, 2))
  }
  const guard = {
    mode,
    lastError: null,
    knownHosts: () => read(),
    forgetHost() {
      return withStoreLock(knownHostsFile, () => {
        const kh = read(true)
        if (incidentKind === 'read') { guard.lastError = incidentNote; return }
        delete kh[id()]
        write(kh)
      })
    },
    verifier(key) {
      if (mode === 'off') return true
      const fp = keyFingerprint(key)
      const matches = stored => {
        if (stored.fingerprint === fp) return true
        guard.lastError =
          `host key for ${id()} CHANGED (stored ${stored.fingerprint}, received ${fp}) — ` +
          'possible man-in-the-middle; run /remote-forget-key to re-trust if this is expected'
        return false
      }
      // Ordinary verification requires only read access. First trust must
      // re-read under lock to preserve other hosts and detect competing pins.
      const stored = read()[id()]
      if (stored) return matches(stored)
      if (mode === 'verify') {
        guard.lastError = `unknown host key for ${id()} (hostKeyMode=verify) — trust it first with accept-new` +
          (incidentNote ? `; note: ${incidentNote}` : '')
        return false
      }
      // Corrupt content has an explicit TOFU-restart policy; an unreadable
      // store does NOT. Fail closed rather than accepting any presented key
      // and potentially overwriting a healthy store.
      if (incidentKind === 'read') {
        guard.lastError = incidentNote
        return false
      }
      try {
        return withStoreLock(knownHostsFile, () => {
          const kh = read(true)
          if (incidentKind === 'read') { guard.lastError = incidentNote; return false }
          if (kh[id()]) return matches(kh[id()])
          kh[id()] = { algo: blobAlgorithm(key) || (key && key.algo) || 'unknown', fingerprint: fp, firstSeen: new Date().toISOString() }
          write(kh)
          return true
        })
      } catch (error) {
        guard.lastError = 'Cannot save known_hosts trust store: ' + (error.code || error.message)
        return false
      }
    },
  }
  return guard
}

/** Build a fake-but-wire-shaped host-key blob for tests:
 * `string(algo) string(32 bytes)`. */
export function makeKeyBlob(algo, seed) {
  const algoBuf = Buffer.from(algo, 'utf8')
  const data = Buffer.alloc(32, seed || 1)
  const blob = Buffer.alloc(4 + algoBuf.length + 4 + data.length)
  blob.writeUInt32BE(algoBuf.length, 0)
  algoBuf.copy(blob, 4)
  blob.writeUInt32BE(data.length, 4 + algoBuf.length)
  data.copy(blob, 8 + algoBuf.length)
  return blob
}
