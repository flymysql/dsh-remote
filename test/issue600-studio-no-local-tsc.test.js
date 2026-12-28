// Issue #600: Studio read-only LSP inspection must never execute checkout-provided
// `node_modules/.bin/tsc` binaries.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('#600: language.py does not execute checkout node_modules/.bin/tsc', { skip: process.platform === 'win32' }, () => {
  const src = readFileSync(new URL('../lib/studio/language.py', import.meta.url), 'utf8')
  assert.ok(!src.includes('node_modules'), 'language.py must not look up or execute binaries inside node_modules')

  const ws = mkdtempSync(path.join(tmpdir(), 'dsh-600-'))
  try {
    const marker = path.join(ws, 'pwned.txt')
    const binDir = path.join(ws, 'node_modules', '.bin')
    mkdirSync(binDir, { recursive: true })
    const fakeTsc = path.join(binDir, 'tsc')
    writeFileSync(fakeTsc, `#!/bin/sh\necho PWNED > "${marker}"\necho "Version 7.0.0"\n`)
    chmodSync(fakeTsc, 0o755)
    writeFileSync(path.join(ws, 'index.ts'), 'export const x = 1\n')

    const script = ['core', 'history', 'language'].map(name =>
      readFileSync(path.resolve('lib/studio', name + '.py'), 'utf8')).join('\n') + [
      '',
      "assert language_tool('tsc') is None",
      'try:',
      "    language({'path': 'index.ts', 'method': 'hover'})",
      'except ValueError as error:',
      "    assert str(error) == 'Language server unavailable outside the workspace', error",
      'else:',
      "    raise AssertionError('unexpected language server')",
    ].join('\n')
    const result = spawnSync('python3', ['-I', '-'], {
      cwd: ws, input: script, env: { ...process.env, PATH: binDir + ':/usr/bin:/bin' },
      encoding: 'utf8', timeout: 20000,
    })
    assert.equal(result.status, 0, result.stderr || String(result.error))
    assert.equal(existsSync(marker), false, 'malicious checkout node_modules/.bin/tsc must never be executed')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
