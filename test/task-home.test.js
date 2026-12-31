import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const sessionId = 'original'
const mirror = { dir: '/home/dsh/remote/dev-user-22/app', host: 'dev', username: 'user', port: 22, remotePath: '/code/app' }
const machine = { id: 'dev', name: 'Linux', host: 'dev', port: 22, username: 'user', recentWorkspaces: [] }
const session = { title: '修复路由', cwd: mirror.dir }
const location = { sessionId, scope: 'a'.repeat(64), workspaceId: 'ws_' + '1'.repeat(24), targetRevision: 'rev_' + '2'.repeat(16) }
const info = { ...location, policy: 'workspace-write', workspace: mirror.remotePath, host: mirror.host }
const uuid = c => [8, 4, 4, 4, 12].map(n => c.repeat(n)).join('-')
const at = 1700000000000
const task = { ...location, taskId: uuid('b'), runId: uuid('c'), kind: 'ssh', jobId: 'c'.repeat(32), at, status: 'running',
  checkedAt: at + 1000, access: 'available', events: [{ at, status: 'submitting' }, { at: at + 1000, status: 'running' }] }
const reply = (value, status = 200) => ({ ok: status === 200, status, json: async () => ({ ok: status === 200, ...value }) })
const failure = status => reply({ error: 'private path /must-not-leak' }, status)
const button = (ui, tree, attr, id) => ui.buttons(tree).find(b => b.el.props[attr] === id)?.el.props

function fixture(t, options = {}) {
  const sessions = options.sessions || { original: { ...session } }
  const calls = [], opened = []
  const tasks = options.tasks || [task]
  const ui = mountClient({
    effectDependencies: true,
    window: {
      localStorage: { getItem: k => k.startsWith('dsh-remote.jobs.v1:') ? JSON.stringify(options.saved || []) : null },
      dispatchEvent: event => ui.dispatchWindowEvent(event.type, event),
    },
    services: {
      sessions: { list: { getSnapshot: () => ({ byId: sessions }) } },
      uiWorkspace: { openSession: id => opened.push(id) },
      sidebarRight: { mounted: { getSnapshot: () => sessionId }, openTabIn: (...args) => opened.push(args) },
    },
    fetch: async (url, init = {}) => {
      const path = new URL(url, 'http://localhost').pathname
      if (path.endsWith('/machines')) return reply({ machines: options.machines || [machine] })
      if (path.endsWith('/bindings')) return reply({ mirrors: [mirror] })
      if (!path.endsWith('/studio')) return reply({ entries: [] })
      const req = JSON.parse(init.body)
      calls.push(req)
      if (req.op === 'taskIndex') return options.index?.(req) || reply({ version: 1, tasks })
      if (req.op === 'taskDetail') return options.detail?.(req) || reply({ task: tasks.find(row => row.runId === req.runId) })
      if (req.op === 'info') return reply(options.info || info)
      if (req.op === 'log' || req.op === 'taskStepLog') return reply({
        id: req.id, kind: 'task', status: 'succeeded', chunk: req.metadataOnly ? '' : btoa('historical log'), offset: 14,
      })
      if (req.op === 'ctestReview') return reply(options.review)
      if (req.op === 'ctestPlan') return reply({ digest: 'f'.repeat(64), jobId: '2'.repeat(32), command: 'ctest' })
      throw Error('Unexpected operation ' + req.op)
    },
  })
  t.after(() => ui.dispose())
  let picker
  const render = () => ui.settleComponent(picker.type, picker.props)
  const chooser = async () => {
    ui.resetState()
    const directory = await ui.settleComponent(ui.component('sidebar.workspaces.directoryFlow'), {
      open: true, initialTab: 'remote', onCancel: () => opened.push('close'), onPicked: () => opened.push('new project'),
    })
    picker = ui.components(directory).find(c => c.type.name === 'RemoteProjectChooser')
    ui.resetState()
    return render()
  }
  const studio = () => {
    ui.resetState()
    return ui.settleComponent(ui.body('dsh-remote/changes'), {
      sessionId, useTabInfo: () => ({ tab: { visible: true, actions: {} } }),
    })
  }
  const inspect = async (tree, id = task.runId) => {
    await button(ui, tree, 'data-rw-task-run', id).onClick()
    return render()
  }
  const action = (tree, id) => button(ui, tree, 'data-rw-task-action', id)
  return { ui, sessions, calls, opened, chooser, inspect, action, render, studio }
}

test('host history survives empty browser storage and recents, separates names, searches and sends only visible session ids', async t => {
  const sessions = { original: session, second: session, third: session, hidden: { ...session, hidden: true },
    nested: { cwd: mirror.dir + '/child' }, archived: { ...session, archived: true }, local: { cwd: '/home' } }
  const tasks = ['original', 'second', 'third'].map((id, i) =>
    ({ ...task, at: at - i, sessionId: id, runId: uuid('cde'[i]), jobId: 'cde'[i].repeat(32) }))
  const { ui, chooser, render, calls, opened } = fixture(t, { sessions, tasks: [...tasks, task,
    { ...task, runId: uuid('9'), sessionId: 'hidden' }, { ...task, runId: 'bad' }, { ...task, runId: uuid('3'), kind: 'service' }] })
  const tree = await chooser()
  const rows = ui.buttons(tree).filter(b => b.el.props['data-rw-task-run'])
  assert.equal(rows.length, 3)
  for (const [i, row] of rows.entries()) {
    assert.match(row.label, /修复路由 · Linux · \/code\/app/)
    assert.ok(row.label.includes('SSH #' + (i + 1)))
  }
  ui.inputs(tree)[0].onChange({ target: { value: 'eeeeeeee' } })
  assert.equal(ui.buttons(await render()).filter(b => b.el.props['data-rw-task-run']).length, 1)
  assert.deepEqual(calls, [{ op: 'taskIndex', sessionIds: ['original', 'second', 'third'], sessionId: null, scope: null }])
  assert.deepEqual(opened, [])
})

test('index requests are bounded and the merged list stays within the last 100 runs', async t => {
  const sessions = Object.fromEntries(Array.from({ length: 257 }, (_, i) => ['r' + i, session]))
  const index = ({ sessionIds }) => reply({ version: 1, tasks: sessionIds.slice(0, 100).map(id => {
    const n = Number(id.slice(1))
    return { ...task, at: at + n, sessionId: id, runId: n.toString(16).padStart(8, '0') + task.runId.slice(8) }
  }) })
  const { ui, chooser, calls, render } = fixture(t, { sessions, index })
  const tree = await chooser()
  ui.button(tree, /查看更多任务/).el.props.onClick()
  const rows = ui.buttons(await render()).filter(b => b.el.props['data-rw-task-run'])
  assert.equal(rows.length, 100)
  assert.equal(rows[0].el.props['data-rw-task-run'].slice(0, 8), '00000100')
  assert.deepEqual(calls.map(c => c.sessionIds.length), [256, 1])
})

test('details are read-only, show state transitions and permitted references, then reopen the exact SSH log', async t => {
  const detail = () => reply({ task, references: [{ kind: 'unidock', id: 'ref-42', status: 'ready' }, { kind: 'other', id: 'not-visible' }] })
  const { ui, chooser, inspect, action, calls, opened, studio } = fixture(t, { detail })
  const tree = await inspect(await chooser())
  assert.equal(tree.props['data-rw-task-detail'], task.runId)
  assert.match(ui.textOf(tree), /上次核实.*提交中.*运行中.*Unidock.*ref-42.*ready/s)
  assert.doesNotMatch(ui.textOf(tree), /not-visible|停止任务|提交命令/)
  assert.deepEqual(calls[1], { op: 'taskDetail', sessionId, scope: task.scope, runId: task.runId })
  assert.deepEqual(opened, [])
  action(tree, 'log').onClick()
  assert.deepEqual(opened, [sessionId, [sessionId, 'dsh-remote/changes'], 'close'])
  const log = await studio()
  assert.equal(log.props['data-rw-studio'], 'jobs')
  assert.match(ui.textOf(log), /historical log/)
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'taskDetail', 'info', 'log', 'log'])
  assert.ok(calls.slice(3).every(c => c.id === task.jobId && c.runId === task.runId && c.sessionId === sessionId && c.scope === task.scope))
})

test('workflow history follows its own run and original step rather than the current recurring run', async t => {
  const steps = [{ id: uuid('8'), status: 'succeeded' }, { id: uuid('9'), status: 'skipped' }]
  const flow = { ...task, kind: 'flow', jobId: task.taskId, steps }
  const { ui, calls, chooser, inspect, action, studio } = fixture(t, { tasks: [flow] })
  const tree = await inspect(await chooser())
  assert.equal(button(ui, tree, 'data-rw-step-id', steps[1].id).disabled, true)
  assert.equal(action(tree, 'log'), undefined)
  action(tree, 'step').onClick()
  const log = await studio()
  assert.equal(log.props['data-rw-studio'], 'flow')
  assert.match(ui.textOf(log), /historical log/)
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'taskDetail', 'info', 'taskStepLog'])
  assert.deepEqual(calls.at(-1), { sessionId, scope: task.scope, op: 'taskStepLog', id: steps[0].id, runId: task.runId, offset: 0, tail: true })
})

test('CTest history compares inputs, reads only the selected evidence and links explicit preview to that run', async t => {
  const check = { ...task, kind: 'ctest', status: 'succeeded' }
  const tests = { total: 2, passed: 2, failed: 0, skipped: 0 }
  const review = { current: false, tests, job: { id: task.jobId, status: check.status, exitCode: 0, ctest: { digest: 'f'.repeat(64), files: 2 } } }
  const detail = () => reply({ task: check, tests, current: false })
  const { ui, calls, chooser, inspect, action, studio } = fixture(t, { tasks: [check], detail, review })
  const tree = await inspect(await chooser())
  assert.match(ui.textOf(tree), /输入已变化.*通过 2 \/ 2/)
  action(tree, 'review').onClick()
  const panel = await studio()
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'taskDetail', 'info', 'ctestReview'])
  assert.equal(calls.at(-1).id, task.jobId)
  assert.equal(calls.at(-1).runId, task.runId)
  assert.equal(ui.elements(panel).find(el => el.props['data-rw-project-review'] != null).props['data-rw-phase'], 'stale')
  await button(ui, panel, 'data-rw-check', 'plan').onClick()
  assert.equal(calls.at(-1).previousJobId, task.jobId)
  assert.equal(calls.at(-1).op, 'ctestPlan')
})

test('a partial index keeps healthy records and a non-blocking warning after detail refresh and back', async t => {
  const index = () => reply({ version: 1, partial: true, tasks: [task] })
  const { ui, chooser, inspect, action, render, calls } = fixture(t, { index })
  const tree = await chooser()
  assert.match(ui.textOf(tree), /部分记录损坏，请到原会话核实/)
  assert.match(ui.textOf(tree), /修复路由/)
  const detail = await inspect(tree)
  action(detail, 'back').onClick()
  assert.match(ui.textOf(await render()), /部分记录损坏，请到原会话核实/)
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'taskDetail'])
})

test('legacy services, absent history and unavailable index do not block the picker, and index retries are read only', async t => {
  const options = { index: () => failure(400) }
  const { ui, calls, chooser, render } = fixture(t, options)
  for (const response of [failure(400), reply({ version: 1, tasks: [] }), reply({ version: 2, tasks: [task] })]) {
    options.index = () => response
    const tree = await chooser()
    assert.match(ui.textOf(tree), /Linux/)
    assert.doesNotMatch(ui.textOf(tree), /继续工作|暂不可用|must-not-leak/)
  }
  options.index = () => failure(503)
  const tree = await chooser()
  options.index = undefined
  ui.button(tree, /任务列表暂不可用/).el.props.onClick()
  assert.match(ui.textOf(await render()), /继续工作/)
  assert.deepEqual(calls.map(c => c.op), Array(5).fill('taskIndex'))
})

test('one row keeps both the host inspection and the browser shortcut, and does not replace a mismatched target', async t => {
  const saved = [{ ...task, targetRevision: 'rev_' + '9'.repeat(16) }]
  const machines = [{ ...machine, recentWorkspaces: [mirror.remotePath] }]
  const { ui, chooser, calls, studio } = fixture(t, { saved, machines })
  const tree = await chooser()
  assert.equal(ui.elements(tree).filter(el => el.props['data-rw-kind'] === 'resume').length, 1)
  assert.ok(button(ui, tree, 'data-rw-task-run', task.runId))
  const shortcut = ui.button(tree, /找回任务 cccccccc/)
  assert.match(shortcut.label, /修复路由 · Linux · \/code\/app/)
  assert.match(shortcut.label, /位置不一致/)
  shortcut.el.props.onClick()
  assert.match(ui.textOf(await studio()), /执行位置已变化/)
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'info'])
})

test('explicitly denied rows never expose prior evidence or open the local shortcut', async t => {
  const tasks = [{ ...task, access: 'denied', status: 'unknown', events: [], checkedAt: null }]
  const machines = [{ ...machine, recentWorkspaces: [mirror.remotePath] }]
  const { ui, chooser, calls, inspect, action, opened, render } = fixture(t, { tasks, saved: [task], machines })
  const tree = await chooser()
  const denied = await inspect(tree)
  assert.match(ui.textOf(denied), /无权查看/)
  assert.doesNotMatch(ui.textOf(denied), /运行中|Unidock|查看原日志/)
  action(denied, 'back').onClick()
  ui.button(await render(), /找回任务/).el.props.onClick()
  assert.match(ui.textOf(await render()), /无权查看/)
  assert.deepEqual(opened, [])
  assert.deepEqual(calls.map(c => c.op), ['taskIndex'])
})

test('disconnect, permission loss, target drift and mismatched replies hide old content and cannot direct a different run', async t => {
  const detail = () => reply({ task, references: [{ kind: 'unidock', id: 'ref-42', status: 'ready' }] })
  const options = { detail }
  const { ui, chooser, inspect, action, render, calls, opened } = fixture(t, options)
  let tree = await inspect(await chooser())
  for (const [response, label] of [
    [failure(503), /暂时无法连接/],
    [failure(404), /找不到原任务/],
    [failure(409), /执行位置已变化/],
    [reply({ task: { ...task, workspaceId: 'ws_' + '9'.repeat(24) } }), /执行位置已变化/],
    [reply({ task: { ...task, runId: uuid('3') } }), /执行位置已变化/],
    [failure(403), /无权查看/],
  ]) {
    assert.match(ui.textOf(tree), /ref-42/)
    options.detail = () => response
    await action(tree, 'refresh').onClick()
    tree = await render()
    assert.match(ui.textOf(tree), label)
    assert.doesNotMatch(ui.textOf(tree), /ref-42|must-not-leak|运行中|上次核实/)
    assert.equal(action(tree, 'log'), undefined)
    options.detail = detail
    await action(tree, 'refresh').onClick()
    tree = await render()
  }
  assert.deepEqual(opened, [])
  assert.ok(calls.slice(1).every(c => c.op === 'taskDetail' && c.runId === task.runId))
})

test('a late response cannot replace a different run or survive the loss of its visible session', async t => {
  const other = { ...task, runId: uuid('d'), jobId: 'd'.repeat(32), at: at + 1000 }
  let finish
  const detail = req => req.runId === task.runId ? new Promise(resolve => { finish = resolve }) : reply({ task: other })
  const { ui, chooser, inspect, action, render, sessions, opened, calls } = fixture(t, { tasks: [task, other], detail })
  const pending = inspect(await chooser())
  const loading = await render()
  assert.match(ui.textOf(loading), /正在核实/)
  action(loading, 'back').onClick()
  const tree = await inspect(await render(), other.runId)
  assert.equal(tree.props['data-rw-task-detail'], other.runId)
  finish(reply({ task, references: [{ kind: 'unidock', id: 'secret', status: 'ready' }] }))
  await pending
  const current = await render()
  assert.doesNotMatch(ui.textOf(current), /secret/)
  assert.equal(current.props['data-rw-task-detail'], other.runId)
  sessions.original.cwd = '/local'
  action(current, 'log').onClick()
  assert.doesNotMatch(ui.textOf(await render()), /继续工作|查看原日志|secret/)
  assert.deepEqual(opened, [])
  assert.deepEqual(calls.map(c => c.op), ['taskIndex', 'taskDetail', 'taskDetail'])
})

test('a review links only to previous runs with the same task, session, scope and target', async t => {
  const original = { ...task, kind: 'ctest' }
  const previous = { ...original, runId: uuid('5'), jobId: '5'.repeat(32), at: at - 1000 }
  const other = { ...original, runId: uuid('6'), jobId: '6'.repeat(32), targetRevision: 'rev_' + '8'.repeat(16) }
  const { ui, chooser, inspect, action, render, calls } = fixture(t, { tasks: [original, previous, other] })
  const tree = await inspect(await chooser())
  assert.match(ui.textOf(tree), /同一任务的其他轮次 · 1/)
  const run = action(tree, 'run')
  assert.equal(run['data-rw-other-run'], previous.runId)
  await run.onClick()
  assert.equal((await render()).props['data-rw-task-detail'], previous.runId)
  assert.deepEqual(calls.slice(1).map(c => c.runId), [original.runId, previous.runId])
})
