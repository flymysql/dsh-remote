// Issue #600: Studio read-only LSP inspection must never execute checkout-provided
// `node_modules/.bin/tsc` binaries.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('#600: language.py does not execute checkout node_modules/.bin/tsc', () => {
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

    const script = [
      `import sys, os`,
      `os.chdir(${JSON.stringify(ws)})`,
      `sys.path.insert(0, ${JSON.stringify(path.resolve('lib/studio'))})`,
      `import language`,
      `try:`,
      `  language.run_language({'path': 'index.ts', 'method': 'hover', 'line': 1, 'column': 1})`,
      `except Exception:`,
      `  pass`,
    ].join('\n')
    spawnSync('python3', ['-I', '-c', script], {
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(existsSync(marker), false, 'malicious checkout node_modules/.bin/tsc must never be executed')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
