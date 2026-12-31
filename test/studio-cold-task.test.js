import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStudio } from '../lib/studio.js'
import { StudioFlows } from '../lib/studio-flows.js'
import { studioTasks, taskIdentity } from '../lib/studio-tasks.js'
import { attachWorkspaceDescriptor } from '../lib/adapters/dsh/binding.js'

function fixture(t, kind = 'ssh') {
  const home = mkdtempSync(join(tmpdir(), 'cold-task-'))
  const calls = { stat: [], activate: [], binding: [], worker: [], writes: [] }
  const agents = new Map(), headers = {}, targets = {}, bindings = {}
  const state = { policy: 'workspace-write', official: false }
  const jobs = new Map()
  const pool = { platform: 'linux', async exec(command, { stdin }) {
    const request = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
    calls.worker.push(request)
    const job = jobs.get(request.id)
    assert.ok(job)
    return { code: 0, stdout: JSON.stringify({ ok: true, ...(request.op === 'ctestReview' ? { job } : job) }) }
  } }
  for (const id of ['owner', 'builder']) {
    headers[id] = { id, cwd: join(home, 'mirror-' + id) }
    const binding = bindings[id] = { bound: true, host: id, username: 'test', alias: '', port: 22, ws: '/project', pool }
    const descriptor = attachWorkspaceDescriptor(binding, { sessionId: id })
    targets[id] = taskIdentity(id, { ...descriptor, scope: descriptor.legacyScope, policy: state.policy })
  }

  // Persist an earlier run. The next Studio instance starts with no live agents.
  const index = studioTasks(home, true)
  let row
  if (kind === 'flow') {
    const manager = new StudioFlows(home, () => assert.fail('unexpected dispatch'), index.recordFlow)
    const flow = manager.start({ owner: 'owner', identity: targets.owner, minutes: 0,
      steps: [{ ...targets.builder, name: 'build', command: 'never-dispatch', dependsOn: [] }] })
    const step = flow.steps[0]
    step.status = flow.state = 'succeeded'
    manager.save(flow)
    manager.close()
    jobs.set(step.id, { id: step.id, kind: 'task', status: 'succeeded', chunk: 'original-step' })
    row = index.get(flow.runId)
  } else {
    const digest = 'f'.repeat(64), id = 'a'.repeat(32)
    const saved = { id, kind: 'task', status: 'succeeded',
      ...(kind === 'ctest' ? { ctest: { digest } } : { submissionDigest: digest }) }
    jobs.set(id, saved)
    row = index.observe(index.begin(kind, targets.owner, id, digest), saved)
  }
  index.close()
  const services = {
    workspaceRegistry: { archivedSessionIds: [] },
    sessionPersistence: { async stat(id) { calls.stat.push(id); return { header: headers[id] } } },
    sessionController: {
      async resolveAgent(id) {
        calls.activate.push(id)
        await state.beforePublish?.(id)
        const agent = { session: { id, header: headers[id] } }
        if (!state.suppress) agents.set(id, agent)
        return state.override || { agent }
      },
      prompt() { calls.writes.push('prompt') },
      create() { calls.writes.push('create') },
    },
  }
  let close
  const studio = createStudio({
    home, unidockHome: join(home, 'unidock'), audit() {},
    ctx: { effect(fn) { close = fn() }, get(name) { return services[name] } },
    getAgent: id => agents.get(id), mode: () => state.policy, official: () => state.official,
    bindingForSession: async id => { calls.binding.push(id); return bindings[id] },
    storedTaskTarget(id, cwd) { return cwd === join(home, 'mirror-' + id) ? targets[id] : undefined },
    readBody: req => req.body, parseJsonObject: JSON.parse,
    sendJson: (_res, code, value) => ({ code, ...value }),
  })
  t.after(() => {
    close()
    rmSync(home, { recursive: true, force: true })
    assert.deepEqual(calls.writes, [])
    assert.ok(calls.worker.every(({ op }) => op === 'log' || op === 'ctestReview'))
  })
  const request = (op, fields = {}) => studio.route.handler({
    method: 'POST', headers: { 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId: 'owner', scope: row.scope, runId: row.runId, op, ...fields }),
  }, {})
  const list = () => request('taskIndex', { sessionIds: ['other', 'builder', 'owner', 'owner'] })
  return { row, calls, jobs, state, services, bindings, headers, list, request }
}

test('a cold index inspects only requested stored sessions with runs and discloses no live state', async t => {
  const { calls, row, request, list } = fixture(t)
  assert.deepEqual((await request('taskIndex', { sessionIds: ['builder'] })).tasks, [])
  const { tasks } = await list()
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].runId, row.runId)
  assert.equal(tasks[0].access, 'available')
  assert.equal(tasks[0].status, 'unknown')
  assert.equal(tasks[0].checkedAt, null)
  assert.deepEqual(tasks[0].events, [])
  assert.doesNotMatch(JSON.stringify(tasks), /mirror-|digest|succeeded|command|steps/)
  for (const change of [{ sessionId: 'builder' }, { scope: 'other' }, { runId: 'other' }, { id: 'other' },
    { op: 'taskStepLog', id: row.jobId }, { op: 'log', id: 'other' }, { op: 'ctestReview', id: row.jobId }]) {
    assert.equal((await request('taskDetail', change)).code, 409)
  }
  for (const op of ['info', 'launch', 'cancel', 'log']) {
    assert.equal((await request(op, { id: row.jobId, confirmed: true, runId: null })).code, 403)
  }
  assert.deepEqual(calls, { stat: ['owner'], activate: [], binding: [], worker: [], writes: [] })
})

test('two cold readers share one official activation and read only the original SSH job', async t => {
  const { calls, row, request, state } = fixture(t)
  const gate = Promise.withResolvers()
  state.beforePublish = () => gate.promise
  const reads = Promise.all([request('taskDetail'), request('taskDetail')])
  await new Promise(resolve => setImmediate(resolve))
  gate.resolve()
  for (const result of await reads) {
    assert.equal(result.code, 200, result.error)
    assert.equal(result.task.status, 'succeeded')
    assert.equal(result.task.runId, row.runId)
  }
  assert.deepEqual(calls.activate, ['owner'])
  assert.equal(calls.worker.length, 2)
  assert.ok(calls.worker.every(req => req.op === 'log' && req.metadataOnly && req.id === row.jobId))
})

test('unverified, archived and unavailable persisted sessions never trigger activation', async t => {
  for (const modify of [
    ({ services }) => { delete services.sessionController },
    ({ services }) => { delete services.sessionPersistence },
    ({ services }) => { services.workspaceRegistry.archivedSessionIds.push('owner') },
    ({ services }) => { services.workspaceRegistry.archivedSessionIds = new Set(['owner']) },
    ({ headers }) => { headers.owner.id = 'other' },
    ({ headers }) => { headers.owner.cwd = '/local/project' },
    ({ headers }) => { headers.owner.origin = 'subagent' },
  ]) {
    const f = fixture(t)
    modify(f)
    assert.deepEqual((await f.list()).tasks, [])
    assert.equal((await f.request('taskDetail')).ok, false)
    assert.deepEqual(f.calls.activate, [])
    assert.deepEqual(f.calls.worker, [])
  }
})

test('a persisted header cannot replace live permission, ownership or binding checks', async t => {
  for (const modify of [
    ({ state }) => { state.official = true },
    ({ state }) => { state.policy = 'read-only' },
    ({ state }) => { state.policy = 'danger-full-access' },
    ({ state }) => { state.suppress = true },
    ({ state }) => { state.override = { agent: { session: { id: 'builder' } } } },
    ({ state }) => { state.override = { error: new Error('unavailable') } },
    ({ bindings }) => { bindings.owner.ws = '/rebound' },
  ]) {
    const f = fixture(t)
    modify(f)
    assert.equal((await f.request('taskDetail')).ok, false)
    assert.deepEqual(f.calls.activate, ['owner'])
    assert.deepEqual(f.calls.worker, [])
  }
})

test('a cold CTest review and a cross-session step open only their pinned runs', async t => {
  const check = fixture(t, 'ctest')
  const result = await check.request('ctestReview', { id: check.row.jobId })
  assert.equal(result.job.id, check.row.jobId)
  assert.deepEqual(check.calls.activate, ['owner'])
  assert.equal(check.calls.worker[0].op, 'ctestReview')
  const { row, calls, request, jobs, list } = fixture(t, 'flow')
  const id = row.steps[0].id
  assert.equal((await list()).tasks[0].steps, undefined)
  assert.equal((await request('taskStepLog', { id: 'wrong' })).code, 409)
  assert.deepEqual(calls.activate, [])
  assert.equal((await request('taskStepLog', { id })).chunk, 'original-step')
  assert.deepEqual(calls.activate, ['owner', 'builder'])
  assert.equal((await request('taskDetail')).task.steps[0].id, id)
  assert.equal(calls.worker.length, 1)
  delete jobs.get(id).kind
  assert.equal((await request('taskStepLog', { id })).code, 409)
})
