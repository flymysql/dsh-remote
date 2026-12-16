import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { attachAutoPushWatcherErrorGuard } from '../lib/main.js'

test('attachAutoPushWatcherErrorGuard handles watcher errors without throwing and cleans up', () => {
  const watcher = new EventEmitter()
  let closed = false
  watcher.close = () => { closed = true }
  const timer = setTimeout(() => {}, 60_000)
  const entry = { pending: new Set(['a.txt']), timer, watcher }
  const watchers = new Map([['/tmp/mirror-a', entry]])

  attachAutoPushWatcherErrorGuard(watcher, entry, watchers, '/tmp/mirror-a')
  assert.equal(watcher.listenerCount('error'), 1)

  assert.doesNotThrow(() => {
    watcher.emit('error', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
  })
  assert.equal(closed, true)
  assert.equal(entry.timer, null)
  assert.equal(watchers.has('/tmp/mirror-a'), false)
})

test('startAutoPush wires attachAutoPushWatcherErrorGuard on the created watcher', () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  assert.match(src, /attachAutoPushWatcherErrorGuard\(entry\.watcher,\s*entry,\s*autoPushWatchers,\s*localDir\)/)
})
