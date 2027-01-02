// dsh-remote — remote-work assistant for DeepSeek Harness.
//
// Host half. Turns "give me a remote host + login" into a usable REMOTE WORKSPACE:
//   • one persistent SSH/SFTP pool per configured remote (password OR private key,
//     SSH agent, keyboard-interactive, proxy jump),
//   • a "current remote workspace" — a remote directory the agent treats as the
//     active project root (user@host:/path) — injected into every system prompt,
//   • model tools `rw_*` (info/connect/workspace/list/read/write/edit/append/mkdir/
//     remove/move/stat/exec/search/download/upload/sync/push/forward/disconnect),
//   • JSON endpoints the client settings page + sidebar use over the harness
//     `webServer` (machines / ls / read / write / fs / forwards / task / audit /
//     ssh-config / local-pick / …),
//   • local mirror of the remote workspace (three-way conflict-aware SFTP sync),
//   • optional OS-keychain password storage, command audit log, TOFU host keys.
//
// The engine (path guard + shell quoting + ssh pool + exec) keeps the proven
// foundation; `ctx.fs` / the local workspace registry stay untouched — this is a
// REMOTE workspace presented as such to the model and UI.
//
// Plugin Config MUST be a schemastery schema (zod rejects the undefined row config).
import { WorkspaceSearches, createSearchRoutes } from './workspace-search.js'
import { attachWorkspaceDescriptor } from './adapters/dsh/binding.js'
import { computeWorkspaceId } from './engine/core/identity.js'
import { assessCollabOpportunity, detectAgentDrivers, formatProactiveCollabGuidance } from './engine/collab/dispatch.js'
import { createGitRoutes } from './remote-git.js'
import { createLocalWorkspacePool } from './local-workspace.js'
import { LOCAL_MUTATION_TOOLS, remoteLocalMutationDecision } from './local-mutation.js'
import { fileChange, changeOutput, presentFileChange } from './file-changes.js'
import { captureRemoteFile, atomicRemoteWrite, missingRemoteFile } from './remote-write.js'
import z from '@deepseek-ai/schemastery'
import { createAutoUpdater } from './auto-update.js'
import { createUnidockBootstrapper } from './unidock-bootstrap.js'
import { createHabitatBootstrapper } from './habitat-bootstrap.js'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { execFile } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync, existsSync, readdirSync, statSync, lstatSync, realpathSync, renameSync, copyFileSync, appendFileSync, watch, rmSync, chmodSync } from 'node:fs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import iconv from 'iconv-lite'

import {
  shq, normalizeRemotePath, joinRemotePath, joinRemoteRel, resolveRemoteWorkspacePath, remoteDirname, mkdirRemoteDirs,
  toShellPath, toDisplayPath, remoteWorkspaceTitle, truncate, wrapRemoteExecCwd, wrapRemoteExecPath,
} from './paths.js'
import { createHostKeyGuard, isHostKeyKnown as _isHostKeyKnown } from './hostkey.js'
import { compileIgnore, ignorePatternsFor, DEFAULT_IGNORE } from './ignore.js'
import { friendlyMessage } from './errors.js'
import { sshConfigPath, readSshConfigText, listAliases, findSshAliasForTarget, resolveMachineSshConfig, resolveLiteralSshConfig, readRawSshConfig, upsertManagedHostBlock, removeManagedHostBlock, writeSshConfig } from './sshconfig.js'
import { createRemoteFileReference, installFileReferenceOverlay, DEFAULT_EXCLUDED_DIRECTORIES } from './file-reference.js'
import { getSecret, deleteSecret, platformBackend, persistPassword } from './credential.js'
import { syncTree, pushTree, readSyncState, saveSyncState, pushOneFile } from './sync.js'
import { createSyncActivity } from './sync-status.js'
import { createInstructionIndex, formatInstructionIndex } from './instructions.js'
import { resolveExecTimeout, formatExecResult, startExecJob, execWithOptionalPromotion } from './exec-job.js'
import { createInjectionTracker, descendantDirs, refreshTouched, buildInstructionMessage, pickUserMessageFactory, loadBundledUserMessageFactory } from './instructions-dynamic.js'
import {
  MEMORY_SCOPES, createMemoryStore, buildMemoryRecallMessage, buildMemoryDigestSuggestionMessage,
  memoryMachineId, resolveProjectIdentity, declaredProjectSlug, scanSecrets,
} from './memory-store.js'
import { createGitSyncer, peerPush, peerPull, renderMemoryExport } from './memory-sync.js'
import { REMOTE_SANDBOX_MODES, checkRemoteSandbox, remoteSandboxDenial } from './remote-sandbox.js'
import {
  mirrorConstrainLocalTarget, mirrorDownloadTarget, assertDownloadHasNoSymlinks,
  mirrorDirectory, mirrorDirectoriesUnder, readMirrorMeta, sameMirrorMachine,
} from './mirror-paths.js'
import { createTerminalManager } from './terminal.js'
import { createTerminalRoutes } from './routes-term.js'
import { searchRemote } from './search.js'
import { installTerminalShell } from './remote-shell.js'
import { resolveMirror, poolKey, lookupSessionCwd, requestSessionHint } from './binding.js'
import { TaskManager } from './tasks.js'
import { ForwardManager } from './forwards.js'
import { appendAuditLine, formatAuditLine, readAuditTail, rotateIfNeeded } from './audit.js'
import { openLocalFolder } from './open-folder.js'

import { selfDir, diskVersion, LOADED_VERSION, gtVersion, fetchLatestVersion, applyUpdate, persistUpdateMode, readUpdateMode, reloadSelf, scheduleSelfReload, lastSelfReload, isInstalledCopy, writeFileAtomic } from './update.js'
import { startHeartbeat, pseudonym, heartbeatUrl, hasPersistedId, installIdPath, telemetryAllowed } from './telemetry.js'
import { openMachineRegistry, sanitizeMachine as _sanitizeMachine, applyMachine as _applyMachine, machineId as _machineId, normalizeMachineGroup, filterMachinesByGroup, resolveProbeCredentials } from './registry.js'
import { registerHttpTransports } from './http-transport.js'
import { createHostApi } from './host-api.js'
import { isWorkspaceSessionCwd } from './workspace-cleanup.js'
import { SshPool, ActivePool, createPool } from './pool.js'
import { isSystemOpenSshBackend, sshBinaryAvailable, resolveSshBinary } from './openssh.js'
import { backendFor, probeBackendFor } from './backend-choice.js'
import { applyConnectTarget, connectTargetFor } from './connect-target.js'
import { createAuditRoutes } from './routes-audit.js'
import { createForwardRoutes } from './routes-forwards.js'
import { createMachineRoutes } from './routes-machines.js'
import { createMiscRoutes } from './routes-misc.js'
import { createRemoteAgentRoutes } from './routes-remote-agents.js'
import { listRemoteAgentDrivers } from './engine/core/remote-agent-driver.js'
import { installRemoteAgents } from './engine/core/remote-agent-install.js'
import { extractLocalDshProvider, resolveRemoteProvider, sanitizeProviderForReceipt } from './engine/core/remote-agent-provider.js'
import {
  remoteAgentProbeScript,
  remoteAgentLaunchScript,
  remoteAgentListScript,
  remoteAgentStatusScript,
  remoteAgentSteerScript,
  remoteAgentVerifyScript,
  remoteAgentMeasureScript,
  buildHandoffPrompt,
  buildRepairHandoffPrompt,
  parseRemoteAgentListResult,
  parseRemoteAgentJobResult,
  parseRemoteAgentVerifyResult,
  parseRemoteAgentMeasureResult,
} from './engine/core/remote-agent-job.js'
import {
  createRemoteAgentPlan,
  claimRemoteAgentPlan,
  updateRemoteAgentReceipt,
  getRemoteAgentPlanStatus,
  listRemoteAgentPlans,
  listWaitingOnYou,
  formatWalkthroughMemory,
  evaluateWatchFix,
} from './engine/core/remote-agent-plan.js'
import { createStudio } from './studio.js'
import { createFsRoutes } from './routes-fs.js'
import { createUpdateRoutes } from './routes-update.js'
import { createWebAttachRoutes } from './routes-web-attach.js'
import { createWorkspaceRoutes } from './routes-workspace.js'
import { listDirStructured, removeRemoteTree, resolveRemoteWriteEncoding } from './remote-fs.js'
import { detectTextMeta, planLiteralReplacement, describeTextMeta } from './text-edit.js'
import {
  detectEncoding, readTextBuffer, encodeForTarget, lossyEncodingError, isAutoEncoding, encodingLabel,
} from './text-encoding.js'
import { registerRemoteSkills } from './remote-skills.js'
import { installWorkspaceFilesRemote } from './workspace-files-remote.js'
import { connectFailureText, describeConnect } from './connect-summary.js'
import { registerCommandDefinitions } from './commands.js'
import { OFFICIAL_TOOL_NAME, evaluateOfficialBinding, resolveOfficialService } from './official-environment.js'

export const name = 'dsh-remote'

/** Update mode used when neither the persisted `update-mode` file nor the
 *  profile config supplies one.
 *
 *  Kept as one exported constant on purpose: the value appears in the schema
 *  default, in the `/update-check` response and in the auto-update gate, and
 *  three hard-coded copies drift (the first version of this change left two
 *  `|| 'manual'` fallbacks that quietly disagreed with the new schema default).
 *  Changing the default must change exactly one place. */
export const DEFAULT_UPDATE_MODE = 'auto'

/** Decode one folder-picker child's stdout into { path } | { cancelled }.
 *
 * Exported because the base64 contract below is only observable on a Windows
 * desktop — the test suite pins it like issue #30's DPAPI scripts. With
 * `base64: true` the child printed the path base64(UTF-8)-encoded so a
 * non-ASCII (e.g. Chinese) folder name survives a console whose output
 * codepage is GBK: Node decodes stdout as UTF-8, and a raw path would arrive
 * as mojibake that then failed "not a directory" (issue #58). Base64 stdout
 * is ASCII on every codepage. */
export function decodePickStdout(stdout, { base64 = false } = {}) {
  let p = String(stdout || '').replace(/[\r\n]+$/, '').trim()
  if (base64 && p && p !== 'CANCELED') {
    try { p = Buffer.from(p, 'base64').toString('utf8') } catch { /* keep raw */ }
  }
  return p === 'CANCELED' ? { cancelled: true } : (p ? { path: p } : { cancelled: true })
}

/** The Windows FolderBrowserDialog one-liner; prints base64(UTF-8) of the
 *  selected path (see decodePickStdout) or the literal CANCELED. */
export function win32FolderPickScript() {
  return (
    `Add-Type -AssemblyName System.Windows.Forms;` +
    `$f = New-Object System.Windows.Forms.FolderBrowserDialog;` +
    `$f.Description = 'Select Workspace Directory';` +
    `if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($f.SelectedPath)) } else { 'CANCELED' }`
  )
}

/** The rw_* tools a LOCAL session keeps under `localTools: 'bootstrap'`
 *  (issue #63): exactly the configuration loop — list machines, connect, pick
 *  a workspace. Every other rw_* tool needs a mirror-bound session and refuses
 *  a local one with "this session is LOCAL", so keeping it visible only spends
 *  schema budget. Exported so the test suite pins the set against the real
 *  registrations. */
export const LOCAL_BOOTSTRAP_TOOLS = ['rw_machines', 'rw_connect', 'rw_pick_workspace']

/** Normalize the `localTools` config value (issue #63). Anything unrecognized
 *  degrades to the safe default 'bootstrap' rather than disabling the filter
 *  (a typo must not silently re-expose the dead surface the user asked to
 *  hide) — mirroring how an unknown value would otherwise be mistaken for
 *  'all'. */
export function normalizeLocalTools(value) {
  const v = String(value || '').trim().toLowerCase()
  return v === 'none' || v === 'all' ? v : 'bootstrap'
}

/** rw_pick_workspace's closing "what next" sentence (issue #63). In a LOCAL
 *  session `rw_sync` cannot run — the mirror path must be opened as a NEW
 *  session first, because tool routing keys on the session's cwd and picking
 *  a workspace does not change it. Only a mirror-bound (or caller-context-
 *  less) session can sync right away. */
export function pickWorkspaceNextStep(localSession) {
  return localSession
    ? 'NOTE: this session is LOCAL — rw_sync and the other remote tools refuse to run here. Open a session whose workspace IS the local mirror path above, then run rw_sync there to download the remote files.'
    : 'Run rw_sync to download its files into the local mirror.'
}

/** Issue #205: the closing note when the picking session is ALREADY bound to a
 *  different workspace. rw_pick_workspace does not rebind the current session
 *  — a model that assumes "paths now resolve against the new pick" silently
 *  operates on the old workspace — so the success text must say so explicitly.
 *  The parallel-worktree flow (pick each worktree once, one session per
 *  mirror) is the documented answer. */
export function pickWorkspaceRebindNote(currentWs, pickedWs, display) {
  if (!currentWs || currentWs === pickedWs) return null
  return `NOTE: this session is still bound to ${display(currentWs)} — relative paths, rw_exec's working directory and rw_sync keep resolving against IT. To work inside the newly picked workspace, open a session whose workspace is the local mirror path above (for parallel git worktrees: pick each worktree once, one session per mirror), or pass absolute paths / an explicit cd in commands.`
}

// Web and Desktop share the SSH tools; each optional UI transport is attached
// reactively below, so service startup order does not drop the JSON routes.
export const inject = ['tools', 'systemPrompt']

export const Config = z.object({
  /** Remote SSH host (empty → the plugin starts disconnected). */
  host: z.string().default(''),
  /** Remote SSH port (22 unless the machine uses a custom port). */
  port: z.number().step(1).min(1).max(65535).default(22),
  /** SSH login user. */
  username: z.string().default(''),
  /** Password login (only when the remote has no key. Override the fallback below). */
  password: z.string().default(''),
  /** Explicit SSH private-key path (optional; only used when supplied). Never auto-reads ~/.ssh. */
  privateKeyPath: z.string().default(''),
  /** Key passphrase when the key is encrypted. */
  passphrase: z.string().default(''),
  /** Initial remote workspace path (absolute dir the agent should treat as root). */
  workspace: z.string().default(''),
  /** Remote command terminal strategy. '' = auto-detect (Windows remotes look
   * for Git Bash and pipe every command through `bash -s`); 'git-bash' = prefer
   * Git Bash on Windows; 'native' = never wrap; any other value = explicit
   * bash.exe path (e.g. 'C:\\Program Files\\Git\\bin\\bash.exe'). Git Bash makes
   * a Windows remote behave like a POSIX host (/c/Users/... paths). */
  shell: z.string().default(''),
  /** Per-command timeout. */
  commandTimeoutMs: z.number().step(1).min(1000).default(20000),
  /** SSH connection establishment timeout. */
  connectTimeoutMs: z.number().step(1).min(1000).default(15000),
  /** Hard ceiling on collected remote output per call. */
  maxOutputChars: z.number().step(1).min(1024).default(200000),
  /** Skip mirroring files larger than this many bytes (0 = no cap). */
  maxFileBytes: z.number().step(1).min(0).default(52428800),
  /** Host-key policy: `accept-new` (default) records a host's key on first
   * connect and verifies it afterwards (mirrors ssh's StrictHostKeyChecking
   * accept-new); `verify` also rejects hosts never seen before; `off` skips
   * verification entirely (MITM-unsafe, not recommended). */
  hostKeyMode: z.string().default('accept-new'),
  /** Use the OpenSSH agent (SSH_AUTH_SOCK) when no password/key is configured. */
  useAgent: z.boolean().default(false),
  /** Allow keyboard-interactive auth (OTP/MFA chains) using the configured password. */
  keyboardInteractive: z.boolean().default(false),
  /** SSH transport backend (issue #51):
   *  `native` (default) speaks SSH through ssh2 — password / private key /
   *  ssh-agent / keyboard-interactive;
   *  `openssh` delegates to the LOCAL `ssh` executable, which is the only way to
   *  reach hosts that allow GSSAPI/Kerberos (kinit) or that rely on other
   *  OpenSSH-only `~/.ssh/config` features (ProxyCommand, PKCS11Provider,
   *  ControlMaster, Match blocks). See lib/openssh.js for the trade-offs. */
  backend: z.string().default('native'),
  /** The `ssh` executable the `openssh` backend drives (PATH name or a full
   *  path). Ignored by the native backend. */
  sshBinary: z.string().default(''),
  /** Jump host / bastion: connect through this machine first. All fields have
   * defaults so this works on schemastery versions without `.optional()`; an
   * empty `host` means "no jump host". */
  proxy: z.object({
    host: z.string().default(''),
    port: z.number().step(1).min(1).max(65535).default(22),
    username: z.string().default(''),
    password: z.string().default(''),
    privateKeyPath: z.string().default(''),
  }),
  /** Auto-push edited mirror files back to the remote (watcher, debounced). Default off. */
  autoPush: z.boolean().default(false),
  /** Append executed commands to the audit log under the harness home. */
  auditLog: z.boolean().default(true),
  /** Text encoding for remote file reads/writes (utf-8 default; gbk etc.). */
  encoding: z.string().default('utf-8'),
  /** Remote `@` completion (issue #39). When on, a session whose workspace is a
   * dsh-remote mirror lists the REMOTE tree for `@` (over SFTP, bounded) instead
   * of the local mirror — which `ensureMirror()` leaves empty until a sync, so
   * `@` used to find nothing at all. Sessions on a local workspace are
   * untouched, and a host that cannot be reached falls back to the mirror. */
  fileReference: z.boolean().default(true),
  /** Max `@` candidates rendered for one query (mirrors the local provider). */
  fileReferenceMaxResults: z.number().step(1).min(1).default(20),
  /** Max entries retained in the remote `@` index of one workspace. */
  fileReferenceMaxEntries: z.number().step(1).min(1).default(3000),
  /** Directory basenames the remote `@` traversal skips. */
  fileReferenceExcludedDirectories: z.array(z.string()).default([...DEFAULT_EXCLUDED_DIRECTORIES]),
  /** Wall-clock budget (ms) for one remote `@` index pass; on expiry the
   *  partial index answers rather than making the caret wait. */
  fileReferenceTimeoutMs: z.number().step(1).min(200).default(4000),
  /** Cooperative budget (ms) for `rw_search`; also declared as the tool's
   *  `timeoutMs` so @deepseek-ai/dsh-tool-call-timeout-policy can end a call
   *  that overruns. The search itself stops at this budget and returns partial
   *  results (issue #44: an unbounded walk over a home directory could never be
   *  stopped and left the turn `running` forever). */
  searchTimeoutMs: z.number().step(1).min(1000).default(60000),
  /** Max files `rw_search` will stat/read before returning partial results. */
  searchMaxEntries: z.number().step(1).min(1).default(50000),
  /** Update mode: `auto` (default) checks on load and periodically, applies a
   * newer npm release automatically, then hot-swaps the host half (see
   * `updateAutoReload`); `manual` only checks when the user asks; `off` disables
   * version checks entirely. (schemastery 3.18 has no .enum — keep string and
   * validate in code.)
   *
   * `auto` became the default in 0.8.27. It could not have been a safe default
   * before 0.8.24: an update only replaced files on disk and needed a restart,
   * which left users running a new browser half against an old host half with no
   * visible signal. 0.8.24 added the hot swap (and `pendingReload` when it is
   * turned off), so an unattended update now actually takes effect. */
  updateMode: z.string().default(DEFAULT_UPDATE_MODE),
  /** Install a missing Unidock CLI under UNIDOCK_HOME for installed plugins.
   *  DSH_REMOTE_AUTO_UNIDOCK=0 overrides this. MCP setup is always explicit. */
  autoInstallUnidock: z.boolean().default(true),
  /** Automatically install the companion Habitat 3D Studio Web plugin
   *  (`habitat-dsh`) once on DSH Web profiles. Never hijacks default chat;
   *  DSH_REMOTE_AUTO_HABITAT=0 overrides this. */
  autoInstallHabitat: z.boolean().default(true),
  /** How often (ms) auto mode checks the npm registry for a newer release. */
  updateCheckIntervalMs: z.number().step(1).min(60000).default(1800000),
  /** Whether a landed update also hot-swaps the running host half (default
   *  true). With `false` an update only takes effect on the next process start
   *  and `/dsh-remote/update-check` reports `pendingReload: true` meanwhile. */
  updateAutoReload: z.boolean().default(true),
  /** First local port tried when attaching a remote DSH Web UI (issue #46).
   *  The listener is loopback-only; consecutive ports are tried when this one
   *  is taken. */
  webAttachPortStart: z.number().step(1).min(1).max(65535).default(3088),
  /** Remote command that starts a `dsh web` on the attached machine. Only needs
   *  changing when the remote's `dsh` is not on the SSH login PATH (e.g. a
   *  version installed into a private prefix). */
  webAttachCommand: z.string().default('dsh'),
  /** `DSH_HOME` to export on the remote when attaching. Empty reuses the
   *  remote user's own harness home; point it at a scratch directory to keep an
   *  attached instance out of the user's real sessions and settings. */
  webAttachDshHome: z.string().default(''),
  /** How long (seconds) to wait for a freshly started remote `dsh web` to print
   *  its startup token before giving up. */
  webAttachWaitSeconds: z.number().step(1).min(5).max(300).default(45),
  /** Which `rw_*` tools a LOCAL session sees.
   *  `bootstrap` (default) keeps only the configuration loop —
   *  rw_machines / rw_connect / rw_pick_workspace — since the other tools
   *  can never succeed there (they refuse with "this session is LOCAL") and
   *  exposing them only spends schema tokens per request; `none` hides every
   *  rw_* tool (remote setup then happens via the settings page only); `all`
   *  keeps the full surface. A REMOTE session (cwd inside a mirror) always
   *  sees all tools, and an invalid value falls back to `bootstrap`.
   *  (schemastery 3.18 has no .enum — validated in code.) */
  localTools: z.string().default('bootstrap'),
  /** Remote sandbox fence (parity with the local session sandbox).
   *
   *  `inherit` (default) reads the SAME `ctx.sandboxPolicy` the local tools use
   *  and applies it to remote operations: read-only refuses remote writes and
   *  commands, workspace-write fences remote writes to the workspace root,
   *  danger-full-access allows everything. `off` restores the pre-0.8.54
   *  behaviour (no fence) for deployments whose remotes enforce their own
   *  boundary. A per-call `sandbox_permissions: 'danger-full-access'` also
   *  works, but only when the composition advertises escalation. */
  remoteSandbox: z.string().default('inherit'),
  /** What to do when the OS secure store refuses a password.
   *
   *  `refuse` (default): never write a password to machines.json. The machine is
   *  saved without a credential and the UI reports the store failure plus the
   *  repair hint -- you asked for encryption, so silently downgrading to
   *  plaintext is the one outcome you did not ask for.
   *  `plain`: the pre-0.8.54 fallback (write it and warn). */
  credentialFallback: z.string().default('refuse'),
  /** Anonymous install heartbeat (daily-active statistics). The payload is a
   *  plugin-specific HMAC pseudonym — no machine info leaves the box. Admins
   *  can turn it off here; users get a settings-page checkbox whose persisted
   *  choice (in $DSH_HOME) wins over this config value. */
  telemetry: z.boolean().default(true),
  /** Make the "remote ssh" launcher the terminal's DEFAULT shell when neither
   *  the host admin (config.shell) nor the user (remembered menu choice) has
   *  picked one. The launcher is cwd-aware: a session rooted in a remote mirror
   *  gets a terminal already sshed into the remote workspace; any other session
   *  transparently falls back to a local shell. `false` keeps "remote ssh"
   *  menu-only. */
  remoteTerminalDefault: z.boolean().default(true),
  /** Serve the core `workspaceFiles` Remote (file previews, byte windows,
   *  workspace listings) from the session's REMOTE origin instead of the
   *  local mirror (issue #194). `false` restores the core's mirror behavior. */
  workspaceFilesRemote: z.boolean().default(true),
  /** Also discover user-level skills under the SSH login user's HOME
   *  (issue #349). Relative entries are resolved against that HOME only;
   *  absolute paths are explicit opt-in. `[]` disables HOME-level discovery. */
  remoteUserSkillDirs: z.array(z.string()).default(['.dsh/skills', '.agents/skills']),
  /** Windows remotes: keep one PowerShell runspace alive across rw_exec calls
   *  (issue #352), preserving cwd/env/modules instead of re-wrapping every
   *  command in a fresh Git Bash process. Opt-in; false uses the existing path. */
  persistentPowerShell: z.boolean().default(false),
  /** TUI integration layer (docs/tui.md): register the `/dsh-remote` scene,
   *  the workspace provider and the `/dsh-remote` slash command when a
   *  dsh-tui profile is present. `false` disables the whole layer — on a Web or
   *  Desktop profile it already degrades to a no-op by soft-probing its seams. */
  tui: z.boolean().default(true),
  /** List each machine's recent workspaces in the TUI workspace picker. */
  tuiProviderListRecent: z.boolean().default(true),
  /** How many recent workspaces per machine the picker lists (1–20). */
  tuiProviderRecentLimit: z.number().step(1).min(1).max(20).default(5),
  /** Switch the session to a remote workspace right after adopting it in the
   *  TUI scene. */
  tuiAutoSwitchWorkspace: z.boolean().default(true),
  /** Language for the TUI layer's own copy: `''` = auto (zh, or `en` when
   *  `DSH_TUI_LANG=en`), `zh` / `en` pins it. The TUI's own screens keep their
   *  own language; this only affects `/dsh-remote` and its toasts. */
  tuiLang: z.string().default(''),
  /** Cross-session / cross-workspace / cross-machine memory hub
   *  (docs/design/memory-sharing.md). `hubDir` '' = `$DSH_HOME/remote-memory`;
   *  `gitRemote` opt-in git sync of the hub for multiple local hosts;
   *  `syncMachineScope` machine-pool entries stay local by default (they carry
   *  host topology); `digestSuggestAfter` rw_exec count that triggers ONE
   * "consider rw_memory_write" nudge per remote session (0 = off). */
  memory: z.object({
    enabled: z.boolean().default(true),
    hubDir: z.string().default(''),
    gitRemote: z.string().default(''),
    autoSync: z.boolean().default(true),
    autoRecall: z.boolean().default(true),
    recallLimit: z.number().step(1).min(1).max(20).default(5),
    syncMachineScope: z.boolean().default(false),
    denyPatterns: z.array(z.string()).default([]),
    digestSuggestAfter: z.number().step(1).min(0).max(100).default(12),
  }),
})

// ── shell / path helpers (pure implementations in lib/paths.js) ───────────

/** Harness home: respect `DSH_HOME` when set (the desktop app sets it to its
 * own `userData/harness`), otherwise fall back to `~/.dsh`. */
function dshBase() {
  const env = process.env.DSH_HOME
  if (env && String(env).trim()) return path.resolve(String(env).trim())
  return path.join(homedir(), '.dsh')
}

/** Root holding every remote host's mirrors + the machine registry. */
function remoteWorkspacesRoot() {
  return path.join(dshBase(), 'remote-workspaces')
}

/** Generated terminal launchers. Deliberately NOT under `remote-workspaces`: a
 * launcher there would sit next to the mirrors, where anything that scans the
 * root for checkouts could pick it up as one. */
function remoteTerminalRoot() {
  return path.join(dshBase(), 'remote-terminal')
}

/**
 * Every path the remote-shell contribution needs, resolved for this install.
 *
 * Split out from the registration itself so the wiring at the bottom of the
 * plugin stays one readable line, and so the launcher path is a pure function
 * of where the plugin lives.
 *
 * @returns {{ dir: string, childPath: string, machinesFile: string }}
 */
function remoteShellSpec() {
  return {
    dir: remoteTerminalRoot(),
    childPath: fileURLToPath(new URL('./remote-shell-child.cjs', import.meta.url)),
    machinesFile: machinesFile(),
  }
}

function mirrorDirFor(remotePath, host, user, port, alias = '') {
  return mirrorDirectory(remoteWorkspacesRoot(), remotePath, host, user, port, { alias })
}

function ensureMirror(remotePath, host, user, port, { alias = '' } = {}) {
  return mirrorDirectory(remoteWorkspacesRoot(), remotePath, host, user, port, { alias, create: true })
}

/** Recursive directory copy (EXDEV fallback for migrateLegacyData). */
function copyDirSync(from, to) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name)
    const d = path.join(to, e.name)
    if (e.isDirectory()) copyDirSync(s, d)
    else try { copyFileSync(s, d) } catch { /* skip unreadable */ }
  }
}

/** One-time migration of pre-0.6 data (~/.dsh/remote-workspaces) into DSH_HOME.
 * Only runs when the harness is on its DEFAULT home: an explicitly-set DSH_HOME
 * pointing elsewhere means ~/.dsh belongs to another installation — migrating
 * would RENAME that other installation's live data out from under it. */
function migrateLegacyData() {
  const env = process.env.DSH_HOME
  if (env && String(env).trim() && path.resolve(String(env).trim()) !== path.join(homedir(), '.dsh')) return
  const legacy = path.join(homedir(), '.dsh', 'remote-workspaces')
  const target = remoteWorkspacesRoot()
  if (legacy === target || !existsSync(legacy) || existsSync(target)) return
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    try {
      renameSync(legacy, target)
    } catch (err) {
      if (err.code !== 'EXDEV') throw err
      copyDirSync(legacy, target)
    }
  } catch {
    // Migration is best-effort: a fresh registry is created on next save.
  }
}

// ── persistent multi-machine registry ─────────────────────────────────────
// Pure registry logic lives in lib/registry.js (unit-tested): saved machines
// are STANDBY connections; only an explicit "set current" activates one.
// (issue #13 — Saved Connections != Active Remote Context)
const MACHINES_FILE = 'machines.json'
const machinesFile = () => path.join(remoteWorkspacesRoot(), MACHINES_FILE)
const secretsDir = () => path.join(remoteWorkspacesRoot(), '.secrets')
const forwardsFile = () => path.join(remoteWorkspacesRoot(), 'forwards.json')
const auditFile = () => path.join(remoteWorkspacesRoot(), 'audit.log')
const ignoreFile = () => path.join(remoteWorkspacesRoot(), '.dsh-remote-ignore')

const sanitizeMachine = _sanitizeMachine
const applyMachine = _applyMachine
const machineId = _machineId

// ── host-key registry (TOFU) ──────────────────────────────────────────────
const KNOWN_HOSTS_FILE = 'known_hosts.json'
const knownHostsFile = () => path.join(remoteWorkspacesRoot(), KNOWN_HOSTS_FILE)
// OpenSSH checks host keys with ssh itself, against the user's own known_hosts
// (~/.ssh/known_hosts), which is what this backend documents.
//
// 2.0.1 and earlier recorded openssh host keys in a plugin-owned plain-text file
// instead. Dropping that file from the trust path would turn every host recorded
// there into a "new" host on upgrade: accept-new would silently accept whatever
// key is offered, and `verify` would refuse a host that used to work. So while
// that file exists ssh gets BOTH files — your known_hosts first (new keys are
// appended there, exactly as plain ssh would), the legacy file as a second,
// source. A matching key in either file is sufficient during migration.
//
// Once the legacy file is gone this returns null and ssh uses its own defaults.
// Deleting the legacy file is the documented end of the migration (CHANGELOG).
// An explicit null (not merely omitting the option) is what tells the pool not
// to override: omitting it would fall back to the native backend's JSON
// registry, which ssh cannot read (issue #118).
const opensshKnownHostsFile = () => {
  const legacy = path.join(remoteWorkspacesRoot(), 'known_hosts')
  if (!existsSync(legacy)) return null
  return [path.join(homedir(), '.ssh', 'known_hosts'), legacy]
}
const isHostKeyKnown = (host, port) => _isHostKeyKnown(knownHostsFile(), host, port)

// ── encoding helpers ───────────────────────────────────────────────────────

function decodeBuf(buf, enc) {
  const e = enc && !/^utf-?8$/i.test(String(enc)) ? String(enc).toLowerCase() : null
  return e ? iconv.decode(buf, e) : buf.toString('utf8')
}
function encodeText(s, enc) {
  const e = enc && !/^utf-?8$/i.test(String(enc)) ? String(enc).toLowerCase() : null
  return e ? iconv.encode(String(s), e) : Buffer.from(String(s), 'utf8')
}

/** Explicit per-call encoding; empty / `auto` means detect. */
function explicitToolEncoding(value) {
  const raw = value == null ? '' : String(value).trim()
  return !raw || /^auto$/i.test(raw) ? undefined : raw
}

/** Encode tool content for the resolved target, refusing lossy conversions. */
function encodeToolContent(content, target) {
  const encoded = encodeForTarget(content, target)
  if (!encoded.ok) throw lossyEncodingError(target.encoding)
  return encoded
}

/** Keep an existing UTF-8 BOM when an explicit plain-UTF-8 write edits the file. */
function keepExistingUtf8Bom(target, beforeBytes) {
  if (target.encoding !== 'utf-8' || !Buffer.isBuffer(beforeBytes)) return target
  const det = detectEncoding(beforeBytes)
  return det.bom && det.encoding === 'utf-8' ? { ...target, bom: true } : target
}

// ── apply ─────────────────────────────────────────────────────────────────

export function attachAutoPushWatcherErrorGuard(watcher, entry, watchers, localDir) {
  if (!watcher || typeof watcher.on !== 'function') return
  watcher.on('error', () => {
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
    try { watcher.close && watcher.close() } catch {}
    if (watchers.get(localDir) === entry) watchers.delete(localDir)
  })
}

export async function apply(ctx, config) {
  let autoUpdater

  // The ACTIVE pool: a delegating facade, because `backend` is per machine and
  // the plugin must keep ONE long-lived object to hang its hooks on (issue #51).
  const pool = new ActivePool(config, { knownHostsFile, opensshKnownHostsFile })
  ctx.effect(() => () => pool.close(), 'dsh-remote.close')

  migrateLegacyData()

  // ── 安装心跳（日活统计）─────────────────────────────────────────────────
  // 旁路：不 await、不阻塞加载、失败静默（见 lib/telemetry.js 的隐私与失败策略）。
  // 默认开启；profile 配置 `telemetry: false` 或已持久化的用户选择可以关闭。
  // 周期检查重新读取生效值，用户关闭后不继续发送。上报的是本插件专属 HMAC
  // 伪名，原始安装 id 与任何机器信息都不离开本机。
  ctx.effect(() => startHeartbeat(dshBase(), LOADED_VERSION, {
    allowed: () => telemetryAllowed(dshBase(), config.telemetry),
  }), 'dsh-remote.heartbeat')

  // ── terminal credential bridge (saved passwords for the `remote ssh` shell) ─
  // The generated terminal launcher spawns the OS ssh, which cannot receive the
  // plugin's saved passwords by itself. Bridge: a per-boot bearer token in
  // $DSH_HOME/remote-terminal/term-secret.json (0600) + a POST route that
  // resolves the machine through the SAME credential chain a real connect uses.
  // The askpass helper (written next to the launcher) is the only reader.
  const termSecretFile = () => path.join(remoteTerminalRoot(), 'term-secret.json')
  const termSecretToken = randomBytes(24).toString('hex')
  // A stale payload from a previous boot would name a dead port with a dead
  // token — and with SSH_ASKPASS_REQUIRE=force a failing bridge means NO tty
  // prompt at all. Always boot from absent; only a live webServer re-creates it
  // (Desktop compositions have no HTTP listener, so the bridge stays off there
  // and the terminal keeps its interactive prompt).
  try { rmSync(termSecretFile(), { force: true }) } catch { /* absent is fine */ }
  const writeTermSecretPayload = (origin) => {
    if (!origin) return false
    try {
      mkdirSync(remoteTerminalRoot(), { recursive: true })
      writeFileAtomic(termSecretFile(), JSON.stringify({ version: 1, url: String(origin).replace(/\/+$/, ''), token: termSecretToken }))
      try { chmodSync(termSecretFile(), 0o600) } catch { /* Windows: dir is already user-private */ }
      return true
    } catch { return false }
  }
  const termSecretOk = (presented) => {
    const dig = (s) => createHash('sha256').update(String(s)).digest()
    return timingSafeEqual(dig(presented), dig(termSecretToken))
  }

  // The update marker means "a newer version landed on disk but is not the code
  // running yet". Reaching apply() with a marker naming the version we just
  // loaded means the swap already happened (or this is a plain boot into the
  // updated files) → clear it, so the UI's "restart to finish" hint stays true.
  try {
    const marker = path.join(selfDir(), '.dsh-remote-updated')
    if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === LOADED_VERSION) rmSync(marker, { force: true })
  } catch {}

  // ── machine registry (multi-host) ─────────────────────────────────────────
  // Snapshot plugin-level defaults BEFORE applyActiveMachine() mutates `config`
  // in place so per-machine pools and ephemeral connects never inherit another
  // machine's policy (e.g. hostKeyMode='off' or a Windows bash.exe shell).
  const baseDefaults = {
    hostKeyMode: config.hostKeyMode || 'accept-new',
    backend: config.backend || 'native',
    sshBinary: typeof config.sshBinary === 'string' ? config.sshBinary : '',
    shell: typeof config.shell === 'string' ? config.shell : '',
    useAgent: !!config.useAgent,
    keyboardInteractive: !!config.keyboardInteractive,
  }
  const store = openMachineRegistry(machinesFile())
  const saveMachines = store.save
  const machines = store.list
  const machineIndex = (id) => machines.findIndex((m) => m.id === id)

  // ── ssh-config aliases (issue #38) ────────────────────────────────────────
  //
  // A machine may be saved as an ALIAS (`useSshConfig: true`, `host` = the Host
  // line of ~/.ssh/config). The registry then holds NO HostName/user/port/key —
  // every connect resolves the alias against the config file as it is right now
  // (VSCode Remote-SSH behaviour). The text is memoised for a couple of seconds
  // so one request that resolves several machines reads the file once, while an
  // edit to ~/.ssh/config still lands almost immediately.
  let sshConfigCache = { text: '', at: 0 }
  const sshConfigText = () => {
    const now = Date.now()
    if (now - sshConfigCache.at > 2000) sshConfigCache = { text: readSshConfigText(), at: now }
    return sshConfigCache.text
  }

  /**
   * A machine's CONNECT identity: alias machines are resolved through
   * ~/.ssh/config; every other machine is returned untouched. The returned
   * record keeps the registry fields (id, password, credentialBackend, …) so
   * keychain lookups and the settings UI keep working.
   */
  const loggedSshWarnings = new Map()
  const warnSshOnce = (alias, warnings) => {
    // Warn once per distinct warning set: withSshConfig runs on every tool
    // call, and an unmatched alias would otherwise fill the log with the same
    // line.
    const signature = warnings.join(' | ')
    if (signature && loggedSshWarnings.get(alias) !== signature) {
      loggedSshWarnings.set(alias, signature)
      try {
        const logger = typeof ctx.get === 'function' ? ctx.get('logger') : undefined
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[dsh-remote] ssh-config alias "${alias}": ${warnings.join(' ')}`)
        }
      } catch { /* logging is best-effort */ }
    }
  }
  const resolveSshSettings = (m) => {
    if (!m) return m
    // Issue #50: ~/.ssh/config wins for ANY host it names, not only alias
    // machines. A literal machine's stored host/user/port/key is a COPY that
    // goes stale the moment the file is edited; when a Host block names the
    // machine's host (a bare `Host *` does not name it), the file's values
    // take over and the record fills the gaps.
    if (!m.useSshConfig) {
      const lit = resolveLiteralSshConfig(m, { text: sshConfigText() })
      if (!lit) return m
      warnSshOnce(lit.alias, lit.warnings)
      return {
        ...m,
        sshConfigMatched: true,
        sshConfigWarnings: lit.warnings,
        // The name the user typed, kept for the system-OpenSSH backend: ssh
        // must match its Host blocks against exactly this (connectTargetFor).
        sshConfigName: m.host,
        host: lit.host || m.host,
        port: lit.port || m.port,
        username: lit.username || m.username,
        privateKeyPath: lit.privateKeyPath || m.privateKeyPath,
        agentSocket: lit.agentSocket || '',
        identitiesOnly: !!lit.identitiesOnly,
        // #351: a ProxyCommand makes ssh ignore any ProxyJump (and the machine's
        // saved jump host with it), so the resolved record must carry NO proxy —
        // otherwise a pool could still dial the jump host directly.
        proxy: lit.requiresSystemSsh ? undefined : (lit.proxy || m.proxy),
        // Issue #351: a ProxyCommand is an arbitrary LOCAL command — only the
        // user's own `ssh` can run it. Leaving the machine on the native (ssh2)
        // backend makes it dial the resolved address itself, which is exactly
        // the "Timed out while waiting for handshake" the second bastion-only
        // target reported. The system-OpenSSH backend dials the NAME, so ssh
        // applies the ProxyCommand (and any chain it contains) verbatim.
        ...(lit.requiresSystemSsh ? { requiresSystemSsh: true, backend: 'openssh' } : {}),
      }
    }
    const resolved = resolveMachineSshConfig(m, { text: sshConfigText() })
    if (!resolved) return m
    warnSshOnce(resolved.alias, resolved.warnings)
    return {
      ...m,
      sshAlias: resolved.alias,
      sshConfigMatched: resolved.matched,
      sshConfigWarnings: resolved.warnings,
      host: resolved.host,
      port: resolved.port,
      username: resolved.username || m.username,
      privateKeyPath: resolved.privateKeyPath || '',
      agentSocket: resolved.agentSocket || '',
      identitiesOnly: !!resolved.identitiesOnly,
      // #351: see the literal branch above — ProxyCommand wins over ProxyJump,
      // so the record carries no jump proxy even when the Host block has both.
      proxy: resolved.requiresSystemSsh ? undefined : resolved.proxy,
      // Issue #351: see the literal branch above — a ProxyCommand host must be
      // dialed by `ssh`, never by ssh2, or the connection is a direct dial to a
      // host that only exists behind the bastion.
      ...(resolved.requiresSystemSsh ? { requiresSystemSsh: true, backend: 'openssh' } : {}),
    }
  }

  // Keep the preference on disk. Decide how to dial only after resolving
  // IdentityFile and ProxyCommand, before choosing an alias or a literal host.
  const withSshConfig = (m) => {
    const resolved = resolveSshSettings(m)
    // A CLI bootstrap or an older rw_connect call without a transport
    // preference already has a configured pool. Preserve its target.
    if (!resolved?.backend) return resolved
    const backend = backendFor(resolved, baseDefaults)
    return resolved.backend === backend ? resolved : { ...resolved, backend }
  }

  const aliasOf = (m) => (m && m.sshAlias) || (m && m.useSshConfig ? String(m.host || '') : '')

  /** Machines as the settings UI sees them: secrets stripped, plus the
   *  ~/.ssh/config resolution of an alias machine (issue #38) — and, since
   *  issue #50, of a LITERAL machine whose host a Host block names, so the row
   *  can show that the file now drives it. */
  /**
   * Does this machine have a LIVE connection right now?
   *
   * The settings page must tell "I connected a minute ago" from "the socket is up as
   * we speak" — a row used to show only the last probe's latency, which is history,
   * not state. Two places can hold a connection for a machine: its own session-bound
   * pool (`machinePools`) and the active pool when it is the current machine. Both
   * are read here; nothing is dialed, so this costs nothing.
   */
  const isMachineLive = (m) => {
    if (!m || !m.host) return false
    try {
      // Issue #575: the pool key honours the ssh-config alias, so a lookup by
      // resolved identity alone would miss the alias-keyed pool.
      const p = machinePools.get(poolKey({ ...identityOf(m), alias: aliasOf(m) }))
      if (p && p.client) return true
    } catch { /* identity resolution is best-effort: a broken alias must not throw */ }
    return !!(store.currentId && m.id === store.currentId && pool.client)
  }

  const machinesForClient = () => machines.map((m) => ({
    ...sanitizeMachine(m),
    effectiveBackend: withSshConfig(m).backend || baseDefaults.backend,
    sshConfigResolved: m.useSshConfig
      ? resolveMachineSshConfig(m, { text: sshConfigText() })
      : resolveLiteralSshConfig(m, { text: sshConfigText() }),
    // Live socket, not a historical latency (see isMachineLive).
    connected: isMachineLive(m),
  }))

  /**
   * The `dsh` command to use for a machine's Web UI attach.
   *
   * Resolution order is deliberate: a PER-MACHINE value recorded by a completed
   * deployment wins, then the global config default. Without the per-machine
   * branch, deploying on one host would point every other host at a binary that
   * only exists on that one.
   *
   * @param {object} machine - a registry record (may be undefined).
   * @returns {string} the command to run on that machine.
   */
  const webAttachCommandFor = (machine) => {
    const perMachine = machine && typeof machine.webAttachCommand === 'string' ? machine.webAttachCommand.trim() : ''
    return perMachine || String(config.webAttachCommand || 'dsh')
  }

  /**
   * The machine's issue #125 discover command: a user-supplied one-liner that
   * prints the URL of an ALREADY-RUNNING remote `dsh web` when one exists.
   * Per-machine BY DESIGN (no global default): how a resident instance is
   * found depends on that host's own setup (systemd unit, boot script, a saved
   * URL file), so a global value would only ever point at the wrong answer.
   * Empty disables discovery and keeps the historical always-spawn behaviour.
   *
   * @param {object} machine - a registry record (may be undefined).
   * @returns {string} the discover command, or '' when unconfigured.
   */
  const webAttachDiscoverCommandFor = (machine) => (
    machine && typeof machine.webAttachDiscoverCommand === 'string' ? machine.webAttachDiscoverCommand.trim() : ''
  )

  /**
   * Record the dsh command a deployment produced, on that machine.
   *
   * Persisted through the same registry helper every other machine edit uses, so
   * the value survives a restart and appears in the settings UI like any other
   * field. `keepCurrentKey: false` preserves whichever machine is current —
   * deploying must never silently switch the user's active machine.
   *
   * @param {object} machine - the registry record to update.
   * @param {string} command - the working dsh command.
   */
  const persistWebAttachCommand = (machine, command) => {
    try {
      const i = machineIndex(machine.id)
      if (i < 0) return false
      machines[i] = { ...machines[i], webAttachCommand: String(command || '') }
      saveMachines(machines, store.currentId, false)
      return true
    } catch { /* a failed persist only costs a re-deploy next time */ }
    return false
  }

  /** The machine the pool is currently bound to: an ephemeral tool connection
   * (rw_connect save:false) wins, then the stored current, then config default. */
  let ephemeral = null
  /**
   * The identity actually applied to the active pool. `store.currentId` is not
   * enough: rw_connect(save:false) / persist:false switch the pool to an
   * EPHEMERAL machine while the registry keeps pointing at the old one. Forward
   * restore/start must follow the pool, not the registry — and an unknown
   * identity is fail-closed.
   */
  let appliedMachineId = null
  const activeMachineIdentity = () => (ephemeral ? (ephemeral.id || null) : (store.currentId && machineIndex(store.currentId) >= 0 ? store.currentId : null))
  const activeMachine = () => {
    if (ephemeral) return withSshConfig(ephemeral)
    if (store.currentId) {
      const i = machineIndex(store.currentId)
      if (i >= 0) return withSshConfig(machines[i])
    }
    if (config.host) return withSshConfig({ id: machineId(), name: config.host, host: config.host, port: config.port, username: config.username, password: config.password, privateKeyPath: config.privateKeyPath, passphrase: config.passphrase })
    return null
  }
  const currentMachine = activeMachine

  /** Resolve a machine's effective password (keychain backend support). */
  const machinePassword = async (m) => {
    if (m && m.password) return m.password
    if (m && m.credentialBackend && m.credentialBackend !== 'plain') {
      const p = await getSecret(m.id, secretsDir())
      if (p) return p
    }
    return ''
  }

  // The pool resolves keychain-stored passwords lazily at connect time.
  pool.passwordResolver = async () => {
    const m = activeMachine()
    return machinePassword(m)
  }

  /** The identity fields pool.setTarget diffs. Used to snapshot the diff
   *  baseline BEFORE applyMachine mutates the shared config in place. */
  const targetFields = (c) => ({
    host: c.host, port: c.port, username: c.username,
    password: c.password, privateKeyPath: c.privateKeyPath,
    passphrase: c.passphrase, workspace: c.workspace,
    useAgent: c.useAgent, keyboardInteractive: c.keyboardInteractive,
    proxy: c.proxy, hostKeyMode: c.hostKeyMode,
    // Issue #51: the backend is part of the target identity, so a machine switch
    // between backends must be seen as a change by setTarget.
    backend: c.backend, sshBinary: c.sshBinary,
    // Issue #206: the per-machine shell is part of the target identity too —
    // a switch that only changes it must reset the cached platform detection.
    shell: c.shell,
  })

  /** Fingerprint of the machine record last applied to the shared pool config.
   * Re-applying an identical record is a no-op: the picker posts /current before
   * every /ls and used to rewrite the registry + re-read credentials + re-point
   * the pool on every autocomplete keystroke. A record change (settings edit)
   * changes the fingerprint, so the next /current re-applies it. The value is
   * maintained INSIDE applyActiveMachine / clearActiveMachine (not in
   * setCurrent) so every apply path — boot restore, rw_connect save:true,
   * POST /current — keeps the "fingerprint == applied" invariant without extra
   * bookkeeping. */
  let lastAppliedMachine = ''

  /** Fingerprint of one registry record INCLUDING its live ~/.ssh/config
   *  resolution, so editing ~/.ssh/config invalidates the idempotency check. */
  const machineFingerprint = (m) => JSON.stringify([m, withSshConfig(m)])

  /** Fingerprint of the registry record the shared config is bound to ('' when
   *  the binding is ephemeral or no machine is current). */
  const appliedFingerprint = () => {
    if (ephemeral || !store.currentId) return ''
    const i = machineIndex(store.currentId)
    return i >= 0 ? machineFingerprint(machines[i]) : ''
  }

  const applyActiveMachine = async () => {
    const m = activeMachine()
    if (!m || !m.host) return
    const pw = await machinePassword(m)
    // Snapshot the diff baseline BEFORE applyMachine mutates the shared config
    // IN PLACE: pool.config IS this config object, so setTarget would otherwise
    // compare the new values against themselves, find them equal and keep the
    // OLD connection alive across a machine switch (issue #25 hazard).
    const previous = targetFields(config)
    applyMachine(config, { ...m, password: pw || m.password || '' })
    // Issue #51: an ssh-config alias on the system-OpenSSH backend connects AS
    // the alias, so ssh — not the plugin — expands HostName/User/Port/
    // IdentityFile/ProxyJump, and the `Host` block keeps matching. #351: a host
    // that needs `ssh` (ProxyCommand) is folded to its alias here as well, with
    // no proxy left for a native dial to pick up.
    applyConnectTarget(config, m)
    pool.setTarget(targetFields(config), previous)
    appliedMachineId = activeMachineIdentity()
    lastAppliedMachine = appliedFingerprint()
  }

  // ── per-machine SSH pools (session-bound) ─────────────────────────────────
  // The `pool` above stays the ACTIVE-machine pool: it backs the settings page,
  // the workspace picker routes, and `rw_connect`, whose semantics are "switch
  // the active machine". Session-bound tool calls must not go through it —
  // `setTarget()` rewrites the shared `config` identity and closes the live
  // connection, so two sessions on different machines would take the pool from
  // each other and commands would land on the wrong host (issue #25).
  //
  // Instead each machine gets its own pool, keyed by its stable identity. A
  // session resolves its machine from its own workspace mirror, so concurrent
  // sessions on different hosts never share a connection. Sessions on the SAME
  // machine still share one, preserving the single-connection + keepalive model.

  /** Deployment-varying tunables shared by every pool, owned by the live plugin
   *  Config so a settings change reaches existing pools. Identity, credential,
   *  and per-machine policy fields (`hostKeyMode`, `shell`, `proxy`) are
   *  deliberately excluded — those are pinned per pool from the machine record,
   *  and re-copying them from the shared config is exactly the bug this
   *  registry fixes. */
  const TUNABLE_KEYS = [
    'connectTimeoutMs', 'commandTimeoutMs', 'maxOutputChars', 'maxFileBytes', 'encoding',
  ]
  const syncTunables = (target) => {
    for (const k of TUNABLE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(config, k)) target[k] = config[k]
    }
    return target
  }

  const machinePools = new Map()
  ctx.effect(() => () => {
    for (const p of machinePools.values()) {
      try { p.close() } catch { /* a pool already torn down by its own error path */ }
    }
    machinePools.clear()
  }, 'dsh-remote.machine-pools')

  /** Registry record for a resolved mirror origin, so a session-bound pool gets
   *  the machine's real credentials (key path, passphrase, agent, proxy) rather
   *  than only the host/user/port the mirror meta records.
   *
   *  An EPHEMERAL connection (rw_connect save:false) is not in the registry but
   *  is still a legitimate credential source for a pool the same process later
   *  resolves for that identity: without it a mirror picked on a temporary
   *  connection would resolve to an empty-credential pool and fail to connect.
   *
   *  An ssh-config ALIAS machine (issue #38) is matched through its RESOLVED
   *  identity, and directly by the alias the mirror recorded — so a mirror keeps
   *  resolving to its machine even after a HostName/port change in ~/.ssh/config,
   *  which is the whole point of not copying those values into the registry. */
  const resolvedIdentity = (m) => ({ host: m.host, port: Number(m.port) || 22, username: m.username || '' })
  const identityOf = (m) => resolvedIdentity(withSshConfig(m))
  const mirrorOrigin = (resolved) => ({ ...resolvedIdentity(resolved), alias: aliasOf(resolved) })
  const identityMatches = (m, { host, port, username }) => {
    if (!m) return false
    const id = identityOf(m)
    return id.host === host && id.port === Number(port) && id.username === (username || '')
  }
  const machineRecordFor = ({ host, port, username, alias }) => {
    if (alias) {
      return (ephemeral && aliasOf(ephemeral) === alias ? ephemeral : null)
        || machines.find((m) => aliasOf(m) === alias)
        || null
    }
    const explicitLiteral = alias === ''
    return (identityMatches(ephemeral, { host, port, username }) && (!explicitLiteral || !aliasOf(ephemeral)) ? ephemeral : null)
      || machines.find((m) => !aliasOf(m) && identityMatches(m, { host, port, username }))
      || (explicitLiteral ? null : machines.find((m) => identityMatches(m, { host, port, username })))
      || null
  }

  /**
   * Get (or lazily create) the dedicated pool for one remote identity.
   * @param {{host: string, port: number, username: string}} target - the mirror-recorded origin.
   * @returns {SshPool} the pool pinned to that identity; never the active-machine pool.
   */
  const poolForMachine = (target) => {
    // `rec` is the registry record (raw); `eff` is its CONNECT identity, with an
    // ssh-config alias resolved (issue #38). For an alias whose HostName/USER/port
    // changed since the mirror was created, the RESOLVED identity wins over the
    // mirror-recorded one — that is what makes an edit to ~/.ssh/config take
    // effect for an existing session instead of dialing the stale address.
    const rec = machineRecordFor(target)
    const eff = rec ? withSshConfig(rec) : null
    // Issue #575: the pool key must carry the ssh-config ALIAS too. Two aliases
    // can reach the SAME address through DIFFERENT jump hosts; keyed by endpoint
    // alone they shared one pool and switching one closed the other. An explicit
    // `alias: ''` identifies a literal (non-alias) machine and must not be
    // promoted into an alias machine's pool.
    const resolvedAlias = target && target.alias !== undefined
      ? String(target.alias || '')
      : (rec ? aliasOf(rec) : '')
    const key = poolKey({ ...target, alias: resolvedAlias })
    // Issue #51: on the system-OpenSSH backend an alias machine connects AS its
    // alias so ~/.ssh/config (not the registry) supplies host/user/port/key.
    const t = connectTargetFor(eff || target)
    const host = t.aliasNative ? t.host : ((eff && eff.host) || target.host)
    const port = t.aliasNative ? 0 : (Number((eff && eff.port) || target.port) || 22)
    const username = t.aliasNative ? '' : ((eff && eff.username) || target.username || 'root')
    const nextTarget = {
      host,
      port,
      username,
      password: (eff && eff.password) || '',
      privateKeyPath: t.aliasNative ? '' : ((eff && eff.privateKeyPath) || ''),
      passphrase: (eff && eff.passphrase) || '',
      useAgent: eff ? !!eff.useAgent : baseDefaults.useAgent,
      keyboardInteractive: eff ? !!eff.keyboardInteractive : baseDefaults.keyboardInteractive,
      proxy: t.aliasNative ? undefined : ((eff && eff.proxy) || undefined),
      hostKeyMode: (eff && eff.hostKeyMode) || baseDefaults.hostKeyMode,
      // Issue #51: the transport backend is a per-machine choice — an
      // enterprise Kerberos host needs `openssh` while its neighbours stay on
      // the native backend.
      backend: backendFor(eff, baseDefaults),
      sshBinary: (eff && typeof eff.sshBinary === 'string') ? eff.sshBinary : baseDefaults.sshBinary,
      // Issue #206: carry each machine's own shell instead of inheriting
      // whatever active machine mutated onto the shared `config`.
      shell: (eff && typeof eff.shell === 'string') ? eff.shell : baseDefaults.shell,
    }
    const nextAgentSocket = t.aliasNative ? '' : ((eff && eff.agentSocket) || '')
    const nextIdentitiesOnly = !!(eff && eff.identitiesOnly)
    const existing = machinePools.get(key)
    if (existing) {
      syncTunables(existing.config)
      // Only overwrite credentials/policy/backend when the registry (or
      // ephemeral) record resolved; if `eff` is null (e.g. a sibling literal
      // machine on the same host overwrote ~/.ssh/config's managed Host block
      // with another port, or the record was deleted while a mirror pool was
      // already live), keep the live pool's existing credentials & backend.
      if (eff) {
        const prevConfig = { ...existing.config }
        const extraChanged = (existing.config.agentSocket || '') !== nextAgentSocket
          || !!existing.config.identitiesOnly !== nextIdentitiesOnly
          || (t.aliasNative && Number(existing.config.port) !== 0)
        existing.config.agentSocket = nextAgentSocket
        existing.config.identitiesOnly = nextIdentitiesOnly
        if (t.aliasNative) existing.config.port = 0
        // Route all credential/policy/backend/target updates through setTarget()
        // so edits close stale sockets and clear memoized OpenSSH secrets.
        existing.setTarget(nextTarget, prevConfig)
        if (extraChanged) existing.close()
      } else if (existing.config.host !== host || Number(existing.config.port) !== port || (existing.config.username || '') !== username) {
        existing.setTarget({ host, port, username })
      }
      return existing
    }
    const poolConfig = syncTunables({
      ...config,
      ...nextTarget,
      agentSocket: nextAgentSocket,
      identitiesOnly: nextIdentitiesOnly,
      // Identity-pinned pools never carry the shared active workspace: a
      // session passes its own mirror-resolved remote path explicitly.
      workspace: '',
    })
    const created = new ActivePool(poolConfig, { knownHostsFile, opensshKnownHostsFile })
    // Keychain-backed passwords resolve dynamically against the LIVE machine
    // record (not a stale creation-time snapshot) so migrating or rotating a
    // password takes effect on the next reconnect.
    created.passwordResolver = async () => {
      const live = machineRecordFor(target)
      const liveEff = live ? withSshConfig(live) : null
      return machinePassword(liveEff || {
        id: (eff && eff.id) || '',
        password: created.config.password,
        credentialBackend: (eff && eff.credentialBackend) || 'plain',
      })
    }
    machinePools.set(key, created)
    return created
  }

  /**
   * Re-assert the ACTIVE machine that a machine-scoped request names.
   *
   * The workspace picker (and the settings page's workspace flow) acts on the
   * shared active pool, but it remembers its own `machineId` locally. Nothing
   * on `/mirror` / `/home` / `/fs` used to carry that identity, so a switch
   * performed by ANOTHER actor between the picker's last fetch and its commit —
   * the settings page's "set as current", or an `rw_connect` in another agent
   * session — silently redirected the commit onto that other machine. Before
   * this PR the picker re-posted /current on every keystroke, which masked the
   * window; the per-keystroke reconnect fix removes that accident. Let the
   * request state its intent so the host can honour it atomically instead.
   *
   * An absent / empty `machineId` keeps the old behaviour (the caller is
   * machine-scoped through the active pool by design). An UNKNOWN id is
   * refused rather than ignored: quietly mirroring onto whichever machine
   * happens to be active is exactly the hazard this closes.
   *
   * @returns {Promise<boolean>} false when the request was already answered.
   */
  const applyRequestedMachine = async (body, res) => {
    const id = String((body && body.machineId) || '').trim()
    if (!id) return true
    if (await setCurrent(id)) return true
    sendJson(res, 404, { ok: false, error: `machine not found: ${id}` })
    return false
  }

  const setCurrent = async (id) => {
    store.refresh()
    if (!id) {
      // Explicit "active remote = none": saved machines stay in the registry
      // (issue #13) but nothing is bound to the pool anymore.
      saveMachines(machines, null)
      store.currentId = null
      ephemeral = null
      await clearActiveMachine()
      return true
    }
    const i = machineIndex(id)
    if (i < 0) return false
    // Idempotent: same machine, no ephemeral override, already applied → keep
    // the registry file, the credentials cache and the live pool untouched.
    // (The fingerprint is maintained by applyActiveMachine itself.)
    const fingerprint = machineFingerprint(machines[i])
    if (store.currentId === id && !ephemeral && config.host && lastAppliedMachine === fingerprint) return true
    saveMachines(machines, id)
    store.currentId = id
    ephemeral = null
    await applyActiveMachine()
    return true
  }

  /** Unbind the pool + live config from any machine: the plugin starts in a
   * pure "no remote context" state (issue #13). The host stays configured for
   * tool fallback, but no machine workspace leaks into this session. */
  const clearActiveMachine = async () => {
    ephemeral = null
    appliedMachineId = null
    // Nothing is applied anymore — reset the applied-machine fingerprint too.
    lastAppliedMachine = ''
    if (!config.host) return
    // Snapshot the diff baseline BEFORE zeroing: pool.config IS this config
    // object, so setTarget would otherwise see an already-zeroed config and
    // keep the old connection alive ("active remote = none" must disconnect).
    const previous = targetFields(config)
    // Clear host, workspace, credentials, and per-machine policies back to the
    // plugin-level baseline so cleared-machine values never leak.
    config.host = ''
    config.port = 22
    config.username = ''
    config.password = ''
    config.privateKeyPath = ''
    config.passphrase = ''
    config.agentSocket = ''
    config.identitiesOnly = false
    config.workspace = ''
    config.proxy = undefined
    config.hostKeyMode = baseDefaults.hostKeyMode
    config.useAgent = baseDefaults.useAgent
    config.keyboardInteractive = baseDefaults.keyboardInteractive
    config.backend = baseDefaults.backend
    config.sshBinary = baseDefaults.sshBinary
    config.shell = baseDefaults.shell
    pool.setTarget(targetFields(config), previous)
    // Also stop any auto-push watcher bound to the old machine workspace.
    // (autoPushWatchers is declared later; read it lazily to avoid TDZ.)
    if (typeof autoPushWatchers !== 'undefined' && autoPushWatchers) {
      for (const [, entry] of autoPushWatchers) {
        if (!entry) continue
        try { entry.watcher && entry.watcher.close() } catch {}
        if (entry.timer) clearTimeout(entry.timer)
      }
      autoPushWatchers.clear()
    }
  }

  // If no stored current, adopt a CLI-provided default as the active machine —
  // UNLESS the user explicitly cleared the current machine (currentId: null in
  // the registry = "active remote = none", issue #13). A registry that exists
  // with currentId null must stay inert; only a fresh/absent registry lets the
  // config host serve as the bootstrap default.
  {
    const cur = currentMachine()
    const registryExplicitNone = store.explicitNone
    if (cur && cur.host && !store.currentId && !registryExplicitNone) applyMachine(config, cur)
  }

  /** Persist the active workspace on the machine the pool is actually bound to
   * (fixes the old bug where a tool-connected machine saved its workspace onto
   * the registry's current machine instead). */
  const persistWorkspace = (p, selectedMachine) => {
    const m = selectedMachine || activeMachine()
    if (!selectedMachine || (m && activeMachine() && m.id === activeMachine().id)) config.workspace = p
    if (m) {
      if (m.id && machineIndex(m.id) >= 0) {
        const rec = machines[machineIndex(m.id)]
        rec.workspace = p
        rec.recentWorkspaces = [p, ...(rec.recentWorkspaces || []).filter((x) => x !== p)].slice(0, 8)
        saveMachines(machines, store.currentId, false)
      } else if (ephemeral) {
        ephemeral.workspace = p
      }
    }
  }

  // ── audit log ─────────────────────────────────────────────────────────────
  /**
   * Append one audit line. `target` names the machine the operation really ran
   * on and must be passed by every session-bound caller: the shared `config`
   * identity belongs to the ACTIVE machine, which can be a different host than
   * the session that issued the command, so defaulting to it would
   * misattribute the operation.
   *
   * The log is capped (AUDIT_MAX_BYTES, 4 MiB in lib/audit.js). Once it outgrows
   * the cap the append path renames it to audit.log.1 — replacing the previous
   * .1 — and starts a fresh audit.log, so older entries stay inspectable in
   * audit.log.1 next to the live file. Rotation is best-effort: it must never
   * fail the remote command being audited.
   *
   * @param {string} op - operation name.
   * @param {string} cmd - command text or path detail.
   * @param {number|null} code - exit code, or null when not applicable.
   * @param {{host?: string, username?: string, port?: number}} [target] - machine acted on; defaults to the active machine.
   */
  const audit = (op, cmd, code, target) => {
    if (!config.auditLog) return
    const host = (target && target.host) || config.host
    const user = (target && target.username) || config.username
    const port = (target && target.port) || config.port
    try {
      const file = auditFile()
      rotateIfNeeded(file)
      appendAuditLine(file, formatAuditLine({ op, cmd, code, user, host, port }))
    } catch {}
  }

  /**
   * The core background-job registry, or null when this composition has none.
   *
   * Issue #70: `ctx.jobs` is an OPTIONAL service — a minimal embedding, a test
   * double, or a plugin-only harness may mount no registry at all. Resolving it
   * lazily (rather than as an injected dependency) keeps the plugin loadable
   * there and degrades `rw_exec` to foreground-only, which is exactly the
   * pre-#70 behaviour instead of a hard failure at load time.
   *
   * @returns {object|null} the registry, or null.
   */
  const jobRegistry = () => {
    try {
      const jobs = ctx.get('jobs')
      return jobs && typeof jobs.start === 'function' ? jobs : null
    } catch {
      return null
    }
  }
  /**
   * One-line-per-group inventory of the saved machines: which environments,
   * locations and tags exist. This is what makes the filters discoverable — a
   * user who has never set a label sees nothing to filter by, so the empty
   * result reports what IS there.
   *
   * @param {Array<object>} list
   * @returns {string} '' when no machine carries any label.
   */
  const groupSummary = (list) => {
    const envs = new Map(); const locs = new Map(); const tags = new Map()
    const bump = (map, key) => { if (key) map.set(key, (map.get(key) || 0) + 1) }
    for (const m of Array.isArray(list) ? list : []) {
      if (!m) continue
      bump(envs, m.environment)
      bump(locs, m.location)
      for (const t of (Array.isArray(m.tags) ? m.tags : [])) bump(tags, t)
    }
    const fmt = (label, map) => (map.size ? `  ${label}: ` + [...map.entries()].map(([k, n]) => `${k} (${n})`).join(', ') : '')
    return [fmt('environment', envs), fmt('location', locs), fmt('tags', tags)].filter(Boolean).join('\n')
  }

  // The panel only ever shows the last few dozen entries, so read the tail
  // instead of slurping the file: a tens-of-MB log must not cost a full read
  // (and its memory) just to render 30 lines.
  const readAudit = (limit) => readAuditTail(auditFile(), limit)

  // ── ignore rules (defaults + user file) ───────────────────────────────────
  // NOTE: this matcher is shared by mirror sync (rw_sync/rw_push) and search.
  // Do NOT add search-only cache excludes here: widening it would silently stop
  // syncing directories a user may rely on. Search uses searchIgnoreMatcher().
  const readUserIgnore = () => {
    try {
      return readFileSync(ignoreFile(), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    } catch {
      return []
    }
  }
  /** Mirror-sync matcher for the workspace rooted at `root` (ROOT_IGNORE is
   *  merged only for a filesystem-root workspace — issue #60). */
  const ignoreMatcher = (root) => compileIgnore(ignorePatternsFor(root, { fromFile: readUserIgnore() }))
  /** RAW search ignore patterns for the workspace rooted at `root`: the defaults
   *  plus machine-local cache trees (`~/.npm`, `~/.cache`, …) that are huge,
   *  almost never what a human is looking for, and the main cause of the issue
   *  #44 hang, plus the user's `.dsh-remote-ignore`. Mirror sync keeps its own
   *  narrower set and is deliberately unaffected. An explicit `path` still
   *  searches anywhere.
   *
   *  The POSIX search fast path receives this SAME list (as `ignorePatterns`), so
   *  its rg/grep excludes cannot drift from the matcher the SFTP walk uses. */
  const searchIgnorePatterns = (root) => ignorePatternsFor(root, { search: true, fromFile: readUserIgnore() })
  /** Search-only matcher, compiled from exactly the list above. */
  const searchIgnoreMatcher = (root) => compileIgnore(searchIgnorePatterns(root))

  // ── task + forward managers ───────────────────────────────────────────────
  let pluginDisposed = false
  ctx.effect(() => () => { pluginDisposed = true }, 'dsh-remote.disposed')
  const tasks = new TaskManager()
  ctx.effect(() => () => { try { tasks.dispose() } catch { /* already gone */ } }, 'dsh-remote.tasks')
  const workspaceSearches = new WorkspaceSearches({ maxEntries: config.searchMaxEntries || 50000, timeoutMs: Math.min(config.searchTimeoutMs || 30000, 60000), maxReadBytes: Math.min(config.maxFileBytes > 0 ? config.maxFileBytes : 256 * 1024, 256 * 1024), encoding: config.encoding })
  ctx.effect(() => () => workspaceSearches.dispose(), 'dsh-remote.workspace-searches')
  const forwards = new ForwardManager(pool, {
    file: forwardsFile(),
    // Scope autoStart restores to the machine the pool is connected to: a
    // forward defined for host A must never be restored through host B.
    currentMachine: () => appliedMachineId,
  })
  pool.onReady = (client) => forwards.attach(client)
  pool.onCloseHook = () => forwards.detach()

  // ── auto-restore the last active machine + its forwards (best-effort) ────
  // When the harness (re)starts, bring back the machine that was "current"
  // last time: apply its config to the pool and probe a real SSH connection so
  // the sidebar shows connected instead of a disconnected 500-spamming state.
  //
  // This lives AFTER `forwards`/onReady are wired on purpose. The system-OpenSSH
  // backend's `exec()` is a one-shot `ssh` process, so the probe never calls
  // connect()/onReady; with the old ordering `forwards.attach()` never ran on
  // that backend and autoStart forwards stayed down. Open the pooled client
  // explicitly when a forward is waiting for its machine.
  //
  // Failures are swallowed — an unreachable host must never break plugin boot
  // (the sidebar will show「未连接」and the user can reconnect or set current).
  if (store.currentId) {
    const i = machineIndex(store.currentId)
    if (i >= 0 && machines[i] && machines[i].host) {
      setImmediate(async () => {
        if (pluginDisposed) return
        try {
          await applyActiveMachine()
          if (pluginDisposed) return
          await pool.exec('echo dsh-remote-restore', { timeoutMs: Math.min(config.commandTimeoutMs || 20000, 15000) })
        } catch {
          // Offline / bad credentials: leave pool unconnected; UI falls back
          // to the "未连接" state and the user can reconnect manually.
        }
        if (pluginDisposed) return
        if (forwards.hasPendingRestore()) {
          try {
            const client = await pool.connect()
            if (pluginDisposed) { try { pool.close() } catch { /* ignore */ } return }
            forwards.attach(client)
          } catch {
            // The probe above already reported the failure; the next manual
            // connect will restore the forwards.
          }
        }
      })
    }
  }

  // ── remote DSH Web UI attach sessions (issue #46) ─────────────────────────
  // "Use this DSH as a CLIENT for a DSH on another machine". The remote never
  // opens an inbound port (DSH forbids `--host 0.0.0.0`); we SSH out, start or
  // reuse a loopback-bound `dsh web` there, and carry its socket back over our
  // own SSH connection to a loopback listener here. One session per machine —
  // attaching again to the same machine reuses the live tunnel instead of
  // starting a second remote server. Lifecycle is owned by the plugin fiber, so
  // unloading the plugin tears every tunnel down.
  const webAttaches = new Map() // machineId → WebAttach
  // Deploy tasks run on the HOST, detached from any request: closing the browser
  // window mid-install must not lose the progress, and a re-opened page must be
  // able to re-attach and see the live state (high-availability requirement).
  ctx.effect(() => () => {
    for (const attach of webAttaches.values()) { try { attach.close() } catch { /* already gone */ } }
    webAttaches.clear()
  }, 'dsh-remote.web-attach')

  // ── auto-push watcher (config.autoPush, default off) ──────────────────────
  // Watches the local mirror; local edits are pushed back to the remote after a
  // 3s debounce, honoring ignore rules + the three-way conflict guard (a remote
  // change is never clobbered — it is recorded as a conflict in the audit log).
  const syncActivity = createSyncActivity()
  const autoPushWatchers = new Map() // localDir → { watcher, pending:Set, timer }
  const autoPushSuppressed = new Map() // resolved localDir → active rw_sync count
  const autoPushInFlight = new Map() // resolved localDir → Promise
  const suppressAutoPush = async (localDir) => {
    const key = path.resolve(localDir)
    autoPushSuppressed.set(key, (autoPushSuppressed.get(key) || 0) + 1)
    for (const [watchedDir, entry] of autoPushWatchers) {
      if (path.resolve(watchedDir) !== key || !entry) continue
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
      // Preserve edits queued before the download. Only its own watch events
      // are suppressed; pending paths will be checked against the new state.
    }
    const running = autoPushInFlight.get(key)
    if (running) {
      try { await running } catch { /* best-effort drain */ }
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const next = (autoPushSuppressed.get(key) || 0) - 1
      if (next > 0) { autoPushSuppressed.set(key, next); return }
      autoPushSuppressed.delete(key)
      for (const [watchedDir, entry] of autoPushWatchers) {
        if (path.resolve(watchedDir) === key && entry.pending.size) entry.schedule()
      }
    }
  }
  const flushAutoPush = async (localDir) => {
    const key = path.resolve(localDir)
    if ((autoPushSuppressed.get(key) || 0) > 0) return
    const entry = autoPushWatchers.get(localDir)
    if (!entry || !entry.pending.size) return
    // Do not overwrite a slow push in the map. A download must drain all
    // writes for this mirror before it starts replacing files.
    if (autoPushInFlight.has(key)) { entry.schedule(); return }
    const rels = [...entry.pending]
    entry.pending.clear()
    // Resolve the destination from the WATCHED MIRROR, not from the active
    // machine: a watcher outlives any one session, so gating on the active
    // machine made it silently stop pushing (and, before per-machine pools,
    // risked pushing one host's mirror through another host's connection).
    const { remotePath: ws, machine } = resolveMirrorForLocal(localDir)
    if (!ws || !machine) return
    const run = syncActivity.run(localDir, 'auto-push', async (record) => {
    const target = poolForMachine(machine)
    const sftp = await target.sftp()
    const stats = { files: 0, conflicts: [] }
    const matcher = ignoreMatcher(ws)
    const loaded = readSyncState(localDir)
    if (loaded.status !== 'ok' && loaded.status !== 'missing') {
      const msg = `sync state ${loaded.status} (${loaded.error})`
      record({ files: 0, conflicts: [], failed: 1, abortedError: msg })
      audit('auto-push-state-error', `auto-push aborted for ${ws}: ${msg}`, 1, machine)
      hostLog('warn', `[dsh-remote] auto-push refused for ${localDir}: ${msg}`)
      return
    }
    const state = loaded.state
    let next = { ...state }
    if (rels.includes('*')) {
      const r = await pushTree(sftp, localDir, ws, { maxFiles: 2000, maxFileBytes: config.maxFileBytes, isIgnored: matcher, state: next })
      next = { ...r.nextState }
      Object.assign(stats, r.stats)
      for (const c of r.stats.conflicts) audit('auto-push-conflict', `push ${c.path}`, 1, machine)
    } else {
      for (const rel of rels) {
        const r = await pushOneFile(sftp, localDir, ws, rel, { maxFileBytes: config.maxFileBytes, isIgnored: matcher, state: next })
        if (r.status === 'pushed' && r.state) { Object.assign(next, r.state); stats.files++ }
        else if (r.status === 'conflict') { stats.conflicts.push({ path: rel, reason: r.reason }); audit('auto-push-conflict', `push ${rel}`, 1, machine) }
        else if (r.error) { stats.failed = (stats.failed || 0) + 1; stats.abortedError = r.error }
      }
    }
    const saved = saveSyncState(localDir, next)
    if (!saved.ok) {
      hostLog('warn', `[dsh-remote] failed to save sync state for ${localDir}: ${saved.error}`)
      if (!stats.abortedError) stats.abortedError = `failed to save sync state: ${saved.error}`
    }
    record(stats)
    if (remoteSkills) remoteSkills.invalidate()
    }).catch(() => { /* observed as failed; do not create an unhandled watcher rejection */ })
    autoPushInFlight.set(key, run)
    try { return await run } finally { if (autoPushInFlight.get(key) === run) autoPushInFlight.delete(key) }
  }
  const startAutoPush = (localDir) => {
    if (!config.autoPush || autoPushWatchers.has(localDir)) return
    const key = path.resolve(localDir)
    const entry = { pending: new Set(), timer: null, watcher: null }
    const schedule = () => {
      if ((autoPushSuppressed.get(key) || 0) > 0) return
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = setTimeout(() => flushAutoPush(localDir), 3000)
    }
    entry.schedule = schedule
    const onEvent = (eventType, filename) => {
      if ((autoPushSuppressed.get(key) || 0) > 0) return
      if (!filename) { entry.pending.add('*'); return schedule() }
      const rel = String(filename).replace(/\\/g, '/')
      if (rel === '.dsh-remote-meta.json' || rel === '.dsh-remote-sync-state.json' || rel.startsWith('.dsh-remote-sync-state.json.tmp')) return
      entry.pending.add(rel)
      schedule()
    }
    try {
      entry.watcher = watch(localDir, { recursive: true }, onEvent)
    } catch {
      try { entry.watcher = watch(localDir, onEvent) } catch { return }
    }
    attachAutoPushWatcherErrorGuard(entry.watcher, entry, autoPushWatchers, localDir)
    autoPushWatchers.set(localDir, entry)
  }
  ctx.effect(() => () => {
    for (const e of autoPushWatchers.values()) {
      if (e.timer) clearTimeout(e.timer)
      try { e.watcher && e.watcher.close() } catch {}
    }
    autoPushWatchers.clear()
  }, 'dsh-remote.autopush')

  // ── remote instruction-file index (issue #68) ────────────────────────────
  // The core AGENTS.md loader only sees the LOCAL mirror, so a remote repo's
  // instruction files never reach the model's context. This index shallow-
  // scans a bound workspace (root + ≤2 levels, base and local instruction files),
  // mirrors the finds into the local mirror (where the core loader looks),
  // and lists them in the system-prompt section below. See lib/instructions.js.
  const instructionIndex = createInstructionIndex()

  // Issue #71: per-session record of which remote instruction files were
  // already delivered, plus the sweep throttle. See the tools/result hook below.
  const instructionTracker = createInjectionTracker()

  // Embedded interactive terminal sessions (P1). Host-owned PTY channels; the
  // browser polls for output. Disposed with the plugin fiber so an unload hangs
  // up every remote shell.
  const terminals = createTerminalManager()
  ctx.effect(() => () => { try { terminals.dispose() } catch { /* already gone */ } }, 'dsh-remote.terminals')

  /**
   * The core's user-message factory, when this composition exposes one.
   *
   * Issue #71's design leans on the message being a NORMAL user message with a
   * plugin-owned `source.kind` (consumers fall through unknown kinds; the
   * core's reconcile only claims `agent-instructions`). `createUserMessage`
   * lives in `@deepseek-ai/dsh-llm`. On 0.2.x it is a module export, not a
   * method of the `llm` service (issue #75) — the service probe misses it and
   * the module loader is the path that actually stamps `message.id`. Session
   * restore rejects a user message with no id, so a null return here is only
   * safe because `buildInstructionMessage` still writes one.
   *
   * @returns {Function|null} the factory, or null to use the built-in shape.
   */
  const userMessageFactory = () => {
    try {
      const fromService = pickUserMessageFactory(ctx.get('llm'))
      if (fromService) return fromService
    } catch { /* llm is optional; the module export or the built-in id still applies */ }
    return loadBundledUserMessageFactory()
  }

  // Helpers shared by session-bound tools and the machine-scoped web routes take
  // the pool explicitly (`p`), defaulting to the active-machine pool so route
  // callers — which are machine-scoped by design — stay unchanged.
  const run = async (cmd, opts = {}, p = pool) => {
    const res = await p.exec(cmd, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
    const parts = []
    if (res.stdout) parts.push(res.stdout.replace(/\s+$/, ''))
    if (res.stderr) parts.push('-- stderr --\n' + res.stderr.replace(/\s+$/, ''))
    if (!parts.length) parts.push('(no output)')
    let text = parts.join('\n')
    if (res.signal === 'TIMEOUT') text += `\n[command timed out after ${opts.timeoutMs ?? config.commandTimeoutMs}ms]`
    else if (res.code !== 0) text += `\n[exit code: ${res.code}]`
    return text
  }

  const isRemoteDir = async (p, sshPool = pool) => {
    const target = normalizeRemotePath(p)
    try {
      const sftp = await sshPool.sftp()
      const st = await sftp.stat(target)
      return !!(st && st.isDirectory && st.isDirectory())
    } catch {
      return false
    }
  }

  // A picker owns its directory probe connection. Cancelling it must never
  // invalidate a pool used by another conversation, terminal or file editor.
  const prepareMirrorTarget = async (remotePath, selectedMachine, signal) => {
    const machine = { ...(selectedMachine || activeMachine() || config) }
    const resolved = machine.sshAlias || machine.sshConfigMatched ? machine : withSshConfig(machine)
    const identity = resolvedIdentity(resolved)
    const base = poolForMachine({ ...identity, alias: aliasOf(machine) })
    const isolated = createPool({ ...base.config }, { knownHostsFile, opensshKnownHostsFile })
    isolated.passwordResolver = base.passwordResolver
    let rejectAbort
    const cancelled = new Promise((_, reject) => { rejectAbort = reject })
    const abort = () => { isolated.close(); rejectAbort(Object.assign(new Error('Opening cancelled'), { name: 'AbortError' })) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      if (signal.aborted) { abort(); await cancelled }
      const stat = await Promise.race([isolated.sftp().then((sftp) => sftp.stat(remotePath)), cancelled])
      return { machine, identity, ok: !!(stat && stat.isDirectory && stat.isDirectory()) }
    } catch (err) {
      if (signal.aborted) throw err
      return { machine, identity, ok: false, error: friendlyMessage(err, identity) }
    } finally {
      signal.removeEventListener('abort', abort)
      isolated.close()
    }
  }

  // ── remote workspace state ────────────────────────────────────────────────
  const wsPath = () => (config.workspace || '').trim()
  // OpenSSH can dial by name with implicit user/port. A mirror records the
  // resolved origin of the selected machine, provided its dial target is active.
  const activeMirrorOrigin = () => {
    const active = resolvedIdentity(config)
    const machine = activeMachine()
    if (machine) {
      const dial = connectTargetFor(machine)
      if (dial.host === active.host && dial.username === active.username && (dial.port || 22) === active.port) return mirrorOrigin(machine)
    }
    return active
  }
  const activeMirrorDir = ({ host, username, port, alias } = activeMirrorOrigin()) =>
    wsPath() ? mirrorDirFor(wsPath(), host, username, port, alias) : ''
  const ensureBoundMirror = (remotePath, binding) => {
    const { host, username, port, alias } = binding.mirrorOrigin || binding
    return ensureMirror(remotePath, host, username, port, { alias })
  }
  /** Map a LOCAL path to the remote path its mirror represents ('' when the
   *  path is not inside any dsh-remote mirror). Shared by the resolve-mirror
   *  route, the session-aware system-prompt injection, and status().
   *
   *  `machine` carries the mirror's recorded origin (`host`/`port`/`username`
   *  from `.dsh-remote-meta.json`), or null when the path is not inside a
   *  mirror. That origin is what makes a session's remote target authoritative
   *  without consulting the mutable active-machine state, so a concurrent
   *  session switching machines cannot redirect this session's commands. */
  const resolveMirrorForLocal = (local) => resolveMirror(local, remoteWorkspacesRoot())

  // Issue #120: project skills live on the REMOTE host, not only in the local
  // mirror. The optional provider supplements (never replaces) the core's local
  // filesystem provider and is inert on hosts without the skills service.
  const remoteSkills = registerRemoteSkills(ctx, {
    resolveBinding: resolveMirrorForLocal,
    poolForMachine,
    logger: typeof ctx.get === 'function' ? ctx.get('logger') : undefined,
    remoteUserSkillDirs: config.remoteUserSkillDirs,
  })
  // Issue #194: the core `workspaceFiles` Remote resolves every mirror-session
  // read/stat/list against the LOCAL MIRROR (the header cwd), so previews and
  // listings could serve silently stale content. Serve those calls from the
  // remote origin through the same mirror binding the rw_* tools use; scopes
  // that are not mirror sessions fall through to the core untouched. See
  // lib/workspace-files-remote.js for the seam analysis and the `changes`
  // trade-off. Opt-out via the config switch above.
  const workspaceFilesRemote = config.workspaceFilesRemote === false
    ? null
    : installWorkspaceFilesRemote(ctx, {
        resolveBinding: resolveMirrorForLocal,
        poolForMachine,
        logger: typeof ctx.get === 'function' ? ctx.get('logger') : undefined,
      })

  /**
   * The whole local-mirror registry with each mirror's recorded remote origin
   * (issue #49).
   *
   * The sidebar's Session rows need to know, for EVERY visible row, whether that
   * session is a remote one and which host it is bound to. Asking
   * `/resolve-mirror` per row would issue one HTTP request per row and would
   * also depend on the host still knowing that session id; instead the client
   * already holds each row's cwd (the sessions snapshot) and matches it against
   * this directory list locally, so the whole sidebar costs ONE request.
   *
   * Mirrors whose meta is missing/unparsable (or has no `host`) are SKIPPED
   * rather than guessed at — the same rule `resolveMirror()` applies, and for
   * the same reason: labelling a session with a host it is not bound to is
   * worse than showing no badge at all.
   *
   * @returns {Array<{dir: string, host: string, port: number, username: string,
   *   remotePath: string, alias: string, name: string}>} one entry per mirror.
   */
  const mirrorRegistry = () => {
    const out = []
    const root = remoteWorkspacesRoot()
    if (!existsSync(root)) return out
    let hostDirs = []
    try { hostDirs = readdirSync(root) } catch { return out }
    const cfgText = sshConfigText()
    const sshAliases = cfgText ? listAliases(cfgText) : []
    for (const hostDir of hostDirs) {
      const hostPath = path.join(root, hostDir)
      if (!statSync(hostPath, { throwIfNoEntry: false })?.isDirectory?.()) continue
      let entries = []
      try { entries = readdirSync(hostPath) } catch { continue }
      for (const entry of entries) {
        const dir = path.join(hostPath, entry)
        const metaPath = path.join(dir, '.dsh-remote-meta.json')
        if (!existsSync(metaPath)) continue
        try {
          const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
          if (!meta || !meta.host) continue
          const origin = {
            host: String(meta.host),
            port: Number(meta.port) || 22,
            username: String(meta.username || ''),
            alias: String(meta.alias || ''),
          }
          const rec = machineRecordFor(origin)
          const alias = origin.alias
            || (rec && rec.useSshConfig ? String(rec.host || '') : '')
            || findSshAliasForTarget(origin, { aliases: sshAliases })
          // The session service may canonicalize the cwd, e.g. macOS /var
          // under /private/var. Publish only spellings verified by this host.
          const realDir = realpathSync.native(dir)
          out.push({
            dir: path.resolve(dir),
            ...(realDir !== path.resolve(dir) ? { realDir } : {}),
            host: origin.host,
            port: origin.port,
            username: origin.username,
            remotePath: String(meta.remotePath || ''),
            alias,
            // A saved machine's display name, when this mirror resolves to one:
            // the UI prefers the friendly name over the raw address in its
            // tooltip (the row itself shows the address, which is what the
            // reader asked for).
            name: rec && rec.name ? String(rec.name) : '',
          })
        } catch { /* unparsable meta → not a usable binding */ }
      }
    }
    return out
  }

  /**
   * Rebind every mirror recorded for one machine identity to a NEW identity
   * (issue #67): when a machine's IP/user/port changes, its workspaces must
   * follow instead of being recreated. The mirror's `.dsh-remote-meta.json` is
   * the authoritative binding — session routing (bindingFor), pool keying
   * (poolForMachine) and the sidebar badges all read identity FROM THE META,
   * not from the directory name — so rewriting the meta re-points every live
   * session at the new address while the local mirror content stays put.
   *
   * The host directory itself is deliberately NOT renamed: live sessions hold
   * cwd paths inside it, and a rename would dangle them into "session is
   * LOCAL" refusals (on Windows the rename usually fails outright while a
   * shell sits inside). The directory name is a display label only; a stale
   * label after a rebind is the documented cost of keeping sessions alive.
   *
   * Matching covers both machine kinds: an ALIAS machine's mirrors are found
   * through the recorded `alias` (their meta host is the resolved address at
   * creation time), a literal machine's through host+port+username.
   *
   * @param {object} prev - the machine record BEFORE the identity change.
   * @param {object} next - the machine record AFTER it.
   * @returns {number} how many mirrors were rebound.
   */
  const rebindMirrors = (prev, next) => {
    if (!prev || !next) return 0
    const prevAlias = aliasOf(prev)
    const prevId = identityOf(prev)
    const prevRaw = { host: String(prev.host || ''), port: Number(prev.port) || 22, username: String(prev.username || '') }
    const nextAlias = aliasOf(next)
    const nextEff = withSshConfig(next) || next
    const nextId = {
      host: String(nextEff.host || next.host || ''),
      port: Number(nextEff.port || next.port) || 22,
      username: String(nextEff.username || next.username || ''),
    }
    const nextRaw = { host: String(next.host || ''), port: Number(next.port) || 22, username: String(next.username || '') }
    const sameIdentity = (a, b) => a.host === b.host && a.port === b.port && a.username === b.username
    if (prevAlias === nextAlias && (prevAlias || (sameIdentity(prevId, nextId) && sameIdentity(prevRaw, nextRaw)))) return 0
    const previous = { ...prevId, alias: prevAlias }
    const previousRaw = { ...prevRaw, alias: prevAlias }
    let rebound = 0
    for (const dir of mirrorDirectoriesUnder(remoteWorkspacesRoot())) {
      const meta = readMirrorMeta(dir)
      if (typeof meta?.remotePath !== 'string' || !meta.remotePath) continue
      // Literal mirrors may have recorded the saved or resolved endpoint.
      if (!sameMirrorMachine(meta, previous) && !sameMirrorMachine(meta, previousRaw)) continue
      const updated = { ...meta }
      if (nextAlias) {
        // Alias machine: the recorded alias is what future resolution keys
        // on; the resolved address refreshes only when it actually resolved
        // (an unmatched alias keeps the old literal values rather than
        // stamping the alias NAME into the address fields).
        updated.alias = nextAlias
        if (nextEff.sshConfigMatched || nextEff.sshAlias) {
          updated.host = nextId.host
          updated.port = nextId.port
          updated.username = nextId.username
        }
      } else {
        delete updated.alias
        updated.host = nextRaw.host
        updated.port = nextRaw.port
        updated.username = nextRaw.username
      }
      updated.reboundAt = new Date().toISOString()
      try {
        writeFileSync(path.join(dir, '.dsh-remote-meta.json'), JSON.stringify(updated, null, 2))
        rebound++
      } catch { /* leave that mirror as-is */ }
    }
    if (rebound) {
      // The old identity's pooled connection dials an address the user just
      // abandoned: drop it so nothing keeps a dead SSH session warm. The new
      // identity gets its pool lazily on the next tool call.
      // Issue #575: `previous` (not prevId) carries the alias, which is part of
      // the key — dropping the alias-less key would leave the old pool alive.
      const staleKey = poolKey(previous)
      const stale = machinePools.get(staleKey)
      if (stale) {
        machinePools.delete(staleKey)
        try { stale.close() } catch { /* already gone */ }
      }
    }
    return rebound
  }

  if (config.autoPush && wsPath()) startAutoPush(activeMirrorDir())
  /** The remote path one agent session is bound to, or '' when that session is
   *  a plain local one. Walks the mirror registry (host side copy of the
   *  resolve-mirror logic) so status / prompt / sidebar agree.
   *
   *  `sessionId` narrows to one session. WITHOUT it the first live session's cwd
   *  is used, which is only meaningful for the machine-scoped settings view:
   *  with several live sessions the "first" one is arbitrary and may belong to
   *  another machine. Tool calls must never route through this — they resolve
   *  their own session through `bindingFor()`, which is authoritative. */
  const sessionsSvc = () => (ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null)
  const listLiveWorkspaceSessions = (cwd) => {
    const ids = []
    for (const session of sessionsSvc()?.list?.() || []) {
      if (session?.id && isWorkspaceSessionCwd(cwd, session.header?.cwd)) ids.push(session.id)
    }
    return ids
  }

  /** Whether one session is still open somewhere.
   *
   * In-process: the `sessions` service knows every live (including parked)
   * session of THIS TUI, so the cleanup page can refuse to delete its own.
   * Cross-process: DSH holds a kernel `flock` on `<session dir>/session.lock`
   * for the life of the write handle, so a successful `lsof` names the holder.
   * `deep: false` skips the spawn — list views call it for every row.
   */
  const isSessionLive = async (sessionId, dir, opts = {}) => {
    try {
      const session = sessionsSvc()?.get?.(sessionId)
      if (session && isWorkspaceSessionCwd(opts.cwd, session.header?.cwd)) return true
    } catch { /* no sessions service (minimal embedding) */ }
    if (opts && opts.deep === true && process.platform !== 'win32') {
      const lock = path.join(String(dir || ''), 'session.lock')
      if (!existsSync(lock)) return false
      return await new Promise((resolve) => {
        try {
          execFile('lsof', ['-t', '--', lock], { timeout: 3000 }, (error, stdout) => {
            resolve(String(stdout || '').trim().length > 0)
          })
        } catch {
          resolve(false)
        }
      })
    }
    return false
  }

  /** Drop one remote path from the machine's recent list and current workspace.
   *
   * Deleting a workspace must also forget its remote path, otherwise the TUI
   * provider re-creates the mirror from `recentWorkspaces` on the next start.
   *
   * Issue #575: a remote path is NOT unique across machines — two hosts can both
   * have /srv/app — so deleting host A's workspace used to clear host B's
   * identical path, both its `recentWorkspaces` entry and its CURRENT
   * `workspace`. The caller knows the machine from the mirror meta, so the forget
   * is scoped to that identity. A caller that passes no scope still visits every
   * machine (legacy/in-process behaviour).
   *
   * @param {string} remotePath - remote workspace path to forget.
   * @param {{host?: string, port?: number, username?: string, alias?: string}} [scope]
   *   the machine the path was on, as recorded in the mirror meta.
   * @returns {{recents: number, current: number}} how many fields changed.
   */
  const forgetRemotePath = (remotePath, scope = null) => {
    const target = String(remotePath || '').trim()
    let recents = 0
    let current = 0
    if (!target) return { recents, current }
    const wanted = scope && (scope.host || scope.alias) ? scope : null
    // A machine matches through its RESOLVED identity (an alias mirror records
    // the address the alias pointed at) or through its raw stored endpoint
    // (literal mirrors may have recorded either spelling — see rebindMirrors).
    const inScope = (machine) => {
      if (!wanted) return true
      const alias = aliasOf(machine)
      const expected = { host: String(wanted.host || ''), port: Number(wanted.port) || 22, username: String(wanted.username || ''), alias: String(wanted.alias || '') }
      const resolved = { ...resolvedIdentity(withSshConfig(machine)), alias }
      const raw = { host: String(machine.host || ''), port: Number(machine.port) || 22, username: String(machine.username || ''), alias }
      return sameMirrorMachine(resolved, expected) || sameMirrorMachine(raw, expected)
    }
    for (const machine of machines) {
      if (!inScope(machine)) continue
      if (Array.isArray(machine.recentWorkspaces)) {
        const before = machine.recentWorkspaces.length
        machine.recentWorkspaces = machine.recentWorkspaces.filter((entry) => String(entry) !== target)
        recents += before - machine.recentWorkspaces.length
      }
      if (String(machine.workspace || '') === target) {
        machine.workspace = ''
        current += 1
      }
    }
    if (recents > 0 || current > 0) saveMachines(machines, store.currentId, false)
    return { recents, current }
  }
  const sessionCwd = (sessionId) => {
    const sessions = sessionsSvc()
    if (sessionId) return lookupSessionCwd(sessionId, { sessions, dshHome: dshBase() })
    try {
      if (sessions && typeof sessions.list === 'function') {
        const s = sessions.list()[0]
        if (s && s.header && s.header.cwd) return String(s.header.cwd)
      }
    } catch { /* sessions service unavailable */ }
    return ''
  }
  const sessionRemotePath = (sessionId) => {
    const cwd = sessionCwd(sessionId)
    if (!cwd) return ''
    return resolveMirrorForLocal(cwd).remotePath
  }

  /**
   * HTTP binding for sidebar file routes. A sessionId/local hint is authoritative:
   * a local (non-mirror) session is refused rather than falling back to the
   * active machine. Requests with no hint keep the picker/settings active pool.
   */
  const localWorkspacePools = new Map()
  ctx.effect(() => () => localWorkspacePools.clear(), 'dsh-remote.local-workspaces')
  const resolveRequestBinding = async (req, body = {}, { allowLocal = false } = {}) => {
    const hint = requestSessionHint(req, body)
    let cwd = hint.local
    if (hint.sessionId) {
      const recorded = lookupSessionCwd(hint.sessionId, { sessions: sessionsSvc(), dshHome: dshBase() })
      if (!recorded || hint.local && path.resolve(recorded) !== path.resolve(hint.local)) {
        throw Object.assign(new Error('Session workspace context is unavailable or mismatched; refusing to use another session or the active machine.'), { httpStatus: 403 })
      }
      cwd = recorded
    }
    if (cwd) {
      const { remotePath, machine, mirrorDir } = resolveMirrorForLocal(cwd)
      if (remotePath && machine) {
        const agent = hint.sessionId ? executionAgentForSession(hint.sessionId) : null
        return attachWorkspaceDescriptor({
          pool: poolForMachine(machine),
          ws: remotePath,
          host: machine.host,
          username: machine.username,
          port: machine.port,
          alias: machine.alias || '',
          mirrorDir,
          bound: true,
          local: false,
        }, {
          sessionId: hint.sessionId || '',
          policy: agent ? sandboxModeFor({ agent }) : 'read-only',
          official: agent ? officialSelections.get(agent)?.mode === 'official' : false,
        })
      }
      if (allowLocal && hint.sessionId) {
        const root = path.resolve(cwd)
        let localPool = localWorkspacePools.get(root)
        if (!localPool) {
          localPool = await createLocalWorkspacePool(root)
          localWorkspacePools.set(root, localPool)
        }
        return attachWorkspaceDescriptor(
          { pool: localPool, ws: root, host: '', username: '', port: 0, mirrorDir: null, bound: true, local: true },
          { sessionId: hint.sessionId, policy: 'read-only', official: false },
        )
      }
      const err = new Error(
        'this session is LOCAL — its workspace is not a remote mirror, so there is no remote host to act on. '
        + 'Refusing rather than falling back to the active machine.',
      )
      err.httpStatus = 403
      throw err
    }
    // No session context: fall back to the ACTIVE machine. Boot restore runs on
    // `setImmediate`, so a request that arrives first would see `config.host`
    // still empty even though the registry already names a current machine —
    // apply it here instead of answering "no machine" to a user who HAS one.
    if (!String(config.host || '').trim()) {
      const m = activeMachine()
      if (m && m.host) {
        try { await applyActiveMachine() } catch { /* reported below */ }
      }
    }
    // Still nothing: answer with the REAL reason. Falling through used to hand the
    // caller the un-configured pool, whose first command failed with
    // "no credentials: set a password, a privateKeyPath…" — i.e. a missing
    // *selection* was reported as a missing *credential*, which sends people to the
    // wrong settings page.
    if (!String(config.host || '').trim()) {
      const err = new Error(
        '当前没有活动远程机：请先在「远程工作区」设置里选择或连接一台机器。'
        + '（保存的机器只是备用连接，不会自动成为当前机器。）',
      )
      err.httpStatus = 409
      throw err
    }
    const mirrorOrigin = activeMirrorOrigin()
    return {
      pool,
      ws: wsPath(),
      host: config.host,
      username: config.username,
      port: config.port,
      alias: (mirrorOrigin && mirrorOrigin.alias) || '',
      mirrorOrigin,
      mirrorDir: activeMirrorDir(mirrorOrigin) || null,
      bound: false,
      local: false,
    }
  }

  // Local workspace UI access is explicit and session-bound. Unmarked legacy
  // requests and all rw_* tools keep refusing local sessions, as before.
  const resolveWorkbenchBinding = async (req, body = {}) => {
    const q = new URL(req.url || '/', 'http://localhost').searchParams
    const local = q.get('workspace') === 'local' || body.workspace === 'local'
    const binding = await resolveRequestBinding(req, body, { allowLocal: local })
    if (local && !binding.local) throw Object.assign(new Error('Workspace execution context changed; reload before retrying'), { httpStatus: 409 })
    const route = new URL(req.url || '/', 'http://localhost').pathname
    if (binding.local && ['/dsh-remote/ls', '/dsh-remote/read', '/dsh-remote/download', '/dsh-remote/write', '/dsh-remote/fs'].includes(route)) {
      for (const field of ['path', 'dest']) {
        const target = body[field] || q.get(field)
        if (target) await binding.pool.checkPath(String(target), { mutation: route === '/dsh-remote/write' || route === '/dsh-remote/fs' })
      }
    }
    return binding
  }

  // ── session-bound remote binding (the authoritative tool path) ─────────────

  /**
   * Resolve the remote binding a tool call must act on, from the calling
   * session's own workspace cwd.
   *
   * This is what keeps concurrent sessions independent: the machine and the
   * workspace root both come from the session's mirror `.dsh-remote-meta.json`,
   * never from the mutable active-machine state, so another session switching
   * machines cannot redirect this call. Sessions on the same machine resolve to
   * the same key and share one pool.
   *
   * @param {object} [exec] - the tool's `ToolRunContext`; `exec.agent.session.header.cwd` identifies the caller.
   * @returns {{pool: SshPool, ws: string, host: string, username: string, port: number, mirrorDir: string|null, bound: boolean, local: boolean}}
   *   `bound` is true only for a session whose cwd resolves to a mirror. A
   *   caller with a cwd that is NOT a mirror is a local session: `local` is
   *   true and the active-machine values are returned for machine-scoped
   *   reporting (`rw_info`) — session-scoped tools must refuse it instead,
   *   which is what {@link requireBinding} enforces.
   */
  const bindingFor = (exec) => {
    const cwd = exec?.agent?.session?.header?.cwd
    if (cwd) {
      const { remotePath, machine, mirrorDir } = resolveMirrorForLocal(String(cwd))
      if (remotePath && machine) {
        return attachWorkspaceDescriptor({
          pool: poolForMachine(machine),
          ws: remotePath,
          host: machine.host,
          username: machine.username,
          port: machine.port,
          alias: machine.alias || '',
          mirrorDir,
          bound: true,
          local: false,
        }, {
          sessionId: exec?.agent?.session?.id || '',
          policy: sandboxModeFor(exec),
          official: exec?.agent ? officialSelections.get(exec.agent)?.mode === 'official' : false,
        })
      }
    }
    const mirrorOrigin = activeMirrorOrigin()
    return {
      pool,
      ws: wsPath(),
      host: config.host,
      username: config.username,
      port: config.port,
      mirrorOrigin,
      mirrorDir: activeMirrorDir(mirrorOrigin) || null,
      bound: false,
      // A caller that identified itself with a cwd, yet resolved to no mirror,
      // is definitively a LOCAL session. Distinguish it from "no caller
      // context at all", where the active machine is still the right answer.
      local: !!cwd,
    }
  }

  /**
   * Binding for a tool that requires a remote workspace, with a diagnostic
   * refusal when none is resolvable. Failing loud here is the point: silently
   * falling back to the active machine is how a command reached the wrong host.
   * @param {object} exec - the tool's `ToolRunContext`.
   * @param {string} tool - tool name, used in the error message.
   * @returns {ReturnType<typeof bindingFor>} a binding with `bound: true`.
   */
  const requireBinding = (exec, tool) => {
    const b = bindingFor(exec)
    // A LOCAL session must be refused even when an active machine happens to
    // have a workspace: inheriting it is precisely how a command reaches a host
    // the caller never asked for. Checking only `!b.ws` missed this, because
    // the active machine's workspace is usually non-empty.
    if (b.local) {
      throw new Error(
        `${tool}: this session is LOCAL — its workspace is not a remote mirror, `
        + 'so there is no remote host to act on. Refusing rather than falling back to the active machine '
        + `(${config.username || '?'}@${config.host || '?'}), which belongs to a different session. `
        + 'Use rw_connect + rw_pick_workspace to bind a remote workspace, then open a session in its local mirror.',
      )
    }
    if (!b.ws) {
      throw new Error(
        `${tool}: no remote workspace set — call rw_connect then rw_pick_workspace first.`,
      )
    }
    if (!b.host) throw new Error(`${tool}: no remote host resolved for this session — run rw_connect first.`)
    return b
  }

  // ── alpha.4 official Environment selection ──────────────────────────────
  // The mirror remains the workspace/UI authority. The official Session
  // projection is the execution authority; never infer a session target from
  // the active machine or from a display name. Only the default ssh-<alias>
  // mapping is enabled, so an unverified connection type stays on rw_*.
  const officialSelections = new WeakMap()
  const officialSwitches = new Map()
  // The optional Environment service evolved across DSH lines:
  // 0.2.3-alpha.4 (`toolEnvironments`), 0.3.0 (`toolExecHosts`), 0.4.0 (`execHostPolicy` + `execHosts`).
  const officialService = () => resolveOfficialService(ctx)
  const officialEvaluation = (binding, selection, hosts) => evaluateOfficialBinding({
    binding, selection, hosts,
    aliasMatched: !binding?.alias || withSshConfig({ useSshConfig: true, host: binding.alias })?.sshConfigMatched === true,
  })
  const officialChoiceForAgent = (agent) => {
    const binding = bindingFor({ agent })
    const service = officialService()
    const session = agent && agent.session
    let selection, hosts = []
    try {
      selection = session && service ? service.selectionOf(session) : undefined
      hosts = service ? service.hosts() : []
    } catch (error) {
      return { mode: 'official', backend: 'official', supported: false, code: 'OFFICIAL_UNAVAILABLE', message: String(error?.message || error), binding }
    }
    if (selection) {
      const evaluation = officialEvaluation(binding, selection, hosts)
      return { mode: 'official', backend: 'official', selection, ...evaluation, binding }
    }
    if (!service && officialSelections.has(agent)) {
      return { mode: 'official', backend: 'official', supported: false, code: 'OFFICIAL_UNAVAILABLE', message: 'Official Environment is no longer available; old rw_* tools stay disabled until an explicit backend switch is possible.', binding }
    }
    const evaluation = officialEvaluation(binding, { host: undefined, cwd: binding.ws }, hosts)
    return { mode: 'plugin', backend: 'dsh-remote', selection: null, ...evaluation, binding }
  }
  const officialPublicChoice = (agent) => {
    syncOfficialToolRestriction(agent)
    const choice = officialChoiceForAgent(agent)
    return {
      mode: choice.mode,
      backend: choice.backend,
      supported: choice.supported === true,
      sessionId: agent?.session?.id || agent?.id || '',
      host: choice.selection?.host || choice.handle || '',
      cwd: choice.selection?.cwd || '',
      workspace: choice.binding?.ws || '',
      alias: choice.binding?.alias || '',
      bound: choice.binding?.bound === true,
      canUseOfficial: choice.mode === 'plugin' && choice.supported === true,
      canUsePlugin: choice.mode === 'official' && !!officialService(),
      code: choice.code || '',
      error: choice.mode === 'official' ? choice.message || '' : '',
      availabilityError: choice.mode === 'plugin' ? choice.message || '' : '',
    }
  }
  const officialSwitchError = (code, message) => Object.assign(new Error(message), { code, httpStatus: 409 })
  const switchOfficialEnvironment = (agent, action, { waitForIdle = false } = {}) => {
    const current = officialSwitches.get(agent)
    if (current) {
      if (current.action === action) return current.promise
      return Promise.reject(officialSwitchError('OFFICIAL_SWITCH_IN_PROGRESS', `An execution-backend switch (${current.action}) is already in progress.`))
    }
    const promise = (async () => {
      const service = officialService()
      if (!service) throw officialSwitchError('OFFICIAL_UNAVAILABLE', 'Official Environment is not loaded in this DSH profile.')
      const agentSession = agent && agent.session
      if (!agentSession) throw officialSwitchError('OFFICIAL_SESSION_REQUIRED', 'A live session is required to switch execution backend.')
      if (agent.status && agent.status !== 'idle') {
        if (!waitForIdle || typeof agent.whenIdle !== 'function') throw officialSwitchError('OFFICIAL_SWITCH_BUSY', 'Wait for the current turn to finish before switching execution backend.')
        await agent.whenIdle()
      }
      if (action === 'plugin') {
        await service.set(agentSession, undefined, agent)
        officialSelections.delete(agent)
        await syncOfficialToolRestriction(agent)
        return officialPublicChoice(agent)
      }
      if (action !== 'official') throw officialSwitchError('OFFICIAL_ACTION_INVALID', `Unknown execution-backend action "${action}".`)
      const choice = officialChoiceForAgent(agent)
      if (choice.mode === 'official' && choice.supported) return officialPublicChoice(agent)
      const evaluation = officialEvaluation(choice.binding, { host: undefined, cwd: choice.binding.ws }, service.hosts())
      if (!evaluation.supported) throw officialSwitchError(evaluation.code, evaluation.message)
      const committed = await service.set(agentSession, { host: evaluation.handle, cwd: choice.binding.ws }, agent)
      officialSelections.set(agent, committed)
      syncOfficialToolRestriction(agent)
      return officialPublicChoice(agent)
    })()
    officialSwitches.set(agent, { action, promise })
    promise.finally(() => officialSwitches.delete(agent)).catch(() => {})
    return promise
  }

  if (typeof ctx.on === 'function') {
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (!LOCAL_MUTATION_TOOLS.has(exec?.name)) return next()
      // Official write/edit must pass through the official fence, not the
      // mirror-write veto used by the legacy dsh-remote execution mode.
      if (officialChoiceForAgent(exec?.agent).mode === 'official') return next()
      return remoteLocalMutationDecision(exec, bindingFor(exec)) || next()
    })
  }

  // ── remote sandbox semantics ──────────────────────────────────────────────
  // A local session is confined by ctx.sandboxPolicy; a REMOTE command used to
  // run under no policy at all, so a read-only session could mutate any file on
  // any reachable host. `ctx.sandbox.confine()` cannot help here — it wraps argv
  // for a spawn on THIS machine, while the process we start lives on the other
  // end of an SSH channel. So the fence is applied at the tool boundary, using
  // the SAME resolved policy the local tools consume (see lib/remote-sandbox.js
  // for the threat model: containment, not a security boundary).
  //
  // Optional by design: a composition without ctx.sandboxPolicy (a minimal
  // embedding, a test double, an agentless call) keeps the pre-existing
  // unconfined behaviour instead of failing to load, and `remoteSandbox` config
  // can switch the fence off for deployments whose remotes enforce their own.
  const remoteSandboxEnabled = () => config.remoteSandbox !== 'off'

  /**
   * Resolve the sandbox mode for one tool call.
   *
   * Reads the core policy service when present; otherwise honours the plugin's
   * own `remoteSandbox` fallback (`inherit` ⇒ danger-full-access, i.e. the old
   * unconfined behaviour). Any resolution failure is treated as read-only — fail
   * closed, never open.
   *
   * @param {object} [exec] - the tool run context.
   * @returns {string} the mode name.
   */
  const sandboxModeFor = (exec) => {
    if (!remoteSandboxEnabled()) return 'danger-full-access'
    let svc
    try {
      svc = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
    } catch {
      return 'read-only'
    }
    if (svc && typeof svc.resolve === 'function') {
      try {
        const session = exec && exec.agent ? exec.agent.session : undefined
        const resolved = svc.resolve(session ? { session } : {})
        if (resolved && REMOTE_SANDBOX_MODES.includes(resolved.mode)) return resolved.mode
      } catch { /* resolution failure → fail closed */ }
      return 'read-only'
    }
    const fallback = String(config.remoteSandbox || 'inherit')
    return REMOTE_SANDBOX_MODES.includes(fallback) ? fallback : 'danger-full-access'
  }

  /**
   * Assert that one remote operation is permitted, throwing the official denial
   * shape when it is not.
   *
   * @param {object} exec - the tool run context.
   * @param {'read'|'write'|'exec'|'tunnel'|'connect'} operation
   * @param {object} [opts]
   * @param {string} [opts.path] - the remote path a `write` targets.
   * @param {string} [opts.tool] - tool name for the message.
   */
  const requireRemoteSandbox = (exec, operation, opts = {}) => {
    if (!remoteSandboxEnabled()) return
    const mode = sandboxModeFor(exec)
    if (mode === 'danger-full-access') return
    const b = (() => { try { return bindingFor(exec) } catch { return null } })()
    const workspaceRoot = (b && b.ws) || ''
    // Check the execution-world path the rw_* body will actually use. Raw
    // relative and mirror-local paths must resolve exactly as resolveRemoteArg.
    const targetPath = opts.path == null ? opts.path : resolveRemoteWorkspacePath(workspaceRoot, opts.path, b?.mirrorDir || '')
    const verdict = checkRemoteSandbox({ mode, operation, path: targetPath, workspaceRoot })
    if (verdict.allowed) return
    const err = remoteSandboxDenial(verdict)
    if (opts.tool) err.message = `${opts.tool}: ${err.message}`
    throw err
  }

  /**
   * Refuse a remote-state operation whose target sits outside the workspace BY
   * DESIGN, so the path fence above cannot apply: the peer memory hub defaults
   * to ~/.dsh/memory, which workspace-write would (correctly) refuse and which
   * would make the tool's own default unusable. Only the mode-global rule is
   * enforced here — read-only refuses, every other mode passes — mirroring what
   * checkRemoteSandbox does for 'exec' and 'tunnel'.
   * @param {object} exec - the tool's `ToolRunContext`.
   * @param {string} tool - tool name, used in the error message.
   */
  const requireRemoteSandboxMode = (exec, tool) => {
    if (!remoteSandboxEnabled()) return
    const mode = sandboxModeFor(exec)
    if (mode !== 'read-only') return
    const err = remoteSandboxDenial({
      mode,
      subject: 'operation',
      reason: 'read-only sessions may not modify a remote host',
    })
    err.message = `${tool}: ${err.message}`
    throw err
  }

  /**
   * Binding for a tool that takes an explicit absolute remote path: it needs a
   * resolvable MACHINE but not a workspace root. A local session is refused for
   * the same reason as {@link requireBinding} — the active machine belongs to
   * whoever set it, not to this caller.
   * @param {object} exec - the tool's `ToolRunContext`.
   * @param {string} tool - tool name, used in the error message.
   * @returns {ReturnType<typeof bindingFor>} a binding whose `host` is non-empty.
   */
  const requireMachine = (exec, tool) => {
    const b = bindingFor(exec)
    if (b.local) {
      throw new Error(
        `${tool}: this session is LOCAL — its workspace is not a remote mirror, `
        + 'so there is no remote host to act on. Refusing rather than falling back to the active machine '
        + `(${config.username || '?'}@${config.host || '?'}), which belongs to a different session.`,
      )
    }
    if (!b.host) throw new Error(`${tool}: no remote host for this session — run rw_connect first`)
    return b
  }
  const syncStatusFor = (local) => {
    const observed = syncActivity.read(local)
    const watcher = autoPushWatchers.get(local)
    return { ...observed, ...(watcher && watcher.pending.size ? { phase: 'pending' } : {}), autoPush: !!config.autoPush }
  }
  const status = () => {
    const localMirror = activeMirrorDir()
    const alias = String(config.sshAlias || '').trim()
      || (config.host ? findSshAliasForTarget({ host: config.host, port: config.port, username: config.username }, { text: sshConfigText() }) : '')
    return {
      host: config.host,
      port: config.port,
      username: config.username,
      alias,
      connected: !!pool.client,
      workspace: toDisplayPath(wsPath(), pool.platform),
      localMirror,
      currentId: store.currentId || null,
      sync: syncStatusFor(localMirror),
      activeSource: ephemeral ? 'ephemeral' : (store.currentId ? 'machine' : (config.host ? 'config' : 'none')),
      // Issue #13: whether THIS session is in remote mode (cwd inside a mirror).
      // `none`/`local` means the plugin is present but no remote context is
      // active — saved machines stay standby-only.
      sessionMode: sessionRemotePath() ? 'remote' : (store.currentId ? 'standby' : 'local'),
      sessionRemotePath: sessionRemotePath(),
      machines: machinesForClient(),
      hostKeyMode: config.hostKeyMode === 'verify' || config.hostKeyMode === 'off' ? config.hostKeyMode : 'accept-new',
      hostKeyKnown: config.host ? isHostKeyKnown(config.host, config.port) : false,
      forwards: forwards.list(),
      auditEnabled: !!config.auditLog,
      backend: platformBackend(),
      platform: pool.platform,
      shell: pool.shellMode,
      gitBash: pool.gitBashPath || '',
    }
  }

  // ── remote `@` completion (issue #39) ─────────────────────────────────────
  //
  // `@` candidates come from `ctx.fileReferences`, whose only shipped provider
  // indexes the agent session's LOCAL cwd. A remote session's cwd is the (empty
  // until synced) mirror, so `@` listed nothing. The seam is a single-owner
  // service, so lib/file-reference.js WRAPS `fileReferences.list` and answers
  // remote-bound sessions from the remote host over SFTP.
  //
  // Everything below is glue: which remote root an agent is bound to, and how a
  // workspace-relative directory is listed over the machine's own pool.

  const fileReferenceLog = (msg) => {
    try {
      const logger = typeof ctx.get === 'function' ? ctx.get('logger') : undefined
      if (logger && typeof logger.warn === 'function') logger.warn('[dsh-remote] ' + msg)
    } catch { /* logging is best-effort */ }
  }

  /** Providers, one per (machine, remote root): the index cache is expensive to
   *  rebuild, so typing in the SAME workspace keeps reusing it. */
  const fileReferenceProviders = new Map()
  const FILE_REFERENCE_PROVIDER_CAP = 32

  /**
   * The remote discovery provider for one agent, or null when that agent is not
   * a remote session (or the feature is off) — in which case the original local
   * provider answers, unchanged.
   */
  const remoteFileReferenceFor = (agent) => {
    // `=== false` rather than falsy: a partially-specified config (a scripted
    // apply(), an older profile) must still get the remote listing, which is
    // what the schema default promises.
    if (config.fileReference === false) return null
    const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : ''
    if (!cwd) return null
    const { remotePath, machine } = resolveMirrorForLocal(String(cwd))
    if (!remotePath || !machine) return null
    const root = normalizeRemotePath(remotePath)
    const key = poolKey(machine) + '\u0000' + root
    const cached = fileReferenceProviders.get(key)
    if (cached) return cached
    const provider = createRemoteFileReference({
      root,
      // '' = the workspace root; every other value is a workspace-relative dir.
      listDir: async (rel) => {
        const p = poolForMachine(machine)
        const sftp = await p.sftp()
        const out = await listDirStructured(sftp, rel ? joinRemoteRel(root, rel) : root)
        return out.items.map((item) => ({
          name: item.name,
          kind: item.type === 'dir' ? 'directory' : 'file',
        }))
      },
      config: {
        root,
        maxResults: config.fileReferenceMaxResults,
        maxEntries: config.fileReferenceMaxEntries,
        excludedDirectories: config.fileReferenceExcludedDirectories,
        timeoutMs: config.fileReferenceTimeoutMs,
      },
      onError: (err) => fileReferenceLog(`@ listing failed for ${machine.host}:${root}: ${(err && err.message) || err}`),
    })
    if (fileReferenceProviders.size >= FILE_REFERENCE_PROVIDER_CAP) {
      const oldest = fileReferenceProviders.keys().next().value
      try { fileReferenceProviders.get(oldest)?.dispose() } catch { /* already disposed */ }
      fileReferenceProviders.delete(oldest)
    }
    fileReferenceProviders.set(key, provider)
    return provider
  }

  const fileReferenceOverlay = installFileReferenceOverlay(ctx, {
    resolve: remoteFileReferenceFor,
    onError: (err) => fileReferenceLog(`@ completion overlay: ${(err && err.message) || err}`),
  })
  ctx.effect(() => () => {
    try { fileReferenceOverlay?.dispose?.() } catch { /* already disposed */ }
    for (const provider of fileReferenceProviders.values()) {
      try { provider.dispose() } catch { /* already disposed */ }
    }
    fileReferenceProviders.clear()
  }, 'dsh-remote.file-reference')

  /**
   * Resolve a PATH ARGUMENT a tool received against the session's remote
   * workspace root when it is not already a remote absolute path (issue #39).
   *
   * Also maps paths inside `b.mirrorDir` onto `b.ws` when the model passes the
   * local mirror cwd reported by the harness's runtime context to an `rw_*` tool.
   *
   * @param {{ws: string, mirrorDir?: string|null}} b - the binding resolved for this call.
   * @param {unknown} raw - the raw argument value.
   * @returns {string} a normalized remote path.
   */
  const resolveRemoteArg = (b, raw) =>
    resolveRemoteWorkspacePath((b && b.ws) || '', raw, (b && b.mirrorDir) || '')

  // ── memory hub (cross-session / cross-workspace / cross-machine) ──────
  // Design: docs/design/memory-sharing.md. The LOCAL hub is the single
  // read/write entry point — every session (any remote machine) passes through
  // this process, so cross-MACHINE sharing needs no protocol by default; git
  // sync (multiple local hosts) and SFTP peer sync (remote autonomous agents)
  // are opt-in transports in lib/memory-sync.js.
  const memoryConfig = () => (config.memory && typeof config.memory === 'object' ? config.memory : {})
  const memoryHubDir = () => {
    const configured = String(memoryConfig().hubDir || '').trim()
    return configured ? path.resolve(configured) : path.join(dshBase(), 'remote-memory')
  }
  let memoryStoreInstance = null
  const memoryStore = () => {
    if (!memoryStoreInstance) memoryStoreInstance = createMemoryStore({ hubDir: memoryHubDir() })
    return memoryStoreInstance
  }

  // Session recall, list and search must work offline. A new declaration
  // takes precedence over an earlier Git discovery. Never cache a fallback
  // as a stable project: the next write must still be able to discover Git.
  const cachedMemoryProjectId = (mirrorDir) => {
    if (!mirrorDir) return ''
    try {
      const declared = JSON.parse(readFileSync(path.join(mirrorDir, '.dsh-memory', 'project.json'), 'utf8'))
      const slug = declaredProjectSlug(declared && declared.project)
      if (slug) return slug
    } catch { /* no declaration */ }
    try {
      const meta = readMirrorMeta(mirrorDir)
      if (typeof meta?.projectId === 'string') return declaredProjectSlug(meta.projectId)
    } catch { /* unreadable meta */ }
    return ''
  }

  const offlineMemoryProjectId = (b) => b.bound
    ? cachedMemoryProjectId(b.mirrorDir) || resolveProjectIdentity({ workspaceId: b.workspaceId }).id
    : ''

  const separateMemoryNote = (b, project) => {
    if (!project) return ''
    const temporary = resolveProjectIdentity({ workspaceId: b.workspaceId }).id
    if (!temporary || temporary === project || !existsSync(path.join(memoryHubDir(), 'projects', temporary))) return ''
    return `\nEarlier workspace memories remain separate in projects/${temporary}/. Review them before manually transferring any entries.`
  }

  /** Cache a resolved project identity into the mirror meta (advisory). */
  const persistMemoryProjectId = (mirrorDir, projectId) => {
    if (!mirrorDir || !projectId) return
    try {
      const file = path.join(mirrorDir, '.dsh-remote-meta.json')
      const meta = JSON.parse(readFileSync(file, 'utf8'))
      if (meta.projectId === projectId) return
      meta.projectId = projectId
      const tmp = file + '.tmp-' + process.pid
      writeFileSync(tmp, JSON.stringify(meta, null, 2))
      renameSync(tmp, file)
    } catch { /* a cache failure must never fail the operation that found the id */ }
  }

  const resolveMemoryProjectId = async (b) => {
    if (!b || !b.bound) return { id: '', source: 'none' }
    const cached = cachedMemoryProjectId(b.mirrorDir)
    if (cached) {
      persistMemoryProjectId(b.mirrorDir, cached)
      return { id: cached, source: 'cached' }
    }
    let gitUrl = ''
    try {
      const res = await b.pool.exec(`git -C ${shq(b.ws)} remote get-url origin`, { timeoutMs: Math.min(config.commandTimeoutMs, 5000) })
      if (res?.code === 0) gitUrl = String(res.stdout || '').trim().split('\n')[0]
    } catch { /* offline / no git → fallback below */ }
    const resolved = resolveProjectIdentity({ gitUrl, workspaceId: b.workspaceId })
    // Never cache the previous host's origin on a mirror rebound during SSH.
    const meta = readMirrorMeta(b.mirrorDir)
    const selected = cachedMemoryProjectId(b.mirrorDir)
    if (!meta || computeWorkspaceId({ ...meta, root: meta.remotePath }) !== b.workspaceId ||
        (selected && selected !== resolved.id)) {
      throw new Error('Memory workspace or project changed during lookup. Check the current binding and retry.')
    }
    if (resolved.source === 'git') {
      persistMemoryProjectId(b.mirrorDir, resolved.id)
      // An uncacheable Git identity would make a successful write invisible.
      if (cachedMemoryProjectId(b.mirrorDir) !== resolved.id) return resolveProjectIdentity({ workspaceId: b.workspaceId })
    }
    return resolved
  }

  let memoryGitSyncer = null
  /** Best-effort hub git sync after a write (serialized; errors reported, never thrown). */
  const memorySyncAfterWrite = async () => {
    const m = memoryConfig()
    if (!m.gitRemote || m.autoSync === false) return null
    if (!memoryGitSyncer) memoryGitSyncer = createGitSyncer({ hubDir: memoryHubDir(), remote: String(m.gitRemote) })
    try {
      return await memoryGitSyncer.sync()
    } catch (error) {
      return { ok: false, actions: [], error: String((error && error.message) || error) }
    }
  }

  /** Session-start recall: ONE compact user message with the durable memories
   *  of this project + machine. Offline sources only; best-effort throughout —
   * a hub failure must never break agent creation. */
  const memoryRecallDelivered = new Set()
  const injectMemoryRecall = (agent) => {
    try {
      const m = memoryConfig()
      if (m.enabled === false || m.autoRecall === false) return
      const cwd = agent && agent.session && agent.session.header && agent.session.header.cwd
      if (!cwd) return
      const { remotePath, machine, mirrorDir } = resolveMirrorForLocal(String(cwd))
      if (!remotePath || !machine) return // LOCAL session — the hub is reachable via tools, but recall stays remote-scoped
      const projectId = offlineMemoryProjectId({
        bound: true, mirrorDir, workspaceId: computeWorkspaceId({ ...machine, root: remotePath }),
      })
      if (!projectId) return
      const sessionId = `${agent.id || (agent.session && agent.session.id) || 'unscoped'}\u0000${projectId}`
      if (memoryRecallDelivered.has(sessionId)) return
      memoryRecallDelivered.add(sessionId)
      const entries = memoryStore().recall({
        project: projectId,
        machine: memoryMachineId(machine),
        projectLimit: Number(m.recallLimit) || 5,
      })
      if (!entries.length) return
      const msg = buildMemoryRecallMessage(entries, { createUserMessage: userMessageFactory() })
      if (msg && agent.inbox && typeof agent.inbox.prepend === 'function') agent.inbox.prepend('next-step', msg)
    } catch { /* recall is advisory */ }
  }

  // ── tools ─────────────────────────────────────────────────────────────────

  const textOut = {
    schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
    render: (_a, v) => [{ type: 'text', text: v.text }],
  }
  const okOut = {
    schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true }, bytes: { type: 'integer' }, text: { type: 'string' } } },
    render: (_a, a) => [{ type: 'text', text: a.text || (a.ok ? 'ok' : 'failed') }],
  }
  // Durable facts for the client, independent of strings printed by a command.
  // The model-facing text stays compatible with earlier tools and PTC callers.
  const execOut = {
    schema: { type: 'object', additionalProperties: false, properties: {
      text: { type: 'string', required: true },
      execution: { type: 'object', required: true, additionalProperties: false, properties: {
        kind: { type: 'string', required: true }, version: { type: 'integer', required: true },
        status: { type: 'string', required: true }, host: { type: 'string', required: true },
        cwd: { type: 'string', required: true }, durationMs: { type: 'integer', required: true },
        code: { type: 'integer' }, signal: { type: 'string' }, jobId: { type: 'string' },
      } },
    } },
    render: (_args, value) => {
      const code = value.execution.code
      const marker = Number.isInteger(code) && code >= 0 ? '[exit code: ' + code + ']' : ''
      return [{ type: 'text', text: value.text + (marker && !value.text.trimEnd().endsWith(marker) ? '\n' + marker : '') }]
    },
    presentationMeta: (_args, value) => value.execution,
  }

  const tools = [
    defineTool({
      name: 'rw_studio',
      description:
        'Proactively manage the bound remote workspace for the user. Take the requested actions here and verify results so the user can just watch Studio. ' +
        'Use services (includes preview reachability), ports, serviceStart (name, command, optional port and timeout in seconds), serviceStop or serviceRestart (owned service id). ' +
        'With full access use runtimeInspect, runtimeBind (container, expectedId, optional directory) or runtimeClear for Docker. ' +
        'Coordinate with local Codex/Claude/Gemini/OpenCode via collabList, collabCreate (title), then use collabSessionId for collabJoin (agentId, host, role), collabState, collabInbox, ' +
        'collabTaskCreate (title, paths, dependsOn), collabTaskClaim (taskId, paths, worktree) before editing, collabTaskUpdate (taskId, status, note), ' +
        'collabPost (text, toAgentId) and collabHandoff (taskId, toAgentId of a member, summary). Use agentId for the acting member. ' +
        'To automatically wake up and drive another local coding agent without user window-switching, call collabDrivers (check installed CLIs), collabDispatch (collabSessionId, host, agentId, role, taskId, prompt, background, timeoutSec), collabDispatchStatus (collabSessionId, optional runId), or collabDispatchCancel (collabSessionId, runId). ' +
        'Share a time-limited job snapshot with handoffShare (id, ttlMinutes), handoffList, handoffRevoke (grantId). ' +
        'For Unidock use bundleDiscover, bundlePreview then bundleExport (name, version) with mandatory redline scanning. ' +
        'Inspect jobs, log (id, offset), wait (id, up to 30 seconds), history, delta (before, after), trees or language (method, workspace-relative path, line, column, symbol). POSIX and Python 3.9+ required.',
      parameters: {
        action: { type: 'string', required: true }, id: { type: 'string' }, offset: { type: 'integer' },
        before: { type: 'string' }, after: { type: 'string' }, path: { type: 'string' },
        method: { type: 'string' }, line: { type: 'integer' }, column: { type: 'integer' }, symbol: { type: 'string' },
        name: { type: 'string' }, command: { type: 'string' }, port: { type: 'integer' }, timeout: { type: 'integer' },
        container: { type: 'string' }, expectedId: { type: 'string' }, directory: { type: 'string' },
        collabSessionId: { type: 'string' }, taskId: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
        role: { type: 'string' }, host: { type: 'string' }, worktree: { type: 'string' },
        agentId: { type: 'string' }, toAgentId: { type: 'string' }, sinceSeq: { type: 'integer' },
        status: { type: 'string', description: 'open, claimed, in_progress, review, blocked, done or failed' },
        note: { type: 'string' }, text: { type: 'string' }, kind: { type: 'string' },
        summary: { type: 'string' }, nextAction: { type: 'string' },
        paths: { type: 'array', items: { type: 'string' } }, dependsOn: { type: 'array', items: { type: 'string' } },
        to: { type: 'array', items: { type: 'string' } }, artifacts: { type: 'array', items: { type: 'string' } },
        grantId: { type: 'string' }, ttlMinutes: { type: 'integer', description: '1–120 minutes, defaults to 15' },
        prompt: { type: 'string' }, cwd: { type: 'string' }, model: { type: 'string' },
        timeoutSec: { type: 'integer' }, background: { type: 'boolean' }, runId: { type: 'string' },
        version: { type: 'string' }, includeInstructions: { type: 'boolean' },
        includeSkills: { type: 'array', items: { type: 'string' } },
        includeRunbooks: { type: 'array', items: { type: 'string' } },
        includeKnowledge: { type: 'array', items: { type: 'string' } },
      },
      output: textOut,
      async execute(args, exec) {
        requireBinding(exec, 'rw_studio')
        requireRemoteSandbox(exec, 'exec', { tool: 'rw_studio' })
        return { text: await studio.inspect(exec.agent?.session?.id, args, exec.signal) }
      },
    }),
    defineTool({
      name: 'rw_environment',
      // Both generations must allow switching back from an official SSH host.
      environment: 'independent',
      host: 'independent',
      description:
        'Show or explicitly switch this session execution backend. Default is dsh-remote (rw_* over the bound SSH workspace). action="official" is available only on DSH 0.2.3-alpha.4, 0.3.0-rc.1–0.3.0-rc.5, 0.4.0-alpha.1–0.4.0-alpha.3, 0.4.0-rc.1, or 0.4.0-rc.2 when the workspace is bound through the same SSH config alias registered by official Environment/exec-host; it validates the alias and workspace before recording the official selection. action="plugin" explicitly returns to dsh-remote. action="status" reads both authorities without changing them.',
      parameters: {
        action: { type: 'string', description: 'status (default), official, or plugin' },
      },
      output: textOut,
      async execute(args, exec) {
        const agent = exec && exec.agent
        const action = String(args.action || 'status').trim() || 'status'
        if (action !== 'status') {
          const choice = await switchOfficialEnvironment(agent, action)
          return { text: JSON.stringify(choice) }
        }
        return { text: JSON.stringify(officialPublicChoice(agent)) }
      },
    }),

    defineTool({
      name: 'rw_info',
      description:
        'Show the remote environment: host/user/port, connection health, current remote workspace path, active port forwards. Call this first to orient, or when an rw_* call fails to check connectivity. Note: remote context is session-scoped — a saved machine only becomes active when you explicitly rw_connect to it (issue #13).',
      parameters: {},
      output: textOut,
      async execute(_args, exec) {
        // Report THIS session's binding, not the globally active machine: the
        // two differ whenever another session is working on another host, and
        // reporting the active machine is what made this tool contradict itself.
        const b = bindingFor(exec)
        // rw_info is the orientation tool, so resolve the real platform rather
        // than reporting "detecting…" for a pool this session has not used yet.
        if (b.host) {
          try { await b.pool.detect() } catch { /* unreachable host → the ping below reports it */ }
        }
        const s = status()
        const lines = b.bound
          ? [
              `Remote host: ${b.username || '<user>'}@${b.host}:${b.port} (bound to this session's workspace)`,
              `Current remote workspace: ${toDisplayPath(b.ws, b.pool.platform)}`,
              `Local mirror: ${b.mirrorDir || '(none)'}`,
              `Connected: ${b.pool.client ? 'yes' : 'no'}`,
              `Remote shell: ${b.pool.platform === 'windows' ? (b.pool.gitBashPath ? 'Git Bash (' + b.pool.gitBashPath + ')' : 'Windows (Git Bash not found — set config.shell to a bash.exe path)') : (b.pool.platform === 'posix' ? 'native POSIX' : 'detecting…')}`,
              `Active forwards: ${s.forwards.filter((f) => f.active).length} / ${s.forwards.length} (forwards are machine-scoped)`,
              `Host key: ${isHostKeyKnown(b.host, b.port) ? 'trusted' : 'not yet trusted'} (mode=${s.hostKeyMode})`,
              '',
            ]
          : [
              `Remote host: ${s.username || '<user>'}@${s.host || '<host>'}:${s.port}${s.activeSource !== 'machine' ? ` (source: ${s.activeSource})` : ''}`,
              'Session remote context: (this session is LOCAL — no remote workspace bound)',
              `Active machine workspace: ${s.workspace || '(none — call rw_connect then rw_pick_workspace to set one)'}`,
              `Connected: ${s.connected ? 'yes' : 'no'}`,
              `Host key: ${s.hostKeyKnown ? 'trusted' : 'not yet trusted'} (mode=${s.hostKeyMode})`,
              '',
            ]
        if (b.host && b.ws) {
          try {
            const res = await b.pool.exec('echo ok', { timeoutMs: Math.min(config.commandTimeoutMs, 8000) })
            if (res.signal === 'TIMEOUT') lines.push('Ping: timeout')
            else if (res.code === 0) lines.push('Ping: OK — ' + res.stdout.replace(/\s+/g, ' ').trim())
            else lines.push('Ping: FAILED — ' + (res.stderr || res.stdout || `exit ${res.code}`).trim())
          } catch (err) {
            lines.push('Ping: FAILED — ' + friendlyMessage(err, { host: b.host, port: b.port }))
          }
        } else {
          lines.push('No host + workspace configured — call rw_connect with a host to get started.')
        }
        return { text: lines.join('\n') }
      },
    }),

    defineTool({
      name: 'rw_connect',
      description:
        'Connect SSH to a remote host for remote workspace work. Two ways (issue #48): (1) pass machineId to connect with a machine ALREADY SAVED in the registry (list them with rw_machines) — every stored setting applies: password/keychain password, privateKeyPath + passphrase, useAgent, keyboardInteractive, proxy, hostKeyMode, backend, and ~/.ssh/config aliases; or (2) pass host plus any of username/port/password/privateKeyPath/passphrase/useAgent/keyboardInteractive/hostKeyMode/backend/name. Defaults to saving the machine to the registry (save=false keeps it as a temporary connection). Once connected, call rw_pick_workspace to pick the workspace directory this session should work in. With useSshConfig=true, `host` is an ALIAS from ~/.ssh/config and every value (HostName/user/port/IdentityFile/ProxyJump) is read from that file at connect time. For a host that only accepts GSSAPI/Kerberos (issue #51), pass backend="openssh" (with useSshConfig=true) so the local ssh — which holds your kinit ticket — performs the login. A failed connection is reported as an error message — it never takes the plugin down. Rebinding (issue #67): pass machineId TOGETHER with a new host/username/port to update that saved machine in place — every workspace mirror bound to its old address is re-pointed (local content kept, no re-sync) instead of forcing new workspaces.',
      parameters: {
        host: { type: 'string', description: 'Remote host IP or hostname (or a ~/.ssh/config alias with useSshConfig=true). Required unless machineId is given.' },
        machineId: { type: 'string', description: 'Connect with a saved machine from the registry (see rw_machines): all its stored settings apply and it becomes the current machine. host/other fields are not needed — EXCEPT for rebinding (issue #67): combine machineId with a new host/username/port to update the machine in place and re-point its existing workspace mirrors.' },
        username: { type: 'string', description: 'SSH user (default from config or root)' },
        port: { type: 'integer', description: 'SSH port (default 22)' },
        password: { type: 'string', description: 'SSH password (prefer SSH key when possible)' },
        privateKeyPath: { type: 'string', description: 'Absolute private-key path' },
        passphrase: { type: 'string', description: 'Passphrase for an ENCRYPTED private key — required when the key is passphrase-protected, otherwise ssh2 cannot parse it (issue #48)' },
        useAgent: { type: 'boolean', description: 'Authenticate via the local SSH agent (SSH_AUTH_SOCK) instead of password/key' },
        keyboardInteractive: { type: 'boolean', description: 'Enable keyboard-interactive auth (OTP/动态码 prompts answered with the configured password)' },
        hostKeyMode: { type: 'string', description: 'Host-key policy for this machine: ask | strict | off (default from config)' },
        backend: { type: 'string', description: 'SSH transport backend (issue #51): "native" (default) uses the built-in ssh2 client (password / private key / agent / keyboard-interactive); "openssh" drives the LOCAL ssh command, which is the only way to reach hosts that require GSSAPI/Kerberos (log in once with kinit) and which honours the whole of ~/.ssh/config (ProxyCommand, PKCS11Provider, Match blocks). Prefer "openssh" together with useSshConfig=true so the alias and its settings stay the single source of truth.' },
        sshBinary: { type: 'string', description: 'Path (or PATH name) of the ssh executable the "openssh" backend drives — default "ssh"' },
        shell: { type: 'string', description: 'Windows remotes: the bash.exe path (or a wrapper script) to use as the remote shell, overriding auto-detection (where bash) — e.g. when auto-detect finds the WSL launcher stub, or Git Bash needs a wrapper to survive sshd. Leave empty to auto-detect.' },
        name: { type: 'string', description: 'Display name for a newly saved machine (default: the host)' },
        useSshConfig: { type: 'boolean', description: 'Treat `host` as a ~/.ssh/config Host alias; resolve host/user/port/key/proxy from that file (issue #38)' },
        save: { type: 'boolean', description: 'Save this machine to the registry and make it current (default true)' },
      },
      output: textOut,
      async execute(args) {
        // Issue #67: set by the machineId+overrides path, prepended to the
        // success line so the rebind is visible in the tool result.
        let reboundNote = ''
        store.refresh()
        const mid = String(args.machineId || '').trim()
        if (mid) {
          // Connect with an ALREADY SAVED machine (issue #48): the registry
          // record carries everything the tool schema could not re-supply —
          // keychain-backed passwords, stored passphrases, proxies, aliases.
          const i = machineIndex(mid)
          if (i < 0) throw new Error(`rw_connect: no saved machine "${mid}" — list saved machines with rw_machines`)
          // Issue #67: passing host/username/port ALONGSIDE a machineId rebinds
          // the saved machine in place — the fix for "the IP changed, do not
          // make me recreate every workspace". The record keeps its id (and
          // every credential), and each mirror bound to the old identity is
          // re-pointed so live sessions keep working against the new address.
          const prev = machines[i]
          const overrides = {}
          if (args.host !== undefined && String(args.host).trim()) overrides.host = String(args.host).trim()
          if (args.username !== undefined && String(args.username).trim()) overrides.username = String(args.username).trim()
          if (args.port !== undefined && Number(args.port)) overrides.port = Number(args.port)
          let rebound = 0
          if (Object.keys(overrides).length) {
            const next = { ...prev, ...overrides }
            try { rebound = rebindMirrors(prev, next) } catch { /* best effort */ }
            machines[i] = next
          }
          if (rebound) {
            reboundNote = `Rebound ${rebound} workspace mirror(s) from ${prev.username}@${prev.host}:${prev.port} to the new address (local content kept — no re-sync needed).\n`
          }
          saveMachines(machines, mid)
          store.currentId = mid
          ephemeral = null
          // rw_connect means "connect now": force a fresh dial even for an
          // identical target (same reconnect-probe reasoning as below).
          pool.invalidate()
          await applyActiveMachine()
        } else {
          const host = String(args.host || '').trim()
          if (!host) throw new Error('rw_connect: host is required — or pass machineId to connect with a saved machine (list them with rw_machines)')
          const useSshConfig = !!args.useSshConfig
          const user = args.username || config.username || 'root'
          const port = Number(args.port) || undefined
          const rec = {
            host,
            port: port || 22,
            username: user,
            password: args.password !== undefined ? String(args.password) : '',
          }
          // Carry ONLY the fields the caller actually passed: the upsert below
          // merges rec over the stored record, and an always-present default
          // would clobber stored values (e.g. wiping a saved privateKeyPath or passphrase).
          if (args.privateKeyPath !== undefined) rec.privateKeyPath = String(args.privateKeyPath)
          if (args.passphrase !== undefined) rec.passphrase = String(args.passphrase)
          if (args.useAgent !== undefined) rec.useAgent = !!args.useAgent
          if (args.keyboardInteractive !== undefined) rec.keyboardInteractive = !!args.keyboardInteractive
          // Group labels (host organisation): merge-only, so a partial call
          // never wipes existing labels.
          { const g = normalizeMachineGroup(args); for (const k of Object.keys(g)) rec[k] = g[k] }
          if (args.hostKeyMode) rec.hostKeyMode = String(args.hostKeyMode)
          if (args.name) rec.name = String(args.name)
          // Issue #51: pick the transport backend. `openssh` is what reaches
          // GSSAPI/Kerberos-only hosts, and with useSshConfig=true the alias is
          // handed to ssh verbatim so ~/.ssh/config stays the single source.
          if (args.backend) rec.backend = args.backend === 'openssh' ? 'openssh' : 'native'
          if (args.sshBinary !== undefined) rec.sshBinary = String(args.sshBinary)
          // Issue #206: the per-machine shell is settable at connect time too,
          // mirroring sshBinary (it is honored by both backends' detection).
          if (args.shell !== undefined) rec.shell = String(args.shell)
          // Issue #54: the per-machine `dsh web` command is settable by hand too,
          // not only by the deploy flow (the README told users to set it and the
          // settings UI offered nowhere to type it).
          if (args.webAttachCommand !== undefined) rec.webAttachCommand = String(args.webAttachCommand)
          // Issue #125: its sibling — the per-machine resident-instance
          // discover command. Undefined keeps the stored value.
          if (args.webAttachDiscoverCommand !== undefined) rec.webAttachDiscoverCommand = String(args.webAttachDiscoverCommand)
          if (useSshConfig) rec.useSshConfig = true
          // Resolve ~/.ssh/config for both alias and literal hosts so a literal
          // Host block with ProxyCommand/ProxyJump is honoured consistently (#351).
          const eff = withSshConfig(rec)
          const ct = connectTargetFor(eff)
          if (args.save !== false) {
            // Upsert into the registry and make it the current machine so the
            // settings UI and the tools always agree on who is active.
            const i = machines.findIndex((m) => m.host === rec.host && m.username === rec.username && Number(m.port) === rec.port)
            if (i >= 0) {
              const prev = machines[i]
              const prevKeychain = !!(prev.credentialBackend && prev.credentialBackend !== 'plain')
              let nextPassword = rec.password || prev.password || ''
              let nextBackend = prev.credentialBackend || 'plain'
              let nextSecretStored = prev.secretStored
              if (prevKeychain) {
                if (rec.password) {
                  const persisted = await persistPassword({
                    backend: prev.credentialBackend,
                    machineId: prev.id,
                    password: rec.password,
                    secretsDir: secretsDir(),
                    onStoreFailure: config.credentialFallback === 'plain' ? 'plain' : 'refuse',
                  })
                  if (persisted.stored === 'none') throw new Error('rw_connect: could not save the new password to the OS credential store')
                  nextBackend = persisted.credentialBackend
                  nextPassword = persisted.password
                  nextSecretStored = persisted.stored === 'secret'
                } else {
                  nextPassword = ''
                }
              }
              const updated = {
                ...prev, ...rec, useSshConfig, id: prev.id,
                // Secrets and key paths not re-supplied keep their stored values.
                password: nextPassword,
                credentialBackend: nextBackend,
                secretStored: nextSecretStored,
                privateKeyPath: rec.privateKeyPath !== undefined ? rec.privateKeyPath : (prev.privateKeyPath || ''),
                passphrase: rec.passphrase !== undefined ? rec.passphrase : (prev.passphrase || ''),
              }
              // Re-resolve the index after awaiting persistPassword(): a
              // concurrent remove or store.refresh() may have shifted machines.
              const idx = machineIndex(prev.id)
              if (idx < 0) throw codedError('REGISTRY_CONFLICT', 'Machine removed during connect', { httpStatus: 409 })
              machines[idx] = updated
              saveMachines(machines, updated.id)
              store.currentId = updated.id
            } else {
              const id = machineId()
              machines.push({ id, name: rec.name || host, privateKeyPath: '', ...rec })
              saveMachines(machines, id)
              store.currentId = id
            }
            ephemeral = null
            // rw_connect means "connect now": force a fresh dial even for an
            // identical target (setTarget alone would reuse a possibly half-open
            // cached client — same reconnect-probe reasoning as /connect).
            pool.invalidate()
            await applyActiveMachine()
          } else {
            ephemeral = { id: machineId(), name: rec.name || host, ...rec }
            // rw_connect means "connect now": force a fresh dial even for an
            // identical target (setTarget alone would reuse a possibly half-open
            // cached client — same reconnect-probe reasoning as /connect).
            pool.invalidate()
            pool.setTarget({
              // connectTargetFor: on the system-OpenSSH backend an alias machine
              // dials the alias, not the values it expands to.
              host: ct.host, port: ct.aliasNative ? 22 : (Number(eff.port) || port || 22), username: ct.aliasNative ? '' : (eff.username || user),
              password: rec.password, privateKeyPath: ct.privateKeyPath,
              // Explicit (non-undefined) values so a stale passphrase/agent flag
              // from a previous target cannot leak into this connection.
              passphrase: eff.passphrase || '',
              useAgent: !!rec.useAgent,
              keyboardInteractive: !!rec.keyboardInteractive,
              hostKeyMode: rec.hostKeyMode || baseDefaults.hostKeyMode,
              proxy: ct.proxy || undefined,
              // `eff` (not the raw request) — the ~/.ssh/config resolution is
              // what knows this host needs the system ssh backend (#351).
              backend: backendFor(eff, baseDefaults),
              sshBinary: rec.sshBinary !== undefined ? rec.sshBinary : baseDefaults.sshBinary,
              shell: rec.shell !== undefined ? rec.shell : baseDefaults.shell,
              workspace: '',
            })
            appliedMachineId = ephemeral.id || null
          }
        }
        // Shared probe tail: after either path the shared config holds the
        // effective dial identity (applyActiveMachine / setTarget wrote it).
        const effHost = config.host
        const effUser = config.username
        const effPort = Number(config.port) || 22
        try {
          const res = await pool.exec('echo ok', { timeoutMs: 8000 })
          if (res.code !== 0 && !res.stdout) {
            audit('connect', `connect ${effUser}@${effHost}:${effPort}`, res.code)
            return { text: 'connect failed: ' + connectFailureText(res, { host: effHost, timeoutMs: 8000 }) }
          }
          audit('connect', `connect ${effUser}@${effHost}:${effPort}`, 0)
          // The probe's identity is the DIAL one; on the system-OpenSSH backend
          // an ssh-config alias is dialed verbatim (no -l/-p), so that identity
          // has no user to print even though the file names one. describeConnect
          // reports the MACHINE for the sentence and leaves the dial identity to
          // the audit line above (see lib/connect-summary.js).
          const active = activeMachine()
          const summary = describeConnect({
            alias: (active && active.sshAlias) || '',
            aliasNative: !!(active && connectTargetFor(active).aliasNative),
            resolved: active ? { host: active.host, port: active.port, username: active.username } : null,
            dialHost: effHost,
            dialUser: effUser,
            dialPort: effPort,
            warnings: (active && active.sshConfigWarnings) || [],
          })
          return { text: `${reboundNote}${summary}\n\npick a workspace with rw_pick_workspace (path=<abs>).` }
        } catch (err) {
          throw new Error(friendlyMessage(err, { host: effHost, port: effPort }))
        }
      },
    }),

    defineTool({
      name: 'rw_machines',
      description:
        'List the machines saved in the registry, secrets stripped: id, name, host/port/username, auth method flags, ssh-config alias resolution, workspace, grouping labels (environment / tags / location), and which one is current. Optional filters (environment / tags / location / query) narrow the list - useful once you have many machines. Pass rw_connect(machineId=<id>) to connect with the full stored settings of a machine (issue #48).',
      parameters: {
        environment: { type: 'string', description: 'Only machines in this environment (e.g. prod, staging)' },
        location: { type: 'string', description: 'Only machines in this location (e.g. shanghai, gpu-lab)' },
        tags: { type: 'string', description: 'Only machines carrying ANY of these tags (comma or space separated)' },
        query: { type: 'string', description: 'Free-text match over name/host/user/environment/location/description/tags' },
      },
      output: textOut,
      async execute(args = {}) {
        store.refresh()
        if (!machines.length) {
          return { text: 'No saved machines yet — add one in Settings → 远程工作区, or connect with rw_connect(host=..., save defaults to true).' }
        }
        // Group filters (host organisation): a flat list stops being usable once
        // a user has a dozen machines, and picking the wrong one on a destructive
        // tool is how accidents happen.
        const filtered = filterMachinesByGroup(machines, {
          environment: args.environment, location: args.location, tags: args.tags, query: args.query,
        })
        const anyFilter = !!(args.environment || args.location || args.tags || args.query)
        if (anyFilter && !filtered.length) {
          const groups = groupSummary(machines)
          return { text: 'No machine matches that filter.' + (groups ? '\n\nAvailable groups:\n' + groups : '') }
        }
        const rows = filtered.map((m) => {
          const cur = store.currentId === m.id ? '  [CURRENT]' : ''
          const auth = []
          if (m.password || (m.credentialBackend && m.credentialBackend !== 'plain')) auth.push('password')
          if (m.privateKeyPath) auth.push(`key:${m.privateKeyPath}${m.passphrase ? ' (passphrase set)' : ''}`)
          if (m.useAgent) auth.push('agent')
          if (m.keyboardInteractive) auth.push('keyboard-interactive')
          // Issue #51: say which transport will be used — on `openssh` the
          // credentials may come entirely from ~/.ssh/config (GSSAPI/kinit), so
          // "auth: NONE" would be actively misleading there.
          const backend = withSshConfig(m).backend || baseDefaults.backend
          if (backend === 'openssh') auth.push('openssh backend (~/.ssh/config: GSSAPI/key/agent)')
          let via = ''
          if (m.useSshConfig) {
            const eff = withSshConfig(m)
            via = `  alias→${eff.username || ''}@${eff.host}:${Number(eff.port) || 22}`
          }
          const ws = m.workspace ? `  workspace=${m.workspace}` : ''
          // Grouping labels, shown inline so a wrong-host pick is visible.
          const meta = []
          if (m.environment) meta.push('env=' + m.environment)
          if (m.location) meta.push('loc=' + m.location)
          if (Array.isArray(m.tags) && m.tags.length) meta.push('tags=' + m.tags.join(','))
          if (m.description) meta.push(m.description)
          const group = meta.length ? '\n    ' + meta.join('  ') : ''
          return `- ${m.id}  "${m.name || m.host}"  [${backend}]  ${m.username || ''}@${m.host}:${Number(m.port) || 22}${via}${cur}\n    auth: ${auth.join(' + ') || 'NONE (connect will fail — add credentials)'}${ws}${group}`
        })
        const suffix = anyFilter
          ? `\n\n${rows.length} of ${machines.length} machine(s) match. connect with rw_connect(machineId=<id>).`
          : '\n\nconnect with rw_connect(machineId=<id>) to reuse a machine\'s full stored settings.'
        return { text: rows.join('\n') + suffix }
      },
    }),

    defineTool({
      name: 'rw_pick_workspace',
      description:
        'Set the remote workspace directory for this machine: verifies it exists (a directory), creates its LOCAL MIRROR (auto-push starts watching the mirror), and records it as the machine\'s workspace. Use rw_list_dir to browse first if unsure. SCOPE (issue #205): this does NOT change the current session\'s working directory — a session already bound to another workspace keeps resolving relative paths, rw_exec\'s cwd and rw_sync against ITS OWN workspace until a session is opened inside the new mirror. For parallel git worktrees: pick each worktree once, then open one session per mirror; within a single session use absolute paths or an explicit cd. Accepts POSIX (/home/dev/project) or Windows (C:\\Users\\dev\\project) paths.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote directory path, e.g. /home/dev/code/project or C:\\Users\\dev\\project' },
      },
      output: textOut,
      async execute(args, exec) {
        // Blank input is the only upfront rejection: normalizeRemotePath('')
        // returns '/', so the old `!p || p === '/'` guard actually meant "no
        // root" — but a filesystem root is a legal workspace (issue #60), and
        // its synthetic-tree risk is handled by ROOT_IGNORE in sync/search.
        // Any non-blank path, root included, is answered by the real directory
        // probe below (a missing path still fails there).
        const rawPath = String(args.path || '').trim()
        if (!rawPath) throw new Error('rw_pick_workspace: path must be an absolute directory')
        const p = normalizeRemotePath(rawPath)
        // Picking a workspace targets the machine this session is already bound
        // to when it has one. A LOCAL session deliberately falls back to the
        // active machine here: this is the setup flow that runs right after
        // rw_connect, before any mirror exists to bind to. It creates a mirror
        // rather than reading or writing remote data, so the refusal that
        // guards the other tools would make binding a first workspace
        // impossible.
        const b = bindingFor(exec)
        if (!b.host) throw new Error('rw_pick_workspace: no remote host — call rw_connect first')
        const ok = await isRemoteDir(p, b.pool)
        const shown = toDisplayPath(p, b.pool.platform)
        if (!ok) return { text: `not a directory (or missing) on ${shown}` }
        // A bound session's workspace lives in its own mirror meta, so the
        // shared active-machine workspace is only updated for the unbound flow.
        const local = ensureBoundMirror(p, b)
        if (!b.bound) persistWorkspace(p)
        startAutoPush(local)
        // Issue #68: discover the workspace's AGENTS.md / CLAUDE.md NOW — the
        // first prompt assembly can come before any rw_sync, and the mirror
        // copy must already be in place for the core instruction loader to
        // pick it up. Awaited (the scan is a handful of shallow readdirs) but
        // fully best-effort: a scan failure never fails the pick.
        try { await instructionIndex.refresh({ pool: b.pool, ws: p, mirrorDir: local, force: true }) } catch { /* best effort */ }
        // The closing hint depends on where THIS session stands (issue #63):
        // in a LOCAL session "Run rw_sync" is a dead instruction — rw_sync
        // refuses a local session — so say the mirror must be OPENED first.
        // Issue #205: a session that picks a workspace DIFFERENT from its own
        // binding must be told the pick does not rebind it — the old text
        // ("Remote workspace set to …" + "Run rw_sync") read as "paths now
        // resolve against the new pick", which is not what happens.
        const rebindNote = pickWorkspaceRebindNote(b.ws, p, (x) => toDisplayPath(x, b.pool.platform))
        return {
          text: `Remote workspace set to ${shown} on ${b.username}@${b.host}.\nLocal mirror (native workspace path): ${local}\n\n${rebindNote || pickWorkspaceNextStep(b.local)}`,
        }
      },
    }),

    defineTool({
      name: 'rw_sync',
      description:
        'Download the current remote workspace into its local mirror directory over SFTP (bounded, three-way conflict-aware). Makes the remote files visible/editable locally so the DSH native workspace / fs tools can operate on them. Conflicts (both sides modified) are reported and never overwritten; use force=true to override.',
      parameters: {
        depth: { type: 'integer', description: 'Max directory depth to mirror (default 8)' },
        maxFiles: { type: 'integer', description: 'Max files to download (default 2000)' },
        dryRun: { type: 'boolean', description: 'Compute the plan without downloading (default false)' },
        force: { type: 'boolean', description: 'Overwrite conflicting files (default false)' },
        async: { type: 'boolean', description: 'Run in the background and return a task id (default false)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireBinding(exec, 'rw_sync')
        // Remote sandbox fence: rw_sync writes remote files into the local
        // mirror in bulk (and force=true overwrites local edits), so a
        // read-only session must not reach it (same contract as rw_download / rw_push).
        requireRemoteSandbox(exec, 'write', { tool: 'rw_sync', path: b.ws })
        const p = b.ws
        const local = b.bound ? b.mirrorDir : ensureBoundMirror(p, b)
        assertDownloadHasNoSymlinks(local, local)
        mkdirSync(local, { recursive: true })
        const depth = Math.min(Math.max(Number(args.depth) || 8, 1), 16)
        const maxFiles = Math.min(Math.max(Number(args.maxFiles) || 2000, 1), 20000)
        const isIgnored = ignoreMatcher(p)
        const body = { depth, maxDepth: depth, maxFiles, dryRun: !!args.dryRun, force: !!args.force, isIgnored }
        const runSync = (taskCtx) => syncActivity.run(local, 'download', async (record) => {
          const releaseAutoPush = args.dryRun ? () => {} : await suppressAutoPush(local)
          try {
          const isCancelled = () => !!taskCtx?.cancelled
          mkdirSync(local, { recursive: true })
          let sftp
          try {
            sftp = await b.pool.sftp()
          } catch (err) {
            if (!isCancelled()) throw new Error('sftp unavailable: ' + ((err && err.message) || err))
          }
          const loaded = readSyncState(local)
          if (loaded.status !== 'ok' && loaded.status !== 'missing' && !args.force) {
            throw new Error(
              `rw_sync: sync state file (.dsh-remote-sync-state.json) is ${loaded.status} (${loaded.error}). `
              + 'Refusing to sync without conflict tracking so local edits are not silently overwritten. '
              + 'Inspect local changes, then re-run with force=true to rebuild sync state, or remove .dsh-remote-sync-state.json.',
            )
          }
          const state = loaded.state
          const { stats, nextState } = await syncTree(sftp, p, local, {
            ...body,
            state,
            maxFileBytes: config.maxFileBytes,
            getSftp: () => b.pool.sftp(),
            isCancelled,
          })
          record(stats)
          let saveWarning = ''
          if (!args.dryRun && (!stats.cancelled || stats.files)) {
            const saved = saveSyncState(local, nextState)
            if (!saved.ok) {
              saveWarning = `\n⚠ Failed to save sync state (.dsh-remote-sync-state.json): ${saved.error}. Future syncs may report false conflicts.`
              hostLog('warn', `[dsh-remote] rw_sync saveSyncState failed for ${local}: ${saved.error}`)
            }
          }
          let text = `${args.dryRun ? 'WOULD download' : 'Downloaded'} ${stats.files} file(s) from ${p} → ${local}.`
          if (stats.cancelled) text += ' CANCELLED (started downloads were allowed to finish; re-run rw_sync to continue).'
          if (stats.abortedError) text += ` ABORTED early (${stats.abortedError}; re-run rw_sync to resume incremental sync, or use rw_download for a specific file).`
          else if (stats.failed) text += ` ${stats.failed} failed.`
          if (stats.truncated || stats.files >= maxFiles) text += ` TRUNCATED (hit depth=${depth} or maxFiles=${maxFiles} cap; raise maxFiles/depth and re-run).`
          if (stats.skippedUnchanged) text += ` ${stats.skippedUnchanged} unchanged.`
          if (stats.skippedLarge) text += ` ${stats.skippedLarge} too large (over ${config.maxFileBytes} bytes).`
          if (stats.staleRemote) text += ` ${stats.staleRemote} remote entries gone (kept locally; use rw_push to mirror deletions).`
          if (stats.conflicts.length) {
            text += `\n⚠ ${stats.conflicts.length} conflict(s), NOT overwritten:`
            for (const c of stats.conflicts.slice(0, 10)) text += `\n  ${c.path} — ${c.reason}`
            if (stats.conflicts.length > 10) text += `\n  … and ${stats.conflicts.length - 10} more`
            text += '\n(use force=true to override)'
          }
          if (saveWarning) text += saveWarning
          return { text }
          } finally {
            releaseAutoPush()
          }
        }, !!args.dryRun)
        // Issue #68: a real sync can pull in (or obsolete) instruction files —
        // refresh the prompt index afterwards. Kept inside the task body so a
        // background sync refreshes when IT finishes, not when it is queued.
        const runSyncAndIndex = async (taskCtx) => {
          const r = await runSync(taskCtx)
          if (!args.dryRun && !taskCtx?.cancelled) {
            try { await instructionIndex.refresh({ pool: b.pool, ws: p, mirrorDir: local, force: true }) } catch { /* best effort */ }
          }
          return r
        }
        if (args.async) {
          const t = tasks.start('sync', `sync ${p}`, runSyncAndIndex)
          return { text: `sync started in background: taskId=${t.id} (GET /dsh-remote/task?id=${t.id} for progress)` }
        }
        return runSyncAndIndex()
      },
    }),

    defineTool({
      name: 'rw_push',
      description:
        'Upload the local mirror of the current remote workspace back to the remote host over SFTP (bounded, three-way conflict-aware). Use after editing files in the local mirror so the remote reflects your changes. Conflicts (both sides modified) are reported and never overwritten; use force=true to override.',
      parameters: {
        maxFiles: { type: 'integer', description: 'Max files to upload (default 2000)' },
        dryRun: { type: 'boolean', description: 'Compute the plan without uploading (default false)' },
        force: { type: 'boolean', description: 'Overwrite conflicting files (default false)' },
        async: { type: 'boolean', description: 'Run in the background and return a task id (default false)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireBinding(exec, 'rw_push')
        // Remote sandbox fence: rw_push overwrites remote files in bulk, so a
        // read-only session must not reach it. The upload root IS the workspace
        // root, which is why a workspace-write session passes unchanged.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_push', path: b.ws })
        const p = b.ws
        const local = b.mirrorDir || mirrorDirFor(p, b.host, b.username, b.port, b.alias)
        if (!existsSync(local)) throw new Error(`rw_push: local mirror does not exist — run rw_sync first (${local})`)
        const maxFiles = Math.min(Math.max(Number(args.maxFiles) || 2000, 1), 20000)
        const isIgnored = ignoreMatcher(p)
        const body = { maxFiles, dryRun: !!args.dryRun, force: !!args.force, isIgnored }
        const runPush = (taskCtx) => syncActivity.run(local, 'upload', async (record) => {
          const isCancelled = () => !!taskCtx?.cancelled
          let sftp
          try {
            sftp = await b.pool.sftp()
          } catch (err) {
            if (!isCancelled()) throw new Error('sftp unavailable: ' + ((err && err.message) || err))
          }
          const loaded = readSyncState(local)
          if (loaded.status !== 'ok' && loaded.status !== 'missing' && !args.force) {
            throw new Error(
              `rw_push: sync state file (.dsh-remote-sync-state.json) is ${loaded.status} (${loaded.error}). `
              + 'Refusing to push without conflict tracking so remote edits are not silently overwritten. '
              + 'Inspect remote changes, then re-run with force=true to rebuild sync state, or remove .dsh-remote-sync-state.json.',
            )
          }
          const state = loaded.state
          try {
            const { stats, nextState } = await pushTree(sftp, local, p, { ...body, state, maxFileBytes: config.maxFileBytes, isCancelled })
            record(stats)
            let saveWarning = ''
            if (!args.dryRun && (!stats.cancelled || stats.files)) {
              const saved = saveSyncState(local, nextState)
              if (!saved.ok) {
                saveWarning = `\n⚠ Failed to save sync state (.dsh-remote-sync-state.json): ${saved.error}. Future pushes may report false conflicts.`
                hostLog('warn', `[dsh-remote] rw_push saveSyncState failed for ${local}: ${saved.error}`)
              }
            }
            let text = `${args.dryRun ? 'WOULD upload' : 'Uploaded'} ${stats.files} file(s) from ${local} → ${p}.`
            if (stats.failed) text += ` ${stats.failed} failed.`
            if (stats.cancelled) text += ' CANCELLED (started uploads were allowed to finish; re-run rw_push to continue).'
            if (stats.truncated || stats.files >= maxFiles) text += ` TRUNCATED (hit maxFiles=${maxFiles} cap; raise maxFiles and re-run).`
            if (stats.skippedUnchanged) text += ` ${stats.skippedUnchanged} unchanged.`
            if (stats.skippedLarge) text += ` ${stats.skippedLarge} too large (over ${config.maxFileBytes} bytes).`
            if (stats.staleLocal) text += ` ${stats.staleLocal} local entries gone remotely (kept remotely; use rw_remove to mirror deletions).`
            if (stats.conflicts.length) {
              text += `\n⚠ ${stats.conflicts.length} conflict(s), NOT overwritten:`
              for (const c of stats.conflicts.slice(0, 10)) text += `\n  ${c.path} — ${c.reason}`
              if (stats.conflicts.length > 10) text += `\n  … and ${stats.conflicts.length - 10} more`
              text += '\n(use force=true to override)'
            }
            if (saveWarning) text += saveWarning
            return { text }
          } finally {
            // Sync AND async tasks share this body: invalidate only after the
            // actual push settles (partial uploads may have changed the remote).
            if (!args.dryRun && remoteSkills) remoteSkills.invalidate()
          }
        }, !!args.dryRun)
        if (args.async) {
          const t = tasks.start('push', `push ${p}`, runPush)
          return { text: `push started in background: taskId=${t.id} (GET /dsh-remote/task?id=${t.id} for progress)` }
        }
        return runPush()
      },
    }),

    defineTool({
      name: 'rw_list_dir',
      description:
        'List a remote directory (or a single file) via SSH. Path is absolute; accepts Windows paths like C:\\Users\\dev\\project on Git Bash remotes. If omitted, lists the current remote workspace. Shows type, size, mtime.',
      parameters: {
        path: { type: 'string', description: 'Absolute remote path (default: current remote workspace)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireBinding(exec, 'rw_list_dir')
        const p = args.path ? resolveRemoteArg(b, args.path) : b.ws
        if (!p) throw new Error('rw_list_dir: no path and no remote workspace set')
        let list
        try {
          const sftp = await b.pool.sftp()
          list = await sftp.readdir(p)
        } catch (err) {
          throw new Error('rw_list_dir: ' + ((err && err.message) || err))
        }
        const fmtMtime = (t) => {
          if (!t) return '?'
          const d = new Date(t * 1000)
          const pad = (n) => String(n).padStart(2, '0')
          return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
        }
        const lines = list
          .filter((e) => String(e.filename) !== '.' && String(e.filename) !== '..')
          .map((e) => {
            const a = e.attrs || {}
            const type = a.isDirectory && a.isDirectory() ? 'd' : (a.isSymbolicLink && a.isSymbolicLink() ? 'l' : '-')
            const size = typeof a.size === 'number' ? String(a.size) : '?'
            return `${type} ${size.padStart(10)} ${fmtMtime(a.mtime).padEnd(17)} ${String(e.filename)}`
          })
        return { text: lines.length ? lines.join('\n') : '(empty directory)' }
      },
    }),

    defineTool({
      name: 'rw_stat',
      description:
        'Show detailed stat of a remote file or directory: type, size, mtime, mode (SFTP attrs). Use to verify a remote path exists or to compare files.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote path' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_stat')
        const p = resolveRemoteArg(b, args.path)
        if (!p) throw new Error('rw_stat: path is required')
        const sftp = await b.pool.sftp()
        let st
        try {
          st = await sftp.stat(p)
        } catch (err) {
          throw new Error('rw_stat: not found or unreadable: ' + ((err && err.message) || err))
        }
        const type = st.isDirectory && st.isDirectory() ? 'directory' : (st.isSymbolicLink && st.isSymbolicLink() ? 'symlink' : 'file')
        const lines = [
          `path: ${p}`,
          `type: ${type}`,
          `size: ${st.size} bytes`,
          `mtime: ${new Date(st.mtime * 1000).toISOString()}`,
          `mode: ${typeof st.mode === 'number' ? st.mode.toString(8) : '?'}`,
        ]
        return { text: lines.join('\n') }
      },
    }),

    defineTool({
      name: 'rw_read_file',
      description:
        'Read a text file on the remote host with line numbers. Supports paging with startLine/endLine. Encodings are auto-detected (UTF-8, UTF-8 BOM, GBK, GB18030, UTF-16 LE/BE); pass encoding to override. Path is absolute.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote file path' },
        startLine: { type: 'integer', description: '1-based first line (default 1)' },
        endLine: { type: 'integer', description: '1-based last line (inclusive)' },
        maxLines: { type: 'integer', description: 'Max lines (default 2000)' },
        encoding: { type: 'string', description: 'Explicit encoding override (utf-8, gbk, gb18030, utf-16le, utf-16be, ...); omit to auto-detect' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_read_file')
        const p = resolveRemoteArg(b, args.path)
        if (!p) throw new Error('rw_read_file: path is required')
        const maxLines = Math.min(Math.max(Number(args.maxLines) || 2000, 1), 10000)
        let from = Math.max(Number(args.startLine) || 1, 1)
        let to = Number(args.endLine) || 0
        if (!to || to - from + 1 > maxLines) to = from + maxLines - 1
        const sftp = await b.pool.sftp()
        let st
        try { st = await sftp.stat(p) } catch (err) { throw new Error('rw_read_file: ' + ((err && err.message) || err)) }
        if (config.maxFileBytes > 0 && st.size > config.maxFileBytes) {
          throw new Error(`rw_read_file: file is ${st.size} bytes (over ${config.maxFileBytes} cap); use rw_download or rw_exec to read it`)
        }
        let buf
        try {
          buf = await sftp.readFile(p)
        } catch (err) {
          throw new Error('rw_read_file: ' + ((err && err.message) || err))
        }
        const decoded = readTextBuffer(buf, {
          explicitEncoding: explicitToolEncoding(args.encoding) || (!isAutoEncoding(config.encoding) ? config.encoding : undefined),
          fallbackEncoding: config.encoding,
        })
        // Issue #457: the newline style is invisible in the text below, and
        // rw_edit used to match the RAW bytes, so a match copied out of this
        // view could never hit a CRLF file. Show LF text (so what the model
        // copies is what rw_edit matches) and state the real style (and legacy
        // encoding, if any) in the footer instead of hiding it.
        const { eol } = detectTextMeta(decoded.text)
        const meta = { eol, bom: decoded.bom, encoding: decoded.encoding }
        const content = decoded.text.replace(/\r\n/g, '\n')
        const allLines = content.split('\n')
        const page = allLines.slice(from - 1, to)
        const numbered = page.map((l, i) => `${String(from + i).padStart(6)}\t${l}`).join('\n').replace(/\s+$/, '')
        let text = numbered === '' ? '(empty or out of range)' : numbered
        if (!args.endLine) text += '\n(shown up to ' + maxLines + ' lines; use startLine/endLine to page)'
        text += '\n(stored with ' + describeTextMeta(meta) + '; shown as LF, BOM not displayed)'
        if (decoded.decodeLossy) {
          text += `\n(warning: bytes are not valid ${encodingLabel(decoded.encoding)}; invalid sequences were replaced)`
        }
        return { text }
      },
    }),

    defineTool({
      name: 'rw_write_file',
      description:
        'Write text to a file on the remote host (creating parent directories if needed). Path is absolute. Use this to create or overwrite a remote file directly, instead of round-tripping through a local mirror.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote file path' },
        content: { type: 'string', required: true, description: 'File content to write (overwrites existing file)' },
        mkdir: { type: 'boolean', description: 'Create missing parent directories (default true)' },
        encoding: { type: 'string', description: 'Explicit encoding (utf-8, utf-8-bom, gbk, gb18030, utf-16le, utf-16be, ...). Omit to keep the existing file encoding (auto-detected) or UTF-8 for new files' },
      },
      output: changeOutput,
      presentResult: presentFileChange,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_write_file')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_write_file', path: String(args.path || '') })
        const p = resolveRemoteArg(b, args.path)
        if (!p || p === '/') throw new Error('rw_write_file: a file path is required')
        const content = String(args.content == null ? '' : args.content)
        const sftp = await b.pool.sftp()
        const before = await captureRemoteFile(sftp, p)
        let target = await resolveRemoteWriteEncoding({
          sftp, target: p, snapshot: before,
          explicitEncoding: explicitToolEncoding(args.encoding), fallbackEncoding: config.encoding,
        })
        target = keepExistingUtf8Bom(target, before.bytes)
        const encoded = encodeToolContent(content, target)
        const buf = encoded.bytes
        if (args.mkdir !== false) await mkdirRemoteDirs(sftp, remoteDirname(p))
        await atomicRemoteWrite(sftp, before, buf)
        const bytes = buf.byteLength
        audit('write_file', `write ${p} (${bytes}B)`, 0, b)
        const oldText = before.bytes == null ? before.bytes : readTextBuffer(before.bytes, {
          explicitEncoding: !isAutoEncoding(config.encoding) ? config.encoding : undefined,
          fallbackEncoding: config.encoding,
        }).text
        return { ok: true, bytes, change: fileChange(p, 'write', oldText, content), text: `wrote ${bytes} bytes to ${p}` }
      },
    }),

    defineTool({
      name: 'rw_edit',
      description:
        'Edit a remote text file by replacing literal text (read-modify-write with an mtime optimistic lock: aborts if the file changed on the remote between read and write). Path is absolute. Accepts the aliases old_string/new_string (and file_path for path), matching the host edit tool, so either spelling works.',
      parameters: {
        // `path`/`old`/`new` also accept the host edit tool's spellings
        // (file_path/old_string/new_string): models habitually use those, and a
        // schema-level `required` on only one spelling rejects the other before
        // execute() ever runs. So NONE of them is declared required here — the
        // resolver below enforces "path + old + new" and reports which spelling
        // to pass. Keep this in sync: adding `required: true` back to any of
        // these silently breaks its alias.
        path: { type: 'string', description: 'Absolute remote file path (alias: file_path)' },
        old: { type: 'string', description: 'Literal text to replace (must appear exactly once unless count is given). Alias: old_string' },
        new: { type: 'string', description: 'Replacement text; an empty string deletes the old text. Alias: new_string' },
        old_string: { type: 'string', description: 'Alias of old (same meaning)' },
        new_string: { type: 'string', description: 'Alias of new (same meaning)' },
        file_path: { type: 'string', description: 'Alias of path (same meaning)' },
        count: { type: 'integer', description: 'How many occurrences to replace (default: error if the text appears more than once)' },
        encoding: { type: 'string', description: 'Explicit encoding override (utf-8, gbk, gb18030, utf-16le, utf-16be, ...); omit to auto-detect and preserve the file encoding' },
      },
      output: changeOutput,
      presentResult: presentFileChange,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_edit')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_edit', path: String(args.path || args.file_path || '') })
        // Presence must be checked on the RAW argument, not on the resolved
        // path: resolveRemoteArg falls back to the workspace root for an empty
        // string, so `!p` would never fire and a pathless rw_edit would silently
        // target the workspace root. (That is why `path` cannot simply lose its
        // schema `required` without this check replacing it.)
        const rawPath = args.path ?? args.file_path
        if (rawPath == null || String(rawPath).trim() === '') {
          throw new Error('rw_edit: a file path is required — pass path (alias: file_path)')
        }
        const p = resolveRemoteArg(b, rawPath)
        if (!p || p === '/') throw new Error('rw_edit: a file path is required — pass path (alias: file_path)')
        const oldRaw = args.old ?? args.old_string
        const newRaw = args.new ?? args.new_string
        if (oldRaw == null) throw new Error('rw_edit: old text is required — pass old (alias: old_string)')
        if (newRaw == null) throw new Error('rw_edit: replacement text is required — pass new (alias: new_string); use an empty string to delete the old text')
        const oldS = String(oldRaw)
        const newS = String(newRaw)
        if (oldS === '') throw new Error('rw_edit: old text must not be empty')
        const sftp = await b.pool.sftp()
        const before = await captureRemoteFile(sftp, p, { read: true, maxReadBytes: config.maxFileBytes })
        if (!before.stat) throw new Error('rw_edit: file not found')
        if (config.maxFileBytes > 0 && before.stat.size > config.maxFileBytes) throw new Error('rw_edit: file exceeds maxFileBytes')
        const buf = before.bytes
        const explicit = explicitToolEncoding(args.encoding)
        const decoded = readTextBuffer(buf, {
          explicitEncoding: explicit || (!isAutoEncoding(config.encoding) ? config.encoding : undefined),
          fallbackEncoding: config.encoding,
        })
        const content = decoded.text
        const count = args.count == null ? 0 : Math.max(Number(args.count) || 1, 1)
        const plan = planLiteralReplacement(content, oldS, newS, { count })
        if (!plan.ok) {
          // Issue #457: name the file's line-ending style instead of a bare
          // "old text not found". Matching no longer depends on CRLF vs LF, so
          // this really is a content mismatch — saying so stops the model from
          // re-probing the file with rw_exec to rediscover the newline style.
          if (plan.reason === 'ambiguous') {
            throw new Error(`rw_edit: "old" appears ${plan.hits} times in ${p} — pass count=<n> to pick how many to replace`)
          }
          const meta = { eol: plan.eol, bom: decoded.bom, encoding: decoded.encoding }
          throw new Error(`rw_edit: old text not found in ${p} — stored with ${describeTextMeta(meta)}; matching already ignores CRLF vs LF, so the text itself differs`)
        }
        const out = plan.out
        let target = await resolveRemoteWriteEncoding({
          sftp, target: p, snapshot: before,
          explicitEncoding: explicit, fallbackEncoding: config.encoding,
        })
        target = keepExistingUtf8Bom(target, before.bytes)
        const encoded = encodeToolContent(out, target)
        await atomicRemoteWrite(sftp, before, encoded.bytes)
        audit('edit', `edit ${p} (${plan.replaced} occurrence(s))`, 0, b)
        return { ok: true, bytes: encoded.bytes.byteLength, change: fileChange(p, 'edit', content, out), text: `edited ${p}: replaced ${plan.replaced} occurrence(s)` }
      },
    }),

    defineTool({
      name: 'rw_append',
      description:
        'Append text to a remote file (creates it when missing). Path is absolute.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote file path' },
        content: { type: 'string', required: true, description: 'Text to append' },
        encoding: { type: 'string', description: 'Explicit encoding override (utf-8, gbk, gb18030, utf-16le, utf-16be, ...); omit to auto-detect and preserve the file encoding' },
      },
      output: changeOutput,
      presentResult: presentFileChange,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_append')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_append', path: String(args.path || '') })
        const p = resolveRemoteArg(b, args.path)
        if (!p || p === '/') throw new Error('rw_append: a file path is required')
        const sftp = await b.pool.sftp()
        const before = await captureRemoteFile(sftp, p, { read: true, maxReadBytes: config.maxFileBytes })
        let target = await resolveRemoteWriteEncoding({
          sftp, target: p, snapshot: before,
          explicitEncoding: explicitToolEncoding(args.encoding), fallbackEncoding: config.encoding,
        })
        target = keepExistingUtf8Bom(target, before.bytes)
        let existing = ''
        if (before.bytes && before.bytes.length) {
          existing = readTextBuffer(before.bytes, {
            explicitEncoding: target.encoding, fallbackEncoding: config.encoding,
          }).text
        }
        const content = existing + String(args.content ?? '')
        const encoded = encodeToolContent(content, target)
        await atomicRemoteWrite(sftp, before, encoded.bytes)
        const bytes = encoded.bytes.byteLength
        audit('append', `append ${p}`, 0, b)
        return { ok: true, bytes, change: fileChange(p, 'append', before.bytes === null ? null : existing, content), text: `appended to ${p} (now ${bytes} bytes)` }
      },
    }),

    defineTool({
      name: 'rw_mkdir',
      description:
        'Create a remote directory (mkdir -p semantics, all levels). Path is absolute.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote directory path' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_mkdir')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_mkdir', path: String(args.path || '') })
        const p = resolveRemoteArg(b, args.path)
        if (!p || p === '/') throw new Error('rw_mkdir: a directory path is required')
        const sftp = await b.pool.sftp()
        await mkdirRemoteDirs(sftp, p)
        audit('mkdir', `mkdir ${p}`, 0, b)
        return { text: `created ${p}` }
      },
    }),

    defineTool({
      name: 'rw_remove',
      description:
        'Delete a remote file or symbolic link. recursive=true removes a directory tree (bounded). Path is absolute. This is destructive — the agent should confirm intent before calling.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote path to delete' },
        recursive: { type: 'boolean', description: 'Recursively delete a directory (default false)' },
      },
      output: okOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_remove')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_remove', path: String(args.path || '') })
        const p = resolveRemoteArg(b, args.path)
        if (!p || p === '/') throw new Error('rw_remove: a path is required')
        const sftp = await b.pool.sftp()
        const st = await sftp.lstat(p).catch(error => { if (missingRemoteFile(error)) return null; throw error })
        if (!st) return { ok: false, text: `not found: ${p}` }
        if (st.isDirectory?.()) {
          if (!args.recursive) throw new Error(`rw_remove: ${p} is a directory — pass recursive=true to delete its tree`)
          const result = await removeRemoteTree(sftp, p)
          if (result.error) {
            audit('remove', result.error, 1, b)
            return { ok: false, text: result.error }
          }
          audit('remove', `remove -r ${p}`, 0, b)
          return { ok: true, text: `removed ${result.removed} entries under ${p}` }
        }
        await sftp.unlink(p)
        audit('remove', `remove ${p}`, 0, b)
        return { ok: true, text: `removed ${p}` }
      },
    }),

    defineTool({
      name: 'rw_move',
      description:
        'Rename or move a remote file/directory (SFTP rename, same filesystem). Paths are absolute.',
      parameters: {
        path: { type: 'string', required: true, description: 'Current absolute remote path' },
        dest: { type: 'string', required: true, description: 'Destination absolute remote path' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_move')
        // Remote sandbox fence: BOTH ends of a rename need this session's
        // permission. Fencing only the source let a workspace-write session move
        // a file it may legitimately create to any path on the host —
        // mkdirRemoteDirs + sftp.rename then ran on an unchecked destination.
        // (The old `args.source` fallback never fired: the parameter is `path`.)
        for (const side of [args.path, args.dest]) {
          requireRemoteSandbox(exec, 'write', { tool: 'rw_move', path: String(side == null ? '' : side) })
        }
        const p = resolveRemoteArg(b, args.path)
        const d = resolveRemoteArg(b, args.dest)
        if (!p || !d || p === '/') throw new Error('rw_move: both path and dest are required')
        const sftp = await b.pool.sftp()
        await mkdirRemoteDirs(sftp, remoteDirname(d))
        await sftp.rename(p, d)
        audit('move', `move ${p} → ${d}`, 0, b)
        return { text: `moved ${p} → ${d}` }
      },
    }),

    defineTool({
      name: 'rw_exec',
      description:
        'Run a shell command on the remote host. Use for anything that is not reading a file (build, test, grep, etc). Output is capped. Runs in the current remote workspace by default; pass cwd to run elsewhere. On POSIX remotes, rw_exec automatically inherits the user\'s interactive login shell PATH (~/.profile, ~/.bashrc, ~/.zshrc) so tools like conda, uv, python, pip, nvm and cargo are on PATH; however, commands still run non-interactively so shell functions/aliases (e.g. `conda activate`, `nvm use`) are not auto-loaded — prefer `conda run -n <env> ...` or explicitly sourcing the init script, and never assume a tool is not installed solely because a shell function or alias is missing. pty=true helps interactive commands (sudo prompts, REPLs); env sets environment variables. timeoutMs (1000-600000) overrides the machine-wide commandTimeoutMs for this call only. A command that outlives its timeout is MOVED TO A BACKGROUND JOB instead of being killed (pass promoteOnTimeout=false to kill it instead); run_in_background=true returns immediately with a job id. Background jobs are read with job_output and stopped with job_kill.',
      parameters: {
        command: { type: 'string', required: true, description: 'Shell command (run on the remote host)' },
        cwd: { type: 'string', description: 'Working directory for the command (default: the current remote workspace)' },
        pty: { type: 'boolean', description: 'Allocate a pseudo-terminal (interactive commands, default false)' },
        env: { type: 'object', additionalProperties: true, description: 'Extra environment variables (string values)' },
        timeoutMs: { type: 'integer', description: 'Timeout for THIS call in milliseconds (clamped to 1000-600000; default: the commandTimeoutMs config)' },
        run_in_background: { type: 'boolean', description: 'Return a job id immediately and let the command run in the background (read it with job_output, stop it with job_kill)' },
        promoteOnTimeout: { type: 'boolean', description: 'When the command outlives its timeout, move it to a background job instead of killing it (default true; needs the core jobs service)' },
      },
      output: execOut,
      async execute(args, exec) {
        const startedAt = Date.now()
        const b = requireBinding(exec, 'rw_exec')
        // Remote sandbox fence: commands change remote state.
        requireRemoteSandbox(exec, 'exec', { tool: 'rw_exec' })
        const cmd = String(args.command || '')
        if (!cmd) throw new Error('rw_exec: command is required')
        const ws = b.ws
        const cwd = args.cwd ? resolveRemoteArg(b, args.cwd) : (ws || '')
        const output = (text, result, jobId) => {
          const signal = result && result.signal
          const code = result && result.code
          const status = jobId ? 'background' : signal === 'ABORTED' ? 'stopped' : signal === 'TIMEOUT' ? 'timeout'
            : Number.isInteger(code) ? (code === 0 && !signal ? 'completed' : 'failed') : 'unknown'
          return { text, execution: {
            kind: 'dsh-remote.exec', version: 1, status, host: String(b.host || ''), cwd: String(cwd),
            durationMs: Math.max(0, Date.now() - startedAt),
            ...(Number.isInteger(code) ? { code } : {}), ...(signal ? { signal: String(signal) } : {}), ...(jobId ? { jobId: String(jobId) } : {}),
          } }
        }
        let full = cmd
        // Detect before choosing cwd/PATH wrapping: a per-machine pool starts
        // undetected, and reading `platform` first would skip Git Bash path
        // rewrites on Windows or interactive PATH inheritance on POSIX (#592).
        // detect() is cached and idempotent, so this costs one probe per pool.
        if (typeof b.pool.detect === 'function') {
          try { await b.pool.detect() } catch { /* probe failed → fall through to the POSIX form */ }
        }
        if (cwd) {
          const isOpenSshPersistentPs = !!(b.pool.platform === 'windows' && b.pool.config && b.pool.config.persistentPowerShell && isSystemOpenSshBackend(b.pool.config))
          full = wrapRemoteExecCwd(cmd, cwd, {
            platform: b.pool.platform,
            gitBashPath: b.pool.gitBashPath,
            defaultShell: b.pool.defaultShell,
            persistentPowerShell: isOpenSshPersistentPs,
          })
        }
        // Issue #592: inherit the remote user's interactive login shell PATH on
        // POSIX hosts so user-installed tools initialized in ~/.bashrc / ~/.zshrc
        // (conda, mamba, uv, nvm, cargo, etc.) are found by rw_exec.
        if (b.pool.platform === 'posix' && typeof b.pool.detectUserPath === 'function' && !(args.env && Object.prototype.hasOwnProperty.call(args.env, 'PATH'))) {
          try {
            const probed = await b.pool.detectUserPath()
            if (probed && probed.path) {
              full = wrapRemoteExecPath(full, probed.path, {
                platform: b.pool.platform,
                remoteShell: probed.shell,
                env: args.env,
              })
            }
          } catch { /* best-effort: never fail rw_exec if the PATH probe fails */ }
        }
        // Issue #70: a per-call override, clamped, and the value we report is
        // the one we actually applied (never the config value behind an
        // override's back).
        const timeoutMs = resolveExecTimeout(args.timeoutMs, config.commandTimeoutMs)
        const registry = jobRegistry()
        const owner = exec && exec.agent ? exec.agent.id : undefined
        const promote = registry !== null && args.promoteOnTimeout !== false
        try {
          if (args.run_in_background) {
            if (!registry) {
              throw new Error('rw_exec: run_in_background needs the DSH jobs service, which this composition does not provide')
            }
            // A background job needs its OWN deadline, or nothing would ever
            // stop a runaway command. `timeoutMs` becomes that deadline here
            // (unlike the promote path, where it only bounds the caller's wait).
            const job = startExecJob(registry, { pool: b.pool, command: full, label: cmd, owner, jobDeadlineMs: timeoutMs, pty: args.pty, env: args.env })
            audit('exec-background', cmd, 0, b)
            return output(`started in the background: jobId=${job.id}\n`
                + `Read its output with job_output (job_id="${job.id}"); stop it with job_kill.\n`
                + `(the job is killed if it outlives ${timeoutMs}ms)`, null, job.id)
          }
          if (promote) {
            const r = await execWithOptionalPromotion({
              registry, pool: b.pool, command: full, label: cmd, owner, timeoutMs,
              pty: args.pty, env: args.env, signal: exec && exec.signal, formatResult: formatExecResult,
            })
            audit('exec', cmd, r.result ? r.result.code : 0, b)
            return output(r.text, r.result, r.promoted ? r.jobId : undefined)
          }
          const res = await b.pool.exec(full, { timeoutMs, pty: !!args.pty, env: args.env, signal: exec && exec.signal })
          audit('exec', cmd, res.code, b)
          return output(formatExecResult(res, { timeoutMs }), res)
        } catch (err) {
          throw new Error(friendlyMessage(err, { host: b.host, port: b.port }))
        }
      },
    }),

    defineTool({
      name: 'rw_search',
      description:
        'Search remote files for a pattern. POSIX remotes try `rg` then `grep -R` first; Windows and fallbacks use a portable SFTP walk. Honors ignore rules. Returns matching file:line rows; output is capped. Search is bounded (maxEntries/maxDurationMs) and can be cancelled: on a very large tree it returns partial results marked TRUNCATED instead of running indefinitely.',
      // A cooperative budget for @deepseek-ai/dsh-tool-call-timeout-policy.
      // Only useful together with the cancellation support below: the policy can
      // only *ask* a tool to stop, so a tool that ignores exec.signal would keep
      // the caller waiting (issue #44).
      timeoutMs: config.searchTimeoutMs,
      parameters: {
        pattern: { type: 'string', required: true, description: 'Pattern to search for (extended regex)' },
        path: { type: 'string', description: 'Directory to search (default: current remote workspace)' },
        glob: { type: 'string', description: 'Only files whose NAME matches this glob, e.g. *.ts (optional)' },
        ignoreCase: { type: 'boolean', description: 'Case-insensitive search (default true)' },
        contextLines: { type: 'integer', description: 'Lines of context around each match (default 0)' },
        maxMatches: { type: 'integer', description: 'Max matches to return (default 500)' },
        maxEntries: { type: 'integer', description: 'Stop after scanning this many files (default 50000)' },
        maxDurationMs: { type: 'integer', description: 'Stop after this many ms and return partial results (default 60000)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireBinding(exec, 'rw_search')
        const pattern = String(args.pattern || '')
        if (!pattern) throw new Error('rw_search: pattern is required')
        const ws = b.ws
        const dir = args.path ? resolveRemoteArg(b, args.path) : (ws || '')
        if (!dir) throw new Error('rw_search: no path and no remote workspace set')
        let regex
        try {
          regex = new RegExp(pattern, args.ignoreCase === false ? '' : 'i')
        } catch (err) {
          throw new Error('rw_search: bad pattern: ' + ((err && err.message) || err))
        }
        const maxMatches = Math.min(Math.max(Number(args.maxMatches) || 500, 1), 2000)
        // Budgets. The SFTP walk had NO entry/duration cap before, so a search
        // over a home directory could run for hours while the turn stayed
        // `running` and cancel/steer did nothing (issue #44).
        const maxFiles = Math.min(Math.max(Number(args.maxEntries) || config.searchMaxEntries, 1), 500000)
        const maxDurationMs = Math.min(Math.max(Number(args.maxDurationMs) || config.searchTimeoutMs, 1000), 600000)
        const ignorePatterns = searchIgnorePatterns(dir)
        const matcher = compileIgnore(ignorePatterns)
        const { matches, scanned, truncated, cancelled } = await searchRemote(b.pool, dir, {
          pattern,
          regex,
          glob: args.glob,
          ignoreCase: args.ignoreCase !== false,
          contextLines: Math.min(Math.max(Number(args.contextLines) || 0, 0), 10),
          maxMatches,
          maxFiles,
          maxDurationMs,
          signal: exec.signal,
          maxScanBytes: Math.min(config.maxFileBytes || 1024 * 1024, 1024 * 1024),
          isIgnored: (name, isDir) => matcher(name, isDir),
          // The raw patterns, not the compiled matcher: the POSIX fast path
          // (rg/grep) needs flags derived from the same rule list.
          ignorePatterns,
          timeoutMs: Math.min(config.commandTimeoutMs, maxDurationMs),
          explicitEncoding: !isAutoEncoding(config.encoding) ? config.encoding : undefined,
          fallbackEncoding: config.encoding,
        })
        const note = cancelled
          ? `, CANCELLED after ${scanned} files scanned`
          : truncated
            ? ', TRUNCATED'
            : ''
        if (!matches.length) {
          return { text: `no matches for /${pattern}/ in ${dir} (${scanned} files scanned${note})` }
        }
        let text = matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n')
        text += `\n(${matches.length} match(es), ${scanned} files scanned${note})`
        return { text: truncate(text, config.maxOutputChars) }
      },
    }),

    defineTool({
      name: 'rw_download',
      description:
        'Download a single remote file over SFTP into the local mirror of the current workspace. Use when you need the actual file content locally, not just its text. Streams to disk (fastGet). The destination must stay inside that mirror, and the session sandbox must allow a write.',
      parameters: {
        path: { type: 'string', required: true, description: 'Absolute remote file path' },
        localPath: { type: 'string', description: 'Destination INSIDE the workspace mirror (default: the mirror path that preserves the remote relative path). Paths outside the mirror are refused.' },
      },
      output: okOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_download')
        // Landing a file on THIS machine is a state change the session's
        // sandbox must have a say over: read-only refuses it outright, and
        // workspace-write keeps the remote source inside the workspace.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_download', path: String(args.path || '') })
        const p = resolveRemoteArg(b, args.path)
        if (!p || p === '/') throw new Error('rw_download: a remote file path is required')
        const ws = b.ws
        const base = b.mirrorDir || (ws ? mirrorDirFor(ws, b.host, b.username, b.port, b.alias) : '')
        if (!ws || !base) throw new Error('rw_download: no remote workspace set — downloads land inside the local mirror of the workspace')
        // Both destination forms resolve inside the mirror with the same
        // grammar-aware mapping + symlink guard the HTTP download route applies
        // (routes-fs.js op=download): an unchecked local path can no longer
        // write outside the mirror or through a symlinked target.
        const local = args.localPath
          ? mirrorConstrainLocalTarget(base, String(args.localPath))
          : mirrorDownloadTarget(base, ws, p)
        assertDownloadHasNoSymlinks(base, local)
        if (!b.bound && ensureBoundMirror(ws, b) !== base) {
          throw new Error('rw_download: local mirror changed while preparing the download — retry')
        }
        mkdirSync(path.dirname(local), { recursive: true })
        const sftp = await b.pool.sftp()
        const st = await sftp.stat(p).catch(() => null)
        if (config.maxFileBytes > 0 && st && st.size > config.maxFileBytes) {
          throw new Error(`rw_download: file is ${st.size} bytes (over ${config.maxFileBytes} cap)`)
        }
        await sftp.fastGet(p, local)
        const bytes = existsSync(local) ? statSync(local).size : 0
        audit('download', `download ${p} → ${local}`, 0, b)
        return { ok: true, bytes, text: `downloaded ${bytes} bytes from ${p} → ${local}` }
      },
    }),

    defineTool({
      name: 'rw_upload',
      description:
        'Upload a local regular file over SFTP to a path on the remote host (creating parent directories if needed). Symbolic links are refused. Under workspace-write the local source must stay inside the workspace mirror; danger-full-access allows regular files outside the mirror.',
      parameters: {
        localPath: { type: 'string', required: true, description: 'Absolute local file path (must be inside the workspace mirror under workspace-write; symlinks are refused)' },
        path: { type: 'string', required: true, description: 'Absolute remote destination path' },
      },
      output: okOut,
      async execute(args, exec) {
        const b = requireMachine(exec, 'rw_upload')
        // Remote sandbox fence: a write must be permitted by this session's resolved mode.
        requireRemoteSandbox(exec, 'write', { tool: 'rw_upload', path: String(args.path || '') })
        const rp = resolveRemoteArg(b, args.path)
        const lp = String(args.localPath || '')
        if (!rp || rp === '/' || !lp) throw new Error('rw_upload: both localPath and a remote path are required')
        const mode = sandboxModeFor(exec)
        let local = lp
        if (mode !== 'danger-full-access') {
          const ws = b.ws
          const base = b.mirrorDir || (ws ? mirrorDirFor(ws, b.host, b.username, b.port, b.alias) : '')
          if (!ws || !base) {
            const err = remoteSandboxDenial({
              mode,
              subject: 'operation',
              reason: `${mode} only permits uploading local files inside a bound workspace mirror`,
            })
            err.message = `rw_upload: ${err.message}`
            throw err
          }
          try {
            local = mirrorConstrainLocalTarget(base, lp)
          } catch {
            const err = remoteSandboxDenial({
              mode,
              subject: 'operation',
              reason: `${mode} only permits uploading local files inside the workspace mirror (${base})`,
            })
            err.message = `rw_upload: ${err.message}`
            throw err
          }
          assertDownloadHasNoSymlinks(base, local)
        }
        const st = lstatSync(local, { throwIfNoEntry: false })
        if (!st) throw new Error(`rw_upload: local file not found: ${lp}`)
        if (st.isSymbolicLink()) throw new Error(`rw_upload: refusing to upload a symbolic link: ${lp}`)
        if (!st.isFile()) throw new Error(`rw_upload: local path is not a regular file: ${lp}`)
        if (config.maxFileBytes > 0 && st.size > config.maxFileBytes) {
          throw new Error(`rw_upload: file is ${st.size} bytes (over ${config.maxFileBytes} cap)`)
        }
        const sftp = await b.pool.sftp()
        await mkdirRemoteDirs(sftp, remoteDirname(rp))
        await sftp.fastPut(local, rp)
        audit('upload', `upload ${local} → ${rp}`, 0, b)
        return { ok: true, bytes: st.size, text: `uploaded ${st.size} bytes from ${local} → ${rp}` }
      },
    }),


    defineTool({
      name: 'rw_dsh_install',
      description:
        'Install (or locate) the DeepSeek Harness CLI on the remote machine, without any AI involvement. Probes `dsh` first: if it is already on PATH, reports its path and version (optionally records it as the machine\'s webAttachCommand). If missing, installs it with the package manager the remote already has: npm/pnpm global when available, otherwise the official installer script (`curl -fsSL https://… | sh` on POSIX). After a successful install the absolute dsh path is persisted as the machine\'s webAttachCommand so the remote Web UI can be opened. Read-only probe when `probeOnly: true`. Use rw_connect first so the machine is active; installation is idempotent (re-running is a no-op when dsh is already present). Every failure carries a category (network / permission / not-found / platform-unsupported / verification / cancelled) and a next step.',
      parameters: {
        probeOnly: { type: 'boolean', description: 'Only probe whether dsh is installed (path + version); never install (default false)' },
        recordPath: { type: 'boolean', description: 'Persist the discovered/installed absolute dsh path as this machine\'s webAttachCommand (default true)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = requireBinding(exec, 'rw_dsh_install')
        // Remote sandbox fence: this tool runs remote shell commands — it probes
        // even when probeOnly is set — which is precisely what read-only forbids.
        // Same treatment as rw_exec and rw_studio's inspect.
        requireRemoteSandbox(exec, 'exec', { tool: 'rw_dsh_install' })
        const record = args.recordPath !== false
        const probeOnly = !!args.probeOnly

        /** Every failure names its category and the next useful action. */
        const fail = (category, message, nextStep = '') => {
          throw new Error(`rw_dsh_install [${category}]: ${message}${nextStep ? ' Next: ' + nextStep : ''}`)
        }
        const runRemote = async (script, { timeoutMs = Math.min(config.commandTimeoutMs, 15000) } = {}) => {
          let res
          try {
            res = await b.pool.exec(script, { timeoutMs, signal: exec && exec.signal })
          } catch (err) {
            fail('network', `the remote command could not run: ${friendlyMessage(err, { host: b.host, port: b.port })}`,
              'check the SSH link, the remote shell and any proxy/jump-host settings')
          }
          if (res.signal === 'TIMEOUT') {
            fail('network', `the remote command timed out after ${timeoutMs}ms with no reply`,
              'check the link (high-RTT paths need a longer budget) and any firewall/proxy on the path')
          }
          if (res.signal === 'ABORTED') {
            fail('cancelled', 'the remote command was cancelled before completing', 're-run when the link is stable')
          }
          return res
        }
        // A POSIX probe/installer cannot run on a Windows remote with no bash.
        // Refuse with an actionable message instead of a cryptic shell error.
        try {
          await b.pool.detect()
        } catch (err) {
          fail('network', `could not detect the remote shell: ${friendlyMessage(err, { host: b.host, port: b.port })}`,
            'check the SSH connection and the per-machine shell setting')
        }
        if (b.pool.platform === 'windows' && !b.pool.gitBashPath) {
          fail('platform-unsupported',
            'a Windows remote without a working Git Bash cannot run the POSIX installer. Set the per-machine shell to a bash.exe path, or install dsh on Windows directly with npm: npm install -g @deepseek-ai/dsh',
            'set config.shell to your Git Bash path and retry')
        }

        // One POSIX probe, NEWLINE-joined. Joining these lines with '; ' turned
        // the loop into `for ...; do;`, a syntax error in every shell, so the
        // probe exited 2 before its first test and this tool reported "not
        // installed" on hosts that had dsh — and re-ran an installer over a
        // working install. `report` prints the absolute path + version and
        // exits; the npm/pnpm prefix fallbacks cover a global bin that is not
        // on this non-login shell's PATH (nvm, a custom prefix), which is the
        // case where `command -v dsh` alone cannot name a usable
        // webAttachCommand.
        const probeScript = [
          'report() { echo "FOUND:$1"; "$1" --version 2>/dev/null | head -1; exit 0; }',
          'if command -v dsh >/dev/null 2>&1; then report "$(command -v dsh)"; fi',
          'for p in "$HOME/.dsh/bin/dsh" "$HOME/.local/bin/dsh" "/usr/local/bin/dsh" "/opt/homebrew/bin/dsh"; do',
          '  if [ -x "$p" ]; then report "$p"; fi',
          'done',
          'if command -v npm >/dev/null 2>&1; then',
          '  d="$(npm prefix -g 2>/dev/null)"',
          '  for p in "$d/bin/dsh" "$d/dsh"; do if [ -x "$p" ]; then report "$p"; fi; done',
          'fi',
          'if command -v pnpm >/dev/null 2>&1; then',
          '  d="$(pnpm bin -g 2>/dev/null)"',
          '  if [ -x "$d/dsh" ]; then report "$d/dsh"; fi',
          'fi',
          'exit 1',
        ].join('\n')
        /** Locate dsh: `{ path, version }` or null. Shared by the pre-install
         *  probe and the post-install one, so both report the same facts. */
        const probeDsh = async () => {
          const probe = await runRemote(probeScript)
          const found = /^FOUND:(.+)$/m.exec(String(probe.stdout || ''))
          if (probe.code !== 0 || !found) return null
          const version = String(probe.stdout || '').split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('FOUND:'))
            .pop() || 'unknown'
          return { path: found[1].trim(), version }
        }
        /** Persist on the machine THIS SESSION is bound to, never the active
         *  one: with two saved machines, store.currentId can point at B while
         *  the session (and the pool we just ran on) belongs to A. */
        const recordOnSessionMachine = (pathFound) => {
          const machine = record ? machineRecordFor(b) : null
          return !!machine && persistWebAttachCommand(machine, pathFound)
        }

        const located = await probeDsh()
        if (located) {
          const recorded = recordOnSessionMachine(located.path)
          return { text: `dsh is already installed: ${located.path} (version ${located.version}).${recorded ? ' Recorded as this machine\'s webAttachCommand.' : ''}` }
        }
        if (probeOnly) return { text: 'dsh is NOT installed on this remote (not on PATH and no common install location found). Run rw_dsh_install without probeOnly to install it.' }

        // Choose the install path by what the remote already has. Each command
        // INSTALLS only: appending `&& dsh --version` made a successful install
        // report failure whenever the fresh global bin was not on PATH yet.
        const pm = await runRemote('command -v npm; command -v pnpm; command -v node; command -v curl; command -v wget')
        const hasNpm = /\/npm\b/.test(pm.stdout), hasPnpm = /\/pnpm\b/.test(pm.stdout), hasNode = /\/node\b/.test(pm.stdout), hasCurl = /\/curl\b/.test(pm.stdout), hasWget = /\/wget\b/.test(pm.stdout)
        let installScript
        if (hasNpm) {
          installScript = 'npm install -g @deepseek-ai/dsh'
        } else if (hasPnpm) {
          installScript = 'pnpm add -g @deepseek-ai/dsh'
        } else if (hasNode && (hasCurl || hasWget)) {
          const fetcher = hasCurl ? 'curl -fsSL' : 'wget -qO-'
          installScript = `${fetcher} https://get.dsh.dev/install.sh | sh`
        } else {
          fail('not-found',
            'no npm, pnpm, or node+curl/wget on the remote — install Node.js first (or use your package manager to install @deepseek-ai/dsh)',
            hasNode ? 'node is present but curl/wget is missing — install curl and retry' : 'install Node.js and retry')
        }
        const installTimeoutMs = Number(config.installTimeoutMs) > 0
          ? Number(config.installTimeoutMs)
          : Math.min(Math.max(config.commandTimeoutMs || 0, 120000), 300000)
        const install = await runRemote(installScript, { timeoutMs: installTimeoutMs })
        if (install.code !== 0) {
          const output = String(install.stderr || install.stdout || '').trim()
          if (/permission denied|eacces|eperm/i.test(output)) {
            fail('permission', `the installer failed: ${output.slice(0, 240)}`,
              'check write permission on the install prefix (npm -g needs a writable prefix; a system prefix needs sudo or a user-level prefix)')
          }
          if (/etimedout|econnreset|econnrefused|enotfound|eai_again|network|tls|timed out|connection refused|could not resolve/i.test(output)) {
            fail('network', `the installer could not reach the registry: ${output.slice(0, 240)}`,
              'check registry reachability from the remote and any required HTTP(S) proxy')
          }
          fail('install-failed', `the installer failed (exit ${install.code}): ${output.slice(0, 400)}`,
            'inspect the remote output above; the command was reached and returned a real error')
        }
        // Re-probe instead of trusting the installer's own output: the absolute
        // path is what webAttachCommand must carry, and a fresh global bin is
        // often outside this shell's PATH.
        const installed = await probeDsh()
        if (!installed) {
          fail('verification',
            `the installer completed but dsh is not runnable or locatable afterwards (${installScript}). It may have landed in a private prefix that is not on PATH.`,
            'run `npm prefix -g` or `pnpm bin -g` on the remote, add its bin directory to PATH, then retry with probeOnly: true')
        }
        const recorded = recordOnSessionMachine(installed.path)
        return { text: `dsh installed successfully: ${installed.path} (version ${installed.version}).${recorded ? ' Recorded as this machine\'s webAttachCommand — you can now open the remote Web UI.' : ''}` }
      },
    }),

    defineTool({
      name: 'rw_forward',
      description:
        'Manage SSH port forwards. Direction "local" listens on 127.0.0.1:<listenPort> on THIS machine and forwards connections through SSH to <targetHost>:<targetPort> on the remote. Direction "reverse" asks the REMOTE to listen on 127.0.0.1:<listenPort> and pipes connections back to <targetHost>:<targetPort> on this machine. Call with a listenPort to create+start; with remove=true to delete.',
      parameters: {
        listenPort: { type: 'integer', required: true, description: 'Port to listen on (local for direction=local, remote for direction=reverse)' },
        targetHost: { type: 'string', description: 'Forward target host (default 127.0.0.1)' },
        targetPort: { type: 'integer', description: 'Forward target port (default: same as listenPort)' },
        direction: { type: 'string', description: 'local (default) or reverse' },
        autoStart: { type: 'boolean', description: 'Restart this forward automatically on future connects (default false)' },
        remove: { type: 'boolean', description: 'Remove an existing forward by listenPort (default false)' },
      },
      output: textOut,
      async execute(args, exec) {
        const b = bindingFor(exec)
        if (b.local) {
          throw new Error(
            'rw_forward: this session is LOCAL — its workspace is not a remote mirror, '
            + 'so there is no remote host to forward ports on.',
          )
        }
        if (!b.host) throw new Error('rw_forward: no remote host connected — call rw_connect first.')
        if (b.bound) {
          const boundRec = machineRecordFor({ host: b.host, port: b.port, username: b.username, alias: b.alias })
          const boundId = boundRec?.id
          if (!appliedMachineId || boundId !== appliedMachineId) {
            throw new Error(
              `rw_forward: this session is bound to ${b.username}@${b.host}:${b.port}, which is not the currently active machine for port forwarding. `
              + 'Switch the active machine with rw_connect first so tunnels are not opened on the wrong host.',
            )
          }
        }
        const port = Number(args.listenPort)
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('rw_forward: a valid integer listenPort (1-65535) is required')
        }
        const hasTargetPort = args.targetPort !== undefined && args.targetPort !== null && args.targetPort !== ''
        const targetPort = hasTargetPort ? Number(args.targetPort) : port
        if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
          throw new Error('rw_forward: targetPort must be an integer between 1 and 65535')
        }
        const targetHost = String(args.targetHost || '127.0.0.1').trim() || '127.0.0.1'
        // Remote sandbox fence: a forward opens a network path into the remote.
        requireRemoteSandbox(exec, 'tunnel', { tool: 'rw_forward' })
        const dir = args.direction === 'reverse' ? 'reverse' : 'local'
        const scopeId = appliedMachineId || null
        const existing = forwards.list().find((f) =>
          Number(f.listenPort) === port
          && f.direction === dir
          && ((f.machineId || null) === scopeId),
        )
        if (args.remove) {
          if (!existing) return { text: `no forward on port ${port} to remove` }
          forwards.remove(existing.id)
          return { text: `removed ${existing.direction} forward on port ${port}` }
        }
        if (existing && existing.active) return { text: `already active: ${existing.direction} forward 127.0.0.1:${port} → ${existing.targetHost}:${existing.targetPort}` }
        const targetChanged = existing && (
          (args.targetHost !== undefined && existing.targetHost !== targetHost)
          || (hasTargetPort && Number(existing.targetPort) !== targetPort)
        )
        if (targetChanged) forwards.remove(existing.id)
        const d = (existing && !targetChanged) ? existing : forwards.define({
          direction: dir,
          listenPort: port,
          targetHost: args.targetHost === undefined && existing ? existing.targetHost : targetHost,
          targetPort: !hasTargetPort && existing ? existing.targetPort : targetPort,
          autoStart: args.autoStart === undefined && existing ? existing.autoStart : !!args.autoStart,
          machineId: appliedMachineId,
        })
        const r = await forwards.start(d)
        audit('forward', `${d.direction} forward ${port} → ${d.targetHost}:${d.targetPort}`, r.ok ? 0 : 1)
        if (!r.ok) throw new Error(r.error)
        return { text: `${d.direction} forward active: 127.0.0.1:${port} → ${d.targetHost}:${d.targetPort} (id=${d.id})` }
      },
    }),

    defineTool({
      name: 'rw_disconnect',
      description:
        "Close this session's SSH connection to its remote host, releasing the persistent pool. Useful to rotate a connection or after a long idle. Sessions bound to other machines keep their own connections.",
      parameters: {},
      output: okOut,
      async execute(_args, exec) {
        // Close the connection THIS session actually uses: closing the
        // active-machine pool instead would look like a no-op to a bound
        // session while disconnecting whichever machine happened to be active.
        const b = bindingFor(exec)
        if (b.local) {
          throw new Error(
            'rw_disconnect: this session is LOCAL — its workspace is not a remote mirror, '
            + 'refusing to disconnect the active machine belonging to another session.',
          )
        }
        b.pool.close()
        if (!b.bound) return { ok: true, text: 'disconnected the active machine (forwards stopped)' }
        return { ok: true, text: `disconnected ${b.username}@${b.host}:${b.port} for this session` }
      },
    }),

    // ── memory hub tools (design: docs/design/memory-sharing.md) ────────────
    // Append-only, immutable entries in the LOCAL hub ($DSH_HOME/remote-memory
    // by default). Every session on every machine shares that hub through this
    // process, which is what makes the memories cross-session and
    // cross-machine without any sync protocol. Writes are gated by a secret
    // red line (memories get shared); reads never touch the network.

    defineTool({
      name: 'rw_memory_write',
      description:
        'Persist ONE durable memory for future sessions in the shared memory hub: a project convention, a machine quirk (build command, toolchain mismatch, path oddity), a pitfall or a dead end worth remembering. Append-only: to correct an old entry, write a new one and pass supersedes=<old id> (from rw_memory_list). Scope: project (default in a remote session, shared by declaration or Git origin, otherwise limited to this SSH workspace), machine (true only on THIS host), global (cross-project preferences). The entry is checked for credentials BEFORE it is stored — memories get synced and shared, so never write secrets.',
      parameters: {
        content: { type: 'string', required: true, description: 'One self-contained fact, focused enough to act on later (≤16KB). Include the command/path/decision it records.' },
        scope: { type: 'string', description: 'project | machine | global. Default: project in a remote session, global in a local one.' },
        tags: { type: 'string', description: 'Comma-separated retrieval tags, e.g. build,gcc,workaround' },
        supersedes: { type: 'string', description: 'Id of the entry this one replaces (optional).' },
      },
      output: textOut,
      async execute(args, exec) {
        const m = memoryConfig()
        if (m.enabled === false) throw new Error('rw_memory_write: the memory hub is disabled (memory.enabled=false).')
        requireRemoteSandboxMode(exec, 'rw_memory_write')
        const b = bindingFor(exec)
        const content = String(args.content || '').trim()
        if (!content) throw new Error('rw_memory_write: content is required')
        let scope = String(args.scope || '').trim()
        if (!scope) scope = b.bound ? 'project' : 'global'
        if (!MEMORY_SCOPES.includes(scope)) throw new Error(`rw_memory_write: scope must be one of ${MEMORY_SCOPES.join(' | ')}`)
        const tags = String(args.tags || '').split(',').map((t) => t.trim()).filter(Boolean)
        const supersedes = String(args.supersedes || '').trim()
        // Red line FIRST: entries are immutable and get synced — a credential
        // that lands here cannot be silently edited away later.
        const hits = scanSecrets(content, Array.isArray(m.denyPatterns) ? m.denyPatterns : [])
        if (hits.length) {
          throw new Error('rw_memory_write: refused — the content looks like it contains credentials (' + hits.map((h) => h.name).join(', ') + '). Memories are shared and synced; remove or redact the secrets and retry.')
        }
        let project = ''
        let machine = ''
        let projectSource = 'none'
        if (scope === 'project' || scope === 'machine') {
          if (!b.bound) {
            throw new Error(`rw_memory_write: scope=${scope} needs a remote workspace, but this session is LOCAL. Use scope=global, or open a session inside a remote workspace mirror first.`)
          }
          if (scope === 'project') {
            const resolved = await resolveMemoryProjectId(b)
            project = resolved.id
            projectSource = resolved.source
          } else {
            machine = memoryMachineId(b)
          }
        }
        const entry = memoryStore().write({
          content,
          scope,
          project,
          machine,
          tags,
          supersedes,
          origin: {
            agent: 'dsh',
            session: (exec && exec.agent && (exec.agent.session && exec.agent.session.id || exec.agent.id)) || '',
            host: b.bound ? (b.alias || b.host) : 'local',
            path: b.bound ? b.ws : '',
          },
        })
        audit(
          'memory-write',
          `id=${entry.id} scope=${scope}${project ? ' project=' + project : ''}${machine ? ' machine=' + machine : ''}${supersedes ? ' supersedes=' + supersedes : ''}`,
          0,
          b.bound ? b : { host: 'local', username: '', port: 0 },
        )
        let notes = ''
        if (m.gitRemote && m.autoSync !== false) {
          const res = await memorySyncAfterWrite()
          notes += res && res.ok
            ? `\nHub git sync: ${res.actions.length ? res.actions.join('+') : 'up to date'}.`
            : (res && res.error ? `\nHub git sync FAILED (${res.error}) — the entry is safe locally.` : '')
        }
        if (projectSource === 'fallback') {
          notes += '\nTemporary project identity for this SSH workspace. Older path-only entries are not imported. A .dsh-memory/project.json declaration or a detected Git origin selects a separate project. Entries stay in this pool until manually reviewed and transferred.'
        } else if (project) {
          notes += separateMemoryNote(b, project)
        }
        return {
          text: `Memory saved: ${entry.id} (scope=${scope}${project ? ', project=' + project : ''}${machine ? ', machine=' + machine : ''}${tags.length ? ', tags=' + tags.join(',') : ''}${supersedes ? ', supersedes=' + supersedes : ''}).${notes}`,
        }
      },
    }),

    defineTool({
      name: 'rw_memory_search',
      description:
        'Semantic-free scored search over the shared memory hub (tag match > body match > recency). Default pools: global + this project (+ this machine when the session is remote). Use it to recall build recipes, pitfalls and conventions recorded by earlier sessions — on any machine, since the hub is shared.',
      parameters: {
        query: { type: 'string', required: true, description: 'Keywords, e.g. "gcc build command" or a tag name.' },
        scope: { type: 'string', description: 'all (default) | global | project | machine — narrow the pools searched.' },
        limit: { type: 'integer', description: 'Max entries returned (default 5, max 20).' },
      },
      output: textOut,
      async execute(args, exec) {
        const m = memoryConfig()
        if (m.enabled === false) throw new Error('rw_memory_search: the memory hub is disabled (memory.enabled=false).')
        const b = bindingFor(exec)
        const query = String(args.query || '').trim()
        const scope = ['all', 'global', 'project', 'machine'].includes(args.scope) ? args.scope : 'all'
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20)
        // Offline identity only: search must answer instantly even when the
        // host is unreachable.
        const project = offlineMemoryProjectId(b)
        const machine = b.bound ? memoryMachineId(b) : ''
        const { entries, pools } = memoryStore().search({ query, scope, project, machine, limit })
        const poolNote = (pools.length
          ? `\n(pools: ${pools.map((p) => `${p.scope}=${p.count}`).join(', ')})`
          : '\n(no pools in scope — write the first memory with rw_memory_write)') +
          (scope === 'project' || scope === 'all' ? separateMemoryNote(b, project) : '')
        if (!entries.length) return { text: 'No memories matched.' + poolNote }
        const rows = entries.map((e) => {
          const where = e.scope === 'project' ? `project ${e.project}` : (e.scope === 'machine' ? `machine ${e.machine}` : 'global')
          const tags = (e.tags || []).length ? `  [${e.tags.join(',')}]` : ''
          return `- ${e.id}  ${where}  ${e.created || ''}${tags}\n  ${truncate(e.content.replace(/\s+/g, ' '), 400)}`
        })
        return { text: rows.join('\n') + poolNote }
      },
    }),

    defineTool({
      name: 'rw_memory_list',
      description:
        'Browse the memory hub, newest first, with ids and tags. Use the ids for rw_memory_write supersedes=<id>, or when deciding what to clean up. Physical deletion is user-only (the hub directory); entries are otherwise immutable and hidden once superseded.',
      parameters: {
        scope: { type: 'string', description: 'all (default) | global | project | machine.' },
        limit: { type: 'integer', description: 'Max entries returned (default 20, max 100).' },
        offset: { type: 'integer', description: 'Skip this many newest entries (pagination).' },
      },
      output: textOut,
      async execute(args, exec) {
        const m = memoryConfig()
        if (m.enabled === false) throw new Error('rw_memory_list: the memory hub is disabled (memory.enabled=false).')
        const b = bindingFor(exec)
        const scope = ['all', 'global', 'project', 'machine'].includes(args.scope) ? args.scope : 'all'
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100)
        const offset = Math.max(0, Number(args.offset) || 0)
        const project = offlineMemoryProjectId(b)
        const machine = b.bound ? memoryMachineId(b) : ''
        const { entries, total } = memoryStore().list({ scope, project, machine, limit, offset })
        const note = scope === 'project' || scope === 'all' ? separateMemoryNote(b, project) : ''
        if (!entries.length) return { text: `No memories in scope (total=0). Write the first one with rw_memory_write.${note}` }
        const rows = entries.map((e) => {
          const where = e.scope === 'project' ? `project ${e.project}` : (e.scope === 'machine' ? `machine ${e.machine}` : 'global')
          const tags = (e.tags || []).length ? `  [${e.tags.join(',')}]` : ''
          const sup = e.supersedes ? `  (supersedes ${e.supersedes})` : ''
          return `- ${e.id}  ${where}  ${e.created || ''}${tags}${sup}\n  ${truncate(String(e.content || '').replace(/\s+/g, ' '), 200)}`
        })
        return { text: rows.join('\n') + `\n(${entries.length} of ${total} entries; ids usable as rw_memory_write supersedes=<id>)${note}` }
      },
    }),

    defineTool({
      name: 'rw_memory_export',
      description:
        'Render this project\u2019s memories into `.dsh/MEMORY.md` at the remote workspace root — a portable, human-readable copy that rides rw_sync and the project\u2019s own git. The hub stays the source of truth; edits to the export are never synced back.',
      parameters: {},
      output: textOut,
      async execute(_args, exec) {
        const m = memoryConfig()
        if (m.enabled === false) throw new Error('rw_memory_export: the memory hub is disabled (memory.enabled=false).')
        const b = requireBinding(exec, 'rw_memory_export')
        const target = joinRemotePath(b.ws, '.dsh/MEMORY.md')
        requireRemoteSandbox(exec, 'write', { tool: 'rw_memory_export', path: target })
        const resolved = await resolveMemoryProjectId(b)
        if (!resolved.id) throw new Error('rw_memory_export: could not resolve a project identity for this workspace.')
        const { entries } = memoryStore().list({ scope: 'project', project: resolved.id, limit: 100 })
        const md = renderMemoryExport(entries, { project: resolved.id })
        const sftp = await b.pool.sftp()
        await mkdirRemoteDirs(sftp, remoteDirname(target))
        const snapshot = await captureRemoteFile(sftp, target)
        await atomicRemoteWrite(sftp, snapshot, Buffer.from(md, 'utf8'))
        // Mirror copy so a later rw_sync diff stays quiet.
        if (b.mirrorDir) {
          try {
            mkdirSync(path.join(b.mirrorDir, '.dsh'), { recursive: true })
            writeFileSync(path.join(b.mirrorDir, '.dsh', 'MEMORY.md'), md, 'utf8')
          } catch { /* mirror copy is cosmetic */ }
        }
        return {
          text: `Exported ${entries.length} project memories (${resolved.id}) to ${toDisplayPath(target, b.pool.platform)}${resolved.source === 'fallback' ? ' (temporary identity for this SSH workspace, declare .dsh-memory/project.json to share across workspaces)' : ''}.`,
        }
      },
    }),

    defineTool({
      name: 'rw_memory_peer',
      description:
        'Sync the memory hub with a peer directory on the REMOTE machine (default ~/.dsh/memory) over this session\'s SFTP channel — for setups where an autonomous agent runs on the remote host itself (e.g. an attached remote dsh web) and keeps its own hub copy. push copies local entries to the peer, pull adopts peer entries locally; both directions are union merges (missing files only, immutable entries). Machine-scope entries stay local unless syncMachineScope is enabled.',
      parameters: {
        action: { type: 'string', required: true, description: 'push | pull.' },
        peerDir: { type: 'string', description: 'Absolute remote directory (default: the remote user\'s ~/.dsh/memory).' },
        includeMachine: { type: 'boolean', description: 'Also sync machine-scope entries (default: the memory.syncMachineScope config, false).' },
      },
      output: textOut,
      async execute(args, exec) {
        const m = memoryConfig()
        if (m.enabled === false) throw new Error('rw_memory_peer: the memory hub is disabled (memory.enabled=false).')
        const b = requireBinding(exec, 'rw_memory_peer')
        const action = String(args.action || '').trim().toLowerCase()
        if (action !== 'push' && action !== 'pull') throw new Error('rw_memory_peer: action must be push or pull')
        // Both push (writes remote peer hub) and pull (writes local hub and
        // may probe remote $HOME) are mutating operations and must respect the
        // session's read-only sandbox mode.
        requireRemoteSandboxMode(exec, 'rw_memory_peer')
        const includeMachine = typeof args.includeMachine === 'boolean' ? args.includeMachine : m.syncMachineScope === true
        let peerDir = String(args.peerDir || '').trim()
        if (!peerDir) {
          // Resolve the remote home once, short timeout; an unreachable host
          // surfaces as a normal connection error.
          const res = await b.pool.exec('printf %s "$HOME"', { timeoutMs: Math.min(config.commandTimeoutMs, 5000) })
          if (res.code !== 0 || !String(res.stdout || '').trim()) throw new Error('rw_memory_peer: could not resolve the remote home directory — pass peerDir explicitly.')
          peerDir = String(res.stdout).trim().replace(/\/+$/, '') + '/.dsh/memory'
        }
        const sftp = await b.pool.sftp()
        const store = memoryStore()
        const result = action === 'push'
          ? await peerPush({ sftp, store, remoteDir: peerDir, includeMachine })
          : await peerPull({ sftp, store, remoteDir: peerDir, includeMachine })
        const scopeRows = result.scopes.map((s) => `  ${s.scope}: ${action === 'push' ? s.pushed : s.pulled + ' adopted'} file(s)`).join('\n')
        const machineNote = (result.skippedMachine || []).length ? `\n(machine scope skipped: ${result.skippedMachine.join(', ')})` : ''
        const collisionNote = result.collisions ? `\n${result.collisions} same-name/different-content pair(s) kept as BOTH files (edit race).` : ''
        return {
          text: `Hub ${action === 'push' ? 'pushed to' : 'pulled from'} ${toDisplayPath(peerDir, b.pool.platform)} — ${action === 'push' ? result.pushed : result.pulled} file(s).\n${scopeRows || '  (nothing to sync)'}${machineNote}${collisionNote}`,
        }
      },
    }),

    defineTool({
      name: 'rw_remote_agent',
      description:
        'Plan, launch, revise, probe, list, inspect, cancel, or distill memory from a detached headless sub-agent (dsh-headless or pi) running on the bound remote POSIX host under monitor.py so multi-turn tasks continue running even if the local machine shuts down. Supports ssh-recipe-style single-use launch-consent plans (plan -> execute_plan -> offline list_plans) and distilling completed Walkthrough receipts into the shared rw_memory_* hub (distill_memory).',
      parameters: {
        action: { type: 'string', required: true, description: 'drivers | install | probe | plan | execute_plan | list_plans | inbox | list | steer | verify | measure | watch_fix | launch | revise | status | cancel | distill_memory.' },
        driver: { type: 'string', description: 'Headless agent driver id (dsh-headless | pi). Default: dsh-headless.' },
        drivers: { type: 'string', description: 'For action="install": single or comma-separated headless agent driver ids to install/probe (e.g. "dsh-headless", "pi", or "dsh,pi"). Defaults to dsh-headless.' },
        probeOnly: { type: 'boolean', description: 'For action="install": only probe whether selected headless agents are installed without installing (default false).' },
        prompt: { type: 'string', description: 'Task prompt for plan/execute_plan/launch/revise, or message for steer (delivered over stdin / control-queue, never argv).' },
        reviseMode: { type: 'string', description: 'For action="revise": resume (in-place --session-id / --session-dir) or handoff (fresh task referencing prior walkthrough).' },
        since: { type: 'number', description: 'Optional epoch ms timestamp for incremental sync in list_plans / inbox.' },
        planId: { type: 'string', description: 'Single-use plan id for execute_plan, verify, status receipt sync, handoff revise, or distill_memory.' },
        digest: { type: 'string', description: 'SHA-256 plan digest required by action="execute_plan".' },
        jobId: { type: 'string', description: 'Detached job id for action="status", action="steer", or action="cancel".' },
        agentSessionId: { type: 'string', description: 'Session id for dsh-headless action="revise" (resume mode) or optional explicit id on plan/launch.' },
        sessionDir: { type: 'string', description: 'Remote session directory for pi action="revise" (resume mode) or explicit launch.' },
        cwd: { type: 'string', description: 'Remote POSIX working directory (default: current bound workspace).' },
        addDirs: { type: 'string', description: 'Optional comma-separated absolute POSIX extra writable roots for dsh-headless (--add-dir, e.g. worktree .git dir). Explicit opt-in only.' },
        verify: { type: 'string', description: 'Optional executable verify recipe recorded in launch-consent plan.' },
        repairLimit: { type: 'number', description: 'Optional bounded watch-and-fix max repair rounds (0..10, default 0 = auto-repair OFF). Explicit opt-in at plan creation.' },
        sync: { type: 'boolean', description: 'For action="status": incrementally sync remote workspace changes into the local mirror (conflict-aware, never overwrites local edits; default false).' },
        timeout: { type: 'number', description: 'Hard timeout in seconds (10..86400, default 3600).' },
        idleTimeout: { type: 'number', description: 'Idle stdout watchdog in seconds (0..86400, default 600).' },
        permissionMode: { type: 'string', description: 'Optional permission preset for dsh-headless (e.g. workspace-write). Repeated on revise.' },
        providerMode: { type: 'string', description: 'remote-own (default: zero local credentials exported) | inherit (opt-in local DSH model/gateway) | auto (inherit only when allowInherit=true, else remote-own).' },
        allowInherit: { type: 'boolean', description: 'Explicit opt-in required (must be true) to export local DSH provider/gateway credentials to the remote host.' },
        tier: { type: 'string', description: 'Optional model tier for high-low routing ("high" | "low").' },
        protocol: { type: 'string', description: 'Provider protocol (deepseek | openai | anthropic | google) for remoteProfile or tier override.' },
        model: { type: 'string', description: 'Optional model identifier override (stays remote-own unless allowInherit=true).' },
        baseURL: { type: 'string', description: 'Optional http(s) model gateway baseURL (only used when allowInherit=true).' },
        scope: { type: 'string', description: 'Memory scope for action="distill_memory" (project | machine | global).' },
        tags: { type: 'string', description: 'Comma-separated tags for action="distill_memory".' },
        notes: { type: 'string', description: 'Optional extra review notes appended when distilling memory.' },
      },
      output: textOut,
      async execute(args, exec) {
        const action = String(args.action || '').trim().toLowerCase()
        const planHome = path.join(dshBase(), 'remote-agent-plans')
        const readLocalProvider = () => {
          const selection = exec?.agent?.model?.current?.() || null
          let dotenvText = ''
          try {
            const envFile = path.join(dshBase(), '.env')
            if (existsSync(envFile)) dotenvText = readFileSync(envFile, 'utf8')
          } catch { /* ignore unreadable .env */ }
          const extracted = extractLocalDshProvider({ selection, env: process.env, dotenvText })
          if (!extracted) return null
          // Allow overriding model/protocol/baseURL on top of an explicitly
          // opted-in inherited local provider, never silently exporting keys
          // when allowInherit !== true.
          return {
            ...extracted,
            ...(args.protocol ? { protocol: args.protocol } : {}),
            ...(args.model ? { model: args.model } : {}),
            ...(args.baseURL ? { baseURL: args.baseURL } : {}),
          }
        }
        const buildTierPolicy = () => {
          const t = String(args.tier || '').trim().toLowerCase()
          if (t !== 'high' && t !== 'low') return null
          return {
            strategy: 'high-low',
            selectedTier: t,
            ...(args.model ? { [t]: { ...(args.protocol ? { protocol: args.protocol } : {}), model: args.model, ...(args.baseURL ? { baseURL: args.baseURL } : {}) } } : {}),
          }
        }
        if (action === 'drivers') {
          const list = listRemoteAgentDrivers()
          return { text: list.map(d => `${d.id} (${d.label}) — protocols: ${d.supportedProtocols.join(', ')}`).join('\n') }
        }
        if (action === 'list_plans') {
          const { plans } = listRemoteAgentPlans({ home: planHome, since: Number(args.since || 0) || 0, includeUnclaimed: false })
          if (plans.length === 0) return { text: 'No claimed remote agent plans recorded locally.' }
          return {
            text: plans.map(p => `${p.planId} (job ${p.jobId}, sessions=${p.sessionCount || 1}) [${p.driver}] ${p.status} @ ${p.target}:${p.cwd} — ${p.label}`).join('\n'),
          }
        }
        if (action === 'inbox') {
          const { items } = listWaitingOnYou({ home: planHome, since: Number(args.since || 0) || 0 })
          if (items.length === 0) return { text: 'Waiting-on-you inbox is empty.' }
          return {
            text: items.map(p => `${p.planId} [${p.driver}] ${p.status} @ ${p.target}:${p.cwd} — ${p.walkthrough?.summary || p.label}`).join('\n'),
          }
        }
        if (action === 'distill_memory') {
          const m = memoryConfig()
          if (m.enabled === false) throw new Error('rw_remote_agent distill_memory: the memory hub is disabled (memory.enabled=false).')
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const planId = String(args.planId || '').trim()
          if (!planId) throw new Error('rw_remote_agent distill_memory: planId is required')
          const receipt = getRemoteAgentPlanStatus(planId, { home: planHome })
          if (!receipt.walkthrough) throw new Error(`rw_remote_agent distill_memory: plan ${planId} has no walkthrough receipt yet (run status first)`)
          const content = formatWalkthroughMemory({ job: receipt.walkthrough, plan: receipt, extraNotes: args.notes || '' })
          const hits = scanSecrets(content, Array.isArray(m.denyPatterns) ? m.denyPatterns : [])
          if (hits.length) {
            throw new Error(`rw_remote_agent distill_memory: refused — walkthrough contains credential-like content (${hits.map(h => h.name).join(', ')})`)
          }
          const b = bindingFor(exec)
          const scope = String(args.scope || (b.bound ? 'project' : 'global')).trim()
          if (!MEMORY_SCOPES.includes(scope)) throw new Error(`rw_remote_agent distill_memory: scope must be one of ${MEMORY_SCOPES.join(' | ')}`)
          let project = ''
          let machine = ''
          if (scope === 'project' || scope === 'machine') {
            if (!b.bound) throw new Error(`rw_remote_agent distill_memory: scope=${scope} requires a bound remote workspace`)
            if (scope === 'project') project = (await resolveMemoryProjectId(b)).id
            else machine = memoryMachineId(b)
          }
          const tags = ['remote-agent', receipt.driver, ...String(args.tags || '').split(',').map(t => t.trim()).filter(Boolean)]
          const entry = memoryStore().write({
            content,
            scope,
            project,
            machine,
            tags: [...new Set(tags)],
            origin: {
              agent: receipt.driver || 'dsh',
              session: (exec && exec.agent && (exec.agent.session && exec.agent.session.id || exec.agent.id)) || '',
              host: b.bound ? (b.alias || b.host) : receipt.target,
              path: b.bound ? b.ws : receipt.cwd,
            },
          })
          return { text: `Distilled walkthrough from plan ${planId} into memory ${entry.id} (scope=${scope}).` }
        }
        const b = requireBinding(exec, 'rw_remote_agent')
        if (action === 'plan') {
          const driverId = String(args.driver || 'dsh-headless').trim()
          const allowInherit = args.allowInherit === true
          const mode = args.providerMode ? String(args.providerMode).trim() : 'remote-own'
          const resolved = resolveRemoteProvider({
            mode,
            remoteProfile: (args.protocol || args.model) ? { protocol: args.protocol || '', model: args.model || '' } : null,
            localProvider: allowInherit ? readLocalProvider() : null,
            tierPolicy: buildTierPolicy(),
            allowInherit,
          })
          const addDirs = args.addDirs ? String(args.addDirs).split(',').map(s => s.trim()).filter(Boolean) : []
          const plan = createRemoteAgentPlan({
            home: planHome,
            target: b.alias || b.host,
            cwd: String(args.cwd || b.ws || ''),
            driverId,
            prompt: String(args.prompt || ''),
            timeout: args.timeout,
            idleTimeout: args.idleTimeout,
            permissionMode: args.permissionMode ? String(args.permissionMode) : '',
            addDirs,
            sessionId: args.agentSessionId ? String(args.agentSessionId) : '',
            verify: args.verify ? String(args.verify) : '',
            repairLimit: args.repairLimit,
            providerSummary: sanitizeProviderForReceipt(resolved),
          })
          return {
            text: `Planned single-use ${plan.driver} run:\n  planId: ${plan.planId}\n  digest: ${plan.digest}\n  target: ${plan.target}:${plan.cwd}\n  approvalPolicy: never\n  expiresAt: ${new Date(plan.expiresAt).toISOString()}\nConfirm by calling rw_remote_agent(action="execute_plan", planId=..., digest=..., prompt=...).`,
          }
        }
        if (action === 'execute_plan') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const planId = String(args.planId || '').trim()
          const digest = String(args.digest || '').trim()
          const prompt = String(args.prompt || '')
          const { plan } = claimRemoteAgentPlan(planId, digest, {
            prompt,
            target: b.alias || b.host,
            cwd: String(args.cwd || b.ws || ''),
            home: planHome,
          })
          const allowInherit = args.allowInherit === true
          const launch = remoteAgentLaunchScript({
            jobId: plan.jobId,
            driverId: plan.driver,
            label: plan.label,
            prompt,
            cwd: plan.cwd,
            timeout: plan.timeout,
            idleTimeout: plan.idleTimeout,
            permissionMode: plan.permissionMode,
            addDirs: plan.addDirs,
            acceptance: plan.acceptance,
            sessionId: plan.sessionId,
            sessionDir: args.sessionDir ? String(args.sessionDir) : '',
            providerMode: plan.provider?.source || 'remote-own',
            remoteProfile: plan.provider?.source === 'remote-own' ? plan.provider : null,
            localProvider: allowInherit ? readLocalProvider() : null,
            tierPolicy: buildTierPolicy() || plan.provider?.tierPolicy || null,
            allowInherit,
          })
          const res = await b.pool.exec(launch.script, { timeoutMs: Math.min(config.commandTimeoutMs, 20000) })
          if (res.code !== 0) {
            updateRemoteAgentReceipt(planId, { status: 'FAILED', exitCode: res.code, launchFailed: true }, { home: planHome })
            throw new Error(`rw_remote_agent execute_plan failed: ${String(res.stderr || res.stdout || '').trim()}`)
          }
          const job = parseRemoteAgentJobResult(plan.driver, res.stdout)
          updateRemoteAgentReceipt(planId, {
            outcome: job.outcome,
            rawStatus: job.status,
            exitCode: job.exitCode,
            timeoutReason: job.timeoutReason,
            launchFailed: job.launchFailed,
            sessionDir: job.sessionDir,
            walkthrough: job.walkthrough,
          }, { home: planHome })
          return { text: `Dispatched plan ${planId} -> job ${job.id} (${job.driver}, outcome: ${job.outcome}).` }
        }
        if (action === 'list') {
          const res = await b.pool.exec(remoteAgentListScript(), { timeoutMs: Math.min(config.commandTimeoutMs, 15000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent list failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const rows = parseRemoteAgentListResult(res.stdout)
          if (rows.length === 0) return { text: 'No detached remote agent jobs recorded for this workspace.' }
          return {
            text: rows.map(r => `${r.id} [${r.driver}] ${r.outcome}${r.timeoutReason ? ` (${r.timeoutReason})` : ''} — ${r.label}`).join('\n'),
          }
        }
        if (action === 'install') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          requireRemoteSandbox(exec, 'exec', { tool: 'rw_remote_agent' })
          const requested = args.drivers || args.driver || undefined
          const probeOnly = args.probeOnly === true
          const installTimeoutMs = Number(config.installTimeoutMs) > 0
            ? Number(config.installTimeoutMs)
            : Math.min(Math.max(config.commandTimeoutMs || 0, 120000), 300000)
          const machine = machineRecordFor(b)
          const out = await installRemoteAgents({
            drivers: requested,
            probeOnly,
            installTimeoutMs,
            runRemote: (script, opts) => b.pool.exec(script, { timeoutMs: opts?.timeoutMs || Math.min(config.commandTimeoutMs, 15000), signal: exec && exec.signal }),
            onInstalled: machine
              ? (driverId, info) => (driverId === 'dsh-headless' ? persistWebAttachCommand(machine, info.path) : false)
              : null,
          })
          const summary = out.results.map((r) => {
            if (r.status === 'already-installed') return `${r.driver}: already installed (${r.path}, ${r.version})`
            if (r.status === 'installed') return `${r.driver}: installed (${r.path}, ${r.version})`
            if (r.status === 'not-installed') return `${r.driver}: not installed`
            return `${r.driver}: failed [${r.category || 'error'}] ${r.error}${r.nextStep ? ' Next: ' + r.nextStep : ''}`
          }).join('\n')
          return { text: summary }
        }
        if (action === 'probe') {
          const driver = String(args.driver || 'dsh-headless').trim()
          const res = await b.pool.exec(remoteAgentProbeScript(driver, { cwd: b.ws || '' }), { timeoutMs: Math.min(config.commandTimeoutMs, 15000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent probe failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean)
          const probe = JSON.parse(lines[lines.length - 1])
          return {
            text: probe.available
              ? `${probe.driver}: available (${probe.binaryPath}${probe.version ? ', ' + probe.version : ''}; auth=${probe.authStatus || 'unknown'})`
              : `${probe.driver}: not found on remote PATH`,
          }
        }
        if (action === 'verify') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const planId = String(args.planId || '').trim()
          if (!planId) throw new Error('rw_remote_agent verify: planId is required')
          const plan = getRemoteAgentPlanStatus(planId, { home: planHome })
          const verifyCmd = String(plan.verify || args.verify || '').trim()
          if (!verifyCmd) throw new Error(`rw_remote_agent verify: plan ${planId} has no verify recipe`)
          const script = remoteAgentVerifyScript({ cwd: plan.cwd || b.ws || '', command: verifyCmd, timeout: args.timeout || 300 })
          const res = await b.pool.exec(script, { timeoutMs: Math.min((Number(args.timeout) || 300) * 1000 + 5000, 305000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent verify failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const artifact = parseRemoteAgentVerifyResult(verifyCmd, res.stdout)
          try {
            updateRemoteAgentReceipt(planId, {
              appendArtifact: artifact,
              observedTarget: b.alias || b.host,
              observedCwd: b.ws || '',
            }, { home: planHome })
          } catch { /* unclaimed plan */ }
          return { text: `Verify (${artifact.ok ? 'PASS' : 'FAIL'}, exit=${artifact.exitCode}, ${artifact.durationMs}ms): ${artifact.command}${artifact.output ? '\n' + artifact.output : ''}` }
        }
        if (action === 'measure') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const planId = String(args.planId || '').trim()
          if (!planId) throw new Error('rw_remote_agent measure: planId is required')
          const plan = getRemoteAgentPlanStatus(planId, { home: planHome })
          const list = Array.isArray(plan.measurements) ? plan.measurements : []
          if (list.length === 0) throw new Error(`rw_remote_agent measure: plan ${planId} has no measurements`)
          const script = remoteAgentMeasureScript({ cwd: plan.cwd || b.ws || '', measurements: list, timeout: args.timeout || 300 })
          const res = await b.pool.exec(script, { timeoutMs: Math.min((Number(args.timeout) || 300) * 1000 + 5000, 305000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent measure failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const artifact = parseRemoteAgentMeasureResult(list, res.stdout)
          try {
            updateRemoteAgentReceipt(planId, {
              appendArtifact: artifact,
              observedTarget: b.alias || b.host,
              observedCwd: b.ws || '',
            }, { home: planHome })
          } catch { /* unclaimed plan */ }
          const lines = artifact.results.map((r) => {
            const val = r.value !== null ? `${r.value}${r.unit || ''}` : 'n/a'
            const drift = r.driftPct !== null ? ` (drift ${r.driftPct >= 0 ? '+' : ''}${r.driftPct}%)` : ''
            return `- ${r.name}: ${r.ok ? 'PASS' : 'FAIL'} value=${val}${drift}`
          })
          return { text: `Measurements (${artifact.ok ? 'PASS' : 'DRIFT/FAIL'}):\n${lines.join('\n')}` }
        }
        if (action === 'watch_fix') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const planId = String(args.planId || '').trim()
          if (!planId) throw new Error('rw_remote_agent watch_fix: planId is required')
          const receipt = getRemoteAgentPlanStatus(planId, { home: planHome })
          const decision = evaluateWatchFix(receipt)
          if (!decision.shouldRepair) {
            return { text: `watch_fix stopped (${decision.stopReason}): repairRounds=${decision.repairRounds}/${decision.repairLimit}, verifyOk=${decision.verifyOk}, measurementsOk=${decision.measurementsOk}.` }
          }
          const allowInherit = args.allowInherit === true
          const repairPrompt = buildRepairHandoffPrompt({
            plan: receipt,
            receipt,
            verifyArtifact: decision.lastVerify,
            measureArtifact: decision.lastMeasure,
            round: decision.nextRound,
            repairLimit: decision.repairLimit,
          })
          const launch = remoteAgentLaunchScript({
            driverId: receipt.driver,
            label: `${receipt.driver} repair ${decision.nextRound}/${decision.repairLimit}`,
            prompt: repairPrompt,
            cwd: receipt.cwd || b.ws || '',
            timeout: receipt.timeout,
            idleTimeout: receipt.idleTimeout,
            permissionMode: receipt.permissionMode,
            addDirs: receipt.addDirs,
            acceptance: receipt.acceptance,
            providerMode: receipt.provider?.source || 'remote-own',
            remoteProfile: receipt.provider?.source === 'remote-own' ? receipt.provider : null,
            localProvider: allowInherit ? readLocalProvider() : null,
            tierPolicy: buildTierPolicy() || receipt.provider?.tierPolicy || null,
            allowInherit,
          })
          const res = await b.pool.exec(launch.script, { timeoutMs: Math.min(config.commandTimeoutMs, 20000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent watch_fix failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const job = parseRemoteAgentJobResult(receipt.driver, res.stdout)
          updateRemoteAgentReceipt(planId, {
            outcome: job.outcome,
            rawStatus: job.status,
            exitCode: job.exitCode,
            sessionDir: job.sessionDir,
            newSession: true,
            incrementRepairRound: true,
            appendArtifact: {
              type: 'repair-round',
              round: decision.nextRound,
              maxRounds: decision.repairLimit,
              reasons: decision.failureReasons,
              jobId: job.id,
              observedAt: Date.now(),
            },
          }, { home: planHome })
          return { text: `Dispatched bounded watch-and-fix repair round ${decision.nextRound}/${decision.repairLimit} -> job ${job.id} (reasons: ${decision.failureReasons.join('; ')}).` }
        }
        if (action === 'steer') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const jobId = String(args.jobId || '').trim()
          if (!jobId) throw new Error('rw_remote_agent steer: jobId is required')
          const script = remoteAgentSteerScript({ jobId, message: String(args.prompt || ''), kind: 'steer' })
          const res = await b.pool.exec(script, { timeoutMs: Math.min(config.commandTimeoutMs, 15000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent steer failed: ${String(res.stderr || res.stdout || '').trim()}`)
          return { text: `Queued non-interrupting steer message for job ${jobId} (takes effect at next tool-call boundary).` }
        }
        if (action === 'launch' || action === 'revise') {
          requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const driverId = String(args.driver || 'dsh-headless').trim()
          const reviseMode = action === 'revise' ? String(args.reviseMode || 'resume').trim().toLowerCase() : ''
          let agentSessionId = String(args.agentSessionId || '').trim()
          let sessionDir = String(args.sessionDir || '').trim()
          let resumeFromJobId = ''
          let promptText = String(args.prompt || '')
          const prevPlan = action === 'revise' && args.planId
            ? getRemoteAgentPlanStatus(String(args.planId), { home: planHome })
            : null
          if (action === 'revise' && reviseMode === 'handoff') {
            promptText = buildHandoffPrompt({ previousJob: prevPlan?.walkthrough || null, previousPlan: prevPlan, instruction: promptText })
            agentSessionId = ''
            sessionDir = ''
          } else if (action === 'revise') {
            if (driverId === 'pi' && !sessionDir) {
              sessionDir = String(prevPlan?.sessionDir || '').trim()
              if (!sessionDir) {
                resumeFromJobId = String(args.jobId || prevPlan?.jobId || '').trim()
              }
            }
            if (!agentSessionId && !sessionDir && !resumeFromJobId) {
              throw new Error('rw_remote_agent: agentSessionId (dsh-headless) or sessionDir / jobId / planId (pi) is required for action="revise" with reviseMode="resume"')
            }
          }
          const allowInherit = args.allowInherit === true
          const mode = args.providerMode ? String(args.providerMode).trim() : 'remote-own'
          const remoteProfile = (args.protocol || args.model) ? { protocol: args.protocol || '', model: args.model || '' } : null
          const addDirs = args.addDirs ? String(args.addDirs).split(',').map(s => s.trim()).filter(Boolean) : []
          const launch = remoteAgentLaunchScript({
            driverId,
            label: action === 'revise' ? `${driverId} ${reviseMode}` : '',
            prompt: promptText,
            cwd: String(args.cwd || b.ws || ''),
            timeout: args.timeout,
            idleTimeout: args.idleTimeout,
            permissionMode: args.permissionMode ? String(args.permissionMode) : '',
            addDirs,
            sessionId: agentSessionId,
            sessionDir,
            resumeFromJobId,
            providerMode: mode,
            remoteProfile,
            localProvider: allowInherit ? readLocalProvider() : null,
            tierPolicy: buildTierPolicy(),
            allowInherit,
          })
          const res = await b.pool.exec(launch.script, { timeoutMs: Math.min(config.commandTimeoutMs, 20000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent ${action} failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const job = parseRemoteAgentJobResult(driverId, res.stdout)
          if (action === 'revise' && args.planId) {
            try {
              updateRemoteAgentReceipt(String(args.planId), {
                outcome: job.outcome,
                rawStatus: job.status,
                exitCode: job.exitCode,
                sessionDir: job.sessionDir,
                newSession: true,
              }, { home: planHome })
            } catch { /* best-effort receipt sync */ }
          }
          return { text: `Started detached ${job.driver} job ${job.id} (outcome: ${job.outcome}, provider: ${job.provider?.source || 'remote-own'}).` }
        }
        if (action === 'status' || action === 'cancel') {
          if (action === 'cancel') requireRemoteSandboxMode(exec, 'rw_remote_agent')
          const jobId = String(args.jobId || '').trim()
          if (!jobId) throw new Error('rw_remote_agent: jobId is required for status/cancel')
          const res = await b.pool.exec(remoteAgentStatusScript({ jobId, tail: true, cancel: action === 'cancel', cwd: b.ws || '' }), { timeoutMs: Math.min(config.commandTimeoutMs, 15000) })
          if (res.code !== 0) throw new Error(`rw_remote_agent ${action} failed: ${String(res.stderr || res.stdout || '').trim()}`)
          const job = parseRemoteAgentJobResult(String(args.driver || '').trim(), res.stdout)
          if (args.planId) {
            try {
              updateRemoteAgentReceipt(String(args.planId), {
                outcome: job.outcome,
                rawStatus: job.status,
                exitCode: job.exitCode,
                timeoutReason: job.timeoutReason,
                launchFailed: job.launchFailed,
                sessionDir: job.sessionDir,
                walkthrough: job.walkthrough,
                observedTarget: b.alias || b.host,
                observedCwd: b.ws || '',
              }, { home: planHome })
            } catch { /* best-effort receipt sync */ }
          }
          let syncNote = ''
          if (action === 'status' && args.sync === true) {
            requireRemoteSandbox(exec, 'write', { tool: 'rw_remote_agent', path: b.ws })
            try {
              const s = await incrementalMirrorSync(b)
              syncNote = s.ok
                ? `\nMirror sync: downloaded ${s.files} file(s), ${s.skippedUnchanged} unchanged, ${s.conflicts} conflict(s).`
                : `\nMirror sync skipped: ${s.error}`
            } catch (err) {
              syncNote = `\nMirror sync failed: ${String((err && err.message) || err)}`
            }
          }
          const files = job.filesTouched.length ? `\nFiles touched: ${job.filesTouched.join(', ')}` : ''
          const blocked = job.blockedCount ? `\nBlocked actions (${job.blockedCount}): ${job.blockedActions.map(x => x.tool || x.reason).join(', ')}` : ''
          const usage = job.usage ? `\nUsage: in=${job.usage.inputTokens}, out=${job.usage.outputTokens}${job.usage.costUsd ? `, cost=$${job.usage.costUsd}` : ''}` : ''
          const checklist = job.checklist ? `\nChecklist (TASK.md): ${job.checklist.completed}/${job.checklist.total} done` : ''
          const summary = job.summary ? `\nWalkthrough: ${job.summary}` : ''
          return { text: `Job ${job.id} (${job.driver}): ${job.outcome}${job.timeoutReason ? ` (${job.timeoutReason})` : ''}${job.exitCode !== null ? ` (exit ${job.exitCode})` : ''}, toolCalls=${job.toolCalls}${files}${blocked}${usage}${checklist}${syncNote}${summary}` }
        }
        throw new Error('rw_remote_agent: action must be drivers, install, probe, plan, execute_plan, list_plans, inbox, list, steer, verify, measure, watch_fix, launch, revise, status, cancel, or distill_memory')
      },
    }),

  ]

  for (const t of tools) {
    ctx.tools.register(t)
  }

  // ── system-prompt injection: session-aware remote workspace ──────────────
  // Issue #13: remote context must be SESSION-scoped, not machine-global.
  // The section text is evaluated per assembly with the current agent's
  // session; it is injected ONLY when that session's cwd actually maps to a
  // dsh-remote mirror (i.e. the user picked a remote workspace as the session
  // workspace). A plain local session gets no remote section — saved machines
  // never leak their workspace into an unrelated local session's prompt.
  // (resolveMirrorForLocal is defined above, next to wsPath.)
  let cachedLocalDrivers = null
  let cachedLocalDriversAt = 0
  const localDriversForPrompt = () => {
    const now = Date.now()
    if (!cachedLocalDrivers || now - cachedLocalDriversAt > 60000) {
      cachedLocalDrivers = detectAgentDrivers()
      cachedLocalDriversAt = now
    }
    return cachedLocalDrivers
  }

  ctx.systemPrompt.section({
    name: 'dsh-remote',
    order: 88,
    text: (promptContext) => {
      const agent = promptContext && promptContext.agent
      const session = agent && agent.session
      const cwd = session && session.header && session.header.cwd
      if (!cwd) return '' // no session cwd → nothing to map → stay quiet
      const { remotePath, machine, mirrorDir } = resolveMirrorForLocal(cwd)
      if (!remotePath) return '' // this session is NOT a remote session (issue #13)
      const official = officialChoiceForAgent(agent)
      if (official.mode === 'official') {
        if (!official.supported) {
          return '## Execution backend error\n'
            + `${official.code || 'OFFICIAL_INVALID'}: ${official.message || 'The official selection does not match this workspace.'}\n`
            + 'Legacy rw_* tools are disabled for this session so a mismatched official selection cannot fall back to plugin SSH. Explicitly select dsh-remote or correct the official host and directory before continuing.'
        }
        return '## Official SSH execution environment\n'
          + `Execution backend: official DSH Environment "${official.selection.host}" in ${official.selection.cwd}. The workspace binding remains ${remotePath}.\n`
          + 'Use the built-in environment-aware read / write / edit / apply_patch / grep / glob / bash tools for files, search and commands in THIS selected environment. Their official file fence and sandbox policy are authoritative.\n'
          + 'Legacy rw_* tools are intentionally unavailable in this session: do not use them to bypass the official permission boundary, do not operate on the local mirror as a substitute, and do not claim a failed official operation succeeded elsewhere.\n'
          + `To return to plugin SSH explicitly, call ${OFFICIAL_TOOL_NAME} with action="plugin"; to inspect the current backend without changing it, use action="status". run_code/PTC orchestration uses the same official target.`
      }
      // Name the machine the MIRROR records, not the active one: pairing this
      // session's remote path with whichever machine happens to be active
      // states a host/path combination that may not exist (issue #25).
      const who = machine
        ? `${machine.username || 'user'}@${machine.host}`
        : `${config.username || 'user'}@${config.host}`
      const platform = machine ? poolForMachine(machine).platform : pool.platform
      const shown = toDisplayPath(remotePath, platform)
      const fwd = forwards.list().filter((f) => f.active).map((f) => `${f.direction}:127.0.0.1:${f.listenPort}→${f.targetHost}:${f.targetPort}`)
      let extra = ''
      if (fwd.length) extra = `\nActive port forwards: ${fwd.join(', ')}`
      // Issue #68: surface the workspace's AGENTS.md / CLAUDE.md. The scan is
      // lazy (fire-and-forget on first assembly; negative-cached on failure),
      // so the index appears from the NEXT assembly once known — rw_pick_workspace
      // scans eagerly, so a picked workspace normally has it from the start.
      if (machine && mirrorDir) {
        instructionIndex.note({ pool: poolForMachine(machine), ws: remotePath, mirrorDir })
        const instr = instructionIndex.get(mirrorDir)
        if (instr && instr.files && instr.files.length) {
          extra += `\n${formatInstructionIndex(instr.files, (p) => toDisplayPath(p, platform))}`
        }
      }
      // Issue #39: `@` mentions are resolved from the REMOTE tree by
      // lib/file-reference.js, so the model must know they are remote-relative
      // and that the built-in read tool sees only the local mirror.
      const mirrorNote = mirrorDir ? ` (${mirrorDir})` : ''
      const policy = sandboxModeFor({ agent })
      const collabHint = formatProactiveCollabGuidance(
        assessCollabOpportunity({
          currentHost: 'dsh',
          detectedDrivers: localDriversForPrompt(),
          workspaceKind: 'remote',
          policy,
        }),
        { surface: 'dsh' },
      )
      if (collabHint) extra += `\n${collabHint}`
      return (
        '## Remote workspace\n' +
        `Current remote workspace: ${who}:${shown}\n` +
        'Use the rw_* tools (rw_list_dir / rw_read_file / rw_write_file / rw_edit / rw_exec / rw_search / rw_sync / rw_push / rw_download / rw_upload) to inspect and act on files on the remote host. Treat this directory as the working root for this task.\n' +
        `\`@path\` mentions in this conversation name files under THAT remote root (\`@src/main.c\` = ${shown}/src/main.c). ` +
        'The rw_* tools take such paths as workspace-relative and resolve them against this root. ' +
        `The harness's built-in local tools (read / write / edit / grep / glob / working_directory / local shell) only see the LOCAL mirror of this directory${mirrorNote}, which stays empty until rw_sync — use rw_read_file / rw_list_dir / rw_search / rw_exec for remote files, or rw_download to fetch a specific remote file locally.\n` +
        'Creating a file with local write/edit, a local shell, or Python does NOT save it on the remote host. Native write/edit mutations are refused in remote sessions: use rw_write_file / rw_edit or rw_exec to create and modify remote results. For an already-local artifact, explicitly use rw_push / rw_upload and verify it through rw_read_file or rw_stat before claiming it is saved remotely or giving a remote file link. run_code/PTC remains available for orchestration; its raw local filesystem IO is still LOCAL.\n' +
        extra
      )
    },
  })

  // ── local-session tool visibility (issues #63 / #117) ────────────────────
  // All rw_* tools register globally (at registration time there is no session
  // to consult). A scoped restriction is the primary filter: DSH feeds the
  // SAME visible set to native schemas, the PTC SDK, run_code bindings and
  // dispatch. Filtering assembled.tools alone cannot touch the PTC SDK, which
  // is rendered from scope visibility before the assemble waterfall runs.
  //
  // Use deny, not an allowlist containing only the bootstrap tools: an allow
  // filter applies to every inherited tool and would hide unrelated Harness
  // capabilities too. Existing agents must be covered because this plugin
  // hot-reloads; created/disposed listeners cover the normal agent lifecycle.
  const localToolRestrictions = new Map()
  const localToolNames = tools.map((t) => t.name)
  const officialToolRestrictions = new Map()
  // A GET or host event can start cleanup before prompt assembly reaches it.
  // Share the in-flight promise so subsequent callers still wait for disposal.
  const officialCleanup = new WeakMap()
  const syncOfficialToolRestriction = (agent) => {
    const pending = officialCleanup.get(agent)
    if (pending) return pending.then(() => syncOfficialToolRestriction(agent))
    const agentCtx = agent && agent.ctx
    const agentTools = agentCtx && (typeof agentCtx.get === 'function' ? agentCtx.get('tools') : agentCtx.tools)
    if (!agentTools || typeof agentTools.restrict !== 'function') return
    const official = officialChoiceForAgent(agent).mode === 'official'
    const previous = officialToolRestrictions.get(agent)
    if (official && !previous) {
      try {
        const dispose = agentTools.restrict({ deny: localToolNames.filter(name => name !== OFFICIAL_TOOL_NAME) })
        if (typeof dispose === 'function') officialToolRestrictions.set(agent, dispose)
      } catch (error) {
        fileReferenceLog(`official tool restriction failed: ${(error && error.message) || error}`)
      }
    } else if (!official && previous) {
      return disposeOfficialToolRestriction(agent)
    }
  }
  const disposeOfficialToolRestriction = (agent) => {
    const dispose = officialToolRestrictions.get(agent)
    if (!dispose) return officialCleanup.get(agent) || Promise.resolve()
    officialToolRestrictions.delete(agent)
    const cleanup = Promise.resolve().then(() => dispose())
      .catch(error => fileReferenceLog(`official tool restriction cleanup failed: ${(error && error.message) || error}`))
      .finally(() => officialCleanup.delete(agent))
    officialCleanup.set(agent, cleanup)
    return cleanup
  }
  const installLocalToolRestriction = (agent) => {
    if (localToolRestrictions.has(agent)) return
    const mode = normalizeLocalTools(config.localTools)
    if (mode === 'all') return
    const cwd = agent && agent.session && agent.session.header && agent.session.header.cwd
    if (!cwd) return // no caller context → not definitively local
    const { remotePath, machine } = resolveMirrorForLocal(String(cwd))
    if (remotePath && machine) return // remote session → full surface
    const agentCtx = agent && agent.ctx
    // Optional service lookup avoids Cordis's "without inject" property error
    // on custom/older agent contexts; get() still preserves the caller scope.
    const agentTools = agentCtx && (typeof agentCtx.get === 'function' ? agentCtx.get('tools') : agentCtx.tools)
    // Older DSH versions without scoped restriction keep the native waterfall
    // fallback below instead of failing agent creation.
    if (!agentTools || typeof agentTools.restrict !== 'function') return
    const deny = mode === 'none'
      ? localToolNames
      : localToolNames.filter((name) => !LOCAL_BOOTSTRAP_TOOLS.includes(name))
    if (deny.length === 0) return
    try {
      const dispose = agentTools.restrict({ deny })
      if (typeof dispose === 'function') localToolRestrictions.set(agent, dispose)
    } catch (error) {
      // A creation listener must not reject the whole agent for a presentation
      // compatibility problem. Native filtering remains active; surface the
      // degraded PTC behavior instead of silently pretending it was fixed.
      fileReferenceLog(`local tool restriction failed: ${(error && error.message) || error}`)
    }
  }
  const disposeLocalToolRestriction = (agent) => {
    const dispose = localToolRestrictions.get(agent)
    if (!dispose) return Promise.resolve()
    localToolRestrictions.delete(agent)
    return Promise.resolve()
      .then(() => dispose())
      .catch((error) => fileReferenceLog(`local tool restriction cleanup failed: ${(error && error.message) || error}`))
  }
  // Agents is optional too. Re-scan existing agents whenever the service
  // restarts; creation events below cover agents added after that point.
  let agents
  const installAgentOverlays = (agentCtx) => {
    agents = typeof agentCtx.get === 'function' ? agentCtx.get('agents') : agentCtx.agents
    if (!agents || typeof agents.list !== 'function') return
    for (const agent of agents.list()) installLocalToolRestriction(agent)
    for (const agent of agents.list()) syncOfficialToolRestriction(agent)
    for (const agent of agents.list()) injectMemoryRecall(agent)
  }
  if (typeof ctx.inject === 'function') ctx.inject(['agents'], installAgentOverlays)
  else installAgentOverlays(ctx)
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }) => { installLocalToolRestriction(agent); syncOfficialToolRestriction(agent) })
    ctx.on('agent/created', ({ agent }) => injectMemoryRecall(agent))
    // Official UI and other Host plugins select through the same Session event.
    // Sync immediately: waiting for the next prompt waterfall is too late for
    // 0.2.3-alpha.4 / 0.3.0 first native schema after an external selection change.
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'workspace-root/change') return
      const agent = agents?.get(session.id)
      if (agent) syncOfficialToolRestriction(agent)
    })
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent) {
        officialSelections.delete(agent)
        // Both trackers keep per-agent state for the life of the process; drop
        // it with the agent so long-running hosts do not accumulate sessions.
        const sessionKey = agent.id || (agent.session && agent.session.id) || 'unscoped'
        instructionTracker.reset(sessionKey)
        const recallPrefix = sessionKey + '\u0000'
        for (const key of memoryRecallDelivered) if (key.startsWith(recallPrefix)) memoryRecallDelivered.delete(key)
      }
      void disposeLocalToolRestriction(agent)
      void disposeOfficialToolRestriction(agent)
    })
  }
  ctx.effect(
    () => () => Promise.all([
      ...[...localToolRestrictions.keys()].map((agent) => disposeLocalToolRestriction(agent)),
      ...[...officialToolRestrictions.keys()].map((agent) => disposeOfficialToolRestriction(agent)),
    ]),
    'dsh-remote.local-tool-visibility',
  )

  // Native/legacy fallback: the final per-request wire list also passes through
  // this waterfall. PTC keeps only run_code here; its SDK is handled by the
  // scoped restriction above. An assembly without agent/cwd is left alone,
  // matching bindingFor's "no caller context" semantics. Minimal embeddings
  // without event support retain the legacy full surface.
  if (typeof ctx.on === 'function') {
    ctx.on('system-prompt/assemble', async (_assembly, assembleContext, next) => {
      const agent = assembleContext && assembleContext.agent
      // Catch selections made through the official UI as well as our own
      // switch, BEFORE native schemas and the PTC SDK are assembled.
      await syncOfficialToolRestriction(agent)
      const assembled = await next()
      const choice = officialChoiceForAgent(agent)
      if (choice.mode === 'official') {
        return { ...assembled, tools: (assembled.tools || []).filter(tool => tool.name === OFFICIAL_TOOL_NAME || !String(tool.name || '').startsWith('rw_')) }
      }
      const mode = normalizeLocalTools(config.localTools)
      if (mode === 'all') return assembled
      const cwd = agent && agent.session && agent.session.header && agent.session.header.cwd
      if (!cwd) return assembled // no caller context → not definitively local
      const { remotePath, machine } = resolveMirrorForLocal(String(cwd))
      if (remotePath && machine) return assembled // remote session → full surface
      const tools = (assembled.tools || []).filter(
        (t) => !t.name || !t.name.startsWith('rw_') || (mode === 'bootstrap' && LOCAL_BOOTSTRAP_TOOLS.includes(t.name)),
      )
      return { ...assembled, tools }
    })
  }

  // ── dynamic remote instruction injection (issue #71) ──────────────────────
  // #68 delivered the STATIC half (shallow scan + mirror + prompt index). The
  // dynamic half the core does for local sessions was still missing, because
  // the core's incremental path is keyed on (a) the tool names read/write/edit
  // and (b) a `file_path` argument, and it expands scopes using LOCAL paths.
  // `rw_read_file` is named differently, takes `path`, and its argument is a
  // REMOTE absolute path — none of the three can ever line up.
  //
  // So the plugin does it itself, without touching core: after any successful
  // rw_* file touch, take the touched path's whole ancestor chain below the
  // workspace root, stat each level's base and local instruction files, and hand the
  // current contents to the model as ONE user message carrying our OWN source
  // kind. Consumers fall through unknown kinds, and the core's reconcile only
  // claims its own `agent-instructions` kind — which is exactly why the two
  // injection paths cannot fight over the same inbox slot.
  //
  // Everything here is best-effort: the hook never rejects, never blocks the
  // tool result, and treats an offline machine as "nothing to inject".
  if (typeof ctx.on === 'function') {
    ctx.on('tools/result', async (result, hookContext) => {
      try {
        const agent = hookContext && (hookContext.agent || (result && result.agent))
        const name = String((hookContext && hookContext.name) || (result && result.name) || '')
        // Only the tools that actually reach a remote file. `rw_exec` is
        // deliberately excluded: a shell command's argument is not a path we
        // can trust, and scanning arbitrary strings would be a guess.
        const TOUCH_TOOLS = new Set(['rw_read_file', 'rw_write_file', 'rw_edit', 'rw_list_dir'])
        if (!TOUCH_TOOLS.has(name)) return
        if (!agent || !agent.session || !agent.inbox) return
        const args = (hookContext && hookContext.arguments) || (result && result.arguments) || {}
        const rawPath = String(args.path || args.file_path || '')
        if (!rawPath) return
        const cwd = agent.session.header && agent.session.header.cwd
        if (!cwd) return
        const { remotePath, machine, mirrorDir } = resolveMirrorForLocal(String(cwd))
        if (!remotePath || !machine) return // a LOCAL session: the core owns it
        const touched = resolveRemoteWorkspacePath(remotePath, rawPath, mirrorDir)
        // Reading the workspace root itself adds no chain (the core's baseline
        // already covers `<root>/AGENTS.md`), so skip before burning the 30s
        // throttle or opening an SFTP channel.
        if (!descendantDirs(remotePath, touched).length) return
        const sessionId = agent.id || agent.session.id || 'unscoped'
        if (instructionTracker.throttled(sessionId)) return
        const pool = poolForMachine(machine)
        // Never let a slow/offline machine hold the tool result: the sweep runs
        // against a short-lived SFTP surface and any failure is swallowed.
        const sftp = await pool.sftp()
        instructionTracker.swept(sessionId)
        const { items, removed } = await refreshTouched({
          sftp, remoteRoot: remotePath, touched, mirrorDir, tracker: instructionTracker, sessionId,
        })
        if (!items.length && !removed.length) return
        const platform = pool.platform
        const msg = buildInstructionMessage(items, removed, {
          // Items carry an ABSOLUTE `remote` path; removed entries carry a
          // workspace-RELATIVE rel. Prefix only the latter — always joining
          // would double the root prefix (caught by the issue #71 live E2E).
          display: (p) => {
            const s = String(p)
            const abs = s.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(s)
            return toDisplayPath(abs ? s : joinRemotePath(remotePath, s), platform)
          },
          createUserMessage: userMessageFactory(),
        })
        if (!msg) return
        agent.inbox.prepend('next-step', msg)
      } catch { /* best effort — an injection failure must never break the tool */ }
    })
  }

  // Remote skill catalogs are cached by cwd/revision. Invalidate after any
  // operation that MAY have changed the remote (a failed/partial write counts
  // too), but never after caller cancellation. rw_push has its own settlement
  // hook above; rw_sync only downloads and need not invalidate.
  if (remoteSkills && typeof ctx.on === 'function') {
    const SKILL_MUTATIONS = new Set([
      'rw_write_file', 'rw_edit', 'rw_append', 'rw_remove', 'rw_move',
      'rw_mkdir', 'rw_upload', 'rw_exec',
      // Rebinding a workspace/connection must not resurrect the old catalog.
      'rw_connect', 'rw_pick_workspace', 'rw_disconnect',
    ])
    ctx.on('tools/result', (result, hookContext) => {
      try {
        const name = String((hookContext && hookContext.name) || (result && result.name) || '')
        if (!SKILL_MUTATIONS.has(name)) return
        const signal = (hookContext && hookContext.signal) || (result && result.signal)
        if (signal && signal.aborted) return
        remoteSkills.invalidate()
      } catch { /* cache invalidation is best-effort and never blocks the tool */ }
    })
  }

  // ── memory digest suggestion (design §4.3) ──────────────────────────────
  // After N successful-ish rw_exec calls in one REMOTE session, nudge ONCE:
  // "if you learned something durable, offer rw_memory_write". Never writes
  // automatically — the model drafts, the user confirms (same policy as the
  // rest of the memory surface).
  if (typeof ctx.on === 'function') {
    const memoryExecCounts = new WeakMap()
    const memorySuggested = new WeakSet()
    ctx.on('tools/result', (result, hookContext) => {
      try {
        const m = memoryConfig()
        if (m.enabled === false) return
        const threshold = Number(m.digestSuggestAfter) || 0
        if (threshold <= 0) return
        const name = String((hookContext && hookContext.name) || (result && result.name) || '')
        if (name !== 'rw_exec') return
        const agent = hookContext && hookContext.agent
        if (!agent || !agent.session || !agent.session.header) return
        const signal = (hookContext && hookContext.signal) || (result && result.signal)
        if (signal && signal.aborted) return
        const cwd = agent.session.header.cwd
        if (!cwd) return
        const { remotePath, machine } = resolveMirrorForLocal(String(cwd))
        if (!remotePath || !machine) return // local session: no memory surface by default
        const count = (memoryExecCounts.get(agent) || 0) + 1
        memoryExecCounts.set(agent, count)
        if (count < threshold || memorySuggested.has(agent)) return
        memorySuggested.add(agent)
        const msg = buildMemoryDigestSuggestionMessage({ createUserMessage: userMessageFactory() })
        if (msg && agent.inbox && typeof agent.inbox.prepend === 'function') agent.inbox.prepend('next-step', msg)
      } catch { /* the suggestion is advisory and must never break the tool */ }
    })
  }

  // ── slash commands ─────────────────────────────────────────────────────────
  // Register on every Commands service instance and isolate duplicate-name
  // failures, so coexistence with another `/remote` provider cannot fail the
  // whole plugin (#390). A late/restarted Commands service gets all commands.
  registerCommandDefinitions(ctx, [{
    name: 'remote',
    description: 'Show the current remote workspace / connection status, active forwards, and how to use remote tools.',
    handler: (invocation) => {
      const s = status()
      const fwd = s.forwards.filter((f) => f.active)
      return {
        kind: 'success',
        text:
          `Remote host: ${s.username}@${s.host || '<none>'} (connected: ${s.connected}, source: ${s.activeSource})\n` +
          `Remote workspace: ${s.workspace || '(none)'}\n` +
          `Host key: ${s.hostKeyKnown ? 'trusted ✓' : 'not yet trusted'} (mode=${s.hostKeyMode})\n` +
          (s.hostKeyKnown ? `  — if the key changed / was mistrusted, run /remote-forget-key\n` : '') +
          (fwd.length ? `Active forwards:\n${fwd.map((f) => `  ${f.direction} 127.0.0.1:${f.listenPort} → ${f.targetHost}:${f.targetPort}`).join('\n')}\n` : '') +
          `\nUse tools: rw_list_dir / rw_read_file / rw_edit / rw_exec / rw_search / rw_forward.` +
          (s.workspace ? `\nCurrently working in ${s.workspace}.` : ''),
      }
    },
  }, {
    name: 'remote-forget-key',
    description: 'Drop the trusted host-key record for the current machine so the next connect re-records it.',
    handler: () => {
      createHostKeyGuard(config, knownHostsFile()).forgetHost()
      return { kind: 'success', text: `forgot host key for ${config.host || '<none>'}:${config.port} — the next connect will re-record it.` }
    },
  }, {
    name: 'remote-ignore',
    description: 'Show the mirror ignore rules file location and the current default patterns (gitignore syntax).',
    handler: () => {
      return {
        kind: 'success',
        text:
          `Ignore file: ${ignoreFile()}\n(defaults merged with the file; gitignore syntax, '#' comments)\n\nDefault patterns:\n${DEFAULT_IGNORE.map((p) => '  ' + p).join('\n')}`,
      }
    },
  }], typeof ctx.get === 'function' ? ctx.get('logger') : console)

  // ── JSON endpoints for settings UI ─────────────────────────────────────────
  const sendJson = (res, status, body) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }
  const MAX_BODY_BYTES = 1024 * 1024
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = []
      let total = 0
      let settled = false
      const cleanup = () => {
        req.removeListener('data', onData)
        req.removeListener('end', onEnd)
        req.removeListener('error', onError)
        req.removeListener('aborted', onAborted)
      }
      const fail = (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }
      const onData = (c) => {
        if (settled) return
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8')
        total += buf.length
        if (total > MAX_BODY_BYTES) {
          const err = new Error('request body too large')
          err.httpStatus = 413
          if (typeof req.resume === 'function') req.resume()
          fail(err)
          return
        }
        chunks.push(buf)
      }
      const onEnd = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve(total ? Buffer.concat(chunks, total).toString('utf8') : '')
      }
      const onError = (err) => fail(err)
      const onAborted = () => {
        const err = new Error('request aborted')
        err.httpStatus = 400
        fail(err)
      }
      req.on('data', onData)
      req.on('end', onEnd)
      req.on('error', onError)
      req.on('aborted', onAborted)
    })

  /** Parse a JSON *object* request body.
   *
   * Throws an Error carrying `httpStatus: 400` when the body is not valid JSON
   * or not an object, so a route can answer `400 + {ok:false, error}` instead of
   * rejecting the handler — a rejected handler makes dsh-host-webserver reply
   * with an empty 400 that carries neither Content-Type nor a reason, which is
   * exactly the "everything is just HTTP 400" symptom of issue #30. */
  const parseJsonObject = (raw) => {
    let parsed
    try {
      parsed = JSON.parse(raw || '{}')
    } catch (e) {
      const err = new Error(`请求体不是合法 JSON：${String((e && e.message) || e)}`)
      err.httpStatus = 400
      throw err
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('请求体必须是一个 JSON 对象')
      err.httpStatus = 400
      throw err
    }
    return parsed
  }

  // ── 在本机打开一个文件/目录（审计日志用）───────────────────────────────
  /**
   * Ask the OPERATING SYSTEM to open (or reveal) a path on the machine running this
   * host, and report what happened.
   *
   * Deliberately narrow: the caller may only pass a path the plugin itself computed
   * (the audit log), never an arbitrary one from a request — this is a "show me my
   * log" affordance, not a file launcher for the browser.
   *
   * Resolves `{ok, how}` on success and `{ok:false, error, httpStatus}` on failure, so
   * every route can answer with a reason instead of an empty 500. Headless hosts
   * (servers, CI, no desktop) fail here by design — the audit router turns that into
   * "here is the path, open it yourself" instead of pretending.
   *
   * @param {string} target - absolute path to open.
   * @param {'open'|'reveal'} [action] - open with the default app, or reveal in the
   *   file manager.
   */
  const openLocalPath = (target, action = 'open') => new Promise((resolve) => {
    if (String(process.env.DSH_REMOTE_NO_NATIVE_DIALOG || '') && process.env.DSH_REMOTE_NO_NATIVE_DIALOG !== '0') {
      return resolve({ ok: false, error: '本机没有桌面环境（DSH_REMOTE_NO_NATIVE_DIALOG），请直接用编辑器打开下面这个路径', httpStatus: 501 })
    }
    let bin
    let args
    if (process.platform === 'darwin') {
      bin = 'open'; args = action === 'reveal' ? ['-R', target] : [target]
    } else if (process.platform === 'win32') {
      // `explorer.exe <path>` opens; `explorer.exe /select,<path>` highlights.
      bin = 'explorer.exe'
      args = action === 'reveal' ? [`/select,${target}`] : [target]
    } else {
      // No portable "reveal" on Linux; open with the desktop opener either way.
      bin = 'xdg-open'; args = [action === 'reveal' ? path.dirname(target) : target]
    }
    try {
      execFile(bin, args, { timeout: 15000, maxBuffer: 1 << 20 }, (err, _stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') {
            return resolve({ ok: false, error: `本机找不到 ${bin}，无法自动打开；请直接打开 ${target}`, httpStatus: 501 })
          }
          // explorer.exe returns 1 even when it succeeds; only Windows ignores
          // non-zero exit codes. On Linux/macOS a non-zero exit (e.g. headless
          // xdg-open exit 3/4) must report failure so callers fall back cleanly.
          if (process.platform !== 'win32') {
            const detail = String(stderr || err.message || '').trim().split('\n')[0]
            return resolve({ ok: false, error: `无法用 ${bin} 打开 ${target}${detail ? '：' + detail : ''}`, httpStatus: 500 })
          }
        }
        resolve({ ok: true, how: `${bin} ${args.join(' ')}` })
      })
    } catch (err) {
      resolve({ ok: false, error: String((err && err.message) || err), httpStatus: 500 })
    }
  })

  // ── 本机目录选择器：DSH directoryPicker 服务优先，缺位/非原生则自持兜底 ──
  const PICK_TIMEOUT_MS = 120000
  const runPick = (bin, args, opts = {}) =>
    new Promise((resolve, reject) => {
      // SIGKILL on timeout: a chooser that ignores SIGTERM (osascript does) keeps
      // its modal panel on the host's screen long after the request died.
      execFile(bin, args, { timeout: PICK_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err) {
          const code = err.code
          const msg = String(stderr || '')
          const linuxCancelled = opts.linuxCancelCode1 && code === 1
            && !/cannot open display|could not connect to display|no protocol specified|failed to connect|unable to init/i.test(msg)
          if ((code === 1 && /(?:user canceled|-128)/i.test(msg)) || linuxCancelled) return resolve({ cancelled: true })
          if (err.signal || err.killed) return reject(new Error('目录选择已超时，请重试或直接在输入框填本地路径'))
          if (code === 'ENOENT') return reject(Object.assign(new Error('未找到目录选择器程序 ' + bin), { code }))
          return reject(new Error((msg.trim() || (err && err.message) || '无法打开系统文件夹选择器').split('\n')[0]))
        }
        resolve(decodePickStdout(stdout, { base64: !!opts.base64 }))
      })
    })
  const pickLocalNative = async () => {
    const platform = process.platform
    // Escape hatch for non-interactive hosts and for the test suite: opening a
    // real OS folder dialog from a request handler means the REQUEST waits for a
    // human. In a headless host (or CI) that is a hang nobody can see or cancel —
    // the route then falls back to its browse capability / "type the path" hint.
    if (String(process.env.DSH_REMOTE_NO_NATIVE_DIALOG || '') && process.env.DSH_REMOTE_NO_NATIVE_DIALOG !== '0') {
      throw new Error('已禁用本机目录选择器对话框（DSH_REMOTE_NO_NATIVE_DIALOG）—— 请直接在输入框填本地路径')
    }
    if (platform === 'darwin') {
      return runPick('osascript', ['-e', 'set selectedFolder to choose folder with prompt "Select Workspace Directory"', '-e', 'POSIX path of selectedFolder'])
    }
    if (platform === 'linux') {
      try {
        return await runPick('zenity', ['--file-selection', '--directory', '--title=Select Workspace Directory'], { linuxCancelCode1: true })
      } catch (err) {
        if (err && err.code === 'ENOENT') return runPick('kdialog', ['--getexistingdirectory', '.', '--title', 'Select Workspace Directory'], { linuxCancelCode1: true })
        throw err
      }
    }
    if (platform === 'win32') {
      // The selected path leaves PowerShell base64(UTF-8)-encoded so a Chinese
      // folder name survives the GBK console → UTF-8 Node decode (issue #58).
      return runPick('powershell', ['-NoProfile', '-STA', '-Command', win32FolderPickScript()], { base64: true })
    }
    throw new Error('当前系统不支持自动打开目录选择器，请在输入框直接填本地路径')
  }

  /** The ctx.directoryPicker capability object, or null when the service is
   * absent/unusable. Never throws — callers fall through to pickLocalNative. */
  const localPickCapability = async () => {
    const dp = (ctx && typeof ctx.get === 'function') ? (ctx.get('directoryPicker') || null) : null
    if (!dp || typeof dp.capability !== 'function') return null
    try {
      return await Promise.resolve(dp.capability())
    } catch {
      return null
    }
  }

  /** Windows has no single filesystem root — enumerate fixed/mapped drive
   * letters so the in-app browser can switch between them (the browse
   * backend's crumbs stop at the current drive's root). Empty on POSIX. */
  const listLocalDrives = () => {
    if (process.platform !== 'win32') return []
    const out = []
    for (let i = 67; i <= 90; i++) { // C..Z (A/B are legacy floppy — skip)
      const root = String.fromCharCode(i) + ':\\'
      try {
        statSync(root)
        out.push({ name: root.slice(0, -1), path: root })
      } catch {}
    }
    return out
  }

  /**
   * Give a freshly created mirror a host-qualified Workspace title.
   *
   * DSH's Workspace Create API accepts a path only (`WorkspaceCreateRequest`),
   * and the resulting title is the basename of the registered directory. For a
   * remote workspace that directory is the LOCAL mirror, so a remote
   * `/mnt/xdfs` and a local `/mnt/xdfs` both become "xdfs" — impossible to tell
   * apart in the workspace list. Creating the record HERE first closes that
   * hole: the core's later `workspace.create(<mirror>)` resolves the canonical
   * path to this record and reuses it WITHOUT touching the title.
   *
   * Never renames: a mirror that is already a workspace (possibly renamed by
   * the user) keeps its title. Best-effort by contract — an older host without
   * `ctx.workspaceRegistry`, or a rejected create, must never fail the mirror
   * the picker already committed.
   *
   * @param {string} localDir - local mirror directory (the Workspace path).
   * @param {string} remotePath - remote directory the mirror represents.
   * @param {object|null} machine - machine the mirror belongs to.
   * @returns {Promise<object|undefined>} the created Workspace, when created.
   */
  const registerMirroredWorkspace = async (localDir, remotePath, machine, signal) => {
    try {
      const registry = ctx && typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      if (!registry || typeof registry.create !== 'function') return undefined
      if (typeof registry.resolveByPath === 'function' && await registry.resolveByPath(localDir)) return undefined
      const base = remoteWorkspaceTitle(remotePath, machine)
      const taken = typeof registry.list === 'function'
        ? new Set(registry.list().map((w) => String((w && w.title) || '')))
        : new Set()
      let title = base
      for (let n = 2; taken.has(title); n += 1) title = base + '-' + n
      if (signal && signal.aborted) return undefined
      return await registry.create(localDir, title)
    } catch {
      return undefined
    }
  }

  /** Add/update one machine. Shared by POST /dsh-remote/machines and the
   *  in-process API (`upsertMachine`). Returns the shape the route sends minus
   *  `ok`; throws HOST_REQUIRED (httpStatus 400) for a missing host, which the
   *  route maps back to its historical 400 response. */
  const upsertMachineRecord = async (body) => {
    let warning = ''
    let warningDetail = ''
    const host = String(body.host || '').trim()
    if (!host) throw codedError('HOST_REQUIRED', 'host required', { httpStatus: 400 })
    const id = body.id || machineId()
    const i = machineIndex(id)
    const prev = i >= 0 ? machines[i] : null
    const credBackend = (body.credentialBackend === 'plain' || body.encryptPassword === false) ? 'plain'
      : (body.encryptPassword ? platformBackend() : (prev && prev.credentialBackend ? prev.credentialBackend : 'plain'))
    // Issue #212: the per-machine plain-login terminal flag. An omitted flag
    // keeps the stored one (older clients, partial API updates); an explicit
    // boolean wins — including false, which clears it.
    const keepNoCommand = body.terminalNoCommand === undefined
      ? !!(prev && prev.terminalNoCommand)
      : !!body.terminalNoCommand
    const preference = body.backend ?? prev?.backend
    let rec = {
      id,
      name: String(body.name || '').trim() || host,
      host,
      // Issue #38: an ALIAS machine stores only the Host line of
      // ~/.ssh/config — HostName/user/port/key are resolved live at
      // every connect instead of being copied into the registry.
      useSshConfig: !!body.useSshConfig,
      port: Number(body.port) || 22,
      username: String(body.username || '').trim() || 'root',
      password: '',
      // An OMITTED `privateKeyPath` keeps the stored one; an explicit
      // empty string clears it (that is what the form sends when the user
      // empties the box). A partial update from an API/agent caller used
      // to silently wipe the key path, leaving a machine that can only
      // fail to authenticate — the same data-loss class as the passphrase.
      privateKeyPath: body.privateKeyPath === undefined
        ? String((prev && prev.privateKeyPath) || '')
        : String(body.privateKeyPath || '').trim(),
      // An EMPTY passphrase from the form means "unchanged", not
      // "delete it": the value is never echoed back to the browser, so
      // an edit that touched any other field used to silently wipe a
      // saved private-key passphrase (and the next connect then failed
      // with "no passphrase given" for a key that had been working).
      passphrase: String(body.passphrase || (prev && prev.passphrase) || ''),
      workspace: String(body.workspace || '').trim(),
      hostKeyMode: body.hostKeyMode || '',
      useAgent: !!body.useAgent,
      keyboardInteractive: !!body.keyboardInteractive,
      // #572: a fallback for today's missing key must not rewrite an
      // explicit native choice. Unspecified new machines retain #51 defaults.
      backend: preference === 'native' || preference === 'openssh' ? preference : '',
      sshBinary: String(body.sshBinary || '').trim(),
      ...(keepNoCommand ? { terminalNoCommand: true } : {}),
      // Issue #206: the per-machine shell. A form that omits it (or an older
      // client) keeps the stored value — a rebuild that dropped the field used
      // to wipe a hand-edited shell on the next save (picking a workspace was
      // enough); an explicit '' clears it.
      shell: body.shell === undefined
        ? String((prev && prev.shell) || '')
        : String(body.shell || '').trim(),
      // Issue #54: the per-machine `dsh web` launch command was only
      // ever writable by the deploy flow or by hand-editing
      // machines.json — the README told users to set it and the
      // settings UI offered nowhere to type it. It is an ordinary
      // machine field now; empty means "fall back to the global
      // webAttachCommand".
      webAttachCommand: body.webAttachCommand === undefined
        ? String((prev && prev.webAttachCommand) || '')
        : String(body.webAttachCommand || '').trim(),
      // Issue #125: the discover command follows the same merge rule — a form
      // that omits it keeps the stored value, an explicit '' clears it.
      webAttachDiscoverCommand: body.webAttachDiscoverCommand === undefined
        ? String((prev && prev.webAttachDiscoverCommand) || '')
        : String(body.webAttachDiscoverCommand || '').trim(),
      // Group labels (host organisation). Merge-only: a request that
      // omits them keeps the stored values instead of wiping them.
      ...normalizeMachineGroup({
        environment: body.environment === undefined ? (prev && prev.environment) : body.environment,
        location: body.location === undefined ? (prev && prev.location) : body.location,
        description: body.description === undefined ? (prev && prev.description) : body.description,
        tags: body.tags === undefined ? (prev && prev.tags) : body.tags,
      }),
      // A jump host the form did not mention is KEPT (omitted ≠
      // removed), and a jump PASSWORD the form did not re-supply is
      // kept too: the settings page never receives it back, so an edit
      // used to strip the bastion credential and the machine could
      // only fail at connect time.
      proxy: body.proxy === undefined
        ? (prev && prev.proxy && prev.proxy.host ? prev.proxy : undefined)
        : (body.proxy && body.proxy.host ? {
            host: String(body.proxy.host),
            port: Number(body.proxy.port) || 22,
            username: String(body.proxy.username || '').trim(),
            password: String(body.proxy.password || (prev && prev.proxy && prev.proxy.password) || ''),
            privateKeyPath: String(body.proxy.privateKeyPath || '').trim(),
          } : undefined),
      credentialBackend: credBackend,
      recentWorkspaces: prev && prev.recentWorkspaces ? prev.recentWorkspaces : [],
      lastConnectedAt: prev && prev.lastConnectedAt ? prev.lastConnectedAt : null,
      latencyMs: prev && prev.latencyMs ? prev.latencyMs : null,
      ...((typeof body.hidden === 'boolean' ? body.hidden : !!(prev && prev.hidden)) ? { hidden: true } : {}),
    }
    let deletePreviousSecret = false
    if (body.password) {
      // Issue #30: `saveSecret()` is best-effort — the old code threw
      // its result away and kept `password: ''`, so on Windows (DPAPI
      // missing the System.Security assembly) the machine was saved
      // WITHOUT any credential and every later connect failed with no
      // visible reason. Now a failed OS-store write falls back to
      // plaintext and is reported to the UI.
      const persisted = await persistPassword({
        backend: credBackend,
        machineId: id,
        password: body.password,
        secretsDir: secretsDir(),
        onStoreFailure: config.credentialFallback === 'plain' ? 'plain' : 'refuse',
      })
      rec.credentialBackend = persisted.credentialBackend
      rec.password = persisted.password
      // Record WHERE the secret ended up, so the settings page can say
      // "已保存" for a keychain machine too (its record carries an
      // empty `password` by design).
      rec.secretStored = persisted.stored === 'secret'
      deletePreviousSecret = persisted.stored === 'plain' && prev?.credentialBackend && prev.credentialBackend !== 'plain'
      if (persisted.warning) {
        warning = persisted.warning
        warningDetail = persisted.error
      }
    } else if (prev) {
      // No password typed: keep whatever the machine already had —
      // the plaintext copy AND the keychain flag. Both directions of toggling
      // "加密保存密码" must actually MOVE the secret (or preserve the previous
      // backend on failure), never leaving plaintext behind or orphaning keys.
      rec.password = prev.password || ''
      rec.secretStored = prev.secretStored
      const prevKeychain = !!(prev.credentialBackend && prev.credentialBackend !== 'plain')
      const wantKeychain = !!(credBackend && credBackend !== 'plain')
      if (wantKeychain && !prevKeychain && prev.password) {
        const persisted = await persistPassword({
          backend: credBackend,
          machineId: id,
          password: prev.password,
          secretsDir: secretsDir(),
          onStoreFailure: config.credentialFallback === 'plain' ? 'plain' : 'refuse',
        })
        if (persisted.stored === 'none') {
          // A migration needs both copies until the new one is committed.
          throw new Error('Could not move the existing password to the OS credential store. The saved machine is unchanged.')
        }
        rec.credentialBackend = persisted.credentialBackend
        rec.password = persisted.password
        rec.secretStored = persisted.stored === 'secret'
        if (persisted.warning) {
          warning = persisted.warning
          warningDetail = persisted.error
        }
      } else if (credBackend === 'plain' && prevKeychain) {
        let migrated = false
        try {
          const existing = await machinePassword(prev)
          if (existing) {
            rec.password = existing
            rec.secretStored = false
            rec.credentialBackend = 'plain'
            deletePreviousSecret = true
            migrated = true
          }
        } catch { /* keep the keychain copy; the next connect still works */ }
        if (!migrated) {
          rec.credentialBackend = prev.credentialBackend
          rec.secretStored = prev.secretStored
        }
      }
    }
    if (!rec.backend) rec.backend = backendFor(resolveSshSettings(rec), baseDefaults)
    // Re-resolve the index after awaiting OS keychain I/O: a concurrent delete
    // or store.refresh() may have shifted the array since `i` was computed.
    const idx = machineIndex(id)
    if (prev && idx < 0) throw codedError('REGISTRY_CONFLICT', 'Machine removed during save', { httpStatus: 409 })
    if (idx >= 0) machines[idx] = rec; else machines.push(rec)
    // Issue #13: saving a machine must NOT make it the active
    // remote context. `currentId` stays untouched on add/update —
    // only an explicit "设为当前" (or rw_connect) activates one.
    // keepCurrentKey:false leaves the stored `currentId` byte-for-byte
    // alone, so a fresh registry stays "no choice yet" (not an
    // explicit none) and a previously-cleared registry stays cleared.
    saveMachines(machines, store.currentId, false)
    // Use the merged record for the response and the managed SSH config.
    rec = machines[machineIndex(id)]
    // Keep the previous copy until the registry write has succeeded.
    if (deletePreviousSecret) await deleteSecret(id, secretsDir()).catch(() => {})
    // Editing the ACTIVE machine must re-point the live pool, not just the
    // registry. The pool keeps the target it was APPLIED with, and every
    // forward start / rw_* call dials through it — so without this the settings
    // page showed the new address while 启动 still connected to the old one
    // ("ssh: connect to host <old>: Host is down"). setTarget() closes a live
    // connection only when an identity field actually changed.
    let poolWarning = ''
    if (!ephemeral && store.currentId === rec.id) {
      try {
        await applyActiveMachine()
      } catch (err) {
        poolWarning = String((err && err.message) || err)
      }
    }
    // Issue #67: an EDITED connection identity (host/user/port) must
    // carry the machine's existing workspaces over — without this the
    // mirrors stayed bound to the old address and the user had to
    // create (and re-sync) a brand-new workspace for the new IP.
    let reboundMirrors = 0
    if (i >= 0 && prev) {
      try { reboundMirrors = rebindMirrors(prev, rec) } catch { /* best effort */ }
    }
    // Issue #50: host/user/port/key have ONE home — ~/.ssh/config.
    // Saving a literal machine upserts a marker-tagged Host block,
    // so the file and the registry can never drift; the record's
    // copy remains only as a fallback for a missing/renamed block.
    // A Host block the USER wrote for the same name is never
    // touched — the conflict is reported instead. Failures here are
    // best-effort: the registry copy is already saved.
    let sshConfigWarning = ''
    if (!rec.useSshConfig) {
      try {
        const raw = readRawSshConfig(sshConfigPath())
        let next = upsertManagedHostBlock(raw, {
          alias: rec.host,
          hostName: rec.host,
          user: rec.username,
          port: rec.port,
          identityFile: rec.privateKeyPath,
        })
        // A RENAMED machine leaves the old managed block behind, and
        // that block is the plugin's own artifact of the edit —
        // retire it. (Deleting a machine removes nothing: the Host
        // block is the user's ssh access, not plugin state.)
        if (prev && prev.host && prev.host !== rec.host && !prev.useSshConfig) {
          const rm = removeManagedHostBlock(next.text, prev.host)
          next = { status: rm.status === 'removed' && next.status === 'unchanged' ? 'updated' : next.status, text: rm.text }
        }
        if (next.status === 'conflict') {
          sshConfigWarning = `~/.ssh/config already names "${rec.host}" in a Host block that is not managed by dsh-remote — it was left untouched, and it now wins over the saved copy.`
        } else if (next.status === 'appended' || next.status === 'updated') {
          writeSshConfig(next.text, sshConfigPath())
          sshConfigCache = { text: '', at: 0 }
        }
      } catch (sshErr) {
        sshConfigWarning = `could not update ~/.ssh/config (${String((sshErr && sshErr.message) || sshErr)}); the registry copy was saved.`
      }
    }
    return {
      machine: sanitizeMachine(rec),
      machines: machinesForClient(),
      currentId: store.currentId,
      ...(reboundMirrors ? { reboundMirrors } : {}),
      ...(warning ? { warning, warningDetail } : {}),
      ...(sshConfigWarning ? { sshConfigWarning } : {}),
      ...(poolWarning ? { poolWarning } : {}),
    }
  }

  /** Delete one machine (never auto-promotes a sibling). Shared by the
   *  delete route and the in-process API; throws MACHINE_NOT_FOUND.
   *  @param {string} id - machine id. */
  const removeMachineRecord = async (id) => {
    const i = machineIndex(String(id || ''))
    if (i < 0) throw codedError('MACHINE_NOT_FOUND', 'machine not found', { httpStatus: 404 })
    const m = machines[i]
    machines.splice(i, 1)
    const wasCurrent = store.currentId === m.id
    if (wasCurrent) {
      // Issue #13: deleting the current machine leaves NO active
      // remote context (never auto-promote a sibling — that would
      // make an unrelated machine leak into the session again).
      saveMachines(machines, null)
      store.currentId = null
      await clearActiveMachine()
    } else {
      saveMachines(machines, store.currentId, false)
    }
    if (m.credentialBackend && m.credentialBackend !== 'plain') {
      await deleteSecret(m.id, secretsDir()).catch(() => {})
    }
    return { machines: machinesForClient(), currentId: store.currentId }
  }

  /** Unpersisted connectivity probe: dial once with the credentials a REAL
   *  connect would use (form values override, blanks fall back to the stored
   *  record), report latency/platform/shell. Shared by POST
   *  /dsh-remote/test-connect and the in-process API; throws on failure. */
  const probeMachineRecord = async (body) => {
    // ── The probe must dial with the credentials a REAL connect would use.
    //
    // Stored secrets never travel back to the browser (see
    // sanitizeMachine), so "编辑一台已经连接成功的机器 → 点测试连接" posted an
    // EMPTY password while the machine itself connected fine through the
    // pool's keychain/plaintext resolver. Every such probe died with
    // `no credentials: set a password, a privateKeyPath, or enable
    // useAgent to connect` — the error said "you configured nothing" about
    // a machine that was visibly working.
    //
    // So: resolve the saved record (by id when the form is editing one,
    // else by identity) and merge — form values override, blanks fall back
    // to the stored record. The resolved password is then ALSO exposed as a
    // lazy resolver so an OS-keychain machine behaves exactly like a real
    // connect (read on demand, never logged).
    const savedRec = (() => {
      const byId = body.id ? machines[machineIndex(String(body.id))] : null
      if (byId) return byId
      // No id (a fresh form that happens to match a saved machine): match on
      // the identity the form is about to dial.
      const hit = machineRecordFor({
        host: String(body.host || ''),
        port: Number(body.port) || 22,
        username: String(body.username || ''),
      })
      return hit || null
    })()
    const savedPassword = savedRec ? await machinePassword(savedRec) : ''
    const cred = resolveProbeCredentials(body, savedRec, savedPassword)
    // Issue #575: the saved record's secrets may only be used while the probe
    // still dials THAT record's endpoint. resolveProbeCredentials already gates
    // the merge, but the lazy (keychain) resolver and the backend decision below
    // must obey the same rule — otherwise an edit that changed `host` dialed the
    // NEW address with the OLD password at authentication time.
    const savedSecretsApply = !!savedRec && cred.identityMatched === true
    // Issue #38: "test" on an ssh-config ALIAS resolves the alias first —
    // the form holds the alias name, not the host it points at.
    const aliasTarget = body.useSshConfig
      ? resolveMachineSshConfig({
          host: String(body.host || ''),
          port: Number(body.port) || 22,
          username: String(body.username || ''),
          privateKeyPath: String(cred.privateKeyPath || ''),
          proxy: cred.proxy,
          useSshConfig: true,
        }, { text: sshConfigText() })
      : null
    // Issue #50: a LITERAL host named by a Host block resolves through
    // the file as well — the probe must dial what a real connect would.
    const literalTarget = !body.useSshConfig
      ? resolveLiteralSshConfig({ host: String(body.host || '') }, { text: sshConfigText() })
      : null
    const probeTarget = aliasTarget || literalTarget
    // Issue #351: a ProxyCommand is a LOCAL command only `ssh` can run, and only
    // the ~/.ssh/config resolution above knows about it. Probing such a host with
    // the native backend dials the final address directly and reports a
    // handshake timeout for a host the real connect reaches fine — so the probe
    // takes the backend from the FINAL resolved target (lib/backend-choice.js),
    // exactly like the connect path does.
    const probeBackend = probeBackendFor({
      backend: cred.backend,
      password: cred.password,
      privateKeyPath: probeTarget?.privateKeyPath || cred.privateKeyPath,
      useAgent: cred.useAgent,
      keyboardInteractive: cred.keyboardInteractive,
      // #575: a leftover keychain flag from ANOTHER endpoint must not make the
      // probe believe it has a credential it may not use.
      secretStored: savedSecretsApply ? savedRec.secretStored : false,
      credentialBackend: savedSecretsApply ? savedRec.credentialBackend : undefined,
    }, probeTarget, config)
    // Issue #51: on the system-OpenSSH backend an alias is handed to `ssh`
    // VERBATIM (see connectTargetFor) — resolving it here would stop the
    // `Host` block from matching, so the ~/.ssh/config settings the probe
    // is supposed to validate would be silently skipped. Computed from the
    // FINAL backend, never from a pre-override one (#351).
    const probeIsOpenssh = isSystemOpenSshBackend({ backend: probeBackend })
    const probe = createPool({
      ...config,
      backend: probeBackend,
      host: probeTarget && !probeIsOpenssh ? probeTarget.host : String(body.host || config.host),
      port: (probeTarget && !probeIsOpenssh && probeTarget.port) ? probeTarget.port : (Number(body.port) || config.port),
      username: (probeTarget && !probeIsOpenssh && probeTarget.username) ? probeTarget.username : String(body.username || config.username),
      password: cred.password,
      // #575: an EXPLICITLY cleared key must stay cleared. The old fallback to
      // config.privateKeyPath (the ACTIVE machine's key) resurrected a credential
      // the form had just removed — and would test another machine's identity.
      privateKeyPath: (probeTarget && !probeIsOpenssh && probeTarget.privateKeyPath)
        ? probeTarget.privateKeyPath
        : String(cred.privateKeyPath || (cred.privateKeyPathProvided ? '' : config.privateKeyPath)),
      passphrase: cred.passphrase,
      // Auth METHOD flags come from the merge too: a machine that
      // authenticates through an agent or keyboard-interactive used to be
      // probed with `useAgent: false`, i.e. with no auth method at all.
      useAgent: cred.useAgent,
      agentSocket: (probeTarget && !probeIsOpenssh && probeTarget.agentSocket) || '',
      identitiesOnly: !!(probeTarget && !probeIsOpenssh && probeTarget.identitiesOnly),
      keyboardInteractive: cred.keyboardInteractive,
      ...(cred.hostKeyMode ? { hostKeyMode: cred.hostKeyMode } : {}),
      ...(cred.sshBinary ? { sshBinary: cred.sshBinary } : {}),
      proxy: (probeTarget && !probeIsOpenssh && probeTarget.proxy) ? probeTarget.proxy : cred.proxy,
      connectTimeoutMs: Math.min(Math.max(Number(body.connectTimeoutMs) || config.connectTimeoutMs, 2000), 30000),
      commandTimeoutMs: 10000,
    }, { knownHostsFile, opensshKnownHostsFile })
    // Same lazy resolution the active pool uses: if the merged password was
    // empty because the secret lives in the OS keychain, the pool asks again
    // at dial time instead of failing with "no credentials". Identity-gated
    // (#575): a probe that was re-pointed at another host must not fetch the
    // saved secret of the machine it stopped naming.
    probe.passwordResolver = async () => (savedSecretsApply ? machinePassword(savedRec || {}) : '')
    const started = Date.now()
    try {
      await probe.connect()
      // `echo ok`, not `true`: cmd.exe (default shell of a stock Windows OpenSSH
      // server) has no `true`, which made a healthy host probe as "unavailable".
      await probe.exec('echo ok', { timeoutMs: 10000 })
    } finally {
      probe.close()
    }
    const latencyMs = Date.now() - started
    // Alias-aware: the probe connects to the RESOLVED host, while the
    // registry stores the alias, so matching must go through the identity.
    const mi = machines.findIndex((m) => identityMatches(m, { host: probe.config.host, port: probe.config.port, username: probe.config.username }))
    if (mi >= 0) {
      machines[mi].lastConnectedAt = new Date().toISOString()
      machines[mi].latencyMs = latencyMs
      saveMachines(machines, store.currentId, false)
    }
    return {
      ok: true,
      host: probe.config.host,
      user: probe.config.username,
      latencyMs,
      lastConnectedAt: new Date().toISOString(),
      platform: probe.platform,
      shell: probe.shellMode,
      gitBash: probe.gitBashPath || '',
      // Tell the UI whether the probe leaned on the SAVED credential: with
      // an empty password box, "测试成功" otherwise looks impossible.
      usedSavedCredential: cred.usedSavedCredential,
      // Issue #38: tell the settings page where an alias resolved to (and
      // anything the plugin could not honour, e.g. a multi-hop ProxyJump).
      alias: aliasTarget ? { name: aliasTarget.alias, host: aliasTarget.host, port: aliasTarget.port, user: aliasTarget.username, warnings: aliasTarget.warnings } : null,
    }
  }
  // ── in-process host API (ctx.dshRemote) building blocks ───────────────────
  // lib/host-api.js owns the contract shaping (pure data, error codes,
  // subscribe); the functions below are the only bridge to this closure's
  // state. ONE implementation is the point: a second reader of machines.json
  // would see a stale snapshot, a second SSH pool would double every
  // connection, and two writers of saveMachines() race its whole-file rewrite.
  /** Log through the optional harness logger; never lets logging fail a call. */
  const hostLog = (level, message) => {
    try {
      const logger = ctx && typeof ctx.get === 'function' ? ctx.get('logger') : undefined
      if (logger && typeof logger[level] === 'function') logger[level](message)
    } catch { /* logging is best-effort */ }
  }

  /** One coded error for the in-process API. Host-side callers get a stable
   *  `.code` (contract vocabulary) plus `httpStatus` where the HTTP route has
   *  a historical status to preserve. */
  const codedError = (code, message, extra = {}) => {
    const e = new Error(message)
    e.code = code
    if (extra && typeof extra === 'object') Object.assign(e, extra)
    return e
  }

  /** Resolve a machine for the API: by id when given, else the ACTIVE machine
   *  (explicit current > ephemeral > config default, exactly like status()).
   *  Returns the RESOLVED connect identity — ssh-config aliases expanded, and
   *  folded back to the alias for the system-OpenSSH backend (which dials the
   *  alias itself), i.e. what applyActiveMachine writes into the shared config. */
  const resolveMachineForApi = (machineId) => {
    const id = String(machineId || '').trim()
    if (id) {
      const i = machineIndex(id)
      if (i < 0) throw codedError('MACHINE_NOT_FOUND', `machine not found: ${id}`)
      const rec = machines[i]
      const eff = withSshConfig(rec)
      const t = connectTargetFor(eff)
      return {
        record: rec,
        machineId: rec.id,
        name: String(rec.name || rec.host || ''),
        host: String(t.aliasNative ? t.host : (eff.host || '')),
        port: t.aliasNative ? 22 : (Number(eff.port) || 22),
        username: t.aliasNative ? '' : String(eff.username || ''),
        alias: aliasOf(eff),
        mirrorOrigin: mirrorOrigin(eff),
      }
    }
    const rec = store.currentId && machineIndex(store.currentId) >= 0 ? machines[machineIndex(store.currentId)] : null
    const m = activeMachine()
    if (!m || !m.host) {
      throw codedError('NO_ACTIVE_MACHINE', '当前没有活动远程机：请先在「远程工作区」设置里选择或连接一台机器。（保存的机器只是备用连接，不会自动成为当前机器。）')
    }
    const t = connectTargetFor(m)
    return {
      record: rec,
      machineId: rec ? rec.id : '',
      name: String((rec && rec.name) || m.name || m.host || ''),
      host: String(t.aliasNative ? t.host : (m.host || '')),
      port: t.aliasNative ? 22 : (Number(m.port) || 22),
      username: t.aliasNative ? '' : String(m.username || ''),
      alias: aliasOf(m),
      mirrorOrigin: mirrorOrigin(m),
    }
  }

  /** Binding for the API's listDir. Addressing priority (contract):
   *  machineId (that machine's own pool, no side effects) > the active machine
   *  (the same fallback the /ls route gets from resolveRequestBinding). */
  const listDirBindingForApi = async (opts = {}) => {
    const id = String((opts && opts.machineId) || '').trim()
    if (id) {
      const m = resolveMachineForApi(id)
      // The per-machine pool keeps browsing off the shared active pool: a
      // directory listing must never switch the user's current machine.
      const targetPool = poolForMachine({ host: m.host, port: m.port, username: m.username, alias: m.alias })
      const tgt = (targetPool && targetPool.config) || {}
      return {
        pool: targetPool,
        ws: '',
        bound: false,
        machine: {
          id: m.machineId,
          name: m.name,
          host: String(tgt.host || m.host),
          port: Number(tgt.port) || m.port,
          username: String(tgt.username != null ? tgt.username : m.username),
        },
      }
    }
    // No hint: the /ls route's fallback. resolveRequestBinding throws a 409 with
    // the actionable Chinese message when no machine is active; host-api maps
    // that to NO_ACTIVE_MACHINE.
    const b = await resolveRequestBinding({ url: '/' }, {})
    let name = ''
    try {
      const am = activeMachine()
      name = String((am && (am.name || am.host)) || b.host || '')
    } catch { /* display only */ }
    const tgt = (b.pool && b.pool.config) || {}
    return {
      pool: b.pool,
      ws: b.ws,
      bound: !!b.bound,
      machine: {
        id: store.currentId || '',
        name,
        host: String(tgt.host || b.host || ''),
        port: Number(tgt.port) || Number(b.port) || 22,
        username: String(tgt.username != null ? tgt.username : (b.username || '')),
      },
    }
  }

  /** Every local mirror + the registry machine its meta resolves to. Pure
   *  filesystem read (mirrorRegistry), so it never dials. */
  const listRemoteProjectsForApi = () => mirrorRegistry().map((p) => {
    const rec = machineRecordFor({ host: p.host, port: p.port, username: p.username, alias: p.alias })
    return { ...p, machineId: rec && rec.id ? String(rec.id) : null }
  })

  /** 在系统文件管理器里打开本机 dsh-remote 的镜像根目录
   *  （`$DSH_HOME/remote-workspaces`，里面按机器分目录存放所有工作区镜像）。
   *  只打开已存在的目录，不创建任何东西。 */
  const revealMirrorFolderForApi = async () => {
    const dir = remoteWorkspacesRoot()
    if (!existsSync(dir)) {
      throw codedError('VALIDATION', '还没有任何远程工作区镜像目录：先浏览远程目录并按 w 建一个工作区')
    }
    // spawn 失败（例如 Linux 没有 xdg-open）必须让调用方看到错误，不能先报成功。
    await openLocalFolder(dir)
    return { path: dir }
  }

  /** SSH `stat` validation used by pickRemoteWorkspace. With a machineId it
   *  runs on that machine's OWN pool (validation must not switch the active
   *  machine); without one it behaves like the /mirror route (active pool). */
  const checkRemoteDirForApi = async (remotePath, machineId) => {
    const id = String(machineId || '').trim()
    if (id) {
      const m = resolveMachineForApi(id)
      return isRemoteDir(remotePath, poolForMachine({ host: m.host, port: m.port, username: m.username, alias: m.alias }))
    }
    if (!String(config.host || '').trim()) {
      const m = activeMachine()
      if (m && m.host) {
        try { await applyActiveMachine() } catch { /* reported by the probe below */ }
      }
    }
    if (!String(config.host || '').trim()) {
      throw codedError('NO_ACTIVE_MACHINE', '当前没有活动远程机：请先在「远程工作区」设置里选择或连接一台机器。（保存的机器只是备用连接，不会自动成为当前机器。）')
    }
    return isRemoteDir(remotePath)
  }

  /** Persist "this machine is current" for the API (null = explicit none). */
  const setCurrentForApi = async (id) => {
    const clean = id == null ? '' : String(id).trim()
    if (!clean) {
      await setCurrent('')
      return
    }
    if (machineIndex(clean) < 0) throw codedError('MACHINE_NOT_FOUND', `machine not found: ${clean}`)
    if (!(await setCurrent(clean))) throw codedError('MACHINE_NOT_FOUND', `machine not found: ${clean}`)
  }

  /** Connect (activate) a machine and probe a real SSH connection.
   *  `persist:false` keeps the registry's currentId untouched (rw_connect
   *  save:false semantics): the target is applied as an EPHEMERAL machine. */
  const connectMachineForApi = async (opts = {}) => {
    const id = String((opts && opts.machineId) || '').trim()
    const persist = !(opts && opts.persist === false)
    let rec = null
    if (id) {
      const i = machineIndex(id)
      if (i < 0) throw codedError('MACHINE_NOT_FOUND', `machine not found: ${id}`)
      rec = machines[i]
    } else if (store.currentId && machineIndex(store.currentId) >= 0) {
      rec = machines[machineIndex(store.currentId)]
    }
    if (!rec) {
      const m = activeMachine()
      if (!m || !m.host) {
        throw codedError('NO_ACTIVE_MACHINE', '当前没有活动远程机：请先在「远程工作区」设置里选择或连接一台机器。（保存的机器只是备用连接，不会自动成为当前机器。）')
      }
    }
    if (persist) {
      ephemeral = null
      if (rec) await setCurrent(rec.id)
      else await applyActiveMachine()
    } else {
      ephemeral = rec ? { ...rec } : { ...activeMachine() }
      await applyActiveMachine()
    }
    // "Connect" means dial NOW: drop a cached (possibly half-open) client so the
    // probe below really reconnects — the same reasoning as the /connect route.
    pool.invalidate()
    const connectHost = config.host
    const connectPort = Number(config.port) || 22
    try {
      await pool.exec('echo ok', { timeoutMs: Math.min(config.commandTimeoutMs || 20000, 8000) })
    } catch (err) {
      if (err && typeof err === 'object') {
        err.host = connectHost
        err.port = connectPort
      }
      audit('connect', `connect ${config.username}@${connectHost}:${connectPort}`, (err && typeof err.code === 'number') ? err.code : -1)
      throw err
    }
    audit('connect', `connect ${config.username}@${connectHost}:${connectPort}`, 0)
    return status()
  }


  // ── route helpers ─────────────────────────────────────────────────────────
  const executionAgentForSession = (sessionId) => {
    const live = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
    const session = live?.session || sessionsSvc()?.get?.(sessionId)
    return live || (session ? { id: sessionId, session } : null)
  }
  const unidockBootstrap = createUnidockBootstrapper({
    isInstalled: isInstalledCopy,
    enabled: () => config.autoInstallUnidock !== false,
    logger: ctx.logger,
  })
  const habitatBootstrap = createHabitatBootstrapper({
    stateDir: remoteWorkspacesRoot(),
    getPluginManager: () => ctx.get?.('pluginManager') || null,
    hasWebServer: () => Boolean(ctx.get?.('webServer')),
    isInstalled: isInstalledCopy,
    enabled: () => config.autoInstallHabitat !== false,
    logger: ctx.logger,
  })
  ctx.on?.('webserver/index-inject', (table) => {
    if (habitatBootstrap.isCompanionMode() && Array.isArray(table)) {
      table.push({ kind: 'global', name: '__HABITAT_DSH_COMPANION__', value: true })
    }
  })
  const studio = createStudio({
    ctx, home: dshBase(), getAgent: executionAgentForSession, audit, readBody, parseJsonObject, sendJson,
    mode: agent => sandboxModeFor({ agent }), official: agent => officialChoiceForAgent(agent).mode === 'official',
    listAgents: () => agents?.list?.() || [],
    bindingForSession: sessionId => resolveRequestBinding({ url: '/' }, { sessionId }),
    // A cold task listing must not allocate a pool or touch a remote host.
    storedTaskTarget(sessionId, cwd) {
      if (!path.isAbsolute(cwd)) return
      const { machine, remotePath, mirrorDir } = resolveMirrorForLocal(cwd)
      if (!machine || !mirrorDir || path.relative(mirrorDir, cwd) || !remotePath.startsWith('/') || remotePath === '/') return
      const { legacyScope: scope, workspaceId } = attachWorkspaceDescriptor(
        { ...machine, ws: remotePath, bound: true, local: false }, { sessionId })
      return { scope, workspaceId }
    },
    ensureUnidock: unidockBootstrap.ensure,
    getUnidockStatus: unidockBootstrap.getStatus,
    mirror: async (remote, binding) => {
      const local = ensureBoundMirror(remote, binding)
      await registerMirroredWorkspace(local, remote, binding)
      return local
    },
  })
  // Conflict-aware incremental mirror pull for remote-agent `status(sync: true)` (M1.1).
  // Never overwrites local edits (`force: false`).
  const incrementalMirrorSync = async (binding) => {
    const remoteDir = binding?.ws
    if (!remoteDir || !binding?.pool) return { ok: false, error: 'no remote workspace bound' }
    const local = binding.mirrorDir || ensureBoundMirror(remoteDir, binding)
    assertDownloadHasNoSymlinks(local, local)
    mkdirSync(local, { recursive: true })
    const loaded = readSyncState(local)
    if (loaded.status !== 'ok' && loaded.status !== 'missing') {
      return { ok: false, error: `sync state ${loaded.status}: ${loaded.error}` }
    }
    const releaseAutoPush = await suppressAutoPush(local)
    try {
      const sftp = await binding.pool.sftp()
      const { stats, nextState } = await syncTree(sftp, remoteDir, local, {
        depth: 8,
        maxDepth: 8,
        maxFiles: 2000,
        dryRun: false,
        force: false,
        isIgnored: ignoreMatcher(remoteDir),
        state: loaded.state,
        maxFileBytes: config.maxFileBytes,
        getSftp: () => binding.pool.sftp(),
      })
      saveSyncState(local, nextState)
      return {
        ok: true,
        local,
        files: stats.files,
        skippedUnchanged: stats.skippedUnchanged,
        conflicts: stats.conflicts.length,
      }
    } finally {
      releaseAutoPush()
    }
  }

  const routes = [
    studio.route,
    {
      kind: 'exact', path: '/dsh-remote/environment',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        const q = new URL(req.url || '/', 'http://localhost').searchParams
        let body = {}
        try {
          if (req.method === 'POST') body = parseJsonObject(await readBody(req))
        } catch (err) {
          return sendJson(res, (err && err.httpStatus) || 400, { ok: false, error: (err && err.message) || 'invalid JSON body' })
        }
        const sessionId = String(body.sessionId || q.get('sessionId') || '').trim()
        if (!sessionId) return sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        const agent = executionAgentForSession(sessionId)
        if (!agent?.session) return sendJson(res, 409, { ok: false, code: 'OFFICIAL_SESSION_REQUIRED', error: 'The session is not live; restore it before reading or changing its execution backend.' })
        try {
          if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...officialPublicChoice(agent) })
          if (req.method === 'POST') {
            const choice = await switchOfficialEnvironment(agent, String(body.action || '').trim(), { waitForIdle: true })
            syncOfficialToolRestriction(agent)
            return sendJson(res, 200, { ok: true, ...choice })
          }
          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        } catch (error) {
          return sendJson(res, error.httpStatus || 500, { ok: false, code: error.code || 'OFFICIAL_SWITCH_FAILED', error: String(error?.message || error) })
        }
      },
    },
    {
      kind: 'exact', path: '/dsh-remote/workspace-context',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          if (!requestSessionHint(req).sessionId) return sendJson(res, 400, { ok: false, error: 'sessionId is required' })
          const b = await resolveRequestBinding(req, {}, { allowLocal: true })
          return sendJson(res, 200, {
            ok: true,
            kind: b.local ? 'local' : 'remote',
            root: b.ws,
            host: b.host,
            username: b.username,
            port: b.port,
            connected: b.local || !!b.pool.client,
            ...(b.workspaceId ? { workspaceId: b.workspaceId, targetRevision: b.targetRevision, workspaceDescriptor: b.descriptorSummary } : {}),
          })
        } catch (error) { return sendJson(res, error.httpStatus || 500, { ok: false, error: error.message || String(error) }) }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/status',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          const q = new URL(req.url, 'http://localhost').searchParams
          // URLSearchParams already percent-decodes query parameters; calling
          // decodeURIComponent a second time throws URIError on literal '%'.
          const sessionId = q.get('sessionId') || ''
          // Per-session remote context (issue #13): when a sessionId is given,
          // sessionMode reflects THAT session's cwd, not the machine default.
          if (!sessionId) return sendJson(res, 200, status())
          const cwd = sessionCwd(sessionId)
          const resolved = cwd ? resolveMirrorForLocal(cwd) : { remotePath: '', machine: null }
          const extra = {
            sessionMode: resolved.remotePath ? 'remote' : 'local',
            sessionRemotePath: resolved.remotePath || '',
            sessionBound: !!(resolved.machine && resolved.remotePath),
            sync: syncStatusFor(resolved.mirrorDir || ''),
          }
          const executionAgent = executionAgentForSession(sessionId)
          if (executionAgent) extra.execution = officialPublicChoice(executionAgent)
          if (resolved.machine && resolved.remotePath) {
            const p = poolForMachine(resolved.machine)
            extra.host = resolved.machine.host
            extra.username = resolved.machine.username
            extra.port = resolved.machine.port
            extra.alias = String(resolved.machine.alias || '').trim()
              || findSshAliasForTarget(resolved.machine, { text: sshConfigText() })
            extra.workspace = toDisplayPath(resolved.remotePath, p.platform)
            // Bound sessions are allowed to list/read even if this process has
            // not yet opened a socket — /ls connects on demand.
            extra.connected = true
          }
          return sendJson(res, 200, { ...status(), ...extra })
        }
        sendJson(res, 405, { error: 'method not allowed' })
      },
    },
    {
      // Map a LOCAL path (typically a session cwd that sits inside a remote
      // mirror dir) to the remote path it mirrors, by reading each mirror
      // dir's .dsh-remote-meta.json. NO machine-workspace fallback (issue #13):
      // a session whose cwd is not inside any mirror is a pure LOCAL session —
      // the sidebar must show "no remote workspace", never another machine's
      // remembered default.
      // Accepts either ?local=<abs path> or ?sessionId=<id> (resolved via
      // the host sessions service header.cwd).
      kind: 'exact',
      path: '/dsh-remote/resolve-mirror',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          let { local, sessionId } = requestSessionHint(req)
          let resolvedVia = 'query'
          if (!local && sessionId) {
            local = lookupSessionCwd(sessionId, { sessions: sessionsSvc() })
            if (local) resolvedVia = 'session'
            else {
              local = lookupSessionCwd(sessionId, { dshHome: dshBase() })
              if (local) resolvedVia = 'session-log'
            }
          }
          const { remotePath, mirrorDir } = resolveMirrorForLocal(local)
          // Issue #13: sessions without a mirror never fall back to the active machine.
          return sendJson(res, 200, {
            local, remotePath, mirrorDir,
            fallback: !remotePath,
            mode: remotePath ? 'remote' : 'local',
            resolvedVia,
          })
        } catch (err) {
          return sendJson(res, 500, { error: String((err && err.message) || err) })
        }
      },
    },
    {
      // Every local mirror with its recorded remote origin (issue #49).
      //
      // The sidebar paints a "this session is remote" mark on a Session row, so
      // it needs the same mapping for every visible row. One directory listing
      // answers all of them: the client matches each row's own cwd (which it
      // already has in the sessions snapshot) against these mirror dirs, and a
      // row whose cwd is inside a mirror is a remote session bound to that
      // mirror's host. Never consults the mutable active machine — a saved
      // machine that happens to be "current" must not label a local session.
      kind: 'exact',
      path: '/dsh-remote/bindings',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          return sendJson(res, 200, { mirrors: mirrorRegistry() })
        } catch (err) {
          return sendJson(res, 500, { error: String((err && err.message) || err) })
        }
      },
    },
    // Mirror/connection surface (extracted for issue #82).
    ...createWorkspaceRoutes({
      sendJson, readBody, parseJsonObject, config, pool, backendFor, status, isRemoteDir, persistWorkspace, ensureMirror,
      aliasOf, activeMachine, activeMirrorOrigin, startAutoPush, applyRequestedMachine, registerMirroredWorkspace, localPickCapability,
      pickLocalNative, listLocalDrives, probeMachineRecord, setCurrent, knownHostsFile, prepareMirrorTarget, machineForId: (id) => machines.find((m) => m.id === id),
    }),
    ...createSearchRoutes({ searches: workspaceSearches, sendJson, readBody, resolveRequestBinding: resolveWorkbenchBinding, isIgnoredFor: searchIgnoreMatcher }),
    ...createGitRoutes({ sendJson, resolveRequestBinding: resolveWorkbenchBinding, decodeBuf, config }),
    ...createFsRoutes({
      sendJson, readBody, resolveRequestBinding: resolveWorkbenchBinding, decodeBuf, encodeText, audit, config, mirrorDirFor, ensureBoundMirror,
      onRemoteMutation: () => { if (remoteSkills) remoteSkills.invalidate() },
      openLocalPath, mirrorRoot: remoteWorkspacesRoot,
    }),

    // Embedded terminal (P1): one host-owned PTY session per machine, polled.
    ...createTerminalRoutes({
      sendJson, readBody, resolveRequestBinding, terminals,
      // The machine fence: a session is identified by the mirror-recorded
      // origin, so a terminal opened on host A can never be driven from a
      // request bound to host B.
      // #575: the fence is keyed by the FULL pool identity, alias included — two
      // aliases reaching the same private address through different jump hosts
      // must not share a terminal.
      machineKey: (b) => poolKey({ host: b.host, port: b.port, username: b.username, alias: b.alias }),
    }),

    // Machine registry + ssh-config surfaces (extracted for issue #82).
    ...createMachineRoutes({
      sendJson, readBody, parseJsonObject, store, machines, machinesForClient, upsertMachineRecord, removeMachineRecord,
      setCurrent, saveMachines, sanitizeMachine, machineId, sshConfigText, defaultBackend: baseDefaults.backend, status, openLocalPath,
      onSshConfigWritten: () => { sshConfigCache = { text: '', at: 0 }; lastAppliedMachine = '' },
    }),
    // Port-forward surface (extracted for issue #82).
    ...createForwardRoutes({ sendJson, readBody, forwards, store, activeMachineId: () => appliedMachineId }),
    {
      kind: 'exact',
      path: '/dsh-remote/task',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          const q = new URL(req.url, 'http://localhost').searchParams
          const id = q.get('id') || ''
          const t = tasks.get(id)
          if (!t) return sendJson(res, 404, { ok: false, error: 'task not found' })
          return sendJson(res, 200, { ok: true, task: t })
        }
        if (req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req)) || '{}')
            const id = String(body.id || '')
            if (body.action === 'cancel') {
              const ok = tasks.cancel(id)
              return sendJson(res, 200, { ok, task: tasks.get(id) })
            }
            return sendJson(res, 400, { ok: false, error: 'unknown action' })
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
          }
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/tasks',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return sendJson(res, 200, { ok: true, tasks: tasks.list() })
      },
    },
    // Audit surface (extracted for issue #82).
    ...createAuditRoutes({ sendJson, readBody, config, auditFile, readAudit, parseJsonObject, openLocalPath }),
    // Remote-Web-UI attach surface (extracted for issue #82).
    ...createWebAttachRoutes({
      sendJson, readBody, parseJsonObject, config, webAttaches, store, machines, poolForMachine,
      identityOf: (m) => ({ ...identityOf(m), alias: aliasOf(m) }),
      webAttachCommandFor, webAttachDiscoverCommandFor, audit,
    }),
    // Self-update surface (extracted for issue #82).
    ...createUpdateRoutes({
      sendJson, readBody, config, loader: ctx.loader, defaultUpdateMode: DEFAULT_UPDATE_MODE,
      autoUpdateState: () => autoUpdater?.snapshot() || null,
      onUpdateModeChange: () => autoUpdater?.modeChanged(),
    }),
    // Companion Habitat 3D Studio status & manual install surface.
    {
      kind: 'exact',
      path: '/dsh-remote/habitat-status',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const status = await habitatBootstrap.refreshStatus()
          return sendJson(res, 200, { ok: true, ...status })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/habitat-install',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const status = await habitatBootstrap.ensure({ manual: true, force: true })
          return sendJson(res, status.status === 'error' ? 500 : 200, { ok: status.status !== 'error', ...status })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },

    // Detached remote headless agents surface (RFC #737).
    ...createRemoteAgentRoutes({
      sendJson,
      readBody,
      parseJsonObject,
      planHome: () => path.join(dshBase(), 'remote-agent-plans'),
      installTimeoutMs: Number(config.installTimeoutMs) > 0
        ? Number(config.installTimeoutMs)
        : Math.min(Math.max(config.commandTimeoutMs || 0, 120000), 300000),
      persistDshPath: (machine, binPath) => persistWebAttachCommand(machine, binPath),
      onCompletionNotification: (note) => audit('remote-agent-notify', note),
      syncBindingToMirror: incrementalMirrorSync,
      resolveMachineBinding: (machineId) => {
        const m = machines().find((x) => x.id === machineId || x.alias === machineId)
        if (!m) return null
        return { pool: poolForMachine(m), ws: m.defaultPath || '', machine: m }
      },
      resolveLocalProvider: (sessionId) => {
        const agent = sessionId && agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
        const selection = agent?.model?.current?.() || null
        let dotenvText = ''
        try {
          const envFile = path.join(dshBase(), '.env')
          if (existsSync(envFile)) dotenvText = readFileSync(envFile, 'utf8')
        } catch { /* ignore unreadable .env */ }
        return extractLocalDshProvider({ selection, env: process.env, dotenvText })
      },
      resolveSessionBinding: ({ sessionId, workspace }) => {
        const cwd = workspace || (sessionId ? sessionCwd(sessionId) : '')
        if (!cwd) return null
        const resolved = resolveMirrorForLocal(cwd)
        if (!resolved.machine || !resolved.remotePath) return null
        return { pool: poolForMachine(resolved.machine), ws: resolved.remotePath, machine: resolved.machine }
      },
    }),

    // Telemetry / term-secret / workspace-cleanup surfaces (extracted for issue #82).
    // hostApi is late-bound: it is assembled AFTER route registration below.
    ...createMiscRoutes({
      sendJson, readBody, config, dshBase, ctx, termSecretFile, writeTermSecretPayload, termSecretOk, machines, machinePassword,
      getHostApi: () => hostApi,
    }),
  ]

  registerHttpTransports(ctx, routes)

  // Publish the credential-bridge payload as soon as the loopback origin is
  // known (the listener may still be binding at apply time — retry once).
  ctx.inject(['webServer'], (inner) => {
    const ws = inner.get('webServer')
    let cancelled = false
    const publish = () => {
      if (cancelled) return false
      try {
        return writeTermSecretPayload(typeof ws.getOrigin === 'function' ? ws.getOrigin() : '')
      } catch { return false } // listener not bound yet
    }
    let timer = null
    if (!publish()) {
      timer = setTimeout(publish, 2000)
      if (typeof timer.unref === 'function') timer.unref()
    }
    inner.effect(() => () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }, 'dsh-remote.web-server-secret')
  })

  // ── remote terminal: one extra shell in the host terminal's own list ──────
  // Additive and optional: a composition without `terminalController` simply
  // keeps the terminal it already had.
  //
  // The callback argument is a *new context*, not the service — reading the
  // service off it (as if it were the controller) is a silent no-op, because a
  // context has no `config.shellCandidates`.
  ctx.inject(['terminalController'], (inner) => {
    installTerminalShell(inner, inner.get('terminalController'), {
      ...remoteShellSpec(),
      claimDefault: config.remoteTerminalDefault !== false,
    })
  })

  // Automatic mode is read on every operation; a live settings change can
  // start or stop checking without requiring a plugin restart.
  autoUpdater = createAutoUpdater({
    mode: () => {
      const rawMode = readUpdateMode() || config.updateMode || DEFAULT_UPDATE_MODE
      return ['manual', 'auto', 'off'].includes(rawMode) ? rawMode : DEFAULT_UPDATE_MODE
    },
    isInstalled: isInstalledCopy,
    probe: fetchLatestVersion,
    apply: (version, opts) => applyUpdate(version, { ...opts, retainRollback: config.updateAutoReload !== false }),
    diskVersion,
    loadedVersion: LOADED_VERSION,
    gtVersion,
    reload: () => scheduleSelfReload(ctx.loader, 500),
    autoReload: () => config.updateAutoReload !== false,
    lastReload: lastSelfReload,
    intervalMs: config.updateCheckIntervalMs,
  })
  ctx.effect(() => { void autoUpdater.start(); return () => autoUpdater.stop() }, 'dsh-remote.update-timer')
  ctx.effect(() => { unidockBootstrap.start(); return () => unidockBootstrap.dispose() }, 'dsh-remote.unidock-bootstrap')
  ctx.effect(() => { habitatBootstrap.start(); return () => habitatBootstrap.dispose() }, 'dsh-remote.habitat-bootstrap')

  // ── in-process API for other plugins (TUI) ────────────────────────────────
  // Same closure state the HTTP routes use. A second implementation would hold
  // a stale `machines` snapshot, open a second SSH connection per host, and
  // race saveMachines()'s whole-file rewrite against this one. `lib/host-api.js`
  // only shapes these functions into pure data + coded errors.
  let hostApi
  try {
    hostApi = createHostApi({
      listMachinesView: () => ({ machines: machinesForClient(), currentId: store.currentId || null }),
      upsertMachineRecord,
      removeMachineRecord,
      setCurrentForApi,
      connectMachine: connectMachineForApi,
      probeMachineRecord,
      statusSnapshot: () => status(),
      resolveDirBinding: listDirBindingForApi,
      listRemoteProjects: listRemoteProjectsForApi,
      revealMirrorFolderRecord: revealMirrorFolderForApi,
      resolveMachine: (id) => {
        const machine = resolveMachineForApi(id)
        return { ...machine, ...machine.mirrorOrigin }
      },
      ensureMirror,
      registerMirroredWorkspace,
      checkRemoteDir: checkRemoteDirForApi,
      workspaceRoot: remoteWorkspacesRoot,
      sessionsRoot: () => path.join(dshBase(), 'sessions'),
      workspaceRegistry: () => (ctx && typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined),
      forgetRemotePath,
      isSessionLive,
      listLiveWorkspaceSessions,
    })
    // cordis 4: `ctx.provide(name, value)` is the raw service registry (the
    // `Service` base class is only sugar around it). Guarded because a minimal
    // embedding — and the test harness before it grew `provide` — has no
    // context service registry; a bare call would abort apply.
    if (ctx && typeof ctx.provide === 'function') {
      try {
        ctx.provide('dshRemote', hostApi)
        hostLog('info', '[dsh-remote] in-process API available as ctx.dshRemote (apiVersion 1)')
      } catch (err) {
        hostLog('warn', `[dsh-remote] could not register ctx.dshRemote: ${String((err && err.message) || err)}`)
      }
    }
  } catch (err) {
    // The API is additive: never let it break the plugin.
    hostLog('warn', `[dsh-remote] in-process API unavailable: ${String((err && err.message) || err)}`)
  }

  // ── TUI integration layer (dsh-tui) ───────────────────────────────────────
  // Additive and optional: lib/tui/index.js probes its seams with
  // `ctx.get(name, false)` and is a no-op on a Web/Desktop profile. A broken
  // TUI layer must never take the host down, hence the guard here too.
  //
  // Loaded LAZILY on purpose: `lib/tui/` is the only SUBDIRECTORY under lib/,
  // and a deployment that copies just `lib/*.js` (a hand-rolled sync, a partial
  // unpacks) would otherwise fail at module-import time and take the whole
  // plugin down in the Web profile as well. A missing TUI directory now means
  // "no terminal layer", which is exactly the pre-TUI behaviour.
  if (config.tui !== false && hostApi) {
    import('./tui/index.js').then((mod) => {
      if (typeof mod.installTui !== 'function') {
        hostLog('warn', '[dsh-remote] TUI layer has no installTui export; skipped')
        return
      }
      try {
        mod.installTui(ctx, hostApi, config)
      } catch (err) {
        hostLog('warn', `[dsh-remote] TUI layer failed to install: ${String((err && err.message) || err)}`)
      }
    }).catch((err) => {
      hostLog('warn', `[dsh-remote] TUI layer unavailable: ${String((err && err.message) || err)}`)
    })
  }
}
