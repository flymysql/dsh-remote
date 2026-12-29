// Single-use authorization for a reviewed POSIX SSH recipe. Supervised tasks
// also pin their remote target for recovery. A lost reply never triggers a retry.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BundleError } from './bundle.js'
import { jobResult, jobScript, revisionProbe } from './ssh-job.js'
import { privateBundleDirectory, validateBundleTarget } from './bundle-bindings.js'
import { scanSecretsRedacted } from './secret-scan.js'
import { defaultUnidockHome } from './task-ref.js'

export const shellArg = value => "'" + value.replace(/'/g, "'\\''") + "'"
export const systemPath = '/usr/local/bin:/usr/bin:/bin:/usr/local/go/bin:/opt/homebrew/bin'
export const sshOptions = [
  '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
  '-o', 'ControlPath=none', '-T',
]

function invalid() {
  throw new BundleError('BUNDLE_PLAN_INVALID', 'Review a fresh SSH plan')
}

function fileFor(home, id, create = false) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) invalid()
  return path.join(privateBundleDirectory(home, 'recipe-plans', create), id + '.json')
}

function record(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > 65536) invalid()
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (data && typeof data === 'object') return data
  } catch { /* Missing or partial record. Never assume permission to dispatch. */ }
  invalid()
}

export function recipeStatus(planId, home = defaultUnidockHome()) {
  const file = fileFor(home, planId)
  const { digest, expiresAt, task } = record(file)
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(expiresAt)) invalid()
  const info = { planId, digest, expiresAt, ...(task && { background: true }) }
  const receipt = file + '.receipt'
  if (!lstatSync(receipt, { throwIfNoEntry: false })) {
    return { ...info, status: Date.now() >= expiresAt ? 'EXPIRED' : 'PLANNED' }
  }
  const { status, exitCode } = record(receipt)
  if (!['VERIFIED', 'FAILED', 'UNCONFIRMED', 'TARGET_CHANGED', 'RUNNING', 'STOPPING', 'CANCELLED', 'TIMED_OUT'].includes(status) ||
      !(exitCode === null || Number.isInteger(exitCode))) invalid()
  return { ...info, status, exitCode }
}

function remoteScript(machineRef, input, timeout, execFile) {
  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'SystemRoot', 'USERPROFILE', 'SSH_AUTH_SOCK']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return String(execFile('ssh', [...sshOptions, machineRef, '/bin/sh', '-s'], {
    input, env, encoding: 'utf8', shell: false, timeout, maxBuffer: 2 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'],
  }))
}

function identifyScript(cwd) {
  return [
    'set -eu', 'export PATH=' + systemPath, 'unset CDPATH', 'cd -P ' + shellArg(cwd),
    'set -f', 'set -- $SSH_CONNECTION', '[ "$#" = 4 ]',
    'account=$(id -un)', 'host=$(uname -n)', 'location=$(pwd -P)',
    '[ "$PWD" = "$location" ]',
    'peer=$(printf "%s\\n" "$account" "$host" "$3 $4" "$location")',
  ].join('\n') + '\n'
}

function pinPeer(peer) {
  return '[ "$peer" = ' + shellArg([peer.account, peer.host, peer.server, peer.directory].join('\n')) +
    ' ] || { echo changed; exit 0; }\n'
}

function checkArtifact(name) {
  if (name != null && (typeof name !== 'string' || name.length > 512 || scanSecretsRedacted(name).length ||
      name.split('/').some(part => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)))) invalid()
}

function updateReceipt(file, { status, exitCode }) {
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify({ status, exitCode }), { flag: 'wx', mode: 0o600 })
  renameSync(tmp, file)
}

const terminalStatuses = new Set(['VERIFIED', 'FAILED', 'TIMED_OUT', 'CANCELLED'])

function queryJob(task, options, execFile) {
  const { target, peer } = task
  const input = identifyScript(target.sourceRoot) + pinPeer(peer) +
    jobScript(task, { ...options, download: !!options.out })
  try {
    const reply = remoteScript(target.machineRef, input, 30000, execFile)
    return jobResult(reply, task, options)
  } catch (error) {
    if (error?.artifactWrite) throw error
    return { status: 'UNCONFIRMED', exitCode: null }
  }
}

export function remoteRecipeStatus(planId, { home = defaultUnidockHome(), execFile = execFileSync,
  tail = false, cancel = false, out } = {}) {
  const file = fileFor(home, planId)
  const local = recipeStatus(planId, home)
  const { task } = record(file)
  if (!task || ['PLANNED', 'EXPIRED'].includes(local.status) || task.planId !== planId ||
      task.digest !== local.digest || (out && !task.artifact) || !task.peer) invalid()
  const target = validateBundleTarget(task.target)
  if (target.transport !== 'ssh' || target.machineRef.startsWith('-') || !target.sourceRoot.startsWith('/')) invalid()
  checkArtifact(task.artifact)
  const current = queryJob(task, { tail, cancel, out }, execFile)
  // Keep the last known terminal outcome even when a fresh connection fails,
  // while persisting confirmed non-terminal progress (RUNNING / STOPPING).
  if (terminalStatuses.has(current.status) ||
      (!terminalStatuses.has(local.status) && ['RUNNING', 'STOPPING'].includes(current.status))) {
    try { updateReceipt(file + '.receipt', current) } catch { /* Keep the prior receipt on storage errors. */ }
  }
  return { ...local, ...current, expectExit: task.expectExit, verified: current.status === 'VERIFIED' }
}

export function sshRecipe({ home, target, recipe, agent, bundleDigest, planId, background, artifact, execFile = execFileSync }) {
  if (!/^(?!-)[\w.@:[\]-]+$/.test(target.machineRef) || !recipe.cwd.startsWith('/') ||
      /^-|=/.test(recipe.argv[0])) invalid()
  const id = planId ?? randomUUID()
  const file = fileFor(home, id, planId == null)
  const previous = planId == null ? null : recipeStatus(planId, home)
  if (previous && previous.status !== 'PLANNED') invalid()

  // Probe and check again inside the dispatch connection, after resolving symlinks.
  // SSH_CONNECTION includes a transient client port. Bind only the server pair.
  const identify = identifyScript(recipe.cwd)
  let identity
  try {
    identity = remoteScript(target.machineRef, identify + 'printf "%s" "$peer"\n', 8000, execFile)
  } catch { invalid() }
  const fields = identity.split('\n')
  if (fields.length !== 4 || fields.some(f => !f || /[\x00-\x1f\x7f]/.test(f) || scanSecretsRedacted(f).length)) invalid()
  const [account, host, server, directory] = fields
  const peer = { account, host, server, directory }
  let revision
  const command = 'env -i PATH=' + systemPath + ' LC_ALL=C ' + recipe.argv.map(shellArg).join(' ')
  if (background) {
    checkArtifact(artifact)
    if (command.length > 8192) invalid()
    try { revision = remoteScript(target.machineRef, identify + pinPeer(peer) + revisionProbe, 8000, execFile) }
    catch { invalid() }
    if (!/^[a-f0-9]{64}$/.test(revision)) invalid()
  }
  const digest = createHash('sha256').update(JSON.stringify({
    target, peer, agent, recipe, bundleDigest, revision, artifact,
  })).digest('hex')
  const task = background ? { target, peer, planId: id, digest, revision, artifact, expectExit: recipe.expectExit } : undefined
  const details = background ? { background: true, artifact, revision } : {}
  if (!previous) {
    const expiresAt = Date.now() + 600000
    writeFileSync(file, JSON.stringify({ digest, expiresAt, task }), { flag: 'wx', mode: 0o600 })
    return { ...recipe, peer, ...details, planId: id, expiresAt, digest, status: 'PLANNED' }
  }
  if (previous.digest !== digest || Date.now() >= previous.expiresAt) invalid()

  // Claim before dispatch. Even a crash in the following instruction leaves
  // an explicit unknown outcome and prevents another process from resending.
  const receipt = file + '.receipt'
  const result = { ...recipe, peer, ...previous, confirmed: true, verified: false, status: 'UNCONFIRMED', exitCode: null }
  try {
    writeFileSync(receipt, JSON.stringify({ status: result.status, exitCode: null }), { flag: 'wx', mode: 0o600 })
  } catch { invalid() }
  if (task) {
    const job = queryJob(task, { command }, execFile)
    if (job.status !== 'UNCONFIRMED') {
      try {
        updateReceipt(receipt, job)
      } catch {
        // The claim remains on disk. Do not encourage a retry after a storage error.
        return { ...result, ...details, status: 'UNCONFIRMED', verified: false, exitCode: null }
      }
    }
    return { ...result, ...details, ...job, verified: job.status === 'VERIFIED' }
  }
  const script = identify + pinPeer(peer) + [
    'rc=0', command + ' </dev/null >/dev/null 2>&1 || rc=$?',
    'printf "exit %s\\n" "$rc"', '',
  ].join('\n')
  let response
  try { response = remoteScript(target.machineRef, script, 300000, execFile) } catch { return result }
  if (response === 'changed\n') {
    result.status = 'TARGET_CHANGED'
  } else if (/^exit \d{1,3}\n$/.test(response) && Number(response.slice(5)) <= 255) {
    result.exitCode = Number(response.slice(5))
    result.verified = result.exitCode === recipe.expectExit
    result.status = result.verified ? 'VERIFIED' : 'FAILED'
  } else return result
  try {
    updateReceipt(receipt, result)
  } catch {
    // The claim remains on disk. Do not encourage a retry after a storage error.
    return { ...result, status: 'UNCONFIRMED', verified: false, exitCode: null }
  }
  return result
}
