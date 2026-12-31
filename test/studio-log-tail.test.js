import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createStudio } from '../lib/studio.js'
import { runWorker } from '../lib/studio-worker.js'

const posix = { skip: process.platform === 'win32', timeout: 30000 }
const text = job => Buffer.from(job.chunk, 'base64').toString('utf8')

// Use the real worker and detached monitor, with a local transport and private state.
async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'studio-tail-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const pool = {
    platform: 'linux',
    async exec(command, { stdin }) {
      const stdout = execFileSync('python3', ['-I', '-'], {
        input: stdin, cwd: home, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10000,
      })
      return { code: 0, stdout }
    },
  }
  const binding = { pool, host: 'dev', username: 'dev', port: 22, ws: '/project', bound: true }
  const studio = createStudio({
    ctx: { effect(start) { t.after(start()) } }, home, unidockHome: join(home, '.unidock'),
    getAgent: id => ({ session: { id } }), official: () => false, mode: () => 'danger-full-access',
    bindingForSession: async () => binding, audit() {}, readBody: req => req.body,
    parseJsonObject: JSON.parse, sendJson: (_, status, data) => ({ status, data }),
  })
  const sessionId = 'tester'
  let scope
  async function send(op, data = {}) {
    const reply = await studio.route.handler({ method: 'POST', headers: { 'x-dsh-studio': '2' },
      body: JSON.stringify({ sessionId, scope, confirmed: true, op, ...data }) }, {})
    assert.equal(reply.status, 200, reply.data.error)
    return reply.data
  }
  scope = (await send('info')).scope
  const worker = (op, args) => runWorker(binding, scope, { op, ...args })
  const inspect = async (action, args) => JSON.parse(await studio.inspect(sessionId, { action, ...args }))
  const wait = async (id, ready) => {
    for (let i = 0; i < 80; i++) {
      const job = await worker('log', { id, metadataOnly: true })
      assert.equal(job.chunk, '')
      if (ready(job)) return job
      await sleep(60)
    }
    assert.fail('Job did not reach the expected log milestone')
  }
  return { home, worker, send, inspect, wait }
}

for (const op of ['launch', 'serviceStart']) {
  test(op + ' follows original byte positions when the retained tail rolls', posix, async t => {
    const { home, worker, wait, send } = await fixture(t)
    // Both retained edges split UTF-8 characters. The final write rolls
    // the tail without changing either file length or the banner length.
    const initial = 'Hi你' + 'x'.repeat(5000) + '😀目标'
    const last = '错!'
    writeFileSync(join(home, 'emit.py'), `
import os, time, sys
sys.stdout.buffer.write(${JSON.stringify(initial)}.encode())
sys.stdout.flush()
while not os.path.exists('release'): time.sleep(.03)
sys.stdout.buffer.write(${JSON.stringify(last)}.encode())
sys.exit(2)
`)
    const { id } = await worker(op, { command: 'python3 emit.py', name: 'fixture', headLimit: 3, tailLimit: 9, timeout: 15 })
    await wait(id, job => job.truncated)
    const first = await send('log', { id, offset: 0 })
    assert.equal(first.offset, Buffer.byteLength(initial))
    assert.equal(first.skippedBytes, first.offset - Buffer.byteLength('Hi目标'))
    assert.match(text(first), /^Hi\n\n--- \[unidock log truncated: \d+ bytes omitted between head and tail\] ---\n\n目标$/)
    writeFileSync(join(home, 'release'), '')
    await wait(id, job => job.status === 'failed')
    const next = await send('log', { id, offset: first.offset, tail: true })
    assert.equal(next.offset, Buffer.byteLength(initial + last))
    assert.equal(text(next), last)
    assert.equal(next.skippedBytes, 0)
    assert.equal(text(await send('log', { id, offset: next.offset })), '')
    const stale = await send('log', { id, offset: 1550 })
    assert.match(text(stale), /bytes omitted.*\n\n标错!$/)
    assert.doesNotMatch(text(stale), /�/)
  })
}

test('a partial live character is delivered once when its remaining bytes reach the tail', posix, async t => {
  const { home, worker, wait, send } = await fixture(t)
  writeFileSync(join(home, 'split.py'), `
import os, sys, time
payload = "X🌍Y".encode()
sys.stdout.buffer.write(payload[:3])
sys.stdout.flush()
while not os.path.exists('release'): time.sleep(.03)
sys.stdout.buffer.write(payload[3:])
`)
  const { id } = await worker('launch', { command: 'python3 split.py', headLimit: 3, tailLimit: 8, timeout: 15 })
  await wait(id, job => job.headBytes === 3)
  const initial = await send('log', { id, tail: true })
  writeFileSync(join(home, 'release'), '')
  await wait(id, job => job.status === 'succeeded')
  assert.equal(text(initial), 'X')
  assert.equal(initial.offset, 1)
  const next = await send('log', { id, offset: initial.offset, tail: true })
  assert.equal(text(next), '🌍Y')
  assert.equal(next.offset, 6)
  assert.equal(next.skippedBytes, 0)
})

test('legacy head-only logs page at complete UTF-8 boundaries and hand off the latest errors', posix, async t => {
  const { home, worker, send, inspect } = await fixture(t)
  await worker('jobs')
  const state = join(home, '.dsh-remote-studio')
  const id = 'legacy'
  const job = join(state, readdirSync(state)[0], 'jobs', id)
  mkdirSync(job)
  writeFileSync(join(job, 'meta'), JSON.stringify({ id, label: 'Legacy log' }))
  writeFileSync(join(job, 'progress'), JSON.stringify({ status: 'failed', exitCode: 2 }))
  const source = 'x'.repeat(49151) + '💡首个错误\n'
  writeFileSync(join(job, 'output'), source)
  const head = await inspect('log', { id, offset: 0 })
  assert.equal(head.offset, 49151)
  const next = await inspect('log', { id, offset: head.offset })
  assert.equal(head.text + next.text, source)
  assert.equal(next.offset, Buffer.byteLength(source))
  const { grant } = await send('handoffShare', { id })
  assert.equal(grant.truncated, true)
  assert.match(grant.logTail, /💡首个错误\n$/)
  appendFileSync(join(job, 'output'), '最终错误\n')
  const refreshed = (await send('handoffRefresh', { id, grantId: grant.grantId })).grant
  assert.match(refreshed.logTail, /最终错误\n$/)
  assert.match((await inspect('wait', { id })).text, /最终错误\n$/)
})

test('a gap at the page boundary waits for space to realign the UTF-8 tail', posix, async t => {
  const { worker, wait } = await fixture(t)
  const headLimit = 48 * 1024 - 128
  const { id } = await worker('launch', {
    command: `python3 -c "import sys; sys.stdout.buffer.write(('x'*${headLimit} + 'a🌐新').encode())"`,
    headLimit, tailLimit: 6,
  })
  await wait(id, job => job.status === 'succeeded')
  const first = await worker('log', { id })
  const rest = await worker('log', { id, offset: first.offset })
  assert.equal(first.offset, headLimit)
  assert.equal(rest.skippedBytes, 5)
  assert.equal(rest.offset, headLimit + 8)
  assert.match(text(rest), /bytes omitted.*\n\n新$/)
})

test('workflow log follow mode jumps to the last page and reports skipped bytes', posix, async t => {
  const { send, wait } = await fixture(t)
  const command = "python3 -c \"print('x' * 100000); print('FINAL_FAILURE'); exit(2)\""
  const { token } = await send('plan', { steps: [{ name: 'check', command }] })
  const { flow } = await send('startFlow', { token })
  const { id } = flow.steps[0]
  await wait(id, job => job.status === 'failed')
  const result = await send('flowLog', { id, tail: true })
  assert.equal(result.offset, Buffer.byteLength('x'.repeat(100000) + '\nFINAL_FAILURE\n'))
  assert.ok(result.skippedBytes > 0)
  assert.match(text(result), /bytes omitted before latest page/)
  assert.match(text(result), /FINAL_FAILURE\n$/)
  assert.doesNotMatch(text(await send('flowLog', { id, offset: 0 })), /FINAL_FAILURE/)
})

for (const [headLimit, tailLimit] of [[0, 6], [6, 0], [0, 0]]) {
  test(`#727: log limits ${headLimit}/${tailLimit} retain only requested bytes and preserve offsets`, posix, async t => {
    const { worker, wait } = await fixture(t)
    const input = '0123456789ABCDEF'
    const { id } = await worker('launch', { command: 'printf ' + input, headLimit, tailLimit })
    const job = await wait(id, j => j.status === 'succeeded')
    const omitted = input.length - headLimit - tailLimit
    assert.equal(job.headBytes, headLimit)
    assert.equal(job.tailBytes, tailLimit)
    assert.equal(job.omittedBytes, omitted)
    assert.equal(job.truncated, true)
    for (const tail of [false, true]) {
      const page = await worker('log', { id, tail })
      assert.equal(page.offset, input.length)
      assert.equal(page.skippedBytes, omitted)
      assert.match(text(page), new RegExp(omitted + ' bytes omitted'))
      const payload = text(page).replace(/\n\n--- \[unidock log truncated: .*?\] ---\n\n/, '')
      assert.equal(payload, input.slice(0, headLimit) + input.slice(input.length - tailLimit))
      assert.equal(text(await worker('log', { id, tail, offset: page.offset })), '')
    }
  })
}

test('#727: a large omitted suffix does not hide the only retained bytes in follow mode', posix, async t => {
  const { worker, wait } = await fixture(t)
  const { id } = await worker('launch', {
    command: `python3 -c "import sys; sys.stdout.write('START' + 'x' * 100000)"`,
    headLimit: 5, tailLimit: 0,
  })
  await wait(id, j => j.status === 'succeeded')
  const page = await worker('log', { id, tail: true })
  assert.match(text(page), /^START.*100000 bytes omitted at end of log/s)
  assert.equal(page.offset, 100005)
  assert.equal(page.skippedBytes, 100000)
})

test('#727: omitting both limits still retains the default 2 MiB head and 6 MiB tail', posix, async t => {
  const { worker, wait } = await fixture(t)
  const mib = 1024 * 1024
  const { id } = await worker('launch', {
    command: `python3 -c "import sys; sys.stdout.write('x' * ${9 * mib} + 'END')"`,
  })
  const job = await wait(id, j => j.status === 'succeeded')
  assert.equal(job.headBytes, 2 * mib)
  assert.equal(job.tailBytes, 6 * mib)
  assert.equal(job.omittedBytes, mib + 3)
  const page = await worker('log', { id, tail: true })
  assert.equal(page.offset, 9 * mib + 3)
  assert.match(text(page), /x+END$/)
})
