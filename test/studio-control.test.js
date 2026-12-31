import { buildDockerRuntimeTarget } from '../lib/engine/runtime/docker.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StudioFlows, planFlow } from '../lib/studio-flows.js'

function flowFixture(t, run, policy = 'danger-full-access') {
  const home = mkdtempSync(join(tmpdir(), 'studio-control-'))
  const live = { id: 'a'.repeat(64), running: true, status: 'running', name: 'dev', mounts: [] }
  const docker = buildDockerRuntimeTarget(live, '/project')
  const manager = new StudioFlows(home, async () => ({ scope: 'scope', policy,
    async run(req) {
      if (req.op === 'runtimeInspect') return { containers: [live] }
      if (req.op === 'log') return { id: req.id, kind: 'task', container: live.name, containerId: live.id, ...await run(req) }
      return run(req)
    } }))
  t.after(() => { manager.close(); rmSync(home, { recursive: true, force: true }) })
  const flow = manager.start({ owner: 'owner', minutes: 5,
    steps: [{ sessionId: 'step', name: 'build', scope: 'scope', container: 'dev', docker, directory: '/', containerId: live.id, dependsOn: [] }] })
  return { manager, flow, step: flow.steps[0] }
}

test('a workflow can unschedule after a policy downgrade without sending a Docker stop', async t => {
  const calls = []
  const { manager, flow, step } = flowFixture(t, req => calls.push(req), 'workspace-write')
  step.status = 'running'
  manager.change('owner', flow.id, false)
  await manager.tick()
  assert.deepEqual(calls, [])
  assert.equal(flow.state, 'cancelled')
  assert.equal(flow.next, null)
  assert.equal(step.status, 'unknown')
  assert.match(step.error, /full access/)
})

test('a failed stop is surfaced on its workflow step and does not retry indefinitely', async t => {
  let cancels = 0
  const { manager, flow, step } = flowFixture(t, req => {
    if (req.op === 'cancel') { cancels++; throw new Error('target changed') }
    return { status: 'running' }
  })
  await manager.tick()
  manager.change('owner', flow.id, false)
  await manager.tick()
  await manager.tick()
  assert.equal(cancels, 1)
  assert.equal(step.status, 'unknown')
  assert.match(step.error, /target changed/)
})

test('a workflow preserves the actual exit code if the worker exits before cancellation', async t => {
  for (const [status, exitCode] of [['failed', 23], ['succeeded', 0]]) {
    const ops = []
    const { manager, flow, step } = flowFixture(t, req => {
      ops.push(req.op)
      if (req.op === 'cancel') throw new Error('Task is not running')
      if (req.op === 'log') assert.equal(req.metadataOnly, true)
      return ops.includes('cancel') ? { status, exitCode } : { status: 'running' }
    })
    await manager.tick()
    manager.change('owner', flow.id, false)
    await manager.tick()
    await manager.tick()
    assert.deepEqual(ops, ['launch', 'log', 'cancel', 'log'])
    assert.equal(step.status, status)
    assert.equal(step.exitCode, exitCode)
    assert.equal(flow.next, null)
    const record = JSON.parse(readFileSync(join(manager.root, flow.id + '.json')))
    assert.equal(record.steps[0].exitCode, exitCode)
  }
})

test('unconfirmed container exit prevents a scheduled duplicate and preserves the reason', async t => {
  const { manager, flow, step } = flowFixture(t, () => ({
    status: 'timed-out', exitConfirmed: false, warning: 'Docker client stopped',
  }))
  await manager.tick()
  assert.equal(flow.state, 'failed')
  assert.equal(flow.next, null)
  assert.match(flow.warning, /paused/)
  assert.equal(step.exitConfirmed, false)
  assert.match(step.warning, /Docker client stopped/)
})

test('a previously scheduled Docker step without an exit receipt cannot run again automatically', async t => {
  const calls = []
  const { manager, flow, step } = flowFixture(t, req => calls.push(req))
  step.status = 'timed-out'
  flow.state = 'failed'
  flow.next = 1
  await manager.tick()
  assert.deepEqual(calls, [])
  assert.equal(flow.next, null)
  assert.match(flow.warning, /paused/)
})

test('Studio controls show the stored target, the pending stop and the reason for disabling actions', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const start = src.indexOf('    function studioJobView(')
  const end = src.indexOf('    function RemoteStudio(', start)
  const jobView = new Function(src.slice(start, end) + '\nreturn studioJobView')()
  const view = (job, policy = 'danger-full-access') => jobView(job, policy, (_, en) => en)
  const check = { status: 'succeeded', ctest: {}, exitCode: 0 }
  assert.match(view(check).status, /Incomplete check/)
  assert.match(view({ ...check, tests: { passed: 2, total: 2, skipped: 0, failed: 0 } }).status, /unverified/)
  assert.match(view({ ...check, tests: { passed: 1, total: 2, skipped: 1, failed: 0 } }).status, /Incomplete check/)
  const service = { kind: 'service', owned: true, container: 'dev', containerId: 'a'.repeat(64),
    containerControl: 'stdin-v1', directory: '/app', status: 'running' }
  assert.match(view(service).target, /dev.*aaaaaaaaaaaa.*\/app/)
  assert.equal(view(service).canStop, true)
  assert.equal(view(service, 'workspace-write').canStop, false)
  assert.equal(view({ ...service, containerControl: null }).canStop, false)
  assert.equal(view({ ...service, owned: false }).canStop, false)
  const pending = view({ ...service, status: 'stopping' })
  assert.match(pending.status, /waiting/)
  assert.equal(pending.canStop, false)
  assert.match(view({ ...service, status: 'cancelled', exitConfirmed: true }).status, /exit confirmed/)
  const unknown = view({ ...service, status: 'unknown', error: 'heartbeat missing' })
  assert.equal(unknown.reason, 'heartbeat missing')
  assert.equal(unknown.canStop, false)
  const docker = view({ container: 'dev', status: 'cancelled', exitConfirmed: false })
  assert.match(docker.reason, /Docker client/)
  assert.equal(docker.canStop, false)
  assert.equal(view({ status: 'succeeded' }, 'workspace-write').canStop, false)
  assert.equal(view({ status: 'running' }, 'workspace-write').canStop, true)
  assert.equal('canRestart' in view(service) || 'canRemove' in view(service), false)
})

test('Docker workflows inspect before each execution and suspend replaced or legacy targets', async t => {
  for (const drift of ['id', 'mount', 'port', 'legacy']) {
    const home = mkdtempSync(join(tmpdir(), 'studio-target-'))
    const live = { id: 'a'.repeat(64), running: true, status: 'running', name: 'dev',
      mounts: [{ source: '/ws', target: '/app', readOnly: true }] }
    const launches = []
    const resolve = async () => ({ scope: 's', binding: { host: 'dev', ws: '/ws' }, policy: 'danger-full-access',
      run(req) {
        if (req.op === 'runtimeInspect') return { containers: [live] }
        launches.push(req)
        return { status: 'succeeded', exitCode: 0 }
      } })
    const manager = new StudioFlows(home, resolve)
    t.after(() => { manager.close(); rmSync(home, { recursive: true, force: true }) })
    const flow = manager.start(await planFlow({ steps: [{ name: 'test', container: 'dev', command: 'true' }], minutes: 5 }, 's', resolve))
    await manager.tick()
    assert.equal(launches[0].containerId, live.id)
    assert.equal(launches[0].directory, '/app')
    if (drift === 'id') live.id = 'b'.repeat(64)
    if (drift === 'mount') live.mounts[0].readOnly = false
    if (drift === 'port') live.ports = [{ hostIp: '127.0.0.1', hostPort: 8080, containerPort: 80, protocol: 'tcp' }]
    if (drift === 'legacy') delete flow.steps[0].docker
    flow.next = 1
    await manager.tick()
    assert.equal(flow.state, 'failed', drift)
    assert.equal(flow.next, null)
    assert.match(flow.warning, /Review/)
    assert.equal(launches.length, 1)
  }
})

test('repeat IDs survive host loss between remote submission and the first reply', async t => {
  const home = mkdtempSync(join(tmpdir(), 'studio-repeat-'))
  let persisted
  const manager = new StudioFlows(home, async () => ({ scope: 's', run(req) {
    const current = JSON.parse(readFileSync(join(manager.root, flow.id + '.json')))
    persisted = current.steps[0].id
    return { status: 'succeeded' }
  } }))
  t.after(() => { manager.close(); rmSync(home, { recursive: true, force: true }) })
  const flow = manager.start({ owner: 'a', minutes: 5, steps: [
    { sessionId: 'a', scope: 's', name: 'build', command: 'make', dependsOn: [] },
  ] })
  await manager.tick()
  const prior = persisted
  flow.next = 1
  await manager.tick()
  assert.notEqual(flow.steps[0].id, prior)
  assert.equal(persisted, flow.steps[0].id)
})

test('lost launch replies are only reconciled by original ID, including after a repeat', async t => {
  const calls = []
  const { manager, flow, step } = flowFixture(t, req => {
    calls.push(req)
    if (req.op === 'launch') {
      const saved = JSON.parse(readFileSync(join(manager.root, flow.id + '.json')))
      assert.equal(saved.steps[0].id, req.jobId)
      assert.equal(saved.steps[0].status, 'submitting')
      throw new Error('lost reply')
    }
    return { status: 'succeeded', exitCode: 0 }
  })
  for (let cycle = 0; cycle < 2; cycle++) {
    if (cycle) flow.next = 1
    await manager.tick()
    assert.equal(step.status, 'submitting')
    assert.match(flow.error, /lost reply/)
    assert.ok(!flow.next)
    await manager.tick()
    assert.equal(flow.state, 'succeeded')
    assert.equal(flow.error, undefined)
    assert.ok(flow.next > Date.now())
    assert.equal(calls.at(-2).jobId, step.id)
    assert.deepEqual(calls.at(-1), { op: 'log', id: step.id, metadataOnly: true })
  }
  assert.deepEqual(calls.map(req => req.op), ['launch', 'log', 'launch', 'log'])
  assert.notEqual(calls[0].jobId, calls[2].jobId)
})

test('unknown launch on stop keeps the receipt until an explicit recheck of that same job', async t => {
  const ops = []
  let online = false
  const { manager, flow, step } = flowFixture(t, req => {
    ops.push(req)
    if (!online) throw new Error('disconnected')
    if (req.op === 'cancel') return { status: 'stopping' }
    return ops.some(op => op.op === 'cancel') ? { status: 'cancelled', exitConfirmed: true } : { status: 'running' }
  })
  const original = step.id
  await manager.tick()
  manager.change('owner', flow.id, false)
  await manager.tick()
  assert.equal(step.status, 'unknown')
  assert.equal(step.exitConfirmed, false)
  assert.equal(flow.stopUnconfirmed, true)
  assert.match(flow.warning, /unconfirmed/)
  assert.equal(flow.next, null)
  assert.throws(() => manager.change('owner', flow.id, true), /unconfirmed/)
  online = true
  await manager.tick()
  assert.deepEqual(ops.map(op => op.op), ['launch', 'log'])
  manager.change('owner', flow.id, false)
  await manager.tick()
  assert.equal(flow.state, 'stopping')
  await manager.tick()
  assert.equal(step.status, 'cancelled')
  assert.equal(step.exitConfirmed, true)
  assert.equal(flow.stopUnconfirmed, undefined)
  assert.equal(flow.warning, undefined)
  assert.equal(flow.next, null)
  assert.deepEqual(ops.map(op => op.op), ['launch', 'log', 'log', 'cancel', 'log'])
  assert.ok(ops.every(op => (op.jobId || op.id) === original))
  manager.change('owner', flow.id, true)
})

test('queued at restart: skip only proven unsent steps and check eligible legacy steps by ID', async t => {
  for (const legacy of [false, true]) {
    const home = mkdtempSync(join(tmpdir(), 'flow-migration-'))
    const calls = []
    const resolve = async () => ({ scope: 's', run(req) {
      calls.push(req)
      return { id: req.id, kind: 'task', status: 'failed', exitCode: 42 }
    } })
    const first = new StudioFlows(home, resolve)
    const one = { sessionId: 's', name: 'one', scope: 's', command: 'check', dependsOn: [] }
    const flow = first.start({ owner: 'owner', minutes: 5, steps: [one, { ...one, name: 'two', dependsOn: ['one'] }] })
    if (legacy) {
      for (const step of flow.steps) delete step.queuedFor
      first.save(flow)
    }
    first.close()
    const next = new StudioFlows(home, resolve)
    t.after(() => { next.close(); rmSync(home, { recursive: true, force: true }) })
    next.change('owner', flow.id, false)
    await next.tick()
    const [record] = next.list('owner')
    assert.deepEqual(record.steps.map(step => step.status), [legacy ? 'failed' : 'skipped', 'skipped'])
    assert.deepEqual(calls, legacy ? [{ op: 'log', id: one.id, metadataOnly: true }] : [])
    if (legacy) assert.equal(record.steps[0].exitCode, 42)
  }
})

test('lost launch and replaced Docker target cannot stop the replacement or repeat', async t => {
  const operations = []
  const { manager, flow, step } = flowFixture(t, req => {
    operations.push(req.op)
    if (req.op === 'launch') throw new Error('lost reply')
    return { status: 'running' }
  })
  await manager.tick()
  const resolve = manager.resolve
  manager.resolve = async id => {
    const current = await resolve(id)
    return { ...current, run(req) {
      if (req.op === 'runtimeInspect') return { containers: [{ id: 'b'.repeat(64), running: true, name: 'dev', mounts: [] }] }
      return current.run(req)
    } }
  }
  manager.change('owner', flow.id, false)
  await manager.tick()
  assert.deepEqual(operations, ['launch', 'log'])
  assert.equal(flow.stopUnconfirmed, true)
  assert.equal(flow.next, null)
  assert.equal(step.status, 'unknown')
})

test('a replacement manager owns recovery even if the old launch returns late', async t => {
  const home = mkdtempSync(join(tmpdir(), 'flow-late-response-'))
  const { promise: started, resolve: notify } = Promise.withResolvers()
  const { promise: response, resolve: reply } = Promise.withResolvers()
  const ops = []
  const resolve = async () => ({ scope: 's', run(req) {
    ops.push(req.op)
    if (req.op === 'launch') { notify(); return response }
    return { id: req.id, kind: 'task', status: 'succeeded', exitCode: 0 }
  } })
  const first = new StudioFlows(home, resolve)
  const { id } = first.start({ owner: 'a', minutes: 0, steps: [
    { sessionId: 'a', scope: 's', name: 'a', command: 'check', dependsOn: [] },
  ] })
  const pending = first.tick()
  await started
  first.close()
  const next = new StudioFlows(home, resolve)
  t.after(() => { next.close(); rmSync(home, { recursive: true, force: true }) })
  next.change('a', id, false)
  await next.tick()
  reply({ status: 'running' })
  await pending
  assert.deepEqual(ops, ['launch', 'log'])
  const stored = JSON.parse(readFileSync(join(next.root, id + '.json')))
  assert.equal(stored.state, 'cancelled')
  assert.equal(stored.steps[0].status, 'succeeded')
})

test('a workflow never sends launch unless its pending receipt is durable', async t => {
  const ops = []
  const { manager, flow, step } = flowFixture(t, req => {
    ops.push(req.op)
    return { status: 'succeeded', exitCode: 0 }
  })
  const save = manager.save.bind(manager)
  manager.save = record => {
    if (step.status === 'submitting') throw new Error('disk full')
    save(record)
  }
  await manager.tick()
  assert.equal(step.status, 'queued')
  assert.match(flow.error, /disk full/)
  assert.deepEqual(ops, [])
  manager.save = save
  await manager.tick()
  assert.equal(flow.state, 'succeeded')
  assert.deepEqual(ops, ['launch'])
})

test('wrong receipts and unrecognized statuses cannot finalize a lost submission', async t => {
  for (const wrong of [{ id: undefined }, { id: 'other-flow' }, { kind: undefined }, { kind: 'service' },
    { container: 'other' }, { containerId: 'b'.repeat(64) }, { status: 'incomplete' }]) {
    const ops = []
    const { manager, flow, step } = flowFixture(t, req => {
      ops.push(req.op)
      if (req.op === 'launch') throw new Error('lost reply')
      return { status: 'succeeded', ...wrong }
    })
    await manager.tick()
    manager.change('owner', flow.id, false)
    await manager.tick()
    assert.deepEqual(ops, ['launch', 'log'])
    assert.equal(flow.stopUnconfirmed, true)
    assert.equal(step.status, 'unknown')
    assert.equal(flow.next, null)
    assert.match(step.error, /unconfirmed/)
  }
})

test('invalid workflow timeouts cannot leave a permanently unconfirmed job', async () => {
  let probes = 0
  const resolve = async () => {
    probes++
    return { scope: 's', binding: { host: 'demo', ws: '/src' } }
  }
  const plan = timeout => planFlow({ steps: [{ name: 'sample', command: 'true', timeout }] }, 'owner', resolve)
  for (const invalid of [604801, '604801', -1, 0, '0', true, [], '1.5', 1.5, '5s', '1e2']) {
    await assert.rejects(plan(invalid), /timeout/i)
  }
  assert.equal(probes, 0)
  for (const timeout of [1, '12', 604800, '604800']) {
    assert.equal((await plan(timeout)).steps[0].timeout, Number(timeout))
  }
  for (const timeout of ['', null, undefined]) assert.equal((await plan(timeout)).steps[0].timeout, undefined)
})
