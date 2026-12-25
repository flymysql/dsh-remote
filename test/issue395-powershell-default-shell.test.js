// issue #395 — a Windows host whose sshd default shell is PowerShell cannot run
// the Git Bash wrapper the way cmd.exe can: PowerShell reads
//   "C:\gitbash\bin\bash.exe" -s
// as a string expression followed by an unexpected token and fails with a
// ParserError before the remote bash ever starts. PowerShell needs the call
// operator `&`; cmd.exe would read `&` as a command separator, so the wrapper
// has to follow the shell detection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bashStdinCommand, detectPlatform } from '../lib/detect-platform.js'

const BASH = 'C:\\gitbash\\bin\\bash.exe'

test('cmd.exe gets the quoted path as the first token', () => {
  assert.equal(bashStdinCommand(BASH, 'cmd'), `"${BASH}" -s`)
  assert.equal(bashStdinCommand(BASH, ''), `"${BASH}" -s`)
})

test('PowerShell gets the call operator before the quoted path', () => {
  assert.equal(bashStdinCommand(BASH, 'powershell'), `& "${BASH}" -s`)
})

/** A Windows host whose default shell is either PowerShell or cmd.exe. */
function windowsHost({ powershell }) {
  return async (cmd) => {
    if (cmd === 'uname -s') return { code: 1, stdout: '', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.22631.4602]', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') {
      // PowerShell expands the expression; cmd.exe echoes the literal text.
      return { code: 0, stdout: powershell ? '5\r\n' : '$PSVersionTable.PSVersion.Major\r\n', stderr: '' }
    }
    if (cmd.startsWith('cmd /c where bash')) return { code: 0, stdout: BASH + '\r\n', stderr: '' }
    if (cmd.startsWith('cmd /c if exist')) return { code: 0, stdout: 'Y\r\n', stderr: '' }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
}

test('PowerShell as the default shell is reported to the wrapper', async () => {
  const r = await detectPlatform(windowsHost({ powershell: true }), { commandTimeoutMs: 1000 })
  assert.equal(r.platform, 'windows')
  assert.equal(r.shellMode, 'git-bash')
  assert.equal(r.gitBashPath, BASH)
  assert.equal(r.defaultShell, 'powershell')
  assert.equal(bashStdinCommand(r.gitBashPath, r.defaultShell), `& "${BASH}" -s`)
})

test('cmd.exe as the default shell keeps the original wrapper', async () => {
  const r = await detectPlatform(windowsHost({ powershell: false }), { commandTimeoutMs: 1000 })
  assert.equal(r.platform, 'windows')
  assert.equal(r.shellMode, 'git-bash')
  assert.equal(r.defaultShell, 'cmd')
  assert.equal(bashStdinCommand(r.gitBashPath, r.defaultShell), `"${BASH}" -s`)
})

test('native shell mode reports the default shell but probes no Git Bash wrapper', async () => {
  const seen = []
  const run = async (cmd) => {
    seen.push(cmd)
    if (cmd === 'uname -s') return { code: 1, stdout: '', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.22631.4602]', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') return { code: 0, stdout: '7\r\n', stderr: '' }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: 'native' })
  assert.equal(r.shellMode, 'native')
  assert.equal(r.gitBashPath, '')
  // Issue #577: the cwd wrapper needs the shell even when no Git Bash wrapper
  // is used (a PowerShell host cannot run 'cd /d …'), so the default shell IS
  // probed for shell:'native'.
  assert.equal(r.defaultShell, 'powershell')
  assert.equal(seen.some((c) => c.includes('where bash') || c.includes('if exist')), false,
    'a native host still pays no Git Bash wrapper probe')
})

test('a configured bash path is resolved through the same default-shell probe', async () => {
  const custom = 'D:\\tools\\bash.exe'
  const run = async (cmd) => {
    if (cmd === 'uname -s') return { code: 1, stdout: '', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.22631.4602]', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') return { code: 0, stdout: '7\r\n', stderr: '' }
    // Issue #577: a PowerShell default shell probes with Test-Path -LiteralPath,
    // never with the cmd.exe parenthesized if-exist form PowerShell misparses.
    if (cmd === "Test-Path -LiteralPath '" + custom + "'") return { code: 0, stdout: 'True\r\n', stderr: '' }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
  const r = await detectPlatform(run, { commandTimeoutMs: 1000, shell: custom })
  assert.equal(r.gitBashPath, custom)
  assert.equal(r.defaultShell, 'powershell')
  assert.equal(bashStdinCommand(r.gitBashPath, r.defaultShell), '& "' + custom + '" -s')
})

test('a PowerShell profile banner does not hide the version line', async () => {
  const bash = 'C:' + String.fromCharCode(92) + 'gitbash' + String.fromCharCode(92) + 'bin' + String.fromCharCode(92) + 'bash.exe'
  const run = async (cmd) => {
    if (cmd === 'uname -s') return { code: 1, stdout: '', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.22631.4602]', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') return { code: 0, stdout: 'Windows PowerShell\r\n7\r\n', stderr: '' }
    if (cmd.startsWith('cmd /c where bash')) return { code: 0, stdout: bash + '\r\n', stderr: '' }
    return { code: 1, stdout: '', stderr: 'unexpected probe: ' + cmd }
  }
  const r = await detectPlatform(run, { commandTimeoutMs: 1000 })
  assert.equal(r.gitBashPath, bash)
  assert.equal(r.defaultShell, 'powershell', 'the profile banner must not downgrade detection to cmd')
})
