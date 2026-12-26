// Issue #647: TUI status field disposes previous registration before setField,
// provider.resolvePath() awaits refresh() on cold cache, and scene blocks input while busy.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#647: applyStatusField disposes previous handle before calling setField', () => {
  const src = readFileSync(new URL('../lib/tui/index.js', import.meta.url), 'utf8')
  const start = src.indexOf('const applyStatusField =')
  const end = src.indexOf('const isSubagentSession =', start)
  assert.ok(start > 0 && end > start)
  const body = src.slice(start, end)
  assert.ok(body.indexOf('if (statusFieldDispose)') < body.indexOf('statusService.setField('))
})

test('#647: provider.resolvePath awaits refresh() when machine cache is cold', () => {
  const src = readFileSync(new URL('../lib/tui/provider.js', import.meta.url), 'utf8')
  const start = src.indexOf('const resolvePath = async')
  const end = src.indexOf('return {', start)
  assert.ok(start > 0 && end > start)
  const body = src.slice(start, end)
  assert.ok(body.includes('await refresh()'))
})

test('#647: scene guards runOp and useInput with busyRef', () => {
  const src = readFileSync(new URL('../lib/tui/scene.js', import.meta.url), 'utf8')
  assert.ok(src.includes('const busyRef = useRef(false)'))
  assert.ok(src.includes('if (busyRef.current) return undefined'))
  assert.ok(src.includes('if (busyRef.current) return'))
})
