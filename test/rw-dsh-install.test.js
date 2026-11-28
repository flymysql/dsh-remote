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
      // Verification: `command -v dsh && dsh --version` — the CLI is runnable.
      if (/command -v dsh && dsh --version/.test(cmd)) return { code: 0, stdout: '0.2.2-rc.5\n', stderr: '' }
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

// ── robustness: categorized failures across platforms, permissions, networks ──

test('rw_dsh_install: a network-level exec failure is categorized as [network] with a next step', async () => {
  await withRemote({
    onExec: (cmd) => {
      // Simulate a dead SSH connection: every command fails at the transport.
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n', code: 0 }
      }
      if (/npm install -g/.test(cmd)) return { code: -1, signal: 'TIMEOUT', stdout: '', stderr: 'ssh: connect to host 10.0.0.1 port 22: Connection timed out' }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[network\]/.test(String(err.message)) && /timed out|check the link/.test(String(err.message)),
      )
    },
  })
})

test('rw_dsh_install: an installer timeout is categorized as [network], not a bare exit code', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n', code: 0 }
      }
      // A delayed answer beyond the command timeout exercises the REAL pool
      // deadline path (fake-ssh supports delayMs; a literal signal field would
      // not survive the harness's channel encoding).
      if (/npm install -g/.test(cmd)) return { code: 0, stdout: 'late\n', stderr: '', delayMs: 60000 }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[network\]/.test(String(err.message)) && /timed out/.test(String(err.message)),
      )
    },
  })
})

test('rw_dsh_install: a permission failure on the install prefix is categorized as [permission]', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n', code: 0 }
      }
      if (/npm install -g/.test(cmd)) return { code: 1, stdout: '', stderr: 'npm ERR! Error: EACCES: permission denied, mkdir /usr/local/lib/node_modules' }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[permission\]/.test(String(err.message)) && /write permission/.test(String(err.message)),
      )
    },
  })
})

test('rw_dsh_install: a Windows remote without bash is refused with [platform-unsupported]', async () => {
  const srv = await startFakeSsh({ platform: 'windows', users: { admin: { password: 'pw' } }, fs: {}, cwd: 'C:/work' })
  const rec = machine({ host: '127.0.0.1', port: srv.port, username: 'admin', password: 'pw', workspace: 'C:/work', shell: 'native' })
  const host = await createHost({ machines: [rec], config: { ...CONFIG, port: srv.port, username: 'admin', shell: 'native' } })
  try {
    await host.call('/dsh-remote/current', { body: { id: rec.id } })
    await assert.rejects(
      () => host.run('rw_dsh_install', {}),
      (err) => /\[platform-unsupported\]/.test(String(err.message)) && /Git Bash|bash\.exe/.test(String(err.message)),
    )
  } finally {
    await host.dispose()
    await srv.close()
  }
})

test('rw_dsh_install: an install that completes but is not runnable is caught by verification', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd) && !/&&/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n', code: 0 }
      }
      if (/npm install -g/.test(cmd)) return { code: 0, stdout: 'added 1 package\n', stderr: '' }
      if (/command -v dsh && dsh --version/.test(cmd)) return { code: 1, stdout: '', stderr: 'dsh: command not found' }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[verification\]/.test(String(err.message)) && /not runnable/.test(String(err.message)),
      )
    },
  })
})

test('rw_dsh_install: a registry-reachability failure is categorized as [network] with proxy guidance', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n', code: 0 }
      }
      if (/npm install -g/.test(cmd)) return { code: 1, stdout: '', stderr: 'npm ERR! network ETIMEDOUT: connect to registry.npmjs.org failed' }
      return null
    },
    fn: async ({ host }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[network\]/.test(String(err.message)) && /registry reachability|proxy/.test(String(err.message)),
      )
    },
  })
})
