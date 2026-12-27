// Issue #620: mirrorDownloadTarget and mirrorConstrainLocalTarget must block
// .dsh-remote-sync-state.json (and case/tmp variants).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mirrorDownloadTarget, mirrorConstrainLocalTarget } from '../lib/mirror-paths.js'

test('#620: blocks .dsh-remote-sync-state.json and variants case-insensitively', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-620-'))
  try {
    for (const name of [
      '.dsh-remote-sync-state.json',
      '.DSH-REMOTE-SYNC-STATE.JSON',
      '.dsh-remote-sync-state.json.tmp-123',
    ]) {
      assert.throws(() => mirrorDownloadTarget(dir, '/ws', `/ws/${name}`), /regular file|mirror/i)
      assert.throws(() => mirrorConstrainLocalTarget(dir, name), /regular file|mirror/i)
    }
    assert.ok(mirrorDownloadTarget(dir, '/ws', '/ws/normal.json').endsWith('normal.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
