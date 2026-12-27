// Keep release candidates off npm's stable latest channel, and isolate
// plugin tags (`vX.Y.Z`) from independent CLI tags (`cli-vX.Y.Z` / `unidock-vX.Y.Z`).
import semver from 'semver'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const PLUGIN_TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/
const CLI_TAG_RE = /^(?:cli|unidock)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/

export function releaseChannel(version) {
  if (typeof version !== 'string' || !/^\d/.test(version) || version.trim() !== version || !semver.valid(version)) throw new Error('Expected an exact package SemVer')
  const prerelease = semver.prerelease(version) !== null
  return { npmTag: prerelease ? 'next' : 'latest', prerelease }
}

/**
 * Classify a git tag into either the `dsh-remote` plugin channel or the
 * standalone `unidock` CLI channel. Returns `null` for unrelated/malformed tags.
 */
export function classifyReleaseTag(tag) {
  if (typeof tag !== 'string' || !tag || tag.trim() !== tag) return null
  const pluginMatch = PLUGIN_TAG_RE.exec(tag)
  if (pluginMatch && semver.valid(pluginMatch[1])) {
    const version = pluginMatch[1]
    return { kind: 'plugin', tag, version, ...releaseChannel(version) }
  }
  const cliMatch = CLI_TAG_RE.exec(tag)
  if (cliMatch && semver.valid(cliMatch[1])) {
    const version = cliMatch[1]
    return { kind: 'cli', tag, version, ...releaseChannel(version) }
  }
  return null
}

/**
 * Filter a raw git tag list to a single release channel (`plugin` or `cli`)
 * and sort descending by SemVer so prereleases never outrank stable releases.
 */
export function filterReleaseTags(tags, kind = 'plugin') {
  if (kind !== 'plugin' && kind !== 'cli') throw new Error(`Unsupported release tag kind: ${kind}`)
  const matched = []
  for (const tag of tags || []) {
    const info = classifyReleaseTag(tag)
    if (info && info.kind === kind) matched.push(info)
  }
  matched.sort((a, b) => semver.rcompare(a.version, b.version) || a.tag.localeCompare(b.tag))
  return matched
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const plan = releaseChannel(process.argv[2])
  for (const [key, value] of Object.entries(plan)) console.log(`${key}=${value}`)
}
