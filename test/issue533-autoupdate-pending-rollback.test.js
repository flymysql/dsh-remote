// Issue #533: if auto-update mode changes or stops while applyUpdate(..., { retainRollback: true })
// is in flight, createAutoUpdater skips reload() and must discard the retained
// pendingRollback so subsequent updates are not permanently locked out.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createAutoUpdater } from '../lib/auto-update.js'
import { applyUpdate, gtVersion } from '../lib/update.js'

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
  for (const [rel, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    chunks.push(tarHeader('package/' + rel, data.length), data)
    const pad = Math.ceil(data.length / 512) * 512 - data.length
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

const VALID_INDEX = '// valid index ' + 'x'.repeat(140) + '\nexport const ok = true\n'

test('switching mode during in-flight applyUpdate discards pendingRollback so later updates succeed', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-upd-533-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'lib'), { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-remote', version: '2.1.1' }))
  writeFileSync(path.join(dir, 'lib', 'index.js'), VALID_INDEX)

  const tgz1 = path.join(dir, 'v2.1.2.tgz')
  const tgz2 = path.join(dir, 'v2.1.3.tgz')
  writeFileSync(tgz1, makeTarball({ 'package.json': JSON.stringify({ name: 'dsh-remote', version: '2.1.2' }), 'lib/index.js': VALID_INDEX }))
  writeFileSync(tgz2, makeTarball({ 'package.json': JSON.stringify({ name: 'dsh-remote', version: '2.1.3' }), 'lib/index.js': VALID_INDEX }))

  let first
  let mode = 'auto'
  let reloadCalls = 0
  let releaseApply
  const updater = createAutoUpdater({
    mode: () => mode,
    isInstalled: () => true,
    probe: async () => ({ version: '2.1.2' }),
    apply: async (version) => {
      await new Promise((r) => { releaseApply = r })
      first = await applyUpdate(version, { dir, tarballPath: tgz1, retainRollback: true })
      return first
    },
    diskVersion: () => '2.1.1',
    loadedVersion: '2.1.1',
    gtVersion,
    reload: () => { reloadCalls += 1 },
  })

  const checkPromise = updater.check({ force: true })
  // Wait until apply() is in flight, then switch mode to manual before apply resolves.
  while (!releaseApply) await new Promise((r) => setImmediate(r))
  mode = 'manual'
  const modePromise = updater.modeChanged()
  releaseApply()
  await Promise.all([checkPromise, modePromise])

  assert.equal(reloadCalls, 0, 'reload must not run after switching mode to manual')
  assert.deepEqual(
    readdirSync(dir).filter((n) => n.startsWith('.dsh-remote-update-')),
    [],
    'discarded rollback backup dir must be removed',
  )

  // A subsequent manual update must NOT fail with "update already in progress".
  const next = await applyUpdate('2.1.3', { dir, tarballPath: tgz2, retainRollback: true })
  t.after(() => next.discardPendingRollback())
  assert.equal(next.ok, true)
  assert.equal(next.to, '2.1.3')
  assert.equal('discardPendingRollback' in { ...next }, false, 'manual API result stays serializable')
  first.discardPendingRollback()
  await assert.rejects(applyUpdate('2.1.3', { dir, tarballPath: tgz2 }), /already in progress/)
})

test('only a scheduled reload keeps the rollback snapshot', async () => {
  for (const scenario of ['stop', 'disable', 'throw', 'reload']) {
    let discarded = 0
    let reloadCalls = 0
    let enabled = true
    const updater = createAutoUpdater({
      mode: () => 'auto', isInstalled: () => true,
      diskVersion: () => '2.1.1', loadedVersion: '2.1.1', gtVersion,
      probe: async () => ({ version: '2.1.2' }),
      apply: async () => {
        if (scenario === 'stop') updater.stop()
        if (scenario === 'disable') enabled = false
        return { discardPendingRollback() { discarded++ } }
      },
      autoReload: () => enabled,
      reload() {
        reloadCalls++
        if (scenario === 'throw') throw new Error('could not schedule reload')
      },
    })
    const result = await updater.check()
    assert.equal(discarded, scenario === 'reload' ? 0 : 1, scenario)
    assert.equal(reloadCalls, ['stop', 'disable'].includes(scenario) ? 0 : 1, scenario)
    if (scenario === 'throw') assert.match(result.error, /could not schedule reload/)
    if (scenario === 'disable') assert.equal(result.phase, 'restart-required')
  }
})
