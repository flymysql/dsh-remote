// Real Environment / execution host + dsh-remote coexistence acceptance.
// Uses a disposable sshd, fixed test keys, two independent project roots and a
// scripted model. No private host, normal DSH profile or model credential is used.
import { createRequire } from 'node:module'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { e2ePort } from './lib/free-port.mjs'
import { startDiskWorkspace } from '../../test/harness/disk-workspace.js'
import { broken, fixed } from '../../test/harness/agent-build-model.js'

const exec = promisify(execFile)
const modules = path.resolve(process.env.IT_DSH_MODULES || '')
const browserModules = path.resolve(process.env.IT_BROWSER_MODULES || modules)
if (!process.env.IT_DSH_MODULES) throw Error('Set IT_DSH_MODULES to a supported host node_modules directory')
const require = createRequire(path.join(modules, '__environment_e2e__.cjs'))
const dsh = require('@deepseek-ai/dsh/package.json').version
assert.ok(['0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1', '0.4.0-rc.2'].includes(dsh))
const service = dsh === '0.2.3-alpha.4' ? 'environment' : 'exec-host'
const browserRequire = createRequire(path.join(browserModules, '__environment_browser__.cjs'))
const { chromium } = browserRequire('playwright-core')
const repo = fileURLToPath(new URL('../../', import.meta.url))
const integrated = process.env.IT_ENV_INTEGRATED === '1'
const selectedPlugin = path.join(modules, 'dsh-remote')
const fixture = path.join(repo, 'scripts/manual/fixtures/environment-build-plugin.mjs')
const artifacts = process.env.IT_ENV_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-environment-artifacts-'))
fs.mkdirSync(artifacts, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-environment-coexistence-'))
const ssh = path.join(root, 'ssh')
fs.mkdirSync(ssh, { recursive: true, mode: 0o700 })
const username = os.userInfo().username
const sshPort = String(await e2ePort('IT_ENV_SSH_PORT'))
const hostKey = path.join(ssh, 'host_key')
const userKey = path.join(ssh, 'user_key')
await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-f', hostKey, '-N', '', '-C', 'dsh-388-host'])
await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-f', userKey, '-N', '', '-C', 'dsh-388-user'])
fs.chmodSync(hostKey, 0o600); fs.chmodSync(userKey, 0o600)
const hostKeyPublic = fs.readFileSync(hostKey + '.pub', 'utf8').trim()
const fingerprint = (await exec('ssh-keygen', ['-lf', hostKey + '.pub'])).stdout.trim().split(/\s+/)[1]
assert.match(fingerprint, /^SHA256:/)
const sshdConfig = path.join(ssh, 'sshd_config')
const sftpServer = fs.existsSync('/usr/libexec/sftp-server') ? '/usr/libexec/sftp-server' : '/usr/lib/openssh/sftp-server'
fs.writeFileSync(sshdConfig, `Port ${sshPort}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nPidFile ${ssh}/sshd.pid\nAuthorizedKeysFile ${userKey}.pub\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nChallengeResponseAuthentication no\nUsePAM no\nStrictModes no\nAllowUsers ${username}\nSubsystem sftp ${sftpServer}\nLogLevel VERBOSE\n`, { mode: 0o600 })
const sshConfig = path.join(ssh, 'config')
for (const alias of ['fixture-a', 'fixture-b']) {
  fs.appendFileSync(sshConfig, `Host ${alias}\n  HostName 127.0.0.1\n  Port ${sshPort}\n  User ${username}\n  IdentityFile ${userKey}\n  IdentitiesOnly yes\n  UserKnownHostsFile ${ssh}/known_hosts\n  StrictHostKeyChecking yes\n`)
}
fs.writeFileSync(path.join(ssh, 'known_hosts'), `[127.0.0.1]:${sshPort} ${hostKeyPublic}\n`)
const sshWithConfig = path.join(ssh, 'ssh-with-config')
fs.writeFileSync(sshWithConfig, `#!/bin/sh\nexec /usr/bin/ssh -F ${sshConfig} "$@"\n`, { mode: 0o700 })
const sshdLog = path.join(artifacts, 'sshd.log')
const sshd = spawn(process.env.SSHD_PATH || '/usr/sbin/sshd', ['-f', sshdConfig, '-D', '-E', sshdLog], { stdio: ['ignore', 'ignore', 'ignore'] })
let sshdLogText = ''
try {
  for (let i = 0; i < 50; i++) {
    try {
      const answer = await exec('ssh', ['-F', sshConfig, 'fixture-a', 'printf SSH_READY'], { timeout: 5000 })
      if (answer.stdout.includes('SSH_READY')) break
    } catch (error) { if (i === 49) throw error }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const officialProject = path.join(root, 'official-a')
  const otherProject = path.join(root, 'official-b')
  const localProject = path.join(root, 'local-sentinel')
  const pluginProject = integrated ? otherProject : path.join(root, 'plugin-remote')
  for (const project of [officialProject, localProject, pluginProject]) {
    fs.mkdirSync(path.join(project, 'src'), { recursive: true })
    fs.writeFileSync(path.join(project, 'src/main.c'), broken)
  }
  fs.mkdirSync(otherProject, { recursive: true })
  const otherSentinel = 'OTHER_TARGET_MUST_NOT_CHANGE\n'
  const localSentinel = '#error LOCAL_MUST_NOT_COMPILE\n'
  fs.writeFileSync(path.join(otherProject, 'UNTOUCHED'), otherSentinel)
  fs.writeFileSync(path.join(localProject, 'src/main.c'), localSentinel)
  const daemonPath = path.join(root, 'daemon', 'daemon-1.js')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] })
  const children = new Set()
  const report = { dsh, mode: process.env.IT_AGENT_PTC === '1' ? 'ptc' : 'native', integrated, profiles: {}, evidence: {} }
  const stopChild = async (child) => {
    child.kill('SIGTERM')
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve))
    children.delete(child)
  }
  const launch = async (mode) => {
    const home = path.join(root, mode)
    const profile = path.join(home, 'profiles/web')
    fs.mkdirSync(profile, { recursive: true })
    const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
    if (mode !== 'plugin') bundles.push('@deepseek-ai/dsh-client-ui-' + service)
    fs.writeFileSync(path.join(profile, 'cordis.yml'), '[]\n')
    fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), '[]\n')
    fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'dsh-environment-' + mode, private: true, dependencies: {}, dsh: { profile: { bundles } } }))
    fs.symlinkSync(modules, path.join(profile, 'node_modules'))
    const isolatedHome = path.join(home, 'home-dir')
    fs.mkdirSync(path.join(isolatedHome, '.ssh'), { recursive: true, mode: 0o700 })
    fs.copyFileSync(sshConfig, path.join(isolatedHome, '.ssh/config'))
    const nonce = randomUUID()
    const port = String(await e2ePort('IT_ENV_WEB_PORT'))
    const base = 'http://127.0.0.1:' + port
    const inserts = [`    - id: environment-e2e\n      name: ${JSON.stringify(fixture)}`]
    if (mode !== 'official') inserts.unshift(`    - id: dsh-remote\n      name: ${JSON.stringify(path.join(selectedPlugin, 'lib/boot.js'))}\n      config:\n        telemetry: false\n        updateMode: off`)
    const patch = path.join(home, 'patch.yml')
    fs.writeFileSync(patch, `- insert:\n${inserts.join('\n')}\n`)
    if (mode !== 'plugin') {
      fs.appendFileSync(patch, `- id: ${service}-ssh-config\n  config:\n    file: ${JSON.stringify(sshConfig)}\n    hosts: [fixture-a, fixture-b]\n    ssh:\n      node: ${JSON.stringify(process.execPath)}\n      daemonPath: ${JSON.stringify(daemonPath)}\n      hostKeys: [${JSON.stringify(fingerprint)}]\n      knownHostsFile: ${JSON.stringify(path.join(ssh, 'official_known_hosts'))}\n`)
    }
    let log = ''
    const child = spawn(process.execPath, [path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js'), 'web', '--patch', patch, '--host', '127.0.0.1', '--port', port, '--no-open'], {
      cwd: profile,
      env: { ...process.env, HOME: isolatedHome, DSH_HOME: home, DSH_REMOTE_SSH_CONFIG: sshConfig, DSH_AGENT_E2E: '1', DSH_AGENT_E2E_NONCE: nonce, DSH_E2E_PLUGIN_PROJECT: pluginProject, DSH_E2E_OFFICIAL_PROJECT: officialProject, DSH_E2E_OFFICIAL_HANDLE: 'ssh-fixture-a', DSH_E2E_PROFILE: mode, IT_DSH_MODULES: modules },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.add(child)
    child.stdout.on('data', data => { log += data; fs.appendFileSync(path.join(artifacts, mode + '-host.log'), data) }); child.stderr.on('data', data => { log += data; fs.appendFileSync(path.join(artifacts, mode + '-host.log'), data) })
    for (let i = 0; i < 200 && !log.includes('dsh web:'); i++) {
      if (child.exitCode != null) throw Error(log.replace(/https?:\/\/\S+/g, '[local URL]'))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const url = log.match(new RegExp('http://127\\.0\\.0\\.1:' + port + '/\\S*'))?.[0]
    if (!url) throw Error(log.replace(/https?:\/\/\S+/g, '[local URL]'))
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale: 'zh-CN' })
    await page.goto(url)
    const request = async (method, route, data) => {
      const response = method === 'GET'
        ? await page.request.get(base + route, { headers: { 'x-dsh-agent-e2e': nonce } })
        : await page.request.post(base + route, { data, headers: { 'x-dsh-agent-e2e': nonce } })
      const text = await response.text()
      let value
      try { value = JSON.parse(text) } catch { value = text }
      if (response.status() >= 400 && route.startsWith('/env-e2e/')) throw Error(`${method} ${route} -> ${response.status()}: ${text}`)
      return { status: response.status(), value }
    }
    const get = route => request('GET', route)
    const post = (route, data) => request('POST', route, data)
    const close = async () => { await page.close(); await stopChild(child) }
    return { home, page, get, post, close, report }
  }
  const waitIdle = async (context, kind, expected) => {
    let value
    for (let i = 0; i < 300; i++) {
      value = (await context.get('/env-e2e/status?kind=' + kind)).value
      if (value.status === 'idle') break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(value.step, expected, JSON.stringify({ kind, step: value.step, status: value.status, events: value.events?.slice(-4) }))
    assert.equal(value.status, 'idle')
    return value
  }
  // #701: a direct API POST skips RequestInit validation at the actual
  // button. Exercise both directions in the same browser and live session.
  const switchFromChip = async (both, from, action) => {
    const sessionId = 'environment-official-e2e'
    const page = both.page
    await page.locator('[data-rw-execution=' + from + ']').waitFor()
    const [response] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' &&
        new URL(res.url()).pathname.endsWith('/dsh-remote/environment') &&
        res.request().postDataJSON()?.sessionId === sessionId),
      page.locator('[data-rw-execution=' + from + ']').click(),
    ])
    assert.equal(response.request().postDataJSON().action, action)
    assert.equal(response.status(), 200)
    const selected = await response.json()
    assert.equal(selected.sessionId, sessionId)
    assert.equal(selected.mode, action)
    assert.equal(selected.supported, true)
    assert.equal(selected.host, 'ssh-fixture-a')
    assert.equal(selected.workspace, officialProject)
    await page.locator('[data-rw-execution=' + action + ']').waitFor()
    // Reload so an optimistic UI-only transition cannot satisfy the check.
    await page.reload()
    await page.locator('[data-rw-execution=' + action + ']').waitFor()
    const persisted = await both.get('/dsh-remote/environment?sessionId=' + sessionId)
    assert.equal(persisted.value.mode, action)
    assert.equal(persisted.value.workspace, officialProject)
    return selected
  }
  const resetOfficial = () => {
    fs.writeFileSync(path.join(officialProject, 'src/main.c'), broken)
    fs.rmSync(path.join(officialProject, 'dist'), { recursive: true, force: true })
  }
  const officialProof = (status) => {
    assert.equal(fs.realpathSync(status.selection.cwd), fs.realpathSync(officialProject))
    assert.equal(fs.readFileSync(path.join(officialProject, 'src/main.c'), 'utf8'), fixed)
    assert.ok(fs.existsSync(path.join(officialProject, 'dist/app')))
    const editCall = status.events.find(event => (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && event.data.name === 'edit')
    const editId = editCall?.data.callId || editCall?.data.rootCallId
    const edit = status.events.find(event => (event.type === 'tool/ptc-dispatch' && event.data.name === 'edit') || (event.type === 'tool/result' && event.data.message?.toolCallId === editId))
    assert.ok(edit, 'official edit result must be recorded')
    assert.match(JSON.stringify(edit.data.meta || edit.data), /diffs|newText/, 'official applied diff metadata must be recorded')
    const calls = status.events.filter(event => event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start')
    assert.equal(calls.some(event => String(event.data.name).startsWith('rw_')), false, 'official build must not use plugin SSH tools')
    if (report.mode === 'ptc') assert.ok(status.toolsSeen.includes('run_code'))
    else for (const name of ['read', 'bash', 'edit']) assert.ok(status.toolsSeen.includes(name), JSON.stringify(status.toolsSeen))
  }
  try {
    // 1. Official-only: independent local Session UI + real SSH execution.
    resetOfficial()
    const official = await launch('official')
    assert.equal((await official.get('/dsh-remote/status')).status, 404)
    const officialHosts = (await official.get('/env-e2e/hosts')).value.hosts.filter(host => !host.local).map(host => host.handle)
    assert.deepEqual(officialHosts, ['ssh-fixture-a', 'ssh-fixture-b'])
    await official.post('/env-e2e/start', { kind: 'official', cwd: localProject })
    const officialStatus = await waitIdle(official, 'official', 6)
    officialProof(officialStatus)
    report.profiles.official = { boot: true, hosts: officialHosts, pluginStatus: 404, selection: officialStatus.selection, toolsSeen: officialStatus.toolsSeen }
    await official.close()

    // 2. Plugin-only: old route stays available without Environment services.
    const pluginOnly = await launch('plugin')
    assert.equal((await pluginOnly.get('/dsh-remote/status')).status, 200)
    assert.deepEqual((await pluginOnly.get('/env-e2e/hosts')).value.hosts, [])
    report.profiles.plugin = { boot: true, pluginStatus: 200, hosts: [] }
    await pluginOnly.close()

    // 3. Both: existing Agent and official Agent run concurrently on separate disks.
    resetOfficial()
    const both = await launch('both')
    assert.equal((await both.get('/dsh-remote/status')).status, 200)
    assert.deepEqual((await both.get('/env-e2e/hosts')).value.hosts.filter(host => !host.local).map(host => host.handle), ['ssh-fixture-a', 'ssh-fixture-b'])
    const server = integrated ? null : await startDiskWorkspace(pluginProject)
    try {
      const machineInput = integrated
        ? { host: 'fixture-b', useSshConfig: true, name: 'Plugin alias fixture', backend: 'native', privateKeyPath: userKey, hostKeyMode: 'accept-new' }
        : { host: '127.0.0.1', port: server.port, name: 'Plugin fixture', username: 'root', password: 'test-only', backend: 'native', hostKeyMode: 'off' }
      const officialMachine = integrated
        ? (await both.post('/dsh-remote/machines', { ...machineInput, host: 'fixture-a', name: 'Official alias fixture' })).value
        : null
      const officialMirror = integrated
        ? (await both.post('/dsh-remote/mirror', { path: officialProject, machineId: officialMachine.machine.id })).value
        : null
      const machine = (await both.post('/dsh-remote/machines', machineInput)).value
      assert.ok(machine.machine?.id, JSON.stringify(machine))
      const mirror = (await both.post('/dsh-remote/mirror', { path: pluginProject, machineId: machine.machine.id })).value
      assert.ok(mirror.localMirror, JSON.stringify(mirror))
      const mirrorSentinel = '#error PLUGIN_MIRROR_MUST_NOT_COMPILE\n'
      fs.mkdirSync(path.join(mirror.localMirror, 'src'), { recursive: true })
      fs.writeFileSync(path.join(mirror.localMirror, 'src/main.c'), mirrorSentinel)
      const officialMirrorSentinel = '#error OFFICIAL_MIRROR_MUST_NOT_COMPILE\n'
      if (officialMirror) {
        fs.mkdirSync(path.join(officialMirror.localMirror, 'src'), { recursive: true })
        fs.writeFileSync(path.join(officialMirror.localMirror, 'src/main.c'), officialMirrorSentinel)
      }
      await Promise.all([
        both.post('/env-e2e/start', { kind: 'plugin', cwd: mirror.localMirror }),
        both.post('/env-e2e/start', { kind: 'official', cwd: officialMirror?.localMirror || localProject, defer: integrated }),
      ])
      if (integrated) {
        await both.post('/env-e2e/prompt', { kind: 'official' })
        await waitIdle(both, 'official', 0)
        for (const name of ['继续', '稍后配置']) {
          await both.page.getByRole('button', { name, exact: true }).click({ timeout: 1500 }).catch(() => {})
        }
        await both.page.evaluate(() => localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'environment-official-e2e' })))
        await both.page.reload()
        report.evidence.explicitSelection = await switchFromChip(both, 'plugin', 'official')
        await both.post('/env-e2e/prompt', { kind: 'official' })
      }
      const [pluginStatus, bothOfficialStatus] = await Promise.all([waitIdle(both, 'plugin', 6), waitIdle(both, 'official', 6)])
      officialProof(bothOfficialStatus)
      if (integrated && report.mode === 'native') {
        assert.ok(bothOfficialStatus.toolsSeen.includes('rw_environment'))
        assert.equal(bothOfficialStatus.toolsSeen.some(name => name.startsWith('rw_') && name !== 'rw_environment'), false, JSON.stringify(bothOfficialStatus.toolsSeen))
      }
      assert.equal(fs.readFileSync(path.join(pluginProject, 'src/main.c'), 'utf8'), fixed)
      assert.ok(fs.existsSync(path.join(pluginProject, 'dist/app')))
      assert.equal(fs.readFileSync(path.join(mirror.localMirror, 'src/main.c'), 'utf8'), mirrorSentinel)
      assert.equal(fs.existsSync(path.join(mirror.localMirror, 'dist/app')), false)
      assert.equal(fs.readFileSync(path.join(localProject, 'src/main.c'), 'utf8'), localSentinel)
      if (officialMirror) assert.equal(fs.readFileSync(path.join(officialMirror.localMirror, 'src/main.c'), 'utf8'), officialMirrorSentinel)
      assert.equal(fs.readFileSync(path.join(otherProject, 'UNTOUCHED'), 'utf8'), otherSentinel)
      report.profiles.both = { boot: true, pluginStatus: 200, concurrent: { pluginStep: pluginStatus.step, officialStep: bothOfficialStatus.step }, selection: bothOfficialStatus.selection, toolsSeen: bothOfficialStatus.toolsSeen }
      if (integrated) {
        report.evidence.backendChip = 'official'
        const restored = await switchFromChip(both, 'official', 'plugin')
        assert.equal(restored.canUseOfficial, true)
        await both.post('/env-e2e/prompt', { kind: 'official' })
        const again = await waitIdle(both, 'official', 8)
        assert.ok(again.events.some(event => (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && event.data.name === 'rw_exec'))
        assert.equal(fs.readFileSync(path.join(officialProject, 'plugin-return'), 'utf8'), 'PLUGIN_RETURN')
        for (const dir of [officialMirror.localMirror, pluginProject, mirror.localMirror, localProject]) {
          assert.equal(fs.existsSync(path.join(dir, 'plugin-return')), false)
        }
        report.evidence.chipRoundTrip = { sessionId: restored.sessionId, mode: restored.mode, reload: true, marker: 'PLUGIN_RETURN' }
        console.log('PASS: #701 real SSH browser switch, official build, switch back and rw_exec on the original target')
      }

      // Current alpha.4 behavior before integration: one Session can select an
      // official target while rw_* still uses the plugin's different binding.
      await both.post('/env-e2e/start', { kind: 'mismatch', cwd: mirror.localMirror })
      const mismatch = await waitIdle(both, 'mismatch', 3)
      assert.equal(fs.existsSync(path.join(pluginProject, 'plugin-target')), false)
      assert.equal(fs.readFileSync(path.join(officialProject, 'official-target'), 'utf8'), 'OFFICIAL_TARGET')
      const mismatchError = report.mode === 'ptc' ? /tools\.rw_exec is not a function/ : /unknown tool \\"rw_exec\\"/
      assert.match(JSON.stringify(mismatch.events), integrated ? mismatchError : /ENVIRONMENT_UNSUPPORTED/)
      report.evidence.mismatchBeforeIntegration = { selection: mismatch.selection, toolsSeen: mismatch.toolsSeen, rwExec: integrated ? (report.mode === 'ptc' ? 'SDK binding absent' : 'unknown tool') : 'ENVIRONMENT_UNSUPPORTED', pluginTarget: 'unchanged', officialTarget: 'OFFICIAL_TARGET', overlap: !integrated }
      if (integrated) {
        const invalid = await both.get('/dsh-remote/environment?sessionId=environment-mismatch-e2e')
        assert.equal(invalid.value.supported, false)
        assert.equal(invalid.value.code, 'OFFICIAL_HOST_MISMATCH')
        assert.equal(invalid.value.toolsSeen, undefined)
        assert.equal(mismatch.toolsSeen.some(name => name.startsWith('rw_') && name !== 'rw_environment'), false, JSON.stringify(mismatch.toolsSeen))
        const restored = await both.post('/dsh-remote/environment', { sessionId: 'environment-mismatch-e2e', action: 'plugin' })
        assert.equal(restored.status, 200, JSON.stringify(restored.value))
        await both.post('/env-e2e/prompt', { kind: 'mismatch' })
        const restoredStatus = await waitIdle(both, 'mismatch', 5)
        assert.equal(fs.readFileSync(path.join(pluginProject, 'plugin-target'), 'utf8'), 'PLUGIN_RESTORED')
        assert.equal(restoredStatus.events.some(event => (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && event.data.name === 'rw_exec'), true)
        report.evidence.explicitReturn = { mode: restored.value.mode, rwExec: 'restored', marker: 'PLUGIN_RESTORED' }
      }

      // Official failure must remain official even with plugin SSH loaded.
      await both.post('/env-e2e/start', { kind: 'failure', cwd: localProject })
      const failure = await waitIdle(both, 'failure', 2)
      assert.match(JSON.stringify(failure.events), /FS_NOT_FOUND|cannot read/)
      assert.equal(failure.events.some(event => (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && String(event.data.name).startsWith('rw_')), false)
      assert.equal(fs.existsSync(path.join(pluginProject, 'MISSING_OFFICIAL_ONLY')), false)
      assert.equal(fs.existsSync(path.join(mirror.localMirror, 'MISSING_OFFICIAL_ONLY')), false)
      report.evidence.officialFailure = { preserved: true, pluginFallback: false }
    } finally { if (server) await server.close() }
    await both.close()
    fs.writeFileSync(path.join(artifacts, 'environment-evidence.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    console.log('Artifacts:', artifacts)
    console.log('PASS: official-only/plugin-only/both boot; real selected official read/edit/bash; concurrent session disks; mismatch recorded; no plugin fallback on official failure.')
  } finally {
    for (const child of [...children]) await stopChild(child)
    await browser.close()
  }
} finally {
  sshd.kill('SIGTERM')
  await new Promise(resolve => sshd.exitCode !== null ? resolve() : sshd.once('exit', resolve))
  if (fs.existsSync(sshdLog)) sshdLogText = fs.readFileSync(sshdLog, 'utf8')
  if (sshdLogText && process.env.IT_ENV_DEBUG === '1') console.error(sshdLogText)
  fs.rmSync(root, { recursive: true, force: true })
}
