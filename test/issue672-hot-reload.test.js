import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('#672: warm native SSH and SFTP reconnect twice after real ESM and CJS cache eviction', () => {
  execFileSync(process.execPath, ['--expose-internals', '--input-type=module', '-e', `
    import { verifyHotSsh } from './scripts/verify-ssh-hot-reload.mjs'
    await verifyHotSsh(process.cwd(), () => {})
  `], { cwd: fileURLToPath(new URL('../', import.meta.url)), timeout: 30000 })
})
