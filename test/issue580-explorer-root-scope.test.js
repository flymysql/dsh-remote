// Issue #580 — explorer scope and search-result navigation.
//
// (1) A remote root picked with「…」belongs to the session that picked it. Keys
//     like `/srv/app-wt` must not survive into a local session, which then asked
//     `/dsh-remote/ls?workspace=local` for a path only the remote host has.
// (2) `revealDirectory` sliced a result path by `root.length` without checking
//     the prefix, so a result outside the tree's root expanded a corrupted
//     directory (`/srv/other/pkg` → `/srv/app/er/pkg`) that cannot exist.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'
import { WorkspaceSearches, createSearchRoutes } from '../lib/workspace-search.js'

const reply = (value) => ({ ok: true, status: 200, json: async () => value })
const MIRROR_DIR = '/home/dev/.dsh/remote-workspaces/host-user-22/app'
const ROOT = '/srv/app'
const WORKTREE = '/srv/app-wt'
const LOCAL_CWD = '/local/project'
const MIRROR = { dir: MIRROR_DIR, host: 'host', port: 22, username: 'user', remotePath: ROOT }
const CHECKOUTS = [
  { path: ROOT, branch: 'main', commonDir: '/srv/app/.git', label: 'main · /srv/app' },
  { path: WORKTREE, branch: 'feature', commonDir: '/srv/app/.git', label: 'feature · /srv/app-wt' },
]
const tabInfo = () => ({ tab: { visible: true, actions: { openResource() {}, openTab() {} } } })

function setup(t) {
  const calls = []
  const toggled = []
  const sessions = {
    list: {
      getSnapshot: () => ({ byId: { s1: { cwd: MIRROR_DIR }, s2: { cwd: LOCAL_CWD } } }),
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
      if (request.includes('/dsh-remote/bindings')) return reply({ mirrors: [MIRROR] })
      if (request.includes('/dsh-remote/resolve-mirror')) return reply({ local: MIRROR_DIR, remotePath: ROOT, mode: 'remote' })
      if (request.includes('/dsh-remote/ls')) {
        const path = q.get('path') || ''
        return reply({ path, items: [{ name: 'README.md', type: 'file' }], missing: false })
      }
      if (request.includes('/dsh-remote/status')) return reply({ connected: true, host: 'host', username: 'user' })
      if (request.includes('/dsh-remote/git?action=checkouts')) return reply({ ok: true, available: true, entries: CHECKOUTS })
      if (request.includes('/dsh-remote/workspace-context')) return reply({ ok: true, kind: 'local', root: LOCAL_CWD, connected: true })
      return reply({ ok: true })
    },
  })
  t.after(() => ui.dispose())
  const Explorer = ui.body('dsh-remote/explorer')
  // Stable prop objects: a fresh `expanded` array on every render would re-run
  // the tree-loading effect and add noise to the request log.
  const remoteProps = { sessionId: 's1', expanded: [], onToggleDir: (path) => toggled.push(path), useTabInfo: tabInfo }
  const localProps = { sessionId: 's2', expanded: [], onToggleDir: (path) => toggled.push(path), useTabInfo: tabInfo }
  const render = (which = 's1') => ui.settleComponent(Explorer, which === 's2' ? localProps : remoteProps)
  const lsPaths = () => calls.filter((c) => c.url.includes('/dsh-remote/ls?')).map((c) => ({ path: c.q.get('path') || '', local: c.q.get('workspace') === 'local' }))
  const pickRemoteRoot = async (next) => {
    let tree = await render()
    const more = ui.components(tree).find((el) => el.props && el.props.label === '选择远程工作区')
    assert.ok(more, 'the explorer must offer the remote-workspace picker')
    more.props.onClick()
    tree = await render()
    const picker = ui.components(tree).find((el) => typeof el.type === 'function' && el.type.name === 'DirPicker')
    assert.ok(picker, 'the picker is mounted')
    picker.props.onPicked('', next)
    tree = await render()
    await ui.tick(6)
    return tree
  }
  return { ui, render, calls, lsPaths, toggled, pickRemoteRoot, Explorer, remoteProps }
}

test('a remote root picked for one session is not reused by the next session', async (t) => {
  const { ui, render, lsPaths, pickRemoteRoot } = setup(t)
  await render('s1')
  await pickRemoteRoot(WORKTREE)

  // The active conversation changes to a LOCAL session in the same explorer.
  // The pick above belongs to s1; s2 must resolve its own root instead.
  const seen = lsPaths().length
  await render('s2')
  await ui.tick(6)
  const after = lsPaths().slice(seen)
  assert.ok(after.every((entry) => entry.path !== WORKTREE),
    'the local session must not list the previous session\'s remote path: ' + JSON.stringify(after))
  assert.ok(lsPaths().some((entry) => entry.local && entry.path === LOCAL_CWD),
    'the local session lists its own local workspace root')
})

test('a directory result outside the tree root is not expanded by blind slicing', async (t) => {
  const { ui, render, lsPaths } = setup(t)
  let tree = await render('s1')
  const searchButton = ui.components(tree).find((el) => el.props && el.props.label === '搜索远程工作区')
  assert.ok(searchButton, 'the explorer offers workspace search')
  searchButton.props.onClick()
  tree = await render('s1')
  const filter = ui.elements(tree).find((el) => el.type === 'input' && el.props['aria-label'] === '搜索远程工作区')
  assert.ok(filter, 'the search input is open')
  filter.props.onChange({ target: { value: 'pkg' } })
  tree = await render('s1')
  const panel = ui.components(tree).find((el) => typeof el.type === 'function' && el.type.name === 'RemoteWorkspaceSearch')
  assert.ok(panel, 'the search results panel is rendered for this root')
  assert.equal(panel.props.root, ROOT, 'the panel searches the tree root that is on screen')

  // The result row calls exactly this handler with the absolute result path.
  // Old behaviour: '/srv/other/pkg'.slice('/srv/app'.length) === 'er/pkg', so it
  // listed /srv/app/er and /srv/app/er/pkg — directories that cannot exist.
  panel.props.onRevealDirectory('/srv/other/pkg')
  await ui.tick(6)
  assert.ok(!lsPaths().some((entry) => entry.path.startsWith('/srv/app/er')),
    'no corrupted listing is requested: ' + JSON.stringify(lsPaths().slice(-4)))

  // A result that IS inside the root still reveals: the guard is not a blanket drop.
  panel.props.onRevealDirectory(ROOT + '/src')
  await ui.tick(6)
  assert.ok(lsPaths().some((entry) => entry.path === ROOT + '/src'), 'an in-root directory is listed')
})

test('workspace search forwards the active root and server validates worktree roots', async () => {
  const searches = new WorkspaceSearches()
  const scannedRoots = []
  const binding = {
    bound: true,
    host: 'host',
    port: 22,
    username: 'user',
    ws: ROOT,
    pool: {
      platform: 'linux',
      async detect() {},
      async exec(cmd) {
        if (cmd.includes('worktree') && cmd.includes('--porcelain')) {
          return { code: 0, stdout: `worktree ${ROOT}\nbranch refs/heads/main\n\nworktree ${WORKTREE}\nbranch refs/heads/feature\n`, stderr: '' }
        }
        if (cmd.includes('symbolic-ref')) {
          return { code: 0, stdout: cmd.includes(WORKTREE) ? 'feature\n' : 'main\n', stderr: '' }
        }
        const target = cmd.includes(WORKTREE) ? WORKTREE : ROOT
        return { code: 0, stdout: `${target}\n${ROOT}/.git\ntrue\n`, stderr: '' }
      },
      async sftp() {
        return {
          async readdir(dir) {
            scannedRoots.push(dir)
            return [{ filename: 'wt-file.txt', attrs: { isDirectory: () => false, isSymbolicLink: () => false, size: 4 } }]
          },
        }
      },
    },
  }
  const [route] = createSearchRoutes({
    searches,
    sendJson: (res, status, data) => { res.status = status; res.data = data },
    readBody: async (req) => req.body,
    resolveRequestBinding: async () => binding,
  })
  const run = async (body) => {
    const res = {}
    await route.handler({ method: 'POST', url: '/dsh-remote/search', headers: {}, body: JSON.stringify(body) }, res)
    return res
  }

  // An allowed Git worktree root is accepted and scanned instead of the main checkout.
  const okRes = await run({ action: 'start', sessionId: 's1', query: 'wt-file', mode: 'names', root: WORKTREE })
  assert.equal(okRes.status, 200)
  await searches.jobs.get(okRes.data.search.id)?.promise
  assert.deepEqual(scannedRoots, [WORKTREE])

  // An unrelated path outside the workspace and its worktrees is rejected with 403.
  const badRes = await run({ action: 'start', sessionId: 's1', query: 'secret', mode: 'names', root: '/etc' })
  assert.equal(badRes.status, 403)
  searches.dispose()
})
