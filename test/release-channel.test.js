import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyReleaseTag, filterReleaseTags, releaseChannel } from '../scripts/release-channel.mjs'
import { selectTagsToCheck } from '../scripts/check-releases.mjs'

test('release candidates and betas never replace stable latest', () => {
  for (const version of ['1.0.0-rc.1', '1.0.0-beta.2', '2.0.0-0']) assert.deepEqual(releaseChannel(version), { npmTag: 'next', prerelease: true })
  for (const version of ['0.8.94', '1.0.0', '2.1.3+build.4']) assert.deepEqual(releaseChannel(version), { npmTag: 'latest', prerelease: false })
})

test('release channel requires an exact version rather than an npm range or tag', () => {
  for (const invalid of ['', 'latest', '^1.0.0', 'v1.0.0', '../1.0.0', '1.0', null]) assert.throws(() => releaseChannel(invalid))
})

test('classifyReleaseTag isolates dsh-remote plugin tags from unidock CLI tags', () => {
  assert.deepEqual(classifyReleaseTag('v2.2.0'), {
    kind: 'plugin', tag: 'v2.2.0', version: '2.2.0', npmTag: 'latest', prerelease: false,
  })
  assert.deepEqual(classifyReleaseTag('v2.2.0-rc.1'), {
    kind: 'plugin', tag: 'v2.2.0-rc.1', version: '2.2.0-rc.1', npmTag: 'next', prerelease: true,
  })
  assert.deepEqual(classifyReleaseTag('cli-v0.1.0'), {
    kind: 'cli', tag: 'cli-v0.1.0', version: '0.1.0', npmTag: 'latest', prerelease: false,
  })
  assert.deepEqual(classifyReleaseTag('unidock-v0.1.0-rc.1'), {
    kind: 'cli', tag: 'unidock-v0.1.0-rc.1', version: '0.1.0-rc.1', npmTag: 'next', prerelease: true,
  })
  for (const bad of ['', 'v2.2', 'release-2.2.0', ' v2.2.0', 'cli-v0.1', null]) {
    assert.equal(classifyReleaseTag(bad), null)
  }
})

test('filterReleaseTags and selectTagsToCheck never mix plugin and CLI tags and sort SemVer descending', () => {
  const mixed = [
    'v2.1.2', 'v2.2.0-rc.1', 'v2.2.0', 'v2.1.2^{}',
    'cli-v0.1.0', 'unidock-v0.2.0-rc.1', 'unidock-v0.2.0',
    'archive-note',
  ]
  assert.deepEqual(
    filterReleaseTags(mixed, 'plugin').map((t) => t.tag),
    ['v2.2.0', 'v2.2.0-rc.1', 'v2.1.2'],
  )
  assert.deepEqual(
    selectTagsToCheck(mixed, { kind: 'cli', limit: 10 }).map((t) => t.tag),
    ['unidock-v0.2.0', 'unidock-v0.2.0-rc.1', 'cli-v0.1.0'],
  )
  assert.throws(() => filterReleaseTags(mixed, 'unknown'))
})
