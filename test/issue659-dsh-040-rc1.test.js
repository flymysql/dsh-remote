// Issue #659 & DSH 0.4.0-rc.1 adaptation regression tests:
// - workspaceFiles seam handles WorkspaceFileScope.roots + WorkspaceLocation ({ path, hostId? })
// - explicit hostId / exec-host roots fall through to core natively
// - unrecognized scope shape emits a loud once-only warning
// - host-api resolves v3 Workspace records via registry.environments.mainDirectory()
// - client registers workspace.dialogs.directoryFlow and conversation.session.panel.environment.row
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { installWorkspaceFilesRemote } from '../lib/workspace-files-remote.js'
import { createHostApi } from '../lib/host-api.js'

const MIRROR = {
  mirrorDir: '/local/mirror/proj',
  remotePath: '/srv/proj',
  machine: { host: '10.0.0.9', port: 2222, username: 'deploy' },
}

const WIN_MIRROR = {
  mirrorDir: 'C:/mirror/proj',
  remotePath: '/srv/proj',
  machine: { host: '10.0.0.9', port: 2222, username: 'deploy' },
}

function fakeSftp({ files = {}, listings = {}, real } = {}) {
  const missing = () => Object.assign(new Error('No such file'), { code: 2 })
  const entryOf = (p) => {
    const file = files[p]
    if (!file) throw missing()
    return file
  }
  const attrsOf = (file) => ({
    size: file.dir ? 4096 : Buffer.byteLength(String(file.content ?? '')),
    mtime: file.mtime ?? 1700000000,
    isFile: () => !file.dir,
    isDirectory: () => !!file.dir,
    isSymbolicLink: () => false,
  })
  return {
    async lstat(p) {
      const file = entryOf(p)
      if (file.link) return { size: 0, mtime: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true }
      return attrsOf(file)
    },
    async stat(p) { return attrsOf(entryOf(p)) },
    async realpath(p) { return typeof real === 'function' ? real(p) : p },
    async readdir(p) {
      const list = listings[p]
      if (!list) throw missing()
      return list.map((entry) => ({
        filename: entry.name,
        attrs: { size: entry.size ?? 0, isDirectory: () => !!entry.dir, isSymbolicLink: () => !!entry.link },
      }))
    },
    async readPartial(p, offset, length) {
      const buf = Buffer.from(String(entryOf(p).content ?? ''))
      return buf.subarray(offset, offset + length)
    },
  }
}

class CoreService {
  constructor() { this.coreCalls = [] }
  async read(...args) { this.coreCalls.push(['read', ...args]); return 'core-read' }
  async readBytes(...args) { this.coreCalls.push(['readBytes', ...args]); return 'core-readBytes' }
  async stat(...args) { this.coreCalls.push(['stat', ...args]); return 'core-stat' }
  async list(...args) { this.coreCalls.push(['list', ...args]); return 'core-list' }
  async search(...args) { this.coreCalls.push(['search', ...args]); return 'core-search' }
  changes(...args) { this.coreCalls.push(['changes', ...args]); return 'core-changes' }
}

function mountSeam(service, pool, { binding = MIRROR, bindings = [binding], logger } = {}) {
  const ctx = {
    inject(_names, cb) {
      cb({
        get: (name) => (name === 'workspaceFiles' ? service : undefined),
        effect: (fn) => fn(),
      })
    },
  }
  return installWorkspaceFilesRemote(ctx, {
    resolveBinding: (cwd) => bindings.find(item => item.mirrorDir === cwd),
    poolForMachine: typeof pool === 'function' ? pool : () => pool,
    logger,
  })
}

test('#659: workspaceFiles routes read/readBytes/stat/list/search via DSH 0.4.0 scope.roots + WorkspaceLocation', async () => {
  const sftp = fakeSftp({
    files: {
      '/srv/proj': { dir: true },
      '/srv/proj/src': { dir: true },
      '/srv/proj/src/app.js': { content: 'line1\nline2\n' },
      '/srv/proj/escape': { dir: true, link: true },
    },
    listings: {
      '/srv/proj/src': [{ name: 'app.js', size: 12 }],
    },
    real: (p) => (p === '/srv/proj/escape' ? '/etc' : p),
  })
  const pool = {
    sftp: async () => sftp,
    exec: async (cmd) => ({
      code: 0,
      signal: null,
      stdout: cmd.includes('/srv/proj/src') ? 'app.js\u0000' : 'src/app.js\u0000',
      stderr: '',
    }),
  }
  const service = new CoreService()
  const handle = mountSeam(service, pool)
  const scope = {
    sessionId: 'sess-040',
    roots: [
      { host: { kind: 'local' }, rootDir: '/some/other/folder' },
      { host: { kind: 'local' }, rootDir: MIRROR.mirrorDir },
    ],
  }
  try {
    const readRes = await service.read(scope, { path: `${MIRROR.mirrorDir}/src/app.js` }, { offset: 1, limit: 10 }, new AbortController().signal)
    assert.equal(readRes.absolutePath, '/srv/proj/src/app.js')
    assert.equal(readRes.text, 'line1\nline2')

    const bytesRes = await service.readBytes(scope, { path: `${MIRROR.mirrorDir}/src/app.js` }, {}, new AbortController().signal)
    assert.equal(bytesRes.data.toString('utf8'), 'line1\nline2\n')

    const statRes = await service.stat(scope, { path: `${MIRROR.mirrorDir}/src/app.js` }, new AbortController().signal)
    assert.equal(statRes.absolutePath, '/srv/proj/src/app.js')

    const listRes = await service.list(scope, { path: `${MIRROR.mirrorDir}/src` }, new AbortController().signal)
    assert.equal(listRes.path, 'src')
    assert.deepEqual(listRes.entries.map((e) => e.name), ['app.js'])

    // Symlink escape containment (#578) still holds under 0.4.0 WorkspaceLocation.
    await assert.rejects(
      () => service.list(scope, { path: `${MIRROR.mirrorDir}/escape` }, new AbortController().signal),
      (err) => err && err.code === 'workspace-file/outside-workspace',
    )

    // Subdirectory search under 0.4.0 (scope, location, request, signal).
    const searchRes = await service.search(
      scope,
      { path: `${MIRROR.mirrorDir}/src` },
      { query: 'app' },
      new AbortController().signal,
    )
    assert.deepEqual(searchRes.matches, [{ path: 'app.js', type: 'file' }])

    // Subdirectory search refuses symlink escape outside workspace.
    await assert.rejects(
      () => service.search(scope, { path: `${MIRROR.mirrorDir}/escape` }, { query: 'passwd' }, new AbortController().signal),
      (err) => err && err.code === 'workspace-file/outside-workspace',
    )

    assert.equal(service.coreCalls.length, 0, 'mirror scope must never fall back to core')
  } finally {
    handle.dispose()
  }
})

test('#659: explicit local roots own their files alongside a mirror, including nested roots and byte resources', async (t) => {
  const service = new CoreService()
  const sftp = fakeSftp({ files: {
    '/srv/proj/doc.md': { content: 'doc' },
    '/srv/proj/image.png': { content: 'image' },
    '/tmp/report.txt': { content: 'report' },
  } })
  let opened = 0
  const handle = mountSeam(service, { sftp: async () => { opened++; return sftp } })
  t.after(() => handle.dispose())
  const scope = { roots: ['/local', MIRROR.mirrorDir, '/local/mirror/proj/local-only']
    .map(rootDir => ({ host: { kind: 'local' }, rootDir })) }
  const dir = { path: '/local/mirror/proj/local-only' }
  const file = { path: dir.path + '/notes.md' }
  assert.equal(await service.stat(scope, { path: '/local/other.txt' }), 'core-stat')
  assert.equal(await service.read(scope, file, {}), 'core-read')
  assert.equal(await service.readBytes(scope, { path: 'image.png' }, { baseFile: file.path }), 'core-readBytes')
  assert.equal(await service.list(scope, dir), 'core-list')
  assert.equal(await service.search(scope, dir, { query: 'notes' }), 'core-search')
  assert.equal(await service.stat(scope, { path: '/local/mirror/proj/src/../local-only/a' }), 'core-stat')
  assert.equal(opened, 0)
  const bytes = await service.readBytes(scope, { path: 'image.png' }, { baseFile: MIRROR.mirrorDir + '/doc.md' })
  assert.equal(bytes.data.toString(), 'image')
  assert.equal((await service.read(scope, { path: '/tmp/report.txt' }, {})).text, 'report')
})

test('#659: absolute remote paths and base files select the correct mirror without guessing between hosts', async (t) => {
  const service = new CoreService()
  const bindings = [MIRROR, { mirrorDir: '/second', remotePath: '/srv/second', machine: { host: 'second' } }]
  const sftp = fakeSftp({ files: {
    '/srv/second/doc.md': { content: 'doc' },
    '/srv/second/image.png': { content: 'image' },
  } })
  const handle = mountSeam(service, machine => {
    assert.equal(machine.host, 'second')
    return { sftp: async () => sftp }
  }, { bindings })
  t.after(() => handle.dispose())
  const scope = { roots: bindings.map(b => ({ host: { kind: 'local' }, rootDir: b.mirrorDir })) }
  const bytes = await service.readBytes(scope, { path: 'image.png' }, { baseFile: '/second/doc.md' })
  assert.equal(bytes.absolutePath, '/srv/second/image.png')
  assert.equal((await service.stat(scope, { path: '/srv/second/doc.md' })).absolutePath, '/srv/second/doc.md')
  assert.equal(await service.stat(scope, { path: '/tmp/ambiguous' }), 'core-stat')
  bindings[1].remotePath = MIRROR.remotePath
  assert.equal(await service.stat(scope, { path: '/srv/proj/doc.md' }), 'core-stat')
})

test('#659: explicit hostId and exec-host roots fall through to DSH core natively', async () => {
  const service = new CoreService()
  const pool = { sftp: async () => { throw new Error('must not touch SSH pool') } }
  const handle = mountSeam(service, pool)
  try {
    // Explicit hostId on WorkspaceLocation belongs to DSH's official exec-host router.
    const scopeLocal = { sessionId: 's1', roots: [{ host: { kind: 'local' }, rootDir: MIRROR.mirrorDir }] }
    const r1 = await service.read(scopeLocal, { path: '/srv/proj/a.txt', hostId: 'ssh-dev' }, {}, new AbortController().signal)
    assert.equal(r1, 'core-read')

    // exec-host root in scope.roots belongs to DSH's official exec-host router.
    const scopeExec = { sessionId: 's2', roots: [{ host: { kind: 'exec-host', id: 'ssh-dev' }, rootDir: MIRROR.mirrorDir }] }
    const r2 = await service.stat(scopeExec, { path: `${MIRROR.mirrorDir}/a.txt` }, new AbortController().signal)
    assert.equal(r2, 'core-stat')

    assert.equal(service.coreCalls.length, 2)
  } finally {
    handle.dispose()
  }
})

test('#659: changes preserves WorkspaceLocation shape when normalizing Windows local fallthrough paths', () => {
  const service = new CoreService()
  const pool = { sftp: async () => fakeSftp() }
  const handle = mountSeam(service, pool, { binding: WIN_MIRROR })
  try {
    const scope = { sessionId: 's-win', roots: [{ host: { kind: 'local' }, rootDir: WIN_MIRROR.mirrorDir }] }
    const out = service.changes(scope, { path: '/D:/outside/file.txt' }, new AbortController().signal)
    assert.equal(out, 'core-changes')
    assert.equal(service.coreCalls.length, 1)
    assert.deepEqual(service.coreCalls[0][2], { path: 'D:/outside/file.txt' })
  } finally {
    handle.dispose()
  }
})

test('#659: unrecognized WorkspaceFileScope emits a loud once-only warning instead of silent fallback', async () => {
  const warnings = []
  const service = new CoreService()
  const pool = { sftp: async () => fakeSftp() }
  const handle = mountSeam(service, pool, { logger: { warn: (msg) => warnings.push(msg) } })
  try {
    const futureScope = { sessionId: 's-future', v5Mounts: ['/srv/proj'] }
    await service.stat(futureScope, { path: '/srv/proj/a.txt' }, new AbortController().signal)
    await service.stat(futureScope, { path: '/srv/proj/b.txt' }, new AbortController().signal)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /unrecognized WorkspaceFileScope/i)
    assert.match(warnings[0], /v5Mounts/)
  } finally {
    handle.dispose()
  }
})

test('DSH 0.4.0 workspace-environment: listWorkspaceMirrors resolves v3 workspaces via environments.mainDirectory()', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'dsh040-hostapi-'))
  const mirrorDir = path.join(tmp, 'mirror-a')
  const sessionsDir = path.join(tmp, 'sessions')
  mkdirSync(mirrorDir, { recursive: true })
  mkdirSync(sessionsDir, { recursive: true })
  try {
    const api = createHostApi({
      workspaceRoot: () => tmp,
      sessionsRoot: () => sessionsDir,
      listRemoteProjects: async () => [{
        dir: mirrorDir,
        machineId: 'm1',
        host: 'dev.example',
        port: 22,
        username: 'opc',
        remotePath: '/srv/app',
      }],
      listMachinesView: async () => ({
        machines: [{ id: 'm1', name: 'dev', host: 'dev.example', port: 22, username: 'opc', recentWorkspaces: [] }],
      }),
      workspaceRegistry: () => ({
        list: () => [{ id: 'ws-v3', title: 'Remote App', defaultEnvironmentId: 'env-1' }],
        environments: {
          mainDirectory: (envId) => (envId === 'env-1' ? mirrorDir : undefined),
        },
      }),
    })
    const mirrors = await api.listWorkspaceMirrors()
    assert.equal(mirrors.length, 1)
    assert.equal(mirrors[0].localMirror, mirrorDir)
    assert.equal(mirrors[0].registered, true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('DSH 0.4.0 client slots: registers workspace.dialogs.directoryFlow and conversation.session.panel.environment.row', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const registered = []
  let loaded = null
  const fakeReact = {
    createElement: () => null,
    useState: () => [0, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
  }
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) { loaded = entry },
      },
      addEventListener() {},
      removeEventListener() {},
      location: { origin: 'http://127.0.0.1:3080', protocol: 'http:' },
    },
    document: { createElement: () => ({ style: {} }), head: { appendChild() {} }, querySelector: () => null },
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(source, sandbox)
  assert.ok(loaded && typeof loaded.factory === 'function', 'client bundle must register via __ModuleLoader__.load')
  const clientMod = loaded.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error(`module not found: ${id}`)
  })
  const slots = {
    inject(_name, cb) { cb(); return () => {} },
    register(decl, comp) {
      registered.push({ name: decl.name, id: decl.id, order: decl.order, comp })
      return () => {}
    },
  }
  const locale = { register() { return () => {} } }
  const ctx = {
    slots,
    locale,
    inject() {},
    effect() {},
    get(name) {
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      return undefined
    },
  }
  clientMod.apply(ctx)
  assert.ok(
    registered.some((r) => r.name === 'workspace.dialogs.directoryFlow' && r.id === 'dsh-remote'),
    'must register DirPicker on DSH 0.4.0 workspace.dialogs.directoryFlow',
  )
  const envRow = registered.find((r) => r.name === 'conversation.session.panel.environment.row')
  assert.ok(envRow, 'must register RemoteEnvironmentRow on conversation.session.panel.environment.row')
  assert.notEqual(envRow.id, 'environment', 'must not collide with DSH core environment row id')
  assert.equal(envRow.id, 'dsh-remote-environment')
})
