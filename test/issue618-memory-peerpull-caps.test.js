// Issue #618: peerPull() and adoptPeerFile() must enforce MEMORY_ENTRY_MAX_BYTES,
// entry format validation, and atomic 0600 writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMemoryStore, MEMORY_ENTRY_MAX_BYTES, serializeEntry } from '../lib/memory-store.js'
import { peerPull } from '../lib/memory-sync.js'

test('#618: peerPull uses bounded readPartial and skips oversized or invalid entries', async () => {
  const hub = mkdtempSync(path.join(tmpdir(), 'dsh-618-'))
  try {
    const store = createMemoryStore({ hubDir: hub })
    const goodName = '20260101-120000-abcdef.md'
    const bigName = '20260101-120001-111111.md'
    const badName = '20260101-120002-222222.md'
    const goodContent = serializeEntry({
      id: '20260101-120000-abcdef',
      scope: 'global',
      tags: ['ok'],
      created: '2026-01-01T12:00:00.000Z',
      content: 'valid peer entry',
    })
    const bigBytes = Buffer.alloc(MEMORY_ENTRY_MAX_BYTES + 10, 'a')
    const badBytes = Buffer.from('---\nno closing delimiter', 'utf8')
    let readFileCalled = false
    const sftp = {
      async readdir(dir) {
        if (dir === '/remote/global') {
          return [{ filename: goodName }, { filename: bigName }, { filename: badName }]
        }
        return []
      },
      async readPartial(p) {
        if (p.endsWith(goodName)) return Buffer.from(goodContent, 'utf8')
        if (p.endsWith(bigName)) return bigBytes
        if (p.endsWith(badName)) return badBytes
        throw new Error('ENOENT')
      },
      async readFile(p) {
        if (p.endsWith('manifest.json')) throw new Error('ENOENT')
        readFileCalled = true
        throw new Error('must prefer readPartial over readFile for entries')
      },
    }
    const res = await peerPull({ sftp, store, remoteDir: '/remote', includeMachine: false })
    assert.equal(readFileCalled, false)
    assert.equal(res.pulled, 1)
    assert.equal(store.adoptPeerFile('global', badName, Buffer.from(goodContent)).stored, null)
    assert.deepEqual(store.entryFiles('global').map(f => f.name), [goodName])
    const { entries } = store.list({ scope: 'global' })
    assert.equal(entries.length, 1)
    assert.equal(entries[0].id, '20260101-120000-abcdef')
    if (process.platform !== 'win32') {
      const mode = statSync(path.join(hub, 'global', goodName)).mode & 0o777
      assert.equal(mode, 0o600)
    }
  } finally {
    rmSync(hub, { recursive: true, force: true })
  }
})
