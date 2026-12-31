import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StudioFlows, planFlow } from '../lib/studio-flows.js'

function fixture(t, run, observe) {
  const home = mkdtempSync(join(tmpdir(), 'flow-runs-'))
  const targets = {}
  for (const sessionId of ['owner', 'build', 'test']) {
    targets[sessionId] = { sessionId, scope: 'scope-' + sessionId, policy: 'workspace-write',
      workspaceId: 'ws-' + sessionId, targetRevision: 'rev-' + sessionId }
  }
  const calls = [], events = []
  const file = id => join(home, 'studio-flows', id + '.json')
  const resolve = async sessionId => ({
    ...targets[sessionId], binding: { host: sessionId, ws: '/src' },
    run(request) {
      calls.push({ sessionId, ...request })
      return run ? run(request) : { status: 'succeeded', exitCode: 0 }
    },
  })
  const open = () => {
    const manager = new StudioFlows(home, resolve, (snapshot, options) => {
      const path = file(snapshot.id)
      const disk = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
      events.push({ snapshot, options, disk })
      observe?.(snapshot, options)
    })
    clearInterval(manager.timer)
    t.after(() => manager.close())
    return manager
  }
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const plan = async () => {
    const fake = { scope: 'fake', workspaceId: 'fake', targetRevision: 'fake', policy: 'fake', id: 'fake', status: 'succeeded' }
    const planned = await planFlow({ identity: fake, owner: 'fake', runId: 'fake', minutes: 5, steps: [
      { ...fake, name: 'build', sessionId: 'build', command: 'make' },
      { ...fake, name: 'test', sessionId: 'test', command: 'make test', dependsOn: ['build'] },
    ] }, 'owner', resolve)
    assert.equal(planned.identity, undefined)
    return { ...planned, identity: { ...targets.owner } }
  }
  return { targets, calls, events, open, plan, file }
}

const ids = flow => [flow.id, flow.runId, ...flow.steps.map(step => step.id)]

test('flow projections follow durable saves and pin independent attempts and step targets', async t => {
  const { targets, calls, events, open, plan } = fixture(t)
  const first = open()
  const before = Date.now()
  const flow = first.start(await plan())
  const original = ids(flow)
  assert.equal(new Set(original).size, 4)
  for (const id of original) assert.match(id, /^[a-f0-9-]{36}$/)
  assert.ok(flow.runAt >= before && flow.runAt <= Date.now())
  assert.equal(flow.runAt, flow.started)
  assert.equal(flow.owner, 'owner')
  assert.deepEqual(flow.identity, targets.owner)
  for (const step of flow.steps) {
    const { sessionId, scope, workspaceId, targetRevision, policy } = step
    assert.deepEqual({ sessionId, scope, workspaceId, targetRevision, policy }, targets[step.name])
    assert.equal(step.status, 'queued')
  }
  assert.equal(events.length, 1)
  await first.tick()
  assert.equal(flow.state, 'succeeded')
  assert.ok(flow.next > Date.now())
  first.close()

  const second = open()
  const [loaded] = second.list('owner')
  assert.deepEqual(ids(loaded), original)
  assert.equal(loaded.runAt, flow.runAt)
  loaded.next = 1
  await second.tick()
  const repeat = ids(loaded)
  assert.equal(repeat[0], original[0])
  assert.equal(new Set([...original, ...repeat]).size, 7)
  assert.deepEqual(calls.map(req => req.jobId), [...original.slice(2), ...repeat.slice(2)])
  for (const attempt of [original, repeat]) {
    const history = events.filter(e => e.snapshot.runId === attempt[1]).map(e => e.snapshot)
    assert.deepEqual(history[0].steps.map(step => step.status), ['queued', 'queued'])
    assert.equal(history.at(-1).state, 'succeeded')
    for (const row of history) assert.deepEqual(ids(row), attempt)
    for (const i of [0, 1]) assert.ok(history.some(row => row.steps[i].status === 'submitting'))
  }
  for (const event of events) assert.deepEqual(event.snapshot, event.disk)
  second.change('owner', loaded.id, true)
  const deleted = events.at(-1)
  assert.deepEqual(deleted.options, { deleted: true })
  assert.equal(deleted.disk, null)
  assert.deepEqual(ids(deleted.snapshot), repeat)
})

test('a throwing index cannot change a job, duplicate a lost submission or prevent deletion', async t => {
  const { calls, events, open, plan } = fixture(t, req => {
    if (req.op === 'launch') throw new Error('Lost launch reply')
    return { kind: 'task', id: req.id, status: 'failed', exitCode: 43 }
  }, snapshot => {
    snapshot.steps[0].status = 'queued'
    snapshot.steps[0].id = 'poison'
    throw new Error('Index unavailable')
  })
  const first = open()
  const flow = first.start(await plan())
  const original = ids(flow)
  await first.tick()
  assert.equal(flow.steps[0].status, 'submitting')
  assert.match(flow.error, /Lost launch reply/)
  assert.equal(events.at(-1).disk.steps[0].status, 'submitting')
  first.close()
  const second = open()
  const [loaded] = second.list('owner')
  await second.tick()
  assert.deepEqual(ids(loaded), original)
  assert.equal(loaded.runAt, flow.runAt)
  assert.deepEqual(loaded.steps.map(s => s.status), ['failed', 'skipped'])
  assert.deepEqual(calls.map(req => [req.op, req.jobId || req.id]), [['launch', original[2]], ['log', original[2]]])
  second.change('owner', flow.id, true)
  assert.equal(events.at(-1).options.deleted, true)
  assert.equal(second.list('owner').length, 0)
})

test('a changed owner or downstream target blocks the entire repeat until explicitly stopped', async t => {
  for (const [session, field] of [['owner', 'targetRevision'], ['test', 'scope'],
    ['test', 'workspaceId'], ['test', 'targetRevision'], ['build', 'policy']]) {
    const { targets, open, plan, calls } = fixture(t)
    const first = open()
    const flow = first.start(await plan())
    await first.tick()
    assert.equal(calls.length, 2)
    const pin = targets[session][field]
    targets[session][field] = 'new'
    flow.next = 1
    await first.tick()
    assert.match(flow.error, /Target changed/)
    assert.equal(flow.next, null)
    const blocked = ids(flow)
    first.close()
    targets[session][field] = pin
    const second = open()
    await second.tick()
    const [loaded] = second.list('owner')
    assert.deepEqual(ids(loaded), blocked)
    second.change('owner', loaded.id, false)
    await second.tick()
    assert.equal(loaded.state, 'cancelled')
    assert.deepEqual(loaded.steps.map(s => s.status), ['skipped', 'skipped'])
    assert.equal(calls.length, 2)
  }
})

test('owner drift allows reconciliation of a submitted step but prevents launching its child', async t => {
  const { targets, calls, open, plan } = fixture(t, req => {
    if (req.op === 'launch') return { status: 'running' }
    return { kind: 'task', id: req.id, status: 'succeeded', exitCode: 0 }
  })
  const manager = open()
  const flow = manager.start(await plan())
  await manager.tick()
  targets.owner.policy = 'danger-full-access'
  await manager.tick()
  assert.deepEqual(flow.steps.map(step => step.status), ['succeeded', 'queued'])
  assert.match(flow.error, /Target changed/)
  assert.deepEqual(calls.map(c => [c.op, c.jobId || c.id]), [['launch', flow.steps[0].id], ['log', flow.steps[0].id]])
})

test('runtime drift keeps an in-flight receipt until the original target can be rechecked', async t => {
  const { targets, calls, open, plan } = fixture(t, req => {
    if (req.op === 'launch') throw new Error('Lost launch reply')
    return { kind: 'task', id: req.id, status: 'succeeded', exitCode: 0 }
  })
  const first = open()
  const flow = first.start(await plan())
  const original = ids(flow)
  await first.tick()
  targets.build.targetRevision = 'replacement'
  await first.tick()
  assert.match(flow.error, /Target changed/)
  first.change('owner', flow.id, false)
  await first.tick()
  assert.equal(flow.stopUnconfirmed, true)
  assert.throws(() => first.change('owner', flow.id, true), /unconfirmed/)
  assert.deepEqual(calls.map(c => c.op), ['launch'])
  first.close()
  targets.build.targetRevision = 'rev-build'
  const second = open()
  second.change('owner', flow.id, false)
  await second.tick()
  const [loaded] = second.list('owner')
  assert.deepEqual(ids(loaded), original)
  assert.equal(loaded.stopUnconfirmed, undefined)
  assert.deepEqual(loaded.steps.map(s => s.status), ['succeeded', 'skipped'])
  assert.deepEqual(calls.map(c => [c.op, c.jobId || c.id]), [['launch', original[2]], ['log', original[2]]])
})

test('a pre-index workflow recovers by scope and job id without claiming a current identity', async t => {
  const { events, open, plan, file, calls } = fixture(t, req => ({
    kind: 'task', id: req.id, status: 'failed', exitCode: 12,
  }))
  const first = open()
  const flow = first.start(await plan())
  first.close()
  const legacy = JSON.parse(readFileSync(file(flow.id), 'utf8'))
  for (const key of ['identity', 'runId', 'runAt']) delete legacy[key]
  for (const step of legacy.steps) {
    delete step.workspaceId
    delete step.targetRevision
    delete step.policy
    delete step.queuedFor
  }
  writeFileSync(file(flow.id), JSON.stringify(legacy))
  events.length = 0
  const second = open()
  await second.tick()
  assert.deepEqual(calls.map(c => [c.op, c.id]), [['log', flow.steps[0].id]])
  assert.equal(events.at(-1).snapshot.state, 'failed')
  for (const { snapshot } of events) {
    assert.equal(snapshot.identity, undefined)
    assert.equal(snapshot.runId, undefined)
    assert.equal(snapshot.runAt, undefined)
    assert.equal(snapshot.steps[0].workspaceId, undefined)
    assert.equal(snapshot.steps[0].targetRevision, undefined)
  }
})
