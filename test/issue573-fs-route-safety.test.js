// Issue #573 (3)(4)(5a)(5b): /dsh-remote/fs and /dsh-remote/download must not
// delete a filesystem root, must not hang (or truncate silently) when the
// browser leaves mid-download, must label /ls with the machine it actually
// listed, and `revealLocal` must work when $DSH_HOME is a symlink/junction.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createFsRoutes } from '../lib/routes-fs.js'

/** Build the fs routes around a stub binding/pool and capture the JSON reply. */
function makeFsRoutes({ binding, pool, mirrorRoot = '/mirror-root' }) {
  const state = { reply: null, opened: [] }
  const routes = createFsRoutes({
    sendJson: (_res, status, json) => { state.reply = { status, json } },
    readBody: async (req) => JSON.stringify(req._body ?? {}),
    resolveRequestBinding: async () => (typeof binding === 'function' ? binding() : binding),
    decodeBuf: (buf) => buf.toString('utf8'),
    encodeText: (text) => Buffer.from(text, 'utf8'),
    audit: () => {},
    config: { maxFileBytes: 0, encoding: 'utf-8' },
    mirrorDirFor: () => mirrorRoot,
    ensureBoundMirror: () => mirrorRoot,
    openLocalPath: async (target, action) => { state.opened.push({ target, action }); return { ok: true, how: 'stub' } },
    mirrorRoot: () => mirrorRoot,
  })
  const route = (p) => routes.find((r) => r.path === p)
  const post = async (p, body) => {
    state.reply = null
    await route(p).handler({ method: 'POST', url: p, _body: body }, {})
    return state.reply
  }
  return { state, route, post }
}

const remoteBinding = (pool) => ({ bound: false, local: false, pool, ws: '/home/someone' })

test('op remove refuses every filesystem root, not just POSIX /', async () => {
  const touched = []
  const sftp = {
    lstat: async (p) => { touched.push(p); return { isDirectory: () => true } },
    unlink: async (p) => { touched.push('unlink:' + p) },
    readdir: async () => { throw new Error('must not walk a root') },
  }
  const h = makeFsRoutes({ binding: remoteBinding({ sftp: async () => sftp }) })
  for (const rootPath of ['/', 'C:\\', 'C:', 'D:/', '\\\\server\\share', '\\\\server\\share\\\\']) {
    const reply = await h.post('/dsh-remote/fs', { op: 'remove', path: rootPath })
    assert.equal(reply.status, 400, 'removing ' + rootPath + ' must be refused')
    assert.equal(reply.json.ok, false)
  }
  assert.deepEqual(touched, [], 'no root may even be stat-ed, let alone removed')
})

test('op remove still deletes a regular file below a root', async () => {
  const removed = []
  const sftp = {
    lstat: async () => ({ isDirectory: () => false }),
    unlink: async (p) => { removed.push(p) },
  }
  const h = makeFsRoutes({ binding: remoteBinding({ sftp: async () => sftp }) })
  const reply = await h.post('/dsh-remote/fs', { op: 'remove', path: '/home/someone/src/a.txt' })
  assert.equal(reply.status, 200)
  assert.deepEqual(removed, ['/home/someone/src/a.txt'])
})

/** A response that looks already gone: no further events will ever fire. */
function abandonedResponse() {
  const state = { destroyedWith: undefined, ended: false }
  return {
    state,
    statusCode: 200,
    destroyed: true,
    closed: true,
    writableEnded: false,
    setHeader() {},
    write() { return false },
    end() { state.ended = true },
    destroy(err) { state.destroyedWith = err; this.destroyed = true },
    // The client aborted BETWEEN chunks: drain/close/error already happened,
    // so subscribing again would never settle. These stay silent on purpose.
    once() { return this },
    removeListener() { return this },
  }
}

test('a download abandoned between chunks rejects immediately instead of hanging', async () => {
  const sftp = {
    stat: async () => ({ size: 2 * 1024 * 1024, isDirectory: () => false }),
    readPartial: async () => Buffer.alloc(1024 * 1024, 7),
  }
  const h = makeFsRoutes({ binding: remoteBinding({ sftp: async () => sftp }) })
  const res = abandonedResponse()
  const outcome = await Promise.race([
    h.route('/dsh-remote/download').handler(
      { method: 'GET', url: '/dsh-remote/download?path=' + encodeURIComponent('/home/someone/big.bin'), headers: {} },
      res,
    ).then(() => 'returned'),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 1500)),
  ])
  assert.equal(outcome, 'returned', 'the handler must not wait for an event that already fired')
  assert.ok(res.state.destroyedWith, 'the abandoned response is destroyed, releasing the SFTP read')
})

test('a download aborts when the remote file shrank mid-stream (verifySize)', async () => {
  let reads = 0
  const sftp = {
    stat: async () => ({ size: 8, isDirectory: () => false }),
    readPartial: async () => { reads += 1; return reads === 1 ? Buffer.alloc(4, 1) : Buffer.alloc(0) },
  }
  const h = makeFsRoutes({ binding: remoteBinding({ sftp: async () => sftp }) })
  const res = {
    statusCode: 200,
    destroyed: false,
    closed: false,
    writableEnded: false,
    chunks: [],
    ended: false,
    setHeader() {},
    write(buf) { this.chunks.push(buf); return true },
    end() { this.ended = true },
    destroy() { this.destroyed = true },
    once() { return this },
    removeListener() { return this },
  }
  await h.route('/dsh-remote/download').handler(
    { method: 'GET', url: '/dsh-remote/download?path=' + encodeURIComponent('/home/someone/shrink.bin'), headers: {} },
    res,
  )
  assert.equal(res.ended, false, 'a short download must not be ended as if it were complete')
  assert.equal(res.destroyed, true, 'the truncated response is destroyed so the browser sees a failure')
})

/** Link `target` at `link`. Returns false where the OS refuses links. */
function linkDir(target, link) {
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch { return false }
}

test('revealLocal resolves a symlinked/junctioned $DSH_HOME to the physical mirror tree', async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-573-reveal-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const physicalHome = path.join(base, 'physical-home')
  const home = path.join(base, 'home')
  const mirrorRoot = path.join(home, '.dsh', 'remote-workspaces')
  const projectDir = path.join(physicalHome, '.dsh', 'remote-workspaces', 'host-u-22', 'proj')
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(home, { recursive: true })
  if (!linkDir(path.join(physicalHome, '.dsh'), path.join(home, '.dsh'))) return t.skip('this OS refuses directory links')
  const target = path.join(projectDir, 'report.txt')
  writeFileSync(target, 'hello')
  const h = makeFsRoutes({ binding: remoteBinding({}), mirrorRoot })
  const reply = await h.post('/dsh-remote/fs', { op: 'revealLocal', path: target })
  assert.equal(reply.status, 200, 'the physical spelling of a mirror file is inside the mirror')
  assert.equal(reply.json.path, realpathSync(target), 'the revealed path is the physical file (macOS /var → /private/var)')
  assert.equal(h.state.opened.length, 1)
  // A path outside BOTH spellings is still refused.
  const outside = await h.post('/dsh-remote/fs', { op: 'revealLocal', path: path.join(base, 'secret.txt') })
  assert.equal(outside.status, 400)
  // ...and a link below the mirror is still refused (issue #492 fence).
  const escape = path.join(projectDir, 'escape.txt')
  writeFileSync(path.join(base, 'secret.txt'), 'secret')
  try { symlinkSync(path.join(base, 'secret.txt'), escape) } catch { return }
  const linked = await h.post('/dsh-remote/fs', { op: 'revealLocal', path: path.join(mirrorRoot, 'host-u-22', 'proj', 'escape.txt') })
  assert.equal(linked.status, 403)
})

test('/ls names the machine the listing actually came from after a concurrent switch', async () => {
  const pool = {
    config: { host: 'old.example', port: 22, username: 'old' },
    platform: 'posix',
    // A /current switch landing between the binding and the listing: the
    // active pool's target moves while this request is in flight.
    async detect() { pool.config = { host: 'new.example', port: 2222, username: 'new' } },
    async sftp() { return { readdir: async () => [{ filename: 'a.txt', attrs: { size: 3, mtime: 1 } }] } },
  }
  const h = makeFsRoutes({ binding: remoteBinding(pool) })
  await h.route('/dsh-remote/ls').handler({ method: 'GET', url: '/dsh-remote/ls', headers: {} }, {})
  assert.deepEqual(h.state.reply.json.machine, { host: 'new.example', port: 2222, username: 'new' },
    'the identity echo must match the host whose entries were listed')
  assert.deepEqual(h.state.reply.json.items.map((i) => i.name), ['a.txt'])
})
