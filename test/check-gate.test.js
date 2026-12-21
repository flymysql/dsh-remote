import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const runGate = () =>
  execFileSync(process.execPath, [path.join(repoRoot, 'check.mjs')], { cwd: repoRoot, encoding: 'utf8' })

test('check.mjs actually inspects command names, defineTool, routes in main.js, and object schemas', () => {
  const out = runGate()
  const commands = /command-name lint:\s*(\d+)\s+literal definition\(s\)\s*\+\s*(\d+)\s+constant/.exec(out)
  assert.ok(commands, 'expected a command-name count, got:\n' + out)
  // Registration moved into registerCommandDefinitions(ctx, [{ name: ... }]) and
  // the scanner kept reporting green while checking ZERO definitions (#427's
  // failure mode, one refactor later). Pin the real count, not just '> 0'.
  assert.ok(Number(commands[1]) >= 3, 'expected >=3 literal command definitions, got ' + commands[1] + ':\n' + out)
  assert.ok(Number(commands[2]) >= 2, 'expected >=2 exported constants, got ' + commands[2] + ':\n' + out)
  const tools = /tool-name lint:\s*(\d+)\s+defineTool/.exec(out)
  assert.ok(tools && Number(tools[1]) > 0, 'expected >0 defineTool checks, got:\n' + out)
  const routes = /route-prefix lint:\s*(\d+)\s+route/.exec(out)
  assert.ok(routes && Number(routes[1]) >= 40, 'expected >=40 routes including main.js, got:\n' + out)
  assert.match(out, /object-schema lint:\s*[1-9]\d*\s+type:'object'/)
  assert.match(out, /check\.mjs OK/)
})

test('the command-name gate fails on a dotted name, not just on syntax', () => {
  // The exact historical break (v0.6.1): a slash command named 'remote.forget-key'
  // failed the host's /^[a-z][a-z0-9_-]*$/ check and took the whole DSH tree down.
  const source = path.join(repoRoot, 'lib', 'main.js')
  const backup = mkdtempSync(path.join(tmpdir(), 'dsh-check-gate-'))
  const original = execFileSync('cat', [source], { encoding: 'utf8' })
  try {
    writeFileSync(source, original.replace("name: 'remote-ignore'", "name: 'remote.ignore'"))
    assert.throws(() => runGate(), (error) => {
      const out = String(error.stdout || '')
      assert.match(out, /command name 'remote\.ignore' must match/)
      return true
    })
  } finally {
    writeFileSync(source, original)
    rmSync(backup, { recursive: true, force: true })
  }
})
