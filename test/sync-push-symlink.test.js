import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pushTree, pushOneFile } from '../lib/sync.js'

test('pushTree and pushOneFile skip local symlinks and refuse escaping relative paths', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-push-sym-'))
  const mirror = path.join(base, 'mirror')
  const outside = path.join(base, 'secret.txt')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(outside, 'TOP_SECRET', 'utf8')
  writeFileSync(path.join(mirror, 'ok.txt'), 'hello', 'utf8')
  symlinkSync(outside, path.join(mirror, 'leak.txt'))

  const written = new Map()
  const sftp = {
    async stat() { throw new Error('ENOENT') },
    async mkdir() {},
    async writeFile(rp, buf) { written.set(rp, buf.toString('utf8')) },
  }

  try {
    const { stats } = await pushTree(sftp, mirror, '/remote/app', {})
    assert.deepEqual(stats.pushed, ['/remote/app/ok.txt'])
    assert.equal(written.has('/remote/app/leak.txt'), false, 'symlink must not be uploaded by pushTree')

    const rSym = await pushOneFile(sftp, mirror, '/remote/app', 'leak.txt', {})
    assert.equal(rSym.status, 'skipped')
    assert.equal(written.has('/remote/app/leak.txt'), false)

    const rEsc = await pushOneFile(sftp, mirror, '/remote/app', '../secret.txt', {})
    assert.equal(rEsc.status, 'skipped')
    assert.equal(written.size, 1)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
