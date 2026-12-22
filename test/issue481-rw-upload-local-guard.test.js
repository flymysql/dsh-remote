// Issue #481: rw_upload previously checked only the remote destination and
// passed localPath straight to statSync + sftp.fastPut, allowing a confined
// session to exfiltrate files outside the workspace mirror (or through a
// symlink) and bypassing maxFileBytes / regular-file checks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-remote-481-'))
  const root = path.join(home, 'remote-workspaces')
  mkdirSync(root, { recursive: true })
  const machines = [
    { id: 'm-1', name: 'linuxbox', host: '127.0.0.11', port: 1, username: 'lucas', password: 'pw' },
  ]
  writeFileSync(path.join(root, 'machines.json'), JSON.stringify({ list: machines, currentId: 'm-1' }))
  const cwd = path.join(root, '127.0.0.11-lucas-1', 'proj')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path.join(cwd, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.11', port: 1, username: 'lucas', remotePath: '/home/lucas/proj',
  }))
  return { home, cwd }
}

function makeCtx() {
  const tools = new Map()
  return {
    ctx: {
      effect: () => {},
      inject: () => {},
      get: () => undefined,
      tools: { register: (t) => tools.set(t.name, t) },
      systemPrompt: { section: () => {} },
    },
    tools,
  }
}

const execFor = (cwd) => ({ agent: { session: { header: { cwd } } } })

const CONFIG = (remoteSandbox, maxFileBytes = 100) => ({
  host: '', port: 22, username: '', password: '', privateKeyPath: '', passphrase: '',
  workspace: '', shell: '', commandTimeoutMs: 1500, connectTimeoutMs: 500,
  maxOutputChars: 10000, maxFileBytes, hostKeyMode: 'off',
  useAgent: false, keyboardInteractive: false, autoPush: false, auditLog: false,
  encoding: 'utf-8', updateMode: 'off', updateCheckIntervalMs: 0,
  remoteSandbox,
})

async function loadTools(home, remoteSandbox, maxFileBytes = 100) {
  process.env.DSH_HOME = home
  const { apply } = await import(`../lib/index.js?upload481=${Math.random()}`)
  const { ctx, tools } = makeCtx()
  await apply(ctx, CONFIG(remoteSandbox, maxFileBytes))
  return tools
}

const runUpload = (tool, args, cwd) =>
  tool.execute(args, execFor(cwd)).then(() => null, (e) => e)

test('workspace-write refuses uploading a local file outside the workspace mirror', async () => {
  const { home, cwd } = makeHome()
  const outside = path.join(home, 'secret.txt')
  writeFileSync(outside, 'TOP_SECRET')
  try {
    const tools = await loadTools(home, 'workspace-write')
    const err = await runUpload(tools.get('rw_upload'), {
      localPath: outside,
      path: '/home/lucas/proj/leak.txt',
    }, cwd)
    assert.ok(err, 'must refuse outside source')
    assert.equal(err.code, 'FS_SANDBOX_DENIED')
    assert.match(String(err.message), /rw_upload: \[sandbox: workspace-write\]/)
    assert.match(String(err.message), /workspace mirror/)
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
})

test('workspace-write refuses a symlink inside the mirror pointing outside', async () => {
  const { home, cwd } = makeHome()
  const outside = path.join(home, 'secret.txt')
  const link = path.join(cwd, 'leak.txt')
  writeFileSync(outside, 'TOP_SECRET')
  try {
    try { symlinkSync(outside, link) } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return
      throw err
    }
    const tools = await loadTools(home, 'workspace-write')
    const err = await runUpload(tools.get('rw_upload'), {
      localPath: link,
      path: '/home/lucas/proj/leak.txt',
    }, cwd)
    assert.ok(err, 'must refuse symlinked source')
    assert.match(String(err.message), /symbolic link|symlink/i)
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
})

test('danger-full-access still refuses symlinks, directories, and oversized files', async () => {
  const { home, cwd } = makeHome()
  const outside = path.join(home, 'artifact.bin')
  const link = path.join(home, 'link.bin')
  const subDir = path.join(home, 'subdir')
  writeFileSync(outside, Buffer.alloc(200, 65))
  mkdirSync(subDir, { recursive: true })
  try {
    const tools = await loadTools(home, 'danger-full-access', 100)
    const upload = tools.get('rw_upload')

    const over = await runUpload(upload, { localPath: outside, path: '/home/lucas/proj/a.bin' }, cwd)
    assert.ok(over)
    assert.match(String(over.message), /over 100 cap/)

    const dirErr = await runUpload(upload, { localPath: subDir, path: '/home/lucas/proj/d' }, cwd)
    assert.ok(dirErr)
    assert.match(String(dirErr.message), /not a regular file/)

    try { symlinkSync(outside, link) } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return
      throw err
    }
    const symErr = await runUpload(upload, { localPath: link, path: '/home/lucas/proj/l.bin' }, cwd)
    assert.ok(symErr)
    assert.match(String(symErr.message), /symbolic link/)
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
})

test('danger-full-access allows a regular file outside the mirror past local guards', async () => {
  const { home, cwd } = makeHome()
  const outside = path.join(home, 'build.tar.gz')
  writeFileSync(outside, 'ok')
  try {
    const tools = await loadTools(home, 'danger-full-access', 100)
    const err = await runUpload(tools.get('rw_upload'), {
      localPath: outside,
      path: '/home/lucas/proj/build.tar.gz',
    }, cwd)
    // Port 1 is unreachable, so passing local guards surfaces a connect error,
    // never a sandbox/local-path refusal.
    assert.ok(err)
    assert.notEqual(err.code, 'FS_SANDBOX_DENIED')
    assert.doesNotMatch(String(err.message), /workspace mirror|symbolic link|not a regular file|over .* cap/)
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
})
