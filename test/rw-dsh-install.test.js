// rw_dsh_install — locate or install the DeepSeek Harness CLI on the remote,
// with NO AI involvement: probe PATH and common install locations first,
// install with whatever the remote already has (npm/pnpm global, or the
// official curl|sh installer), and persist the absolute path as the machine's
// webAttachCommand. Idempotent: already-installed is a no-op.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const CONFIG = { host: '127.0.0.1', port: 22, username: 'root', password: 'pw', workspace: '/srv/app', commandTimeoutMs: 5000, connectTimeoutMs: 5000 }

async function withRemote({ onExec, fn }) {
  const srv = await startFakeSsh({ users: { root: { password: 'pw' } }, fs: {}, cwd: '/srv/app', onExec })
  const rec = machine({ host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw', workspace: '/srv/app' })
  const host = await createHost({ machines: [rec], config: CONFIG })
  try {
    await host.call('/dsh-remote/current', { body: { id: rec.id } })
    await fn({ host, srv, rec })
  } finally {
    await host.dispose()
    await srv.close()
  }
}

test('rw_dsh_install: already-installed dsh is reported and its path recorded (idempotent)', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd)) return { stdout: 'FOUND:/usr/local/bin/dsh\n0.2.2-rc.5\n', code: 0 }
      return null
    },
    fn: async ({ host, srv, rec }) => {
      const res = await host.run('rw_dsh_install', {})
      assert.match(String(res.text || res.content), /already installed: \/usr\/local\/bin\/dsh/)
      assert.match(String(res.text || res.content), /0\.2\.2-rc\.5/)
      assert.match(String(res.text || res.content), /webAttachCommand/)
      const stored = host.readMachines().find((m) => m.id === rec.id)
      assert.equal(stored.webAttachCommand, '/usr/local/bin/dsh', 'the discovered path is persisted for web attach')
    },
  })
})

test('rw_dsh_install: probeOnly reports NOT-installed without installing', async () => {
  await withRemote({
    onExec: () => ({ code: 1, stdout: '', stderr: 'not found' }),
    fn: async ({ host, srv }) => {
      const res = await host.run('rw_dsh_install', { probeOnly: true })
      assert.match(String(res.text || res.content), /NOT installed/)
      assert.ok(!srv.execLog.some((c) => /npm install|pnpm add|install\.sh/.test(c)), 'probeOnly never runs an installer')
    },
  })
})

test('rw_dsh_install: missing dsh installs with npm when available, then records the path', async () => {
  await withRemote({
    onExec: (cmd) => {
      // Post-install check first: `command -v dsh` finds the freshly installed CLI.
      if (/^command -v dsh$/.test(cmd.trim())) return { code: 0, stdout: '/usr/local/bin/dsh\n', stderr: '' }
      // The probe loop's `command -v dsh` branch finds nothing before install.
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n/usr/bin/node\n/usr/bin/curl\n', code: 0 }
      }
      if (/npm install -g @deepseek-ai\/dsh && dsh --version/.test(cmd)) {
        return { code: 0, stdout: 'added 1 package\n0.2.2-rc.5\n', stderr: '' }
      }
      return null
    },
    fn: async ({ host, srv, rec }) => {
      const res = await host.run('rw_dsh_install', {})
      assert.match(String(res.text || res.content), /installed successfully/)
      assert.match(String(res.text || res.content), /0\.2\.2-rc\.5/)
      const stored = host.readMachines().find((m) => m.id === rec.id)
      assert.equal(stored.webAttachCommand, '/usr/local/bin/dsh')
      assert.ok(srv.execLog.some((c) => /npm install -g @deepseek-ai\/dsh/.test(c)), 'npm was used')
    },
  })
})

test('rw_dsh_install: no npm/pnpm/node+curl gives a clear error, not a silent failure', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '', code: 1 }
      }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /no npm, pnpm, or node\+curl\/wget/.test(String(err.message)),
      )
    },
  })
})

test('rw_dsh_install: a LOCAL session is refused (session-scoped like other tools)', async () => {
  const host = await createHost({})
  try {
    await assert.rejects(
      () => host.run('rw_dsh_install', {}),
      (err) => /no remote workspace set/.test(String(err.message)),
    )
  } finally {
    await host.dispose()
  }
})
