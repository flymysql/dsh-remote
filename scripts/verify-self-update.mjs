#!/usr/bin/env node
// verify-self-update.mjs — prove that THE PREVIOUS RELEASE'S UPDATER can bring
// an install forward to the CURRENT candidate without losing a single file.
//
// Why this gate exists (issue #126): the updater shipped in ≤0.8.91 installed
// only top-level `lib/*.js`. When 0.8.92 added `lib/posix-shell.cjs` and the
// `lib/tui/` directory, every auto-update to it produced a half-updated tree
// whose next boot died with ERR_MODULE_NOT_FOUND — and since the updater lives
// inside the plugin, those installs could never heal themselves. Running the
// REAL previous updater against the REAL candidate tarball exercises exactly
// that path, so a structurally incompatible release fails here, loudly,
// before publish — not on every user's machine.
//
// Usage:
//   node scripts/verify-self-update.mjs [--from <version>] [--tarball <file>]
//
// Default: npm latest plus the legacy updater baselines. An explicit --from
// runs only the selected version (including when called by the matrix below).
// the candidate is packed from the working tree with `npm pack`.
//
// Exit code 0 = the previous updater laid the candidate down completely (source
// AND the real package-local bundled dependency tree), every relative source
// import resolves, no stale managed file survives, and ssh2 actually loads from
// the candidate bundle in a fresh Node process. Rollback repeats the same audit.
//
// The audit proper is exported (auditAppliedTree) so its negative cases are
// unit-tested offline in test/verify-self-update.test.js — a gate that can
// never fail is worse than no gate.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isLocalNativeBuildArtifact } from '../lib/update.js'
import { releaseChannel } from './release-channel.mjs'

/**
 * Decide how to invoke the previous release's updater against a candidate.
 * Stable versions exercise the full online registry/SRI path; prerelease RCs
 * are deliberately rejected by the online updater (`lib/update.js:461`) and
 * therefore verify tree/bundle integrity via the explicit `tarballPath` path.
 */
export function selectUpdateInvocation(candidateVersion, tarballPath) {
  const { prerelease } = releaseChannel(candidateVersion)
  if (prerelease) {
    if (!tarballPath) throw new Error('Prerelease self-update verification requires a local tarballPath')
    return { mode: 'offline-rc', args: [candidateVersion, { tarballPath }] }
  }
  return { mode: 'online', args: [candidateVersion] }
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function fail(msg) {
  console.error(`SELF-UPDATE GATE: FAIL — ${msg}`)
  process.exit(1)
}

/**
 * Run npm cross-platform. Plain execFileSync('npm'|'npm.cmd') breaks twice on
 * Windows: the bare name misses the .cmd shim (ENOENT), and Node ≥18.20 refuses
 * to spawn .cmd without a shell (EINVAL, CVE-2024-27980). Going through
 * `cmd /d /s /c` with quoted args sidesteps both.
 */
function runNpm(args, opts) {
  const quoted = args.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
  if (process.platform === 'win32') {
    return execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...quoted], opts)
  }
  return execFileSync('npm', args, opts)
}

/** List regular files under dir, recursively, as POSIX-style relative paths. */
export function listFiles(dir, prefix = '') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

/** Relative specifiers referenced by a JS/CJS/MJS source (static + dynamic). */
export function relativeRefs(source) {
  const refs = new Set()
  for (const m of source.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
    refs.add(m[1].split(/[?#]/, 1)[0])
  }
  return [...refs]
}

/** Files owned by applyUpdate; README/config/state and host modules are not. */
const managedFile = (rel) => rel === 'package.json' || rel === 'cordis.patch.yml' || rel.startsWith('lib/') || rel.startsWith('node_modules/')

/** Text comparison basis for OUR source: CRLF (a Windows checkout) and LF (the
 * registry tarball) are equivalent. Bundled dependencies instead use exact bytes:
 * a stale ssh2 file must never hide behind line-ending normalization. */
const norm = (buf) => buf.toString('utf8').replace(/\r\n/g, '\n')

/**
 * Audit what an updater run actually achieved.
 * @param candidatePkgDir - extracted candidate `package/` dir (the truth).
 * @param installDir - the install the updater wrote to (the reality).
 * @param shippedFiles - relpaths (from candidatePkgDir) that had to land.
 * @returns {{missing: string[], mismatched: string[], unexpected: string[], unresolved: string[]}}
 *   missing     — files the updater never installed (the #126 signature);
 *   mismatched  — files present but materially different afterwards;
 *   unexpected  — stale managed files not shipped by the expected tree;
 *   unresolved  — relative imports in shipped sources whose target is absent.
 */
export function auditAppliedTree(candidatePkgDir, installDir, shippedFiles) {
  const missing = []
  const mismatched = []
  const unexpected = []
  const unresolved = []
  const expected = new Set(shippedFiles)
  for (const rel of shippedFiles) {
    const dest = path.join(installDir, rel)
    if (!existsSync(dest)) { missing.push(rel); continue }
    const before = readFileSync(path.join(candidatePkgDir, rel))
    const after = readFileSync(dest)
    const equal = rel.startsWith('node_modules/') ? before.equals(after) : norm(before) === norm(after)
    if (!equal) mismatched.push(rel)
  }
  for (const rel of listFiles(installDir).filter(managedFile)) {
    if (!expected.has(rel) && !isLocalNativeBuildArtifact(rel)) unexpected.push(rel)
  }
  for (const rel of shippedFiles.filter((f) => !f.startsWith('node_modules/') && /\.(js|cjs|mjs)$/.test(f))) {
    if (missing.includes(rel)) continue
    const src = readFileSync(path.join(installDir, rel), 'utf8')
    for (const ref of relativeRefs(src)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref))
      // Upstream probes this optional addon inside try/catch. We ship pure JS.
      if (rel === 'lib/vendor/ssh2/lib/protocol/crypto.js' && ref === './crypto/build/Release/sshcrypto.node') continue
      if (rel.startsWith('lib/vendor/ssh2/') && !path.extname(target) && existsSync(path.join(installDir, target + '.js'))) continue
      if (!existsSync(path.join(installDir, target))) unresolved.push(`${rel} -> ${ref}`)
    }
  }
  return { missing, mismatched, unexpected, unresolved }
}

function bundledNames(pkg) {
  const hasPrimary = Object.hasOwn(pkg || {}, 'bundleDependencies')
  const hasAlias = Object.hasOwn(pkg || {}, 'bundledDependencies')
  const raw = Array.isArray(pkg?.bundleDependencies)
    ? pkg.bundleDependencies
    : Array.isArray(pkg?.bundledDependencies)
      ? pkg.bundledDependencies
      : (hasPrimary || hasAlias) ? null : []
  if (!raw || raw.some((name) => typeof name !== 'string' || !name)) {
    throw new Error('bundleDependencies/bundledDependencies must be an array of package names')
  }
  return [...new Set(raw)].sort()
}

function manifestRoot(rel) {
  const parts = rel.split('/')
  let offset = 0
  let root = ''
  while (parts[offset] === 'node_modules') {
    const scoped = parts[offset + 1]?.startsWith('@')
    const consumed = scoped ? 3 : 2
    const name = parts.slice(offset + 1, offset + consumed).join('/')
    if (!name || parts.slice(offset, offset + consumed).some((part) => !part || part === '.' || part === '..')) return ''
    root += (root ? '/' : '') + 'node_modules/' + name
    offset += consumed
    if (offset === parts.length - 1 && parts[offset] === 'package.json') return root
    if (parts[offset] !== 'node_modules') return ''
  }
  return ''
}

function resolveBundle(parentRoot, name, manifests) {
  let base = parentRoot
  for (;;) {
    const candidate = (base ? base + '/' : '') + 'node_modules/' + name
    if (manifests.has(candidate)) return candidate
    if (!base) return ''
    const nested = base.lastIndexOf('/node_modules/')
    base = nested >= 0 ? base.slice(0, nested) : ''
  }
}

/**
 * Build the real-load plan from the shipped closure, not from a hard-coded
 * bundleDependencies spelling. Required packages with main are loaded; ssh2 is
 * always mandatory when declared/bundled. Optional native helpers are exercised
 * through ssh2 itself rather than requiring an unbuilt optional binary directly.
 */
export function bundleLoadTargets(pkgDir) {
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const names = bundledNames(pkg)
  if ((pkg.dependencies?.ssh2 || pkg.optionalDependencies?.ssh2) && !names.includes('ssh2')) {
    throw new Error('ssh2 is declared but absent from bundleDependencies/bundledDependencies')
  }
  const manifests = new Map()
  for (const rel of listFiles(pkgDir).filter((rel) => rel.startsWith('node_modules/') && rel.endsWith('/package.json'))) {
    const root = manifestRoot(rel)
    if (root) manifests.set(root, () => JSON.parse(readFileSync(path.join(pkgDir, rel), 'utf8')))
  }
  const closure = new Map()
  const queue = names.map((name) => ({ root: 'node_modules/' + name, required: true }))
  while (queue.length) {
    const { root, required } = queue.shift()
    const previous = closure.get(root)
    if (previous && (previous.required || !required)) continue
    const readManifest = manifests.get(root)
    if (!readManifest) throw new Error(`bundled manifest missing: ${root}/package.json`)
    const manifest = readManifest()
    const expectedName = root.slice(root.lastIndexOf('node_modules/') + 'node_modules/'.length)
    if (!manifest || manifest.name !== expectedName || typeof manifest.version !== 'string' || !manifest.version) {
      throw new Error(`invalid bundled manifest identity: ${root}/package.json`)
    }
    closure.set(root, { manifest, required })
    for (const [field, dependencyRequired] of [['dependencies', true], ['optionalDependencies', false]]) {
      for (const name of Object.keys(manifest[field] || {})) {
        const resolved = resolveBundle(root, name, manifests)
        if (resolved) queue.push({ root: resolved, required: required && dependencyRequired })
        else if (required && dependencyRequired) throw new Error(`required bundled dependency ${name} is missing below ${root}`)
      }
    }
  }
  const targets = []
  for (const [root, { manifest, required }] of closure) {
    if ((required && typeof manifest.main === 'string' && manifest.main) || manifest.name === 'ssh2') {
      targets.push({ name: manifest.name, root })
    }
  }
  return targets.sort((a, b) => a.root.localeCompare(b.root))
}

/**
 * Load a real bundle in a FRESH Node process, proving both resolution and
 * execution use the package-local tree rather than a cached or host ssh2.
 */
function verifyLoadedBundle(installDir, expectedPkgDir, target, label) {
  const { name, root: rootRel } = target
  const script = `
    import { createRequire } from 'node:module'
    import { readFileSync, realpathSync } from 'node:fs'
    import path from 'node:path'
    const [installDir, expectedPkgDir, name, rootRel] = process.argv.slice(1)
    const root = path.join(installDir, ...rootRel.split('/'))
    const expectedRoot = path.join(expectedPkgDir, ...rootRel.split('/'))
    const require = createRequire(path.join(installDir, 'package.json'))
    const resolved = rootRel === 'node_modules/ssh2' ? require.resolve(name) : require.resolve(root)
    const relative = path.relative(realpathSync(root), realpathSync(resolved))
    if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error(name + ' resolved outside its package-local bundle: ' + resolved)
    }
    require(resolved)
    const actual = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
    const expected = JSON.parse(readFileSync(path.join(expectedRoot, 'package.json'), 'utf8'))
    if (actual.name !== name || actual.version !== expected.version) {
      throw new Error('loaded bundle manifest mismatch: ' + actual.name + '@' + actual.version + ' != ' + expected.name + '@' + expected.version)
    }
    process.stdout.write(actual.version)
  `
  try {
    const version = execFileSync(process.execPath, ['--input-type=module', '-e', script, installDir, expectedPkgDir, name, rootRel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    console.log(`BUNDLED LOAD GATE: PASS — ${label} actually loads ${name}@${version.trim()} from the managed package-local tree`)
  } catch (error) {
    fail(`${label} could not load the expected ${name} bundle: ${(error && error.message) || error}`)
  }
}

// A successful require('ssh2') only proves the legacy bundle remains intact.
// Start a clean process and check the two actual plugin paths after each swap.
export function verifySshRuntime(installDir, expected) {
  const script = `
    import assert from 'node:assert/strict'
    import { createRequire } from 'node:module'
    import { pathToFileURL } from 'node:url'
    import path from 'node:path'
    const [dir, expected] = process.argv.slice(1)
    const require = createRequire(path.join(dir, 'package.json'))
    await import(pathToFileURL(path.join(dir, 'lib/pool.js')))
    const entry = require.resolve(expected + '/lib/index.js')
    assert.ok(require.cache[entry], 'native pool did not load ' + entry)
    const { loadSftpEngine } = await import(pathToFileURL(path.join(dir, 'lib/openssh.js')))
    assert.equal(loadSftpEngine(), require(expected + '/lib/protocol/SFTP.js').SFTP)
    if (expected !== 'ssh2') {
      assert.equal(require.cache[require.resolve('ssh2')], undefined, 'legacy ssh2 loaded')
    }
    process.stdout.write(require(expected + '/package.json').version)
  `
  return execFileSync(process.execPath, ['--input-type=module', '-e', script, installDir, expected], { encoding: 'utf8' })
}

async function main() {
  const candidateVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version
  console.log(`candidate version: ${candidateVersion}`)

  // ── 1. resolve the "previous" version users would be updating FROM ──────
  let fromVersion = arg('from')
  if (!fromVersion) {
    const res = await fetch('https://registry.npmjs.org/dsh-remote/latest', { headers: { accept: 'application/json' } })
    if (!res.ok) fail(`could not read the npm latest dist-tag (HTTP ${res.status})`)
    fromVersion = (await res.json()).version
  }
  if (fromVersion === candidateVersion) {
    console.log(`SELF-UPDATE GATE: SKIP — candidate ${candidateVersion} is already the published latest; nothing newer is being shipped`)
    return
  }
  console.log('updating from:   ' + fromVersion)

  // ── 2. pack the candidate exactly as publish would ──────────────────────
  let tgz = arg('tarball')
  const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-selfupdate-gate-'))
  try {
    if (!tgz) {
      const out = runNpm(['pack', '--ignore-scripts', '--pack-destination', scratch], { cwd: root, encoding: 'utf8' })
      tgz = path.join(scratch, out.trim().split('\n').pop())
    }
    console.log(`candidate pack:  ${path.basename(tgz)}`)

    // Test the very same tarball with each published updater generation.
    // Use a fresh process per install to isolate fetch interception and caches.
    if (!arg('from')) {
      for (const previous of ['1.0.1', '2.1.0', '2.1.1', '2.1.2', '2.2.1', '2.3.0']) {
        if (previous === fromVersion || previous === candidateVersion) continue
        execFileSync(process.execPath, [
          '--expose-internals', fileURLToPath(import.meta.url), '--from', previous, '--tarball', path.resolve(tgz),
        ], { stdio: 'inherit' })
      }
    }

    // Extract the candidate so we know the exact set of files that MUST land.
    const candDir = path.join(scratch, 'candidate')
    mkdirSync(candDir, { recursive: true })
    execFileSync('tar', ['-xzf', tgz, '-C', candDir])
    const candPkg = path.join(candDir, 'package')
    const candFiles = listFiles(candPkg).filter(managedFile)

    // ── 3. perform a REAL install of the previous release ─────────────────
    const prevHome = path.join(scratch, 'prev')
    mkdirSync(prevHome, { recursive: true })
    writeFileSync(path.join(prevHome, 'package.json'), JSON.stringify({ name: 'gate-sandbox', private: true }))
    runNpm(['install', `dsh-remote@${fromVersion}`, '--legacy-peer-deps', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: prevHome, stdio: 'pipe' })
    runNpm(['install', 'yaml@2.9.1', '@deepseek-ai/schemastery@3.19.0', 'iconv-lite@0.7.3', '--legacy-peer-deps=false', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: prevHome, stdio: 'pipe' })
    const prevDir = path.join(prevHome, 'node_modules', 'dsh-remote')
    if (!existsSync(path.join(prevDir, 'lib', 'update.js'))) fail(`previous install at ${prevDir} has no lib/update.js`)
    console.log(`previous copy:   installed at ${prevDir}`)
    const previousFiles = listFiles(prevDir).filter(managedFile)
    const previousSnapshot = path.join(scratch, 'previous-snapshot')
    for (const rel of previousFiles) {
      const dest = path.join(previousSnapshot, rel)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, readFileSync(path.join(prevDir, rel)))
    }

    // ── 4. drive the PREVIOUS release's own updater onto the candidate ────
    // Feed the local candidate tarball by patching global fetch BEFORE the old
    // updater module is imported: its `options.fetchImpl || fetch` resolves the
    // global binding at call time, so this reaches even releases that predate
    // the fetchImpl seam.
    const sri = (buf) => 'sha512-' + createHash('sha512').update(buf).digest('base64')
    const metadata = (buf) => new Response(JSON.stringify({ dist: { integrity: sri(buf) } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })

    const tgzBuf = readFileSync(tgz)
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      // The candidate is not published yet, so its registry metadata cannot
      // exist. Return the same SRI shape npm serves, computed over the exact
      // candidate bytes; rollback metadata is handled below with old bytes.
      if (u.endsWith('/' + candidateVersion)) return metadata(tgzBuf)
      if (u.endsWith('.tgz')) {
        return new Response(tgzBuf, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
      }
      return realFetch(url, init)
    }
    const oldUpdater = await import(pathToFileURL(path.join(prevDir, 'lib', 'update.js')).href)
    if (typeof oldUpdater.applyUpdate !== 'function') fail('previous updater exposes no applyUpdate()')
    const invocation = selectUpdateInvocation(candidateVersion, tgz)
    if (invocation.mode === 'offline-rc') {
      console.log('SELF-UPDATE GATE: RC offline mode (tarballPath) — verifies staged tree/rollback only; stable releases must pass online mode')
    }
    const install = () => oldUpdater.applyUpdate(...invocation.args)
    const hot = previousFiles.includes('lib/vendor/ssh2/lib/index.js')
    const result = hot
      ? await (await import('./verify-ssh-hot-reload.mjs')).verifyHotSsh(realpathSync(prevDir), install)
      : await install()
    if (hot) console.log('HOT SSH GATE: PASS — same-process upgrade and native SSH/SFTP reconnect from ' + fromVersion)
    console.log(`updater says:    mode=${invocation.mode} ok=${result?.ok} changed=${result?.changed?.length ?? '?'} file(s)`)

    const verifyEntry = async (file, label) => {
      const mod = await import(pathToFileURL(file).href + '?release-gate=' + fromVersion + '-' + label + '-' + Date.now())
      if (mod.name !== 'dsh-remote' || typeof mod.apply !== 'function') fail(`entry ${label} does not expose the dsh-remote plugin`)
    }
    // Old 0.8.x updaters may write a partial tree. Load the real entry first:
    // the new guard must self-heal, then the tree audit proves it recovered.
    await verifyEntry(path.join(prevDir, 'lib', 'index.js'), 'candidate-index')
    await verifyEntry(path.join(prevDir, 'lib', 'boot.js'), 'candidate-boot')
    console.log('UPGRADE ENTRY GATE: PASS — candidate entries import after self-heal if required')

    // ── 5. audit the resulting tree ───────────────────────────────────────
    const { missing, mismatched, unexpected, unresolved } = auditAppliedTree(candPkg, prevDir, candFiles)
    if (missing.length) fail(`the previous updater NEVER INSTALLED ${missing.length} file(s):\n  - ${missing.join('\n  - ')}\n(this is exactly the #126 half-updated tree)`)
    if (mismatched.length) fail(`content mismatch after update:\n  - ${mismatched.join('\n  - ')}`)
    if (unexpected.length) fail(`stale managed files survived update:\n  - ${unexpected.join('\n  - ')}`)
    if (unresolved.length) fail(`imports pointing at files the update did not install:\n  - ${unresolved.join('\n  - ')}`)

    const sshVersion = verifySshRuntime(prevDir, './lib/vendor/ssh2')
    if (sshVersion !== '2.0.0') fail('unexpected SSH runtime ' + sshVersion)
    console.log('SSH RUNTIME: native and OpenSSH SFTP loaded ssh2@' + sshVersion)
    const bundledCount = candFiles.filter((rel) => rel.startsWith('node_modules/')).length
    console.log(`checked ${candFiles.length} managed files (${bundledCount} bundled), all present and consistent; all relative source imports resolve`)
    for (const target of bundleLoadTargets(candPkg)) {
      verifyLoadedBundle(prevDir, candPkg, target, 'candidate')
    }
    // The candidate must also permit an explicit rollback, preserving the
    // previous release's complete source AND bundled dependency trees.
    const previousTar = await realFetch(`https://registry.npmjs.org/dsh-remote/-/dsh-remote-${fromVersion}.tgz`)
    if (!previousTar.ok) fail(`cannot read rollback artifact (HTTP ${previousTar.status})`)
    const previousBytes = Buffer.from(await previousTar.arrayBuffer())
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (u.endsWith('/' + fromVersion)) return metadata(previousBytes)
      return u.endsWith('.tgz') ? new Response(previousBytes, { status: 200 }) : realFetch(url, init)
    }
    const candidateUpdater = await import(pathToFileURL(path.join(prevDir, 'lib', 'update.js')).href + '?rollback=' + Date.now())
    const rolledBack = await candidateUpdater.applyUpdate(fromVersion)
    if (!rolledBack?.ok) fail('candidate updater refused rollback')
    const rollbackAudit = auditAppliedTree(previousSnapshot, prevDir, previousFiles)
    if (Object.values(rollbackAudit).some((items) => items.length)) fail(`rollback tree incomplete: ${JSON.stringify(rollbackAudit)}`)
    globalThis.fetch = realFetch
    for (const target of bundleLoadTargets(previousSnapshot)) {
      verifyLoadedBundle(prevDir, previousSnapshot, target, 'rollback')
    }
    await verifyEntry(path.join(prevDir, 'lib', 'index.js'), 'rollback-index')
    if (previousFiles.includes('lib/pool.js') && previousFiles.includes('lib/openssh.js')) {
      const source = previousFiles.includes('lib/vendor/ssh2/package.json') ? './lib/vendor/ssh2' : 'ssh2'
      console.log('ROLLBACK SSH RUNTIME: ' + verifySshRuntime(prevDir, source))
    }
    const rollbackBundleCount = previousFiles.filter((rel) => rel.startsWith('node_modules/')).length
    console.log(`ROLLBACK GATE: PASS — restored ${fromVersion}, ${previousFiles.length} managed files (${rollbackBundleCount} bundled) consistent and old entry imports`)
    console.log('SELF-UPDATE GATE: PASS')
  } finally {
    try { rmSync(scratch, { recursive: true, force: true }) } catch {}
  }
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain && !process.execArgv.includes('--expose-internals')) {
  // Expose the loader cache to the isolated gate, never to the product.
  execFileSync(process.execPath, ['--expose-internals', ...process.argv.slice(1)], { stdio: 'inherit' })
} else if (isMain) {
  main().catch((err) => {
    console.error(`SELF-UPDATE GATE: ERROR — ${(err && err.message) || err}`)
    process.exit(1)
  })
}
