// Issue #713: Windows OpenSSH SFTP paths use a leading slash before the
// drive letter (`/D:/...`). They must be normalized like native drive paths so
// `..` segments cannot bypass `relPathUnder()`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRemotePath, relPathUnder, toSftpPath } from '../lib/paths.js'
import { checkRemoteSandbox } from '../lib/remote-sandbox.js'

test('#713: normalizeRemotePath treats /X:/... as a Windows drive path', () => {
  assert.equal(normalizeRemotePath('/D:/Work'), 'D:\\Work')
  assert.equal(normalizeRemotePath('/D:\\Work\\src'), 'D:\\Work\\src')
  assert.equal(normalizeRemotePath('/D:'), 'D:\\')
  assert.equal(normalizeRemotePath('/D:/Work/./a/../b'), 'D:\\Work\\b')
  assert.equal(normalizeRemotePath('/D:/Work/..\\..\\Windows\\win.ini'), 'D:\\Windows\\win.ini')
  assert.equal(normalizeRemotePath('/d:/Work/../../Windows/win.ini'), 'd:\\Windows\\win.ini')
  // POSIX paths are unchanged.
  assert.equal(normalizeRemotePath('/home/user/proj'), '/home/user/proj')
})

test('#713: relPathUnder rejects traversal via /X:/... paths', () => {
  assert.equal(relPathUnder('D:\\Work', '/D:/Work/..\\..\\Windows\\win.ini'), null)
  assert.equal(relPathUnder('D:\\Work', '/D:/Work/../../Windows/win.ini'), null)
  assert.equal(relPathUnder('D:\\Work', '/D:/Work2/win.ini'), null)
  assert.equal(relPathUnder('D:\\Work', '/D:/Work'), '')
  assert.equal(relPathUnder('D:\\Work', '/D:/Work/src/index.js'), 'src/index.js')
  assert.equal(relPathUnder('D:\\Work', '/D:/Work/../Work/./a.js'), 'a.js')
})

test('#713: toSftpPath collapses .. in leading-slash drive paths', () => {
  assert.equal(toSftpPath('/D:/Work/..\\..\\Windows\\win.ini'), '/D:/Windows/win.ini')
  assert.equal(toSftpPath('/D:/Work/src/index.js'), '/D:/Work/src/index.js')
})

test('#713: workspace-write sandbox rejects escape via leading-slash drive path', () => {
  const check = checkRemoteSandbox({
    mode: 'workspace-write',
    operation: 'write',
    path: '/D:/Work/..\\..\\Windows\\win.ini',
    workspaceRoot: 'D:\\Work',
  })
  assert.equal(check.allowed, false)
})
