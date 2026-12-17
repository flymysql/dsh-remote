import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'
import { fileChange } from '../lib/file-changes.js'

function fixture(t, calls) {
  const opened = []
  const chat = {
    locations: { getTurn: turn => turn === 7 ? calls.map((_, i) => i) : [] },
    nodes: { get: i => ({ kind: 'tool-call', data: { root: calls[i] } }) },
  }
  const ui = mountClient({ services: {
    sessions: { binding: id => id === 'session-a' ? id : undefined },
    uiConversation: { binding: () => ({ target: () => ({ getSnapshot: () => chat }) }) },
    sidebarRight: { openResourceIn: (...args) => opened.push(args) },
  } })
  t.after(() => ui.dispose())
  const { decl, comp } = ui.registered.get('conversation.chat.turnTail')
  const render = (turn = 7, status = 'closed', id = 'session-a') =>
    comp({ ...decl.inject(id), turn: { turn, status } })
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
