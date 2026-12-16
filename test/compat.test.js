// DSH 插件兼容性闸门。
//
// DSH 的 evaluatePluginCompatibility() 优先读取 engines.dsh；缺失时才逐
// 一检查 @deepseek-ai/dsh* peers，并始终使用 includePrerelease:true。
// 0.1/0.2 保留已验证的跨线区间；从 0.3.0-rc.1 起使用无上界的前向范围：
// 后续 rc、稳定版乃至更高主版本都由 DSH 自动放行，不再逐版本追加白名单。
// 版本闸门只回答“是否允许尝试加载”，真实 API 的兼容性仍由运行时代码与测试约束。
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
  // caret 在 0.x 上锁小版本线，必然打死另一条线。
  const offenders = dshPeers()
    .filter(([, range]) => String(range).trim().startsWith('^'))
    .map(([name, range]) => `${name}: ${range}`)
  assert.deepEqual(offenders, [], `DSH peer ranges must not use a caret (it locks to one 0.x minor line and drops the other):\n  ${offenders.join('\n  ')}`)
})

test('DSH peers keep legacy lower bounds and end with an open-ended 0.3+ range', () => {
  for (const [name, range] of dshPeers()) {
    assert.match(String(range), />=/, `${name} must state a lower bound (${range})`)
    assert.ok(String(range).trim().endsWith('>=0.3.0-rc.1'), `${name} must remain open for future DSH 0.3+ releases (${range})`)
  }
})

test('the declared ranges admit every DSH line we claim to support', () => {
  if (!semver) return
  // 下界按声明本身的历史最小值取：client 侧三个 peer 的旧下界是 0.1.2-rc.1。
  const lines = ['0.1.2-rc.1', '0.1.5-rc.2', '0.1.7-rc.2', '0.2.0-rc.1', '0.2.0-rc.2', '0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0', '0.3.1', '0.4.0-rc.1', '0.4.0', '1.0.0-rc.1', '1.0.0']
  const broken = []
  for (const rt of lines) {
    for (const [name, range] of dshPeers()) {
      if (!semver.satisfies(rt, range, { includePrerelease: true })) broken.push(`${name}: ${range} does not admit dsh ${rt}`)
    }
  }
  assert.deepEqual(broken, [], `DSH would skip this bundle:\n  ${broken.join('\n  ')}`)
})

test('each peer lower bound still admits the exact version it originally targeted', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    const lower = String(range).match(/>=\s*([^\s<]+)/)?.[1]
    assert.ok(lower, `${name} must have a parseable lower bound (${range})`)
    assert.ok(semver.satisfies(lower, range, { includePrerelease: true }), `${name}: lower bound ${lower} must satisfy its own range ${range}`)
  }
})

test('DSH 0.3+ is open-ended so new rc, stable and later major releases load without a manifest edit', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    for (const version of ['0.3.0-rc.4', '0.3.0-rc.99', '0.3.0', '0.3.1', '0.4.0-rc.1', '0.4.0', '1.0.0-alpha.1', '1.0.0', '2.0.0-rc.1']) {
      assert.ok(semver.satisfies(version, range, { includePrerelease: true }), `${name} blocks future DSH ${version} even though DSH uses includePrerelease`)
    }
  }
})

test('legacy 0.1/0.2 support stays explicit and does not silently admit unknown legacy releases', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    for (const version of ['0.1.2-rc.1', '0.1.5-rc.2', '0.1.7-rc.2', '0.2.0-rc.1', '0.2.0-rc.2', '0.2.3-alpha.4', '0.3.0-rc.1']) {
      assert.ok(semver.satisfies(version, range, { includePrerelease: true }), `${name} blocks legacy ${version} on the DSH loader`)
    }
    for (const includePrerelease of [false, true]) {
      for (const version of ['0.2.3-alpha.5', '0.2.3-rc.1', '0.2.3']) {
        assert.equal(semver.satisfies(version, range, { includePrerelease }), false, `${name} must not admit unverified legacy ${version}`)
      }
    }
  }
})

test('npm default prerelease rules are narrower than the DSH loader on later minor prereleases', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    for (const version of ['0.3.0-rc.4', '0.3.0', '0.4.0', '1.0.0']) assert.ok(semver.satisfies(version, range), `${name} blocks npm install with ${version}`)
    for (const version of ['0.4.0-rc.1', '1.0.0-rc.1']) {
      assert.equal(semver.satisfies(version, range), false, 'npm default semver excludes a prerelease whose major.minor.patch has no prerelease comparator')
      assert.ok(semver.satisfies(version, range, { includePrerelease: true }), 'DSH includePrerelease must accept the same future prerelease')
    }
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
  assert.ok(semver.satisfies('4.2.0', range)) // 0.3.0-rc.1 hosts run cordis 4.2.0
  assert.ok(semver.satisfies('4.2.1', range)) // 0.3.0-rc.3 hosts run cordis 4.2.1
})

test('lockfile root manifest has the same compatibility declarations', () => {
  const lock = JSON.parse(readFileSync(path.join(here, '..', 'package-lock.json'), 'utf8'))
  assert.deepEqual(lock.packages?.['']?.peerDependencies, pkg.peerDependencies)
  assert.deepEqual(lock.packages?.['']?.engines, pkg.engines)
})

test('the real DSH app-boot gate accepts this manifest now and for future versions', { skip: !process.env.IT_DSH_MODULES }, async () => {
  const require = createRequire(path.join(path.resolve(process.env.IT_DSH_MODULES), '__compat__.cjs'))
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  assert.equal(boot.getDshRuntimeVersion(), require('@deepseek-ai/dsh/package.json').version)
  assert.equal(boot.evaluatePluginCompatibility(pkg), undefined)
  // engines.dsh is authoritative even if a peer is deliberately made incompatible.
  const engineOnly = { ...pkg, peerDependencies: { '@deepseek-ai/dsh-tools': '0.1.0' } }
  assert.equal(boot.evaluatePluginCompatibility(engineOnly), undefined)
  for (const version of ['0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0', '0.4.0-rc.1', '0.4.0', '1.0.0-rc.1', '2.0.0-rc.1']) {
    assert.equal(boot.evaluatePluginCompatibility(pkg, {}, version), undefined, `future DSH ${version} must pass the real gate without an allowlist edit`)
  }
  assert.ok(boot.evaluatePluginCompatibility(pkg, {}, '0.2.3-alpha.5'), 'unverified legacy alpha stays outside the declared legacy range')
})
