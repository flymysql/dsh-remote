// Sandbox fence coverage: four rw_* tools that change remote state were never
// asked whether this session's mode allows them.
//
//   · rw_move fenced only its SOURCE — and read `args.source`, a parameter that
//     does not exist — so a workspace-write session could rename a file it may
//     legitimately create to any path on the host (mkdirRemoteDirs +
//     sftp.rename ran on an unchecked destination).
//   · rw_push uploaded and overwrote a whole mirror with no fence at all, so a
//     read-only session could rewrite the remote tree.
//   · rw_dsh_install ran remote shell commands (`npm install -g`, `curl | sh`)
//     with no fence at all.
//   · rw_memory_peer(push) wrote a remote directory with no fence at all.
//
// The peer hub lives outside the workspace BY DESIGN (default ~/.dsh/memory), so
// it cannot use the path fence — it uses the same mode-global rule as exec.
//
// Every refusal must happen BEFORE any SSH dial and carry the official denial
// shape (issue #168 established that shape for rw_download).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const REMOTE_ROOT = '/home/x/proj'
const INSIDE = REMOTE_ROOT + '/src/a.txt'

/** Build an isolated DSH_HOME with a machine registry and one mirror. */
function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-remote-fence-'))
  const root = path.join(home, 'remote-workspaces')
  mkdirSync(root, { recursive: true })
  const machines = [
    { id: 'm-1', name: 'linuxbox', host: '127.0.0.11', port: 1, username: 'lucas', password: 'pw' },
  ]
  writeFileSync(path.join(root, 'machines.json'), JSON.stringify({ list: machines, currentId: 'm-1' }))
  const cwd = path.join(root, '127.0.0.11-lucas-1', 'proj')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(
    path.join(cwd, '.dsh-remote-meta.json'),
    JSON.stringify({ host: '127.0.0.11', port: 1, username: 'lucas', remotePath: REMOTE_ROOT }),
  )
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

const CONFIG = (remoteSandbox) => ({
  host: '', port: 22, username: '', password: '', privateKeyPath: '', passphrase: '',
  workspace: '', shell: '', commandTimeoutMs: 1500, connectTimeoutMs: 1200,
  maxOutputChars: 10000, maxFileBytes: 100000, hostKeyMode: 'off',
  useAgent: false, keyboardInteractive: false, autoPush: false, auditLog: false,
  encoding: 'utf-8', updateMode: 'off', updateCheckIntervalMs: 0,
  remoteSandbox,
})

/** Run one tool body against a fresh isolated home and return its rejection. */
async function rejectionFor(remoteSandbox, toolName, args) {
  const { home, cwd } = makeHome()
  try {
    process.env.DSH_HOME = home
    // Cache-bust so each test observes a fresh module-level state.
    const { apply } = await import(`../lib/index.js?fence=${Math.random()}`)
    const { ctx, tools } = makeCtx()
    await apply(ctx, CONFIG(remoteSandbox))
    return await tools.get(toolName).execute(args, execFor(cwd)).then(() => null, (e) => e)
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
}

// ── read-only refuses every state-changing tool, before any dial ────────────

const READ_ONLY_CASES = [
  ['rw_push', {}],
  ['rw_dsh_install', {}],
  ['rw_memory_peer', { action: 'push', peerDir: '/tmp/peer-memory' }],
  ['rw_move', { path: INSIDE, dest: REMOTE_ROOT + '/src/b.txt' }],
]

for (const [toolName, args] of READ_ONLY_CASES) {
  test(`read-only session: ${toolName} is refused with the official denial shape`, async () => {
    const err = await rejectionFor('read-only', toolName, args)
    assert.ok(err, toolName + ' must refuse under read-only')
    const message = String(err.message)
    assert.ok(message.startsWith(toolName + ': [sandbox: read-only]'), message)
    assert.equal(err.code, 'FS_SANDBOX_DENIED')
  })
}

test('read-only session: rw_memory_peer(push) names the mutation, not a command', async () => {
  const err = await rejectionFor('read-only', 'rw_memory_peer', { action: 'push', peerDir: '/tmp/peer-memory' })
  assert.ok(err)
  assert.ok(String(err.message).includes('read-only sessions may not modify a remote host'), String(err.message))
})

// ── workspace-write fences BOTH ends of a move ─────────────────────────────

const OUTSIDE_REASON = 'workspace-write only permits changes inside ' + REMOTE_ROOT

test('workspace-write session: a move whose DESTINATION is outside is refused', async () => {
  const err = await rejectionFor('workspace-write', 'rw_move', { path: INSIDE, dest: '/etc/cron.d/pwn' })
  assert.ok(err, 'the destination must be fenced')
  assert.ok(String(err.message).includes(OUTSIDE_REASON), String(err.message))
  assert.equal(err.code, 'FS_SANDBOX_DENIED')
})

test('workspace-write session: a move whose SOURCE is outside is still refused', async () => {
  const err = await rejectionFor('workspace-write', 'rw_move', {
    path: '/etc/passwd',
    dest: REMOTE_ROOT + '/src/passwd',
  })
  assert.ok(err, 'the source must stay fenced')
  assert.ok(String(err.message).includes(OUTSIDE_REASON), String(err.message))
})

test('workspace-write session: a move with both ends inside clears the fence', async () => {
  const err = await rejectionFor('workspace-write', 'rw_move', {
    path: INSIDE,
    dest: REMOTE_ROOT + '/src/b.txt',
  })
  // It fails later on the (deliberately unreachable) host — but never on the fence.
  assert.ok(err)
  assert.ok(!String(err.message).includes('[sandbox:'), String(err.message))
})

test('workspace-write session: rw_push clears the fence (its root IS the workspace)', async () => {
  const err = await rejectionFor('workspace-write', 'rw_push', { dryRun: true })
  assert.ok(err, 'the mirror is missing, so it still fails — just not on the fence')
  assert.ok(!String(err.message).includes('[sandbox:'), String(err.message))
})
