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
    services: { sessions },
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
      if (request.includes('/dsh-remote/status')) return reply({ connected: true, host: 'host', username: 'user' })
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
