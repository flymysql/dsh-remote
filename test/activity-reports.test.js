import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileChange } from '../lib/file-changes.js'

// The DSH client must ship as a single classic script. Run the same pure
// report functions without a DOM or a mock SSH connection.
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const part = (start, end) => source.slice(source.indexOf('    function ' + start + '('), source.indexOf('    function ' + end + '('))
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
  assert.deepEqual(reportTests('80% tests passed, 1 tests failed out of 5'), {passed:4,failed:1,skipped:0})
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
