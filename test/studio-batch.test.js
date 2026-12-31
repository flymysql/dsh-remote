import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { sshRecipe } from '../lib/engine/core/ssh-recipe.js'
import { runWorker } from '../lib/studio-worker.js'
import { createStudio } from '../lib/studio.js'
import { fixture, posix } from './harness/studio-workspace.js'

test('studio: interactive batch binds each agent to a checkout, guarded plan tokens cannot be reused', posix, async t => {
  const { binding, home } = await fixture(t)
  const sessions = new Map([['parent',binding]])
  const prompts = []
  const controller = {
    create({cwd}) {
      const sessionId = 'child' + sessions.size
      sessions.set(sessionId, { ...binding, ws:cwd })
      return { sessionId }
    },
    prompt(request) { prompts.push(request) },
  }
  const ctx = { effect(start) { t.after(start()) }, get(key) { if (key === 'sessionController') return controller } }
  const boot = () => createStudio({ ctx, home, bindingForSession: async id => sessions.get(id),
    getAgent: id => sessions.has(id) && { session:{ id } },
    listAgents: () => Array.from(sessions.keys(), id => ({ session: { id } })),
    official: a => a.session.id === 'official', mode: a => a.session.id === 'denied' ? 'read-only' : 'danger-full-access',
    mirror: async path => path, audit() {}, readBody: req => req.body, parseJsonObject: JSON.parse,
    sendJson: (res, status, data) => ({ status, data }) })
  let { route } = boot()
  const send = (op, data = {}) => route.handler({ method:'POST', headers:{ 'x-dsh-studio': '2' },
    body: JSON.stringify({ sessionId:'parent', confirmed:true, op, ...data }) }, {})
  const { scope } = (await send('info')).data
  const tasks = [{name:'one',prompt:'Review'},{name:'two',prompt:'Test'}]
  assert.equal((await send('parallel',{scope,tasks:[tasks[0],tasks[0]]})).status,400)
  const created = await send('parallel',{scope,tasks})
  assert.deepEqual(created.data.submitted.map(s=>s.sessionId),['child1','child2'])
  assert.deepEqual(prompts.map(p=>p.content[0].text),['Review','Test'])
  const team = (await send('team',{scope})).data.agents
  assert.deepEqual(team.map(a => a.task),['Review','Test'])
  const index = join(home, 'studio-worktrees', scope + '.json')
  assert.doesNotMatch(readFileSync(index, 'utf8'), /Review|Test/)
  const original = sessions.get('child2')
  route = boot().route
  assert.equal((await send('team',{scope})).data.agents[1].sessionId, 'child2')
  assert.equal(prompts.length, 2)
  sessions.set('child2',{...original,ws:'/other'})
  assert.equal((await send('team',{scope})).data.agents[1].task,undefined)
  const stale = (await send('trees', {scope})).data.trees.find(tree => tree.name === 'two')
  assert.equal(stale.stale, true)
  assert.equal(stale.sessionId, undefined)
  assert.equal(stale.reason, 'binding')
  const review = { scope, name: 'two', candidate: 'replacement', confirmed: false }
  assert.equal((await send('treeReview', { ...review, candidate: 'child1' })).status, 409)
  sessions.set('replacement', { ...original, host: 'other' })
  assert.equal((await send('treeReview', review)).status, 409)
  sessions.set('replacement', original)
  for (const id of ['official','denied','differentUser','differentAlias']) sessions.set(id, original)
  sessions.set('differentUser', { ...original, username: 'other' })
  sessions.set('differentAlias', { ...original, alias: 'other' })
  const choices = await send('treeCandidates', { scope, name: 'two', confirmed: false })
  assert.deepEqual(choices.data.choices, { name: 'two', ids: ['replacement'] })
  for (const id of ['official','denied','differentUser','differentAlias']) sessions.delete(id)
  assert.equal((await send('treeCandidates', { scope, name: 'one' })).status, 409)
  const prepare = async () => (await send('treeReview', review)).data.repair.token
  const first = await prepare()
  assert.equal((await send('treeRelink', { scope, token: first, confirmed: false })).status, 403)
  sessions.set('replacement', { ...original, ws: '/elsewhere' })
  assert.equal((await send('treeRelink', { scope, token: first })).status, 409)
  sessions.set('replacement', original)
  const second = await prepare()
  assert.equal((await send('treeRelink', { scope, token: second })).data.sessionId, 'replacement')
  assert.equal((await send('treeRelink', { scope, token: second })).status, 409)
  route = boot().route
  assert.equal((await send('trees', { scope })).data.trees.find(t => t.name === 'two').sessionId, 'replacement')
  assert.equal(prompts.length, 2)
  sessions.delete('replacement')
  sessions.set('child2', original)
  const restore = (await send('treeReview', { ...review, candidate: 'child2' })).data.repair
  assert.equal((await send('treeRelink', { scope, token: restore.token })).status, 200)
  sessions.delete('child2')
  let resumes = 0
  controller.resolveAgent = async id => {
    assert.equal(id, 'child2')
    resumes++
    sessions.set(id, original)
    return { agent: { session: { id } } }
  }
  const dormant = (await send('trees', {scope})).data.trees.find(tree => tree.name === 'two')
  assert.equal(resumes, 0)
  const resume = { scope, name: 'two', childScope: dormant.resumeScope }
  assert.equal((await send('treeResume', { ...resume, confirmed: false })).status, 403)
  assert.equal((await send('treeResume', { ...resume, childScope: 'old' })).status, 409)
  assert.equal((await send('treeResume', resume)).data.sessionId, 'child2')
  assert.equal(resumes, 1)
  const trees = (await send('trees',{scope})).data.trees
  assert.equal(trees.length,2)
  // A corrupted/non-git directory under worktrees must be flagged as changed
  // rather than breaking the entire listing for healthy checkouts.
  const broken = join(dirname(trees[0].path), 'broken')
  mkdirSync(broken)
  const unmanaged = join(dirname(broken), 'bad name')
  mkdirSync(unmanaged)
  const listed = (await send('trees', { scope })).data.trees
  assert.equal(listed.length, 3)
  assert.equal(listed.find(tree => tree.name === 'broken')?.changed, true)
  rmSync(broken, { recursive: true, force: true })
  rmSync(unmanaged, { recursive: true, force: true })

  // A valid branch can still have a damaged index. Revalidate direct opens,
  // not only the UI's changed flag. Healthy sibling bindings must survive.
  const one = trees.find(tree => tree.name === 'one')
  const gitDir = readFileSync(join(one.path, '.git'), 'utf8').trim().slice('gitdir: '.length)
  const gitIndex = join(gitDir, 'index')
  const backup = readFileSync(gitIndex)
  try {
    writeFileSync(gitIndex, 'invalid index')
    route = boot().route
    const partial = (await send('trees', { scope })).data.trees
    assert.equal(partial.find(tree => tree.name === 'two').sessionId, 'child2')
    const damaged = partial.find(tree => tree.name === 'one')
    assert.equal(damaged.changed, true)
    assert.equal(damaged.sessionId, undefined)
    assert.equal(damaged.resumeScope, undefined)
    for (const op of ['treeOpen', 'treeRemove']) assert.notEqual((await send(op, { scope, name: 'one' })).status, 200)
    assert.equal(prompts.length, 2)
  } finally {
    writeFileSync(gitIndex, backup)
  }
  assert.equal((await send('trees', { scope })).data.trees.find(tree => tree.name === 'one').sessionId, 'child1')
  for (const tree of trees) {
    assert.equal(tree.path,sessions.get(tree.sessionId).ws)
    const removed = await send('treeRemove',{scope,name:tree.name})
    assert.equal(removed.status,200)
  }
  assert.deepEqual(JSON.parse(readFileSync(index, 'utf8')).children, [])
  // A valid non-object JSON index file must not crash session lookup on restart.
  writeFileSync(index, 'null')
  route = boot().route
  assert.equal((await send('team', { scope })).status, 200)
  assert.deepEqual((await send('team', { scope })).data.agents, [])
  assert.equal(prompts.length, 2)
  const { token } = (await send('plan',{scope,steps:[{name:'job',command:'printf flow'}]})).data
  assert.ok(token)
  const started = await send('startFlow',{scope,token})
  assert.ok(started.data.flow.id)
  assert.equal((await send('startFlow',{scope,token})).status,400)
  assert.equal((await send('flows',{scope})).data.flows.length,1)
  const id = started.data.flow.steps[0].id
  let text = ''
  for (let i=0; i<15 && !text; i++) {
    await sleep(120)
    const r = await send('flowLog',{scope,id})
    if (r.data.chunk) text = Buffer.from(r.data.chunk,'base64').toString()
  }
  assert.equal(text,'flow')
  assert.equal((await send('preview',{scope,listenPort:0,targetPort:1234})).status,400)
  assert.equal((await send('closePreview',{scope})).data.closed,true)
})

test('studio: Docker, gh and glab argument contracts with disposable CLI stand-ins, no live publication', posix, async t => {
  const { workerSource } = await import('../lib/studio-worker.js')
  const { root, home } = await fixture(t)
  for (const cli of ['gh','glab','docker']) {
    writeFileSync(join(home,cli), '#!/bin/sh\nprintf "%s\\n" "$@"\n', {mode:0o700})
  }
  const invoke = data => JSON.parse(execFileSync('python3',['-I','-'],{
    cwd:root, encoding:'utf8', env:{...process.env,HOME:home,PATH:home+':'+process.env.PATH},
    input:workerSource({...data,scope:'cli'}),
  }))
  for (const op of ['pr','mr']) {
    const result = invoke({ op, ref:'main', message:"Task 'review'", description:'Part A\nPart B' })
    assert.ok(result.ok)
    assert.match(result.output,/create\n--draft\n--title\nTask 'review'/)
    assert.ok(result.output.includes(op==='pr' ? '--base\nmain' : '--target-branch\nmain'))
  }
  const job = invoke({op:'launch', command:'make build', container:'fixture', directory:'/workspace'})
  assert.match(job.error, /Review the Docker target/)
  assert.equal(invoke({op:'launch',command:'make',container:'--invalid',directory:'/workspace'}).ok,false)
})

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
