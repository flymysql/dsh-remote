// Issue #608: relPathUnder() must handle Windows drive roots (e.g. D:\ or /D:/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { relPathUnder } from '../lib/paths.js'

test('#608: relPathUnder returns relative paths under Windows drive roots', () => {
  assert.equal(relPathUnder('D:\\', 'D:\\src\\app.js'), 'src/app.js')
  assert.equal(relPathUnder('D:/', 'D:/foo.txt'), 'foo.txt')
  assert.equal(relPathUnder('/D:/', '/D:/nested/dir/file.ts'), 'nested/dir/file.ts')
  assert.equal(relPathUnder('d:\\', 'D:\\'), '')
  assert.equal(relPathUnder('D:\\', 'C:\\other.txt'), null)
  assert.equal(relPathUnder('/', '/etc/hosts'), 'etc/hosts')
  assert.equal(relPathUnder('/ws', '/ws/a/b'), 'a/b')
  assert.equal(relPathUnder('/ws', '/ws2/a'), null)
})
