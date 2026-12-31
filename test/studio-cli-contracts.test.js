import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fixture, posix } from './harness/studio-workspace.js'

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
