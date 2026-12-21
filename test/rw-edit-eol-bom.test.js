// Issue #457: rw_read_file and rw_edit disagreed about line endings.
//
// rw_read_file shows LF text (it normalizes CRLF for display) but rw_edit
// matched the RAW bytes, so every old_string copied out of the read view missed
// on a CRLF file — five consecutive failures, no 409, and a bare "old text not
// found". Models burned turns probing the file with rw_exec to rediscover the
// newline style, then rewrote it by hand. A leading UTF-8 BOM caused the same
// miss on line 1.
//
// The tools now share lib/text-edit.js: matching ignores CRLF/LF and a BOM, the
// replacement is written back with the file's OWN line ending (the old code
// spliced LF into CRLF files, leaving them mixed), and the BOM is preserved.
// Failures name the stored style instead of leaving the model to guess.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'
import { detectTextMeta, planLiteralReplacement } from '../lib/text-edit.js'

const CRLF_FILE = '/home/user/schema.sql'
const BOM_FILE = '/home/user/people.csv'
const MIXED_FILE = '/home/user/mixed.txt'

const TREE = {
  [CRLF_FILE]: 'CREATE TABLE t (\r\n  id int\r\n);\r\n',
  [BOM_FILE]: '\ufeffname,age\r\nada,36\r\n',
  [MIXED_FILE]: 'a\r\nb\nc\r\n',
}

async function withTools(fn) {
  const srv = await startFakeSsh({ users: { root: { password: 'pw' } }, fs: TREE, cwd: '/home/user' })
  const host = await createHost({
    config: {
      host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
      workspace: '/home/user', commandTimeoutMs: 5000, connectTimeoutMs: 5000,
    },
  })
  try {
    await fn({ host, srv })
  } finally {
    await host.dispose()
    await srv.close()
  }
}

// ── the shared classifier ──────────────────────────────────────────────────

test('detectTextMeta classifies the same three styles previewRemoteFile reports', () => {
  const cases = [
    ['first\r\nsecond\r\n', 'crlf', false],
    ['first\nsecond\n', 'lf', false],
    ['first\r\nsecond\n', 'mixed', false],
    ['first\rsecond\r', 'mixed', false],
    ['no newline', 'lf', false],
    ['', 'lf', false],
    ['\ufeffa\r\nb\r\n', 'crlf', true],
  ]
  for (const [text, eol, bom] of cases) {
    const meta = detectTextMeta(text)
    assert.equal(meta.eol, eol, JSON.stringify(text))
    assert.equal(meta.bom, bom, JSON.stringify(text))
  }
})

test('planLiteralReplacement writes the file\'s own line ending, never a mix', () => {
  const plan = planLiteralReplacement('a\r\nb\r\nc\r\n', 'b', 'B1\nB2')
  assert.equal(plan.ok, true)
  assert.equal(plan.out, 'a\r\nB1\r\nB2\r\nc\r\n')
})

test('planLiteralReplacement keeps a BOM and matches a first-line needle', () => {
  const plan = planLiteralReplacement('\ufeffheader\r\nbody\r\n', 'header', 'title')
  assert.equal(plan.ok, true)
  assert.equal(plan.out, '\ufefftitle\r\nbody\r\n')
})

test('planLiteralReplacement follows the line the match sits on in a mixed file', () => {
  // 'b' is the only LF-terminated line, so the inserted break must be LF too.
  const plan = planLiteralReplacement('a\r\nb\nc\r\n', 'b', 'B1\nB2')
  assert.equal(plan.out, 'a\r\nB1\nB2\nc\r\n')
})

test('planLiteralReplacement reports the style when the text is absent', () => {
  const plan = planLiteralReplacement('a\r\n', 'zz', 'B')
  assert.equal(plan.ok, false)
  assert.equal(plan.reason, 'not-found')
  assert.equal(plan.eol, 'crlf')
})

// ── the tools, end to end over a real ssh2 SFTP session ────────────────────

test('rw_edit matches LF text against a CRLF file and keeps every ending CRLF', async () => {
  await withTools(async ({ host, srv }) => {
    await host.run('rw_edit', { path: CRLF_FILE, old: '  id int', new: '  id bigint' })
    const after = srv.fs.readText(CRLF_FILE)
    assert.equal(after, 'CREATE TABLE t (\r\n  id bigint\r\n);\r\n')
    // The old code spliced LF in, leaving a mixed file behind.
    assert.equal(after.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF may be introduced')
  })
})

test('rw_edit accepts a multi-line match spelled with LF on a CRLF file', async () => {
  await withTools(async ({ host, srv }) => {
    await host.run('rw_edit', {
      path: CRLF_FILE,
      old: 'CREATE TABLE t (\n  id int\n);',
      new: 'CREATE TABLE t (\n  id bigint\n);',
    })
    assert.equal(srv.fs.readText(CRLF_FILE), 'CREATE TABLE t (\r\n  id bigint\r\n);\r\n')
  })
})

test('rw_edit matches across the first line of a BOM file and keeps the BOM', async () => {
  await withTools(async ({ host, srv }) => {
    // The needle starts at byte 0 of the VISIBLE text, i.e. right after the BOM:
    // matching against the raw bytes could never line that up.
    await host.run('rw_edit', { path: BOM_FILE, old: 'name,age\nada,36', new: 'name,years\nada,37' })
    const after = srv.fs.readText(BOM_FILE)
    assert.equal(after, '\ufeffname,years\r\nada,37\r\n')
    assert.equal(after.charCodeAt(0), 0xfeff, 'the BOM must survive the edit')
  })
})

test('rw_edit on a mixed file leaves the untouched lines alone', async () => {
  await withTools(async ({ host, srv }) => {
    await host.run('rw_edit', { path: MIXED_FILE, old: 'b', new: 'B1\nB2' })
    assert.equal(srv.fs.readText(MIXED_FILE), 'a\r\nB1\nB2\nc\r\n')
  })
})

test('rw_edit names the stored line-ending style when the text is not found', async () => {
  await withTools(async ({ host }) => {
    const err = await host.run('rw_edit', { path: CRLF_FILE, old: 'no such text', new: 'x' }).then(() => null, (e) => e)
    assert.ok(err, 'a miss must be a thrown error')
    assert.match(String(err.message), /old text not found/)
    assert.match(String(err.message), /CRLF line endings/)
    assert.match(String(err.message), /ignores CRLF vs LF/)
  })
})

test('rw_edit still refuses an ambiguous match on a CRLF file', async () => {
  await withTools(async ({ host, srv }) => {
    await assert.rejects(host.run('rw_edit', { path: CRLF_FILE, old: '\n', new: 'y' }), /appears 3 times/)
    assert.equal(srv.fs.readText(CRLF_FILE), TREE[CRLF_FILE])
    await host.run('rw_edit', { path: CRLF_FILE, old: 'id int', new: 'id text' })
    assert.equal(srv.fs.readText(CRLF_FILE), 'CREATE TABLE t (\r\n  id text\r\n);\r\n')
  })
})

test('rw_read_file reports the stored style and never emits CR or a BOM', async () => {
  await withTools(async ({ host }) => {
    const crlf = await host.run('rw_read_file', { path: CRLF_FILE })
    const ctext = String(crlf.text || crlf.content || '')
    assert.equal(ctext.includes('\r'), false, 'read view must be LF-only')
    assert.match(ctext, /CRLF line endings/)

    const bom = await host.run('rw_read_file', { path: BOM_FILE })
    const btext = String(bom.text || bom.content || '')
    assert.equal(btext.includes('\ufeff'), false, 'the BOM must not leak into the read view')
    assert.match(btext, /leading UTF-8 BOM/)
    assert.match(btext, /name,age/)
  })
})

test('replacement offsets track CRLF across multiple matches and stop at count', () => {
  const plan = planLiteralReplacement('\ufeffa\r\nb\r\na\r\nb\r\na\r\nb', 'a\nb', 'x\ny', { count: 2 })
  assert.equal(plan.out, '\ufeffx\r\ny\r\nx\r\ny\r\na\r\nb')
  assert.equal(plan.replaced, 2)
  assert.throws(() => planLiteralReplacement('text', '', 'x'), /must not be empty/)
})
