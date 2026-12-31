import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { workerSource } from '../lib/studio-worker.js'

const posix = { skip: process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0, timeout: 30000 }
const sha = value => createHash('sha256').update(value).digest('hex')
const scope = 'a'.repeat(64)
const jobId = 'ab01'.repeat(8)

function submission(options = {}) {
  const request = { op: 'launch', scope, jobId, command: 'echo once >> count', ...options }
  request.submissionDigest = sha(JSON.stringify([request.jobId, request.scope, request.command, Number(request.timeout ?? 86400)]))
  return request
}

function worker(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-submission-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = join(home, 'project')
  const tools = join(home, 'tools')
  mkdirSync(cwd)
  mkdirSync(tools)
  const task = join(home, '.dsh-remote-studio', sha(cwd + '\0' + scope), 'jobs', jobId)
  const run = request => {
    const raw = execFileSync('python3', ['-I', '-'], {
      cwd, env: { HOME: home, PATH: tools + ':' + process.env.PATH }, stdio: 'pipe', timeout: 10000,
      input: workerSource({ scope, ...request }), encoding: 'utf8',
    })
    const result = JSON.parse(raw)
    if (!result.ok) throw new Error(result.error)
    return result
  }
  const finish = async (id = jobId) => {
    for (let i = 0; i < 80; i++) {
      const result = run({ op: 'log', id })
      if (!['starting', 'running', 'stopping'].includes(result.status)) return result
      await sleep(60)
    }
    assert.fail('Task did not finish')
  }
  return { cwd, tools, task, run, finish }
}

test('SSH worker verifies a UTF-8 submission, normalizes the timeout and replays only its receipt', posix, async t => {
  const { cwd, task, run, finish } = worker(t)
  const request = submission({ command: "printf '%s\\n' '构建 🧪 \"A\"' >> count\nsleep 0.2\ncat count", timeout: '0021' })
  const first = run(request)
  assert.equal(first.id, jobId)
  assert.equal(first.submissionDigest, request.submissionDigest)
  assert.equal(first.timeout, 21)
  assert.equal(run({ ...request, timeout: 21 }).created, first.created)
  const result = await finish()
  assert.equal(result.status, 'succeeded')
  assert.equal(Buffer.from(result.chunk, 'base64').toString(), '构建 🧪 "A"\n')
  const saved = JSON.parse(readFileSync(join(task, 'meta')))
  assert.equal(saved.command, '')
  assert.equal(saved.submissionDigest, first.submissionDigest)
  for (const receipt of [result, run(request), run({ op: 'log', id: jobId, metadataOnly: true }), run({ op: 'jobs' }).jobs[0]]) {
    assert.equal(receipt.id, jobId)
    assert.equal(receipt.kind, 'task')
    assert.equal(receipt.created, first.created)
    assert.equal(receipt.submissionDigest, first.submissionDigest)
  }
  assert.equal(readFileSync(join(cwd, 'count'), 'utf8'), '构建 🧪 "A"\n')
})

test('malformed, mismatched or non-SSH submissions never reach a supervisor', posix, t => {
  const { cwd, task, run } = worker(t)
  const request = submission()
  for (const id of [undefined, null, 42, jobId.toUpperCase(), jobId.slice(1), jobId + '0', 'g'.repeat(32)]) {
    assert.throws(() => run(submission({ jobId: id })), /job ID/)
  }
  for (const change of [{ command: 'echo changed' }, { jobId: 'b'.repeat(32) }, { scope: 'c'.repeat(64) }, { timeout: 12 },
    { submissionDigest: null }, { submissionDigest: '' }, { submissionDigest: request.submissionDigest.toUpperCase() }]) {
    assert.throws(() => run({ ...request, ...change }), /digest mismatch/)
  }
  for (const timeout of [0, true, -1, 1.2, '3.5', 604801]) {
    assert.throws(() => run(submission({ timeout })), /timeout/)
  }
  assert.throws(() => run(submission({ command: 'echo bad\0argument' })), /Invalid task command/)
  for (const change of [{ kind: 'service' }, { kind: 'other' }, { op: 'serviceStart', name: 'demo' },
    { recipe: {} }, { ctest: {} }, { container: 'demo' }, { container: '' }, { containerId: 'id' }]) {
    assert.throws(() => run({ ...request, ...change }), /ordinary SSH task/)
  }
  assert.deepEqual(run({ op: 'jobs' }).jobs, [])
  assert.equal(existsSync(task), false)
  assert.equal(existsSync(join(cwd, 'count')), false)
})

test('a submission ID cannot be reused for another payload, an unverified launch or a CTest plan', posix, async t => {
  const { run, finish, cwd } = worker(t)
  const request = submission()
  const first = run(request)
  assert.equal(first.timeout, 86400)
  await finish()
  assert.throws(() => run(submission({ command: 'echo other >> count' })), /identity mismatch/)
  assert.throws(() => run(submission({ timeout: 300 })), /identity mismatch/)
  assert.throws(() => run({ op: 'launch', jobId, command: request.command }), /identity mismatch/)
  assert.throws(() => run({ op: 'ctestStart', jobId, digest: first.submissionDigest }), /CTest task identity mismatch/)
  assert.equal(run({ op: 'ctestReview', id: jobId }).job, null)
  const legacy = run({ op: 'launch', jobId: 'c'.repeat(32), command: 'true' })
  await finish(legacy.id)
  assert.equal(legacy.submissionDigest, undefined)
  assert.equal(run({ op: 'launch', jobId: legacy.id, command: 'true' }).created, legacy.created)
  assert.throws(() => run(submission({ jobId: legacy.id, command: 'true' })), /identity mismatch/)
  assert.equal(readFileSync(join(cwd, 'count'), 'utf8'), 'once\n')
})

test('a reviewed CTest job keeps its own receipt when an SSH launch claims the same ID', posix, async t => {
  const { cwd, tools, run, finish } = worker(t)
  writeFileSync(join(cwd, 'CMakeLists.txt'), 'project(sample NONE)\n')
  for (const name of ['cmake', 'ctest']) writeFileSync(join(tools, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const start = { op: 'ctestStart', jobId, digest: run({ op: 'ctestPlan' }).digest }
  const check = run(start)
  await finish()
  assert.equal(check.ctest.digest, start.digest)
  assert.equal(check.submissionDigest, undefined)
  assert.throws(() => run(submission()), /identity mismatch/)
  assert.equal(run(start).created, check.created)
  assert.equal(existsSync(join(cwd, 'count')), false)
})

test('corrupt metadata and identity fields in progress cannot validate a submission', posix, async t => {
  const { run, task, finish } = worker(t)
  const request = submission()
  run(request)
  await finish()
  const meta = join(task, 'meta'), progress = join(task, 'progress')
  const saved = JSON.parse(readFileSync(meta)), result = JSON.parse(readFileSync(progress))
  for (const changed of [{ id: '0'.repeat(32) }, { kind: 'service' }, { containerId: 'dev' },
    { submissionDigest: null }, { timeout: true }, { ctest: { digest: request.submissionDigest } }]) {
    writeFileSync(meta, JSON.stringify({ ...saved, ...changed }))
    assert.throws(() => run(request), /submission metadata/)
    assert.throws(() => run({ op: 'log', id: jobId, metadataOnly: true }), /submission metadata/)
  }
  writeFileSync(meta, JSON.stringify({ ...saved, timeout: 400 }))
  assert.throws(() => run(request), /identity mismatch/)
  writeFileSync(meta, JSON.stringify(saved))
  for (const changed of [{ id: '0'.repeat(32) }, { submissionDigest: request.submissionDigest }, { ctest: { digest: 'fake' } }]) {
    writeFileSync(progress, JSON.stringify({ ...result, ...changed }))
    assert.throws(() => run(request), /submission metadata/)
    assert.throws(() => run({ op: 'ctestStart', jobId, digest: 'fake' }), /submission metadata/)
  }
})
