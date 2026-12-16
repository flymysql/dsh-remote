import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { baseSshArgs } from '../lib/openssh.js'

test('_openSftpChannel places -- before destination', () => {
  const src = readFileSync(new URL('../lib/openssh.js', import.meta.url), 'utf8')
  assert.match(src, /'-s',\s*'--',\s*this\.destination\(\),\s*'sftp'/)
})

test('baseSshArgs ProxyCommand escapes % tokens, terminates options with --, and quotes for win32', () => {
  const posixArgs = baseSshArgs({
    host: 'target.example',
    username: 'alice',
    proxy: { host: 'bastion.example', username: 'jump', port: 2222, privateKeyPath: '/tmp/key%h' },
  }, { platform: 'linux' })
  const pcPosix = posixArgs.find((a) => a.startsWith('ProxyCommand='))
  assert.ok(pcPosix)
  assert.match(pcPosix, /ssh -W %h:%p .* -- 'jump@bastion\.example'$/)
  assert.match(pcPosix, /'\/tmp\/key%%h'/, 'percent inside option values must be doubled to avoid OpenSSH token expansion')

  const winArgs = baseSshArgs({
    host: 'target.example',
    username: 'alice',
    proxy: { host: 'bastion.example', username: 'jump', port: 2222, privateKeyPath: 'C:\\keys\\id_ed25519' },
  }, { platform: 'win32' })
  const pcWin = winArgs.find((a) => a.startsWith('ProxyCommand='))
  assert.ok(pcWin)
  assert.match(pcWin, /ssh -W %h:%p .* -- "jump@bastion\.example"$/)
  assert.doesNotMatch(pcWin, /'jump@bastion\.example'/, 'win32 ProxyCommand must not rely on POSIX single quotes')
})

test('baseSshArgs rejects option-like or metacharacter-bearing proxy host/username', () => {
  assert.throws(() => baseSshArgs({
    host: 'target.example',
    proxy: { host: '-oProxyCommand=id', username: 'jump' },
  }), /unsafe proxy host/)
  assert.throws(() => baseSshArgs({
    host: 'target.example',
    proxy: { host: 'bastion&calc', username: 'jump' },
  }), /unsafe proxy host/)
  assert.throws(() => baseSshArgs({
    host: 'target.example',
    proxy: { host: 'bastion.example', username: '-jump' },
  }), /unsafe proxy username/)
  assert.throws(() => baseSshArgs({
    host: 'target.example',
    proxy: { host: 'bastion.example', username: 'jump%h' },
  }), /unsafe proxy username/)
})
