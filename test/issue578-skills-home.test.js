// Issue #578: remote skills — a cancelled/transient HOME probe must not poison
// the per-pool HOME cache, Windows remotes must probe a shell they actually
// run, absolute custom roots must not depend on HOME, and a symlinked
// SKILL.md must never be followed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRemoteSkillProvider } from '../lib/remote-skills.js'
import { joinRemotePath, joinRemoteRel, normalizeRemotePath } from '../lib/paths.js'

const skillText = (name) => '---\nname: ' + name + '\ndescription: Remote skill\n---\n# Body\n'
const MIRROR = {
  remotePath: '/srv/app',
  machine: { id: 'A', host: '10.0.0.1', username: 'deploy' },
  mirrorDir: 'C:/mirror-a',
}
const dir = (name) => ({ filename: name, attrs: { isDirectory: () => true, isSymbolicLink: () => false } })

function control() {
  return { invalidate() {}, signal: new AbortController().signal }
}

function fakePool(options = {}) {
  const {
    files = {}, listings = {}, home = '/home/deploy\n', homeDirs = [], linkPaths = [], directoryPaths = [],
    platform = 'posix', gitBashPath = '', defaultShell = 'cmd', persistentPowerShell = false, username = 'deploy',
  } = options
  const state = { execFails: false, execCalls: [], readdirCalls: [], statCalls: [] }
  const missing = () => Object.assign(new Error('no such file'), { code: 'ENOENT' })
  const attrsOf = (target) => linkPaths.includes(target)
    ? { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 0 }
    : directoryPaths.includes(target)
      ? { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true, size: 0 }
      : { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false, size: Buffer.byteLength(String(files[target] ?? '')) }
  const surface = {
    async readdir(target) {
      state.readdirCalls.push(target)
      if (!Object.hasOwn(listings, target)) throw missing()
      return listings[target]
    },
    async lstat(target) {
      if (Object.hasOwn(files, target) || linkPaths.includes(target) || directoryPaths.includes(target)) return attrsOf(target)
      throw missing()
    },
    async stat(target) {
      state.statCalls.push(target)
      if (homeDirs.includes(target)) return { size: 0, isDirectory: () => true, isFile: () => false }
      if (!Object.hasOwn(files, target)) throw missing()
      return { size: Buffer.byteLength(String(files[target])), isDirectory: () => false, isFile: () => true }
    },
    async readFile(target) {
      if (!Object.hasOwn(files, target)) throw missing()
      return Buffer.from(files[target])
    },
  }
  return {
    state,
    platform,
    gitBashPath,
    defaultShell,
    config: { username, persistentPowerShell },
    async detect() {},
    async sftp() { return surface },
    async exec(script, opts = {}) {
      state.execCalls.push(script)
      if (state.execFails) throw new Error('ssh exec failed: connection reset by peer')
      const value = typeof home === 'function' ? home() : home
      opts.onData?.('stdout', Buffer.from(value))
      return { code: 0, stdout: value, stderr: '' }
    },
  }
}

function providerFor(pool, remoteUserSkillDirs) {
  return createRemoteSkillProvider(control(), {
    resolveBinding: () => MIRROR,
    poolForMachine: () => pool,
    logger: { warn() {} },
    remoteUserSkillDirs,
  })
}

test('#578: a transient HOME probe failure is retried, never cached as empty', async () => {
  const root = '/home/deploy/.dsh/skills'
  const file = joinRemotePath(joinRemotePath(root, 'home-skill'), 'SKILL.md')
  const pool = fakePool({ files: { [file]: skillText('home-skill') }, listings: { [root]: [dir('home-skill')] } })
  pool.state.execFails = true
  const provider = providerFor(pool, ['.dsh/skills'])
  const first = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(first.map((candidate) => candidate.name), [],
    'the failed probe discovers nothing yet')
  pool.state.execFails = false
  const second = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(second.map((candidate) => candidate.name), ['home-skill'],
    'a later lookup retries the probe instead of replaying a poisoned empty HOME')
})

test('#578: an absolute custom skill root is scanned even when HOME is unknown', async () => {
  const root = '/srv/skills'
  const file = joinRemotePath(joinRemotePath(root, 'custom-skill'), 'SKILL.md')
  const pool = fakePool({ files: { [file]: skillText('custom-skill') }, listings: { [root]: [dir('custom-skill')] }, home: '' })
  pool.state.execFails = true
  const provider = providerFor(pool, ['/srv/skills'])
  const listed = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(listed.map((candidate) => candidate.name), ['custom-skill'],
    'an explicit absolute root must not be gated on a resolvable HOME')
  assert.equal(listed[0].source, 'user-custom')
  assert.equal(listed[0].rank, 580)
})

test('#578: a Git Bash HOME mount (/c/Users/...) is converted for SFTP', async () => {
  const home = normalizeRemotePath('C:/Users/x')
  const root = joinRemoteRel(home, '.dsh/skills')
  const file = joinRemotePath(joinRemotePath(root, 'home-skill'), 'SKILL.md')
  const pool = fakePool({
    files: { [file]: skillText('home-skill') }, listings: { [root]: [dir('home-skill')] },
    home: '/c/Users/x\n', platform: 'windows',
    gitBashPath: 'C:/Program Files/Git/bin/bash.exe', username: 'x',
  })
  const provider = providerFor(pool, ['.dsh/skills'])
  const listed = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(listed.map((candidate) => candidate.name), ['home-skill'])
  assert.equal(listed[0].locator.path, file,
    'the discovered skill locator uses the native drive form')
  assert.ok(pool.state.readdirCalls.includes(root), 'the HOME root is scanned in the native drive form')
  assert.ok(!pool.state.readdirCalls.some((p) => p.startsWith('/c/')), 'the unmappable mount spelling never reaches SFTP')
})

test('#578: a Windows remote without Git Bash probes the shell it actually runs', async () => {
  const native = 'C:/Users/deploy'
  const home = normalizeRemotePath(native)
  const root = joinRemoteRel(home, '.dsh/skills')
  const file = joinRemotePath(joinRemotePath(root, 'home-skill'), 'SKILL.md')
  const pool = fakePool({
    files: { [file]: skillText('home-skill') }, listings: { [root]: [dir('home-skill')] },
    home: '', homeDirs: [native], platform: 'windows',
    gitBashPath: '', defaultShell: 'powershell', username: 'deploy',
  })
  const provider = providerFor(pool, ['.dsh/skills'])
  const listed = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(listed.map((candidate) => candidate.name), ['home-skill'])
  assert.ok(pool.state.execCalls[0].includes('$env:USERPROFILE'),
    'a PowerShell remote must be probed with PowerShell, not the POSIX printf form')
  assert.ok(pool.state.statCalls.includes(native),
    'the login-user fallback probes a native Windows profile path')
})

test('#578: persistentPowerShell probes HOME through PowerShell', async () => {
  const pool = fakePool({
    home: '', platform: 'windows', gitBashPath: 'C:/git/bash.exe',
    persistentPowerShell: true, username: 'x',
  })
  const provider = providerFor(pool, ['.dsh/skills'])
  await provider.list({ cwd: 'remote-A' })
  assert.equal(pool.state.execCalls[0], '$env:USERPROFILE',
    'the persistent PowerShell runspace would parse a POSIX printf as a syntax error')
})

test('#578: a symlinked or non-file SKILL.md is skipped instead of followed', async () => {
  const root = '/srv/app/.dsh/skills'
  const alpha = joinRemotePath(joinRemotePath(root, 'alpha'), 'SKILL.md')
  const beta = joinRemotePath(joinRemotePath(root, 'beta'), 'SKILL.md')
  const gamma = joinRemotePath(joinRemotePath(root, 'gamma'), 'SKILL.md')
  const pool = fakePool({
    files: { [alpha]: skillText('alpha'), [beta]: skillText('beta'), [gamma]: skillText('gamma') },
    listings: { [root]: [dir('alpha'), dir('beta'), dir('gamma')] },
    linkPaths: [beta],
    directoryPaths: [gamma],
  })
  const provider = providerFor(pool, [])
  const listed = await provider.list({ cwd: 'remote-A' })
  assert.deepEqual(listed.map((candidate) => candidate.name), ['alpha'],
    'only the regular SKILL.md is a candidate; a symlink and a directory are not')
})

test('#578: a non-throwing ABORTED pool.exec result rethrows AbortError without running SFTP fallback or poisoning cache', async () => {
  const controller = new AbortController()
  let statCalled = 0
  const pool = {
    platform: 'linux',
    config: { username: 'dev' },
    async detect() { return 'linux' },
    async exec() {
      controller.abort()
      return { code: -1, signal: 'ABORTED', stdout: '', stderr: '' }
    },
    async sftp() {
      return {
        async stat() { statCalled++; return null },
        async readdir() { return [] },
      }
    },
  }
  const provider = providerFor(pool, ['.dsh/skills'])
  await assert.rejects(
    () => provider.list({ cwd: 'remote-A', signal: controller.signal }),
    (err) => err && err.name === 'AbortError',
    'aborting during pool.exec must reject with AbortError',
  )
  assert.equal(statCalled, 0, 'aborted resolveHome must not fall through to SFTP stat probes')
})
