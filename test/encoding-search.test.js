// Encoding compatibility: content search decodes legacy encodings per file instead of
// silently searching mojibake (or treating UTF-16 as binary).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import iconv from 'iconv-lite'
import { searchTree } from '../lib/search.js'
import { WorkspaceSearches } from '../lib/workspace-search.js'

const gbk = (s) => iconv.encode(s, 'gbk')
const utf16le = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])

const FILES = {
  '/ws/gbk.sql': gbk('-- 中文注释\r\nselect * from 用户表;\r\n'),
  '/ws/u16.txt': utf16le('第一行\r\n第二行 NEEDLE\r\n'),
  '/ws/u8.txt': Buffer.from('utf8 NEEDLE 中文\n', 'utf8'),
  '/ws/bin.dat': Buffer.from([0x4e, 0x45, 0x45, 0x44, 0x4c, 0x45, 0x00, 0x01]),
}

function fakeSftp() {
  const entries = Object.entries(FILES).map(([p, buf]) => [p, buf])
  const byPath = new Map(entries)
  return {
    async readdir(dir) {
      if (dir !== '/ws') throw new Error('missing dir')
      return entries.map(([p, buf]) => ({
        filename: p.slice('/ws/'.length),
        attrs: { isDirectory: () => false, isSymbolicLink: () => false, isFile: () => true, size: buf.length },
      }))
    },
    async lstat(p) {
      const buf = byPath.get(p)
      if (!buf) throw new Error('missing')
      return { size: buf.length, isFile: () => true, isSymbolicLink: () => false }
    },
    async stat(p) { return this.lstat(p) },
    async readPartial(p, offset, length) {
      const buf = byPath.get(p)
      if (!buf) throw new Error('missing')
      return buf.subarray(offset, offset + length)
    },
  }
}

test('searchTree decodes GBK and UTF-16 files and skips binary files', async () => {
  const sftp = fakeSftp()
  const gbkResult = await searchTree(sftp, '/ws', { regex: /用户表/, maxScanBytes: 4096, isIgnored: () => false })
  assert.equal(gbkResult.matches.length, 1)
  assert.equal(gbkResult.matches[0].path, '/ws/gbk.sql')
  assert.equal(gbkResult.matches[0].line, 2)
  assert.match(gbkResult.matches[0].text, /用户表/)

  const u16 = await searchTree(sftp, '/ws', { regex: /第二行 NEEDLE/, maxScanBytes: 4096, isIgnored: () => false })
  assert.equal(u16.matches.length, 1)
  assert.equal(u16.matches[0].path, '/ws/u16.txt')

  const needle = await searchTree(sftp, '/ws', { regex: /NEEDLE/, maxScanBytes: 4096, isIgnored: () => false })
  const paths = needle.matches.map((m) => m.path).sort()
  assert.deepEqual(paths, ['/ws/u16.txt', '/ws/u8.txt'], 'binary file must stay skipped')
})

test('WorkspaceSearches content mode decodes legacy encodings per file', async () => {
  const sftp = fakeSftp()
  const binding = { bound: true, host: 'fixture', port: 22, username: 'dev', ws: '/ws', pool: { sftp: async () => sftp } }
  const manager = new WorkspaceSearches()
  const start = manager.start('a', binding, { query: '用户表', mode: 'content' })
  const job = manager.jobs.get(start.id)
  await job.promise
  const result = manager.get(job.owner, job.id)
  assert.equal(result.status, 'completed')
  assert.equal(result.results.length, 1)
  assert.equal(result.results[0].relative, 'gbk.sql')
  assert.equal(result.results[0].line, 2)
  assert.match(result.results[0].text, /用户表/)
  assert.ok(result.skipped >= 1, 'binary file is skipped')
})
