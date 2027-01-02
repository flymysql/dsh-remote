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
  // CRLF only. A bare CR is a real character of the file (old Mac line endings,
  // or a control character inside a line) and is shown verbatim by
  // rw_read_file/previewRemoteFile, so rewriting it to LF changed stored bytes
  // and let unrelated text match (issue #574).
  return String(text).replace(/\r\n/g, '\n')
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

  const haystack = normalizeNewlines(body)
  const needle = normalizeNewlines(oldText)
  if (!needle) throw new Error('rw_edit: old text must not be empty')
  const replacement = normalizeNewlines(newText)
  const limit = count === 0 ? 1 : Math.max(1, Math.trunc(count))
  const fileEol = meta.eol === 'crlf' ? '\r\n' : '\n'
  // Walk the original offsets only as far as the requested matches. A per-byte
  // JS array and index map would dwarf the file at the default 50 MiB limit.
  let rawOffset = 0, viewOffset = 0
  function originalOffset(target) {
    if (body.length === haystack.length) return target
    while (viewOffset < target) {
      if (body[rawOffset] === '\r' && body[rawOffset + 1] === '\n') rawOffset++
      rawOffset++
      viewOffset++
    }
    return rawOffset
  }

  const parts = []
  let hits = 0, from = 0, last = 0
  for (let at; (at = haystack.indexOf(needle, from)) !== -1;) {
    from = at + needle.length
    if (++hits > limit) continue // count all ambiguous matches for the error
    const start = originalOffset(at)
    const end = originalOffset(from)
    const eol = meta.eol === 'mixed' ? eolAtLine(body, start, fileEol) : fileEol
    parts.push(body.slice(last, start), eol === '\r\n' ? replacement.replace(/\n/g, '\r\n') : replacement)
    last = end
    if (count && hits >= limit) break
  }
  if (!hits) return { ok: false, reason: 'not-found', ...meta }
  if (!count && hits > 1) return { ok: false, reason: 'ambiguous', hits, ...meta }
  parts.push(body.slice(last))
  return { ok: true, out: (meta.bom ? '\ufeff' : '') + parts.join(''), replaced: hits, ...meta }
}

/**
 * One agent-facing line describing a file's newline style (and encoding, when
 * it is not plain UTF-8), for the read view footer and for edit failures. Kept
 * here so the two tools cannot drift.
 *
 * @param {{ eol: string, bom: boolean, encoding?: string }} meta
 * @returns {string}
 */
export function describeTextMeta(meta) {
  const style = meta.eol === 'crlf'
    ? 'CRLF line endings'
    : meta.eol === 'mixed' ? 'mixed CRLF/LF line endings' : 'LF line endings'
  const enc = meta.encoding ? String(meta.encoding).toLowerCase().replace(/[_\s]+/g, '-') : ''
  const legacy = enc && enc !== 'utf-8' && enc !== 'utf8'
  if (legacy) {
    const label = enc === 'utf-16le' ? 'UTF-16 LE' : enc === 'utf-16be' ? 'UTF-16 BE' : enc.toUpperCase()
    return `${label} encoding, ${style}` + (meta.bom ? ' and a leading BOM' : '')
  }
  return style + (meta.bom ? ' and a leading UTF-8 BOM' : '')
}
