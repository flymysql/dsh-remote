// Bounded head+tail segmented log buffer (default: 2 MiB head + 6 MiB tail = 8 MiB).
//
// Large C++/Rust/Go builds often fail at the final link/test stage after >8 MiB
// of compiler output. Keeping head + tail guarantees both startup context and
// final diagnostics survive without unbounded disk or memory growth.

export const DEFAULT_HEAD_BYTES = 2 * 1024 * 1024
export const DEFAULT_TAIL_BYTES = 6 * 1024 * 1024

export const TRUNCATION_BANNER = (omittedBytes) =>
  `\n\n--- [unidock log truncated: ${omittedBytes} bytes omitted between head and tail] ---\n\n`

/**
 * Pure in-memory head+tail log accumulator (mirrors `lib/studio/monitor.py`).
 */
export class SegmentedLogBuffer {
  constructor({ headLimit = DEFAULT_HEAD_BYTES, tailLimit = DEFAULT_TAIL_BYTES } = {}) {
    if (!Number.isInteger(headLimit) || headLimit < 0) throw new Error('Invalid headLimit')
    if (!Number.isInteger(tailLimit) || tailLimit < 0) throw new Error('Invalid tailLimit')
    this.headLimit = headLimit
    this.tailLimit = tailLimit
    this.headChunks = []
    this.headBytes = 0
    this.tailBuf = Buffer.alloc(0)
    this.totalBytes = 0
  }

  append(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), 'utf8')
    if (!buf.length) return
    this.totalBytes += buf.length

    let offset = 0
    if (this.headBytes < this.headLimit) {
      const take = Math.min(this.headLimit - this.headBytes, buf.length)
      this.headChunks.push(buf.subarray(0, take))
      this.headBytes += take
      offset = take
    }

    if (offset < buf.length && this.tailLimit > 0) {
      const rest = buf.subarray(offset)
      if (rest.length >= this.tailLimit) {
        this.tailBuf = Buffer.from(rest.subarray(rest.length - this.tailLimit))
      } else {
        const combined = Buffer.concat([this.tailBuf, rest])
        this.tailBuf = combined.length > this.tailLimit
          ? combined.subarray(combined.length - this.tailLimit)
          : combined
      }
    }
  }

  get truncated() {
    return this.totalBytes > this.headLimit + this.tailLimit
  }

  get omittedBytes() {
    const kept = this.headBytes + this.tailBuf.length
    return Math.max(0, this.totalBytes - kept)
  }

  toBuffer() {
    const head = Buffer.concat(this.headChunks)
    if (!this.tailBuf.length) return head
    if (!this.truncated) return Buffer.concat([head, this.tailBuf])
    return Buffer.concat([head, Buffer.from(TRUNCATION_BANNER(this.omittedBytes), 'utf8'), this.tailBuf])
  }

  toString(encoding = 'utf8') {
    return this.toBuffer().toString(encoding)
  }
}

/**
 * Assemble a head + tail log view from persisted remote bytes and metadata.
 * Backward compatible with legacy single-file `output` jobs where `tail` is absent.
 */
export function assembleSegmentedLog({ head = Buffer.alloc(0), tail = Buffer.alloc(0), totalBytes = 0, truncated = false } = {}) {
  const headBuf = Buffer.isBuffer(head) ? head : Buffer.from(head || '', 'utf8')
  const tailBuf = Buffer.isBuffer(tail) ? tail : Buffer.from(tail || '', 'utf8')
  const kept = headBuf.length + tailBuf.length
  const omitted = Math.max(0, Number(totalBytes || kept) - kept)
  if (!tailBuf.length) {
    return {
      buffer: headBuf,
      truncated: Boolean(truncated || omitted > 0),
      omittedBytes: omitted,
    }
  }
  const body = omitted > 0
    ? Buffer.concat([headBuf, Buffer.from(TRUNCATION_BANNER(omitted), 'utf8'), tailBuf])
    : Buffer.concat([headBuf, tailBuf])
  return {
    buffer: body,
    truncated: Boolean(truncated || omitted > 0),
    omittedBytes: omitted,
  }
}

/**
 * Filter log text by case-insensitive substring or simple line limit for UI / MCP tails.
 */
export function filterLogLines(text, { query = '', maxLines = 200 } = {}) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const q = String(query || '').trim().toLowerCase()
  const filtered = q ? lines.filter((line) => line.toLowerCase().includes(q)) : lines
  const cap = Math.max(1, Math.min(2000, Number(maxLines || 200)))
  return filtered.length > cap ? filtered.slice(filtered.length - cap) : filtered
}
