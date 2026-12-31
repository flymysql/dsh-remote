import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// The worker removes the build copy on exit. Keep a small, redacted account
// of the disposable fixture in the test log before the after-hook removes HOME.
function ctestEvidence({ home, state = join(home, '.dsh-remote-studio') }) {
  const safe = value => String(value).split(home).join('<fixture>')
    .replace(/(?:\b(?:authorization|[\w-]*(?:password|token|secret|api[_-]?key))\s*[:=]\s*)[^\r\n]*/gi, '[redacted]')
    .replaceAll('do-not-forward', '[redacted]').slice(-4096)
  const read = (dir, name) => {
    try {
      const path = join(dir, name)
      const stat = lstatSync(path)
      return stat.isFile() && stat.size <= 65536 ? readFileSync(path, 'utf8') : ''
    } catch { return '' }
  }
  const jobs = []
  for (const scope of existsSync(state) ? readdirSync(state) : []) {
    const root = join(state, scope, 'jobs')
    if (!existsSync(root)) continue
    for (const id of readdirSync(root).sort()) {
      const dir = join(root, id)
      if (!lstatSync(dir).isDirectory()) continue
      const progress = read(dir, 'progress')
      const receipt = {}
      try {
        const json = JSON.parse(progress)
        for (const k of ['status', 'exitCode', 'heartbeat', 'started', 'tests', 'bytes', 'truncated', 'error']) {
          if (json[k] !== undefined) receipt[k] = k === 'error' ? safe(json[k]) : json[k]
        }
      } catch { receipt.unreadable = true }
      jobs.push({ id, ...receipt, failure: safe(read(dir, 'failure')), output: safe(read(dir, 'output')) })
    }
  }
  const versions = Object.fromEntries(['cmake', 'ctest', 'make', 'python3'].map(bin => [bin,
    spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 2000 }).stdout?.split('\n')[0]]))
  return { platform: process.platform, arch: process.arch, versions, jobs }
}

export async function checkRealFixture(t, fixture, check) {
  try {
    await check(fixture)
  } catch (error) {
    try {
      t.diagnostic('CTest fixture failure ' + JSON.stringify(ctestEvidence(fixture)))
    } catch (diagnosticError) {
      t.diagnostic('Could not collect CTest evidence (' + (diagnosticError.code || 'invalid fixture') + ')')
    }
    throw error
  }
}
