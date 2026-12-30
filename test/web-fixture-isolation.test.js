import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { test } from 'node:test'

test('server-side Web fixtures cannot register the checkout as a second browser client', () => {
  // DSH discovers the client from each server plugin's nearest package. If a
  // fixture inherits our package it can shadow the installed candidate and
  // hot-reload a running search whenever the developer saves lib/client.js.
  const fixtures = new URL('../scripts/manual/fixtures/', import.meta.url)
  const plugins = readdirSync(fixtures).filter(name => name.endsWith('-plugin.mjs'))
  assert.ok(plugins.includes('search-workspace-plugin.mjs'))
  for (const name of plugins) {
    const manifest = JSON.parse(readFileSync(findPackageJSON(new URL(name, fixtures)), 'utf8'))
    assert.equal(manifest.name, 'dsh-remote-e2e-fixtures', name)
    assert.equal(manifest.private, true, name)
    assert.equal(manifest.exports?.['./client'], undefined, name)
    assert.equal(manifest.dsh?.client, undefined, name)
  }
})
