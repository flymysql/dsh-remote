import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter, getEventListeners } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createCollabStore } from '../lib/engine/collab/session.js'
import {
  assessCollabOpportunity,
  createCollabDispatcher,
  detectAgentDrivers,
  formatProactiveCollabGuidance,
  prepareDriverSpawn,
} from '../lib/engine/collab/dispatch.js'
import { createStudio } from '../lib/studio.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'collab-dispatch-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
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
  const binPath = path.join(dir, name + '.cjs')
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
  // Issue #719: getRun() must also redact secrets from logTail for all callers (Studio, UI, MCP).
  const leakRun = dispatcher.getRun(session.sessionId, leakRes.run.runId)
  assert.equal(leakRun.logTailRedacted, true)
  assert.match(leakRun.logTail, /Log tail redacted/)
  assert.doesNotMatch(leakRun.logTail, /ghp_/)
  const tail = (runId, tailChars) => dispatcher.getRun(session.sessionId, runId, { tailChars })
  assert.equal(tail(leakRes.run.runId, 8).logTailRedacted, true)
  assert.doesNotMatch(tail(leakRes.run.runId, 8).logTail, /123456/)
  assert.equal(tail(res.run.runId, 0).logTail, '')
  assert.equal(tail(res.run.runId, 10).logTail.trim(), 'codex-rev')
  assert.equal(tail(res.run.runId, 10).logTailRedacted, undefined)
})

test('foreground dispatch rejects before launch or after aborting and persisting a cancelled run', async (t) => {
  const dir = makeTempDir(t)
  const collab = createCollabStore({ rootDir: dir })
  const { sessionId } = collab.createSession({ workspaceId: 'ws_abort', title: 'Stop worker', agentId: 'lead', host: 'dsh' })
  const controller = new AbortController()
  const signals = []
  let validated = 0
  const child = new EventEmitter()
  child.kill = (sig) => signals.push(sig)
  const dispatcher = createCollabDispatcher({
    collabStore: collab, rootDir: dir,
    env: { UNIDOCK_AGENT_CODEX_BIN: process.execPath },
    onValidated: () => { validated++ },
    spawnImpl: () => {
      controller.abort()
      return child
    },
  })
  t.after(() => dispatcher.dispose())
  const request = { sessionId, host: 'codex', cwd: dir }
  await assert.rejects(dispatcher.dispatch({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(validated, 0)
  assert.deepEqual(dispatcher.listRuns(sessionId), [])

  // Abort can happen during spawn, before the child has a close listener.
  const result = dispatcher.dispatch({ ...request, signal: controller.signal })
  const [{ runId }] = dispatcher.listRuns(sessionId)
  dispatcher.cancel(sessionId, runId)
  assert.equal(validated, 1)
  assert.deepEqual(signals, ['SIGTERM'])
  child.emit('close', 0)
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(dispatcher.getRun(sessionId, runId).status, 'cancelled')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('a second dispatcher waits for the supervisor and never rewrites a run on read', async t => {
  const rootDir = makeTempDir(t)
  const collabStore = createCollabStore({ rootDir })
  const { sessionId } = collabStore.createSession({ workspaceId: 'ws_1', title: 'Worker exit', agentId: 'lead', host: 'dsh' })
  const reader = createCollabDispatcher({ rootDir, collabStore })
  let interim
  const owner = createCollabDispatcher({
    rootDir, collabStore, env: { UNIDOCK_AGENT_CODEX_BIN: process.execPath },
    spawnImpl(file, args, options) {
      const child = spawn(process.execPath, ['-e', 'process.exit(0)'], options)
      // Node emits exit after reaping the child, before close drains its pipes.
      child.once('exit', () => {
        interim = reader.getRun(sessionId, options.env.UNIDOCK_DISPATCH_RUN).status
      })
      return child
    },
  })
  t.after(() => owner.dispose())
  const { run } = await owner.dispatch({ sessionId, host: 'codex', cwd: rootDir })
  assert.equal(interim, 'running')
  assert.equal(run.status, 'completed')
  assert.equal(reader.getRun(sessionId, run.runId).status, 'completed')

  // Legacy records with neither a supervisor nor a worker are still
  // reported as failed, without persisting an inference over a newer result.
  const file = path.join(rootDir, sessionId + '.dispatches', run.runId + '.json')
  const legacy = JSON.stringify({ ...run, status: 'running', pid: null, supervisorPid: undefined })
  writeFileSync(file, legacy)
  assert.equal(reader.getRun(sessionId, run.runId).status, 'failed')
  assert.equal(readFileSync(file, 'utf8'), legacy)
})

test('createCollabDispatcher supports background launch and clean cancellation', async (t) => {
  const dir = makeTempDir(t)
  const workDir = path.join(dir, 'repo')
  mkdirSync(workDir, { recursive: true })
  const sessionsDir = path.join(dir, 'sessions')
  const collab = createCollabStore({ rootDir: sessionsDir })
  const session = collab.createSession({ workspaceId: 'ws_2', title: 'BG wake', agentId: 'dsh-lead', host: 'dsh', role: 'lead' })

  const dispatcher = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: dir,
    drivers: { claude: {
      detect: () => ({ binary: process.execPath }),
      buildArgs: () => ['-e', 'setTimeout(() => {}, 3000)'],
    } },
  })
  t.after(() => dispatcher.dispose())

  const controller = new AbortController()
  const started = await dispatcher.dispatch({
    sessionId: session.sessionId,
    host: 'claude',
    agentId: 'claude-qa',
    cwd: workDir,
    background: true,
    signal: controller.signal,
    prompt: 'Run long test',
  })
  assert.equal(started.background, true)
  controller.abort()
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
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

test('cross-process cancel terminates the worker process group and preserves cancelled status after supervisor finalize', async (t) => {
  const dir = makeTempDir(t)
  const workDir = path.join(dir, 'repo')
  mkdirSync(workDir, { recursive: true })
  const sessionsDir = path.join(dir, 'sessions')
  const collab = createCollabStore({ rootDir: sessionsDir })
  const session = collab.createSession({
    title: 'Cross-process cancel test',
    workspaceId: 'ws_cross_cancel',
    creator: { agentId: 'dsh-lead', host: 'dsh', role: 'coordinator' },
  })

  const nestedPidFile = path.join(dir, 'nested.pid')
  const workerScript = `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(nestedPidFile)}, String(child.pid));
    setTimeout(() => {}, 10000);
  `
  const supervisor = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: dir,
    drivers: { claude: {
      detect: () => ({ binary: process.execPath }),
      buildArgs: () => ['-e', workerScript],
    } },
  })
  const external = createCollabDispatcher({
    collabStore: collab,
    rootDir: sessionsDir,
    unidockHome: dir,
  })
  let nestedPid = 0
  t.after(() => {
    supervisor.dispose()
    external.dispose()
    if (nestedPid > 0) {
      try { process.kill(nestedPid, 'SIGKILL') } catch {}
    }
  })

  const started = await supervisor.dispatch({
    sessionId: session.sessionId,
    host: 'claude',
    agentId: 'claude-worker',
    cwd: workDir,
    background: true,
    prompt: 'Long running task',
  })

  for (let i = 0; i < 60; i++) {
    try {
      const raw = readFileSync(nestedPidFile, 'utf8').trim()
      if (raw) { nestedPid = Number(raw); break }
    } catch {}
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.ok(nestedPid > 0, 'nested worker process should have started')

  const initialMsgCount = collab.getSessionState(session.sessionId).messages.length
  const cancelled = external.cancel(session.sessionId, started.run.runId)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.status, 'cancelling')

  // Wait for supervisor's finalize() to post the terminal board message.
  let finalMsg = null
  for (let i = 0; i < 80; i++) {
    const msgs = collab.getSessionState(session.sessionId).messages
    if (msgs.length > initialMsgCount) {
      finalMsg = msgs[msgs.length - 1]
      break
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.ok(finalMsg, 'supervisor finalize() should post terminal status')
  assert.match(finalMsg.text, /已被中止/)
  assert.equal(supervisor.getRun(session.sessionId, started.run.runId).status, 'cancelled')

  if (process.platform !== 'win32') {
    let alive = true
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(nestedPid, 0)
      } catch (err) {
        if (err?.code === 'ESRCH') { alive = false; break }
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(alive, false, 'nested child process should be terminated with the process group')
  }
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
    process.stdout.write('ghp_' + 'abcdefgh12345678'.repeat(2) + ' '.repeat(3980));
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
  let ensures = 0
  const studio = createStudio({
    ensureUnidock: () => { ensures++; return new Promise(() => {}) },
    getUnidockStatus: () => ({ status: 'disabled', autoInstall: false, binary: '/private/user', error: 'private' }),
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
  const ai = async (action, args = {}, signal) => JSON.parse(await studio.inspect(sessionId, { action, ...args }, signal))

  const { drivers } = await ai('collabDrivers')
  assert.equal(drivers.find((d) => d.host === 'codex').available, true)

  const { session } = await ai('collabCreate', { title: 'Auto Team', agentId: 'dsh-lead' })

  // workspace-write must refuse dispatching outside mirrorDir
  await assert.rejects(
    ai('collabDispatch', { collabSessionId: session.sessionId, host: 'codex', cwd: outsideDir }),
    /must stay inside the bound workspace mirror/,
  )

  const escape = path.join(mirrorDir, 'link')
  symlinkSync(outsideDir, escape, process.platform === 'win32' ? 'junction' : 'dir')
  const dispatch = cwd => ai('collabDispatch', { collabSessionId: session.sessionId, host: 'codex', cwd })
  await assert.rejects(dispatch(escape), /must stay inside/)
  await assert.rejects(dispatch(path.join(mirrorDir, 'missing')), /Working directory does not exist/)
  binding.mirrorDir = ''
  await assert.rejects(dispatch(outsideDir), /must stay inside/)
  binding.mirrorDir = mirrorDir
  await assert.rejects(ai('collabDispatch', { collabSessionId: session.sessionId, host: 'unknown' }), /Unsupported agent/)
  assert.equal(ensures, 0)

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
  const details = await ai('collabDispatchStatus', { collabSessionId: session.sessionId, runId: dispatched.run.runId })
  assert.equal(details.run.logTailRedacted, true)
  assert.doesNotMatch(details.run.logTail, /abcdefgh12345678/)

  const live = await studio.route.handler({
    method: 'POST',
    headers: { 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId, op: 'liveSummary' }),
  }, {})
  assert.equal(ensures, 1)
  assert.deepEqual(live.unidock, { status: 'disabled', autoInstall: false })
  assert.equal(live.activeDispatches.length, 1)
  assert.equal(live.activeDispatches[0].agentId, 'codex-rev')

  // While the foreground call owns the workspace lock, both the explicit
  // cancellation route and the original host request signal must still work.
  mkdirSync(path.join(mirrorDir, 'subdir'))
  // Use "node exec ..." directly so cmd.exe cannot outlive or orphan the
  // test worker on Windows. A finite timeout also bounds failure cases.
  writeFileSync(path.join(mirrorDir, 'subdir', 'exec'), 'setTimeout(() => {}, 3000)\n')
  process.env.UNIDOCK_AGENT_CODEX_BIN = process.execPath
  const team = { collabSessionId: session.sessionId }
  const waitArgs = { ...team, host: 'codex', cwd: 'subdir' }
  const explicit = ai('collabDispatch', waitArgs)
  await new Promise(resolve => setImmediate(resolve))
  const running = (await ai('collabDispatchStatus', team)).runs.find(run => run.status === 'running')
  assert.equal(running.cwd, realpathSync(path.join(mirrorDir, 'subdir')))
  const cancel = await ai('collabDispatchCancel', { ...team, runId: running.runId })
  assert.equal(cancel.cancelled, true)
  assert.equal((await explicit).run.status, 'cancelled')

  const controller = new AbortController()
  const aborted = ai('collabDispatch', waitArgs, controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  const current = (await ai('collabDispatchStatus', team)).runs.find(run => run.status === 'running')
  assert.ok(current)
  controller.abort()
  await assert.rejects(aborted, { name: 'AbortError' })
  assert.equal((await ai('collabDispatchStatus', { ...team, runId: current.runId })).run.status, 'cancelled')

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

test('Windows direct and npm Node shims preserve arguments without a shell (#712)', (t) => {
  const dir = path.join(makeTempDir(t), '编译 区')
  const script = path.join(dir, 'node_modules', 'codex', 'bin.cjs')
  mkdirSync(path.dirname(script), { recursive: true })
  writeFileSync(script, "require('node:fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2)))")
  const argv = ['exec', 'review "line 1" & 计划\nline 2 | 60% done!', 'folder with spaces\\']
  for (const [name, body] of [
    ['direct.bat', '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n'],
    ['codex.cmd', [
      '@ECHO off', 'SET dp0=%~dp0', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (', '  SET "_prog=node"', ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\codex\\bin.cjs" %*',
    ].join('\r\n')],
  ]) {
    const wrapper = path.join(dir, name)
    writeFileSync(wrapper, body)
    const launch = prepareDriverSpawn(wrapper, argv, { platform: 'win32' })
    assert.equal(launch.shell, false)
    assert.equal(launch.bin, process.execPath)
    assert.deepEqual(launch.argv, [script, ...argv])
    const output = path.join(dir, 'args.json')
    writeFileSync(output, '[]')
    const result = spawnSync(launch.bin, launch.argv, { shell: launch.shell, cwd: dir, timeout: 10000 })
    assert.equal(result.status, 0, String(result.error || result.stderr))
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), argv)
  }
  assert.deepEqual(prepareDriverSpawn(process.execPath, argv, { platform: 'win32' }),
    { bin: process.execPath, argv, shell: false })
})

test('unsupported Windows wrappers never fall back to shell execution (#712)', async (t) => {
  const dir = makeTempDir(t)
  const unknown = path.join(dir, 'custom.cmd')
  writeFileSync(unknown, '@echo off\r\necho custom %*\r\n')
  for (const arg of ['plain', 'prompt with spaces', 'one & two', 'line\nbreak']) {
    assert.throws(() => prepareDriverSpawn(unknown, [arg], { platform: 'win32' }),
      { code: 'COLLAB_UNSAFE_BATCH_ARGS' })
  }
  if (process.platform !== 'win32') return
  const collabStore = createCollabStore({ rootDir: dir })
  const { sessionId } = collabStore.createSession({ workspaceId: 'ws_driver', title: 'Windows launch' })
  const dispatcher = createCollabDispatcher({
    collabStore, rootDir: dir, env: { UNIDOCK_AGENT_CODEX_BIN: unknown },
    spawnImpl: () => assert.fail('unsupported wrappers must not be spawned'),
  })
  t.after(() => dispatcher.dispose())
  await assert.rejects(dispatcher.dispatch({ sessionId, host: 'codex', cwd: dir, prompt: 'review' }),
    { code: 'COLLAB_UNSAFE_BATCH_ARGS' })
  assert.deepEqual(dispatcher.listRuns(sessionId), [])
})
