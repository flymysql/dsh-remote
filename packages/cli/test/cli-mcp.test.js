import { createCollabDispatcher } from '../../../lib/engine/collab/dispatch.js'
import { createCollabStore } from '../../../lib/engine/collab/session.js'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createTaskHandoffStore } from '../../../lib/engine/core/task-ref.js'

const cli = fileURLToPath(new URL('../bin/unidock.js', import.meta.url))
const packager = fileURLToPath(new URL('../../../scripts/package-cli.mjs', import.meta.url))
const secret = 'ghp_' + 'abcdef1234567890'.repeat(2)

function sandbox(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'unidock-e2e-'))
  t.after(() => {
    try {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch {
      // Best-effort temp cleanup on Windows when a just-exited child handle lags.
    }
  })
  const home = path.join(cwd, '.unidock')
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: path.join(cwd, '.codex'), UNIDOCK_HOME: home }
  delete env.CURSOR_HOME
  delete env.OPENCODE_CONFIG_DIR
  delete env.NODE_PATH
  delete env.NODE_OPTIONS
  async function run(args, expected = 0, script = cli) {
    const { status, stdout, stderr } = await new Promise((resolve, reject) => {
      execFile(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: script === packager ? 45000 : 15000, signal: t.signal },
        (error, stdout, stderr) => {
          // Nonzero CLI exit codes are part of the contract. Spawn failures and timeouts always fail the test.
          if (error && !Number.isInteger(error.code)) return reject(error)
          resolve({ status: error?.code ?? 0, stdout, stderr })
        })
    })
    assert.equal(status, expected, args[0] + ' exited unexpectedly: ' + stderr)
    assert.ok(!(stdout + stderr).includes(secret.slice(0, 10)), 'credential fragment in CLI output')
    return expected ? stderr : stdout.trim()
  }
  return { cwd, env, home, run, json: async (...args) => JSON.parse(await run([...args, '--json'])) }
}

// Send successive requests over the same real process, including split and mixed frames.
async function connect(t, { cwd, env }, script = cli) {
  const child = spawn(process.execPath, [script, 'mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', s => { errors += s })
  async function close() {
    if (!child.stdin.writableEnded) child.stdin.end()
    const [code] = await exited
    assert.equal(code, 0, errors)
    assert.equal(errors, '')
  }
  t.after(close)
  const chunks = child.stdout[Symbol.asyncIterator]()
  let buffer = Buffer.alloc(0)
  let id = 0
  async function more() {
    const { done, value } = await chunks.next()
    assert.ok(!done, 'Unexpected MCP EOF ' + errors)
    buffer = Buffer.concat([buffer, value])
  }
  async function request(method, params = {}, framed = false) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }))
    let reply
    if (framed) {
      child.stdin.write('Content-Len')
      child.stdin.write('gth: ' + body.length + '\r\nContent-Type: application/json\r\n\r\n')
      const split = Math.max(1, body.findIndex(n => n > 127) + 1)
      child.stdin.write(body.subarray(0, split))
      child.stdin.write(body.subarray(split))
      while (!buffer.includes('\r\n\r\n')) await more()
      const end = buffer.indexOf('\r\n\r\n')
      const header = buffer.toString('ascii', 0, end)
      assert.match(header, /^Content-Length: \d+$/i)
      const size = Number(header.split(':')[1])
      buffer = buffer.subarray(end + 4)
      while (buffer.length < size) await more()
      reply = buffer.subarray(0, size)
      buffer = buffer.subarray(size)
    } else {
      child.stdin.write(Buffer.concat([body, Buffer.from('\n')]))
      while (!buffer.includes(10)) await more()
      reply = buffer.subarray(0, buffer.indexOf(10))
      buffer = buffer.subarray(reply.length + 1)
    }
    assert.ok(!reply.includes(secret.slice(0, 10)), 'credential fragment in MCP response')
    const message = JSON.parse(reply)
    assert.equal(message.jsonrpc, '2.0')
    assert.equal(message.id, id)
    return message
  }
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: '测试', version: '1' } }, true)
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.equal(init.result.serverInfo.name, 'unidock')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.deepEqual((await request('ping')).result, {})
  async function call(name, args = {}, error, framed = false) {
    const response = await request('tools/call', { name, arguments: args }, framed)
    assert.equal(response.error, undefined)
    const { content, isError, structuredContent } = response.result
    assert.equal(Boolean(isError), Boolean(error), name + ' ' + content[0].text)
    const data = JSON.parse(content[0].text)
    if (error) assert.equal(data.code, error)
    else assert.deepEqual(data, structuredContent)
    return data
  }
  return { call, request, close }
}

// The release workflow runs this file directly. Keep each scenario's CLI calls
// in order but overlap independent sandboxes to stay within the 40 s file
// timeout on Windows, where starting a Node process is comparatively slow.
test('a separate CLI requests cancellation; only the owner commits the outcome', {
  skip: process.platform === 'win32' && 'SIGTERM handlers require POSIX',
}, async t => {
  const ctx = sandbox(t)
  const rootDir = path.join(ctx.home, 'sessions')
  const collabStore = createCollabStore({ rootDir })
  const { sessionId } = collabStore.createSession({ title: 'Cancel', workspaceId: 'demo' })
  for (const mode of ['graceful', 'ignore']) {
    const ready = path.join(ctx.cwd, mode)
    const script = `
      process.on('SIGTERM', () => { ${mode === 'graceful' ? 'process.exit(0)' : ''} })
      require('node:fs').writeFileSync(${JSON.stringify(ready)}, 'ready')
      setTimeout(() => process.exit(9), 15000)
    `
    const owner = createCollabDispatcher({ rootDir, collabStore, unidockHome: ctx.home,
      drivers: { claude: { detect: () => ({ binary: process.execPath }), buildArgs: () => ['-e', script] } },
    })
    t.after(() => owner.dispose())
    const { run } = await owner.dispatch({ sessionId, host: 'claude', agentId: mode, cwd: ctx.cwd, background: true })
    for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(25)
    assert.ok(existsSync(ready))
    const cancel = () => ctx.json('team', 'cancel', sessionId, run.runId)
    assert.ok(['cancelling', 'cancelled'].includes((await cancel()).status))
    if (mode === 'ignore') {
      assert.equal(owner.getRun(sessionId, run.runId).status, 'cancelling')
      assert.equal((await cancel()).status, 'cancelling')
    }
    for (let i = 0; i < 300 && owner.getRun(sessionId, run.runId).status === 'cancelling'; i++) await delay(25)
    const result = owner.getRun(sessionId, run.runId)
    assert.equal(result.status, 'cancelled')
    if (mode === 'graceful') assert.equal(result.exitCode, 0)
    assert.throws(() => process.kill(run.pid, 0), { code: 'ESRCH' })
    assert.match(collabStore.getSessionState(sessionId).messages.at(-1).text, /已被中止/)
    assert.equal((await cancel()).cancelled, false)
    assert.deepEqual(owner.getRun(sessionId, run.runId), result)
  }
})

describe('Unidock CLI and MCP', { concurrency: 3 }, () => {
  test('A: init, zero-write preview, verified bundle, redlines and exit codes', { timeout: 20000 }, async t => {
    const ctx = sandbox(t)
    const { run, json, cwd } = ctx
    const file = path.join(cwd, 'unidock.yaml')
    const bundleDir = path.join(cwd, '.ubundle')
    await run(['pack'], 6)
    await run(['init'])
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, 'keep')
    await run(['init'], 6)
    assert.equal(readFileSync(file, 'utf8'), 'keep')
    await run(['init', '--force'])
    assert.equal(readFileSync(file, 'utf8'), original)
    writeFileSync(file, original + 'assets:\n  instructions: [project]\nslots:\n  - { id: owner, kind: identity, consumer: runtime, required: true }\n')
    const instructions = path.join(cwd, 'AGENTS.md')
    writeFileSync(instructions, 'Build and test.')
    const preview = await json('pack', '--dry-run')
    assert.equal(preview.dryRun, true)
    assert.deepEqual(readdirSync(cwd).sort(), ['AGENTS.md', 'unidock.yaml'])
    const packed = await json('pack', '--dir', cwd, '--out', bundleDir)
    assert.equal(packed.bundleDigest, preview.bundleDigest)
    assert.match(packed.bundleDigest, /^sha256:[0-9a-f]{64}$/)
    const info = await json('inspect', bundleDir)
    assert.equal(info.verified, true)
    assert.equal(info.bundleDigest, packed.bundleDigest)
    assert.equal(info.compatibility.dsh.instructions, 'NATIVE')
    assert.equal(info.compatibility.codex.instructions, 'ADAPTED')
    assert.equal(info.slots[0].id, 'owner')
    assert.match(await run(['inspect', bundleDir]), /DSH[\s\S]*Codex[\s\S]*Claude/)
    const { call } = await connect(t, ctx)
    assert.deepEqual(await call('bundle_inspect', { bundleDir }), info)
    await run(['pack', '--out', cwd], 6)
    assert.ok(existsSync(instructions))
    writeFileSync(instructions, 'token=' + secret)
    await run(['pack', '--dry-run', '--json'], 3)
    await run(['pack', '--out', 'rejected.ubundle'], 3)
    assert.ok(!existsSync(path.join(cwd, 'rejected.ubundle')))
    writeFileSync(path.join(bundleDir, 'unidock.yaml'), 'tampered')
    await run(['inspect', bundleDir, '--json'], 4)
    await call('bundle_inspect', { bundleDir }, 'BUNDLE_INTEGRITY_FAILED')
    writeFileSync(file, original.replace('unidock/v1', 'unidock/v2'))
    await run(['pack', '--dry-run'], 5)
    writeFileSync(file, original + 'unknown: [' + secret)
    await run(['pack', '--dry-run'], 2)
    await run(['pack', '--bad-option'], 2)
  })

  test('bind and run keep CLI and stdio plans read-only until local confirmation', { timeout: 20000 }, async t => {
    const ctx = sandbox(t)
    const { cwd, env, home, run, json } = ctx
    env.TEST_KEY = secret
    await run(['init'])
    const yaml = path.join(cwd, 'unidock.yaml')
    writeFileSync(yaml, readFileSync(yaml, 'utf8') + `
slots:
  - { id: developer, kind: identity, consumer: runtime, required: true }
  - { id: api, kind: secret, consumer: recipe.integration, required: true }
recipes:
  - { id: test, kind: test, argv: [node, test.cjs] }
  - { id: integration, kind: test, argv: [node, integration.cjs] }
verification:
  - { recipe: test, expectExit: 0 }
`)
    writeFileSync(path.join(cwd, 'test.cjs'), "require('node:fs').writeFileSync('executed', 'yes')")
    const marker = path.join(cwd, 'executed')
    const { outDir: bundleDir, bundleDigest } = await json('pack')
    const bind = ['bind', 'my-project', '--transport', 'local', '--target', 'laptop', '--source', cwd]
    const plan = ['run', bundleDir, '--recipe', 'test']
    assert.match(await run(plan), /BLOCKED/)
    assert.match(await run([...bind, '--slot', 'api:keychain:' + secret], 3), /BUNDLE_SENSITIVE_CONTENT/)
    await run([...bind, '--token', secret], 2)
    assert.ok(!existsSync(home))
    const identity = ['--slot', 'developer:local:me']
    assert.equal((await json(...bind, ...identity)).bound, true)
    assert.match(await run([...plan, '--dry-run']), /READY WITH LIMITATIONS[\s\S]*Disabled recipe: integration/)
    assert.match(await run(['run', bundleDir, '--recipe', 'integration'], 2), /BUNDLE_SLOT_MISSING/)
    const { request, call } = await connect(t, ctx)
    const tool = (await request('tools/list')).result.tools.find(item => item.name === 'bundle_run_plan')
    assert.equal(tool.annotations.readOnlyHint, true)
    const args = { bundleDir, recipeId: 'test', agent: 'claude' }
    for (const extra of [{ planSsh: true }, { sshPlan: 'id' }, { confirmRecipe: true }, { dryRun: false }, { env: {} }, { unidockHome: cwd }]) {
      await call('bundle_run_plan', { ...args, ...extra }, 'INVALID_ARGUMENTS')
    }
    const preview = await call('bundle_run_plan', args, null, true)
    assert.equal(preview.status, 'READY_WITH_LIMITATIONS')
    assert.equal(preview.workspace.bundleRef.digest, bundleDigest)
    assert.equal(preview.dryRun, true)
    assert.equal(preview.instanceDir, null)
    assert.equal(preview.agent, 'claude')
    assert.equal(preview.recipe.confirmed, false)
    assert.deepEqual(preview.recipe.argv, ['node', 'test.cjs'])
    await json(...bind, ...identity, '--slot', 'api:env:TEST_KEY')
    assert.equal((await call('bundle_run_plan', args)).status, 'READY')
    assert.equal((await json(...plan, '--confirm-recipe', '--dry-run')).recipe.confirmed, false)
    assert.deepEqual(readdirSync(home), ['bindings'])
    const planned = await json(...plan)
    assert.equal(planned.recipe.confirmed, false)
    assert.ok(existsSync(path.join(planned.instanceDir, 'activation.json')))
    assert.ok(!existsSync(marker))
    assert.match(await run([...plan, '--confirm-recipe']), /READY[\s\S]*Instance:[\s\S]*VERIFIED/)
    assert.equal(readFileSync(marker, 'utf8'), 'yes')
  })

  test('B: scoped snapshots are rechecked on each request, including revocation and expiry', { timeout: 15000 }, async t => {
    const ctx = sandbox(t)
    const grantsDir = path.join(ctx.home, 'grants')
    const grants = createTaskHandoffStore({ grantsDir })
    const details = { workspaceId: 'ws_demo', taskId: 'build', status: 'running', targetRevision: 'rev1', logTail: 'compiling…' }
    const grant = grants.issue(details)
    const args = { grantId: grant.grantId }
    const { call, request } = await connect(t, ctx)
    const names = (await request('tools/list')).result.tools.map(tool => tool.name)
    assert.deepEqual(names.sort(), [
      'bundle_inspect', 'bundle_run_plan', 'handoff_list', 'task_status', 'task_log_tail', 'team_list', 'team_status',
      'team_create', 'team_join', 'team_task_create', 'team_task_claim', 'team_task_update',
      'team_handoff', 'team_post', 'team_inbox', 'team_drivers', 'team_dispatch', 'team_dispatch_status', 'team_dispatch_cancel',
    ].sort())
    assert.equal((await request('tools/call', { name: 'shell' })).error.code, -32602)
    assert.equal((await request('run')).error.code, -32601)
    await call('task_status', { grantId: '../bad' }, 'INVALID_ARGUMENTS')
    await call('task_status', { ...args, now: 0 }, 'INVALID_ARGUMENTS')
    await call('task_status', { grantId: 'grant_0000000000000000' }, 'HANDOFF_NOT_FOUND')
    await call('task_status', { ...args, expectedTargetRevision: 'rev2' }, 'HANDOFF_TARGET_CHANGED')
    assert.equal((await call('handoff_list')).grants[0].grantId, grant.grantId)
    const snapshot = await call('task_status', args)
    assert.equal(snapshot.status, 'running')
    assert.equal(snapshot.stale, false)
    assert.equal(typeof snapshot.staleSeconds, 'number')
    assert.ok(!('logTail' in snapshot))
    assert.equal((await call('task_log_tail', args)).logTail, details.logTail)
    const file = path.join(grantsDir, grant.grantId + '.json')
    writeFileSync(file, JSON.stringify({ ...grant, updatedAt: Date.now() - 65000, logTail: secret }))
    assert.equal((await call('task_status', args)).stale, true)
    assert.match((await call('task_log_tail', args)).logTail, /withheld/)
    grants.refresh(grant.grantId, { status: 'done', logTail: 'ok', exitCode: 0 })
    assert.equal((await call('task_status', args)).exitCode, 0)
    grants.revoke(grant.grantId)
    for (const name of ['task_log_tail', 'task_status']) await call(name, args, 'HANDOFF_REVOKED')
    const expired = grants.issue(details)
    writeFileSync(path.join(grantsDir, expired.grantId + '.json'), JSON.stringify({ ...expired, expiresAt: Date.now() - 1 }))
    for (const name of ['task_log_tail', 'task_status']) await call(name, { grantId: expired.grantId }, 'HANDOFF_EXPIRED')
    assert.deepEqual((await call('handoff_list')).grants, [])
    const limited = grants.issue({ ...details, capabilities: ['task.inspect'] })
    await call('task_log_tail', { grantId: limited.grantId }, 'HANDOFF_FORBIDDEN')
    const logsOnly = grants.issue({ ...details, capabilities: ['task.log.read'] })
    await call('task_status', { grantId: logsOnly.grantId }, 'HANDOFF_FORBIDDEN')
    const listing = (await call('handoff_list')).grants.find(g => g.grantId === logsOnly.grantId)
    assert.deepEqual(listing, { grantId: logsOnly.grantId, expiresAt: logsOnly.expiresAt })
    assert.equal((await ctx.json('doctor')).activeGrants, 2)
  })

  test('C: three agents share a board across processes, enforce dependencies and hand off review', { timeout: 20000 }, async t => {
    const ctx = sandbox(t)
    const [{ call: lead }, { call: worker }, { call: reviewer }] = await Promise.all([connect(t, ctx), connect(t, ctx), connect(t, ctx)])
    const actorId = 'dsh-lead'
    const agentId = 'codex-worker'
    const reviewId = 'claude-reviewer'
    const { sessionId } = await lead('team_create', {
      title: '并行开发', workspaceId: 'ws_demo', creator: { agentId: actorId, role: 'coordinator', host: 'dsh' },
    }, null, true)
    assert.match(sessionId, /^col_[0-9a-f]{16}$/)
    await Promise.all([
      worker('team_join', { sessionId, agentId, host: 'codex', worktree: 'main' }),
      reviewer('team_join', { sessionId, agentId: reviewId, host: 'claude', role: 'reviewer', worktree: 'main' }),
    ])
    assert.equal((await lead('team_list')).sessions[0].members, 3)
    const task = props => lead('team_task_create', { sessionId, actorId, ...props })
    const { taskId } = await task({ title: 'Build', targetPaths: ['src/*'] })
    const conflicting = await task({ title: 'Edit', targetPaths: ['src/index.js'] })
    const dependent = await task({ title: 'Integrate', dependsOn: [taskId] })
    const downstream = { sessionId, agentId: actorId, taskId: dependent.taskId }
    await lead('team_task_claim', downstream, 'COLLAB_DEPENDENCY_PENDING')
    await worker('team_task_claim', { sessionId, taskId, agentId })
    await reviewer('team_task_claim', { sessionId, taskId: conflicting.taskId, agentId: reviewId }, 'CLAIM_CONFLICT')
    await worker('team_task_update', { sessionId, taskId, agentId, status: 'in_progress' })
    await worker('team_post', { sessionId, fromAgentId: agentId, text: secret }, 'COLLAB_SECRET_REJECTED')
    const post = await worker('team_post', { sessionId, fromAgentId: agentId, to: [reviewId], text: '@claude-reviewer 请审查' }, null, true)
    const handoff = await worker('team_handoff', { sessionId, taskId, fromAgentId: agentId, toAgentId: reviewId, summary: 'Tests passed', ttlMinutes: 5 })
    assert.equal(handoff.expiresAt - handoff.createdAt, 300000)
    const inbox = await reviewer('team_inbox', { sessionId, agentId: reviewId, sinceSeq: post.seq })
    assert.deepEqual(inbox.activeHandoffs, [handoff])
    assert.deepEqual(inbox.messages.map(m => m.kind), ['handoff'])
    assert.equal((await lead('team_inbox', { sessionId, agentId: actorId })).activeHandoffs.length, 0)
    await reviewer('team_task_update', { sessionId, agentId: reviewId, taskId, status: 'done', note: 'Approved' })
    assert.equal((await lead('team_task_claim', downstream)).owner, actorId)
    const state = await lead('team_status', { sessionId })
    assert.deepEqual(await ctx.json('team', 'status', sessionId), state)
    assert.equal((await ctx.json('doctor')).teamSessions, 1)
  })

  test('CLI team commands share the underlying MCP store', async t => {
    const { json } = sandbox(t)
    const team = (...args) => json('team', ...args)
    const { sessionId } = await team('create', '--workspace', 'demo', '--title', 'Test', '--agent', 'lead')
    await team('join', sessionId, '--agent', 'dev', '--host', 'codex')
    assert.equal((await team('list')).sessions[0].members, 2)
    const { taskId } = await team('task', sessionId, '--agent', 'lead', '--title', 'Tests', '--paths', 'a,b')
    assert.deepEqual((await team('claim', sessionId, taskId, '--agent', 'dev')).claimedPaths, ['a', 'b'])
    await team('update', sessionId, taskId, '--agent', 'dev', '--status', 'in_progress')
    await team('post', sessionId, '--from', 'dev', '--to', 'lead', '--text', 'ready')
    await team('handoff', sessionId, taskId, '--from', 'dev', '--to', 'lead', '--summary', 'review', '--ttl-minutes', '3')
    assert.equal((await team('inbox', sessionId, '--agent', 'lead')).activeHandoffs[0].taskId, taskId)
  })

  test('MCP and CLI dispatch local workers, share runs and redact secrets', {
    timeout: 20000, skip: process.platform === 'win32' && 'Executable Node stub requires a POSIX shebang',
  }, async t => {
    const ctx = sandbox(t)
    const binary = path.join(ctx.cwd, 'codex-stub.cjs')
    ctx.env.UNIDOCK_AGENT_CODEX_BIN = binary
    writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const prompt = args.at(-1)
if (args[0] !== 'exec' || !prompt.includes(process.env.UNIDOCK_COLLAB_SESSION)) process.exit(1)
if (prompt.includes('emit fixture')) {
  console.log('${secret}')
} else {
  console.log(prompt)
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'default'
  fs.writeFileSync(args[args.indexOf('-o') + 1], process.env.UNIDOCK_AGENT_ID + ' ' + model)
}
if (prompt.includes('wait for release')) {
  const release = 'release-' + process.env.UNIDOCK_DISPATCH_RUN
  const timer = setInterval(() => { if (fs.existsSync(release)) clearInterval(timer) }, 25)
}
`, { mode: 0o755 })
    const { call, close } = await connect(t, ctx)
    const team = (...args) => ctx.json('team', ...args)
    const { drivers } = await call('team_drivers')
    assert.deepEqual(drivers.map(d => d.host).sort(), ['claude', 'codex', 'gemini', 'opencode'])
    const codex = drivers.find(d => d.host === 'codex')
    assert.ok(codex.available && codex.source === 'env')
    assert.equal(codex.binary, binary)
    assert.deepEqual((await team('drivers')).drivers, drivers)

    const { sessionId } = await call('team_create', { title: 'Dispatch', workspaceId: 'demo', creator: { agentId: 'lead' } })
    const { taskId } = await call('team_task_create', { sessionId, actorId: 'lead', title: 'Review changes' })
    const args = { sessionId, host: 'codex', timeoutSec: 8 }
    const status = async runId => (await call('team_dispatch_status', { sessionId, runId })).run
    async function finished(runId) {
      const deadline = Date.now() + 5000
      let run = await status(runId)
      while (['running', 'cancelling'].includes(run.status) && Date.now() < deadline) {
        await delay(25)
        run = await status(runId)
      }
      return run
    }
    await call('team_dispatch', { ...args, prompt: secret }, 'COLLAB_SECRET_REJECTED')
    await call('team_dispatch', { ...args, background: 'false' }, 'INVALID_ARGUMENTS')
    await call('team_dispatch', { ...args, cwd: path.join(ctx.cwd, 'missing') }, 'DISPATCH_INVALID_CWD')
    const rejected = await ctx.run(['team', 'dispatch', sessionId, '--host', 'codex', '--bg', '--prompt', secret, '--json'], 2)
    assert.equal(JSON.parse(rejected).code, 'COLLAB_SECRET_REJECTED')
    assert.deepEqual((await call('team_dispatch_status', { sessionId })).runs, [])
    const sync = await call('team_dispatch', { ...args, prompt: 'emit fixture', worktree: 'side' }, null, true)
    assert.equal(sync.background, false)
    assert.equal(sync.run.status, 'completed')
    assert.equal(sync.run.cwd, realpathSync(ctx.cwd))
    assert.equal(sync.session.members.find(m => m.agentId === sync.run.agentId).worktree, 'side')
    assert.match(sync.run.summary, /redacted/i)
    assert.match((await status(sync.run.runId)).logTail, /redacted|withheld/i)
    assert.match(sync.session.messages.at(-1).text, /redacted/i)

    const bg = await call('team_dispatch', { ...args, agentId: 'guest', autoJoin: false, background: true, prompt: 'wait for release' })
    assert.equal(bg.background, true)
    const { runId } = bg.run
    assert.equal((await status(runId)).status, 'running')
    assert.ok(!(await call('team_status', { sessionId })).members.some(m => m.agentId === 'guest'))
    assert.equal((await call('team_dispatch_cancel', { sessionId, runId })).cancelled, true)
    assert.equal((await finished(runId)).status, 'cancelled')

    const workDir = path.join(ctx.cwd, 'review worktree')
    mkdirSync(workDir)
    const cliRun = (await team('dispatch', sessionId, '--host', 'codex', '--agent', 'review', '--role', 'reviewer',
      '--task', taskId, '--prompt', 'check scope', '--cwd', workDir, '--model', 'test-model', '--timeout', '8')).run
    assert.equal(cliRun.cwd, workDir)
    assert.equal(cliRun.summary, 'review test-model')
    assert.equal(cliRun.role, 'reviewer')
    const { run: detail } = await team('runs', sessionId, '--run', cliRun.runId)
    assert.ok(detail.logTail.includes(taskId) && detail.logTail.includes('check scope'))
    assert.deepEqual(detail, await status(cliRun.runId))

    const dispatchHeld = () => team('dispatch', sessionId, '--host', 'codex', '--bg', '--prompt', 'wait for release', '--timeout', '8')
    const held = (await dispatchHeld()).run
    assert.equal((await team('cancel', sessionId, held.runId)).cancelled, true)
    assert.equal((await finished(held.runId)).status, 'cancelled')

    // The CLI must return before the worker finishes and still persist its final result.
    const detached = await dispatchHeld()
    assert.equal(detached.background, true)
    assert.equal((await status(detached.run.runId)).status, 'running')
    writeFileSync(path.join(ctx.cwd, 'release-' + detached.run.runId), '')
    assert.equal((await finished(detached.run.runId)).status, 'completed')
    assert.equal((await status(held.runId)).status, 'cancelled')
    const listing = await call('team_dispatch_status', { sessionId })
    assert.equal(listing.runs.length, 5)
    assert.deepEqual(await team('runs', sessionId), listing)

    const pending = await call('team_dispatch', { ...args, background: true, prompt: 'wait for release' })
    await close()
    assert.equal((await team('runs', sessionId, '--run', pending.run.runId)).run.status, 'cancelled')
  })

  test('setup previews are read-only and apply preserves other MCP servers', async t => {
    const { cwd, env, run } = sandbox(t)
    const codex = path.join(env.CODEX_HOME, 'config.toml')
    const claude = path.join(cwd, '.mcp.json')
    await run(['setup', 'codex'])
    await run(['setup', 'claude', '--dry-run'])
    assert.ok(!existsSync(codex) && !existsSync(claude))
    mkdirSync(env.CODEX_HOME)
    const original = '[mcp_servers.other]\ncommand = "other"\n'
    writeFileSync(codex, original)
    const config = { other: true, mcpServers: { existing: { command: 'keep' } } }
    const oldConfig = JSON.stringify(config, null, 4)
    writeFileSync(claude, oldConfig)
    for (const client of ['codex', 'claude']) {
      await run(['setup', client, '--apply'])
      assert.match(await run(['setup', client, '--apply']), /Already configured/)
    }
    assert.ok(readFileSync(codex, 'utf8').startsWith(original))
    assert.match(readFileSync(codex, 'utf8'), /\[mcp_servers\.unidock\]/)
    config.mcpServers.unidock = { command: 'unidock', args: ['mcp'] }
    assert.deepEqual(JSON.parse(readFileSync(claude)), config)
    assert.ok(readFileSync(claude, 'utf8').endsWith(oldConfig.slice(oldConfig.indexOf('"existing"'))))
    for (const [client, file, custom] of [
      ['codex', codex, '[mcp_servers.unidock]\ncommand="custom"'],
      ['claude', claude, '{"mcpServers":{"unidock":{"command":"custom"}}}'],
      ['claude', claude, '{"mcpServers":{}, "mcpServers":{}}'],
    ]) {
      writeFileSync(file, custom)
      await run(['setup', client, '--apply'], 2)
      assert.equal(readFileSync(file, 'utf8'), custom)
    }
  })

  for (const { client, dir, variable, name, key, server, conflicts } of [
    {
      client: 'cursor', dir: '.cursor', variable: 'CURSOR_HOME', name: 'mcp.json', key: 'mcpServers',
      server: { command: 'unidock', args: ['mcp'] },
      conflicts: [{ command: 'custom' }, { args: ['other'] }],
    },
    {
      client: 'opencode', dir: '.config/opencode', variable: 'OPENCODE_CONFIG_DIR', name: 'opencode.json', key: 'mcp',
      server: { type: 'local', command: ['unidock', 'mcp'], enabled: true },
      conflicts: [{ type: 'remote' }, { command: ['mcp', 'unidock'] }, { enabled: false }, { enabled: undefined }],
    },
  ]) {
    test('setup ' + client + ' previews without writes, creates the default config and is idempotent', async t => {
      const { cwd, json } = sandbox(t)
      const file = path.join(cwd, dir, name)
      const config = { [key]: { unidock: server } }
      const preview = JSON.stringify(config, null, 2)
      assert.deepEqual(await json('setup', client), { file, changed: true, applied: false, preview })
      assert.ok(!existsSync(path.dirname(file)))
      assert.deepEqual(await json('setup', client, '--apply'), { file, changed: true, applied: true, preview })
      assert.deepEqual(JSON.parse(readFileSync(file)), config)
      assert.deepEqual(await json('setup', client, '--apply'), { file, changed: false, applied: false, preview: '' })
    })

    test('setup ' + client + ' honors ' + variable + ' and preserves unrelated JSON bytes', async t => {
      const { cwd, env, json } = sandbox(t)
      env[variable] = path.join(cwd, 'custom config')
      mkdirSync(env[variable])
      const file = path.join(env[variable], name)
      const prefix = '{\r\n  "id": 9007199254740993,\r\n  "' + key + '" : {'
      const suffix = '\r\n    "other" : {"command":"k\\u0065ep"}\r\n  }, "theme": "深色"\r\n}\r\n'
      writeFileSync(file, prefix + suffix)
      assert.equal((await json('setup', client, '--dry-run')).file, file)
      assert.equal(readFileSync(file, 'utf8'), prefix + suffix)
      assert.ok((await json('setup', client, '--apply')).applied)
      const expected = prefix + '"unidock":' + JSON.stringify(server) + ',' + suffix
      assert.equal(readFileSync(file, 'utf8'), expected)
      assert.equal((await json('setup', client, '--apply')).changed, false)
      assert.equal(readFileSync(file, 'utf8'), expected)
      assert.ok(!existsSync(path.join(cwd, dir)))
    })

    test('setup ' + client + ' refuses ambiguous or conflicting entries without overwriting them', async t => {
      const { cwd, run } = sandbox(t)
      const file = path.join(cwd, dir, name)
      mkdirSync(path.dirname(file), { recursive: true })
      for (const source of [
        '{"' + key + '":{},"' + key + '":{}}',
        JSON.stringify({ [key]: [] }),
        ...conflicts.map(fields => JSON.stringify({ [key]: { unidock: { ...server, ...fields } } })),
      ]) {
        writeFileSync(file, source)
        assert.equal(JSON.parse(await run(['setup', client, '--apply', '--json'], 2)).code, 'CONFIG_CONFLICT')
        assert.equal(readFileSync(file, 'utf8'), source)
      }
    })
  }

  test('setup refuses config symlinks both individually and in all', async t => {
    const { cwd, env, run, json } = sandbox(t)
    const target = path.join(cwd, 'target')
    writeFileSync(target, '{}')
    const files = {
      codex: path.join(env.CODEX_HOME, 'config.toml'),
      claude: path.join(cwd, '.mcp.json'),
      cursor: path.join(cwd, '.cursor', 'mcp.json'),
      opencode: path.join(cwd, '.config', 'opencode', 'opencode.json'),
    }
    for (const [client, file] of Object.entries(files)) {
      mkdirSync(path.dirname(file), { recursive: true })
      try { symlinkSync(target, file) } catch (err) {
        if (process.platform === 'win32' && err.code === 'EPERM') return t.skip('File symlinks require additional privileges')
        throw err
      }
      assert.equal(JSON.parse(await run(['setup', client, '--apply', '--json'], 2)).code, 'CONFIG_CONFLICT')
    }
    assert.equal(readFileSync(target, 'utf8'), '{}')
    rmSync(target)
    const result = await json('setup', 'all', '--apply')
    assert.deepEqual(result.results, Object.keys(files).map(client => ({ client, error: 'CONFIG_CONFLICT' })))
    assert.equal(result.changed, false)
    assert.equal(result.applied, false)
    for (const file of Object.values(files)) assert.equal(readlinkSync(file), target)
    assert.ok(!existsSync(target))
  })

  test('setup all defaults to Codex and Claude only when no host is detected', async t => {
    const { cwd, env, json } = sandbox(t)
    const preview = await json('setup', 'all')
    assert.equal(preview.client, 'all')
    assert.deepEqual(preview.results.map(r => r.client), ['codex', 'claude'])
    assert.ok(preview.changed && !preview.applied)
    for (const r of preview.results) assert.ok(r.changed && !r.applied && preview.preview.includes(r.preview))
    assert.deepEqual(readdirSync(cwd), [])

    env.CURSOR_HOME = path.join(cwd, 'editor')
    mkdirSync(env.CURSOR_HOME)
    const applied = await json('setup', 'all', '--apply')
    assert.deepEqual(applied.results.map(r => r.client), ['cursor'])
    assert.ok(applied.changed && applied.applied && existsSync(path.join(env.CURSOR_HOME, 'mcp.json')))
    assert.deepEqual(readdirSync(cwd), ['editor'])
    const again = await json('setup', 'all', '--apply')
    assert.ok(!again.changed && !again.applied)
    assert.equal(again.preview, '')
  })

  test('setup all preserves other servers and continues past an individual conflict', async t => {
    const { cwd, env, json } = sandbox(t)
    env.OPENCODE_CONFIG_DIR = path.join(cwd, 'custom-opencode')
    const files = [
      [path.join(env.CODEX_HOME, 'config.toml'), '[mcp_servers.other]\ncommand = "keep"\n'],
      [path.join(cwd, '.mcp.json'), '{"mcpServers":{"existing":{"command":"keep"}}}'],
      [path.join(cwd, '.cursor', 'mcp.json'), '{"mcpServers":{"unidock":{"command":"custom"}}}'],
      [path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json'), '{"mcp":{"existing":{"command":["keep"]}}}'],
    ]
    for (const [file, source] of files) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, source)
    }
    const preview = await json('setup', 'all', '--dry-run')
    assert.deepEqual(preview.results.map(r => r.client), ['codex', 'claude', 'cursor', 'opencode'])
    assert.deepEqual(preview.results[2], { client: 'cursor', error: 'CONFIG_CONFLICT' })
    assert.ok(preview.changed && !preview.applied)
    for (const [file, source] of files) assert.equal(readFileSync(file, 'utf8'), source)
    const result = await json('setup', 'all', '--apply')
    assert.ok(result.changed && result.applied)
    assert.deepEqual(result.results[2], preview.results[2])
    assert.deepEqual(result.results.filter(r => r.applied).map(r => r.client), ['codex', 'claude', 'opencode'])
    const [codex, claude, cursor, opencode] = files.map(([file]) => readFileSync(file, 'utf8'))
    assert.ok(codex.startsWith(files[0][1]) && codex.includes('[mcp_servers.unidock]'))
    assert.equal(JSON.parse(claude).mcpServers.existing.command, 'keep')
    assert.equal(cursor, files[2][1])
    assert.deepEqual(JSON.parse(opencode).mcp.existing.command, ['keep'])
    const again = await json('setup', 'all', '--apply')
    assert.ok(!again.changed && !again.applied)
    assert.deepEqual(again.results[2], preview.results[2])
  })

  test('D: offline tarball and standalone CLI without a repository or DSH', { timeout: 60000 }, async t => {
    const ctx = sandbox(t)
    const out = path.join(ctx.cwd, 'standalone')
    const built = JSON.parse(await ctx.run(['--out', out, '--verify'], 0, packager))
    assert.ok(built.verified && existsSync(built.tarball))
    const pkg = JSON.parse(readFileSync(path.join(out, 'package.json')))
    assert.deepEqual(pkg.dependencies, { yaml: '^2.9.1' })
    assert.equal(pkg.peerDependencies, undefined)
    assert.doesNotMatch(
      JSON.stringify({ dependencies: pkg.dependencies, optionalDependencies: pkg.optionalDependencies, bundleDependencies: pkg.bundleDependencies }),
      /@deepseek-ai|dsh-remote/,
    )
    assert.deepEqual(readdirSync(path.join(out, 'node_modules')), ['yaml'])
    const standalone = path.join(out, pkg.bin.unidock)
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
    assert.equal(await ctx.run(['--version'], 0, standalone), version)
    assert.match(await ctx.run(['doctor'], 0, standalone), /Team sessions: 0/)
    const { call } = await connect(t, ctx, standalone)
    assert.deepEqual(await call('team_list'), { sessions: [] })
    assert.ok((await call('team_drivers')).drivers.some(driver => driver.host === 'codex'))
  })
})

function sshSandbox(t) {
  const { cwd, run, json, env } = sandbox(t)
  writeFileSync(path.join(cwd, 'unidock.yaml'), JSON.stringify({
    apiVersion: 'unidock/v1', kind: 'AgentBundle', metadata: { name: 'sample', version: '1.0.0' },
    source: { project: 'sample', vcs: 'none' }, runtime: { kind: 'host', os: 'linux', arch: 'amd64' },
    recipes: [{ id: 'check', kind: 'test', argv: ['sh', 'check.sh'] }],
  }))
  const ssh = path.join(cwd, 'ssh')
  env.PATH = cwd + ':' + env.PATH
  writeFileSync(ssh, `#!/bin/sh
case "$*" in
  *"-lc "*) echo "platform Linux x86_64"; echo unidock-end ;;
  *) export SSH_CONNECTION="127.0.0.1 1234 127.0.0.1 22"; exec /bin/sh -s ;;
esac
`, { mode: 0o700 })
  return { cwd, run, json, ssh }
}

test('SSH plans are single use across CLI processes and status reads are offline', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { cwd, run, json, ssh } = sshSandbox(t)
  writeFileSync(path.join(cwd, 'check.sh'), 'echo once >> ran; echo ' + secret + ' >&2')
  const args = ['run', (await json('pack')).outDir, '--target', 'dev', '--source', cwd, '--recipe', 'check']
  const { recipe } = await json(...args, '--plan-ssh')
  assert.equal(recipe.status, 'PLANNED')
  assert.ok(!existsSync(path.join(cwd, 'ran')))
  const submit = [...args, '--confirm-recipe', '--ssh-plan', recipe.planId]
  const result = await Promise.allSettled([run(submit), run(submit)])
  assert.equal(result.filter(r => r.status === 'fulfilled' && r.value.includes('VERIFIED')).length, 1)
  assert.match(String(result.find(r => r.status === 'rejected').reason), /BUNDLE_PLAN_INVALID/)
  assert.equal(readFileSync(path.join(cwd, 'ran'), 'utf8').trim(), 'once')
  writeFileSync(ssh, '#!/bin/sh\nexit 255')
  assert.equal((await json('recipe-status', recipe.planId)).status, 'VERIFIED')
})

test('SSH artifact errors preserve the task result in CLI JSON and offline receipts', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { cwd, run, json } = sshSandbox(t)
  writeFileSync(path.join(cwd, 'check.sh'), 'echo ok > report')
  const args = ['run', (await json('pack')).outDir, '--target', 'dev', '--source', cwd,
    '--recipe', 'check', '--background', '--artifact', 'report']
  const { recipe } = await json(...args, '--plan-ssh')
  await json(...args, '--confirm-recipe', '--ssh-plan', recipe.planId)
  const query = ['recipe-status', recipe.planId]
  for (let i = 0; i < 20; i++) {
    const result = await json(...query, '--remote')
    if (result.status === 'VERIFIED') break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const error = JSON.parse(await run([...query, '--remote', '--out', path.join(cwd, 'missing', 'report'), '--json'], 6))
  assert.equal(error.code, 'ENOENT')
  assert.equal(error.status, 'VERIFIED')
  assert.equal(error.exitCode, 0)
  assert.equal(error.artifact.saved, false)
  assert.equal((await json(...query)).status, 'VERIFIED')
})
