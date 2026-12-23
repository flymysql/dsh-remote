// PR #512 preparatory updater: complete package-local bundled trees participate
// in the same transaction and retained rollback as package.json and lib/**.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { applyUpdate, reloadSelf, writeFileAtomic } from '../lib/update.js'

function tarHeader(name, size, type = '0') {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('000644 \0', 100, 8, 'ascii')
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  h.write('00000000000\0', 136, 12, 'ascii')
  h.write('        ', 148, 8, 'ascii')
  h.write(type, 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return h
}

function makeTarball(files) {
  const chunks = []
  for (const [rel, value] of Object.entries(files)) {
    const entry = value && typeof value === 'object' && !Buffer.isBuffer(value) ? value : { data: value }
    const data = Buffer.from(entry.data || '')
    chunks.push(tarHeader('package/' + rel, data.length, entry.type), data)
    const pad = Math.ceil(data.length / 512) * 512 - data.length
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

const VALID_INDEX = '// valid index module ' + 'x'.repeat(120) + '\nexport const ok = true\n'
const manifest = (name, version, extra = {}) => JSON.stringify({ name, version, ...extra }, null, 2)
const OLD_PKG = JSON.stringify({
  name: 'dsh-remote',
  version: '2.1.2',
  dependencies: { ssh2: '^1.16.0', yaml: '^2.9.1' },
  bundleDependencies: ['ssh2', 'old-addon'],
}, null, 2)
const NEW_PKG = JSON.stringify({
  name: 'dsh-remote',
  version: '2.1.3',
  dependencies: { ssh2: '^2.0.0', yaml: '^2.9.1' },
  bundleDependencies: ['ssh2', '@scope/new-addon'],
}, null, 2)

const OLD_BUNDLE = {
  'node_modules/ssh2/package.json': manifest('ssh2', '1.17.0', {
    dependencies: { '@scope/nested': '^1.0.0', 'old-hoist': '^1.0.0' },
    optionalDependencies: { 'cpu-features': '~0.0.10' },
  }),
  'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n',
  'node_modules/ssh2/old-only.js': 'module.exports = { stale: true }\n',
  'node_modules/ssh2/node_modules/@scope/nested/package.json': manifest('@scope/nested', '1.0.0'),
  'node_modules/ssh2/node_modules/@scope/nested/index.js': 'module.exports = 1\n',
  'node_modules/old-hoist/package.json': manifest('old-hoist', '1.0.0'),
  'node_modules/old-hoist/index.js': 'module.exports = 1\n',
  'node_modules/old-addon/package.json': manifest('old-addon', '1.0.0'),
  'node_modules/old-addon/index.js': 'module.exports = 1\n',
  'node_modules/cpu-features/package.json': manifest('cpu-features', '0.0.10'),
  'node_modules/cpu-features/index.js': 'module.exports = 1\n',
}
const NEW_BUNDLE = {
  'node_modules/ssh2/package.json': manifest('ssh2', '2.0.0', {
    dependencies: { '@scope/nested': '^2.0.0', 'new-hoist': '^1.0.0' },
    optionalDependencies: { 'cpu-features': '~0.0.10' },
  }),
  'node_modules/ssh2/index.js': 'module.exports = { version: 2 }\n',
  'node_modules/ssh2/node_modules/@scope/nested/package.json': manifest('@scope/nested', '2.0.0'),
  'node_modules/ssh2/node_modules/@scope/nested/index.js': 'module.exports = 2\n',
  'node_modules/new-hoist/package.json': manifest('new-hoist', '1.0.0'),
  'node_modules/new-hoist/index.js': 'module.exports = 1\n',
  'node_modules/@scope/new-addon/package.json': manifest('@scope/new-addon', '1.0.0'),
  'node_modules/@scope/new-addon/index.js': 'module.exports = 1\n',
  'node_modules/cpu-features/package.json': manifest('cpu-features', '0.0.10'),
  'node_modules/cpu-features/index.js': 'module.exports = 1\n',
}
const UNRELATED = {
  'node_modules/unrelated/package.json': manifest('unrelated', '9.9.9'),
  'node_modules/unrelated/user-owned.txt': 'do not touch\n',
}

function candidateFiles(pkg, bundle, index = VALID_INDEX) {
  return { 'package.json': pkg, 'lib/index.js': index, ...bundle }
}

function setupInstall() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-bundle-'))
  for (const [rel, data] of Object.entries({ 'lib/index.js': '// old index\n' + 'a'.repeat(120), 'package.json': OLD_PKG, ...OLD_BUNDLE, ...UNRELATED })) {
    const dest = path.join(dir, rel)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, data)
  }
  return dir
}

function listManaged(dir, base = dir, prefix = '') {
  const out = {}
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (entry.name.startsWith('.dsh-remote-update-') || entry.name === '.dsh-remote-updated' || entry.name.endsWith('.tgz')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const file = path.join(base, entry.name)
    if (entry.isDirectory()) Object.assign(out, listManaged(dir, file, rel))
    else if (entry.isFile() && (rel === 'package.json' || rel === 'cordis.patch.yml' || rel.startsWith('lib/') || rel.startsWith('node_modules/'))) {
      out[rel] = readFileSync(file).toString('base64')
    }
  }
  return out
}

function expectedTree(pkg, bundle) {
  const tree = { 'lib/index.js': VALID_INDEX, 'package.json': pkg, ...bundle, ...UNRELATED }
  return Object.fromEntries(Object.entries(tree).map(([rel, data]) => [rel, Buffer.from(data).toString('base64')]))
}

function noTempDirs(dir) {
  return readdirSync(dir).filter((name) => name.startsWith('.dsh-remote-update-'))
}

test('complete bundled dependency closure upgrades and rolls back, including scoped/nested additions and deletions', async () => {
  const dir = setupInstall()
  const next = path.join(dir, 'next.tgz')
  const previous = path.join(dir, 'previous.tgz')
  const original = listManaged(dir)
  try {
    writeFileSync(next, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    writeFileSync(previous, makeTarball(candidateFiles(OLD_PKG, OLD_BUNDLE, '// old index\n' + 'a'.repeat(120))))
    const updated = await applyUpdate('2.1.3', { dir, tarballPath: next })
    assert.equal(updated.ok, true)
    assert.ok(updated.changed.includes('node_modules/ssh2/package.json'))
    assert.ok(updated.changed.includes('node_modules/ssh2/node_modules/@scope/nested/package.json'))
    assert.ok(updated.removed.includes('node_modules/old-hoist/index.js'))
    assert.ok(updated.removed.includes('node_modules/old-addon/package.json'))
    assert.deepEqual(listManaged(dir), expectedTree(NEW_PKG, NEW_BUNDLE))
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), 'utf8')).version, '2.0.0')
    assert.equal(readFileSync(path.join(dir, 'node_modules', 'unrelated', 'user-owned.txt'), 'utf8'), 'do not touch\n')

    const restored = await applyUpdate('2.1.2', { dir, tarballPath: previous })
    assert.equal(restored.ok, true)
    assert.deepEqual(listManaged(dir), original)
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), 'utf8')).version, '1.17.0')
    assert.equal(existsSync(path.join(dir, 'node_modules', '@scope', 'new-addon')), false)
    assert.equal(existsSync(path.join(dir, 'node_modules', 'new-hoist', 'index.js')), false)
    assert.deepEqual(noTempDirs(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local native build outputs survive upgrade and version rollback without entering rm', async () => {
  const dir = setupInstall()
  const next = path.join(dir, 'next.tgz')
  const previous = path.join(dir, 'previous.tgz')
  const nativeFiles = {
    'node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node': Buffer.from('loaded sshcrypto bytes'),
    'node_modules/ssh2/lib/protocol/crypto/build/Makefile': 'local node-gyp Makefile\n',
    'node_modules/old-hoist/build/Release/addon.node': Buffer.from('loaded addon bytes'),
    'node_modules/old-hoist/build/config.gypi': '# local node-gyp configuration\n',
    'node_modules/cpu-features/build/Release/cpufeatures.node': Buffer.from('loaded cpufeatures bytes'),
    'node_modules/cpu-features/buildcheck.gypi': '# generated by cpu-features install.js\n',
  }
  const removedTargets = []
  const options = {
    dir,
    removeFile(dest, opts) {
      removedTargets.push(path.relative(dir, dest).split(path.sep).join('/'))
      rmSync(dest, opts)
    },
  }
  try {
    for (const [rel, data] of Object.entries(nativeFiles)) {
      const dest = path.join(dir, rel)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    const arbitrary = path.join(dir, 'node_modules', 'ssh2', 'lib', 'protocol', 'crypto', 'local-notes.txt')
    writeFileSync(arbitrary, 'not a native build output; must stay managed\n')
    writeFileSync(next, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    writeFileSync(previous, makeTarball(candidateFiles(OLD_PKG, OLD_BUNDLE, '// old index\n' + 'a'.repeat(120))))

    const updated = await applyUpdate('2.1.3', { ...options, tarballPath: next })
    assert.equal(updated.ok, true)
    assert.equal(existsSync(arbitrary), false, 'the exemption must not whitelist arbitrary extra files')
    for (const [rel, data] of Object.entries(nativeFiles)) {
      assert.deepEqual(readFileSync(path.join(dir, rel)), Buffer.from(data), `${rel} survived upgrade`)
      assert.equal(updated.removed.includes(rel), false)
    }
    assert.equal(removedTargets.some((rel) => rel.endsWith('.node')), false, 'no loaded local addon may be removed')

    const restored = await applyUpdate('2.1.2', { ...options, tarballPath: previous })
    assert.equal(restored.ok, true)
    for (const [rel, data] of Object.entries(nativeFiles)) {
      assert.deepEqual(readFileSync(path.join(dir, rel)), Buffer.from(data), `${rel} survived rollback`)
      assert.equal(restored.removed.includes(rel), false)
    }
    assert.equal(removedTargets.some((rel) => rel.endsWith('.node')), false, 'rollback must not rm a loaded addon either')
    assert.deepEqual(noTempDirs(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a candidate-managed native path is still verified and restores its old bytes on rollback', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  const rel = 'node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node'
  const dest = path.join(dir, rel)
  try {
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, 'old local native bytes')
    const bundle = { ...NEW_BUNDLE, [rel]: 'candidate-managed native bytes' }
    writeFileSync(tgz, makeTarball(candidateFiles(NEW_PKG, bundle)))
    await assert.rejects(
      () => applyUpdate('2.1.3', {
        dir,
        tarballPath: tgz,
        writeFileAtomic(file, bytes) {
          writeFileAtomic(file, file === dest ? Buffer.from('CORRUPT MANAGED NATIVE') : bytes)
        },
      }),
      /applied file mismatch: node_modules.*sshcrypto\.node/,
    )
    assert.equal(readFileSync(dest, 'utf8'), 'old local native bytes')
    assert.equal(existsSync(path.join(dir, '.dsh-remote-recovery')), false, 'a successful rollback needs no manual marker')
    assert.deepEqual(noTempDirs(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a post-install bundled mismatch restores every old file, including stale files already removed', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  const original = listManaged(dir)
  try {
    writeFileSync(tgz, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    await assert.rejects(
      () => applyUpdate('2.1.3', {
        dir,
        tarballPath: tgz,
        writeFileAtomic(dest, bytes) {
          const corrupt = dest.endsWith(path.join('node_modules', 'ssh2', 'index.js'))
          writeFileAtomic(dest, corrupt ? Buffer.from('CORRUPT') : bytes)
        },
      }),
      /applied file mismatch: node_modules.*ssh2.*index\.js/,
    )
    assert.deepEqual(listManaged(dir), original)
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false)
    assert.deepEqual(noTempDirs(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('successful reload cleans a bundled retained backup orphaned by a process restart', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    await applyUpdate('2.1.3', { dir, tarballPath: tgz, retainRollback: true })
    const [orphanName] = noTempDirs(dir)
    assert.ok(orphanName, 'the pre-update backup must be retained until reload')
    const orphan = path.join(dir, orphanName)
    const snapshots = readdirSync(path.join(orphan, 'backup')).map((name) => readFileSync(path.join(orphan, 'backup', name), 'utf8'))
    assert.ok(snapshots.includes(OLD_BUNDLE['node_modules/ssh2/package.json']), 'the retained snapshot includes the bundled tree')

    // A process restart loses only this in-memory entry; the on-disk snapshot
    // has exactly the same shape and is reclaimed once the new version reloads.
    const state = globalThis[Symbol.for('dsh-remote.updateState.v1')]
    assert.equal(state.pending.delete(path.resolve(dir)), true)
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: { dispose: async () => {}, await: async () => {} },
      init: async () => {},
    }
    const result = await reloadSelf({ entries: () => [entry] }, { dir })
    assert.equal(result.ok, true)
    assert.equal(existsSync(orphan), false, 'the successful reload cleans the orphaned retained backup')
    assert.deepEqual(noTempDirs(dir), [])
    assert.deepEqual(listManaged(dir), expectedTree(NEW_PKG, NEW_BUNDLE))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('retained reload rollback restores the bundled tree and cleans its backup', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  const original = listManaged(dir)
  try {
    writeFileSync(tgz, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    await applyUpdate('2.1.3', { dir, tarballPath: tgz, retainRollback: true })
    assert.equal(noTempDirs(dir).length, 1, 'the pre-update backup must be retained until reload')
    const entry = {
      options: { id: 'dsh-remote', name: 'dsh-remote' },
      fiber: { uid: 1, dispose: async () => { entry.fiber = null } },
      init: async () => { throw new Error('injected candidate load failure') },
    }
    const result = await reloadSelf({ internal: { loadCache: new Map() }, entries: () => [entry] }, { dir })
    assert.equal(result.rolledBack, true, JSON.stringify(result))
    assert.equal(result.recovered, false, 'the injected load failure also prevents old entry recovery')
    assert.deepEqual(listManaged(dir), original)
    assert.deepEqual(noTempDirs(dir), [], 'successful rollback must clean the retained backup')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const [name, mutate, pattern] of [
  ['a missing required transitive package', (files) => {
    delete files['node_modules/new-hoist/package.json']
  }, /missing new-hoist/],
  ['a package outside the declared dependency closure', (files) => {
    files['node_modules/arbitrary/package.json'] = manifest('arbitrary', '1.0.0')
  }, /outside bundleDependencies closure/],
  ['a traversing node_modules entry', (files) => {
    files['node_modules/ssh2/../../escape.txt'] = 'escape'
  }, /unsafe tarball path/],
  ['a dangerous bundled symlink entry', (files) => {
    files['node_modules/ssh2/link'] = { type: '2', data: '../../outside' }
  }, /dangerous tarball entry/],
]) {
  test(`applyUpdate rejects ${name} without touching the old tree`, async () => {
    const dir = setupInstall()
    const tgz = path.join(dir, 'next.tgz')
    const original = listManaged(dir)
    try {
      const files = candidateFiles(NEW_PKG, NEW_BUNDLE)
      mutate(files)
      writeFileSync(tgz, makeTarball(files))
      await assert.rejects(() => applyUpdate('2.1.3', { dir, tarballPath: tgz }), pattern)
      assert.deepEqual(listManaged(dir), original)
      assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false)
      assert.deepEqual(noTempDirs(dir), [])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('a symlinked node_modules parent is rejected even when the new package root is absent', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-bundle-parent-link-'))
  const outside = mkdtempSync(path.join(tmpdir(), 'dsh-upd-bundle-outside-'))
  const tgz = path.join(dir, 'next.tgz')
  try {
    mkdirSync(path.join(dir, 'lib'), { recursive: true })
    writeFileSync(path.join(dir, 'lib', 'index.js'), '// old index\n' + 'a'.repeat(120))
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-remote', version: '2.1.2', dependencies: { yaml: '^2.9.1' } }))
    symlinkSync(outside, path.join(dir, 'node_modules'), 'dir')
    writeFileSync(tgz, makeTarball({
      'package.json': JSON.stringify({ name: 'dsh-remote', version: '2.1.3', dependencies: { ssh2: '^2.0.0', yaml: '^2.9.1' }, bundleDependencies: ['ssh2'] }),
      'lib/index.js': VALID_INDEX,
      'node_modules/ssh2/package.json': manifest('ssh2', '2.0.0'),
      'node_modules/ssh2/index.js': 'module.exports = { version: 2 }\n',
    }))
    await assert.rejects(() => applyUpdate('2.1.3', { dir, tarballPath: tgz }), /unsafe installed bundled path/)
    assert.deepEqual(readdirSync(outside), [], 'nothing may be written through the parent symlink')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('an installed bundled symlink is rejected instead of being followed outside the package', async () => {
  const dir = setupInstall()
  const tgz = path.join(dir, 'next.tgz')
  const outside = path.join(dir, 'outside.txt')
  try {
    writeFileSync(outside, 'outside must stay old\n')
    symlinkSync(outside, path.join(dir, 'node_modules', 'ssh2', 'linked.js'))
    writeFileSync(tgz, makeTarball(candidateFiles(NEW_PKG, NEW_BUNDLE)))
    await assert.rejects(() => applyUpdate('2.1.3', { dir, tarballPath: tgz }), /unsafe installed bundled path/)
    assert.equal(readFileSync(outside, 'utf8'), 'outside must stay old\n')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
