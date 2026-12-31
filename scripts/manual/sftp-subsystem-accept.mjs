// Exercise the installed plugin against the target OS's actual OpenSSH SFTP
// subsystem over an authenticated loopback SSH channel. No system service,
// account, shell access or persistent host key is needed on the runner.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [subsystem, root] = process.argv.slice(2)
assert.ok(path.isAbsolute(subsystem) && fs.statSync(subsystem).isFile())
const require = createRequire(path.resolve(root, 'package.json'))
const { Client, Server, utils } = require('./lib/vendor/ssh2')
const load = name => import(pathToFileURL(path.resolve(root, 'lib', name + '.js')))
const { toSftpPath, relPathUnder } = await load('paths')
const { checkRemoteSandbox } = await load('remote-sandbox')
const { buildSftpSurface } = await load('sftp-surface')
const { name, version } = require('./package.json')
assert.equal(name, 'dsh-remote')
const scratch = fs.mkdtempSync(path.join(tmpdir(), 'dsh-sftp-'))
const workspace = path.join(scratch, 'project 文件')
const sibling = path.join(scratch, 'neighbor.txt')
const data = Buffer.from('项目文件\n')
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const key = privateKey.export({ type: 'pkcs1', format: 'pem' })
const fingerprint = utils.parseKey(key).getPublicSSH()
const password = randomBytes(32).toString('hex')
let child
const server = new Server({ hostKeys: [key] }, peer => {
  peer.on('authentication', ctx => {
    if (ctx.method === 'password' && ctx.username === 'fixture' && ctx.password === password) ctx.accept()
    else ctx.reject(['password'])
  }).on('ready', () => peer.on('session', accept => {
    accept().on('subsystem', (open, reject, data) => {
      if (child || data.name !== 'sftp') return reject()
      const channel = open()
      child = spawn(subsystem, [], { cwd: workspace, stdio: ['pipe', 'pipe', 'inherit'] })
      channel.pipe(child.stdin)
      child.stdout.pipe(channel)
      channel.once('close', () => child.stdin.end())
    })
  }))
})
const client = new Client()
try {
  fs.mkdirSync(workspace)
  fs.writeFileSync(sibling, 'untouched')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  client.connect({ host: '127.0.0.1', port: server.address().port, username: 'fixture',
    password, hostVerifier: k => fingerprint.equals(k), readyTimeout: 10000 })
  await once(client, 'ready')
  const channel = await new Promise((resolve, reject) =>
    client.sftp((error, sftp) => error ? reject(error) : resolve(sftp)))
  const sftp = buildSftpSurface(channel, { commandTimeoutMs: 10000 })
  const wire = toSftpPath(workspace)
  const windows = process.platform === 'win32'
  if (windows) assert.match(wire, /^\/[A-Za-z]:\//)
  const parent = windows ? '..\\' : '../'
  const target = wire + '/sub/' + parent + 'result.txt'
  const allowed = file => checkRemoteSandbox({ mode: 'workspace-write', operation: 'write',
    workspaceRoot: workspace, path: file }).allowed
  assert.equal(relPathUnder(workspace, target), 'result.txt')
  assert.ok(allowed(target))
  await sftp.writeFile(target, data)
  assert.deepEqual(await sftp.readFile(path.join(workspace, 'result.txt')), data)
  assert.deepEqual(fs.readFileSync(path.join(workspace, 'result.txt')), data)
  assert.ok((await sftp.readdir(wire)).some(f => f.filename === 'result.txt'))
  const outside = wire + '/' + parent + 'neighbor.txt'
  assert.equal(relPathUnder(workspace, outside), null)
  assert.equal(allowed(outside), false)
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'untouched')
  await sftp.unlink(target)
  assert.equal(fs.existsSync(path.join(workspace, 'result.txt')), false)
  console.log('PASS: OpenSSH SFTP subsystem', process.platform, name, version,
    'read, list, write and remove inside Unicode workspace, sibling refused')
} finally {
  client.end()
  server.close()
  if (child && child.exitCode == null && child.signalCode == null) {
    const closed = once(child, 'close')
    child.kill()
    await closed
  }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
}
