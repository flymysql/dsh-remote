// Issue #531: Regression guards for the four lib/client.js UI interaction bugs:
//  1) PromptDialog does not attach a duplicate document keydown listener when
//     host Modal is present and ignores IME composition / defaultPrevented.
//  2) DirPicker.goUp() replaces level 0 (`loadLevels(machineId, par, 0)`).
//  3) fwdAction() returns the apiRaw() Promise chain for fwdSwitchAndStart().
//  4) RemoteExplorerTabOwned tracks latest expanded paths in a ref and writes
//     [] directly on onCollapseAll instead of looping over stale props.tab.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientSource = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'client.js'),
  'utf8',
)

test('PromptDialog skips document keydown listener when Modal is present and guards IME composition', () => {
  const start = clientSource.indexOf('function PromptDialog(props)')
  assert.ok(start >= 0)
  const block = clientSource.slice(start, start + 2200)
  assert.match(block, /if \(Modal\) return undefined/, 'must skip document listener when Modal handles keyboard events')
  assert.match(block, /if \(e\.defaultPrevented \|\| e\.isComposing\) return/, 'fallback key handler must guard isComposing and defaultPrevented')
  assert.match(block, /e\.stopPropagation\(\); submit\(\)/, 'Modal Enter capture must stop propagation')
})

test('DirPicker.goUp() replaces level 0 instead of appending at index 1', () => {
  const start = clientSource.indexOf('const goUp = () =>')
  assert.ok(start >= 0)
  const block = clientSource.slice(start, start + 500)
  assert.match(block, /if \(par\) loadLevels\(machineId, par, 0\)/)
  assert.doesNotMatch(block, /loadLevels\(machineId, par, 1\)/)
})

test('fwdAction() returns its apiRaw promise so fwdSwitchAndStart awaits it', () => {
  const start = clientSource.indexOf('const fwdAction = (action, id, extra) =>')
  assert.ok(start >= 0)
  const block = clientSource.slice(start, start + 600)
  assert.match(block, /return apiRaw\('POST', '\/dsh-remote\/forwards'/)
})

test('RemoteExplorerTabOwned accumulates synchronous toggles and writes [] on collapseAll without stale props.tab', () => {
  const start = clientSource.indexOf('function RemoteExplorerTabOwned(props)')
  assert.ok(start >= 0)
  const block = clientSource.slice(start, start + 2400)
  assert.match(block, /let currentExpanded = expanded/)
  assert.match(block, /writeTabExpanded\(props\.ctx, props\.tab, \[\]\)/)
  assert.match(block, /toggleTabExpanded\(props\.ctx, props\.tab, path, currentExpanded\)/)
  assert.doesNotMatch(block, /for \(const p of expanded\) toggleTabExpanded/)
})
