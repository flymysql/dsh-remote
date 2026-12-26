// dsh-remote — audit log domain: the pure parts (formatting + reading).
//
// Extracted from lib/index.js (issue #82): the god-file keeps only the thin
// wiring (config gate + file path); everything testable without a mounted
// plugin lives here. Behaviour is byte-identical to the inlined version —
// `audit-open-and-no-deploy.test.js` pins it end to end.
//
// The log is the plain append-only text file at
// DSH_HOME/remote-workspaces/audit.log: one line per remote operation. It is
// bounded, because a long-lived host would otherwise grow it forever:
//   · The settings panel reads it via readAuditTail(), which seeks from the END
//     and stops once it has the requested lines — O(tail), not O(file).
//   · The append path calls rotateIfNeeded() first. Once the live log exceeds
//     AUDIT_MAX_BYTES (4 MiB) it is renamed to audit.log.1, replacing the
//     previous audit.log.1; the next append then starts a fresh audit.log.
//     Older entries are NEVER deleted: someone reading an audit.log that starts
//     mid-history should look at audit.log.1 right next to it for the entries
//     that were rotated away.
import fs from 'node:fs'
import { appendFileSync, chmodSync } from 'node:fs'

/** Lines returned when the caller passes no usable limit (the panel asks for 30). */
const DEFAULT_AUDIT_LINES = 50
/** Hard ceiling for one read; keeps a typoed or hostile limit bounded. */
const AUDIT_LINES_CAP = 500
/** Bytes fetched per backwards step; 64 KiB covers hundreds of audit lines. */
const AUDIT_TAIL_CHUNK = 64 * 1024
/**
 * Rotate the live log once it grows past 4 MiB. That keeps weeks of entries for
 * a busy host while never letting the file (or a whole-file read) grow without
 * bound. Rotation is documented above and in lib/main.js at the append site.
 */
export const AUDIT_MAX_BYTES = 4 * 1024 * 1024

/** The wire limit clamp, shared by both readers. */
const auditLineLimit = (limit) => Math.max(1, Math.min(Number(limit) || DEFAULT_AUDIT_LINES, AUDIT_LINES_CAP))

/**
 * Split log text into the non-empty lines the panel shows. A trailing CR is
 * dropped so a CRLF-edited log does not leak control characters into the UI.
 *
 * @param {string} text
 * @returns {string[]}
 */
function splitAuditLines(text) {
  return text
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter(Boolean)
}

/**
 * Build one audit line (without the trailing newline handling of the caller).
 * `cmd` is flattened to a single line and capped at 400 chars.
 *
 * @param {object} p
 * @param {string} p.op - operation name.
 * @param {string} p.cmd - command text or path detail.
 * @param {number|null} p.code - exit code, or null when not applicable.
 * @param {string} [p.user]
 * @param {string} [p.host]
 * @param {number} [p.port]
 * @param {Date} [p.now] - clock injection for tests.
 * @returns {string} the line INCLUDING the trailing newline.
 */
const cleanField = (v, fallback = '') =>
  String(v == null || v === '' ? fallback : v).replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim() || fallback

export function formatAuditLine({ op, cmd, code, user, host, port, now }) {
  const iso = (now || new Date()).toISOString()
  const flat = String(cmd || '').replace(/\s+/g, ' ').slice(0, 400)
  const safeUser = cleanField(user, '?')
  const safeHost = cleanField(host, '?')
  const safeOp = cleanField(op, '-')
  return [iso, `${safeUser}@${safeHost}:${port}`, safeOp, code == null ? '-' : String(code), flat].join(' | ') + '\n'
}

/**
 * Read the last `limit` audit lines from an in-memory text source (clamped to
 * [1, 500]). A missing/corrupt file degrades to [] — the audit viewer must
 * never throw.
 *
 * This pure helper stays for callers/tests that already hold the text.
 * Production wiring uses readAuditTail(), which never loads the whole file.
 *
 * @param {(file: string, enc: string) => string} readFile - fs.readFileSync-compatible.
 * @param {string} file
 * @param {number|string} [limit]
 * @returns {string[]}
 */
export function readAuditLines(readFile, file, limit) {
  try {
    return splitAuditLines(readFile(file, 'utf8')).slice(-auditLineLimit(limit))
  } catch {
    return []
  }
}

/**
 * Read the last `limit` lines of the audit log WITHOUT slurping the whole file.
 *
 * The reader opens the log, seeks to the end and walks BACKWARDS in
 * AUDIT_TAIL_CHUNK slices until it has seen enough newlines (or hits the file
 * start), then decodes only those bytes. A 50 MB log therefore costs just the
 * last few chunks and stays instant; the old whole-file path loaded every byte
 * just to slice off 30 lines.
 *
 * Boundaries: the first line of the sampled region is a fragment whenever the
 * walk did not reach byte 0, so it is discarded (unless the file start itself
 * was reached). A missing, empty or unreadable file degrades to [] — the audit
 * viewer must never throw.
 *
 * @param {string} file - absolute path of the audit log.
 * @param {number|string} [limit] - lines wanted, clamped to [1, 500].
 * @param {{io?: object, chunkBytes?: number}} [opts] - `io` is an fs-compatible
 *   read-counting seam for tests; `chunkBytes` tunes the backwards step.
 * @returns {string[]}
 */
export function readAuditTail(file, limit, opts = {}) {
  const want = auditLineLimit(limit)
  const io = (opts && opts.io) || fs
  const chunkBytes = Math.max(1, Number(opts && opts.chunkBytes) || AUDIT_TAIL_CHUNK)
  let fd
  try {
    fd = io.openSync(file, 'r')
    const size = io.fstatSync(fd).size
    if (!size) return []
    const chunks = []
    let pos = size
    let newlines = 0
    // One extra newline guarantees that dropping a leading fragment still
    // leaves at least `want` complete lines; byte 0 makes the window exact.
    while (pos > 0 && newlines < want + 1) {
      const start = Math.max(0, pos - chunkBytes)
      const buffer = Buffer.allocUnsafe(pos - start)
      const read = io.readSync(fd, buffer, 0, buffer.length, start)
      if (!(read > 0)) break
      const chunk = buffer.subarray(0, read)
      for (let i = 0; i < chunk.length; i++) if (chunk[i] === 0x0a) newlines++
      chunks.push(chunk)
      // A regular file returns the full slice; anything else still moves the
      // window backwards by at least one byte, never into an endless re-read.
      pos = read === buffer.length ? start : Math.max(0, pos - read)
    }
    chunks.reverse()
    const text = Buffer.concat(chunks).toString('utf8')
    const lines = splitAuditLines(text)
    // The walk started mid-file, so the first element is the tail of an
    // earlier line unless the read landed directly on a line break (which
    // splitAuditLines already stripped via .filter(Boolean), issue #535).
    const startsMidLine = pos > 0 && !text.startsWith('\n') && !text.startsWith('\r\n')
    return (startsMidLine ? lines.slice(1) : lines).slice(-want)
  } catch {
    return []
  } finally {
    if (fd !== undefined) {
      try { io.closeSync(fd) } catch { /* already closed */ }
    }
  }
}

/**
 * Rotate the audit log when it outgrows `maxBytes` (default 4 MiB).
 *
 * Renames the live audit.log to audit.log.1 — replacing any previous .1 — so
 * the next append creates a fresh live log while the rotated file keeps every
 * older entry inspectable. Nothing is ever deleted here.
 *
 * Best-effort by design: a read-only directory, a .1 that is not a plain file,
 * etc. must not fail the remote command being audited. A failure leaves the
 * live log untouched and returns false.
 *
 * @param {string} file - absolute path of the audit log.
 * @param {number} [maxBytes] - size cap in bytes.
 * @returns {boolean} true when the log was rotated.
 */
export function rotateIfNeeded(file, maxBytes = AUDIT_MAX_BYTES) {
  try {
    const size = fs.statSync(file).size
    if (size <= maxBytes) return false
    // rename() replaces an existing .1 atomically (POSIX and Windows), so the
    // evidence is never momentarily unavailable.
    fs.renameSync(file, file + '.1')
    return true
  } catch {
    return false
  }
}

/**
 * Append one audit line, keeping the log private to the user.
 *
 * The log records the COMMAND TEXT of every remote operation, and that text
 * routinely carries credentials typed inline (`export TOKEN=…`, `curl -u
 * user:password`). A plain appendFileSync creates the file with the process
 * umask — 0644 on a typical host — while every other secret-bearing file this
 * plugin writes (machines.json, memory entries, the terminal bridge) is 0600.
 * `mode` only applies at creation, so an install that already has a
 * world-readable log is tightened by the chmod.
 *
 * @param {string} file - absolute path of the audit log.
 * @param {string} line - one formatted audit line (formatAuditLine output).
 */
export function appendAuditLine(file, line) {
  appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 })
  try { chmodSync(file, 0o600) } catch { /* Windows: the parent dir is already user-private */ }
}
