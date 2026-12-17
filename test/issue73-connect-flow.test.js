// Settings manage hosts; the workspace creation flow owns directory selection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from './harness/render.js'

const MACHINE = {
  id: 'm-1', name: 'box', host: 'box', port: 22, username: 'deploy',
  passwordSet: false, credentialBackend: 'plain', useSshConfig: true,
  backend: 'native', recentWorkspaces: [],
  sshConfigResolved: { matched: true, host: '10.0.0.7', username: 'deploy', port: 2200 },
}

/** A host that answers like the plugin's routes do. */
function stub({ probe = { ok: true, latencyMs: 42, host: '10.0.0.7', user: 'deploy' }, machines = [MACHINE], entries = null } = {}) {
  const calls = []
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    calls.push({ method, url: String(url), body })
    const reply = (o) => ({ ok: true, status: 200, json: async () => o })
    const u = String(url)
    if (u.includes('/dsh-remote/ssh-config')) {
      return reply({ ok: true, present: true, file: '/home/me/.ssh/config', entries: entries || [
        { host: 'fresh', alias: 'fresh', hostName: '10.0.0.8', user: 'root', port: 22 },
      ] })
    }
    if (u.includes('/dsh-remote/machines')) {
      if (method === 'POST') {
        return reply({ ok: true, created: true, machine: MACHINE, machines: [MACHINE], currentId: MACHINE.id })
      }
      return reply({ machines, currentId: '' })
    }
    if (u.includes('/dsh-remote/current')) return reply({ ok: true, currentId: MACHINE.id })
    if (u.includes('/dsh-remote/test-connect')) return reply(probe)
    if (u.includes('/dsh-remote/forwards')) return reply({ forwards: [] })
    if (u.includes('/dsh-remote/audit')) return reply({ ok: true, auditEnabled: false, lines: [] })
    if (u.includes('/dsh-remote/web-attach')) return reply({ ok: true, attach: null, attaches: [], deploys: [] })
    if (u.includes('/dsh-remote/update-check')) return reply({ ok: true, current: '9.9.9', latest: '9.9.9', updateAvailable: false, updateMode: 'off' })
    return reply({ ok: true })
  }
  return { ui: mountClient({ fetch, effectDependencies: true }), calls }
}

const probeCalls = calls => calls.filter(call => call.url.includes('/test-connect'))

test('opening settings lists hosts without starting any SSH login', async () => {
  const { ui, calls } = stub()
  try {
    const tree = await ui.settle()
    assert.equal(probeCalls(calls).length, 0, 'viewing settings must not dial any saved or discovered host')
    assert.equal(calls.filter(call => call.method === 'POST').length, 0)
    const testButtons = ui.buttons(tree).filter(button => button.label === '检测连接')
    assert.equal(testButtons.length, 2, 'saved and discovered hosts each offer an explicit manual check')
    assert.ok(testButtons.every(button => button.title.includes('打开设置页不会自动连接')))
    assert.doesNotMatch(ui.text(tree), /可用 ·|不可用|连接中…/)
    assert.equal(ui.components(tree).some(component => component.type === ui.component('sidebar.workspaces.directoryFlow')), false)
    assert.doesNotMatch(ui.text(tree), /当前远程机|默认目标|默认目录|打开项目|最近工作区/)
    assert.equal(ui.buttons(tree).some(button => /^(连接|选目录|打开项目)$/.test(button.label)), false)
  } finally { ui.dispose() }
})

test('clicking one host checks only that host and reports its own failure without disabling settings', async () => {
  const { ui, calls } = stub({ probe: { ok: false, error: 'Permission denied (publickey)' } })
  try {
    let tree = await ui.settle()
    ui.buttons(tree).find(button => button.label === '检测连接').el.props.onClick()
    await ui.tick(); tree = await ui.settle()
    const probes = probeCalls(calls)
    assert.equal(probes.length, 1, 'only the clicked host is dialed')
    assert.equal(probes[0].body.host, 'fresh')
    const rows = ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-host-row'))
    assert.equal(rows.length, 2)
    const failed = rows.find(row => ui.textOf(row).includes('fresh'))
    const untouched = rows.find(row => ui.textOf(row).includes('box'))
    assert.match(ui.textOf(failed), /不可用.*Permission denied|Permission denied.*不可用/)
    assert.match(ui.textOf(untouched), /检测连接/)
    assert.doesNotMatch(ui.textOf(untouched), /不可用|可用/)
    assert.equal(ui.buttons(tree).find(button => button.label === '编辑').disabled, false)
  } finally { ui.dispose() }
})

test('registry polls and local SSH-config refresh never start SSH probes', async () => {
  const { ui, calls } = stub()
  try {
    let tree = await ui.settle()
    await ui.fireIntervals(); tree = await ui.settle()
    await ui.fireIntervals(); tree = await ui.settle()
    assert.equal(probeCalls(calls).length, 0)
    const refresh = ui.buttons(tree).find(button => button.title.includes('重新读取'))
    refresh.el.props.onClick(); await ui.tick(); tree = await ui.settle()
    assert.equal(probeCalls(calls).length, 0)
    assert.ok(calls.filter(call => call.url.includes('/dsh-remote/ssh-config')).length >= 2, 'refresh still re-reads the local SSH config')
    assert.match(ui.text(tree), /fresh/)
    assert.equal(calls.some(call => /\/(current|mirror|workspace)$/.test(call.url)), false)
  } finally { ui.dispose() }
})

test('a completed manual check is not repeated by later registry polls', async () => {
  const { ui, calls } = stub()
  try {
    let tree = await ui.settle()
    ui.buttons(tree).find(button => button.label === '检测连接').el.props.onClick()
    await ui.tick(); tree = await ui.settle()
    assert.equal(probeCalls(calls).length, 1)
    for (let i = 0; i < 3; i++) { await ui.fireIntervals(); tree = await ui.settle() }
    assert.equal(probeCalls(calls).length, 1, 'polling the registry is local-only even after a successful probe')
    assert.match(ui.text(tree), /可用 · 42 ms/)
  } finally { ui.dispose() }
})

// ── list ergonomics: search, recency, live state ───────────────────────────

test('the search box narrows BOTH halves of the list', async () => {
  const machines = [
    { ...MACHINE, id: 'm-1', name: 'alpha', host: 'alpha' },
    { ...MACHINE, id: 'm-2', name: 'beta', host: 'beta' },
  ]
  const { ui } = stub({ machines, entries: [{ host: 'gamma', alias: 'gamma', hostName: '10.9.9.9', user: 'root', port: 22 }] })
  try {
    let tree = await ui.settle()
    assert.match(ui.text(tree), /alpha/, 'alpha is listed before filtering')
    assert.match(ui.text(tree), /gamma/, 'the ssh-config host is listed too')

    const box = ui.inputs(tree).find((p) => String(p.placeholder || '').includes('搜索'))
    assert.ok(box, 'the host list must offer a search box')
    box.onChange({ target: { value: 'gam' } })
    tree = await ui.settle()

    const text = ui.text(tree)
    assert.match(text, /gamma/, 'the matching host stays')
    assert.doesNotMatch(text, /alpha/, 'a non-matching saved machine is filtered out')
    assert.doesNotMatch(text, /beta/, 'and so is the other one')
  } finally { ui.dispose() }
})

test('connectivity results replace historical connection state instead of implying a global active host', async () => {
  const machines = [
    { ...MACHINE, id: 'm-live', name: 'livebox', connected: true, latencyMs: 12 },
    { ...MACHINE, id: 'm-past', name: 'pastbox', connected: false, latencyMs: 88, lastConnectedAt: new Date().toISOString() },
  ]
  const { ui } = stub({ machines, entries: [], probe: { ok: true, latencyMs: 42 } })
  try {
    let tree = await ui.settle()
    let results = ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe'))
    assert.deepEqual(results.map(result => ui.textOf(result)), ['检测连接', '检测连接'], 'history is not presented as a new connectivity result')
    for (const button of ui.buttons(tree).filter(button => button.label === '检测连接')) {
      button.el.props.onClick(); await ui.tick()
    }
    tree = await ui.settle()
    results = ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe'))
    assert.equal(results.length, 2)
    for (const result of results) assert.equal(ui.textOf(result), '可用 · 42 ms')
    assert.doesNotMatch(ui.text(tree), /已连接|上次连接|当前远程机|默认目标/)
  } finally { ui.dispose() }
})

test('a FAILED ssh-config request says so — it must not masquerade as "no hosts in your config"', async () => {
  const machines = []
  const ui = mountClient({
    fetch: async (url, init) => {
      const u = String(url)
      if (u.includes('/dsh-remote/ssh-config')) {
        return { ok: false, status: 500, json: async () => ({ ok: false, error: 'internal boom' }) }
      }
      if (u.includes('/dsh-remote/machines')) return { ok: true, status: 200, json: async () => ({ machines, currentId: '' }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    },
  })
  try {
    const tree = await ui.settle()
    const text = ui.text(tree)
    assert.doesNotMatch(text, /没在 .* 里找到主机/, 'a failed read must not claim the config has no hosts')
    assert.match(text, /读取失败/, 'it must say the read failed')
    assert.match(text, /internal boom|HTTP 500/, 'and carry the underlying reason')
  } finally { ui.dispose() }
})

test('one manual check is single-shot for its own host and leaving settings aborts it', async t => {
  const pending = []
  const machines = Array.from({ length: 7 }, (_, index) => ({ ...MACHINE, id: 'host-' + index, host: 'host-' + index, name: 'Host ' + index }))
  const ui = mountClient({ effectDependencies: true, fetch: async (url, init = {}) => {
    const reply = json => ({ ok: true, status: 200, json: async () => json })
    if (String(url).includes('/machines')) return reply({ machines, currentId: 'host-0' })
    if (String(url).includes('/ssh-config')) return reply({ entries: [] })
    if (String(url).includes('/test-connect')) return new Promise(resolve => pending.push({ signal: init.signal, resolve }))
    return reply({ ok: true })
  } })
  t.after(() => ui.dispose())
  let tree = await ui.settle()
  assert.equal(pending.length, 0, 'mounting a large registry must not start a single SSH login')
  assert.equal(ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe')).length, 7)
  assert.equal(ui.buttons(tree).filter(button => button.label === '检测连接').length, 7)
  const first = ui.buttons(tree).find(button => button.label === '检测连接')
  first.el.props.onClick(); first.el.props.onClick()
  await ui.tick(); tree = await ui.settle()
  assert.equal(pending.length, 1, 'one click sends one probe; a second click while pending is ignored')
  assert.equal(pending[0].signal.aborted, false)
  assert.ok(ui.buttons(tree).some(button => button.label === '连接中…' && button.disabled))
  pending[0].resolve({ ok: true, status: 200, json: async () => ({ ok: true, latencyMs: 12 }) })
  await ui.tick(); tree = await ui.settle()
  assert.equal(pending.length, 1, 'finishing a check must not chain into other hosts')
  const results = ui.elements(tree).filter(element => element.props.className?.includes('dsh-rw-settings-probe'))
  assert.ok(results.some(result => ui.textOf(result) === '可用 · 12 ms'))
  assert.ok(results.some(result => ui.textOf(result) === '检测连接'))
  const next = ui.buttons(tree).find(button => button.label === '检测连接')
  next.el.props.onClick(); await ui.tick(); tree = await ui.settle()
  assert.equal(pending.length, 2, 'a second host is dialed only after its own click')
  ui.dispose()
  assert.equal(pending[1].signal.aborted, true, 'leaving settings cancels the in-flight probe')
  for (const check of pending) check.resolve({ ok: true, status: 200, json: async () => ({ ok: true, latencyMs: 99999 }) })
  await ui.tick(); tree = await ui.settle()
  assert.equal(pending.length, 2, 'closing the settings page prevents any further probes')
  assert.doesNotMatch(ui.text(tree), /99999/, 'late probe results cannot update a closed settings page')
})

test('slow host-list responses and later registry polls never trigger probes; only a click does', async t => {
  let deliverConfig
  const calls = []
  const reply = json => ({ ok: true, status: 200, json: async () => json })
  const ui = mountClient({ effectDependencies: true, fetch: async (url, init = {}) => {
    if (String(url).includes('/machines')) return reply({ machines: [MACHINE] })
    if (String(url).includes('/ssh-config')) return new Promise(resolve => { deliverConfig = resolve })
    if (String(url).includes('/test-connect')) { calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null }); return reply({ ok: true, latencyMs: 8 }) }
    return reply({ ok: true })
  } })
  t.after(() => ui.dispose())
  let tree = await ui.settle()
  assert.equal(calls.length, 0, 'the saved machine is not probed while the SSH config is still loading')
  deliverConfig(reply({ entries: [{ alias: 'fresh', hostName: 'another.test' }] }))
  await ui.tick(); tree = await ui.settle()
  assert.equal(calls.length, 0, 'a late SSH config response still must not dial any host')
  await ui.fireIntervals(); tree = await ui.settle()
  assert.equal(calls.length, 0, 'registry polling after both lists arrive still must not dial any host')
  const testButtons = ui.buttons(tree).filter(button => button.label === '检测连接')
  assert.equal(testButtons.length, 2, 'both saved and discovered hosts remain available for an explicit check')
  testButtons[0].el.props.onClick(); await ui.tick(); tree = await ui.settle()
  assert.equal(calls.length, 1, 'only the clicked host is checked, exactly once')
  assert.match(ui.text(tree), /可用 · 8 ms/)
})
