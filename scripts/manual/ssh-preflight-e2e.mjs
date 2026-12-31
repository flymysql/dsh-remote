// Real loopback SSH acceptance for #725. Relative to the repository root:
// node scripts/manual/ssh-preflight-e2e.mjs [installed dsh-remote or unidock directory] [--legacy]
// Use a private TMPDIR under the current user’s home so sshd StrictModes stays enabled.
// --legacy checks the previous release's argv order as a control. No recipe runs.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { freePort } from './lib/free-port.mjs'

const legacy = process.argv.includes('--legacy')
const pkg = resolve(process.argv.slice(2).find(arg => arg !== '--legacy') || fileURLToPath(new URL('../../', import.meta.url)))
const { name, version } = JSON.parse(readFileSync(join(pkg, 'package.json')))
assert.ok(['dsh-remote', 'unidock'].includes(name))
const core = join(pkg, name === 'unidock' ? '' : 'lib', 'engine', 'core')
const load = key => import(pathToFileURL(join(core, key + '.js')))
const { createSshPreflightProbe, runBundle } = await load('bundle-runner')
const { serializeBundleYaml } = await load('bundle')
const { packBundleDirectory } = await load('bundle-manifest')
const evidence = {
  name, version, legacy,
  runnerSha256: createHash('sha256').update(readFileSync(join(core, 'bundle-runner.js'))).digest('hex'),
  openssh: spawnSync('/usr/bin/ssh', ['-V'], { encoding: 'utf8' }).stderr.trim(),
  results: [],
}

const user = userInfo().username
const port = await freePort()
const dir = mkdtempSync(join(tmpdir(), 'preflight-'))
const env = {
  HOME: dir, DSH_HOME: join(dir, '.dsh'), ZDOTDIR: dir, USER: user,
  LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
}
const config = join(dir, 'client')
const sshd = join(dir, 'server')
const key = join(dir, 'identity')
const host = join(dir, 'host')
const log = join(dir, 'sshd.log')
let server
async function stop() {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return
  const exited = once(server, 'exit')
  server.kill('SIGTERM')
  await exited
}

try {
  for (const path of [key, host]) {
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-f', path, '-N', '', '-C', 'fixture'], { env })
  }
  writeFileSync(join(dir, 'known_hosts'), `[127.0.0.1]:${port} ${readFileSync(host + '.pub', 'utf8')}`)
  writeFileSync(config, `Host fixture
  IdentityFile "${key}"
Host noidentity
  IdentityFile none
Host *
  HostName 127.0.0.1
  Port ${port}
  User ${user}
  BatchMode yes
  IdentitiesOnly yes
  IdentityAgent none
  StrictHostKeyChecking yes
  UserKnownHostsFile "${dir}/known_hosts"
  GlobalKnownHostsFile /dev/null
`)
  writeFileSync(sshd, `Port ${port}
ListenAddress 127.0.0.1
HostKey "${host}"
PidFile "${dir}/sshd.pid"
AuthorizedKeysFile "${key}.pub"
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthenticationMethods publickey
AllowUsers ${user}
DisableForwarding yes
PermitUserRC no
SetEnv "HOME=${dir}" "ZDOTDIR=${dir}" "DSH_HOME=${env.DSH_HOME}"
`)
  server = spawn(process.env.SSHD_PATH || '/usr/sbin/sshd', ['-D', '-f', sshd, '-E', log], { env, stdio: 'ignore' })
  await once(server, 'spawn')
  for (let i = 0; i < 50; i++) {
    const output = existsSync(log) ? readFileSync(log, 'utf8') : ''
    if (output.includes('Server listening on 127.0.0.1 port ' + port)) break
    if (i === 49 || server.exitCode !== null) throw Error('Loopback sshd did not start. ' + output.slice(-500))
    await sleep(100)
  }
  const projectDir = mkdtempSync(join(dir, 'project-'))
  for (const scenario of ['available', 'missing-tool', 'no-identity', 'disconnected']) {
    if (scenario === 'disconnected') await stop()
    const machineRef = scenario === 'no-identity' ? 'noidentity' : 'fixture'
    const tool = scenario === 'missing-tool' ? 'unidock-absent-test' : 'bash'
    const target = { transport: 'ssh', machineRef, sourceRoot: projectDir }
    let facts, order, failure
    const probe = createSshPreflightProbe({
      machineRef, sshBinary: '/usr/bin/ssh',
      execFileImpl(bin, argv, opts) {
        order = argv.slice(-5, -1)
        try {
          // Keep every production argument. Only the fixture configuration is prepended.
          return execFileSync(bin, ['-F', config, ...argv], { ...opts, env })
        } catch (err) {
          failure = err
          throw err
        }
      },
    })
    const spec = {
      apiVersion: 'unidock/v1', kind: 'AgentBundle', metadata: { name: 'probe', version: '1.0.0' },
      source: { project: 'probe', vcs: 'none' },
      runtime: { kind: 'host', os: process.platform, arch: process.arch === 'x64' ? 'amd64' : process.arch,
        tools: [{ name: tool, version: '>=1' }] },
    }
    const bundleDir = join(dir, scenario + '.ubundle')
    writeFileSync(join(projectDir, 'unidock.yaml'), serializeBundleYaml(spec))
    packBundleDirectory({ projectDir, outDir: bundleDir })
    const report = runBundle({ bundleDir, target, dryRun: true, unidockHome: env.DSH_HOME, env,
      probe: context => (facts = probe(context)) })
    assert.deepEqual(order, legacy ? [machineRef, '--', 'sh', '-lc'] : ['--', machineRef, 'sh', '-lc'])
    if (scenario === 'available' && failure) {
      throw Error('Loopback SSH preflight failed. ' + readFileSync(log, 'utf8').slice(-500))
    }
    assert.equal(report.instanceDir, null)
    assert.equal(report.status, scenario === 'available' ? 'READY' : 'BLOCKED')
    const missing = report.preflight.missing.map(item => item.field)
    if (scenario === 'available') {
      assert.equal(facts.reachable, true)
      assert.match(facts.toolVersions.bash, /^\d+\./)
      assert.deepEqual(missing, [])
    } else if (scenario === 'missing-tool') {
      assert.equal(facts.reachable, true)
      assert.deepEqual(missing, ['runtime.tools.' + tool])
    } else {
      assert.equal(failure.status, 255)
      assert.match(failure.stderr, scenario === 'no-identity' ? /Permission denied/i : /Connection refused/i)
      assert.equal(facts.reachable, false)
      assert.equal(facts.os, undefined)
      assert.ok(missing.includes('target.reachable'))
      assert.match(facts.error, /^SSH connection failed\./)
      assert.ok(!facts.error.includes(dir))
    }
    evidence.results.push({ scenario, order, status: report.status, reachable: facts.reachable, missing })
  }
} finally {
  await stop()
  rmSync(dir, { recursive: true, force: true })
}
console.log(JSON.stringify(evidence, null, 2))
