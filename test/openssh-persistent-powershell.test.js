// SystemOpenSshPool integration for the persistent PowerShell option (#352).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { SystemOpenSshPool } from '../lib/openssh.js'

function worker() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.state = { cwd: '/root', env: {} }
  child.stdin = {
    write(line) {
      const job = JSON.parse(line)
      setImmediate(() => {
        const [verb, ...rest] = job.command.split(' ')
        const arg = rest.join(' ')
        let code = 0, stdout = ''
        if (verb === 'cd') child.state.cwd = arg
        else if (verb === 'pwd') stdout = child.state.cwd + '\n'
        else if (verb === 'setx') child.state.env[arg.split('=')[0]] = arg.split('=').slice(1).join('=')
        else if (verb === 'echo') stdout = (arg.startsWith('$env:') ? child.state.env[arg.slice(5)] : arg) + '\n'
        const payload = Buffer.from(JSON.stringify({ id: job.id, code, stdout, stderr: '' })).toString('base64')
        child.stdout.emit('data', Buffer.from('__DSH_PWSH_RESULT__' + payload + '\n'))
      })
      return true
    },
  }
  child.kill = () => { child.killed = true; child.emit('close', 0) }
  return child
}

test('persistentPowerShell uses one runspace for pool.exec and close() reaps it', async () => {
  const children = []
  const pool = new SystemOpenSshPool({
    host: 'example.internal', port: 22, username: 'root', privateKeyPath: '',
    persistentPowerShell: true, backend: 'openssh', sshBinary: 'ssh',
    hostKeyMode: 'off', connectTimeoutMs: 1000, commandTimeoutMs: 1000, maxOutputChars: 10000,
  }, { spawn: (command, args) => {
    const child = worker()
    child.args = [command, ...args]
    children.push(child)
    return child
  } })
  pool.platform = 'windows'
  await pool.exec('cd /work')
  await pool.exec('setx FOO=bar')
  const cwd = await pool.exec('pwd')
  const foo = await pool.exec('echo $env:FOO')
  assert.equal(cwd.stdout, '/work\n')
  assert.equal(foo.stdout, 'bar\n')
  assert.equal(children.length, 1)
  assert.ok(children[0].args.includes('pwsh'))
  assert.ok(children[0].args.includes('-EncodedCommand'))
  pool.close()
  assert.equal(children[0].killed, true, 'pool teardown must kill the runspace')
})
