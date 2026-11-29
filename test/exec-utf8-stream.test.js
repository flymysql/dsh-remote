// Both SSH execution backends must preserve UTF-8 when a character straddles
// two stream chunks. `stdout += buffer` decodes each chunk independently and
// turns CJK/emoji into U+FFFD, corrupting command output even when the bytes
// themselves are intact.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SshPool } from '../lib/pool.js'
import { SystemOpenSshPool } from '../lib/openssh.js'

const EXPECTED = '中文-🐳\n'
const BYTES = Buffer.from(EXPECTED, 'utf8')

function fakeStream() {
  const stream = new EventEmitter()
  stream.stderr = new EventEmitter()
  stream.signal = () => {}
  stream.close = () => {}
  return stream
}

test('native pool.exec preserves UTF-8 split one byte at a time', async (t) => {
  const pool = new SshPool({ host: 'fake', username: 'u', port: 22, commandTimeoutMs: 1000, maxOutputChars: 100000, connectTimeoutMs: 1000 })
  pool.platform = 'posix'
  t.after(() => pool.close())
  pool.connect = async () => ({
    exec(_command, _opts, cb) {
      const stream = fakeStream()
      cb(null, stream)
      for (const byte of BYTES) stream.emit('data', Buffer.from([byte]))
      stream.emit('close', 0)
    },
  })
  const result = await pool.exec('echo unicode')
  assert.equal(result.stdout, EXPECTED)
})

test('system OpenSSH exec preserves UTF-8 split one byte at a time', {
  skip: process.platform === 'win32' ? 'the byte-writer fixture needs a POSIX /bin/sh' : false,
}, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-exec-utf8-'))
  const writer = path.join(dir, 'writer.cjs')
  const bin = path.join(dir, 'fake-ssh')
  const expectedLiteral = JSON.stringify(EXPECTED)
  writeFileSync(writer, `const bytes = Buffer.from(${expectedLiteral}, 'utf8')\nlet i = 0\nconst timer = setInterval(() => {\n  process.stdout.write(Buffer.from([bytes[i++]]))\n  if (i === bytes.length) { clearInterval(timer); process.exit(0) }\n}, 0)\n`)
  writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${writer}'\n`)
  chmodSync(bin, 0o755)
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } })

  const pool = new SystemOpenSshPool({
    host: 'example.internal', port: 22, username: 'root', password: '',
    privateKeyPath: '', passphrase: '', workspace: '', useAgent: false,
    keyboardInteractive: false, hostKeyMode: 'accept-new', connectTimeoutMs: 1000,
    commandTimeoutMs: 5000, maxOutputChars: 100000, backend: 'openssh', sshBinary: bin,
  })
  pool.platform = 'posix'
  t.after(() => pool.close())
  const result = await pool.exec('echo unicode')
  assert.equal(result.stdout, EXPECTED)
})
