// Shared text-encoding detection and lossless encoding for USER workspace files.
//
// Encoding compatibility: the editor and rw_* tools used to decode/encode every file with
// one global encoding (UTF-8 by default), so opening a GBK/GB18030/UTF-16
// source file showed mojibake and saving it silently rewrote the bytes as
// UTF-8. This module is the single decision point used by the file routes,
// the rw_* tools, workspace search and the remote workspaceFile service.
//
// Internal data (JSON config, protocol, logs, .git metadata handled by git
// itself) is deliberately NOT routed through auto-detection.
//
// Detection order:
//   1. explicit BOM (UTF-16 LE/BE; UTF-8 BOM after the binary NUL guard)
//   2. binary guard: NUL bytes are binary except for UTF-16 BOM text
//   3. strict UTF-8 validation (`TextDecoder('utf-8', { fatal: true })`)
//   4. GB18030 decode + re-encode round-trip against the original bytes;
//      when the same bytes also round-trip as GBK they are reported as GBK
//   5. otherwise "unreliable": callers fall back to the configured encoding
//      for reading and refuse to guess on write.
//
// Encoding on write is verified by decoding the produced bytes again and
// comparing with the text: iconv-lite substitutes `?` for unrepresentable
// characters, which would be irreversible data loss.
import iconv from 'iconv-lite'

export const ENCODING_SAMPLE_BYTES = 64 * 1024

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf])
const BOM_UTF16LE = Buffer.from([0xff, 0xfe])
const BOM_UTF16BE = Buffer.from([0xfe, 0xff])

const ALIASES = new Map([
  ['utf-8', { encoding: 'utf-8', bom: false }],
  ['utf8', { encoding: 'utf-8', bom: false }],
  ['unicode-1-1-utf-8', { encoding: 'utf-8', bom: false }],
  ['65001', { encoding: 'utf-8', bom: false }],
  ['utf-8-bom', { encoding: 'utf-8', bom: true }],
  ['utf8-bom', { encoding: 'utf-8', bom: true }],
  ['utf8bom', { encoding: 'utf-8', bom: true }],
  ['utf-8bom', { encoding: 'utf-8', bom: true }],
  ['utf-8-with-bom', { encoding: 'utf-8', bom: true }],
  ['utf8-with-bom', { encoding: 'utf-8', bom: true }],
  ['gbk', { encoding: 'gbk', bom: false }],
  ['cp936', { encoding: 'gbk', bom: false }],
  ['windows-936', { encoding: 'gbk', bom: false }],
  ['windows936', { encoding: 'gbk', bom: false }],
  ['ms936', { encoding: 'gbk', bom: false }],
  ['936', { encoding: 'gbk', bom: false }],
  ['x-gbk', { encoding: 'gbk', bom: false }],
  ['gb2312', { encoding: 'gb2312', bom: false }],
  ['gb-2312', { encoding: 'gb2312', bom: false }],
  ['gb2312-80', { encoding: 'gb2312', bom: false }],
  ['gb-2312-80', { encoding: 'gb2312', bom: false }],
  ['gb18030', { encoding: 'gb18030', bom: false }],
  ['gb-18030', { encoding: 'gb18030', bom: false }],
  ['54936', { encoding: 'gb18030', bom: false }],
  ['utf-16le', { encoding: 'utf-16le', bom: true }],
  ['utf16le', { encoding: 'utf-16le', bom: true }],
  ['utf-16-le', { encoding: 'utf-16le', bom: true }],
  ['utf16-le', { encoding: 'utf-16le', bom: true }],
  ['ucs-2', { encoding: 'utf-16le', bom: true }],
  ['ucs2', { encoding: 'utf-16le', bom: true }],
  ['unicode', { encoding: 'utf-16le', bom: true }],
  ['utf-16be', { encoding: 'utf-16be', bom: true }],
  ['utf16be', { encoding: 'utf-16be', bom: true }],
  ['utf-16-be', { encoding: 'utf-16be', bom: true }],
  ['utf16-be', { encoding: 'utf-16be', bom: true }],
  ['big5', { encoding: 'big5', bom: false }],
  ['big-5', { encoding: 'big5', bom: false }],
  ['cp950', { encoding: 'big5', bom: false }],
  ['shift_jis', { encoding: 'shift_jis', bom: false }],
  ['shift-jis', { encoding: 'shift_jis', bom: false }],
  ['sjis', { encoding: 'shift_jis', bom: false }],
  ['cp932', { encoding: 'shift_jis', bom: false }],
  ['windows-1252', { encoding: 'windows-1252', bom: false }],
  ['cp1252', { encoding: 'windows-1252', bom: false }],
  ['win1252', { encoding: 'windows-1252', bom: false }],
  ['iso-8859-1', { encoding: 'iso-8859-1', bom: false }],
  ['latin1', { encoding: 'iso-8859-1', bom: false }],
  ['latin-1', { encoding: 'iso-8859-1', bom: false }],
  ['euc-kr', { encoding: 'euc-kr', bom: false }],
  ['euckr', { encoding: 'euc-kr', bom: false }],
  ['cp949', { encoding: 'euc-kr', bom: false }],
])

const DISPLAY_LABELS = new Map([
  ['utf-8', 'UTF-8'],
  ['gbk', 'GBK'],
  ['gb2312', 'GB2312'],
  ['gb18030', 'GB18030'],
  ['utf-16le', 'UTF-16 LE'],
  ['utf-16be', 'UTF-16 BE'],
  ['big5', 'Big5'],
  ['shift_jis', 'Shift_JIS'],
  ['windows-1252', 'Windows-1252'],
  ['iso-8859-1', 'ISO-8859-1'],
  ['euc-kr', 'EUC-KR'],
])

/**
 * Canonicalize an explicit encoding name. Returns `{ encoding, bom }` or null
 * when the name is empty/unsupported. `bom` is the default BOM policy for that
 * choice (`utf-8-bom` → UTF-8 with BOM, UTF-16 → BOM, plain UTF-8 → no BOM).
 *
 * @param {unknown} value
 * @returns {{ encoding: string, bom: boolean } | null}
 */
export function parseEncodingOption(value) {
  if (value == null) return null
  const raw = String(value).trim()
  if (!raw) return null
  const key = raw.toLowerCase().replace(/[\s_]+/g, '-')
  const hit = ALIASES.get(key)
  if (hit) return { ...hit }
  if (iconv.encodingExists(key)) return { encoding: key, bom: false }
  return null
}

/** Whether the configured encoding means "auto-detect" (the default UTF-8). */
export function isAutoEncoding(value) {
  if (value == null || String(value).trim() === '') return true
  const spec = parseEncodingOption(value)
  return !!spec && spec.encoding === 'utf-8' && spec.bom === false
}

/** Human-facing label for the editor footer / tool description. */
export function encodingLabel(encoding, bom = false) {
  const spec = parseEncodingOption(encoding)
  const name = spec ? spec.encoding : String(encoding || 'utf-8').toLowerCase()
  if (name === 'utf-8') return bom ? 'UTF-8 with BOM' : 'UTF-8'
  return DISPLAY_LABELS.get(name) || name.toUpperCase()
}

function supportsBom(encoding) {
  return encoding === 'utf-8' || encoding === 'utf-16le' || encoding === 'utf-16be'
}

function bomFor(encoding) {
  if (encoding === 'utf-8') return BOM_UTF8
  if (encoding === 'utf-16le') return BOM_UTF16LE
  if (encoding === 'utf-16be') return BOM_UTF16BE
  return null
}

export function hasUtf8Bom(buf) {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
}

function swapUtf16Bytes(buf) {
  const out = Buffer.allocUnsafe(buf.length - (buf.length % 2))
  for (let i = 0; i + 1 < buf.length; i += 2) {
    out[i] = buf[i + 1]
    out[i + 1] = buf[i]
  }
  return out
}

function decodeBytesRaw(bytes, encoding) {
  if (encoding === 'utf-8') return bytes.toString('utf8')
  if (encoding === 'utf-16le') return bytes.toString('utf16le')
  if (encoding === 'utf-16be') return swapUtf16Bytes(bytes).toString('utf16le')
  return iconv.decode(bytes, encoding)
}

function encodeBytesRaw(text, encoding) {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8')
  if (encoding === 'utf-16le') return Buffer.from(text, 'utf16le')
  if (encoding === 'utf-16be') return swapUtf16Bytes(Buffer.from(text, 'utf16le'))
  return iconv.encode(text, encoding)
}

function utf8Strict(textBytes) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(textBytes)
    return true
  } catch { return false }
}

function utf16Strict(textBytes, encoding) {
  if (textBytes.length % 2 !== 0) return false
  try {
    new TextDecoder(encoding === 'utf-16le' ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(textBytes)
    return true
  } catch { return false }
}

/** Reject decoded strings that are clearly binary control noise, not text. */
function looksTextual(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) return false
    if (code === 0x7f) return false
    if (code >= 0xd800 && code <= 0xdfff) {
      // A lone surrogate means the bytes were split or this is not text.
      const next = text.charCodeAt(i + 1)
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) { i++; continue }
      return false
    }
  }
  return true
}

function hasNul(buf) {
  const n = Math.min(buf.length, 8192)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

/**
 * Detect the encoding of user text bytes.
 *
 * @param {Buffer} input
 * @param {{ truncated?: boolean }} [opts] - `truncated` means the buffer is a
 *   preview cut at a byte boundary; an incomplete trailing multi-byte sequence
 *   is trimmed before validation instead of misclassifying the file.
 * @returns {{ encoding: string|null, bom: boolean, reliable: boolean, binary: boolean, byteLength: number }}
 */
export function detectEncoding(input, { truncated = false } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || '')
  if (buf.length === 0) {
    return { encoding: 'utf-8', bom: false, reliable: true, binary: false, byteLength: 0 }
  }

  // UTF-16 BOMs first: their zero bytes are structural, not a binary signal.
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return detectUtf16(buf, 'utf-16le', 2, truncated)
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return detectUtf16(buf, 'utf-16be', 2, truncated)
  }

  // Existing binary guard: NUL bytes in the sniff window are binary for every
  // other encoding (UTF-8/GBK/GB18030 text never contains 0x00).
  if (hasNul(buf)) {
    return { encoding: null, bom: false, reliable: false, binary: true, byteLength: buf.length }
  }

  if (hasUtf8Bom(buf)) {
    const body = buf.subarray(3)
    const trimmed = trimTruncatedUtf8(body, truncated)
    const valid = utf8Strict(trimmed)
    return {
      encoding: 'utf-8', bom: true, reliable: valid, binary: false,
      byteLength: valid ? trimmed.length + 3 : buf.length,
    }
  }

  // 3. Strict UTF-8.
  const utf8Length = utf8PrefixLength(buf, truncated)
  if (utf8Length >= 0) {
    return { encoding: 'utf-8', bom: false, reliable: true, binary: false, byteLength: utf8Length }
  }

  // 4. Legacy CJK: validate via GB18030 first, round-trip against the bytes,
  // then prefer GBK when the same bytes round-trip losslessly as GBK.
  const gb = tryMbcsRoundTrip(buf, 'gb18030', truncated)
  if (gb) {
    const gbk = tryMbcsRoundTrip(gb.sample, 'gbk', truncated)
    if (gbk && gbk.text === gb.text) {
      return { encoding: 'gbk', bom: false, reliable: true, binary: false, byteLength: gb.sample.length }
    }
    return { encoding: 'gb18030', bom: false, reliable: true, binary: false, byteLength: gb.sample.length }
  }

  // Unknown bytes without NUL: callers fall back to the configured encoding for
  // reading and refuse to guess on write.
  return { encoding: null, bom: false, reliable: false, binary: false, byteLength: buf.length }
}

function utf8PrefixLength(buf, truncated) {
  const maxCut = truncated ? Math.min(3, buf.length - 1) : 0
  for (let cut = 0; cut <= maxCut; cut++) {
    const sample = cut ? buf.subarray(0, buf.length - cut) : buf
    if (utf8Strict(sample)) return sample.length
  }
  return -1
}

function trimTruncatedUtf8(buf, truncated) {
  if (!truncated) return buf
  const maxCut = Math.min(3, buf.length)
  for (let cut = 0; cut <= maxCut; cut++) {
    const sample = cut ? buf.subarray(0, buf.length - cut) : buf
    if (utf8Strict(sample)) return sample
  }
  return buf
}

function detectUtf16(buf, encoding, bomLength, truncated) {
  const body = buf.subarray(bomLength)
  const maxCut = truncated ? Math.min(1, body.length) : 0
  for (let cut = 0; cut <= maxCut; cut++) {
    const sample = cut ? body.subarray(0, body.length - cut) : body
    if (!utf16Strict(sample, encoding)) continue
    const text = decodeBytesRaw(sample, encoding)
    if (!looksTextual(text)) continue
    return { encoding, bom: true, reliable: true, binary: false, byteLength: bomLength + sample.length }
  }
  return { encoding: null, bom: false, reliable: false, binary: true, byteLength: buf.length }
}

function tryMbcsRoundTrip(buf, encoding, truncated) {
  // A truncated preview may cut a 2-byte GBK or 4-byte GB18030 sequence.
  const maxCut = truncated ? Math.min(3, buf.length - 1) : 0
  for (let cut = 0; cut <= maxCut; cut++) {
    const sample = cut ? buf.subarray(0, buf.length - cut) : buf
    if (sample.length === 0) continue
    let text
    try { text = iconv.decode(sample, encoding) } catch { continue }
    if (!looksTextual(text)) continue
    let back
    try { back = iconv.encode(text, encoding) } catch { continue }
    if (back.equals(sample)) return { text, sample }
  }
  return null
}

/**
 * Whether bytes should be shown as a binary stub rather than decoded text.
 * Shared by previewRemoteFile and workspace search.
 */
export function isBinaryBuffer(input, opts = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || '')
  if (buf.length === 0) return false
  const det = detectEncoding(buf, opts)
  return det.binary
}

/**
 * Decode bytes for display without the BOM. `explicitEncoding` (when given)
 * overrides detection; otherwise detection is used and `fallbackEncoding` only
 * applies when detection is not reliable.
 *
 * @returns {{ text: string, encoding: string, bom: boolean, detected: boolean,
 *   reliable: boolean, decodeLossy: boolean, byteLength: number }}
 */
export function readTextBuffer(input, { explicitEncoding, fallbackEncoding = 'utf-8', truncated = false, detection } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || '')
  if (explicitEncoding) {
    const spec = parseEncodingOption(explicitEncoding)
    if (!spec) {
      throw Object.assign(new Error(`Unsupported text encoding: ${explicitEncoding}`), {
        httpStatus: 400, code: 'UNSUPPORTED_ENCODING',
      })
    }
    let bytes = buf
    let bom = false
    if (spec.encoding === 'utf-8' && hasUtf8Bom(bytes)) { bytes = bytes.subarray(3); bom = true }
    else if (spec.encoding === 'utf-16le' && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) { bytes = bytes.subarray(2); bom = true }
    else if (spec.encoding === 'utf-16be' && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) { bytes = bytes.subarray(2); bom = true }
    const text = decodeBytesRaw(bytes, spec.encoding)
    let decodeLossy = false
    if (spec.encoding === 'utf-8') decodeLossy = !utf8Strict(bytes)
    else if (spec.encoding === 'utf-16le' || spec.encoding === 'utf-16be') decodeLossy = !utf16Strict(bytes, spec.encoding)
    else {
      try { decodeLossy = !iconv.encode(text, spec.encoding).equals(bytes) } catch { decodeLossy = true }
      // A BOM-less utf-16 explicit request: bytes can be odd length.
    }
    return {
      text, encoding: spec.encoding, bom, detected: false, reliable: !decodeLossy,
      decodeLossy, byteLength: buf.length,
    }
  }

  const det = detection || detectEncoding(buf, { truncated })
  if (det.reliable && det.encoding) {
    const slice = det.byteLength > 0 ? buf.subarray(0, det.byteLength) : buf
    const bytes = det.bom ? slice.subarray(bomFor(det.encoding)?.length || 0) : slice
    return {
      text: decodeBytesRaw(bytes, det.encoding),
      encoding: det.encoding, bom: det.bom, detected: true, reliable: true,
      decodeLossy: false, byteLength: det.byteLength,
    }
  }

  const fallback = parseEncodingOption(fallbackEncoding) || { encoding: 'utf-8', bom: false }
  let bytes = buf
  let bom = false
  if (fallback.encoding === 'utf-8' && hasUtf8Bom(bytes)) { bytes = bytes.subarray(3); bom = true }
  else if (fallback.encoding === 'utf-16le' && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) { bytes = bytes.subarray(2); bom = true }
  else if (fallback.encoding === 'utf-16be' && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) { bytes = bytes.subarray(2); bom = true }
  const text = decodeBytesRaw(bytes, fallback.encoding)
  let decodeLossy = false
  if (fallback.encoding === 'utf-8') decodeLossy = !utf8Strict(bytes)
  else if (fallback.encoding === 'utf-16le' || fallback.encoding === 'utf-16be') {
    decodeLossy = !utf16Strict(bytes, fallback.encoding)
  } else {
    try { decodeLossy = !iconv.encode(text, fallback.encoding).equals(bytes) } catch { decodeLossy = true }
  }
  return {
    text, encoding: fallback.encoding, bom, detected: false, reliable: false,
    decodeLossy, byteLength: buf.length,
  }
}

/**
 * Encode text into the target encoding without loss. Returns
 * `{ ok: false, code: 'ENCODING_LOSSY', encoding }` instead of silently
 * substituting `?` when any character cannot be represented.
 */
export function encodeTextLossless(text, { encoding = 'utf-8', bom } = {}) {
  const spec = parseEncodingOption(encoding)
  if (!spec) {
    throw Object.assign(new Error(`Unsupported text encoding: ${encoding}`), {
      httpStatus: 400, code: 'UNSUPPORTED_ENCODING',
    })
  }
  const value = String(text == null ? '' : text)
  let bodyBytes
  try { bodyBytes = encodeBytesRaw(value, spec.encoding) } catch {
    return { ok: false, code: 'ENCODING_LOSSY', encoding: spec.encoding }
  }
  let decoded
  try { decoded = decodeBytesRaw(bodyBytes, spec.encoding) } catch {
    return { ok: false, code: 'ENCODING_LOSSY', encoding: spec.encoding }
  }
  if (decoded !== value) return { ok: false, code: 'ENCODING_LOSSY', encoding: spec.encoding }

  const effectiveBom = bom === undefined ? spec.bom : !!bom
  const prefix = effectiveBom && supportsBom(spec.encoding) ? bomFor(spec.encoding) : null
  return {
    ok: true,
    bytes: prefix && prefix.length ? Buffer.concat([prefix, bodyBytes]) : bodyBytes,
    encoding: spec.encoding,
    bom: !!prefix,
  }
}

/**
 * Resolve the encoding to use when saving a file.
 *
 * - explicit request encoding always wins (conversion);
 * - an existing file keeps its detected encoding + BOM;
 * - a new file uses the configured non-auto encoding, else UTF-8 without BOM;
 * - an existing file whose bytes cannot be reliably decoded is refused rather
 *   than silently overwritten (unless a non-auto fallback was configured).
 *
 * @returns {{ encoding: string, bom: boolean }}
 */
export function resolveWriteEncoding({
  explicitEncoding, explicitBom,
  existingBytes, existingTruncated = false, isNew = false,
  fallbackEncoding = 'utf-8',
} = {}) {
  if (explicitEncoding) {
    const spec = parseEncodingOption(explicitEncoding)
    if (!spec) {
      throw Object.assign(new Error(`Unsupported text encoding: ${explicitEncoding}`), {
        httpStatus: 400, code: 'UNSUPPORTED_ENCODING',
      })
    }
    const bom = explicitBom === undefined || explicitBom === null ? spec.bom : !!explicitBom
    return { encoding: spec.encoding, bom: bom && supportsBom(spec.encoding) }
  }
  const fallback = isAutoEncoding(fallbackEncoding) ? null : parseEncodingOption(fallbackEncoding)
  if (fallback) return { encoding: fallback.encoding, bom: fallback.bom }

  if (!isNew && existingBytes) {
    const det = detectEncoding(existingBytes, { truncated: existingTruncated })
    if (det.reliable && det.encoding) return { encoding: det.encoding, bom: det.bom }
    throw Object.assign(new Error(
      'Cannot determine the existing file encoding reliably; pass an explicit encoding to save.',
    ), { httpStatus: 422, code: 'ENCODING_UNDETECTED' })
  }
  return { encoding: 'utf-8', bom: false }
}

/**
 * Encode the content for a resolved target. A leading U+FEFF in the submitted
 * text is treated as the BOM marker (legacy clients sent it inline) instead of
 * producing a duplicated BOM.
 */
export function encodeForTarget(content, target) {
  let text = String(content == null ? '' : content)
  let bom = !!target.bom
  if (text.charCodeAt(0) === 0xfeff && supportsBom(target.encoding)) {
    text = text.slice(1)
    bom = true
  }
  return encodeTextLossless(text, { encoding: target.encoding, bom })
}

export function lossyEncodingError(encoding) {
  const label = encodingLabel(encoding)
  return Object.assign(new Error(
    `Cannot save losslessly as ${label}: the text contains characters that ${label} cannot represent. Save with UTF-8 instead.`,
  ), { httpStatus: 422, code: 'ENCODING_LOSSY', encoding: label })
}
