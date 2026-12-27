// DSH Workspace -> Unidock AgentBundle v1 exporter.
//
// Strictly whitelisted export:
//   - Project-level skills only (`.agents/skills` / `.dsh/skills`, NEVER `$HOME` skills)
//   - Project instructions (`AGENTS.md` / `CLAUDE.md`)
//   - Project runbooks (`assets/runbooks/*.md` or `.dsh/runbooks/*.md`)
//   - Curated project memories (`entry.scope === 'project'` only, stripped of origin/timestamps)
//   - Portable runtime requirements projected via `projectRuntimeRequirements()` (zero host/IP/container IDs)
//
// Runs exact-byte policy + secret redline checks via `packBundleDirectory()` before writing.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { projectRuntimeRequirements } from '../../engine/core/workspace.js'
import { serializeBundleYaml, validateBundleSpec } from '../../engine/core/bundle.js'
import { packBundleDirectory } from '../../engine/core/bundle-manifest.js'

const ID_CLEAN_RE = /[^a-z0-9-]+/g

function toLogicalId(raw, fallback = 'item') {
  const slug = String(raw || '')
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(ID_CLEAN_RE, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!slug || !/^[a-z]/.test(slug)) return `${fallback}-${slug || '1'}`.slice(0, 48)
  return slug
}

function readRegularUtf8(filePath, maxBytes = 256 * 1024) {
  const st = lstatSync(filePath)
  if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return null
  return readFileSync(filePath, 'utf8')
}

/**
 * Discover portable, project-scoped asset candidates from a workspace directory.
 * Never traverses `$HOME`, `.git`, `.ssh`, `.env`, or machine-scoped memories.
 */
export function discoverWorkspaceBundleCandidates({
  workspaceDir,
  descriptor = null,
  projectMemories = [],
} = {}) {
  if (!workspaceDir || !existsSync(workspaceDir)) {
    throw new Error('Workspace directory does not exist')
  }
  const absDir = path.resolve(workspaceDir)
  const skills = []
  const seenSkills = new Set()

  // Project-only skill directories (never $HOME).
  for (const relBase of ['.agents/skills', '.dsh/skills']) {
    const dir = path.join(absDir, ...relBase.split('/'))
    if (!existsSync(dir)) continue
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const skillFile = path.join(dir, entry.name, 'SKILL.md')
      if (!existsSync(skillFile)) continue
      const content = readRegularUtf8(skillFile)
      if (content == null) continue
      const id = toLogicalId(entry.name, 'skill')
      if (seenSkills.has(id)) continue
      seenSkills.add(id)
      skills.push({ id, sourceRel: `${relBase}/${entry.name}/SKILL.md`, bytes: Buffer.byteLength(content, 'utf8'), content })
    }
  }

  const instructions = []
  for (const cand of ['AGENTS.md', 'CLAUDE.md']) {
    const file = path.join(absDir, cand)
    if (!existsSync(file)) continue
    const content = readRegularUtf8(file)
    if (content == null) continue
    instructions.push({ id: 'project', sourceRel: cand, bytes: Buffer.byteLength(content, 'utf8'), content })
    break
  }

  const runbooks = []
  const seenRunbooks = new Set()
  for (const relBase of ['assets/runbooks', '.dsh/runbooks']) {
    const dir = path.join(absDir, ...relBase.split('/'))
    if (!existsSync(dir)) continue
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const file = path.join(dir, entry.name)
      const content = readRegularUtf8(file)
      if (content == null) continue
      const id = toLogicalId(entry.name, 'runbook')
      if (seenRunbooks.has(id)) continue
      seenRunbooks.add(id)
      runbooks.push({ id, sourceRel: `${relBase}/${entry.name}`, bytes: Buffer.byteLength(content, 'utf8'), content })
    }
  }

  // Only `scope === 'project'` memories are ever eligible; strip origin/machine/timestamps.
  const knowledge = []
  const seenKnowledge = new Set()
  for (const mem of projectMemories || []) {
    if (!mem || mem.scope !== 'project' || typeof mem.content !== 'string' || !mem.content.trim()) continue
    const id = toLogicalId(mem.id || mem.tags?.[0] || 'note', 'note')
    if (seenKnowledge.has(id)) continue
    seenKnowledge.add(id)
    const cleanBody = `# ${id}\n\n${mem.content.trim()}\n`
    if (Buffer.byteLength(cleanBody, 'utf8') > 16 * 1024) continue
    knowledge.push({ id, bytes: Buffer.byteLength(cleanBody, 'utf8'), content: cleanBody })
  }

  const runtime = descriptor
    ? projectRuntimeRequirements(descriptor)
    : { kind: 'host', os: 'linux', arch: 'amd64' }
  const projectName = toLogicalId(path.basename(absDir), 'project')

  return {
    projectName,
    runtime,
    candidates: {
      skills: skills.map(({ id, sourceRel, bytes }) => ({ id, sourceRel, bytes })),
      instructions: instructions.map(({ id, sourceRel, bytes }) => ({ id, sourceRel, bytes })),
      runbooks: runbooks.map(({ id, sourceRel, bytes }) => ({ id, sourceRel, bytes })),
      knowledge: knowledge.map(({ id, bytes }) => ({ id, bytes })),
    },
    excludedAutomatically: [
      'Machine credentials & SSH keys',
      'Personal & machine-scoped memories',
      'Agent chat history & prompts',
      'Internal hostnames, IPs & ~/.ssh/config',
      'Live runtime state, snapshots & session IDs',
    ],
    _loaded: { skills, instructions, runbooks, knowledge },
  }
}

/**
 * Preview or export a verified `.ubundle` directory from a DSH workspace.
 */
export function exportWorkspaceBundle({
  workspaceDir,
  descriptor = null,
  projectMemories = [],
  name = '',
  version = '1.0.0',
  includeSkills = null,
  includeInstructions = true,
  includeRunbooks = null,
  includeKnowledge = [],
  recipes = [],
  slots = [{ id: 'developer', kind: 'identity', consumer: 'runtime', required: true }],
  previews = [],
  outDir = '',
  dryRun = true,
} = {}) {
  const discovered = discoverWorkspaceBundleCandidates({ workspaceDir, descriptor, projectMemories })
  const bundleName = toLogicalId(name || discovered.projectName, 'bundle')

  const pickByIds = (loaded, allowed) => {
    if (allowed === null) return loaded
    const set = new Set(Array.isArray(allowed) ? allowed : [])
    return loaded.filter((item) => set.has(item.id))
  }

  const pickedSkills = pickByIds(discovered._loaded.skills, includeSkills)
  const pickedInstructions = includeInstructions ? discovered._loaded.instructions : []
  const pickedRunbooks = pickByIds(discovered._loaded.runbooks, includeRunbooks)
  const pickedKnowledge = pickByIds(discovered._loaded.knowledge, includeKnowledge)

  // If docker runtime lacked a pinned sha256 digest, degrade cleanly to host declaration
  // unless caller explicitly provided a verified portable image digest.
  const rt = discovered.runtime.kind === 'docker' && discovered.runtime.image?.digest && discovered.runtime.image?.name
    ? discovered.runtime
    : {
      kind: 'host',
      os: discovered.runtime.os || 'linux',
      arch: discovered.runtime.arch || 'amd64',
      ...(discovered.runtime.tools?.length ? { tools: discovered.runtime.tools } : {}),
    }

  const spec = validateBundleSpec({
    apiVersion: 'unidock/v1',
    kind: 'AgentBundle',
    metadata: { name: bundleName, version },
    source: { project: bundleName, vcs: existsSync(path.join(workspaceDir, '.git')) ? 'git' : 'none' },
    runtime: rt,
    ...(previews.length ? { network: { previews } } : {}),
    ...(slots.length ? { slots } : {}),
    assets: {
      skills: pickedSkills.map((s) => s.id),
      instructions: pickedInstructions.map((i) => i.id),
      runbooks: pickedRunbooks.map((r) => r.id),
      knowledge: pickedKnowledge.map((k) => k.id),
    },
    ...(recipes.length ? { recipes } : {}),
  })

  // Materialize into an isolated scratch project dir so `packBundleDirectory`
  // executes the exact same schema, secret-redline, topology-redline, and manifest checks.
  const scratch = path.join(tmpdir(), `unidock-export-${randomUUID()}`)
  mkdirSync(scratch, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(path.join(scratch, 'unidock.yaml'), serializeBundleYaml(spec))
    for (const s of pickedSkills) {
      const p = path.join(scratch, 'assets', 'skills', s.id)
      mkdirSync(p, { recursive: true })
      writeFileSync(path.join(p, 'SKILL.md'), s.content)
    }
    for (const inst of pickedInstructions) {
      const p = path.join(scratch, 'assets', 'instructions')
      mkdirSync(p, { recursive: true })
      writeFileSync(path.join(p, `${inst.id}.md`), inst.content)
    }
    for (const rb of pickedRunbooks) {
      const p = path.join(scratch, 'assets', 'runbooks')
      mkdirSync(p, { recursive: true })
      writeFileSync(path.join(p, `${rb.id}.md`), rb.content)
    }
    for (const kn of pickedKnowledge) {
      const p = path.join(scratch, 'assets', 'knowledge')
      mkdirSync(p, { recursive: true })
      writeFileSync(path.join(p, `${kn.id}.md`), kn.content)
    }

    const packed = packBundleDirectory({ projectDir: scratch, outDir, dryRun })
    return {
      ...packed,
      excludedAutomatically: discovered.excludedAutomatically,
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
