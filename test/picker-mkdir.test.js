import test from 'node:test'
import assert from 'node:assert/strict'
import { createFsRoutes } from '../lib/routes-fs.js'

const machine = { host: 'example.test', port: 2222, username: 'dev' }

async function create(overrides = {}, result = { code: 0 }, binding = {}) {
  const calls = []
  const pool = {
    config: machine, platform: 'posix',
    exec: async cmd => { calls.push(cmd); return result },
  }
  const routes = createFsRoutes({
    config: { commandTimeoutMs: 1000 },
    readBody: async () => JSON.stringify({ op: 'pickerMkdir', machine, parent: '/srv', name: 'project', ...overrides }),
    resolveRequestBinding: async () => ({ pool, ...binding }),
    sendJson: (_, status, data) => ({ status, data, calls }),
    audit: () => calls.push('audit'), onRemoteMutation: () => calls.push('invalidate'),
  })
  return routes.find(r => r.path === '/dsh-remote/fs').handler({ method: 'POST' }, {})
}

test('picker creates exactly one quoted SSH child and returns the selected path', async () => {
  const name = "项目 '$(id); test"
  const r = await create({ parent: '/', name })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data, { ok: true, path: '/' + name })
  assert.deepEqual(r.calls, ["mkdir -- '/项目 '\\''$(id); test'", 'audit', 'invalidate'])
})

test('picker surfaces SSH failures without retry, escalation or a successful mutation', async () => {
  for (const [stderr, status] of [['Permission denied', 403], ['File exists', 409], ['Read-only file system', 500]]) {
    const r = await create({}, { code: 1, stderr })
    assert.equal(r.status, status)
    assert.deepEqual(r.data, { ok: false, error: stderr })
    assert.deepEqual(r.calls, ["mkdir -- '/srv/project'"])
  }
})

test('picker refuses invalid children, local bindings and stale listing identities before execution', async () => {
  for (const name of ['', ' ', '.', '..', '../other', 'a/b', 'a\\b', 'a\0b', 'a\nb']) {
    const r = await create({ name })
    assert.equal(r.status, 400)
    assert.deepEqual(r.calls, [])
  }
  for (const target of [null, { host: 'other' }, { username: 'root' }, { port: 22 }]) {
    const r = await create({ machine: target && { ...machine, ...target } })
    assert.equal(r.status, 409)
    assert.deepEqual(r.calls, [])
  }
  assert.equal((await create({}, undefined, { local: true })).status, 400)
  assert.equal((await create({ parent: 'relative' })).status, 400)
})

test('Windows SSH uses one non-recursive SFTP mkdir instead of POSIX quoting', async () => {
  const paths = []
  const pool = { config: machine, platform: 'windows', sftp: async () => ({ mkdir: async p => paths.push(p) }) }
  const r = await create({ parent: 'C:\\' }, undefined, { pool })
  assert.equal(r.status, 200)
  assert.deepEqual(paths, ['C:\\project'])
  assert.equal(r.data.path, paths[0])
})

test('Windows picker checks the target again after opening SFTP and reports status codes', async () => {
  let writes = 0
  for (const [code, status] of [[3, 403], [11, 409]]) {
    const pool = { config: machine, platform: 'windows', sftp: async () => ({
      async mkdir() { throw Object.assign(new Error('SFTP rejected mkdir'), { code }) },
    }) }
    const result = await create({ parent: 'D:\\base' }, undefined, { pool })
    assert.equal(result.status, status)
    assert.deepEqual(result.calls, [])
  }
  const pool = { config: machine, platform: 'windows', sftp: async () => {
    pool.config = { ...machine, host: 'changed.test' }
    return { mkdir() { writes++ } }
  } }
  assert.equal((await create({ parent: 'D:\\base' }, undefined, { pool })).status, 409)
  assert.equal(writes, 0)
})
