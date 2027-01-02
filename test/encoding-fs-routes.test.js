// Encoding compatibility: HTTP file routes auto-detect legacy encodings on read and keep
// the original bytes/encoding/BOM/EOL on save, refusing lossy conversions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import iconv from 'iconv-lite'
import { createFsRoutes } from '../lib/routes-fs.js'
import { createLocalWorkspacePool } from '../lib/local-workspace.js'
import { remoteRevision } from '../lib/remote-write.js'

const gbk = (s) => iconv.encode(s, 'gbk')
const utf8bom = (s) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, 'utf8')])
const utf16le = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])
const utf16be = (s) => {
  const body = Buffer.from(s, 'utf16le')
  const be = Buffer.alloc(body.length)
  for (let i = 0; i < body.length; i += 2) { be[i] = body[i + 1]; be[i + 1] = body[i] }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), be])
}

function fixture(filesInit = {}, config = {}) {
  const files = new Map(Object.entries(filesInit).map(([p, v]) => [p, Buffer.isBuffer(v) ? v : Buffer.from(v)]))
  const modes = new Map()
  const missing = () => Object.assign(new Error('no such file'), { code: 2 })
  const sftp = {
    stat: async path => { if (!files.has(path)) throw missing(); return { size: files.get(path).length, mtime: 10, mode: modes.get(path) ?? 0o644, isDirectory: () => false } },
    lstat: async path => sftp.stat(path),
    realpath: async path => path,
    readFile: async path => { if (!files.has(path)) throw missing(); return Buffer.from(files.get(path)) },
    readPartial: async (path, offset, length) => {
      if (!files.has(path)) throw missing()
      return Buffer.from(files.get(path).subarray(offset, offset + length))
    },
    writeFile: async (path, value, opts) => { files.set(path, Buffer.from(value)); modes.set(path, opts?.mode ?? 0o644) },
    setstat: async (path, attrs) => modes.set(path, attrs.mode),
    renameOverwrite: async (from, to) => { files.set(to, files.get(from)); modes.set(to, modes.get(from)); files.delete(from); modes.delete(from) },
    rename: async (from, to) => { if (files.has(to)) throw new Error('destination exists'); await sftp.renameOverwrite(from, to) },
    unlink: async path => { files.delete(path); modes.delete(path) },
  }
  const routes = createFsRoutes({
    sendJson: (res, status, body) => { res.status = status; res.body = body },
    readBody: async req => JSON.stringify(req.body || {}),
    resolveRequestBinding: async () => ({ pool: { sftp: async () => sftp }, ws: '/project', bound: true }),
    decodeBuf: value => value.toString('utf8'),
    encodeText: value => Buffer.from(value),
    audit: () => {},
    config: { encoding: 'utf-8', maxFileBytes: 1024 * 1024, ...config },
    mirrorDirFor: () => '/unused',
  })
  const call = async (route, body, method = 'POST') => {
    const res = {}
    await routes.find(r => r.path === route.split('?')[0]).handler({ method, url: route, body }, res)
    return res
  }
  const read = (p, query = '') => call(`/dsh-remote/read?path=${encodeURIComponent(p)}${query ? '&' + query : ''}`, undefined, 'GET')
  const write = (p, content, extra = {}) => call('/dsh-remote/write', { path: p, content, ...extra })
  const fsOp = (op, p, extra = {}) => call('/dsh-remote/fs', { op, path: p, ...extra })
  return { files, modes, sftp, call, read, write, fsOp }
}

test('read auto-detects GBK/GB18030/UTF-16/UTF-8 BOM and hides the BOM', async () => {
  const f = fixture({
    '/project/gbk.sql': gbk('-- 中文注释\r\nselect 1;\r\n'),
    '/project/gb18030.txt': iconv.encode('𠀀 扩展汉字', 'gb18030'),
    '/project/u16.txt': utf16le('第一行\r\n第二行\r\n'),
    '/project/bom.txt': utf8bom('bom text\r\n'),
  })
  const g = await f.read('/project/gbk.sql')
  assert.equal(g.status, 200)
  assert.equal(g.body.content, '-- 中文注释\nselect 1;\n')
  assert.equal(g.body.encoding, 'gbk')
  assert.equal(g.body.bom, false)
  assert.equal(g.body.eol, 'crlf')
  assert.equal(g.body.revision, remoteRevision(gbk('-- 中文注释\r\nselect 1;\r\n')))

  const g18 = await f.read('/project/gb18030.txt')
  assert.equal(g18.body.encoding, 'gb18030')
  assert.equal(g18.body.content, '𠀀 扩展汉字')

  const u16 = await f.read('/project/u16.txt')
  assert.equal(u16.body.binary, false)
  assert.equal(u16.body.encoding, 'utf-16le')
  assert.equal(u16.body.bom, true)
  assert.equal(u16.body.content, '第一行\n第二行\n')

  const bom = await f.read('/project/bom.txt')
  assert.equal(bom.body.encoding, 'utf-8')
  assert.equal(bom.body.bom, true)
  assert.equal(bom.body.content, 'bom text\n')
})

test('save without explicit encoding preserves GBK bytes, CRLF, BOM and revision checks', async () => {
  const original = gbk('第一行\r\n第二行\r\n')
  const f = fixture({ '/project/gbk.txt': original })
  const before = await f.read('/project/gbk.txt')
  assert.equal(before.body.encoding, 'gbk')
  const saved = await f.write('/project/gbk.txt', '第一行\r\n第二行改\r\n', {
    expectedRevision: before.body.revision, expectedMtime: before.body.mtime,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.encoding, 'gbk')
  assert.equal(saved.body.bom, false)
  assert.equal(saved.body.eol, 'crlf')
  assert.deepEqual(f.files.get('/project/gbk.txt'), gbk('第一行\r\n第二行改\r\n'))

  // UTF-8 BOM preserved on normal save.
  const bom = utf8bom('名字\r\n')
  f.files.set('/project/bom.txt', bom)
  const bomBefore = await f.read('/project/bom.txt')
  const bomSaved = await f.write('/project/bom.txt', '名字改\r\n', { expectedRevision: bomBefore.body.revision })
  assert.equal(bomSaved.status, 200)
  assert.equal(bomSaved.body.bom, true)
  assert.deepEqual(f.files.get('/project/bom.txt'), utf8bom('名字改\r\n'))

  // UTF-16 LE preserved on normal save (with BOM).
  f.files.set('/project/u16.txt', utf16le('旧\r\n'))
  const uBefore = await f.read('/project/u16.txt')
  const uSaved = await f.write('/project/u16.txt', '新\r\n', { expectedRevision: uBefore.body.revision })
  assert.equal(uSaved.status, 200)
  assert.equal(uSaved.body.encoding, 'utf-16le')
  assert.deepEqual(f.files.get('/project/u16.txt'), utf16le('新\r\n'))

  // Stale revision still conflicts and leaves GBK bytes untouched.
  const stale = await f.write('/project/gbk.txt', '脏\r\n', { expectedRevision: before.body.revision })
  assert.equal(stale.status, 409)
  assert.deepEqual(f.files.get('/project/gbk.txt'), gbk('第一行\r\n第二行改\r\n'))
})

test('explicit encoding converts GBK <-> UTF-8 <-> UTF-8 BOM and updates revision', async () => {
  const f = fixture({ '/project/a.txt': gbk('中文\r\n') })
  const before = await f.read('/project/a.txt')
  const toUtf8 = await f.write('/project/a.txt', '中文\r\n', { encoding: 'utf-8', expectedRevision: before.body.revision })
  assert.equal(toUtf8.status, 200)
  assert.equal(toUtf8.body.encoding, 'utf-8')
  assert.equal(toUtf8.body.bom, false)
  assert.deepEqual(f.files.get('/project/a.txt'), Buffer.from('中文\r\n', 'utf8'))

  const toBom = await f.write('/project/a.txt', '中文\r\n', { encoding: 'utf-8-bom', expectedRevision: toUtf8.body.revision })
  assert.equal(toBom.status, 200)
  assert.equal(toBom.body.bom, true)
  assert.deepEqual(f.files.get('/project/a.txt'), utf8bom('中文\r\n'))

  const toGbk = await f.write('/project/a.txt', '中文\r\n', { encoding: 'gbk', expectedRevision: toBom.body.revision })
  assert.equal(toGbk.status, 200)
  assert.equal(toGbk.body.encoding, 'gbk')
  assert.deepEqual(f.files.get('/project/a.txt'), gbk('中文\r\n'))
})

test('lossy save and undetectable existing encoding fail without touching disk bytes', async () => {
  const original = gbk('中文\r\n')
  const f = fixture({ '/project/gbk.txt': original })
  const lossy = await f.write('/project/gbk.txt', '中文😀\r\n', { encoding: 'gbk' })
  assert.equal(lossy.status, 422)
  assert.equal(lossy.body.code, 'ENCODING_LOSSY')
  assert.match(lossy.body.error, /GBK/)
  assert.deepEqual(f.files.get('/project/gbk.txt'), original)

  // Default save also refuses (existing encoding detected as GBK).
  const lossyDefault = await f.write('/project/gbk.txt', '中文😀\r\n')
  assert.equal(lossyDefault.status, 422)
  assert.equal(lossyDefault.body.code, 'ENCODING_LOSSY')
  assert.deepEqual(f.files.get('/project/gbk.txt'), original)

  // /fs write/append obey the same lossless rule and appending stays GBK.
  const fsLossy = await f.fsOp('write', '/project/gbk.txt', { content: '😀' })
  assert.equal(fsLossy.status, 422)
  assert.deepEqual(f.files.get('/project/gbk.txt'), original)
  const appended = await f.fsOp('append', '/project/gbk.txt', { content: '追加\r\n' })
  assert.equal(appended.status, 200)
  assert.equal(appended.body.encoding, 'gbk')
  assert.deepEqual(f.files.get('/project/gbk.txt'), gbk('中文\r\n追加\r\n'))

  // Undecodable existing bytes: read falls back, auto-save refuses silently
  // guessing, explicit conversion is still possible.
  const weird = Buffer.from([0xff, 0x80, 0xff, 0x01])
  f.files.set('/project/weird.bin.txt', weird)
  const weirdRead = await f.read('/project/weird.bin.txt')
  assert.equal(weirdRead.status, 200)
  assert.equal(weirdRead.body.encoding, 'utf-8')
  const refused = await f.write('/project/weird.bin.txt', 'new')
  assert.equal(refused.status, 422)
  assert.equal(refused.body.code, 'ENCODING_UNDETECTED')
  assert.deepEqual(f.files.get('/project/weird.bin.txt'), weird)
})

test('explicit read encoding override reports lossy decode; unsupported encoding is 400', async () => {
  const f = fixture({ '/project/gbk.txt': gbk('中文\r\n') })
  const lossy = await f.read('/project/gbk.txt', 'encoding=utf-8')
  assert.equal(lossy.status, 200)
  assert.equal(lossy.body.encoding, 'utf-8')
  assert.equal(lossy.body.decodeLossy, true)
  assert.ok(lossy.body.content.includes('\ufffd'))

  const bad = await f.read('/project/gbk.txt', 'encoding=no-such-encoding')
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'UNSUPPORTED_ENCODING')

  const auto = await f.read('/project/gbk.txt', 'encoding=auto')
  assert.equal(auto.status, 200)
  assert.equal(auto.body.encoding, 'gbk')
  assert.equal(auto.body.content, '中文\n')
  const autoPost = await f.call('/dsh-remote/read', { path: '/project/gbk.txt', encoding: 'auto' }, 'POST')
  assert.equal(autoPost.status, 200)
  assert.equal(autoPost.body.encoding, 'gbk')
  assert.equal(autoPost.body.content, '中文\n')
  const autoWrite = await f.write('/project/gbk.txt', '自动保存\r\n', {
    encoding: 'auto', expectedRevision: auto.body.revision,
  })
  assert.equal(autoWrite.status, 200)
  assert.equal(autoWrite.body.encoding, 'gbk')
  assert.deepEqual(f.files.get('/project/gbk.txt'), gbk('自动保存\r\n'))
})

test('new files default to UTF-8 without BOM; append creates and preserves encoding through /fs', async () => {
  const f = fixture({})
  const created = await f.write('/project/new.txt', '新建😀\n')
  assert.equal(created.status, 200)
  assert.equal(created.body.encoding, 'utf-8')
  assert.equal(created.body.bom, false)
  assert.deepEqual(f.files.get('/project/new.txt'), Buffer.from('新建😀\n', 'utf8'))

  const fsNew = await f.fsOp('write', '/project/fs-new.txt', { content: '中文' })
  assert.equal(fsNew.status, 200)
  assert.deepEqual(f.files.get('/project/fs-new.txt'), Buffer.from('中文', 'utf8'))

  f.files.set('/project/gbk-append.txt', gbk('已有\r\n'))
  const app = await f.fsOp('append', '/project/gbk-append.txt', { content: '新增\r\n' })
  assert.equal(app.status, 200)
  assert.deepEqual(f.files.get('/project/gbk-append.txt'), gbk('已有\r\n新增\r\n'))
})

test('local workspaces use the same encoding detection and preservation pipeline', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-encoding-local-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'gbk.txt')
  await writeFile(file, gbk('本地中文\r\n'))
  const pool = await createLocalWorkspacePool(root)
  const routes = createFsRoutes({
    sendJson: (res, status, body) => { res.status = status; res.body = body },
    readBody: async req => JSON.stringify(req.body || {}),
    resolveRequestBinding: async () => ({ pool, ws: root, bound: true, local: true }),
    decodeBuf: value => value.toString('utf8'),
    encodeText: value => Buffer.from(value),
    audit: () => {},
    config: { encoding: 'utf-8', maxFileBytes: 1024 * 1024 },
    mirrorDirFor: () => '/unused',
  })
  const call = async (route, body, method = 'POST') => {
    const res = {}
    await routes.find(r => r.path === route.split('?')[0]).handler({ method, url: route, body }, res)
    return res
  }
  const read = await call(`/dsh-remote/read?path=${encodeURIComponent(file)}`, undefined, 'GET')
  assert.equal(read.status, 200)
  assert.equal(read.body.encoding, 'gbk')
  assert.equal(read.body.content, '本地中文\n')
  const saved = await call('/dsh-remote/write', {
    path: file, content: '本地修改\r\n', expectedRevision: read.body.revision, expectedMtime: read.body.mtime,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.encoding, 'gbk')
  assert.deepEqual(await readFile(file), gbk('本地修改\r\n'))
  const lossy = await call('/dsh-remote/write', { path: file, content: '本地😀\r\n' })
  assert.equal(lossy.status, 422)
  assert.deepEqual(await readFile(file), gbk('本地修改\r\n'))
})

test('empty files, valid U+FFFD, mixed EOL and extensionless/code files keep their content', async () => {
  const f = fixture({
    '/project/empty.txt': Buffer.alloc(0),
    '/project/replacement.txt': Buffer.from('a\ufffdb\n', 'utf8'),
    '/project/u16-replacement.txt': utf16le('a\ufffdb\n'),
    '/project/mixed.txt': Buffer.from('one\r\ntwo\nthree\r\n', 'utf8'),
    '/project/header.h': gbk('#define 名称 "值"\r\n'),
  })
  const empty = await f.read('/project/empty.txt')
  assert.equal(empty.status, 200)
  assert.equal(empty.body.encoding, 'utf-8')
  assert.equal(empty.body.bom, false)
  assert.equal(empty.body.content, '')
  assert.equal(empty.body.decodeLossy, undefined)
  const emptySaved = await f.write('/project/empty.txt', '', {})
  assert.equal(emptySaved.status, 200)
  assert.deepEqual(f.files.get('/project/empty.txt'), Buffer.alloc(0))

  for (const p of ['/project/replacement.txt', '/project/u16-replacement.txt']) {
    const read = await f.read(p)
    assert.equal(read.status, 200)
    assert.equal(read.body.binary, false)
    assert.equal(read.body.decodeLossy, undefined)
    assert.equal(read.body.content, 'a\ufffdb\n')
  }
  const replacementSaved = await f.write('/project/replacement.txt', 'a\ufffdc\n', {
    expectedRevision: (await f.read('/project/replacement.txt')).body.revision,
  })
  assert.equal(replacementSaved.status, 200)
  assert.deepEqual(f.files.get('/project/replacement.txt'), Buffer.from('a\ufffdc\n', 'utf8'))

  const mixed = await f.read('/project/mixed.txt')
  assert.equal(mixed.body.eol, 'mixed')
  assert.equal(mixed.body.content, 'one\ntwo\nthree\n')
  const mixedText = 'one\r\ntwo\nthree\r\n'
  const mixedSaved = await f.write('/project/mixed.txt', mixedText, { expectedRevision: mixed.body.revision })
  assert.equal(mixedSaved.status, 200)
  assert.equal(mixedSaved.body.eol, 'mixed')
  assert.deepEqual(f.files.get('/project/mixed.txt'), Buffer.from(mixedText, 'utf8'))

  const header = await f.read('/project/header.h')
  assert.equal(header.body.encoding, 'gbk')
  assert.equal(header.body.content, '#define 名称 "值"\n')
  const headerSaved = await f.write('/project/header.h', '#define 名称 "新值"\r\n', { expectedRevision: header.body.revision })
  assert.equal(headerSaved.status, 200)
  assert.deepEqual(f.files.get('/project/header.h'), gbk('#define 名称 "新值"\r\n'))
})

test('GB18030 four-byte and UTF-16 LE/BE encodings round-trip byte-identically', async () => {
  const gb18030 = iconv.encode('𠀀 扩展汉字', 'gb18030')
  const f = fixture({
    '/project/gb18030.txt': gb18030,
    '/project/u16be.txt': utf16be('第一行\r\n第二行\r\n'),
  })
  const g = await f.read('/project/gb18030.txt')
  assert.equal(g.body.encoding, 'gb18030')
  assert.equal(g.body.content, '𠀀 扩展汉字')
  const gSaved = await f.write('/project/gb18030.txt', '𠀀 扩展汉字', { expectedRevision: g.body.revision })
  assert.equal(gSaved.status, 200)
  assert.equal(gSaved.body.encoding, 'gb18030')
  assert.deepEqual(f.files.get('/project/gb18030.txt'), gb18030)

  const be = await f.read('/project/u16be.txt')
  assert.equal(be.body.encoding, 'utf-16be')
  assert.equal(be.body.bom, true)
  assert.equal(be.body.content, '第一行\n第二行\n')
  const beSaved = await f.write('/project/u16be.txt', '第一行\r\n改后\r\n', { expectedRevision: be.body.revision })
  assert.equal(beSaved.status, 200)
  assert.equal(beSaved.body.encoding, 'utf-16be')
  assert.equal(beSaved.body.bom, true)
  assert.deepEqual(f.files.get('/project/u16be.txt'), utf16be('第一行\r\n改后\r\n'))

  assert.deepEqual(iconv.decode(f.files.get('/project/gb18030.txt'), 'gb18030'), '𠀀 扩展汉字')
})

test('malformed UTF-8 BOM is flagged lossy and refuses automatic overwrite', async () => {
  const broken = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), gbk('中文\r\n')])
  const f = fixture({ '/project/broken.txt': broken })
  const read = await f.read('/project/broken.txt')
  assert.equal(read.status, 200)
  assert.equal(read.body.binary, false)
  assert.equal(read.body.bom, true)
  assert.equal(read.body.encoding, 'utf-8')
  assert.equal(read.body.decodeLossy, true)
  const refused = await f.write('/project/broken.txt', 'new\n')
  assert.equal(refused.status, 422)
  assert.equal(refused.body.code, 'ENCODING_UNDETECTED')
  assert.deepEqual(f.files.get('/project/broken.txt'), broken)
})

test('read-only files are marked and non-UTF-8 configured encoding keeps legacy override semantics', async () => {
  const f = fixture({ '/project/ro.txt': gbk('只读\r\n'), '/project/utf8.txt': Buffer.from('中文\r\n', 'utf8') })
  f.modes.set('/project/ro.txt', 0o444)
  const ro = await f.read('/project/ro.txt')
  assert.equal(ro.body.readOnly, true)
  assert.equal(ro.body.encoding, 'gbk')
  const rw = await f.read('/project/utf8.txt')
  assert.equal(rw.body.readOnly, undefined)

  const legacy = fixture({ '/project/utf8.txt': Buffer.from('中文\r\n', 'utf8'), '/project/gbk.txt': gbk('中文\r\n') }, { encoding: 'gbk' })
  const forced = await legacy.read('/project/utf8.txt')
  assert.equal(forced.body.encoding, 'gbk')
  assert.notEqual(forced.body.content, '中文\n')
  const override = await legacy.read('/project/utf8.txt', 'encoding=utf-8')
  assert.equal(override.body.encoding, 'utf-8')
  assert.equal(override.body.content, '中文\n')
  const detected = await legacy.read('/project/gbk.txt')
  assert.equal(detected.body.encoding, 'gbk')
  assert.equal(detected.body.content, '中文\n')
})

test('binary and image previews stay binary/image and are not decoded as legacy text', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])])
  const f = fixture({
    '/project/a.png': png,
    '/project/bin.dat': Buffer.from([0x00, 0x01, 0x02, 0x03]),
  })
  const img = await f.read('/project/a.png')
  assert.equal(img.body.image, true)
  assert.equal(img.body.mime, 'image/png')
  const bin = await f.read('/project/bin.dat')
  assert.equal(bin.body.binary, true)
  assert.equal(bin.body.content, undefined)
})
