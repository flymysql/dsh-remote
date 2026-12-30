import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { inspectRemoteSvn } from '../lib/remote-svn.js'
import { createGitRoutes } from '../lib/remote-git.js'
import { mountClient } from './harness/render.js'

const binding = { bound: true, host: 'box', username: 'user', port: 22, ws: '/workspace', pool: {} }

test('SVN refuses unbound, local, native Windows, write actions and paths outside the working copy before exec', async () => {
  for (const extra of [{ bound: false }, { local: true }, { pool: { local: true } }, { ws: 'relative' }]) {
    await assert.rejects(inspectRemoteSvn({ ...binding, ...extra }), { httpStatus: 403 })
  }
  assert.equal((await inspectRemoteSvn({ ...binding, pool: { async detect() { this.platform = 'windows' } } })).reason, 'unsupported-shell')
  await assert.rejects(inspectRemoteSvn(binding, { action: 'update' }), { httpStatus: 400 })
  for (const name of [undefined, '', '/etc', '..', 'a/../b', '.svn/wc.db', 'x/.svn/a', 'C:\\test', 'a//b', 'x\ny', 'file:///etc']) {
    await assert.rejects(inspectRemoteSvn(binding, { action: 'diff', path: name }), { httpStatus: 400 })
  }
})

test('SVN route is session-bound, GET only and reports distinct availability failures without leaking stderr', async () => {
  const routes = createGitRoutes({ sendJson: (res, code, data) => Object.assign(res, { code, data }),
    resolveRequestBinding: async req => ({ ...binding, pool: { exec: async () => req.output } }) })
  const route = routes.find(r => r.path === '/dsh-remote/svn')
  const call = async (output, method = 'GET', query = '?sessionId=a') => {
    const res = {}
    await route.handler({ method, url: route.path + query, output }, res)
    return res
  }
  assert.equal((await call({}, 'POST')).code, 405)
  assert.equal((await call({}, 'GET', '')).code, 400)
  assert.equal((await call({}, 'GET', '?sessionId=a&action=commit')).code, 400)
  for (const [code, reason] of [[126, 'no-svn'], [127, 'no-python'], [1, 'svn-error'], [0, 'svn-error'], [null, 'timeout']]) {
    const res = await call({ code, stdout: 'invalid', signal: code === null ? 'TIMEOUT' : '', stderr: 'secret' })
    assert.deepEqual(res, { code: 200, data: { ok: true, available: false, reason } })
  }
  const cancelled = AbortSignal.abort()
  await assert.rejects(inspectRemoteSvn(binding, { signal: cancelled }), { name: 'AbortError' })
})

test('SVN keeps streamed UTF-8 and invalidates old diffs after a binding switch', async () => {
  const pool = { async exec(cmd, opts) {
    const bytes = Buffer.from(JSON.stringify({ available: true, wc: 'a'.repeat(64), files: [{ path: '中文' }] }))
    for (const byte of bytes) opts.onData('stdout', Buffer.from([byte]))
    return { code: 0, stdout: 'clipped' }
  } }
  const status = await inspectRemoteSvn({ ...binding, pool })
  assert.equal(status.files[0].path, '中文')
  const args = { action: 'diff', target: status.target, path: '中文' }
  for (const extra of [{ host: 'b' }, { username: 'b' }, { ws: '/other' }, { port: 23 }]) {
    assert.equal((await inspectRemoteSvn({ ...binding, ...extra }, args)).reason, 'changed')
  }
})

const props = sessionId => ({ sessionId, useTabInfo: () => ({ tab: { visible: true, actions: {} } }) })
test('remote changes autodetect SVN, omit staging and history, and discard the old patch when a session changes', async t => {
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const { pathname, searchParams: q } = new URL(url, 'http://localhost')
    const action = q.get('action')
    const session = q.get('sessionId')
    const data = pathname.endsWith('/git') ? { available: false, reason: 'not-repository' }
      : session === 'b' ? { available: false, reason: 'no-svn' }
        : action === 'diff' ? { available: true, target: q.get('target'), patch: '+SVN_ONLY' }
          : { available: true, target: 'wc', revision: 7, files: [{ path: 'main.c', worktreeStatus: 'M' }] }
    return { ok: true, status: 200, json: async () => ({ ok: true, ...data }) }
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes')
  let tree = await ui.settleComponent(body, props('a'))
  assert.match(ui.textOf(tree), /SVN_ONLY/)
  assert.doesNotMatch(ui.textOf(tree), /暂存|提交历史/)
  tree = await ui.settleComponent(body, props('b'))
  assert.doesNotMatch(ui.textOf(tree), /SVN_ONLY/)
  ui.buttons(tree).find(b => b.el.props['data-rw-switch-vcs']).el.props.onClick()
  tree = await ui.settleComponent(body, props('b'))
  assert.match(ui.textOf(tree), /未安装 svn/)
})

test('SVN helper ignores non-fatal stderr warnings and diffs missing tracked files', { skip: process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-svn-shim-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'bin')
  const ws = path.join(dir, 'ws')
  fs.mkdirSync(bin)
  fs.mkdirSync(ws)
  const shim = path.join(bin, 'svn')
  fs.writeFileSync(shim, `#!/bin/sh
echo "svn: warning: cannot set LC_CTYPE locale" >&2
for arg in "$@"; do
  case "$arg" in
    info)
      printf '<?xml version="1.0" encoding="UTF-8"?><info><entry revision="9"><repository><uuid>u1</uuid></repository><relative-url>^/trunk</relative-url></entry></info>'
      exit 0 ;;
    status)
      printf '<?xml version="1.0" encoding="UTF-8"?><status><target path="."><entry path="gone.txt"><wc-status item="missing" props="none"/></entry></target></status>'
      exit 0 ;;
    diff)
      printf '%s\n' '--- gone.txt (revision 9)' '+++ gone.txt (working copy)' '@@ -1 +0,0 @@' '-old line'
      exit 0 ;;
  esac
done
echo "svn: E155007: not a working copy" >&2
exit 1
`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, LC_ALL: 'nonexistent.UTF-8' }
  const remote = { ...binding, ws, pool: { exec: command => ({ code: 0, stdout: execFileSync('/bin/sh', ['-c', command], { env, encoding: 'utf8' }) }) } }
  const status = await inspectRemoteSvn(remote)
  assert.equal(status.available, true)
  assert.equal(status.files.length, 1)
  assert.equal(status.files[0].path, 'gone.txt')
  assert.equal(status.files[0].item, 'missing')
  const diff = await inspectRemoteSvn(remote, { action: 'diff', path: 'gone.txt', target: status.target })
  assert.equal(diff.available, true)
  assert.match(diff.patch, /-old line/)
})

const hasSvn = process.platform !== 'win32' && ['svnadmin', 'svn', 'python3'].every(bin => spawnSync(bin, ['--version']).status === 0)
test('real SVN BASE, special paths, symlinks and subdirectory boundaries', { skip: !hasSvn }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-svn-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const repo = path.join(home, 'repo'), wc = path.join(home, "wc's"), ws = path.join(wc, 'sub')
  const options = { env: { ...process.env, HOME: home, LC_ALL: 'C.UTF-8' }, encoding: 'utf8' }
  execFileSync('svnadmin', ['create', repo], options)
  const svn = (...args) => execFileSync('svn', ['--non-interactive', ...args], options)
  svn('checkout', pathToFileURL(repo).href, wc)
  fs.mkdirSync(ws)
  fs.writeFileSync(path.join(wc, 'private'), 'OUTSIDE')
  const name = "中文 ' @123", file = path.join(ws, name)
  fs.writeFileSync(file, 'base\n')
  for (const f of ['deleted', 'conflict', 'a@']) fs.writeFileSync(path.join(ws, f), 'base\n')
  svn('add', ws, path.join(wc, 'private'))
  svn('commit', '-m', 'base', wc)
  const other = path.join(home, 'other')
  svn('checkout', pathToFileURL(repo).href, other)
  fs.writeFileSync(path.join(other, 'sub/conflict'), 'incoming\n')
  svn('commit', '-m', 'incoming', other)
  fs.writeFileSync(path.join(ws, 'conflict'), 'local\n')
  svn('update', '--accept', 'postpone', wc)
  svn('delete', path.join(ws, 'deleted'))
  fs.writeFileSync(path.join(ws, 'added'), 'new\n')
  svn('add', path.join(ws, 'added'))
  fs.writeFileSync(path.join(ws, 'a@'), 'literal\n')
  fs.writeFileSync(file, 'updated\n')
  fs.symlinkSync('../private', path.join(ws, 'link'))
  fs.writeFileSync(path.join(ws, '--option'), 'untracked')
  fs.writeFileSync(path.join(ws, 'large'), Buffer.alloc(100 * 1024))
  fs.writeFileSync(path.join(ws, 'binary'), Buffer.from([0, 1]))
  const before = svn('status', wc)
  const remote = { ...binding, ws, pool: { exec: command => ({ code: 0, stdout: execFileSync('/bin/sh', ['-c', command], options) }) } }
  const result = await inspectRemoteSvn(remote)
  assert.equal(result.available, true)
  assert.ok(result.files.find(f => f.path === 'conflict')?.conflict)
  assert.ok(result.files.find(f => f.path === 'deleted')?.deleted)
  assert.ok(!result.files.some(f => f.path.includes('private')))
  const diff = path => inspectRemoteSvn(remote, { action: 'diff', path, target: result.target })
  assert.match((await diff(name)).patch, /-base\n\+updated/)
  assert.match((await diff('added')).patch, /\+new/)
  assert.match((await diff('deleted')).patch, /-base/)
  assert.match((await diff('a@')).patch, /\+literal/)
  assert.match((await diff('--option')).patch, /\+untracked/)
  for (const [name, reason] of [['link', 'symlink'], ['large', 'too-large'], ['binary', 'binary'], ['private', 'changed']]) {
    assert.equal((await diff(name)).reason, reason)
  }
  assert.equal(svn('status', wc), before)
})
