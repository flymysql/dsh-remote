// Issue #476: writeSshConfig() overwrote the user's ~/.ssh/config in place. A
// crash, a full disk or an I/O error halfway through that write truncates the
// file and takes every Host block with it. Every other persistence path in this
// repo already stages a temp file and renames it into place.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { writeSshConfig } from '../lib/sshconfig.js'

test('writeSshConfig replaces the file through a rename, not an in-place overwrite', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const file = path.join(dir, 'config')
    writeFileSync(file, 'Host keep\n  HostName example.com\n')
    writeSshConfig('Host next\n', file)
    assert.equal(readFileSync(file, 'utf8'), 'Host next\n')
    assert.deepEqual(readdirSync(dir), ['config'], 'no temp file may be left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed rename leaves the original config untouched and cleans the temp file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const file = path.join(dir, 'config')
    const original = 'Host keep\n  HostName example.com\n'
    writeFileSync(file, original)
    let tmpPath = ''
    assert.throws(
      () => writeSshConfig('Host lost\n', file, {
        write: (p, data) => { tmpPath = p; writeFileSync(p, data, 'utf8') },
        rename: () => { throw new Error('disk full') },
      }),
      /disk full/,
    )
    assert.notEqual(tmpPath, file, 'content must be staged outside the target')
    assert.equal(readFileSync(file, 'utf8'), original, 'the old config must survive a failed write')
    assert.deepEqual(readdirSync(dir), ['config'], 'the temp file must be cleaned up')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('POSIX permissions are locked to 0600 on the temp file before rename', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const file = path.join(dir, 'config')
    const events = []
    writeSshConfig('Host secure\n', file, {
      write: (p, data) => { events.push(['write', p]); writeFileSync(p, data, { encoding: 'utf8', mode: 0o600 }) },
      chmod: (p, mode) => { events.push(['chmod', p, mode]) },
      rename: (from, to) => { events.push(['rename', from, to]); writeFileSync(to, readFileSync(from, 'utf8')); rmSync(from, { force: true }) },
    })
    const chmodFileIdx = events.findIndex(([op, p, mode]) => op === 'chmod' && p !== dir && mode === 0o600)
    const renameIdx = events.findIndex(([op]) => op === 'rename')
    assert.ok(chmodFileIdx >= 0 && renameIdx > chmodFileIdx, 'temp file must be chmod 0600 before rename')
    writeSshConfig('Host real\n', file)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('symlinked ~/.ssh/config preserves the symlink and atomically replaces its target', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sshconfig-'))
  try {
    const target = path.join(dir, 'dotfiles-config')
    const link = path.join(dir, 'config')
    writeFileSync(target, 'Host old\n')
    try { symlinkSync(target, link) } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return
      throw err
    }
    writeSshConfig('Host updated\n', link)
    assert.equal(lstatSync(link).isSymbolicLink(), true, 'symlink itself must remain a symlink')
    assert.equal(readFileSync(target, 'utf8'), 'Host updated\n', 'target receives the atomic update')
    assert.deepEqual(readdirSync(dir).sort(), ['config', 'dotfiles-config'], 'no temp file left behind')
    rmSync(target)
    assert.throws(() => writeSshConfig('Host broken\n', link), { code: 'ENOENT' })
    assert.equal(lstatSync(link).isSymbolicLink(), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
