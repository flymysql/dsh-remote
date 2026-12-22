// Issue #474: applyUpdate() only unpacks package.json, cordis.patch.yml and
// lib/**. When a newer release upgrades dependencies or bundled node_modules
// (such as ssh2), silently applying lib/ and advancing .dsh-remote-updated
// leaves a half-updated dependency tree behind.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { applyUpdate } from '../lib/update.js'

function tarHeader(name, size) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('000644 \0', 100, 8, 'ascii')
  h.write('000000 \0', 108, 8, 'ascii')
  h.write('000000 \0', 116, 8, 'ascii')
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  h.write('00000000000\0', 136, 12, 'ascii')
  h.write('        ', 148, 8, 'ascii')
  h.write('0', 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return h
}

function makeTarball(files) {
  const chunks = []
  for (const [rel, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    chunks.push(tarHeader('package/' + rel, data.length), data)
    const pad = Math.ceil(data.length / 512) * 512 - data.length
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

const VALID_INDEX = '// valid index module ' + 'x'.repeat(120) + '\nexport const ok = true\n'

function setupInstall({ deps = { ssh2: '^1.16.0' }, bundled = ['ssh2'], installedSsh2 = '1.16.0' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-474-'))
  mkdirSync(path.join(dir, 'lib'), { recursive: true })
  mkdirSync(path.join(dir, 'node_modules', 'ssh2'), { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-remote',
    version: '2.1.0',
    dependencies: deps,
    bundleDependencies: bundled,
  }, null, 2))
  writeFileSync(path.join(dir, 'lib', 'index.js'), '// old index\n' + 'a'.repeat(120))
  if (installedSsh2) {
    writeFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), JSON.stringify({
      name: 'ssh2',
      version: installedSsh2,
    }))
  }
  return dir
}

test('applyUpdate refuses when a bundled package version changed even with the same range', async () => {
  const dir = setupInstall({ installedSsh2: '1.16.0' })
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, makeTarball({
      'package.json': JSON.stringify({
        name: 'dsh-remote',
        version: '2.1.1',
        dependencies: { ssh2: '^1.16.0' },
        bundleDependencies: ['ssh2'],
      }),
      'lib/index.js': VALID_INDEX,
      'node_modules/ssh2/package.json': JSON.stringify({ name: 'ssh2', version: '1.16.1' }),
    }))
    await assert.rejects(
      () => applyUpdate('2.1.1', { dir, tarballPath: tgz }),
      (err) => err.code === 'UPDATE_REQUIRES_REINSTALL' && /bundled ssh2: 1\.16\.0 -> 1\.16\.1/.test(err.message),
    )
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.0', 'installed package.json must stay untouched')
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false, 'version marker must not advance')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('applyUpdate refuses when declared dependencies change', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, makeTarball({
      'package.json': JSON.stringify({
        name: 'dsh-remote',
        version: '2.1.1',
        dependencies: { ssh2: '^1.16.0', yaml: '^2.9.1' },
        bundleDependencies: ['ssh2'],
      }),
      'lib/index.js': VALID_INDEX,
      'node_modules/ssh2/package.json': JSON.stringify({ name: 'ssh2', version: '1.16.0' }),
    }))
    await assert.rejects(
      () => applyUpdate('2.1.1', { dir, tarballPath: tgz }),
      (err) => err.code === 'UPDATE_REQUIRES_REINSTALL' && /dependencies\.yaml/.test(err.message),
    )
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('applyUpdate proceeds normally when dependencies and bundled versions match', async () => {
  const dir = setupInstall({ installedSsh2: '1.16.0' })
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, makeTarball({
      'package.json': JSON.stringify({
        name: 'dsh-remote',
        version: '2.1.1',
        dependencies: { ssh2: '^1.16.0' },
        bundleDependencies: ['ssh2'],
      }),
      'lib/index.js': VALID_INDEX,
      'node_modules/ssh2/package.json': JSON.stringify({ name: 'ssh2', version: '1.16.0' }),
    }))
    const res = await applyUpdate('2.1.1', { dir, tarballPath: tgz })
    assert.equal(res.ok, true)
    assert.equal(res.to, '2.1.1')
    assert.equal(readFileSync(path.join(dir, '.dsh-remote-updated'), 'utf8'), '2.1.1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('missing node_modules and unreadable bundled manifests require a reinstall', async () => {
  const dir = setupInstall()
  try {
    const tgz = path.join(dir, 'next.tgz')
    for (const manifest of ['{', '{"version":"1.16.0"}']) {
      if (manifest !== '{') rmSync(path.join(dir, 'node_modules'), { recursive: true })
      writeFileSync(tgz, makeTarball({
        'package.json': JSON.stringify({ name: 'dsh-remote', version: '2.1.1', dependencies: { ssh2: '^1.16.0' }, bundleDependencies: ['ssh2'] }),
        'lib/index.js': VALID_INDEX,
        'node_modules/ssh2/package.json': manifest,
      }))
      await assert.rejects(applyUpdate('2.1.1', { dir, tarballPath: tgz }), { code: 'UPDATE_REQUIRES_REINSTALL' })
      assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
