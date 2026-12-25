// Issue #580 — the legacy settings-icon fallback kept detached nodes forever.
//
// On a DSH without the icon seat the plugin watches the settings dialog and tags
// its nav button. React replaces those buttons on every settings open/close, so
// the `marked` set grew by one detached node per cycle and was never pruned
// until the listener itself was disposed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function legacySettingsIcon() {')
const end = source.indexOf('    // dsh-remote-fix4: identity, not alias')

/** A DOM just real enough for the observer: buttons that can leave the document. */
function fakeDom() {
  const observers = []
  const buttons = []
  const removed = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this) }
    observe(target, options) { this.target = target; this.options = options }
    disconnect() { this.disconnected = true }
    fire() { this.callback() }
  }
  const makeButton = (label) => {
    const button = {
      textContent: label,
      isConnected: true,
      attributes: new Set(),
      setAttribute(name, value) { this.attributes.add(name + '=' + value) },
      removeAttribute(name) { this.attributes.delete(name + '=true'); removed.push(this) },
      querySelector: (selector) => (selector === 'svg' ? { tag: 'svg' } : null),
    }
    buttons.push(button)
    return button
  }
  const document = {
    body: { tag: 'body' },
    // A real querySelectorAll never returns nodes outside the document.
    querySelectorAll: () => buttons.filter((button) => button.isConnected),
  }
  return {
    document, MutationObserver: FakeMutationObserver, observers, buttons, removed, makeButton,
    mark: (label) => makeButton(label),
    observer: () => observers[observers.length - 1],
  }
}

const load = (dom, nativeSettingsIcon = false) => new Function(
  'document', 'MutationObserver', 'tr', 'nativeSettingsIcon',
  source.slice(start, end) + '\nreturn legacySettingsIcon',
)(dom.document, dom.MutationObserver, (key) => (key === 'settings.pageTitle' ? '远程工作区' : key), nativeSettingsIcon)

test('an unmounted settings button is dropped instead of being held forever', () => {
  const dom = fakeDom()
  const legacySettingsIcon = load(dom)
  const dispose = legacySettingsIcon.call(null)
  const observer = dom.observer()
  assert.ok(observer, 'the fallback installs a MutationObserver')
  assert.equal(dom.observer().disconnected, false)

  const first = dom.mark('远程工作区')
  observer.fire()
  assert.ok(first.attributes.has('data-rw-settings-legacy-icon=true'), 'the settings nav button is marked')

  // Close the settings page: React removes the button from the document.
  first.isConnected = false
  observer.fire()
  const second = dom.mark('远程工作区')
  observer.fire()
  assert.ok(second.attributes.has('data-rw-settings-legacy-icon=true'), 'the reopened page is marked again')

  dispose()
  assert.equal(dom.observer().disconnected, true, 'dispose stops watching')
  assert.ok(dom.removed.includes(second), 'the live button is cleaned up on dispose')
  assert.equal(dom.removed.includes(first), false,
    'the detached button must have been pruned, not still referenced by the fallback')
})

test('the cleanup only ever touches buttons that are still in the document', () => {
  const dom = fakeDom()
  const dispose = load(dom)()
  const observer = dom.observer()
  const closed = []
  for (let cycle = 0; cycle < 5; cycle++) {
    const button = dom.mark('远程工作区')
    observer.fire()
    button.isConnected = false
    closed.push(button)
    observer.fire()
  }
  dispose()
  for (const button of closed) {
    assert.equal(dom.removed.includes(button), false, 'a closed settings page leaves no reference behind')
  }
})
