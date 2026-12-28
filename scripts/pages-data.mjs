// Always use main's site and code. The data branch is only a store for two JSON blobs.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ref = 'refs/heads/chore/pages-data-snapshot'
const files = ['docs/data/stats.json', 'docs/data/history.json']
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
let parent
if (git('ls-remote', '--refs', 'origin', ref)) {
  git('fetch', '--no-tags', '--depth=1', 'origin', ref)
  parent = git('rev-parse', 'FETCH_HEAD')
  for (const file of files) {
    const raw = git('show', parent + ':' + file)
    const data = JSON.parse(raw)
    if (file.endsWith('history.json') ? !Array.isArray(data) : !data?.generatedAt) {
      throw new Error('Invalid snapshot in ' + file)
    }
    writeFileSync(file, raw + '\n')
  }
}

if (process.argv.includes('--refresh')) {
  execFileSync(process.execPath, ['scripts/snapshot-stats.mjs'], { stdio: 'inherit' })
  // Keep main's index untouched, even on initial creation. A concurrent writer
  // makes the push fail rather than overwriting its history.
  const temp = mkdtempSync(join(tmpdir(), 'pages-index-'))
  try {
    process.env.GIT_INDEX_FILE = join(temp, 'index')
    git('read-tree', parent || '--empty')
    git('add', '--', ...files)
    const tree = git('write-tree')
    if (!parent || tree !== git('rev-parse', parent + '^{tree}')) {
      const commit = git('-c', 'user.name=github-actions[bot]',
        '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit-tree', tree, ...(parent ? ['-p', parent] : []),
        '-m', 'chore(pages): refresh usage stats snapshot')
      git('push', 'origin', commit + ':' + ref)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
