// Deterministic Unidock AgentBundle directory packer, manifest builder, and verifier.
//
// Zero DSH host dependencies. Reads selected assets once into memory, validates
// schema + policy on exact bytes, computes deterministic SHA-256 digests, and
// writes atomically (or performs a zero-write dry run).
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import {
  BundleError,
  parseBundleYaml,
  serializeBundleYaml,
  validateBundleSpec,
} from './bundle.js'
import { scanPortableAssets } from './bundle-policy.js'

export const BUNDLE_MANIFEST_MEDIA_TYPE = 'application/vnd.unidock.bundle.v1+json'

const sha256 = (buf) => 'sha256:' + createHash('sha256').update(buf).digest('hex')

/** Recursively sort object keys so canonical manifest JSON is deterministic. */
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key])
    return out
  }
  return value
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value), null, 2) + '\n'
}

/**
 * Build deterministic `manifest.json` object + `bundleDigest` from in-memory files.
 */
export function buildBundleManifest(entries) {
  const files = [...entries]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => {
      const buf = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes, 'utf8')
      return { path: entry.path, bytes: buf.length, digest: sha256(buf) }
    })
  const manifest = {
    schemaVersion: 1,
    mediaType: BUNDLE_MANIFEST_MEDIA_TYPE,
    files,
  }
  const manifestText = canonicalJson(manifest)
  const bundleDigest = sha256(Buffer.from(manifestText, 'utf8'))
  return { manifest, manifestText, bundleDigest }
}

/**
 * Safely read a regular file strictly inside `rootDir` (no symlinks, no traversal).
 */
function readContainedFile(rootDir, relPosix) {
  const parts = relPosix.split('/')
  if (!relPosix || path.posix.isAbsolute(relPosix) || parts.some((p) => !p || p === '.' || p === '..')) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Unsafe relative path: ${relPosix}`)
  }
  const rootReal = realpathSync(rootDir)
  let current = rootReal
  for (const seg of parts) {
    current = path.join(current, seg)
    let st
    try { st = lstatSync(current) } catch {
      throw new BundleError('BUNDLE_ASSET_MISMATCH', `Missing declared asset: ${relPosix}`)
    }
    if (st.isSymbolicLink()) {
      throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Symlinks are forbidden in portable bundles: ${relPosix}`)
    }
  }
  const finalStat = lstatSync(current)
  if (!finalStat.isFile()) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Declared asset is not a regular file: ${relPosix}`)
  }
  const finalReal = realpathSync(current)
  const relCheck = path.relative(rootReal, finalReal)
  if (!relCheck || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Path escapes workspace root: ${relPosix}`)
  }
  return readFileSync(finalReal)
}

/**
 * Expected bundle-relative asset paths declared by `spec.assets`.
 */
export function expectedAssetPaths(spec) {
  const out = []
  const assets = spec.assets || {}
  for (const id of assets.skills || []) out.push({ bucket: 'skills', id, bundlePath: `assets/skills/${id}/SKILL.md` })
  for (const id of assets.instructions || []) out.push({ bucket: 'instructions', id, bundlePath: `assets/instructions/${id}.md` })
  for (const id of assets.runbooks || []) out.push({ bucket: 'runbooks', id, bundlePath: `assets/runbooks/${id}.md` })
  for (const id of assets.knowledge || []) out.push({ bucket: 'knowledge', id, bundlePath: `assets/knowledge/${id}.md` })
  return out.sort((a, b) => a.bundlePath.localeCompare(b.bundlePath))
}

/**
 * Resolve source asset location inside a project directory.
 * Checks canonical `assets/...` first, then standard project conventions
 * (`.agents/skills/<id>/SKILL.md`, `.dsh/skills/<id>/SKILL.md`, `AGENTS.md`).
 */
function locateProjectAsset(projectDir, item) {
  const candidates = [item.bundlePath]
  if (item.bucket === 'skills') {
    candidates.push(`.agents/skills/${item.id}/SKILL.md`, `.dsh/skills/${item.id}/SKILL.md`)
  } else if (item.bucket === 'instructions' && item.id === 'project') {
    candidates.push('AGENTS.md', 'CLAUDE.md')
  }
  for (const candidate of candidates) {
    const abs = path.join(projectDir, ...candidate.split('/'))
    if (existsSync(abs)) {
      return readContainedFile(projectDir, candidate)
    }
  }
  throw new BundleError('BUNDLE_ASSET_MISMATCH', `Declared asset not found for ${item.bundlePath}`)
}

/**
 * Pack a local project's `unidock.yaml` and whitelisted assets into a deterministic
 * `.ubundle` directory (or dry-run validate with zero disk writes).
 */
export function packBundleDirectory({ projectDir, outDir = '', dryRun = false } = {}) {
  if (!projectDir) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'projectDir is required')
  const yamlBytes = readContainedFile(projectDir, 'unidock.yaml')
  const parsed = parseBundleYaml(yamlBytes.toString('utf8'))
  const spec = validateBundleSpec(parsed)
  const canonicalYaml = Buffer.from(serializeBundleYaml(spec), 'utf8')

  const entries = [{ path: 'unidock.yaml', bytes: canonicalYaml }]
  for (const item of expectedAssetPaths(spec)) {
    const bytes = locateProjectAsset(projectDir, item)
    entries.push({ path: item.bundlePath, bytes })
  }

  // Policy & secret redline scan on exact bytes before any write.
  const stats = scanPortableAssets(entries)
  const { manifest, manifestText, bundleDigest } = buildBundleManifest(entries)

  if (!dryRun) {
    if (!outDir) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'outDir is required when dryRun is false')
    const absOut = path.resolve(outDir)
    const parent = path.dirname(absOut)
    mkdirSync(parent, { recursive: true })
    const staging = path.join(parent, `.unidock-stage-${randomUUID()}`)
    mkdirSync(staging, { recursive: true })
    try {
      for (const entry of entries) {
        const dest = path.join(staging, ...entry.path.split('/'))
        mkdirSync(path.dirname(dest), { recursive: true })
        writeFileSync(dest, entry.bytes)
      }
      writeFileSync(path.join(staging, 'manifest.json'), manifestText)
      if (existsSync(absOut)) rmSync(absOut, { recursive: true, force: true })
      renameSync(staging, absOut)
    } catch (err) {
      rmSync(staging, { recursive: true, force: true })
      throw err
    }
  }

  return {
    dryRun: Boolean(dryRun),
    outDir: dryRun ? null : path.resolve(outDir),
    spec,
    manifest,
    bundleDigest,
    stats,
  }
}

/** Walk a bundle directory strictly (reject symlinks, non-regular files, case collisions). */
function listBundleFilesStrict(bundleDir) {
  const files = []
  const seenLower = new Set()
  const walk = (absDir, relPrefix) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, entry.name)
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const st = lstatSync(abs)
      if (st.isSymbolicLink()) {
        throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Symlink forbidden inside bundle: ${rel}`)
      }
      const lower = rel.toLowerCase()
      if (seenLower.has(lower)) {
        throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Case-conflicting path inside bundle: ${rel}`)
      }
      seenLower.add(lower)
      if (st.isDirectory()) walk(abs, rel)
      else if (st.isFile()) files.push(rel)
      else throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Unsupported file type inside bundle: ${rel}`)
    }
  }
  walk(bundleDir, '')
  return files.sort()
}

/**
 * Compute per-agent compatibility matrix for `unidock inspect`.
 */
export function buildAgentCompatibility(spec) {
  const hasSkills = (spec.assets?.skills?.length || 0) > 0
  const hasInstructions = (spec.assets?.instructions?.length || 0) > 0
  const hasRunbooks = (spec.assets?.runbooks?.length || 0) > 0
  const hasKnowledge = (spec.assets?.knowledge?.length || 0) > 0
  const hasRecipes = (spec.recipes?.length || 0) > 0
  return {
    dsh: {
      instructions: hasInstructions ? 'NATIVE' : 'NONE',
      skills: hasSkills ? 'NATIVE' : 'NONE',
      runbooks: hasRunbooks ? 'NATIVE' : 'NONE',
      knowledge: hasKnowledge ? 'NATIVE' : 'NONE',
      recipes: hasRecipes ? 'NATIVE' : 'NONE',
    },
    codex: {
      instructions: hasInstructions ? 'ADAPTED' : 'NONE',
      skills: hasSkills ? 'NATIVE' : 'NONE',
      runbooks: hasRunbooks ? 'MANUAL' : 'NONE',
      knowledge: hasKnowledge ? 'MANUAL' : 'NONE',
      recipes: hasRecipes ? 'ADAPTED' : 'NONE',
    },
    claude: {
      instructions: hasInstructions ? 'ADAPTED' : 'NONE',
      skills: hasSkills ? 'ADAPTED' : 'NONE',
      runbooks: hasRunbooks ? 'MANUAL' : 'NONE',
      knowledge: hasKnowledge ? 'MANUAL' : 'NONE',
      recipes: hasRecipes ? 'ADAPTED' : 'NONE',
    },
  }
}

/**
 * Verify a materialized `.ubundle` directory end-to-end:
 * strict file tree walk, manifest hash + exact file set check, schema + policy re-check.
 */
export function inspectBundleDirectory(bundleDir) {
  if (!bundleDir || !existsSync(bundleDir)) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'Bundle directory does not exist')
  }
  const absDir = path.resolve(bundleDir)
  const diskFiles = listBundleFilesStrict(absDir)
  if (!diskFiles.includes('manifest.json') || !diskFiles.includes('unidock.yaml')) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'Bundle directory must contain manifest.json and unidock.yaml')
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(path.join(absDir, 'manifest.json'), 'utf8'))
  } catch {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'manifest.json is not valid JSON')
  }
  if (manifest?.schemaVersion !== 1 || manifest?.mediaType !== BUNDLE_MANIFEST_MEDIA_TYPE || !Array.isArray(manifest.files)) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'manifest.json header is invalid')
  }

  const expectedDisk = [...manifest.files.map((f) => f.path), 'manifest.json'].sort()
  if (diskFiles.length !== expectedDisk.length || diskFiles.some((f, i) => f !== expectedDisk[i])) {
    throw new BundleError('BUNDLE_INTEGRITY_FAILED', 'Bundle directory contains unexpected or missing files relative to manifest.json')
  }

  const loaded = []
  for (const item of manifest.files) {
    const bytes = readContainedFile(absDir, item.path)
    if (bytes.length !== item.bytes || sha256(bytes) !== item.digest) {
      throw new BundleError('BUNDLE_INTEGRITY_FAILED', `Digest mismatch for ${item.path}`)
    }
    loaded.push({ path: item.path, bytes })
  }

  const yamlEntry = loaded.find((e) => e.path === 'unidock.yaml')
  const spec = validateBundleSpec(parseBundleYaml(yamlEntry.bytes.toString('utf8')))

  // Ensure every asset declared in unidock.yaml matches the manifest exactly.
  const expectedAssets = expectedAssetPaths(spec).map((a) => a.bundlePath)
  const actualAssets = loaded.filter((e) => e.path !== 'unidock.yaml').map((e) => e.path).sort()
  if (expectedAssets.length !== actualAssets.length || expectedAssets.some((p, i) => p !== actualAssets[i])) {
    throw new BundleError('BUNDLE_ASSET_MISMATCH', 'Declared assets in unidock.yaml do not match bundle files')
  }

  // Re-run policy scan on inspection (defense in depth).
  const stats = scanPortableAssets(loaded)
  const { bundleDigest } = buildBundleManifest(loaded)

  return {
    verified: true,
    bundleDigest,
    metadata: spec.metadata,
    source: spec.source,
    runtime: spec.runtime,
    network: spec.network || { previews: [] },
    slots: spec.slots || [],
    assets: spec.assets,
    mcp: spec.mcp || [],
    recipes: (spec.recipes || []).map((r) => ({ id: r.id, kind: r.kind, argvCount: r.argv.length })),
    verification: spec.verification || [],
    compatibility: buildAgentCompatibility(spec),
    stats,
  }
}
