// dsh-remote — which SSH transport backend must dial a machine (issues #51, #351).
//
// Two transports exist:
//
//   • `native`  — lib/pool.js speaks SSH itself through ssh2. Fast, multiplexed,
//                 but it only understands password / private key / agent /
//                 keyboard-interactive auth and the settings this plugin copies
//                 out of ~/.ssh/config. It cannot execute arbitrary local
//                 commands and cannot do OpenSSH-only auth.
//   • `openssh` — lib/openssh.js drives the user's own `ssh` binary, so every
//                 OpenSSH feature applies: GSSAPI/Kerberos, PKCS11Provider,
//                 Match blocks, and ProxyCommand.
//
// The decision was previously inline in lib/main.js, which made the bug behind
// issue #351 invisible to unit tests: a target reachable only through a
// ~/.ssh/config ProxyCommand was dialed by ssh2 straight at the final address,
// and the second bastion-only target ended in
// "Timed out while waiting for handshake". It is pure policy, so it lives here
// where it can be tested directly (test/issue351-proxycommand.test.js).
//
// Policy, in order:
//   1. `requiresSystemSsh` (a ProxyCommand the resolver found) wins: only `ssh`
//      can run a local command, so native can never connect this machine.
//   2. An explicit `openssh` choice wins.
//   3. Native stays only when it has a credential it can actually use;
//      otherwise openssh, because native would just report a missing credential
//      the user never needed (issue #51).

/**
 * Does this machine carry a credential the NATIVE (ssh2) backend can use?
 *
 * The native backend authenticates only through a password, a private key, an
 * agent or keyboard-interactive. A `~/.ssh/config` machine whose Host block
 * carries just HostName/User relies on OpenSSH's own default-identity
 * discovery (id_rsa/id_ed25519, the agent, AddKeysToAgent/UseKeychain), which
 * ssh2 does not implement — so dialing it with native reports "no credentials"
 * for a host that `ssh <alias>` reaches fine. The system-OpenSSH backend hands
 * the name to the user's own `ssh`, which authenticates exactly like that
 * command.
 *
 * @param {object} m - a machine record or request body carrying the fields.
 * @returns {boolean} true when native has something to authenticate with.
 */
export function nativeUsableCredential(m) {
  return !!(
    (m && String(m.password || '').trim())
    || (m && String(m.privateKeyPath || '').trim())
    || (m && m.useAgent)
    || (m && m.keyboardInteractive)
    // A keychain-backed machine stores an empty `password` by design.
    || (m && (m.secretStored || (m.credentialBackend && m.credentialBackend !== 'plain')))
  )
}

/**
 * The backend a machine must dial with.
 *
 * @param {object} m - machine record, resolved connect identity, or request body.
 *   `requiresSystemSsh` (set by lib/sshconfig.js when ~/.ssh/config carries a
 *   ProxyCommand for the host) forces the system-`ssh` backend.
 * @param {object} cfg - the plugin Config (its `backend` is the fallback).
 * @returns {'openssh'|'native'}
 */
export function backendFor(m, cfg) {
  // Issue #351: a ~/.ssh/config ProxyCommand is a LOCAL command. Native (ssh2)
  // cannot run it and would dial the final host itself — for a bastion-only
  // target that is a guaranteed handshake timeout. `ssh <alias>` executes the
  // user's own ProxyCommand, so this machine is pinned to the ssh backend.
  if (m && m.requiresSystemSsh) return 'openssh'
  const chosen = String((m && m.backend) || (cfg && cfg.backend) || 'native')
  if (chosen === 'openssh') return 'openssh'
  return nativeUsableCredential(m) ? 'native' : 'openssh'
}

/**
 * The backend the settings "test connection" probe must dial with.
 *
 * The probe has to dial exactly like the real connect — including the hosts
 * that can only be reached by the system `ssh` (ProxyCommand). Its input is the
 * ~/.ssh/config resolution of the target, not the raw form, so the decision
 * belongs here: computing it from the form alone (the old code) left the probe
 * on the resolved address while a real connect switched to the alias
 * (issue #351 follow-up).
 *
 * @param {object} credentials - password/key/agent hints from the form + record.
 * @param {object|null} target - the resolved ~/.ssh/config target, if any.
 * @param {object} cfg - the plugin Config (its `backend` is the fallback).
 * @returns {'openssh'|'native'}
 */
export function probeBackendFor(credentials, target, cfg) {
  if (target && target.requiresSystemSsh) return 'openssh'
  return backendFor(credentials, cfg)
}

