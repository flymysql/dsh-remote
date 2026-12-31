import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createStudio } from '../lib/studio.js'
import { studioTasks } from '../lib/studio-tasks.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'studio-task-'))
  const root = join(home, 'project'), index = join(home, 'studio-task-index')
  mkdirSync(root)
  const state = { mode: 'workspace-write', official: false, resolves: 0, requests: [] }
  const sessions = new Set(['first', 'second', 'third'])
  const pool = { platform: 'linux', async exec(command, { stdin }) {
    const request = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
    state.requests.push(request)
    const response = await state.worker?.(request)
    const stdout = response ? JSON.stringify({ ok: true, ...response }) : execFileSync('python3', ['-I', '-'], {
      input: stdin, encoding: 'utf8', cwd: root, env: { ...process.env, HOME: home }, timeout: 10000,
    })
    if (state.loseReply === request.op) throw new Error('lost connection after submitting')
    return { code: 0, stdout }
  } }
  let close, api
  const binding = { ws: '/private/repo', host: 'test-ssh', bound: true, username: 'user', port: 22, pool }
  function boot() {
    close?.()
    api = createStudio({
      ctx: { effect(fn) { close = fn() } }, home, unidockHome: join(home, 'isolated-unidock'),
      audit() {}, getAgent: id => sessions.has(id) ? { session: { id, title: 'Untitled' } } : null,
      mode: () => state.mode, official: () => state.official,
      bindingForSession: async () => { state.resolves++; return binding },
      readBody: req => req.body, parseJsonObject: JSON.parse,
      sendJson: (_, code, value) => ({ code, ...value }),
    })
  }
  boot()
  t.after(() => { close(); rmSync(home, { recursive: true, force: true }) })
  const send = (op, data = {}, header = '2') => api.route.handler({
    method: 'POST', headers: { 'x-dsh-studio': header },
    body: JSON.stringify({ op, sessionId: 'first', ...data }),
  }, {})
  const list = (sessionIds = ['first']) => send('taskIndex', { sessionId: null, sessionIds })
  const detail = ({ sessionId, scope, runId }) => send('taskDetail', { sessionId, scope, runId })
  const inspect = action => api.inspect('first', { action })
  return { home, root, index, state, sessions, binding, boot, send, list, detail, inspect }
}

const response = request => ({ kind: 'task', status: 'running', id: request.jobId, submissionDigest: request.submissionDigest })
const launch = { command: 'printf test', confirmed: true }
const job = () => randomUUID().replaceAll('-', '')

test('lost SSH acknowledgement survives host restart, two browsers and an empty browser history', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { state, boot, root, index, send, list, detail } = fixture(t)
  const { scope, taskIndexVersion } = await send('info')
  assert.equal(taskIndexVersion, 1)
  state.loseReply = 'launch'
  const result = await send('launch', { ...launch, scope, label: 'private-label',
    command: 'echo submitted >> marker && printf 原始结果', timeout: '60', jobId: '1'.repeat(32),
    submissionDigest: 'a'.repeat(64), kind: 'service', port: 8080, owned: true })
  assert.match(result.error, /lost connection/)
  const [request] = state.requests
  assert.deepEqual(Object.keys(request).sort(), ['command','jobId','label','op','scope','submissionDigest','timeout'])
  assert.notEqual(request.jobId, '1'.repeat(32))
  const [file] = readdirSync(index)
  const record = readFileSync(join(index, file), 'utf8')
  assert.doesNotMatch(record, /原始结果|marker|private-label|test-ssh|private\/repo|command/)
  assert.equal(statSync(join(index, file)).mode & 0o777, 0o600)
  assert.equal(statSync(index).mode & 0o777, 0o700)
  boot()
  const resolves = state.resolves
  const { tasks: [row] } = await list()
  assert.equal(state.resolves, resolves)
  assert.equal(state.requests.length, 1)
  assert.equal(row.status, 'submitting')
  assert.equal(row.jobId, request.jobId)
  assert.equal(row.checkedAt, null)
  assert.equal(row.digest, undefined)
  for (let attempt = 0; attempt < 40; attempt++) {
    const [a, b] = await Promise.all([detail(row), detail(row)])
    assert.equal(a.code, 200, a.error)
    assert.equal(b.code, 200, b.error)
    if (b.task.status === 'succeeded') break
    await wait(70)
  }
  const live = await detail(row)
  assert.equal(live.task.status, 'succeeded')
  assert.equal(live.task.events[0].status, 'submitting')
  assert.equal(live.task.events.at(-1).status, 'succeeded')
  assert.equal(state.requests.slice(1).every(req => req.op === 'log' && req.metadataOnly), true)
  const args = { scope, id: row.jobId, runId: row.runId }
  const output = await send('log', args)
  assert.equal(Buffer.from(output.chunk, 'base64').toString(), '原始结果')
  const grant = await send('handoffShare', { scope, id: row.jobId, confirmed: true })
  const shared = await detail(row)
  assert.deepEqual(shared.references, [{ kind: 'unidock', id: grant.grant.grantId, status: 'succeeded' }])
  assert.doesNotMatch(JSON.stringify(shared), /原始结果|private-label|digest|logTail/)
  await send('handoffRevoke', { scope, grantId: grant.grant.grantId, confirmed: true })
  assert.deepEqual((await detail(row)).references, [])
  assert.equal(state.requests.filter(req => req.op === 'launch').length, 1)
  assert.equal(readFileSync(join(root, 'marker'), 'utf8'), 'submitted\n')
  assert.equal((await send('forget', { scope, id: row.jobId, confirmed: true })).removed, row.jobId)
  boot()
  assert.deepEqual((await list()).tasks, [])
})

test('index lookup has no binding or worker side effects and no agent-tool or official session access', async t => {
  const { state, binding, send, list, detail, sessions, inspect } = fixture(t)
  state.worker = response
  for (const sessionId of sessions) {
    const { scope } = await send('info', { sessionId })
    assert.equal((await send('launch', { ...launch, scope, sessionId })).code, 200)
  }
  const { resolves } = state
  const { tasks } = await list([...sessions, 'first', 'not-present'])
  assert.equal(new Set(tasks.map(row => row.scope)).size, 3)
  assert.equal(new Set(tasks.map(row => row.taskId)).size, 3)
  assert.equal(new Set(tasks.map(row => row.workspaceId)).size, 1)
  const [row] = (await list()).tasks
  assert.equal(row.sessionId, 'first')
  assert.equal((await list(Array(257).fill('first'))).code, 400)
  assert.equal((await list([null])).code, 400)
  assert.equal((await send('taskIndex', { sessionIds: ['first'] }, '')).code, 403)
  for (const op of ['taskIndex','taskDetail','taskStepLog']) await assert.rejects(inspect(op), /Inspection only/)
  assert.equal(state.resolves, resolves)
  const scope = (await send('info', { sessionId: 'second' })).scope
  assert.equal((await detail({ ...row, sessionId: 'second', scope })).code, 409)
  state.mode = 'read-only'
  assert.equal((await list()).tasks[0].access, 'denied')
  assert.deepEqual((await list()).tasks[0].events, [])
  assert.equal((await detail(row)).code, 403)
  state.mode = 'danger-full-access'
  assert.equal((await detail(row)).code, 403)
  state.mode = 'workspace-write'
  state.official = true
  assert.deepEqual((await list()).tasks, [])
  assert.equal((await detail(row)).code, 403)
  state.official = false
  binding.ws = '/elsewhere'
  assert.equal((await detail(row)).code, 409)
  sessions.delete('first')
  assert.deepEqual((await list()).tasks, [])
  assert.equal(state.requests.length, 3)
})

test('reject replacement IDs, job types, mismatched inputs and rebind during inspection', async t => {
  const { state, binding, send, list, detail } = fixture(t)
  const { scope } = await send('info')
  state.worker = response
  await send('launch', { ...launch, scope })
  const [row] = (await list()).tasks
  const original = response(state.requests[0])
  assert.equal((await send('log', { scope, runId: row.runId, id: job() })).code, 409)
  assert.equal((await send('ctestReview', { scope, runId: row.runId, id: row.jobId })).code, 409)
  assert.equal((await send('taskStepLog', { scope, runId: row.runId, id: row.jobId })).code, 409)
  assert.equal(state.requests.length, 1)
  for (const swap of [{ id: job() }, { kind: 'service' }, { containerId: 'new' },
    { submissionDigest: '0'.repeat(64) }, { ctest: {} }]) {
    state.worker = () => ({ ...original, ...swap, chunk: 'never-show' })
    const result = await detail(row)
    assert.equal(result.code, 409)
    assert.equal(result.chunk, undefined)
  }
  state.worker = () => { binding.ws = '/new'; return { ...original, status: 'succeeded' } }
  assert.equal((await detail(row)).code, 409)
  assert.deepEqual((await list()).tasks, [row])
  binding.ws = '/private/repo'
  state.worker = () => { state.mode = 'read-only'; return original }
  assert.equal((await detail(row)).code, 403)
})

test('only explicit CTest retries inherit the goal and a known plan refusal leaves no attempt', async t => {
  const { state, send, list, detail, boot } = fixture(t)
  const { scope } = await send('info')
  const jobs = new Map()
  let refuse = false, changed = false
  const tests = { passed: 2, failed: 0, skipped: 0, total: 2 }
  state.worker = req => {
    if (req.op === 'ctestPlan') return { digest: changed ? 'b'.repeat(64) : 'a'.repeat(64), command: 'ctest' }
    if (req.op === 'ctestStart') {
      if (refuse) return { ok: false, replan: true, error: 'input changed' }
      const value = { kind: 'task', status: 'running', id: req.jobId, ctest: { digest: req.digest } }
      jobs.set(req.jobId, value)
      return value
    }
    assert.equal(req.op, 'ctestReview')
    const job = { ...jobs.get(req.id), status: 'succeeded' }
    return { job, current: changed ? false : null, tests: { ...tests, log: 'never stored' } }
  }
  async function run(previousJobId) {
    const { token } = await send('ctestPlan', { scope, previousJobId })
    return send('ctestStart', { scope, token, confirmed: true })
  }
  const first = await run()
  const [original] = (await list()).tasks
  assert.equal(original.jobId, first.id)
  assert.equal((await detail(original)).current, undefined)
  changed = true
  const second = await run(original.jobId)
  const other = await run()
  refuse = true
  assert.equal((await run(second.id)).replan, true)
  boot()
  const { tasks } = await list()
  assert.equal(tasks.length, 3)
  assert.equal(tasks.find(r => r.jobId === second.id).taskId, original.taskId)
  assert.notEqual(tasks.find(r => r.jobId === other.id).taskId, original.taskId)
  const evidence = await detail(original)
  assert.equal(evidence.task.jobId, first.id)
  assert.equal(evidence.current, false)
  assert.deepEqual(evidence.tests, tests)
  assert.equal((await send('ctestReview', { scope, id: original.jobId, runId: original.runId })).job.id, first.id)
  assert.equal(state.requests.filter(req => req.op === 'ctestStart').length, 4)
})

test('a damaged record cannot redirect an archived job or prevent loading a healthy neighbor', async t => {
  const { index, state, boot, send, list, detail } = fixture(t)
  state.worker = response
  const { scope } = await send('info')
  for (let i = 0; i < 3; i++) await send('launch', { ...launch, scope })
  const [bad, changed, good] = (await list()).tasks
  writeFileSync(join(index, bad.runId + '.json'), '{')
  const path = join(index, changed.runId + '.json')
  const item = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...item, sessionId: 'second' }))
  writeFileSync(join(index, randomUUID() + '.json'), 'x'.repeat(16 * 1024 + 1))
  writeFileSync(join(index, 'unfinished.tmp'), '{}')
  boot()
  assert.deepEqual((await list(['first', 'second'])).tasks, [good])
  assert.equal((await list()).partial, true)
  for (const item of [bad, changed]) assert.equal((await detail(item)).code, 409)
  assert.equal(state.requests.length, 3)
})

test('invalid submissions and unwritable receipts stop before dispatch, explicit opt-out leaves legacy jobs usable', async t => {
  const { index, state, boot, send, list } = fixture(t)
  const { scope } = await send('info')
  for (const invalid of [{ command: '' }, { command: 'false\0' }, { timeout: 604801 }, { timeout: '1.2' }]) {
    assert.equal((await send('launch', { ...launch, scope, ...invalid })).code, 400)
  }
  writeFileSync(index, 'not a directory')
  const blocked = await send('launch', { ...launch, scope })
  assert.equal(blocked.code, 503)
  assert.equal(blocked.error.includes(index), false)
  assert.equal(state.requests.length, 0)
  state.worker = () => ({ digest: 'a'.repeat(64), command: 'ctest' })
  const { token } = await send('ctestPlan', { scope })
  const rejected = await send('ctestStart', { scope, token, confirmed: true })
  assert.equal(rejected.replan, true)
  assert.equal(rejected.error.includes(index), false)
  assert.deepEqual(state.requests.map(r => r.op), ['ctestPlan'])
  state.requests.length = 0
  const saved = process.env.DSH_REMOTE_TASK_INDEX
  try {
    process.env.DSH_REMOTE_TASK_INDEX = '0'
    boot()
  } finally {
    if (saved == null) delete process.env.DSH_REMOTE_TASK_INDEX
    else process.env.DSH_REMOTE_TASK_INDEX = saved
  }
  assert.equal((await send('info')).taskIndexVersion, 0)
  assert.equal((await list()).code, 404)
  state.worker = () => ({ id: job() })
  assert.equal((await send('launch', { ...launch, scope, jobId: 'client-input' })).code, 200)
  assert.equal(state.requests.length, 1)
  assert.equal(state.requests[0].jobId, undefined)
})

test('event and history limits retain unresolved submissions and never erase a remote job', t => {
  const { home, index } = fixture(t)
  const tasks = studioTasks(home)
  const identity = { sessionId: 'first', scope: 'a'.repeat(64), workspaceId: 'ws_' + 'a'.repeat(24),
    targetRevision: 'rev_' + 'b'.repeat(16), policy: 'workspace-write' }
  const digest = 'a'.repeat(64)
  const original = tasks.begin('ssh', identity, job(), digest)
  const last = tasks.begin('ssh', identity, job(), digest)
  const observe = (id, status) => tasks.observe(tasks.job('first', id), { id, kind: 'task', submissionDigest: digest, status })
  assert.throws(() => tasks.begin('ssh', identity, original.jobId, digest), /conflict/)
  for (let i = 0; i < 25; i++) observe(last.jobId, i % 2 ? 'running' : 'unknown')
  assert.equal(observe(last.jobId, 'succeeded').events.length, 16)
  assert.equal(observe(last.jobId, 'running'), undefined)
  for (let i = 0; i < 256; i++) {
    const id = job()
    tasks.begin('ssh', identity, id, digest)
    observe(id, 'succeeded')
  }
  assert.equal(readdirSync(index).length, 257)
  assert.equal(tasks.get(last.runId), undefined)
  assert.deepEqual(studioTasks(home).get(original.runId), original)
  observe(original.jobId, 'stopping')
  assert.equal(observe(original.jobId, 'running').status, 'stopping')
})

test('an old host read cannot recreate an entry after hot reload and removal', async t => {
  const { boot, send, detail, state, list } = fixture(t)
  const { scope } = await send('info')
  state.worker = response
  await send('launch', { ...launch, scope })
  const [row] = (await list()).tasks
  const original = response(state.requests[0])
  let resume, notify
  const pending = new Promise(resolve => { notify = resolve })
  state.worker = () => new Promise(resolve => { resume = resolve; notify() })
  const old = detail(row)
  await pending
  boot()
  state.worker = req => req.op === 'forget' ? { removed: req.id } : { ...original, status: 'succeeded' }
  assert.equal((await send('forget', { scope, id: row.jobId, confirmed: true })).code, 200)
  resume({ ...original, status: 'failed' })
  assert.equal((await old).code, 409)
  boot()
  assert.deepEqual((await list()).tasks, [])
})
