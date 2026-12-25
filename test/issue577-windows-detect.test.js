// Issue #577 (part 1/2) — Windows platform detection behind a PowerShell DefaultShell.
//
// The audit found three probe defects in lib/detect-platform.js:
//   · shell:'native' returned before detectWindowsDefaultShell(), so downstream
//     (lib/main.js rw_exec -> wrapRemoteExecCwd) fell back to defaultShell 'cmd'
//     and prefixed every command with the cmd.exe form 'cd /d "…" && …', which a
//     PowerShell DefaultShell cannot parse — every rw_exec failed.
//   · the Git Bash probes were cmd.exe-shaped even on PowerShell hosts: the
//     'if exist … (echo Y) else (echo N)' parentheses are parsed by PowerShell
//     itself, '%LOCALAPPDATA%' is never expanded there, and 'cmd /c where bash'
//     was trusted without an exit-code check, so a PowerShell profile banner on
//     stdout became the resolved "Git Bash path".
//
// These tests pin the fixed probes on fake PowerShell hosts and keep the
// historical cmd.exe probes pinned as a regression guard.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { bashStdinCommand, detectPlatform } from '../lib/detect-platform.js'
import { wrapRemoteExecCwd } from '../lib/paths.js'
import { SshPool } from '../lib/pool.js'

// A PowerShell profile prints a banner ahead of EVERY answer on stdout.
const PS_BANNER = 'Windows PowerShell\r\n'
const LOCALAPPDATA = 'C:\\Users\\x\\AppData\\Local'
const LOCAL_BASH = LOCALAPPDATA + '\\Programs\\Git\\bin\\bash.exe'
const PROGRAM_FILES_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const MINGW = 'MINGW64_NT-10.0-26300.9974'

/** A Windows host whose sshd DefaultShell is PowerShell. Answers mirror what
 *  that shell really prints, including the profile banner on stdout. */
function powershellHost({ uname = MINGW, existing = [], whereBash = null } = {}) {
  const seen = []
  const present = new Set(existing)
  const run = async (cmd) => {
    seen.push(cmd)
    if (cmd === 'uname -s') {
      return uname
        ? { code: 0, stdout: uname + '\r\n', stderr: '' }
        : { code: 127, stdout: '', stderr: "'uname' is not recognized as an internal or external command\r\n" }
    }
    // PowerShell expands $0 to nothing, though a profile banner may still precede stdout.
    if (cmd === 'echo $0') return { code: 0, stdout: PS_BANNER + '\r\n', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.22631.4602]\r\n', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') return { code: 0, stdout: PS_BANNER + '7\r\n', stderr: '' }
    if (cmd === 'cmd /c where bash') {
      return whereBash || { code: 1, stdout: PS_BANNER, stderr: 'INFO: Could not find files for the given pattern(s).\r\n' }
    }
    if (cmd === '$env:LOCALAPPDATA') return { code: 0, stdout: PS_BANNER + LOCALAPPDATA + '\r\n', stderr: '' }
    if (cmd.startsWith("Test-Path -LiteralPath '")) {
      // Undo the single-quote doubling the detector uses for PowerShell strings.
      const probed = cmd.slice("Test-Path -LiteralPath '".length, -1).replace(/''/g, "'")
      return { code: 0, stdout: PS_BANNER + (present.has(probed) ? 'True' : 'False') + '\r\n', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
  return { run, seen }
}

/** A Windows host whose sshd DefaultShell is cmd.exe (the historical path). */
function cmdHost({ existing = [], whereBash = null } = {}) {
  const seen = []
  const present = new Set(existing)
  const run = async (cmd) => {
    seen.push(cmd)
    if (cmd === 'uname -s') return { code: 0, stdout: MINGW + '\r\n', stderr: '' }
    if (cmd === 'echo $0') return { code: 0, stdout: '$0\r\n', stderr: '' } // cmd.exe echoes it literally
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') {
      return { code: 0, stdout: '$PSVersionTable.PSVersion.Major\r\n', stderr: '' }
    }
    if (cmd === 'cmd /c where bash') {
      return whereBash || { code: 1, stdout: '', stderr: 'INFO: Could not find files for the given pattern(s).\r\n' }
    }
    const ifExist = /^cmd \/c if exist "(.*)" \(echo Y\) else \(echo N\)$/.exec(cmd)
    if (ifExist) return { code: 0, stdout: present.has(ifExist[1]) ? 'Y\r\n' : 'N\r\n', stderr: '' }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
  return { run, seen }
}

// ── shell:'native' must still report the default shell (#577 defect 1) ─────

test('shell:native on a PowerShell host reports defaultShell so rw_exec composes PowerShell cwd', async () => {
  const { run, seen } = powershellHost()
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: 'native' })
  assert.equal(r.platform, 'windows')
  assert.equal(r.shellMode, 'native')
  assert.equal(r.gitBashPath, '')
  assert.equal(r.defaultShell, 'powershell', 'the default shell must be probed before the native early-return')
  assert.ok(seen.includes('echo $PSVersionTable.PSVersion.Major'), 'a native host still pays for the default-shell probe')
  // Exactly what lib/main.js rw_exec does with a detected pool; before the fix
  // defaultShell was missing -> 'cmd' -> 'cd /d "…" && dir' (a ParserError).
  const full = wrapRemoteExecCwd('dir', 'C:\\Users\\x\\my proj', r)
  assert.equal(full, "Set-Location -LiteralPath 'C:\\Users\\x\\my proj' -ErrorAction Stop; dir")
  // ...and no Git Bash wrapper probe is spent on a native host.
  assert.equal(seen.some((c) => c.startsWith('Test-Path') || c.startsWith('cmd /c if exist') || c === 'cmd /c where bash'), false)
})

test('shell:native on a cmd.exe host still gets the cmd.exe cwd form', async () => {
  const { run } = cmdHost()
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: 'native' })
  assert.equal(r.shellMode, 'native')
  assert.equal(r.defaultShell, 'cmd')
  assert.equal(wrapRemoteExecCwd('dir', 'C:\\work', r), 'cd /d "C:\\work" && dir')
})

// ── the PowerShell probes themselves (#577 defect 2) ───────────────────────

test('a configured Git Bash path is probed with Test-Path on a PowerShell host', async () => {
  const custom = 'D:\\tools\\git\\bin\\bash.exe'
  const { run, seen } = powershellHost({ existing: [custom] })
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: custom })
  assert.equal(r.shellMode, 'git-bash')
  assert.equal(r.gitBashPath, custom)
  assert.equal(r.defaultShell, 'powershell')
  assert.ok(seen.includes("Test-Path -LiteralPath '" + custom + "'"), 'PowerShell needs its own existence probe')
  assert.equal(seen.some((c) => c.startsWith('cmd /c if exist')), false, 'PowerShell must not parse the cmd.exe parentheses form')
  assert.equal(bashStdinCommand(r.gitBashPath, r.defaultShell), '& "' + custom + '" -s')
})

test("a configured path containing a single quote is escaped for Test-Path", async () => {
  const custom = "C:\\tools\\git's bash\\bash.exe"
  const { run, seen } = powershellHost({ existing: [custom] })
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: custom })
  assert.equal(r.gitBashPath, custom)
  assert.ok(seen.includes("Test-Path -LiteralPath 'C:\\tools\\git''s bash\\bash.exe'"))
})

test('the %LOCALAPPDATA% candidate is expanded through PowerShell before it is probed', async () => {
  const { run, seen } = powershellHost({ existing: [LOCAL_BASH] })
  const r = await detectPlatform(run, { commandTimeoutMs: 1000 })
  assert.equal(r.shellMode, 'git-bash')
  assert.equal(r.gitBashPath, LOCAL_BASH, 'a literal %LOCALAPPDATA% path cannot be exec-ed by PowerShell')
  assert.ok(seen.includes('$env:LOCALAPPDATA'), 'the variable is expanded by the shell that owns it')
  assert.ok(seen.includes("Test-Path -LiteralPath '" + LOCAL_BASH + "'"))
})

test('a profile banner on where-bash stdout is never taken as the Git Bash path', async () => {
  // A banner line FIRST, the real path second: taking the first line used to
  // resolve gitBashPath to 'Windows PowerShell'.
  const withPath = powershellHost({ whereBash: { code: 0, stdout: PS_BANNER + PROGRAM_FILES_BASH + '\r\n', stderr: '' } })
  const pathResult = await detectPlatform(withPath.run, { commandTimeoutMs: 1000 })
  assert.equal(pathResult.gitBashPath, PROGRAM_FILES_BASH)
  assert.equal(pathResult.defaultShell, 'powershell')

  // A failed where leaves only the banner: the answer must be "not found",
  // never banner text accepted as a path (which also skipped the fallbacks).
  const failed = powershellHost({ whereBash: { code: 1, stdout: PS_BANNER, stderr: '' } })
  const failedResult = await detectPlatform(failed.run, { commandTimeoutMs: 1000 })
  assert.equal(failedResult.shellMode, 'git-bash')
  assert.equal(failedResult.gitBashPath, '', 'a failed probe must fall through to the candidate list')
  assert.notEqual(failedResult.gitBashPath, 'Windows PowerShell')
})

// ── the default shell is also probed through the ver fallback ──────────────

test('the default shell is detected through the ver fallback too (no uname on PATH)', async () => {
  const { run } = powershellHost({ uname: '' })
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: 'native' })
  assert.equal(r.platform, 'windows')
  assert.equal(r.defaultShell, 'powershell')
  assert.equal(wrapRemoteExecCwd('pwd', 'C:\\work', r), "Set-Location -LiteralPath 'C:\\work' -ErrorAction Stop; pwd")
})

// ── the historical cmd.exe probes stay untouched ──────────────────────────

test('cmd.exe hosts keep the if-exist and %LOCALAPPDATA% probes', async () => {
  const { run, seen } = cmdHost({ whereBash: { code: 0, stdout: PROGRAM_FILES_BASH + '\r\n', stderr: '' } })
  const r = await detectPlatform(run, { commandTimeoutMs: 1000 })
  assert.equal(r.gitBashPath, PROGRAM_FILES_BASH)
  assert.equal(r.defaultShell, 'cmd')
  assert.ok(seen.includes('cmd /c where bash'))
  assert.equal(seen.some((c) => c.startsWith('Test-Path')), false, 'a cmd.exe host does not need PowerShell probes')
  assert.equal(seen.includes('$env:LOCALAPPDATA'), false)

  const viaCandidate = cmdHost({ existing: ['%LOCALAPPDATA%\\Programs\\Git\\bin\\bash.exe'] })
  const candidateResult = await detectPlatform(viaCandidate.run, { commandTimeoutMs: 1000 })
  assert.equal(candidateResult.gitBashPath, '%LOCALAPPDATA%\\Programs\\Git\\bin\\bash.exe',
    'cmd.exe expands %LOCALAPPDATA% itself, so the historical candidate form is kept')
})

// ── backend integration: the value the cwd wrapper actually reads ─────────

test('SshPool with shell:native on a PowerShell host exposes defaultShell powershell', async () => {
  const pool = new SshPool({
    host: 'example.internal', port: 22, username: 'root', password: '',
    privateKeyPath: '', passphrase: '', workspace: '', shell: 'native',
    commandTimeoutMs: 3000, connectTimeoutMs: 5000, maxOutputChars: 100000,
    maxFileBytes: 1000000, hostKeyMode: 'off', useAgent: false,
    keyboardInteractive: false, encoding: 'utf-8',
  })
  const { run } = powershellHost()
  const sent = []
  pool._execRaw = async (cmd) => { sent.push(cmd); return run(cmd) }
  try {
    await pool.detect()
    assert.equal(pool.platform, 'windows')
    assert.equal(pool.shellMode, 'native')
    assert.equal(pool.defaultShell, 'powershell', 'the pool falls back to cmd only when detection reports nothing')
    await pool.exec('echo hi')
    assert.equal(sent.at(-1), 'echo hi', 'native mode still sends the raw command, unwrapped')
  } finally {
    pool.close()
  }
})
