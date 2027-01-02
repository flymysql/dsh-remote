// dsh-remote — portable recursive search over SFTP.
// Replaces `find … -exec grep` (which needs a POSIX shell and dies on
// Windows remotes). Walks the remote tree over SFTP readdir/stat/readFile with
// the same bounded-parallelism + ignore rules as the mirror sync.
import { joinRemotePath, relPathUnder, shq } from './paths.js'
import { parseIgnoreRule } from './ignore.js'
import { detectEncoding, readTextBuffer } from './text-encoding.js'

function mapLimit(items, limit, fn) {
  const limitN = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      try { await fn(items[i], i) } catch { /* per-item errors are the fn's concern */ }
    }
  }
  const workers = []
  for (let w = 0; w < limitN; w++) workers.push(worker())
  return Promise.all(workers)
}

/**
 * fnmatch-lite for the `glob` filter (matches the entry BASENAME).
 *
 * Issue #579: this used to translate the pattern into a RegExp (`*` → `[^/]*`,
 * `**` → `.*`) and hand it to the regex engine. Every `*` became a quantifier,
 * so a query made of a few `*a` fragments plus a suffix that cannot match made
 * the engine enumerate every way of splitting the input between those
 * quantifiers: exponential backtracking (measured with the old code: 16
 * fragments × 32 characters ≈ 5s) — on the Node.js main thread, freezing every
 * other request the plugin serves. This matcher walks the pattern token by
 * token while keeping the set of text offsets the prefix can end at, so the
 * worst case is O(pattern × text) and can never explode.
 *
 * Matching results are byte-for-byte identical to the RegExp translation it
 * replaces, including its quirks: `*` never crosses `/`, `**` does (but a
 * newline stays unmatchable, as `.` was), and every other character is literal.
 */
export function matchGlob(name, glob) {
  const text = String(name)
  const pattern = String(glob || '')
  const length = text.length
  // reachable[j] === 1 ⇔ the pattern prefix consumed so far can match text[0..j).
  let reachable = new Uint8Array(length + 1)
  reachable[0] = 1
  for (let i = 0; i < pattern.length;) {
    const c = pattern[i]
    const next = new Uint8Array(length + 1)
    if (c === '*') {
      const any = pattern[i + 1] === '*'
      i += any ? 2 : 1
      // A star may swallow any run of allowed characters, so positions stay
      // reachable from any earlier reachable one until a forbidden char.
      let open = 0
      for (let j = 0; j <= length; j++) {
        if (reachable[j]) open = 1
        if (open) next[j] = 1
        if (j < length && (any ? text[j] === '\n' : text[j] === '/')) open = 0
      }
    } else if (c === '?') {
      i++
      for (let j = 0; j < length; j++) if (reachable[j] && text[j] !== '/') next[j + 1] = 1
    } else {
      i++
      for (let j = 0; j < length; j++) if (reachable[j] && text[j] === c) next[j + 1] = 1
    }
    reachable = next
    let alive = false
    for (let j = 0; j <= length; j++) if (reachable[j]) { alive = true; break }
    if (!alive) return false
  }
  return reachable[length] === 1
}

/**
 * Recursively search a remote directory.
 *
 * Cancellation (issue #44): the walk takes an AbortSignal and checks it at every
 * directory and every entry. Before this it was completely uninterruptible —
 * no signal was accepted and no flag was consulted — so a large-tree search
 * could never be stopped: DSH tool cancellation is *cooperative*
 * (@deepseek-ai/dsh-tool-call-timeout-policy can only ask a tool to stop), which
 * meant `session/cancel`, steering, and the tool timeout policy all had no
 * effect and the turn stayed `running` forever. On abort we return the partial
 * result instead of throwing, so the model still gets whatever was found.
 *
 * @param {object} sftp - pooled SFTP client
 * @param {string} rootDir
 * @param {object} opts - `signal` (AbortSignal), `maxDurationMs`, plus the caps below
 * @returns {Promise<{matches: Array<{path, line, text}>, scanned: number, truncated: boolean, cancelled?: boolean}>}
 */
export async function searchTree(sftp, rootDir, opts = {}) {
  const {
    regex,             // RegExp (already compiled with ignoreCase where asked)
    glob,              // optional basename glob filter
    contextLines = 0,
    maxMatches = 500,
    maxDepth = 12,
    maxFiles = 20000,
    maxScanBytes = 1024 * 1024,
    maxDurationMs = 0, // 0 = no wall-clock budget
    isIgnored = () => false,
    signal,
    explicitEncoding,
    fallbackEncoding = 'utf-8',
  } = opts

  const matches = []
  let scanned = 0
  let truncated = false
  let cancelled = false
  const startedAt = Date.now()

  /** True when the caller asked us to stop (abort, time budget, or a full cap). */
  const shouldStop = () => {
    if (cancelled || truncated) return true
    if (signal && signal.aborted) { cancelled = true; return true }
    if (maxDurationMs > 0 && Date.now() - startedAt >= maxDurationMs) { truncated = true; return true }
    // A full cap is itself the honest truncation signal — there may be more
    // matches beyond it in files this walk never reads. Before this branch,
    // `truncated` was only set when a FURTHER match arrived past the cap, but
    // the per-entry guard skips remaining files unread, so a cap filled exactly
    // on a file's last matching line never set it: shouldStop never fired, the
    // directory loop burned a readdir round-trip on every remaining directory,
    // and the walk ended with truncated:false while dropping matches (or said
    // TRUNCATED only after maxDurationMs burned). Continues the issue #44
    // hardening: a cancellable walk must also stop for its own caps.
    if (matches.length >= maxMatches) { truncated = true; return true }
    return false
  }

  const walk = async (dir, depth) => {
    if (shouldStop() || scanned >= maxFiles) return
    let entries = []
    try { entries = (await sftp.readdir(dir)) || [] } catch { return }
    const dirs = []
    for (const e of entries) {
      const name = String(e.filename)
      if (name === '.' || name === '..') continue
      if (e.attrs && e.attrs.isSymbolicLink && e.attrs.isSymbolicLink()) continue
      const isDir = !!(e.attrs && e.attrs.isDirectory && e.attrs.isDirectory())
      if (isDir) dirs.push(name)
    }
    // Depth-first, dirs first, but stop as soon as we hit caps.
    for (const name of dirs) {
      if (shouldStop() || scanned >= maxFiles) return
      if (depth <= 0) continue
      const sub = joinRemotePath(dir, name)
      // isIgnored receives the path RELATIVE to the search root (the same
      // contract sync has), so root-anchored ignore rules — `/proc/` when the
      // workspace is the filesystem root (issue #60), `Library/Caches/` in the
      // default search set — actually match here; a bare basename would never
      // satisfy an anchored pattern and those rules were silently dead.
      if (isIgnored(relPathUnder(rootDir, sub) || name, true)) continue
      await walk(sub, depth - 1)
    }
    if (shouldStop() || scanned >= maxFiles) return

    const fileNames = entries
      .filter((e) => !(e.attrs && e.attrs.isDirectory && e.attrs.isDirectory()) &&
        !(e.attrs && e.attrs.isSymbolicLink && e.attrs.isSymbolicLink()) &&
        !(typeof e.attrs?.isFile === 'function' && !e.attrs.isFile()))
      .map((e) => String(e.filename))
      .filter((n) => n !== '.' && n !== '..')
    await mapLimit(fileNames, 4, async (name) => {
      // Checked per entry: this is the loop that used to run for hours.
      if (shouldStop() || scanned >= maxFiles || matches.length >= maxMatches) return
      if (glob && !matchGlob(name, glob)) return
      const fp = joinRemotePath(dir, name)
      if (isIgnored(relPathUnder(rootDir, fp) || name, false)) return
      scanned++
      let st
      try { st = await (typeof sftp.lstat === 'function' ? sftp.lstat(fp) : sftp.stat(fp)) } catch { return }
      if (shouldStop()) return
      if ((st.isSymbolicLink && st.isSymbolicLink()) || (typeof st.isFile === 'function' && !st.isFile())) return
      if (st.size > maxScanBytes) return
      let buf
      try {
        buf = typeof sftp.readPartial === 'function'
          ? await sftp.readPartial(fp, 0, maxScanBytes + 1)
          : await sftp.readFile(fp)
      } catch { return }
      if (buf.length > maxScanBytes) return
      if (shouldStop()) return
      const detection = detectEncoding(buf)
      if (detection.binary) return
      const content = readTextBuffer(buf, { explicitEncoding, fallbackEncoding, detection }).text.replace(/\r\n/g, '\n')
      const lines = content.split('\n')
      const hitLines = new Set()
      for (let i = 0; i < lines.length; i++) {
        if (regex.test(lines[i])) {
          regex.lastIndex = 0
          for (let c = Math.max(0, i - contextLines); c <= Math.min(lines.length - 1, i + contextLines); c++) {
            hitLines.add(c)
          }
          if (matches.length >= maxMatches) { truncated = true; return }
        }
      }
      if (hitLines.size) {
        for (const ln of [...hitLines].sort((a, b) => a - b)) {
          if (matches.length >= maxMatches) { truncated = true; return }
          matches.push({ path: fp, line: ln + 1, text: lines[ln] })
        }
      }
    })
  }

  await walk(rootDir, maxDepth)
  if (scanned >= maxFiles) truncated = true
  return { matches, scanned, truncated, cancelled }
}

/**
 * Map one reported hit back to the absolute remote path the rest of the plugin
 * prints. The tools run with cwd = the search root (see searchViaShell) and are
 * given '.', so they report './src/a.ts'; the SFTP walk reports the absolute
 * path for the same file.
 */
function absoluteMatchPath(p, rootDir) {
  const rel = String(p).replace(/^\.\//, '')
  return rel.startsWith('/') ? rel : joinRemotePath(rootDir, rel)
}

function parseGrepLines(stdout, maxMatches, rootDir, contextLines = 0) {
  const matches = []
  let truncated = false
  const rawLines = String(stdout || '').split('\n')
  if (!(contextLines > 0)) {
    for (const line of rawLines) {
      if (!line) continue
      const m = line.match(/^(.*?):(\d+):(.*)$/)
      if (!m) continue
      if (matches.length >= maxMatches) { truncated = true; break }
      matches.push({ path: absoluteMatchPath(m[1], rootDir), line: Number(m[2]), text: m[3] })
    }
    return { matches, truncated }
  }

  // rg -C / grep -C delimit non-adjacent hunks with `--`, format matching lines
  // as `<path>:<line>:<text>`, and format context lines as `<path>-<line>-<text>`.
  // Identify real `<path>` prefixes from match lines inside each hunk so hyphens
  // inside filenames (e.g. `./a-1-b.ts`) and `:digits:` inside context text
  // (e.g. `./a.ts-9-err:42:msg`) are never misparsed (issue #532).
  const hunks = []
  let cur = []
  for (const line of rawLines) {
    if (line === '--') {
      if (cur.length) { hunks.push(cur); cur = [] }
      continue
    }
    if (line) cur.push(line)
  }
  if (cur.length) hunks.push(cur)

  const matchPrefix = (line, p, sep) => {
    if (!line.startsWith(p + sep)) return null
    const rest = line.slice(p.length + 1)
    const m = sep === ':' ? rest.match(/^(\d+):(.*)$/) : rest.match(/^(\d+)-(.*)$/)
    return m ? { path: p, line: Number(m[1]), text: m[2] } : null
  }

  for (const hunk of hunks) {
    const colonPaths = []
    for (const line of hunk) {
      const m = line.match(/^(.*?):(\d+):(.*)$/)
      if (m && !colonPaths.includes(m[1])) colonPaths.push(m[1])
    }
    colonPaths.sort((a, b) => a.length - b.length)
    // Drop false colon-candidates that are actually context lines of a shorter
    // match path in the same hunk whose body happens to contain `:digits:`.
    const knownPaths = []
    for (const cand of colonPaths) {
      if (knownPaths.some((p) => matchPrefix(cand + ':0:', p, '-'))) continue
      knownPaths.push(cand)
    }
    // Try longest known path first when matching lines, in case one path is a
    // prefix of another.
    const lookupOrder = [...knownPaths].sort((a, b) => b.length - a.length)

    for (const line of hunk) {
      let parsed = null
      for (const p of lookupOrder) {
        parsed = matchPrefix(line, p, ':') || matchPrefix(line, p, '-')
        if (parsed) break
      }
      if (!parsed) {
        const m = line.match(/^(.*?):(\d+):(.*)$/) || line.match(/^(.*?)-(\d+)-(.*)$/)
        if (m) parsed = { path: m[1], line: Number(m[2]), text: m[3] }
      }
      if (!parsed) continue
      if (matches.length >= maxMatches) { truncated = true; return { matches, truncated } }
      matches.push({ path: absoluteMatchPath(parsed.path, rootDir), line: parsed.line, text: parsed.text })
    }
  }
  return { matches, truncated }
}

/** Number of DISTINCT files that produced a hit. NOT a scan count: the remote
 *  tool never reports how many files it opened, and inventing that number would
 *  be a lie. (The SFTP walk reports its own real scan count.) */
function distinctFiles(matches) {
  return new Set(matches.map((m) => m.path)).size
}

/**
 * Per-tool exclude flags for the search ignore rules.
 *
 * The fast path must apply the SAME rules as the SFTP walk (they arrive as
 * opts.ignorePatterns, built by lib/main.js from lib/ignore.js), but the tools
 * do not share a vocabulary: rg takes --glob, grep takes --exclude /
 * --exclude-dir. A basename rule maps 1:1. A rule containing a "/" (or a
 * leading "/") is anchored to the search root: rg can express that because it
 * runs with cwd = the search root, whereas grep's --exclude* only ever match
 * BASENAMES. Anchored rules are therefore passed to rg only, and grep still
 * descends into them -- a documented limitation of the grep fallback instead of
 * pretended parity (DEFAULT_SEARCH_IGNORE's 'Library/Caches/' is one).
 *
 * Every flag is shq-quoted: the whole thing is one remote shell line.
 */
function shellExcludes(patterns) {
  const rg = []
  const grep = []
  for (const raw of (Array.isArray(patterns) ? patterns : String(patterns || '').split('\n'))) {
    const rule = parseIgnoreRule(raw)
    if (!rule) continue
    if (rule.anchored) {
      rg.push('--glob=' + shq('!' + rule.pattern + (rule.dirOnly ? '/' : '')))
      continue
    }
    if (rule.dirOnly) {
      rg.push('--glob=' + shq('!' + rule.pattern + '/'))
      grep.push('--exclude-dir=' + shq(rule.pattern))
    } else {
      rg.push('--glob=' + shq('!' + rule.pattern))
      grep.push('--exclude=' + shq(rule.pattern))
    }
  }
  return { rg: rg.length ? ' ' + rg.join(' ') : '', grep: grep.length ? ' ' + grep.join(' ') : '' }
}

/**
 * POSIX fast path: 'rg' then 'grep -R'. Throws when the remote has neither, so
 * the caller can fall back to an SFTP walk (Windows / no grep).
 *
 * ignorePatterns (the raw lines lib/main.js compiled the SFTP walk's matcher
 * from) become per-tool exclude flags: the two tools spell them differently and
 * '-I' means opposite things, so the flag sets are built separately. Both tools
 * run from the search root so anchored rules match like the walk's.
 */
export async function searchViaShell(pool, rootDir, opts = {}) {
  const {
    pattern,
    ignoreCase = true,
    glob,
    contextLines = 0,
    maxMatches = 500,
    ignorePatterns = [],
    signal,
  } = opts
  // Honour an already-aborted signal before spawning a remote grep on a huge tree.
  if (signal && signal.aborted) {
    return { matches: [], scanned: 0, truncated: false, cancelled: true, via: 'none' }
  }
  const ex = shellExcludes(ignorePatterns)
  const ic = ignoreCase ? ' -i' : ''
  const ctx = contextLines > 0 ? ' -C ' + Number(contextLines) : ''
  const globFlag = glob ? ' --glob=' + shq(glob) : ''
  // -I is "ignore binary files" to grep but "--no-filename" to rg. rg must NOT
  // get it: without a file name every row is unusable and parseGrepLines drops
  // all of them, which silently turned every POSIX search into zero matches.
  // rg's own defaults make the fast path MISS files the SFTP walk returns:
  // hidden files/directories (rg skips dotfiles unless --hidden) and anything
  // .gitignore/.ignore/.rgignore excludes (unless --no-ignore). The plugin's
  // rules arrive as --glob excludes — .git/ among them — so --hidden cannot
  // resurface repository internals. One match PAST the cap is requested
  // because --max-count is per file: a file that fills the cap exactly would
  // otherwise look like a complete result.
  const rg = 'rg -n --no-heading' + ic + globFlag + ctx + ' --hidden --no-ignore' + ex.rg + ' --max-count ' + (maxMatches + 1) + ' -- ' + shq(pattern) + ' .'
  const grepGlob = glob ? ' --include=' + shq(glob) : ''
  const grep = 'grep -r -n -I -E' + ic + grepGlob + ctx + ex.grep + ' -- ' + shq(pattern) + ' .'
  // Both tools run from the search root: the ignore rules are anchored there,
  // and rg matches --glob patterns against paths relative to the cwd (with an
  // absolute search root, --glob=!Library/Caches/ matches nothing at all).
  const script = 'cd ' + shq(rootDir) + ' || exit 2; if command -v rg >/dev/null 2>&1; then ' + rg + '; elif command -v grep >/dev/null 2>&1; then ' + grep + '; else exit 127; fi'
  const res = await pool.exec(script, { timeoutMs: opts.timeoutMs, signal })
  // A cancelled call must return as cancelled (with whatever partial output the
  // remote produced), NOT throw: throwing would make searchRemote fall through
  // to the slower SFTP walk, i.e. keep running after the caller said stop.
  if (res.signal === 'ABORTED') {
    const partial = parseGrepLines(res.stdout, maxMatches, rootDir, contextLines)
    return { matches: partial.matches, scanned: distinctFiles(partial.matches), truncated: false, cancelled: true, via: 'none' }
  }
  // 0 = hits, 1 = no hits; other codes mean the tools are missing / failed.
  if (res.signal === 'TIMEOUT') throw new Error('search timed out')
  if (res.code !== 0 && res.code !== 1) throw new Error(res.stderr || 'search exit ' + res.code)
  const parsed = parseGrepLines(res.stdout, maxMatches, rootDir, contextLines)
  return {
    matches: parsed.matches,
    // DISTINCT files with hits, not match rows: the shell path cannot know how
    // many files the tool opened, so this must not pretend to be a scan count.
    scanned: distinctFiles(parsed.matches),
    truncated: parsed.truncated || /truncated|max-count/i.test(String(res.stderr || '')),
    via: /rg/.test(String(res.stderr || '')) ? 'rg' : 'grep',
  }
}

/** Prefer a POSIX grep/rg, fall back to the portable SFTP walk. */
export async function searchRemote(pool, rootDir, opts = {}) {
  if (pool && pool.platform !== 'windows') {
    try {
      const fast = await searchViaShell(pool, rootDir, opts)
      if (fast && Array.isArray(fast.matches)) return fast
    } catch (e) {
      // An abort is terminal, not a "try the slower fallback" signal.
      if (opts.signal && opts.signal.aborted) {
        return { matches: [], scanned: 0, truncated: false, cancelled: true, via: 'none' }
      }
    }
  }
  const sftp = await pool.sftp()
  return searchTree(sftp, rootDir, opts)
}
