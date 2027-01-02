// Encoding compatibility: shared detection + lossless encoding rules.
import test from 'node:test'
import assert from 'node:assert/strict'
import iconv from 'iconv-lite'
import {
  detectEncoding, readTextBuffer, encodeTextLossless, resolveWriteEncoding,
  encodeForTarget, parseEncodingOption, isAutoEncoding, encodingLabel, isBinaryBuffer,
} from '../lib/text-encoding.js'

const gbk = (s) => iconv.encode(s, 'gbk')
const utf8bom = (s) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, 'utf8')])
const utf16 = (s, le = true) => {
  const body = Buffer.from(s, 'utf16le')
  if (le) return Buffer.concat([Buffer.from([0xff, 0xfe]), body])
  const be = Buffer.alloc(body.length)
  for (let i = 0; i < body.length; i += 2) { be[i] = body[i + 1]; be[i + 1] = body[i] }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), be])
}

test('detectEncoding covers required encodings', () => {
  assert.equal(detectEncoding(Buffer.from('hello\n')).encoding, 'utf-8')
  assert.equal(detectEncoding(Buffer.from('中文\n')).encoding, 'utf-8')
  const bom = detectEncoding(utf8bom('中文\n'))
  assert.deepEqual({ encoding: bom.encoding, bom: bom.bom, binary: bom.binary }, { encoding: 'utf-8', bom: true, binary: false })
  const g = detectEncoding(gbk('中文\r\n'))
  assert.deepEqual({ encoding: g.encoding, bom: g.bom }, { encoding: 'gbk', bom: false })
  assert.equal(detectEncoding(gbk('中文\r\n')).encoding, 'gbk')
  const u16 = detectEncoding(utf16('中文\n', true))
  assert.deepEqual({ encoding: u16.encoding, bom: u16.bom, binary: u16.binary }, { encoding: 'utf-16le', bom: true, binary: false })
  const u16be = detectEncoding(utf16('中文\n', false))
  assert.deepEqual({ encoding: u16be.encoding, bom: u16be.bom, binary: u16be.binary }, { encoding: 'utf-16be', bom: true, binary: false })
  const gb18030 = detectEncoding(iconv.encode('𠀀 中文', 'gb18030'))
  assert.equal(gb18030.encoding, 'gb18030')
})

test('detection handles long ASCII prefix, truncation and binary input', () => {
  const minimal = Buffer.from('2f2fd6d0cec40d0a', 'hex')
  assert.equal(readTextBuffer(minimal).text, '//中文\r\n')
  assert.equal(detectEncoding(minimal).encoding, 'gbk')
  const long = Buffer.concat([Buffer.from('a'.repeat(70000)), gbk('中文')])
  assert.equal(detectEncoding(long).encoding, 'gbk')
  const full = gbk('中文测试')
  // Cut the last byte of a GBK character: truncated preview must not fail or
  // misclassify as UTF-8; the complete trailing character is simply dropped.
  const cut = full.subarray(0, full.length - 1)
  const det = detectEncoding(cut, { truncated: true })
  assert.equal(det.encoding, 'gbk')
  assert.equal(det.reliable, true)
  const decoded = readTextBuffer(cut, { truncated: true })
  assert.equal(decoded.text, '中文测')
  const utf8Cut = Buffer.from('中文', 'utf8').subarray(0, 4)
  assert.equal(detectEncoding(utf8Cut, { truncated: true }).encoding, 'utf-8')
  assert.equal(readTextBuffer(utf8Cut, { truncated: true }).text, '中')
  // UTF-16 BOM text is not binary even though NUL bytes are present.
  assert.equal(isBinaryBuffer(utf16('中文')), false)
  // A NUL outside UTF-16 BOM stays binary.
  assert.equal(isBinaryBuffer(Buffer.concat([Buffer.from('abc'), Buffer.from([0])])), true)
  assert.equal(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), true)
})

test('readTextBuffer hides BOM, reports metadata, and flags lossy explicit decodes', () => {
  const bom = readTextBuffer(utf8bom('a\r\nb'))
  assert.equal(bom.text, 'a\r\nb')
  assert.equal(bom.encoding, 'utf-8')
  assert.equal(bom.bom, true)
  assert.equal(bom.decodeLossy, false)

  const g = readTextBuffer(gbk('中文'))
  assert.equal(g.text, '中文')
  assert.equal(g.encoding, 'gbk')
  assert.equal(g.bom, false)

  const lossy = readTextBuffer(gbk('中文'), { explicitEncoding: 'utf-8' })
  assert.equal(lossy.bom, false)
  assert.equal(lossy.decodeLossy, true)
  assert.ok(lossy.text.includes('\ufffd'))

  const explicit = readTextBuffer(gbk('中文'), { explicitEncoding: 'cp936' })
  assert.equal(explicit.encoding, 'gbk')
  assert.equal(explicit.text, '中文')

  assert.throws(() => readTextBuffer(Buffer.from('x'), { explicitEncoding: 'no-such-encoding' }), (e) => e.code === 'UNSUPPORTED_ENCODING')
})

test('valid U+FFFD stays text while malformed UTF-8 BOM and fallback are flagged lossy', () => {
  const replacement = 'a\ufffdb\n'
  const utf8Replacement = Buffer.from(replacement, 'utf8')
  const det = detectEncoding(utf8Replacement)
  assert.equal(det.binary, false)
  assert.equal(det.encoding, 'utf-8')
  assert.equal(det.reliable, true)
  const decoded = readTextBuffer(utf8Replacement)
  assert.equal(decoded.text, replacement)
  assert.equal(decoded.decodeLossy, false)

  const u16 = utf16(replacement)
  assert.equal(isBinaryBuffer(u16), false)
  assert.equal(detectEncoding(u16).encoding, 'utf-16le')
  const u16Decoded = readTextBuffer(u16)
  assert.equal(u16Decoded.text, replacement)
  assert.equal(u16Decoded.decodeLossy, false)

  const brokenBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), gbk('中文')])
  const brokenDet = detectEncoding(brokenBom)
  assert.equal(brokenDet.binary, false)
  assert.equal(brokenDet.reliable, false)
  const brokenRead = readTextBuffer(brokenBom)
  assert.equal(brokenRead.encoding, 'utf-8')
  assert.equal(brokenRead.bom, true)
  assert.equal(brokenRead.decodeLossy, true)
  assert.throws(() => resolveWriteEncoding({ existingBytes: brokenBom }), (e) => e.code === 'ENCODING_UNDETECTED')

  const unknown = Buffer.from([0xff, 0x80, 0xff, 0x01])
  const fallback = readTextBuffer(unknown)
  assert.equal(fallback.encoding, 'utf-8')
  assert.equal(fallback.reliable, false)
  assert.equal(fallback.decodeLossy, true)
})

test('encodeTextLossless rejects lossy conversions and never substitutes ?', () => {
  assert.deepEqual(encodeTextLossless('中文', { encoding: 'gbk' }).ok, true)
  const lossy = encodeTextLossless('中文😀', { encoding: 'gbk' })
  assert.equal(lossy.ok, false)
  assert.equal(lossy.code, 'ENCODING_LOSSY')
  const emoji = encodeTextLossless('a😀', { encoding: 'gb2312' })
  assert.equal(emoji.ok, false)
  // Plain UTF-8 with BOM round-trips with the prefix.
  const bom = encodeTextLossless('hi', { encoding: 'utf-8', bom: true })
  assert.deepEqual([...bom.bytes], [0xef, 0xbb, 0xbf, 0x68, 0x69])
  assert.equal(bom.bom, true)
  // UTF-16 LE/BE both round-trip.
  for (const enc of ['utf-16le', 'utf-16be']) {
    const enc1 = encodeTextLossless('中文A', { encoding: enc })
    assert.equal(enc1.ok, true)
    const read = readTextBuffer(enc1.bytes)
    assert.equal(read.text, '中文A')
    assert.equal(read.encoding, enc)
    assert.equal(read.bom, true)
  }
  // A lone surrogate cannot be represented and must be rejected, not replaced.
  const lone = encodeTextLossless('a\ud800b', { encoding: 'utf-8' })
  assert.equal(lone.ok, false)
})

test('resolveWriteEncoding preserves existing encoding, supports explicit conversion and refuses undetectable', () => {
  const existing = gbk('中文\r\n')
  assert.deepEqual(resolveWriteEncoding({ existingBytes: existing }), { encoding: 'gbk', bom: false })
  assert.deepEqual(resolveWriteEncoding({ existingBytes: utf8bom('x') }), { encoding: 'utf-8', bom: true })
  assert.deepEqual(resolveWriteEncoding({ isNew: true }), { encoding: 'utf-8', bom: false })
  assert.deepEqual(resolveWriteEncoding({ isNew: true, fallbackEncoding: 'gbk' }), { encoding: 'gbk', bom: false })
  assert.deepEqual(resolveWriteEncoding({ existingBytes: existing, explicitEncoding: 'utf-8' }), { encoding: 'utf-8', bom: false })
  assert.deepEqual(resolveWriteEncoding({ existingBytes: existing, explicitEncoding: 'utf-8-bom' }), { encoding: 'utf-8', bom: true })
  const unknown = Buffer.from([0xff, 0x80, 0xff, 0x01])
  assert.equal(detectEncoding(unknown).reliable, false)
  assert.throws(() => resolveWriteEncoding({ existingBytes: unknown }), (e) => e.code === 'ENCODING_UNDETECTED' && e.httpStatus === 422)
  // explicit overrides still work on an undetected existing file (user choice)
  assert.deepEqual(resolveWriteEncoding({ existingBytes: unknown, explicitEncoding: 'gb18030' }), { encoding: 'gb18030', bom: false })
})

test('aliases and labels', () => {
  assert.deepEqual(parseEncodingOption('CP936'), { encoding: 'gbk', bom: false })
  assert.deepEqual(parseEncodingOption('windows-936'), { encoding: 'gbk', bom: false })
  assert.deepEqual(parseEncodingOption('UTF-8 with BOM'), { encoding: 'utf-8', bom: true })
  assert.deepEqual(parseEncodingOption('utf-16le'), { encoding: 'utf-16le', bom: true })
  assert.equal(parseEncodingOption('bogus'), null)
  assert.equal(isAutoEncoding('utf-8'), true)
  assert.equal(isAutoEncoding('auto'), false) // `auto` is handled by request parsers, not a codec name
  assert.equal(isAutoEncoding('gbk'), false)
  assert.equal(encodingLabel('utf-8', true), 'UTF-8 with BOM')
  assert.equal(encodingLabel('utf-8', false), 'UTF-8')
  assert.equal(encodingLabel('gbk'), 'GBK')
  assert.equal(encodingLabel('utf-16le', true), 'UTF-16 LE')
  assert.equal(encodingLabel('utf-16be', true), 'UTF-16 BE')
})

test('encodeForTarget treats an inline leading BOM as the BOM marker', () => {
  const encoded = encodeForTarget('\ufeffhello', { encoding: 'utf-8', bom: false })
  assert.deepEqual([...encoded.bytes], [0xef, 0xbb, 0xbf, 0x68, 0x65, 0x6c, 0x6c, 0x6f])
  assert.equal(encoded.bom, true)
  // New file default has no BOM.
  assert.deepEqual([...encodeForTarget('hi', { encoding: 'utf-8', bom: false }).bytes], [0x68, 0x69])
})
