// DSH 插件兼容性闸门。
//
// alpha.4 的 evaluatePluginCompatibility() 优先读取 engines.dsh；缺失时才逐
// 一检查 @deepseek-ai/dsh* peers，并始终使用 includePrerelease:true。普通 npm
// peer 解析则使用默认 semver 规则，所以范围必须同时通过这两种真实规则。
// 精确列出已验证的预发布版本，不向尚未验证的后续 alpha/rc/正式版作兼容承诺。
//
// 跨线开区间用于保留既有 0.1/0.2 用户：0.x caret 会锁住一个 minor 线。
// Cordis 不参与 DSH gate，但仍参与 npm peer 解析；其 alpha 范围与稳定 caret
// 取并集，避免 npm 为插件和 alpha.4 宿主选出互相冲突的 Cordis 版本。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'))
const verifiedPrereleases = ['0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.1-alpha.1']
const unverifiedVersions = ['0.2.3-alpha.5', '0.3.0-rc.6', '0.3.0', '0.4.0-rc.3', '0.4.0', '0.4.1-alpha.2', '0.4.1']

// semver 只作为 devDependency 存在；装不到就跳过（不让 CI 因缺依赖而红）。
let semver
try {
  semver = createRequire(import.meta.url)('semver')
} catch {
  semver = undefined
}

/** DSH 兼容性检查真正会看的 peer 名字。 */
function isDshPeer(name) {
  return name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')
}

/** 本仓库声明的 DSH peer 列表。 */
function dshPeers() {
  return Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => isDshPeer(name))
}

test('every DSH peer uses a cross-line range, never a single-line caret', () => {
  // 这是本文件最重要的一条：caret 在 0.x 上锁小版本线，必然打死另一条线。
  const offenders = dshPeers()
    .filter(([, range]) => String(range).trim().startsWith('^'))
    .map(([name, range]) => `${name}: ${range}`)
  assert.deepEqual(
    offenders,
    [],
    `DSH peer ranges must not use a caret (it locks to one 0.x minor line and drops the other):\n  ${offenders.join('\n  ')}`,
  )
})

test('DSH peers are cross-line ranges with a lower bound and an upper cap', () => {
  for (const [name, range] of dshPeers()) {
    assert.match(String(range), />=/, `${name} must state a lower bound (${range})`)
    assert.match(String(range), /</, `${name} must state an upper cap (${range})`)
  }
})

test('the declared ranges admit every DSH line we claim to support', () => {
  if (!semver) return
  // 两条线都必须被容纳：0.1 线（含当前大量存量安装）与 0.2 线（现 npm latest）。
  //
  // 下界按**声明本身**的最小值取，而不是拿一个统一数字去套所有 peer：
  // client 侧的三个 peer 历史下界是 0.1.2-rc.1（不是 0.1.0-rc.6），
  // 用同一个下界断言会把这条本来就正确的差异误判为失败。
  const lines = ['0.1.2-rc.1', '0.1.5-rc.2', '0.1.7-rc.2', '0.2.0-rc.1', '0.2.0-rc.2', ...verifiedPrereleases]
  const broken = []
  for (const rt of lines) {
    for (const [name, range] of dshPeers()) {
      if (!semver.satisfies(rt, range, { includePrerelease: true })) {
        broken.push(`${name}: ${range} does not admit dsh ${rt}`)
      }
    }
  }
  assert.deepEqual(broken, [], `DSH would skip this bundle:\n  ${broken.join('\n  ')}`)
})

test('each peer lower bound still admits the exact version it originally targeted', () => {
  if (!semver) return
  // 每条 peer 的下界都来自它自己的原始 caret，扩成开区间后必须仍然包含它
  // —— 否则等于在修 0.2 的同时悄悄抬高了 0.1 的门槛。
  for (const [name, range] of dshPeers()) {
    const lower = String(range).match(/>=\s*([^\s<]+)/)?.[1]
    assert.ok(lower, `${name} must have a parseable lower bound (${range})`)
    assert.ok(
      semver.satisfies(lower, range, { includePrerelease: true }),
      `${name}: lower bound ${lower} must satisfy its own range ${range}`,
    )
  }
})

test('the ranges stop before the next unknown line', () => {
  if (!semver) return
  // 对单个 rc 的支持不应放行尚未验证的 0.3.0 正式版。
  const beyond = []
  for (const [name, range] of dshPeers()) {
    if (semver.satisfies('0.3.0', range, { includePrerelease: true })) {
      beyond.push(`${name}: ${range} admits 0.3.0`)
    }
  }
  assert.deepEqual(beyond, [], `ranges must not promise the unverified stable 0.3.0:\n  ${beyond.join('\n  ')}`)
})

test('npm and the DSH loader admit only the verified prereleases above the legacy range', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    for (const includePrerelease of [false, true]) {
      const source = includePrerelease ? 'DSH' : 'npm'
      for (const version of verifiedPrereleases) {
        assert.ok(semver.satisfies(version, range, { includePrerelease }), `${name} blocks ${version} on ${source}`)
      }
      for (const version of unverifiedVersions) {
        assert.equal(semver.satisfies(version, range, { includePrerelease }), false, `${name} admits ${version} on ${source}`)
      }
    }
  }
})

test('the authoritative engines range mirrors the DSH peer boundary', () => {
  assert.equal(pkg.engines?.dsh, pkg.peerDependencies['@deepseek-ai/dsh-tools'])
  assert.equal(pkg.dsh?.engines?.dsh, pkg.engines?.dsh, 'the legacy annotation must not drift')
})

test('cordis admits the supported host versions under npm rules', () => {
  const range = pkg.peerDependencies['@deepseek-ai/cordis']
  assert.equal(range, '^4.0.4 || ~4.2.0-alpha.3 || ~4.2.2-alpha.3 || 4.3.1-alpha.1')
  if (!semver) return
  assert.ok(semver.satisfies('4.1.0', range))
  assert.ok(semver.satisfies('4.2.0-alpha.3', range))
  assert.ok(semver.satisfies('4.2.0', range)) // 0.3.0-rc.1 hosts run cordis 4.2.0
  assert.ok(semver.satisfies('4.2.1', range)) // 0.3.0-rc.3 and rc.4 hosts run cordis 4.2.1
  assert.ok(semver.satisfies('4.2.2-alpha.3', range)) // 0.4.0-alpha.1 hosts run cordis 4.2.2-alpha.3
  assert.ok(semver.satisfies('4.2.2-alpha.4', range)) // DSH 0.4.0-alpha.2 and alpha.3
  assert.ok(semver.satisfies('4.2.2', range))
  assert.ok(semver.satisfies('4.3.0', range)) // 0.4.0-rc.1 and rc.2
  assert.ok(semver.satisfies('4.3.1-alpha.1', range))
  assert.equal(semver.satisfies('4.3.1-alpha.2', range), false)
})

test('lockfile root manifest has the same compatibility declarations', () => {
  const lock = JSON.parse(readFileSync(path.join(here, '..', 'package-lock.json'), 'utf8'))
  assert.deepEqual(lock.packages?.['']?.peerDependencies, pkg.peerDependencies)
  assert.deepEqual(lock.packages?.['']?.engines, pkg.engines)
})

test('the real DSH app-boot gate accepts this manifest', { skip: !process.env.IT_DSH_MODULES }, async () => {
  const require = createRequire(path.join(path.resolve(process.env.IT_DSH_MODULES), '__compat__.cjs'))
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  assert.equal(boot.getDshRuntimeVersion(), require('@deepseek-ai/dsh/package.json').version)
  assert.equal(boot.evaluatePluginCompatibility(pkg), undefined)
  // #461: the host checks the installed artifact, which can lag behind main.
  const installed = require('dsh-remote/package.json')
  assert.equal(installed.version, pkg.version)
  assert.equal(boot.evaluatePluginCompatibility(installed), undefined)
  // engines.dsh is authoritative on alpha.4, even if a peer is deliberately
  // made incompatible for this focused probe of the real host implementation.
  const engineOnly = { ...pkg, peerDependencies: { '@deepseek-ai/dsh-tools': '0.1.0' } }
  assert.equal(boot.evaluatePluginCompatibility(engineOnly), undefined)
  for (const version of verifiedPrereleases) {
    assert.equal(boot.evaluatePluginCompatibility(pkg, {}, version), undefined, `loader blocks ${version}`)
  }
  for (const version of unverifiedVersions) {
    assert.ok(boot.evaluatePluginCompatibility(pkg, {}, version), `loader admits ${version}`)
  }
})
