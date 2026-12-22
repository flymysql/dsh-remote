// Issue #479: Windows paths were folded only on the drive letter, so a tool
// argument whose case differed from the workspace root (D:\Work vs D:\work)
// was reported as out of bounds even though it names the same directory. A
// Windows filesystem is case-insensitive for the whole path, UNC share names
// included; POSIX stays case-sensitive.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isInsideRemote } from '../lib/remote-sandbox.js'

test('a drive path is compared case-insensitively beyond the drive letter', () => {
  assert.equal(isInsideRemote('D:\\Work\\a.txt', 'D:\\work'), true)
  assert.equal(isInsideRemote('d:\\work\\a.txt', 'D:\\WORK'), true)
  assert.equal(isInsideRemote('/D:/Work/a.txt', 'D:\\work'), true)
  assert.equal(isInsideRemote('D:\\work\\a.txt', 'D:\\work'), true)
})

test('UNC share names are folded too', () => {
  assert.equal(isInsideRemote('\\\\SERVER\\Share\\ws\\a.txt', '\\\\server\\share\\ws'), true)
  assert.equal(isInsideRemote('\\\\server\\share\\ws', '\\\\SERVER\\SHARE\\WS'), true)
})

test('POSIX stays case-sensitive', () => {
  assert.equal(isInsideRemote('/data/Proj/a.txt', '/data/proj'), false)
  assert.equal(isInsideRemote('/data/proj/a.txt', '/data/proj'), true)
})

test('folding does not open prefix or traversal holes', () => {
  assert.equal(isInsideRemote('/data/proj2/a', '/data/proj'), false)
  assert.equal(isInsideRemote('D:\\work\\..\\Windows\\a', 'D:\\work'), false)
  assert.equal(isInsideRemote('/data/proj/../evil', '/data/proj'), false)
})
