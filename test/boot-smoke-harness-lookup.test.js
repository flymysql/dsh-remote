// scripts/boot-smoke.sh is the only thing that proves the plugin TREE still
// loads — the failure mode behind v0.6.1, where a bad registration made DSH
// Desktop refuse to start. It used to point at one absolute path inside the
// maintainer's download folder, and CI wrapped it in '|| echo skipped', so it
// verified nothing anywhere. These tests pin the lookup and the skip contract.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const helper = path.join(repoRoot, 'scripts', 'lib', 'desktop-harness.sh')

// boot-smoke.sh launches a macOS / Linux desktop build, and the lookup's search
// paths (/Applications, ~/Applications) only exist on those platforms. There is
// nothing to assert on the Windows leg, so skip there instead of inventing a
// fake pass.
const posixOnly = {
  skip: process.platform === 'win32' ? 'boot-smoke.sh targets macOS/Linux desktop builds' : false,
}

/** Run the sourced helper with a given DSH_APP_RESOURCES. */
function lookup(appResources) {
  const script = '. "' + helper + '"; find_desktop_harness'
  try {
    const found = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, DSH_APP_RESOURCES: appResources },
    }).trim()
    return { found, code: 0 }
  } catch (error) {
    return { found: String(error.stdout || '').trim(), code: error.status }
  }
}

/** A throwaway tree shaped like a real desktop install's Resources dir. */
function makeInstall() {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-harness-'))
  const resources = path.join(root, 'DSH Desktop.app', 'Contents', 'Resources')
  const binDir = path.join(resources, 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, 'bin.js'), '// harness entry\n')
  return { resources, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

test('the harness lookup finds an install and prints its Resources path', posixOnly, () => {
  const install = makeInstall()
  try {
    const result = lookup(install.resources)
    assert.equal(result.code, 0)
    assert.equal(result.found, install.resources)
  } finally {
    install.dispose()
  }
})

test('a directory without the harness entry is not treated as an install', posixOnly, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-empty-'))
  try {
    const result = lookup(dir)
    assert.notEqual(result.code, 0)
    assert.equal(result.found, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('boot-smoke skips (exit 0) when nothing is installed, and REQUIRE_SMOKE=1 makes it fail', posixOnly, () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'dsh-noharness-'))
  try {
    const script = path.join(repoRoot, 'scripts', 'boot-smoke.sh')
    // An empty HOME keeps the /Applications and ~/Downloads candidates out of reach.
    const baseEnv = {
      ...process.env,
      HOME: empty,
      DSH_HOME: path.join(empty, 'harness'),
      DSH_APP_RESOURCES: path.join(empty, 'nope'),
    }
    const skipped = execFileSync('bash', [script], { encoding: 'utf8', env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    assert.equal(typeof skipped, 'string', 'a skip must be a clean exit 0, not an exception')

    let failed = null
    try {
      execFileSync('bash', [script], { encoding: 'utf8', env: { ...baseEnv, REQUIRE_SMOKE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      failed = error
    }
    assert.ok(failed, 'REQUIRE_SMOKE=1 must turn "not installed" into a failure')
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('CI no longer swallows the boot-smoke status', () => {
  const ci = readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
  // No .gitattributes, so a Windows checkout may deliver CRLF — stay newline-agnostic.
  assert.ok(ci.includes('run: bash scripts/boot-smoke.sh'))
  assert.equal(/boot-smoke\.sh \|\|/.test(ci), false,
    'a trailing "|| echo skipped" turns every real boot failure into a green job')
})
