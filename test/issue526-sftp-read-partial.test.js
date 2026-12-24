// Issue #526: buildSftpSurface().readPartial() must loop across SFTP short
// reads until the requested length or EOF is reached, handle length <= 0
// without throwing synchronously inside sftp.open's callback, and always close
// the handle on errors.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildSftpSurface } from '../lib/sftp-surface.js'

function makeChunkedSftp(content, maxChunk) {
  const bytes = Buffer.from(content)
  let openCalls = 0
  let closeCalls = 0
  let readCalls = 0
  return {
    stats: () => ({ openCalls, closeCalls, readCalls }),
    open(_path, _flags, cb) {
      openCalls += 1
      process.nextTick(() => cb(null, Buffer.from('h1')))
    },
    read(_handle, buf, off, len, pos, cb) {
      readCalls += 1
      process.nextTick(() => {
        if (pos >= bytes.length) return cb(null, 0, Buffer.alloc(0))
        const n = Math.min(len, maxChunk, bytes.length - pos)
        bytes.copy(buf, off, pos, pos + n)
        cb(null, n, buf.subarray(off, off + n))
      })
    },
    close(_handle, cb) {
      closeCalls += 1
      process.nextTick(() => cb(null))
    },
  }
}

test('readPartial loops across SFTP short reads until requested length or EOF', async () => {
  const payload = Buffer.alloc(100 * 1024, 0x61)
  payload.write('HEAD', 0)
  payload.write('TAIL', payload.length - 4)
  const raw = makeChunkedSftp(payload, 32 * 1024)
  const surface = buildSftpSurface(raw, { commandTimeoutMs: 5000 })

  // Requesting stat.size + 1 (captureRemoteFile's exact pattern) must read the
  // entire 100 KiB payload across 4 x 32 KiB chunks + EOF, not stop at 32 KiB.
  const all = await surface.readPartial('/remote/big.txt', 0, payload.length + 1)
  assert.equal(all.length, payload.length)
  assert.equal(all.subarray(0, 4).toString(), 'HEAD')
  assert.equal(all.subarray(all.length - 4).toString(), 'TAIL')
  assert.equal(raw.stats().closeCalls, 1)
  assert.ok(raw.stats().readCalls >= 4)

  // Bounded sub-range across multiple short reads must stop exactly at length.
  const slice = await surface.readPartial('/remote/big.txt', 1000, 70 * 1024)
  assert.equal(slice.length, 70 * 1024)
  assert.deepEqual(slice, payload.subarray(1000, 1000 + 70 * 1024))
  assert.equal(raw.stats().closeCalls, 2)
})

test('readPartial handles SFTP EOF status code (1) and length <= 0 cleanly', async () => {
  let opened = 0
  const raw = {
    open(_p, _f, cb) { opened += 1; cb(null, Buffer.from('h2')) },
    read(_h, buf, off, len, pos, cb) {
      if (pos === 0) {
        Buffer.from('abc').copy(buf, off)
        return cb(null, 3, buf.subarray(off, off + 3))
      }
      cb(Object.assign(new Error('EOF'), { code: 1 }))
    },
    close(_h, cb) { cb(null) },
  }
  const surface = buildSftpSurface(raw, { commandTimeoutMs: 5000 })

  const empty = await surface.readPartial('/remote/a.txt', 0, 0)
  assert.equal(empty.length, 0)
  assert.equal(opened, 0, 'zero-length read must not even open a handle')

  const res = await surface.readPartial('/remote/a.txt', 0, 10)
  assert.equal(res.toString('utf8'), 'abc')
  assert.equal(opened, 1)
})

test('readPartial closes the handle and rejects cleanly if sftp.read throws synchronously', async () => {
  let closed = false
  const raw = {
    open(_p, _f, cb) { process.nextTick(() => cb(null, Buffer.from('h3'))) },
    read() { throw new Error('sync read boom') },
    close(_h, cb) { closed = true; cb(null) },
  }
  const surface = buildSftpSurface(raw, { commandTimeoutMs: 5000 })
  await assert.rejects(() => surface.readPartial('/remote/a.txt', 0, 16), /sync read boom/)
  assert.equal(closed, true)
})

test('readPartial accepts an entire destination buffer after each short read and handles a throwing close', async () => {
  const data = Buffer.from('abcdef')
  let closed = 0
  const raw = {
    open(_p, _f, cb) { queueMicrotask(() => cb(null, 'h')) },
    read(_h, buf, off, len, pos, cb) {
      const n = data.copy(buf, off, pos, pos + Math.min(len, 2))
      cb(null, n, buf)
    },
    close(_h, cb) { if (++closed > 1) throw new Error('close failed'); cb() },
  }
  const surface = buildSftpSurface(raw, { commandTimeoutMs: 1000 })
  assert.equal((await surface.readPartial('/p', 1, 5)).toString(), 'bcdef')
  await assert.rejects(surface.readPartial('/p', 0, 6), /close failed/)
  assert.equal(closed, 2)
})
