// Git tab history view: selectable commit list, lane layout and commit details.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = (value) => ({ ok: true, status: 200, json: async () => value })
const HEAD = { hashFull: 'm', hash: 'm', parents: ['a', 'b'], author: 'alice', date: '2026-01-04T10:00:00+08:00', refs: ['HEAD -> main'], subject: 'merge feature' }
const B = { hashFull: 'b', hash: 'b', parents: ['c'], author: 'bob', date: '2026-01-03T10:00:00+08:00', refs: [], subject: 'feature commit' }
const A = { hashFull: 'a', hash: 'a', parents: ['c'], author: 'carol', date: '2026-01-02T10:00:00+08:00', refs: [], subject: 'main commit' }
const C = { hashFull: 'c', hash: 'c', parents: [], author: 'dave', date: '2026-01-01T10:00:00+08:00', refs: [], subject: 'root commit' }
const GRAPH = { ok: true, available: true, repo: '/remote/a', current: 'main', detached: false, branches: [], entries: [HEAD, B, A, C], hasMore: true, truncated: false }
const STATUS = { ok: true, available: true, repo: '/remote/a', workspace: '/remote/a', branch: 'main', detached: false, files: [], truncated: false }
const detail = {
  ok: true, available: true,
  commit: {
    hashFull: 'c', hash: 'c', parents: [], author: 'dave', authorEmail: 'dave@example.invalid',
    date: '2026-01-01T10:00:00+08:00', committer: 'dave', committerEmail: 'dave@example.invalid',
    committerDate: '2026-01-01T10:00:00+08:00', refs: [], subject: 'root commit', message: 'root commit\n\nbody text',
  },
  files: [{ path: 'a.txt', status: 'A' }],
  patch: 'diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+one\n',
  firstParentDiff: false, truncated: false,
}

const props = (sessionId = 'a') => ({
  sessionId,
  useTabInfo: () => ({ tab: { visible: true, actions: { openResource() {} } } }),
})

function setup(t) {
  const requests = []
  const ui = mountClient({
    effectDependencies: true,
    fetch: async (url) => {
      const q = new URL(String(url), 'http://localhost').searchParams
      requests.push(q)
      const action = q.get('action')
      if (action === 'status') return reply(STATUS)
      if (action === 'checkouts') return reply({ ok: true, entries: [{ path: '/remote/a', label: 'main · /remote/a' }] })
      if (action === 'graph') {
        if (Number(q.get('skip') || 0) > 0) return reply({ ...GRAPH, entries: [], hasMore: false })
        return reply(GRAPH)
      }
      if (action === 'commit') {
        const hash = q.get('hash')
        if (hash === 'm') return reply({
          ...detail,
          commit: { ...detail.commit, hashFull: 'm', hash: 'm', parents: ['a', 'b'], subject: 'merge feature', message: 'merge feature' },
        })
        if (hash === 'a') return reply({
          ...detail,
          commit: { ...detail.commit, hashFull: 'a', hash: 'a', parents: ['c'], subject: 'main commit', message: 'main commit' },
        })
        return reply(detail)
      }
      return reply({ ok: true, available: true, patch: '' })
    },
  })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes')
  return { ui, body, requests }
}

const historyButton = (ui, tree) => ui.buttons(tree).find((button) => /提交历史/.test(button.label))

test('the git tab opens a commit history list with lanes that meet their nodes', async (t) => {
  const { ui, body } = setup(t)
  let tree = await ui.settleComponent(body, props())
  const toggle = historyButton(ui, tree)
  assert.ok(toggle, 'the history toggle is rendered')
  toggle.el.props.onClick()
  tree = await ui.settleComponent(body, props())
  const rows = ui.elements(tree).filter((el) => el.props && el.props['data-rw-commit'])
  assert.equal(rows.length, 4, 'one selectable row per commit')
  assert.deepEqual(rows.map((row) => row.props['data-rw-commit']), ['m', 'b', 'a', 'c'])
  const laneOf = new Map(rows.map((row) => [row.props['data-rw-commit'], row.props['data-rw-commit-lane']]))
  assert.equal(laneOf.get('m'), 0, 'the merge takes the leftmost lane')
  assert.equal(laneOf.get('a'), 0, 'its first parent keeps the lane')
  assert.equal(laneOf.get('b'), 1, 'the second parent opens lane 1')
  assert.equal(laneOf.get('c'), 1, 'both branch lines end on the shared parent lane')
  for (const edge of ui.elements(tree).filter((el) => el.props && el.props['data-rw-commit-edge'])) {
    const to = edge.props['data-rw-commit-edge'].split('>')[1]
    assert.equal(edge.props['data-rw-commit-edge-to-lane'], laneOf.get(to),
      `edge ${edge.props['data-rw-commit-edge']} ends on the node lane`)
  }
  const more = ui.elements(tree).find((el) => el.props && el.props['data-rw-history-more'])
  assert.ok(more, 'a truncated list offers Load more')
  assert.ok(more.props.style.border && more.props.style.background,
    'Load more uses the visible button style (the host resets bare buttons)')
  assert.ok(ui.elements(tree).some((el) => el.props && el.props['data-rw-history-footer'] !== undefined),
    'Load more sits in a footer outside the scrolling commit list')
  assert.equal(historyButton(ui, tree).el.props['aria-pressed'], true)
})

test('clicking a history row loads that commit: message, files, patch and parents', async (t) => {
  const { ui, body, requests } = setup(t)
  let tree = await ui.settleComponent(body, props())
  historyButton(ui, tree).el.props.onClick()
  tree = await ui.settleComponent(body, props())
  ui.elements(tree).find((el) => el.props['data-rw-commit'] === 'c').props.onClick()
  tree = await ui.settleComponent(body, props())
  assert.ok(requests.some((q) => q.get('action') === 'commit' && q.get('hash') === 'c'), 'the selected commit is requested')
  assert.ok(ui.elements(tree).some((el) => el.props['data-rw-commit-detail'] === 'c'), 'the commit detail pane is shown')
  assert.match(ui.textOf(tree), /body text/)
  assert.match(ui.textOf(tree), /a\.txt/)
  assert.ok(ui.elements(tree).some((el) => el.props['data-rw-commit-file'] === 'a.txt'))
  assert.ok(ui.elements(tree).some((el) => el.props['data-rw-commit-diff-kind'] === 'added'), 'the commit patch is rendered')
  const pane = ui.elements(tree).find((el) => el.props && el.props['data-rw-commit-pane'] !== undefined)
  assert.equal(pane.props.style.flex, '0 0 auto', 'the detail pane must not flex-shrink to zero height')

  // The merge commit exposes parent buttons; selecting one loads that parent.
  ui.elements(tree).find((el) => el.props['data-rw-commit'] === 'm').props.onClick()
  tree = await ui.settleComponent(body, props())
  const parents = ui.elements(tree).filter((el) => el.props && el.props['data-rw-commit-parent'])
  assert.deepEqual(parents.map((el) => el.props['data-rw-commit-parent']), ['a', 'b'])
  parents[0].props.onClick()
  tree = await ui.settleComponent(body, props())
  assert.ok(requests.some((q) => q.get('action') === 'commit' && q.get('hash') === 'a'), 'a parent link loads that commit')
})

test('Load more appends the next graph page instead of replacing the list', async (t) => {
  const { ui, body, requests } = setup(t)
  let tree = await ui.settleComponent(body, props())
  historyButton(ui, tree).el.props.onClick()
  tree = await ui.settleComponent(body, props())
  ui.elements(tree).find((el) => el.props['data-rw-history-more']).props.onClick()
  tree = await ui.settleComponent(body, props())
  assert.ok(requests.some((q) => q.get('action') === 'graph' && q.get('skip') === '4'), 'Load more asks for the next page')
  assert.equal(ui.elements(tree).filter((el) => el.props && el.props['data-rw-commit']).length, 4, 'the earlier commits stay in the list')
})

test('the original commit graph keeps its own toggle next to the new history view', async (t) => {
  const { ui, body, requests } = setup(t)
  let tree = await ui.settleComponent(body, props())
  assert.ok(ui.buttons(tree).some((button) => button.label === '提交图'), 'the 提交图 toggle is still rendered')
  assert.ok(ui.buttons(tree).some((button) => button.label === '提交历史'), 'the new 提交历史 toggle is rendered too')

  ui.buttons(tree).find((button) => button.label === '提交图').el.props.onClick()
  tree = await ui.settleComponent(body, props())
  assert.ok(!ui.elements(tree).some((el) => el.props && el.props['data-rw-history'] !== undefined), 'the standalone graph is not the history list')
  assert.equal(ui.elements(tree).filter((el) => el.props && el.props['data-rw-commit']).length, 4)
  assert.ok(ui.elements(tree).some((el) => el.props && el.props['data-rw-commit-edge']))
  assert.equal(ui.buttons(tree).find((button) => button.label === '提交图').el.props['aria-pressed'], true)
  assert.equal(ui.buttons(tree).find((button) => button.label === '提交历史').el.props['aria-pressed'], false)
  assert.ok(requests.some((q) => q.get('action') === 'graph'), 'the graph toggle still loads the graph data')

  ui.buttons(tree).find((button) => button.label === '提交历史').el.props.onClick()
  tree = await ui.settleComponent(body, props())
  assert.ok(ui.elements(tree).some((el) => el.props && el.props['data-rw-history'] !== undefined), 'the history view takes over')
  assert.equal(ui.buttons(tree).find((button) => button.label === '提交历史').el.props['aria-pressed'], true)
  assert.equal(ui.buttons(tree).find((button) => button.label === '提交图').el.props['aria-pressed'], false)
})
