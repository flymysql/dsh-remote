import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { StudioFlows, planFlow } from '../lib/studio-flows.js'
import { createStudio } from '../lib/studio.js'
import { fixture, posix } from './harness/studio-workspace.js'

test('studio: session-owned tasks persist after SSH reconnect and support incremental logs and cancellation', posix, async t => {
  const { run, binding, connect } = await fixture(t)
  const { id } = await run('launch', { command: 'printf hello; sleep 1; printf 世界' })
  binding.pool.close()
  binding.pool = connect()
  const bytes = []
  let offset = 0, job
  for (let i = 0; i < 30; i++) {
    job = await run('log', { id, offset })
    bytes.push(Buffer.from(job.chunk, 'base64'))
    offset = job.offset
    if (job.status === 'succeeded') break
    await sleep(150)
  }
  assert.equal(job.status, 'succeeded')
  assert.equal(Buffer.concat(bytes).toString(), 'hello世界')
  await assert.rejects(run('log', { id }, 'other'))
  const pending = await run('launch', { command: 'sleep 30' })
  await run('cancel', { id: pending.id })
  for (let i = 0; i < 30; i++) {
    job = await run('log', { id: pending.id })
    if (job.status === 'cancelled') break
    await sleep(150)
  }
  assert.equal(job.status, 'cancelled')
  await run('forget', { id })
})

test('studio: SSH stop after a lost launch reply finds the running process across reconnect and restart', posix, async t => {
  const { root, home, run, binding, connect } = await fixture(t)
  const calls = []
  const resolve = async () => ({ binding, scope: 'alpha', async run(req) {
    calls.push(req)
    const reply = await run(req.op, req)
    if (req.op === 'launch') {
      // Lose the reply after the real supervisor has accepted the job.
      binding.pool.close()
      binding.pool = connect()
      throw new Error('Lost launch reply')
    }
    return reply
  } })
  const boot = () => {
    const manager = new StudioFlows(home, resolve)
    clearInterval(manager.timer) // Only the test advances this clock.
    t.after(() => manager.close())
    return manager
  }
  const first = boot()
  const plan = await planFlow({ minutes: 5, steps: [
    { name: 'build', command: 'echo started > ready; while [ ! -f release ]; do sleep 0.1; done; echo leaked > result', timeout: 30 },
    { name: 'after', command: 'touch bad', dependsOn: ['build'] },
  ] }, 'alpha', resolve)
  const { id, steps: [step] } = first.start(plan)
  try {
    await first.tick()
    assert.equal(step.status, 'submitting')
    first.close()
    for (let i = 0; i < 100 && !existsSync(join(root, 'ready')); i++) await sleep(50)
    assert.ok(existsSync(join(root, 'ready')), 'supervised command has reached the barrier')
    const second = boot()
    const [flow] = second.list('alpha')
    assert.equal(flow.steps[0].id, step.id)
    second.change('alpha', id, false)
    for (let i = 0; i < 30 && flow.state === 'stopping'; i++) {
      await second.tick()
      if (flow.state === 'stopping') await sleep(150)
    }
    assert.equal(flow.state, 'cancelled')
    assert.equal(flow.stopUnconfirmed, undefined)
    assert.deepEqual(flow.steps.map(s => s.status), ['cancelled', 'skipped'])
    assert.equal(flow.next, null)
    assert.deepEqual(calls.slice(0, 3).map(c => c.op), ['launch', 'log', 'cancel'])
    assert.ok(calls.every(c => (c.jobId || c.id) === step.id))
    assert.equal(calls.filter(c => c.op === 'launch').length, 1)
    assert.equal(calls.filter(c => c.op === 'cancel').length, 1)
    assert.equal((await run('log', { id: step.id, metadataOnly: true })).status, 'cancelled')
    writeFileSync(join(root, 'release'), '')
    assert.ok(!existsSync(join(root, 'result')))
    assert.ok(!existsSync(join(root, 'bad')))
  } finally {
    // Release a leftover worker even when an assertion fails.
    writeFileSync(join(root, 'release'), '')
  }
})

test('studio: a two-host workflow survives host restart and stops on failed dependency', posix, async t => {
  const a = await fixture(t)
  const b = await fixture(t)
  const resolve = async id => {
    const { binding, run } = id === 'a' ? a : b
    return { binding, scope: id, run: data => run(data.op, data) }
  }
  const plan = await planFlow({ steps: [
    { name: 'build', command: 'echo build > result' },
    { name: 'verify', command: 'echo test > result; exit 2', sessionId: 'b', dependsOn: ['build'] },
    { name: 'skip', command: 'touch bad', dependsOn: ['verify'] },
  ] }, 'a', resolve)
  const first = new StudioFlows(a.home, resolve)
  const { id } = first.start(plan)
  await first.tick()
  first.close()
  const next = new StudioFlows(a.home, resolve)
  t.after(() => next.close())
  for (let i = 0; i < 12 && next.list('a')[0].state === 'running'; i++) {
    await sleep(200)
    await next.tick()
  }
  assert.deepEqual(next.list('a')[0].steps.map(s => s.status), ['succeeded','failed','skipped'])
  assert.equal(readFileSync(join(a.root,'result'),'utf8'), 'build\n')
  assert.equal(readFileSync(join(b.root,'result'),'utf8'), 'test\n')
  assert.ok(!existsSync(join(a.root,'bad')))
  assert.throws(() => next.change('b',id,true), /Unknown/)
  next.change('a',id,true)
  await assert.rejects(planFlow({ steps: [{ name: 'loop', dependsOn:['loop'],command:'true' }] }, 'a',resolve))
})

test('studio: API pins the session, refuses stale or official requests, and snapshots bracket a real edit', posix, async t => {
  const { binding, home, file } = await fixture(t)
  let mode = 'workspace-write', official = false
  const session = { id: 'alpha' }
  const agent = { session }
  const hooks = {}
  const ctx = { effect(start) { t.after(start()) }, on(name,fn) { hooks[name] = fn } }
  const { route, inspect } = createStudio({ ctx, home, bindingForSession: async () => binding, getAgent: () => agent,
    official: () => official, mode: () => mode, audit() {}, readBody: req => req.body, parseJsonObject: JSON.parse,
    sendJson: (res, status, data) => ({ status, data }) })
  const send = (op, data = {}, header = '2') => route.handler({ method:'POST', headers:{ 'x-dsh-studio': header },
    body: JSON.stringify({ sessionId: 'alpha', op, ...data }) }, {})
  const { scope } = (await send('info')).data
  assert.ok(scope)
  assert.equal((await send('resources',{scope:'stale'})).status,409)
  const { sample } = (await send('resources',{scope})).data
  assert.ok(sample.disk >= 0 && sample.capacity > 0)
  if (['darwin','linux'].includes(process.platform)) {
    assert.ok(sample.total >= sample.idle && sample.memory >= 0 && sample.memory <= 100)
    assert.ok(sample.rx >= 0 && sample.tx >= 0)
  }
  assert.equal((await send('jobs',{scope},'')).status,403)
  assert.equal((await send('jobs',{scope,sessionId:'other'})).status,403)
  assert.equal((await send('launch',{scope,command:'true'})).status,403)
  assert.equal((await send('checkpoint',{scope:'changed',confirmed:true})).status,409)
  assert.equal((await send('automatic',{scope,confirmed:true,enabled:true})).status,200)
  await hooks['tools/pre-execute']({ name:'rw_edit',agent }, () => writeFileSync(file,'new\n'))
  await hooks['agent/turn-stopping']({ agent })
  const journal = JSON.parse(await inspect('alpha',{action:'history'})).snapshots
  assert.equal(journal.length,2)
  assert.equal(JSON.parse(await inspect('alpha',{action:'delta',before:journal[1].id,after:journal[0].id})).changes.length,1)
  await assert.rejects(inspect('alpha',{ action:'launch' }), /Inspection only/)
  mode = 'read-only'
  assert.equal((await send('resources',{scope})).status,403)
  assert.equal((await send('jobs',{scope})).status,403)
  official = true
  mode = 'danger-full-access'
  assert.equal((await send('info')).status,403)
  await assert.rejects(inspect('alpha',{ action:'jobs' }))
})

test('studio: interval, identity pinning, stop and teardown', async t => {
  const home = mkdtempSync(join(tmpdir(),'flow-state-'))
  const commands = []
  let scope = 'pinned'
  const resolve = async id => ({ scope, binding:{ host:'loopback', ws:'/project' }, run: async job => {
    commands.push(job)
    return { status:'succeeded', exitCode:0 }
  } })
  const manager = new StudioFlows(home, resolve)
  t.after(() => { manager.close(); rmSync(home,{ recursive:true,force:true }) })
  const plan = await planFlow({minutes:5,steps:[{ name:'check', command:'true' }]}, 'a',resolve)
  const flow = manager.start(plan)
  await manager.tick()
  assert.equal(commands.length,1)
  assert.ok(flow.next>Date.now())
  scope='changed'
  flow.next=1
  await manager.tick()
  assert.match(flow.error,/Target changed/)
  assert.equal(commands.length,1)
  manager.change('a',flow.id,false)
  await manager.tick()
  assert.equal(flow.state,'cancelled')
  assert.equal(flow.next,null)
})
