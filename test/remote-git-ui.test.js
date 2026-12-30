import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = data => ({ ok: true, status: 200, json: async () => data })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const status = (session = 'a', extra = {}) => ({ ok: true, available: true, repo: '/remote/' + session, workspace: '/remote/' + session, branch: 'branch-' + session, files: [
  { path: 'main.c', absolutePath: '/remote/' + session + '/main.c', indexStatus: 'M', worktreeStatus: 'M' },
  { path: 'new.txt', absolutePath: '/remote/' + session + '/new.txt', indexStatus: '?', worktreeStatus: '?', untracked: true },
  { path: 'deleted.c', absolutePath: '/remote/' + session + '/deleted.c', indexStatus: ' ', worktreeStatus: 'D', deleted: true },
], ...extra })
const patch = value => `diff --git a/main.c b/main.c\n--- a/main.c\n+++ b/main.c\n@@ -1,2 +1,2 @@\n context\n-before\n+${value}\n`
const props = (sessionId, opened = []) => ({ sessionId, useTabInfo: () => ({ tab: { visible: true, actions: { openResource: (...args) => opened.push({ sessionId, args }) } } }) })
const input = (ui, tree) => ui.inputs(tree).find(p => p['aria-label'] === '筛选改动文件')
const action = (ui, tree, label) => {
  const node = ui.components(tree).find(c => c.type.name === 'WorkbenchAction' && c.props.label === label)
  assert.ok(node, 'missing action ' + label)
  return node.props
}

test('remote Git workbench separates working/staged patches and opens the selected remote file at its diff line', async t => {
  const requests = [], opened = []
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams; requests.push(q)
    return reply(q.get('action') === 'status' ? status() : { ok: true, available: true, patch: patch(q.get('staged') === '1' ? 'STAGED_CHANGE' : 'WORKING_CHANGE') })
  } })
  t.after(() => ui.dispose()); const body = ui.body('dsh-remote/changes'), p = props('a', opened)
  let tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /branch-a/); assert.match(ui.textOf(tree), /WORKING_CHANGE/)
  const line = ui.buttons(tree).find(b => b.el.props['data-rw-diff-line'] === 2)
  assert.ok(line); line.el.props.onClick()
  assert.deepEqual(opened, [{ sessionId: 'a', args: ['dsh-resource://dsh-remote/a/%2Fremote%2Fa%2Fmain.c', { params: { line: 2 } }] }])
  const stagedButton = ui.buttons(tree).find(b => /^已暂存/.test(b.label))
  assert.ok(stagedButton, 'the staged toggle must be rendered')
  stagedButton.el.props.onClick()
  tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /STAGED_CHANGE/); assert.doesNotMatch(ui.textOf(tree), /WORKING_CHANGE/)
  assert.deepEqual(ui.elements(tree).filter(e => e.props['data-rw-git-file']).map(e => e.props['data-rw-git-file']), ['main.c'])
  assert.ok(requests.some(q => q.get('action') === 'diff' && q.get('staged') === '1'))
  input(ui, tree).onChange({ target: { value: 'not-found' } }); tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /没有匹配的改动文件/)
})

test('diff body lines resembling headers keep their source line numbers', async t => {
  const opened = []
  const patch = 'diff --git a/main.c b/main.c\n--- a/main.c\n+++ b/main.c\n@@ -1,2 +1,2 @@\n--- old\n+++ new\n context\n'
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    return reply(q.get('action') === 'status' ? status() : { ok: true, available: true, patch })
  } })
  t.after(() => ui.dispose())
  const tree = await ui.settleComponent(ui.body('dsh-remote/changes'), props('a', opened))
  const rows = ui.elements(tree).filter(el => el.props['data-rw-diff-kind'])
  assert.deepEqual(rows.map(el => el.props['data-rw-diff-kind']), ['meta', 'meta', 'meta', 'hunk', 'removed', 'added', 'context'])
  const context = ui.buttons(rows.at(-1))[0]
  assert.equal(context.el.props['data-rw-diff-line'], 2)
  context.el.props.onClick()
  assert.equal(opened[0].args[1].params.line, 2)
})

test('checkout switching feeds status/graph and the SVG keeps parent edges', async t => {
  const requests = []
  const C1 = { hashFull: 'a1', hash: 'a1', parents: [], author: 'alice', date: '2026-01-01', refs: [], subject: 'root' }
  const C2 = { hashFull: 'b2', hash: 'b2', parents: ['a1'], author: 'bob', date: '2026-01-02', refs: [], subject: 'next' }
  const C3 = { hashFull: 'c3', hash: 'c3', parents: ['a1', 'b2'], author: 'carol', date: '2026-01-03', refs: [], subject: 'merge' }
  const ui = mountClient({ effectDependencies: true, languages: ['en'], fetch: async (url, options) => {
    const request = new Request(new URL(url, 'http://localhost'), options)
    const q = new URL(request.url).searchParams
    requests.push(q)
    const action = q.get('action')
    if (action === 'checkouts') return reply({ ok: true, available: true, entries: [
      { path: '/remote/a', commonDir: '/remote/a/.git', branch: 'main', label: 'main · /remote/a' },
      { path: '/remote/wt', commonDir: '/remote/a/.git', branch: 'feature', label: 'feature · /remote/wt' },
    ] })
    if (action === 'graph') return reply({ ok: true, available: true, repo: q.get('repoPath'), current: 'main', entries: [C3, C2, C1], branches: [] })
    if (action === 'status') return reply(status(q.get('repoPath') || 'a'))
    return reply({ ok: true, available: true, patch: patch('change') })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props('a')
  let tree = await ui.settleComponent(body, p)
  const select = ui.elements(tree).find((el) => el.props['data-rw-checkout'])
  assert.ok(select, 'checkout selector must be rendered')
  select.props.onChange({ target: { value: '/remote/wt' } })
  tree = await ui.settleComponent(body, p)
  ui.buttons(tree).find((button) => /Commit graph/.test(button.label)).el.props.onClick()
  tree = await ui.settleComponent(body, p)
  const nodes = ui.elements(tree).filter((el) => el.props['data-rw-commit'])
  assert.equal(nodes.length, 3, 'one circle per commit, including a merge')
  const edges = ui.elements(tree).filter((el) => el.props['data-rw-commit-edge'])
  assert.equal(edges.length, 3, 'each parent gets an edge')
  assert.equal(edges[0].props['data-rw-commit-edge'], 'c3>a1')
  assert.equal(edges[1].props['data-rw-commit-edge'], 'c3>b2')
  assert.equal(nodes.find((node) => node.props['data-rw-commit'] === 'c3').props['data-rw-commit-lane'], 0, 'the merge reuses its first parent lane')
  assert.ok(requests.some((q) => q.get('action') === 'graph' && q.get('repoPath') === '/remote/wt'), 'graph uses the selected checkout')
  assert.ok(requests.some((q) => q.get('action') === 'diff' && q.get('repoPath') === '/remote/wt'), 'diff uses the selected checkout')
})

test('a checkout change supersedes an in-flight status refresh', async t => {
  const pending = deferred()
  let slow = false
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    if (q.get('action') === 'checkouts') return reply({ ok: true, entries: [{ path: '/a' }, { path: '/b' }] })
    if (q.get('action') === 'status') {
      if (q.get('repoPath') === '/b') return reply(status('b'))
      return slow ? pending.promise : reply(status('a'))
    }
    return reply({ ok: true, available: true, patch: patch('change') })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props('a')
  let tree = await ui.settleComponent(body, p)
  slow = true
  const old = action(ui, tree, '刷新').onClick()
  ui.elements(tree).find(el => el.props['data-rw-checkout']).props.onChange({ target: { value: '/b' } })
  tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /branch-b/)
  pending.resolve(reply(status('a')))
  await old
  tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /branch-b/)
})

test('a late Git status response cannot replace the next session or its file navigation', async t => {
  const first = deferred(), opened = []
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    if (q.get('action') === 'status') return q.get('sessionId') === 'a' ? first.promise : reply(status('b'))
    return reply({ ok: true, available: true, patch: patch('B_ONLY') })
  } })
  t.after(() => ui.dispose()); const body = ui.body('dsh-remote/changes')
  await ui.settleComponent(body, props('a', opened))
  let tree = await ui.settleComponent(body, props('b', opened))
  first.resolve(reply(status('a'))); await ui.tick(); tree = await ui.settleComponent(body, props('b', opened))
  assert.match(ui.textOf(tree), /branch-b/); assert.doesNotMatch(ui.textOf(tree), /branch-a/)
  action(ui, tree, '打开远端文件').onClick()
  assert.equal(opened[0].sessionId, 'b'); assert.match(opened[0].args[0], /^dsh-resource:\/\/dsh-remote\/b\//)
})

test('selecting another Git file hides and rejects an older diff that arrives afterwards', async t => {
  const first = deferred()
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    if (q.get('action') === 'status') return reply(status())
    return q.get('path') === 'main.c' ? first.promise : reply({ ok: true, available: true, patch: patch('NEW_FILE_ONLY') })
  } })
  t.after(() => ui.dispose()); const body = ui.body('dsh-remote/changes'), p = props('a')
  let tree = await ui.settleComponent(body, p)
  ui.elements(tree).find(e => e.props['data-rw-git-file'] === 'new.txt').props.onClick(); tree = await ui.settleComponent(body, p)
  first.resolve(reply({ ok: true, available: true, patch: patch('STALE_MAIN_DIFF') })); await ui.tick(); tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /NEW_FILE_ONLY/); assert.doesNotMatch(ui.textOf(tree), /STALE_MAIN_DIFF/)
})

test('Git empty, unavailable, bounded and failed states remain explicit and retryable', async t => {
  let state = { ok: true, available: false, reason: 'git-unavailable' }
  const ui = mountClient({ effectDependencies: true, fetch: async () => reply(state) })
  t.after(() => ui.dispose()); const body = ui.body('dsh-remote/changes'), p = props('a')
  let tree = await ui.settleComponent(body, p); assert.match(ui.textOf(tree), /远端未安装 Git/)
  state = status('a', { files: [] }); await action(ui, tree, '刷新').onClick(); tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /工作区干净/)
  state = status('a', { files: [{ path: 'deleted.c', absolutePath: '/remote/a/deleted.c', indexStatus: ' ', worktreeStatus: 'D', deleted: true }], truncated: true })
  await action(ui, tree, '刷新').onClick(); tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /仅显示部分结果/)
  assert.equal(action(ui, tree, '打开远端文件').disabled, true)
  state = { ok: false, error: 'remote permission denied' }; await action(ui, tree, '刷新').onClick(); tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /remote permission denied/); assert.match(ui.textOf(tree), /上次成功读取/)
})

test('the 15s background poll keeps the open diff visible while it revalidates', async t => {
  let payload = status()
  let diffCalls = 0
  let release = null
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    const action = q.get('action')
    if (action === 'diff') { diffCalls++; if (diffCalls > 1) await new Promise((resolve) => { release = resolve }) }
    return reply(action === 'status' ? payload : { ok: true, available: true, patch: patch(diffCalls === 1 ? 'WORKING_CHANGE' : 'UPDATED_CHANGE') })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props('a')
  let tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /WORKING_CHANGE/)
  assert.ok(ui.intervals().includes(15000), 'the Git tab keeps its 15s status poll')

  // Fire the poll. The second diff request stays pending while we inspect the
  // screen, so this is exactly the window in which it used to blank out.
  payload = status('a', { branch: 'feature' })
  await ui.fireIntervals()
  await ui.tick(4)
  tree = await ui.settleComponent(body, p)
  assert.equal(diffCalls, 2, 'a changed status revalidates the diff once')
  assert.match(ui.textOf(tree), /WORKING_CHANGE/, 'the open diff stays on screen while the poll is in flight')
  assert.doesNotMatch(ui.textOf(tree), /正在读取差异/, 'no loading flash replaces the diff')
  assert.doesNotMatch(ui.textOf(tree), /正在刷新/, 'the silent poll does not show the busy banner')
  release?.()
  await ui.tick(6)
  tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /UPDATED_CHANGE/)
})

test('#704 SVN autodetection skips negative probes on focus and polls, but honors a refresh during a poll', async t => {
  const probes = [], wait = deferred()
  const byId = { a: { cwd: '/mirror/a' }, b: { cwd: '/mirror/b' } }
  let polls = 0, slow = false
  const ui = mountClient({ effectDependencies: true, services: { sessions: { list: { getSnapshot: () => ({ byId }) } } }, fetch: async url => {
    const { pathname, searchParams: q } = new URL(url, 'http://localhost')
    if (pathname.endsWith('/bindings')) return reply({ mirrors: ['/mirror/a', '/mirror/b', '/mirror/other'].map(dir => ({ dir, host: 'box', remotePath: dir })) })
    if (q.get('action') === 'checkouts') return reply({ ok: true, entries: [] })
    if (pathname.endsWith('/svn')) {
      probes.push(q.get('sessionId'))
      return reply({ ok: true, available: false, reason: 'not-working-copy' })
    }
    polls++
    if (slow) await wait.promise
    return reply({ ok: true, available: false, reason: 'not-repository' })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props('a')
  const tree = await ui.settleComponent(body, p)
  await ui.fireIntervals()
  ui.dispatchWindowEvent('focus')
  await ui.tick()
  assert.equal(polls, 3, 'Git polling must continue')
  assert.deepEqual(probes, ['a'])
  slow = true
  await ui.fireIntervals()
  ui.dispatchWindowEvent('focus')
  action(ui, tree, '刷新').onClick()
  wait.resolve()
  await ui.tick()
  assert.equal(polls, 4, 'coalesce concurrent status requests')
  assert.deepEqual(probes, ['a', 'a'], 'manual refresh overrides the negative cache')
  byId.a.cwd = '/mirror/other'
  await ui.fireIntervals()
  await ui.settleComponent(body, props('b'))
  await ui.fireIntervals()
  assert.deepEqual(probes, ['a', 'a', 'a', 'b'], 'probe once for each new binding or session')
})

test('#704 SVN autodetection retries transient failures and only remembers a conclusive negative result', async t => {
  let probes = 0
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    if (!url.includes('/svn?')) return reply({ ok: true, available: false, reason: 'git-unavailable' })
    probes++
    if (probes === 1) throw new Error('SSH disconnected')
    return reply({ ok: true, available: false, reason: probes === 2 ? 'timeout' : 'no-svn' })
  } })
  t.after(() => ui.dispose())
  await ui.settleComponent(ui.body('dsh-remote/changes'), props('a'))
  for (const expected of [2, 3, 3]) {
    await ui.fireIntervals()
    assert.equal(probes, expected)
  }
})

test('#704 a late positive SVN probe cannot switch the VCS after the same session changes its target', async t => {
  const wait = deferred(), byId = { a: { cwd: '/mirror/old' } }
  let probes = 0
  const ui = mountClient({ effectDependencies: true, services: { sessions: { list: { getSnapshot: () => ({ byId }) } } }, fetch: async url => {
    if (url.includes('/bindings')) return reply({ mirrors: [{ dir: '/mirror', host: 'box', remotePath: '/workspace' }] })
    if (!url.includes('/svn?')) return reply({ ok: true, available: false, reason: 'not-repository' })
    if (++probes === 1) return wait.promise
    return reply({ ok: true, available: false, reason: 'not-working-copy' })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props('a')
  await ui.settleComponent(body, p)
  byId.a.cwd = '/mirror/new'
  wait.resolve(reply({ ok: true, available: true }))
  await ui.tick()
  const tree = await ui.settleComponent(body, p)
  assert.equal(tree.props['data-rw-vcs'], 'git')
  assert.equal(action(ui, tree, '刷新').disabled, false)
  assert.equal(probes, 2, 'recheck against the new target')
})
