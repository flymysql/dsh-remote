import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileChange } from '../lib/file-changes.js'
import { mountClient } from './harness/render.js'

// The DSH client must ship as a single classic script. Run the same pure
// report functions without a DOM or a mock SSH connection.
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const part = (start, end) => {
  const from = source.indexOf((start === 'studioCall' ? '    async function ' : '    function ') + start + '(')
  const to = source.indexOf('    function ' + end + '(')
  assert.ok(from >= 0 && to > from)
  return source.slice(from, to)
}
const { reportContext, reportTests, activityReport, resourceSeries } = new Function('studioText','remoteToolView',
  part('reportContext','useActivityFeed') + part('resourceSeries','TrendChart') +
  'return {reportContext,reportTests,activityReport,resourceSeries}')((zh,en) => en, ({block}) => block)
const cmd = (output, cwd = '/work') => ({ output, name: 'rw_exec', facts: { host: 'a', cwd }, command: 'bench', status: 'completed', diagnostics: [] })

test('reports use only settled todo snapshots, include nested delegations and skip private reasoning', () => {
  const todo = { name: 'todo_write', args: { todos: [{content:'compile',status:'in_progress'}] }, status:'completed' }
  const nodes = [{kind:'tool-call',data:{root:{name:'run_code',subCalls:[todo,
    { name:'subagent',args:{task:'test'},status:'running',output:'' },
    { ...todo, args:{todos:[]}, status:'failed' }]}}},
  {kind:'assistant-step',data:{blocks:[{kind:'reasoning',text:'private'},{kind:'text',text:'graph'}]}}]
  const ctx = reportContext({locations:{getTurn:()=>nodes.keys()},nodes:{get:k=>nodes[k]}},1)
  assert.deepEqual(ctx.plan,todo.args.todos)
  assert.equal(ctx.agents[0].task,'test')
  assert.equal(ctx.text,'graph')
})

test('report counts observed test cases, skipped cases remain separate', () => {
  assert.deepEqual(reportTests('ℹ pass 4\nℹ fail 1\nℹ skipped 2'), { passed:4,failed:1,skipped:2 })
  assert.deepEqual(reportTests('=== 2 failed, 8 passed, 1 skipped in 1.3s ==='), {passed:8,failed:2,skipped:1})
  assert.deepEqual(reportTests('80% tests passed, 1 tests failed out of 5'), {passed:null,failed:1,skipped:null})
  assert.deepEqual(reportTests('100% tests passed, 0 tests failed out of 1\n50% tests passed, 2 tests failed out of 4'), {passed:null,failed:2,skipped:null})
  // The mixed CTest sample has one pass, one failure, a skip and a disabled test.
  assert.deepEqual(reportTests('67% tests passed, 1 tests failed out of 3'), {passed:null,failed:1,skipped:null})
  assert.equal(reportTests('all done'),null)
})

test('performance distinguishes units, working directories, baseline and candidate', () => {
  const report = activityReport({entries:[cmd('v1 QPS=1,200 P99=10 ms\nv2 QPS=1310 P99=8 ms\nP99:650 us'),cmd('QPS=75','/other')]},[],{text:''})
  assert.deepEqual(report.metrics.map(m=>[m.name,m.unit,m.points.map(p=>p.value)]),[
    ['QPS','',[1200,1310]],['P99','ms',[10,8]],['P99','us',[650]],['QPS','',[75]]])
  assert.equal(report.metrics[0].points[1].label,'v2')
})

test('impact, directional dependencies and sequence use actual edits and visible descriptions', () => {
  const path='/work/src/a.py'
  const files=[{path,edits:[fileChange(path,'write',null,'import stats\ndef run():\n  return stats.fetch()\n')]}]
  const report=activityReport({entries:[cmd('Report: logs/build.md\nReport: ../bogus.md')]},files,{text:'A -> B -> C\nA->>B: fetch\nB-->>A: done\n[ignore](javascript:alert)'})
  assert.deepEqual(report.impact[0].symbols,['run'])
  assert.equal(report.links.find(e=>e.b==='fetch').a,'run')
  assert.deepEqual(report.sequence.map(e=>e.label),['fetch','done'])
  assert.deepEqual(report.artifacts.map(e=>e.path),['/work/logs/build.md'])
})

test('resource counters reject resets and stale rates, distinguish device and memory use', () => {
  const point={at:1,total:100,idle:50,rx:4096,tx:100,memory:80,disk:500,capacity:1000,gpu:[{index:1,busy:75,used:8,capacity:32}]}
  const values = resourceSeries([point,{...point,at:3,total:200,idle:70,rx:6144,tx:0},{...point,at:50}])
  const series=name=>values.find(v=>v.name===name)?.points.map(p=>p.value)
  assert.deepEqual(series('CPU'),[80])
  assert.deepEqual(series('Network RX'),[1])
  assert.equal(series('Network TX'),undefined)
  assert.equal(series('GPU 1 · VRAM')[0],25)
})

// Render the real report with deterministic timers and the Studio HTTP adapter.
function reports(t, zh = false) {
  const ui = mountClient({ effectDependencies: true })
  t.after(() => ui.dispose())
  const calls = [], listeners = new Set()
  const document = {
    hidden: false,
    addEventListener(name, cb) { if (name === 'visibilitychange') listeners.add(cb) },
    removeEventListener(name, cb) { listeners.delete(cb) },
  }
  const state = {
    info: { scope: 'first', host: 'linux', workspaceId: 'project', targetRevision: 'rev1' },
    liveSummary: { services: [{ label: 'web', status: 'running' }] },
    team: { agents: [] },
  }
  const fetch = async (url, { body, signal }) => {
    assert.equal(url, '/dsh-remote/studio')
    const data = JSON.parse(body)
    calls.push({ ...data, signal })
    const result = await state[data.op]
    if (result instanceof Error) throw result
    const status = result.status ?? 200
    return { ok: status === 200, status, json: async () => ({ ok: status === 200, ...result }) }
  }
  const Comp = new Function('React','studioText','T','tr','buttonS','fetch','apiPath','document','setTimeout','clearTimeout',
    part('studioCall','studioPreviewArgs') + part('useActivityFeed','TrendChart') + part('ActivityReports','WorkspaceReview')
      + 'return ActivityReports')(ui.React, (a,b) => zh ? a : b, {positive:'green',negative:'red'}, s=>s,
      {}, fetch, url=>url, document, ui.timers.setTimeout, ui.timers.clearTimeout)
  const render = (entries = [], page = 'overview', extra = {}) => {
    const activity = { entries, failed: entries.filter(row => row.status === 'failed'), historical: [] }
    const report = activityReport(activity, [], { text: '', plan: [], agents: [] })
    return ui.settleComponent(Comp, { activity, report, page, sessionId: 'alpha', visible: true, closed: true, ...extra })
  }
  const show = async (...args) => ui.text(await render(...args))
  const flush = async (ms = 4000) => { ui.timers.flush(ms); await ui.tick() }
  const hide = async hidden => {
    document.hidden = hidden
    for (const cb of listeners) cb()
    await ui.tick()
  }
  return { ui, calls, state, render, show, flush, hide }
}

test('activity shows log observations for skipped, truncated and mixed output', async t => {
  const { show } = reports(t, true)
  for (const page of ['overview','checks']) {
    const text = await show([cmd('8 passed, 1 skipped')], page)
    assert.match(text, /测试日志.*8 通过.*1 跳过/)
    assert.doesNotMatch(text, /全部通过|100\.0%/)
    assert.match(await show([cmd('3 skipped')],page), /3 跳过.*未验证/)
    assert.match(await show([cmd('# pass 0\n# fail 0')],page), /未验证/)
    assert.match(await show([cmd('67% tests passed, 1 tests failed out of 3')],page), /1 失败.*通过与跳过数未知/)
    for (const output of ['8 passed\n…[truncated: 100 more chars]', 'x'.repeat(100001)+'\n8 passed']) {
      const partial = await show([cmd(output)],page)
      assert.match(partial, /输出不完整/)
      assert.doesNotMatch(partial, /全部通过|100\.0%/)
    }
  }
})

test('latest check takes precedence over a prior success and command failure stays visible', async t => {
  const { show } = reports(t)
  const failed = { ...cmd('compile error'), command:'cmake --build build', status:'failed', label:'compile' }
  const checks = [cmd('8 passed'),failed]
  assert.match(await show(checks), /Attention.*compile/)
  assert.doesNotMatch(await show(checks), /8 passed/)
  assert.match(await show(checks,'checks'), /Test log.*100\.0%.*8 passed/)
  for (const page of ['overview','checks']) {
    const bad = await show([{...failed,output:'8 passed'}],page)
    assert.match(bad, /agent.failed/)
    assert.doesNotMatch(bad, /100\.0%/)
  }
})

test('lost refresh removes old state, backs off and allows only a read-only refresh', async t => {
  const { ui, calls, state, render, show, flush } = reports(t)
  assert.match(await show(), /1 live preview/)
  state.liveSummary = new Error('offline')
  await flush()
  const stale = await render()
  assert.match(ui.text(stale), /Live status unavailable.*offline.*Last checked/)
  assert.doesNotMatch(ui.text(stale), /live preview|linux/)
  await flush()
  await flush(7999)
  assert.equal(calls.length, 4)
  await flush(8000)
  await flush(16000)
  await flush(Infinity)
  assert.equal(calls.length, 6)
  state.liveSummary = { services: [] }
  ui.button(await render(), /Check again/).el.props.onClick()
  await ui.tick()
  assert.match(await show(), /linux/)
  assert.doesNotMatch(await show(), /unavailable|live preview/)
  await flush()
  assert.equal(calls.length, 8)
  assert.ok(calls.slice(1).every(c => c.op === 'liveSummary' && c.scope === 'first'))
})

test('partial reads cannot masquerade as empty services or keep an old team roster', async t => {
  const { state, show, flush } = reports(t)
  state.liveSummary = { servicesUnavailable: true, services: [] }
  assert.match(await show([], 'runtime'), /Remote service status unknown/)
  state.liveSummary = { services: [] }
  await flush()
  assert.match(await show([], 'runtime'), /No live preview yet/)
  state.liveSummary = { activeCollab: { title:'Review only', members:[{agentId:'agent-A'}] }, servicesUnavailable:true }
  assert.match(await show([], 'team'), /agent-A/)
  for (const failure of [new Error('offline'), {collaborationUnavailable:true}]) {
    state.liveSummary = failure
    await flush(16000)
    const text = await show([], 'team')
    assert.match(text, /Live status unavailable/)
    assert.doesNotMatch(text, /agent-A|No active team/)
  }
  state.liveSummary = { activeCollab: { title:'Fresh', members:[] } }
  await flush(16000)
  assert.match(await show([], 'team'), /Fresh/)
  state.team = new Error('team unavailable')
  await flush()
  assert.match(await show([], 'team'), /team unavailable/)
  assert.doesNotMatch(await show([], 'team'), /Fresh/)
})

test('hidden view cancels stale reads and rechecks on return without following a new target', async t => {
  const { state, calls, show, flush, hide } = reports(t)
  assert.match(await show(), /1 live preview/)
  let release
  state.liveSummary = new Promise(resolve => { release = resolve })
  await flush()
  await hide(true)
  assert.ok(calls.at(-1).signal.aborted)
  const count = calls.length
  await flush(Infinity)
  assert.equal(calls.length, count)
  state.liveSummary = { services: [] }
  await hide(false)
  release({ services: [{ status:'running' }] })
  assert.doesNotMatch(await show(), /live preview/)
  state.liveSummary = { workspaceDescriptor: { workspaceId:'project', targetRevision:'changed' } }
  await flush()
  assert.match(await show(), /Target changed/)
  assert.doesNotMatch(await show(), /Check again|live preview/)
  const after = calls.length
  await hide(true)
  await hide(false)
  assert.match(await show(), /Target changed/)
  await flush(Infinity)
  assert.equal(calls.length, after)
  state.info = { status:403, error:'policy' }
  assert.doesNotMatch(await show([], 'overview', { sessionId:'beta' }), /Target changed|policy|linux|live preview/)
  assert.equal(calls.at(-1).op, 'info')
})
