import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = data => ({ ok: true, status: 200, json: async () => ({ ok: true, ...data }) })
const root = '/project'
const context = { sessionId: 'a', host: 'box', workspace: root, scope: 'scope', workspaceId: 'workspace', targetRevision: 'rev', policy: 'workspace-write' }
const receipt = { ...context, turn: 0, jobId: 'a'.repeat(32), runId: '3ce8f9de-2499-43fd-a457-e96df2dc2655' }

function fixture(t, options = {}) {
  const calls = [], reads = []
  const byId = { a: { cwd: '/mirror/a' }, b: { cwd: '/mirror/b' } }
  const ui = mountClient({
    effectDependencies: true, languages: ['en'],
    services: { sessions: { list: { getSnapshot: () => ({ byId }) } }, sidebarRight: {
      mounted: { getSnapshot: () => options.mounted },
    } },
    fetch: async (url, opts) => {
      if (url === '/dsh-remote/studio') {
        const q = JSON.parse(opts.body)
        calls.push(q)
        if (options.pending) return options.pending
        return reply({ ...context, ...options.info })
      }
      const { pathname, searchParams: query } = new URL(url, 'http://localhost')
      if (pathname.endsWith('/bindings')) return reply({ mirrors: ['/mirror/a', '/mirror/b', '/mirror/new'].map(dir => ({ dir, host: 'box', remotePath: root })) })
      const action = query.get('action')
      const svn = pathname.endsWith('/svn')
      if (!action) return reply({})
      reads.push({ action, svn, session: query.get('sessionId'), repo: query.get('repoPath'), path: query.get('path') })
      if (action === 'checkouts') return reply({ available: true, workspace: root,
        entries: (options.entries || (options.svn ? [] : ['/other', root])).map(path => ({ path, label: path })) })
      if (action === 'graph') return reply({ entries: [], branches: [] })
      if (action === 'diff') return reply({ available: true, patch: 'diff ' + query.get('path'), target: svn ? 'wc' : undefined })
      if (action === 'info') return reply({ available: true })
      if (options.svn && !svn) return reply({ available: false, reason: 'not-repository' })
      const workspace = query.get('repoPath') || root
      return reply({ available: !options.unavailable, workspace, repo: workspace, target: svn ? 'wc' : undefined,
        files: (options.files || ['a.js','b.js']).map(path => ({ path, absolutePath: workspace + '/' + path, indexStatus: 'M', worktreeStatus: 'M' })) })
    },
  })
  t.after(() => ui.dispose())
  // Keep the real native tab, reader and navigation effects. Inspect the
  // props at the Studio boundary without depending on its internal pages.
  const Native = ui.body('dsh-remote/changes')
  function boundary(props) {
    const reader = Native(props)
    const tree = reader.type(reader.props)
    return tree.props?.initial ? ui.React.createElement('div', { 'data-review': tree.props }) : tree
  }
  const render = (sessionId = 'a', visible = true) => ui.settleComponent(boundary, {
    sessionId, useTabInfo: () => ({ tab: { visible, actions: {} } }),
  })
  const entry = tree => ui.buttons(tree).find(b => b.el.props['data-rw-review-diff'])
  const prop = (tree, key) => ui.elements(tree).find(e => e.props[key] != null)?.props
  return { ui, calls, reads, byId, render, entry, prop }
}

for (const svn of [false, true]) test((svn ? 'SVN' : 'Git') + ' review is explicit, restores the file and filter, and re-reads the patch', async t => {
  const { ui, calls, reads, render, entry } = fixture(t, { svn })
  let tree = await render()
  assert.equal(tree.props['data-rw-vcs'], svn ? 'svn' : 'git')
  assert.equal(calls.length, 0)
  ui.elements(tree).find(e => e.props['data-rw-git-file'] === 'b.js').props.onClick()
  ui.inputs(tree).find(e => e.type === 'search').onChange({ target: { value: 'b.' } })
  tree = await render()
  assert.match(ui.textOf(tree), /diff b.js/)
  const before = reads.length
  const enter = entry(tree).el.props.onClick
  await Promise.all([enter(), enter()])
  const page = (await render()).props['data-review']
  assert.equal(page.initial.tab, 'review')
  assert.equal(page.initial.fromDiff, true)
  assert.equal(page.initial.workspaceId, context.workspaceId)
  assert.deepEqual(calls, [{ sessionId: 'a', op: 'info', scope: null }])
  page.close('origin')
  tree = await render()
  assert.equal(ui.inputs(tree).find(e => e.type === 'search').value, 'b.')
  assert.match(ui.textOf(tree), /diff b.js/)
  assert.ok(reads.slice(before).some(e => e.svn === svn && e.action === 'diff' && e.path === 'b.js'))
  assert.equal(calls.length, 1)
})

test('execution diff returns to the exact reviewed task, across VCS switches, without credentials or cached results', async t => {
  const options = {}
  const { ui, calls, render, entry, prop } = fixture(t, options)
  await entry(await render()).el.props.onClick()
  const page = (await render()).props['data-review']
  page.close('execution', { ...receipt, token: 'private', result: { current: true } })
  let tree = await render()
  assert.equal(entry(tree).label, 'Back to review')
  prop(tree, 'data-rw-switch-vcs').onClick()
  tree = await render()
  assert.equal(tree.props['data-rw-vcs'], 'svn')
  assert.equal(entry(tree).label, 'Back to review')
  for (const field of ['sessionId','workspaceId','targetRevision','scope','policy']) {
    options.info = { [field]: field === 'policy' ? 'danger-full-access' : 'different' }
    await entry(tree).el.props.onClick()
    tree = await render()
    assert.equal(tree.props['data-review'], undefined)
    assert.match(ui.textOf(tree), /Check the original SSH directory/)
  }
  options.info = {}
  await entry(tree).el.props.onClick()
  const { initial } = (await render()).props['data-review']
  assert.deepEqual({ ...initial }, { tab: 'review', sessionId: 'a', scope: 'scope', workspaceId: 'workspace',
    targetRevision: 'rev', policy: 'workspace-write', turn: 0, jobId: receipt.jobId, runId: receipt.runId, fromDiff: true })
  assert.ok(calls.every(q => q.op === 'info'))
  assert.equal(entry(await render('b')).label, 'Review current project')
})

test('another checkout, graph, commit history and index do not represent the execution directory', async t => {
  const { ui, calls, render, entry, prop } = fixture(t)
  let tree = await render()
  assert.equal(prop(tree, 'data-rw-checkout').value, root, 'worktree main may be listed first')
  for (const label of [/Commit graph/, /Commit history/, /^Staged/]) {
    ui.button(tree, label).el.props.onClick()
    tree = await render()
    assert.equal(entry(tree), undefined)
    ui.button(tree, label.source.startsWith('^') ? /^Working/ : label).el.props.onClick()
    tree = await render()
    assert.ok(entry(tree))
  }
  prop(tree, 'data-rw-checkout').onChange({ target: { value: '/other' } })
  tree = await render()
  assert.equal(entry(tree), undefined)
  assert.equal(prop(tree, 'data-rw-studio-open').disabled, true)
  assert.equal(calls.length, 0)
})

test('review cannot silently follow another workspace, read-only policy, container or incomplete identity', async t => {
  const options = {}
  const { ui, render, entry } = fixture(t, options)
  for (const info of [{ sessionId: 'b' }, { policy: 'read-only' }, { workspace: '/elsewhere' }, { host: 'other' }, { dockerTarget: {} }, { scope: '' }]) {
    options.info = info
    await entry(await render()).el.props.onClick()
    const tree = await render()
    assert.match(ui.textOf(tree), /Check the original SSH directory/)
    assert.equal(tree.props['data-review'], undefined)
  }
})

for (const change of ['session','cwd','visibility','mounted','checkout']) test('a pending diff review is discarded on ' + change + ' change', async t => {
  let resolve
  const options = { pending: new Promise(r => { resolve = r }) }
  const { render, entry, byId, prop } = fixture(t, options)
  const tree = await render()
  const opening = entry(tree).el.props.onClick()
  if (change === 'cwd') byId.a.cwd = '/mirror/new'
  if (change === 'mounted') options.mounted = 'b'
  if (change === 'checkout') prop(tree, 'data-rw-checkout').onChange({ target: { value: '/other' } })
  const id = change === 'session' ? 'b' : 'a'
  await render(id, change !== 'visibility')
  resolve(reply(context))
  await opening
  assert.equal((await render(id)).props['data-review'], undefined)
})

test('a subdirectory session absent from checkout listings remains the target on both return paths', async t => {
  const { render, entry, prop, reads } = fixture(t, { entries: ['/parent'] })
  let tree = await render()
  assert.equal(entry(tree), undefined)
  prop(tree, 'data-rw-checkout').onChange({ target: { value: '' } })
  for (const mode of ['origin', 'execution']) {
    tree = await render()
    await entry(tree).el.props.onClick()
    const start = reads.length
    const page = (await render()).props['data-review']
    page.close(mode, receipt)
    tree = await render()
    assert.equal(prop(tree, 'data-rw-checkout').value, '')
    assert.ok(reads.slice(start).some(e => e.action === 'status'))
    assert.ok(reads.slice(start).every(e => !e.repo))
    assert.ok(entry(tree))
  }
})

test('local and unavailable readers do not advertise a remote review', async t => {
  const options = { unavailable: true }
  const { byId, entry, render, calls } = fixture(t, options)
  assert.equal(entry(await render()), undefined)
  options.unavailable = false
  byId.b.cwd = '/local'
  assert.equal(entry(await render('b')), undefined)
  assert.equal(calls.length, 0)
})
