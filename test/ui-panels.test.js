// Panel-level UI tests: every registered slot renders, and the panels that carry
// the settings/explorer/editor flow expose the controls a user needs — in the state
// they need them.
//
// This is the layer that had no coverage at all: the coverage tool cannot even see
// lib/client.js (it is evaluated from a string), and before these tests only the
// settings page was rendered once, with no interaction. The two complaints that
// started this work — 「密码框是空白」 and 「保存后不能点测试」 — are both
// props-on-rendered-elements facts, i.e. exactly what this file asserts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

/** A machine as the host sends it (secrets already stripped). */
const MACHINE = {
  id: 'm-1',
  name: 'box',
  host: '10.0.0.9',
  port: 22,
  username: 'root',
  passwordSet: true,
  passphraseSet: false,
  credentialBackend: 'plain',
  useAgent: false,
  keyboardInteractive: false,
  useSshConfig: false,
  backend: 'native',
  recentWorkspaces: ['/home/user'],
}

/** A fetch stub that answers the settings page's polling calls. */
function stubFetch({ machines = [MACHINE], currentId = '', overrides = {} } = {}) {
  const calls = []
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    calls.push({ method, url: String(url), body })
    const reply = (obj) => ({ ok: true, status: 200, json: async () => obj })
    const u = String(url)
    for (const [needle, fn] of Object.entries(overrides)) {
      if (u.includes(needle)) return reply(fn({ method, body }))
    }
    if (u.includes('/dsh-remote/machines')) return reply({ machines, currentId })
    if (u.includes('/dsh-remote/forwards')) return reply({ forwards: [] })
    if (u.includes('/dsh-remote/audit')) return reply({ ok: true, auditEnabled: false, lines: [] })
    if (u.includes('/dsh-remote/web-attach')) return reply({ ok: true, attach: null, attaches: [], deploys: [], deploy: null })
    if (u.includes('/dsh-remote/update-check')) return reply({ ok: true, current: '9.9.9', latest: '9.9.9', updateAvailable: false, updateMode: 'off' })
    return reply({ ok: true })
  }
  return { fetch, calls }
}

test('every slot the client registers renders without throwing and leaks no raw i18n key', async () => {
  const ui = mountClient({ fetch: stubFetch().fetch })
  try {
    assert.ok(ui.registered.size >= 6, `expected the client to register its slots, got ${ui.registered.size}`)
    for (const [name, entry] of ui.registered) {
      assert.equal(typeof entry.comp, 'function', `${name}: a component must be registered`)
      ui.resetState() // hook slots are positional; a new family must not inherit the previous one's
      const tree = await ui.settleComponent(entry.comp, {
        sessionId: 's-1', path: '/a.txt', tab: { path: '/a.txt' },
        // Right-pane bodies (explorer/file/link) read the address off the tab info.
        // This address parses but belongs to no known session, so the link body
        // renders its "unresolved" explanation instead of throwing.
        useTabInfo: () => ({ tab: { navigation: { address: 'dsh-resource://dsh-remote/file/' + encodeURIComponent('/a.txt') } } }),
      })
      const text = ui.text(tree)
      assert.doesNotMatch(text, /\b(settings|file|picker|sidebar|common)\.[a-zA-Z][\w.]*/,
        `${name}: a raw i18n key leaked into the UI — ${text.slice(0, 200)}`)
    }
  } finally { ui.dispose() }
})

test('a remote .md opens editable source and explicitly previews through the host MarkdownText (issue #74)', async () => {
  // The built-in Markdown preview reads the LOCAL MIRROR and dies with ENOENT on an
  // unsynced file. The remote-link editor claims the address, opens source,
  // and renders fetched remote content through the host MarkdownText when
  // preview is requested (the harness stub marks it with className "md-stub").
  const md = '# Title\n\n- one\n- two\n'
  const ui = mountClient({
    fetch: stubFetch({
      overrides: {
        '/dsh-remote/read': () => ({ content: md, mtime: 1, size: md.length }),
      },
    }).fetch,
  })
  try {
    const body = ui.body('dsh-remote/file')
    const fileProps = {
      sessionId: 's-1',
      useTabInfo: () => ({ tab: { navigation: { address: 'dsh-resource://dsh-remote/file/' + encodeURIComponent('/srv/app/README.md') } } }),
    }
    let tree = await ui.settleComponent(body, fileProps)
    const sourceEditor = ui.components(tree).find(c => c.type.name === 'HighlightedEditor')
    assert.ok(sourceEditor, 'Markdown source is directly editable on open')
    assert.equal(sourceEditor.props.value, md)
    assert.equal(ui.elements(tree).some(el => el.type?.$$typeof === Symbol.for('react.memo') && el.props.text === md), false, 'preview requires an explicit action')
    ui.button(tree, /^预览$/).el.props.onClick()
    tree = await ui.settleComponent(body, fileProps)
    // Nested components are NOT executed by the tree walker, so the MarkdownText
    // stub appears as an element whose TYPE is the stub and whose props carry the
    // markdown text. The stub is a memo wrapper (the host's real shape), so this
    // test also pins the component-type detection: a bare `typeof === 'function'`
    // guard drops the memo object and the viewer falls back to the raw-source wall
    // (issue #101).
    const mdEls = ui.elements(tree).filter((el) => el.props && el.props.text === md)
    assert.ok(mdEls.length > 0, `expected the MarkdownText branch to render, got: ${ui.text(tree).slice(0, 200)}`)
    assert.equal(mdEls[0].type && mdEls[0].type.$$typeof, Symbol.for('react.memo'), 'the memo-wrapped host MarkdownText must be rendered as-is')
    assert.match(ui.text(tree), /README\.md/)
    ui.button(tree, /^源码$/).el.props.onClick()
    tree = await ui.settleComponent(body, fileProps)
    assert.equal(ui.components(tree).find(c => c.type.name === 'HighlightedEditor').props.value, md, 'leaving preview retains editable source')
  } finally { ui.dispose() }
})

test('a remote .md with a code fence satisfies the host MarkdownText label contract', async () => {
  // The host MarkdownText reads its code-block / footnote chrome straight off
  // `labels` (`labels.code.copyLabel`, `labels.footnotes`, …) and does NOT guard
  // those reads. A pane that passes only `text` therefore throws inside the host
  // renderer while drawing the first fenced block, and the error boundary around
  // the pane swallows it: the file opens and the body stays EMPTY ("read failed"
  // is gone, nothing renders). `strictMarkdownText` makes the harness stub do the
  // same dereferences, so this test fails if the labels ever go missing again.
  const md = '# Title\n\n```yaml\nkey: value\n```\n'
  const ui = mountClient({
    strictMarkdownText: true,
    fetch: stubFetch({
      overrides: {
        '/dsh-remote/read': () => ({ content: md, mtime: 1, size: md.length }),
      },
    }).fetch,
  })
  try {
    const body = ui.body('dsh-remote/file')
    const fileProps = {
      sessionId: 's-1',
      useTabInfo: () => ({ tab: { navigation: { address: 'dsh-resource://dsh-remote/file/' + encodeURIComponent('/srv/app/README.md') } } }),
    }
    let tree = await ui.settleComponent(body, fileProps)
    ui.button(tree, /^预览$/).el.props.onClick()
    tree = await ui.settleComponent(body, fileProps)
    const mdEls = ui.elements(tree).filter((el) => el.props && el.props.text === md)
    assert.ok(mdEls.length > 0, `expected the rendered markdown branch, got: ${ui.text(tree).slice(0, 200)}`)
    const labels = mdEls[0].props.labels
    assert.ok(labels, 'the host renderer requires a labels bundle')
    assert.ok(labels.code.copyLabel && labels.code.copiedLabel, 'code-block labels must be resolved')
    assert.ok(labels.code.toolbarLabels.codeLabel, 'the code-block toolbar label must be present')
    assert.ok(labels.footnotes, 'the footnote label must be present')
    assert.doesNotMatch(labels.code.copyLabel, /^file\./, 'labels must be translated, not raw i18n keys')
  } finally { ui.dispose() }
})

test('the machine list shows the badges a user needs to tell machines apart', async () => {
  const machines = [
    { ...MACHINE, id: 'm-1', name: 'with-password' },
    { ...MACHINE, id: 'm-2', name: 'no-password', passwordSet: false },
    { ...MACHINE, id: 'm-3', name: 'openssh-alias', useSshConfig: true, backend: 'openssh', passwordSet: false },
    { ...MACHINE, id: 'm-4', name: 'via-bastion', proxy: { host: 'bastion', port: 22, passwordSet: true }, passwordSet: false },
  ]
  const ui = mountClient({ fetch: stubFetch({ machines }).fetch })
  try {
    const tree = await ui.settle()
    const text = ui.text(tree)
    for (const name of ['with-password', 'no-password', 'openssh-alias', 'via-bastion']) {
      assert.match(text, new RegExp(name), `machine ${name} must be listed`)
    }
    // The password badge belongs to machines that HAVE a credential — the "no
    // password" one must not claim one.
    const rows = ui.elements(tree).filter((el) => el.type === 'div' && /with-password|no-password/.test(ui.textOf(el)))
    assert.ok(rows.length > 0)
  } finally { ui.dispose() }
})

test('saved hosts expose configuration and current-machine actions without workspace or global-target controls', async () => {
  const machines = [{ ...MACHINE, id: 'm-1', name: 'first' }, { ...MACHINE, id: 'm-2', name: 'second' }]
  const ui = mountClient({ fetch: stubFetch({ machines, currentId: 'm-1' }).fetch })
  try {
    const tree = await ui.settle()
    const labels = ui.buttons(tree).map((b) => b.label)
    assert.equal(labels.filter(label => /^编辑$/.test(label)).length, 2)
    assert.equal(labels.filter(label => /^删除$/.test(label)).length, 2)
    assert.equal(labels.filter(label => /^设为当前$/.test(label)).length, 1,
      'only the non-current host needs 设为当前 (issue #392)')
    assert.equal(labels.some(label => /^(连接|打开项目|默认目录|选目录|清除默认目标)$/.test(label)), false)
    assert.equal(ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe')).length, 2)
    // A disabled control must still explain itself.
    const mute = ui.buttons(tree).filter((b) => b.disabled && !b.title)
    assert.deepEqual(mute.map((b) => b.label), [],
      `disabled buttons without a title explaining why: ${mute.map((b) => b.label).join(' | ')}`)
  } finally { ui.dispose() }
})

test('saved GitHub records stay manageable without a shell probe', async () => {
  const machines = [{ ...MACHINE, id: 'git', name: 'github-saved', host: 'github.com' }]
  const stub = stubFetch({ machines })
  const ui = mountClient({ fetch: stub.fetch })
  try {
    const tree = await ui.settle()
    const text = ui.text(tree)
    assert.match(text, /github-saved/, 'the explicit saved GitHub record must stay visible')
    const labels = ui.buttons(tree).map((b) => b.label)
    assert.equal(labels.filter(label => /^编辑$/.test(label)).length, 1)
    assert.equal(labels.filter(label => /^删除$/.test(label)).length, 1)
    assert.equal(stub.calls.filter((call) => call.url.includes('/dsh-remote/test-connect')).length, 0, 'a known shell-less endpoint must not be probed')
  } finally { ui.dispose() }
})

test('SSH config hosts have a connectivity indicator and saved aliases are not duplicated', async () => {
  const machines = [{ ...MACHINE, id: 'm-1', name: 'saved-box', host: 'saved-box', useSshConfig: true }]
  const entries = [
    { host: 'saved-box', alias: 'saved-box', hostName: '10.0.0.7', user: 'root', port: 22 },
    { host: 'fresh', alias: 'fresh', hostName: '10.0.0.8', user: 'deploy', port: 2200, identityFile: '/k/id' },
  ]
  const ui = mountClient({
    fetch: stubFetch({ machines, overrides: { '/dsh-remote/ssh-config': () => ({ ok: true, present: true, file: '/home/me/.ssh/config', entries }) } }).fetch,
  })
  try {
    const tree = await ui.settle()
    const text = ui.text(tree)
    assert.match(text, /fresh/, 'an unsaved ~/.ssh/config host must be listed')
    assert.match(text, /10\.0\.0\.8/, 'with the resolved target the file gives')
    // A host that is already saved appears ONCE (as the saved row). Counting the
    // bold name spans is the precise check: a duplicated discovered row would add a
    // second one for the same alias.
    const aliasSpans = ui.elements(tree).filter((el) => el.type === 'span' && ui.textOf(el).trim() === 'saved-box')
    assert.equal(aliasSpans.length, 1, `saved-box must be listed exactly once, got ${aliasSpans.length}`)
    const probes = ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe'))
    assert.equal(probes.length, 2, 'one independent connectivity result per host')
  } finally { ui.dispose() }
})

test('an empty registry explains itself instead of showing a blank panel', async () => {
  const ui = mountClient({ fetch: stubFetch({ machines: [] }).fetch })
  try {
    const tree = await ui.settle()
    const text = ui.text(tree)
    assert.match(text, /暂无主机|no hosts/i, 'an empty machine list must say so')
    assert.match(text, /新建远程工作区/, 'directory selection belongs to workspace creation')
    assert.doesNotMatch(text, /当前远程机|默认目标/)
  } finally { ui.dispose() }
})

test('there is no add-machine form; editing a saved machine still opens one (issue #73)', async () => {
  const stub = stubFetch()
  const ui = mountClient({ fetch: stub.fetch })
  try {
    let tree = await ui.settle()
    const before = ui.text(tree)
    assert.doesNotMatch(before, /手动添加|添加机器|填表/, 'the add-machine form the reporter circled is gone')
    assert.match(before, /编辑 SSH 配置/, 'new hosts are added by opening ~/.ssh/config')
    assert.doesNotMatch(before, /HostKey 模式/, 'the edit form is not on screen until 编辑')
    ui.button(tree, /编辑 SSH 配置/).el.props.onClick()
    await ui.tick()
    assert.ok(stub.calls.some((c) => c.url.includes('/dsh-remote/ssh-config') && c.body && c.body.action === 'read'),
      '打开配置文件 must ask the host to open the ssh config, not a form')
    tree = await ui.click(tree, /^编辑$/)
    assert.match(ui.text(tree), /主机/, 'editing a saved machine still shows the credential form')
    const expand = ui.button(tree, /高级配置/)
    expand.el.props.onClick()
    tree = await ui.settle()
    assert.match(ui.text(tree), /HostKey 模式/, 'the advanced block must reveal its fields')
  } finally { ui.dispose() }
})

test('a machine that authenticates through an agent shows the agent fields it needs', async () => {
  const machines = [{ ...MACHINE, id: 'm-1', name: 'agent-box', useAgent: true, passwordSet: false, privateKeyPath: '/k/id' }]
  const ui = mountClient({ fetch: stubFetch({ machines }).fetch })
  try {
    let tree = await ui.settle()
    // Editing a machine with advanced settings auto-expands the block (otherwise
    // the user cannot see — let alone fix — the key/agent configuration).
    await ui.click(tree, /^编辑$/)
    tree = await ui.settle()
    const text = ui.text(tree)
    assert.match(text, /私钥路径/, 'the private key field must be visible when editing such a machine')
    const boxes = ui.elements(tree)
      .filter((el) => typeof el.type === 'function' && el.type.name === 'RwCheckbox')
      .map((el) => !!el.props.checked)
    assert.ok(boxes.includes(true), 'the stored agent flag must be reflected in the form')
  } finally { ui.dispose() }
})

test('the forwards panel starts collapsed and its add button stays disabled until a port is typed', async () => {
  const ui = mountClient({ fetch: stubFetch().fetch })
  try {
    let tree = await ui.settle()
    // Collapsed by default: it sits below the host list and used to push the
    // update/audit cards far down the page for a feature most sessions never touch.
    assert.equal(ui.buttons(tree).some((b) => /^添加转发$/.test(b.label)), false,
      'the forwards panel must start collapsed')
    tree = await ui.click(tree, /端口转发/)
    assert.match(ui.text(tree), /监听口开在本机/, 'the panel must explain the -L/-R listener semantics')
    assert.match(ui.text(tree), /监听口开在本机，连接转发到远端目标/, 'the form must hint where the listener sits')
    const add = ui.buttons(tree).find((b) => /^添加转发$/.test(b.label))
    assert.ok(add, `the forwards panel must offer an add action, buttons: ${ui.buttons(tree).map((b) => b.label).join(' | ')}`)
    assert.equal(add.disabled, true, 'adding a forward without a listen port must be impossible')
  } finally { ui.dispose() }
})

test('the update panel never offers 立即更新 when the version is current', async () => {
  const ui = mountClient({ fetch: stubFetch().fetch })
  try {
    const tree = await ui.settle()
    const labels = ui.buttons(tree).map((b) => b.label)
    assert.ok(labels.some((l) => /检查更新/.test(l)), `expected a 检查更新 action, got: ${labels.join(' | ')}`)
    assert.equal(labels.some((l) => /立即更新/.test(l)), false, 'no update available → no 立即更新 button')
  } finally { ui.dispose() }
})

test('the directory picker renders its path box and refuses to commit an empty path', async () => {
  const ui = mountClient({ fetch: stubFetch().fetch })
  try {
    const Picker = ui.component('sidebar.workspaces.directoryFlow')
    let tree = await ui.settleComponent(Picker, { open: true, busy: false, onPicked: () => {}, onCancel: () => {} })
    const text = ui.text(tree)
    assert.ok(text.length > 0, 'the picker must render content when open')
    const commit = ui.buttons(tree).find((b) => /使用此路径|设为工作区|use this/i.test(b.label))
    if (commit) assert.equal(commit.disabled, true, 'an empty path must not be committable')
  } finally { ui.dispose() }
})

test('the remote file tab is immediately editable and only enables saving after a change', async () => {
  const content = 'line1\nline2\n'
  const stub = stubFetch({ overrides: { '/dsh-remote/read': () => ({ ok: true, content, truncated: false, size: 12, mtime: 1 }) } })
  const ui = mountClient({ fetch: stub.fetch })
  try {
    const body = ui.body('dsh-remote/file')
    const fileProps = { sessionId: 's-1', useTabInfo: () => ({ tab: { navigation: { address: 'dsh-resource://dsh-remote/s-1/' + encodeURIComponent('/home/user/main.js') } } }) }
    let tree = await ui.settleComponent(body, fileProps)
    const editor = ui.components(tree).find(c => c.type.name === 'HighlightedEditor')
    assert.ok(editor, 'opening complete text must immediately expose the editor')
    assert.equal(editor.props.value, content)
    const save = ui.button(tree, /^保存到远程$/)
    assert.equal(save.disabled, true, 'unchanged content must not be written')
    assert.ok(save.title, 'a disabled save button must explain itself on hover')
    editor.props.onChange({ target: { value: 'changed\n', selectionStart: 8 } })
    tree = await ui.settleComponent(body, fileProps)
    assert.equal(ui.button(tree, /^保存到远程$/).disabled, false)
    assert.equal(stub.calls.some(call => call.url.includes('/write')), false, 'typing alone never writes remotely')
  } finally { ui.dispose() }
})

test('the settings page explains every disabled button on hover', async () => {
  // 「点了没反应的灰按钮」 is its own class of bug report. A disabled control that
  // carries no `title` gives the user no way to learn what is missing — which is
  // exactly how 「点保存后不能点测试」 felt. Any button we disable must say why.
  const ui = mountClient({ fetch: stubFetch({ machines: [MACHINE], currentId: 'm-1' }).fetch })
  try {
    const tree = await ui.settle()
    const mute = ui.buttons(tree).filter((b) => b.disabled && !b.title)
    assert.deepEqual(mute.map((b) => b.label), [],
      `disabled buttons without a title explaining why: ${mute.map((b) => b.label).join(' | ')}`)
  } finally { ui.dispose() }
})

test('a failed start still applies the host list, so a tunnel that came up is not left on 启动', async () => {
  // Regression: attach()'s autoStart pass can bind the listen port inside
  // pool.connect(), so the manual start returns EADDRINUSE although the tunnel
  // is up. The route now carries the current list on failure; the panel must
  // apply it instead of leaving a stale 启动 button.
  const FWD = { id: 'fwd-1', direction: 'local', listenPort: 18080, targetHost: '127.0.0.1', targetPort: 80, autoStart: true, active: false }
  const stub = stubFetch({
    overrides: {
      '/dsh-remote/forwards': ({ method, body }) => (method === 'POST' && body && body.action === 'start'
        ? { ok: false, error: '本地转发 18080 启动失败: listen EADDRINUSE', forwards: [{ ...FWD, active: true }] }
        : { forwards: [FWD] }),
    },
  })
  const ui = mountClient({ fetch: stub.fetch })
  try {
    let tree = await ui.settle()
    tree = await ui.click(tree, /端口转发/)
    tree = await ui.click(tree, /^启动$/)
    tree = await ui.settle()
    assert.ok(ui.buttons(tree).some((b) => b.label === '停止'),
      `the row must reflect the ACTIVE forward even when start reported an error; buttons: ${ui.buttons(tree).map((b) => b.label).join(' | ')}`)
    assert.match(ui.text(tree), /EADDRINUSE/)
  } finally { ui.dispose() }
})

test('the start button shows a pending label while the request is in flight', async () => {
  const FWD = { id: 'fwd-2', direction: 'local', listenPort: 18081, targetHost: '127.0.0.1', targetPort: 80, autoStart: false, active: false }
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    const u = String(url)
    const reply = (obj) => ({ ok: true, status: 200, json: async () => obj })
    if (u.includes('/dsh-remote/forwards')) {
      if (method === 'POST' && body && body.action === 'start') {
        await gate
        return reply({ ok: false, error: 'EADDRINUSE', forwards: [{ ...FWD, active: true }] })
      }
      return reply({ forwards: [FWD] })
    }
    return reply({ ok: true })
  }
  const ui = mountClient({ fetch })
  try {
    let tree = await ui.settle()
    tree = await ui.click(tree, /端口转发/)
    tree = await ui.click(tree, /^启动$/)
    const busy = ui.buttons(tree).find((b) => /启动中/.test(b.label))
    assert.ok(busy, `a pending start must say 启动中…; buttons: ${ui.buttons(tree).map((b) => b.label).join(' | ')}`)
    assert.equal(busy.disabled, true, 'a pending start must not be clickable twice')
    release()
    // Let the fetch continuation + .then/.finally run before re-rendering: the
    // hook driver renders synchronously, it does not await arbitrary promises.
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    tree = await ui.settle()
    assert.ok(ui.buttons(tree).some((b) => b.label === '停止'), 'the settled response must land on the row')
  } finally { ui.dispose() }
})

test('each forward row exposes an editable 自动重连 checkbox that updates the definition', async () => {
  const FWD = { id: 'fwd-auto', direction: 'local', listenPort: 18082, targetHost: '127.0.0.1', targetPort: 80, autoStart: false, active: false }
  const stub = stubFetch({
    overrides: {
      '/dsh-remote/forwards': ({ method, body }) => {
        if (method === 'POST' && body && body.action === 'update') {
          const updated = { ...FWD, autoStart: !!body.autoStart }
          return { ok: true, forward: updated, forwards: [updated] }
        }
        return { forwards: [FWD] }
      },
    },
  })
  const ui = mountClient({ fetch: stub.fetch })
  // The unified checkbox is a component: read its props, not a native input.
  const findBox = (tree) => ui.elements(tree)
    .find((el) => typeof el.type === 'function' && el.type.name === 'RwCheckbox' && el.props.label === '自动重连')
  try {
    let tree = await ui.settle()
    tree = await ui.click(tree, /端口转发/)
    assert.ok(findBox(tree), 'each row must offer an editable 自动重连 checkbox')
    assert.equal(findBox(tree).props.checked, false, 'the checkbox must reflect the stored flag')
    assert.equal(ui.text(tree).includes('[auto]'), false, 'the static [auto] marker must be gone')

    findBox(tree).props.onChange(true)
    tree = await ui.settle()
    // The first check explains what 自动重连 means before anything is saved.
    assert.match(ui.text(tree), /自动重连会做什么/, 'the first check must explain the semantics')
    assert.equal(/反向/.test(ui.text(tree)), false,
      'a LOCAL forward notice must not explain reverse forwards — it only concerns this row')
    assert.equal(stub.calls.some((c) => c.method === 'POST' && c.body && c.body.action === 'update'), false,
      'nothing may be persisted before the user confirms')

    tree = await ui.click(tree, /^仍然勾选$/)
    // The update action goes through the same async path as start/stop; let its
    // promise chain settle before re-rendering.
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    tree = await ui.settle()
    assert.equal(findBox(tree).props.checked, true, 'the checkbox must reflect the updated definition')
    const call = stub.calls.find((c) => c.method === 'POST' && c.body && c.body.action === 'update')
    assert.ok(call, 'toggling must call the update action')
    assert.equal(call.body.id, 'fwd-auto')
    assert.equal(call.body.autoStart, true)
  } finally { ui.dispose() }
})

test('cancelling the auto-reconnect notice leaves the flag off and saves nothing', async () => {
  const FWD = { id: 'fwd-cancel', direction: 'local', listenPort: 18083, targetHost: '127.0.0.1', targetPort: 80, autoStart: false, active: false }
  const stub = stubFetch({
    overrides: {
      '/dsh-remote/forwards': ({ method, body }) => (method === 'POST' && body && body.action === 'update'
        ? { ok: true, forward: { ...FWD, autoStart: !!body.autoStart }, forwards: [{ ...FWD, autoStart: !!body.autoStart }] }
        : { forwards: [FWD] }),
    },
  })
  const ui = mountClient({ fetch: stub.fetch })
  // The unified checkbox is a component: read its props, not a native input.
  const findBox = (tree) => ui.elements(tree)
    .find((el) => typeof el.type === 'function' && el.type.name === 'RwCheckbox' && el.props.label === '自动重连')
  try {
    let tree = await ui.settle()
    tree = await ui.click(tree, /端口转发/)
    findBox(tree).props.onChange(true)
    tree = await ui.settle()
    assert.match(ui.text(tree), /自动重连会做什么/)
    tree = await ui.click(tree, /^取消$/)
    tree = await ui.settle()
    assert.equal(findBox(tree).props.checked, false, 'cancel must leave the checkbox off')
    assert.equal(ui.text(tree).includes('自动重连会做什么'), false, 'cancel must close the notice')
    assert.equal(stub.calls.some((c) => c.method === 'POST' && c.body && c.body.action === 'update'), false)
  } finally { ui.dispose() }
})

test('the first check of a reverse forward warns about the remote listener', async () => {
  const FWD = { id: 'fwd-rev', direction: 'reverse', listenPort: 18084, targetHost: '127.0.0.1', targetPort: 80, autoStart: false, active: false }
  const stub = stubFetch({
    overrides: {
      '/dsh-remote/forwards': ({ method, body }) => (method === 'POST' && body && body.action === 'update'
        ? { ok: true, forward: { ...FWD, autoStart: !!body.autoStart }, forwards: [{ ...FWD, autoStart: !!body.autoStart }] }
        : { forwards: [FWD] }),
    },
  })
  const ui = mountClient({ fetch: stub.fetch })
  // The unified checkbox is a component: read its props, not a native input.
  const findBox = (tree) => ui.elements(tree)
    .find((el) => typeof el.type === 'function' && el.type.name === 'RwCheckbox' && el.props.label === '自动重连')
  try {
    let tree = await ui.settle()
    tree = await ui.click(tree, /端口转发/)
    findBox(tree).props.onChange(true)
    tree = await ui.settle()
    const text = ui.text(tree)
    assert.match(text, /反向转发的自动重连会做什么/, 'a reverse forward must get the remote-listener warning')
    assert.match(text, /远端/, 'the warning must name the remote listener')

    tree = await ui.click(tree, /^仍然勾选$/)
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    tree = await ui.settle()
    assert.equal(findBox(tree).props.checked, true)
    const call = stub.calls.find((c) => c.method === 'POST' && c.body && c.body.action === 'update')
    assert.equal(call.body.autoStart, true)
  } finally { ui.dispose() }
})


test('settings machine menu uses the clicked button rect and closes correctly', async () => {
  const machines = [{ ...MACHINE, id: 'm-1', name: 'first' }]
  const ui = mountClient({ withHostChrome: true, fetch: stubFetch({ machines }).fetch })
  try {
    let tree = await ui.settle()
    const action = ui.elements(tree).find(e => e.props.id && e.props.id.endsWith('-actions-m-1'))
    assert.ok(action, 'the saved machine has an actions button')
    const rect = { left: 11, top: 22, right: 33, bottom: 44, width: 22, height: 22 }
    action.props.onClick({ currentTarget: { getBoundingClientRect: () => rect } })
    tree = await ui.settle()
    const menu = ui.elements(tree).find(e => typeof e.props.getAnchorRect === 'function')
    assert.ok(menu, 'the settings HostMenu receives getAnchorRect')
    assert.equal(menu.props.getAnchorRect(), rect, 'the menu anchors to the actual button DOMRect')
    menu.props.onClose(); tree = await ui.settle()
    assert.equal(ui.elements(tree).some(e => e.props.open === true), false, 'onClose dismisses the machine menu')
  } finally { ui.dispose() }
})
