// Issue #646: mkdirRemoteDirs handles Windows UNC paths without mangling the
// server name, and listRemoteCheckouts uses toShellPath() on Windows Git Bash.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirRemoteDirs } from '../lib/paths.js'
import { listRemoteCheckouts } from '../lib/remote-git.js'

test('#646: mkdirRemoteDirs preserves UNC share root and only creates subdirectories', async () => {
  const created = []
  const sftp = { async mkdir(p) { created.push(p) } }
  await mkdirRemoteDirs(sftp, '\\\\fileserver\\share\\proj\\src')
  assert.deepEqual(created, [
    '\\\\fileserver\\share\\proj',
    '\\\\fileserver\\share\\proj\\src',
  ])
})

test('#646: listRemoteCheckouts converts Windows workspace path with toShellPath() for Git Bash find', async () => {
  const cmds = []
  const pool = {
    local: false,
    platform: 'windows',
    gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    config: { persistentPowerShell: false },
    async detect() {},
    async exec(cmd) {
      cmds.push(cmd)
      return { code: 1, stdout: '', stderr: '' }
    },
  }
  await listRemoteCheckouts({ bound: true, pool, ws: 'D:\\Code\\Workspace' })
  const findCmd = cmds.find((c) => c.includes('find . -maxdepth 4 -name .git'))
  assert.ok(findCmd, `expected find command in ${JSON.stringify(cmds)}`)
  assert.ok(findCmd.includes("cd '/d/Code/Workspace'"), `expected Git Bash mount path in ${findCmd}`)
})
