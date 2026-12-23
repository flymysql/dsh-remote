// Issue #475: when reloadSelf() fails in entry.init() AFTER entry.fiber.dispose()
// has already torn down the old plugin, restore the retained pre-update backup
// and re-init the previous version instead of leaving the plugin unloaded, and
// keep auto-update from retrying the same known-bad version.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { applyUpdate, reloadSelf } from '../lib/update.js'
import { createAutoUpdater } from '../lib/auto-update.js'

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

const OLD_INDEX = '// old version 2.1.0 ' + 'a'.repeat(120) + '\n'
const NEW_INDEX = '// broken version 2.1.1 ' + 'b'.repeat(120) + '\n'

function setupPackage() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-475-'))
  mkdirSync(path.join(dir, 'lib'), { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-remote', version: '2.1.0' }))
  writeFileSync(path.join(dir, 'lib', 'index.js'), OLD_INDEX)
  const tgz = path.join(dir, 'v2.1.1.tgz')
  writeFileSync(tgz, makeTarball({
    'package.json': JSON.stringify({ name: 'dsh-remote', version: '2.1.1' }),
    'lib/index.js': NEW_INDEX,
  }))
  return { dir, tgz }
}

function makeRetainedBackup(dir) {
  const root = path.join(dir, `.dsh-remote-update-${randomUUID()}`)
  mkdirSync(path.join(root, 'backup'), { recursive: true })
  writeFileSync(path.join(root, 'backup', '0'), OLD_INDEX)
  writeFileSync(path.join(root, 'backup', '1'), JSON.stringify({ name: 'dsh-remote', version: '2.1.0' }))
  return root
}

test('reloadSelf restores the retained backup and re-inits the old version when init fails after dispose', async () => {
  const { dir, tgz } = setupPackage()
  try {
    await applyUpdate('2.1.1', { dir, tarballPath: tgz, retainRollback: true })
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.1')
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), true)

    let initCalls = 0
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: {
        dispose: async () => {},
        await: async () => {},
      },
      init: async () => {
        initCalls += 1
        const onDisk = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version
        if (onDisk === '2.1.1') throw new Error('broken 2.1.1 apply()')
      },
    }
    const loader = { entries: () => [entry] }

    const res = await reloadSelf(loader, { dir })
    assert.equal(res.ok, false)
    assert.equal(res.version, '2.1.1')
    assert.equal(res.rolledBack, true)
    assert.equal(res.recovered, true)
    assert.match(res.reason, /broken 2\.1\.1/)
    assert.equal(initCalls, 2, 'must re-init once after rolling back disk')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.0', 'old package.json restored')
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), OLD_INDEX, 'old lib/index.js restored')
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false, 'updated marker removed by rollback')
    assert.equal(readdirSync(dir).some((n) => n.startsWith('.dsh-remote-update-')), false, 'backup dir cleaned up after rollback')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a successful reloadSelf cleans up the retained rollback directory', async () => {
  const { dir, tgz } = setupPackage()
  try {
    await applyUpdate('2.1.1', { dir, tarballPath: tgz, retainRollback: true })
    const orphan = makeRetainedBackup(dir)
    assert.equal(readdirSync(dir).filter((n) => n.startsWith('.dsh-remote-update-')).length, 2)
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: { dispose: async () => {}, await: async () => {} },
      init: async () => {},
    }
    const res = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(res.ok, true)
    assert.equal(res.version, '2.1.1')
    assert.equal(existsSync(orphan), false, 'an older orphan is also reclaimed after a successful swap')
    assert.equal(readdirSync(dir).some((n) => n.startsWith('.dsh-remote-update-')), false, 'backup dir cleaned after successful swap')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an early apply failure preserves markerless backup-only recovery material until a successful reload', async () => {
  const { dir, tgz } = setupPackage()
  try {
    const orphan = makeRetainedBackup(dir)
    assert.equal(existsSync(path.join(dir, '.dsh-remote-recovery')), false)
    await assert.rejects(
      applyUpdate('2.1.1', { dir, fetchImpl: async () => { throw new Error('network offline') } }),
      /update failed:.*network offline/,
    )
    assert.equal(existsSync(orphan), true, 'an early retry failure must not delete the last recovery snapshot')
    assert.equal(readFileSync(path.join(orphan, 'backup', '0'), 'utf8'), OLD_INDEX)
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), OLD_INDEX)

    await applyUpdate('2.1.1', { dir, tarballPath: tgz })
    assert.equal(existsSync(orphan), true, 'successful installation alone does not prove the new version runs')
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: { dispose: async () => {}, await: async () => {} },
      init: async () => {},
    }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.ok, true)
    assert.equal(result.version, '2.1.1')
    assert.equal(existsSync(orphan), false, 'a successful reload may reclaim the historical orphan')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('successful-reload orphan cleanup preserves active staging, recovery sites, unknown directories and symlinks', async () => {
  const { dir, tgz } = setupPackage()
  const outside = mkdtempSync(path.join(tmpdir(), 'dsh-upd-475-outside-'))
  try {
    const orphan = makeRetainedBackup(dir)
    const staging = makeRetainedBackup(dir)
    mkdirSync(path.join(staging, 'package'))
    writeFileSync(path.join(staging, 'package', 'index.js'), 'active staging\n')
    const recovery = makeRetainedBackup(dir)
    writeFileSync(path.join(recovery, '.dsh-remote-recovery'), 'manual recovery\n')
    const unknown = makeRetainedBackup(dir)
    writeFileSync(path.join(unknown, 'user.txt'), 'unknown content\n')
    const nonUuid = path.join(dir, '.dsh-remote-update-user-data')
    mkdirSync(nonUuid)
    writeFileSync(path.join(nonUuid, 'keep.txt'), 'keep\n')
    const linked = path.join(dir, `.dsh-remote-update-${randomUUID()}`)
    symlinkSync(outside, linked, 'dir')
    writeFileSync(path.join(outside, 'keep.txt'), 'outside must survive\n')

    await applyUpdate('2.1.1', { dir, tarballPath: tgz })
    assert.equal(existsSync(orphan), true, 'applyUpdate never reclaims backup-only recovery material')
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: { dispose: async () => {}, await: async () => {} },
      init: async () => {},
    }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.ok, true)
    assert.equal(existsSync(orphan), false, 'a recognized orphan is cleaned after a successful reload')
    for (const retained of [staging, recovery, unknown, nonUuid, linked]) {
      assert.equal(existsSync(retained), true, `${path.basename(retained)} must be retained`)
    }
    assert.equal(readFileSync(path.join(staging, 'package', 'index.js'), 'utf8'), 'active staging\n')
    assert.equal(lstatSync(linked).isSymbolicLink(), true, 'a symlink is not followed or unlinked')
    assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'outside must survive\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('auto-updater skips a version whose reload previously failed, but picks up a newer fixed release', async () => {
  let latest = '2.1.1'
  let applyCalls = 0
  let reloadCalls = 0
  let t = 1000
  const updater = createAutoUpdater({
    mode: () => 'auto',
    isInstalled: () => true,
    probe: async () => ({ version: latest }),
    apply: async () => { applyCalls += 1 },
    diskVersion: () => '2.1.0',
    loadedVersion: '2.1.0',
    gtVersion: (a, b) => a !== b && a > b,
    reload: () => { reloadCalls += 1 },
    lastReload: () => ({ ok: false, version: '2.1.1', reason: 'broken 2.1.1' }),
    now: () => t,
    setTimer: () => 1,
    clearTimer: () => {},
  })

  const s1 = await updater.check({ force: true })
  assert.equal(s1.phase, 'error')
  assert.match(s1.error, /skipped version 2\.1\.1/)
  assert.equal(applyCalls, 0, 'must not re-apply the version that already failed to reload')
  assert.equal(reloadCalls, 0)

  // A newer fixed release still updates normally.
  latest = '2.1.2'
  const s2 = await updater.check({ force: true })
  assert.equal(s2.phase, 'reloading')
  assert.equal(applyCalls, 1)
  assert.equal(reloadCalls, 1)
})

test('a fresh updater sees the failed version during recovery and the old fiber starts enabled', async () => {
  const { dir, tgz } = setupPackage()
  try {
    await applyUpdate('2.1.1', { dir, tarballPath: tgz, retainRollback: true })
    await assert.rejects(applyUpdate('2.1.1', { dir, tarballPath: tgz }), /already in progress/)
    let cleanup = 0, starts = 0
    const entry = {
      options: { id: 'dsh-remote' },
      fiber: { dispose() {} },
      async init() {
        if (++starts === 1) {
          entry.fiber = {
            async await() { throw new Error('startup failed') },
            dispose() { cleanup++; entry.options.disabled = true },
          }
          return
        }
        const fresh = await import('../lib/update.js?recovered')
        assert.equal(fresh.lastSelfReload(dir)?.version, '2.1.1')
        assert.equal(fresh.lastSelfReload(dir)?.ok, false)
        assert.equal(entry.options.disabled, undefined)
        entry.fiber = { async await() {} }
      },
    }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.recovered, true, JSON.stringify(result))
    assert.equal(cleanup, 1)
    assert.equal(starts, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failed disk restore retains the backup and does not report a successful rollback', async () => {
  const { dir, tgz } = setupPackage()
  try {
    await applyUpdate('2.1.1', { dir, tarballPath: tgz, retainRollback: true,
      restoreFile() { throw new Error('disk error') } })
    const entry = { options: { id: 'dsh-remote' }, dispose() {}, init() { throw new Error('broken') } }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.rolledBack, false)
    assert.equal(result.recovered, false)
    assert.match(result.rollbackError, /disk error/)
    const backups = readdirSync(dir).filter(name => name.startsWith('.dsh-remote-update-'))
    assert.equal(backups.length, 1)
    const recovery = readFileSync(path.join(dir, '.dsh-remote-recovery'), 'utf8')
    assert.match(recovery, /backup retained at .*dsh-remote-update-/)
    await assert.rejects(
      applyUpdate('2.1.1', { dir, tarballPath: tgz }),
      /update requires manual recovery; refusing to create another backup/,
    )
    assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.dsh-remote-update-')), backups,
      'automatic retry must not accumulate another backup after rollbackError')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a loader that logs an import error and resolves init without a live fiber still rolls back', async () => {
  const { dir, tgz } = setupPackage()
  try {
    await applyUpdate('2.1.1', { dir, tarballPath: tgz, retainRollback: true })
    const entry = {
      options: { id: 'dsh-remote' },
      fiber: { uid: 1, dispose() { this.uid = null } },
      init() {
        if (readFileSync(path.join(dir, 'lib/index.js'), 'utf8') === OLD_INDEX) entry.fiber = { uid: 2 }
      },
    }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.recovered, true)
    assert.match(result.reason, /replacement plugin fiber/)
    assert.equal(entry.fiber.uid, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
