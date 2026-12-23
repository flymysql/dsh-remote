// Issue #515: concurrent open() calls bypassed TERMINAL_MAX_SESSIONS while
// awaiting pool.shell(), and per-chunk toString('utf8') corrupted multi-byte
// UTF-8 characters split across SSH packets.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { createTerminalManager, TERMINAL_MAX_SESSIONS } from '../lib/terminal.js'

function makeStream() {
  const s = new EventEmitter()
  s.stderr = new EventEmitter()
  s.write = () => true
  s.setWindow = () => {}
  s.end = () => {}
  s.close = () => { s.closed = true }
  return s
}

test('concurrent open() calls reserve slots so TERMINAL_MAX_SESSIONS cannot be exceeded', async () => {
  const mgr = createTerminalManager()
  const resolvers = []
  let shellCalls = 0
  const pool = {
    shell: () => {
      shellCalls += 1
      return new Promise((resolve) => resolvers.push(() => resolve(makeStream())))
    },
  }
  try {
    const attempts = Array.from({ length: TERMINAL_MAX_SESSIONS + 4 }, () =>
      mgr.open({ pool, machine: 'm1', cols: 80, rows: 24 }))
    // Release all pending shell opens.
    for (const release of resolvers) release()
    const results = await Promise.all(attempts)
    const okCount = results.filter((r) => r.ok).length
    const failCount = results.filter((r) => !r.ok).length
    assert.equal(okCount, TERMINAL_MAX_SESSIONS, 'exactly TERMINAL_MAX_SESSIONS may succeed')
    assert.equal(failCount, 4, 'excess concurrent opens must be rejected')
    assert.equal(shellCalls, TERMINAL_MAX_SESSIONS, 'pool.shell must not even be called past the cap')
    assert.equal(mgr.size(), TERMINAL_MAX_SESSIONS)
  } finally {
    mgr.dispose()
  }
})

test('split multi-byte UTF-8 sequences (CJK + emoji) decode cleanly without U+FFFD', async () => {
  const mgr = createTerminalManager()
  const stream = makeStream()
  try {
    const { ok, id } = await mgr.open({ pool: { shell: async () => stream }, machine: 'm1' })
    assert.equal(ok, true)
    const full = Buffer.from('你好世界🚀完成', 'utf8')
    // Split right through the middle of multi-byte characters.
    stream.emit('data', full.subarray(0, 2))
    stream.emit('data', full.subarray(2, 5))
    stream.emit('data', full.subarray(5, 14))
    stream.emit('data', full.subarray(14))

    const out = mgr.owned(id, 'm1').session.readFrom(0)
    assert.equal(out.chunks.join(''), '你好世界🚀完成')
    assert.equal(out.chunks.join('').includes('\uFFFD'), false)

    // stderr error events must also be handled without uncaughtException.
    stream.stderr.emit('error', new Error('stderr hiccup'))
  } finally {
    mgr.dispose()
  }
})

test('dispose() during an in-flight open() closes the late stream instead of leaking it', async () => {
  const mgr = createTerminalManager()
  const lateStream = makeStream()
  let resolveShell
  const pool = { shell: () => new Promise((r) => { resolveShell = r }) }
  const p = mgr.open({ pool, machine: 'm1' })
  mgr.dispose()
  resolveShell(lateStream)
  const res = await p
  assert.equal(res.ok, false)
  assert.equal(lateStream.closed, true)
  assert.equal(mgr.size(), 0)
})
