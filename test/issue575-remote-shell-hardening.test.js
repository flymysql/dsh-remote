// Issue #575 — the generated Windows terminal helpers.
//
//   5. The `.cmd` launcher baked paths straight into `set "X=…"`. cmd expands
//      `%VAR%` even inside those quotes, so a path containing `%` was mangled or
//      substituted; an embedded `"` would close the quote and let the rest of the
//      value run as commands. The credential-bridge wrapper also exec'd a BARE
//      `node`, which does not exist on an Electron-only host — so the saved-
//      password terminal failed exactly where the bridge was needed.
//   6. `appendPathEntry`'s undo closure is documented as "safe to call more than
//      once" but decremented the refcount on every call: one duplicated dispose
//      pulled the launcher directory off PATH while another registration was
//      still live.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  appendPathEntry,
  launcherSource,
  writeLauncher,
  writeTermSecretHelpers,
} from '../lib/remote-shell.js'

// ── 5a) batch escaping of every baked path ─────────────────────────────────

test('the Windows launcher doubles % so a path with a percent survives cmd', () => {
  const source = launcherSource({
    platform: 'win32',
    childPath: 'C:\\pkg%TMP%\\remote-shell-child.cjs',
    machinesFile: 'C:\\users%USERNAME%\\machines.json',
    nodePath: 'C:\\runtime%arch%\\node.exe',
    electronPath: 'C:\\app%build%\\Harness.exe',
  })
  assert.match(source, /set "DSH_CHILD=C:\\pkg%%TMP%%\\remote-shell-child\.cjs"/)
  assert.match(source, /set "DSH_MACHINES=C:\\users%%USERNAME%%\\machines\.json"/)
  assert.match(source, /set "DSH_NODE=C:\\runtime%%arch%%\\node\.exe"/)
  assert.match(source, /"C:\\app%%build%%\\Harness\.exe" "%DSH_CHILD%" --machines "%DSH_MACHINES%"/,
    'the Electron fallback command line must be escaped the same way')
})

test('a value that cannot be quoted safely is dropped instead of injected', () => {
  // DSH_REMOTE_TERMINAL_NODE is user-controlled: an embedded quote would close
  // `set "DSH_NODE=…"` and let the rest of the value run as commands.
  const source = launcherSource({
    platform: 'win32',
    childPath: 'C:\\pkg\\child.cjs',
    machinesFile: 'C:\\m.json',
    nodePath: 'C:\\node.exe" & calc & "',
  })
  assert.doesNotMatch(source, /calc/, 'the injected command must not reach the .cmd file')
  assert.match(source, /set "DSH_NODE="\r\n/, 'the unquotable value is refused (assigned empty)')
})

// ── 5b) the askpass wrapper falls back to Electron ─────────────────────────

test('the askpass wrapper on an Electron-only host re-enters the Electron binary as node', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-askpass-'))
  try {
    const wrote = writeTermSecretHelpers({
      dir,
      platform: 'win32',
      nodePath: '',
      electronPath: 'C:\\dsh\\Harness.exe',
    })
    const wrapper = readFileSync(wrote.wrapper, 'utf8')
    assert.equal(path.basename(wrote.wrapper), 'term-askpass.cmd')
    assert.match(wrapper, /for \/f "delims=" %%N in \('where node 2\^>nul'\)/, 'node on PATH is tried first')
    assert.match(wrapper, /set "ELECTRON_RUN_AS_NODE=1"/)
    assert.match(wrapper, /"C:\\dsh\\Harness\.exe" "%~dp0term-askpass\.cjs" %\*/)
    assert.match(wrapper, /"%DSH_ASKPASS_NODE%" "%~dp0term-askpass\.cjs" %\*/)
    assert.ok(wrapper.includes('\r\n'), 'cmd needs CRLF or it mis-parses labels')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a wrapper with no interpreter at all says so and exits 127', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-askpass-bare-'))
  try {
    const wrote = writeTermSecretHelpers({ dir, platform: 'win32', nodePath: '' })
    const wrapper = readFileSync(wrote.wrapper, 'utf8')
    assert.doesNotMatch(wrapper, /ELECTRON_RUN_AS_NODE/, 'nothing to re-enter on a plain node install')
    assert.doesNotMatch(wrapper, /"" /, 'cmd would treat a quoted-empty program as a missing command')
    assert.match(wrapper, /no node interpreter found/)
    assert.match(wrapper, /exit \/b 127/)
    assert.match(wrapper, /:askpass/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the askpass wrapper escapes a percent in the baked node path too', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-remote-575-askpass-pct-'))
  try {
    const wrote = writeTermSecretHelpers({ dir, platform: 'win32', nodePath: 'C:\\no%de%\\node.exe' })
    assert.match(readFileSync(wrote.wrapper, 'utf8'), /set "DSH_ASKPASS_NODE=C:\\no%%de%%\\node\.exe"/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('writeLauncher hands the Electron fallback to the askpass helper', () => {
  const writes = new Map()
  writeLauncher({
    dir: 'C:\\shell',
    platform: 'win32',
    childPath: 'C:\\pkg\\child.cjs',
    machinesFile: 'C:\\m.json',
    nodePath: '',
    electronPath: 'C:\\dsh\\Harness.exe',
    fs: {
      mkdirSync: () => {},
      writeFileSync: (file, data) => writes.set(path.basename(file), data),
      chmodSync: () => {},
    },
  })
  const wrapper = writes.get('term-askpass.cmd')
  assert.ok(wrapper, 'the Windows askpass wrapper is written')
  assert.match(wrapper, /set "ELECTRON_RUN_AS_NODE=1"/, 'writeLauncher must pass electronPath through')
})

test('writeLauncher omits the Electron fallback when electronPath contains rejected cmd characters', () => {
  const writes = new Map()
  writeLauncher({
    dir: 'C:\\shell',
    platform: 'win32',
    childPath: 'C:\\pkg\\child.cjs',
    machinesFile: 'C:\\m.json',
    nodePath: '',
    electronPath: 'C:\\bad"path\\electron.exe',
    fs: {
      mkdirSync: () => {},
      writeFileSync: (file, data) => writes.set(path.basename(file), data),
      chmodSync: () => {},
    },
  })
  assert.doesNotMatch(writes.get('remote ssh.cmd'), /ELECTRON_RUN_AS_NODE/)
  assert.doesNotMatch(writes.get('term-askpass.cmd'), /ELECTRON_RUN_AS_NODE/)
})

// ── 6) appendPathEntry: one undo releases one count ────────────────────────

test('a duplicated undo releases only ONE reference count', () => {
  const env = { PATH: '/usr/bin' }
  const dir = '/opt/dsh/launchers'
  const first = appendPathEntry(dir, env)
  const second = appendPathEntry(dir, env)
  assert.equal(env.PATH, '/usr/bin' + path.delimiter + dir)
  // A reload can dispatch the same cleanup twice; the second call must not drop
  // the count of the registration that is still live.
  first()
  first()
  assert.equal(env.PATH, '/usr/bin' + path.delimiter + dir, 'the live registration keeps its PATH entry')
  second()
  assert.equal(env.PATH, '/usr/bin', 'the last release removes it')
})
