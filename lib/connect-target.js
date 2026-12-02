// dsh-remote — the identity a pool must dial for a machine (issues #38/#50/#51).
//
// Two transports need DIFFERENT identities for the same machine:
//
//   • native (ssh2) dials host/user/port/key itself, so an ssh-config alias has
//     to be RESOLVED first (issue #38) and its ProxyJump becomes the pool's
//     `proxy`.
//   • openssh hands the name to `ssh`, which matches its own `Host` blocks
//     against exactly that name. Passing the resolved HostName would stop
//     `Host myalias` from matching and silently drop GSSAPIAuthentication,
//     ProxyCommand, PKCS11Provider, Match blocks… (issue #51). So the ALIAS is
//     the connect target and no -l/-p/-i of our own is emitted.
//
// The decision is pure, which is why it lives here instead of inside the plugin
// closure: test/issue351-proxycommand.test.js needs to prove that a host whose
// config carries a ProxyCommand really is dialed as the alias WITH NO proxy
// (issue #351 — ProxyCommand wins over ProxyJump, as in ssh).
import { isSystemOpenSshBackend } from './openssh.js'

/**
 * The CONNECT target for a pool, given a machine's RESOLVED connect identity
 * (i.e. a record that already passed through withSshConfig()).
 *
 * Issue #50: a LITERAL machine whose host a Host block names is in the same
 * position as an alias machine on the OpenSSH backend — ssh must match its
 * blocks against the ORIGINAL name, so it is handed over verbatim too.
 *
 * @param {object} eff - a record after withSshConfig() (`sshAlias` present for
 *   alias machines).
 * @returns {{host: string, port: number, username: string, privateKeyPath: string, proxy: object|undefined, aliasNative: boolean}}
 */
export function connectTargetFor(eff) {
  const aliasNative = !!(eff && isSystemOpenSshBackend(eff) && (eff.useSshConfig || eff.sshConfigMatched))
  if (!aliasNative) {
    return {
      host: String((eff && eff.host) || ''),
      port: Number((eff && eff.port) || 0) || 22,
      username: String((eff && eff.username) || ''),
      privateKeyPath: String((eff && eff.privateKeyPath) || ''),
      proxy: eff && eff.proxy,
      aliasNative: false,
    }
  }
  const alias = String((eff && (eff.sshAlias || eff.sshConfigName || eff.host)) || '')
  return {
    // The alias itself; ssh expands HostName/User/Port/IdentityFile and every
    // other directive while matching that Host block.
    host: alias,
    port: 0,            // 0 → no -p is emitted, so Port comes from the config
    username: '',       // '' → no -l is emitted, so User comes from the config
    privateKeyPath: '', // '' → no -i is emitted, so IdentityFile comes from it
    proxy: undefined,   // a ProxyJump/ProxyCommand in the config is honoured by ssh
    aliasNative: true,
  }
}

/**
 * Fold a connect target into a pool config, exactly the way the active-machine
 * path does before `pool.setTarget()`. Returns the target so callers that only
 * need `aliasNative` can keep using it.
 *
 * The policy (which backend, alias or resolved identity) lives in
 * lib/backend-choice.js; this only applies the consequence to a config object.
 *
 * @param {object} config - the shared pool config, mutated in place.
 * @param {object} eff - a record after withSshConfig().
 * @returns {ReturnType<typeof connectTargetFor>}
 */
export function applyConnectTarget(config, eff) {
  const t = connectTargetFor(eff)
  if (t.aliasNative) {
    config.host = t.host
    config.port = 22       // ssh_config Port wins; applyMachine's 22 is a placeholder
    config.username = ''   // ssh_config User wins
    config.privateKeyPath = ''
    config.proxy = undefined
  }
  return t
}
