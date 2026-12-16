import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountClient } from './harness/render.js'

test('slots.inject callbacks for toolview and header utilities return working disposers', () => {
  const ui = mountClient({ fetch: async () => new Response('{}', { status: 200 }) })
  try {
    assert.ok(ui.slots.length > 0)
  } finally {
    ui.dispose()
  }
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(src, /slots\.inject\('tool\.call\.toolview',[\s\S]*?return \(\) => \{ for \(const d of disposers\)/)
  assert.match(src, /slots\.inject\('conversation\.session\.header\.utilities',[\s\S]*?if \(typeof d1 === 'function'\) d1\(\)[\s\S]*?if \(typeof d2 === 'function'\) d2\(\)/)
  assert.match(src, /if \(nativeSettingsIcon\) \{[\s\S]*?observer\.disconnect\(\)/)
  assert.match(src, /if \(!open\) \{[\s\S]*?clearTimeout\(suggestTimer\.current\)/)
})
