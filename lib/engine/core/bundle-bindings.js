// Local references only. Never resolve credential material into the workspace.
import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BundleError } from './bundle.js'
import { assertNoSecrets } from './capabilities.js'
import { scanSecretsRedacted } from './secret-scan.js'
import { defaultUnidockHome } from './task-ref.js'

const idPattern = /^[a-z][a-z0-9-]{0,47}$/
const providers = new Set(['ssh-agent', 'keychain', 'env', 'local'])

function invalid() {
  throw new BundleError('BUNDLE_BINDING_INVALID', 'Expected a local target and provider references')
}

function sensitive() {
  throw new BundleError('BUNDLE_SENSITIVE_CONTENT', 'Credentials are forbidden in bundle bindings')
}

function checkFields(record, fields) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).some(key => !fields.includes(key))) invalid()
}

function checkText(value, pattern, limit = 256) {
  if (typeof value !== 'string' || !value || value.length > limit) invalid()
  if (scanSecretsRedacted(value).length) sensitive()
  if (value.trim() !== value || /[\x00-\x1f\x7f]/.test(value) || !pattern.test(value)) invalid()
}

export function validateBundleTarget(target) {
  checkFields(target, ['transport', 'machineRef', 'sourceRoot', 'container'])
  const { transport, machineRef, sourceRoot, container } = target
  if (!['local', 'ssh'].includes(transport)) invalid()
  checkText(machineRef, /^[\w.@:[\]-]+$/)
  if (/:[^@]+@/.test(machineRef)) sensitive()
  checkText(sourceRoot, /./, 4096)
  const root = transport === 'local' ? path.resolve(sourceRoot) : sourceRoot
  if (root !== sourceRoot) checkText(root, /./, 4096)
  if (container != null && container !== '') checkText(container, /^[\w.-]+$/)
  return { transport, machineRef, sourceRoot: root, ...(container ? { container } : {}) }
}

function validateSlots(slots) {
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) invalid()
  const entries = Object.entries(slots)
  if (entries.length > 16) invalid()
  return Object.fromEntries(entries.map(([id, slot]) => {
    checkText(id, idPattern)
    checkFields(slot, ['provider', 'ref'])
    const { provider, ref } = slot
    if (!providers.has(provider)) invalid()
    // Agent identities can use the provider's default identity.
    if (ref == null && (provider === 'local' || provider === 'ssh-agent')) return [id, { provider }]
    checkText(ref, provider === 'env' ? /^[A-Za-z_][A-Za-z0-9_]*$/ : /^[\w@.][\w@.:/-]*$/)
    if (/^(?:[0-9a-f]{32,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)$/i.test(ref) || /:[^@]+@/.test(ref)) sensitive()
    return [id, { provider, ref }]
  }))
}

function validateBinding(binding) {
  // Slot IDs are data (a slot may legitimately be called "token"). Check
  // every reference object's field names, then validate IDs independently.
  try { assertNoSecrets({ ...binding, slots: Object.values(binding?.slots ?? {}) }) } catch { sensitive() }
  checkFields(binding, ['target', 'slots'])
  return { target: validateBundleTarget(binding.target), slots: validateSlots(binding.slots ?? {}) }
}

// Reads must not implicitly create or chmod anything (including on dry runs).
export function privateBundleDirectory(home, bucket, create = false) {
  if (!['bindings', 'instances', 'recipe-plans', 'agent-plans'].includes(bucket)) invalid()
  const dir = path.resolve(home, bucket)
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) invalid()
  if (create && (stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700)
  return dir
}

function bindingFile(name, home, create) {
  checkText(name, idPattern)
  const file = path.join(privateBundleDirectory(home, 'bindings', create), name + '.json')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.size > 64 * 1024)) invalid()
  return file
}

export function saveBundleBinding(bundleName, binding, { unidockHome = defaultUnidockHome() } = {}) {
  const clean = validateBinding(binding)
  const file = bindingFile(bundleName, unidockHome, true)
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
  return clean
}

export function loadBundleBinding(bundleName, { unidockHome = defaultUnidockHome() } = {}) {
  const file = bindingFile(bundleName, unidockHome, false)
  let binding
  try {
    binding = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    if (err instanceof SyntaxError) invalid()
    throw err
  }
  return validateBinding(binding)
}

export function resolveSlotBindings(spec, localBinding, { env = process.env } = {}) {
  const refs = validateSlots(localBinding?.slots ?? {})
  const disabled = new Set()
  let blocked = false
  let limited = false
  const slots = (spec.slots || []).map(({ id, kind, consumer, required }) => {
    const slot = Object.hasOwn(refs, id) && refs[id]
    const bound = Boolean(slot && (slot.provider !== 'env' ||
      (Object.hasOwn(env, slot.ref) && Boolean(env[slot.ref]))))
    if (!bound) {
      if (consumer === 'runtime' && required) blocked = true
      if (consumer.startsWith('recipe.') && (kind === 'secret' || required)) disabled.add(consumer.slice(7))
      if (required) limited = true
    }
    return { id, kind, consumer, required, bound }
  })
  const status = blocked ? 'BLOCKED' : (limited || disabled.size ? 'READY_WITH_LIMITATIONS' : 'READY')
  return { status, slots, disabledRecipes: [...disabled] }
}
