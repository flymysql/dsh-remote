import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStudio } from '../lib/studio.js'
import { StudioFlows } from '../lib/studio-flows.js'

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'studio-flow-read-'))
  const calls = [], jobs = new Map(), agents = {}, bindings = {}
  for (const id of ['owner', 'builder', 'other']) {
    // Even a second session pointing at the same checkout is not the owner.
    agents[id] = { session: { id }, policy: 'workspace-write' }
    const pool = {
      platform: 'linux',
      async exec(_, { stdin }) {
        const req = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
        calls.push({ sessionId: id, ...req })
        if (req.op === 'launch') {
          assert.ok(!jobs.has(req.jobId), 'a read must not submit a job again')
          jobs.set(req.jobId, { kind: 'task', id: req.jobId, status: 'succeeded', exitCode: 0,
            sessionId: id, scope: req.scope })
        } else assert.equal(req.op, 'log')
        const job = jobs.get(req.id || req.jobId)
        assert.equal(job.sessionId, id)
        assert.equal(job.scope, req.scope)
        const text = req.op === 'log' && !req.metadataOnly ? id + '/' + job.id : ''
        return { code: 0, stdout: JSON.stringify({ ok: true, ...job,
          chunk: Buffer.from(text).toString('base64'), offset: text.length }) }
      },
    }
    bindings[id] = { bound: true, host: id === 'builder' ? 'build' : 'dev',
      ws: '/src/app', username: 'dev', port: 22, pool }
  }

  // startFlow dispatches asynchronously. Await its real tick, and advance only
  // this fixture's plan when testing the next scheduled attempt.
  const tick = StudioFlows.prototype.tick
  let manager, settled, close, studio
  t.mock.method(StudioFlows.prototype, 'tick', function () {
    manager = this
    settled = tick.call(this)
    return settled
  })
  const open = () => {
    close?.()
    studio = createStudio({
      ctx: { effect(fn) { close = fn() } }, home, unidockHome: join(home, '.unidock'),
      getAgent: id => agents[id], listAgents: () => Object.values(agents),
      official: a => !!a.official, mode: a => a.policy, bindingForSession: async id => bindings[id],
      audit() {}, readBody: req => req.body, parseJsonObject: JSON.parse,
      sendJson: (_, status, body) => ({ ...body, http: status }),
    })
  }
  t.after(() => {
    close?.()
    rmSync(home, { recursive: true, force: true })
  })
  open()
  const http = (op, data) => studio.route.handler({
    method: 'POST', headers: { 'x-dsh-studio': '2' }, body: JSON.stringify({ op, ...data }),
  }, {})
  const owner = { sessionId: 'owner', scope: (await http('info', { sessionId: 'owner' })).scope }
  const request = (op, data) => http(op, { ...owner, ...data })
  const index = async (...sessionIds) => {
    const result = await http('taskIndex', { sessionIds })
    assert.equal(result.http, 200, result.error)
    assert.equal(result.version, 1)
    return result.tasks
  }
  const plan = await request('plan', { minutes: 5, steps: [
    { name: 'build', command: 'private-build-command', sessionId: 'builder' },
    { name: 'verify', command: 'private-test-command', dependsOn: ['build'] },
  ] })
  assert.equal(plan.http, 200, plan.error)
  const started = await request('startFlow', { token: plan.token, confirmed: true })
  assert.equal(started.http, 200, started.error)
  await settled
  const snapshot = () => {
    const [flow] = manager.list('owner')
    assert.equal(flow.state, 'succeeded', flow.error)
    return { runId: flow.runId, taskId: flow.id, steps: flow.steps.map(s => s.id) }
  }
  const first = snapshot()
  const repeat = async () => {
    const [flow] = manager.list('owner')
    flow.next = 1
    await manager.tick()
    return snapshot()
  }
  const launched = () => calls.filter(c => c.op === 'launch').map(c => c.jobId)
  assert.deepEqual(launched(), first.steps)
  return { open, request, http, index, first, repeat, calls, launched, agents, bindings, jobs }
}

function logText(response) {
  assert.equal(response.http, 200, response.error)
  return Buffer.from(response.chunk, 'base64').toString()
}

test('Studio indexes only the owning session and opens the original cross-session step without dispatch', async t => {
  const { index, first, request, calls, launched } = await fixture(t)
  const { taskId, runId, steps } = first
  assert.deepEqual(await index('other', 'builder'), [])
  const rows = await index('owner', 'owner', 'other')
  assert.equal(rows.length, 1)
  assert.equal(calls.length, 2, 'the home list is local')
  assert.equal(rows[0].kind, 'flow')
  assert.equal(rows[0].sessionId, 'owner')
  assert.equal(rows[0].taskId, taskId)
  assert.equal(rows[0].runId, runId)
  assert.equal(rows[0].status, 'succeeded')
  assert.deepEqual(rows[0].steps.map(s => s.id), steps)
  const detail = await request('taskDetail', { runId })
  assert.equal(detail.http, 200, detail.error)
  assert.equal(detail.task.runId, runId)
  assert.deepEqual(detail.task.steps.map(s => s.id), steps)
  assert.doesNotMatch(JSON.stringify([rows, detail]), /private-(build|test)-command|"command"|"token"|"chunk"/)
  const read = () => request('taskStepLog', { runId, id: steps[0], offset: 0, tail: true })
  for (const result of await Promise.all([read(), read()])) {
    assert.equal(logText(result), 'builder/' + steps[0])
  }
  assert.deepEqual(launched(), steps)
})

test('another active session cannot use a known run or substitute its own scope to read a step', async t => {
  const { first, request, http, calls } = await fixture(t)
  for (const sessionId of ['other', 'builder']) {
    const { scope } = await http('info', { sessionId })
    const args = { sessionId, scope, runId: first.runId }
    for (const result of [await request('taskDetail', args), await request('taskStepLog', { ...args, id: first.steps[0] })]) {
      assert.equal(result.ok, false)
      assert.equal(result.task, undefined)
      assert.equal(result.chunk, undefined)
    }
  }
  assert.equal(calls.length, 2, 'denied reads do not contact SSH')
})

test('Studio checks current owner and step bindings and permission presets before serving logs', async t => {
  const { first, request, bindings, agents, calls, index } = await fixture(t)
  const data = { runId: first.runId, id: first.steps[0] }
  for (const id of ['owner', 'builder']) {
    for (const [target, key, value, expected] of [
      [bindings[id], 'ws', '/src/other', 409],
      [agents[id], 'policy', 'danger-full-access', 403],
      [agents[id], 'policy', 'read-only', 403],
    ]) {
      const before = target[key]
      target[key] = value
      if (id === 'owner' && key === 'policy') {
        const [denied] = await index('owner')
        assert.equal(denied.access, 'denied')
        assert.equal(denied.status, 'unknown')
        assert.equal(denied.steps, undefined)
        assert.deepEqual(denied.events, [])
      }
      for (const op of ['taskDetail', 'taskStepLog']) {
        const result = await request(op, op === 'taskDetail' ? { runId: data.runId } : data)
        assert.equal(result.http, expected, id + ' ' + key + ' ' + result.error)
        assert.equal(result.chunk, undefined)
        assert.equal(result.task, undefined)
      }
      target[key] = before
    }
  }
  assert.equal(calls.length, 2)
  assert.equal(logText(await request('taskStepLog', data)), 'builder/' + data.id)
})

test('a repeat preserves old step logs across restart and cannot exchange step ids between runs', async t => {
  const { first, repeat, open, request, index, launched, calls } = await fixture(t)
  const second = await repeat()
  assert.equal(first.taskId, second.taskId)
  assert.notEqual(first.runId, second.runId)
  assert.equal(new Set([...first.steps, ...second.steps]).size, 4)
  open()
  const rows = await index('owner')
  assert.equal(rows.length, 2)
  for (const [run, other] of [[first, second], [second, first]]) {
    assert.deepEqual(rows.find(r => r.runId === run.runId).steps.map(s => s.id), run.steps)
    const detail = await request('taskDetail', { runId: run.runId })
    assert.equal(detail.http, 200, detail.error)
    assert.deepEqual(detail.task.steps.map(s => s.id), run.steps)
    const start = calls.length
    const swapped = await request('taskStepLog', { runId: run.runId, id: other.steps[0] })
    assert.equal(swapped.ok, false)
    assert.equal(swapped.chunk, undefined)
    assert.equal(calls.length, start)
    const actual = await request('taskStepLog', { runId: run.runId, id: run.steps[0] })
    assert.equal(logText(actual), 'builder/' + run.steps[0])
  }
  const removed = await request('deleteFlow', { id: first.taskId, confirmed: true })
  assert.equal(removed.http, 200, removed.error)
  assert.deepEqual(await index('owner'), [])
  open()
  assert.deepEqual(await index('owner'), [])
  const start = calls.length
  for (const { runId, steps } of [first, second]) {
    assert.equal((await request('taskDetail', { runId })).ok, false)
    assert.equal((await request('taskStepLog', { runId, id: steps[0] })).ok, false)
  }
  assert.equal(calls.length, start)
  assert.deepEqual(launched(), [...first.steps, ...second.steps])
})

test('an archived step rejects a substituted worker id, service, CTest or container response', async t => {
  const { first, repeat, jobs, request, launched } = await fixture(t)
  const second = await repeat()
  const id = first.steps[0]
  const original = jobs.get(id)
  for (const substitution of [{ id: second.steps[0] }, { kind: 'service' }, { ctest: {} }, { containerId: 'other' }]) {
    jobs.set(id, { ...original, ...substitution })
    const response = await request('taskStepLog', { runId: first.runId, id })
    assert.equal(response.http, 409)
    assert.equal(response.chunk, undefined)
  }
  assert.deepEqual(launched(), [...first.steps, ...second.steps])
})

test('a late log response is discarded if either the owner or the step moved during the read', async t => {
  const { first, request, bindings, agents, launched } = await fixture(t)
  const args = { runId: first.runId, id: first.steps[0] }
  const { pool } = bindings.builder
  const exec = pool.exec
  for (const [target, key, value, code] of [
    [agents.owner, 'policy', 'read-only', 403],
    [bindings.builder, 'ws', '/src/rebound', 409],
  ]) {
    const old = target[key]
    pool.exec = async (...params) => {
      const result = await exec(...params)
      target[key] = value
      return result
    }
    const result = await request('taskStepLog', args)
    assert.equal(result.http, code)
    assert.equal(result.chunk, undefined)
    target[key] = old
  }
  assert.deepEqual(launched(), first.steps)
})

test('the original workflow cannot be copied, read or deleted via a rebound owner', async t => {
  const { first, request, bindings, calls } = await fixture(t)
  const start = calls.length
  bindings.owner.ws = '/src/elsewhere'
  const { scope } = await request('info', {})
  const { flows } = await request('flows', { scope })
  assert.deepEqual(flows[0].steps, [])
  assert.equal(flows[0].targetChanged, true)
  assert.doesNotMatch(JSON.stringify(flows), /private-build-command/)
  assert.equal((await request('flowLog', { scope, id: first.steps[0] })).http, 409)
  assert.equal((await request('deleteFlow', { scope, id: first.taskId, confirmed: true })).http, 409)
  assert.equal((await request('stopFlow', { scope, id: first.taskId, confirmed: true })).http, 200)
  assert.equal(calls.length, start)
})
