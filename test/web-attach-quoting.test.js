import { test } from 'node:test'
import assert from 'node:assert/strict'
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
