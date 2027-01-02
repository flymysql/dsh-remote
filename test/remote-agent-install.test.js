import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_INSTALL_DRIVERS,
  normalizeInstallSelection,
  buildDriverProbeScript,
  buildDriverInstallCommand,
  installRemoteAgents,
} from '../lib/engine/core/remote-agent-install.js'
import { listRemoteAgentDrivers } from '../lib/engine/core/remote-agent-driver.js'

test('driver registry marks dsh-headless as defaultSelected and pi as opt-in installable', () => {
  const drivers = listRemoteAgentDrivers()
  const dsh = drivers.find(d => d.id === 'dsh-headless')
  const pi = drivers.find(d => d.id === 'pi')
  assert.ok(dsh && pi)
  assert.equal(dsh.defaultSelected, true)
  assert.equal(dsh.installable, true)
  assert.equal(dsh.packageName, '@deepseek-ai/dsh')
  assert.equal(pi.defaultSelected, false)
  assert.equal(pi.installable, true)
  assert.equal(pi.packageName, '@earendil-works/pi-coding-agent')
})

test('normalizeInstallSelection defaults to dsh-headless and supports single, multi, and dsh alias', () => {
  assert.deepEqual(normalizeInstallSelection(), [...DEFAULT_INSTALL_DRIVERS])
  assert.deepEqual(normalizeInstallSelection([]), ['dsh-headless'])
  assert.deepEqual(normalizeInstallSelection(''), ['dsh-headless'])
  assert.deepEqual(normalizeInstallSelection('dsh'), ['dsh-headless'])
  assert.deepEqual(normalizeInstallSelection('pi'), ['pi'])
  assert.deepEqual(normalizeInstallSelection('dsh, pi, dsh-headless'), ['dsh-headless', 'pi'])
  assert.deepEqual(normalizeInstallSelection(['pi', 'dsh']), ['pi', 'dsh-headless'])
  assert.throws(() => normalizeInstallSelection(['unknown-agent']), /Unknown remote agent driver/)
})

test('buildDriverProbeScript and buildDriverInstallCommand generate safe POSIX commands', () => {
  const dshProbe = buildDriverProbeScript('dsh-headless')
  assert.match(dshProbe, /command -v dsh/)
  assert.match(dshProbe, /\$HOME\/\.dsh\/bin\/dsh/)

  const piProbe = buildDriverProbeScript('pi')
  assert.match(piProbe, /command -v pi/)

  assert.equal(buildDriverInstallCommand('dsh-headless', { hasNpm: true }), 'npm install -g @deepseek-ai/dsh')
  assert.equal(buildDriverInstallCommand('dsh-headless', { hasNpm: true, version: '0.4.0-rc.2' }), 'npm install -g @deepseek-ai/dsh@0.4.0-rc.2')
  assert.equal(buildDriverInstallCommand('pi', { hasPnpm: true }), 'pnpm add -g @earendil-works/pi-coding-agent')
  assert.equal(
    buildDriverInstallCommand('dsh-headless', { hasNode: true, hasCurl: true }),
    'curl -fsSL https://get.dsh.dev/install.sh | sh',
  )
  assert.throws(() => buildDriverInstallCommand('pi', { hasNode: true, hasCurl: true }), /no npm or pnpm/)
})

test('installRemoteAgents supports multi-select install, idempotent skip, probeOnly, and failure categorization', async () => {
  const installedBins = new Set(['dsh'])
  const commands = []
  const runRemote = async (script) => {
    commands.push(script)
    if (script.includes('command -v dsh')) {
      return installedBins.has('dsh')
        ? { code: 0, stdout: 'FOUND:/usr/local/bin/dsh\n0.4.0\n', stderr: '' }
        : { code: 1, stdout: '', stderr: '' }
    }
    if (script.includes('command -v pi')) {
      return installedBins.has('pi')
        ? { code: 0, stdout: 'FOUND:/usr/local/bin/pi\n1.2.3\n', stderr: '' }
        : { code: 1, stdout: '', stderr: '' }
    }
    if (script.includes('command -v npm')) {
      return { code: 0, stdout: '/usr/bin/npm\n/usr/bin/node\n', stderr: '' }
    }
    if (script === 'npm install -g @earendil-works/pi-coding-agent') {
      installedBins.add('pi')
      return { code: 0, stdout: 'added 1 package\n', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }

  // probeOnly with multi-select reports dsh installed and pi not-installed without installing
  const probeRes = await installRemoteAgents({ drivers: ['dsh', 'pi'], runRemote, probeOnly: true })
  assert.equal(probeRes.ok, true)
  assert.deepEqual(probeRes.selected, ['dsh-headless', 'pi'])
  assert.equal(probeRes.results[0].status, 'already-installed')
  assert.equal(probeRes.results[1].status, 'not-installed')
  assert.equal(installedBins.has('pi'), false)

  // actual multi-select install skips dsh (idempotent) and installs pi
  const recordedDrivers = []
  const installRes = await installRemoteAgents({
    drivers: ['dsh-headless', 'pi'],
    runRemote,
    onInstalled: (id) => { recordedDrivers.push(id); return id === 'dsh-headless' },
  })
  assert.equal(installRes.ok, true)
  assert.equal(installRes.results[0].status, 'already-installed')
  assert.equal(installRes.results[0].recorded, true)
  assert.equal(installRes.results[1].status, 'installed')
  assert.equal(installRes.results[1].path, '/usr/local/bin/pi')
  assert.equal(installRes.results[1].version, '1.2.3')
  assert.deepEqual(recordedDrivers, ['dsh-headless', 'pi'])
})
