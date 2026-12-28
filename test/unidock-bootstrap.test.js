import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  compareSemver,
  createUnidockBootstrapper,
  findInstalledUnidock,
} from '../lib/unidock-bootstrap.js'

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unidock-bootstrap-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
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
})

test('findInstalledUnidock skips outdated versions and picks an up-to-date binary', async (t) => {
  const dir = makeTempDir(t)
  const oldDir = path.join(dir, 'old')
  const newDir = path.join(dir, 'new')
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

test('bootstrapper installs into private prefix, symlinks cleanly, auto-configures Codex, and backs off on offline errors', async (t) => {
  const dir = makeTempDir(t)
  const unidockHome = path.join(dir, '.unidock')
  const codexHome = path.join(dir, '.codex')
  mkdirSync(codexHome, { recursive: true })

  // 1. Offline failure must degrade quietly and back off until forced
  let npmAttempts = 0
  const failing = createUnidockBootstrapper({
    unidockHome,
    homeDir: dir,
    env: { PATH: '', CODEX_HOME: codexHome },
    execFileImpl: (file, args, _opts, cb) => {
      if (String(file).includes('npm')) npmAttempts++
      cb(new Error('ENOTFOUND registry.npmjs.org'))
    },
  })
  const err1 = await failing.ensure()
  assert.equal(err1.status, 'error')
  assert.equal(npmAttempts, 1)
  const err2 = await failing.ensure()
  assert.equal(err2.status, 'error')
  assert.equal(npmAttempts, 1, 'should honor retry backoff without hammering npm')
  failing.dispose()

  // 2. Real offline tarball install via `scripts/package-cli.mjs` -> installs private runtime & auto-wires CODEX_HOME!
  const packed = JSON.parse(execFileSync(process.execPath, ['scripts/package-cli.mjs', '--verify'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }))
  t.after(() => rmSync(packed.outDir, { recursive: true, force: true }))

  const localBinDir = path.join(dir, '.local', 'bin')
  mkdirSync(localBinDir, { recursive: true })
  // Isolate from any globally installed unidock on PATH by creating a clean bin dir with only node + npm
  const nodeDir = path.dirname(process.execPath)
  const cleanBinDir = path.join(dir, 'clean-bin')
  mkdirSync(cleanBinDir, { recursive: true })
  const npmTarget = path.join(nodeDir, process.platform === 'win32' ? 'npm.cmd' : 'npm')
  const { symlinkSync } = await import('node:fs')
  if (process.platform === 'win32') {
    writeFileSync(path.join(cleanBinDir, 'node.cmd'), `@echo off\r\n"${process.execPath}" %*\r\n`)
    if (existsSync(npmTarget)) {
      writeFileSync(path.join(cleanBinDir, 'npm.cmd'), `@echo off\r\ncall "${npmTarget}" %*\r\n`)
    }
  } else {
    symlinkSync(process.execPath, path.join(cleanBinDir, path.basename(process.execPath)))
    if (existsSync(npmTarget)) symlinkSync(npmTarget, path.join(cleanBinDir, path.basename(npmTarget)))
  }

  const isolated = createUnidockBootstrapper({
    unidockHome,
    homeDir: dir,
    packageSpec: packed.tarball,
    env: {
      HOME: dir,
      USERPROFILE: dir,
      PATH: cleanBinDir,
      CODEX_HOME: codexHome,
      UNIDOCK_HOME: unidockHome,
    },
  })
  t.after(() => isolated.dispose())

  const res = await isolated.ensure()
  assert.equal(res.status, 'ready', res.error)
  assert.equal(res.installedByUs, true)
  assert.equal(res.version, '0.2.0')
  assert.equal(res.setupApplied, true)
  if (process.platform !== 'win32') {
    assert.ok(existsSync(path.join(unidockHome, 'bin', 'unidock')))
    assert.ok(existsSync(path.join(localBinDir, 'unidock')))
  } else {
    assert.ok(existsSync(res.binary))
  }

  const codexCfg = readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
  assert.match(codexCfg, /\[mcp_servers\.unidock\]/)
  assert.match(codexCfg, /command = "unidock"/)
})
