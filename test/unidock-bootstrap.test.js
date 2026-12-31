import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  compareSemver,
  createUnidockBootstrapper,
  execBootstrapFile,
  findInstalledUnidock,
} from '../lib/unidock-bootstrap.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unidock-bootstrap-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch {
      // Best-effort cleanup on Windows.
    }
  })
  return dir
}

test('compareSemver orders major, minor, patch and rejects invalid versions', () => {
  assert.equal(compareSemver('0.2.0', '0.2.0'), 0)
  assert.equal(compareSemver('0.2.1', '0.2.0'), 1)
  assert.equal(compareSemver('0.1.9', '0.2.0'), -1)
  assert.equal(compareSemver('1.0.0', '0.9.9'), 1)
  assert.equal(compareSemver('invalid', '0.2.0'), -1)
  assert.equal(compareSemver('0.2.0-beta.1', '0.2.0'), -1)
  assert.equal(compareSemver('0.2.0bogus', '0.2.0'), -1)
})

test('findInstalledUnidock skips outdated versions and picks an up-to-date binary', async (t) => {
  const dir = makeTempDir(t)
  const oldDir = path.join(dir, 'old')
  const newDir = path.join(dir, 'new CLI')
  mkdirSync(oldDir, { recursive: true })
  mkdirSync(newDir, { recursive: true })

  let oldBin, newBin
  if (process.platform === 'win32') {
    const oldJs = path.join(oldDir, 'unidock.cjs')
    const newJs = path.join(newDir, 'unidock.cjs')
    oldBin = path.join(oldDir, 'unidock.cmd')
    newBin = path.join(newDir, 'unidock.cmd')
    writeFileSync(oldJs, 'console.log("0.1.0")\n')
    writeFileSync(newJs, 'console.log("0.2.0")\n')
    writeFileSync(oldBin, `@echo off\r\n"${process.execPath}" "${oldJs}" %*\r\n`)
    writeFileSync(newBin, `@echo off\r\n"${process.execPath}" "${newJs}" %*\r\n`)
  } else {
    oldBin = path.join(oldDir, 'unidock')
    newBin = path.join(newDir, 'unidock')
    writeFileSync(oldBin, '#!/usr/bin/env node\nconsole.log("0.1.0")\n', { mode: 0o755 })
    writeFileSync(newBin, '#!/usr/bin/env node\nconsole.log("0.2.0")\n', { mode: 0o755 })
    chmodSync(oldBin, 0o755)
    chmodSync(newBin, 0o755)
  }

  const found = await findInstalledUnidock({
    unidockHome: path.join(dir, '.unidock'),
    homeDir: dir,
    env: { PATH: `${oldDir}${path.delimiter}${newDir}` },
    minVersion: '0.2.0',
  })
  assert.equal(found.found, true)
  assert.equal(found.upToDate, true)
  assert.equal(found.binary, newBin)
  assert.equal(found.version, '0.2.0')
})

function fixture(t) {
  const homeDir = path.join(makeTempDir(t), 'Test User')
  mkdirSync(homeDir)
  const unidockHome = path.join(homeDir, '.unidock')
  const runtime = path.join(unidockHome, 'runtime')
  const binName = process.platform === 'win32' ? 'unidock.cmd' : 'unidock'
  const installedBin = path.join(runtime, 'node_modules', '.bin', binName)
  const env = { PATH: '', HOME: homeDir, USERPROFILE: homeDir, UNIDOCK_HOME: unidockHome }
  const create = options => {
    const manager = createUnidockBootstrapper({
      unidockHome, homeDir, env, isInstalled: () => true, delayMs: 0, ...options,
    })
    t.after(() => manager.dispose())
    return manager
  }
  return { create, env, homeDir, unidockHome, runtime, installedBin }
}

test('env, plugin config and development copies prevent installation even on forced dispatch', async t => {
  const { create, env, unidockHome } = fixture(t)
  for (const restriction of [
    { env: { ...env, DSH_REMOTE_AUTO_UNIDOCK: '0' } },
    { enabled: () => false },
    { isInstalled: () => false },
  ]) {
    const calls = []
    const manager = create({
      ...restriction,
      execFileImpl(file, args, opts, cb) { calls.push(args); cb(new Error('not installed')) },
    })
    manager.start()
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(manager.getStatus().status, 'idle')
    assert.equal((await manager.ensure()).status, 'disabled')
    assert.equal((await manager.ensure({ force: true })).autoInstall, false)
    assert.ok(calls.every(args => args[0] === '--version'))
    assert.equal(existsSync(unidockHome), false)
  }
})

test('disabled mode reuses an existing CLI without setup, links, or npm', async t => {
  const { create, homeDir, env, unidockHome } = fixture(t)
  const binary = path.join(homeDir, 'existing')
  writeFileSync(binary, '', { mode: 0o700 })
  env.DSH_REMOTE_AUTO_UNIDOCK = '0'
  env.UNIDOCK_BIN = binary
  const calls = []
  const manager = create({ execFileImpl(file, args, opts, cb) { calls.push([file, args]); cb(null, '0.4.1') } })
  const result = await manager.ensure({ force: true })
  assert.equal(result.status, 'ready')
  assert.equal(result.binary, binary)
  assert.equal(result.autoInstall, false)
  assert.deepEqual(calls, [[binary, ['--version']]])
  assert.equal(existsSync(unidockHome), false)
})

test('concurrent requests share one attempt, respect the lock and back off offline', async t => {
  const { create, runtime } = fixture(t)
  let started, fail
  const installing = new Promise(resolve => { started = resolve })
  const attempts = []
  const opts = {
    execFileImpl(file, args, options, cb) {
      if (args[0] !== 'install') return cb(new Error('missing'))
      attempts.push({ args, options })
      fail = () => cb(Object.assign(new Error('private registry URL'), { code: 'ENOTFOUND' }))
      started()
    },
  }
  const manager = create(opts)
  const a = manager.ensure()
  const b = manager.ensure({ force: true })
  await installing
  assert.equal(manager.getStatus().status, 'installing')
  assert.equal((await create(opts).ensure()).status, 'skipped')
  assert.equal(attempts.length, 1)
  assert.ok(attempts[0].args.includes('--fetch-retries=0'))
  assert.ok(attempts[0].args.includes('--ignore-scripts'))
  assert.ok(attempts[0].options.timeout <= 20000)
  fail()
  const result = await a
  assert.deepEqual(await b, result)
  assert.equal(result.status, 'error')
  assert.doesNotMatch(result.error, /private registry URL/)
  assert.equal(existsSync(path.join(runtime, '.install.lock')), false)
  assert.deepEqual(await manager.ensure(), result)
  assert.equal(attempts.length, 1)
})

test('an outdated private CLI refreshes the registry tag once and verifies the installed binary', async t => {
  const { create, installedBin } = fixture(t)
  mkdirSync(path.dirname(installedBin), { recursive: true })
  writeFileSync(installedBin, '', { mode: 0o700 })
  const installs = []
  let version = '0.4.0'
  const manager = create({
    execFileImpl(file, args, opts, cb) {
      if (file === installedBin) return cb(null, version)
      if (args[0] !== 'install') return cb(new Error('unexpected command'))
      installs.push(args)
      if (args.includes('--prefer-online')) version = '0.4.1'
      cb(null, '')
    },
  })
  const result = await manager.ensure()
  assert.equal(result.status, 'ready')
  assert.equal(result.version, '0.4.1')
  assert.equal(result.installedByUs, true)
  assert.equal(result.binary, installedBin)
  assert.equal((await manager.ensure()).version, '0.4.1')
  assert.equal(installs.length, 1)
  assert.ok(installs[0].includes('unidock@latest'))
  assert.ok(installs[0].includes('--ignore-scripts'))
})

test('a second process finishing during discovery is noticed before npm starts', async t => {
  const { create, installedBin } = fixture(t)
  mkdirSync(path.dirname(installedBin), { recursive: true })
  writeFileSync(installedBin, '', { mode: 0o700 })
  let probes = 0
  const manager = create({
    execFileImpl(file, args, opts, cb) {
      if (file !== installedBin) return cb(new Error('unexpected command'))
      cb(null, ++probes === 1 ? '0.2.2' : '0.4.1')
    },
  })
  const status = await manager.ensure()
  assert.equal(probes, 2)
  assert.equal(status.status, 'ready')
  assert.equal(status.installedByUs, false)
})

test('dispose cancels an active bootstrap and never unlinks a replacement lock', async t => {
  const { create, runtime } = fixture(t)
  const lock = path.join(runtime, '.install.lock')
  let started
  const installed = new Promise(resolve => { started = resolve })
  const manager = create({
    execFileImpl(file, args, { signal }, cb) {
      if (args[0] !== 'install') return cb(new Error('unavailable'))
      signal.addEventListener('abort', () => cb(new Error('cancelled')), { once: true })
      started()
    },
  })
  const pending = manager.ensure()
  await installed
  writeFileSync(lock, 'replacement')
  manager.dispose()
  assert.equal((await pending).status, 'disabled')
  assert.equal((await manager.ensure({ force: true })).status, 'disabled')
  assert.equal(readFileSync(lock, 'utf8'), 'replacement')
})

test('rechecks permission after discovery and handles an unwritable runtime without rejection', async t => {
  const { create, homeDir, unidockHome, env } = fixture(t)
  env.UNIDOCK_BIN = path.join(homeDir, 'old-cli')
  writeFileSync(env.UNIDOCK_BIN, '', { mode: 0o700 })
  const manager = create({
    execFileImpl(file, args, opts, cb) {
      env.DSH_REMOTE_AUTO_UNIDOCK = '0'
      cb(null, '0.1.0')
    },
  })
  assert.equal((await manager.ensure()).status, 'disabled')
  assert.equal(existsSync(unidockHome), false)
  writeFileSync(unidockHome, 'untouched')
  delete env.DSH_REMOTE_AUTO_UNIDOCK
  const broken = create({ execFileImpl(file, args, opts, cb) { cb(new Error('missing')) } })
  assert.equal((await broken.ensure()).status, 'error')
  assert.equal(readFileSync(unidockHome, 'utf8'), 'untouched')
})

test('a successful npm exit cannot disguise a missing, outdated or malformed private CLI', async t => {
  for (const version of [null, '0.1.9', '0.2.0', '0.2.1', '0.2.2', '0.3.0', '0.3.1', '0.4.0-rc.1', '0.4.0', '0.4.1-rc.1', '0.2.2bad']) {
    const { create, installedBin, unidockHome } = fixture(t)
    let installs = 0
    const manager = create({
      execFileImpl(file, args, opts, cb) {
        if (args[0] === 'install') {
          installs++
          if (version) {
            mkdirSync(path.dirname(installedBin), { recursive: true })
            writeFileSync(installedBin, '', { mode: 0o700 })
          }
          return cb(null, '')
        }
        if (file !== installedBin) return cb(new Error('unavailable'))
        cb(null, version)
      },
    })
    const status = await manager.ensure()
    assert.equal(installs, 1)
    assert.equal(status.status, 'error')
    assert.equal(status.installedByUs, false)
    assert.equal(status.binary, null)
    assert.equal(existsSync(path.join(unidockHome, 'bin')), false)
  }
})

test('private offline install handles spaces and leaves project, sibling configs and user links untouched', async t => {
  const { create, homeDir: dir, unidockHome, env } = fixture(t)
  env.CODEX_HOME = path.join(dir, '.codex')
  env.CURSOR_HOME = path.join(dir, '.cursor')
  env.OPENCODE_CONFIG_DIR = path.join(dir, '.config', 'opencode')
  const configs = [
    [path.join(dir, '.mcp.json'), '{}\n'],
    [path.join(env.CODEX_HOME, 'config.toml'), '[mcp_servers.other]\ncommand = "custom"\n'],
    [path.join(env.CURSOR_HOME, 'mcp.json'), '{"mcpServers":{}}\n'],
    [path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json'), '{"mcp":{}}\n'],
  ]
  for (const [file, value] of configs) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, value)
  }
  const packed = JSON.parse(execFileSync(process.execPath, ['scripts/package-cli.mjs', '--verify', '--out', path.join(dir, 'CLI package')], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }))

  const localBinDir = path.join(dir, '.local', 'bin')
  mkdirSync(localBinDir, { recursive: true })
  // Isolate from any globally installed unidock on PATH by creating a clean bin dir with only node + npm
  const nodeDir = path.dirname(process.execPath)
  const cleanBinDir = path.join(dir, 'clean-bin')
  mkdirSync(cleanBinDir, { recursive: true })
  const npmTarget = path.join(nodeDir, process.platform === 'win32' ? 'npm.cmd' : 'npm')
  if (process.platform === 'win32') {
    writeFileSync(path.join(cleanBinDir, 'node.cmd'), `@echo off\r\n"${process.execPath}" %*\r\n`)
    if (existsSync(npmTarget)) {
      writeFileSync(path.join(cleanBinDir, 'npm.cmd'), `@echo off\r\ncall "${npmTarget}" %*\r\n`)
    }
  } else {
    symlinkSync(process.execPath, path.join(cleanBinDir, path.basename(process.execPath)))
    if (existsSync(npmTarget)) symlinkSync(npmTarget, path.join(cleanBinDir, path.basename(npmTarget)))
  }

  const userBin = path.join(localBinDir, 'unidock')
  const userTarget = path.join(dir, 'unidock-manual')
  if (process.platform !== 'win32') symlinkSync(userTarget, userBin)
  env.PATH = cleanBinDir
  env.NPM_CONFIG_OFFLINE = 'true'
  const calls = []
  const isolated = create({
    packageSpec: packed.tarball,
    execFileImpl(file, args, opts, cb) {
      if (args[0] !== 'install' && !file.startsWith(unidockHome + path.sep)) return cb(new Error('outside fixture'))
      calls.push(args[0])
      assert.equal(opts.shell, false)
      return execBootstrapFile(file, args, { cwd: dir, ...opts }, cb)
    },
  })
  const res = await isolated.ensure()
  assert.equal(res.status, 'ready', res.error)
  assert.equal(res.installedByUs, true)
  assert.equal(res.version, JSON.parse(readFileSync('packages/cli/package.json')).version)
  assert.ok(existsSync(res.binary))
  assert.deepEqual(calls, ['install', '--version'])
  if (process.platform !== 'win32') {
    assert.ok(existsSync(path.join(unidockHome, 'bin', 'unidock')))
    assert.equal(readlinkSync(userBin), userTarget)
  }
  assert.deepEqual(await isolated.ensure(), res)
  assert.equal((await isolated.ensure({ force: true })).status, 'ready')
  assert.deepEqual(calls, ['install', '--version', '--version'])
  for (const [file, value] of configs) assert.equal(readFileSync(file, 'utf8'), value)
})
