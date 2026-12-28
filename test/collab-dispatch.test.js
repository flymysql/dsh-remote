import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createCollabStore } from '../lib/engine/collab/session.js'
import {
  assessCollabOpportunity,
  createCollabDispatcher,
  detectAgentDrivers,
  formatProactiveCollabGuidance,
} from '../lib/engine/collab/dispatch.js'
import { createStudio } from '../lib/studio.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'collab-dispatch-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      // Best-effort cleanup on Windows.
    }
  })
  return dir
}

function makeFakeAgentBin(dir, name, jsBody) {
  if (process.platform === 'win32') {
    const jsPath = path.join(dir, `${name}.cjs`)
    const cmdPath = path.join(dir, `${name}.cmd`)
    writeFileSync(jsPath, `${jsBody}\n`)
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`)
    return cmdPath
  }
  const binPath = path.join(dir, name)
  writeFileSync(binPath, `#!/usr/bin/env node\n${jsBody}\n`, { mode: 0o755 })
  chmodSync(binPath, 0o755)
  return binPath
}

test('detectAgentDrivers discovers env-overridden CLIs and hides missing ones', (t) => {
  const dir = makeTempDir(t)
  const fakeCodex = makeFakeAgentBin(dir, 'fake-codex', 'process.exit(0)')
  const drivers = detectAgentDrivers({
    env: { PATH: '', UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
  })
  const codex = drivers.find((d) => d.host === 'codex')
  assert.equal(codex.available, true)
  assert.equal(codex.binary, fakeCodex)
  assert.equal(codex.source, 'env')
})

test('createCollabDispatcher wakes a worker synchronously, auto-joins, captures summary and redacts secrets', async (t) => {
  const dir = makeTempDir(t)
  const workDir = path.join(dir, 'repo')
  mkdirSync(workDir, { recursive: true })
  const sessionsDir = path.join(dir, 'sessions')
  const collab = createCollabStore({ rootDir: sessionsDir })
  const session = collab.createSession({ workspaceId: 'ws_1', title: 'Auto wake', agentId: 'dsh-lead', host: 'dsh', role: 'lead' })
  const task = collab.createTask(session.sessionId, { title: 'Review pool.js', actorId: 'dsh-lead' })

  // Fake codex script that writes its final summary to the `-o` file and leaks a fake token on a second run
  const fakeCodex = makeFakeAgentBin(dir, 'codex-stub', `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('-o');
    const prompt = args[args.length - 1] || '';
    const msg = prompt.includes('LEAK_TEST')
      ? 'Finished with token ghp_123456789012345678901234567890123456'
      : 'Reviewed pool.js cleanly for ' + process.env.UNIDOCK_AGENT_ID;
    if (outIdx >= 0 && args[outIdx + 1]) fs.writeFileSync(args[outIdx + 1], msg);
    console.log(msg);
  `)

  const dispatcher = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: dir,
    env: { ...process.env, UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
  })
  t.after(() => dispatcher.dispose())

  // Reject secret in outgoing prompt before spawning anything
  await assert.rejects(
    dispatcher.dispatch({
      sessionId: session.sessionId,
      host: 'codex',
      agentId: 'codex-rev',
      cwd: workDir,
      prompt: 'Use ghp_123456789012345678901234567890123456',
    }),
    { code: 'COLLAB_SECRET_REJECTED' },
  )

  const res = await dispatcher.dispatch({
    sessionId: session.sessionId,
    host: 'codex',
    agentId: 'codex-rev',
    role: 'reviewer',
    taskId: task.taskId,
    cwd: workDir,
    prompt: 'Check concurrency bounds',
  })
  assert.equal(res.run.status, 'completed')
  assert.equal(res.run.exitCode, 0)
  assert.match(res.run.summary, /Reviewed pool\.js cleanly for codex-rev/)
  assert.ok(res.session.members.some((m) => m.agentId === 'codex-rev' && m.host === 'codex'))

  // Secret in worker output must be redacted before persisting/posting
  const leakRes = await dispatcher.dispatch({
    sessionId: session.sessionId,
    host: 'codex',
    agentId: 'codex-rev',
    cwd: workDir,
    prompt: 'LEAK_TEST',
  })
  assert.equal(leakRes.run.status, 'completed')
  assert.match(leakRes.run.summary, /Summary redacted/)
  assert.doesNotMatch(leakRes.run.summary, /ghp_/)
})

test('createCollabDispatcher supports background launch and clean cancellation', async (t) => {
  const dir = makeTempDir(t)
  const workDir = path.join(dir, 'repo')
  mkdirSync(workDir, { recursive: true })
  const sessionsDir = path.join(dir, 'sessions')
  const collab = createCollabStore({ rootDir: sessionsDir })
  const session = collab.createSession({ workspaceId: 'ws_2', title: 'BG wake', agentId: 'dsh-lead', host: 'dsh', role: 'lead' })

  const sleeper = makeFakeAgentBin(dir, 'claude-stub', `
    setInterval(() => {}, 1000);
  `)
  const dispatcher = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: dir,
    env: { ...process.env, UNIDOCK_AGENT_CLAUDE_BIN: sleeper },
  })
  t.after(() => dispatcher.dispose())

  const started = await dispatcher.dispatch({
    sessionId: session.sessionId,
    host: 'claude',
    agentId: 'claude-qa',
    cwd: workDir,
    background: true,
    prompt: 'Run long test',
  })
  assert.equal(started.background, true)
  assert.equal(started.run.status, 'running')
  assert.equal(dispatcher.listRuns(session.sessionId)[0].runId, started.run.runId)

  const cancelled = dispatcher.cancel(session.sessionId, started.run.runId)
  assert.equal(cancelled.cancelled, true)

  // Wait briefly for child close handler to mark cancelled
  for (let i = 0; i < 30; i++) {
    if (dispatcher.getRun(session.sessionId, started.run.runId).status === 'cancelled') break
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.equal(dispatcher.getRun(session.sessionId, started.run.runId).status, 'cancelled')
})

test('DSH rw_studio drives collabDrivers/collabDispatch, enforces cwd confinement and exposes live dispatches', async (t) => {
  const dir = makeTempDir(t)
  const mirrorDir = path.join(dir, 'mirror')
  const outsideDir = path.join(dir, 'outside')
  mkdirSync(mirrorDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  const fakeCodex = makeFakeAgentBin(dir, 'codex-dsh', `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('-o');
    if (outIdx >= 0 && args[outIdx + 1]) fs.writeFileSync(args[outIdx + 1], 'DSH-woken Codex completed review');
  `)
  const prevBin = process.env.UNIDOCK_AGENT_CODEX_BIN
  process.env.UNIDOCK_AGENT_CODEX_BIN = fakeCodex
  t.after(() => {
    if (prevBin === undefined) delete process.env.UNIDOCK_AGENT_CODEX_BIN
    else process.env.UNIDOCK_AGENT_CODEX_BIN = prevBin
  })

  const sessionId = 'agent-lead-1'
  const state = { policy: 'workspace-write', official: false }
  const binding = {
    bound: true, ws: '/srv/project', mirrorDir, host: 'dev', username: 'dev', port: 22,
    pool: { platform: 'linux', exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, services: [], ports: [] }) }) },
  }
  const studio = createStudio({
    ctx: { effect() {} },
    home: dir,
    unidockHome: path.join(dir, '.unidock'),
    getAgent: (id) => (id === sessionId ? { session: { id } } : null),
    official: () => state.official,
    mode: () => state.policy,
    bindingForSession: async () => binding,
    audit: () => {},
    readBody: (req) => req.body,
    parseJsonObject: JSON.parse,
    sendJson: (_, status, data) => ({ status, ...data }),
  })
  const ai = async (action, args = {}) => JSON.parse(await studio.inspect(sessionId, { action, ...args }))

  const { drivers } = await ai('collabDrivers')
  assert.equal(drivers.find((d) => d.host === 'codex').available, true)

  const { session } = await ai('collabCreate', { title: 'Auto Team', agentId: 'dsh-lead' })

  // workspace-write must refuse dispatching outside mirrorDir
  await assert.rejects(
    ai('collabDispatch', { collabSessionId: session.sessionId, host: 'codex', cwd: outsideDir }),
    /must stay inside the bound workspace mirror/,
  )

  const dispatched = await ai('collabDispatch', {
    collabSessionId: session.sessionId,
    host: 'codex',
    agentId: 'codex-rev',
    role: 'reviewer',
    prompt: 'Review auth middleware',
  })
  assert.equal(dispatched.run.status, 'completed')
  assert.match(dispatched.run.summary, /DSH-woken Codex completed review/)

  const status = await ai('collabDispatchStatus', { collabSessionId: session.sessionId })
  assert.equal(status.runs.length, 1)

  const live = await studio.route.handler({
    method: 'POST',
    headers: { 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId, op: 'liveSummary' }),
  }, {})
  assert.equal(live.activeDispatches.length, 1)
  assert.equal(live.activeDispatches[0].agentId, 'codex-rev')

  // read-only / official must refuse
  state.policy = 'read-only'
  await assert.rejects(ai('collabDispatch', { collabSessionId: session.sessionId, host: 'codex' }), /disabled by session policy/)
})

test('assessCollabOpportunity & formatProactiveCollabGuidance surface proactive prompt only when writable and sibling agents exist', (t) => {
  const dir = makeTempDir(t)
  const fakeCodex = makeFakeAgentBin(dir, 'fake-codex-proactive', 'process.exit(0)')

  const writableOpp = assessCollabOpportunity({
    currentHost: 'dsh',
    env: { PATH: '', UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
    workspaceKind: 'remote',
    policy: 'workspace-write',
  })
  assert.equal(writableOpp.available, true)
  assert.deepEqual(writableOpp.siblings, ['codex'])
  const prompt = formatProactiveCollabGuidance(writableOpp, { surface: 'dsh' })
  assert.match(prompt, /Proactive Multi-Agent Collaboration/)
  assert.match(prompt, /Codex CLI \(codex\)/)
  assert.match(prompt, /ask the user ONCE/)
  assert.match(prompt, /collabDispatch/)

  // Read-only policy must stay silent
  const roOpp = assessCollabOpportunity({
    currentHost: 'dsh',
    env: { PATH: '', UNIDOCK_AGENT_CODEX_BIN: fakeCodex },
    workspaceKind: 'remote',
    policy: 'read-only',
  })
  assert.equal(roOpp.available, false)
  assert.equal(formatProactiveCollabGuidance(roOpp), '')

  // MCP surface points to team_dispatch
  const mcpPrompt = formatProactiveCollabGuidance(writableOpp, { surface: 'mcp' })
  assert.match(mcpPrompt, /team_dispatch/)
})
