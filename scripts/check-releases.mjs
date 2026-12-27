#!/usr/bin/env node
// 发布完整性检查：确认每个已推送的 tag 都有对应的 GitHub Release，
// 且 npm 上该版本确实可下载。
//
// 为什么需要它：0.8.19 之后的多个版本只打了 tag、没建 Release，
// 一直到 #43 那轮才被发现——中间 7 个版本的 Release 页是空的。
// tag 与 Release 是两件事：用户从 Release 页判断"要不要升级"，而 npm 上的
// 版本、GitHub 上的 Release、以及代码里的 tag 三者会各自漂移。
//
// 用法（需 gh 已登录，且能访问 npm registry）：
//   node scripts/check-releases.mjs            # 只查最近 15 个 tag
//   node scripts/check-releases.mjs --all      # 查全部
//   node scripts/check-releases.mjs --json
//
// 退出码：全部齐全 0；有缺失 1（便于挂进 CI 或发布后手工跑）。

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { filterReleaseTags } from './release-channel.mjs'

const REPO = 'flymysql/dsh-remote'
const PACKAGES = { plugin: 'dsh-remote', cli: 'unidock' }

/** 跑一个命令并返回 stdout（失败返回空串）。 */
function run(cmd, cmdArgs) {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

/**
 * Select tags belonging to a single release track (`plugin` or `cli`),
 * ensuring standalone `unidock` CLI tags never contaminate `dsh-remote`
 * plugin release checks (and vice versa).
 */
export function selectTagsToCheck(rawTags, { kind = 'plugin', limit = 15 } = {}) {
  const clean = (rawTags || [])
    .map((t) => String(t || '').trim())
    .filter((t) => t && !t.endsWith('^{}'))
  return filterReleaseTags(clean, kind).slice(0, limit)
}

async function npmHas(pkg, version) {
  const url = `https://registry.npmjs.org/${pkg}/-/${pkg}-${version}.tgz`
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) })
    return res.ok
  } catch {
    return false
  }
}

async function main() {
  const args = process.argv.slice(2)
  const wantJson = args.includes('--json')
  const all = args.includes('--all')
  const kindIdx = args.indexOf('--kind')
  const kind = kindIdx >= 0 ? args[kindIdx + 1] : 'plugin'
  const pkg = PACKAGES[kind]
  if (!pkg) {
    console.error(`unsupported --kind "${kind}" (expected plugin or cli)`)
    process.exit(1)
  }
  const LIMIT = all ? 200 : 15

  const rawTags = run('git', ['ls-remote', '--tags', 'origin'])
    .split('\n')
    .map((l) => (l.split('refs/tags/')[1] || '').trim())
  const selected = selectTagsToCheck(rawTags, { kind, limit: LIMIT })

  if (!selected.length) {
    console.error(`no ${kind} tags found (run from the repo, with a reachable origin)`)
    process.exit(1)
  }

  const releases = kind === 'plugin'
    ? new Set(
      run('gh', ['release', 'list', '--repo', REPO, '--limit', '200', '--json', 'tagName', '--jq', '.[].tagName'])
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    : null

  const rows = []
  for (const item of selected) {
    rows.push({
      tag: item.tag,
      version: item.version,
      kind: item.kind,
      release: releases ? releases.has(item.tag) : null,
      npm: await npmHas(pkg, item.version),
    })
  }

  const missingRelease = releases ? rows.filter((r) => !r.release) : []
  const missingNpm = rows.filter((r) => !r.npm)

  if (wantJson) {
    console.log(JSON.stringify({ kind, package: pkg, checked: rows.length, rows, missingRelease, missingNpm }, null, 2))
  } else {
    for (const r of rows) {
      const relMark = r.release === null ? 'n/a-cli   ' : (r.release ? 'release   ' : 'NO-RELEASE')
      const marks = `${relMark}  ${r.npm ? 'npm' : 'NO-NPM'}`
      console.log(`  ${r.tag.padEnd(16)} ${marks}`)
    }
    console.log(`\nchecked ${rows.length} ${kind} tag(s) for ${pkg}${all ? '' : ' (use --all for every tag)'}`)
    if (missingRelease.length) console.log(`  missing GitHub Release: ${missingRelease.map((r) => r.tag).join(', ')}`)
    if (missingNpm.length) console.log(`  not on npm:             ${missingNpm.map((r) => r.tag).join(', ')}`)
    if (!missingRelease.length && !missingNpm.length) console.log(`  all ${kind} tags verified ✔`)
  }

  process.exit(missingRelease.length || missingNpm.length ? 1 : 0)
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) main()
