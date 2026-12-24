// Issue #580 — file links must keep the remote editor during a registry refresh.
//
// `refreshMirrors()` clears `MIRRORS.loaded` while the /bindings request is in
// flight. `canOpen` classified the session against that window, so a click on a
// chat file link in the middle of a refresh fell back to the built-in LOCAL
// preview, which reads the (empty) mirror and dies with ENOENT. `known` latches
// on the first successful read and is the same signal the rest of the client
// uses to classify a session.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const reply = (value) => ({ ok: true, status: 200, json: async () => value })
const MIRROR = {
  dir: '/home/dev/.dsh/remote-workspaces/host-user-22',
  host: 'host', port: 22, username: 'user', remotePath: '/srv/app',
}
const ADDRESS = 'dsh-resource://file/session/remote-1/src/main.c'

function setup(t) {
  let holdBindings = false
  let releaseBindings = null
  let bindingsRequests = 0
  const sessions = {
    list: {
      getSnapshot: () => ({ byId: { 'remote-1': { cwd: MIRROR.dir + '/sub' } } }),
      subscribe: () => () => {},
    },
  }
  // The harness itself stands in for `sidebarRightTabs` and exposes the
  // registered tab types as `ui.tabTypes`.
  const ui = mountClient({
    effectDependencies: true,
    services: { sessions },
    fetch: async (url) => {
      const request = String(url)
      if (request.includes('/dsh-remote/bindings')) {
        bindingsRequests++
        if (holdBindings) return new Promise((resolve) => { releaseBindings = () => resolve(reply({ mirrors: [MIRROR] })) })
        return reply({ mirrors: [MIRROR] })
      }
      return reply({})
    },
  })
  t.after(() => ui.dispose())
  // A session row starts the 60s mirror poll; `fireIntervals` runs it on demand.
  const mark = ui.component('sidebar.session.row.leading')
  return {
    ui, mark,
    canOpen: (address = ADDRESS) => {
      const link = ui.tabTypes.get('dsh-remote/remote-link')
      assert.ok(link, 'the remote-link type is registered')
      return link.canOpen(address)
    },
    bindings: () => bindingsRequests,
    hold() { holdBindings = true },
    release() { const fn = releaseBindings; releaseBindings = null; if (fn) fn() },
  }
}

test('a remote link is still claimed while the mirror registry refreshes', async (t) => {
  const { ui, mark, canOpen, bindings, hold, release } = setup(t)
  await ui.settleComponent(mark, { sessionId: 'remote-1' })
  await ui.tick(6)
  assert.ok(bindings() >= 1, 'the registry was warmed on attach')
  assert.equal(canOpen(), true, 'a warm registry proves the link is remote')

  // Now refresh the registry and keep /bindings unanswered: this is exactly the
  // window in which clickable links were re-classified as local.
  hold()
  const fired = await ui.fireIntervals()
  assert.ok(fired >= 1, 'the mirror poll is registered')
  await ui.tick(2)
  assert.equal(canOpen(), true, 'a refresh in flight must not demote a proven remote link')
  release()
  await ui.tick(6)
  assert.equal(canOpen(), true, 'after the refresh the link is still remote')
})

test('a cold registry still refuses to claim the link', async (t) => {
  const { ui, canOpen } = setup(t)
  // Nothing awaited: the first /bindings read has not landed yet.
  assert.equal(canOpen(), false, 'a cold client must keep the local preview')
  await ui.tick(6)
  assert.equal(canOpen(), true)
})
