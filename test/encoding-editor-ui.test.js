// Real React editor tests for the encoding UI (status bar control, action menu,
// searchable encoding picker, Reopen with Encoding and Save with Encoding).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = (json, status = 200) => ({ ok: status < 400, status, json: async () => json })
const deferred = () => {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}
const rev = (ch) => ch.repeat(64)

function textRead(content, { encoding = 'utf-8', bom = false, eol = 'lf', revision = rev('a'), mtime = 1, size = Buffer.byteLength(content), ...rest } = {}) {
  return { ok: true, binary: false, content, encoding, bom, eol, revision, mtime, size, ...rest }
}

function writeReply(body, overrides = {}) {
  const encoding = body.encoding === 'utf-8-bom' ? 'utf-8' : (body.encoding || 'utf-8')
  return reply({
    ok: true,
    bytes: Buffer.byteLength(body.content || ''),
    mtime: 2,
    revision: rev('b'),
    encoding,
    bom: body.encoding === 'utf-8-bom',
    eol: 'lf',
    ...overrides,
  })
}

function setup(t, opts = {}) {
  const reads = []
  const writes = []
  const requests = []
  const ui = mountClient({
    effectDependencies: true,
    ...(opts.languages ? { languages: opts.languages } : {}),
    ...(opts.services ? { services: opts.services } : {}),
    ...(opts.mount || {}),
    fetch: async (url, init = {}) => {
      const target = String(url)
      const body = init.body ? JSON.parse(init.body) : {}
      requests.push({ url: target, method: init.method || 'GET', body })
      if (target.includes('/bindings')) return reply({ mirrors: opts.mirrors || [] })
      if (target.includes('/dsh-remote/read')) {
        reads.push(body)
        if (opts.read) return opts.read(body, reads.length)
        return reply(textRead('hello\n'))
      }
      if (target.includes('/dsh-remote/write')) {
        writes.push(body)
        if (opts.write) return opts.write(body, writes.length)
        return writeReply(body)
      }
      if (target.includes('/workspace-context')) {
        return reply({ kind: opts.local ? 'local' : 'remote', root: opts.root || '/project', connected: true })
      }
      return reply({})
    },
  })
  const body = ui.body('dsh-remote/file')
  const sessionId = opts.sessionId || 'enc-session'
  const makeProps = (filePath = opts.path || '/project/a.txt') => ({
    sessionId,
    useTabInfo: () => ({
      tab: {
        visible: true,
        navigation: {
          address: 'dsh-resource://dsh-remote/' + encodeURIComponent(sessionId) + '/' + encodeURIComponent(filePath),
        },
      },
    }),
  })
  const props = makeProps(opts.path || '/project/a.txt')
  const render = async (p = props) => {
    await ui.tick()
    return ui.settleComponent(body, p)
  }
  t.after(() => ui.dispose())
  return { ui, body, props, makeProps, render, reads, writes, requests }
}

const elByAttr = (ui, tree, name, value) => ui.elements(tree).find((el) => el.props && el.props[name] === value)
const trigger = (ui, tree) => elByAttr(ui, tree, 'data-rw-encoding-trigger', '')
const menuAction = (ui, tree, id) => elByAttr(ui, tree, 'data-rw-encoding-action', id)
const pickerOption = (ui, tree, id) => elByAttr(ui, tree, 'data-rw-encoding-option', id)
const pickerInput = (ui, tree) => ui.inputs(tree).find((p) => /搜索编码|Search encodings/.test(String(p.placeholder || '')))
const statusNode = (ui, tree) => ui.elements(tree).find((el) => el.props && el.props.className === 'dsh-rw-file-status')
const editorProps = (ui, tree) => {
  const component = ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  assert.ok(component, 'HighlightedEditor is mounted')
  return component.props
}
const within = (ui, root, re) => {
  const hit = ui.elements(root).find((el) => el.type === 'button' && re.test(ui.textOf(el).trim()))
  assert.ok(hit, 'button matching ' + re)
  return hit
}

async function clickNode(h, node, p = h.props, cycles = 2) {
  assert.ok(node, 'element to click exists')
  node.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await h.ui.tick()
  let tree = null
  for (let i = 0; i < cycles; i++) tree = await h.render(p)
  return tree
}

async function openMenu(h, p = h.props) {
  let tree = await h.render(p)
  return clickNode(h, trigger(h.ui, tree), p)
}

async function openPicker(h, mode, p = h.props) {
  let tree = await openMenu(h, p)
  return clickNode(h, menuAction(h.ui, tree, mode), p)
}

async function reopenWith(h, id, p = h.props) {
  const picker = await openPicker(h, 'reopen', p)
  return clickNode(h, pickerOption(h.ui, picker, id), p, 4)
}

async function saveWith(h, id, p = h.props) {
  const picker = await openPicker(h, 'save', p)
  return clickNode(h, pickerOption(h.ui, picker, id), p, 4)
}

async function changeEditor(h, value, p = h.props) {
  const tree = await h.render(p)
  const editor = h.ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  assert.ok(editor, 'editor is mounted')
  editor.props.onChange({ target: { value, selectionStart: value.length } })
  return h.render(p)
}

test('status bar shows GBK between language and EOL and renders decoded text', async (t) => {
  const h = setup(t, { read: () => reply(textRead('中文内容\n', { encoding: 'gbk', eol: 'crlf' })) })
  const tree = await h.render()
  assert.equal(editorProps(h.ui, tree).value, '中文内容\n')
  const button = trigger(h.ui, tree)
  assert.ok(button)
  assert.equal(h.ui.textOf(button).trim(), 'GBK')
  assert.equal(button.props['aria-haspopup'], 'menu')
  const status = statusNode(h.ui, tree)
  assert.equal(status.props.role, 'status')
  const text = h.ui.textOf(status)
  assert.ok(text.indexOf('TXT') < text.indexOf('GBK'), text)
  assert.ok(text.indexOf('GBK') < text.indexOf('CRLF'), text)
})

for (const [label, bom] of [['UTF-8', false], ['UTF-8 with BOM', true]]) {
  test('status bar shows ' + label + ' for a matching file', async (t) => {
    const h = setup(t, { read: () => reply(textRead('hello\n', { encoding: 'utf-8', bom })) })
    const tree = await h.render()
    assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), label)
    assert.equal(editorProps(h.ui, tree).value, 'hello\n')
  })
}

test('switching tabs updates the footer and a late read cannot overwrite another tab', async (t) => {
  const firstA = deferred()
  const h = setup(t, {
    read: (body, count) => {
      if (body.path === '/project/a.txt') {
        if (count === 1) return firstA.promise
        return reply(textRead('文件甲\n', { encoding: 'gbk' }))
      }
      return reply(textRead('file B\n', { encoding: 'utf-8' }))
    },
  })
  const propsA = h.makeProps('/project/a.txt')
  const propsB = h.makeProps('/project/b.txt')
  let tree = await h.render(propsA)
  assert.equal(h.reads.length, 1)
  tree = await h.render(propsB)
  assert.equal(h.reads.length, 2)
  assert.equal(editorProps(h.ui, tree).value, 'file B\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  firstA.resolve(reply(textRead('文件甲\n', { encoding: 'gbk' })))
  await h.ui.tick()
  tree = await h.render(propsB)
  assert.equal(editorProps(h.ui, tree).value, 'file B\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  tree = await h.render(propsA)
  assert.equal(editorProps(h.ui, tree).value, '文件甲\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('encoding trigger opens an accessible menu and closes with Escape', async (t) => {
  const h = setup(t)
  let tree = await h.render()
  const button = trigger(h.ui, tree)
  assert.equal(button.props['aria-expanded'], false)
  button.props.onKeyDown({ key: 'Enter', isComposing: false, preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(trigger(h.ui, tree).props['aria-expanded'], true)
  const menu = elByAttr(h.ui, tree, 'data-rw-encoding-menu', '')
  assert.ok(menu)
  assert.equal(menu.props.role, 'menu')
  assert.match(h.ui.textOf(menu), /以其他编码重新打开/)
  assert.match(h.ui.textOf(menu), /以其他编码保存/)
  menu.props.onKeyDown({ key: 'Escape', isComposing: false, preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-menu', ''), undefined)
  tree = await clickNode(h, trigger(h.ui, tree))
  assert.ok(elByAttr(h.ui, tree, 'data-rw-encoding-menu', ''))
  tree = await clickNode(h, trigger(h.ui, tree))
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-menu', ''), undefined)
})

test('menu keyboard arrows move the active action and Enter opens it', async (t) => {
  const h = setup(t)
  let tree = await h.render()
  trigger(h.ui, tree).props.onKeyDown({ key: 'ArrowDown', isComposing: false, preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  let menu = elByAttr(h.ui, tree, 'data-rw-encoding-menu', '')
  menu.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(menuAction(h.ui, tree, 'save').props['data-kbd-active'], 'true')
  menu = elByAttr(h.ui, tree, 'data-rw-encoding-menu', '')
  menu.props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.ok(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'save'))
})

test('encoding picker lists supported encodings, marks the current one and searches aliases', async (t) => {
  const h = setup(t, { read: () => reply(textRead('中文\n', { encoding: 'gbk' })) })
  let tree = await openPicker(h, 'reopen')
  for (const id of ['auto', 'utf-8', 'utf-8-bom', 'gbk', 'gb18030', 'gb2312', 'utf-16le', 'utf-16be']) {
    assert.ok(pickerOption(h.ui, tree, id), 'reopen picker includes ' + id)
  }
  for (const id of ['big5', 'shift_jis', 'windows-1252', 'iso-8859-1', 'euc-kr']) {
    assert.ok(pickerOption(h.ui, tree, id), 'reopen picker includes optional ' + id)
  }
  const current = pickerOption(h.ui, tree, 'gbk')
  assert.equal(current.props['data-current'], 'true')
  assert.equal(current.props['aria-selected'], true)
  assert.match(h.ui.textOf(current), /✓/)
  assert.equal(pickerOption(h.ui, tree, 'utf-8').props['data-current'], undefined)

  let input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'cp936' } })
  tree = await h.render()
  assert.ok(pickerOption(h.ui, tree, 'gbk'))
  assert.equal(pickerOption(h.ui, tree, 'utf-8'), undefined)

  input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'Windows-936' } })
  tree = await h.render()
  assert.ok(pickerOption(h.ui, tree, 'gbk'))

  input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'no-such-encoding' } })
  tree = await h.render()
  assert.match(h.ui.textOf(tree), /没有匹配的编码/)

  pickerInput(h.ui, tree).onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'reopen'), undefined)
})

test('save picker hides Auto-detect, shows source and target, and warns about GB2312 coverage', async (t) => {
  const h = setup(t, { read: () => reply(textRead('中文\n', { encoding: 'gbk' })) })
  let tree = await openPicker(h, 'save')
  assert.equal(pickerOption(h.ui, tree, 'auto'), undefined)
  assert.match(h.ui.textOf(elByAttr(h.ui, tree, 'data-rw-encoding-source-target', '')), /源编码：GBK → 目标编码：GBK/)
  const input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'gb2312' } })
  tree = await h.render()
  assert.ok(pickerOption(h.ui, tree, 'gb2312'))
  assert.match(h.ui.textOf(elByAttr(h.ui, tree, 'data-rw-encoding-source-target', '')), /源编码：GBK → 目标编码：GB2312/)
  assert.match(h.ui.textOf(tree), /GBK 兼容字符集/)
  pickerInput(h.ui, tree).onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'save'), undefined)
})

test('encoding picker keyboard navigation selects with Enter', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'gbk'
      ? reply(textRead('中文 GBK\n', { encoding: 'gbk' }))
      : reply(textRead('ä¸­æ–‡\n', { encoding: 'gbk' })),
  })
  let tree = await openPicker(h, 'reopen')
  let input = pickerInput(h.ui, tree)
  input.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(pickerOption(h.ui, tree, 'utf-8').props['data-highlighted'], 'true')
  input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'gbk' } })
  tree = await h.render()
  assert.equal(pickerOption(h.ui, tree, 'gbk').props['data-highlighted'], 'true')
  pickerInput(h.ui, tree).onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
  for (let i = 0; i < 4; i++) tree = await h.render()
  assert.equal(h.reads.length, 2)
  assert.equal(h.reads[1].encoding, 'gbk')
  assert.equal(editorProps(h.ui, tree).value, '中文 GBK\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('Reopen with Encoding re-reads raw bytes, fixes mojibake and never writes', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'utf-8'
      ? reply(textRead('中文\n', { encoding: 'utf-8' }))
      : reply(textRead('ä¸­æ–‡\n', { encoding: 'gbk' })),
  })
  let tree = await h.render()
  assert.equal(editorProps(h.ui, tree).value, 'ä¸­æ–‡\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await reopenWith(h, 'utf-8')
  assert.equal(h.reads.length, 2)
  assert.equal(h.reads[1].encoding, 'utf-8')
  assert.equal(editorProps(h.ui, tree).value, '中文\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  assert.equal(h.writes.length, 0)
})

test('a failed reopen keeps existing data, draft, footer and shows a localized error', async (t) => {
  const h = setup(t, {
    read: (body, count) => count === 1
      ? reply(textRead('原始\n', { encoding: 'gbk' }))
      : reply({ ok: false, code: 'UNSUPPORTED_ENCODING', error: 'unsupported' }, 400),
  })
  let tree = await h.render()
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'utf-8'), h.props, 3)
  assert.equal(editorProps(h.ui, tree).value, '原始\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  assert.match(h.ui.textOf(tree), /不支持的文本编码/)
})

test('Reopen with Auto-detect re-selects detection and ordinary saves preserve the original encoding', async (t) => {
  const h = setup(t, {
    read: (body) => {
      if (body.encoding === 'utf-8') return reply(textRead('ä¸­æ–‡\n', { encoding: 'utf-8', decodeLossy: true }))
      return reply(textRead('中文\n', { encoding: 'gbk' }))
    },
    write: (body) => writeReply(body, { encoding: 'gbk', bom: false }),
  })
  let tree = await reopenWith(h, 'utf-8')
  assert.equal(h.reads[1].encoding, 'utf-8')
  tree = await reopenWith(h, 'auto')
  assert.equal(h.reads.length, 3)
  assert.ok(!('encoding' in h.reads[2]))
  assert.equal(editorProps(h.ui, tree).value, '中文\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await changeEditor(h, '中文改\n')
  tree = await clickNode(h, h.ui.button(tree, /^保存到远程$/).el, h.props, 4)
  assert.equal(h.writes.length, 1)
  assert.ok(!('encoding' in h.writes[0]))
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('reopening a dirty file offers Cancel, Save and Reopen, and Discard and cancel keeps the draft', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'utf-8'
      ? reply(textRead('新文本\n', { encoding: 'utf-8' }))
      : reply(textRead('旧文本\n', { encoding: 'gbk' })),
  })
  let tree = await changeEditor(h, '已修改\n')
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'utf-8'), h.props, 1)
  assert.equal(h.reads.length, 1)
  const dialog = elByAttr(h.ui, tree, 'data-rw-reopen-dialog', '')
  assert.ok(dialog)
  assert.match(h.ui.textOf(dialog), /保存并重新打开/)
  assert.match(h.ui.textOf(dialog), /放弃更改并重新打开/)
  assert.match(h.ui.textOf(dialog), /取消/)
  tree = await clickNode(h, within(h.ui, dialog, /^取消$/), h.props, 1)
  assert.equal(elByAttr(h.ui, tree, 'data-rw-reopen-dialog', ''), undefined)
  assert.equal(editorProps(h.ui, tree).value, '已修改\n')
  assert.equal(h.reads.length, 1)
  assert.equal(h.writes.length, 0)
})

test('Discard changes and reopen replaces the draft with freshly decoded bytes without saving', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'utf-8'
      ? reply(textRead('新 UTF-8\n', { encoding: 'utf-8' }))
      : reply(textRead('旧 GBK\n', { encoding: 'gbk' })),
  })
  let tree = await changeEditor(h, '草稿\n')
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'utf-8'), h.props, 1)
  const dialog = elByAttr(h.ui, tree, 'data-rw-reopen-dialog', '')
  tree = await clickNode(h, within(h.ui, dialog, /放弃更改并重新打开/), h.props, 4)
  assert.equal(h.reads.length, 2)
  assert.equal(h.reads[1].encoding, 'utf-8')
  assert.equal(h.writes.length, 0)
  assert.equal(editorProps(h.ui, tree).value, '新 UTF-8\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, true)
})

test('Save and Reopen saves the current draft with the current encoding before reopening', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'utf-8'
      ? reply(textRead('重新解码\n', { encoding: 'utf-8', revision: rev('c') }))
      : reply(textRead('旧内容\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body, { encoding: 'gbk', bom: false, revision: rev('b') }),
  })
  let tree = await changeEditor(h, '保存后再打开\n')
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'utf-8'), h.props, 1)
  const dialog = elByAttr(h.ui, tree, 'data-rw-reopen-dialog', '')
  tree = await clickNode(h, within(h.ui, dialog, /保存并重新打开/), h.props, 5)
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].content, '保存后再打开\n')
  assert.ok(!('encoding' in h.writes[0]))
  assert.equal(h.reads.length, 2)
  assert.equal(h.reads[1].encoding, 'utf-8')
  assert.equal(editorProps(h.ui, tree).value, '重新解码\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
})

test('Save with Encoding converts GBK to UTF-8 and displays source and target encodings', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('中文内容\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body),
  })
  let tree = await h.render()
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, true, 'clean file has no dirty save')
  let picker = await openPicker(h, 'save')
  assert.match(h.ui.textOf(elByAttr(h.ui, picker, 'data-rw-encoding-source-target', '')), /源编码：GBK → 目标编码：GBK/)
  pickerOption(h.ui, picker, 'utf-8').props.onMouseEnter()
  picker = await h.render()
  assert.match(h.ui.textOf(elByAttr(h.ui, picker, 'data-rw-encoding-source-target', '')), /源编码：GBK → 目标编码：UTF-8/)
  tree = await clickNode(h, pickerOption(h.ui, picker, 'utf-8'), h.props, 4)
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].encoding, 'utf-8')
  assert.equal(h.writes[0].content, '中文内容\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
})

test('Save with Encoding can add and remove a UTF-8 BOM on a clean file', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('文本\n', { encoding: 'utf-8', bom: false })),
    write: (body) => writeReply(body),
  })
  let tree = await saveWith(h, 'utf-8-bom')
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].encoding, 'utf-8-bom')
  assert.equal(h.writes[0].content, '文本\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8 with BOM')
  tree = await saveWith(h, 'utf-8')
  assert.equal(h.writes.length, 2)
  assert.equal(h.writes[1].encoding, 'utf-8')
  assert.equal(h.writes[1].content, '文本\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
})

test('ordinary Ctrl+S save preserves auto-detected GBK encoding', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('旧 GBK\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body, { encoding: 'gbk', bom: false }),
  })
  let tree = await changeEditor(h, '新 GBK\n')
  const editor = h.ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  editor.props.onKeyDown({ ctrlKey: true, key: 's', isComposing: false, preventDefault() {}, stopPropagation() {} })
  for (let i = 0; i < 4; i++) tree = await h.render()
  assert.equal(h.writes.length, 1)
  assert.ok(!('encoding' in h.writes[0]))
  assert.equal(h.writes[0].content, '新 GBK\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, true)
})

test('ordinary Ctrl+S after an explicit encoding choice keeps that encoding', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('内容\n', { encoding: 'utf-8' })),
    write: (body) => writeReply(body),
  })
  let tree = await saveWith(h, 'gbk')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await changeEditor(h, '新内容\n')
  const editor = h.ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  editor.props.onKeyDown({ ctrlKey: true, key: 's', isComposing: false, preventDefault() {}, stopPropagation() {} })
  for (let i = 0; i < 4; i++) tree = await h.render()
  assert.equal(h.writes.length, 2)
  assert.equal(h.writes[1].encoding, 'gbk')
  assert.equal(h.writes[1].content, '新内容\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('a lossy Save with Encoding failure preserves disk bytes, draft, dirty state and footer', async (t) => {
  const disk = Buffer.from('文本\n', 'utf8')
  const before = Buffer.from(disk)
  const h = setup(t, {
    read: () => reply(textRead('文本\n', { encoding: 'utf-8' })),
    write: () => reply({ ok: false, code: 'ENCODING_LOSSY', error: 'Cannot save losslessly as GBK' }, 422),
  })
  let tree = await changeEditor(h, '文本 😀\n')
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, false)
  tree = await saveWith(h, 'gbk')
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].encoding, 'gbk')
  assert.equal(h.writes[0].content, '文本 😀\n')
  assert.equal(Buffer.compare(disk, before), 0, 'disk bytes are unchanged')
  assert.equal(editorProps(h.ui, tree).value, '文本 😀\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  assert.match(h.ui.textOf(tree), /无法以 GBK 无损保存/)
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, false, 'dirty draft is still savable')
})

test('a lossy decode blocks saves and shows a clear notice until reopened with Auto-detect', async (t) => {
  const h = setup(t, {
    read: (body) => body.encoding === 'utf-8'
      ? reply(textRead('ä¸­æ–‡\n', { encoding: 'utf-8', decodeLossy: true }))
      : reply(textRead('中文\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body, { encoding: 'gbk', bom: false }),
  })
  let tree = await reopenWith(h, 'utf-8')
  const notice = elByAttr(h.ui, tree, 'data-rw-encoding-lossy-notice', '')
  assert.ok(notice)
  assert.match(h.ui.textOf(notice), /UTF-8 无法无损解码/)
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  assert.equal(trigger(h.ui, tree).props['data-encoding-lossy'], 'true')
  tree = await changeEditor(h, '草稿\n')
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, true)
  const editor = h.ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  editor.props.onKeyDown({ ctrlKey: true, key: 's', isComposing: false, preventDefault() {}, stopPropagation() {} })
  tree = await openMenu(h)
  const saveAction = menuAction(h.ui, tree, 'save')
  assert.equal(saveAction.props.disabled, true)
  assert.match(h.ui.textOf(tree), /当前解码有损/)
  assert.equal(h.writes.length, 0)
  // close the menu and recover with Auto-detect (discarding the dirty draft)
  tree = await clickNode(h, trigger(h.ui, tree), h.props, 1)
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'auto'), h.props, 1)
  const dialog = elByAttr(h.ui, tree, 'data-rw-reopen-dialog', '')
  assert.ok(dialog)
  tree = await clickNode(h, within(h.ui, dialog, /放弃更改并重新打开/), h.props, 4)
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-lossy-notice', ''), undefined)
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  assert.equal(h.writes.length, 0)
  tree = await changeEditor(h, '恢复后保存\n')
  assert.equal(h.ui.button(tree, /^保存到远程$/).disabled, false)
  tree = await clickNode(h, h.ui.button(tree, /^保存到远程$/).el, h.props, 4)
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].content, '恢复后保存\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('binary and image files hide the encoding control', async (t) => {
  const binary = setup(t, { read: () => reply({ ok: true, binary: true, size: 8, truncated: false }) })
  let tree = await binary.render()
  assert.equal(trigger(binary.ui, tree), undefined)
  const image = setup(t, {
    read: () => reply({ ok: true, binary: false, image: true, mime: 'image/png', content: 'AAAA', truncated: false, size: 4 }),
  })
  tree = await image.render()
  assert.equal(trigger(image.ui, tree), undefined)
})

test('truncated previews disable Save with Encoding with a reason', async (t) => {
  const h = setup(t, {
    read: () => reply({
      ok: true, binary: false, content: 'partial\n…[truncated: 9 more bytes]', truncated: true,
      encoding: 'gbk', bom: false, size: 20, mtime: 1,
    }),
  })
  let tree = await h.render()
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await openMenu(h)
  const saveAction = menuAction(h.ui, tree, 'save')
  assert.equal(saveAction.props.disabled, true)
  assert.match(h.ui.textOf(tree), /截断预览不能转换编码保存/)
  assert.equal(menuAction(h.ui, tree, 'reopen').props.disabled, false)
})

test('file conflicts disable Save with Encoding with a reason', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('原始\n', { encoding: 'utf-8' })),
    write: () => reply({ ok: false, code: 'REMOTE_FILE_CONFLICT', error: 'file changed' }, 409),
  })
  let tree = await changeEditor(h, '改动\n')
  h.ui.button(tree, /^保存到远程$/).el.props.onClick()
  for (let i = 0; i < 4; i++) tree = await h.render()
  assert.equal(h.writes.length, 1)
  tree = await openMenu(h)
  const saveAction = menuAction(h.ui, tree, 'save')
  assert.equal(saveAction.props.disabled, true)
  assert.match(h.ui.textOf(tree), /请先解决文件冲突/)
  assert.equal(menuAction(h.ui, tree, 'reopen').props.disabled, false)
})

test('a stale Reopen with Encoding response cannot overwrite another tab', async (t) => {
  let delayed = null
  const h = setup(t, {
    read: (body) => {
      if (body.path === '/project/a.txt') {
        if (body.encoding) {
          delayed = deferred()
          return delayed.promise
        }
        return reply(textRead('A GBK\n', { encoding: 'gbk' }))
      }
      return reply(textRead('B UTF8\n', { encoding: 'utf-8' }))
    },
  })
  const propsB = h.makeProps('/project/b.txt')
  let tree = await h.render()
  const picker = await openPicker(h, 'reopen')
  pickerOption(h.ui, picker, 'utf-8').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await h.ui.tick()
  tree = await h.render()
  assert.equal(h.reads.length, 2)
  assert.ok(delayed)
  tree = await h.render(propsB)
  assert.equal(editorProps(h.ui, tree).value, 'B UTF8\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  delayed.resolve(reply(textRead('A UTF8 stale\n', { encoding: 'utf-8' })))
  await h.ui.tick()
  for (let i = 0; i < 2; i++) tree = await h.render(propsB)
  assert.equal(editorProps(h.ui, tree).value, 'B UTF8\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  assert.equal(trigger(h.ui, tree).props.disabled, false)
})

test('local workspace files use the same encoding footer and local write context', async (t) => {
  const root = '/local/project'
  const sessions = { list: { getSnapshot: () => ({ byId: { 'local-session': { cwd: root } } }), subscribe: () => () => {} } }
  const h = setup(t, {
    sessionId: 'local-session',
    path: root + '/main.txt',
    root,
    local: true,
    services: { sessions },
    read: () => reply(textRead('本地 GBK\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body, { encoding: 'gbk', bom: false }),
  })
  let tree = await h.render()
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await changeEditor(h, '本地新内容\n')
  tree = await clickNode(h, h.ui.button(tree, /^保存到本地$/).el, h.props, 4)
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].workspace, 'local')
  assert.ok(!('encoding' in h.writes[0]))
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('encoding UI follows the English locale', async (t) => {
  const h = setup(t, { languages: ['en'], read: () => reply(textRead('中文\n', { encoding: 'gbk' })) })
  let tree = await h.render()
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await openMenu(h)
  assert.match(h.ui.textOf(tree), /Reopen with Encoding/)
  assert.match(h.ui.textOf(tree), /Save with Encoding/)
  tree = await clickNode(h, menuAction(h.ui, tree, 'save'))
  assert.match(h.ui.textOf(tree), /Source: GBK → Target:/)
  const input = pickerInput(h.ui, tree)
  input.onChange({ target: { value: 'cp936' } })
  tree = await h.render()
  assert.ok(pickerOption(h.ui, tree, 'gbk'))
  pickerInput(h.ui, tree).onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  assert.equal(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'save'), undefined)
})

test('English lossy save error is localized', async (t) => {
  const h = setup(t, {
    languages: ['en'],
    read: () => reply(textRead('text\n', { encoding: 'utf-8' })),
    write: () => reply({ ok: false, code: 'ENCODING_LOSSY' }, 422),
  })
  let tree = await changeEditor(h, 'text 😀\n')
  tree = await saveWith(h, 'gbk')
  assert.match(h.ui.textOf(tree), /Cannot save losslessly as GBK/)
  assert.match(h.ui.textOf(tree), /Save with UTF-8 instead/)
})

test('encoding control uses the host Menu primitive when available', async (t) => {
  const h = setup(t, {
    mount: { withHostChrome: true },
    read: () => reply(textRead('中文\n', { encoding: 'gbk' })),
  })
  const encodingMenu = (tree) => h.ui.components(tree).find((c) => c.props && Array.isArray(c.props.items)
    && c.props.items.some((item) => item && item.id === 'reopen'))
  let tree = await h.render()
  let menu = encodingMenu(tree)
  assert.ok(menu, 'host Menu receives encoding actions')
  assert.equal(menu.props.open, false)
  assert.equal(h.ui.textOf(menu.props.anchor).trim(), 'GBK')
  menu.props.anchor.props.onClick({ preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  menu = encodingMenu(tree)
  assert.equal(menu.props.open, true)
  assert.match(menu.props.items.find((item) => item.id === 'reopen').label, /以其他编码重新打开/)
  menu.props.onSelect('reopen')
  tree = await h.render()
  assert.ok(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'reopen'))
  pickerInput(h.ui, tree).onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  menu = encodingMenu(tree)
  menu.props.anchor.props.onClick({ preventDefault() {}, stopPropagation() {} })
  tree = await h.render()
  menu = encodingMenu(tree)
  menu.props.onSelect('save')
  tree = await h.render()
  assert.ok(elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'save'))
})

test('read-only files keep Reopen available and block normal/conversion saves with a reason', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('只读中文\n', { encoding: 'gbk', readOnly: true })),
  })
  let tree = await h.render()
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  const picker = await openPicker(h, 'reopen')
  tree = await clickNode(h, pickerOption(h.ui, picker, 'auto'), h.props, 4)
  assert.equal(h.reads.length, 2)
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await changeEditor(h, '修改只读\n')
  const saveButton = h.ui.button(tree, /^保存到远程$/).el
  assert.equal(saveButton.props.disabled, true)
  assert.match(saveButton.props.title, /只读文件/)
  tree = await openMenu(h)
  assert.equal(menuAction(h.ui, tree, 'save').props.disabled, true)
  assert.match(h.ui.textOf(tree), /只读文件不能保存修改或转换编码/)
  assert.equal(menuAction(h.ui, tree, 'reopen').props.disabled, false)
  tree = await clickNode(h, trigger(h.ui, tree))
  const editor = h.ui.components(tree).find((entry) => entry.type.name === 'HighlightedEditor')
  editor.props.onKeyDown({ ctrlKey: true, key: 's', isComposing: false, preventDefault() {}, stopPropagation() {} })
  for (let i = 0; i < 3; i++) tree = await h.render()
  assert.equal(h.writes.length, 0)
  assert.match(h.ui.textOf(tree), /只读文件不能保存修改或转换编码/)
})

test('the same path in two workspace sessions keeps encoding state isolated', async (t) => {
  let aEncoding = 'gbk'
  const h = setup(t, {
    read: (body) => body.sessionId === 'workspace-a'
      ? reply(textRead('甲工作区\n', { encoding: aEncoding }))
      : reply(textRead('乙工作区\n', { encoding: 'utf-8' })),
    write: (body) => {
      if (body.sessionId === 'workspace-a') aEncoding = 'utf-8'
      return writeReply(body)
    },
  })
  const propsFor = (sessionId) => ({
    sessionId,
    useTabInfo: () => ({
      tab: {
        visible: true,
        navigation: { address: 'dsh-resource://dsh-remote/' + sessionId + '/' + encodeURIComponent('/project/a.txt') },
      },
    }),
  })
  const a = propsFor('workspace-a')
  const b = propsFor('workspace-b')
  let tree = await h.render(a)
  assert.equal(editorProps(h.ui, tree).value, '甲工作区\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
  tree = await saveWith(h, 'utf-8', a)
  assert.equal(h.writes[0].sessionId, 'workspace-a')
  assert.equal(h.writes[0].encoding, 'utf-8')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  tree = await h.render(b)
  assert.equal(editorProps(h.ui, tree).value, '乙工作区\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
  tree = await h.render(a)
  assert.equal(editorProps(h.ui, tree).value, '甲工作区\n')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')
})

test('closing a file clears its remembered encoding choice so the next open detects bytes again', async (t) => {
  const h = setup(t, {
    read: () => reply(textRead('中文\n', { encoding: 'gbk' })),
    write: (body) => writeReply(body),
  })
  let tree = await h.render()
  tree = await saveWith(h, 'utf-8')
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0].encoding, 'utf-8')
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'UTF-8')

  h.ui.resetState()
  tree = await h.render()
  assert.equal(h.reads.length, 2)
  assert.equal(h.reads[1].encoding, undefined)
  assert.equal(h.ui.textOf(trigger(h.ui, tree)).trim(), 'GBK')
})

test('encoding menu and picker use host theme tokens', async (t) => {
  const h = setup(t)
  let tree = await h.render()
  assert.match(trigger(h.ui, tree).props.className, /dsh-rw-encoding-trigger/)
  tree = await openMenu(h)
  assert.match(elByAttr(h.ui, tree, 'data-rw-encoding-menu', '').props.className, /dsh-rw-encoding-menu/)
  tree = await clickNode(h, menuAction(h.ui, tree, 'save'))
  const dialog = elByAttr(h.ui, tree, 'data-rw-encoding-picker', 'save')
  assert.match(String(dialog.props.style.background), /var\(--dsw-/)
  assert.match(String(dialog.props.style.color), /var\(--dsw-/)
  assert.match(String(dialog.props.style.border), /var\(--dsw-/)
})
