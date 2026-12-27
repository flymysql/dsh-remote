// Issue #645: gtVersion() handles SemVer prereleases properly, and
// writeFileAtomic() cleans up temp files on write failure and refuses symlinks on fallback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gtVersion, writeFileAtomic } from '../lib/update.js'

test('#645: gtVersion treats stable releases as newer than prereleases of the same core version', () => {
  assert.equal(gtVersion('1.0.0', '1.0.0-rc.1'), true)
  assert.equal(gtVersion('1.0.0-rc.1', '1.0.0'), false)
  assert.equal(gtVersion('1.0.0-rc.2', '1.0.0-rc.1'), true)
  assert.equal(gtVersion('1.0.0-rc.10', '1.0.0-rc.2'), true)
  assert.equal(gtVersion('1.0.0-beta.1', '1.0.0-alpha.9'), true)
  assert.equal(gtVersion('2.1.2', '2.1.2'), false)
  assert.equal(gtVersion('2.1.3', '2.1.2'), true)
})

test('#645: writeFileAtomic leaves no .dsh-tmp-* file behind when write fails', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-645-'))
  try {
    const missingParent = path.join(dir, 'no-such-dir', 'file.js')
    assert.throws(() => writeFileAtomic(missingParent, Buffer.from('x')))
    assert.deepEqual(readdirSync(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
