// Issue #476: writeSshConfig() overwrote the user's ~/.ssh/config in place. A
// crash, a full disk or an I/O error halfway through that write truncates the
// file and takes every Host block with it. Every other persistence path in this
// repo already stages a temp file and renames it into place.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { writeSshConfig } from '../lib/sshconfig.js'

test('writeSshConfig replaces the file through a rename, not an in-place overwrite', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const file = path.join(dir, 'config')
    writeFileSync(file, 'Host keep\n  HostName example.com\n')
    writeSshConfig('Host next\n', file)
    assert.equal(readFileSync(file, 'utf8'), 'Host next\n')
    assert.deepEqual(readdirSync(dir), ['config'], 'no temp file may be left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed rename leaves the original config untouched and cleans the temp file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const file = path.join(dir, 'config')
    const original = 'Host keep\n  HostName example.com\n'
    writeFileSync(file, original)
    let tmpPath = ''
    assert.throws(
      () => writeSshConfig('Host lost\n', file, {
        write: (p, data) => { tmpPath = p; writeFileSync(p, data, 'utf8') },
        rename: () => { throw new Error('disk full') },
      }),
      /disk full/,
    )
    assert.notEqual(tmpPath, file, 'content must be staged outside the target')
    assert.equal(readFileSync(file, 'utf8'), original, 'the old config must survive a failed write')
    assert.deepEqual(readdirSync(dir), ['config'], 'the temp file must be cleaned up')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
