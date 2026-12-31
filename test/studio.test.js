import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, symlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fixture, posix } from './harness/studio-workspace.js'

test('studio: real SSH net diff includes shell edits, skips ignored files and refuses conflicting undo', posix, async t => {
  const { root, file, run, binding } = await fixture(t)
  writeFileSync(join(root, '.gitignore'), '*.bin\n')
  const a = await run('checkpoint')
  await binding.pool.exec("cd '" + root + "' && printf 'changed\\n' > example.c && printf hi > 'test 新.txt' && touch ignored.bin")
  const b = await run('checkpoint')
  const range = { before: a.id, after: b.id }
  const result = await run('delta', range)
  assert.deepEqual(result.changes.map(f => f.path), ['example.c', 'test 新.txt'])
  assert.equal(result.changes[0].removed, 2)
  assert.equal(result.changes[0].added, 1)
  assert.equal((await run('history', {}, 'other')).snapshots.length, 0)
  const stamp = await run('watch', { paths: ['example.c'] })
  writeFileSync(file, 'outside\n')
  assert.notDeepEqual((await run('watch', { paths: ['example.c'] })).revisions, stamp.revisions)
  await assert.rejects(run('undo', range), /Changed since checkpoint/)
  assert.ok(existsSync(join(root, 'test 新.txt')))
  await run('undo', { ...range, paths: ['test 新.txt'] })
  assert.equal(existsSync(join(root, 'test 新.txt')), false)
  assert.equal(readFileSync(file, 'utf8'), 'outside\n')
  writeFileSync(file, 'changed\n')
  await run('undo', { ...range, paths: ['example.c'] })
  assert.match(readFileSync(file, 'utf8'), /return sum/)
  symlinkSync(root, join(root, 'link'))
  for (const path of ['link/example.c', '../outside', '/absolute', '.git/config']) await assert.rejects(run('watch', { paths: [path] }))
})

test('studio: stage reviewed hunk, reject stale tree, commit, isolate checkout, merge and remove', posix, async t => {
  const { file, run, root, git } = await fixture(t)
  const path = 'example.c'
  writeFileSync(file, 'int changed;\n')
  const { revision } = await run('hunks', { path })
  await assert.rejects(run('stageHunk', { revision: 'old', path, index: 0 }))
  await run('stageHunk', { revision, path, index: 0 })
  const staged = await run('staged')
  await assert.rejects(run('commit', { message: 'test', revision: 'stale' }))
  await run('commit', { message: 'test', revision: staged.revision })
  const { path: other, ref } = await run('treeCreate', { name: 'parallel' })
  writeFileSync(join(other, path), 'int isolated;\n')
  assert.equal(readFileSync(file,'utf8'), 'int changed;\n')
  await assert.rejects(run('treeRemove', { name: 'parallel' }), /local files/)
  git('-C', other, 'commit', '-am', 'worker')
  await assert.rejects(run('treeRemove', { name: 'parallel' }))
  await run('merge', { ref })
  await run('treeRemove', { name: 'parallel' })
  assert.equal(readFileSync(join(root,path),'utf8'), 'int isolated;\n')
  assert.equal((await run('trees')).trees.length, 0)
})

test('studio: clangd answers definition, hover and diagnostics on the SSH host', {
  ...posix, skip: posix.skip || !process.env.IT_STUDIO,
}, async t => {
  const { run } = await fixture(t)
  const query = method => run('language', { path: 'example.c', line: 2, column: 22, method })
  assert.equal((await query('definition')).links[0].line, 1)
  assert.match((await query('hover')).output, /sum/)
  assert.ok(Array.isArray((await query('diagnostics')).links))
  const rename = { path: 'example.c', line: 2, column: 22, method: 'rename', symbol: 'calculate' }
  const preview = await run('language', rename)
  assert.deepEqual(preview.paths, ['example.c'])
  await assert.rejects(run('language',{...rename,apply:true,revision:'stale'}))
  await run('language',{...rename,apply:true,revision:preview.revision})
  assert.match((await query('hover')).output, /calculate/)
})

test('studio: reverting one hunk leaves the other net changes in place', posix, async t => {
  const { run, file } = await fixture(t)
  const middle = Array.from({length: 20}, (_, i) => 'line' + i + '\n').join('')
  writeFileSync(file, 'before\n' + middle + 'before\n')
  const before = (await run('checkpoint')).id
  writeFileSync(file, 'after\n' + middle + 'after\n')
  const after = (await run('checkpoint')).id
  assert.equal((await run('delta', { before, after })).changes[0].hunks, 2)
  await run('undo', { before, after, paths: ['example.c'], hunk: 1 })
  assert.equal(readFileSync(file, 'utf8'), 'after\n' + middle + 'before\n')
})

test('studio: Python and TypeScript servers navigate definitions on the disposable SSH host', {
  ...posix, skip: !process.env.IT_STUDIO_LANGUAGES,
}, async t => {
  const { run, root } = await fixture(t)
  for (const [path, program] of [
    ['example.py', 'def calculate(): return 42\ncalculate()\n'],
    ['example.ts', 'function calculate(){return 42}\ncalculate()\n'],
  ]) {
    writeFileSync(join(root, path), program)
    const answer = await run('language', { path, line: 2, column: 3, method: 'definition' })
    assert.equal(answer.links[0]?.line, 1, answer.output)
  }
})

test('studio: run a tiny debug build to a source breakpoint, inspect locals and the stack', {
  ...posix, skip: !process.env.IT_STUDIO_DEBUG,
}, async t => {
  const { run, root, file } = await fixture(t)
  writeFileSync(file, 'int main() {\n  int result = 42;\n  return result;\n}\n')
  execFileSync('cc',['-O0','-g','example.c','-o','program'],{cwd:root})
  const { output } = await run('debug', { program:'program',path:'example.c',line:3,steps:0 })
  assert.match(output, /result = 42/)
})

test('studio: real conflict sides and merge continuation, branch management and stash', posix, async t => {
  const { run, file, git } = await fixture(t)
  const path = 'example.c', ref = 'change'
  await run('newBranch',{ref})
  writeFileSync(file,'other\n')
  git('commit','-am','other')
  await run('switch',{ref:'main'})
  writeFileSync(file,'mine\n')
  await run('stash',{message:'save'})
  await run('stashPop',{index:0})
  git('commit','-am','mine')
  await assert.rejects(run('merge',{ref}))
  assert.deepEqual((await run('refs')).conflicts,[path])
  const sides = (await run('conflict',{path})).stages
  assert.equal(sides['2'],'mine\n')
  assert.equal(sides['3'],'other\n')
  await run('theirs',{path})
  await run('stage',{path})
  await run('mergeContinue')
  await run('deleteBranch',{ref})
  assert.equal(readFileSync(file,'utf8'),'other\n')
  await assert.rejects(run('switch',{ref:'--help'}))
})
