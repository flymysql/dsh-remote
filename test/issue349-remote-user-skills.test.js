// Issue #349: user-level skills under the SSH login user's HOME must be
// discoverable, without scanning `/` or letting a relative path escape HOME.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { createRemoteSkillProvider, registerRemoteSkills } from '../lib/remote-skills.js'

const HOME_SKILL = `---\nname: home-skill\ndescription: Skill from the remote HOME\n---\n# Home body\n`
const MIRROR = { remotePath: '/srv/app', machine: { id: 'A', host: '10.0.0.1', username: 'deploy' }, mirrorDir: 'C:\\mirror-a' }
const dir = (name) => ({ filename: name, attrs: { isDirectory: () => true, isSymbolicLink: () => false } })
const missing = () => Object.assign(new Error('no such file'), { code: 'ENOENT' })

function fakePool(files, listings, { homeStdout = '/home/deploy\n', homeCode = 0, homeDirs = [] } = {}) {
  const calls = { exec: 0, readdir: [] }
  const surface = {
    async readdir(target) {
      calls.readdir.push(target)
      if (!Object.hasOwn(listings, target)) throw missing()
      return listings[target]
    },
    async stat(target) {
      if (homeDirs.includes(target)) return { size: 0, isDirectory: () => true }
      if (!Object.hasOwn(files, target)) throw missing()
      return { size: Buffer.byteLength(files[target]) }
    },
    async readFile(target) {
      if (!Object.hasOwn(files, target)) throw missing()
      return Buffer.from(files[target])
    },
  }
  return {
    calls,
    config: { username: 'deploy' },
    async exec(_script, opts = {}) {
      calls.exec++
      for (const chunk of [homeStdout.slice(0, 3), homeStdout.slice(3)]) opts.onData?.('stdout', Buffer.from(chunk))
      return { code: homeCode, stdout: '', stderr: '' }
    },
    async sftp() { return surface },
  }
}

function harness(pool, remoteUserSkillDirs) {
  const ctx = new Context()
  const registry = new SkillRegistry(ctx)
  const handle = registerRemoteSkills(ctx, {
    resolveBinding: () => MIRROR,
    poolForMachine: () => pool,
    logger: { warn() {} },
    remoteUserSkillDirs,
  })
  return { ctx, registry, handle }
}

test('discovers HOME-level skills from streamed $HOME output', async (t) => {
  const pool = fakePool({ '/home/deploy/.dsh/skills/home-skill/SKILL.md': HOME_SKILL }, {
    '/home/deploy/.dsh/skills': [dir('home-skill')],
  })
  const { ctx, registry, handle } = harness(pool, ['.dsh/skills', '.agents/skills'])
  t.after(async () => { await ctx.fiber.dispose(); handle.dispose() })
  const snapshot = await registry.snapshot({ cwd: 'remote-A' })
  assert.equal(snapshot.complete, true)
  const skill = snapshot.skills.find((s) => s.name === 'home-skill')
  assert.ok(skill, 'the HOME skill must be discovered')
  assert.equal(skill.source, 'user-dsh')
  assert.equal((await handle.provider.list({ cwd: 'remote-A' }))[0].rank, 380)
  const loaded = await registry.get('home-skill', { cwd: 'remote-A' })
  assert.equal(loaded.content, '# Home body')
})

test('falls back to the login user directory when $HOME cannot be read', async (t) => {
  const pool = fakePool({ '/home/deploy/.dsh/skills/home-skill/SKILL.md': HOME_SKILL }, {
    '/home/deploy/.dsh/skills': [dir('home-skill')],
  }, { homeStdout: '', homeCode: 1, homeDirs: ['/home/deploy'] })
  const { ctx, registry, handle } = harness(pool, ['.dsh/skills'])
  t.after(async () => { await ctx.fiber.dispose(); handle.dispose() })
  const snapshot = await registry.snapshot({ cwd: 'remote-A' })
  assert.equal(snapshot.complete, true)
  assert.ok(snapshot.skills.some((s) => s.name === 'home-skill'))
})

test('an invalid HOME never turns into a scan of / or an unrelated directory', async (t) => {
  const pool = fakePool({}, {}, { homeStdout: '/\n', homeCode: 0 })
  const { ctx, registry, handle } = harness(pool, ['.dsh/skills', '.agents/skills'])
  t.after(async () => { await ctx.fiber.dispose(); handle.dispose() })
  const snapshot = await registry.snapshot({ cwd: 'remote-A' })
  assert.equal(snapshot.complete, true)
  assert.deepEqual(snapshot.skills, [])
  assert.ok(!pool.calls.readdir.some((p) => p === '/.dsh/skills' || p === '/.agents/skills' || p === '/'))
})

test('remoteUserSkillDirs: [] disables HOME discovery entirely', async (t) => {
  const pool = fakePool()
  const { ctx, registry, handle } = harness(pool, [])
  t.after(async () => { await ctx.fiber.dispose(); handle.dispose() })
  await registry.snapshot({ cwd: 'remote-A' })
  assert.equal(pool.calls.exec, 0, 'no HOME probe may run when the feature is disabled')
})

test('an absolute custom root is opt-in; a relative .. escape is skipped', async (t) => {
  const pool = fakePool({ '/srv/skills/home-skill/SKILL.md': HOME_SKILL }, {
    '/srv/skills': [dir('home-skill')],
  })
  const { ctx, registry, handle } = harness(pool, ['/srv/skills', '../outside'])
  t.after(async () => { await ctx.fiber.dispose(); handle.dispose() })
  const snapshot = await registry.snapshot({ cwd: 'remote-A' })
  const skill = snapshot.skills.find((s) => s.name === 'home-skill')
  assert.ok(skill, 'the explicit absolute root must be honored')
  assert.equal(skill.source, 'user-custom')
  const listed = await handle.provider.list({ cwd: 'remote-A' })
  assert.equal(listed[0].rank, 580, 'custom roots rank after project and default HOME roots')
  assert.ok(!pool.calls.readdir.some((p) => p.includes('outside')), 'a relative escape must never be scanned')
})
