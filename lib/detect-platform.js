// Shared remote platform / shell detection — the single implementation both
// backends (SshPool native ssh2 and SystemOpenSshPool) route through, the same
// way sftp-surface.js owns the SFTP surface. It replaced two verbatim copies
// that had already drifted (openssh lacked the %LOCALAPPDATA% Git Bash
// candidate), and centralized three fixes:
//
//   · issue #197 — a POSIX default shell (Git Bash / MSYS / Cygwin set as the
//     sshd DefaultShell) must be recognized BEFORE the cmd.exe probe:
//     `cmd /c ver` succeeds through Git Bash too, and the old order then picked
//     the Windows-path bash wrapper, which a POSIX default shell cannot exec
//     (quoted backslash paths arrive mangled). On such hosts bash is located
//     POSIX-style (`command -v bash` → /usr/bin/bash) so the `"bash" -s`
//     wrapper survives the default shell's own quoting.
//   · issue #199 — the token after `cmd /c` MUST be quoted: Windows OpenSSH
//     re-wraps the client command as `cmd.exe /c "…"`, and a bare `cmd /c ver`
//     reaches the inner cmd with a stray trailing quote (`'ver"' is not
//     recognized…`), which misdetected healthy cmd.exe hosts as POSIX.
//   · issue #395 — a PowerShell default shell cannot exec the quoted Git Bash
//     wrapper without its call operator (`&`), and cmd.exe would read that
//     operator as a command separator. The resolution therefore records which
//     Windows shell sshd hands the command to, and callers compose the wrapper
//     through `bashStdinCommand()`.
//   · `uname` answering MINGW is ambiguous — it can also mean "cmd.exe default
//     shell with Git's usr/bin on PATH" — so `echo $0` disambiguates: a POSIX
//     shell prints its own name, cmd.exe echoes the literal "$0", PowerShell
//     prints nothing.
//   · issue #577 — the Windows probes themselves must follow the default
//     shell: PowerShell parses the parentheses of `cmd /c if exist … (echo Y)
//     else (echo N)` before cmd.exe ever sees them, never expands %VAR%, and
//     may print a profile banner ahead of a probe answer. It therefore gets
//     `Test-Path -LiteralPath` and `$env:LOCALAPPDATA`, and probe answers are
//     validated instead of trusting the first stdout line. A `shell: 'native'`
//     host still records its default shell: the cwd wrapper needs it even when
//     no Git Bash wrapper is used.
//
// The contract: `run(cmd, timeoutMs)` executes ONE raw command (no detection,
// no Git Bash wrapper) and resolves { code, stdout, stderr }; a REJECTED
// promise means the transport itself is broken (a failed command resolves with
// a non-zero code instead).

import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { quotePosix } = require_('./posix-shell.cjs')

const PROBE_TIMEOUT_MS = 8000

const UNSAFE_CMD_PATH_RE = /["&|<>^;\r\n\0]/
const UNSAFE_SHELL_CFG_RE = /[\x00-\x1f\x7f"&|<>^%;`$]/

function assertSafeCmdPath(p) {
  const s = String(p || '')
  if (!s || UNSAFE_CMD_PATH_RE.test(s)) {
    throw new Error(`unsafe Windows shell path: ${JSON.stringify(s)}`)
  }
  return s
}

function isSafeShellConfigPath(p) {
  const s = String(p || '')
  return s.length > 0 && !UNSAFE_SHELL_CFG_RE.test(s)
}

/** The `bash -s` wrapper a Windows default shell can actually exec.
 *
 *  cmd.exe accepts a quoted executable as its first token, but PowerShell reads
 *  that same line as the string `"C:\gitbash\bin\bash.exe"` followed by an
 *  unexpected token `-s` and fails with a ParserError before anything reaches
 *  the remote bash (issue #395). PowerShell needs its call operator `&` for a
 *  quoted path, while cmd.exe would treat `&` as a command separator. */
export function bashStdinCommand(gitBashPath, defaultShell) {
  const p = String(gitBashPath || '')
  if (!p || /[\r\n\0]/.test(p)) {
    throw new Error(`unsafe gitBashPath: ${JSON.stringify(p)}`)
  }
  if (defaultShell === 'powershell') {
    if (/[`"$]/.test(p)) return `& '${p.replace(/'/g, "''")}' -s`
    return `& "${p}" -s`
  }
  if (defaultShell === 'sh') {
    if (/[`"$\\]/.test(p)) return `${quotePosix(p)} -s`
    return `"${p}" -s`
  }
  assertSafeCmdPath(p)
  return `"${p}" -s`
}

/** Which non-POSIX shell sshd hands the command to. The probe is quoted-free on
 *  purpose: cmd.exe echoes the literal text, PowerShell expands it to the major
 *  version of its own engine. */
async function detectWindowsDefaultShell(run, cap) {
  try {
    const r = await run('echo $PSVersionTable.PSVersion.Major', cap())
    // A PowerShell profile may print a banner before the value, so accept any
    // line that is exactly the major version instead of only the first token.
    // cmd.exe echoes the literal expression, which never parses as digits.
    const lines = String((r && r.stdout) || '').split(/\r?\n/)
    if (lines.some((line) => /^\d+$/.test(line.trim()))) return 'powershell'
  } catch { /* fall through: an unanswering host is treated as cmd.exe */ }
  return 'cmd'
}

/** Detect platform + shell mode + the Git Bash path. Resolves
 *  { platform: 'windows'|'posix'|'unknown', shellMode, gitBashPath, defaultShell }. */
export async function detectPlatform(run, config = {}) {
  const cap = () => Math.min(config.commandTimeoutMs || PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS)
  const shellCfg = String(config.shell || '').trim()

  // 1. A POSIX default shell answers `uname` itself; probe it FIRST (#197).
  let uname = null
  try {
    uname = await run('uname -s', cap())
  } catch {
    // The transport failed, not the command — everything below would too.
    return { platform: 'unknown', shellMode: 'native', gitBashPath: '' }
  }
  const unameOut = String((uname && uname.stdout) || '').trim()

  if (/mingw|msys|cygwin/i.test(unameOut)) {
    let posixDefaultShell = false
    try {
      const e = await run('echo $0', cap())
      const lines = String((e && e.stdout) || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const last = lines[lines.length - 1] || ''
      // PowerShell expands $0 to empty, but a profile banner may still appear
      // on stdout; require the final non-empty line to look like a POSIX shell
      // name/path rather than any non-empty banner text.
      posixDefaultShell = last !== '' && !last.includes('$') && /^-?(?:[^\s]*[\\/])?(?:ba|da|a|z|k|c|tc|fi)?sh(?:\.exe)?$/i.test(last)
    } catch { /* conservative: treat as a non-POSIX default shell */ }
    if (posixDefaultShell) {
      return { platform: 'windows', ...(await resolveGitBashPosixDefault(run, shellCfg, cap)) }
    }
    // MSYS tools on PATH but a cmd.exe/PowerShell default shell: the regular
    // Windows resolution applies (a Windows-path bash that shell CAN exec).
    return { platform: 'windows', ...(await resolveGitBashWindows(run, shellCfg, cap)) }
  }
  // A uname that answered with anything else means a working POSIX shell —
  // no Windows probe needed (and `cmd` would only exist under Wine).
  if (uname && uname.code === 0 && unameOut) {
    return { platform: 'posix', shellMode: 'native', gitBashPath: '' }
  }

  // 2. cmd.exe / PowerShell default shell. The token after /c is quoted
  //    because of the sshd re-wrapping (#199) — see the header comment.
  let res = null
  try {
    res = await run('cmd /c "ver"', cap())
  } catch {
    return { platform: 'unknown', shellMode: 'native', gitBashPath: '' }
  }
  const out = String((res && res.stdout) || '') + '\n' + String((res && res.stderr) || '')
  if (res && res.code === 0 && /microsoft windows/i.test(out)) {
    return { platform: 'windows', ...(await resolveGitBashWindows(run, shellCfg, cap)) }
  }

  // 3. Nothing Windows answered — the historical POSIX default.
  return { platform: 'posix', shellMode: 'native', gitBashPath: '' }
}

/** Git Bash resolution for a cmd.exe/PowerShell default shell: probes match
 *  the detected shell (`cmd /c …` on cmd.exe, native `Test-Path`/`$env:` on
 *  PowerShell), and the resolved path stays Windows-style because the wrapper
 *  is exec'd BY that shell. */
async function resolveGitBashWindows(run, shellCfg, cap) {
  // The default shell decides how every probe below is parsed, and it also
  // composes the cwd prefix of a raw command (`cd /d` vs Set-Location), so it
  // is detected BEFORE the native early-return (issue #577: a PowerShell host
  // with shell:'native' reported no defaultShell, downstream fell back to
  // 'cmd', and every rw_exec failed on the cmd.exe cwd syntax).
  const defaultShell = await detectWindowsDefaultShell(run, cap)
  const powershell = defaultShell === 'powershell'
  const exists = async (p, { allowEnvVar = false } = {}) => {
    const s = String(p || '')
    if (!s || /[\r\n\0]/.test(s)) return false
    if (!powershell && (allowEnvVar ? UNSAFE_CMD_PATH_RE.test(s) : (UNSAFE_CMD_PATH_RE.test(s) || s.includes('%')))) {
      return false
    }
    // PowerShell parses the parenthesized branches of the cmd.exe form itself
    // and never expands %VAR% in a quoted path (issue #577), so it gets a
    // native probe that also keeps double quotes out of sshd's own wrapping.
    const probe = powershell
      ? `Test-Path -LiteralPath '${s.replace(/'/g, "''")}'`
      : `cmd /c if exist "${s}" (echo Y) else (echo N)`
    try {
      const r = await run(probe, cap())
      if (!r || r.code !== 0) return false
      const out = String(r.stdout || '')
      // A PowerShell profile may print a banner before the answer, so scan the
      // lines instead of trusting the first one.
      return powershell
        ? out.split(/\r?\n/).some((line) => /^true$/i.test(line.trim()))
        : /Y/.test(out)
    } catch {
      return false
    }
  }
  // Only a git-bash wrapper is parsed by the default shell, so the wrapper
  // probes are skipped entirely when the host asked for raw commands.
  if (shellCfg === 'native') return { shellMode: 'native', gitBashPath: '', defaultShell }
  if (shellCfg && shellCfg !== 'git-bash') {
    if (isSafeShellConfigPath(shellCfg) && await exists(shellCfg)) return { shellMode: 'git-bash', gitBashPath: shellCfg, defaultShell }
  }
  try {
    const r = await run('cmd /c where bash', cap())
    // A failed `where` means "not on PATH"; its stdout may still hold a
    // profile banner, so only a clean exit's Windows-path line is trusted
    // (issue #577: a banner was previously taken as the Git Bash path).
    const found = r && r.code === 0
      ? String(r.stdout || '').split(/\r?\n/).map((line) => line.trim())
        .find((line) => /^[A-Za-z]:\\(?:.*[\\/])?bash(?:\.exe)?$/i.test(line))
      : ''
    if (found) return { shellMode: 'git-bash', gitBashPath: found, defaultShell }
  } catch { /* fall through to the candidate list */ }
  const staticCandidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ]
  for (const c of staticCandidates) {
    if (await exists(c)) return { shellMode: 'git-bash', gitBashPath: c, defaultShell }
  }
  if (powershell) {
    // cmd.exe expands %LOCALAPPDATA% for its own `if exist`; PowerShell passes
    // the literal text through, so the variable is expanded first and the real
    // path is what gets probed and reported (issue #577).
    const localAppData = await readPowershellEnv(run, 'LOCALAPPDATA', cap)
    if (localAppData) {
      const perUser = `${localAppData}\\Programs\\Git\\bin\\bash.exe`
      if (await exists(perUser)) return { shellMode: 'git-bash', gitBashPath: perUser, defaultShell }
    }
  } else {
    const perUser = '%LOCALAPPDATA%\\Programs\\Git\\bin\\bash.exe'
    if (await exists(perUser, { allowEnvVar: true })) return { shellMode: 'git-bash', gitBashPath: perUser, defaultShell }
  }
  return { shellMode: 'git-bash', gitBashPath: '', defaultShell } // wanted but not found — commands fall back to raw
}

/** One PowerShell environment variable as a real Windows path ('' when the host
 *  does not answer, or answers with a profile banner only). Issue #577. */
async function readPowershellEnv(run, name, cap) {
  try {
    const r = await run(`$env:${name}`, cap())
    if (!r || r.code !== 0) return ''
    return String(r.stdout || '').split(/\r?\n/).map((line) => line.trim())
      .filter((line) => /^[A-Za-z]:\\/.test(line)).at(-1) || ''
  } catch {
    return ''
  }
}

/** Git Bash resolution when the DEFAULT SHELL is already POSIX (#197): every
 *  path must come out POSIX-style, because the default shell execs the
 *  `"bash" -s` wrapper itself and cannot parse quoted backslash paths. */
async function resolveGitBashPosixDefault(run, shellCfg, cap) {
  if (shellCfg === 'native') return { shellMode: 'native', gitBashPath: '', defaultShell: 'sh' }
  const locate = async (p) => {
    const s = String(p || '')
    if (!s || /[\r\n\0]/.test(s)) return ''
    // Quote only when needed (spaces etc.) — a bare `command -v bash` reads
    // cleaner in logs and behaves identically.
    const argv = /^[\w./%~:-]+$/.test(s) ? s : quotePosix(s)
    try {
      const r = await run(`command -v ${argv}`, cap())
      if (r && r.code === 0) {
        const first = String(r.stdout || '').trim().split(/\r?\n/)[0].trim()
        if (first) return first
      }
    } catch { /* try the next form */ }
    return ''
  }
  // A configured path is honored but normalized to forward slashes first.
  if (shellCfg && shellCfg !== 'git-bash') {
    const found = await locate(shellCfg.replace(/\\/g, '/'))
    if (found) return { shellMode: 'git-bash', gitBashPath: found, defaultShell: 'sh' }
  }
  const found = await locate('bash')
  if (found) return { shellMode: 'git-bash', gitBashPath: found, defaultShell: 'sh' }
  // No bash located: the default shell is POSIX anyway, so raw commands work.
  return { shellMode: 'native', gitBashPath: '', defaultShell: 'sh' }
}

const PATH_PROBE_START = '__DSH_REMOTE_PATH_START__'
const PATH_PROBE_END = '__DSH_REMOTE_PATH_END__'

/**
 * Probe the remote user's interactive login shell PATH once per POSIX target
 * (issue #592).
 *
 * Non-interactive SSH exec does not source `~/.bashrc` / `~/.zshrc` — and on
 * Ubuntu/Debian `~/.bashrc` returns early unless `$-` contains `i`, so even
 * `bash -lc` misses `conda`, `mamba`, `uv`, `nvm`, `~/.local/bin`, etc.
 * Probing `$SHELL -lic` (with `</dev/null` and stderr suppressed) captures the
 * user's real PATH between sentinel markers so banners/motd/job-control
 * warnings are ignored, and falls back to `$SHELL -lc` if `-lic` fails.
 */
export const REMOTE_USER_PATH_PROBE =
  `s="\${SHELL:-/bin/sh}"; b="$(basename "$s" 2>/dev/null || echo sh)"; `
  + `case "$b" in `
  + `bash|zsh) "$s" -lic 'printf "${PATH_PROBE_START}%s\\037%s${PATH_PROBE_END}" "'"$b"'" "$PATH"' </dev/null 2>/dev/null `
  + `|| "$s" -lc 'printf "${PATH_PROBE_START}%s\\037%s${PATH_PROBE_END}" "'"$b"'" "$PATH"' </dev/null 2>/dev/null ;; `
  + `sh|dash|ksh|ash|mksh) "$s" -lc 'printf "${PATH_PROBE_START}%s\\037%s${PATH_PROBE_END}" "'"$b"'" "$PATH"' </dev/null 2>/dev/null ;; `
  + `*) printf "${PATH_PROBE_START}%s\\037%s${PATH_PROBE_END}" "$b" "$PATH" ;; `
  + `esac`

/** Parse the sentinel-framed `shell\x1fPATH` output from REMOTE_USER_PATH_PROBE. */
export function parseRemoteUserPathProbe(stdout) {
  const text = String(stdout || '')
  const end = text.lastIndexOf(PATH_PROBE_END)
  if (end < 0) return { shell: '', path: '' }
  const start = text.lastIndexOf(PATH_PROBE_START, end)
  if (start < 0) return { shell: '', path: '' }
  const payload = text.slice(start + PATH_PROBE_START.length, end)
  const sep = payload.indexOf('\x1f')
  if (sep < 0) return { shell: '', path: '' }
  const shell = payload.slice(0, sep).trim().toLowerCase()
  const userPath = payload.slice(sep + 1).trim()
  if (!userPath || /[\r\n\0]/.test(userPath) || userPath.length > 16384) {
    return { shell: '', path: '' }
  }
  return { shell, path: userPath }
}

/**
 * Best-effort probe of a POSIX remote's interactive login shell PATH.
 * Never throws: a timeout or broken rc file degrades to `{ shell: '', path: '' }`.
 */
export async function detectRemoteUserPath(run, { commandTimeoutMs = 8000 } = {}) {
  const timeoutMs = Math.min(Number(commandTimeoutMs) || 8000, 4000)
  try {
    const r = await run(REMOTE_USER_PATH_PROBE, timeoutMs)
    if (!r || r.code !== 0) return { shell: '', path: '' }
    return parseRemoteUserPathProbe(r.stdout)
  } catch {
    return { shell: '', path: '' }
  }
}
