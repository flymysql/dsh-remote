import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyUpdate, parseTar } from '../lib/update.js'

test('applyUpdate rejects concurrent updates targeting the same install directory', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-lock-'))
  try {
    let releaseFirst
    const firstBlocked = new Promise((resolve) => { releaseFirst = resolve })
    const p1 = applyUpdate('1.9.9', {
      dir,
      fetchImpl: async () => {
        await firstBlocked
        throw new Error('aborted-after-lock-check')
      },
    })
    await assert.rejects(
      () => applyUpdate('1.9.9', { dir, fetchImpl: async () => { throw new Error('should not fetch') } }),
      /update already in progress/,
    )
    releaseFirst()
    await assert.rejects(() => p1, /update failed/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('applyUpdate enforces maxOutputLength on gunzipSync to stop gzip bombs', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-bomb-'))
  const tgz = path.join(dir, 'bomb.tgz')
  try {
    // 256 KiB of zeros compresses to a few hundred bytes.
    writeFileSync(tgz, gzipSync(Buffer.alloc(256 * 1024, 0)))
    await assert.rejects(
      () => applyUpdate('1.9.9', { dir, tarballPath: tgz, maxTarBytes: 1024 }),
      /update failed:.*(larger than|output length)/i,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseTar rejects negative or truncated entry sizes instead of looping or overreading', () => {
  const header = Buffer.alloc(512, 0)
  header.write('package/package.json', 0, 'utf8')
  header.write('777777', 124, 'utf8') // larger than buffer
  header[156] = 48
  assert.throws(() => parseTar(header), /truncated tar entry/)

  const neg = Buffer.alloc(512, 0)
  neg.write('package/package.json', 0, 'utf8')
  neg.write('-10', 124, 'utf8')
  neg[156] = 48
  assert.throws(() => parseTar(neg), /invalid tar entry size/)
})
