// Issue #578: @file completion must not confuse a missing ssh binary/key
// (a TRANSPORT failure) with a missing directory, must not cache a partial
// index built through a transport failure, and must honour cancellation while
// waiting for a hung remote readdir.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RemoteWorkspaceIndex, createRemoteFileReference } from '../lib/file-reference.js'

const TREE = {
  '/proj': 'dir',
  '/proj/README.md': 'file',
  '/proj/src': 'dir',
  '/proj/src/main.c': 'file',
  '/proj/docs': 'dir',
  '/proj/docs/guide.md': 'file',
  '/proj/.config': 'dir',
  '/proj/.config/hidden.json': 'file',
}

function makeListDir() {
  return async (rel) => {
    const dir = rel ? '/proj/' + rel : '/proj'
    const prefix = dir === '/' ? '/' : dir + '/'
    const out = []
    for (const [p, kind] of Object.entries(TREE)) {
      if (!p.startsWith(prefix)) continue
      const rest = p.slice(prefix.length)
      if (!rest || rest.includes('/')) continue
      out.push({ name: rest, kind: kind === 'dir' ? 'directory' : 'file' })
    }
    return out
  }
}

test('#578: a missing ssh binary or key file is a transport failure, not a missing directory', async () => {
  const shapes = [
    Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' }),
    Object.assign(new Error('spawn /usr/local/bin/ssh ENOENT'), { code: 'ENOENT' }),
    Object.assign(new Error('Load key "/home/u/.ssh/id_ed25519": no such file or directory'), { code: 'ENOENT' }),
    Object.assign(new Error('Cannot parse private key: no such file'), { code: 'ENOENT' }),
  ]
  for (const error of shapes) {
    const provider = createRemoteFileReference({
      listDir: async () => { throw error },
      config: { failureCooldownMs: 5000 },
      onError: () => {},
    })
    assert.equal(
      await provider.list('src/ma', undefined),
      null,
      `a transport failure must reach the breaker (null), never look like an empty directory: ${error.message}`,
    )
    provider.dispose()
  }
})

test('#578: a genuinely missing directory still degrades to an empty answer', async () => {
  const missing = Object.assign(new Error('No such file or directory'), { code: 2 })
  const provider = createRemoteFileReference({
    listDir: async () => { throw missing },
    config: { failureCooldownMs: 5000 },
    onError: () => {},
  })
  assert.deepEqual(await provider.list('nope/fi', undefined), [])
  provider.dispose()
})

test('#578: a transport failure mid-scan rejects instead of caching a partial index', async () => {
  const errors = []
  const index = new RemoteWorkspaceIndex({
    listDir: async (rel) => {
      if (rel === 'docs') throw new Error('sftp operation timed out')
      return makeListDir()(rel)
    },
    onError: (err) => errors.push(String(err.message)),
  })
  await assert.rejects(index.list('guide'), /timed out/, 'a broken transport must surface')
  assert.equal(index.settled, undefined,
    'nothing may be cached from a traversal that did not finish')
  index.listDir = makeListDir()
  assert.deepEqual((await index.list('guide')).map((candidate) => candidate.path), ['docs/guide.md'])
  index.dispose()
})

test('#578: a per-path failure inside the tree still degrades that subtree', async () => {
  const errors = []
  const index = new RemoteWorkspaceIndex({
    listDir: async (rel) => {
      if (rel === 'docs') throw new Error('browse failed: Permission denied')
      return makeListDir()(rel)
    },
    onError: (err) => errors.push(String(err.message)),
  })
  const got = await index.list('guide')
  assert.deepEqual(got, [],
    'an unreadable directory answers its own query empty, exactly as before')
  assert.deepEqual(errors, ['browse failed: Permission denied'])
  assert.equal(index.settled !== undefined, true,
    'a per-path miss is a complete-enough traversal and may be cached')
  index.dispose()
})

test('#578: a cancelled drill-down stops waiting for a hung remote readdir', async () => {
  const index = new RemoteWorkspaceIndex({ listDir: () => new Promise(() => {}) })
  const controller = new AbortController()
  const started = Date.now()
  const pending = index.list('src/', controller.signal)
  setTimeout(() => {
    controller.abort(Object.assign(new Error('cancelled by caller'), { name: 'AbortError' }))
  }, 10)
  await assert.rejects(pending, (error) => error.message === 'cancelled by caller')
  assert.ok(Date.now() - started < 1000,
    'the query settles immediately instead of waiting out the SFTP timeout')
  index.dispose()
})
