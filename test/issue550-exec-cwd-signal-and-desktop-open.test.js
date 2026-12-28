// Issue #550: wrapRemoteExecCwd for Windows cmd/PowerShell/Git Bash,
// rw_dsh_install AbortSignal forwarding, and openLocalPath / runPick Linux handling.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { POWERSHELL_WORKER_SCRIPT } from '../lib/powershell-session.js'
import { wrapRemoteExecCwd } from '../lib/paths.js'
import { startFakeSsh } from './harness/fake-ssh.js'
import { createHost, machine } from './harness/plugin-host.js'

test('#550: wrapRemoteExecCwd formats cwd for Windows cmd, PowerShell, persistentPowerShell, Git Bash, and POSIX', () => {
  assert.equal(
    wrapRemoteExecCwd('dir', 'C:\\Users\\dev\\my proj', { platform: 'windows', gitBashPath: '', defaultShell: 'cmd' }),
    'cd /d "C:\\Users\\dev\\my proj" && dir',
  )
  assert.equal(
    wrapRemoteExecCwd('Get-Location', "C:\\Users\\o'connor\\proj", { platform: 'windows', gitBashPath: '', defaultShell: 'powershell' }),
    "Set-Location -LiteralPath 'C:\\Users\\o''connor\\proj' -ErrorAction Stop; Get-Location",
  )
  // persistentPowerShell takes precedence over gitBashPath on OpenSSH Windows remotes.
  assert.equal(
    wrapRemoteExecCwd('pwd', 'C:\\Users\\dev\\proj', { platform: 'windows', gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe', defaultShell: 'cmd', persistentPowerShell: true }),
    "Set-Location -LiteralPath 'C:\\Users\\dev\\proj' -ErrorAction Stop; pwd",
  )
  assert.equal(
    wrapRemoteExecCwd('ls', 'C:\\Users\\dev\\proj', { platform: 'windows', gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe', defaultShell: 'cmd', persistentPowerShell: false }),
    "cd '/c/Users/dev/proj' && ls",
  )
  assert.equal(
    wrapRemoteExecCwd('ls', '/srv/my proj', { platform: 'posix' }),
    "cd '/srv/my proj' && ls",
  )
})

test('#550: rw_dsh_install forwards exec.signal and fails with [cancelled] when aborted', async (t) => {
  const ac = new AbortController()
  let host, abortTimer
  const ssh = await startFakeSsh({
    onExec(cmd) {
      if (!cmd.includes('command -v dsh')) return null
      // A slow handshake must not turn this into a pre-aborted call.
      abortTimer = setTimeout(() => ac.abort(), 150)
      return { stdout: '', code: 0, delayMs: 5000 }
    },
  })
  t.after(async () => {
    clearTimeout(abortTimer)
    try { await host?.dispose() } finally { await ssh.close() }
  })
  const m = machine({ id: 'm1', host: '127.0.0.1', port: ssh.port, username: 'root', password: 'pw', hostKeyMode: 'off' })
  // The mirror binds the session. Setting currentId would also start an
  // unrelated SSH restore that can reconnect while the listener shuts down.
  host = await createHost({ machines: [m] })

  const mirror = path.join(host.root, `127.0.0.1-root-${ssh.port}`, 'proj')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: ssh.port, username: 'root', remotePath: '/srv/proj',
  }))

  await assert.rejects(
    () => host.tool('rw_dsh_install').execute({ probeOnly: true }, {
      agent: { session: { id: 's1', header: { cwd: mirror } } },
      signal: ac.signal,
    }),
    /rw_dsh_install \[cancelled\]/,
  )
  assert.ok(ssh.execLog.some(cmd => cmd.includes('command -v dsh')))
})

test('#550: openLocalPath reports non-zero xdg-open exit as failure and runPick treats Linux zenity exit 1 as cancelled', { skip: process.platform !== 'linux' }, async (t) => {
  const binDir = path.join(tmpdir(), `dsh-550-bin-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(binDir, { recursive: true })
  const xdg = path.join(binDir, 'xdg-open')
  writeFileSync(xdg, '#!/bin/sh\necho "no display" >&2\nexit 3\n')
  chmodSync(xdg, 0o755)
  const zenity = path.join(binDir, 'zenity')
  writeFileSync(zenity, '#!/bin/sh\nexit 1\n')
  chmodSync(zenity, 0o755)

  const prevPath = process.env.PATH
  const prevNoDialog = process.env.DSH_REMOTE_NO_NATIVE_DIALOG
  process.env.PATH = `${binDir}:${prevPath || ''}`
  delete process.env.DSH_REMOTE_NO_NATIVE_DIALOG
  const host = await createHost({ machines: [], currentId: null })
  t.after(async () => {
    process.env.PATH = prevPath
    if (prevNoDialog !== undefined) process.env.DSH_REMOTE_NO_NATIVE_DIALOG = prevNoDialog
    await host.dispose()
    rmSync(binDir, { recursive: true, force: true })
  })

  // /dsh-remote/audit action=open calls openLocalPath -> xdg-open exits 3 -> must NOT return ok:true.
  const openRes = await host.call('/dsh-remote/audit', { body: { action: 'open' } })
  assert.equal(openRes.status, 500)
  assert.equal(openRes.json.ok, false)

  // /dsh-remote/local-pick -> zenity exits 1 with empty stderr -> must return { cancelled: true } (200), not 500.
  const pickRes = await host.call('/dsh-remote/local-pick', { body: {} })
  assert.equal(pickRes.status, 200)
  assert.equal(pickRes.json.cancelled, true)
})

test('#550: the PowerShell worker applies a compound cwd command and stops on a failed directory change', (t) => {
  const cwd = path.join(tmpdir(), "dsh worker's " + process.pid + '-' + Date.now())
  mkdirSync(cwd)
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const command = (dir, script) => wrapRemoteExecCwd(script, dir, { platform: 'windows', persistentPowerShell: true })
  const jobs = [
    { id: 1, command: command(cwd, '(Get-Location).Path') },
    { id: 2, command: command(path.join(cwd, 'missing'), "Write-Output 'wrong-directory'") },
    { id: 3, command: "Get-Item -LiteralPath 'missing-文件-628' -ErrorAction Continue" },
    { id: 4, command: "Write-Output '中文路径'" },
  ]
  const worker = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(POWERSHELL_WORKER_SCRIPT, 'utf16le').toString('base64')], {
    input: jobs.map(job => JSON.stringify(job)).join('\n') + '\n', encoding: 'utf8', timeout: 15000,
  })
  if (worker.error?.code === 'ENOENT') return t.skip('pwsh unavailable')
  assert.equal(worker.status, 0, worker.stderr)
  const results = [...worker.stdout.matchAll(/__DSH_PWSH_RESULT__([A-Za-z0-9+/=]+)/g)].map(m => JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')))
  assert.equal(results.length, 4)
  assert.equal(results[2].code, 1)
  assert.equal(results[3].code, 0)
  assert.equal(results[3].stdout.trim(), '中文路径')
  assert.equal(results[0].code, 0)
  assert.equal(path.basename(results[0].stdout.trim()), path.basename(cwd))
  assert.notEqual(results[1].code, 0)
  assert.doesNotMatch(results[1].stdout, /wrong-directory/)
})
