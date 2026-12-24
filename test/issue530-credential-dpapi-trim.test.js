// Issue #530: getSecret() must base64-decode dpapiUnprotectScript() output for
// legacy unprefixed Windows .bin files too, and run() must strip only the
// trailing newline instead of calling .trim() on passwords with leading or
// trailing whitespace.

import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { getSecret } from '../lib/credential.js'

function useHelper(t, platform, onSpawn) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform })
  mock.method(childProcess, 'spawn', (bin, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: options.stdio[0] === 'pipe' ? new PassThrough() : null,
      kill() {},
    })
    queueMicrotask(() => onSpawn({ child, bin, args, options }))
    return child
  })
  syncBuiltinESMExports()
  t.after(() => {
    mock.restoreAll()
    syncBuiltinESMExports()
    Object.defineProperty(process, 'platform', descriptor)
  })
}

test('Windows legacy unprefixed DPAPI .bin file decodes base64 output to plaintext', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-cred-530-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'legacy-box.bin'), 'AQAAANCMnd8BFdERjHoAwE_LEGACY_BLOB\r\n', 'utf8')

  useHelper(t, 'win32', ({ child, bin, args }) => {
    assert.equal(bin, 'powershell')
    assert.match(args.at(-1), /ToBase64String/)
    assert.match(args.at(-1), /AQAAANCMnd8BFdERjHoAwE_LEGACY_BLOB/)
    child.stdout.write(Buffer.from('  hunter2 密码  ', 'utf8').toString('base64') + '\r\n')
    child.emit('close', 0)
  })

  const secret = await getSecret('legacy-box', dir)
  assert.equal(secret, '  hunter2 密码  ')
})

test('macOS and Linux getSecret preserve leading and trailing spaces in passwords', async (t) => {
  for (const platform of ['darwin', 'linux']) {
    useHelper(t, platform, ({ child }) => {
      child.stdout.write('  padded secret\t \n')
      child.emit('close', 0)
    })
    const secret = await getSecret('padded-box')
    assert.equal(secret, '  padded secret\t ', `${platform} must preserve whitespace around password`)
  }
})
