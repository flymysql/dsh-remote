import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { workerSource } from '../../lib/studio-worker.js'

export const posix = { skip: process.platform === 'win32' || spawnSync('python3', ['--version']).status !== 0, timeout: 45000 }
export const report = '<testsuite tests="1"><testcase name="safe" status="run"/></testsuite>'

export function project(t, real = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio ctest-')))
  const cwd = join(home, "checkout ' #")
  const tools = join(home, 'tools')
  const state = join(home, '.dsh-remote-studio')
  mkdirSync(cwd)
  mkdirSync(tools)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { PATH: (real ? '' : tools + ':') + process.env.PATH, HOME: home, FAKE_PROVIDER_TOKEN: 'do-not-forward' }
  const write = (name, data) => writeFileSync(join(cwd, name), data)
  write('CMakeLists.txt', 'cmake_minimum_required(VERSION 3.21)\nproject(fixture NONE)\nenable_testing()\n')
  const tool = (name, script) => writeFileSync(join(tools, name), '#!/bin/sh\nset -eu\n' + script, { mode: 0o755 })
  if (!real) {
    tool('cmake', 'test -z "${FAKE_PROVIDER_TOKEN:-}"\ntest -f src/CMakeLists.txt\nmkdir -p build\n')
    tool('ctest', 'exit 0')
  }
  function run(op, params = {}, scope = 'session-a', hook = '') {
    const input = workerSource({ op, scope, ...params })
    const output = execFileSync('python3', ['-I', '-'], {
      cwd, env, stdio: 'pipe', timeout: 10000, input: hook ? input.replace('def dispatch(req):', hook + '\ndef dispatch(req):') : input,
      encoding: 'utf8',
    })
    const result = JSON.parse(output)
    if (!result.ok) throw Object.assign(new Error(result.error), { replan: result.replan })
    return result
  }
  const start = (id, opts) => run('ctestStart', { jobId: id, digest: run('ctestPlan').digest, ...opts })
  async function finish(id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = run('ctestReview', { id })
      if (result.job && !['starting', 'running', 'stopping'].includes(result.job.status)) {
        const directory = join(state, readdirSync(state)[0], 'jobs', id)
        assert.equal(existsSync(join(directory, 'check')), false, 'private build and source must be gone')
        return result
      }
      await sleep(100)
    }
    throw new Error('CTest task did not finish')
  }
  return { home, cwd, state, tools, write, tool, run, start, finish }
}
