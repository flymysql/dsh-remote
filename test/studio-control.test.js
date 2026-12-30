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
    run: req => req.op === 'runtimeInspect' ? { containers: [live] } : run(req) }))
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
  assert.equal(view({ ...service, containerControl: null }).canRestart, false)
  const pending = view({ ...service, status: 'stopping' })
  assert.match(pending.status, /waiting/)
  assert.equal(pending.canStop, false)
  assert.match(view({ ...service, status: 'cancelled', exitConfirmed: true }).status, /exit confirmed/)
  const unknown = view({ ...service, status: 'unknown', error: 'heartbeat missing' })
  assert.equal(unknown.reason, 'heartbeat missing')
  assert.equal(unknown.canStop || unknown.canRestart || unknown.canRemove, false)
  const docker = view({ container: 'dev', status: 'cancelled', exitConfirmed: false })
  assert.match(docker.reason, /Docker client/)
  assert.equal(docker.canRemove, false)
  assert.equal(view({ status: 'succeeded' }, 'workspace-write').canRemove, true)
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
