import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRemotePath, relPathUnder } from '../lib/paths.js'
import { isInsideRemote, checkRemoteSandbox } from '../lib/remote-sandbox.js'

test('normalizeRemotePath collapses .. in mixed-separator UNC paths', () => {
  assert.equal(
    normalizeRemotePath('\\\\server\\share/work/../../other/file.txt'),
    '\\\\server\\share\\other\\file.txt',
  )
  assert.equal(
    normalizeRemotePath('\\\\server/share/sub/../file.txt'),
    '\\\\server\\share\\file.txt',
  )
})

test('mixed-separator UNC traversal cannot bypass workspace-write sandbox or relPathUnder', () => {
  const root = '\\\\server\\share\\work'
  const escape = '\\\\server\\share\\work/../../other/secret.txt'
  assert.equal(isInsideRemote(escape, root), false)
  assert.equal(relPathUnder(root, escape), null)
  const check = checkRemoteSandbox({
    mode: 'workspace-write',
    operation: 'write',
    path: escape,
    workspaceRoot: root,
  })
  assert.equal(check.allowed, false)

  // A legitimate nested path with mixed separators inside the workspace still passes.
  const inside = '\\\\server\\share\\work/src/index.js'
  assert.equal(isInsideRemote(inside, root), true)
  assert.equal(relPathUnder(root, inside), 'src/index.js')
})
