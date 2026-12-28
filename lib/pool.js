// Persistent SSH/SFTP connection pool (one identity → one live client).
// Legacy self-updaters replace lib/** only. Both backends must use this copy.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { truncate } from './paths.js'
import { createHostKeyGuard } from './hostkey.js'
import { buildSftpSurface } from './sftp-surface.js'
import { bashStdinCommand, detectPlatform, detectRemoteUserPath } from './detect-platform.js'
import { friendlyMessage } from './errors.js'
import { setTimeout as delay } from 'node:timers/promises'
import { SystemOpenSshPool, isSystemOpenSshBackend } from './openssh.js'

// After a hot update Node 24's ESM-to-CJS bridge can return an empty
// placeholder for ssh2's nested Client export (#672). Use the CJS loader
// directly, including on the first reload initiated by an older updater.
const require = createRequire(import.meta.url)
const ssh2 = require('./vendor/ssh2/lib/index.js')
const { Client } = ssh2

/**
 * A key path that names a PUBLIC key. `IdentityFile ~/.ssh/x.pub` is OpenSSH's
 * idiom for "the private key lives in the agent (1Password, Bitwarden, rbw…);
 * use the agent key matching this file" — it must never be handed to ssh2 as
 * a private key.
 */
export function isPublicKeyPath(p) {
  return /\.pub$/i.test(String(p || ''))
}

/** The wire blob of an OpenSSH public key line (`type base64 [comment]`). */
export function publicKeyBlob(text) {
  const parts = String(text || '').trim().split(/\s+/)
  if (parts.length < 2) return null
  const blob = Buffer.from(parts[1], 'base64')
  return blob.length ? blob : null
}

/**
 * Answers for a keyboard-interactive challenge.
 *
 * ssh2 has no built-in handler: whoever sets `tryKeyboard` must answer every
 * prompt itself. The answer must be the RESOLVED credential — a password kept in
 * the OS keychain never lands in `config.password` (see lib/registry.js), so
 * answering from `config.password` sends an empty string and fails on hosts that
 * only offer keyboard-interactive (issue #473).
 *
 * @param {Array<{ prompt?: string }>} prompts
 * @param {string} password
 * @returns {string[]}
 */
export function keyboardInteractiveAnswers(prompts, password) {
  const secret = String(password == null ? '' : password)
  return (Array.isArray(prompts) ? prompts : []).map(() => secret)
}

/**
 * An agent that offers the key matching `wantBlob` FIRST — and, with
 * `only` (IdentitiesOnly yes), nothing else. Without the ordering ssh2 offers
 * every agent key in turn, and an agent holding many keys trips the server's
 * MaxAuthTries before reaching the right one.
 */
export class PreferredKeyAgent extends ssh2.BaseAgent {
  constructor(inner, wantBlob, only) {
    super()
    this.inner = inner
    this.wantBlob = wantBlob
    this.only = !!only
  }

  getIdentities(cb) {
    this.inner.getIdentities((err, keys) => {
      if (err) return cb(err)
      const list = Array.isArray(keys) ? keys : []
      const isWanted = (k) => {
        try { return Buffer.from(k.getPublicSSH()).equals(this.wantBlob) } catch { return false }
      }
      const wanted = list.filter(isWanted)
      cb(null, this.only ? wanted : [...wanted, ...list.filter((k) => !isWanted(k))])
    })
  }

  sign(...args) {
    return this.inner.sign(...args)
  }
}

/**
 * Build the pool for a config.
 *
 * Two backends exist (issue #51): the native one below, which speaks SSH itself
 * via ssh2, and the "system OpenSSH" one (lib/openssh.js), which delegates to
 * the local `ssh` executable so GSSAPI/Kerberos and the rest of the user's
 * `~/.ssh/config` are honoured. Both expose one identical surface, so every
 * caller can keep using `new SshPool(...)`-shaped code — this factory only has
 * to decide which class to instantiate.
 */
/** Hard cap on proxy-chain depth. OpenSSH's ProxyJump has no explicit limit;
 *  this exists to turn a config CYCLE into a clear error instead of unbounded
 *  recursion. A legitimate chain is 1-3 hops.
 *  @type {number} */
export const MAX_JUMP_HOPS = 8

export function createPool(config, opts) {
  return isSystemOpenSshBackend(config)
    ? new SystemOpenSshPool(config, opts)
    : new SshPool(config, opts)
}

/**
 * Run one `forwardOut` and resolve with the resulting channel.
 *
 * ssh2 reports a dead connection by THROWING synchronously —
 * `if (!this._sock || !isWritable(this._sock)) throw new Error('Not connected')`
 * (ssh2 >= 1.16, `Client.forwardOut`) — and never calls the callback, so a
 * callback-only error path cannot guard this call (issue #54). Two further
 * consequences justify a shared helper rather than an inline try/catch:
 *
 *   • inside a `new Promise(executor)` a bare throw rejects nothing: it becomes
 *     an unhandled REJECTION and leaves the promise pending forever;
 *   • called from a `net.Server` connection handler the throw escapes to the
 *     process top level and kills the host.
 *
 * This guards the CALLER's side of the contract rather than assuming one
 * backend's behaviour: the system-OpenSSH backend (lib/openssh.js `forwardOut`)
 * already converts its own spawn failure into a callback error, so for it the
 * try/catch below is dead code — but a backend is free to throw, and the one
 * that does must not be able to take the process down.
 *
 * @param {object} client - an ssh2 Client or OpenSshConnection.
 * @param {object} spec - `srcHost`/`srcPort`/`dstHost`/`dstPort`.
 * @returns {Promise<object>} the forwarded channel / duplex stream.
 */
export function forwardOutChannel(client, { srcHost = '127.0.0.1', srcPort = 0, dstHost, dstPort }) {
  return new Promise((resolve, reject) => {
    // `reject` is called at most once: a callback that fires after a successful
    // throw-path rejection would be a no-op, which Promise guarantees.
    try {
      client.forwardOut(srcHost, srcPort, dstHost, dstPort, (err, channel) => (err ? reject(err) : resolve(channel)))
    } catch (err) {
      reject(err)
    }
  })
}

/**
 * The ACTIVE pool: one long-lived object whose concrete implementation can be
 * swapped when the current machine's transport backend changes.
 *
 * Why a delegating facade instead of just constructing the right class once:
 * `backend` is a PER-MACHINE field (an enterprise Kerberos host needs
 * `openssh` while every other machine stays on `native`), but the plugin keeps
 * exactly one active pool for its whole lifetime and hangs `passwordResolver` /
 * `onReady` / `onCloseHook` off it once at startup. Replacing the object
 * wholesale on every machine switch would silently drop those hooks — the port
 * forwards and keychain passwords would stop working after the first switch.
 *
 * So the facade owns the hooks and the shared `config` object, and forwards
 * them to whichever concrete pool is right for the current config. Everything
 * else is a straight delegation, which is why callers cannot tell the
 * difference (and why the class is deliberately not part of the public story).
 */
export class ActivePool {
  constructor(config, opts = {}) {
    this.config = config
    this.opts = opts
    // The hooks are assigned by the plugin AFTER construction, so they are
    // stored here and re-applied to every delegate this facade ever creates.
    this._passwordResolver = null
    this._onReady = null
    this._onCloseHook = null
    this._delegate = null
    this._sync()
  }

  /** Which concrete class the current config asks for. */
  _wantsSystemOpenSsh() {
    return isSystemOpenSshBackend(this.config)
  }

  _delegateIsCurrent() {
    if (!this._delegate) return false
    const isOpenssh = this._delegate instanceof SystemOpenSshPool
    return isOpenssh === this._wantsSystemOpenSsh()
  }

  /** Create (or replace) the delegate so it matches the current config. */
  _sync() {
    if (this._delegateIsCurrent()) return this._delegate
    const previous = this._delegate
    const next = createPool(this.config, this.opts)
    next.passwordResolver = this._passwordResolver
    next.onReady = this._onReady
    next.onCloseHook = this._onCloseHook
    this._delegate = next
    // Tear the old backend down LAST, and never let a teardown error mask the
    // new pool: the connection it was holding belongs to the old host anyway.
    if (previous) { try { previous.close() } catch { /* already gone */ } }
    return next
  }

  get delegate() { return this._sync() }

  // ── hooks: stored here, mirrored onto every delegate ──────────────────────
  get passwordResolver() { return this._passwordResolver }
  set passwordResolver(fn) {
    this._passwordResolver = fn
    if (this._delegate) this._delegate.passwordResolver = fn
  }
  get onReady() { return this._onReady }
  set onReady(fn) {
    this._onReady = fn
    if (this._delegate) this._delegate.onReady = fn
  }
  get onCloseHook() { return this._onCloseHook }
  set onCloseHook(fn) {
    this._onCloseHook = fn
    if (this._delegate) this._delegate.onCloseHook = fn
  }

  // ── pass-through state the plugin reads directly ──────────────────────────
  get client() { return this._delegate ? this._delegate.client : null }
  // Assignable because the plugin's own tests arm a fake live connection on the
  // active pool; a getter-only facade would make that assignment a silent
  // no-op in sloppy mode and a TypeError in the strict-mode ESM tests.
  set client(v) { if (this._sync()) this._delegate.client = v }
  get connecting() { return this._delegate ? this._delegate.connecting : null }
  get proxyPool() { return this._delegate ? this._delegate.proxyPool : null }
  get epoch() { return this._delegate ? this._delegate.epoch : 0 }
  get platform() { return this._delegate ? this._delegate.platform : 'unknown' }
  set platform(v) { if (this._sync()) this._delegate.platform = v }
  get gitBashPath() { return this._delegate ? this._delegate.gitBashPath : '' }
  set gitBashPath(v) { if (this._sync()) this._delegate.gitBashPath = v }
  get shellMode() { return this._delegate ? this._delegate.shellMode : 'native' }
  set shellMode(v) { if (this._sync()) this._delegate.shellMode = v }
  get defaultShell() { return this._delegate ? this._delegate.defaultShell : '' }
  set defaultShell(v) { if (this._sync()) this._delegate.defaultShell = v }
  get remoteUserPath() { return this._delegate ? this._delegate.remoteUserPath : '' }
  get remoteUserShell() { return this._delegate ? this._delegate.remoteUserShell : '' }

  // ── delegated operations ──────────────────────────────────────────────────
  /** Re-point at a new target, switching backend first if the machine asks. */
  setTarget(fields, previous) {
    // Snapshot BEFORE updating backend/sshBinary so a sshBinary-only change is
    // still visible to the delegate's diff when the caller omits `previous`.
    const base = previous || { ...this.config }
    // The backend may have changed with the machine, so apply that part of the
    // request to `config` BEFORE picking the delegate: _sync() chooses the class
    // from config.backend, and the old backend must not be handed a host it can
    // no longer reach. The delegate then receives the whole request as usual.
    if (fields && fields.backend !== undefined) this.config.backend = String(fields.backend)
    if (fields && fields.sshBinary !== undefined) this.config.sshBinary = String(fields.sshBinary)
    const d = this._sync()
    return d.setTarget(fields, base)
  }
  connect() { return this.delegate.connect() }
  exec(cmd, opts) { return this.delegate.exec(cmd, opts) }
  sftp() { return this.delegate.sftp() }
  shell(opts) {
    const d = this.delegate
    if (typeof d.shell !== 'function') {
      return Promise.reject(new Error('interactive shell is not supported by the current SSH backend (openssh); switch to native ssh2 or use the external terminal'))
    }
    return d.shell(opts)
  }
  detect() { return this.delegate.detect() }
  detectUserPath() { return this.delegate.detectUserPath() }
  invalidate() { return this.delegate.invalidate() }
  close() { return this.delegate.close() }
}

export class SshPool {
  constructor(config, opts = {}) {
    this.config = config
    this._knownHostsFile = opts.knownHostsFile
    this.client = null
    this.connecting = null
    this.proxyPool = null
    // Generational token: bumped on every target change / close so a stale
    // in-flight connect can never hand this pool a connection to an old host.
    this.epoch = 0
    /** Auto-detected remote platform: unknown | windows | posix (per target). */
    this.platform = 'unknown'
    /** Resolved Git Bash bash.exe path on Windows remotes ('' when none). */
    this.gitBashPath = ''
    /** Which Windows shell parses the wrapper: cmd | powershell ('' before detection). */
    this.defaultShell = ''
    /** Resolved terminal strategy: native | git-bash. */
    this.shellMode = 'native'
    /** In-flight platform detection promise (cached). */
    this._detecting = null
    /** Probed interactive-login PATH & shell on POSIX remotes (issue #592). */
    this.remoteUserPath = ''
    this.remoteUserShell = ''
    this._userPathProbed = false
    this._probingUserPath = null
    /** Optional async resolver for a machine-stored (keychain) password. */
    this.passwordResolver = null
    /** Optional hook called with the live client after a successful connect. */
    this.onReady = null
    /** Optional hook called when the pool closes. */
    this.onCloseHook = null
    /** Consecutive SFTP subchannel-open timeouts (issue #65). */
    this._sftpTimeouts = 0
    /** One SFTP session per live client/epoch (issue #121). */
    this._sftpSession = null
    this._sftpRaw = null
    this._sftpClient = null
    this._sftpEpoch = -1
  }

  resolveKeyPath() {
    const p = this.config.privateKeyPath
    if (!p) return ''
    if (p.startsWith('~/') || p === '~') return path.join(homedir(), p.slice(1))
    return p
  }

  setTarget(target = {}, previous) {
    const { host, port, username, password, privateKeyPath, passphrase, workspace, useAgent, keyboardInteractive, proxy, hostKeyMode, backend, sshBinary, shell } = target || {}
    // Collect the requested changes first: an UNCHANGED target is a no-op. The
    // old behavior closed the live connection and re-ran platform detection
    // even for an identical target, so every picker keystroke
    // (POST /current → applyActiveMachine → setTarget) paid a full SSH
    // reconnect + re-detect — the "slow remote path autocomplete" bug.
    //
    // `previous` is the diff BASELINE. Callers whose shared config was already
    // mutated BEFORE this call (applyActiveMachine: applyMachine rewrites the
    // live config IN PLACE, and pool.config IS that config object) pass a
    // pre-mutation snapshot — otherwise the comparison runs the new values
    // against themselves, is always equal and never closes even for a machine
    // switch (the wrong-host hazard of issue #25). Defaults to the current
    // config for callers that pass fresh values read independently of it.
    const base = previous || this.config
    const wanted = []
    if (host !== undefined) wanted.push(['host', String(host)])
    if (port !== undefined && Number(port)) wanted.push(['port', Number(port)])
    if (username !== undefined) wanted.push(['username', String(username)])
    if (password !== undefined && password !== null) wanted.push(['password', String(password)])
    if (privateKeyPath !== undefined) wanted.push(['privateKeyPath', String(privateKeyPath)])
    if (passphrase !== undefined) wanted.push(['passphrase', String(passphrase)])
    if (workspace !== undefined) wanted.push(['workspace', String(workspace)])
    if (useAgent !== undefined) wanted.push(['useAgent', !!useAgent])
    if (keyboardInteractive !== undefined) wanted.push(['keyboardInteractive', !!keyboardInteractive])
    if (target && Object.prototype.hasOwnProperty.call(target, 'proxy')) {
      wanted.push(['proxy', proxy && proxy.host ? proxy : undefined])
    }
    if (hostKeyMode !== undefined) wanted.push(['hostKeyMode', String(hostKeyMode)])
    // Issue #51: the transport backend is part of the target identity — changing
    // it must close the live connection exactly like changing the host does.
    if (backend !== undefined) wanted.push(['backend', String(backend)])
    if (sshBinary !== undefined) wanted.push(['sshBinary', String(sshBinary)])
    // Issue #206: the shell participates in the target identity so a machine
    // switch that only changes it still resets detection (gitBashPath/shellMode
    // are cached per target and would otherwise outlive the switch).
    if (shell !== undefined) wanted.push(['shell', String(shell)])
    const differs = ([k, v]) => (k === 'proxy'
      ? JSON.stringify(base[k] ?? null) !== JSON.stringify(v ?? null)
      : base[k] !== v)
    // Something actually changed → apply it and force a fresh connection.
    // (A caller that WANTS a reconnect for an identical target uses
    // invalidate(); setTarget semantics stay "re-point when moved".)
    if (wanted.some(differs)) {
      for (const [k, v] of wanted) this.config[k] = v
      // the new target may be a different OS — re-detect on the next command
      this.platform = 'unknown'
      this.gitBashPath = ''
      this.defaultShell = ''
      this.shellMode = 'native'
      this._detecting = null
      this.remoteUserPath = ''
      this.remoteUserShell = ''
      this._userPathProbed = false
      this._probingUserPath = null
      this.close()
    }
    return this
  }

  connect() {
    if (this.client) return Promise.resolve(this.client)
    if (this.connecting) return this.connecting
    const epoch = this.epoch
    const pending = this._connectWithRetry(epoch)
    this.connecting = pending
    const clear = () => {
      if (this.epoch === epoch && this.connecting === pending) this.connecting = null
    }
    pending.then(clear, clear)
    return pending
  }

  async _connectWithRetry(epoch) {
    try { return await this._doConnect(epoch) }
    catch (error) {
      if (error.code !== 'SSH_HANDSHAKE_CLOSED' || this.epoch !== epoch) throw error
      // MaxStartups / middlebox resets may be transient. Share ONE bounded
      // retry across all callers; never replay an authenticated command.
      await delay(350)
      if (this.epoch !== epoch) throw new Error('ssh target changed during handshake retry')
      return this._doConnect(epoch)
    }
  }

  async _doConnect(epoch) {
    const isCurrent = () => this.epoch === epoch
    const target = { host: this.config.host, port: this.config.port }
    const knownHostsFile = typeof this._knownHostsFile === 'function' ? this._knownHostsFile() : this._knownHostsFile
    const guard = createHostKeyGuard(this.config, knownHostsFile)
    const client = new Client()
    this._connectingClient = client
    let settled = false, handshakeCompleted = false
    client.on('handshake', () => { handshakeCompleted = true })
    // Every connect-stage failure is classified HERE, at the layer that knows
    // which machine was being dialed: a bare ssh2 errno ("Timed out while
    // waiting for handshake") names no host, and on a multi-machine plugin the
    // user cannot tell WHICH box failed. friendlyMessage is idempotent, so
    // callers that classify again (rw_connect, routes) do not double-wrap.
    const classify = (err) => {
      const error = new Error(friendlyMessage(err, target))
      error.cause = err
      if (!handshakeCompleted && /^(?:Connection lost before handshake|ssh connection closed|read ECONNRESET)$/i.test(String(err.message || err))) error.code = 'SSH_HANDSHAKE_CLOSED'
      return error
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      if (isCurrent() && this.client === client) this.client = null
      if (this._connectingClient === client) this._connectingClient = null
      try { client.destroy() } catch {}
      if (isCurrent() && this.proxyPool) {
        try { this.proxyPool.close() } catch {}
        this.proxyPool = null
      }
      throw classify(guard.lastError ? new Error(guard.lastError) : err)
    }

    // Proxy jump: SSH to the bastion first, then tunnel to the target through it.
    //
    // MULTI-HOP (OpenSSH `ProxyJump a,b,c` semantics): each bastion may itself
    // carry a `proxy`, and the chain is built from the FARTHEST hop inward — hop
    // N is dialed through the already-open connection to hop N-1. The recursion
    // IS the mechanism, so there is no depth limit beyond what the config
    // expresses; MAX_JUMP_HOPS is a cycle/typo guard, not a feature limit.
    let sock = null
    let myProxy = null
    const proxyCfg = this.config.proxy
    if (proxyCfg && proxyCfg.host) {
      try {
        const depth = Number(this.config._hopDepth) || 0
        if (depth >= MAX_JUMP_HOPS) {
          throw new Error(`proxy chain is deeper than ${MAX_JUMP_HOPS} hops — check the machine config for a proxy cycle`)
        }
        if (this.proxyPool) {
          try { this.proxyPool.close() } catch {}
          this.proxyPool = null
        }
        myProxy = new SshPool({
          ...this.config,
          host: proxyCfg.host,
          port: Number(proxyCfg.port) || 22,
          username: proxyCfg.username || this.config.username || 'root',
          // CREDENTIALS DO NOT INHERIT ACROSS HOPS. `...this.config` brings the
          // TARGET's key/passphrase along, which is wrong in two ways: it may
          // not be authorized on the bastion, and presenting the target's key to
          // an intermediate host hands that host a credential it should never
          // see. A hop with no key of its own falls back to the agent/default
          // discovery path, which is what an operator's own ssh setup provides.
          password: proxyCfg.password || '',
          privateKeyPath: proxyCfg.privateKeyPath || '',
          passphrase: proxyCfg.passphrase || '',
          agentSocket: proxyCfg.agentSocket || '',
          identitiesOnly: !!proxyCfg.identitiesOnly,
          ...(proxyCfg.useAgent !== undefined ? { useAgent: !!proxyCfg.useAgent } : {}),
          ...(proxyCfg.keyboardInteractive !== undefined ? { keyboardInteractive: !!proxyCfg.keyboardInteractive } : {}),
          ...(proxyCfg.hostKeyMode ? { hostKeyMode: proxyCfg.hostKeyMode } : {}),
          // The nested hop keeps its OWN proxy — that is what builds the chain —
          // and carries an incremented depth so a cycle is reported instead of
          // recursing until the process dies.
          proxy: proxyCfg.proxy && proxyCfg.proxy.host ? proxyCfg.proxy : undefined,
          _hopDepth: depth + 1,
        }, { knownHostsFile: this._knownHostsFile })
        this.proxyPool = myProxy
        const pclient = await myProxy.connect()
        if (!isCurrent()) throw new Error('ssh target changed during proxy connect')
        try {
          sock = await forwardOutChannel(pclient, { dstHost: this.config.host, dstPort: this.config.port })
        } catch (e) {
          throw new Error('proxy forward to target failed: ' + ((e && e.message) || e))
        }
      } catch (err) {
        if (myProxy) {
          try { myProxy.close() } catch {}
          if (this.proxyPool === myProxy) this.proxyPool = null
        }
        return fail(err)
      }
    }

    return new Promise((resolve, reject) => {
      const closeOwnProxy = () => {
        if (myProxy && this.proxyPool === myProxy) {
          try { myProxy.close() } catch {}
          this.proxyPool = null
        }
      }
      const rejectOnce = (err) => {
        if (settled) return
        settled = true
        if (isCurrent() && this.client === client) this.client = null
        if (this._connectingClient === client) this._connectingClient = null
        const failure = classify(guard.lastError ? new Error(guard.lastError) : err)
        if (isCurrent()) closeOwnProxy()
        try { client.destroy() } catch {}
        reject(failure)
      }
      client.on('ready', () => {
        if (this._connectingClient === client) this._connectingClient = null
        if (settled) return
        settled = true
        if (!isCurrent()) {
          try { client.end() } catch {}
          reject(classify(new Error('ssh target changed during connect')))
          return
        }
        this.client = client
        this._sftpTimeouts = 0
        // Issue #211: ssh2 writes each SSH packet's length/payload/padding as
        // separate socket writes; with Nagle on, every burst waits for the
        // previous ACK (plus delayed-ACK) — on a 72ms WireGuard link that made
        // every command take ~6x (measured: `echo ok` 370ms → 146ms). Called
        // from 'ready' because the socket only exists once connected (an
        // earlier call is a silent no-op on a null _sock). It is a no-op for
        // non-socket transports (a proxied channel), and the system-OpenSSH
        // backend runs its own `ssh`, which sets NODELAY itself.
        if (typeof client.setNoDelay === 'function') { try { client.setNoDelay(true) } catch { /* best effort */ } }
        resolve(client)
        if (this.onReady) { try { this.onReady(client) } catch {} }
      })
      client.on('error', (e) => rejectOnce(e))
      client.on('close', () => {
        if (isCurrent() && this.client === client) {
          this.client = null
          this._dropSftpSession()
        }
        // Issue #528: when a settled proxied connection drops, tear down its
        // bastion proxyPool too so reconnect does not orphan the old hop + keepalive.
        closeOwnProxy()
        rejectOnce(new Error('ssh connection closed'))
      })

      const buildOpts = async () => {
        const opts = {
          host: this.config.host,
          port: this.config.port,
          username: this.config.username,
          readyTimeout: this.config.connectTimeoutMs,
          keepaliveInterval: 15000,
          keepaliveCountMax: 3,
          hostVerifier: (key) => guard.verifier(key),
        }
        if (sock) opts.sock = sock
        // `useAgent` asks for agent auth, but ssh2 can only offer it when this
        // PROCESS has an agent socket. On Windows there is no agent by default,
        // so the flag alone used to fall through to the generic "no credentials"
        // error — which reads as "the plugin lost my settings" rather than "this
        // machine has no agent". Track the intent so the failure can say which.
        let agentRequested = false
        // `IdentityAgent` from ~/.ssh/config (agentSocket) wins over the
        // process SSH_AUTH_SOCK, exactly as in ssh; `none` turns the agent off.
        const agentSocket = String(this.config.agentSocket || '')
        const sockPath = agentSocket === 'none' ? '' : (agentSocket || process.env.SSH_AUTH_SOCK || '')
        const keyPathRaw = this.config.privateKeyPath ? this.resolveKeyPath() : ''
        const agentKeyHint = isPublicKeyPath(keyPathRaw)
        if (this.config.useAgent || agentKeyHint || (agentSocket && agentSocket !== 'none')) {
          if (sockPath) opts.agent = sockPath
          else agentRequested = true
        }
        let password = this.config.password || ''
        if (!password && this.passwordResolver) {
          try { password = (await this.passwordResolver()) || '' } catch {}
        }
        if (password) {
          opts.password = password
          opts.tryKeyboard = true
        } else if (this.config.keyboardInteractive && !this.config.privateKeyPath) {
          opts.tryKeyboard = true
        }
        if (agentKeyHint) {
          // The key file is a PUBLIC key: authenticate through the agent with
          // the matching key (see isPublicKeyPath).
          if (!opts.agent) {
            throw new Error(`no SSH agent available: the identity "${keyPathRaw}" is a public key, so its private key must come from an SSH agent, but neither IdentityAgent nor SSH_AUTH_SOCK gives one to the DSH host process`)
          }
          let blob
          try {
            blob = publicKeyBlob(readFileSync(keyPathRaw, 'utf8'))
          } catch (err) {
            throw new Error(`cannot read public key "${keyPathRaw}": ${err && err.message}`)
          }
          if (!blob) throw new Error(`cannot parse public key "${keyPathRaw}"`)
          opts.agent = new PreferredKeyAgent(ssh2.createAgent(opts.agent), blob, this.config.identitiesOnly)
        } else if (this.config.privateKeyPath) {
          const keyPath = this.resolveKeyPath()
          if (!keyPath) {
            throw new Error('no credentials: set a password or a privateKeyPath to connect')
          }
          let key
          try {
            key = readFileSync(keyPath)
          } catch (err) {
            throw new Error(`cannot read private key "${keyPath}": ${err && err.message}`)
          }
          opts.privateKey = key
          opts.passphrase = this.config.passphrase || undefined
        } else if (!password && !opts.agent) {
          throw new Error(agentRequested
            ? 'no SSH agent available: useAgent is enabled for this machine but SSH_AUTH_SOCK is not set in the DSH host process (Windows has no agent by default) — start an agent (or Pageant) before launching DSH, or save a password / private key for this machine'
            : 'no credentials: set a password, a privateKeyPath, or enable useAgent to connect')
        }
        // Keep the resolved secret out of ssh2's ConnectConfig object (opts),
        // returning it alongside opts for the keyboard-interactive handler
        // (issue #473).
        return { opts, keyboardPassword: password }
      }

      buildOpts().then(
        ({ opts, keyboardPassword }) => {
          if (opts.tryKeyboard) {
            client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
              finish(keyboardInteractiveAnswers(prompts, keyboardPassword))
            })
          }
          // ssh2 parses the private key SYNCHRONOUSLY inside connect() and
          // throws on an unparseable key (the classic case: an encrypted
          // OpenSSH key without a passphrase). Left uncaught, that throw
          // rejects this orphaned .then chain — an unhandled rejection that
          // crashes the whole host process (issue #48: "dsh: fatal load
          // failure" on every boot, because boot-restore re-dials the bad
          // machine). It also leaves the outer promise pending forever.
          // Convert it into a normal rejection so every caller's try/catch —
          // boot restore, test-connect, rw_connect — sees a regular failure.
          try {
            if (!isCurrent() || settled) throw new Error('ssh target changed during connect')
            client.connect(opts)
          } catch (err) {
            rejectOnce(err)
          }
        },
        (err) => rejectOnce(err),
      )
    })
  }

  /** Detect the remote platform + locate Git Bash once; cached per target. */
  detect() {
    if (this.platform !== 'unknown') return Promise.resolve()
    if (this._detecting) return this._detecting
    const epoch = this.epoch
    const p = this._detect(epoch).finally(() => {
      if (this._detecting === p) this._detecting = null
    })
    this._detecting = p
    return p
  }

  async _detect(epoch = this.epoch) {
    // The probes live in lib/detect-platform.js — the single implementation
    // shared with the system-OpenSSH backend (see the header comment there for
    // the issue #197 / #199 probe-order and quoting rules).
    const r = await detectPlatform(
      (cmd, timeoutMs) => this._execRaw(cmd, { timeoutMs }),
      { commandTimeoutMs: this.config.commandTimeoutMs, shell: this.config.shell },
    )
    if (this.epoch !== epoch) return
    this.platform = r.platform
    this.shellMode = r.shellMode
    this.gitBashPath = r.gitBashPath
    this.defaultShell = r.defaultShell || 'cmd'
  }

  /** Probe interactive-login PATH once per POSIX target (cached; issue #592). */
  async detectUserPath() {
    await this.detect()
    if (this.platform !== 'posix') {
      this._userPathProbed = true
      return { shell: '', path: '' }
    }
    if (this._userPathProbed) return { shell: this.remoteUserShell, path: this.remoteUserPath }
    if (this._probingUserPath) return this._probingUserPath
    const epoch = this.epoch
    const pending = detectRemoteUserPath(
      (cmd, timeoutMs) => this._execRaw(cmd, { timeoutMs }),
      { commandTimeoutMs: this.config.commandTimeoutMs },
    ).then((r) => {
      if (this.epoch === epoch) {
        this.remoteUserShell = r.shell || ''
        this.remoteUserPath = r.path || ''
        this._userPathProbed = true
      }
      return this.epoch === epoch ? r : { shell: '', path: '' }
    }).finally(() => {
      if (this._probingUserPath === pending) this._probingUserPath = null
    })
    this._probingUserPath = pending
    return pending
  }

  /** Run one remote command; resolves { code, signal, stdout, stderr }.
   * On Windows remotes with Git Bash the script is piped to `bash -s` over the
   * exec-channel stdin — no shell quoting round-trip, so any content (quotes,
   * backslashes, newlines) survives verbatim. */
  exec(command, timeoutMsOrOpts) {
    const opts = timeoutMsOrOpts && typeof timeoutMsOrOpts === 'object' ? timeoutMsOrOpts : { timeoutMs: timeoutMsOrOpts }
    return this.detect().then(() => {
      if (this.platform === 'windows' && this.gitBashPath) {
        const script = String(command)
        // Preserve an explicit 0 (no deadline, background jobs) through the
        // wrapper: `||` would silently replace it with the default timeout.
        return this._execRaw(bashStdinCommand(this.gitBashPath, this.defaultShell), { ...opts, timeoutMs: opts.timeoutMs === 0 ? 0 : (opts.timeoutMs || this.config.commandTimeoutMs) }, (stream) => {
          try { stream.end(script) } catch {}
        })
      }
      return this._execRaw(command, opts, opts.stdin == null ? undefined : stream => stream.end(opts.stdin))
    })
  }

  /** Raw exec (no detection / no wrapper). Optional stdinWriter(stream) feeds
   * the remote process stdin (used by the Git Bash `-s` mode).
   * `opts.timeoutMs === 0` is explicit: NO deadline (background jobs outlive
   * their starting call); an absent value falls back to config.commandTimeoutMs. */
  _execRaw(command, opts, stdinWriter) {
    const timeoutMs = (opts && opts.timeoutMs === 0) ? 0 : ((opts && opts.timeoutMs) || this.config.commandTimeoutMs)
    const signal = opts && opts.signal
    // Streaming tap for background jobs (issue #70): a promoted command's value
    // is its LIVE output, which the job ring must receive as it arrives rather
    // than only as a return value the caller already abandoned. Called with
    // ('stdout'|'stderr', chunk); failures inside the tap must never break the
    // command itself, so every call site guards it.
    const onData = opts && typeof opts.onData === 'function' ? opts.onData : null
    return this.connect().then(
      (client) =>
        new Promise((resolve, reject) => {
          let retried = false
          // Caller cancellation (issue #44): a tool that hands us exec.signal
          // expects the remote command to stop when the turn is cancelled.
          // Resolve the same shape as a timeout so callers need no new branch.
          let onAbort = null
          const cleanupAbort = () => { if (signal && onAbort) signal.removeEventListener('abort', onAbort) }
          const runOn = (c) => {
            // A pre-aborted signal must stop BEFORE the exec request leaves:
            // the old code only noticed inside the callback below — after the
            // dispatch had already gone out. Every (re)connect attempt enters
            // here, so a cancel that lands during the retry window below is
            // caught by this same check too.
            if (signal?.aborted) {
              cleanupAbort()
              return resolve({ code: -1, signal: 'ABORTED', stdout: '', stderr: '' })
            }
            const execOpts = {}
            if (opts && opts.pty) execOpts.pty = true
            if (opts && opts.env && typeof opts.env === 'object') execOpts.env = opts.env
            const onExecErr = (err) => {
              // Channel-open failure — or a session termination / sync "Not
              // connected" throw from ssh2 >= 1.16 — usually means the pooled
              // connection died server-side while keepalive hadn't noticed.
              // Drop it and retry ONCE on a fresh connection.
              if (!retried && /channel open failure|open failed|unexpected .* session termination|session termination|disconnect|not connected/i.test(String((err && err.message) || err))) {
                retried = true
                this.invalidate()
                return this.connect().then(
                  (fresh) => runOn(fresh),
                  (e2) => {
                    cleanupAbort()
                    reject(new Error('ssh exec failed (reconnect): ' + ((e2 && e2.message) || e2)))
                  },
                ).catch((e2) => {
                  cleanupAbort()
                  reject(new Error('ssh exec failed (reconnect): ' + ((e2 && e2.message) || e2)))
                })
              }
              cleanupAbort()
              return reject(new Error('ssh exec failed: ' + ((err && err.message) || err)))
            }
            const onStream = (err, stream) => {
              if (err) return onExecErr(err)
              let stdout = ''
              let stderr = ''
              // A stream chunk is byte framing, not a UTF-8 boundary. Decode
              // incrementally so `stdout += d` cannot split a CJK/emoji
              // character into U+FFFD replacement characters.
              const stdoutDecoder = new TextDecoder('utf-8')
              const stderrDecoder = new TextDecoder('utf-8')
              let settled = false
              let exitCode = null
              let exitSignal = null
              const hardCap = Math.max(this.config.maxOutputChars * 4, 1024 * 1024)
              const settle = () => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                cleanupAbort()
                stdout += stdoutDecoder.decode()
                stderr += stderrDecoder.decode()
                resolve({
                  code: exitCode,
                  signal: exitSignal,
                  stdout: truncate(stdout, this.config.maxOutputChars),
                  stderr: truncate(stderr, this.config.maxOutputChars),
                })
              }
              // No timer at all for an explicit no-deadline call (0): arming
              // one with 0 would fire immediately, and with the config default
              // it would SIGTERM a background job mid-promotion (issue #95).
              const timer = timeoutMs > 0 ? setTimeout(() => {
                if (settled) return
                exitCode = -1
                exitSignal = 'TIMEOUT'
                // Kill the remote command (SIGTERM) rather than just dropping the
                // channel, so a runaway process cannot keep running and holding
                // the SSH connection after we've given up on its output.
                try {
                  if (typeof stream.signal === 'function') stream.signal('SIGTERM')
                } catch {}
                const hardClose = setTimeout(() => {
                  try { stream.close() } catch {}
                }, 800)
                if (typeof hardClose.unref === 'function') hardClose.unref()
                settle()
              }, timeoutMs) : null
              if (signal) {
                if (signal.aborted) {
                  try { if (typeof stream.signal === 'function') stream.signal('SIGTERM') } catch {}
                  try { stream.close() } catch {}
                  exitCode = -1
                  exitSignal = 'ABORTED'
                  return settle()
                }
                onAbort = () => {
                  if (settled) return
                  exitCode = -1
                  exitSignal = 'ABORTED'
                  try { if (typeof stream.signal === 'function') stream.signal('SIGTERM') } catch {}
                  const hardClose = setTimeout(() => { try { stream.close() } catch {} }, 500)
                  if (typeof hardClose.unref === 'function') hardClose.unref()
                  settle()
                }
                signal.addEventListener('abort', onAbort, { once: true })
              }
              stream.on('close', (code, sigName) => {
                if (settled) return
                exitCode = code
                // `sigName` is the signal NAME that killed the remote process
                // (e.g. 'SIGTERM'), not the caller's AbortSignal. The rename
                // matters: `signal` in this scope is the AbortSignal, and
                // assigning it here would leak an object into the result.
                exitSignal = sigName
                settle()
              })
              stream.on('data', (d) => {
                if (stdout.length < hardCap) stdout += stdoutDecoder.decode(d, { stream: true })
                if (onData) { try { onData('stdout', d) } catch { /* tap errors are not command errors */ } }
              })
              stream.stderr.on('data', (d) => {
                if (stderr.length < hardCap) stderr += stderrDecoder.decode(d, { stream: true })
                if (onData) { try { onData('stderr', d) } catch { /* tap errors are not command errors */ } }
              })
              stream.on('error', (e) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                cleanupAbort()
                reject(new Error('ssh stream error: ' + ((e && e.message) || e)))
              })
              if (stdinWriter) {
                try { stdinWriter(stream) } catch {}
              }
            }
            try {
              c.exec(command, execOpts, onStream)
            } catch (err) {
              onExecErr(err)
            }
          }
          runOn(client)
        }),
    )
  }

  /**
   * Open an INTERACTIVE shell channel on the remote host (PTY-backed).
   *
   * This is what an embedded terminal needs and what `exec` cannot provide:
   * `exec` runs one command and closes, with no PTY and no stdin after the
   * writer returns. A shell channel keeps the session alive across commands, so
   * `vim`, `top`, `sudo` prompts and anything else that talks to a terminal
   * works the way it does in an ssh session.
   *
   * The returned stream is ssh2's channel: write to it for keystrokes, listen
   * for `data` for output, call `setWindow(rows, cols, height, width)` on
   * resize, and `end()`/`close()` to hang up. Columns/rows are negotiated per
   * channel, so two terminals on the same pooled connection stay independent.
   *
   * @param {{cols?: number, rows?: number, term?: string, pty?: boolean}} [opts]
   * @returns {Promise<object>} the ssh2 Channel (interactive stream).
   */
  shell(opts = {}) {
    const cols = Math.max(2, Math.min(Number(opts.cols) || 80, 1000))
    const rows = Math.max(2, Math.min(Number(opts.rows) || 24, 1000))
    const term = String(opts.term || 'xterm-256color')
    return this.connect().then(
      (client) =>
        new Promise((resolve, reject) => {
          let retried = false
          const runOn = (c) => {
            const wndopts = { cols, rows, height: 0, width: 0, term }
            // A shell on a Windows remote is a cmd/PowerShell via the default
            // sshd shell; the PTY request is identical either way.
            const onShellErr = (err) => {
              // Same stale-connection recovery as exec/sftp: a session
              // termination or sync "Not connected" throw means the pooled
              // client died server-side.
              if (!retried && /channel open failure|open failed|session termination|disconnect|not connected/i.test(String((err && err.message) || err))) {
                retried = true
                this.invalidate()
                return this.connect().then(
                  (fresh) => runOn(fresh),
                  (e2) => reject(new Error('ssh shell failed (reconnect): ' + ((e2 && e2.message) || e2))),
                ).catch((e2) => reject(new Error('ssh shell failed (reconnect): ' + ((e2 && e2.message) || e2))))
              }
              return reject(new Error('ssh shell failed: ' + ((err && err.message) || err)))
            }
            try {
              c.shell(wndopts, opts.pty === false ? {} : { pty: wndopts }, (err, stream) => {
                if (err) return onShellErr(err)
                // An idle shell must not be killed by the connection's own idle
                // handling: keepalive is already on, and the channel lives until
                // the client calls end(). Nothing to schedule here.
                resolve(stream)
              })
            } catch (err) {
              onShellErr(err)
            }
          }
          runOn(client)
        }),
    )
  }

  /**
   * Resolve the shared promisified SFTP client for the CURRENT connection.
   * Keeping one channel per client/epoch avoids leaking a channel per tool call
   * into sshd's MaxSessions limit (issue #121).
   */
  sftp() { return this._sftp(false) }

  _sftp(isRetry) {
    const staleClient = this._sftpClient && this.client && this._sftpClient !== this.client
    if (this._sftpSession && (this._sftpEpoch !== this.epoch || staleClient)) this._dropSftpSession()
    if (this._sftpSession) return this._sftpSession

    const epoch = this.epoch
    const connected = isRetry
      ? this.connect().catch((e) => { throw new Error('ssh sftp failed (reconnect): ' + ((e && e.message) || e)) })
      : this.connect()
    const session = connected.then(
      (client) =>
        new Promise((resolve, reject) => {
          // Bound the subchannel open itself, per attempt. Without this, a
          // remote whose sftp subsystem is unresponsive (overloaded sshd,
          // exceeded MaxSessions, half-open TCP) leaves `client.sftp(cb)` parked
          // forever with no callback — issue #44 point 3.
          let timedOut = false
          const attemptTimer = setTimeout(() => {
            timedOut = true
            this._noteSftpTimeout()
            reject(new Error(`ssh sftp open timed out after ${this.config.commandTimeoutMs}ms`))
          }, this.config.commandTimeoutMs)
          // ★ 这里**不能 unref**。
          //
          // 这个定时器是"本次 await 的 sftp 打开"的**唯一结算者**：要么它超时 reject，
          // 要么 ssh2 回调 resolve。若把它 unref，而进程此刻没有别的 pending 句柄，
          // Node 会认为无事可做而**直接退出**，调用方永远等不到结果。
          // 实测症状：CI 上该用例之后的 4 个用例被标记 `cancelledByParent`
          // （同文件子进程提前退出），而本地因运行器恰好持着句柄而侥幸通过。
          // 注意与上面 exec() 的超时定时器保持一致 —— 那个本来就没有 unref。
          const clearAttempt = () => { clearTimeout(attemptTimer) }
          try {
            client.sftp((err, sftp) => {
              clearAttempt()
              // A late success after the watchdog rejected still owns a real
              // channel. Close it, and never adopt it into the cache.
              if (timedOut) {
                if (!err && sftp) { try { sftp.end() } catch { /* already gone */ } }
                return
              }
              const wrongClient = this.client && this.client !== client
              if (this.epoch !== epoch || this._sftpSession !== session || wrongClient) {
                if (!err && sftp) { try { sftp.end() } catch { /* already gone */ } }
                return reject(new Error('ssh target changed while opening sftp'))
              }
              if (err) {
                // Same dead-connection recovery as before: retry ONCE on a fresh
                // connection. The new session has its own epoch and is adopted by
                // callers of this promise; isRetry prevents recursive reconnects.
                if (!isRetry && /channel open failure|open failed|unexpected sftp session termination|session termination|disconnect|not connected/i.test(String((err && err.message) || err))) {
                  this.invalidate()
                  return resolve(this._sftp(true))
                }
                return reject(new Error('ssh sftp failed: ' + ((err && err.message) || err)))
              }

              const drop = () => {
                if (this._sftpSession === session) {
                  this._sftpSession = null
                  this._sftpEpoch = -1
                }
                if (this._sftpRaw === sftp) {
                  this._sftpRaw = null
                  this._sftpClient = null
                }
              }
              if (typeof sftp.on === 'function') {
                sftp.on('end', drop)
                sftp.on('close', drop)
                sftp.on('error', drop)
              }
              this._sftpRaw = sftp
              this._sftpClient = client
              // A successful open proves the connection healthy: reset the
              // consecutive-timeout strike counter (issue #65).
              this._sftpTimeouts = 0
              try {
                resolve(buildSftpSurface(sftp, {
                  commandTimeoutMs: this.config.commandTimeoutMs,
                  onTimeout: () => {
                    // A timed-out channel is dead: close AND forget it so the
                    // next call reopens instead of returning a dead surface.
                    try { sftp.end() } catch { /* already gone */ }
                    drop()
                    this._noteSftpTimeout()
                  },
                }))
              } catch (e) {
                drop()
                try { sftp.end() } catch { /* already gone */ }
                reject(new Error('ssh sftp failed: ' + ((e && e.message) || e)))
              }
            })
          } catch (e) {
            clearAttempt()
            const msg = String((e && e.message) || e)
            // ssh2 >= 1.16 throws synchronously (`Not connected`) when the socket
            // is no longer writable before 'close' fires (issue #528). Invalidate
            // and retry once on a fresh connection, matching _execRaw() and shell().
            if (!isRetry && /not connected|disconnect|closed|destroyed|channel open failure|open failed/i.test(msg)) {
              this.invalidate()
              return resolve(this._sftp(true))
            }
            reject(new Error('ssh sftp failed: ' + msg))
          }
        }),
    )
    // Never cache a rejected open: the next call must retry rather than get the
    // same error back forever. Raw fields are only set after a successful open.
    session.catch(() => {
      if (this._sftpSession === session) {
        this._sftpSession = null
        this._sftpEpoch = -1
        this._sftpClient = null
      }
    })
    this._sftpSession = session
    this._sftpEpoch = epoch
    return session
  }

  /**
   * Count a timed-out SFTP subchannel open. A second consecutive timeout means
   * the pooled connection itself is wedged (issue #65): tear it down so the
   * next sftp() call re-handshakes instead of queueing behind the dead one.
   */
  _noteSftpTimeout() {
    this._sftpTimeouts = (this._sftpTimeouts || 0) + 1
    if (this._sftpTimeouts >= 2) this.invalidate()
  }

  _dropSftpSession() {
    const session = this._sftpSession
    const raw = this._sftpRaw
    this._sftpSession = null
    this._sftpRaw = null
    this._sftpClient = null
    this._sftpEpoch = -1
    if (raw) { try { raw.end() } catch { /* already gone */ } }
    // Swallow the rejection: nobody awaits a session we are tearing down.
    if (session && typeof session.catch === 'function') session.catch(() => {})
  }

  /**
   * Drop the cached client and force a fresh connection on the next call.
   * Called when a channel open fails (e.g. "Channel open failure: open
   * failed") — the pooled SSH connection is usually dead server-side while
   * keepalive has not yet noticed, and reusing it keeps failing. The epoch
   * bump orphans any in-flight connect; the client is ended so ssh2 frees
   * its sockets.
   */
  invalidate() {
    this.epoch++
    const client = this.client
    this.client = null
    this._dropSftpSession()
    const pendingClient = this._connectingClient
    this._connectingClient = null
    if (pendingClient) { try { pendingClient.destroy() } catch {} }
    const pending = this.connecting
    this.connecting = null
    if (pending && typeof pending.catch === 'function') {
      try { pending.catch(() => {}) } catch {}
    }
    if (this.proxyPool) {
      try { this.proxyPool.close() } catch {}
      this.proxyPool = null
    }
    if (client) {
      try { client.end() } catch {}
    }
    // Same teardown as close(): the forwards manager must detach from the
    // dying client, or its stale `close -> stopAll()` listener later tears
    // down forwards that were re-attached to the NEW client (onReady does
    // the re-attach on the next successful connect).
    if (this.onCloseHook) {
      try { this.onCloseHook() } catch {}
    }
  }

  close() {
    this.epoch++
    const client = this.client
    this.client = null
    this._dropSftpSession()
    const pendingClient = this._connectingClient
    this._connectingClient = null
    if (pendingClient) { try { pendingClient.destroy() } catch {} }
    const pending = this.connecting
    this.connecting = null
    if (pending && typeof pending.catch === 'function') {
      try { pending.catch(() => {}) } catch {}
    }
    if (this.proxyPool) {
      try { this.proxyPool.close() } catch {}
      this.proxyPool = null
    }
    if (client) {
      try {
        client.end()
      } catch {}
    }
    if (this.onCloseHook) {
      try { this.onCloseHook() } catch {}
    }
  }
}
