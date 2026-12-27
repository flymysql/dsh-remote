// Pure zero-dependency secret scanner shared by `memory-store.js` and `unidock`
// portable bundle policy checks.

const PLACEHOLDER_RE = /^(?:x+|\*+|<[^>]*>|\$\{[^}]*\}|redacted|placeholder|changeme|your[_-]?.*| example.*)$/i

const DEFAULT_DENY = [
  { name: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/ },
  { name: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._+/=-]{12,}\b/ },
  {
    name: 'credential-assignment',
    re: /(?:^|[^A-Za-z0-9])(?:[A-Za-z][A-Za-z0-9]*[_-])*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|credential|auth)[A-Za-z0-9]*\s*[:=]\s*["']?([^\s"']{6,})["']?/gi,
  },
  {
    name: 'uri-credential',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:([^\s/@]{4,})@/gi,
  },
  {
    name: 'shell-set-assignment',
    re: /\bset\s+(?:-[A-Za-z]+\s+)*(?:[A-Za-z0-9_]*(?:password|passw(?:or)?d|secret|token|api[_-]?key|credential|auth)[A-Za-z0-9_]*)\s+["']?([^\s"']{6,})["']?/gi,
  },
  {
    name: 'powershell-env-setter',
    re: /SetEnvironmentVariable\s*\(\s*["'][^"']*(?:password|passw(?:or)?d|secret|token|key|credential|auth)[^"']*["']\s*,\s*["']([^"']{6,})["']/gi,
  },
  {
    name: 'windows-credential-cli',
    re: /\/pass(?:word)?:([^\s"']{4,})|\bnet\s+use\b[^\n]*\/user:[^\s"']+\s+([^\s"']{4,})/gi,
    accept: (m) => /[0-9A-Z]/.test(String(m[1] || m[2] || '')),
  },
  {
    name: 'session-header',
    re: /\b(?:set-)?cookie\s*:[^\n]*?(?:session|sessionid|sid|token|auth|jwt)=([A-Za-z0-9._%-]{12,})|authorization\s*:\s*(?:basic|token|apikey|api-key)\s+([A-Za-z0-9._+/=-]{12,})/gi,
    accept: (m) => /[0-9A-Z]/.test(String(m[1] || m[2] || '')),
  },
]

/**
 * Scan content for credential-looking material (legacy `memory-store` shape).
 * WARNING: `sample` includes a short prefix of the matched secret; never print
 * `sample` directly to CLI output, manifests, or telemetry.
 */
export function scanSecrets(text, extraPatterns = []) {
  const body = String(text || '')
  const hits = []
  for (const { name, re, accept } of DEFAULT_DENY) {
    const rx = new RegExp(re.source, re.flags)
    let m
    while ((m = rx.exec(body)) !== null) {
      const sample = (m[1] || m[2] || m[0] || '').toString()
      if (typeof accept === 'function' && !accept(m)) continue
      if (rx.flags.includes('g') && PLACEHOLDER_RE.test(sample)) continue
      hits.push({ name, sample: sample.slice(0, 12) + '…' })
      if (hits.length >= 5) return hits
      if (!rx.global) break
    }
  }
  for (const src of extraPatterns) {
    try {
      if (new RegExp(src).test(body)) hits.push({ name: `custom:${src.slice(0, 24)}`, sample: '(match)' })
    } catch { /* an invalid user pattern must not break writes */ }
  }
  return hits
}

/**
 * Safe variant for CLI / bundle gates: returns rule categories only, never raw samples.
 */
export function scanSecretsRedacted(text, extraPatterns = []) {
  const seen = new Set()
  const out = []
  for (const hit of scanSecrets(text, extraPatterns)) {
    if (!seen.has(hit.name)) {
      seen.add(hit.name)
      out.push({ rule: hit.name })
    }
  }
  return out
}
