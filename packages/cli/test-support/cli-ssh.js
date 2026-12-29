import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { sandbox, secret } from './fixture.js'

function sshSandbox(t) {
  const { cwd, run, json, env } = sandbox(t)
  writeFileSync(path.join(cwd, 'unidock.yaml'), JSON.stringify({
    apiVersion: 'unidock/v1', kind: 'AgentBundle', metadata: { name: 'sample', version: '1.0.0' },
    source: { project: 'sample', vcs: 'none' }, runtime: { kind: 'host', os: 'linux', arch: 'amd64' },
    recipes: [{ id: 'check', kind: 'test', argv: ['sh', 'check.sh'] }],
  }))
  const ssh = path.join(cwd, 'ssh')
  env.PATH = cwd + ':' + env.PATH
  writeFileSync(ssh, `#!/bin/sh
case "$*" in
  *"-lc "*) echo "platform Linux x86_64"; echo unidock-end ;;
  *) export SSH_CONNECTION="127.0.0.1 1234 127.0.0.1 22"; exec /bin/sh -s ;;
esac
`, { mode: 0o700 })
  return { cwd, run, json, ssh }
}

test('SSH plans are single use across CLI processes and status reads are offline', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { cwd, run, json, ssh } = sshSandbox(t)
  writeFileSync(path.join(cwd, 'check.sh'), 'echo once >> ran; echo ' + secret + ' >&2')
  const args = ['run', (await json('pack')).outDir, '--target', 'dev', '--source', cwd, '--recipe', 'check']
  const { recipe } = await json(...args, '--plan-ssh')
  assert.equal(recipe.status, 'PLANNED')
  assert.ok(!existsSync(path.join(cwd, 'ran')))
  const submit = [...args, '--confirm-recipe', '--ssh-plan', recipe.planId]
  const result = await Promise.allSettled([run(submit), run(submit)])
  assert.equal(result.filter(r => r.status === 'fulfilled' && r.value.includes('VERIFIED')).length, 1)
  assert.match(String(result.find(r => r.status === 'rejected').reason), /BUNDLE_PLAN_INVALID/)
  assert.equal(readFileSync(path.join(cwd, 'ran'), 'utf8').trim(), 'once')
  writeFileSync(ssh, '#!/bin/sh\nexit 255')
  assert.equal((await json('recipe-status', recipe.planId)).status, 'VERIFIED')
})

test('SSH artifact errors preserve the task result in CLI JSON and offline receipts', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { cwd, run, json } = sshSandbox(t)
  writeFileSync(path.join(cwd, 'check.sh'), 'echo ok > report')
  const args = ['run', (await json('pack')).outDir, '--target', 'dev', '--source', cwd,
    '--recipe', 'check', '--background', '--artifact', 'report']
  const { recipe } = await json(...args, '--plan-ssh')
  await json(...args, '--confirm-recipe', '--ssh-plan', recipe.planId)
  const query = ['recipe-status', recipe.planId]
  for (let i = 0; i < 20; i++) {
    const result = await json(...query, '--remote')
    if (result.status === 'VERIFIED') break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const error = JSON.parse(await run([...query, '--remote', '--out', path.join(cwd, 'missing', 'report'), '--json'], 6))
  assert.equal(error.code, 'ENOENT')
  assert.equal(error.status, 'VERIFIED')
  assert.equal(error.exitCode, 0)
  assert.equal(error.artifact.saved, false)
  assert.equal((await json(...query)).status, 'VERIFIED')
})

test('recipe-list recovers the submitted task offline without dispatching SSH or reporting a draft', {
  skip: process.platform === 'win32', timeout: 20000,
}, async t => {
  const { cwd, run, json, ssh } = sshSandbox(t)
  writeFileSync(path.join(cwd, 'check.sh'), 'echo once >> ran')
  const args = ['run', (await json('pack')).outDir, '--target', 'dev', '--source', cwd,
    '--recipe', 'check', '--background']
  const { recipe } = await json(...args, '--plan-ssh')
  assert.equal((await json('recipe-list')).total, 0)
  await json(...args, '--confirm-recipe', '--ssh-plan', recipe.planId)
  const query = ['recipe-status', recipe.planId, '--remote']
  for (let i = 0; i < 20; i++) {
    if ((await json(...query)).status === 'VERIFIED') break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  writeFileSync(ssh, '#!/bin/sh\ntouch attempted; exit 255')
  const result = await json('recipe-list', '--target', 'dev', '--source', cwd, '--status', 'verified', '--since', '2000-01-01')
  assert.equal(result.offline, true)
  assert.equal(result.total, 1)
  const [task] = result.tasks
  assert.equal(task.planId, recipe.planId)
  assert.equal(task.recipeId, 'check')
  assert.equal(task.exitCode, 0)
  assert.ok(task.observedAt >= task.createdAt)
  assert.match(await run(['recipe-list']), /Offline SSH tasks: 1/)
  assert.equal(existsSync(path.join(cwd, 'attempted')), false)
  assert.equal(readFileSync(path.join(cwd, 'ran'), 'utf8'), 'once\n')
})

test('recipe-list rejects unsupported filters and invalid dates without creating a home', async t => {
  const { run, home, json } = sandbox(t)
  assert.deepEqual(await json('recipe-list'), { offline: true, tasks: [], total: 0, skipped: 0 })
  for (const pair of [['--status', 'other'], ['--limit', '101'], ['--offset', '-1'], ['--since', '2025-02-29']]) {
    await run(['recipe-list', ...pair], 2)
  }
  assert.equal(existsSync(path.join(home, 'recipe-plans')), false)
})
