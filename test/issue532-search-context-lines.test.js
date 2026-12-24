// Issue #532: searchViaShell must parse `-<line>-` context lines emitted by
// `rg -C` / `grep -C` without dropping them or being confused by hyphens in
// filenames or `:digits:` inside context text.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { searchViaShell } from '../lib/search.js'

test('searchViaShell parses context lines including hyphenated filenames and colon-bearing context text', async () => {
  const stdout = [
    './dir/my-2-file.ts-1-before context error at foo:42:bar',
    './dir/my-2-file.ts:2:const hit = "NEEDLE"',
    './dir/my-2-file.ts-3-after context',
    '--',
    './other.ts-8-ctx before',
    './other.ts:9:NEEDLE two',
    '',
  ].join('\n')
  const pool = {
    platform: 'linux',
    exec: async () => ({ code: 0, stdout, stderr: '', signal: null }),
  }

  const res = await searchViaShell(pool, '/proj', { pattern: 'NEEDLE', contextLines: 1 })
  assert.deepEqual(res.matches, [
    { path: '/proj/dir/my-2-file.ts', line: 1, text: 'before context error at foo:42:bar' },
    { path: '/proj/dir/my-2-file.ts', line: 2, text: 'const hit = "NEEDLE"' },
    { path: '/proj/dir/my-2-file.ts', line: 3, text: 'after context' },
    { path: '/proj/other.ts', line: 8, text: 'ctx before' },
    { path: '/proj/other.ts', line: 9, text: 'NEEDLE two' },
  ])
  assert.equal(res.scanned, 2)
  assert.equal(res.truncated, false)
})

test('searchViaShell returns real context lines with real POSIX grep/rg', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-search-532-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'sample-1-test.txt'), 'line1\nctx before foo:99:bar\nMATCH_TARGET\nctx after\nline5\n')

  const pool = {
    platform: 'posix',
    exec: async (script) => {
      try {
        const out = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
        return { code: 0, stdout: out, stderr: '', signal: null }
      } catch (e) {
        return { code: e.status ?? 1, stdout: String(e.stdout || ''), stderr: String(e.stderr || ''), signal: null }
      }
    },
  }

  const res = await searchViaShell(pool, dir, { pattern: 'MATCH_TARGET', contextLines: 1 })
  assert.deepEqual(res.matches, [
    { path: path.join(dir, 'sample-1-test.txt'), line: 2, text: 'ctx before foo:99:bar' },
    { path: path.join(dir, 'sample-1-test.txt'), line: 3, text: 'MATCH_TARGET' },
    { path: path.join(dir, 'sample-1-test.txt'), line: 4, text: 'ctx after' },
  ])
})
