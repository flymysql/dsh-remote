import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Exercise the actual classic client helpers without exporting a production
// test API or depending on Chromium. The two slices are the pure persistence /
// geometry adapter boundaries, separate from the React component code.
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function section(start, end) {
  const from = source.indexOf(start), until = source.indexOf(end, from)
  assert.ok(from >= 0 && until > from, 'IDE client helper must be present: ' + start)
  return source.slice(from, until)
}
function loadState(storage = new Map()) {
  const window = { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } }
  const helpers = new Function('window', section('    const REMOTE_IDE_KEY =', '    function useRemoteIdeState()') + '\nreturn { read:remoteIdeRead, set:remoteIdeSet, widths:remoteIdeWidths, watchers:remoteIdeWatchers, state:()=>remoteIdeState, key:REMOTE_IDE_KEY }')(window)
  return { ...helpers, window, storage }
}
class Element {
  constructor() {
    this.attrs = new Map()
    this.properties = new Map()
    this.style = {
      getPropertyValue: key => this.properties.get(key)?.value || '',
      getPropertyPriority: key => this.properties.get(key)?.priority || '',
      setProperty: (key, value, priority = '') => this.properties.set(key, { value, priority }),
      removeProperty: key => this.properties.delete(key),
    }
  }
  getAttribute(key) { return this.attrs.has(key) ? this.attrs.get(key) : null }
  setAttribute(key, value) { this.attrs.set(key, String(value)) }
  removeAttribute(key) { this.attrs.delete(key) }
  toggleAttribute(key, force) { if (force ?? !this.attrs.has(key)) this.attrs.set(key, ''); else this.attrs.delete(key) }
}
const dock = new Function(section('    function remoteIdeDock(node, kind)', '    function RemoteIdeShell()') + '\nreturn remoteIdeDock')()

test('IDE column preferences preserve center space and survive temporary narrow viewports', () => {
  const { widths } = loadState()
  const preferred = { left: 900, right: 900 }
  assert.deepEqual(widths(1000, preferred), { left: 380, right: 288, narrow: false })
  const clamped = widths(1200, { left: 5, right: 4 })
  assert.equal(clamped.left, 180); assert.equal(clamped.right, 280)
  assert.ok(1200 - clamped.left - clamped.right - 12 >= 320)
  assert.equal(widths(600, preferred).narrow, true)
  assert.deepEqual(preferred, { left: 900, right: 900 })
  assert.deepEqual(widths(1600, preferred), { left: 380, right: 700, narrow: false })
})

test('IDE mode and column widths persist, notify mounted shells, and recover from denied storage', () => {
  const state = loadState(), updates = []
  state.watchers.add(() => updates.push(state.state()))
  assert.equal(state.state().enabled, false)
  state.set({ enabled: true, left: 286, right: 410 })
  assert.equal(updates.length, 1)
  assert.deepEqual(loadState(state.storage).state(), { enabled: true, left: 286, right: 410 })
  state.set({ enabled: false })
  assert.deepEqual(loadState(state.storage).state(), { enabled: false, left: 286, right: 410 })
  state.window.localStorage.setItem = () => { throw new Error('private browsing') }
  assert.doesNotThrow(() => state.set({ enabled: true }))
  assert.equal(state.state().enabled, true); assert.equal(updates.length, 3)
  state.window.localStorage.getItem = () => '{broken'
  assert.deepEqual(state.read(), { enabled: false, left: 240, right: 400 })
})

test('IDE docking restores host attributes, original inert state and custom-property priorities exactly', () => {
  const element = new Element()
  element.setAttribute('data-rw-ide-editor', 'previous-owner')
  element.setAttribute('inert', 'host-owned')
  element.setAttribute('aria-hidden', 'false')
  element.style.setProperty('--rw-ide-x', '17px', 'important')
  element.style.setProperty('width', '45%')
  const initialAttrs = new Map(element.attrs), initialStyle = new Map(element.properties)
  const adapter = dock(element, 'editor')
  adapter.position({ left: 240, top: 38, width: 600, height: 800 }, true)
  assert.equal(element.getAttribute('inert'), 'host-owned')
  assert.equal(element.style.getPropertyValue('--rw-ide-w'), '600px')
  adapter.position({ left: 240, top: 38, width: 600, height: 800 }, false)
  assert.equal(element.getAttribute('data-rw-ide-hidden'), '')
  assert.equal(element.getAttribute('inert'), '')
  adapter.dispose()
  assert.deepEqual(element.attrs, initialAttrs)
  assert.deepEqual(element.properties, initialStyle)
})

test('IDE docking publishes every geometry variable before the marker activates fixed positioning', () => {
  const element = new Element()
  const adapter = dock(element, 'chat')
  assert.equal(element.getAttribute('data-rw-ide-chat'), null, 'no fixed styles before the dock has geometry')
  const markerSeenAt = []
  const setProperty = element.style.setProperty
  element.style.setProperty = (key, value, priority) => {
    setProperty(key, value, priority)
    if (key === '--rw-ide-h') markerSeenAt.push(element.getAttribute('data-rw-ide-chat'))
  }
  adapter.position({ left: 0, top: 38, width: 420, height: 800 }, true)
  assert.deepEqual(markerSeenAt, [null], 'all four geometry variables exist before the fixed-position marker does')
  assert.equal(element.getAttribute('data-rw-ide-chat'), '')
  assert.equal(element.style.getPropertyValue('--rw-ide-h'), '800px')
  adapter.dispose()
  assert.equal(element.getAttribute('data-rw-ide-chat'), null)
})

test('hidden narrow IDE panes become inert and the original conversation is fully restored', () => {
  const element = new Element()
  element.setAttribute('data-conversation-session', 'remote-one')
  const adapter = dock(element, 'chat')
  adapter.position({ left: 0, top: 0, width: 0, height: 0 }, false)
  assert.equal(element.getAttribute('inert'), '')
  adapter.position({ left: 0, top: 38, width: 600, height: 800 }, true)
  assert.equal(element.getAttribute('inert'), null)
  assert.equal(element.getAttribute('data-rw-ide-hidden'), null)
  adapter.dispose()
  assert.deepEqual([...element.attrs], [['data-conversation-session', 'remote-one']])
  assert.equal(element.properties.size, 0)
})

test('IDE registration tolerates a replacement sidebar without the native sidebarRight service', () => {
  const registrations = [], effects = []
  const slots = { inject: (name, install) => install(), register: definition => { registrations.push(definition); return () => {} } }
  const ctx = {
    get: name => name === 'slots' ? slots : undefined,
    inject: (names, install) => { if (names.every(name => ctx.get(name))) install(ctx) },
  }
  const install = new Function('RemoteIdeToggle', 'RemoteIdeShell', 'let remoteIdeController=null;\n' + section('    function installRemoteIde(ctx)', '    function apply(ctx)') + '\nreturn installRemoteIde')(() => null, () => null)
  assert.doesNotThrow(() => install(ctx))
  assert.deepEqual(registrations.map(value => value.name), ['conversation.session.header.actions'])
  assert.equal(effects.length, 0)
  const controller = { mounted: { getSnapshot: () => undefined } }
  ctx.get = name => name === 'slots' ? slots : name === 'sidebarRight' ? controller : undefined
  ctx.effect = effect => effects.push(effect())
  assert.doesNotThrow(() => install(ctx))
  assert.ok(registrations.some(value => value.name === 'shell.overlay'))
  for (const dispose of effects) dispose()
})

test('IDE welcome replaces only an empty guide in the still-mounted session', () => {
  const calls = []
  let current = { id: 'empty-guide', kind: 'guide' }, mounted = 'remote-a'
  const controller = {
    mounted: { getSnapshot: () => mounted }, active: () => current,
    openTabIn: (...args) => calls.push(['open', ...args]), closeIn: (...args) => calls.push(['close', ...args]),
  }
  const ensure = new Function('NATIVE_WELCOME', 'NATIVE_EXPLORER', section('    function ensureRemoteIdeWelcome(controller, sessionId)', '    function RemoteIdeShell()') + '\nreturn ensureRemoteIdeWelcome')('dsh-remote/welcome', 'dsh-remote/explorer')
  assert.equal(ensure(controller, 'remote-a'), true)
  assert.deepEqual(calls, [['open', 'remote-a', 'dsh-remote/welcome', { replaceTab: 'empty-guide' }], ['close', 'remote-a', 'empty-guide']])
  for (const kind of ['dsh-remote/file', 'terminal', 'dsh-remote/changes', 'dsh-remote/welcome']) {
    current = { id: 'keep', kind }; calls.length = 0
    assert.equal(ensure(controller, 'remote-a'), false); assert.deepEqual(calls, [])
  }
  current = { id: 'auto-explorer', kind: 'dsh-remote/explorer' }; calls.length = 0
  assert.equal(ensure(controller, 'remote-a'), true)
  assert.deepEqual(calls[0], ['open', 'remote-a', 'dsh-remote/welcome', { replaceTab: 'auto-explorer' }])
  calls.length = 0
  current = undefined; calls.length = 0
  assert.equal(ensure(controller, 'remote-a'), true)
  assert.deepEqual(calls, [['open', 'remote-a', 'dsh-remote/welcome']])
  calls.length = 0
  current = { id: 'other-guide', kind: 'guide' }; mounted = 'remote-b'
  assert.equal(ensure(controller, 'remote-a'), false); assert.deepEqual(calls, [])
})

test('IDE header lines up with the macOS window controls', () => {
  // ui-layout publishes data-platform='darwin' on the root and keeps the native
  // hiddenInset traffic lights in a 48px top strip whose chrome sits on the y=25
  // centre line, with the band ending at x 68; its own fullscreen panels pad the
  // first strip to 88px. The IDE shell covers that strip, so the header must take
  // the same height and leading inset or the workspace title lands above and
  // under the lights.
  const css = section('const REMOTE_IDE_CSS = `', '\n    // Returns a disposer')
  const base = /html\[data-platform='darwin'\] \[data-rw-ide-header\]\{([^}]*)\}/.exec(css)
  assert.ok(base, 'darwin IDE header rules must be present')
  assert.match(base[1], /height:48px;min-height:48px/, 'header must take the window strip height so its title is level with the lights')
  assert.match(base[1], /padding-top:1px/, 'one pixel of top padding puts the title on the strip centre line')
  assert.match(base[1], /padding-left:88px/, 'header must clear the lights by the host fullscreen-panel inset')
  const fullscreen = /html\[data-platform='darwin'\]\[data-fullscreen\] \[data-rw-ide-header\]\{([^}]*)\}/.exec(css)
  assert.ok(fullscreen, 'fullscreen hides the lights and must restore the ordinary header')
  assert.match(fullscreen[1], /height:38px;min-height:38px/)
  assert.match(fullscreen[1], /padding-top:0/)
  assert.match(fullscreen[1], /padding-left:12px/)
  assert.ok(base.index < fullscreen.index, 'the fullscreen override must follow the base rule')
  const narrow = css.indexOf('@media(max-width:600px){[data-rw-ide-header]{gap:5px;padding:0 6px}')
  assert.ok(narrow >= 0 && base.index > narrow, 'the darwin rule must out-specify the narrow-mode shorthand')
})

test('IDE surfaces keep an opaque floor under alpha theme tokens (issue #200)', () => {
  // Wallpaper/glass themes set --dsw-alias-bg-base (and the glass tier also
  // --dsw-specific-sidebar-fill) to transparent. The IDE shell used those
  // tokens directly as its ONLY coat, so the whole shell went see-through:
  // the host session list bled through the file-tree column, and chat/welcome
  // text sat on the wallpaper photo. Every IDE surface now stacks the themed
  // token OVER a --dsw-alias-bg-layer-1 floor, which those themes leave solid
  // — stock themes render pixel-identical (the top coat is still the old token).
  const css = section('const REMOTE_IDE_CSS = `', '\n    // Returns a disposer')
  const TOP_COAT = {
    '[data-rw-ide-shell]': 'var(--dsw-alias-bg-base,#fff)',
    '[data-rw-ide-header]': 'var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#fff))',
    '[data-rw-ide-divider]': 'var(--dsw-alias-bg-base,#fff)',
    '[data-rw-ide-editor],[data-rw-ide-chat]': 'var(--dsw-alias-bg-base,#fff)',
  }
  for (const [sel, coat] of Object.entries(TOP_COAT)) {
    const rule = css.slice(css.indexOf(sel))
    const decl = /background:([^;}]+)/.exec(rule)?.[1] ?? ''
    assert.ok(decl.includes(`linear-gradient(${coat},${coat})`),
      `${sel} must keep its historical token as the TOP coat (stock themes stay identical)`)
    assert.ok(decl.includes('var(--dsw-alias-bg-layer-1,#fff)'),
      `${sel} must stack a --dsw-alias-bg-layer-1 floor beneath the themed coat (issue #200)`)
  }
  // No IDE surface may depend on the base token ALONE — that is the bug shape.
  assert.ok(!/background:var\(--dsw-alias-bg-base[^;]*\);/.test(css),
    'a bare var(--dsw-alias-bg-base) background is exactly what alpha themes unseat (#200)')
})

test('a restored welcome tab owns its styles and routes only to the still-mounted workspace', () => {
  const calls = []
  let mounted = 'remote-a'
  const controller = { mounted: { getSnapshot: () => mounted }, openTabIn: (...args) => calls.push(args) }
  const React = {
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useState: () => [0, () => {}], useEffect: () => {},
  }
  let active = { alias: 'linux', remotePath: '/long/project/under/development/current' }
  const code = section('    const WELCOME_CSS =', '    const REMOTE_IDE_CSS =') +
    section('    function WorkspaceIllustration()', '    function ensureRemoteIdeWelcome(')
  const render = new Function('useMirrorForCwd', 'sessionCwdFor', 'React', 'remoteIdeController', 'SIDEBAR_RIGHT', 'workspaceSummary', 'workspaceText',
    'uiGlyph', 'openStudio', 'document', 'NATIVE_EXPLORER', 'T', 'FONT_SANS', 'FONT_MONO',
    code + '\nreturn RemoteIdeWelcome')(() => {}, () => '', React, controller, controller, () => active, key => key,
    name => name, (...args) => calls.push(args), { querySelector: () => null }, 'files', {}, 'sans-serif', 'monospace')
  const [style, content] = render({ sessionId: mounted }).children
  assert.equal(style.tag, 'style')
  assert.match(style.children[0], /\[data-rw-ide-welcome\]/)
  assert.doesNotMatch(style.children[0], /data-rw-ide-shell/)
  const [, heading, location, actions, docs] = content.children
  assert.equal(heading.tag, 'h1')
  assert.equal(location.children[0], 'linux · …/current')
  assert.equal(location.props.title, 'linux · ' + active.remotePath)
  assert.equal(docs.props.rel, 'noopener noreferrer')
  const buttons = actions.children.filter(Boolean)
  assert.deepEqual(buttons.map(b => b.props['data-rw-welcome-action']), ['files', 'activity'])
  for (const b of buttons) b.props.onClick()
  mounted = 'other'
  for (const b of buttons) b.props.onClick()
  assert.deepEqual(calls, [['remote-a', 'files'], ['remote-a', { tab: 'activity' }]])
  active.local = true
  assert.equal(render({ sessionId: mounted }).children[1].children[3].children.filter(Boolean).length, 1)
  active = null
  const cold = render({ sessionId: mounted }).children[1].children
  assert.equal(cold[1].children[0], 'ide.welcome')
  assert.deepEqual(cold[3].children.filter(Boolean).map(b => b.props['data-rw-welcome-action']), ['files'])
})

test('explicit Git/SVN navigation clears only the mounted session and refreshes the shared changes tab', () => {
  const targets = new Map([['a', { tab: 'activity' }], ['b', { tab: 'review' }]])
  const calls = []
  const controller = { mounted: { getSnapshot: () => 'a' }, openTabIn: (...args) => calls.push(args) }
  const events = { dispatchEvent: e => calls.push([e.type, e.detail, targets.has(e.detail)]) }
  const open = new Function('SIDEBAR_RIGHT', 'studioTargets', 'NATIVE_CHANGES', 'window', 'CustomEvent',
    section('    function openWorkspaceChanges(', '    function openStudio(') + '\nreturn openWorkspaceChanges')(
    controller, targets, 'changes', events, class { constructor(type, { detail }) { Object.assign(this, { type, detail }) } })
  open('b', () => assert.fail('stale explorer must not navigate'))
  open('a', () => calls.push(['mount', targets.has('a')]))
  open('a')
  assert.deepEqual([...targets], [['b', { tab: 'review' }]])
  assert.deepEqual(calls, [['mount', false], ['rw-studio-open', 'a', false], ['a', 'changes'], ['rw-studio-open', 'a', false]])
})
