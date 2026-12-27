// Issue #493: peerPush dropped remote-only entries from manifest.json,
// peerPull read arbitrary manifest keys via SFTP without checking isEntryFile,
// and createGitSyncer().busy() was permanently true.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createMemoryStore, MEMORY_MANIFEST } from '../lib/memory-store.js'
import { createGitSyncer, peerPull, peerPush } from '../lib/memory-sync.js'

const REMOTE_ONLY_NAME = '20261221-101010-abcdef.md'

function makeFakeSftp(files = {}) {
  const map = new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]))
  const reads = []
  return {
    map,
    reads,
    async stat(p) {
      if (map.has(p)) return { size: map.get(p).length }
      throw new Error('ENOENT')
    },
    async mkdir() {},
    async readdir(dir) {
      const prefix = dir.endsWith('/') ? dir : dir + '/'
      const seen = new Set()
      for (const key of map.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        const seg = rest.split('/')[0]
        if (seg && !seen.has(seg)) seen.add(seg)
      }
      return [...seen].map((filename) => ({ filename, attrs: { isDirectory: () => false } }))
    },
    async readFile(p) {
      reads.push(p)
      if (!map.has(p)) throw new Error('ENOENT')
      return map.get(p)
    },
    async writeFile(p, buf) {
      map.set(p, Buffer.from(buf))
    },
  }
}

test('peerPush preserves remote-only entries in remote manifest.json', async () => {
  const hubDir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-493-push-'))
  try {
    const store = createMemoryStore({ hubDir })
    store.write({ scope: 'global', title: 'Local note', content: 'hello from local' })
    const remoteManifest = JSON.stringify({
      version: 1,
      files: { [REMOTE_ONLY_NAME]: { h: 'abc123', s: 42 } },
    })
    const sftp = makeFakeSftp({
      [`/remote/.dsh/memory/global/${MEMORY_MANIFEST}`]: remoteManifest,
    })

    const res = await peerPush({ sftp, store, remoteDir: '/remote/.dsh/memory' })
    assert.equal(res.pushed, 1)
    const written = JSON.parse(sftp.map.get(`/remote/.dsh/memory/global/${MEMORY_MANIFEST}`).toString('utf8'))
    assert.deepEqual(written.files[REMOTE_ONLY_NAME], { h: 'abc123', s: 42 }, 'remote-only entry must stay in manifest')
    assert.equal(Object.keys(written.files).length, 2, 'manifest must hold the union of remote and local entries')
  } finally {
    rmSync(hubDir, { recursive: true, force: true })
  }
})

test('peerPull ignores non-entry manifest keys before calling sftp.readFile', async () => {
  const hubDir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-493-pull-'))
  try {
    const store = createMemoryStore({ hubDir })
    const sftp = makeFakeSftp({
      [`/remote/.dsh/memory/global/${MEMORY_MANIFEST}`]: JSON.stringify({
        version: 1,
        files: {
          '../../etc/passwd': { h: 'deadbeef', s: 10 },
          'not-an-entry.txt': { h: '1111', s: 5 },
          [REMOTE_ONLY_NAME]: { h: '2222', s: 20 },
        },
      }),
      '/remote/.dsh/etc/passwd': 'root:x:0:0',
      [`/remote/.dsh/memory/global/${REMOTE_ONLY_NAME}`]: '---\nid: 20261221-101010-abcdef\nscope: global\ntitle: Safe\n---\nhello\n',
    })

    const res = await peerPull({ sftp, store, remoteDir: '/remote/.dsh/memory' })
    assert.equal(res.pulled, 1, 'only the valid entry file should be pulled')
    assert.equal(sftp.reads.some((p) => p.includes('passwd') || p.includes('not-an-entry')), false, 'invalid manifest keys must never be read over SFTP')
    const localManifest = JSON.parse(readFileSync(path.join(hubDir, 'global', MEMORY_MANIFEST), 'utf8'))
    assert.deepEqual(Object.keys(localManifest.files), [REMOTE_ONLY_NAME], 'unsafe keys must not be persisted locally')
  } finally {
    rmSync(hubDir, { recursive: true, force: true })
  }
})

test('createGitSyncer.busy() is false when idle, true while running, and false after completion', async () => {
  const hubDir = mkdtempSync(path.join(tmpdir(), 'dsh-mem-493-busy-'))
  try {
    let release
    const gate = new Promise((r) => { release = r })
    const syncer = createGitSyncer({
      hubDir,
      remote: '',
      spawn: async (args) => {
        if (args[0] === 'add') await gate
        return { code: 0, stdout: '', stderr: '' }
      },
    })
    assert.equal(syncer.busy(), false, 'idle syncer must not report busy')
    const p = syncer.sync()
    assert.equal(syncer.busy(), true, 'syncer must report busy while a sync is queued/running')
    release()
    await p
    assert.equal(syncer.busy(), false, 'syncer must return to idle after sync settles')
  } finally {
    rmSync(hubDir, { recursive: true, force: true })
  }
})
