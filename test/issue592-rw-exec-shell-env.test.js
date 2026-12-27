import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REMOTE_USER_PATH_PROBE, parseRemoteUserPathProbe, detectRemoteUserPath } from '../lib/detect-platform.js'
import { wrapRemoteExecPath } from '../lib/paths.js'
import { SshPool } from '../lib/pool.js'

test('parseRemoteUserPathProbe extracts shell and PATH despite banner noise and rejects invalid values', () => {
  const noisy = [
    'Welcome to Ubuntu 22.04.5 LTS',
    'bash: cannot set terminal process group (-1): Inappropriate ioctl for device',
    '__DSH_REMOTE_PATH_START__bash\x1f/home/u/miniconda3/bin:/home/u/.local/bin:/usr/bin__DSH_REMOTE_PATH_END__',
    'trailing noise',
  ].join('\n')
  assert.deepEqual(parseRemoteUserPathProbe(noisy), {
    shell: 'bash',
    path: '/home/u/miniconda3/bin:/home/u/.local/bin:/usr/bin',
  })

  // Missing sentinels or multiline PATH are rejected safely.
  assert.deepEqual(parseRemoteUserPathProbe('no markers here'), { shell: '', path: '' })
  assert.deepEqual(
    parseRemoteUserPathProbe('__DSH_REMOTE_PATH_START__bash\x1f/a\n/b__DSH_REMOTE_PATH_END__'),
    { shell: '', path: '' },
  )
})

test('detectRemoteUserPath degrades cleanly on errors and non-zero exits', async () => {
  assert.deepEqual(
    await detectRemoteUserPath(async () => ({ code: 1, stdout: '', stderr: 'boom' })),
    { shell: '', path: '' },
  )
  assert.deepEqual(
    await detectRemoteUserPath(async () => { throw new Error('timeout') }),
    { shell: '', path: '' },
  )
  assert.deepEqual(
    await detectRemoteUserPath(async () => ({
      code: 0,
      stdout: '__DSH_REMOTE_PATH_START__zsh\x1f/opt/homebrew/bin:/usr/bin__DSH_REMOTE_PATH_END__',
    })),
    { shell: 'zsh', path: '/opt/homebrew/bin:/usr/bin' },
  )
})

test('wrapRemoteExecPath wraps POSIX commands and respects platform, env.PATH, and non-POSIX shells', () => {
  const wrapped = wrapRemoteExecPath('command -v conda', '/home/u/miniconda3/bin:/usr/bin', {
    platform: 'posix',
    remoteShell: 'bash',
  })
  assert.equal(wrapped, `export PATH='/home/u/miniconda3/bin:/usr/bin'"\${PATH:+:\$PATH}"; command -v conda`)

  // Windows, explicit env.PATH, and fish/csh/tcsh are left untouched.
  assert.equal(wrapRemoteExecPath('dir', '/usr/bin', { platform: 'windows' }), 'dir')
  assert.equal(
    wrapRemoteExecPath('command -v conda', '/home/u/bin', { platform: 'posix', env: { PATH: '/custom' } }),
    'command -v conda',
  )
  assert.equal(
    wrapRemoteExecPath('command -v conda', '/home/u/bin', { platform: 'posix', remoteShell: 'fish' }),
    'command -v conda',
  )
  assert.equal(
    wrapRemoteExecPath('command -v conda', '/home/u/bin', { platform: 'posix', remoteShell: 'tcsh' }),
    'command -v conda',
  )
})

test('SshPool.detectUserPath caches per target and resets on setTarget', async () => {
  const pool = new SshPool({ host: 'a.example', port: 22, username: 'dev', commandTimeoutMs: 5000 })
  let probes = 0
  pool.platform = 'posix'
  pool._execRaw = async (cmd) => {
    if (cmd === REMOTE_USER_PATH_PROBE) {
      probes += 1
      return { code: 0, stdout: '__DSH_REMOTE_PATH_START__bash\x1f/home/dev/.local/bin:/usr/bin__DSH_REMOTE_PATH_END__', stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }

  const first = await pool.detectUserPath()
  const second = await pool.detectUserPath()
  assert.equal(probes, 1)
  assert.deepEqual(first, { shell: 'bash', path: '/home/dev/.local/bin:/usr/bin' })
  assert.deepEqual(second, first)

  // Target switch clears the cached PATH so the next host is probed fresh.
  pool.setTarget({ host: 'b.example' })
  assert.equal(pool.remoteUserPath, '')
  assert.equal(pool.remoteUserShell, '')
  pool.platform = 'posix'
  await pool.detectUserPath()
  assert.equal(probes, 2)
})

test('end-to-end on POSIX bash: Ubuntu-style interactive-only ~/.bashrc PATH is inherited by rw_exec', { skip: process.platform === 'win32' }, () => {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-592-'))
  try {
    const toolDir = path.join(tmpHome, 'miniconda3', 'condabin')
    mkdirSync(toolDir, { recursive: true })
    const fakeConda = path.join(toolDir, 'fake-conda')
    writeFileSync(fakeConda, '#!/bin/sh\necho ok\n')
    chmodSync(fakeConda, 0o755)

    // Reproduce Ubuntu 22.04 default ~/.bashrc: returns early when non-interactive,
    // and prints a noisy banner when interactive.
    writeFileSync(path.join(tmpHome, '.profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
    writeFileSync(path.join(tmpHome, '.bashrc'), [
      'case $- in',
      '  *i*) ;;',
      '    *) return;;',
      'esac',
      'echo "interactive banner noise"',
      `export PATH="${toolDir}:$PATH"`,
    ].join('\n') + '\n')

    const env = { HOME: tmpHome, SHELL: '/bin/bash', PATH: '/usr/bin:/bin' }

    // Baseline: non-interactive login shell (bash -lc) misses fake-conda (reproducing #592).
    assert.throws(() => execFileSync('/bin/bash', ['-lc', 'command -v fake-conda'], { env, stdio: 'pipe' }))

    // Probe captures the interactive-login PATH cleanly despite banner noise.
    const probeOut = execFileSync('/bin/sh', ['-c', REMOTE_USER_PATH_PROBE], { env, encoding: 'utf8' })
    const probed = parseRemoteUserPathProbe(probeOut)
    assert.equal(probed.shell, 'bash')
    assert.ok(probed.path.includes(toolDir), `expected ${toolDir} in probed PATH: ${probed.path}`)

    // Wrapped non-interactive command now finds fake-conda with clean stdout (no banner).
    const wrapped = wrapRemoteExecPath('command -v fake-conda', probed.path, {
      platform: 'posix',
      remoteShell: probed.shell,
    })
    const out = execFileSync('/bin/sh', ['-c', wrapped], { env, encoding: 'utf8' }).trim()
    assert.equal(out, fakeConda)
  } finally {
    rmSync(tmpHome, { recursive: true, force: true })
  }
})
