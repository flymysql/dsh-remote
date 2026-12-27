// Unidock AgentBundle v1 schema, strict YAML parser, and semantic validator.
//
// Zero DSH host dependencies. Enforces declarative, non-executing, secret-free
// portable Agent environment contracts (`unidock.yaml`).
import { parseDocument, stringify as stringifyYaml } from 'yaml'

export const BUNDLE_API_VERSION = 'unidock/v1'
export const BUNDLE_KIND = 'AgentBundle'

const ID_RE = /^[a-z][a-z0-9-]{0,47}$/
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/
const CONSUMER_RE = /^(runtime|(recipe|mcp)\.[a-z][a-z0-9-]{0,47})$/
const TOOL_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/
const VERSION_EXPR_RE = /^(?:(?:>=|<=|>|<|=)?\s*\d+(?:\.\d+){0,2})(?:\s+(?:>=|<=|>|<|=)?\s*\d+(?:\.\d+){0,2})*$/
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const TEMPLATE_EXPR_RE = /\$\{[^}]+\}/

const TOP_KEYS = new Set([
  'apiVersion', 'kind', 'metadata', 'source', 'runtime',
  'network', 'slots', 'assets', 'mcp', 'recipes', 'verification',
])

export class BundleError extends Error {
  constructor(code, message, details = null) {
    super(message)
    this.name = 'BundleError'
    this.code = code
    if (details) this.details = details
  }
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

function checkKeys(obj, allowed, pathLabel, code = 'BUNDLE_SCHEMA_INVALID') {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BundleError(code, `Unknown or disallowed field "${pathLabel ? pathLabel + '.' : ''}${key}"`)
    }
  }
}

function assertId(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `${label} must match ${ID_RE}`)
  }
  return value
}

function assertBoundedText(value, maxLen, label) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLen) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `${label} must be 1–${maxLen} characters`)
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `${label} contains disallowed control characters`)
  }
  if (TEMPLATE_EXPR_RE.test(value)) {
    throw new BundleError('BUNDLE_FEATURE_UNSUPPORTED', `${label} must not use dynamic template expressions (\${...})`)
  }
  return value
}

function checkUniqueIds(items, getId, label) {
  const seen = new Set()
  for (const item of items) {
    const id = getId(item)
    if (seen.has(id)) {
      throw new BundleError('BUNDLE_DUPLICATE_ID', `Duplicate id "${id}" in ${label}`)
    }
    seen.add(id)
  }
}

/**
 * Parse a `unidock.yaml` string with strict YAML safety flags:
 * single document, unique keys, no aliases (`maxAliasCount: 0`), no custom tags.
 */
export function parseBundleYaml(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'unidock.yaml is empty')
  }
  if (Buffer.byteLength(text, 'utf8') > 64 * 1024) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'unidock.yaml exceeds 64 KiB limit')
  }
  if (/^\s*---\s*$/m.test(text.trim().replace(/^---\s*\n/, ''))) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'Multi-document YAML is not supported')
  }
  const doc = parseDocument(text, {
    uniqueKeys: true,
    maxAliasCount: 0,
    strict: true,
    schema: 'core',
  })
  if (doc.errors?.length) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `Invalid YAML: ${doc.errors[0].message}`)
  }
  // Reject explicit custom tags (`!foo`) and YAML anchors/aliases anywhere in the AST.
  const inspectNode = (node, depth = 0) => {
    if (!node || typeof node !== 'object') return
    if (depth > 16) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'YAML nesting depth exceeds limit')
    if (node.anchor) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'YAML anchors are disallowed in unidock.yaml')
    }
    if (node.source !== undefined && node.type === 'ALIAS' || node.constructor?.name === 'Alias') {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'YAML aliases are disallowed in unidock.yaml')
    }
    if (node.tag && !String(node.tag).startsWith('tag:yaml.org,2002:')) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', `Custom YAML tag "${node.tag}" is disallowed`)
    }
    if (Array.isArray(node.items)) {
      for (const item of node.items) {
        if (item?.key) inspectNode(item.key, depth + 1)
        if (item?.value) inspectNode(item.value, depth + 1)
        else inspectNode(item, depth + 1)
      }
    }
  }
  inspectNode(doc.contents, 0)
  return doc.toJS()
}

/**
 * Validate and normalize an `AgentBundle` v1 specification object.
 */
export function validateBundleSpec(raw) {
  if (!isPlainObject(raw)) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'Bundle spec must be a YAML mapping/object')
  }
  if (raw.apiVersion !== BUNDLE_API_VERSION) {
    throw new BundleError('BUNDLE_VERSION_UNSUPPORTED', `Unsupported apiVersion "${String(raw.apiVersion || '')}" (expected "${BUNDLE_API_VERSION}")`)
  }
  if (raw.kind !== BUNDLE_KIND) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `Unsupported kind "${String(raw.kind || '')}" (expected "${BUNDLE_KIND}")`)
  }
  checkKeys(raw, TOP_KEYS, '')

  // metadata
  if (!isPlainObject(raw.metadata)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'metadata is required')
  checkKeys(raw.metadata, new Set(['name', 'version']), 'metadata')
  const metaName = assertId(raw.metadata.name, 'metadata.name')
  if (typeof raw.metadata.version !== 'string' || !SEMVER_RE.test(raw.metadata.version)) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'metadata.version must be exact X.Y.Z SemVer')
  }

  // source
  if (!isPlainObject(raw.source)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'source is required')
  checkKeys(raw.source, new Set(['project', 'vcs']), 'source')
  const sourceProject = assertId(raw.source.project, 'source.project')
  if (!['git', 'none'].includes(raw.source.vcs)) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', 'source.vcs must be "git" or "none"')
  }

  // runtime
  if (!isPlainObject(raw.runtime)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'runtime is required')
  checkKeys(raw.runtime, new Set(['kind', 'os', 'arch', 'image', 'tools']), 'runtime')
  const rtKind = raw.runtime.kind
  if (!['host', 'docker'].includes(rtKind)) {
    throw new BundleError('BUNDLE_RUNTIME_INVALID', 'runtime.kind must be "host" or "docker"')
  }
  if (!['linux', 'darwin', 'windows'].includes(raw.runtime.os)) {
    throw new BundleError('BUNDLE_RUNTIME_INVALID', 'runtime.os must be linux, darwin, or windows')
  }
  if (!['amd64', 'arm64'].includes(raw.runtime.arch)) {
    throw new BundleError('BUNDLE_RUNTIME_INVALID', 'runtime.arch must be amd64 or arm64')
  }
  let image = null
  if (rtKind === 'docker') {
    if (!isPlainObject(raw.runtime.image)) {
      throw new BundleError('BUNDLE_RUNTIME_INVALID', 'docker runtime requires runtime.image with name and sha256 digest')
    }
    checkKeys(raw.runtime.image, new Set(['name', 'digest']), 'runtime.image')
    const imgName = assertId(raw.runtime.image.name, 'runtime.image.name')
    if (typeof raw.runtime.image.digest !== 'string' || !DIGEST_RE.test(raw.runtime.image.digest)) {
      throw new BundleError('BUNDLE_RUNTIME_INVALID', 'runtime.image.digest must be a sha256:<64-hex> digest')
    }
    image = { name: imgName, digest: raw.runtime.image.digest }
  } else if (raw.runtime.image !== undefined) {
    throw new BundleError('BUNDLE_RUNTIME_INVALID', 'host runtime must not declare runtime.image')
  }

  const tools = []
  if (raw.runtime.tools !== undefined) {
    if (!Array.isArray(raw.runtime.tools) || raw.runtime.tools.length > 16) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'runtime.tools must be an array of at most 16 entries')
    }
    for (const item of raw.runtime.tools) {
      if (!isPlainObject(item)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'runtime.tools item must be an object')
      checkKeys(item, new Set(['name', 'version']), 'runtime.tools[]')
      const tName = assertId(item.name, 'runtime.tools[].name')
      const tVer = assertBoundedText(item.version, 64, 'runtime.tools[].version')
      if (!VERSION_EXPR_RE.test(tVer.trim())) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', `Unsupported tool version constraint "${tVer}"`)
      }
      tools.push({ name: tName, version: tVer.trim() })
    }
    checkUniqueIds(tools, (t) => t.name, 'runtime.tools')
  }

  // network
  const previews = []
  if (raw.network !== undefined) {
    if (!isPlainObject(raw.network)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'network must be an object')
    checkKeys(raw.network, new Set(['previews']), 'network')
    if (raw.network.previews !== undefined) {
      if (!Array.isArray(raw.network.previews) || raw.network.previews.length > 8) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', 'network.previews must be an array of at most 8 entries')
      }
      for (const p of raw.network.previews) {
        if (!isPlainObject(p)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'network.previews[] must be an object')
        checkKeys(p, new Set(['id', 'port', 'protocol']), 'network.previews[]')
        const pid = assertId(p.id, 'network.previews[].id')
        if (!Number.isInteger(p.port) || p.port < 1024 || p.port > 65535) {
          throw new BundleError('BUNDLE_SCHEMA_INVALID', 'network.previews[].port must be an integer 1024–65535')
        }
        if (!['http', 'https', 'tcp'].includes(p.protocol)) {
          throw new BundleError('BUNDLE_SCHEMA_INVALID', 'network.previews[].protocol must be http, https, or tcp')
        }
        previews.push({ id: pid, port: p.port, protocol: p.protocol })
      }
      checkUniqueIds(previews, (p) => p.id, 'network.previews')
    }
  }

  // assets
  const assets = { skills: [], instructions: [], runbooks: [], knowledge: [] }
  if (raw.assets !== undefined) {
    if (!isPlainObject(raw.assets)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'assets must be an object')
    checkKeys(raw.assets, new Set(['skills', 'instructions', 'runbooks', 'knowledge']), 'assets')
    for (const bucket of ['skills', 'instructions', 'runbooks', 'knowledge']) {
      if (raw.assets[bucket] === undefined) continue
      if (!Array.isArray(raw.assets[bucket]) || raw.assets[bucket].length > 32) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', `assets.${bucket} must be an array of at most 32 IDs`)
      }
      const list = raw.assets[bucket].map((entry) => assertId(entry, `assets.${bucket}[]`))
      checkUniqueIds(list, (x) => x, `assets.${bucket}`)
      assets[bucket] = [...list].sort()
    }
  }

  // mcp (logical IDs only — never launch commands or server URLs)
  const mcp = []
  if (raw.mcp !== undefined) {
    if (!Array.isArray(raw.mcp) || raw.mcp.length > 16) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'mcp must be an array of at most 16 entries')
    }
    for (const m of raw.mcp) {
      if (!isPlainObject(m)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'mcp[] must be an object')
      checkKeys(m, new Set(['id', 'required', 'tools']), 'mcp[]')
      const mid = assertId(m.id, 'mcp[].id')
      if (typeof m.required !== 'boolean') throw new BundleError('BUNDLE_SCHEMA_INVALID', 'mcp[].required must be boolean')
      let mTools = []
      if (m.tools !== undefined) {
        if (!Array.isArray(m.tools) || m.tools.length > 32) {
          throw new BundleError('BUNDLE_SCHEMA_INVALID', 'mcp[].tools must be an array of at most 32 tool names')
        }
        mTools = m.tools.map((t) => {
          if (typeof t !== 'string' || !TOOL_NAME_RE.test(t)) {
            throw new BundleError('BUNDLE_SCHEMA_INVALID', `Invalid MCP tool name "${t}"`)
          }
          return t
        })
        checkUniqueIds(mTools, (x) => x, `mcp[${mid}].tools`)
      }
      mcp.push({ id: mid, required: m.required, tools: [...mTools].sort() })
    }
    checkUniqueIds(mcp, (m) => m.id, 'mcp')
  }

  // recipes
  const recipes = []
  if (raw.recipes !== undefined) {
    if (!Array.isArray(raw.recipes) || raw.recipes.length > 16) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'recipes must be an array of at most 16 entries')
    }
    for (const r of raw.recipes) {
      if (!isPlainObject(r)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'recipes[] must be an object')
      checkKeys(r, new Set(['id', 'kind', 'argv']), 'recipes[]')
      const rid = assertId(r.id, 'recipes[].id')
      if (!['build', 'test', 'service', 'check'].includes(r.kind)) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', 'recipes[].kind must be build, test, service, or check')
      }
      if (!Array.isArray(r.argv) || r.argv.length < 1 || r.argv.length > 64) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', 'recipes[].argv must be a non-empty array of 1–64 strings')
      }
      const argv = r.argv.map((arg, idx) => assertBoundedText(arg, 512, `recipes[${rid}].argv[${idx}]`))
      recipes.push({ id: rid, kind: r.kind, argv })
    }
    checkUniqueIds(recipes, (r) => r.id, 'recipes')
  }

  const recipeIds = new Set(recipes.map((r) => r.id))
  const mcpIds = new Set(mcp.map((m) => m.id))

  // slots (semantic check: consumers must exist!)
  const slots = []
  if (raw.slots !== undefined) {
    if (!Array.isArray(raw.slots) || raw.slots.length > 16) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'slots must be an array of at most 16 entries')
    }
    for (const s of raw.slots) {
      if (!isPlainObject(s)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'slots[] must be an object')
      checkKeys(s, new Set(['id', 'kind', 'consumer', 'required']), 'slots[]')
      const sid = assertId(s.id, 'slots[].id')
      if (!['identity', 'secret'].includes(s.kind)) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', 'slots[].kind must be identity or secret')
      }
      if (typeof s.consumer !== 'string' || !CONSUMER_RE.test(s.consumer)) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', `Invalid slot consumer "${s.consumer}"`)
      }
      if (s.consumer.startsWith('recipe.') && !recipeIds.has(s.consumer.slice(7))) {
        throw new BundleError('BUNDLE_SLOT_ORPHAN', `Slot "${sid}" references unknown recipe "${s.consumer.slice(7)}"`)
      }
      if (s.consumer.startsWith('mcp.') && !mcpIds.has(s.consumer.slice(4))) {
        throw new BundleError('BUNDLE_SLOT_ORPHAN', `Slot "${sid}" references unknown MCP "${s.consumer.slice(4)}"`)
      }
      if (typeof s.required !== 'boolean') throw new BundleError('BUNDLE_SCHEMA_INVALID', 'slots[].required must be boolean')
      slots.push({ id: sid, kind: s.kind, consumer: s.consumer, required: s.required })
    }
    checkUniqueIds(slots, (s) => s.id, 'slots')
  }

  // verification (semantic check: recipes must exist!)
  const verification = []
  if (raw.verification !== undefined) {
    if (!Array.isArray(raw.verification) || raw.verification.length > 16) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', 'verification must be an array of at most 16 entries')
    }
    for (const v of raw.verification) {
      if (!isPlainObject(v)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'verification[] must be an object')
      checkKeys(v, new Set(['recipe', 'expectExit']), 'verification[]')
      const rec = assertId(v.recipe, 'verification[].recipe')
      if (!recipeIds.has(rec)) {
        throw new BundleError('BUNDLE_VERIFY_ORPHAN', `Verification references unknown recipe "${rec}"`)
      }
      if (!Number.isInteger(v.expectExit) || v.expectExit < 0 || v.expectExit > 255) {
        throw new BundleError('BUNDLE_SCHEMA_INVALID', 'verification[].expectExit must be 0–255')
      }
      verification.push({ recipe: rec, expectExit: v.expectExit })
    }
    checkUniqueIds(verification, (v) => v.recipe, 'verification')
  }

  return {
    apiVersion: BUNDLE_API_VERSION,
    kind: BUNDLE_KIND,
    metadata: { name: metaName, version: raw.metadata.version },
    source: { project: sourceProject, vcs: raw.source.vcs },
    runtime: {
      kind: rtKind,
      os: raw.runtime.os,
      arch: raw.runtime.arch,
      ...(image ? { image } : {}),
      ...(tools.length ? { tools } : {}),
    },
    ...(previews.length ? { network: { previews } } : {}),
    ...(slots.length ? { slots } : {}),
    assets,
    ...(mcp.length ? { mcp } : {}),
    ...(recipes.length ? { recipes } : {}),
    ...(verification.length ? { verification } : {}),
  }
}

/**
 * Deterministically serialize a validated `AgentBundle` spec to canonical YAML.
 */
export function serializeBundleYaml(spec) {
  return stringifyYaml(spec, { lineWidth: 0, sortMapEntries: false })
}
