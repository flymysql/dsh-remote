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
  const opened = [], calls = []
  let current = 'other', mountedListener
  const sessions = { original: { cwd: mirror.dir }, other: { cwd: '/local' } }
  const ui = mountClient({
    effectDependencies: true,
    window: {
      localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
      dispatchEvent: event => ui.dispatchWindowEvent(event.type, event),
    },
    services: {
      sessions: { list: { getSnapshot: () => ({ byId: sessions }) } },
      uiWorkspace: { openSession: id => opened.push(id) },
      sidebarRight: {
        mounted: { getSnapshot: () => current, subscribe: f => { mountedListener = f; return () => { mountedListener = null } } },
        openTabIn: (...args) => opened.push(args),
      },
    },
    fetch: async (url, init = {}) => {
      const path = new URL(url, 'http://localhost').pathname
      if (path.endsWith('/machines')) return reply({ machines: [machine] })
      if (path.endsWith('/bindings')) return reply({ mirrors: [mirror] })
      if (!path.endsWith('/studio')) return reply({ entries: [] })
      const data = JSON.parse(init.body)
      calls.push(data)
      if (data.op === 'info') return reply(options.info || info)
      if (data.op === 'log') {
        if (options.missing) return reply({ ok: false, error: 'No such task' })
        return reply({ ...(options.job || job), chunk: data.metadataOnly ? '' : btoa('saved log'), offset: 9 })
      }
      if (data.op === 'flows') return reply({ flows: options.flows })
      if (data.op === 'stopFlow') return reply({ id: data.id })
      if (data.op === 'jobs') return reply({ jobs: [job] })
      if (data.op === 'launch') return reply({ ...job, id: 'f'.repeat(32), command: data.command })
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
    assert.deepEqual(calls, [], 'picker must not probe SSH')
    current = 'original'
    mountedListener()
    assert.deepEqual(opened[2], ['original', 'dsh-remote/changes'])
    ui.resetState()
    return render()
  }
  const mountSession = id => { current = id; mountedListener?.() }
  return { ui, storage, calls, chooser, resume, render, sessions, opened, mountSession, picker }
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
  assert.ok(calls.slice(1).every(c => c.id === job.id && c.sessionId === sessionId && c.scope === info.scope))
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
  const { ui, chooser, sessions, calls, storage } = fixture(t)
  sessions.original.cwd = '/local'
  assert.doesNotMatch(ui.textOf(await chooser()), /找回任务/)
  sessions.original.cwd = mirror.dir
  const tree = await chooser()
  const remove = ui.buttons(tree).find(b => b.title === '仅移除此快捷入口')
  remove.el.props.onClick({ stopPropagation() {} })
  assert.deepEqual(JSON.parse(storage.get(key)), [])
  assert.deepEqual(calls, [])
})

test('manual launch stores a bounded non-executable receipt without the command, label or output', async t => {
  const { ui, storage, resume, render } = fixture(t)
  ui.button(await resume(), /所有任务/).el.props.onClick()
  await ui.tick()
  const tasks = await render()
  const input = ui.elements(tasks).find(e => e.props['aria-label'] === '远端 Shell 命令').props
  input.onChange({ target: { value: 'private-command' } })
  ui.button(await render(), /启动持久任务/).el.props.onClick()
  await ui.tick()
  ui.button(await render(), /^确认执行$/).el.props.onClick()
  await ui.tick()
  const saved = JSON.parse(storage.get(key))
  assert.equal(saved.length, 2)
  assert.deepEqual(saved[0], { ...receipt, jobId: 'f'.repeat(32), at: saved[0].at })
  assert.ok(Number.isFinite(saved[0].at))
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


test('workflow cancellation separates schedule and process state and keeps the unresolved job accessible', async t => {
  const step = { id: 'original-id', name: 'build', status: 'submitting', target: 'dev:/src/app', command: 'make' }
  const flow = { id: 'original-flow', state: 'running', started: Date.now(), steps: [step] }
  const { ui, calls, resume, render } = fixture(t, { flows: [flow] })
  ui.button(await resume(), /^流水线$/).el.props.onClick()
  await ui.tick()
  let tree = await render()
  assert.match(ui.textOf(tree), /提交待核实/)
  assert.equal(ui.button(tree, /^日志$/).el.props.disabled, false)
  flow.state = 'cancelled'
  step.status = 'unknown'
  ui.button(tree, /^刷新$/).el.props.onClick()
  await ui.tick()
  tree = await render()
  assert.match(ui.textOf(tree), /已取消后续调度/)
  assert.match(ui.textOf(tree), /进程退出待核实/)
  assert.equal(ui.button(tree, /^日志$/).el.props.disabled, false)
  assert.equal(ui.button(tree, /^删除$/).el.props.disabled, true)
  assert.equal(ui.button(tree, /^复用$/).el.props.disabled, true)
  ui.button(tree, /重新核实并请求停止/).el.props.onClick()
  assert.equal(calls.some(c => c.op === 'stopFlow'), false)
  ui.button(await render(), /^确认执行$/).el.props.onClick()
  await ui.tick()
  assert.deepEqual(calls.filter(c => c.op === 'stopFlow').map(c => c.id), [flow.id])
  step.status = 'succeeded'
  ui.button(await render(), /^刷新$/).el.props.onClick()
  await ui.tick()
  tree = await render()
  assert.match(ui.textOf(tree), /succeeded/)
  assert.doesNotMatch(ui.textOf(tree), /进程退出待核实/)
  assert.equal(ui.button(tree, /^删除$/).el.props.disabled, false)
  assert.equal(calls.some(c => ['startFlow','launch'].includes(c.op)), false)
})
