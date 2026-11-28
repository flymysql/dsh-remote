// lib/audit.js — the audit domain's pure core, unit-tested directly.
// The end-to-end wiring (config gate, file path, routes) is pinned by
// audit-open-and-no-deploy.test.js; this file pins the formatting and the
// reader's edge cases without mounting a plugin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { formatAuditLine, readAuditLines, readAuditTail, rotateIfNeeded, AUDIT_MAX_BYTES } from '../lib/audit.js'

test('formatAuditLine: shape, defaults, flattening, cap', () => {
  const line = formatAuditLine({ op: 'exec', cmd: 'ls -la', code: 0, user: 'root', host: 'h1', port: 22, now: new Date('2026-11-03T00:00:00Z') })
  assert.equal(line, '2026-11-03T00:00:00.000Z | root@h1:22 | exec | 0 | ls -la\n')

  // null code renders '-'; missing identity renders '?@?'
  const bare = formatAuditLine({ op: 'read', cmd: '/x', code: null })
  assert.match(bare, /\| \?@\?:undefined \| read \| - \|/)
})

test('formatAuditLine: multi-line commands flatten and cap at 400 chars', () => {
  const long = ('a\nb\tc  d ' + 'x'.repeat(500))
  const line = formatAuditLine({ op: 'exec', cmd: long, code: 1, user: 'u', host: 'h', port: 1 })
  const body = line.replace(/\n$/, '') // the entry's own trailing newline
  const cmdField = body.split(' | ').at(-1)
  assert.equal(cmdField.includes('\n'), false, 'no embedded newline may survive (one line per entry)')
  assert.equal(cmdField.length, 400)
})

test('readAuditLines: clamps the window and degrades on a missing file', () => {
  const lines = Array.from({ length: 600 }, (_, i) => `line-${i}`)
  const read = () => lines.join('\n') + '\n'
  assert.deepEqual(readAuditLines(read, 'f', 3), ['line-597', 'line-598', 'line-599'])
  assert.equal(readAuditLines(read, 'f', 99999).length, 500, 'hard ceiling 500')
  assert.equal(readAuditLines(read, 'f', 0).length, 50, 'a falsy limit falls back to the 50 default (preserved wire behaviour)')
  assert.deepEqual(readAuditLines(() => { throw new Error('ENOENT') }, 'f', 50), [], 'missing file → empty, never throw')
})

// ── bounded tail read ─────────────────────────────────────────────────────

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-'))

/** fs shim that counts the bytes the tail reader actually asks the OS for. */
function countingFs(counter) {
  return {
    openSync: (...args) => fs.openSync(...args),
    fstatSync: (...args) => fs.fstatSync(...args),
    closeSync: (...args) => fs.closeSync(...args),
    readSync: (...args) => {
      const n = fs.readSync(...args)
      counter.bytes += n
      counter.calls += 1
      return n
    },
  }
}

test('readAuditTail: returns exactly the last N lines while reading far less than the whole file', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'audit.log')
  try {
    // ~2 MB: the old readAuditLines() path would slurp every byte for 25 lines.
    const lines = Array.from({ length: 30000 }, (_, i) =>
      `${String(i).padStart(6, '0')} | 2026-11-28T00:00:00.000Z | root@box:22 | exec | 0 | echo line-${i}`)
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8')
    const size = fs.statSync(file).size
    assert.ok(size > 1.5 * 1024 * 1024, `fixture should be ~2 MB, got ${size} bytes`)

    const counter = { bytes: 0, calls: 0 }
    const tail = readAuditTail(file, 25, { io: countingFs(counter) })
    assert.deepEqual(tail, lines.slice(-25), 'the tail is byte-identical to the file')
    assert.ok(counter.calls > 0, 'the reader must actually read from the file')
    assert.ok(counter.bytes < size / 4,
      `tail read ${counter.bytes} of ${size} bytes — must be O(tail), not O(file)`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readAuditTail: no trailing newline, short files, empty/missing files, CRLF', () => {
  const dir = tmpDir()
  try {
    const write = (name, text) => {
      const f = path.join(dir, name)
      fs.writeFileSync(f, text, 'utf8')
      return f
    }

    const noEol = write('no-eol.log', 'a\nb\nc')
    assert.deepEqual(readAuditTail(noEol, 10), ['a', 'b', 'c'], 'the unterminated last line still counts')
    assert.deepEqual(readAuditTail(noEol, 2), ['b', 'c'])

    const short = write('short.log', 'only-line\n')
    assert.deepEqual(readAuditTail(short, 50), ['only-line'], 'fewer lines than the limit returns what exists')
    assert.deepEqual(readAuditTail(short, 1), ['only-line'])
    assert.deepEqual(readAuditTail(short, 0), ['only-line'], 'a falsy limit keeps the 50-default clamp')

    const empty = write('empty.log', '')
    assert.deepEqual(readAuditTail(empty, 10), [], 'an empty log has no lines')

    assert.deepEqual(readAuditTail(path.join(dir, 'missing.log'), 10), [], 'a missing file degrades to []')

    const crlf = write('crlf.log', 'a\r\nb\r\nc\r\n')
    assert.deepEqual(readAuditTail(crlf, 10), ['a', 'b', 'c'], 'CRLF logs must not leak a trailing \\r into the panel')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readAuditTail: the partial line at a chunk boundary is dropped unless it is the file start', () => {
  const dir = tmpDir()
  try {
    const file = path.join(dir, 'wide.log')
    // The first line is > 64 KiB, so a backwards read starts in its middle:
    // that fragment must be discarded, while the complete trailing lines stay.
    const first = 'FRAGMENT'.repeat(14000)
    const rest = ['second', 'third', 'fourth']
    fs.writeFileSync(file, [first, ...rest].join('\n') + '\n', 'utf8')
    assert.deepEqual(readAuditTail(file, 3), rest)

    // A file smaller than one chunk is still returned in full, first line included.
    const small = path.join(dir, 'small.log')
    fs.writeFileSync(small, 'alpha\nbeta\n', 'utf8')
    assert.deepEqual(readAuditTail(small, 5), ['alpha', 'beta'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── rotation ──────────────────────────────────────────────────────────────

test('rotateIfNeeded: renames an oversized log to .1, keeps its bytes, and the next append starts fresh', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'audit.log')
  const rotated = file + '.1'
  try {
    const original = 'old-a\nold-b\n'
    fs.writeFileSync(file, original, 'utf8')
    fs.writeFileSync(rotated, 'stale older rotation\n', 'utf8')

    assert.equal(rotateIfNeeded(file, 1024), false, 'a log under the cap is left alone')
    assert.equal(fs.readFileSync(rotated, 'utf8'), 'stale older rotation\n', 'an under-cap log does not touch .1')

    assert.equal(rotateIfNeeded(file, 4), true, 'a log over the cap is rotated')
    assert.equal(fs.existsSync(file), false, 'the live log is gone until the next append')
    assert.equal(fs.readFileSync(rotated, 'utf8'), original, 'the previous .1 is replaced by the original bytes')

    fs.appendFileSync(file, 'fresh\n', 'utf8')
    assert.equal(fs.readFileSync(file, 'utf8'), 'fresh\n', 'the next append creates a fresh live log')
    assert.equal(fs.readFileSync(rotated, 'utf8'), original, 'rotation never deletes the evidence')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('rotateIfNeeded: a failed rename leaves the original log intact and appendable', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'audit.log')
  const rotated = file + '.1'
  try {
    fs.writeFileSync(file, 'line-1\n', 'utf8')
    // A non-empty directory at .1 makes rename() fail (EISDIR/ENOTEMPTY): rotation
    // is best-effort, so the caller must still be able to append.
    fs.mkdirSync(rotated)
    fs.writeFileSync(path.join(rotated, 'keep'), 'x', 'utf8')

    assert.equal(rotateIfNeeded(file, 1), false, 'the rename failure is swallowed, never thrown')
    assert.equal(fs.readFileSync(file, 'utf8'), 'line-1\n', 'the live log is untouched')
    fs.appendFileSync(file, 'line-2\n', 'utf8')
    assert.equal(fs.readFileSync(file, 'utf8'), 'line-1\nline-2\n', 'the append path still works after a failed rotation')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AUDIT_MAX_BYTES is a defensible few-MB cap', () => {
  assert.ok(Number.isInteger(AUDIT_MAX_BYTES), `cap must be an integer, got ${AUDIT_MAX_BYTES}`)
  assert.ok(AUDIT_MAX_BYTES >= 1024 * 1024 && AUDIT_MAX_BYTES <= 16 * 1024 * 1024,
    `cap must stay a few MB, got ${AUDIT_MAX_BYTES}`)
})
