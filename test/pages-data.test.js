import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('Pages restores JSON only and appends snapshots without writing main', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-pages-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  const git = (...args) => run('git', ...args)
  const put = (file, data) => writeFileSync(join(cwd, file), data)
  const script = fileURLToPath(new URL('../scripts/pages-data.mjs', import.meta.url))
  const ref = 'refs/heads/chore/pages-data-snapshot'
  git('init', '-b', 'main')
  git('init', '--bare', 'remote.git')
  git('remote', 'add', 'origin', join(cwd, 'remote.git'))
  mkdirSync(join(cwd, 'docs/data'), { recursive: true })
  mkdirSync(join(cwd, 'scripts'))
  put('docs/data/history.json', '[]')
  put('docs/data/stats.json', '{}')
  put('docs/index.html', 'main')
  put('scripts/snapshot-stats.mjs', `
    import { readFileSync, writeFileSync } from 'node:fs'
    import { execFileSync } from 'node:child_process'
    const file = 'docs/data/history.json'
    const history = JSON.parse(readFileSync(file))
    history.push(history.length)
    writeFileSync(file, JSON.stringify(history))
    writeFileSync('docs/data/stats.json', JSON.stringify({ generatedAt: history.length }))
    if (history.length === 3) {
      const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim()
      const other = git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
        'commit-tree', 'HEAD^{tree}', '-p', 'FETCH_HEAD', '-m', 'other writer')
      git('push', 'origin', other + ':${ref}')
    }
  `)
  git('add', 'docs', 'scripts')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'site')
  git('push', 'origin', 'main')
  const main = git('ls-remote', 'origin', 'refs/heads/main')
  run(process.execPath, script, '--refresh')
  const first = git('--git-dir=remote.git', 'rev-parse', ref)
  assert.equal(git('--git-dir=remote.git', 'ls-tree', '-r', '--name-only', ref).replaceAll('\r', ''), 'docs/data/history.json\ndocs/data/stats.json')
  put('docs/data/history.json', '[]')
  run(process.execPath, script, '--refresh')
  assert.equal(git('--git-dir=remote.git', 'rev-parse', ref + '^'), first)
  put('docs/data/stats.json', '{}')
  run(process.execPath, script)
  assert.equal(JSON.parse(readFileSync(join(cwd, 'docs/data/stats.json'))).generatedAt, 2)
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'docs/data/history.json'))), [0, 1])
  assert.throws(() => run(process.execPath, script, '--refresh'), /git push/)
  assert.equal(git('--git-dir=remote.git', 'log', '-1', '--format=%s', ref), 'other writer')
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main'), main)
  assert.equal(git('diff', '--cached', '--name-only'), '')
})
