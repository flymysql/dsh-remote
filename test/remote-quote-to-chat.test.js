// The remote file editor can quote the current selection into
// the Conversation composer through the session-scope slot's inputActions.
//
// The floating pill is only a builder: the selected code + path + line range
// are handed to `inputActions.insertQuote`, which owns draft state and focus.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const CONTENT = 'alpha\nbeta\ngamma\ndelta\n'
const MIRROR = { dir: 'C:\\mirror\\proj', host: '10.0.0.9', port: 22, username: 'root', remotePath: '/srv/app', name: '' }

function fetchFor(content, calls) {
  return async (url, init) => {
    const u = String(url)
    const body = init && init.body ? JSON.parse(init.body) : null
    calls.push({ url: u, body })
    const reply = (obj) => ({ ok: true, status: 200, json: async () => obj })
    if (u.includes('/dsh-remote/bindings')) return reply({ mirrors: [MIRROR] })
    if (u.includes('/dsh-remote/read')) return reply({ content, mtime: 1, size: content.length })
    return reply({ ok: true })
  }
}

const fileProps = (quotes, ok = true) => ({
  sessionId: 's-1',
  useTabInfo: () => ({ tab: { visible: true, navigation: { address: 'dsh-resource://dsh-remote/file/' + encodeURIComponent('/srv/app/main.c'), params: {}, revision: 1 } } }),
  inputActions: { insertQuote: (text, summary) => { quotes.push({ text, summary }); return ok } },
})

async function mountFile(t, ok = true) {
  const calls = []
  const quotes = []
  const ui = mountClient({ fetch: fetchFor(CONTENT, calls), withCodeHighlighter: true })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/file')
  const props = fileProps(quotes, ok)
  let tree = await ui.settleComponent(body, props)
  return { ui, body, props, calls, quotes, tree: () => tree, setTree: (value) => { tree = value } }
}

test('selecting code in the remote editor quotes the line range into the chat composer', async (t) => {
  const ctx = await mountFile(t)
  const editor = ctx.ui.components(ctx.tree()).find((component) => component.type.name === 'HighlightedEditor')
  assert.ok(editor, 'the remote file editor is mounted')
  // Select "beta\ngamma": offsets 6..16 in CONTENT.
  const area = { value: CONTENT, selectionStart: 6, selectionEnd: 16 }
  assert.equal(typeof editor.props.onMouseUp, 'function', 'the textarea forwards mouseup so the pill can anchor at the release point')
  editor.props.onSelect({ currentTarget: area })
  editor.props.onMouseUp({ currentTarget: area, clientX: 300, clientY: 200 })
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))

  const pill = ctx.ui.elements(ctx.tree()).find((el) => el.props && el.props['data-rw-quote-selection'] !== undefined)
  assert.ok(pill, 'a selection surfaces the Quote-to-chat pill')
  assert.equal(ctx.ui.textOf(pill), '引用到对话')
  assert.ok(pill.props.onMouseDown, 'mousedown prevents the selection from collapsing before the click')
  const anchor = ctx.ui.elements(ctx.tree()).find((el) => el.props && el.props['data-rw-quote-pill'] !== undefined)
  assert.equal(anchor.props.style.left, 308, 'the pill follows the mouse release point horizontally')
  assert.equal(anchor.props.style.top, 218, 'the pill follows the mouse release point vertically')

  pill.props.onClick()
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))
  assert.equal(ctx.quotes.length, 1, 'the selection is handed to the session input once')
  const { text, summary } = ctx.quotes[0]
  assert.match(text, /`\/srv\/app\/main\.c:2-3`/, 'the quote names the file and the selected line range')
  assert.match(text, /```mocklang\nbeta\ngamma\n```/, 'the selected code goes into a fenced block with the host grammar')
  assert.equal(summary.label, '代码引用')
  assert.equal(summary.title, '/srv/app/main.c')
  assert.equal(summary.detail, 'L2–L3')
  assert.equal(summary.body, 'beta')
  assert.ok(!ctx.ui.elements(ctx.tree()).some((el) => el.props && el.props['data-rw-quote-selection'] !== undefined),
    'the pill disappears after the quote was accepted')
})

test('a refused quote keeps the selection pill so the reader can try again', async (t) => {
  const ctx = await mountFile(t, false)
  const editor = ctx.ui.components(ctx.tree()).find((component) => component.type.name === 'HighlightedEditor')
  editor.props.onSelect({ currentTarget: { value: CONTENT, selectionStart: 6, selectionEnd: 16 } })
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))
  const pill = ctx.ui.elements(ctx.tree()).find((el) => el.props && el.props['data-rw-quote-selection'] !== undefined)
  assert.ok(pill)
  pill.props.onClick()
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))
  assert.equal(ctx.quotes.length, 1, 'the input was asked once')
  assert.ok(ctx.ui.elements(ctx.tree()).some((el) => el.props && el.props['data-rw-quote-selection'] !== undefined),
    'a refused insertQuote (busy composer, blocked input, ...) leaves the pill up')
})

test('a full-line selection ends on its last quoted line and preserves nested fences', async t => {
  const ctx = await mountFile(t)
  const editor = ctx.ui.components(ctx.tree()).find(c => c.type.name === 'HighlightedEditor')
  const value = 'alpha\n```js\nbeta\n```\n'
  editor.props.onSelect({ currentTarget: { value, selectionStart: 6, selectionEnd: value.length } })
  const tree = await ctx.ui.settleComponent(ctx.body, ctx.props)
  ctx.ui.elements(tree).find(el => el.props['data-rw-quote-selection']).props.onClick()
  assert.equal(ctx.quotes[0].summary.detail, 'L2–L4')
  assert.equal(ctx.quotes[0].text, '`/srv/app/main.c:2-4`\n\n````mocklang\n```js\nbeta\n```\n````')
})

test('the quote button does not follow a hidden tab or remain after the editor loses focus', async t => {
  const ctx = await mountFile(t)
  const button = tree => ctx.ui.elements(tree).find(el => el.props['data-rw-quote-selection'])
  const editor = ctx.ui.components(ctx.tree()).find(c => c.type.name === 'HighlightedEditor')
  const select = () => editor.props.onSelect({ currentTarget: { value: CONTENT, selectionStart: 6, selectionEnd: 11 } })
  select()
  assert.ok(button(await ctx.ui.settleComponent(ctx.body, ctx.props)))
  editor.props.onBlur({ relatedTarget: null })
  assert.ok(!button(await ctx.ui.settleComponent(ctx.body, ctx.props)))
  select()
  const { tab } = ctx.props.useTabInfo()
  const hidden = { ...ctx.props, useTabInfo: () => ({ tab: { ...tab, visible: false } }) }
  assert.ok(!button(await ctx.ui.settleComponent(ctx.body, hidden)))
  assert.equal(ctx.quotes.length, 0)
})

test('a collapsed selection hides the pill again', async (t) => {
  const ctx = await mountFile(t)
  const editor = ctx.ui.components(ctx.tree()).find((component) => component.type.name === 'HighlightedEditor')
  editor.props.onSelect({ currentTarget: { value: CONTENT, selectionStart: 6, selectionEnd: 16 } })
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))
  assert.ok(ctx.ui.elements(ctx.tree()).some((el) => el.props && el.props['data-rw-quote-selection'] !== undefined))
  const current = ctx.ui.components(ctx.tree()).find((component) => component.type.name === 'HighlightedEditor')
  current.props.onSelect({ currentTarget: { value: CONTENT, selectionStart: 6, selectionEnd: 6 } })
  ctx.setTree(await ctx.ui.settleComponent(ctx.body, ctx.props))
  assert.ok(!ctx.ui.elements(ctx.tree()).some((el) => el.props && el.props['data-rw-quote-selection'] !== undefined))
  assert.equal(ctx.quotes.length, 0)
})

test('the read-only code view quotes a selection using its data-line rows', async (t) => {
  const calls = []
  const quotes = []
  let selection = null
  const ui = mountClient({
    fetch: async (url, init) => {
      const u = String(url)
      calls.push({ url: u, body: init && init.body ? JSON.parse(init.body) : null })
      const reply = (obj) => ({ ok: true, status: 200, json: async () => obj })
      if (u.includes('/dsh-remote/bindings')) return reply({ mirrors: [MIRROR] })
      if (u.includes('/dsh-remote/read')) return reply({ content: CONTENT, mtime: 1, size: CONTENT.length, truncated: true })
      return reply({ ok: true })
    },
    withCodeHighlighter: true,
    window: { getSelection: () => selection },
  })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/file')
  const props = fileProps(quotes)
  let tree = await ui.settleComponent(body, props)
  // A truncated file is read-only: the CodeView rows (data-line) are the selection DOM.
  const area = ui.elements(tree).find((el) => el.props && el.props['data-rw-code-area'] !== undefined)
  assert.ok(area, 'the read-only code area is rendered')
  const inside = {}
  area.props.ref.current = { contains: node => node === inside }
  const lineNode = (line) => ({ nodeType: 3, parentElement: { closest: () => ({ getAttribute: () => String(line) }) } })
  selection = {
    isCollapsed: false, rangeCount: 1, toString: () => 'beta\ngamma',
    getRangeAt: () => ({
      startContainer: lineNode(2), endContainer: lineNode(3), endOffset: 6,
      commonAncestorContainer: inside, getBoundingClientRect: () => ({ left: 20, bottom: 80 }),
    }),
  }
  area.props.onMouseUp({ clientX: 320, clientY: 220 })
  tree = await ui.settleComponent(body, props)
  const pill = ui.elements(tree).find((el) => el.props && el.props['data-rw-quote-selection'] !== undefined)
  assert.ok(pill, 'the view selection surfaces the pill')
  const wrap = ui.elements(tree).find((el) => el.props && el.props['data-rw-quote-pill'] !== undefined)
  assert.equal(wrap.props.style.position, 'fixed')
  assert.equal(wrap.props.style.left, 328)
  assert.equal(wrap.props.style.top, 238)
  pill.props.onClick()
  tree = await ui.settleComponent(body, props)
  assert.equal(quotes.length, 1)
  assert.match(quotes[0].text, /`\/srv\/app\/main\.c:2-3`/)
  assert.match(quotes[0].text, /```mocklang\nbeta\ngamma\n```/)
  assert.equal(quotes[0].summary.detail, 'L2–L3')
  area.props.ref.current = { contains: () => false }
  area.props.onMouseUp({})
  tree = await ui.settleComponent(body, props)
  assert.ok(!ui.elements(tree).some(el => el.props['data-rw-quote-selection']), 'ignore selections outside this code view')
})
