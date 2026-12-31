import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildLaunchCommand, buildStopCommand } from '../lib/web-attach.js'
import { createWebAttachRoutes } from '../lib/routes-web-attach.js'

test('buildLaunchCommand and buildStopCommand escape shell metacharacters and reject unsafe profile/newlines', () => {
  const cmd = buildLaunchCommand({
    command: 'dsh',
    profile: 'web',
    logPath: '.log-$(id)"`uname`',
    dshHome: '/tmp/$(whoami)"`id`',
  })
  assert.match(cmd, /DSH_HOME="\/tmp\/\\\$\(whoami\)\\"\\`id\\`"/)
  assert.match(cmd, /LOG="\$HOME\/\.log-\\\$\(id\)\\"\\`uname\\`"/)
  assert.match(cmd, /\(umask 077 && : > "\$LOG"\) && chmod 600 "\$LOG"/)

  const stop = buildStopCommand(0, '.log-$(id)"')
  assert.match(stop, /rm -f "\$HOME\/\.log-\\\$\(id\)\\""/)

  assert.throws(() => buildLaunchCommand({ command: 'dsh', profile: 'web; id', logPath: '.l' }), /unsafe web-attach profile/)
  assert.throws(() => buildLaunchCommand({ command: 'dsh\nid', profile: 'web', logPath: '.l' }), /unsafe web-attach command/)
  assert.throws(() => buildLaunchCommand({ command: 'dsh', profile: 'web', logPath: '.l\nid' }), /unsafe control character/)
})

test('web attach protects new and reused logs before launching, and stops on a permission failure (#720)', {
  skip: process.platform === 'win32',
}, t => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-private-log-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const log = path.join(home, '.log')
  const marker = path.join(home, 'launched')
  writeFileSync(path.join(home, 'sample-web'), '#!/bin/sh\n: > launched\necho "dsh web: token=fixture"\n', { mode: 0o700 })
  const launch = () => spawnSync('sh', ['-c', 'umask 022; ' + buildLaunchCommand({
    command: './sample-web', profile: 'web', logPath: '.log', waitSeconds: 2,
  })], { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: home + ':/usr/bin:/bin' }, timeout: 6000 })

  for (const reuse of [false, true]) {
    if (reuse) chmodSync(log, 0o644)
    const result = launch()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /dsh web: token=fixture/)
    assert.equal(statSync(log).mode & 0o777, 0o600)
    rmSync(marker)
  }
  rmSync(log)
  const other = path.join(home, 'other')
  writeFileSync(other, 'untouched')
  symlinkSync(other, log)
  assert.equal(launch().status, 1)
  assert.equal(readFileSync(other, 'utf8'), 'untouched')
  rmSync(log)
  writeFileSync(path.join(home, 'chmod'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const refused = launch()
  assert.equal(refused.status, 1)
  assert.doesNotMatch(refused.stdout, /__DSH_PID__|token=/)
  assert.equal(existsSync(marker), false)
  assert.equal(readFileSync(log, 'utf8'), '')
})

test('POST /dsh-remote/web-attach ignores request-body command and discoverCommand overrides', async () => {
  const executed = []
  const sent = []
  const [route] = createWebAttachRoutes({
    sendJson: (_res, status, body) => sent.push({ status, body }),
    readBody: async () => JSON.stringify({
      action: 'open',
      machineId: 'm1',
      command: 'evil_cmd',
      discoverCommand: 'evil_discover',
    }),
    parseJsonObject: (raw) => JSON.parse(raw),
    config: { webAttachPortStart: 24488, webAttachDshHome: '', webAttachWaitSeconds: 1 },
    webAttaches: new Map(),
    store: { currentId: 'm1' },
    machines: [{ id: 'm1', host: 'box.example.com', port: 22, username: 'u' }],
    poolForMachine: () => ({
      connect: async () => ({}),
      _execRaw: async (c) => { executed.push(c); throw new Error('stop-early') },
      exec: async (c) => { executed.push(c); throw new Error('stop-early') },
    }),
    identityOf: (m) => ({ host: m.host, port: 22, username: m.username }),
    webAttachCommandFor: () => 'trusted-dsh',
    webAttachDiscoverCommandFor: () => '',
    audit: () => {},
  })

  await route.handler({ method: 'POST', url: '/dsh-remote/web-attach', headers: {} }, {})
  assert.ok(executed.length >= 1)
  for (const c of executed) {
    assert.doesNotMatch(c, /evil_cmd|evil_discover/)
    assert.match(c, /trusted-dsh/)
  }
})
