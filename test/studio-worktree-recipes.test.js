import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { sshRecipe } from '../lib/engine/core/ssh-recipe.js'
import { runWorker } from '../lib/studio-worker.js'
import { createStudio } from '../lib/studio.js'
import { fixture, posix } from './harness/studio-workspace.js'

test('studio: recover only this worktree’s SSH recipes, refresh and cancel without replay', posix, async t => {
  const { home, binding, server } = await fixture(t)
  Object.assign(binding, { alias: 'dev', host: '127.0.0.1', port: server.port })
  const ctx = { effect(start) { t.after(start()) }, get() {} }
  let policy = 'danger-full-access'
  const boot = () => createStudio({ ctx, home, unidockHome: home, bindingForSession: async () => binding,
    getAgent: id => ({ session: { id } }), mode: () => policy, official: () => false, audit() {},
    readBody: req => req.body, parseJsonObject: JSON.parse, sendJson: (res, status, data) => ({ status, data }) })
  let studio = boot()
  let scope
  const send = (op, data = {}) => studio.route.handler({ method: 'POST', headers: { 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId: 'parent', scope, op, ...data }) }, {})
  scope = (await send('info')).data.scope
  const tree = async name => (await runWorker(binding, scope, { op: 'treeCreate', name })).path
  const one = await tree('one'), two = await tree('two')
  const start = (cwd, command) => {
    const args = { home, target: { machineRef: 'dev', sourceRoot: cwd, transport: 'ssh' },
      recipe: { id: 'build', cwd, argv: ['sh', '-c', command], expectExit: 0 },
      background: true, artifact: 'report', execFile: (_, __, options) => execFileSync('/bin/sh', ['-s'], {
        ...options, env: { HOME: home, SSH_CONNECTION: '127.0.0.1 321 127.0.0.1 ' + server.port },
      }) }
    const { planId } = sshRecipe(args)
    sshRecipe({ ...args, planId })
    return planId
  }
  const a = start(one, 'echo once >> count; echo done; echo artifact > report')
  const b = start(two, 'echo once >> count; sleep 30')
  studio = boot()
  const first = { name: 'one', planId: a }
  assert.equal((await send('treeTasks', first)).status, 409)
  const trees = await send('trees')
  assert.equal(trees.data.peer, undefined)
  const calls = server.commands.length
  const saved = (await send('treeTasks', first)).data.history
  assert.deepEqual(saved.tasks.map(x => x.planId), [a])
  assert.equal(server.commands.length, calls)
  assert.equal(saved.offline, true)
  assert.doesNotMatch(JSON.stringify(saved), /artifact|peer|digest|report/)
  assert.equal((await send('treeTail', { ...first, planId: b })).status, 400)
  assert.equal((await send('treeCancel', { name: 'two', planId: b })).status, 403)
  assert.equal((await send('treeCancel', { ...first, planId: b, confirmed: true })).status, 400)
  const live = (await send('treeTail', { ...first, cancel: true })).data.task
  assert.equal(live.status, 'VERIFIED')
  assert.equal(live.tail.trim(), 'done')
  const out = (await send('treeDownload', { ...first, out: join(home, 'forbidden') })).data.task
  assert.equal(Buffer.from(out.artifact.bytes, 'base64').toString(), 'artifact\n')
  assert.equal(existsSync(join(home, 'forbidden')), false)
  assert.equal((await send('treeTasks', first)).data.history.tasks[0].status, 'VERIFIED')
  const stopped = await send('treeCancel', { name: 'two', planId: b, confirmed: true })
  assert.ok(['STOPPING','CANCELLED'].includes(stopped.data.task.status))
  // STOPPING only acknowledges the request. Wait for the supervisor's final
  // progress replacement before the fixture tears down its remote home.
  let final = stopped.data.task
  for (let i = 0; i < 25 && final.status === 'STOPPING'; i++) {
    await sleep(100)
    final = (await send('treeRefresh', { name: 'two', planId: b })).data.task
  }
  assert.equal(final.status, 'CANCELLED')
  const second = (await send('treeTasks', { name: 'two' })).data.history
  assert.deepEqual(second.tasks.map(x => [x.planId, x.status]), [[b, 'CANCELLED']])
  assert.equal(readFileSync(join(one, 'count'), 'utf8'), 'once\n')
  assert.equal(readFileSync(join(two, 'count'), 'utf8'), 'once\n')
  await assert.rejects(studio.inspect('parent', { action: 'treeTasks' }), /unsupported/)
  policy = 'workspace-write'
  assert.equal((await send('treeTasks', first)).status, 403)
  policy = 'danger-full-access'
  binding.username = 'changed'
  assert.equal((await send('treeRefresh', first)).status, 409)
  binding.username = undefined
  execFileSync('git', ['switch', '--detach', '--quiet'], { cwd: one })
  assert.notEqual((await send('treeRefresh', first)).status, 200)
})
