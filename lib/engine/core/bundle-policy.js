// Portable asset security & policy scanner for Unidock Agent Bundles.
//
// Enforces fail-closed pack/inspect redlines:
//   - Secret/credential scan (via `scanSecretsRedacted`, NEVER echoing matched values)
//   - Private IPv4 / internal domain / personal absolute path rejection
//   - Host-specific dynamic execution syntax in Markdown skills (e.g., `!`cmd``)
//   - Strict size/count limits
import { scanSecretsRedacted } from './secret-scan.js'
import { BundleError } from './bundle.js'

export const BUNDLE_LIMITS = Object.freeze({
  MAX_YAML_BYTES: 64 * 1024,
  MAX_ASSET_BYTES: 256 * 1024,
  MAX_KNOWLEDGE_BYTES: 16 * 1024,
  MAX_FILES: 128,
  MAX_TOTAL_BYTES: 2 * 1024 * 1024,
})

// Private RFC1918 / link-local / CGNAT IPv4 addresses.
const PRIVATE_IPV4_RE = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/
// Personal home absolute paths on macOS, Linux, or Windows.
const PERSONAL_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)/
// Internal corporate/LAN TLDs that expose private topology.
const INTERNAL_DOMAIN_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|lan|local|home\.arpa|woa\.com)\b/i
// Claude Code dynamic command-injection syntax inside Markdown skills (`!`cmd``) or frontmatter hooks.
const DYNAMIC_SKILL_SYNTAX_RE = /(?:!`[^`\n]+`|^\s*(?:hooks|allowed-tools)\s*:)/m

/**
 * Scan a single UTF-8 text asset (or serialized YAML) for portable redlines.
 * Returns structured findings containing ONLY file path + rule category (never raw snippets).
 */
export function scanPortableText(relPath, text, { isSkill = false } = {}) {
  const findings = []
  const body = String(text || '')

  for (const hit of scanSecretsRedacted(body)) {
    findings.push({ path: relPath, category: 'secret', rule: hit.rule })
  }
  if (PRIVATE_IPV4_RE.test(body)) {
    findings.push({ path: relPath, category: 'topology', rule: 'private-ipv4' })
  }
  if (INTERNAL_DOMAIN_RE.test(body)) {
    findings.push({ path: relPath, category: 'topology', rule: 'internal-domain' })
  }
  if (PERSONAL_PATH_RE.test(body)) {
    findings.push({ path: relPath, category: 'topology', rule: 'personal-absolute-path' })
  }
  if (isSkill && DYNAMIC_SKILL_SYNTAX_RE.test(body)) {
    findings.push({ path: relPath, category: 'executable-skill', rule: 'host-dynamic-skill-syntax' })
  }
  return findings
}

/**
 * Validate total file count, per-file size caps, and scan every asset in memory.
 * Throws `BundleError('BUNDLE_SENSITIVE_CONTENT', ...)` on any policy violation.
 */
export function scanPortableAssets(entries) {
  if (!Array.isArray(entries)) throw new BundleError('BUNDLE_SCHEMA_INVALID', 'Asset entries must be an array')
  if (entries.length > BUNDLE_LIMITS.MAX_FILES) {
    throw new BundleError('BUNDLE_SCHEMA_INVALID', `Bundle exceeds maximum ${BUNDLE_LIMITS.MAX_FILES} files`)
  }
  let totalBytes = 0
  const findings = []
  for (const entry of entries) {
    const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(String(entry.bytes || ''), 'utf8')
    totalBytes += bytes.length
    const isKnowledge = entry.path.startsWith('assets/knowledge/')
    const cap = entry.path === 'unidock.yaml'
      ? BUNDLE_LIMITS.MAX_YAML_BYTES
      : (isKnowledge ? BUNDLE_LIMITS.MAX_KNOWLEDGE_BYTES : BUNDLE_LIMITS.MAX_ASSET_BYTES)
    if (bytes.length > cap) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', `${entry.path} exceeds size limit (${cap} bytes)`)
    }
    if (totalBytes > BUNDLE_LIMITS.MAX_TOTAL_BYTES) {
      throw new BundleError('BUNDLE_SCHEMA_INVALID', `Bundle total size exceeds ${BUNDLE_LIMITS.MAX_TOTAL_BYTES} bytes`)
    }
    findings.push(...scanPortableText(entry.path, bytes.toString('utf8'), {
      isSkill: entry.path.startsWith('assets/skills/'),
    }))
  }
  if (findings.length) {
    const summary = findings.map((f) => `${f.path} [${f.category}:${f.rule}]`).join(', ')
    throw new BundleError('BUNDLE_SENSITIVE_CONTENT', `Portable policy rejected bundle: ${summary}`, { findings })
  }
  return { totalBytes, fileCount: entries.length }
}
