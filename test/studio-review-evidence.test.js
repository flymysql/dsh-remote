import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { attachWorkspaceDescriptor } from '../lib/adapters/dsh/binding.js'
import { createStudio } from '../lib/studio.js'
import { studioTasks, taskIdentity } from '../lib/studio-tasks.js'
import { workerSource } from '../lib/studio-worker.js'

const tests = { passed: 3, total: 3, failed: 0, skipped: 0 }
const digest = 'b'.repeat(64)
const review = { includeEvidence: true }

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-evidence-')))
  const requests = [], activations = [], jobs = new Map()
  const state = { policy: 'workspace-write', cold: false }
  const pool = { platform: 'linux', async exec(_command, { stdin }) {
    const req = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
    requests.push(req)
    assert.equal(req.op, 'ctestReview')
    if (state.exec) return { code: 0, stdout: state.exec(stdin) }
    const job = jobs.get(req.id) || null
    const result = { job, digest: job?.ctest.digest, current: job?.ctest.digest === digest, tests: job?.tests }
    if (req.evidenceIds) {
      result.checkedDigest = digest
      result.receipts = req.evidenceIds.map(id => {
        const saved = jobs.get(id)
        return saved && { ...saved, digest: saved.ctest.digest, private: 'never disclose' }
      })
    }
    await state.afterRead?.(result)
    return { code: 0, stdout: JSON.stringify({ ok: true, ...result }) }
  } }
  const binding = { host: 'loopback', port: 22, username: 'tester', bound: true, ws: '/project', pool }
  const descriptor = attachWorkspaceDescriptor(binding, { sessionId: 'owner' })
  const identity = taskIdentity('owner', { ...descriptor, scope: descriptor.legacyScope, policy: state.policy })
  const index = studioTasks(home, true)
  const add = (input = digest, target = {}, kind = 'ctest', status = 'succeeded') => {
    const id = randomUUID().replaceAll('-', '')
    const job = { id, kind: 'task', status, exitCode: 0, tests,
      ...(kind === 'ctest' ? { ctest: { digest: input } } : { submissionDigest: input }) }
    jobs.set(id, job)
    return index.observe(index.begin(kind, { ...identity, ...target }, id, input), job)
  }
  let close
  const open = () => {
    const agent = { session: { id: 'owner' } }
    const services = {
      sessionPersistence: { stat: id => ({ header: { id, cwd: '/mirror' } }) },
      sessionController: { resolveAgent: id => { activations.push(id); state.cold = false; return { agent } } },
    }
    const studio = createStudio({
      home, ctx: { effect(fn) { close = fn() }, get(name) { return services[name] } },
      mode: () => state.policy, official: () => state.official, getAgent: id => !state.cold && id === 'owner' && agent,
      storedTaskTarget: () => identity, bindingForSession: () => binding, audit() {},
      readBody: req => req.body, parseJsonObject: JSON.parse, sendJson: (_, code, value) => ({ code, ...value }),
    })
    return (data = review) => studio.route.handler({
      method: 'POST', headers: { 'x-dsh-studio': '2' },
      body: JSON.stringify({ op: 'ctestReview', sessionId: 'owner', scope: identity.scope, ...data }),
    }, {})
  }
  t.after(() => { close?.(); index.close(); rmSync(home, { force: true, recursive: true }) })
  return { home, binding, identity, index, jobs, add, state, requests, activations, open }
}

test('recent CTest evidence selects five matching attempts before I/O, including across a cold reopen', async t => {
  const { add, index, requests, state, activations, open } = fixture(t)
  for (let i = 0; i < 7; i++) add(i % 2 ? digest : 'c'.repeat(64))
  const ordered = index.list(new Set(['owner']))
  const pinned = ordered.at(-1)
  const outside = [
    add(digest, { sessionId: 'other' }), add(digest, { scope: '0'.repeat(64) }),
    add(digest, { workspaceId: 'ws_' + '0'.repeat(24) }), add(digest, { targetRevision: 'rev_' + '0'.repeat(16) }),
    add(digest, { policy: 'danger-full-access' }), add(digest, {}, 'ssh'),
  ]
  state.cold = true
  const read = open()
  const input = { ...review, id: pinned.jobId, runId: pinned.runId }
  assert.equal((await read({ ...input, id: ordered[0].jobId })).code, 409)
  assert.deepEqual(activations, [])
  const result = await read({ ...input, evidenceIds: outside.map(row => row.jobId), sessionIds: ['other'], command: 'ignored' })
  assert.equal(result.code, 200, result.error)
  assert.deepEqual(activations, ['owner'])
  assert.equal(result.job.id, pinned.jobId)
  assert.equal(result.current, pinned.digest === digest)
  const recent = ordered.slice(0, 5)
  assert.deepEqual(requests, [{ op: 'ctestReview', scope: pinned.scope, id: pinned.jobId,
    evidenceIds: recent.map(row => row.jobId) }])
  assert.equal(result.evidence.partial, true)
  assert.deepEqual(result.evidence.runs, recent.map(({ jobId, runId, at, digest: checked }) => ({
    jobId, runId, at, status: 'succeeded', tests, exitCode: 0, exitConfirmed: true, digest: checked, current: digest === checked,
  })))
  assert.doesNotMatch(JSON.stringify(result.evidence), /command|never disclose|sessionId|workspaceId|scope|targetRevision/)
  const latest = await read()
  assert.equal(latest.job.id, recent[0].jobId)
  assert.deepEqual(requests[1].evidenceIds, recent.slice(1).map(row => row.jobId))
  assert.equal(requests.length, 2)
  assert.equal((await read({ id: pinned.jobId, evidenceIds: [outside[0].jobId] })).evidence, undefined)
  assert.equal(requests[2].evidenceIds, undefined)
})

test('missing, changed and unconfirmed observations never inherit a cached pass or replace a missing primary', async t => {
  const { add, jobs, index, requests, open } = fixture(t)
  for (let i = 0; i < 5; i++) add()
  const [first, next, third, fourth, last] = index.list(new Set(['owner']))
  jobs.delete(first.jobId)
  jobs.get(next.jobId).ctest.digest = '0'.repeat(64)
  jobs.get(third.jobId).exitConfirmed = false
  jobs.get(fourth.jobId).tests = { ...tests, total: 99 }
  const read = open()
  for (const fields of [review, { ...review, id: first.jobId, runId: first.runId }]) {
    const result = await read(fields)
    assert.equal(result.code, 200, result.error)
    assert.equal(result.job, null)
    assert.equal(requests.at(-1).id, first.jobId)
    assert.equal(result.evidence.partial, true)
    for (const row of result.evidence.runs.slice(0, 3)) {
      assert.equal(row.status, 'unknown')
      assert.deepEqual([row.exitConfirmed, row.exitCode, row.current, row.digest, row.tests], [false, null, null, null, null])
    }
    assert.equal(result.evidence.runs[3].tests, null)
    assert.equal(result.evidence.runs[4].jobId, last.jobId)
    assert.deepEqual(result.evidence.runs[4].tests, tests)
  }
})

test('review rechecks binding, session and policy after SSH for direct and indexed reads', async t => {
  for (const pinned of [true, false]) {
    for (const [change, code] of [['workspace', 409], ['policy', 403], ['official', 403]]) {
      const { state, add, binding, requests, open } = fixture(t)
      const { jobId: id, runId } = add()
      const read = open()
      state.afterRead = () => {
        if (change === 'workspace') binding.ws = '/other-checkout'
        if (change === 'policy') state.policy = 'danger-full-access'
        if (change === 'official') state.official = true
      }
      const result = await read({ ...review, id, ...(pinned && { runId }) })
      assert.equal(result.code, code)
      assert.equal(result.evidence, undefined)
      assert.equal(result.job, undefined)
      assert.equal(requests.length, 1)
    }
  }
  const { add, state, open, requests } = fixture(t)
  const { jobId: id, runId } = add()
  const read = open()
  for (const mode of ['read-only', 'danger-full-access']) {
    state.policy = mode
    assert.equal((await read({ ...review, id, runId })).code, 403)
    assert.equal((await read()).code, 403)
  }
  assert.deepEqual(requests, [])
})

test('disabled index keeps legacy CTest review but never accepts history supplied by a client', async t => {
  const { add, open, requests } = fixture(t)
  const { jobId: id, runId } = add()
  const saved = process.env.DSH_REMOTE_TASK_INDEX
  let read
  try {
    process.env.DSH_REMOTE_TASK_INDEX = '0'
    read = open()
  } finally {
    if (saved == null) delete process.env.DSH_REMOTE_TASK_INDEX
    else process.env.DSH_REMOTE_TASK_INDEX = saved
  }
  assert.equal((await read({ ...review, id, runId })).code, 409)
  const result = await read({ ...review, id, evidenceIds: [id] })
  assert.equal(result.job.id, id)
  assert.deepEqual(result.evidence, { runs: [], partial: true })
  assert.deepEqual(requests.map(({ evidenceIds }) => evidenceIds), [[]])
})

test('unindexed legacy jobs remain readable without manufacturing task history', async t => {
  const { open, jobs, requests } = fixture(t)
  const id = randomUUID().replaceAll('-', '')
  jobs.set(id, { id, kind: 'task', status: 'succeeded', exitCode: 0, ctest: { digest }, tests })
  const read = open()
  assert.deepEqual((await read()).evidence, { runs: [], partial: false })
  const legacy = await read({ ...review, id })
  assert.equal(legacy.job.id, id)
  assert.equal(legacy.current, true)
  assert.deepEqual(legacy.evidence, { runs: [], partial: true })
  assert.equal((await read({ ...review, id, runId: randomUUID() })).code, 409)
  assert.equal(requests.length, 2)
})

test('one POSIX worker and one snapshot compare all indexed inputs without starting any tool', {
  skip: process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0,
}, async t => {
  const { home, identity, state, requests, add, open } = fixture(t)
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'CMakeLists.txt'), 'project(review NONE)')
  for (const name of ['cmake', 'ctest']) {
    writeFileSync(join(home, name), '#!/bin/sh\necho executed >> "$HOME/calls"\nexit 1\n', { mode: 0o700 })
  }
  const scope = identity.scope
  const exec = input => execFileSync('python3', ['-I', '-'], {
    input, cwd, timeout: 10000, encoding: 'utf8', env: { PATH: home + ':' + process.env.PATH, HOME: home },
  })
  const plan = JSON.parse(exec(workerSource({ op: 'ctestPlan', scope })))
  assert.equal(plan.ok, true, plan.error)
  const stateId = createHash('sha256').update(cwd + '\0' + scope).digest('hex')
  const jobs = join(home, '.dsh-remote-studio', stateId, 'jobs')
  const receipt = (row, progress) => {
    const task = join(jobs, row.jobId)
    mkdirSync(task, { recursive: true, mode: 0o700 })
    writeFileSync(join(task, 'meta'), JSON.stringify({
      id: row.jobId, created: 1, kind: 'task', ctest: { digest: row.digest },
    }))
    writeFileSync(join(task, 'progress'), progress)
    return task
  }
  const current = add(plan.digest), old = add(), damaged = add(), changed = add()
  const live = add(plan.digest, {}, 'ctest', 'starting')
  const success = JSON.stringify({ status: 'succeeded', exitCode: 0, tests })
  const original = receipt(current, success)
  const pending = receipt(live, JSON.stringify({ status: 'starting', heartbeat: Date.now() / 1000 }))
  receipt(old, success)
  receipt(damaged, '{')
  receipt(changed, JSON.stringify({ status: 'succeeded', exitCode: 0, tests, ctest: { digest: plan.digest } }))
  const hook = [
    'original_plan = ctest_plan',
    'def ctest_plan():',
    '    with (Path.home() / "calls").open("a") as trace: trace.write("scan\\n")',
    '    return original_plan()',
    'def dispatch(req):',
  ].join('\n')
  state.exec = input => exec(input.replace('def dispatch(req):', hook))
  const read = open()
  const input = { ...review, id: current.jobId, runId: current.runId }
  const result = await read(input)
  assert.equal(result.code, 200, result.error)
  assert.equal(result.current, true)
  assert.deepEqual(result.tests, tests)
  const find = row => result.evidence.runs.find(item => item.runId === row.runId)
  assert.equal(find(current).current, true)
  assert.equal(find(old).current, false)
  assert.equal(find(damaged).status, 'unknown')
  assert.equal(find(changed).status, 'unknown')
  assert.equal(result.evidence.partial, true)
  assert.equal(readFileSync(join(home, 'calls'), 'utf8'), 'scan\n')
  const poll = { ...review, id: live.jobId, runId: live.runId }
  for (const status of ['starting', 'running', 'stopping']) {
    writeFileSync(join(pending, 'progress'), JSON.stringify({ status, heartbeat: Date.now() / 1000 }))
    const active = await read(poll)
    assert.equal(active.job.status, status)
    assert.equal(active.current, null)
    assert.ok(active.evidence.runs.every(item => item.current === null))
    assert.equal(readFileSync(join(home, 'calls'), 'utf8'), 'scan\n')
  }
  writeFileSync(join(pending, 'progress'), success)
  const done = await read(poll)
  assert.equal(done.current, true)
  assert.equal(done.evidence.runs.find(row => row.jobId === old.jobId).current, false)
  writeFileSync(join(cwd, '.env'), 'do-not-forward')
  const unreadable = await read(input)
  assert.equal(unreadable.current, null)
  assert.ok(unreadable.evidence.runs.every(item => item.current === null))
  assert.equal(readFileSync(join(original, 'progress'), 'utf8'), success)
  assert.equal(readFileSync(join(home, 'calls'), 'utf8'), 'scan\nscan\nscan\n')
  assert.equal(requests.length, 6)
})
