#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const cli = path.join(root, 'packages/cli')
const files = ['package.json', 'bin/unidock.js', 'mcp-server/index.js', 'adapters/codex.js', 'ui/server.js']
const modules = [
  'core/identity', 'core/capabilities', 'core/workspace', 'core/secret-scan',
  'core/bundle', 'core/bundle-policy', 'core/bundle-manifest', 'core/task-ref',
  'core/bundle-bindings', 'core/bundle-runner', 'core/ssh-recipe', 'core/ssh-job', 'core/file-lock',
  'runtime/host', 'runtime/docker', 'execution/log-buffer', 'execution/services',
  'collab/session', 'collab/dispatch',
].map(name => 'engine/' + name + '.js')

modules.push('studio/core.py', 'studio/jobs.py', 'studio/monitor.py')

function assemble(out) {
  mkdirSync(out, { recursive: true })
  if (!lstatSync(out).isDirectory() || readdirSync(out).length) throw new Error('--out must be a new or empty directory')
  for (const file of [...files, ...modules]) {
    const target = path.join(out, file)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(path.join(modules.includes(file) ? path.join(root, 'lib') : cli, file), target)
  }
  chmodSync(path.join(out, 'bin/unidock.js'), 0o755)
  copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'))
  // Bundle the installed JS-only dependency. No registry, install hooks or root peers.
  const yaml = path.dirname(createRequire(import.meta.url).resolve('yaml/package.json'))
  const dest = path.join(out, 'node_modules/yaml')
  mkdirSync(dest, { recursive: true })
  for (const file of ['package.json', 'LICENSE', 'bin.mjs', 'dist', 'browser', 'util.js']) {
    cpSync(path.join(yaml, file), path.join(dest, file), { recursive: true })
  }
}

// Run both sides from the unpacked archive. A CLI reader can see a dead
// worker while its supervisor is still draining output before the close event.
async function verifyDispatch(pkg, home, run) {
  const engine = name => import(pathToFileURL(path.join(pkg, 'engine', 'collab', name)))
  const { createCollabStore } = await engine('session.js')
  const { createCollabDispatcher } = await engine('dispatch.js')
  const rootDir = path.join(home, 'sessions')
  const collabStore = createCollabStore({ rootDir })
  const { sessionId } = collabStore.createSession({ workspaceId: 'verify', title: 'CLI verification' })
  const read = id => JSON.parse(run('team', 'runs', sessionId, '--run', id, '--json')).run
  let interim
  const owner = createCollabDispatcher({
    rootDir, collabStore, unidockHome: home, env: { UNIDOCK_AGENT_CODEX_BIN: process.execPath },
    spawnImpl(file, args, options) {
      // Force the tail boundary to cut through a synthetic marker.
      const output = "process.stdout.write('ghp_' + '0123456789abcdef'.repeat(2) + ' '.repeat(3990))"
      const child = spawn(process.execPath, ['-e', output], options)
      child.once('exit', () => {
        // Read synchronously to hold close until the second process has observed the run.
        try { interim = read(options.env.UNIDOCK_DISPATCH_RUN) } catch (err) { interim = err }
      })
      return child
    },
  })
  const { run: finished } = await owner.dispatch({ sessionId, host: 'codex', cwd: home })
  if (interim instanceof Error) throw interim
  assert.equal(interim.status, 'running', 'CLI reader must wait for the supervisor to save the final result')
  assert.equal(interim.supervisorPid, process.pid)
  const completed = read(finished.runId)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.logTailRedacted, true)
  assert.doesNotMatch(completed.logTail, /0123456789abcdef/)
}

async function verify(out) {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'unidock-verify-'))
  try {
    const env = { ...process.env, HOME: sandbox, USERPROFILE: sandbox, UNIDOCK_HOME: path.join(sandbox, '.unidock') }
    delete env.NODE_PATH
    delete env.NODE_OPTIONS
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const archive = execFileSync(npm, ['pack', '--offline', '--ignore-scripts', '--silent'], {
      cwd: out, env, encoding: 'utf8', shell: process.platform === 'win32',
    }).trim()
    assert.match(archive, /^unidock-[0-9]+\.[0-9]+\.[0-9]+\.tgz$/)
    const contents = execFileSync('tar', ['-tzf', archive], { cwd: out, encoding: 'utf8' }).trim().split(/\r?\n/)
    const expected = new Set([...files, ...modules, 'LICENSE'].map(file => 'package/' + file))
    for (const file of contents) {
      if (!expected.delete(file)) assert.ok(file.startsWith('package/node_modules/yaml/') && !file.split('/').includes('..'), file)
    }
    assert.deepEqual([...expected], [])
    execFileSync('tar', ['-xzf', archive, '-C', sandbox], { cwd: out })
    const pkg = path.join(sandbox, 'package')
    // Dispatch and SSH recipes depend on shared engine and monitor files.
    // Compare the unpacked bytes, including Python code that Node cannot load.
    for (const file of modules) {
      assert.ok(readFileSync(path.join(pkg, file)).equals(readFileSync(path.join(root, 'lib', file))),
        'Packaged module differs from source: ' + file)
    }
    const manifest = JSON.parse(readFileSync(path.join(pkg, 'package.json')))
    assert.equal(manifest.name, 'unidock')
    assert.equal(manifest.version, JSON.parse(readFileSync(path.join(cli, 'package.json'))).version)
    assert.deepEqual(manifest.dependencies, { yaml: '^2.9.1' })
    assert.equal(manifest.peerDependencies, undefined)
    const run = (...args) => execFileSync(process.execPath, [path.join(pkg, 'bin/unidock.js'), ...args],
      { cwd: sandbox, env, encoding: 'utf8' }).trim()
    assert.equal(run('--version'), manifest.version)
    assert.equal(JSON.parse(run('doctor', '--json')).activeGrants, 0)
    run('init')
    const packed = JSON.parse(run('pack', '--json'))
    assert.equal(JSON.parse(run('inspect', packed.outDir, '--json')).bundleDigest, packed.bundleDigest)
    run('bind', packed.metadata.name, '--transport', 'local', '--target', 'local', '--source', sandbox)
    const activated = JSON.parse(run('run', packed.outDir, '--json'))
    assert.equal(activated.status, 'READY')
    assert.equal(activated.workspace.bundleRef.digest, packed.bundleDigest)
    assert.ok(lstatSync(path.join(activated.instanceDir, 'activation.json')).isFile())
    await verifyDispatch(pkg, env.UNIDOCK_HOME, run)
    return path.join(out, archive)
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
}

const { values } = parseArgs({ options: { out: { type: 'string' }, verify: { type: 'boolean' } } })
const outDir = values.out ? path.resolve(values.out) : mkdtempSync(path.join(tmpdir(), 'unidock-package-'))
assemble(outDir)
const tarball = values.verify ? await verify(outDir) : undefined
console.log(JSON.stringify({ outDir, verified: Boolean(values.verify), tarball }))
