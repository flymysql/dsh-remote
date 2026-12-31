import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, symlinkSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { sshRecipe } from '../lib/engine/core/ssh-recipe.js'
import { SshPool } from '../lib/pool.js'
import { runWorker } from '../lib/studio-worker.js'
import { StudioFlows, planFlow } from '../lib/studio-flows.js'
import { createStudio } from '../lib/studio.js'
import { startDiskWorkspace } from './harness/disk-workspace.js'

const posix = { skip: process.platform === 'win32', timeout: 60000 }

async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-')))
  const root = mkdtempSync(join(home, 'checkout '))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  const file = join(root, 'example.c')
  writeFileSync(file, 'int sum(int a) {return a+1;}\nint main() {return sum(1);}\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  const server = await startDiskWorkspace(root, { home })
  const connect = () => new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only',
    hostKeyMode: 'off', connectTimeoutMs: 8000, commandTimeoutMs: 8000, maxOutputChars: 64 })
  const binding = { pool: connect(), ws: root, bound: true }
  const run = (op, options = {}, scope = 'alpha') => runWorker(binding, scope, { ...options, op })
  t.after(async () => {
    binding.pool.close()
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { root, home, file, run, binding, connect, git, server }
}

test('studio: real SSH net diff includes shell edits, skips ignored files and refuses conflicting undo', posix, async t => {
  const { root, file, run, binding } = await fixture(t)
  writeFileSync(join(root, '.gitignore'), '*.bin\n')
  const a = await run('checkpoint')
  await binding.pool.exec("cd '" + root + "' && printf 'changed\\n' > example.c && printf hi > 'test 新.txt' && touch ignored.bin")
  const b = await run('checkpoint')
  const range = { before: a.id, after: b.id }
  const result = await run('delta', range)
  assert.deepEqual(result.changes.map(f => f.path), ['example.c', 'test 新.txt'])
  assert.equal(result.changes[0].removed, 2)
  assert.equal(result.changes[0].added, 1)
  assert.equal((await run('history', {}, 'other')).snapshots.length, 0)
  const stamp = await run('watch', { paths: ['example.c'] })
  writeFileSync(file, 'outside\n')
  assert.notDeepEqual((await run('watch', { paths: ['example.c'] })).revisions, stamp.revisions)
  await assert.rejects(run('undo', range), /Changed since checkpoint/)
  assert.ok(existsSync(join(root, 'test 新.txt')))
  await run('undo', { ...range, paths: ['test 新.txt'] })
  assert.equal(existsSync(join(root, 'test 新.txt')), false)
  assert.equal(readFileSync(file, 'utf8'), 'outside\n')
  writeFileSync(file, 'changed\n')
  await run('undo', { ...range, paths: ['example.c'] })
  assert.match(readFileSync(file, 'utf8'), /return sum/)
  symlinkSync(root, join(root, 'link'))
  for (const path of ['link/example.c', '../outside', '/absolute', '.git/config']) await assert.rejects(run('watch', { paths: [path] }))
})

test('studio: session-owned tasks persist after SSH reconnect and support incremental logs and cancellation', posix, async t => {
  const { run, binding, connect } = await fixture(t)
  const { id } = await run('launch', { command: 'printf hello; sleep 1; printf 世界' })
  binding.pool.close()
  binding.pool = connect()
  const bytes = []
  let offset = 0, job
  for (let i = 0; i < 30; i++) {
    job = await run('log', { id, offset })
    bytes.push(Buffer.from(job.chunk, 'base64'))
    offset = job.offset
    if (job.status === 'succeeded') break
    await sleep(150)
  }
  assert.equal(job.status, 'succeeded')
  assert.equal(Buffer.concat(bytes).toString(), 'hello世界')
  await assert.rejects(run('log', { id }, 'other'))
  const pending = await run('launch', { command: 'sleep 30' })
  await run('cancel', { id: pending.id })
  for (let i = 0; i < 30; i++) {
    job = await run('log', { id: pending.id })
    if (job.status === 'cancelled') break
    await sleep(150)
  }
  assert.equal(job.status, 'cancelled')
  await run('forget', { id })
})

test('studio: stage reviewed hunk, reject stale tree, commit, isolate checkout, merge and remove', posix, async t => {
  const { file, run, root, git } = await fixture(t)
  const path = 'example.c'
  writeFileSync(file, 'int changed;\n')
  const { revision } = await run('hunks', { path })
  await assert.rejects(run('stageHunk', { revision: 'old', path, index: 0 }))
  await run('stageHunk', { revision, path, index: 0 })
  const staged = await run('staged')
  await assert.rejects(run('commit', { message: 'test', revision: 'stale' }))
  await run('commit', { message: 'test', revision: staged.revision })
  const { path: other, ref } = await run('treeCreate', { name: 'parallel' })
  writeFileSync(join(other, path), 'int isolated;\n')
  assert.equal(readFileSync(file,'utf8'), 'int changed;\n')
  await assert.rejects(run('treeRemove', { name: 'parallel' }), /local files/)
  git('-C', other, 'commit', '-am', 'worker')
  await assert.rejects(run('treeRemove', { name: 'parallel' }))
  await run('merge', { ref })
  await run('treeRemove', { name: 'parallel' })
  assert.equal(readFileSync(join(root,path),'utf8'), 'int isolated;\n')
  assert.equal((await run('trees')).trees.length, 0)
})

test('studio: clangd answers definition, hover and diagnostics on the SSH host', {
  ...posix, skip: posix.skip || !process.env.IT_STUDIO,
}, async t => {
  const { run } = await fixture(t)
  const query = method => run('language', { path: 'example.c', line: 2, column: 22, method })
  assert.equal((await query('definition')).links[0].line, 1)
  assert.match((await query('hover')).output, /sum/)
  assert.ok(Array.isArray((await query('diagnostics')).links))
  const rename = { path: 'example.c', line: 2, column: 22, method: 'rename', symbol: 'calculate' }
  const preview = await run('language', rename)
  assert.deepEqual(preview.paths, ['example.c'])
  await assert.rejects(run('language',{...rename,apply:true,revision:'stale'}))
  await run('language',{...rename,apply:true,revision:preview.revision})
  assert.match((await query('hover')).output, /calculate/)
})

test('studio: reverting one hunk leaves the other net changes in place', posix, async t => {
  const { run, file } = await fixture(t)
  const middle = Array.from({length: 20}, (_, i) => 'line' + i + '\n').join('')
  writeFileSync(file, 'before\n' + middle + 'before\n')
  const before = (await run('checkpoint')).id
  writeFileSync(file, 'after\n' + middle + 'after\n')
  const after = (await run('checkpoint')).id
  assert.equal((await run('delta', { before, after })).changes[0].hunks, 2)
  await run('undo', { before, after, paths: ['example.c'], hunk: 1 })
  assert.equal(readFileSync(file, 'utf8'), 'after\n' + middle + 'before\n')
})

test('studio: SSH stop after a lost launch reply finds the running process across reconnect and restart', posix, async t => {
  const { root, home, run, binding, connect } = await fixture(t)
  const calls = []
  const resolve = async () => ({ binding, scope: 'alpha', async run(req) {
    calls.push(req)
    const reply = await run(req.op, req)
    if (req.op === 'launch') {
      // Lose the reply after the real supervisor has accepted the job.
      binding.pool.close()
      binding.pool = connect()
      throw new Error('Lost launch reply')
    }
    return reply
  } })
  const boot = () => {
    const manager = new StudioFlows(home, resolve)
    clearInterval(manager.timer) // Only the test advances this clock.
    t.after(() => manager.close())
    return manager
  }
  const first = boot()
  const plan = await planFlow({ minutes: 5, steps: [
    { name: 'build', command: 'echo started > ready; while [ ! -f release ]; do sleep 0.1; done; echo leaked > result', timeout: 30 },
    { name: 'after', command: 'touch bad', dependsOn: ['build'] },
  ] }, 'alpha', resolve)
  const { id, steps: [step] } = first.start(plan)
  try {
    await first.tick()
    assert.equal(step.status, 'submitting')
    first.close()
    for (let i = 0; i < 100 && !existsSync(join(root, 'ready')); i++) await sleep(50)
    assert.ok(existsSync(join(root, 'ready')), 'supervised command has reached the barrier')
    const second = boot()
    const [flow] = second.list('alpha')
    assert.equal(flow.steps[0].id, step.id)
    second.change('alpha', id, false)
    for (let i = 0; i < 30 && flow.state === 'stopping'; i++) {
      await second.tick()
      if (flow.state === 'stopping') await sleep(150)
    }
    assert.equal(flow.state, 'cancelled')
    assert.equal(flow.stopUnconfirmed, undefined)
    assert.deepEqual(flow.steps.map(s => s.status), ['cancelled', 'skipped'])
    assert.equal(flow.next, null)
    assert.deepEqual(calls.slice(0, 3).map(c => c.op), ['launch', 'log', 'cancel'])
    assert.ok(calls.every(c => (c.jobId || c.id) === step.id))
    assert.equal(calls.filter(c => c.op === 'launch').length, 1)
    assert.equal(calls.filter(c => c.op === 'cancel').length, 1)
    assert.equal((await run('log', { id: step.id, metadataOnly: true })).status, 'cancelled')
    writeFileSync(join(root, 'release'), '')
    assert.ok(!existsSync(join(root, 'result')))
    assert.ok(!existsSync(join(root, 'bad')))
  } finally {
    // Release a leftover worker even when an assertion fails.
    writeFileSync(join(root, 'release'), '')
  }
})

test('studio: a two-host workflow survives host restart and stops on failed dependency', posix, async t => {
  const a = await fixture(t)
  const b = await fixture(t)
  const resolve = async id => {
    const { binding, run } = id === 'a' ? a : b
    return { binding, scope: id, run: data => run(data.op, data) }
  }
  const plan = await planFlow({ steps: [
    { name: 'build', command: 'echo build > result' },
    { name: 'verify', command: 'echo test > result; exit 2', sessionId: 'b', dependsOn: ['build'] },
    { name: 'skip', command: 'touch bad', dependsOn: ['verify'] },
  ] }, 'a', resolve)
  const first = new StudioFlows(a.home, resolve)
  const { id } = first.start(plan)
  await first.tick()
  first.close()
  const next = new StudioFlows(a.home, resolve)
  t.after(() => next.close())
  for (let i = 0; i < 12 && next.list('a')[0].state === 'running'; i++) {
    await sleep(200)
    await next.tick()
  }
  assert.deepEqual(next.list('a')[0].steps.map(s => s.status), ['succeeded','failed','skipped'])
  assert.equal(readFileSync(join(a.root,'result'),'utf8'), 'build\n')
  assert.equal(readFileSync(join(b.root,'result'),'utf8'), 'test\n')
  assert.ok(!existsSync(join(a.root,'bad')))
  assert.throws(() => next.change('b',id,true), /Unknown/)
  next.change('a',id,true)
  await assert.rejects(planFlow({ steps: [{ name: 'loop', dependsOn:['loop'],command:'true' }] }, 'a',resolve))
})

test('studio: API pins the session, refuses stale or official requests, and snapshots bracket a real edit', posix, async t => {
  const { binding, home, file } = await fixture(t)
  let mode = 'workspace-write', official = false
  const session = { id: 'alpha' }
  const agent = { session }
  const hooks = {}
  const ctx = { effect(start) { t.after(start()) }, on(name,fn) { hooks[name] = fn } }
  const { route, inspect } = createStudio({ ctx, home, bindingForSession: async () => binding, getAgent: () => agent,
    official: () => official, mode: () => mode, audit() {}, readBody: req => req.body, parseJsonObject: JSON.parse,
    sendJson: (res, status, data) => ({ status, data }) })
  const send = (op, data = {}, header = '2') => route.handler({ method:'POST', headers:{ 'x-dsh-studio': header },
    body: JSON.stringify({ sessionId: 'alpha', op, ...data }) }, {})
  const { scope } = (await send('info')).data
  assert.ok(scope)
  assert.equal((await send('resources',{scope:'stale'})).status,409)
  const { sample } = (await send('resources',{scope})).data
  assert.ok(sample.disk >= 0 && sample.capacity > 0)
  if (['darwin','linux'].includes(process.platform)) {
    assert.ok(sample.total >= sample.idle && sample.memory >= 0 && sample.memory <= 100)
    assert.ok(sample.rx >= 0 && sample.tx >= 0)
  }
  assert.equal((await send('jobs',{scope},'')).status,403)
  assert.equal((await send('jobs',{scope,sessionId:'other'})).status,403)
  assert.equal((await send('launch',{scope,command:'true'})).status,403)
  assert.equal((await send('checkpoint',{scope:'changed',confirmed:true})).status,409)
  assert.equal((await send('automatic',{scope,confirmed:true,enabled:true})).status,200)
  await hooks['tools/pre-execute']({ name:'rw_edit',agent }, () => writeFileSync(file,'new\n'))
  await hooks['agent/turn-stopping']({ agent })
  const journal = JSON.parse(await inspect('alpha',{action:'history'})).snapshots
  assert.equal(journal.length,2)
  assert.equal(JSON.parse(await inspect('alpha',{action:'delta',before:journal[1].id,after:journal[0].id})).changes.length,1)
  await assert.rejects(inspect('alpha',{ action:'launch' }), /Inspection only/)
  mode = 'read-only'
  assert.equal((await send('resources',{scope})).status,403)
  assert.equal((await send('jobs',{scope})).status,403)
  official = true
  mode = 'danger-full-access'
  assert.equal((await send('info')).status,403)
  await assert.rejects(inspect('alpha',{ action:'jobs' }))
})

test('studio: Python and TypeScript servers navigate definitions on the disposable SSH host', {
  ...posix, skip: !process.env.IT_STUDIO_LANGUAGES,
}, async t => {
  const { run, root } = await fixture(t)
  for (const [path, program] of [
    ['example.py', 'def calculate(): return 42\ncalculate()\n'],
    ['example.ts', 'function calculate(){return 42}\ncalculate()\n'],
  ]) {
    writeFileSync(join(root, path), program)
    const answer = await run('language', { path, line: 2, column: 3, method: 'definition' })
    assert.equal(answer.links[0]?.line, 1, answer.output)
  }
})

test('studio: run a tiny debug build to a source breakpoint, inspect locals and the stack', {
  ...posix, skip: !process.env.IT_STUDIO_DEBUG,
}, async t => {
  const { run, root, file } = await fixture(t)
  writeFileSync(file, 'int main() {\n  int result = 42;\n  return result;\n}\n')
  execFileSync('cc',['-O0','-g','example.c','-o','program'],{cwd:root})
  const { output } = await run('debug', { program:'program',path:'example.c',line:3,steps:0 })
  assert.match(output, /result = 42/)
})

test('studio: real conflict sides and merge continuation, branch management and stash', posix, async t => {
  const { run, file, git } = await fixture(t)
  const path = 'example.c', ref = 'change'
  await run('newBranch',{ref})
  writeFileSync(file,'other\n')
  git('commit','-am','other')
  await run('switch',{ref:'main'})
  writeFileSync(file,'mine\n')
  await run('stash',{message:'save'})
  await run('stashPop',{index:0})
  git('commit','-am','mine')
  await assert.rejects(run('merge',{ref}))
  assert.deepEqual((await run('refs')).conflicts,[path])
  const sides = (await run('conflict',{path})).stages
  assert.equal(sides['2'],'mine\n')
  assert.equal(sides['3'],'other\n')
  await run('theirs',{path})
  await run('stage',{path})
  await run('mergeContinue')
  await run('deleteBranch',{ref})
  assert.equal(readFileSync(file,'utf8'),'other\n')
  await assert.rejects(run('switch',{ref:'--help'}))
})

test('studio: interval, identity pinning, stop and teardown', async t => {
  const home = mkdtempSync(join(tmpdir(),'flow-state-'))
  const commands = []
  let scope = 'pinned'
  const resolve = async id => ({ scope, binding:{ host:'loopback', ws:'/project' }, run: async job => {
    commands.push(job)
    return { status:'succeeded', exitCode:0 }
  } })
  const manager = new StudioFlows(home, resolve)
  t.after(() => { manager.close(); rmSync(home,{ recursive:true,force:true }) })
  const plan = await planFlow({minutes:5,steps:[{ name:'check', command:'true' }]}, 'a',resolve)
  const flow = manager.start(plan)
  await manager.tick()
  assert.equal(commands.length,1)
  assert.ok(flow.next>Date.now())
  scope='changed'
  flow.next=1
  await manager.tick()
  assert.match(flow.error,/Target changed/)
  assert.equal(commands.length,1)
  manager.change('a',flow.id,false)
  await manager.tick()
  assert.equal(flow.state,'cancelled')
  assert.equal(flow.next,null)
})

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
