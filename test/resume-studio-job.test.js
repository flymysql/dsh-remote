import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const key = 'dsh-remote.jobs.v1:/dsh-remote/studio'
const mirror = { dir: '/home/user/.dsh/remote-workspaces/dev-user-22/app', host: 'dev', port: 22, username: 'user', remotePath: '/src/app' }
const machine = { id: 'machine', name: 'Linux', host: 'dev', port: 22, username: 'user', recentWorkspaces: ['/src/app'] }
const sessionId = 'original'
const info = { sessionId, scope: 'a'.repeat(64), workspaceId: 'ws_' + '1'.repeat(24), targetRevision: 'rev_' + '2'.repeat(16), workspace: '/src/app', host: 'dev', policy: 'workspace-write' }
const job = { id: 'e'.repeat(32), status: 'unknown', label: 'not for local storage', heartbeat: 1700000000, created: 1699999990, kind: 'task' }
const receipt = { sessionId, scope: info.scope, workspaceId: info.workspaceId, targetRevision: info.targetRevision, jobId: job.id, at: 1700000000000 }
const tab = { sessionId, useTabInfo: () => ({ tab: { visible: true, actions: {} } }) }
const reply = value => ({ ok: true, status: 200, json: async () => ({ ok: true, ...value }) })

function fixture(t, options = {}) {
  const storage = new Map([[key, JSON.stringify(options.saved ?? [receipt])]])
  const opened = [], calls = [], indexReads = []
  let current = 'other', mountedListener
  const sessions = { original: { cwd: mirror.dir }, other: { cwd: '/local' } }
  const ui = mountClient({
    effectDependencies: true,
    window: {
      localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
      dispatchEvent: event => {
        if (event.type === 'rw-studio-open') options.onStudio?.(event.detail)
        ui.dispatchWindowEvent(event.type, event)
      },
    },
    services: {
      sessions: { list: { getSnapshot: () => ({ byId: sessions }) } },
      uiWorkspace: { openSession: id => opened.push(id) },
      sidebarRight: {
        mounted: { getSnapshot: () => current, subscribe: f => { mountedListener = f; return () => { mountedListener = null } } },
        openTabIn: (...args) => opened.push(args),
        ...options.sidebar,
      },
    },
    fetch: async (url, init = {}) => {
      const path = new URL(url, 'http://localhost').pathname
      if (path.endsWith('/machines')) return reply({ machines: [machine] })
      if (path.endsWith('/bindings')) return reply({ mirrors: [mirror] })
      if (!path.endsWith('/studio')) return reply({ entries: [] })
      const data = JSON.parse(init.body)
      // Read-only host history is independent of the remote operations below.
      if (data.op === 'taskIndex') {
        indexReads.push(data)
        return reply({ version: 1, tasks: [] })
      }
      calls.push(data)
      if (data.op === 'info') return reply(options.info || info)
      if (data.op === 'log') {
        if (options.missing) return reply({ ok: false, error: 'No such task' })
        return reply({ ...(options.job || job), chunk: data.metadataOnly ? '' : btoa('saved log'), offset: 9 })
      }
      if (data.op === options.offline) return reply({ ok: false, error: 'unavailable' })
      if (data.op === 'flows') return reply({ flows: options.flows })
      if (['stopFlow', 'serviceStop', 'cancel'].includes(data.op)) return reply({ id: data.id })
      if (data.op === 'jobs') return reply({ jobs: options.jobs || [job] })
      throw Error('Unexpected operation: ' + data.op)
    },
  })
  t.after(() => ui.dispose())
  let entry
  const picker = () => ui.settleComponent(entry.type, entry.props)
  const chooser = async () => {
    ui.resetState()
    const tree = await ui.settleComponent(ui.component('sidebar.workspaces.directoryFlow'), {
      open: true, initialTab: 'remote', onCancel: () => opened.push('close'), onPicked: () => opened.push('new project'),
    })
    entry = ui.components(tree).find(c => c.type.name === 'RemoteProjectChooser')
    ui.resetState()
    return picker()
  }
  const render = () => ui.settleComponent(ui.body('dsh-remote/changes'), tab)
  const resume = async () => {
    ui.button(await chooser(), /找回任务/).el.props.onClick()
    assert.deepEqual(opened, ['original', 'close'])
    assert.deepEqual(indexReads, [{ op: 'taskIndex', sessionIds: [sessionId], sessionId: null, scope: null }])
    assert.deepEqual(calls, [], 'picker must not probe SSH')
    current = 'original'
    mountedListener()
    assert.deepEqual(opened[2], ['original', 'dsh-remote/changes'])
    ui.resetState()
    return render()
  }
  const mountSession = id => { current = id; mountedListener?.() }
  return { ui, storage, calls, indexReads, chooser, resume, render, sessions, opened, mountSession, picker }
}

test('recent work opens only the original session and reads its task without replay', async t => {
  const { ui, calls, resume } = fixture(t, { job: { ...job, ctest: { digest: 'sample' } } })
  const tree = await resume()
  assert.equal(tree.props['data-rw-studio'], 'jobs')
  assert.match(ui.textOf(tree), /最近心跳/)
  assert.match(ui.textOf(tree), /当前结果未知/)
  assert.match(ui.textOf(tree), /saved log/)
  assert.match(ui.textOf(tree), /核对测试结果/)
  assert.doesNotMatch(ui.textOf(tree), /启动持久任务|清除记录/)
  assert.deepEqual(calls.map(c => c.op), ['info', 'log', 'log'])
  assert.ok(calls.slice(1).every(c => c.id === job.id && !('runId' in c) && c.sessionId === sessionId && c.scope === info.scope))
  assert.equal(calls[1].metadataOnly, true)
})

test('target drift and missing task require rechecking, never submission', async t => {
  const options = { info: { ...info, targetRevision: 'rev_' + '8'.repeat(16) } }
  const { ui, calls, resume, render } = fixture(t, options)
  let tree = await resume()
  assert.match(ui.textOf(tree), /执行位置已变化/)
  assert.deepEqual(calls.map(c => c.op), ['info'])
  options.info = info
  options.missing = true
  ui.button(tree, /核实原任务/).el.props.onClick()
  await ui.tick()
  tree = await render()
  assert.match(ui.textOf(tree), /No such task/)
  assert.match(ui.textOf(tree), /当前结果未知/)
  assert.deepEqual(calls.map(c => c.op), ['info', 'info', 'log'])
  assert.equal(calls[2].metadataOnly, true)
})

test('task shortcuts require a matching session mirror and can be removed without touching the remote', async t => {
  const { ui, chooser, sessions, calls, storage, indexReads } = fixture(t)
  sessions.original.cwd = '/local'
  assert.doesNotMatch(ui.textOf(await chooser()), /找回任务/)
  assert.deepEqual(indexReads, [], 'local-only sessions must not be sent to Studio')
  sessions.original.cwd = mirror.dir
  const tree = await chooser()
  const remove = ui.buttons(tree).find(b => b.title === '仅移除此快捷入口')
  remove.el.props.onClick({ stopPropagation() {} })
  assert.deepEqual(JSON.parse(storage.get(key)), [])
  assert.deepEqual(calls, [])
})

test('an original SSH job can be stopped after confirmation without a command editor or replay', async t => {
  const { ui, storage, calls, resume, render } = fixture(t, { job: { ...job, status: 'running' } })
  const tree = await resume()
  assert.equal(ui.inputs(tree).length, 0)
  assert.doesNotMatch(ui.textOf(tree), /手动工具|启动持久任务|所有任务|快照|新建任务|运行与联调/)
  assert.equal(ui.elements(tree).some(el => el.props['data-rw-tools-nav'] != null), false)
  ui.button(tree, /停止任务/).el.props.onClick()
  assert.equal(calls.some(c => c.op === 'cancel'), false)
  const pending = await render()
  assert.match(ui.textOf(pending), /not for local storage/)
  await ui.button(pending, /^确认执行$/).el.props.onClick()
  assert.deepEqual(calls.filter(c => c.op === 'cancel'), [{ sessionId, scope: info.scope, op: 'cancel', id: job.id, confirmed: true }])
  assert.equal(calls.some(c => ['launch', 'planTask', 'startFlow'].includes(c.op)), false)
  assert.deepEqual(JSON.parse(storage.get(key)), [receipt])
})

test('a target change while reviewing a stop blocks the request and clears previously read output', async t => {
  const options = { job: { ...job, status: 'running' } }
  const { ui, calls, resume, render } = fixture(t, options)
  ui.button(await resume(), /停止任务/).el.props.onClick()
  options.info = { ...info, targetRevision: 'rev_' + '9'.repeat(16) }
  await ui.button(await render(), /确认执行/).el.props.onClick()
  const tree = await render()
  assert.match(ui.textOf(tree), /执行位置已变化/)
  assert.doesNotMatch(ui.textOf(tree), /saved log|停止任务/)
  assert.deepEqual(calls.map(c => c.op), ['info', 'log', 'log', 'info'])
})

test('a later session switch cancels the pending task deep link', async t => {
  const { ui, chooser, sessions, opened, mountSession } = fixture(t)
  const entry = ui.button(await chooser(), /找回任务/)
  entry.el.props.onClick()
  mountSession('different')
  mountSession('original')
  assert.deepEqual(opened, ['original', 'close'])
  mountSession('other')
  entry.el.props.onClick()
  sessions.original.cwd = '/local'
  mountSession('original')
  assert.equal(opened.filter(Array.isArray).length, 0)
})

test('first visit waits for sidebar adoption after mounted and opens Studio exactly once in standard mode', async t => {
  let adopted = false
  const attempts = [], revealed = []
  const { ui, chooser, mountSession, render, calls, storage } = fixture(t, {
    onStudio: id => revealed.push(id),
    sidebar: {
      openTabIn(id, kind) {
        attempts.push([id, kind])
        if (adopted) return 'sidebar-tab'
      },
      tabsIn: () => [],
    },
  })
  ui.button(await chooser(), /找回任务/).el.props.onClick()
  mountSession('original')
  assert.deepEqual(revealed, [])
  ui.timers.flush(100)
  assert.equal(attempts.length, 2)
  assert.deepEqual(revealed, [])
  assert.deepEqual(calls, [])
  adopted = true // the host does not publish a second mounted event
  ui.timers.flush(100)
  ui.timers.flush(15000)
  assert.deepEqual(attempts, Array(3).fill([sessionId, 'dsh-remote/changes']))
  assert.deepEqual(revealed, [sessionId])
  assert.equal(storage.has('dsh-remote.ide-layout.v1'), false)
  ui.resetState()
  assert.match(ui.textOf(await render()), /saved log/)
  assert.deepEqual(calls.map(c => c.op), ['info', 'log', 'log'])
})

test('waiting for adoption stops on navigation back, target change, or timeout, even if the original session returns', async t => {
  let attempts = 0
  const revealed = []
  const { ui, chooser, mountSession, sessions } = fixture(t, {
    onStudio: id => revealed.push(id),
    sidebar: { openTabIn() { attempts++ }, tabsIn: () => [] },
  })
  const click = ui.button(await chooser(), /找回任务/).el.props.onClick
  click()
  mountSession('original')
  mountSession('other')
  mountSession('original')
  ui.timers.flush(200)
  assert.equal(attempts, 1)
  click()
  sessions.original.cwd = '/other'
  ui.timers.flush(200)
  assert.equal(attempts, 2)
  sessions.original.cwd = mirror.dir
  click()
  ui.timers.flush(15000)
  const expired = attempts
  ui.timers.flush(15000)
  assert.equal(attempts, expired)
  assert.deepEqual(revealed, [])
})

test('void-returning legacy sidebar controllers reveal a successful tab without repeated requests', async t => {
  let attempts = 0
  const revealed = []
  const { ui, chooser, mountSession } = fixture(t, {
    onStudio: id => revealed.push(id),
    sidebar: { openTabIn() { attempts++ } },
  })
  ui.button(await chooser(), /找回任务/).el.props.onClick()
  mountSession('original')
  ui.timers.flush(15000)
  assert.equal(attempts, 1)
  assert.deepEqual(revealed, [sessionId])
})

test('a stale or malformed local receipt cannot direct a different job or trigger an action', async t => {
  const { ui, calls, resume } = fixture(t, {
    job: { ...job, id: '0'.repeat(32) },
    saved: [{ ...receipt, jobId: [job.id] }, { ...receipt, op: 'launch', command: 'unsafe' }],
  })
  const tree = await resume()
  assert.match(ui.textOf(tree), /原 SSH 任务不可用/)
  assert.doesNotMatch(ui.textOf(tree), /saved log|unsafe/)
  assert.deepEqual(calls.map(c => c.op), ['info', 'log'])
  assert.equal(calls[1].command, undefined)
  assert.equal(calls[1].metadataOnly, true)
})

test('the picker rejects a changed binding between render and click', async t => {
  const { ui, chooser, calls, sessions, opened } = fixture(t)
  const tree = await chooser()
  sessions.original.cwd = '/local'
  ui.button(tree, /找回任务/).el.props.onClick()
  assert.deepEqual(opened, [])
  assert.deepEqual(calls, [])
})

test('recent tasks stay compact, searchable by current session title and job id, and bounded', async t => {
  const saved = Array.from({ length: 30 }, (_, i) => ({ ...receipt, jobId: i.toString(16).padStart(2, '0') + 'a'.repeat(30) }))
  const { ui, chooser, sessions, picker } = fixture(t, { saved })
  sessions.original.title = 'Inspect stale source'
  const tree = await chooser()
  const tasks = ui.buttons(tree).filter(b => /找回任务/.test(b.label))
  assert.equal(tasks.length, 3)
  assert.ok(tasks.every(task => task.label.includes('Inspect stale source · Linux · /src/app')))
  ui.button(tree, /查看更多任务/).el.props.onClick()
  assert.equal(ui.buttons(await picker()).filter(b => /找回任务/.test(b.label)).length, 24)
  ui.inputs(tree)[0].onChange({ target: { value: 'Inspect stale source' } })
  assert.match(ui.textOf(await picker()), /找回任务/)
  ui.inputs(tree)[0].onChange({ target: { value: saved[22].jobId } })
  assert.equal(ui.buttons(await picker()).filter(b => /找回任务/.test(b.label)).length, 1)
})

test('rechecking a changed target clears the old log and stops following the old job', async t => {
  const options = { job: { ...job, status: 'running', ctest: { digest: 'sample' } } }
  const { ui, calls, resume, render } = fixture(t, options)
  let tree = await resume()
  assert.match(ui.textOf(tree), /saved log/)
  options.info = { ...info, targetRevision: 'rev_' + '9'.repeat(16) }
  const baseline = calls.length
  ui.button(tree, /核实原任务/).el.props.onClick()
  await ui.tick()
  tree = await render()
  assert.match(ui.textOf(tree), /执行位置已变化/)
  assert.doesNotMatch(ui.textOf(tree), /saved log|核对测试结果|所有任务|启动持久任务/)
  assert.deepEqual(calls.slice(baseline).map(c => c.op), ['info'])
})


async function previewRuns(t, options) {
  const { ui, calls, resume, render } = fixture(t, options)
  ui.button(await resume(), /AI 工作记录/).el.props.onClick()
  const activity = await render()
  assert.equal(activity.props['data-rw-studio'], 'activity')
  assert.match(ui.textOf(activity), /AI 工作记录.*验收项目.*Git 改动/)
  assert.doesNotMatch(ui.textOf(activity), /手动工具|Manual tools|启动持久任务|所有任务|任务日志/)
  assert.equal(ui.elements(activity).some(el => el.props['data-rw-tools-nav'] != null), false)
  ui.buttons(activity).find(b => b.el.props['data-rw-view'] === 'runtime').el.props.onClick()
  const active = ui.components(await render()).find(c => c.type.name === 'ActiveRuns')
  ui.resetState()
  const runs = (props = {}) => ui.settleComponent(active.type, { ...active.props, ...props })
  const tree = await runs()
  return { ui, calls, tree, runs }
}

test('a redacted schedule remains stoppable from preview without exposing plan editing or other manual tools', async t => {
  const flow = { id: 'redacted-flow', state: 'failed', started: Date.now(), next: null, steps: [], targetChanged: true, warning: 'restore' }
  const { ui, calls, tree, runs } = await previewRuns(t, { flows: [flow] })
  assert.match(ui.textOf(tree), /执行位置或权限已变化/)
  assert.doesNotMatch(ui.textOf(tree), /复用|删除|日志|添加步骤|启动流水线/)
  const stop = ui.button(tree, /^停止和取消定时$/)
  assert.equal(stop.disabled, false)
  stop.el.props.onClick()
  assert.equal(calls.some(c => c.op === 'stopFlow'), false)
  await ui.button(await runs(), /^确认停止$/).el.props.onClick()
  assert.deepEqual(calls.filter(c => c.op === 'stopFlow'), [{ sessionId, scope: info.scope, op: 'stopFlow', id: flow.id, confirmed: true }])
  assert.equal(calls.some(c => ['startFlow', 'launch', 'flowLog', 'deleteFlow'].includes(c.op)), false)
})

test('preview distinguishes unresolved workflow exit from cancellation, hides finished schedules, and rechecks the target before stopping', async t => {
  const step = { id: 'original-id', name: 'build', status: 'unknown', target: 'dev:/src/app', command: 'private command' }
  const options = { flows: [{ id: 'original-flow', state: 'cancelled', started: Date.now(), steps: [step] }] }
  const { ui, calls, runs, tree } = await previewRuns(t, options)
  assert.match(ui.textOf(tree), /进程退出待核实/)
  assert.doesNotMatch(ui.textOf(tree), /private command|复用|删除/)
  ui.button(tree, /停止和取消定时/).el.props.onClick()
  options.info = { ...info, targetRevision: 'rev_' + '3'.repeat(16) }
  step.status = 'succeeded'
  await ui.button(await runs(), /确认停止/).el.props.onClick()
  const checked = await runs()
  assert.match(ui.textOf(checked), /执行位置已变化/)
  assert.doesNotMatch(ui.textOf(checked), /停止和取消定时|进程退出待核实/)
  assert.equal(calls.some(c => ['startFlow', 'launch', 'stopFlow'].includes(c.op)), false)
})

test('preview offers a stop only for owned, authorized services and never restarts a service', async t => {
  const jobs = [
    { ...job, kind: 'service', owned: true, status: 'running' },
    { ...job, id: 'a'.repeat(32), kind: 'service', owned: false, status: 'running' },
    { ...job, id: 'b'.repeat(32), kind: 'service', container: 'build', owned: true, status: 'running' },
  ]
  const { ui, calls, runs, tree } = await previewRuns(t, { jobs })
  const controls = ui.buttons(tree).filter(b => b.label === '停止')
  assert.deepEqual(controls.map(b => b.disabled), [false, true, true])
  controls[0].el.props.onClick()
  assert.equal(calls.some(c => c.op === 'serviceStop'), false)
  await ui.button(await runs(), /确认停止/).el.props.onClick()
  assert.deepEqual(calls.filter(c => c.op === 'serviceStop').map(c => c.id), [job.id])
  assert.equal(calls.some(c => /Restart|Start|launch/.test(c.op)), false)
})

test('an empty preview discovers new runs on focus, quiet polls and turn changes without launching', async t => {
  const options = { jobs: [], flows: [] }
  const { ui, tree, runs, calls } = await previewRuns(t, options)
  assert.equal(tree, null)
  const count = () => calls.filter(c => c.op === 'jobs').length
  const initial = count()
  ui.timers.flush(8000)
  await ui.tick()
  assert.equal(count(), initial)
  options.jobs = [{ ...job, status: 'running' }]
  ui.timers.flush(30000)
  await ui.tick()
  assert.ok(ui.button(await runs(), /^停止$/))
  assert.equal(count(), initial + 1)
  options.jobs = []
  ui.dispatchWindowEvent('focus')
  await ui.tick()
  assert.equal(await runs(), null)
  assert.equal(count(), initial + 2)
  options.jobs = [{ ...job, status: 'running' }]
  assert.ok(ui.button(await runs({ latestTurn: 2 }), /^停止$/))
  assert.equal(count(), initial + 3)
  await runs({ visible: false, latestTurn: 2 })
  ui.dispatchWindowEvent('focus')
  ui.timers.flush(30000)
  await ui.tick()
  assert.equal(count(), initial + 3)
  assert.ok(!calls.some(c => ['launch', 'startFlow', 'cancel', 'stopFlow'].includes(c.op)))
})

test('a failed preview query retains the other list and lets the user retry safely', async t => {
  const options = { jobs: [{ ...job, status: 'running' }], flows: [], offline: 'flows' }
  const { ui, tree, runs, calls } = await previewRuns(t, options)
  assert.ok(ui.button(tree, /^停止$/))
  assert.match(ui.textOf(tree), /流水线.*读取失败/)
  options.offline = null
  ui.button(tree, /^重试$/).el.props.onClick()
  const ready = await runs()
  assert.doesNotMatch(ui.textOf(ready), /读取失败/)
  ui.button(ready, /^停止$/).el.props.onClick()
  await runs()
  const before = calls.length
  ui.dispatchWindowEvent('focus')
  ui.timers.flush(30000)
  await ui.tick()
  assert.equal(calls.length, before)
  assert.ok(ui.button(await runs(), /^确认停止$/))
})
