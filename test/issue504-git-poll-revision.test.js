// Issue #504: the Git tab polls /dsh-remote/git?action=status every 15s while
// visible. The poll used to bump `git.revision` unconditionally, and the
// selected file's diff effect depends on that value — so an unchanged status
// still aborted the in-flight diff and refetched it from the remote each tick.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = data => ({ ok: true, status: 200, json: async () => data })
const MAIN = { path: 'main.c', absolutePath: '/remote/a/main.c', indexStatus: 'M', worktreeStatus: 'M' }
const status = (extra = {}) => ({ ok: true, available: true, repo: '/remote/a', workspace: '/remote/a', branch: 'main', files: [MAIN], ...extra })
const PATCH = 'diff --git a/main.c b/main.c\n--- a/main.c\n+++ b/main.c\n@@ -1,2 +1,2 @@\n context\n-before\n+WORKING_CHANGE\n'
const props = () => ({ sessionId: 'a', useTabInfo: () => ({ tab: { visible: true, actions: { openResource: () => {} } } }) })

test('an unchanged status poll does not refetch the open diff (#504)', async t => {
  let payload = status()
  const diffRequests = []
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    const action = q.get('action')
    if (action === 'status') return reply(payload)
    if (action === 'diff') { diffRequests.push(q.get('path')); return reply({ ok: true, available: true, patch: PATCH }) }
    return reply({ ok: true, entries: [] })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes')
  const p = props()
  let tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /WORKING_CHANGE/)
  assert.equal(diffRequests.length, 1, 'the initial selection loads the diff exactly once')
  assert.ok(ui.intervals().includes(15000), 'the Git tab keeps its 15s status poll')

  // Identical status: the poll must not disturb the diff that is on screen.
  await ui.fireIntervals()
  await ui.tick(8)
  tree = await ui.settleComponent(body, p)
  assert.equal(diffRequests.length, 1, 'an unchanged poll must not refetch the diff')
  assert.match(ui.textOf(tree), /WORKING_CHANGE/)

  // A real status change still revalidates the open diff.
  payload = status({ branch: 'main-2' })
  await ui.fireIntervals()
  await ui.tick(8)
  tree = await ui.settleComponent(body, p)
  assert.equal(diffRequests.length, 2, 'a changed status must revalidate the diff')
  assert.match(ui.textOf(tree), /WORKING_CHANGE/)
})

test('an unchanged poll and focus leave a slow diff in flight, and retry bypasses deduplication', async t => {
  let calls = 0, release, firstSignal
  const ui = mountClient({ effectDependencies: true, fetch: async (url, init) => {
    const action = new URL(String(url), 'http://localhost').searchParams.get('action')
    if (action === 'status') return reply(status())
    if (action !== 'diff') return reply({ ok: true, entries: [] })
    if (++calls === 1) {
      firstSignal = init.signal
      await new Promise(resolve => { release = resolve })
      return reply({ ok: false, error: 'diff interrupted' })
    }
    return reply({ ok: true, patch: PATCH })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props()
  await ui.settleComponent(body, p)
  await ui.fireIntervals()
  await ui.settleComponent(body, p)
  ui.dispatchWindowEvent('focus')
  await ui.tick()
  await ui.settleComponent(body, p)
  assert.equal(calls, 1)
  assert.equal(firstSignal.aborted, false)
  release()
  await ui.tick()
  let tree = await ui.settleComponent(body, p)
  assert.match(ui.textOf(tree), /diff interrupted/)
  await ui.buttons(tree).find(b => b.label === '重试').el.props.onClick()
  tree = await ui.settleComponent(body, p)
  assert.equal(calls, 2)
  assert.match(ui.textOf(tree), /WORKING_CHANGE/)
})

test('a second edit, a changed index and a manual refresh each revalidate the same file', async t => {
  let stamp = '1:10:644', indexRevision = '100644:abc', calls = 0
  const ui = mountClient({ effectDependencies: true, fetch: async url => {
    const q = new URL(String(url), 'http://localhost').searchParams
    if (q.get('action') === 'status') return reply(status({
      files: [{ ...MAIN, indexRevision }],
      worktreeStamp: q.get('path') === MAIN.path ? stamp : null,
    }))
    if (q.get('action') === 'diff') {
      calls++
      return reply({ ok: true, patch: PATCH, worktreeStamp: stamp })
    }
    return reply({ ok: true, entries: [] })
  } })
  t.after(() => ui.dispose())
  const body = ui.body('dsh-remote/changes'), p = props()
  const poll = async () => { await ui.fireIntervals(); return ui.settleComponent(body, p) }
  await ui.settleComponent(body, p)
  await poll()
  assert.equal(calls, 1)
  stamp = '2:10:644'
  await poll()
  assert.equal(calls, 2)
  await poll()
  assert.equal(calls, 2)
  indexRevision = '100644:def'
  const tree = await poll()
  assert.equal(calls, 3)
  ui.components(tree).find(c => c.type.name === 'WorkbenchAction' && c.props.label === '刷新').props.onClick()
  await ui.tick()
  await ui.settleComponent(body, p)
  assert.equal(calls, 4)
})
