// Issue #480: a reverse forward is opened with "ssh -N -R ..." and judged by
// stderr. ssh prints a benign notice the first time it accepts a host key under
// accept-new, and that line matched the failure regex, so a tunnel that was
// about to work was rejected and reported as a failure.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { OpenSshConnection, reverseForwardDecisiveStderr } from '../lib/openssh.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// The exact predicate the pool uses at the call site.
const FAILURE = /warning|error|failed|refused|denied|cannot|not permitted|unable/i

const ACCEPT_NOTICE = "Warning: Permanently added '[127.0.0.1]:60235' (ED25519) to the list of known hosts.\n"
const FORWARD_FAILURE = 'Error: remote port forwarding failed for listen port 45871\n'

function fakeConn(emitChunks) {
  const conn = new OpenSshConnection({ destination: () => 'host', _argConfig: () => ({}) }, {})
  conn.spawnSsh = () => {
    const child = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.killed = true }
    queueMicrotask(() => emitChunks(child))
    return child
  }
  return conn
}

test('the host-key acceptance notice alone never fails a reverse forward', () => {
  assert.equal(reverseForwardDecisiveStderr(ACCEPT_NOTICE).trim(), '')
  assert.equal(FAILURE.test(reverseForwardDecisiveStderr(ACCEPT_NOTICE)), false)
  // CRLF output (Windows OpenSSH) is filtered the same way.
  assert.equal(FAILURE.test(reverseForwardDecisiveStderr(ACCEPT_NOTICE.replace(/\n/g, '\r\n'))), false)
})

test('a real forwarding failure still fails, alone or after the notice', () => {
  assert.equal(FAILURE.test(reverseForwardDecisiveStderr(FORWARD_FAILURE)), true)
  assert.equal(FAILURE.test(reverseForwardDecisiveStderr(ACCEPT_NOTICE + FORWARD_FAILURE)), true)
  assert.equal(FAILURE.test(reverseForwardDecisiveStderr('Permission denied (publickey).')), true)
})

test('a host-key notice split across stderr chunks still succeeds', async () => {
  const conn = fakeConn((child) => {
    child.stderr.emit('data', Buffer.from('Warning: Perman'))
    child.stderr.emit('data', Buffer.from("ently added '[127.0.0.1]:60235' (ED25519) to the list of known hosts.\n"))
  })
  const handle = await conn.reverseForward({ listenPort: 9000, targetPort: 3000 })
  assert.ok(handle && typeof handle.close === 'function')
  handle.close()
})

test('a real failure split after a host-key notice still rejects', async () => {
  const conn = fakeConn((child) => {
    child.stderr.emit('data', Buffer.from('Warning: Perman'))
    child.stderr.emit('data', Buffer.from("ently added 'h' (ED25519) to the list of known hosts.\nError: remote port forwarding failed\n"))
  })
  await assert.rejects(
    conn.reverseForward({ listenPort: 9000, targetPort: 3000 }),
    /reverse forward .* failed.*remote port forwarding failed/s,
  )
})

test('the reverse-forward handler filters stderr before deciding', () => {
  const source = readFileSync(path.join(root, 'lib', 'openssh.js'), 'utf8')
  assert.match(source, /reverseForwardDecisiveStderr\(/)
})
