// Issue #580 — switching the narrow-screen pane tore the IDE dock down.
//
// The dock effect positions the real conversation and right-panel nodes over the
// IDE's seat elements, and its cleanup restores a collapsed panel with
// `controller.toggleExpanded()`. It had `mobilePane` and `sizes.narrow` in its
// dependency list, so every 文件/编辑器/会话 switch (and every width crossing the
// breakpoint) disposed the docks, collapsed the panel, and re-ran the effect to
// expand it again — a visible remount per click. Neither value is read inside the
// effect: the seats move and the existing ResizeObserver follows them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const start = source.indexOf('      React.useEffect(() => {\n        if (!active || !editorSeat.current || !chatSeat.current) return')
const repositionMarker = '      // Reposition the already-mounted docks immediately'
const repositionStart = source.indexOf(repositionMarker)
const end = source.indexOf('      if (!active) return null')
const effect = source.slice(start, repositionStart)
const repositionEffect = source.slice(repositionStart, end)

test('the dock effect is found where the test expects it', () => {
  assert.ok(start > 0 && repositionStart > start && end > repositionStart, 'the dock and reposition effects must stay identifiable')
  assert.ok(effect.includes('remoteIdeDock'), 'this is the dock effect')
})

test('re-running the effect is destructive, so pane/breakpoint must not be deps', () => {
  // The cleanup collapses the panel again: every dependency change is a visible
  // collapse+expand of the editor, not a reposition.
  assert.match(effect, /if \(!wasExpanded && controller\.mounted\?\.getSnapshot\?\.\(\) === sessionId && controller\.isExpanded\?\.\(\)\) controller\.toggleExpanded\?\.\(\)/, 'the cleanup restores the collapsed state')

  const deps = /}, (\[[^\]]*\])\)\s*$/.exec(effect.trim())
  assert.ok(deps, 'the effect declares a dependency array')
  const names = deps[1].replace(/[\[\]]/g, '').split(',').map((name) => name.trim()).filter(Boolean)
  assert.deepEqual(names, ['active', 'sessionId', 'controller'],
    'the effect depends only on what it actually reads')
})

test('the effect body never reads the pane or the breakpoint', () => {
  assert.equal(/mobilePane/.test(effect), false, 'mobilePane is not used by the dock effect')
  assert.equal(/sizes\.narrow/.test(effect), false, 'sizes.narrow is not used by the dock effect')
  // ...and the movement it does need is already followed without a re-run.
  assert.match(effect, /new ResizeObserver\(schedule\)/, 'seat movement is observed')
  assert.match(effect, /observer\?\.observe\(editorSeat\.current\); observer\?\.observe\(chatSeat\.current\)/, 'both seats are observed')
})

test('a lightweight reposition effect updates seats on narrow pane/breakpoint changes without remounting docks', () => {
  assert.match(repositionEffect, /repositionRef\.current\?\.\(\)/, 'reposition effect invokes update via ref')
  assert.match(repositionEffect, /\[active, sessionId, mobilePane, sizes\.narrow\]/, 'reposition effect tracks narrow pane and breakpoint')
  assert.equal(/remoteIdeDock|toggleExpanded/.test(repositionEffect), false, 'reposition effect never recreates docks or toggles expansion')
})
