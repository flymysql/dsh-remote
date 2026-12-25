// Issue #580 — DirPicker local-flow races and the localPop keyboard layer.
//
// `chooseLocal` opens an OS folder dialog that can answer minutes later — after
// the user cancelled the picker or moved to the remote tab. The reply must not
// commit a workspace they no longer asked for. The built-in local browser
// (browse backend) is a full-screen overlay of its own, so Escape must close it
// (not the whole picker) and Ctrl/Cmd+Enter must not submit the input behind it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = (value) => ({ ok: true, status: 200, json: async () => value })

function setup(t, opts = {}) {
  const requests = []
  const picked = []
  let cancelled = 0
  let resolvePick = null
  let resolveList = null
  const ui = mountClient({
    effectDependencies: true,
    document: opts.document,
    fetch: async (url, init = {}) => {
      const request = String(url)
      requests.push({ url: request, body: init.body })
      if (request.includes('/dsh-remote/machines')) return reply({ machines: [], currentId: '' })
      if (request.includes('/dsh-remote/local-pick')) return new Promise((resolve) => { resolvePick = (value) => resolve(reply(value)) })
      if (request.includes('/dsh-remote/local-list')) return new Promise((resolve) => { resolveList = (value) => resolve(reply(value)) })
      if (request.includes('/dsh-remote/local-mkdir')) return reply({ ok: true, path: '/home/x/new' })
      return reply({ ok: true })
    },
  })
  const Picker = ui.component('sidebar.workspaces.directoryFlow')
  const props = { open: true, busy: false, onPicked: (path) => picked.push(path), onCancel: () => { cancelled++ } }
  const render = (next = props) => ui.settleComponent(Picker, next)
  t.after(() => ui.dispose())
  return {
    ui, render, props, requests, picked,
    cancelled: () => cancelled,
    pick: (value) => resolvePick(value),
    list: (value) => resolveList(value),
  }
}

/** The picker's own close (X) button: a nested icon component, so it is not a
 *  plain `button` element of the tree. */
const closeButton = (ui, tree) => ui.components(tree).find((el) => typeof el.type === 'function' && el.type.name === 'CloseButton' && el.props.label === '关闭')
const localPathInput = (ui, tree) => ui.elements(tree).find((el) => el.type === 'input' && el.props['data-modal-autofocus'])
const chooseThisButton = (ui, tree) => ui.buttons(tree).find((b) => b.label === '选用此路径')

async function openSystemPicker(ui, render) {
  const tree = await render()
  ui.buttons(tree).find((b) => b.label === '打开系统文件夹选择器').el.props.onClick()
  await ui.tick()
  return render()
}

/** Drive the browse-backend flow far enough to render the built-in local browser. */
async function openLocalBrowser(ui, render, pick, list) {
  await openSystemPicker(ui, render)
  pick({ kind: 'browse' })
  await ui.tick(6)
  list({ path: '/home/x', home: '/home/x', crumbs: [], entries: [], truncated: false, drives: [] })
  await ui.tick(6)
  return render()
}

/** A `document` whose keydown listeners the test drives by hand. */
function keyboard() {
  const listeners = new Set()
  return {
    document: {
      addEventListener: (type, fn) => { if (type === 'keydown') listeners.add(fn) },
      removeEventListener: (type, fn) => { listeners.delete(fn) },
    },
    press(event) { for (const fn of [...listeners]) fn(event) },
  }
}

test('a local pick that answers after the picker was cancelled is not committed', async (t) => {
  const { ui, render, props, picked, cancelled, pick } = setup(t)
  const tree = await openSystemPicker(ui, render)
  closeButton(ui, tree).props.onClick()
  assert.equal(cancelled(), 1, 'the X closes the picker (onCancel)')
  await render({ ...props, open: false })
  pick({ path: '/home/x/project' })
  await ui.tick(6)
  await render()
  assert.deepEqual(picked, [], 'the cancelled picker must not commit the path')
})

test('a local pick that answers after switching to the remote tab is not committed', async (t) => {
  const { ui, render, picked, pick } = setup(t)
  await render()
  ui.buttons(await render()).find((b) => b.label === '打开系统文件夹选择器').el.props.onClick()
  await ui.tick()
  let tree = await render()
  ui.buttons(tree).find((b) => b.label === '远程').el.props.onClick()
  tree = await render()
  assert.ok(ui.elements(tree).some((el) => el.props.role === 'dialog'), 'the picker is still open on the remote tab')
  pick({ path: '/home/x/project' })
  await ui.tick(6)
  await render()
  assert.deepEqual(picked, [], 'a reply from the local tab must not commit after the tab switched')
})

test('Escape closes the local browse popup first, the picker only on the next Escape', async (t) => {
  const keys = keyboard()
  const { ui, render, cancelled, pick, list } = setup(t, { document: keys.document })
  let tree = await openLocalBrowser(ui, render, pick, list)
  assert.ok(chooseThisButton(ui, tree), 'the browse backend opened the built-in local browser')
  const event = () => ({ key: 'Escape', preventDefault() {} })
  keys.press(event())
  tree = await render()
  assert.equal(chooseThisButton(ui, tree), undefined, 'the popup is gone')
  assert.equal(cancelled(), 0, 'the picker itself stays open')
  assert.ok(ui.buttons(tree).some((b) => b.label === '本机'), 'the picker still renders its tabs')
  keys.press(event())
  await render()
  assert.equal(cancelled(), 1, 'a second Escape closes the picker')
})

test('Ctrl/Cmd+Enter does not submit the input behind the local browse popup', async (t) => {
  const keys = keyboard()
  const { ui, render, picked, pick, list } = setup(t, { document: keys.document })
  let tree = await openSystemPicker(ui, render)
  localPathInput(ui, tree).props.onChange({ target: { value: '/home/x/project' } })
  tree = await render()
  pick({ kind: 'browse' })
  await ui.tick(6)
  list({ path: '/home/x', home: '/home/x', crumbs: [], entries: [], truncated: false, drives: [] })
  await ui.tick(6)
  tree = await render()
  assert.ok(chooseThisButton(ui, tree), 'popup open')
  keys.press({ key: 'Enter', metaKey: true, preventDefault() {} })
  await ui.tick()
  assert.deepEqual(picked, [], 'the background input is not submitted while the popup is open')
  keys.press({ key: 'Escape', preventDefault() {} })
  tree = await render()
  keys.press({ key: 'Enter', metaKey: true, preventDefault() {} })
  await ui.tick()
  assert.deepEqual(picked, ['/home/x/project'], 'once the popup is closed the shortcut submits again')
})

test('a local listing that answers after the picker was reopened is dropped', async (t) => {
  const { ui, render, props, pick, list } = setup(t)
  await openSystemPicker(ui, render)
  pick({ kind: 'browse' })
  await ui.tick(6)
  await render()
  // Closing and reopening bumps the picker epoch: the first session's reply is stale.
  await render({ ...props, open: false })
  let tree = await render()
  assert.equal(chooseThisButton(ui, tree), undefined)
  list({ path: '/home/x', home: '/home/x', crumbs: [], entries: [], truncated: false, drives: [] })
  await ui.tick(6)
  tree = await render()
  assert.equal(chooseThisButton(ui, tree), undefined, 'the reopened picker must not show a stale browse popup')
})

test('a local pick started before switching local -> remote -> local is still dropped', async (t) => {
  const { ui, render, picked, pick } = setup(t)
  await openSystemPicker(ui, render)
  let tree = await render()
  ui.buttons(tree).find((b) => b.label === '远程').el.props.onClick()
  tree = await render()
  ui.buttons(tree).find((b) => b.label === '本机').el.props.onClick()
  await render()
  pick({ path: '/home/x/stale' })
  await ui.tick(6)
  await render()
  assert.deepEqual(picked, [], 'returning to the local tab must not revive an older pick request')
})
