// The openssh backend promises to check host keys WITH SSH ITSELF, against the
// user's own known_hosts (lib/openssh.js header, docs/reference.zh.md). It used
// to override UserKnownHostsFile with a plugin-owned file on every connection,
// so a key the user had already pinned was never consulted.
//
// 2.0.1 and earlier recorded openssh keys in that plugin file, though. Dropping
// it from the trust path turns those hosts into NEW hosts on upgrade —
// accept-new accepts whatever key is offered and `verify` refuses a host that
// used to work. So while the legacy file exists ssh gets BOTH files: the user's
// known_hosts first (new keys append there), the legacy file second.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ActivePool } from '../lib/pool.js'
import { SystemOpenSshPool, baseSshArgs, sshBinaryAvailable } from '../lib/openssh.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const baseConfig = (over = {}) => ({
  host: 'example.internal',
  port: 22,
  username: 'root',
  password: '',
  privateKeyPath: '',
  passphrase: '',
  useAgent: false,
  keyboardInteractive: false,
  hostKeyMode: 'accept-new',
  connectTimeoutMs: 10000,
  commandTimeoutMs: 5000,
  maxOutputChars: 10000,
  backend: 'openssh',
  ...over,
})

const JSON_REGISTRY = () => '/registry/known_hosts.json'

// ── unit: what reaches the ssh command line ─────────────────────────────────

test('a list of known_hosts files becomes one quoted UserKnownHostsFile value', () => {
  const args = baseSshArgs(baseConfig({
    knownHostsFile: ['/home/someone/.ssh/known_hosts', '/tmp/my dir/known_hosts'],
  }))
  const value = args.find((a) => a.startsWith('UserKnownHostsFile='))
  assert.ok(value, 'the option must be present')
  assert.equal(value, 'UserKnownHostsFile=/home/someone/.ssh/known_hosts "/tmp/my dir/known_hosts"')
  // The space must not split the second path into two files.
  assert.equal(value.split(/\s+(?=(?:[^"]*"[^"]*")*[^"]*$)/).length, 2)
})

test('an explicit null keeps ssh on its own default known_hosts', () => {
  const pool = new SystemOpenSshPool(baseConfig(), { knownHostsFile: JSON_REGISTRY, opensshKnownHostsFile: null })
  try {
    assert.equal(pool._argConfig().knownHostsFile, undefined, 'no override may reach the CLI')
    assert.equal(baseSshArgs(pool._argConfig()).join(' ').includes('UserKnownHostsFile'), false)
    assert.match(baseSshArgs(pool._argConfig()).join(' '), /StrictHostKeyChecking=accept-new/)
  } finally {
    pool.close()
  }
})

test('an omitted option still falls back, so #118 cannot come back', () => {
  const legacy = new SystemOpenSshPool(baseConfig(), { knownHostsFile: JSON_REGISTRY })
  try {
    assert.equal(legacy._argConfig().knownHostsFile, '/registry/known_hosts.json')
  } finally {
    legacy.close()
  }
})

test('ActivePool forwards the list to the openssh delegate', () => {
  const list = ['/home/someone/.ssh/known_hosts', '/plugin/known_hosts']
  const pool = new ActivePool(baseConfig(), { knownHostsFile: JSON_REGISTRY, opensshKnownHostsFile: () => list })
  try {
    assert.deepEqual(pool.delegate._argConfig().knownHostsFile, list)
  } finally {
    pool.close()
  }
})

test('production consults the user file AND the legacy plugin file while it exists', () => {
  const source = readFileSync(path.join(root, 'lib', 'main.js'), 'utf8')
  assert.match(source, /const opensshKnownHostsFile = \(\) => \{/)
  assert.match(source, /existsSync\(legacy\)/)
  assert.match(source, /\.ssh', 'known_hosts'/)
  assert.match(source, /return \[path\.join\(homedir\(\), '.ssh', 'known_hosts'\), legacy\]/)
  assert.equal(/opensshKnownHostsFile = null/.test(source), false)
})

// ── integration: real ssh against a fake sshd ───────────────────────────────

const skip = sshBinaryAvailable('ssh') ? false : 'no `ssh` on PATH — the openssh backend cannot run here'

async function withSshServer(fn) {
  const srv = await startFakeSsh({ users: {}, silent: true })
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-known-hosts-continuity-'))
  try {
    await fn({ srv, dir })
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** One connection with accept-new: ssh writes the host key line for us. */
async function learnHostKeyLine(srv, dir) {
  const seedFile = path.join(dir, 'seed-known_hosts')
  const seed = new ActivePool(baseConfig({ host: '127.0.0.1', port: srv.port }), {
    knownHostsFile: JSON_REGISTRY,
    opensshKnownHostsFile: () => seedFile,
  })
  try {
    const res = await seed.exec('echo seed')
    assert.equal(res.code, 0, 'seed connect failed: ' + (res.stderr || ''))
    const line = readFileSync(seedFile, 'utf8').split('\n').find(Boolean)
    assert.ok(line && line.includes('ssh-ed25519'), 'ssh did not record a host key line')
    return line
  } finally {
    seed.close()
  }
}

/** Connect against the given known_hosts file list. */
async function connectWith(srv, list, hostKeyMode = 'verify') {
  const pool = new ActivePool(baseConfig({ host: '127.0.0.1', port: srv.port, hostKeyMode }), {
    knownHostsFile: JSON_REGISTRY,
    opensshKnownHostsFile: () => list,
  })
  try {
    return await pool.exec('echo verified')
  } finally {
    pool.close()
  }
}

test('a host recorded only in the legacy plugin file still verifies after the upgrade', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const line = await learnHostKeyLine(srv, dir)
    const legacy = path.join(dir, 'legacy-known_hosts')
    const user = path.join(dir, 'user-known_hosts')
    writeFileSync(legacy, line + '\n')
    const res = await connectWith(srv, [user, legacy])
    assert.equal(res.code, 0, 'a pre-upgrade record must still verify: ' + (res.stderr || ''))
  })
})

test('a host recorded only in the user known_hosts verifies too', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const line = await learnHostKeyLine(srv, dir)
    const user = path.join(dir, 'user-known_hosts')
    const legacy = path.join(dir, 'legacy-known_hosts')
    writeFileSync(user, line + '\n')
    const res = await connectWith(srv, [user, legacy])
    assert.equal(res.code, 0, 'the user file must be consulted: ' + (res.stderr || ''))
  })
})

/** A valid known_hosts line for the same host but a different key. */
function otherKeyLine(dir, line) {
  const keyPath = path.join(dir, 'other-key')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath])
  const pub = readFileSync(keyPath + '.pub', 'utf8').trim().split(/\s+/)
  return line.split(/\s+/)[0] + ' ' + pub[0] + ' ' + pub[1] + '\n'
}

test('when the two files disagree, ssh accepts a key that matches either file (OpenSSH semantics)', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const line = await learnHostKeyLine(srv, dir)
    const legacy = path.join(dir, 'legacy-known_hosts')
    const user = path.join(dir, 'user-known_hosts')
    writeFileSync(legacy, line + '\n')
    writeFileSync(user, otherKeyLine(dir, line))

    // Multiple UserKnownHostsFile entries are one verification set: ssh accepts
    // a key found in ANY of them. That is its documented behaviour (and the
    // reason the legacy file can be a second source without locking users out).
    const res = await connectWith(srv, [user, legacy])
    assert.equal(res.code, 0, 'a matching key in either file is accepted: ' + (res.stderr || ''))
  })
})

test('verify mode refuses a host that no file has a matching key for', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const line = await learnHostKeyLine(srv, dir)
    const legacy = path.join(dir, 'legacy-known_hosts')
    const user = path.join(dir, 'user-known_hosts')
    writeFileSync(user, otherKeyLine(dir, line))
    // legacy does not exist → only the (wrong) user key is consulted.

    const res = await connectWith(srv, [user, legacy])
    assert.notEqual(res.code, 0, 'an unknown key must not be accepted in verify mode')
    assert.match(String(res.stderr || ''), /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/)
  })
})

test('known_hosts paths containing spaces still reach ssh as two files', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const line = await learnHostKeyLine(srv, dir)
    const spaced = path.join(dir, 'dir with space')
    mkdirSync(spaced, { recursive: true })
    const user = path.join(spaced, 'user known_hosts')
    const legacy = path.join(spaced, 'legacy known_hosts')
    writeFileSync(user, line + '\n')
    const res = await connectWith(srv, [user, legacy])
    assert.equal(res.code, 0, 'quoted paths must be parsed as one file each: ' + (res.stderr || ''))
  })
})

test('accept-new appends a new host to the first file and leaves legacy records alone', { skip }, async () => {
  await withSshServer(async ({ srv, dir }) => {
    const user = path.join(dir, 'user known_hosts')
    const legacy = path.join(dir, 'legacy known_hosts')
    const before = '# existing plugin file\n'
    writeFileSync(legacy, before)
    const result = await connectWith(srv, [user, legacy], 'accept-new')
    assert.equal(result.code, 0, result.stderr)
    assert.match(readFileSync(user, 'utf8'), /ssh-ed25519/)
    assert.equal(readFileSync(legacy, 'utf8'), before)
  })
})
