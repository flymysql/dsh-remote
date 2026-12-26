// Issue #601: syncTree, searchTree, searchViaShell, and download routes must
// skip remote symlinks and non-regular files (FIFO/device) and bound reads.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { syncTree } from '../lib/sync.js'
import { searchTree, searchViaShell } from '../lib/search.js'
import { createFsRoutes } from '../lib/routes-fs.js'

const attrs = ({ dir = false, link = false, file = true, size = 10, mtime = 1000 } = {}) => ({
  size,
  mtime,
  isDirectory: () => dir,
  isSymbolicLink: () => link,
  isFile: () => file,
})

test('#601: syncTree skips remote symlinks and FIFOs without hanging or incrementing failed', async () => {
  const localDir = mkdtempSync(path.join(tmpdir(), 'dsh-601-sync-'))
  try {
    const readPaths = []
    const sftp = {
      async readdir() {
        return [
          { filename: 'ok.txt', attrs: attrs({ file: true, size: 5 }) },
          { filename: 'escape.txt', attrs: attrs({ link: true, file: false, size: 0 }) },
          { filename: 'pipe.fifo', attrs: attrs({ file: false, size: 0 }) },
        ]
      },
      async lstat(p) {
        if (p.endsWith('ok.txt')) return attrs({ file: true, size: 5 })
        if (p.endsWith('escape.txt')) return attrs({ link: true, file: false, size: 0 })
        return attrs({ file: false, size: 0 })
      },
      async stat() { throw new Error('must not follow symlinks via stat when lstat is present') },
      async readPartial(p) { readPaths.push(p); return Buffer.from('hello') },
      async readFile(p) { readPaths.push(p); return Buffer.from('hello') },
    }
    const { stats } = await syncTree(sftp, '/ws', localDir, { maxFileBytes: 1024 })
    assert.deepEqual(readPaths, ['/ws/ok.txt'])
    assert.equal(stats.failed, 0)
    assert.equal(existsSync(path.join(localDir, 'ok.txt')), true)
    assert.equal(existsSync(path.join(localDir, 'escape.txt')), false)
    assert.equal(existsSync(path.join(localDir, 'pipe.fifo')), false)
  } finally {
    rmSync(localDir, { recursive: true, force: true })
  }
})

test('#601: searchTree skips symlinks/FIFOs and searchViaShell uses grep -r instead of -R', async () => {
  const readPaths = []
  const sftp = {
    async readdir() {
      return [
        { filename: 'ok.txt', attrs: attrs({ file: true, size: 12 }) },
        { filename: 'sym.txt', attrs: attrs({ link: true, file: false, size: 0 }) },
        { filename: 'dev.fifo', attrs: attrs({ file: false, size: 0 }) },
      ]
    },
    async lstat(p) {
      if (p.endsWith('ok.txt')) return attrs({ file: true, size: 12 })
      return attrs({ link: true, file: false, size: 0 })
    },
    async readPartial(p) { readPaths.push(p); return Buffer.from('needle here\n') },
    async readFile(p) { readPaths.push(p); return Buffer.from('needle here\n') },
  }
  const res = await searchTree(sftp, '/ws', { regex: /needle/, maxScanBytes: 1024 })
  assert.deepEqual(readPaths, ['/ws/ok.txt'])
  assert.equal(res.matches.length, 1)

  let seenScript = ''
  await searchViaShell({
    async exec(script) { seenScript = script; return { code: 1, stdout: '', stderr: '' } },
  }, '/ws', 'needle')
  assert.ok(seenScript.includes('grep -r '), `expected grep -r in ${seenScript}`)
  assert.ok(!seenScript.includes('grep -R '), `must not use grep -R in ${seenScript}`)
})

test('#601: /dsh-remote/download and fs op=download reject non-regular files with 415', async () => {
  const localRoot = mkdtempSync(path.join(tmpdir(), 'dsh-601-dl-'))
  try {
    let fastGetCalled = false
    const sftp = {
      async stat() { return attrs({ file: false, dir: false, size: 0 }) },
      async fastGet() { fastGetCalled = true },
    }
    const routes = createFsRoutes({
      config: { maxFileBytes: 1024, encoding: 'utf-8' },
      resolveRequestBinding: async () => ({
        bound: true, local: false, ws: '/ws', mirrorDir: localRoot,
        host: 'h', username: 'u', port: 22, alias: '',
        pool: { platform: 'posix', async sftp() { return sftp } },
      }),
      sendJson: (res, status, data) => { res.statusCode = status; res.body = data },
      readBody: async () => JSON.stringify({ op: 'download', path: '/ws/pipe.fifo' }),
      audit: () => {},
      onRemoteMutation: () => {},
      mirrorDirFor: () => localRoot,
      ensureBoundMirror: () => localRoot,
      mirrorRoot: () => localRoot,
    })

    const dlRoute = routes.find((r) => r.path === '/dsh-remote/download')
    const res1 = Object.assign(new EventEmitter(), { statusCode: 0, body: null, setHeader() {} })
    await dlRoute.handler({ method: 'GET', url: '/dsh-remote/download?path=/ws/pipe.fifo' }, res1)
    assert.equal(res1.statusCode, 415)

    const fsRoute = routes.find((r) => r.path === '/dsh-remote/fs')
    const res2 = Object.assign(new EventEmitter(), { statusCode: 0, body: null, setHeader() {} })
    await fsRoute.handler({ method: 'POST', url: '/dsh-remote/fs' }, res2)
    assert.equal(res2.statusCode, 415)
    // stat would resolve the link to a regular file. Both handlers must use lstat.
    sftp.stat = async () => attrs({})
    sftp.lstat = async () => attrs({ link: true })
    res1.statusCode = res2.statusCode = 0
    await dlRoute.handler({ method: 'GET', url: '/dsh-remote/download?path=/ws/link' }, res1)
    await fsRoute.handler({ method: 'POST', url: '/dsh-remote/fs' }, res2)
    assert.equal(res1.statusCode, 415)
    assert.equal(res2.statusCode, 415)
    assert.equal(fastGetCalled, false)
  } finally {
    rmSync(localRoot, { recursive: true, force: true })
  }
})
