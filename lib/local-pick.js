// Local ("本机") directory picker: which interaction `/dsh-remote/local-pick`
// is allowed to use.
//
// That route can hand the user a folder three ways:
//   1. the host's own DSH capability, `kind: 'native'` (ctx.directoryPicker);
//   2. our own OS dialog (osascript / PowerShell / zenity) — the historic
//      default, because operators expect an Explorer-style chooser (#11);
//   3. the host's `browse` capability, served as the in-app directory browser.
//
// (2) is only usable when the browser runs on the same machine as the host: the
// dialog is painted on the HOST's display. Reached through a tunnel, a reverse
// proxy or another machine on the LAN, nobody can see or click it, so the
// request stays pending until PICK_TIMEOUT_MS and the UI sits on 「打开中…」
// with an orphaned chooser left on the host's screen. A proxy hop or a
// non-loopback peer is proof that the browser is elsewhere, and those requests
// must not take that branch (issue #384).

/** Addresses that mean "the browser is on this host". Unknown counts as local. */
const LOOPBACK = /^(?:127(?:\.\d{1,3}){3}|::1|0:0:0:0:0:0:0:1|::ffff:127(?:\.\d{1,3}){3})$/i

/**
 * Whether an address literal is the loopback interface.
 *
 * @param {string|undefined|null} value - socket peer or a proxy hop.
 * @returns {boolean} true when empty (no peer information) or loopback.
 */
export function isLoopbackAddress(value) {
  const address = String(value || '').trim()
  if (!address) return true
  return LOOPBACK.test(address)
}

/**
 * Whether a `/local-pick` request comes from a browser that is NOT on the host.
 *
 * Proxy headers win over the socket peer: a tunnel/reverse proxy dials the host
 * from loopback, so the peer alone would call every remote browser local. The
 * escape hatch (`DSH_REMOTE_ALLOW_REMOTE_DIALOG=1`) restores the old
 * preference for operators who can actually see the host's display (X11/VNC,
 * remote desktop on the host).
 *
 * @param {object} req - the webserver request (headers + socket).
 * @param {object} [env] - environment to read the escape hatch from.
 * @returns {boolean} true when an OS dialog opened on this host is unreachable.
 */
export function pickRequestIsRemote(req, env = process.env) {
  if (String(env.DSH_REMOTE_ALLOW_REMOTE_DIALOG || '') && env.DSH_REMOTE_ALLOW_REMOTE_DIALOG !== '0') return false
  const headers = (req && req.headers) || {}
  const hops = [
    headers['cf-connecting-ip'],
    headers['true-client-ip'],
    headers['x-real-ip'],
    ...String(headers['x-forwarded-for'] || '').split(','),
  ].map((hop) => String(hop || '').trim()).filter(Boolean)
  if (hops.some((hop) => !isLoopbackAddress(hop))) return true
  const peer = req && req.socket && req.socket.remoteAddress
  return !isLoopbackAddress(peer)
}

/**
 * What `local-pick` should answer with when no native capability produced a path.
 *
 * @param {object} input
 * @param {boolean} input.remoteClient - see {@link pickRequestIsRemote}.
 * @param {object|null} input.capability - the host's directoryPicker capability.
 * @returns {'dialog'|'browse'|'path-required'} `dialog` keeps the OS-dialog
 *   preference for local browsers; `browse` serves the in-app browser; and
 *   `path-required` is the fast, honest failure when neither is reachable.
 */
export function localPickFallback({ remoteClient, capability }) {
  if (!remoteClient) return 'dialog'
  if (capability && capability.kind === 'browse' && typeof capability.list === 'function') return 'browse'
  return 'path-required'
}

/**
 * The reason handed back when a remote browser has neither a native capability
 * nor a browse one. The client appends its own "type the path" hint, so this
 * string only names the cause.
 */
export const REMOTE_PICK_UNREACHABLE = '这个页面不是在本机打开的，宿主弹出的文件夹对话框你看不到也点不到'