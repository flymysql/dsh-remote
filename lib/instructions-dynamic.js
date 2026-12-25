// dsh-remote — dynamic remote instruction injection (issue #71).
//
// Issue #68 gave a remote workspace a STATIC instruction index: the workspace
// is shallow-scanned at pick/sync time, the files are mirrored locally, and the
// prompt lists them. What remained missing is the DYNAMIC half the core does
// for local sessions — three gaps, all plugin-side fixable:
//
//   1. The mirrored copies never refreshed, so a mid-session edit to a remote
//      AGENTS.md was invisible until a manual rw_sync.
//   2. The core's incremental injection only recognizes read/write/edit with a
//      `file_path` argument. `rw_read_file` is named differently AND takes
//      `path`, so a remote file touch never registered.
//   3. The core expands scopes from cwd to the TOUCHED path — both local. A
//      remote absolute path (`/root/proj/x.md`) can never map onto a local
//      mirror cwd, so even a "touch" would expand nothing.
//
// This module closes all three without a single line of core change:
//   • `noteTouchedPath` turns an rw_* file touch into the FULL ancestor chain
//     below the workspace root (the same shape core's descendantDirsBetween
//     produces — every level, not just the deepest);
//   • `refreshTouched` stats each level's base and local files, pulls the ones
//     that changed, and returns the chain's current contents;
//   • `buildInstructionMessage` renders that into ONE user message whose source
//     is our OWN kind, so the core's `agent-instructions` state machine never
//     confuses it for its own (that is what keeps the two paths from fighting).
//
// Everything here is best-effort and synchronous-safe: an offline machine must
// never hang a tool call or a prompt assembly, so every remote step is guarded
// and every caller is expected to treat a rejection as "no injection".

import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { joinRemotePath, relPathUnder } from './paths.js'
import { INSTRUCTION_MAX_BYTES, INSTRUCTION_CANDIDATES, syncInstructionsToMirror } from './instructions.js'

/** The message source kind this plugin owns. Deliberately NOT the core's
 *  `agent-instructions`: consumers fall through unknown kinds, and the core's
 *  reconcile only claims messages carrying its own kind. */
export const REMOTE_INSTRUCTIONS_KIND = 'dsh-remote-instructions'

/**
 * The user-message factory hanging off the `llm` service, when that service
 * actually exposes one.
 *
 * DSH 0.2.1 keeps `createUserMessage` as a module export of
 * `@deepseek-ai/dsh-llm`, not a method of the `LlmRuntime` service. Probing
 * `ctx.get('llm')` therefore returns null on current Desktop builds, and the
 * caller must fall through to {@link loadBundledUserMessageFactory}.
 *
 * @param {object|null|undefined} llm - `ctx.get('llm')`, or a test double.
 * @returns {Function|null}
 */
export function pickUserMessageFactory(llm) {
  if (llm && typeof llm.createUserMessage === 'function') {
    return (input) => llm.createUserMessage(input)
  }
  const nested = llm && llm.default
  if (nested && typeof nested.createUserMessage === 'function') {
    return (input) => nested.createUserMessage(input)
  }
  return null
}

/** Module-level `createUserMessage` from the harness's dsh-llm, if resolvable. */
let bundledUserMessageFactory
/**
 * Load `@deepseek-ai/dsh-llm`'s `createUserMessage`.
 *
 * The package is not a declared dependency of this plugin (the compatibility
 * gate would then have to peer-range it). Inside a DSH profile it is a sibling
 * in `node_modules`, and Node walks up from this file to find it. A missing
 * package returns null so the built-in identified message is used instead.
 *
 * @returns {Function|null}
 */
export function loadBundledUserMessageFactory() {
  if (bundledUserMessageFactory !== undefined) return bundledUserMessageFactory
  try {
    const req = createRequire(import.meta.url)
    const mod = req('@deepseek-ai/dsh-llm')
    bundledUserMessageFactory = mod && typeof mod.createUserMessage === 'function'
      ? mod.createUserMessage
      : null
  } catch {
    bundledUserMessageFactory = null
  }
  return bundledUserMessageFactory
}

/**
 * Guarantee the session-restore invariant: `message.id` is a non-empty string.
 *
 * DSH 0.2.1 (`dsh-session` `assertMessageEventShape`) rejects the whole log
 * with "lacks an identified message" when any user message has no id. A
 * factory that already stamped one is returned unchanged.
 *
 * @param {object|null} message - a factory result, or null to use `fallback`.
 * @param {object} fallback - `{ role, content, source }` used when `message` is empty.
 * @returns {object}
 */
export function ensureMessageId(message, fallback) {
  const base = message && typeof message === 'object' ? message : fallback
  if (typeof base.id === 'string' && base.id !== '') return base
  return {
    ...fallback,
    ...base,
    role: base.role || fallback.role,
    id: randomUUID(),
  }
}

/** Total byte budget for one injected batch (the core's own budget is similar). */
export const INSTRUCTION_MESSAGE_MAX_BYTES = 16 * 1024

/** Per-session throttle for the stat-and-refresh sweep, in milliseconds. */
export const REFRESH_THROTTLE_MS = 30 * 1000

/**
 * Split a remote path into the ancestor directories strictly BELOW `root`,
 * root-excluded — the core's `ancestorChain(cwd, dir).slice(1)` shape.
 *
 * Reading `<root>/a/b/c.ts` yields `['a', 'a/b']`, so `a/AGENTS.md` and
 * `a/b/AGENTS.md` are both in scope while `<root>/AGENTS.md` (the baseline
 * layer) is not re-scanned. A path at or above the root yields `[]`.
 *
 * @param {string} root - the workspace root (remote absolute path).
 * @param {string} touched - the touched remote path.
 * @returns {string[]} workspace-relative directory prefixes, shallow → deep.
 */
export function descendantDirs(root, touched) {
  const rootRel = relPathUnder(String(root || ''), String(touched || ''))
  if (!rootRel) return []
  const parts = rootRel.split('/').filter(Boolean)
  // The last part is the file itself; the chain stops at its directory.
  parts.pop()
  const out = []
  let cur = ''
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part
    out.push(cur)
  }
  return out
}

/**
 * Which instruction files a touch puts in scope, as workspace-relative paths:
 * each directory contributes its base files before its local overlays.
 *
 * @param {string} root - workspace root.
 * @param {string} touched - touched path.
 * @param {number} depth - how many trailing chain levels to include (0 = none,
 *   which is what "touched a file directly in the root" means).
 * @returns {string[]} candidate relative paths.
 */
export function instructionCandidates(root, touched, depth = Infinity) {
  const dirs = descendantDirs(root, touched)
  // `depth: 0` means "no chain level" (the touched file sits directly in the
  // root): `slice(-0)` would return the WHOLE array, so this needs its own branch.
  const chain = depth === 0 ? [] : (Number.isFinite(depth) ? dirs.slice(-depth) : dirs)
  const out = []
  for (const dir of chain) {
    for (const name of INSTRUCTION_CANDIDATES) out.push(`${dir}/${name}`)
  }
  return out
}

/**
 * A digest of an instruction's content, used to inject a given version once.
 * Size + mtime is not enough: a same-size edit inside one second would slip
 * through, and a spurious re-injection costs prompt budget.
 *
 * @param {Buffer|string} content
 * @returns {string}
 */
export function contentDigest(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8')
  // A 16-char prefix is plenty for "did this text change" within one session,
  // and keeps the tracker's maps small.
  return createHash('sha256').update(buf).digest('hex').slice(0, 16)
}

/**
 * Per-session injection state: which (remote path → digest) pairs have already
 * been delivered, plus the last sweep time for throttling.
 *
 * @returns {object} a tracker with `shouldInject`, `markInjected`, `removed`, and `throttled`.
 */
export function createInjectionTracker({ throttleMs = REFRESH_THROTTLE_MS } = {}) {
  /** sessionId → { injected: Map<relPath, digest>, lastSweep: number } */
  const sessions = new Map()
  const stateFor = (sessionId) => {
    const key = String(sessionId || 'unscoped')
    let s = sessions.get(key)
    if (!s) { s = { injected: new Map(), lastSweep: 0 }; sessions.set(key, s) }
    return s
  }
  return {
    /** Whether a sweep may run now (the throttle gate). */
    throttled(sessionId, now = Date.now()) {
      const s = stateFor(sessionId)
      return now - s.lastSweep < throttleMs
    },
    /** Record that a sweep happened now. */
    swept(sessionId, now = Date.now()) {
      stateFor(sessionId).lastSweep = now
    },
    /** Whether this exact content has NOT been delivered to this session yet. */
    shouldInject(sessionId, rel, digest) {
      return stateFor(sessionId).injected.get(rel) !== digest
    },
    /** Mark one file's content as delivered. */
    markInjected(sessionId, rel, digest) {
      stateFor(sessionId).injected.set(rel, digest)
    },
    /** Every rel path this session has been given, for scoped reconciliation. */
    injectedRels(sessionId) {
      return stateFor(sessionId).injected.keys()
    },
    /**
     * Files injected before that are gone from a sweep LIMITED to `covers`.
     *
     * Scoping matters in both directions: a file outside the swept chain was
     * never examined, so it must keep its record (dropping it would re-inject
     * live rules later and, worse, could report a live rule as removed).
     *
     * @param {string} sessionId
     * @param {Set<string>} present - rel paths the sweep actually found.
     * @param {(rel: string) => boolean} covers - whether the sweep covered a rel.
     * @returns {string[]} rel paths to report as removed.
     */
    removedInScope(sessionId, present, covers) {
      const s = stateFor(sessionId)
      const out = []
      for (const rel of [...s.injected.keys()]) {
        if (typeof covers === 'function' && !covers(rel)) continue
        if (present.has(rel)) continue
        out.push(rel)
        s.injected.delete(rel)
      }
      return out
    },
    /**
     * Files that were injected before but no longer exist remotely — the model
     * must be told, or it keeps following rules that were deleted.
     * @returns {string[]} rel paths to report as removed.
     */
    removed(sessionId, stillPresent) {
      return this.removedInScope(sessionId, stillPresent, null)
    },
    /** Forget a session entirely (its cwd changed, or it went away). */
    reset(sessionId) {
      sessions.delete(String(sessionId || 'unscoped'))
    },
    /** Every session currently tracked (diagnostics/tests). */
    sessions() {
      return [...sessions.keys()]
    },
  }
}

/**
 * Whether a remote stat/read failure means "this path does not exist" rather
 * than "this request failed" (issue #579).
 *
 * Only the former may be reported as a removed instruction. ssh2's SFTP engine
 * rejects with the numeric SFTP status code (2 = SSH_FX_NO_SUCH_FILE, which is
 * also what sftp-server returns for ENOTDIR), Node-style surfaces use
 * ENOENT/ENOTDIR, and a few in-memory surfaces only carry the message. A
 * timeout, a dead channel or a permission error says NOTHING about existence.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function missingRemotePath(error) {
  const code = error && error.code
  if (code === 2 || code === 'ENOENT' || code === 'ENOTDIR') return true
  return /ENOENT|ENOTDIR|no such file/i.test(String((error && error.message) || ''))
}

/**
 * Fetch the CURRENT content of one instruction candidate from the remote and
 * mirror it locally, three-way safe (a local edit is never clobbered).
 *
 * Returns null when the file does not exist remotely — that is a normal answer,
 * not an error, since most directories carry no instruction file. Any OTHER
 * failure is rethrown instead of being folded into that answer: treating a
 * transient timeout/disconnect as "missing" made the caller announce a false
 * `Removed on the remote host` reminder for a rule that was still in effect
 * (issue #579).
 *
 * @param {object} sftp - promisified sftp surface.
 * @param {string} remoteRoot - workspace root.
 * @param {string} rel - workspace-relative candidate path.
 * @param {string} mirrorDir - local mirror root.
 * @returns {Promise<{rel: string, remote: string, content: string, digest: string, mirrored: boolean}|null>}
 * @throws {Error} when stat/readFile fails for a reason other than a missing path.
 */
export async function fetchInstruction(sftp, remoteRoot, rel, mirrorDir) {
  const remote = joinRemotePath(remoteRoot, rel)
  let st
  try { st = await sftp.stat(remote) } catch (error) {
    if (missingRemotePath(error)) return null
    throw error
  }
  if (!st || (typeof st.isDirectory === 'function' && st.isDirectory())) return null
  const size = typeof st.size === 'number' ? st.size : 0
  if (size > INSTRUCTION_MAX_BYTES) {
    // Too large to inject whole: report the file, not its text.
    return { rel, remote, content: '', digest: `oversize:${size}`, mirrored: false, oversizeBytes: size }
  }
  let buf
  try { buf = await sftp.readFile(remote) } catch (error) {
    if (missingRemotePath(error)) return null
    throw error
  }
  const digest = contentDigest(buf)
  let mirrored = false
  if (mirrorDir) {
    try {
      // Apply the same three-way conflict rules as the initial scan.
      const file = { rel, content: buf, size, mtime: st.mtime || 0 }
      mirrored = syncInstructionsToMirror([file], mirrorDir).present.has(rel)
    } catch { /* a mirror failure must not lose the instruction itself */ }
  }
  return { rel, remote, content: buf.toString('utf8'), digest, mirrored }
}

/**
 * Sweep the ancestor chain of a touched path and return the instructions that
 * should enter the context now.
 *
 * @param {object} arg
 * @param {object} arg.sftp
 * @param {string} arg.remoteRoot - workspace root.
 * @param {string} arg.touched - the touched remote path.
 * @param {string} arg.mirrorDir - local mirror.
 * @param {object} arg.tracker - from {@link createInjectionTracker}.
 * @param {string} arg.sessionId
 * @param {number} [arg.depth] - chain depth to consider (default: whole chain).
 * @param {number} [arg.maxBytes] - byte budget ONE message may carry (default:
 *   {@link INSTRUCTION_MESSAGE_MAX_BYTES}); only what fits is marked delivered.
 * @returns {Promise<{items: Array, removed: string[]}>} new/changed files and removals.
 */
export async function refreshTouched({ sftp, remoteRoot, touched, mirrorDir, tracker, sessionId, depth, maxBytes }) {
  const candidates = instructionCandidates(remoteRoot, touched, depth)
  if (!candidates.length) return { items: [], removed: [] }
  const found = []
  const present = new Set()
  // Candidates whose sweep FAILED for a transient reason (timeout, dead
  // channel): they were never really examined, so their absence from `present`
  // must not be read as "deleted" (issue #579).
  const unchecked = new Set()
  for (const rel of candidates) {
    let got
    try { got = await fetchInstruction(sftp, remoteRoot, rel, mirrorDir) }
    catch { unchecked.add(rel); continue }
    if (!got) continue
    found.push(got)
    present.add(got.rel)
  }
  const items = found.filter((f) => tracker.shouldInject(sessionId, f.rel, f.digest))
  // Issue #579: mark a file as delivered only when it actually made it into the
  // message. buildInstructionMessage drops the overflow past its byte budget,
  // and marking BEFORE that drop made an over-budget candidate permanently
  // invisible to the session: never delivered, and never offered again. The
  // selection below is the same greedy pass the renderer runs (same order, same
  // bytes), so a deferred file is simply retried on the next touch.
  // The caller's display formatter is not available here; it only normalizes
  // the absolute remote path (see lib/main.js toDisplayPath), so measuring that
  // path unchanged matches the rendered bytes. Even at a divergence this errs
  // safe: a file that a shorter formatter would have squeezed in is merely
  // deferred to the next touch instead of being dropped for good.
  const budget = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : INSTRUCTION_MESSAGE_MAX_BYTES
  const delivered = new Set(budgetedInstructionBlocks(items, budget, (p) => p).sent)
  for (const f of items) if (delivered.has(f.rel)) tracker.markInjected(sessionId, f.rel, f.digest)
  // Removal notices must be scoped to the directories THIS touch covers — both
  // directions matter:
  //   • a file that no longer exists anywhere in the covered chain is gone;
  //   • a file outside the covered chain was simply never looked at, so its
  //     absence from `present` says nothing (and must not delete its record,
  //     or the model would be told a live rule vanished).
  //   • a file INSIDE the chain whose stat/read failed transiently was equally
  //     never examined — same rule (issue #579).
  const scope = new Set(candidates)
  const covers = rel => scope.has(rel) && !unchecked.has(rel)
  // Only files INSIDE the covered chain can be judged by this sweep: a record
  // for some other subtree was simply not examined, so its absence from
  // `present` means nothing there.
  const removed = tracker.removedInScope(sessionId, present, covers)
  return { items, removed }
}

/**
 * One rendered instruction block — the exact bytes the message carries.
 *
 * Shared by the renderer and by {@link refreshTouched}'s bookkeeping so "what
 * was delivered" and "what was marked delivered" cannot drift apart (issue
 * #579).
 *
 * @param {object} item - from {@link refreshTouched}.
 * @param {(p: string) => string} display - path formatter.
 * @returns {string}
 */
function instructionBlock(item, display) {
  return item.oversizeBytes
    ? `### ${display(item.remote)}\n(too large to inject: ${item.oversizeBytes} bytes — read it with rw_read_file if you need its rules)`
    : `### ${display(item.remote)}\n${item.content}`
}

/**
 * Greedy byte-budget pass over the candidate items, in candidate order.
 *
 * @param {Array} items - from {@link refreshTouched}.
 * @param {number} maxBytes - budget for the per-file blocks.
 * @param {(p: string) => string} display - path formatter.
 * @returns {{blocks: string[], sent: string[], truncated: string[], used: number}}
 *   rendered blocks, the rel paths they carry, the display paths that were
 *   dropped, and the bytes consumed.
 */
function budgetedInstructionBlocks(items, maxBytes, display) {
  const blocks = []
  const sent = []
  const truncated = []
  let used = 0
  for (const item of items || []) {
    const head = instructionBlock(item, display)
    const bytes = Buffer.byteLength(head, 'utf8')
    if (used + bytes > maxBytes) { truncated.push(display(item.remote)); continue }
    used += bytes
    blocks.push(head)
    sent.push(item.rel)
  }
  return { blocks, sent, truncated, used }
}

/**
 * Render the injection batch into ONE user message.
 *
 * The shape mirrors what the core produces for its own incremental batches —
 * a system-reminder-framed body with per-file sections — so the model reads the
 * two identically while the SOURCE kind keeps them distinguishable.
 *
 * @param {Array} items - from {@link refreshTouched}.
 * @param {string[]} removed - rel paths that no longer exist.
 * @param {object} [opts]
 * @param {number} [opts.maxBytes]
 * @param {(p: string) => string} [opts.display] - path formatter for sections.
 * @param {(text: string, source: object) => object} [opts.createUserMessage] -
 *   the core message factory when available.
 * @returns {object|null} a user message, or null when there is nothing to say.
 */
export function buildInstructionMessage(items, removed, opts = {}) {
  const maxBytes = Number(opts.maxBytes) || INSTRUCTION_MESSAGE_MAX_BYTES
  const display = typeof opts.display === 'function' ? opts.display : (p) => p
  const factory = typeof opts.createUserMessage === 'function' ? opts.createUserMessage : null
  if ((!items || !items.length) && (!removed || !removed.length)) return null
  const { blocks, sent, truncated, used } = budgetedInstructionBlocks(items, maxBytes, display)
  if (removed && removed.length) {
    const line = `Removed on the remote host (no longer in effect): ${removed.map((r) => display(r)).join(', ')}`
    if (used + Buffer.byteLength(line, 'utf8') <= maxBytes) blocks.push(line)
  }
  if (truncated.length) {
    blocks.push(`Workspace instruction budget ${maxBytes} bytes: truncated ${truncated.join(', ')}`)
  }
  if (!blocks.length) return null
  const text = [
    '<system-reminder>',
    'Remote workspace instructions for the directories you just touched. These are the CURRENT contents from the remote host, delivered because you accessed files under them.',
    '',
    blocks.join('\n\n'),
    '</system-reminder>',
  ].join('\n')
  const source = { kind: REMOTE_INSTRUCTIONS_KIND, form: 'instructions', changes: sent.map((rel) => ({ path: rel, change: 'changed' })) }
  const content = [{ type: 'text', text }]
  const fallback = { role: 'user', content, source }
  let built = null
  if (factory) {
    try { built = factory({ content, source }) } catch { built = null }
  }
  // Session restore requires message.id (issue #75). A factory that throws or
  // omits id must not store a bare object — that rejects the whole log.
  return ensureMessageId(built, fallback)
}
