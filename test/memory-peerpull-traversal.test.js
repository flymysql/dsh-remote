import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMemoryStore, newEntryId } from '../lib/memory-store.js'
import { peerPull } from '../lib/memory-sync.js'

test('peerPull skips malicious remote directory segments and never writes outside hubDir', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-mem-pull-'))
  const hubDir = path.join(base, 'hub')
  const escapedDir = path.join(base, 'escaped')
  const validFile = newEntryId() + '.md'
  try {
    const store = createMemoryStore({ hubDir })
    const entryBytes = Buffer.from('---\nid: ' + validFile.slice(0, -3) + '\nscope: project\nproject: valid-proj\n---\nhello\n', 'utf8')
    const sftp = {
      async readdir(dir) {
        if (dir === '/remote/projects') {
          return [
            { filename: '..', attrs: { isDirectory: () => true } },
            { filename: '../../escaped', attrs: { isDirectory: () => true } },
            { filename: 'valid-proj', attrs: { isDirectory: () => true } },
          ]
        }
        if (dir === '/remote/projects/valid-proj') {
          return [{ filename: validFile, attrs: { isDirectory: () => false } }]
        }
        return [{ filename: validFile, attrs: { isDirectory: () => false } }]
      },
      async readFile(filePath) {
        if (filePath.endsWith('manifest.json')) {
          return Buffer.from(JSON.stringify({
            version: 1,
            files: { [validFile]: { h: 'abc', size: entryBytes.length } },
          }), 'utf8')
        }
        return entryBytes
      },
    }
    const res = await peerPull({ store, sftp, remoteDir: '/remote', includeMachine: false })
    assert.equal(existsSync(escapedDir), false, 'escaped directory must never be created')
    assert.ok(existsSync(path.join(hubDir, 'projects', 'valid-proj', validFile)))
    assert.ok(!res.scopes.some((s) => s.scope.includes('..')))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('adoptPeerFile rejects relDir that escapes hubDir', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-mem-adopt-'))
  const validFile = newEntryId() + '.md'
  try {
    const store = createMemoryStore({ hubDir: path.join(base, 'hub') })
    assert.throws(
      () => store.adoptPeerFile('projects/../../escaped', validFile, Buffer.from('hi')),
      /unsafe peer memory scope directory/,
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
