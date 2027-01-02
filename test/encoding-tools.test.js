// Encoding compatibility: rw_read_file / rw_write_file / rw_edit / rw_append detect legacy
// encodings, preserve them when saving, and refuse lossy conversions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import iconv from 'iconv-lite'
import { createHost } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const gbk = (s) => iconv.encode(s, 'gbk')
const utf8bom = (s) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, 'utf8')])
const utf16le = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])
const utf16be = (s) => {
  const body = Buffer.from(s, 'utf16le')
  const be = Buffer.alloc(body.length)
  for (let i = 0; i < body.length; i += 2) { be[i] = body[i + 1]; be[i + 1] = body[i] }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), be])
}

const GBK_FILE = '/home/user/gbk.sql'
const U16_FILE = '/home/user/u16.txt'
const BOM_FILE = '/home/user/bom.csv'

const TREE = {
  [GBK_FILE]: gbk('-- 中文注释\r\nselect 1;\r\n'),
  [U16_FILE]: utf16le('第一行\r\n第二行\r\n'),
  [BOM_FILE]: utf8bom('名字,年龄\r\n小明,18\r\n'),
}

async function withTools(fn, { config = {}, tree = TREE } = {}) {
  const srv = await startFakeSsh({ users: { root: { password: 'test-only' } }, fs: tree, cwd: '/home/user' })
  const host = await createHost({
    config: {
      host: '127.0.0.1', port: srv.port, username: 'root', password: 'test-only',
      workspace: '/home/user', commandTimeoutMs: 5000, connectTimeoutMs: 5000,
      ...config,
    },
  })
  try {
    await fn({ host, srv })
  } finally {
    await host.dispose()
    await srv.close()
  }
}

test('rw_read_file auto-detects GBK/UTF-16/UTF-8 BOM and preserves them through edit/append', async () => {
  await withTools(async ({ host, srv }) => {
    const gbkRead = await host.run('rw_read_file', { path: GBK_FILE })
    const gbkText = String(gbkRead.text || gbkRead.content || '')
    assert.match(gbkText, /中文注释/)
    assert.match(gbkText, /GBK encoding, CRLF line endings/)
    assert.equal(gbkText.includes('\r'), false)

    await host.run('rw_edit', { path: GBK_FILE, old: '中文注释', new: '新的中文' })
    assert.deepEqual(srv.fs.read(GBK_FILE), gbk('-- 新的中文\r\nselect 1;\r\n'))

    await host.run('rw_append', { path: GBK_FILE, content: '-- 追加\r\n' })
    assert.deepEqual(srv.fs.read(GBK_FILE), gbk('-- 新的中文\r\nselect 1;\r\n-- 追加\r\n'))

    // Full overwrite without explicit encoding keeps the existing GBK bytes.
    await host.run('rw_write_file', { path: GBK_FILE, content: '-- 覆盖\r\n' })
    assert.deepEqual(srv.fs.read(GBK_FILE), gbk('-- 覆盖\r\n'))

    const u16Read = await host.run('rw_read_file', { path: U16_FILE })
    const u16Text = String(u16Read.text || u16Read.content || '')
    assert.match(u16Text, /第一行/)
    assert.match(u16Text, /UTF-16 LE encoding, CRLF line endings/)
    await host.run('rw_edit', { path: U16_FILE, old: '第二行', new: '改后' })
    assert.deepEqual(srv.fs.read(U16_FILE), utf16le('第一行\r\n改后\r\n'))

    await host.run('rw_edit', { path: BOM_FILE, old: '小明', new: '小红' })
    assert.deepEqual(srv.fs.read(BOM_FILE), utf8bom('名字,年龄\r\n小红,18\r\n'))
  })
})

test('rw_write_file defaults new files to UTF-8 without BOM and supports explicit conversion', async () => {
  await withTools(async ({ host, srv }) => {
    const created = await host.run('rw_write_file', { path: '/home/user/new.txt', content: '新建😀\n' })
    assert.equal(created.ok, true)
    assert.deepEqual(srv.fs.read('/home/user/new.txt'), Buffer.from('新建😀\n', 'utf8'))

    await host.run('rw_write_file', { path: GBK_FILE, content: '中文\r\n', encoding: 'utf-8' })
    assert.deepEqual(srv.fs.read(GBK_FILE), Buffer.from('中文\r\n', 'utf8'))
    await host.run('rw_write_file', { path: GBK_FILE, content: '中文\r\n', encoding: 'utf-8-bom' })
    assert.deepEqual(srv.fs.read(GBK_FILE), utf8bom('中文\r\n'))
    await host.run('rw_write_file', { path: GBK_FILE, content: '中文\r\n', encoding: 'gbk' })
    assert.deepEqual(srv.fs.read(GBK_FILE), gbk('中文\r\n'))
  })
})

test('rw_edit/rw_append/rw_write_file reject lossy GBK conversions and leave bytes untouched', async () => {
  await withTools(async ({ host, srv }) => {
    const original = srv.fs.read(GBK_FILE)
    await assert.rejects(host.run('rw_write_file', { path: GBK_FILE, content: '中文😀\r\n' }), /Cannot save losslessly as GBK/)
    assert.deepEqual(srv.fs.read(GBK_FILE), original)
    await assert.rejects(host.run('rw_edit', { path: GBK_FILE, old: '中文注释', new: '中文注释😀' }), /Cannot save losslessly as GBK/)
    assert.deepEqual(srv.fs.read(GBK_FILE), original)
    await assert.rejects(host.run('rw_append', { path: GBK_FILE, content: '😀' }), /Cannot save losslessly as GBK/)
    assert.deepEqual(srv.fs.read(GBK_FILE), original)
  })
})

test('explicit encoding override reports lossy decode and unsupported names', async () => {
  await withTools(async ({ host }) => {
    const wrong = await host.run('rw_read_file', { path: GBK_FILE, encoding: 'utf-8' })
    const text = String(wrong.text || wrong.content || '')
    assert.match(text, /warning: bytes are not valid UTF-8/)
    await assert.rejects(host.run('rw_read_file', { path: GBK_FILE, encoding: 'no-such-encoding' }), /Unsupported text encoding/)
    const explicitGbk = await host.run('rw_read_file', { path: GBK_FILE, encoding: 'cp936' })
    assert.match(String(explicitGbk.text), /中文注释/)
  })
})

test('rw tools preserve GB18030 four-byte and UTF-16 BE files and explicit conversions', async () => {
  const G18 = '/home/user/gb18030.txt'
  const BE = '/home/user/u16be.txt'
  const tree = {
    [G18]: iconv.encode('𠀀 扩展汉字\r\n', 'gb18030'),
    [BE]: utf16be('第一行\r\n第二行\r\n'),
  }
  await withTools(async ({ host, srv }) => {
    const g = await host.run('rw_read_file', { path: G18 })
    const gText = String(g.text || g.content || '')
    assert.match(gText, /𠀀 扩展汉字/)
    assert.match(gText, /GB18030 encoding, CRLF line endings/)

    await host.run('rw_edit', { path: G18, old: '扩展汉字', new: '四字节😀' })
    assert.deepEqual(srv.fs.read(G18), iconv.encode('𠀀 四字节😀\r\n', 'gb18030'))
    await host.run('rw_write_file', { path: G18, content: '𠀀 覆盖\r\n' })
    assert.deepEqual(srv.fs.read(G18), iconv.encode('𠀀 覆盖\r\n', 'gb18030'))

    const be = await host.run('rw_read_file', { path: BE })
    const beText = String(be.text || be.content || '')
    assert.match(beText, /第一行/)
    assert.match(beText, /UTF-16 BE encoding, CRLF line endings/)
    await host.run('rw_edit', { path: BE, old: '第二行', new: '改后' })
    assert.deepEqual(srv.fs.read(BE), utf16be('第一行\r\n改后\r\n'))

    await host.run('rw_write_file', { path: '/home/user/new-gb18030.txt', content: '𠀀 新建\n', encoding: 'gb18030' })
    assert.deepEqual(srv.fs.read('/home/user/new-gb18030.txt'), iconv.encode('𠀀 新建\n', 'gb18030'))
    await host.run('rw_write_file', { path: '/home/user/new-u16be.txt', content: '新建\n', encoding: 'utf-16be' })
    assert.deepEqual(srv.fs.read('/home/user/new-u16be.txt'), utf16be('新建\n'))
  }, { tree })
})

test('configured encoding still overrides auto-detection for new files (backward compatibility)', async () => {
  await withTools(async ({ host, srv }) => {
    await host.run('rw_write_file', { path: '/home/user/legacy.txt', content: '旧编码\n' })
    assert.deepEqual(srv.fs.read('/home/user/legacy.txt'), gbk('旧编码\n'))
  }, { config: { encoding: 'gbk' }, tree: {} })
})
