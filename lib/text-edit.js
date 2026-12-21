// Line-ending and BOM handling for the literal-replacement tools.
//
// Issue #457: `rw_read_file` shows LF text (it normalizes CRLF for display),
// but `rw_edit` used to match against the RAW bytes. On a CRLF file every
// `old_string` the model copied out of the read view therefore missed, and the
// only feedback was "old text not found" — no 409, no hint that the newline
// style was the mismatch. Models burned several turns probing the file with
// `rw_exec` before giving up and rewriting it.
//
// The fix has two halves, and this module owns both:
//   · matching ignores CRLF vs LF and a leading UTF-8 BOM, so a match copied
//     from `rw_read_file` is valid against any of the three line-ending
//     styles;
//   · the replacement is written back with the FILE's own line ending for the
//     line it lands on, so editing a CRLF file never leaves mixed endings
//     behind (the old code spliced LF into CRLF files).
//
// Everything outside the replaced span is left byte-for-byte untouched —
// including a BOM, which is re-attached rather than dropped.

/**
 * Line-ending style and BOM of a decoded text.
 *
 * The `eol` classification is the same one `previewRemoteFile` reports to the
 * editor (lib/remote-fs.js), so the model and the UI are told the same thing.
 *
 * @param {string} text
 * @returns {{ eol: 'lf'|'crlf'|'mixed', bom: boolean }}
 */
export function detectTextMeta(text) {
  const s = String(text == null ? '' : text)
  const bom = s.charCodeAt(0) === 0xfeff
  const body = bom ? s.slice(1) : s
  const crlf = /\r\n/.test(body)
  // A bare CR, or a bare LF in a file that also has CRLF, is a mixed file: it
  // must not be rewritten wholesale, only where an edit actually lands.
  const mixed = /\r(?!\n)/.test(body) || (crlf && /(^|[^\r])\n/.test(body))
  return { eol: mixed ? 'mixed' : crlf ? 'crlf' : 'lf', bom }
}

/** One spelling of a line break, so a literal match never depends on style. */
function normalizeNewlines(text) {
  return String(text).replace(/\r\n?/g, '\n')
}

/**
 * The same text with every line break spelled LF, plus a map from each LF-view
 * index back to the original index. The map is what lets us replace in the
 * ORIGINAL string (so untouched bytes stay untouched) after matching in the
 * normalized one.
 *
 * @param {string} text
 * @returns {{ text: string, map: Int32Array }}
 */
function normalizeWithMap(text) {
  const out = []
  const map = new Int32Array(text.length + 1)
  let i = 0
  while (i < text.length) {
    map[out.length] = i
    if (text[i] === '\r') {
      out.push('\n')
      i += text[i + 1] === '\n' ? 2 : 1
      continue
    }
    out.push(text[i])
    i += 1
  }
  map[out.length] = text.length
  return { text: out.join(''), map }
}

/**
 * The line ending in use at `index`, for a file whose style is mixed.
 * Falls back to `fallback` when the text has no line break at all.
 *
 * @param {string} text
 * @param {number} index
 * @param {string} fallback
 * @returns {string}
 */
function eolAtLine(text, index, fallback) {
  const next = text.indexOf('\n', index)
  if (next !== -1) return next > 0 && text[next - 1] === '\r' ? '\r\n' : '\n'
  const prev = text.lastIndexOf('\n', index - 1)
  if (prev === -1) return fallback
  return prev > 0 && text[prev - 1] === '\r' ? '\r\n' : '\n'
}

/**
 * Plan a literal replacement against a file's decoded content.
 *
 * Returns `{ ok: false, reason }` instead of throwing so the caller can phrase
 * the agent-facing error (it knows the path and the tool name).
 *
 * @param {string} content - the file's decoded content, exactly as stored.
 * @param {string} oldText - literal text to find.
 * @param {string} newText - replacement.
 * @param {{ count?: number }} [options] - 0/absent means "must be unique".
 * @returns {{ ok: true, out: string, replaced: number, eol: string, bom: boolean }
 *   | { ok: false, reason: 'not-found'|'ambiguous', hits?: number, eol: string, bom: boolean }}
 */
export function planLiteralReplacement(content, oldText, newText, options = {}) {
  const count = Number(options.count) || 0
  const raw = String(content == null ? '' : content)
  const meta = detectTextMeta(raw)
  const body = meta.bom ? raw.slice(1) : raw

  const { text: haystack, map } = normalizeWithMap(body)
  const needle = normalizeNewlines(oldText)
  const replacement = normalizeNewlines(newText)

  const hits = []
  let from = 0
  let at
  while ((at = haystack.indexOf(needle, from)) !== -1) {
    hits.push(at)
    from = at + needle.length
  }
  if (!hits.length) return { ok: false, reason: 'not-found', eol: meta.eol, bom: meta.bom }
  if (count === 0 && hits.length > 1) {
    return { ok: false, reason: 'ambiguous', hits: hits.length, eol: meta.eol, bom: meta.bom }
  }

  const n = count === 0 ? 1 : Math.min(Math.max(count, 1), hits.length)
  // Re-apply the file's own line ending to the inserted text. A file that
  // mixes styles keeps each line as it was: the inserted text follows the line
  // the match starts on.
  const fileEol = meta.eol === 'crlf' ? '\r\n' : '\n'
  let out = body
  for (let i = n - 1; i >= 0; i--) {
    const start = hits[i]
    const originalStart = map[start]
    const originalEnd = map[start + needle.length]
    const eol = meta.eol === 'mixed' ? eolAtLine(body, originalStart, fileEol) : fileEol
    const inserted = eol === '\r\n' ? replacement.replace(/\n/g, '\r\n') : replacement
    out = out.slice(0, originalStart) + inserted + out.slice(originalEnd)
  }

  return { ok: true, out: (meta.bom ? '\ufeff' : '') + out, replaced: n, eol: meta.eol, bom: meta.bom }
}

/**
 * One agent-facing line describing a file's newline style, for the read view
 * footer and for edit failures. Kept here so the two tools cannot drift.
 *
 * @param {{ eol: string, bom: boolean }} meta
 * @returns {string}
 */
export function describeTextMeta(meta) {
  const style = meta.eol === 'crlf'
    ? 'CRLF line endings'
    : meta.eol === 'mixed' ? 'mixed CRLF/LF line endings' : 'LF line endings'
  return style + (meta.bom ? ' and a leading UTF-8 BOM' : '')
}
