import { mkdtempSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { SshPool } from '../../lib/pool.js'
import { runWorker } from '../../lib/studio-worker.js'
import { startDiskWorkspace } from './disk-workspace.js'

export const posix = { skip: process.platform === 'win32', timeout: 60000 }

export async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-')))
  const root = mkdtempSync(join(home, 'checkout '))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  const file = join(root, 'example.c')
  writeFileSync(file, 'int sum(int a) {return a+1;}\nint main() {return sum(1);}\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  const server = await startDiskWorkspace(root, { home })
  const connect = () => new SshPool({ host: '127.0.0.1', port: server.port, username: 'root', password: 'test-only',
    hostKeyMode: 'off', connectTimeoutMs: 8000, commandTimeoutMs: 8000, maxOutputChars: 64 })
  const binding = { pool: connect(), ws: root, bound: true }
  const run = (op, options = {}, scope = 'alpha') => runWorker(binding, scope, { ...options, op })
  t.after(async () => {
    binding.pool.close()
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { root, home, file, run, binding, connect, git, server }
}
