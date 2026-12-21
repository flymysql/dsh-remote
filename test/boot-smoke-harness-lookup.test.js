// scripts/boot-smoke.sh is the only thing that proves the plugin TREE still
// loads — the failure mode behind v0.6.1, where a bad registration made DSH
// Desktop refuse to start. It used to point at one absolute path inside the
// maintainer's download folder, and CI wrapped it in '|| echo skipped', so it
// verified nothing anywhere.
//
// These tests never touch a real install: DSH_HARNESS_SEARCH_DIRS names the
// WHOLE search range (set, even to empty), so changing HOME is not needed and
// the system /Applications cannot leak into a case.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const helper = path.join(repoRoot, 'scripts', 'lib', 'desktop-harness.sh')
const bootSmoke = path.join(repoRoot, 'scripts', 'boot-smoke.sh')

const posixOnly = {
  skip: process.platform === 'win32' ? 'boot-smoke.sh targets macOS/Linux desktop builds' : false,
}

/** An env that starts from process.env but drops the two lookup overrides. */
function cleanEnv(extra = {}) {
  const env = { ...process.env, REQUIRE_SMOKE: '0', SMOKE_FROM_REPO: '0', PROFILE: 'web', ...extra }
  if (!('DSH_APP_RESOURCES' in extra)) delete env.DSH_APP_RESOURCES
  if (!('DSH_HARNESS_SEARCH_DIRS' in extra)) delete env.DSH_HARNESS_SEARCH_DIRS
  return env
}

/** Run the sourced helper and return what it printed plus its exit status. */
function lookup(env) {
  const script = '. "' + helper + '"; find_desktop_harness'
  try {
    return { found: execFileSync('bash', ['-c', script], { encoding: 'utf8', env }).trim(), code: 0 }
  } catch (error) {
    return { found: String(error.stdout || '').trim(), code: error.status }
  }
}

/** A throwaway tree shaped like a real desktop install's Resources dir. */
function makeHarness(outcome = 'ok') {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-harness-'))
  const resources = path.join(root, 'DSH Desktop.app', 'Contents', 'Resources')
  const binDir = path.join(resources, 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(resources, 'dsh-desktop.patch.yml'), '')
  const ready = "console.log('dsh web: http://127.0.0.1:1'); setInterval(() => {}, 1000);"
  const entry = "require('node:url').pathToFileURL(process.env.DSH_HOME + '/profiles/web/node_modules/dsh-remote/lib/boot.js')"
  writeFileSync(path.join(binDir, 'bin.js'), outcome === 'ok'
    ? 'import(' + entry + ').then(() => { ' + ready + ' })'
    : outcome === 'web-only' ? ready : "console.error('DSH entry failed: boom'); process.exit(1);")
  const nodeBinDir = path.join(resources, 'app', 'node_modules', 'node', 'bin')
  mkdirSync(nodeBinDir, { recursive: true })
  const shim = path.join(nodeBinDir, 'node')
  writeFileSync(shim, '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n')
  chmodSync(shim, 0o755)
  return { root, resources, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-smoke-home-'))
  const plugin = path.join(home, 'profiles', 'web', 'node_modules', 'dsh-remote')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({ name: 'dsh-remote', version: '0.0.0' }))
  return home
}

function runBootSmoke(env) {
  return spawnSync('bash', [bootSmoke], { encoding: 'utf8', env, timeout: 30000 })
}

test('the harness lookup finds an install and prints its Resources path', posixOnly, () => {
  const h = makeHarness()
  try {
    const viaExplicit = lookup(cleanEnv({ DSH_APP_RESOURCES: h.resources }))
    assert.equal(viaExplicit.code, 0)
    assert.equal(viaExplicit.found, h.resources)

    // The same install found through the configurable search range.
    const viaSearch = lookup(cleanEnv({ DSH_HARNESS_SEARCH_DIRS: h.resources }))
    assert.equal(viaSearch.code, 0)
    assert.equal(viaSearch.found, h.resources)
  } finally {
    h.dispose()
  }
})

test('DSH_HARNESS_SEARCH_DIRS replaces the defaults, so a real /Applications cannot leak in', posixOnly, () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'dsh-empty-'))
  try {
    const result = lookup(cleanEnv({ DSH_HARNESS_SEARCH_DIRS: empty }))
    assert.notEqual(result.code, 0, 'an empty range must not fall through to /Applications or ~/Downloads')
    assert.equal(result.found, '')
    // Set-but-empty is also a full replacement, not a fallback.
    assert.notEqual(lookup(cleanEnv({ DSH_HARNESS_SEARCH_DIRS: '' })).code, 0)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('boot-smoke skips (exit 0) when nothing is installed, and REQUIRE_SMOKE=1 makes it fail', posixOnly, () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'dsh-noharness-'))
  const home = makeHome()
  try {
    const env = cleanEnv({ DSH_HARNESS_SEARCH_DIRS: empty, DSH_HOME: home })
    const skipped = runBootSmoke(env)
    assert.equal(skipped.status, 0, 'a skip must be a clean exit 0: ' + skipped.stderr)
    assert.match(skipped.stderr, /跳过/)

    const forced = runBootSmoke({ ...env, REQUIRE_SMOKE: '1' })
    assert.notEqual(forced.status, 0, 'REQUIRE_SMOKE=1 must turn "not installed" into a failure')
  } finally {
    rmSync(empty, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('boot-smoke fails (exit 1) when the harness is found but the plugin tree does not load', posixOnly, () => {
  const h = makeHarness('fail')
  const home = makeHome()
  try {
    const env = cleanEnv({ DSH_APP_RESOURCES: h.resources, DSH_HOME: home, PROFILE: 'web' })
    const failed = runBootSmoke(env)
    assert.notEqual(failed.status, 0, 'a found install whose tree fails to load must fail the smoke')
    assert.match(failed.stdout + failed.stderr, /启动冒烟失败/)
  } finally {
    h.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('SMOKE_FROM_REPO overlays the current build and names what is under test', posixOnly, () => {
  const h = makeHarness('ok')
  const home = makeHome()
  try {
    const installed = path.join(home, 'profiles', 'web', 'node_modules', 'dsh-remote')
    mkdirSync(path.join(installed, 'lib'), { recursive: true })
    symlinkSync(path.join(repoRoot, 'node_modules'), path.join(installed, 'node_modules'), 'dir')
    writeFileSync(path.join(installed, 'lib', 'main.js'), '// stale installed build\n')

    const env = cleanEnv({ DSH_APP_RESOURCES: h.resources, DSH_HOME: home, PROFILE: 'web', SMOKE_FROM_REPO: '1' })
    const result = runBootSmoke(env)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /被测构建：当前仓库构建/)
    const repoVersion = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version
    assert.ok(result.stdout.includes('dsh-remote@' + repoVersion), 'the overlay must name the repo build: ' + result.stdout)
    // The temporary overlay must leave the installed copy unchanged.
    assert.equal(readFileSync(path.join(installed, 'lib', 'main.js'), 'utf8'), '// stale installed build\n')
    assert.equal(JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8')).version, '0.0.0')
  } finally {
    h.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('CI no longer swallows the boot-smoke status', () => {
  const ci = readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
  // No .gitattributes, so a Windows checkout may deliver CRLF — stay newline-agnostic.
  assert.ok(ci.includes('run: bash scripts/boot-smoke.sh'))
  assert.equal(/boot-smoke\.sh \|\|/.test(ci), false,
    'a trailing "|| echo skipped" turns every real boot failure into a green job')
})

test('a healthy web server without the repo entry fails the repo smoke', posixOnly, t => {
  const h = makeHarness('web-only')
  const home = makeHome()
  t.after(() => { h.dispose(); rmSync(home, { recursive: true, force: true }) })
  const result = runBootSmoke(cleanEnv({ DSH_APP_RESOURCES: h.resources, DSH_HOME: home, SMOKE_FROM_REPO: '1' }))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /未加载当前仓库的插件入口/)
})

test('repo smoke leaves a linked plugin directory alone', posixOnly, t => {
  const h = makeHarness()
  const home = makeHome()
  t.after(() => { h.dispose(); rmSync(home, { recursive: true, force: true }) })
  const plugin = path.join(home, 'profiles', 'web', 'node_modules', 'dsh-remote')
  rmSync(plugin, { recursive: true })
  const target = path.join(home, 'linked-install')
  mkdirSync(target)
  writeFileSync(path.join(target, 'package.json'), '{}')
  symlinkSync(target, plugin, 'dir')
  const result = runBootSmoke(cleanEnv({ DSH_APP_RESOURCES: h.resources, DSH_HOME: home, SMOKE_FROM_REPO: '1' }))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /符号链接/)
  assert.equal(readFileSync(path.join(target, 'package.json'), 'utf8'), '{}')
})
