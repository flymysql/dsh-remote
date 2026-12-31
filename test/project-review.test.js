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
