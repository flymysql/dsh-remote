// rw_dsh_install — locate or install the DeepSeek Harness CLI on the remote,
// with NO AI involvement: probe PATH and common install locations first,
// install with whatever the remote already has (npm/pnpm global, or the
// official curl|sh installer), and persist the absolute path as the machine's
// webAttachCommand. Idempotent: already-installed is a no-op.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const CONFIG = { host: '127.0.0.1', port: 22, username: 'root', password: 'pw', workspace: '/srv/app', commandTimeoutMs: 5000, connectTimeoutMs: 5000, installTimeoutMs: 5000 }

/** Whether this host can run the probe script for real (POSIX shell present). */
const hasPosixShell = () => spawnSync('sh', ['-c', 'true'], { encoding: 'utf8' }).status === 0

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
  let installed = false
  await withRemote({
    onExec: (cmd) => {
      if (/npm install -g @deepseek-ai\/dsh/.test(cmd)) {
        installed = true
        return { code: 0, stdout: 'added 1 package\n', stderr: '' }
      }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n/usr/bin/node\n/usr/bin/curl\n', code: 0 }
      }
      // The probe: nothing before the install, the fresh CLI afterwards (the
      // tool re-probes instead of parsing the installer's output).
      if (/command -v dsh/.test(cmd)) {
        return installed
          ? { code: 0, stdout: 'FOUND:/usr/local/bin/dsh\n0.2.2-rc.5\n', stderr: '' }
          : { code: 1, stdout: '', stderr: '' }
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
      assert.ok(srv.execLog.some((c) => /^npm install -g @deepseek-ai\/dsh$/.test(c.trim())), 'the install command must not append `&& dsh --version` (a fresh global bin is often not on PATH yet)')
    },
  })
})

test('rw_dsh_install: the probe script is valid POSIX shell and finds dsh on PATH', async (t) => {
  if (!hasPosixShell()) return t.skip('no POSIX shell on this host')
  let probeScript = ''
  await withRemote({
    // Answer the probe as "not installed" so the tool stops after it, then run
    // the recorded script through a REAL shell. The unit mock cannot catch a
    // syntax error (`for ...; do;` exited 2 before its first test and made this
    // tool report "not installed" on hosts that had dsh).
    onExec: (cmd) => {
      if (!probeScript && /command -v dsh/.test(cmd)) { probeScript = cmd; return { code: 1, stdout: '', stderr: '' } }
      return null
    },
    fn: async ({ host }) => {
      const res = await host.run('rw_dsh_install', { probeOnly: true })
      assert.match(String(res.text || res.content), /NOT installed/)
    },
  })
  assert.ok(probeScript, 'the tool must run a probe')

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-install-probe-'))
  try {
    const bin = path.join(dir, 'dsh')
    writeFileSync(bin, '#!/bin/sh\necho 9.9.9\n')
    chmodSync(bin, 0o755)
    const env = { ...process.env, PATH: dir + path.delimiter + String(process.env.PATH || '') }
    const run = spawnSync('sh', ['-c', probeScript], { encoding: 'utf8', env, timeout: 15000 })
    assert.equal(run.status, 0, `the probe must be valid shell (exit ${run.status}): ${String(run.stderr || '').trim()}`)
    assert.match(run.stdout, /FOUND:.*dsh/, 'the probe must report the path it found')
    assert.match(run.stdout, /9\.9\.9/, 'the probe must report the version it found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rw_dsh_install: the path is recorded on the SESSION\'s machine, not the active one', async () => {
  const srvA = await startFakeSsh({ users: { root: { password: 'pw' } }, fs: {}, cwd: '/srv/app', onExec: () => ({ code: 0, stdout: 'FOUND:/usr/local/bin/dsh\n1.2.3\n' }) })
  const srvB = await startFakeSsh({ users: { root: { password: 'pw' } }, fs: {}, cwd: '/srv/app', onExec: () => ({ code: 0, stdout: 'FOUND:/usr/local/bin/dsh\n1.2.3\n' }) })
  const a = machine({ name: 'box-a', host: '127.0.0.1', port: srvA.port, username: 'root', password: 'pw', workspace: '/srv/app' })
  const b = machine({ name: 'box-b', host: '127.0.0.1', port: srvB.port, username: 'root', password: 'pw', workspace: '/srv/app' })
  // B is the ACTIVE machine; the session below lives in A's mirror.
  const host = await createHost({ machines: [a, b], currentId: b.id, config: CONFIG })
  try {
    const mirror = path.join(host.root, `127.0.0.1-root-${srvA.port}`, 'app')
    mkdirSync(mirror, { recursive: true })
    writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({ host: '127.0.0.1', port: srvA.port, username: 'root', remotePath: '/srv/app' }))
    const tool = host.tool('rw_dsh_install')
    const res = await tool.execute({}, { agent: { session: { header: { cwd: mirror } } } })
    assert.match(String(res.text || res.content), /already installed/)
    const stored = host.readMachines()
    assert.equal(stored.find((m) => m.id === a.id).webAttachCommand, '/usr/local/bin/dsh', 'the session\'s machine must get the path')
    assert.equal(stored.find((m) => m.id === b.id).webAttachCommand, undefined, 'the active-but-unrelated machine must not')
    assert.equal(srvA.execLog.some((c) => /command -v dsh/.test(c)), true, 'the probe must run on the session\'s machine')
    assert.equal(srvB.execLog.some((c) => /command -v dsh/.test(c)), false, 'and never on the active one')
  } finally {
    await host.dispose()
    await srvA.close()
    await srvB.close()
  }
})

test('rw_dsh_install: a completed but unlocatable install fails verification and records nothing', async () => {
  await withRemote({
    onExec: (cmd) => {
      if (/npm install -g @deepseek-ai\/dsh/.test(cmd)) return { code: 0, stdout: 'added 1 package\n', stderr: '' }
      if (/command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget/.test(cmd)) {
        return { stdout: '/usr/bin/npm\n/usr/bin/node\n', code: 0 }
      }
      if (/command -v dsh/.test(cmd)) return { code: 1, stdout: '', stderr: '' }
      return null
    },
    fn: async ({ host, rec }) => {
      await assert.rejects(
        () => host.run('rw_dsh_install', {}),
        (err) => /\[verification\]/.test(String(err.message)) && /not runnable|not locatable/.test(String(err.message)),
      )
      assert.equal(host.readMachines().find((m) => m.id === rec.id).webAttachCommand, undefined, 'an unlocatable path must not be recorded')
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
      // Exercise the REAL pool deadline (fake-ssh supports delayMs; a literal
      // signal field would not survive its channel encoding).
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
