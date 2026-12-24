// Issue #555: rw_memory_export remote .dsh/ mkdir, tools/result relative/mirror
// path resolution & throttle gating, and autoPush suppression during rw_sync.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { startFakeSsh } from './harness/fake-ssh.js'
import { createHost, machine } from './harness/plugin-host.js'

test('#555: rw_memory_export creates remote .dsh/ directory when absent', async (t) => {
  const ssh = await startFakeSsh({
    fs: {
      '/srv/proj-no-dsh/README.md': 'hello\n',
    },
  })
  t.after(() => ssh.close())
  assert.equal(ssh.fs.get('/srv/proj-no-dsh/.dsh'), undefined)

  const m = machine({ id: 'm1', host: '127.0.0.1', port: ssh.port, username: 'root', password: 'pw', hostKeyMode: 'off' })
  const host = await createHost({
    machines: [m],
    currentId: m.id,
    services: { llm: { createUserMessage: (content) => ({ role: 'user', content }) } },
  })
  t.after(() => host.dispose())

  const mirror = path.join(host.root, `127.0.0.1-root-${ssh.port}`, 'proj-no-dsh')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: ssh.port, username: 'root', remotePath: '/srv/proj-no-dsh',
  }))
  const exec = { agent: { id: 'a1', session: { id: 's1', header: { cwd: mirror } } } }

  await host.tool('rw_memory_write').execute({
    scope: 'project',
    title: 'build tip',
    content: 'run make all',
  }, exec)

  const exported = await host.tool('rw_memory_export').execute({}, exec)
  assert.match(exported.text, /Exported 1 project memories/)
  const remoteEntry = ssh.fs.get('/srv/proj-no-dsh/.dsh/MEMORY.md')
  assert.ok(remoteEntry && remoteEntry.type === 'file', 'remote .dsh/MEMORY.md must be created')
  assert.match(remoteEntry.content.toString('utf8'), /run make all/)
})

test('#555: tools/result dynamic instruction injection resolves relative & mirror paths and does not burn throttle on root files', async (t) => {
  const ssh = await startFakeSsh({
    fs: {
      '/srv/proj-instr/root.txt': 'root\n',
      '/srv/proj-instr/sub/AGENTS.md': 'Always use strict mode.\n',
      '/srv/proj-instr/sub/file.ts': 'export const x = 1\n',
    },
  })
  t.after(() => ssh.close())

  const m = machine({ id: 'm1', host: '127.0.0.1', port: ssh.port, username: 'root', password: 'pw', hostKeyMode: 'off' })
  const host = await createHost({
    machines: [m],
    currentId: m.id,
    services: { llm: { createUserMessage: (content) => ({ role: 'user', content }) } },
  })
  t.after(() => host.dispose())

  const mirror = path.join(host.root, `127.0.0.1-root-${ssh.port}`, 'proj-instr')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: ssh.port, username: 'root', remotePath: '/srv/proj-instr',
  }))

  const pushed = []
  const agent = {
    id: 'a-dyn',
    session: { id: 's-dyn', header: { cwd: mirror } },
    inbox: { prepend: (_slot, msg) => pushed.push(msg) },
  }
  const listeners = host.listeners.get('tools/result') || []
  assert.ok(listeners.length > 0, 'tools/result listener must be registered')

  // 1) Touching a root-level file has no descendant dirs and must NOT burn the 30s throttle.
  for (const fn of listeners) {
    await fn({}, { agent, name: 'rw_read_file', arguments: { path: 'root.txt' } })
  }
  assert.equal(pushed.length, 0)

  // 2) Immediately touching a workspace-relative path under sub/ must inject sub/AGENTS.md.
  for (const fn of listeners) {
    await fn({}, { agent, name: 'rw_read_file', arguments: { path: 'sub/file.ts' } })
  }
  assert.equal(pushed.length, 1, 'relative path touch must resolve under workspace and inject sub/AGENTS.md')
  assert.match(JSON.stringify(pushed[0]), /Always use strict mode/)
})

test('#555: rw_sync suppresses autoPush watcher events during download', async () => {
  const src = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  assert.match(src, /const suppressAutoPush = async \(localDir\)/)
  assert.match(src, /await suppressAutoPush\(local\)/)
  assert.match(src, /if \(\(autoPushSuppressed\.get\(key\) \|\| 0\) > 0\) return/)
})
