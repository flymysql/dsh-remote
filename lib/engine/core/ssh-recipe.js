// Single-use authorization for a reviewed POSIX SSH recipe. Keep only hashes
// and outcome metadata on disk. A lost connection must never trigger a retry.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BundleError } from './bundle.js'
import { privateBundleDirectory } from './bundle-bindings.js'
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
  if (!stat?.isFile() || stat.size > 1024) invalid()
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (data && typeof data === 'object') return data
  } catch { /* Missing or partial record. Never assume permission to dispatch. */ }
  invalid()
}

export function recipeStatus(planId, home = defaultUnidockHome()) {
  const file = fileFor(home, planId)
  const { digest, expiresAt } = record(file)
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(expiresAt)) invalid()
  const info = { planId, digest, expiresAt }
  const receipt = file + '.receipt'
  if (!lstatSync(receipt, { throwIfNoEntry: false })) {
    return { ...info, status: Date.now() >= expiresAt ? 'EXPIRED' : 'PLANNED' }
  }
  const { status, exitCode } = record(receipt)
  if (!['VERIFIED', 'FAILED', 'UNCONFIRMED', 'TARGET_CHANGED'].includes(status) ||
      !(exitCode === null || Number.isInteger(exitCode))) invalid()
  return { ...info, status, exitCode }
}

function remoteScript(machineRef, input, timeout, execFile) {
  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'SystemRoot', 'USERPROFILE', 'SSH_AUTH_SOCK']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return String(execFile('ssh', [...sshOptions, machineRef, '/bin/sh', '-s'], {
    input, env, encoding: 'utf8', shell: false, timeout, maxBuffer: 16384, stdio: ['pipe', 'pipe', 'ignore'],
  }))
}

export function sshRecipe({ home, target, recipe, agent, bundleDigest, planId, execFile = execFileSync }) {
  if (!/^(?!-)[\w.@:[\]-]+$/.test(target.machineRef) || !recipe.cwd.startsWith('/') ||
      /^-|=/.test(recipe.argv[0])) invalid()
  const id = planId ?? randomUUID()
  const file = fileFor(home, id, planId == null)
  const previous = planId == null ? null : recipeStatus(planId, home)
  if (previous && previous.status !== 'PLANNED') invalid()

  // Probe and check again inside the dispatch connection, after resolving symlinks.
  // SSH_CONNECTION includes a transient client port. Bind only the server pair.
  const identify = [
    'set -eu', 'export PATH=' + systemPath, 'unset CDPATH', 'cd -P ' + shellArg(recipe.cwd),
    'set -f', 'set -- $SSH_CONNECTION', '[ "$#" = 4 ]',
    'account=$(id -un)', 'host=$(uname -n)', 'location=$(pwd -P)',
    '[ "$PWD" = "$location" ]',
    'peer=$(printf "%s\\n" "$account" "$host" "$3 $4" "$location")',
  ].join('\n') + '\n'
  let identity
  try {
    identity = remoteScript(target.machineRef, identify + 'printf "%s" "$peer"\n', 8000, execFile)
  } catch { invalid() }
  const fields = identity.split('\n')
  if (fields.length !== 4 || fields.some(f => !f || /[\x00-\x1f\x7f]/.test(f) || scanSecretsRedacted(f).length)) invalid()
  const [account, host, server, directory] = fields
  const peer = { account, host, server, directory }
  const digest = createHash('sha256').update(JSON.stringify({ target, peer, agent, recipe, bundleDigest })).digest('hex')
  if (!previous) {
    const expiresAt = Date.now() + 600000
    writeFileSync(file, JSON.stringify({ digest, expiresAt }), { flag: 'wx', mode: 0o600 })
    return { ...recipe, peer, planId: id, expiresAt, digest, status: 'PLANNED' }
  }
  if (previous.digest !== digest || Date.now() >= previous.expiresAt) invalid()

  // Claim before dispatch. Even a crash in the following instruction leaves
  // an explicit unknown outcome and prevents another process from resending.
  const receipt = file + '.receipt'
  const result = { ...recipe, peer, ...previous, confirmed: true, verified: false, status: 'UNCONFIRMED', exitCode: null }
  try {
    writeFileSync(receipt, JSON.stringify({ status: result.status, exitCode: null }), { flag: 'wx', mode: 0o600 })
  } catch { invalid() }
  const script = identify + [
    '[ "$peer" = ' + shellArg(identity) + ' ] || { echo changed; exit 0; }',
    'rc=0',
    'env -i PATH=' + systemPath + ' LC_ALL=C ' + recipe.argv.map(shellArg).join(' ') +
      ' </dev/null >/dev/null 2>&1 || rc=$?',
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
  const { status, exitCode } = result
  try {
    writeFileSync(receipt + '.tmp', JSON.stringify({ status, exitCode }), { flag: 'wx', mode: 0o600 })
    renameSync(receipt + '.tmp', receipt)
  } catch {
    // The claim remains on disk. Do not encourage a retry after a storage error.
    return { ...result, status: 'UNCONFIRMED', verified: false, exitCode: null }
  }
  return result
}
