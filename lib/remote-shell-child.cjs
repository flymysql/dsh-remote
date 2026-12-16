#!/usr/bin/env node
/**
 * The program the host terminal runs when the user picks the "Remote SSH" shell.
 *
 * It is started by a generated launcher (see `remote-shell.js`) inside the
 * session's working directory, resolves which remote checkout that directory
 * belongs to, and then replaces itself with `ssh`. Inheriting stdio is the whole
 * point: the local pty stays in charge of the screen, so resize and key handling
 * keep working without this script knowing anything about terminals.
 *
 * Plain CommonJS on purpose: it is spawned as a standalone script, and it must
 * not depend on how the plugin package itself is loaded.
 */

'use strict'

const { spawn } = require('node:child_process')
const { existsSync, fstatSync, lstatSync, readFileSync, realpathSync } = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { posixViaSh, quotePosix } = require('./posix-shell.cjs')

/** Name of the marker the host half writes into every local mirror root. */
const META_FILE = '.dsh-remote-meta.json'
/** How far up from the working directory a marker may be found. */
const MAX_WALK_UP = 12

/**
 * Read and parse a JSON file, returning undefined for anything unusable.
 * @param {string} file
 * @returns {any}
 */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function canonicalPath(p) {
  const abs = path.resolve(p)
  try { return realpathSync(abs) } catch { return abs }
}

function isInsideMirrorRoot(root, candidate) {
  const rel = path.relative(root, candidate)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function assertSafeSshToken(value, label) {
  const s = String(value || '')
  if (!s) throw new Error(`invalid ssh ${label}: empty`)
  if (s.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(s)) {
    throw new Error(`unsafe ssh ${label}: ${JSON.stringify(s)}`)
  }
  return s
}

/**
 * Find the mirror root that contains `cwd` by walking upwards for the marker.
 * When `deps.mirrorRoot` is provided, only markers strictly inside that root
 * are trusted so an untrusted local repository cannot spoof a remote mirror.
 * @param {string} cwd - session working directory
 * @param {{ exists?: (p: string) => boolean, readJsonFile?: (p: string) => any, maxUp?: number, mirrorRoot?: string }} deps
 * @returns {{ dir: string, meta: object } | null}
 */
function findMirror(cwd, deps = {}) {
  const exists = deps.exists || ((p) => existsSync(p))
  const read = deps.readJsonFile || readJson
  const maxUp = deps.maxUp || MAX_WALK_UP
  const root = deps.mirrorRoot ? canonicalPath(deps.mirrorRoot) : ''
  let dir = path.resolve(cwd || '.')
  if (root && !isInsideMirrorRoot(root, canonicalPath(dir))) return null
  for (let depth = 0; depth <= maxUp; depth += 1) {
    // Only root/<machine>/<project> is created by mirrorDirectory. A
    // project subdirectory may contain a file of the same name.
    const physical = root && canonicalPath(dir)
    if (root && !isInsideMirrorRoot(root, physical)) break
    const marker = path.join(dir, META_FILE)
    if ((!root || path.relative(root, physical).split(path.sep).length === 2) && exists(marker)) {
      if (root && !deps.exists && !lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return null
      const meta = read(marker)
      if (meta && typeof meta === 'object' && meta.host) return { dir, meta }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Pick the saved connection that owns a mirror.
 *
 * The marker records the SSH alias when the machine was saved from
 * `~/.ssh/config` (issue #38), so the alias is the most precise key; otherwise
 * host + user + port identify it. A missing entry is not fatal — the marker
 * alone is enough to connect, and ssh will use its own defaults for the key.
 *
 * @param {object} meta - mirror marker
 * @param {{ list?: object[] }} registry - parsed `machines.json`
 * @returns {object | undefined}
 */
function matchMachine(meta, registry) {
  const list = registry && Array.isArray(registry.list) ? registry.list : []
  const port = Number(meta.port || 22)
  if (meta.alias) {
    const byAlias = list.find((m) => m && m.host === meta.alias)
    if (byAlias) return byAlias
  }
  return list.find((m) => m && m.host === meta.host
    && String(m.username || '') === String(meta.username || '')
    && Number(m.port || 22) === port)
}

// Paths and the outer sh -c boundary share the same POSIX quoting rules.
// WebAttach uses this same helper so both generated command paths quote identically.
/**
 * Build the `cd` half of the remote command, keeping `~` for the *remote* shell
 * to expand: the local home is not the remote home, so expanding it here would
 * silently land in the wrong directory.
 * @param {string} remotePath
 * @returns {string}
 */
function remoteCd(remotePath) {
  const raw = String(remotePath || '').trim()
  if (raw === '' || raw === '~') return 'cd "$HOME"'
  if (raw === '~/') return 'cd "$HOME"'
  if (raw.startsWith('~/')) return 'cd "$HOME"/' + quotePosix(raw.slice(2))
  return 'cd ' + quotePosix(raw)
}

/**
 * The remote command: land in the workspace, then hand over to a login shell.
 *
 * `exec` keeps the pty attached to a single interactive shell, so the exit code
 * the terminal sees is the shell's own, and a deleted workspace falls back to
 * `$HOME` instead of leaving a broken terminal. The POSIX script goes through
 * `sh -c` because sshd otherwise hands it to a possibly non-POSIX login shell
 * (fish/csh); the final interactive shell is still the user's own `$SHELL`.
 *
 * @param {string} remotePath
 * @returns {string}
 */
function remoteCommand(remotePath) {
  const script = `${remoteCd(remotePath)} 2>/dev/null || cd "$HOME"; exec "\${SHELL:-/bin/bash}" -l`
  return posixViaSh(script)
}

/** Absolute Windows path: `D:\x`, `D:/x`, or a `\\server\share` UNC path.
 * These cannot be the operand of a POSIX `cd`. */
const WINDOWS_REMOTE_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\)/

/**
 * Whether a remote workspace path is a Windows one.
 *
 * A Windows remote speaks cmd or PowerShell in its default shell, so the POSIX
 * `cd … || …; exec "$SHELL"` line would fail outright there — `2>/dev/null`,
 * `||` and `exec` are not cmd syntax at all. The marker records no remote
 * platform, but the path form is unambiguous: `/srv/x` and `~/x` are POSIX,
 * while `D:\x` and `\\server\share` are not valid POSIX paths.
 *
 * @param {string} p - `remotePath` from the mirror marker
 * @returns {boolean}
 */
function isWindowsRemotePath(p) {
  return WINDOWS_REMOTE_PATH.test(String(p || '').trim())
}

/**
 * Argument list (without the ssh binary) for one connection.
 *
 * `-tt` is mandatory: the terminal needs a tty even though a command is given,
 * otherwise the shell comes up non-interactive and every key press is ignored.
 * Options are pushed in order and never spliced between an `-o` and its value —
 * an inserted `-J` there once reached ssh as the value of `-o`, which aborted
 * every connection that used a jump host (issue #21).
 *
 * @param {object} target - `{ host, port, username, alias, remotePath }`
 * @param {object} [machine] - saved connection, for the key and transport hints
 *   (`terminalNoCommand` — issue #212 — makes the launcher dial a plain login)
 * @returns {string[]}
 */
function buildSshArgs(target, machine) {
  const args = ['-tt']
  const alias = target.alias || (machine && machine.useSshConfig ? machine.host : '')
  if (alias) {
    args.push('--', assertSafeSshToken(alias, 'alias'))
  } else {
    const port = Number(target.port || (machine && machine.port) || 22)
    if (port !== 22) args.push('-p', String(port))
    const key = machine && machine.privateKeyPath
    if (key && !machine.useAgent) args.push('-i', String(key))
    const host = assertSafeSshToken(target.host, 'host')
    const rawUser = target.username || (machine && machine.username) || ''
    const user = rawUser ? assertSafeSshToken(rawUser, 'username') : ''
    args.push('--', user ? `${user}@${host}` : host)
  }
  // A Windows workspace cannot be reached with the POSIX line: the remote's
  // default shell may be cmd or PowerShell, and picking one would be a guess.
  // Opening ssh with no command leaves the remote's own default shell in charge,
  // so the terminal still works; only the automatic `cd` is given up.
  //
  // Issue #212: the same no-command shape is available per machine for
  // JumpServer-class gateways, which allocate a remote PTY only for a plain
  // LOGIN — a session carrying a command comes up with no line discipline
  // (no ICRNL, no ZLE: keys look dead, or a `script` wrapper doubles the
  // terminal). A plain login gets a REAL pty from the gateway; the automatic
  // `cd` is traded for a working terminal.
  if (!isWindowsRemotePath(target.remotePath) && !(machine && machine.terminalNoCommand)) args.push(remoteCommand(target.remotePath))
  return args
}

/**
 * Prefer the OS OpenSSH binary on Windows. A PATH lookup there can reach an
 * MSYS2/git-bash `ssh`, which resolves `~/.ssh` against a different home and
 * makes keys saved by the host half look missing.
 * @param {string} [platform]
 * @param {object} [env]
 * @param {(p: string) => boolean} [exists]
 * @returns {string}
 */
function sshBinary(platform = process.platform, env = process.env, exists = existsSync) {
  if (platform === 'win32') {
    const system = env.SystemRoot || env.windir || 'C:\\Windows'
    const native = path.join(system, 'System32', 'OpenSSH', 'ssh.exe')
    if (exists(native)) return native
  }
  return 'ssh'
}

/**
 * The shell to fall back to when this directory is not a remote checkout.
 * @param {string} [platform]
 * @param {object} [env]
 * @returns {string}
 */
function localShell(platform = process.platform, env = process.env) {
  if (platform === 'win32') return env.ComSpec || 'cmd.exe'
  return env.SHELL || '/bin/sh'
}

/**
 * Parse the arguments the launcher passes.
 * @param {string[]} argv
 * @returns {{ machines?: string }}
 */
function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--machines' && argv[i + 1]) {
      out.machines = argv[i + 1]
      i += 1
    }
  }
  return out
}

/**
 * Resolve everything needed to connect from a working directory.
 * @param {{ cwd?: string, machines?: string, exists?: Function, readJsonFile?: Function }} input
 * @returns {{ target?: object, machine?: object, found: boolean }}
 */
function resolveTarget(input = {}) {
  const cwd = input.cwd || process.cwd()
  const mirrorRoot = input.mirrorRoot !== undefined
    ? input.mirrorRoot
    : (input.machines ? path.dirname(path.resolve(input.machines)) : undefined)
  const mirror = findMirror(cwd, mirrorRoot ? { ...input, mirrorRoot } : input)
  if (!mirror) return { found: false }
  const registry = input.machines ? (input.readJsonFile || readJson)(input.machines) : undefined
  const machine = matchMachine(mirror.meta, registry)
  const target = {
    host: mirror.meta.host,
    port: mirror.meta.port || (machine && machine.port) || 22,
    username: mirror.meta.username || (machine && machine.username) || '',
    alias: mirror.meta.alias || '',
    remotePath: mirror.meta.remotePath || (machine && machine.workspace) || '',
  }
  const relative = path.relative(mirror.dir, path.resolve(cwd))
  if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    const sep = isWindowsRemotePath(target.remotePath) ? '\\' : '/'
    target.remotePath = String(target.remotePath || '~').replace(/[\\/]+$/, '') + sep + relative.split(path.sep).join(sep)
  }
  return { found: true, target, machine, dir: mirror.dir }
}

/**
 * Whether stdin is a console this process can actually receive keys from.
 *
 * A terminal that inherits stdio from `ELECTRON_RUN_AS_NODE` gets pipes, not
 * the ConPTY console: output flows while every keystroke is dropped, leaving a
 * tab that looks alive and accepts nothing (issue #91). Detecting that here
 * turns a silent dead end into an explicit, actionable refusal. `isTTY` is the
 * cheap check; `fstat(0)` catches runtimes that never set the flag.
 *
 * @param {{ stdin?: object, fstat?: (fd: number) => any }} [deps]
 * @returns {boolean}
 */
function stdinIsInteractive(deps = {}) {
  const stdin = deps.stdin === undefined ? process.stdin : deps.stdin
  const fstat = deps.fstat || fstatSync
  if (stdin && stdin.isTTY === true) return true
  try {
    const stat = fstat(0)
    return Boolean(stat && typeof stat.isCharacterDevice === 'function' && stat.isCharacterDevice())
  } catch {
    return false
  }
}

/**
 * Whether the machine's password auth needs (and can use) the credential
 * bridge. Keys, agents and ssh-config aliases authenticate without us;
 * keyboard-interactive (OTP) prompts are per-login and must stay on the tty;
 * everything else with a stored credential (plaintext registry or OS keychain)
 * goes through the bridge.
 *
 * @param {object|undefined} machine - the matched registry record.
 * @returns {boolean}
 */
function needsAskpass(machine) {
  if (!machine) return false
  if (machine.useAgent || machine.useSshConfig || machine.keyboardInteractive) return false
  if (String(machine.privateKeyPath || '')) return false
  if (String(machine.password || '')) return true
  return Boolean(machine.credentialBackend && machine.credentialBackend !== 'plain')
}

/**
 * Ask the credential bridge whether it can actually answer, before ssh is told
 * to trust it exclusively.
 *
 * `SSH_ASKPASS_REQUIRE=force` (OpenSSH >= 8.4) means "never prompt on the tty":
 * if the bridge then fails (a stale token after a reload, a second host on the
 * same port, a 401, a helper that cannot reach the loopback listener) ssh has
 * NO other way to obtain the password and the user sees two `Permission denied`
 * lines with no prompt and no explanation. A bridge that cannot answer must
 * therefore degrade to the interactive prompt instead of dead-ending.
 *
 * The probe is the bridge's own route with the payload's own token: 200 with a
 * non-empty password = usable. Anything else (401/403/404/500, timeout, socket
 * error, malformed payload) = not usable.
 *
 * @param {object} machine
 * @param {string} termDir - the launcher's directory (DSH_TERM_DIR).
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
function probeBridge(machine, termDir) {
  return new Promise((resolve) => {
    let cfg
    try { cfg = JSON.parse(readFileSync(path.join(termDir, 'term-secret.json'), 'utf8')) } catch {
      resolve({ ok: false, reason: 'credential payload unreadable' })
      return
    }
    const base = String((cfg && cfg.url) || '').replace(/\/+$/, '')
    if (!cfg || !cfg.token || !base) {
      resolve({ ok: false, reason: 'credential payload incomplete' })
      return
    }
    let url
    try { url = new URL(base + '/dsh-remote/term-secret') } catch {
      resolve({ ok: false, reason: 'credential payload has an invalid url' })
      return
    }
    const body = JSON.stringify({
      host: String(machine.host || ''),
      port: Number(machine.port) || 22,
      username: String(machine.username || ''),
      alias: String(machine.alias || ''),
    })
    let settled = false
    let req
    const done = (ok, reason) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok, reason })
    }
    // Bound the entire probe, including a response that keeps trickling data.
    const timer = setTimeout(() => {
      done(false, 'bridge timed out')
      if (req) req.destroy()
    }, 3000)
    try {
      req = http.request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + cfg.token,
          'content-length': Buffer.byteLength(body),
        },
      }, (res) => {
        res.on('error', () => done(false, 'bridge response interrupted'))
        if (res.statusCode !== 200) {
          done(false, 'bridge answered HTTP ' + res.statusCode)
          res.resume()
          req.destroy()
          return
        }
        let buf = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          buf += chunk
          if (buf.length > 65536) {
            done(false, 'bridge response too large')
            req.destroy()
          }
        })
        res.on('end', () => {
          try {
            const parsed = JSON.parse(buf)
            if (parsed && parsed.ok && typeof parsed.password === 'string' && parsed.password.length > 0) {
              done(true, '')
              return
            }
            done(false, 'bridge returned no password')
          } catch { done(false, 'bridge answered malformed JSON') }
        })
      })
      req.on('error', (err) => done(false, 'bridge unreachable: ' + ((err && err.message) || err)))
      req.end(body)
    } catch {
      done(false, 'credential payload has invalid request options')
      if (req) req.destroy()
    }
  })
}

/**
 * Environment additions that route ssh's password prompt to the bridge helper.
 * Only applied after needsAskpass() holds and the bridge probe succeeds.
 *
 * `SSH_ASKPASS_REQUIRE=force` (OpenSSH ≥ 8.4) is what makes askpass run at all
 * on a tty; DISPLAY feeds prehistoric ssh builds. DSH_TS_* carries the machine
 * identity to the helper through the process environment.
 *
 * @param {object} machine
 * @param {string} termDir - the launcher's directory (DSH_TERM_DIR).
 * @param {string} [platform]
 * @returns {object} env entries to merge over process.env
 */
function askpassEnv(machine, termDir, platform = process.platform) {
  const wrapper = path.join(termDir, platform === 'win32' ? 'term-askpass.cmd' : 'term-askpass')
  return {
    SSH_ASKPASS: wrapper,
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY || 'dsh-remote:0',
    DSH_TS_HOST: String(machine.host || ''),
    DSH_TS_PORT: String(Number(machine.port) || 22),
    DSH_TS_USERNAME: String(machine.username || ''),
    DSH_TS_ALIAS: String(machine.alias || ''),
  }
}

/**
 * Hand the current process over to `file args…`, propagating the exit code.
 * @param {string} file
 * @param {string[]} args
 * @param {object} [extraEnv] - env entries merged over process.env (askpass).
 * @param {typeof spawn} [spawnImpl] - optional process launcher for tests.
 * @returns {import('node:child_process').ChildProcess}
 */
function handover(file, args, extraEnv, spawnImpl = spawn) {
  const child = spawnImpl(file, args, { stdio: 'inherit', env: extraEnv ? { ...process.env, ...extraEnv } : process.env })
  child.on('error', (error) => {
    process.stderr.write(`[dsh-remote] cannot run ${file}: ${error && error.message}\n`)
    process.exit(127)
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exit(code == null ? 0 : code)
  })
  return child
}

// A small whale-shaped pixel mark, following the DSH mascot silhouette. Two
// pixel rows share one terminal row so it stays compact beside a normal prompt.
// This is terminal text (SGR + block characters), not an image protocol or DOM
// overlay; it works in the native terminal and never echoes connection secrets.
const TERMINAL_FISH = [
  '       bbbb           b',
  '    bbbbbbbbbb       bb',
  '  bbbbbbbbbbbbbb   bbb',
  ' bbbbbbbbbbbbbbbbbbbbb',
  'bbbbbbbbbbbbbbbbbbbb',
  'bbbbbbebbbbbbbbbbbb',
  'bbbbbbbbbllllbbbbbb',
  ' bbbbbbblllllbbbbb',
  '  bbbbbbbbbbbbbb',
  '    bbbbbbbb',
]

/** Render a static welcome mark; a restart prints once, never on a poll/resize.
 * `_target` is deliberately ignored: shell prompts and the workbench already
 * identify the remote, so the decoration must not duplicate host/path metadata.
 */
function connectionBanner(_target, env = process.env, terminalColumns) {
  const columns = Number(terminalColumns || env.COLUMNS)
  const width = Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : 80
  if (width < 12) return ''
  const color = env.NO_COLOR === undefined && !!env.TERM && env.TERM !== 'dumb'
  const reset = color ? '\x1b[0m' : ''
  // Avoid wrapping the fish in a narrow split terminal. ASCII is the most
  // portable fallback, including terminals without block-character support.
  if (width < 30 || env.TERM === 'dumb') return '\r\n' + (color ? '\x1b[36m' : '') + '><(((o>  dsh' + reset + '\r\n\r\n'
  const pixelWidth = 23
  const ink = { b: '36', l: '96', e: '30' }
  const lines = []
  for (let y = 0; y < TERMINAL_FISH.length; y += 2) {
    const upper = TERMINAL_FISH[y].padEnd(pixelWidth)
    const lower = TERMINAL_FISH[y + 1].padEnd(pixelWidth)
    let line = '  ', lastStyle = ''
    for (let x = 0; x < pixelWidth; x++) {
      // In monochrome the eye stays a hole rather than a filled body pixel.
      const top = color ? ink[upper[x]] : upper[x] !== ' ' && upper[x] !== 'e'
      const bottom = color ? ink[lower[x]] : lower[x] !== ' ' && lower[x] !== 'e'
      let glyph = ' ', style = ''
      if (top && bottom) {
        glyph = top === bottom ? '█' : '▀'
        if (color) style = '\x1b[' + top + ';' + (top === bottom ? '49' : String(Number(bottom) + 10)) + 'm'
      } else if (top || bottom) {
        glyph = top ? '▀' : '▄'
        if (color) style = '\x1b[' + (top || bottom) + ';49m'
      } else if (color) style = '\x1b[0m'
      if (style !== lastStyle) { line += style; lastStyle = style }
      line += glyph
    }
    line += reset
    if (y === 4) line += '  dsh'
    lines.push(line.trimEnd())
  }
  return '\r\n' + lines.join('\r\n') + '\r\n\r\n'
}

/**
 * Entry point: connect, or explain why a local shell was used instead.
 * @param {string[]} [argv]
 * @param {{ cwd?: string, platform?: string, env?: object,
 *           stdin?: object, columns?: number, fstat?: (fd: number) => any,
 *           write?: (line: string) => void, exit?: (code: number) => any,
 *           spawn?: typeof spawn }} [deps]
 */
async function main(argv = process.argv.slice(2), deps = {}) {
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  const write = deps.write || ((line) => process.stderr.write(line))
  const exit = deps.exit || ((code) => process.exit(code))
  if (!stdinIsInteractive(deps)) {
    // Anything we could hand over to — ssh, cmd, sh — reads stdin the same
    // way, so there is no useful fallback here: the tab would render the
    // remote prompt and ignore every key. Refuse loudly instead (issue #91).
    write('[dsh-remote] this terminal cannot receive input: stdin is not a real console.\n')
    write('[dsh-remote] point DSH_REMOTE_TERMINAL_NODE at an absolute node.exe path and restart, so the launcher does not have to reuse the app runtime.\n')
    write('[dsh-remote] 终端无法接收输入（stdin 不是真实控制台）。请把 DSH_REMOTE_TERMINAL_NODE 指向 node.exe 的绝对路径后重启。\n')
    exit(126)
    return undefined
  }
  const options = parseArgs(argv)
  const resolved = resolveTarget({ cwd: deps.cwd || process.cwd(), machines: options.machines })
  if (!resolved.found) {
    process.stderr.write('[dsh-remote] this directory is not a remote workspace; opening a local shell.\n')
    process.stderr.write('[dsh-remote] 当前目录不是远程工作区，已打开本地终端。\n')
    return handover(localShell(platform, env), platform === 'win32' ? [] : ['-l'], undefined, deps.spawn)
  }
  const ssh = sshBinary(platform, env)
  let args = buildSshArgs(resolved.target, resolved.machine)
  write(connectionBanner(resolved.target, env, deps.columns || process.stderr.columns || process.stdout.columns))
  if (isWindowsRemotePath(resolved.target.remotePath)) {
    process.stderr.write('[dsh-remote] the remote workspace is a Windows path; opening the remote default shell without changing directory.\n')
    process.stderr.write('[dsh-remote] 远端工作区是 Windows 路径，已打开默认 shell（未自动切换目录）。\n')
  }
  // Saved-password bridge: when the machine needs password auth and the host
  // wrote the bridge payload (Web composition only), answer ssh's password
  // prompt through the plugin's credential chain instead of the tty.
  const termDir = env.DSH_TERM_DIR || ''
  if (termDir && needsAskpass(resolved.machine) && existsSync(path.join(termDir, 'term-secret.json'))) {
    // The bridge captures the password prompt EXCLUSIVELY (SSH_ASKPASS_REQUIRE
    // =force), so it may only take over once it has proven it can answer.
    // Otherwise ssh would neither bridge nor prompt: two bare `Permission
    // denied` lines and no way in.
    const bridge = await probeBridge(resolved.machine, termDir)
    if (bridge.ok) {
      if (env.DSH_REMOTE_TERMINAL_DEBUG === '1') write('[dsh-remote] using saved credentials.\n')
      return handover(ssh, args, askpassEnv(resolved.machine, termDir, platform), deps.spawn)
    }
    write(`[dsh-remote] saved password unavailable (${bridge.reason}); falling back to the interactive prompt.\n`)
    write(`[dsh-remote] 已保存的密码暂时不可用（${bridge.reason}），改为在终端里手动输入密码。\n`)
    // Reuse the existing plain-login mode when the bridge fails. Omit the
    // workspace command for this launch without changing the saved machine;
    // handover still inherits the local terminal's stdio.
    if (!(resolved.machine && resolved.machine.terminalNoCommand)) {
      args = buildSshArgs(resolved.target, { ...(resolved.machine || {}), terminalNoCommand: true })
      write('[dsh-remote] opening a plain login shell for the password prompt; the workspace is not entered automatically this time.\n')
      write('[dsh-remote] 本次以登录 shell 打开以便输入密码，未自动切换到工作区目录。\n')
    }
  }
  return handover(ssh, args, undefined, deps.spawn)
}

module.exports = {
  META_FILE,
  connectionBanner,
  askpassEnv,
  buildSshArgs,
  findMirror,
  needsAskpass,
  isWindowsRemotePath,
  localShell,
  main,
  matchMachine,
  parseArgs,
  probeBridge,
  remoteCd,
  remoteCommand,
  resolveTarget,
  sshBinary,
  stdinIsInteractive,
}

if (require.main === module) {
  // main() is async (the credential-bridge probe): a rejection must surface as a
  // loud message, not an unhandled rejection that leaves the terminal blank.
  main().catch((err) => {
    process.stderr.write(`[dsh-remote] ${(err && err.message) || err}\n`)
    process.exit(1)
  })
}
