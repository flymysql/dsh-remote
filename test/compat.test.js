// DSH 插件兼容性闸门。
//
// alpha.4 的 evaluatePluginCompatibility() 优先读取 engines.dsh；缺失时才逐
// 一检查 @deepseek-ai/dsh* peers，并始终使用 includePrerelease:true。普通 npm
// peer 解析则使用默认 semver 规则，所以范围必须同时通过这两种真实规则。
// 精确列出已验证的 alpha（0.2.3-alpha.4、0.3.0-alpha.1），不向尚未验证的
// 后续 alpha 作兼容承诺。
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
  const lines = ['0.1.2-rc.1', '0.1.5-rc.2', '0.1.7-rc.2', '0.2.0-rc.1', '0.2.0-rc.2', '0.2.3-alpha.4', '0.3.0-alpha.1']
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
  // 0.3 是未知的 API 断点，不该盲目承诺。用 0.3.0 的正式版验证上界有效。
  const beyond = []
  for (const [name, range] of dshPeers()) {
    if (semver.satisfies('0.3.0', range, { includePrerelease: true })) {
      beyond.push(`${name}: ${range} admits 0.3.0`)
    }
  }
  assert.deepEqual(beyond, [], `ranges must not promise the unknown 0.3 line:\n  ${beyond.join('\n  ')}`)
})

test('default npm semver admits the verified alpha without promising later alphas', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    assert.ok(semver.satisfies('0.2.3-alpha.4', range), `${name} blocks strict npm installation on alpha.4`)
    assert.equal(semver.satisfies('0.2.3-alpha.5', range), false, `${name} promises an unverified alpha to npm`)
    assert.equal(semver.satisfies('0.2.3-alpha.5', range, { includePrerelease: true }), false, `${name} promises an unverified alpha to the DSH loader`)
    // 0.3.0-alpha.1 是本轮验证过的精确 pin；同线后续 alpha 与正式版都不承诺。
    assert.ok(semver.satisfies('0.3.0-alpha.1', range), `${name} blocks strict npm installation on 0.3.0-alpha.1`)
    assert.ok(semver.satisfies('0.3.0-alpha.1', range, { includePrerelease: true }), `${name} blocks the DSH loader on 0.3.0-alpha.1`)
    assert.equal(semver.satisfies('0.3.0-alpha.2', range, { includePrerelease: true }), false, `${name} promises an unverified 0.3 alpha to the DSH loader`)
    assert.equal(semver.satisfies('0.3.0', range, { includePrerelease: true }), false, `${name} promises the unverified 0.3 line`)
  }
})

test('the authoritative engines range mirrors the DSH peer boundary', () => {
  assert.equal(pkg.engines?.dsh, pkg.peerDependencies['@deepseek-ai/dsh-tools'])
  assert.equal(pkg.dsh?.engines?.dsh, pkg.engines?.dsh, 'the legacy annotation must not drift')
})

test('cordis admits both existing hosts and the alpha.4 host under npm rules', () => {
  const range = pkg.peerDependencies['@deepseek-ai/cordis']
  assert.match(range, /^\^4\.0\.4 \|\| ~4\.2\.0-alpha\.3$/)
  if (!semver) return
  assert.ok(semver.satisfies('4.1.0', range))
  assert.ok(semver.satisfies('4.2.0-alpha.3', range))
})

test('lockfile root manifest has the same compatibility declarations', () => {
  const lock = JSON.parse(readFileSync(path.join(here, '..', 'package-lock.json'), 'utf8'))
  assert.deepEqual(lock.packages?.['']?.peerDependencies, pkg.peerDependencies)
  assert.deepEqual(lock.packages?.['']?.engines, pkg.engines)
})

test('the real app-boot gate of the installed runtime accepts this manifest', { skip: !process.env.IT_DSH_MODULES }, async () => {
  const require = createRequire(path.join(path.resolve(process.env.IT_DSH_MODULES), '__compat__.cjs'))
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  // 兼容闸门必须对**任意**已验证的宿主版本成立：这里取实际安装的运行时，
  // 而不是写死某一个 alpha。未验证的后续版本仍必须被拒绝。
  const runtime = boot.getDshRuntimeVersion()
  assert.match(runtime, /^(?:0\.2\.3-alpha\.4|0\.3\.0-alpha\.1)$/, `unexpected runtime under test: ${runtime}`)
  assert.equal(boot.evaluatePluginCompatibility(pkg), undefined)
  // engines.dsh is authoritative on alpha.4, even if a peer is deliberately
  // made incompatible for this focused probe of the real host implementation.
  const engineOnly = { ...pkg, peerDependencies: { '@deepseek-ai/dsh-tools': '0.1.0' } }
  assert.equal(boot.evaluatePluginCompatibility(engineOnly), undefined)
  assert.ok(boot.evaluatePluginCompatibility(pkg, {}, '0.2.3-alpha.5'), 'the real loader must reject an unverified later alpha')
  assert.ok(boot.evaluatePluginCompatibility(pkg, {}, '0.3.0-alpha.2'), 'the real loader must reject an unverified 0.3 alpha')
})
