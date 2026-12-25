// Issue #579 — `matchGlob` compiled the glob into a RegExp (`*` → `[^/]*`,
// `**` → `.*`). Every `*` became a quantifier, so a query made of a few `*a`
// fragments followed by a suffix that cannot match made the regex engine
// enumerate every way of splitting the input between those quantifiers:
// exponential backtracking on the Node.js main thread, which blocks every
// other request the plugin serves (workspace search calls this per entry).
//
// The replacement walks the pattern while tracking the text offsets its prefix
// can end at. The tests below pin BOTH halves of that promise: the timing (the
// old code needed ~5s for the pattern used here) and the matching semantics,
// which must stay identical to the RegExp translation it replaces.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchGlob } from '../lib/search.js'

/** The RegExp translation the new matcher replaces — the semantic reference. */
function referenceMatch(name, glob) {
  let re = ''
  let i = 0
  const g = String(glob || '')
  while (i < g.length) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') { re += '.*'; i += 2; continue }
      re += '[^/]*'; i++; continue
    }
    if (c === '?') { re += '[^/]'; i++; continue }
    if ('\\^$+{}[]()|.'.includes(c)) re += '\\' + c
    else re += c
    i++
  }
  return new RegExp('^' + re + '$').test(String(name))
}

test('a pathological glob cannot burn exponential backtracking', () => {
  // 16 `[^/]*a` quantifiers, each of which can swallow any number of the 32
  // 'a' characters before failing on the mandatory trailing 'b'.
  const glob = '*a'.repeat(16) + 'b'
  const name = 'a'.repeat(32)
  const started = performance.now()
  assert.equal(matchGlob(name, glob), false)
  const elapsed = performance.now() - started
  // The old RegExp path measured ~5.3s for this exact pair. The bound is loose
  // on purpose (slow CI machines) but far below the exponential blow-up.
  assert.ok(elapsed < 500, `matchGlob took ${elapsed.toFixed(1)}ms on a ReDoS glob`)
})

test('glob tokens keep their documented meaning', () => {
  assert.equal(matchGlob('a.ts', '*.ts'), true)
  assert.equal(matchGlob('a.js', '*.ts'), false)
  assert.equal(matchGlob('x', '?'), true)
  assert.equal(matchGlob('xy', '?'), false)
  assert.equal(matchGlob('a/b', '*'), false, 'a single * never crosses /')
  assert.equal(matchGlob('a/b', '**'), true, '** does cross /')
  assert.equal(matchGlob('src/a/b.ts', '**/*.ts'), true)
  assert.equal(matchGlob('src/a/b.ts', '*.ts'), false)
  assert.equal(matchGlob('', '*'), true)
  assert.equal(matchGlob('', '?'), false)
  assert.equal(matchGlob('', ''), true)
  assert.equal(matchGlob('a', ''), false)
  assert.equal(matchGlob('a.b', 'a.b'), true)
  assert.equal(matchGlob('axb', 'a.b'), false, 'a dot is literal, not a wildcard')
  assert.equal(matchGlob('[abc]', '[abc]'), true, 'brackets stay literal (no character classes)')
  assert.equal(matchGlob('b', '[abc]'), false)
  assert.equal(matchGlob('a\nb', '**'), false, "keeps the old '.' quirk: ** does not match a newline")
})

/** Every sequence of up to `maxLength` items from `alphabet`. */
function sequences(alphabet, maxLength) {
  const out = [[]]
  for (let length = 1; length <= maxLength; length++) {
    const grow = prefix => {
      if (prefix.length === length) { out.push(prefix); return }
      for (const item of alphabet) grow([...prefix, item])
    }
    grow([])
  }
  return out
}

test('the matcher is identical to the RegExp translation it replaces', () => {
  const globTokens = ['a', 'b', '*', '**', '?', '/', '.']
  const nameChars = ['a', 'b', '/', '.']
  let checked = 0
  for (const tokens of sequences(globTokens, 3)) {
    const glob = tokens.join('')
    for (const chars of sequences(nameChars, 2)) {
      const name = chars.join('')
      assert.equal(matchGlob(name, glob), referenceMatch(name, glob),
        `glob ${JSON.stringify(glob)} vs name ${JSON.stringify(name)}`)
      checked++
    }
  }
  assert.ok(checked >= 5000, `only ${checked} glob/name pairs were compared`)
})
