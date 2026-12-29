import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { connect, packager, sandbox } from './fixture.js'

test('D: offline tarball and standalone CLI without a repository or DSH', { timeout: 60000 }, async t => {
  const ctx = sandbox(t)
  const out = path.join(ctx.cwd, 'standalone')
  const built = JSON.parse(await ctx.run(['--out', out, '--verify'], 0, packager))
  assert.ok(built.verified && existsSync(built.tarball))
  const pkg = JSON.parse(readFileSync(path.join(out, 'package.json')))
  assert.deepEqual(pkg.dependencies, { yaml: '^2.9.1' })
  assert.equal(pkg.peerDependencies, undefined)
  assert.doesNotMatch(
    JSON.stringify({ dependencies: pkg.dependencies, optionalDependencies: pkg.optionalDependencies, bundleDependencies: pkg.bundleDependencies }),
    /@deepseek-ai|dsh-remote/,
  )
  assert.deepEqual(readdirSync(path.join(out, 'node_modules')), ['yaml'])
  const standalone = path.join(out, pkg.bin.unidock)
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(await ctx.run(['--version'], 0, standalone), version)
  assert.match(await ctx.run(['doctor'], 0, standalone), /Team sessions: 0/)
  const { call } = await connect(t, ctx, standalone)
  assert.deepEqual(await call('team_list'), { sessions: [] })
  assert.ok((await call('team_drivers')).drivers.some(driver => driver.host === 'codex'))
})
