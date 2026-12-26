// Issue #597: detect-platform must reject shell metacharacters in config.shell
// and safely quote gitBashPath for PowerShell, POSIX sh, and cmd.exe.
import test from 'node:test'
import assert from 'node:assert/strict'
import { bashStdinCommand, detectPlatform } from '../lib/detect-platform.js'

test('#597: bashStdinCommand uses single quotes for PowerShell paths with $ or backticks, quotePosix for sh, and rejects cmd metacharacters', () => {
  assert.equal(
    bashStdinCommand('C:\\Users\\dev$1\\AppData\\Local\\Programs\\Git\\bin\\bash.exe', 'powershell'),
    "& 'C:\\Users\\dev$1\\AppData\\Local\\Programs\\Git\\bin\\bash.exe' -s",
  )
  assert.equal(
    bashStdinCommand('/opt/my $(id)/bash', 'sh'),
    "'/opt/my $(id)/bash' -s",
  )
  assert.throws(() => bashStdinCommand('C:\\Git\\bash.exe" & calc.exe & "', 'cmd'), /unsafe Windows shell path/)
})

test('#597: resolveGitBashWindows ignores config.shell containing cmd.exe injection metacharacters', async () => {
  const seen = []
  const run = async (cmd) => {
    seen.push(cmd)
    if (cmd === 'uname -s') return { code: 1, stdout: '', stderr: '' }
    if (cmd === 'cmd /c "ver"') return { code: 0, stdout: 'Microsoft Windows [Version 10.0]', stderr: '' }
    if (cmd === 'echo $PSVersionTable.PSVersion.Major') return { code: 0, stdout: '$PSVersionTable.PSVersion.Major', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }
  await detectPlatform(run, { shell: 'C:\\x" & whoami & "' })
  assert.ok(!seen.some((c) => c.includes('whoami')), `must not probe injected config.shell: ${JSON.stringify(seen)}`)
})

test('#597: resolveGitBashPosixDefault uses single quotes instead of JSON double quotes for command -v', async () => {
  const seen = []
  const run = async (cmd) => {
    seen.push(cmd)
    if (cmd === 'uname -s') return { code: 0, stdout: 'MINGW64_NT-10.0', stderr: '' }
    if (cmd === 'echo $0') return { code: 0, stdout: 'bash\n', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }
  await detectPlatform(run, { shell: '/opt/$(id)/bash' })
  const probe = seen.find((c) => c.startsWith('command -v '))
  assert.equal(probe, "command -v '/opt/$(id)/bash'")
})
