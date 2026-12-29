import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'
import { fileChange } from '../lib/file-changes.js'

function fixture(t, calls, { list, fetch } = {}) {
  const opened = []
  const chat = {
    locations: { getTurn: turn => turn === 7 ? calls.map((_, i) => i) : [] },
    nodes: { get: i => ({ kind: 'tool-call', data: { root: calls[i] } }) },
  }
  const ui = mountClient({ fetch, services: {
    sessions: { list, binding: id => id === 'session-a' ? id : undefined },
    uiConversation: { binding: () => ({ target: () => ({ getSnapshot: () => chat }) }) },
    sidebarRight: { openResourceIn: (...args) => opened.push(args) },
  } })
  t.after(() => ui.dispose())
  const { decl, comp } = ui.registered.get('conversation.chat.turnTail')
  const render = (turn = 7, status = 'closed', id = 'session-a', reason) =>
    comp({ ...decl.inject(id), turn: { turn, status, end: reason && { data: { reason: { kind: reason } } } } })
  return { ui, render, opened }
}
const result = (path, name = 'rw_edit', overrides = {}) => ({
  kind: 'tool-result', name, meta: fileChange(path, 'edit', 'old', 'new'), ...overrides,
})

test('turn summary groups native and nested edits by path and opens the remote resource in its own session', t => {
  const { ui, render, opened } = fixture(t, [
    result('/src/a.js'),
    { name: 'run_code', subCalls: [result('/src/a.js', 'rw_append'), result('/src/b.js', 'rw_write_file')] },
    result('/src/failed', 'rw_edit', { isError: true }),
    result('/src/skipped', 'rw_edit', { meta: fileChange('/src/skipped', 'edit', 'same', 'same') }),
    result('/src/read', 'rw_read_file'),
  ])
  assert.equal(render(7, 'open'), null)
  assert.equal(render(6), null)
  assert.equal(render(7, 'closed', 'session-b'), null)
  const tree = render()
  const panel = tree.props.children
  assert.match(panel.props.title, /2/)
  assert.match(ui.textOf(panel.props.accessory), /\+3\s*−3/)
  const files = ui.buttons(tree).filter(b => b.el.props['data-rw-turn-file'])
  assert.deepEqual(files.map(b => b.title), ['/src/a.js', '/src/b.js'])
  files[0].el.props.onClick()
  assert.deepEqual(opened, [['session-a', 'dsh-resource://dsh-remote/session-a/%2Fsrc%2Fa.js']])
  assert.equal(ui.components(tree).filter(c => c.type.name === 'AppliedChangeView').length, 3)
})

test('a turn file stays remote when the session cwd uses the macOS real path of a mirror', async t => {
  const reads = []
  const { ui, render, opened } = fixture(t, [result('/src/a.js')], {
    list: { getSnapshot: () => ({ byId: { 'session-a': { cwd: '/private/var/tmp/mirror' } } }) },
    fetch: async (url, opts) => {
      if (url === '/dsh-remote/read') reads.push(JSON.parse(opts.body))
      const data = url === '/dsh-remote/bindings'
        ? { mirrors: [{ dir: '/var/tmp/mirror', remotePath: '/src' }] }
        : { ok: true, content: 'remote content' }
      return { ok: true, status: 200, json: async () => data }
    },
  })
  await ui.tick()
  ui.buttons(render()).find(b => b.el.props['data-rw-turn-file']).el.props.onClick()
  const [[sessionId, address]] = opened
  await ui.settleComponent(ui.body('dsh-remote/file'), {
    sessionId, useTabInfo: () => ({ tab: { visible: true, navigation: { address } } }),
  })
  assert.equal(reads.length, 1)
  assert.equal(reads[0].sessionId, 'session-a')
  assert.equal(reads[0].path, '/src/a.js')
  assert.equal(reads[0].workspace, undefined)
})

test('turn summary reports unavailable totals and never infers edits from plain text', t => {
  const calls = [result('/one', 'rw_edit', { meta: undefined, content: 'edited /one' })]
  const { ui, render } = fixture(t, calls)
  assert.equal(render(), null)
  calls.push(result('/two', 'rw_write_file', { meta: fileChange('/two', 'write', undefined, 'new') }))
  assert.match(ui.textOf(render().props.children.props.accessory), /统计不完整/)
})

test('a host without chat bindings keeps per-tool cards without the turn summary', t => {
  const ui = mountClient()
  t.after(() => ui.dispose())
  assert.equal(ui.registered.has('conversation.chat.turnTail'), false)
  assert.equal(typeof ui.body('rw_edit'), 'function')
})

test('activity counts nested commands once, only matches retries on the same host and directory', t => {
  const command = (id, code, cwd = '/src', host = 'one') => ({
    kind: 'tool-result', callId: id, name: 'rw_exec', call: { argsRaw: JSON.stringify({ command: 'make' }) },
    meta: { kind: 'dsh-remote.exec', version: 1, host, cwd, code, status: code ? 'failed' : 'completed' },
  })
  const first = command('a', 1)
  const calls = [{ name: 'run_code', subCalls: [first, command('b', 0)] }, first]
  const { ui, render } = fixture(t, calls)
  assert.match(ui.textOf(render()), /1 \/ 2/)
  assert.match(ui.textOf(render()), /重试成功/)
  calls[0].subCalls[1] = command('c', 0, '/else')
  assert.match(ui.textOf(render()), /失败或中断/)
  calls[0].subCalls[1] = command('d', 0, '/src', 'two')
  assert.match(ui.textOf(render()), /失败或中断/)
  assert.equal(render(7, 'closed', 'session-b'), null)
})

test('activity never claims success for missing exit data, background or unfinished calls', t => {
  const calls = [{ name: 'rw_exec', kind: 'tool-result', content: [{ type: 'text', text: 'PASS' }] },
    { name: 'rw_exec', phase: 'start' },
    { name: 'rw_exec', kind: 'tool-result', meta: { kind: 'dsh-remote.exec', version: 1, status: 'background' } }]
  const { ui, render } = fixture(t, calls)
  assert.match(ui.textOf(render()), /0 \/ 3/)
  assert.match(ui.textOf(render()), /结果待确认/)
})

test('#687 completed turn distinguishes earlier failures from a successful retry', t => {
  const command = (id, command, code, overrides = {}) => ({
    kind: 'tool-result', callId: id, name: 'rw_exec', call: { argsRaw: JSON.stringify({ command }) },
    meta: { kind: 'dsh-remote.exec', version: 1, host: 'dev', cwd: '/app',
      code, status: code ? 'failed' : 'completed', ...overrides },
  })
  const first = command('a', 'python broken.py', 1)
  const next = command('b', 'python corrected.py', 0)
  const calls = [first, next]
  const { ui, render } = fixture(t, calls)
  const summary = (reason = 'completed') => ui.textOf(render(7, 'closed', 'session-a', reason))
  assert.match(summary(), /1 \/ 2/)
  assert.match(summary(), /历史失败/)
  assert.doesNotMatch(summary(), /重试成功/)
  for (const reason of ['aborted', 'blocked', 'error']) assert.match(summary(reason), /失败或中断/)
  assert.match(ui.textOf(render()), /失败或中断/)
  assert.equal(render(7, 'open'), null)

  for (const overrides of [{ host: 'other' }, { cwd: '/else' }, { code: null }, { status: 'background' }]) {
    calls[1] = command('b', 'python corrected.py', 0, overrides)
    assert.match(summary(), /失败或中断/)
  }
  calls[1] = { ...next, callTime: 100 }
  calls[0] = { ...first, time: 110 }
  assert.match(summary(), /失败或中断/)
  calls[1].callTime = 115
  assert.match(summary(), /历史失败/)
  calls[0] = command('a', 'make', null, { status: 'failed' })
  assert.match(summary(), /失败或中断/)
  calls[1] = next
  for (const status of ['stopped', 'timeout']) {
    calls[0] = command('a', 'make', 1, { status })
    assert.match(summary(), /失败或中断/)
  }
  calls[0] = first
  calls.push(command('c', 'make', 1))
  assert.match(summary(), /失败或中断/)
  calls.splice(1, 2, command('d', 'python broken.py', 0))
  assert.match(summary(), /重试成功/)
})
