import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/unidock.js', import.meta.url))
const packager = fileURLToPath(new URL('../../../scripts/package-cli.mjs', import.meta.url))
const secret = 'ghp_' + 'abcdef1234567890'.repeat(2)

function sandbox(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'unidock-e2e-'))
  t.after(() => {
    try {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch {
      // Best-effort temp cleanup on Windows when a just-exited child handle lags.
    }
  })
  const home = path.join(cwd, '.unidock')
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: path.join(cwd, '.codex'), UNIDOCK_HOME: home }
  delete env.CURSOR_HOME
  delete env.OPENCODE_CONFIG_DIR
  delete env.NODE_PATH
  delete env.NODE_OPTIONS
  async function run(args, expected = 0, script = cli) {
    const { status, stdout, stderr } = await new Promise((resolve, reject) => {
      execFile(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: script === packager ? 45000 : 15000, signal: t.signal },
        (error, stdout, stderr) => {
          // Nonzero CLI exit codes are part of the contract. Spawn failures and timeouts always fail the test.
          if (error && !Number.isInteger(error.code)) return reject(error)
          resolve({ status: error?.code ?? 0, stdout, stderr })
        })
    })
    assert.equal(status, expected, args[0] + ' exited unexpectedly: ' + stderr)
    assert.ok(!(stdout + stderr).includes(secret.slice(0, 10)), 'credential fragment in CLI output')
    return expected ? stderr : stdout.trim()
  }
  return { cwd, env, home, run, json: async (...args) => JSON.parse(await run([...args, '--json'])) }
}

// Send successive requests over the same real process, including split and mixed frames.
async function connect(t, { cwd, env }, script = cli) {
  const child = spawn(process.execPath, [script, 'mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', s => { errors += s })
  async function close() {
    if (!child.stdin.writableEnded) child.stdin.end()
    const [code] = await exited
    assert.equal(code, 0, errors)
    assert.equal(errors, '')
  }
  t.after(close)
  const chunks = child.stdout[Symbol.asyncIterator]()
  let buffer = Buffer.alloc(0)
  let id = 0
  async function more() {
    const { done, value } = await chunks.next()
    assert.ok(!done, 'Unexpected MCP EOF ' + errors)
    buffer = Buffer.concat([buffer, value])
  }
  async function request(method, params = {}, framed = false) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }))
    let reply
    if (framed) {
      child.stdin.write('Content-Len')
      child.stdin.write('gth: ' + body.length + '\r\nContent-Type: application/json\r\n\r\n')
      const split = Math.max(1, body.findIndex(n => n > 127) + 1)
      child.stdin.write(body.subarray(0, split))
      child.stdin.write(body.subarray(split))
      while (!buffer.includes('\r\n\r\n')) await more()
      const end = buffer.indexOf('\r\n\r\n')
      const header = buffer.toString('ascii', 0, end)
      assert.match(header, /^Content-Length: \d+$/i)
      const size = Number(header.split(':')[1])
      buffer = buffer.subarray(end + 4)
      while (buffer.length < size) await more()
      reply = buffer.subarray(0, size)
      buffer = buffer.subarray(size)
    } else {
      child.stdin.write(Buffer.concat([body, Buffer.from('\n')]))
      while (!buffer.includes(10)) await more()
      reply = buffer.subarray(0, buffer.indexOf(10))
      buffer = buffer.subarray(reply.length + 1)
    }
    assert.ok(!reply.includes(secret.slice(0, 10)), 'credential fragment in MCP response')
    const message = JSON.parse(reply)
    assert.equal(message.jsonrpc, '2.0')
    assert.equal(message.id, id)
    return message
  }
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: '测试', version: '1' } }, true)
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.equal(init.result.serverInfo.name, 'unidock')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.deepEqual((await request('ping')).result, {})
  async function call(name, args = {}, error, framed = false) {
    const response = await request('tools/call', { name, arguments: args }, framed)
    assert.equal(response.error, undefined)
    const { content, isError, structuredContent } = response.result
    assert.equal(Boolean(isError), Boolean(error), name + ' ' + content[0].text)
    const data = JSON.parse(content[0].text)
    if (error) assert.equal(data.code, error)
    else assert.deepEqual(data, structuredContent)
    return data
  }
  return { call, request, close }
}

export { connect, packager, sandbox, secret }
