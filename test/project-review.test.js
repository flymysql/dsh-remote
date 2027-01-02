import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { createStudio } from '../lib/studio.js'
import { SshPool } from '../lib/pool.js'
import { checkRealFixture } from './harness/ctest-evidence.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'
import { elements, mountClient } from './harness/render.js'
import { fileChange } from '../lib/file-changes.js'

const makeHome = t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-review-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

function api(t, home, binding) {
  const hooks = {}, policy = { mode: 'workspace-write', official: false }
  const agents = new Map(['alpha', 'beta'].map(id => [id, { session: { id } }]))
  const ctx = { effect(start) { t.after(start()) }, on(name, fn) { hooks[name] = fn } }
  const { route, inspect } = createStudio({
    ctx, home, bindingForSession: async () => binding, getAgent: id => agents.get(id),
    official: () => policy.official, mode: () => policy.mode,
    audit() {}, readBody: req => req.body, parseJsonObject: JSON.parse,
    sendJson: (res, status, data) => ({ status, data }),
  })
  const send = (op, data = {}) => route.handler({
    method: 'POST', headers: { 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId: 'alpha', op, ...data }),
  }, {})
  return { policy, send, inspect, dispose: () => hooks['session/disposed']({ id: 'alpha' }) }
}

test('CTest approval belongs to one session, policy, workspace and plan. Client commands never reach the worker.', async t => {
  const requests = []
  const binding = { ws: '/code', host: 'test', bound: true, pool: { async exec(cmd, { stdin }) {
    const req = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
    requests.push(req)
    const response = req.op === 'ctestPlan' ? { digest: 'f'.repeat(64), files: 1, command: 'ctest' } : { id: req.jobId }
    return { code: 0, stdout: JSON.stringify({ ok: true, ...response }) }
  } } }
  const { send, policy, inspect, dispose } = api(t, makeHome(t), binding)
  const { scope } = (await send('info')).data
  const { token, jobId } = (await send('ctestPlan', { scope, command: 'unexpected' })).data
  assert.ok(token && jobId)
  const start = { scope, token, confirmed: true, jobId: 'x', digest: 'x', command: 'unexpected', container: 'x' }
  assert.equal((await send('ctestStart', { scope, token })).status, 403)
  assert.equal((await send('ctestStart', { ...start, token: 'other' })).status, 409)
  const beta = (await send('info', { sessionId: 'beta' })).data
  assert.equal((await send('ctestStart', { ...start, sessionId: 'beta', scope: beta.scope })).status, 409)
  policy.mode = 'danger-full-access'
  assert.equal((await send('ctestStart', start)).status, 409)
  policy.mode = 'workspace-write'
  binding.ws = '/other'
  assert.equal((await send('ctestStart', start)).status, 409)
  binding.ws = '/code'
  assert.equal((await send('ctestReview', { scope, id: '../other' })).status, 400)
  assert.equal((await send('ctestStart', start)).data.id, jobId)
  assert.equal((await send('ctestStart', start)).status, 409)
  assert.deepEqual(requests, [{ op: 'ctestPlan', scope }, { op: 'ctestStart', scope, jobId, digest: 'f'.repeat(64) }])
  const pending = (await send('ctestPlan', { scope })).data
  dispose()
  assert.equal((await send('ctestStart', { ...start, token: pending.token })).status, 409)
  await assert.rejects(inspect('alpha', { action: 'ctestStart' }), /Inspection only/)
  policy.official = true
  assert.equal((await send('ctestReview', { scope })).status, 403)
})

function reviewClient(t, service) {
  const opened = [], calls = [], store = new Map()
  const block = { name: 'rw_edit', kind: 'tool-result', meta: fileChange('/code/router.c', 'edit', 'old', 'new') }
  const chat = { timeline: { turnOrder: [0, 1] }, locations: { getTurn: () => [0] },
    nodes: { get: () => ({ kind: 'tool-call', data: { root: block } }) } }
  const ui = mountClient({
    languages: ['en'], effectDependencies: true,
    window: { dispatchEvent() {}, localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) } },
    services: {
      sessions: { binding: id => id },
      uiConversation: { binding: () => ({ target: () => ({ getSnapshot: () => chat }) }) },
      sidebarRight: { openTabIn: (...args) => opened.push(args) },
    },
    fetch: async (url, opts) => {
      if (url !== '/dsh-remote/studio') return { ok: true, json: async () => ({ ok: true }) }
      const q = JSON.parse(opts.body)
      calls.push(q)
      const { status, data } = await service(q)
      return { ok: status === 200, status, json: async () => data }
    },
  })
  t.after(() => ui.dispose())
  const { decl, comp } = ui.registered.get('conversation.chat.turnTail')
  const old = comp({ ...decl.inject('alpha'), turn: { turn: 0, status: 'closed' } })
  assert.equal(ui.buttons(old).some(b => b.el.props['data-rw-review-turn'] != null), false)
  const turn = comp({ ...decl.inject('alpha'), turn: { turn: 1, status: 'closed' } })
  const button = ui.buttons(turn).find(b => b.el.props['data-rw-review-turn'])
  assert.ok(button)
  assert.equal(calls.length, 0)
  button.el.props.onClick()
  assert.equal(opened[0][0], 'alpha')
  const render = () => ui.settleComponent(ui.body('dsh-remote/changes'), {
    sessionId: 'alpha', useTabInfo: () => ({ tab: { visible: true, actions: {} } }),
  })
  const action = (tree, key) => ui.buttons(tree).find(b => b.el.props['data-rw-check'] === key)?.el.props.onClick
  return { render, action, text: ui.textOf, calls, store, dispatch: ui.dispatchWindowEvent, chat }
}

test('review shows stale, unknown, incomplete and failed results separately. Lost acknowledgements only query the original ID.', async t => {
  const id = 'd'.repeat(32), digest = 'f'.repeat(64)
  let result = { job: null }
  const { action, render, text, calls, store, dispatch, chat } = reviewClient(t, async q => {
    const ok = data => ({ status: 200, data: { ...data, ok: true } })
    if (q.op === 'info') return ok({ scope: 's', host: 'box', workspace: '/code', sessionId: 'alpha' })
    if (q.op === 'ctestPlan') return ok({ command: 'cmake -S src -B build', digest, files: 2, bytes: 12, jobId: id, token: 'one-use' })
    if (q.op === 'ctestStart') throw new Error('disconnected')
    return ok(result)
  })
  let tree = await render()
  assert.match(text(tree), /No CTest check/)
  await action(tree, 'plan')()
  tree = await render()
  assert.match(text(tree), /cmake -S src/)
  action(tree, 'cancel')()
  assert.equal(calls.filter(q => q.op === 'ctestStart').length, 0)
  await action(await render(), 'plan')()
  const submit = action(await render(), 'start')
  await Promise.all([submit(), submit()])
  tree = await render()
  assert.match(text(tree), /disconnected/)
  assert.ok([...store.values()].some(value => value.includes(id)))
  assert.equal(action(tree, 'plan'), undefined)
  assert.equal(calls.filter(q => q.op === 'ctestStart').length, 1)
  const job = { id, exitCode: 0, status: 'succeeded', ctest: { digest, files: 2 } }
  const tests = { total: 1, passed: 1, skipped: 0, failed: 0 }
  for (const [fields, message, phase] of [
    [{ current: true }, /Files matched/, 'passed'], [{ current: false }, /Files or tools changed/, 'stale'],
    [{ tests: { ...tests, passed: -1, total: -1 } }, /Incomplete check/, 'incomplete'],
    [{ current: null }, /Current files unverified/, 'unverified'], [{ tests: null }, /Incomplete check/, 'incomplete'],
    [{ tests: { ...tests, passed: 0, skipped: 1 } }, /Incomplete check/, 'incomplete'],
    [{ tests: { ...tests, passed: 0, failed: 1 } }, /Build or tests failed/, 'failed'],
    [{ job: { ...job, status: 'unknown' } }, /Outcome unknown/, 'uncertain'],
  ]) {
    result = { current: true, job, tests, ...fields }
    await action(tree, 'refresh')()
    tree = await render()
    assert.equal(calls.at(-1).id, id)
    assert.match(text(tree), message)
    const panel = elements(tree).find(el => el.props['data-rw-project-review'] != null)
    assert.equal(panel.props['data-rw-phase'], phase)
    if (phase === 'stale' || phase === 'unverified') assert.match(text(tree), /Last run/)
    if (fields.current === true) {
      dispatch('rw-file-saved', { detail: 'beta' })
      assert.match(text(await render()), /Files matched/)
      for (const event of [() => dispatch('rw-file-saved', { detail: 'alpha' }), () => dispatch('focus', {}), () => chat.timeline.turnOrder.push(2)]) {
        const n = calls.length
        event()
        tree = await render()
        assert.match(text(tree), /Current files unverified/)
        assert.equal(calls.length, n)
        await action(tree, 'refresh')()
        tree = await render()
        assert.match(text(tree), /Files matched/)
      }
    }
  }
  assert.equal(action(tree, 'plan'), undefined)
  assert.equal(calls.filter(q => q.op === 'ctestStart').length, 1)
})

const toolsReady = process.platform !== 'win32' && ['cmake', 'ctest'].every(bin => {
  const v = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout?.match(/version (\d+)\.(\d+)/)
  return v && (+v[1] > 3 || +v[1] === 3 && +v[2] >= 21)
})
test('turn review through Studio and SSH checks the actual snapshot and revalidates an untracked edit', { skip: !toolsReady, timeout: 30000 }, async t => {
  await checkRealFixture(t, { home: makeHome(t) }, ({ home }) => checkProjectOverSSH(t, home))
})

async function checkProjectOverSSH(t, home) {
  const root = mkdtempSync(join(home, "project's "))
  writeFileSync(join(root, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.21)\nproject(routing NONE)\nenable_testing()\nadd_test(NAME router.empty COMMAND "${CMAKE_COMMAND}" -E true)\n')
  const server = await startDiskWorkspace(root, { home })
  const pool = new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only',
    hostKeyMode: 'off', connectTimeoutMs: 8000, commandTimeoutMs: 8000 })
  t.after(async () => { pool.close(); await server.close() })
  const { send } = api(t, home, { ws: root, bound: true, pool })
  const { action, render, text, calls, store } = reviewClient(t, ({ op, ...args }) => send(op, args))
  const waitFor = async pattern => {
    let tree
    for (let n = 0; n < 125; ++n) {
      await wait(100)
      tree = await render()
      if (pattern.test(text(tree))) return tree
    }
    assert.fail(text(tree))
  }
  let tree = await waitFor(/No CTest check/)
  assert.equal(existsSync(join(root, 'build')), false)
  await action(tree, 'plan')()
  tree = await render()
  assert.match(text(tree), /ctest --test-dir build/)
  await action(tree, 'start')()
  for (let i = 0; i < 30; ++i) {
    await wait(160)
    tree = await render()
    // The automatic status poll can still be reading over SSH. While busy,
    // it replaces the running summary and owns the in-flight refresh.
    const status = text(tree)
    if (status.includes('Checking…')) continue
    if (!status.includes('Running the project check')) break
    await action(tree, 'refresh')()
  }
  assert.match(text(tree), /Files matched/)
  assert.match(text(tree), /Passed 1 \/ 1/)
  assert.equal(existsSync(join(root, 'build')), false)
  const bookmark = [...store.values()].find(v => v.includes(calls.at(-1).id))
  assert.ok(bookmark)
  assert.doesNotMatch(bookmark, /cmake|router|project's/i)
  writeFileSync(join(root, 'untracked.c'), '/* A new edit */')
  await action(tree, 'refresh')()
  tree = await render()
  assert.match(text(tree), /Files or tools changed/)
  assert.equal(calls.filter(q => q.op === 'ctestStart').length, 1)
  await action(tree, 'plan')()
  writeFileSync(join(root, 'untracked.c'), '/* Changed during confirmation */')
  await action(await render(), 'start')()
  tree = await render()
  assert.match(text(tree), /No check started/)
  assert.ok(action(tree, 'plan'))
  assert.equal(action(tree, 'log'), undefined)
  assert.equal([...store.values()].find(v => v.includes('"jobId"')), bookmark)
  const { scope } = (await send('info')).data
  const preview = (await send('ctestPlan', { scope })).data
  writeFileSync(join(root, 'untracked.c'), '/* newer */')
  const rejected = await send('ctestStart', { scope, token: preview.token, confirmed: true })
  assert.notEqual(rejected.status, 200)
  assert.match(rejected.data.error, /inputs changed/i)
  assert.equal(rejected.data.replan, true)
  assert.equal((await send('ctestStart', { scope, token: preview.token, confirmed: true })).status, 409)
}

test('only a typed rejection before dispatch frees the preview, including an unavailable task index', async t => {
  const id = 'a'.repeat(32)
  for (const [status, replan, retry] of [[503, true, true], [409, true, true], [503, false, false], [500, true, false]]) {
    const { action, render, text, calls, store } = reviewClient(t, async q => {
      if (q.op === 'ctestStart') return { status, data: { ok: false, replan, error: 'service unavailable' } }
      const data = q.op === 'info' ? { scope: 's', host: 'box', workspace: '/code', sessionId: 'alpha' }
        : q.op === 'ctestPlan' ? { command: 'cmake', digest: 'b'.repeat(64), files: 1, bytes: 12, jobId: id, token: 'once' }
        : { job: null }
      return { status: 200, data: { ...data, ok: true } }
    })
    await action(await render(), 'plan')()
    await action(await render(), 'start')()
    const tree = await render()
    assert.equal(!!action(tree, 'plan'), retry)
    assert.equal(!!action(tree, 'log'), !retry)
    assert.equal([...store.values()].some(value => value.includes(id)), !retry)
    if (retry) {
      assert.match(text(tree), status === 503 ? /task index/i : /preview expired/i)
      await action(tree, 'plan')()
      assert.ok(action(await render(), 'start'))
    } else {
      await action(tree, 'refresh')()
      assert.equal(calls.at(-1).id, id)
    }
    assert.equal(calls.filter(c => c.op === 'ctestStart').length, 1)
  }
})

function historyClient(t) {
  const target = { sessionId: 'alpha', scope: 's', workspaceId: 'w', targetRevision: 'rev', policy: 'workspace-write',
    host: 'fixture', workspace: '/code' }
  const run = (char, at) => ({
    jobId: char.repeat(32), runId: 'run-' + char, at, digest: char.repeat(64), current: true, exitConfirmed: true,
    status: 'succeeded', exitCode: 0, tests: { passed: 4, failed: 0, skipped: 0, total: 4 },
  })
  const recent = run('a', 1700001000000), old = run('b', 1700000000000)
  const evidence = { runs: [recent, old], partial: false }
  const fixture = { target, recent, old, evidence }
  const ui = reviewClient(t, async q => {
    const ok = data => ({ status: 200, data: { ...data, ok: true } })
    if (q.op === 'info') return ok({ ...target })
    assert.equal(q.op, 'ctestReview')
    assert.equal(q.includeEvidence, true)
    await fixture.pause?.()
    const row = q.id ? evidence.runs.find(r => r.jobId === q.id) : evidence.runs[0]
    if (!row || row.status === 'unknown') return ok({ job: null, evidence })
    const { status, exitCode, current, tests, digest, jobId, exitConfirmed } = row
    return ok({ evidence, current, tests, job: { id: jobId, status, exitCode, exitConfirmed, ctest: { digest, files: 3 } } })
  })
  const select = (tree, row) => elements(tree).find(el => el.props['data-rw-review-run'] === row.jobId)?.props
  return { ...ui, ...fixture, select, hooks: fixture }
}

test('review binds earlier checks to the original run, keeps their outcome distinct and invalidates all matches together', async t => {
  const { render, text, select, recent, old, calls, action, dispatch, store } = historyClient(t)
  recent.status = 'failed'
  recent.exitCode = 1
  recent.tests = { total: 3, passed: 2, skipped: 0, failed: 1 }
  let tree = await render()
  assert.match(text(tree), /Build or tests failed/)
  assert.equal(select(tree, recent)['aria-current'], 'true')
  assert.match(text(tree), /Per-file coverage is unknown/)
  assert.deepEqual(calls.map(q => q.op), ['info', 'ctestReview'])
  await select(tree, old).onClick()
  tree = await render()
  assert.equal(calls.at(-1).id, old.jobId)
  assert.equal(calls.at(-1).runId, old.runId)
  assert.match(text(tree), /A newer run is available/)
  assert.doesNotMatch(text(tree), /Files matched/)
  dispatch('rw-file-saved', { detail: 'alpha' })
  tree = await render()
  assert.doesNotMatch(text(tree), /Inputs match/)
  assert.match(text(tree), /Current files unverified/)
  old.current = false
  await action(tree, 'refresh')()
  tree = await render()
  assert.match(text(tree), /Inputs changed/)
  assert.match(text(tree), /Inputs match/)
  assert.equal(select(tree, old).disabled, true)
  assert.equal(action(tree, 'plan'), undefined)
  assert.match(text(tree), /passed for different inputs/)
  await action(tree, 'latest')()
  assert.equal(calls.at(-1).runId, recent.runId)
  assert.match(text(await render()), /Build or tests failed/)
  assert.ok(calls.every(q => ['info', 'ctestReview'].includes(q.op)))
  assert.equal([...store.values()].some(value => value.includes(old.jobId)), false)
})

test('a missing recent receipt cannot be replaced or retried by selecting an earlier pass', async t => {
  const { render, text, select, recent, old, evidence, action, calls } = historyClient(t)
  Object.assign(recent, { status: 'unknown', exitConfirmed: false, current: null, tests: null })
  evidence.partial = true
  let tree = await render()
  assert.match(text(tree), /Original job not found/)
  assert.match(text(tree), /History may be incomplete/)
  assert.equal(action(tree, 'plan'), undefined)
  await action(tree, 'refresh')()
  assert.equal(calls.at(-1).id, recent.jobId)
  assert.equal(calls.at(-1).runId, recent.runId)
  await select(await render(), old).onClick()
  tree = await render()
  assert.match(text(tree), /Check the most recent run/)
  assert.equal(action(tree, 'plan'), undefined)
  assert.ok(calls.every(q => ['info', 'ctestReview'].includes(q.op)))
})

test('a scope or permission change while browsing evidence drops previous results before any other task read', async t => {
  for (const key of ['sessionId', 'workspaceId', 'scope', 'targetRevision', 'policy']) {
    const { render, text, select, old, calls, target } = historyClient(t)
    const first = await render()
    target[key] = 'changed'
    await select(first, old).onClick()
    const tree = await render()
    assert.match(text(tree), /Workspace changed/)
    assert.doesNotMatch(text(tree), /Inputs match|Files matched/)
    assert.deepEqual(calls.map(q => q.op), ['info', 'ctestReview', 'info'])
  }
})

test('saving during an in-flight review prevents a late response from restoring a current verdict', async t => {
  const { render, text, action, dispatch, hooks } = historyClient(t)
  const tree = await render()
  let release
  hooks.pause = () => new Promise(resolve => { release = resolve })
  const pending = action(tree, 'refresh')()
  dispatch('rw-file-saved', { detail: 'alpha' })
  release()
  await pending
  const updated = text(await render())
  assert.match(updated, /Current files unverified/)
  assert.doesNotMatch(updated, /Inputs match|Files matched/)
})
