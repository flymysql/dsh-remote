// Regression for #366: an SFTP request for a path OUTSIDE the disposable
// workspace must be answered with a real SFTP status (like sshd would), never
// a throw inside an ssh2 event handler.
//
// Before the fix, DiskFs's `resolve()` threw 'outside disposable workspace'
// inside the fake server's OPENDIR/STAT/... handlers. ssh2 swallows that
// exception and kills the channel without a reply, which WEDGES the whole
// server-side connection: every subsequent SFTP request on it then hangs until
// the client's per-op timeout. The remote-HOME skill scan (#349) readdir'ed
// $HOME/.dsh/skills, so the first catalog discovery wedged the connection and
// the agent's very first rw_read_file stalled at step 1 for commandTimeoutMs
// per operation — the agent-acceptance matrix failed identically on all six
// legs while unit suites (in-memory fs, no boundary) kept passing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SshPool } from '../lib/pool.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'

test('disk fixture SFTP: an outside-workspace path is a clean status reply and never wedges the connection (#366)', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-366-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'main.c'), 'int main(){return 0;}\n')
  const server = await startDiskWorkspace(root)
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only', hostKeyMode: 'off', connectTimeoutMs: 5000, commandTimeoutMs: 20000 })
  t.after(async () => { pool.close(); await server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  await pool.connect()

  const inside = path.join(root, 'src', 'main.c')
  // Sanity: the in-workspace file is readable before anything unusual happens.
  const sftp0 = await pool.sftp()
  assert.match((await sftp0.readFile(inside)).toString(), /return 0/)

  // The #349 remote-HOME skill scan pattern: readdir + stat on $HOME roots
  // that are OUTSIDE the disposable workspace. Each must be a fast, clean
  // failure (a real sshd answers NO_SUCH_FILE / PERMISSION_DENIED) — the
  // pre-fix server wedged the connection on the very first of these.
  for (const [op, target] of [
    ['readdir', '/home/runner/.dsh/skills'],
    ['stat', '/home/runner/.dsh/skills'],
    ['lstat', '/root'],
    ['readFile', '/etc/passwd'],
  ]) {
    const started = Date.now()
    await assert.rejects(
      sftp0[op](target),
      (err) => /no such file|not found|does not exist|failure|permission/i.test(String(err && err.message)),
      `${op}(${target}) must fail with a real SFTP status`,
    )
    assert.ok(Date.now() - started < 5000, `${op}(${target}) must be answered, not wedged`)
  }

  // The decisive assertion: the SAME connection and surface keep working
  // afterwards. Before the fix this is exactly where everything hung until
  // the 20 s per-op timeout — the agent-acceptance "stuck at step 1".
  const after = Date.now()
  assert.match((await sftp0.readFile(inside)).toString(), /return 0/)
  assert.ok(Date.now() - after < 5000, 'in-workspace reads after an outside-path request must stay fast')

  // And a fresh surface from the pool (what the next tool call gets) works too.
  const sftp1 = await pool.sftp()
  const entries = await sftp1.readdir(path.join(root, 'src'))
  assert.deepEqual(entries.map((e) => e.filename), ['main.c'])
})
