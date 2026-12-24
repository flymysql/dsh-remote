// Issue #578: the workspaceFiles remote seam — a restarted service must be
// wrapped again, `list` must verify the PHYSICAL location (symlink escape),
// a Windows remote without a POSIX shell enumerates over SFTP, a capped find
// fallback still filters, and a cancelled read stops its SFTP chunk loop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installWorkspaceFilesRemote } from '../lib/workspace-files-remote.js'
import { joinRemotePath, normalizeRemotePath } from '../lib/paths.js'

const MIRROR = {
  mirrorDir: 'C:/mirror/proj',
  remotePath: '/srv/proj',
  machine: { host: '10.0.0.9', port: 2222, username: 'deploy' },
}

const toText = (content) => (content === undefined ? '' : String(content))
const toBuffer = (content) => (Buffer.isBuffer(content) ? content : Buffer.from(toText(content)))

function fakeSftp({ files = {}, listings = {}, real } = {}) {
  const missing = () => Object.assign(new Error('No such file'), { code: 2 })
  const entryOf = (p) => {
    const file = files[p]
    if (!file) throw missing()
    return file
  }
  const attrsOf = (file) => ({
    size: file.dir ? 4096 : Buffer.byteLength(toText(file.content)),
    mtime: file.mtime ?? 1700000000,
    isFile: () => !file.dir,
    isDirectory: () => !!file.dir,
    isSymbolicLink: () => false,
  })
  return {
    calls: [],
    async lstat(p) {
      this.calls.push(['lstat', p])
      const file = entryOf(p)
      if (file.link) return { size: 0, mtime: 0, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true }
      return attrsOf(file)
    },
    async stat(p) {
      this.calls.push(['stat', p])
      return attrsOf(entryOf(p))
    },
    async realpath(p) {
      this.calls.push(['realpath', p])
      return typeof real === 'function' ? real(p) : p
    },
    async readdir(p) {
      this.calls.push(['readdir', p])
      const list = listings[p]
      if (!list) throw missing()
      return list.map((entry) => ({
        filename: entry.name,
        attrs: { size: entry.size ?? 0, isDirectory: () => !!entry.dir, isSymbolicLink: () => !!entry.link },
      }))
    },
    async readPartial(p, offset, length) {
      this.calls.push(['readPartial', p, offset, length])
      const file = entryOf(p)
      const buf = toBuffer(file.content)
      return buf.subarray(offset, offset + length)
    },
    async readFile(p) {
      this.calls.push(['readFile', p])
      return toBuffer(entryOf(p).content)
    },
  }
}

class CoreService {
  constructor(config = {}) { this.config = config }
  async read() { throw new Error('core must not serve a mirror scope') }
  async readBytes() { throw new Error('core must not serve a mirror scope') }
  async stat() { throw new Error('core must not serve a mirror scope') }
  async list() { throw new Error('core must not serve a mirror scope') }
  async search() { throw new Error('core must not serve a mirror scope') }
  async changes() { return 'core-changes' }
}

function install(service, pool, binding = MIRROR) {
  const ctx = {
    inject(names, cb) {
      cb({
        get: (name) => (name === 'workspaceFiles' ? service : undefined),
        effect: (fn) => fn(),
      })
    },
  }
  return installWorkspaceFilesRemote(ctx, {
    resolveBinding: (cwd) => (cwd === binding.mirrorDir ? binding : null),
    poolForMachine: () => pool,
  })
}

const scopeOf = (binding = MIRROR) => ({ sessionId: 's1', workspaceRoot: binding.mirrorDir })

class WorkspaceFiles {
  async read() { return 'core' }
  async readBytes() { return 'core' }
  async stat() { return 'core' }
  async list() { return 'core' }
  async changes() { return 'core' }
}

// The inject callback is the seam cordis RE-RUNS when an optional service
// disappears and comes back (a service restart). Its effect disposer runs in
// between, and the pre-fix code treated that disposer as permanent
// unregistration, so the replacement service was never wrapped again.
test('#578: a restarted workspaceFiles service is wrapped again after the effect disposer runs', () => {
  const services = [new WorkspaceFiles(), new WorkspaceFiles()]
  let injected = null
  let effectDisposer = null
  const ctx = { inject(names, cb) { injected = cb } }
  const handle = installWorkspaceFilesRemote(ctx, {
    resolveBinding: (cwd) => (cwd === MIRROR.mirrorDir ? MIRROR : null),
    poolForMachine: () => ({ sftp: async () => fakeSftp() }),
  })
  const injectFor = (service) => {
    effectDisposer = null
    injected({
      get: (name) => (name === 'workspaceFiles' ? service : undefined),
      effect: (fn) => { effectDisposer = fn(); return () => {} },
    })
    return effectDisposer
  }
  try {
    const firstDisposer = injectFor(services[0])
    assert.notEqual(services[0].read, WorkspaceFiles.prototype.read, 'the first service is wrapped')
    firstDisposer()
    assert.equal(services[0].read, WorkspaceFiles.prototype.read, 'the disposer restores the first instance')
    injectFor(services[1])
    assert.notEqual(services[1].read, WorkspaceFiles.prototype.read,
      'a RESTARTED service must be wrapped again (issue #578)')
  } finally {
    handle.dispose()
  }
})

test('#578: list refuses a directory symlink that leaves the workspace', async () => {
  const service = new CoreService()
  const sftp = fakeSftp({
    files: { '/srv/proj': { dir: true }, '/srv/proj/escape': { dir: true, link: true }, '/srv/proj/src': { dir: true } },
    listings: { '/etc': [{ name: 'passwd', size: 10 }], '/srv/proj/src': [{ name: 'app.js', size: 20 }] },
    real: (p) => (p === '/srv/proj/escape' ? '/etc' : p),
  })
  const handle = install(service, { sftp: async () => sftp })
  try {
    await assert.rejects(service.list(scopeOf(), 'escape'), (error) => error.code === 'workspace-file/outside-workspace')
    assert.equal(sftp.calls.some(([op, p]) => op === 'readdir' && p === '/etc'), false,
      'the outside directory is never enumerated')
    const listing = await service.list(scopeOf(), 'src')
    assert.deepEqual(listing.entries, [{ name: 'app.js', type: 'file', size: 20 }])
  } finally {
    handle.dispose()
  }
})

test('#578: a workspace root that is itself a symlink still lists its own tree', async () => {
  const service = new CoreService()
  const sftp = fakeSftp({
    files: { '/srv/proj': { dir: true }, '/srv/proj/sub': { dir: true } },
    listings: { '/srv/proj': [{ name: 'sub', dir: true }], '/srv/proj/sub': [{ name: 'a.txt', size: 2 }] },
    real: (p) => (p.startsWith('/srv/proj') ? '/srv/real' + p.slice('/srv/proj'.length) : p),
  })
  const handle = install(service, { sftp: async () => sftp })
  try {
    assert.deepEqual((await service.list(scopeOf(), 'sub')).entries, [{ name: 'a.txt', type: 'file', size: 2 }])
  } finally {
    handle.dispose()
  }
})

function searchPool({ platform, gitBashPath = '', defaultShell = 'cmd', persistentPowerShell = false, sftp, execResult }) {
  const execCalls = []
  return {
    platform, gitBashPath, defaultShell,
    config: { persistentPowerShell },
    async detect() {},
    async sftp() { return sftp },
    async exec(script, opts = {}) {
      execCalls.push(script)
      return execResult(opts)
    },
    get execCalls() { return execCalls },
  }
}

const WIN_MIRROR = {
  mirrorDir: 'C:/mirror/win-proj',
  remotePath: normalizeRemotePath('C:/srv/proj'),
  machine: { host: '10.0.0.7', port: 22, username: 'builder' },
}
const WIN_ROOT = WIN_MIRROR.remotePath
const WIN_SRC = joinRemotePath(WIN_ROOT, 'src')
const winFiles = {
  [WIN_ROOT]: { dir: true },
  [WIN_SRC]: { dir: true },
  [joinRemotePath(WIN_SRC, 'app.js')]: { content: 'x' },
  [joinRemotePath(WIN_ROOT, 'README.md')]: { content: 'x' },
}
const winListings = {
  [WIN_ROOT]: [{ name: 'README.md', size: 1 }, { name: 'src', dir: true }],
  [WIN_SRC]: [{ name: 'app.js', size: 1 }],
}

test('#578: a Windows remote without a POSIX shell enumerates over SFTP, never with rg/find', async () => {
  const service = new CoreService()
  const sftp = fakeSftp({ files: winFiles, listings: winListings })
  const pool = searchPool({
    platform: 'windows', gitBashPath: '', defaultShell: 'powershell', sftp,
    execResult: () => ({ code: 0, stdout: '', stderr: '' }),
  })
  const handle = install(service, pool, WIN_MIRROR)
  try {
    const result = await service.search(scopeOf(WIN_MIRROR), { query: 'app' })
    assert.deepEqual(result.matches, [{ path: 'src/app.js', type: 'file' }])
    assert.equal(pool.execCalls.length, 0, 'no POSIX script may be sent to cmd.exe/PowerShell')
  } finally {
    handle.dispose()
  }
})

test('#578: persistentPowerShell also enumerates over SFTP instead of the POSIX script', async () => {
  const service = new CoreService()
  const sftp = fakeSftp({ files: winFiles, listings: winListings })
  const pool = searchPool({
    platform: 'windows', gitBashPath: 'C:/git/bash.exe', persistentPowerShell: true, sftp,
    execResult: () => ({ code: 0, stdout: '', stderr: '' }),
  })
  const handle = install(service, pool, WIN_MIRROR)
  try {
    const result = await service.search(scopeOf(WIN_MIRROR), { query: 'app' })
    assert.deepEqual(result.matches, [{ path: 'src/app.js', type: 'file' }])
    assert.equal(pool.execCalls.length, 0, 'the persistent PowerShell runspace cannot parse the POSIX script')
  } finally {
    handle.dispose()
  }
})

test('#578: a Windows remote with Git Bash runs the POSIX script from the mount path', async () => {
  const service = new CoreService()
  const sftp = fakeSftp({ files: winFiles, listings: winListings })
  const pool = searchPool({
    platform: 'windows', gitBashPath: 'C:/git/bash.exe', sftp,
    execResult: () => ({ code: 0, stdout: 'src/app.js', stderr: '' }),
  })
  const handle = install(service, pool, WIN_MIRROR)
  try {
    await service.search(scopeOf(WIN_MIRROR), { query: 'app' })
    assert.ok(pool.execCalls[0].startsWith("cd '/c/srv/proj'"),
      'Git Bash needs the POSIX mount form, not a quoted native backslash path')
  } finally {
    handle.dispose()
  }
})

test('#578: a capped find fallback still filters hidden and excluded entries', async () => {
  const service = new CoreService({ search: { maxEntries: 3 } })
  const sftp = fakeSftp({ files: { '/srv/proj': { dir: true } } })
  const records = ['./keep.txt', './.hidden.txt', './draft/z.txt', './more.txt']
  const pool = searchPool({
    platform: 'posix', sftp,
    execResult: (opts) => {
      opts.onData?.('stderr', Buffer.from('DSH_REMOTE_SEARCH_FALLBACK\n'))
      for (const record of records) {
        opts.onData?.('stdout', Buffer.from(record + '\u0000'))
        if (opts.signal?.aborted) return { code: null, signal: 'ABORTED', stdout: '', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const handle = install(service, pool)
  try {
    const result = await service.search(scopeOf(), {
      query: '.txt', excludedPaths: ['draft'], includeHidden: false, respectGitignore: true,
    })
    assert.deepEqual(result.matches, [{ path: 'keep.txt', type: 'file' }],
      'the fallback marker printed before the abort must still enable the local filters')
    assert.equal(result.incomplete, true)
  } finally {
    handle.dispose()
  }
})

test('#578: a cancelled read stops the SFTP chunk loop instead of draining the file', async () => {
  const service = new CoreService({ maxFileBytes: 4 * 1024 * 1024 })
  const controller = new AbortController()
  let reads = 0
  const content = 'a\n'.repeat(200000)
  const sftp = fakeSftp({ files: { '/srv/proj/scan.txt': { content } } })
  const readPartial = sftp.readPartial.bind(sftp)
  sftp.readPartial = async (...args) => {
    reads += 1
    const data = await readPartial(...args)
    if (reads === 1) {
      controller.abort(Object.assign(new Error('cancelled by caller'), { name: 'AbortError' }))
    }
    return data
  }
  const handle = install(service, { sftp: async () => sftp })
  try {
    await assert.rejects(service.read(scopeOf(), 'scan.txt', { offset: 190000, limit: 5 }, controller.signal),
      (error) => error.message === 'cancelled by caller')
    assert.equal(reads, 1, 'a mid-stream cancel must stop further SFTP windows')
  } finally {
    handle.dispose()
  }
})
