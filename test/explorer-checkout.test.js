// IDE file-tree worktree / checkout switcher.
//
// The explorer offers the same checkout list the Git tab reads
// (`/dsh-remote/git?action=checkouts`), but switching is an EXPLORER-scoped view
// choice: the file tree root and the relative-link base change, while the
// session's working directory and mirror binding stay exactly where they were.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = (value) => ({ ok: true, status: 200, json: async () => value })
const MIRROR_DIR = '/home/dev/.dsh/remote-workspaces/host-user-22/app'
const ROOT = '/srv/app'
const WORKTREE = '/srv/app-wt'
const MIRROR = { dir: MIRROR_DIR, host: 'host', port: 22, username: 'user', remotePath: ROOT }
const CHECKOUTS = [
  { path: ROOT, branch: 'main', commonDir: '/srv/app/.git', label: 'main · /srv/app' },
  { path: WORKTREE, branch: 'feature', commonDir: '/srv/app/.git', label: 'feature · /srv/app-wt' },
]

function setup(t, opts = {}) {
  const calls = []
  const checkouts = opts.checkouts === undefined ? CHECKOUTS : opts.checkouts
  const cwd = opts.cwd === undefined ? MIRROR_DIR : opts.cwd
  const mirrors = opts.mirrors === undefined ? [MIRROR] : opts.mirrors
  const sessions = {
    list: {
      getSnapshot: () => ({ byId: { s1: { cwd } } }),
      subscribe: () => () => {},
    },
  }
  const ui = mountClient({
    effectDependencies: true,
    services: { sessions, sidebarRight: opts.sidebarRight },
    window: { dispatchEvent: event => ui.dispatchWindowEvent(event.type, event) },
    fetch: async (url, init = {}) => {
      const request = String(url)
      const q = new URL(request, 'http://localhost').searchParams
      calls.push({ url: request, method: init.method || 'GET', q })
      if (request.includes('/dsh-remote/bindings')) return reply({ mirrors })
      if (request.includes('/dsh-remote/resolve-mirror')) return reply({ local: cwd, remotePath: ROOT, mode: 'remote' })
      if (request.includes('/dsh-remote/ls')) {
        const path = q.get('path') || ''
        return reply({ path, items: [{ name: 'README.md', type: 'file' }], missing: false })
      }
      if (request.includes('/dsh-remote/status')) return reply({ connected: true, host: 'host', username: 'user', execution: opts.execution })
      if (request.includes('/dsh-remote/studio')) return reply({ ok: true, ...opts.studio?.(JSON.parse(init.body)) })
      if (request.includes('/dsh-remote/git?action=checkouts')) {
        return reply({ ok: true, available: true, entries: checkouts })
      }
      if (request.includes('/dsh-remote/workspace-context')) {
        return reply({ ok: true, kind: 'local', root: cwd, connected: true })
      }
      return reply({ ok: true })
    },
  })
  t.after(() => ui.dispose())
  const Explorer = ui.body('dsh-remote/explorer')
  const props = {
    sessionId: 's1',
    useTabInfo: () => ({ tab: { visible: true, actions: { openResource() {}, openTab() {} } } }),
  }
  const render = (next = props) => ui.settleComponent(Explorer, next)
  const lsPaths = () => calls
    .filter((c) => c.url.includes('/dsh-remote/ls?'))
    .map((c) => c.q.get('path') || '')
  const selectOf = (tree) => ui.elements(tree).find((el) => el.props && el.props['data-rw-explorer-checkout'])
  return { ui, render, props, calls, lsPaths, selectOf, Explorer }
}

test('the explorer offers the Git worktree list and re-roots the file tree on switch', async (t) => {
  const { ui, render, lsPaths, selectOf, calls } = setup(t)
  let tree = await render()
  assert.ok(lsPaths().includes(ROOT), 'the session workspace root is listed first')
  let select = selectOf(tree)
  assert.ok(select, 'the explorer renders a checkout/worktree selector')
  assert.equal(select.props.value, ROOT)
  assert.deepEqual(select.props.children.map((o) => o.props.value), [ROOT, WORKTREE],
    'the selector uses the Git checkout list (root + its worktree)')
  assert.deepEqual(select.props.children.map((o) => o.props.children), ['main · /srv/app', 'feature · /srv/app-wt'])

  select.props.onChange({ target: { value: WORKTREE } })
  tree = await render()
  assert.ok(lsPaths().includes(WORKTREE), 'choosing a worktree lists THAT directory')
  assert.equal(selectOf(tree).props.value, WORKTREE)
  assert.match(ui.text(tree), /feature · \/srv\/app-wt/)
  assert.ok(calls.every((c) => c.method === 'GET'), 'switching is a read-only view change')

  // Choosing the session workspace option goes back to the session root.
  const back = selectOf(tree).props.children.find((o) => o.props.value === ROOT)
  assert.ok(back, 'the session workspace stays available for switching back')
  selectOf(tree).props.onChange({ target: { value: ROOT } })
  tree = await render()
  assert.equal(selectOf(tree).props.value, ROOT)
  assert.ok(lsPaths().includes(ROOT), 'switching back re-lists the session workspace root')
})

test('the chosen checkout is remembered per session (explorer remount)', async (t) => {
  const { ui, render, lsPaths, selectOf } = setup(t)
  let tree = await render()
  selectOf(tree).props.onChange({ target: { value: WORKTREE } })
  await render()
  assert.ok(lsPaths().includes(WORKTREE))

  // Simulate the explorer unmounting/remounting (same page, new component state).
  ui.resetState()
  tree = await render()
  assert.equal(selectOf(tree).props.value, WORKTREE, 'the explorer-scoped choice survives a remount')
  assert.ok(lsPaths().filter((p) => p === WORKTREE).length >= 2)
})

test('a different browsing checkout offers a read-only return without changing session or execution settings', async t => {
  const { ui, render, selectOf, calls } = setup(t, { sidebarRight: { openTabIn() { assert.fail('a stale action must not open Studio') } } })
  let tree = await render()
  assert.doesNotMatch(ui.text(tree), /回到 Agent 目录/)
  selectOf(tree).props.onChange({ target: { value: WORKTREE } })
  tree = await render()
  const drift = ui.elements(tree).find(el => el.props['data-rw-target-drift'])
  assert.match(ui.text(drift), /浏览目录 \/srv\/app-wt.*Agent 执行目录 \/srv\/app/)
  const review = ui.button(tree, /查看工作树会话/)
  ui.button(tree, /回到 Agent 目录/).el.props.onClick()
  tree = await render()
  assert.equal(selectOf(tree).props.value, ROOT)
  assert.doesNotMatch(ui.text(tree), /回到 Agent 目录/)
  review.el.props.onClick()
  assert.ok(calls.every(c => c.method === 'GET'))
})

test('official SSH drift displays the actual tool directory and omits plugin worktree controls', async t => {
  const { ui, render, selectOf } = setup(t, { sidebarRight: { openTabIn() {} },
    execution: { mode: 'official', cwd: '/different/target', supported: false } })
  selectOf(await render()).props.onChange({ target: { value: WORKTREE } })
  const tree = await render()
  assert.match(ui.text(tree), /会话工作区 \/srv\/app.*官方 SSH 目标异常 \/different\/target/)
  assert.doesNotMatch(ui.text(tree), /查看工作树会话|Agent 执行目录/)
  ui.button(tree, /回到会话目录/).el.props.onClick()
  assert.equal(selectOf(await render()).props.value, ROOT)
})

async function reviewWorktree(t, { policy = 'danger-full-access', trees = [] } = {}) {
  const opened = [], operations = []
  const { ui, render, selectOf, props } = setup(t, {
    sidebarRight: { openTabIn: (...args) => opened.push(args) },
    studio: data => {
      operations.push(data)
      if (data.op === 'info') return {
        workspace: ROOT, host: 'host', policy, scope: 'parent',
        workspaceDescriptor: { source: { machineRef: 'box', root: ROOT },
          runtime: { kind: 'host', cwd: ROOT }, network: { kind: 'ssh-host' }, authLease: { policy } },
      }
      if (data.op === 'treeOpen') return { sessionId: 'child' }
      return { trees }
    },
  })
  selectOf(await render()).props.onChange({ target: { value: WORKTREE } })
  ui.button(await render(), /查看工作树会话/).el.props.onClick()
  assert.deepEqual(opened, [['s1', 'dsh-remote/changes']])
  ui.resetState()
  const studio = () => ui.settleComponent(ui.body('dsh-remote/changes'), props)
  const tree = await studio()
  assert.equal(tree.props['data-rw-studio'], 'trees')
  return { ui, operations, studio, tree, render, selectOf }
}

test('deep link reviews only the exact existing worktree and waits for confirmation to open a blank session', async t => {
  const { ui, operations, tree, studio, render, selectOf } = await reviewWorktree(t, {
    trees: [{ name: 'other', path: '/other/app-wt', ref: 'other-branch' },
      { name: 'feature', path: WORKTREE, ref: 'feature-branch' }],
  })
  assert.deepEqual(operations.map(op => op.op), ['info', 'trees'])
  assert.match(ui.text(tree), /feature-branch/)
  assert.doesNotMatch(ui.text(tree), /other-branch|创建并打开会话|批量启动 Agent|清理已合并工作树/)
  const target = panel => ui.text(ui.elements(panel).find(el => el.props['data-rw-target-bar']))
  assert.match(target(tree), /浏览目录 \/srv\/app-wt.*Agent 工作区 box · \/srv\/app/)
  ui.button(tree, /^新开会话$/).el.props.onClick()
  const review = await studio()
  assert.equal(operations.length, 2)
  assert.match(ui.text(review), /所选工作树 \/srv\/app-wt/)
  ui.button(review, /^确认执行$/).el.props.onClick()
  await ui.tick()
  assert.deepEqual(operations.find(op => op.op === 'treeOpen'), {
    name: 'feature', prompt: '', sessionId: 's1', scope: 'parent', op: 'treeOpen', confirmed: true,
  })
  ui.resetState()
  ui.button(await render(), /回到 Agent 目录/).el.props.onClick()
  assert.equal(selectOf(await render()).props.value, ROOT)
  ui.resetState()
  const aligned = target(await studio())
  assert.equal(aligned.split(ROOT).length, 2, 'the aligned workspace path is shown only once')
  assert.doesNotMatch(aligned, /浏览目录/)
})

test('a stale worktree confirmation cannot open a child after the explorer returns to the parent', async t => {
  const { ui, operations, tree, studio, render } = await reviewWorktree(t, {
    trees: [{ name: 'feature', path: WORKTREE, ref: 'feature-branch' }],
  })
  ui.button(tree, /^新开会话$/).el.props.onClick()
  const confirm = ui.button(await studio(), /^确认执行$/)
  ui.resetState()
  ui.button(await render(), /回到 Agent 目录/).el.props.onClick()
  await confirm.el.props.onClick()
  assert.deepEqual(operations.map(op => op.op), ['info', 'trees'])
})

test('an unmanaged worktree cannot be opened by name or confused with one from another path', async t => {
  const { ui, tree, operations } = await reviewWorktree(t, { trees: [{ name: 'app-wt', path: '/other/app-wt', ref: 'unrelated' }] })
  assert.match(ui.text(tree), /添加工作区/)
  assert.doesNotMatch(ui.text(tree), /新开会话|unrelated/)
  assert.deepEqual(operations.map(op => op.op), ['info', 'trees'])
})

test('a workspace-write parent cannot use a deep link to manage sibling worktrees', async t => {
  const { ui, tree, operations } = await reviewWorktree(t, { policy: 'workspace-write' })
  assert.match(ui.text(tree), /管理工作树会话需要完全访问权限/)
  assert.doesNotMatch(ui.text(tree), /新开会话/)
  assert.deepEqual(operations.map(op => op.op), ['info'])
})

test('relative file-link addresses in the editor follow the chosen checkout', async (t) => {
  const { ui, render, selectOf } = setup(t)
  await render()
  const address = 'dsh-resource://file/session/s1/src/main.c'
  const pathOf = async () => {
    // A different component family needs its own hook state (the harness shares
    // one state array across settleComponent calls).
    ui.resetState()
    const body = ui.body('dsh-remote/remote-link')
    const linkTree = await ui.settleComponent(body, {
      sessionId: 's1',
      useTabInfo: () => ({ tab: { navigation: { address } } }),
    })
    // The harness mounts the returned RemoteFileTab for us; its root marks the
    // path it decided to read.
    const file = ui.elements(linkTree).find((el) => el.props && el.props['data-rw-file'] !== undefined)
    return file && file.props['data-rw-file']
  }
  assert.equal(await pathOf(), ROOT + '/src/main.c', 'without a switch the link maps to the session workspace root')

  ui.resetState()
  let tree = await render()
  selectOf(tree).props.onChange({ target: { value: WORKTREE } })
  await render()
  assert.equal(await pathOf(), WORKTREE + '/src/main.c', 'the editor resolves relative links against the selected checkout')
})

test('the switcher stays hidden without a checkout list and never changes the session cwd', async (t) => {
  const { ui, render, selectOf, calls } = setup(t, { checkouts: [] })
  const tree = await render()
  assert.equal(selectOf(tree), undefined, 'no checkout list → no selector')
  assert.ok(calls.every((c) => c.method === 'GET'))
  assert.ok(!calls.some((c) => /working|session.*cwd/i.test(c.url)), 'the switcher does not touch session metadata')
})

test('local-workspace checkouts outside the fenced root are not offered', async (t) => {
  const localRoot = '/home/dev/project'
  const inside = localRoot + '/.agents/worktrees/wt-a'
  const sibling = '/home/dev/project-wt'
  const { render, selectOf } = setup(t, {
    cwd: localRoot,
    checkouts: [
      { path: localRoot, label: 'main · /home/dev/project' },
      { path: inside, label: 'a · ' + inside },
      { path: sibling, label: 'outside · ' + sibling },
    ],
  })
  const tree = await render()
  const select = selectOf(tree)
  assert.ok(select, 'in-root worktrees remain selectable')
  assert.ok(select.props.children.some((o) => o.props.value === inside), 'an in-root worktree is offered')
  assert.ok(!select.props.children.some((o) => o.props.value === sibling),
    'a sibling checkout the local pool would refuse is not offered')
})

test('the first local checkout request selects the local workspace after mirror classification', async (t) => {
  const { render, calls } = setup(t, { cwd: '/home/dev/project', mirrors: [], checkouts: [] })
  await render()
  const lookup = calls.find(c => c.q.get('action') === 'checkouts')
  assert.equal(lookup?.q.get('workspace'), 'local')
})
