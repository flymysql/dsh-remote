'use strict'

/**
 * Quote one string for a POSIX shell using single quotes only.
 *
 * A single quote inside the value is emitted as the three-step sequence
 * close-quote, escaped-quote, reopen-quote. The result preserves the value
 * literally, including newlines, dollar signs, backticks and double quotes.
 *
 * @param {unknown} value
 * @returns {string}
 */
function quotePosix(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

/**
 * Run a generated POSIX script through `sh` instead of the remote login shell.
 *
 * sshd gives an exec request to the user's login shell. That shell may be fish,
 * csh or another non-POSIX implementation, while this package's internal launch
 * and probe scripts are deliberately POSIX. The outer shell only has to parse
 * the simple `sh -c '<quoted script>'` invocation; `sh` then parses the actual
 * script. Generic rw_exec commands are NOT routed through this helper, so users
 * retain their login-shell semantics.
 *
 * @param {string} command
 * @returns {string}
 */
function posixViaSh(command) {
  const src = String(command)
  // fish interprets `\'` and `\\` inside single-quoted strings (and a trailing
  // `\` escapes the closing quote), whereas other `\x` sequences remain literal
  // in both fish and POSIX sh. Whenever `src` contains a fish-significant
  // backslash sequence, transport it as base64 inside a backslash-free,
  // single-quote-free wrapper so sh/bash/zsh/fish/csh all pass it verbatim.
  if (!/\\(?:'|\\|$)/.test(src)) return `sh -c ${quotePosix(src)}`
  const b64 = Buffer.from(src, 'utf8').toString('base64')
  return `sh -c 'eval "$(printf %s ${b64} | (base64 -d 2>/dev/null || base64 -D))"'`
}

module.exports = { posixViaSh, quotePosix }
