// Single-use authorization for a reviewed POSIX SSH recipe. Supervised tasks
// also pin their remote target for recovery. A lost reply never triggers a retry.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { BundleError } from './bundle.js'
import { withFileLock } from './file-lock.js'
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

const planLifetime = 600000
const receiptStates = new Set(['VERIFIED', 'FAILED', 'UNCONFIRMED', 'TARGET_CHANGED', 'RUNNING', 'STOPPING', 'CANCELLED', 'TIMED_OUT'])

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
  return statusFor(file, planId, record(file))
}

function statusFor(file, planId, { digest, expiresAt, task }) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(expiresAt)) invalid()
  const info = { planId, digest, expiresAt, ...(task && { background: true }) }
  const receipt = file + '.receipt'
  if (!lstatSync(receipt, { throwIfNoEntry: false })) {
    return { ...info, status: Date.now() >= expiresAt ? 'EXPIRED' : 'PLANNED' }
  }
  const { status, exitCode, launchFailed, observedAt } = record(receipt)
  if (!receiptStates.has(status) ||
      !(exitCode === null || Number.isInteger(exitCode))) invalid()
  if (observedAt !== undefined && !validTime(observedAt)) invalid()
  return { ...info, status, exitCode, ...(launchFailed === true && { launchFailed }),
    ...(observedAt !== undefined && { observedAt }) }
}

const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000

// Only claimed background plans are tasks. Never resolve SSH aliases, load logs,
// or expose the full plan (which also carries peer and checkout fingerprints).
export function listRecipeTasks(options) {
  const scan = scanTasks(options)
  let step
  do { step = scan.next() } while (!step.done)
  return step.value
}

// Studio obtains the peer from the session transport, never from the browser.
function matchesPeer(task, peer, source) {
  return !!peer && !!task.peer && task.peer.account === peer.account && task.peer.host === peer.host &&
    task.peer.server === peer.server && task.peer.directory === source
}

export async function listBoundTasks({ home, target, source, peer, offset, signal }) {
  if (!peer?.account || !peer.host || !peer.server || !target || !source) invalid()
  const scan = scanTasks({ home, target, source, peer, offset, limit: 10 })
  for (;;) {
    signal?.throwIfAborted()
    const step = scan.next()
    if (step.done) {
      const { tasks, total } = step.value
      return { tasks, total, offline: true }
    }
    await yieldTurn()
  }
}

function* scanTasks({ home = defaultUnidockHome(), target, source, status, peer,
  since = 0, limit = 25, offset = 0 } = {}) {
  if (!validTime(since) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || (status !== undefined && !receiptStates.has(status))) {
    throw Object.assign(new Error('Invalid task filter'), { code: 'INVALID_ARGUMENTS' })
  }
  const dir = privateBundleDirectory(home, 'recipe-plans')
  const matches = []
  let skipped = 0
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    let count = 0
    for (const name of readdirSync(dir)) {
      if (++count % 32 === 0) yield
      if (!name.endsWith('.json')) continue
      try {
        const planId = name.slice(0, -5)
        const file = fileFor(home, planId)
        const plan = record(file)
        const info = statusFor(file, planId, plan)
        if (!info.background || !receiptStates.has(info.status)) continue
        const task = plan.task
        const { machineRef, sourceRoot, transport, container } = validateBundleTarget(task.target)
        // v0.3 plans use the same ten-minute lifetime, but lack observation times.
        const createdAt = plan.createdAt ?? (info.expiresAt - planLifetime)
        if (task.planId !== planId || task.digest !== info.digest || transport !== 'ssh' || container ||
            machineRef.startsWith('-') || !sourceRoot.startsWith('/') || !validTime(createdAt) ||
            /[\x80-\x9f\u2028-\u202e\u2066-\u2069]/.test(sourceRoot) || (task.recipeId !== undefined &&
              (typeof task.recipeId !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(task.recipeId)))) invalid()
        if ((target !== undefined && machineRef !== target) || (source !== undefined && sourceRoot !== source) ||
            (status !== undefined && info.status !== status) || createdAt < since) continue
        if (peer && !matchesPeer(task, peer, source)) continue
        matches.push({ planId, recipeId: task.recipeId ?? null, target: machineRef, source: sourceRoot,
          createdAt, observedAt: info.observedAt ?? null, status: info.status, exitCode: info.exitCode })
      } catch (error) {
        if (!(error instanceof BundleError) && !['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error
        skipped++
      }
    }
  }
  matches.sort((a, b) => b.createdAt - a.createdAt || a.planId.localeCompare(b.planId))
  return { offline: true, tasks: matches.slice(offset, offset + limit), total: matches.length, skipped }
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

const terminalStatuses = new Set(['VERIFIED', 'FAILED', 'TIMED_OUT', 'CANCELLED'])

function updateReceipt(file, { status, exitCode, launchFailed }) {
  // A slower poll can return after cancellation or after another CLI saw exit.
  // Serialize only the local read/replace, never the network round trip.
  withFileLock(file + '.lock', () => {
    const prior = record(file).status
    if (terminalStatuses.has(prior) || (prior === 'STOPPING' && status === 'RUNNING')) return
    const tmp = file + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify({ status, exitCode, launchFailed, observedAt: Date.now() }), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, file)
  }, () => new Error('Timed out updating SSH receipt'))
}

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

// Reuse the session's authorized SSH transport and pin the actual peer and
// checkout inside the same shell as the read/cancel. Never accept argv or a
// filesystem destination from the Studio request.
export async function readBoundTask(planId, { home = defaultUnidockHome(), target, source, peer, execute,
  tail = false, cancel = false, download = false }) {
  const file = fileFor(home, planId)
  const plan = record(file)
  const local = statusFor(file, planId, plan)
  const { task } = plan
  if (!task || task.planId !== planId || !receiptStates.has(local.status) ||
      task.digest !== local.digest || !matchesPeer(task, peer, source) || !/^[a-f0-9]{64}$/.test(task.revision)) invalid()
  const ref = validateBundleTarget(task.target)
  if (ref.transport !== 'ssh' || ref.container || ref.machineRef !== target ||
      ref.sourceRoot !== source || !source.startsWith('/') || (download && !task.artifact)) invalid()
  checkArtifact(task.artifact)
  const input = identifyScript(source) + pinPeer(task.peer) + jobScript(task, { tail, cancel, download })
  const result = jobResult(await execute(input), task, { tail, download })
  if (terminalStatuses.has(result.status) || ['RUNNING', 'STOPPING'].includes(result.status)) {
    try { updateReceipt(file + '.receipt', result) } catch { result.receiptStale = true }
  }
  return { ...result, planId, observedAt: Date.now() }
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
  let current
  try {
    current = queryJob(task, { tail, cancel, out }, execFile)
  } catch (error) {
    if (error.artifactWrite) {
      try { updateReceipt(file + '.receipt', error.outcome) } catch { /* Preserve the original write error. */ }
    }
    throw error
  }
  // Keep the last known terminal outcome even when a fresh connection fails,
  // while persisting confirmed non-terminal progress (RUNNING / STOPPING).
  if (terminalStatuses.has(current.status) ||
      (!terminalStatuses.has(local.status) && ['RUNNING', 'STOPPING'].includes(current.status))) {
    try { updateReceipt(file + '.receipt', current) } catch { /* Keep the prior receipt on storage errors. */ }
  }
  // A live reply has its own observation time. Never attach an older receipt's timestamp.
  const { digest, expiresAt, background } = local
  return { planId, digest, expiresAt, background, ...current, expectExit: task.expectExit, verified: current.status === 'VERIFIED',
    observedAt: current.status === 'UNCONFIRMED' ? null : Date.now() }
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
  const needsLaunchCheck = [125, 126, 127].includes(recipe.expectExit)
  const identify = identifyScript(recipe.cwd)
  let identity
  try {
    const probe = needsLaunchCheck && !background ? "python3 -I -c 'import subprocess'\n" : ''
    identity = remoteScript(target.machineRef, identify + probe + 'printf "%s" "$peer"\n', 8000, execFile)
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
  const task = background ? { target, peer, planId: id, digest, revision, artifact, recipeId: recipe.id, expectExit: recipe.expectExit } : undefined
  const details = background ? { background: true, artifact, revision } : {}
  if (!previous) {
    const createdAt = Date.now()
    const expiresAt = createdAt + planLifetime
    writeFileSync(file, JSON.stringify({ digest, createdAt, expiresAt, task }), { flag: 'wx', mode: 0o600 })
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
    const job = queryJob(task, { command: { argv: recipe.argv, env: { PATH: systemPath, LC_ALL: 'C' } } }, execFile)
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
  // A POSIX launcher may itself exit 126/127. For ambiguous expectations
  // require an exec-aware handshake, never treat the launcher as the recipe.
  const script = identify + pinPeer(peer) + (needsLaunchCheck ? [
    "python3 -I - <<'PY'",
    'import subprocess, json',
    'argv = json.loads(' + JSON.stringify(JSON.stringify(recipe.argv)) + ')',
    'try:',
    '    child = subprocess.Popen(argv, env={"PATH":"' + systemPath + '","LC_ALL":"C"},',
    '                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)',
    'except OSError:',
    '    print("launch-failed")',
    'else:',
    '    code = child.wait()',
    '    print("exit", code if code >= 0 else 128 - code)',
    'PY', '',
  ] : [
    'rc=0', command + ' </dev/null >/dev/null 2>&1 || rc=$?',
    'printf "exit %s\\n" "$rc"', '',
  ]).join('\n')
  let response
  try { response = remoteScript(target.machineRef, script, 300000, execFile) } catch { return result }
  if (response === 'changed\n') {
    result.status = 'TARGET_CHANGED'
  } else if (response === 'launch-failed\n') {
    result.status = 'FAILED'
    result.launchFailed = true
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
