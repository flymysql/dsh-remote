// Issue #492: POST /dsh-remote/fs { op: 'revealLocal' } checked only a
// case-sensitive startsWith prefix and never checked for symlinks inside the
// mirror tree, allowing a symlinked child to reveal a target outside the mirror.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createFsRoutes } from '../lib/routes-fs.js'

function makeHarness(mirrorRootDir) {
  let openCalls = []
  let lastReply = null
  const routes = createFsRoutes({
    sendJson: (_res, status, json) => { lastReply = { status, json } },
    readBody: async (req) => JSON.stringify(req._body),
    resolveRequestBinding: async () => ({ bound: true, local: false, pool: {} }),
    decodeBuf: (b) => b.toString('utf8'),
    encodeText: (s) => Buffer.from(s, 'utf8'),
    audit: () => {},
    config: { maxFileBytes: 1024 * 1024, encoding: 'utf-8' },
    mirrorDirFor: () => mirrorRootDir,
    ensureBoundMirror: () => mirrorRootDir,
    openLocalPath: async (p, action) => {
      openCalls.push({ p, action })
      return { ok: true, how: 'stub' }
    },
    mirrorRoot: () => mirrorRootDir,
  })
  const fsRoute = routes.find((r) => r.path === '/dsh-remote/fs')
  return {
    openCalls,
    async reveal(targetPath) {
      lastReply = null
      await fsRoute.handler({ method: 'POST', url: '/dsh-remote/fs', _body: { op: 'revealLocal', path: targetPath } }, {})
      return lastReply
    },
  }
}

test('revealLocal refuses a symlink inside the mirror tree pointing outside', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-reveal-492-'))
  const mirrorRoot = path.join(base, 'remote-workspaces')
  const project = path.join(mirrorRoot, 'host-u-22', 'proj')
  const outside = path.join(base, 'secret.txt')
  mkdirSync(project, { recursive: true })
  writeFileSync(outside, 'secret')
  const link = path.join(project, 'escape.txt')
  try {
    try { symlinkSync(outside, link) } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return
      throw err
    }
    const h = makeHarness(mirrorRoot)
    const reply = await h.reveal(link)
    assert.equal(reply.status, 403)
    assert.equal(reply.json.ok, false)
    assert.equal(h.openCalls.length, 0, 'openLocalPath must never be called for a symlink target')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('revealLocal still accepts a real regular file inside the mirror and rejects outside or missing paths', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-reveal-492-ok-'))
  const mirrorRoot = path.join(base, 'remote-workspaces')
  const project = path.join(mirrorRoot, 'host-u-22', 'proj')
  mkdirSync(project, { recursive: true })
  const good = path.join(project, 'a.txt')
  writeFileSync(good, 'hi')
  try {
    const h = makeHarness(mirrorRoot)
    const ok = await h.reveal(good)
    assert.equal(ok.status, 200)
    assert.equal(h.openCalls.length, 1)

    const rootItself = await h.reveal(mirrorRoot)
    assert.equal(rootItself.status, 400)

    const missing = await h.reveal(path.join(project, 'absent.txt'))
    assert.equal(missing.status, 404)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
