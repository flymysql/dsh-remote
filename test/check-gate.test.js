import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('check.mjs actually inspects defineTool, routes in main.js, and object schemas', () => {
  const out = execFileSync(process.execPath, [path.join(repoRoot, 'check.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  const tools = /tool-name lint:\s*(\d+)\s+defineTool/.exec(out)
  assert.ok(tools && Number(tools[1]) > 0, `expected >0 defineTool checks, got:\n${out}`)
  const routes = /route-prefix lint:\s*(\d+)\s+route/.exec(out)
  assert.ok(routes && Number(routes[1]) >= 40, `expected >=40 routes including main.js, got:\n${out}`)
  assert.match(out, /object-schema lint:\s*[1-9]\d*\s+type:'object'/)
  assert.match(out, /check\.mjs OK/)
})
