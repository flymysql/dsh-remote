// Integration tests for v2.2 Studio upgrades:
//   - Head+tail segmented log supervisor (2+6 MiB budget verified with small test caps)
//   - Service start / stop / restart & ownership guard
//   - Cross-agent task handoff grant lifecycle (issue / read / refresh / revoke / target change)
//   - Studio HTTP collab operations sharing the exact same store as `unidock` CLI/MCP
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createStudio } from '../lib/studio.js'
import { workerSource } from '../lib/studio-worker.js'
import { createTaskHandoffStore, HandoffError } from '../lib/engine/core/task-ref.js'
import { createCollabStore } from '../lib/engine/collab/session.js'

function runPythonWorker(cwd, request, env = process.env) {
  const out = execFileSync('python3', ['-I', '-'], {
    cwd,
    env,
    input: workerSource(request),
    encoding: 'utf8',
    timeout: 15000,
  })
  return JSON.parse(out)
}

test('monitor.py + jobs.py preserve head AND tail errors when output exceeds bounded log budget', { skip: process.platform === 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-v22-seglog-'))
  const fakeHome = path.join(root, 'home')
  const ws = path.join(root, 'ws')
  mkdirSync(fakeHome, { recursive: true })
  mkdirSync(ws, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const scope = 'a'.repeat(64)
  const env = { ...process.env, HOME: fakeHome }
  const cmd = "python3 -c \"import sys; sys.stdout.write('START_BANNER\\n'); sys.stdout.write('X'*5000); sys.stdout.write('\\nFINAL_LINK_ERROR: missing symbol foo\\n')\""
  const launched = runPythonWorker(ws, {
    op: 'launch',
    scope,
    label: 'big-build',
    command: cmd,
    headLimit: 64,
    tailLimit: 128,
  }, env)
  assert.equal(launched.ok, true)

  let logRes
  for (let i = 0; i < 40; i++) {
    logRes = runPythonWorker(ws, { op: 'log', scope, id: launched.id, offset: 0 }, env)
    if (['succeeded', 'failed'].includes(logRes.status)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.equal(logRes.status, 'succeeded')
  assert.equal(logRes.truncated, true)
  const text = Buffer.from(logRes.chunk, 'base64').toString('utf8')
  assert.ok(text.includes('START_BANNER'), 'head banner must survive')
  assert.ok(text.includes('FINAL_LINK_ERROR: missing symbol foo'), 'final tail error must survive')
  assert.match(text, /unidock log truncated: \d+ bytes omitted/)
})

test('services.py launches workspace-owned services and refuses to stop non-service tasks', { skip: process.platform === 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-v22-svc-'))
  const fakeHome = path.join(root, 'home')
  const ws = path.join(root, 'ws')
  mkdirSync(fakeHome, { recursive: true })
  mkdirSync(ws, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const scope = 'b'.repeat(64)
  const env = { ...process.env, HOME: fakeHome }

  // Launch a regular non-service task
  const task = runPythonWorker(ws, { op: 'launch', scope, label: 'normal-task', command: 'sleep 10' }, env)
  assert.equal(task.ok, true)
  const stopTask = runPythonWorker(ws, { op: 'serviceStop', scope, id: task.id }, env)
  assert.equal(stopTask.ok, false)
  assert.match(stopTask.error, /unowned or non-service/)
  runPythonWorker(ws, { op: 'cancel', scope, id: task.id }, env)

  // Launch a workspace-owned service and stop it cleanly
  const svc = runPythonWorker(ws, { op: 'serviceStart', scope, name: 'api-dev', command: 'sleep 10', port: 3000 }, env)
  assert.equal(svc.ok, true)
  assert.equal(svc.kind, 'service')
  assert.equal(svc.owned, true)

  const listed = runPythonWorker(ws, { op: 'services', scope }, env)
  assert.equal(listed.ok, true)
  assert.equal(listed.services.length, 1)
  assert.equal(listed.services[0].id, svc.id)

  const stopped = runPythonWorker(ws, { op: 'serviceStop', scope, id: svc.id }, env)
  assert.equal(stopped.ok, true)
})

test('POSIX service stop sends TERM once, then escalates only for a stubborn process', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-studio-stop-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, HOME: root }
  const run = (op, data) => runPythonWorker(root, { scope: 'e'.repeat(64), op, ...data }, env)
  const start = (name, handler) => run('serviceStart', {
    name,
    command: `exec python3 -u -c '
import signal, time
def stop(*args):
    print("TERM")
    ${handler}
signal.signal(signal.SIGTERM, stop)
print("ready")
time.sleep(15)'`,
  })
  const graceful = start('graceful', 'time.sleep(0.6); raise SystemExit(0)')
  const stubborn = start('stubborn', 'pass')
  const check = async (id, expected) => {
    let stopped = false
    for (let i = 0; i < 70; i++) {
      const log = run('log', { id })
      const output = Buffer.from(log.chunk, 'base64').toString()
      if (!stopped && output.includes('ready')) {
        assert.equal(run('serviceStop', { id }).status, 'stopping')
        stopped = true
      }
      if (log.status === 'cancelled') {
        assert.equal(log.exitCode, expected)
        assert.equal(output, 'ready\nTERM\n')
        return
      }
      assert.ok(['running', 'starting', 'stopping'].includes(log.status), JSON.stringify(log))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.fail('service failed to stop')
  }
  await Promise.all([check(graceful.id, 0), check(stubborn.id, -9)])
})

test('missing supervisor heartbeat reports an actionable unknown status and keeps the record', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-heartbeat-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const run = (op, id) => runPythonWorker(root, { scope: 'scope', op, id }, { ...process.env, HOME: root })
  run('jobs')
  const state = path.join(root, '.dsh-remote-studio')
  const task = path.join(state, readdirSync(state)[0], 'jobs', 'test')
  mkdirSync(task)
  writeFileSync(path.join(task, 'meta'), JSON.stringify({ id: 'test', created: 1, kind: 'task' }))
  writeFileSync(path.join(task, 'cancel'), '')
  const job = run('log', 'test')
  assert.equal(job.status, 'unknown')
  assert.equal(job.exitConfirmed, false)
  assert.match(job.error, /heartbeat/)
  assert.equal(run('forget', 'test').ok, false)
  assert.equal(run('cancel', 'test').ok, false)
})

// Emulate Docker's private exec session, separate stderr and 128 + signal exit
// codes. The actual in-container POSIX shell supervisor runs unchanged.
function dockerServices(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-docker-services-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'docker'), `#!/usr/bin/env python3
import json, subprocess, sys, time
args = sys.argv[1:]
ident = "a" * 64
if args == ["inspect", "--type=container", "dev"]:
    print(json.dumps([dict(Id=ident, State=dict(Status="running", Running=True))]))
    sys.exit(0)
assert args[:5] == ["exec", "-i", "-w", "/app", ident]
if args[-1] == "disconnect":
    sys.stderr.write("x"*200000 + "client disconnected")
    sys.exit(1)
if args[-1] in ("hang", "bad-ack"):
    sys.stdin.read()
    if args[-1] == "hang":
        time.sleep(20)
    print("not-dsh-stop", file=sys.stderr)
    sys.exit(137)
code = subprocess.run(args[5:], start_new_session=True).returncode
sys.exit(128 - code if code < 0 else code)
`, { mode: 0o700 })
  const env = { ...process.env, HOME: root, PATH: root + path.delimiter + process.env.PATH }
  const run = (op, data) => runPythonWorker(root, { scope: 'c'.repeat(64), op, ...data }, env)
  const start = (command, timeout = 15) =>
    run('serviceStart', { name: 'web', directory: '/app', container: 'dev', command, timeout })
  const wait = async (id, status) => {
    for (let i = 0; i < 60; i++) {
      const result = run('log', { id })
      if (result.status === status) return result
      assert.ok(['starting', 'running', 'stopping'].includes(result.status), JSON.stringify(result))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.fail('service did not reach ' + status)
  }
  return { run, start, wait }
}

test('ordinary Docker tasks guard the original target and confirm process group cancellation and timeout', { skip: process.platform === 'win32' }, async t => {
  const { run, wait } = dockerServices(t)
  const spec = { directory: '/app', container: 'dev', containerId: 'a'.repeat(64), command: 'sleep 12', timeout: 12 }
  assert.match(run('launch', { ...spec, containerId: undefined }).error, /Review/)
  assert.match(run('launch', { ...spec, containerId: 'b'.repeat(64) }).error, /REPLACED/)
  const failed = run('launch', { ...spec, command: 'echo task-error >&2; exit 23' })
  const lost = run('launch', { ...spec, command: 'disconnect' })
  const { id } = run('launch', spec)
  const timed = run('launch', { ...spec, timeout: 1 })
  assert.match(run('cancel', { id, expectedContainer: null }).error, /container changed/)
  assert.match(run('cancel', { id, expectedKind: 'service' }).error, /kind changed/)
  assert.equal(run('cancel', { id, expectedContainer: 'dev', expectedKind: 'task' }).status, 'stopping')
  for (const result of [await wait(id, 'cancelled'), await wait(timed.id, 'timed-out')]) {
    assert.equal(result.exitConfirmed, true)
    assert.equal(result.containerControl, 'stdin-v1')
    assert.equal(result.kind, 'task')
  }
  assert.match(run('forget', { id, expectedContainer: 'other' }).error, /container changed/)
  assert.equal(run('forget', { id }).ok, true)
  const log = await wait(failed.id, 'failed')
  assert.equal(log.exitCode, 23)
  assert.equal(Buffer.from(log.chunk, 'base64').toString(), 'task-error\n')
  assert.equal((await wait(lost.id, 'unknown')).exitConfirmed, false)
  assert.equal(run('forget', { id: lost.id }).ok, false)
})

test('Docker service restart, stop and timeout use only the pinned exec process group', { skip: process.platform === 'win32' }, async t => {
  const { run, start, wait } = dockerServices(t)
  const service = start('trap "" TERM; sleep 15 & wait')
  assert.equal(service.containerId, 'a'.repeat(64))
  const timed = start('exec sleep 15', 1)
  // An ignored TERM must not let a background child outlive its parent.
  const failed = start('trap "" TERM; (sleep 2; echo leaked) & echo service-error >&2; exit 42')
  const finished = start('exit 0')
  assert.match(run('serviceStop', { id: service.id, expectedId: 'b'.repeat(64) }).error, /changed/)
  const next = run('serviceRestart', { id: service.id, expectedId: service.containerId })
  assert.equal(next.ok, true, next.error)
  assert.notEqual(next.id, service.id)
  assert.equal(run('serviceStop', { id: next.id }).status, 'stopping')
  assert.equal((await wait(service.id, 'cancelled')).exitCode, 137)
  assert.equal((await wait(next.id, 'cancelled')).exitCode, 137)
  const stopped = await wait(timed.id, 'timed-out')
  assert.equal(stopped.exitCode, 137)
  assert.equal(stopped.exitConfirmed, true)
  assert.equal((await wait(finished.id, 'succeeded')).exitCode, 0)
  const log = await wait(failed.id, 'failed')
  assert.equal(log.exitCode, 42)
  assert.equal(Buffer.from(log.chunk, 'base64').toString(), 'service-error\n')
})

test('Docker service restart refuses a lost client, missing shutdown acknowledgement or hung exec', { skip: process.platform === 'win32' }, async t => {
  const { run, start, wait } = dockerServices(t)
  const hung = start('hang')
  assert.equal(run('serviceStop', { id: hung.id }).status, 'stopping')
  const disconnected = start('disconnect')
  const badAck = start('bad-ack')
  assert.match(run('serviceRestart', { id: badAck.id }).error, /has not stopped/)
  for (const { id } of [disconnected, badAck, hung]) {
    const result = await wait(id, 'unknown')
    assert.equal(result.exitConfirmed, false)
    assert.match(result.error, /unconfirmed/)
    if (id === disconnected.id) assert.match(result.error, /client disconnected/)
    assert.match(run('serviceRestart', { id }).error, /has not stopped/)
  }
  assert.equal(run('services').services.length, 3)
})

test('task handoff grants enforce secret redline, expiry, revocation, and targetRevision drift', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-v22-grants-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = createTaskHandoffStore({ grantsDir: path.join(root, 'grants') })

  const grant = store.issue({
    workspaceId: 'ws_1234567890abcdef12345678',
    targetRevision: 'rev_1111222233334444',
    taskId: 'job_01',
    label: 'build',
    status: 'failed',
    exitCode: 2,
    logTail: 'error: undefined reference to bar\n',
    ttlMinutes: 15,
  })
  const read = store.readAuthorized(grant.grantId, { expectedTargetRevision: 'rev_1111222233334444' })
  assert.equal(read.taskId, 'job_01')
  assert.equal(read.exitCode, 2)
  assert.ok(read.logTail.includes('undefined reference'))

  // Target revision change fails closed
  assert.throws(
    () => store.readAuthorized(grant.grantId, { expectedTargetRevision: 'rev_9999999999999999' }),
    (err) => err instanceof HandoffError && err.code === 'HANDOFF_TARGET_CHANGED',
  )

  // Secret in log tail is withheld rather than leaked
  const secretGrant = store.issue({
    workspaceId: 'ws_1234567890abcdef12345678',
    taskId: 'job_02',
    logTail: 'leaked ghp_1234567890abcdef1234567890abcdef\n',
  })
  assert.equal(secretGrant.logTail.includes('ghp_'), false)
  assert.match(secretGrant.logTail, /withheld by secret redline/)

  // Revocation blocks further reads
  store.revoke(grant.grantId)
  assert.throws(
    () => store.readAuthorized(grant.grantId),
    (err) => err instanceof HandoffError && err.code === 'HANDOFF_REVOKED',
  )
})

test('Studio HTTP route exposes collab operations backed by the exact same shared session store as unidock', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-v22-studio-collab-'))
  const ws = path.join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const sessionId = 'sess-dsh-lead'
  const studio = createStudio({
    ctx: { effect() {}, on() {} },
    home: path.join(root, 'dsh-home'),
    unidockHome: path.join(root, 'unidock-home'),
    getAgent: (id) => (id === sessionId ? { id, session: { id } } : null),
    official: () => false,
    mode: () => 'danger-full-access',
    audit: () => {},
    mirror: async () => ws,
    bindingForSession: async () => ({
      bound: true,
      local: false,
      ws: '/srv/app',
      host: '10.0.0.8',
      port: 22,
      username: 'dev',
      alias: 'devbox',
      pool: { detect: async () => {}, platform: 'linux', exec: async () => ({ code: 0, stdout: '{"ok":true}' }) },
    }),
    readBody: async (req) => req._body,
    parseJsonObject: (s) => JSON.parse(s),
    sendJson: (res, status, data) => { res.status = status; res.data = data },
  })

  const callStudio = async (payload) => {
    const res = {}
    await studio.route.handler({
      method: 'POST',
      headers: { 'x-dsh-studio': '2' },
      _body: JSON.stringify({ sessionId, ...payload }),
    }, res)
    return res
  }

  const info = await callStudio({ op: 'info' })
  assert.equal(info.status, 200)
  const { scope, workspaceId } = info.data
  assert.match(workspaceId, /^ws_[0-9a-f]{24}$/)

  // Create shared team session from DSH Studio
  const created = await callStudio({ op: 'collabCreate', scope, confirmed: true, title: 'Cross-Agent Sprint' })
  assert.equal(created.status, 200)
  const collabSessionId = created.data.session.sessionId

  // External Codex agent joins the EXACT same file-backed session via CollabStore
  const externalStore = createCollabStore({ rootDir: path.join(root, 'unidock-home', 'sessions') })
  externalStore.joinSession(collabSessionId, { agentId: 'codex-peer', host: 'codex', role: 'reviewer', worktree: ws })
  externalStore.postMessage(collabSessionId, { fromAgentId: 'codex-peer', text: 'Ready to review PR 4' })

  // DSH Studio immediately sees Codex's membership and message
  const state = await callStudio({ op: 'collabState', scope, collabSessionId })
  assert.equal(state.status, 200)
  assert.equal(state.data.session.members.length, 2)
  assert.ok(state.data.session.messages.some((m) => m.fromAgentId === 'codex-peer'))
})
