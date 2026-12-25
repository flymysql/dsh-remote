// Issue #577 (part 2/2) — prepareBundledUpdate() must stay strict about the
// CANDIDATE tarball but lenient about the INSTALLED tree.
//
// The candidate closure has to be complete (its files are the ones installed),
// and that validation stays strict. The old tree is only read to learn which
// stale files the transaction may clean up, and it can be legitimately
// incomplete:
//   · a damaged install awaiting lib/self-heal.js repair — a half-applied
//     update can leave a bundled package without its package.json;
//   · a transitive dependency npm hoisted ABOVE the package root into the
//     host's node_modules, which this updater must never validate or touch.
// Both used to throw UPDATE_REQUIRES_REINSTALL and abort the repair/update even
// though the freshly downloaded candidate was completely valid.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { applyUpdate } from '../lib/update.js'
import { repairInstall } from '../lib/self-heal.js'

function tarHeader(name, size) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('000644 \0', 100, 8, 'ascii')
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
  for (const [rel, value] of Object.entries(files)) {
    const data = Buffer.from(value)
    chunks.push(tarHeader('package/' + rel, data.length), data)
    const pad = Math.ceil(data.length / 512) * 512 - data.length
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

const OLD_INDEX = '// old index module\n' + 'a'.repeat(120) + '\n'
const NEW_INDEX = '// new index module\n' + 'b'.repeat(120) + '\n'
const manifest = (name, version, extra = {}) => JSON.stringify({ name, version, ...extra }, null, 2)

// The installed version also declares two bundled packages its tree no longer
// ships: old-addon lost its manifest in a half-applied update and ghost-addon
// never landed. The candidate bundles neither of them any more.
const OLD_PKG = JSON.stringify({
  name: 'dsh-remote',
  version: '2.1.2',
  dependencies: { ssh2: '^1.16.0', yaml: '^2.9.1' },
  bundleDependencies: ['ssh2', 'old-addon', 'ghost-addon'],
}, null, 2)
const NEW_PKG = JSON.stringify({
  name: 'dsh-remote',
  version: '2.1.3',
  dependencies: { ssh2: '^2.0.0', yaml: '^2.9.1' },
  bundleDependencies: ['ssh2'],
}, null, 2)

/** A COMPLETE candidate closure: ssh2 2.0.0 plus its nested dependency. */
const NEW_BUNDLE = {
  'node_modules/ssh2/package.json': manifest('ssh2', '2.0.0', { dependencies: { 'nested-dep': '^1.0.0' } }),
  'node_modules/ssh2/index.js': 'module.exports = { version: 2 }\n',
  'node_modules/ssh2/node_modules/nested-dep/package.json': manifest('nested-dep', '1.0.0'),
  'node_modules/ssh2/node_modules/nested-dep/index.js': 'module.exports = 1\n',
}
/** A package outside the bundle closure: must never be validated or cleaned. */
const UNRELATED = {
  'node_modules/unrelated/package.json': manifest('unrelated', '9.9.9'),
  'node_modules/unrelated/user-owned.txt': 'do not touch\n',
}

function writeTree(dir, files) {
  for (const [rel, data] of Object.entries(files)) {
    const dest = path.join(dir, rel)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, data)
  }
}

function setupInstall(installed) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-577-'))
  writeTree(dir, { 'lib/index.js': OLD_INDEX, 'package.json': OLD_PKG, ...UNRELATED, ...installed })
  return dir
}

function candidateTarball() {
  return makeTarball({ 'package.json': NEW_PKG, 'lib/index.js': NEW_INDEX, ...NEW_BUNDLE })
}

test('a damaged installed bundled tree no longer blocks the update (self-heal case)', async () => {
  const dir = setupInstall({
    // ssh2 is intact; old-addon lost its manifest; ghost-addon never landed.
    'node_modules/ssh2/package.json': manifest('ssh2', '1.17.0'),
    'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n',
    'node_modules/ssh2/old-only.js': 'module.exports = { stale: true }\n',
    'node_modules/old-addon/index.js': '// manifest lost by a half-applied update\n',
    'node_modules/old-addon/payload.txt': 'stale bundled file\n',
  })
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, candidateTarball())
    const result = await applyUpdate('2.1.3', { dir, tarballPath: tgz })
    assert.equal(result.ok, true)
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.3')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), 'utf8')).version, '2.0.0')
    // The damaged package is still cleaned up: it is inside the declared
    // bundleDependencies surface, so its stale files are managed.
    assert.ok(result.removed.includes('node_modules/old-addon/index.js'), JSON.stringify(result.removed))
    assert.ok(result.removed.includes('node_modules/old-addon/payload.txt'))
    assert.ok(result.removed.includes('node_modules/ssh2/old-only.js'))
    assert.equal(existsSync(path.join(dir, 'node_modules', 'old-addon')), false, 'the empty package root is pruned')
    assert.equal(readFileSync(path.join(dir, 'node_modules', 'unrelated', 'user-owned.txt'), 'utf8'), 'do not touch\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a transitive dependency hoisted above the package root no longer blocks the update', async () => {
  const dir = setupInstall({
    // npm hoisted safer-buffer into the HOST's node_modules, so it is absent
    // from this package-local tree; the updater must not demand it.
    'node_modules/ssh2/package.json': manifest('ssh2', '1.17.0', { dependencies: { 'safer-buffer': '^2.1.2' } }),
    'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n',
    'node_modules/old-addon/package.json': manifest('old-addon', '1.0.0'),
    'node_modules/old-addon/index.js': 'module.exports = 1\n',
  })
  const tgz = path.join(dir, 'next.tgz')
  try {
    writeFileSync(tgz, candidateTarball())
    const result = await applyUpdate('2.1.3', { dir, tarballPath: tgz })
    assert.equal(result.ok, true)
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), 'utf8')).version, '2.0.0')
    assert.ok(result.removed.includes('node_modules/old-addon/package.json'))
    assert.equal(existsSync(path.join(dir, 'node_modules', 'unrelated')), true, 'an unrelated package stays untouched')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the candidate closure is still validated strictly', async () => {
  // Damaged old tree: no ssh2 manifest at all. Leniency must not spill over
  // into accepting an incomplete CANDIDATE.
  const dir = setupInstall({ 'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n' })
  const tgz = path.join(dir, 'next.tgz')
  try {
    const incomplete = { ...NEW_BUNDLE }
    delete incomplete['node_modules/ssh2/node_modules/nested-dep/package.json']
    writeFileSync(tgz, makeTarball({ 'package.json': NEW_PKG, 'lib/index.js': NEW_INDEX, ...incomplete }))
    await assert.rejects(
      () => applyUpdate('2.1.3', { dir, tarballPath: tgz }),
      (err) => err.code === 'UPDATE_REQUIRES_REINSTALL'
        && /invalid bundled dependency tree/.test(err.message)
        && /missing nested-dep/.test(err.message),
    )
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.1.2', 'a rejected candidate touches nothing')
    assert.equal(existsSync(path.join(dir, '.dsh-remote-updated')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** What npm would publish for the CURRENT version: a complete closure. */
const REPAIR_BUNDLE = {
  'node_modules/ssh2/package.json': manifest('ssh2', '1.17.0'),
  'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n',
  'node_modules/old-addon/package.json': manifest('old-addon', '1.0.0'),
  'node_modules/old-addon/index.js': 'module.exports = 1\n',
  'node_modules/ghost-addon/package.json': manifest('ghost-addon', '1.0.0'),
  'node_modules/ghost-addon/index.js': 'module.exports = 1\n',
}

test('repairInstall() heals a damaged install whose bundled manifest is missing', async () => {
  const dir = setupInstall({ 'node_modules/ssh2/index.js': 'module.exports = { version: 1 }\n' })
  const current = path.join(dir, 'current.tgz')
  try {
    writeFileSync(current, makeTarball({
      'package.json': OLD_PKG,
      'lib/index.js': OLD_INDEX,
      ...REPAIR_BUNDLE,
    }))
    const result = await repairInstall({ dir, tarballPath: current })
    assert.equal(result.ok, true)
    assert.equal(result.to, '2.1.2', 'the CURRENT version is re-laid, not a newer one')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ssh2', 'package.json'), 'utf8')).version, '1.17.0',
      'the missing bundled manifest is restored')
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'node_modules', 'ghost-addon', 'package.json'), 'utf8')).version, '1.0.0',
      'the bundled package that never landed is restored')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
