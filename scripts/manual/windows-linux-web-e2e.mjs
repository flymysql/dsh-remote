// Run on a Windows runner with the disposable WSL2 guest in windows-linux.yml.
// The host, browser, plugin, key handling and paths under DSH_HOME stay on Windows.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { broken, fixed } from '../../test/harness/agent-build-model.js'
import { e2ePort, freePort } from './lib/free-port.mjs'

const guest = process.argv[2]
assert.equal(process.platform, 'win32')
assert.match(guest, /^DshReview-[a-f0-9]{32}$/)
const modules = path.resolve(process.env.IT_DSH_MODULES)
const require = createRequire(path.join(modules, '__fixture__.cjs'))
const { chromium } = require('playwright-core')
const plugin = path.join(modules, 'dsh-remote')
const installed = file => import(pathToFileURL(path.join(plugin, 'lib', file)))
const { SshPool } = await installed('pool.js')
const { keyFingerprint } = await installed('hostkey.js')
const candidate = require('dsh-remote/package.json')
const client = fs.readFileSync(path.join(plugin, 'lib/client.js'), 'utf8')
assert.equal(candidate.version, JSON.parse(fs.readFileSync('package.json')).version)
assert.equal(client, fs.readFileSync('lib/client.js', 'utf8'))
const home = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'dsh-review-'))
const evidence = path.join(process.env.RUNNER_TEMP, 'windows-linux-evidence')
fs.mkdirSync(evidence, { recursive: true })
const loopback = '127.0.0.1'
const project = '/home/dshcheck/验收 project'
const username = 'dshcheck'
const identity = path.join(home, 'review_key')
const knownHostsFile = path.join(home, 'remote-workspaces', 'known_hosts.json')
const records = []
const evidenceFile = name => path.join(evidence, name)
let sshd, host, control, relay, browser, page
const sockets = new Set()

async function linux() {
  const port = await freePort()
  const key = require(path.join(plugin, 'lib/vendor/ssh2/lib/index.js')).utils.generateKeyPairSync('ed25519')
  fs.writeFileSync(identity, key.private, { mode: 0o600 })
  const args = ['-d', guest, '-u', 'root', '--cd', '/', '--exec']
  const script = fs.readFileSync(new URL('./fixtures/windows-linux-sshd.sh', import.meta.url), 'utf8')
  execFileSync('wsl.exe', [...args, 'bash', '-s', '--', String(port), key.public.trim()], {
    stdio: ['pipe', 'inherit', 'inherit'], input: script.replaceAll('\r\n', '\n'), timeout: 600000,
  })
  const hostKey = execFileSync('wsl.exe', [...args, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub'], { encoding: 'utf8' })
  assert.match(hostKey, /^ssh-ed25519 /)
  sshd = spawn('wsl.exe', [...args, '/usr/sbin/sshd', '-D', '-e', '-f', '/run/dshcheck.conf'], { stdio: ['ignore', 'inherit', 'inherit'] })
  // WSL localhost forwarding can lag sshd startup.
  for (let n = 0; n < 80; n++) {
    assert.equal(sshd.exitCode, null, 'Linux sshd exited')
    const socket = net.connect(port, loopback)
    socket.setTimeout(1000, () => socket.destroy(new Error('Timed out waiting for OpenSSH')))
    try {
      const [banner] = await once(socket, 'data')
      assert.match(banner.toString(), /^SSH-2.0-OpenSSH/)
      return { port, fingerprint: keyFingerprint(Buffer.from(hostKey.split(' ')[1], 'base64')) }
    } catch (e) {
      if (n === 79) throw e
      await sleep(250)
    } finally { socket.destroy() }
  }
}

// Cut only the test client's SSH connections. Keep the same host and endpoint
// for the reconnect. The relay never sees decrypted application data.
async function endpoint(port) {
  relay = net.createServer(front => {
    const back = net.connect(port, loopback)
    const close = () => { front.destroy(); back.destroy(); sockets.delete(front) }
    sockets.add(front)
    front.on('error', close).on('close', close)
    back.on('error', close).on('close', close)
    front.pipe(back).pipe(front)
  })
  relay.listen(0, loopback)
  await once(relay, 'listening')
  return relay.address().port
}

async function web() {
  const profile = path.join(home, 'profiles', 'web')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(home, 'ssh_config'), '')
  for (const file of ['cordis.yml', 'cordis.patch.yml']) fs.writeFileSync(path.join(profile, file), '[]\n')
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }))
  fs.symlinkSync(modules, path.join(profile, 'node_modules'), 'junction')
  const fixture = fileURLToPath(new URL('./fixtures/agent-build-plugin.mjs', import.meta.url))
  const patch = path.join(home, 'patch.yml')
  fs.writeFileSync(patch, JSON.stringify([{ insert: [
    { id: 'dsh-remote', name: path.join(plugin, 'lib/boot.js'), config: { telemetry: false, updateMode: 'off' } },
    { id: 'agent-e2e', name: fixture },
  ] }]))
  const nonce = randomUUID()
  const port = String(await e2ePort('IT_WINDOWS_LINUX_PORT'))
  const base = 'http://127.0.0.1:' + port
  const bin = path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
  host = spawn(process.execPath, [bin, 'web', '--patch', patch, '--host', loopback, '--port', port, '--no-open'], {
    cwd: profile, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: home, DSH_HOME: home, UNIDOCK_HOME: path.join(home, '.unidock'),
      DSH_REMOTE_SSH_CONFIG: path.join(home, 'ssh_config'), DSH_REMOTE_AUTO_UNIDOCK: '0', DSH_REMOTE_NO_NATIVE_DIALOG: '1',
      DSH_E2E_PROJECT: project, DSH_AGENT_E2E: '1', DSH_AGENT_E2E_NONCE: nonce, IT_AGENT_REAL_MODEL: '0' },
  })
  let log = ''
  for (const stream of [host.stdout, host.stderr]) stream.on('data', data => { log += data })
  const address = new RegExp('http://127\\.0\\.0\\.1:' + port + '/\\S*')
  for (let n = 0; n < 600 && !address.test(log) && host.exitCode == null; n++) await sleep(100)
  const url = log.match(address)?.[0]
  if (!url) throw Error(log.replace(/https?:\/\/\S+/g, '[local URL]').slice(-1800))
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1500, height: 1000 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  let served = false
  page.on('response', async response => {
    if (response.request().resourceType() === 'script' && (await response.text().catch(() => '')).includes(client)) served = true
  })
  page.on('request', r => {
    if (r.url() !== base + '/dsh-remote/studio' || r.method() !== 'POST') return
    const { op, id, sessionId } = r.postDataJSON()
    records.push({ op, id, sessionId })
  })
  await page.goto(url)
  const dismiss = async () => {
    for (const name of ['继续', '稍后配置']) await page.getByRole('button', { name, exact: true }).click({ timeout: 1800 }).catch(() => {})
  }
  await dismiss()
  const post = async (route, data) => {
    const r = await page.request.post(base + route, { data, headers: { 'x-dsh-agent-e2e': nonce } })
    const body = await r.json()
    assert.ok(r.ok(), route + ' HTTP ' + r.status() + ' ' + body.error)
    return body
  }
  return { post, dismiss, errors, clientLoaded: () => served }
}

async function run() {
  const linuxHost = await linux()
  const port = await endpoint(linuxHost.port)
  fs.mkdirSync(path.dirname(knownHostsFile))
  const pinned = { algo: 'ssh-ed25519', fingerprint: linuxHost.fingerprint, firstSeen: new Date().toISOString() }
  fs.writeFileSync(knownHostsFile, JSON.stringify({ [loopback + ':' + port]: pinned, [loopback + ':' + linuxHost.port]: pinned }))
  const target = { host: loopback, port, username, privateKeyPath: identity, backend: 'native', hostKeyMode: 'verify' }
  // Use a separate SSH connection for fixture setup and independent disk checks.
  control = new SshPool({ ...target, port: linuxHost.port, connectTimeoutMs: 15000, commandTimeoutMs: 30000, maxOutputChars: 8192 }, { knownHostsFile })
  const probe = await control.exec('uname -sr && id -un && cmake --version && ctest --version')
  assert.equal(probe.code, 0)
  assert.match(probe.stdout, /^Linux .*WSL2.*\ndshcheck\n/)
  console.log(process.platform, process.version, 'dsh-remote', candidate.version, '→', probe.stdout.trim())
  const fsLinux = await control.sftp()
  await fsLinux.mkdir(project)
  await fsLinux.mkdir(project + '/src')
  const source = project + '/src/main.c'
  const cmake = project + '/CMakeLists.txt'
  const initial = [
    'cmake_minimum_required(VERSION 3.21)', 'project(review C)', 'enable_testing()',
    'add_executable(app src/main.c)', 'add_test(NAME output COMMAND app)',
    'add_test(NAME delay COMMAND "${CMAKE_COMMAND}" -E sleep 5)', '',
  ].join('\n')
  await fsLinux.writeFile(source, Buffer.from(broken))
  await fsLinux.writeFile(cmake, Buffer.from(initial))
  const { post, errors, dismiss, clientLoaded } = await web()
  const machine = await post('/dsh-remote/machines', { ...target, name: 'Ubuntu SSH' })
  const mirror = await post('/dsh-remote/mirror', { path: project, machineId: machine.machine.id })
  assert.match(mirror.localMirror, /^[a-z]:\\/i)
  await post('/agent-e2e/start', { mirror: mirror.localMirror })
  await page.evaluate(() => localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'remote-build-e2e' })))
  await page.reload()
  await dismiss()
  const launch = page.locator('[data-rw-review-turn]').last()
  await launch.waitFor({ timeout: 60000 })
  assert.ok(clientLoaded(), 'Chrome must render the installed plugin client')
  assert.equal((await fsLinux.readFile(source)).toString(), fixed)
  assert.equal((await fsLinux.readFile(project + '/dist/app')).subarray(0, 4).toString(), '\x7fELF')
  assert.match(await page.locator('body').innerText(), /远端 GCC 编译通过/)
  console.log('PASS: Windows DSH edited the Linux source in a Unicode path and built a Linux ELF')
  const panel = page.locator('[data-rw-project-review]')
  const check = key => panel.locator('[data-rw-check="' + key + '"]')
  const capture = name => page.screenshot({ path: evidenceFile(name + '.png') })
  const starts = () => records.filter(r => r.op === 'ctestStart')
  const submit = async () => {
    await check('plan').click()
    const plan = panel.locator('[data-rw-ctest-plan]')
    await plan.waitFor()
    assert.ok((await panel.innerText()).includes(project))
    assert.match(await plan.innerText(), /cmake -S src -B build.*ctest --test-dir build/s)
    const response = page.waitForResponse(r => r.url().endsWith('/dsh-remote/studio') && r.request().postDataJSON()?.op === 'ctestStart')
    await check('start').click()
    const body = await (await response).json()
    assert.match(body.id, /^[a-f0-9]{32}$/)
    return body.id
  }
  await launch.click()
  const first = await submit()
  await panel.getByText('正在运行项目检查', { exact: true }).waitFor()
  await capture('running')
  assert.ok(sockets.size, 'No active client SSH connection')
  for (const socket of sockets) socket.destroy()
  await sleep(500)
  await page.reload()
  await dismiss()
  await launch.click()
  const matched = panel.getByText('本次核对的文件与通过测试的副本一致', { exact: true })
  await matched.waitFor()
  assert.match(await panel.innerText(), /通过 2 \/ 2/)
  assert.ok(sockets.size, 'Expected a new client SSH connection after disconnect')
  assert.equal(starts().length, 1)
  await check('log').click()
  const jobs = page.locator('[data-rw-studio="jobs"]')
  await jobs.getByText(/100% tests passed/).first().waitFor()
  assert.ok(records.some(r => r.op === 'log' && r.id === first))
  await capture('original-log')
  console.log('PASS: original CTest job and log survived a real SSH disconnect and page reload')
  await fsLinux.writeFile(cmake, Buffer.from(initial + 'add_test(NAME new_case COMMAND app)\n'))
  await jobs.getByRole('button', { name: '核对测试结果', exact: true }).click()
  await panel.getByText('上次通过后项目输入已变更，需复验', { exact: true }).waitFor()
  await capture('stale')
  assert.equal(starts().length, 1)
  const second = await submit()
  assert.notEqual(second, first)
  await matched.waitFor()
  assert.match(await panel.innerText(), /通过 3 \/ 3/)
  assert.equal(starts().length, 2)
  assert.deepEqual(errors, [])
  await capture('rechecked')
  console.log('PASS: stale 2/2 suppressed and 3/3 passed after explicit confirmation')
}

try {
  await run()
} catch (error) {
  if (page) await page.screenshot({ path: evidenceFile('failure.png') }).catch(() => {})
  throw error
} finally {
  fs.writeFileSync(evidenceFile('operations.json'), JSON.stringify(records, null, 2))
  await browser?.close()
  host?.kill()
  control?.close()
  for (const socket of sockets) socket.destroy()
  relay?.close()
  sshd?.kill()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 })
}
