import { createCollabDispatcher } from '../../../lib/engine/collab/dispatch.js'
import { createCollabStore } from '../../../lib/engine/collab/session.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createTaskHandoffStore } from '../../../lib/engine/core/task-ref.js'
import { connect, sandbox, secret } from './fixture.js'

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
  process.stdout.write('${secret}' + 'x'.repeat(3990))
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
    const redacted = await status(sync.run.runId)
    assert.match(redacted.logTail, /redacted|withheld/i)
    assert.equal(redacted.logTailRedacted, true)
    assert.deepEqual((await team('runs', sessionId, '--run', sync.run.runId)).run, redacted)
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
})
