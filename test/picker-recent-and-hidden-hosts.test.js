import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listAliases, resolveSshHost } from '../lib/sshconfig.js'
import { openMachineRegistry, loadMachines, sanitizeMachine } from '../lib/registry.js'
import { createMachineRoutes } from '../lib/routes-machines.js'
import { mountClient as mount } from './harness/render.js'

const ok = (data) => ({ ok: true, json: async () => data })
const flush = () => new Promise((r) => setImmediate(r))

test('sshconfig: # dsh-remote: ignore hides hosts from listAliases while keeping resolveSshHost intact', () => {
  const text = [
    '# dsh-remote: ignore',
    'Host bastion',
    '  HostName 10.0.0.1',
    '  User ops',
    '',
    'Host dev-01',
    '  HostName 10.0.0.10',
    '  User alice',
    '  ProxyJump bastion',
    '',
    'Host backup-only',
    '  # dsh-remote: ignore',
    '  HostName 10.0.0.99',
    '  User backup',
    '',
    '# dsh-remote: ignore',
    '',
    'Host dev-02',
    '  HostName 10.0.0.20',
    '  User bob',
  ].join('\n')

  const visible = listAliases(text).map((a) => a.alias)
  assert.deepEqual(visible, ['dev-01', 'dev-02'])

  const all = listAliases(text, { includeIgnored: true })
  assert.deepEqual(all.filter((a) => a.ignored).map((a) => a.alias), ['backup-only', 'bastion'])
  assert.deepEqual(all.filter((a) => !a.ignored).map((a) => a.alias), ['dev-01', 'dev-02'])

  // Ignored hosts still resolve for ProxyJump or direct lookup.
  const bastion = resolveSshHost('bastion', text)
  assert.equal(bastion.hostName, '10.0.0.1')
  assert.equal(bastion.user, 'ops')
})

test('registry + routes: forget-recent removes only the targeted machine+path and set-hidden persists both saved and alias hides', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-hidden-'))
  try {
    const file = path.join(dir, 'machines.json')
    const store = openMachineRegistry(file)
    const machines = store.list
    machines.push(
      { id: 'm1', name: 'dev-01', host: '10.0.0.1', username: 'dev', port: 22, recentWorkspaces: ['/Workspace', '/Workspace/C3'] },
      { id: 'm2', name: 'dev-03', host: '10.0.0.3', username: 'dev', port: 22, recentWorkspaces: ['/Workspace', '/Workspace/goldweb'] },
    )
    store.save(machines, 'm1', true)

    const routes = createMachineRoutes({
      sendJson: (res, status, body) => { res.status = status; res.body = body },
      readBody: async (req) => req.body || '',
      parseJsonObject: (raw) => JSON.parse(raw || '{}'),
      store,
      machines,
      machinesForClient: () => machines.map(sanitizeMachine),
      upsertMachineRecord: async () => ({}),
      removeMachineRecord: async () => ({}),
      setCurrent: async () => true,
      saveMachines: (list, currentId, keepCurrent) => store.save(list, currentId, keepCurrent),
      sanitizeMachine,
      machineId: () => 'new-id',
      sshConfigText: () => '',
      defaultBackend: 'native',
      status: () => ({}),
      openLocalPath: async () => ({ ok: true }),
    })
    const machinesRoute = routes.find((r) => r.path === '/dsh-remote/machines')
    const post = async (payload) => {
      const res = {}
      await machinesRoute.handler({ method: 'POST', body: JSON.stringify(payload) }, res)
      return res
    }
    const get = async () => {
      const res = {}
      await machinesRoute.handler({ method: 'GET' }, res)
      return res
    }

    // 1. forget-recent removes /Workspace from m2 ONLY, leaving m1's /Workspace untouched.
    const rForget = await post({ action: 'forget-recent', id: 'm2', path: '/Workspace' })
    assert.equal(rForget.status, 200)
    assert.equal(rForget.body.removed, 1)
    assert.deepEqual(machines.find((m) => m.id === 'm2').recentWorkspaces, ['/Workspace/goldweb'])
    assert.deepEqual(machines.find((m) => m.id === 'm1').recentWorkspaces, ['/Workspace', '/Workspace/C3'])

    // 2. set-hidden hides a saved machine and an unsaved ~/.ssh/config alias.
    const rHideSaved = await post({ action: 'set-hidden', id: 'm1', hidden: true })
    assert.equal(rHideSaved.status, 200)
    assert.equal(machines.find((m) => m.id === 'm1').hidden, true)

    const rHideAlias = await post({ action: 'set-hidden', alias: 'bastion', hidden: true })
    assert.equal(rHideAlias.status, 200)
    assert.deepEqual(rHideAlias.body.hiddenAliases, ['bastion'])

    // Persisted on disk across reload.
    const reloaded = loadMachines(file)
    assert.equal(reloaded.list.find((m) => m.id === 'm1').hidden, true)
    assert.deepEqual(reloaded.hiddenAliases, ['bastion'])

    // GET /dsh-remote/machines returns hiddenAliases.
    const rGet = await get()
    assert.equal(rGet.status, 200)
    assert.deepEqual(rGet.body.hiddenAliases, ['bastion'])

    // Unhide both.
    const rUnhideSaved = await post({ action: 'set-hidden', id: 'm1', hidden: false })
    assert.equal(rUnhideSaved.status, 200)
    assert.equal(machines.find((m) => m.id === 'm1').hidden, undefined)

    const rUnhideAlias = await post({ action: 'set-hidden', alias: 'bastion', hidden: false })
    assert.equal(rUnhideAlias.status, 200)
    assert.deepEqual(rUnhideAlias.body.hiddenAliases, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('RemoteProjectChooser: removes individual recent projects and hides/restores SSH hosts', async () => {
  let stateMachines = [
    { id: 'm1', name: 'dev-01', host: 'dev-01', username: 'opc', port: 22, recentWorkspaces: ['/Workspace/tvapk', '/Workspace'] },
    { id: 'm2', name: 'dev-03', host: 'dev-03', username: 'opc', port: 22, recentWorkspaces: ['/Workspace/goldweb', '/Workspace'] },
  ]
  let stateHiddenAliases = ['bastion']
  const posts = []

  const ui = mount({
    fetch: (url, opts) => {
      const u = String(url)
      if (u.includes('/ssh-config')) {
        return Promise.resolve(ok({
          entries: [
            { alias: 'bastion', hostName: '10.0.0.1', user: 'ops', port: 22 },
            { alias: 'staging', hostName: '10.0.0.2', user: 'opc', port: 22 },
          ],
          ignoredEntries: [
            { alias: 'jump-ignore', hostName: '10.0.0.9', user: 'root', port: 22 },
          ],
        }))
      }
      if (u.includes('/machines') && opts && opts.method === 'POST') {
        const body = JSON.parse(opts.body)
        posts.push(body)
        if (body.action === 'forget-recent') {
          stateMachines = stateMachines.map((m) => m.id === body.id
            ? { ...m, recentWorkspaces: (m.recentWorkspaces || []).filter((p) => p !== body.path) }
            : m)
        } else if (body.action === 'set-hidden') {
          if (body.id) {
            stateMachines = stateMachines.map((m) => m.id === body.id
              ? (body.hidden ? { ...m, hidden: true } : (() => { const { hidden, ...rest } = m; return rest })())
              : m)
          } else if (body.alias) {
            stateHiddenAliases = body.hidden
              ? [...new Set([...stateHiddenAliases, body.alias])]
              : stateHiddenAliases.filter((a) => a !== body.alias)
          }
        }
        return Promise.resolve(ok({ ok: true, machines: stateMachines, hiddenAliases: stateHiddenAliases }))
      }
      return Promise.resolve(ok({ machines: stateMachines, currentId: 'm1', hiddenAliases: stateHiddenAliases }))
    },
  })

  const Picker = ui.component('sidebar.workspaces.directoryFlow')
  const props = { open: true, onCancel() {}, onPicked() {} }
  let tree = await ui.settleComponent(Picker, props)
  ui.button(tree, /^远程$/).el.props.onClick()
  tree = await ui.settleComponent(Picker, props)
  const chooser = ui.components(tree).find((c) => c.type.name === 'RemoteProjectChooser')
  assert.ok(chooser)
  assert.deepEqual(chooser.props.hiddenAliases, ['bastion'])

  ui.resetState()
  const chooserProps = { ...chooser.props, onMachine() {}, onProject() {}, onMachinesChange: undefined }
  tree = await ui.settleComponent(chooser.type, chooserProps)

  // bastion is hidden via hiddenAliases, jump-ignore via # dsh-remote: ignore; staging is visible.
  assert.match(ui.textOf(tree), /staging/)
  assert.doesNotMatch(ui.textOf(tree), /bastion/)
  assert.doesNotMatch(ui.textOf(tree), /jump-ignore/)
  assert.match(ui.textOf(tree), /已隐藏的主机（2）/)

  // Click the remove button on the first recent project (/Workspace/tvapk).
  const removeBtns = ui.elements(tree).filter((e) => e.type === 'button' && e.props['aria-label'] === '从最近项目中移除')
  assert.equal(removeBtns.length, 4)
  removeBtns[0].props.onClick({ stopPropagation() {} })
  await flush()
  tree = await ui.settleComponent(chooser.type, chooserProps)
  assert.equal(posts[0].action, 'forget-recent')
  assert.equal(posts[0].id, 'm1')
  assert.equal(posts[0].path, '/Workspace/tvapk')
  assert.doesNotMatch(ui.textOf(tree), /tvapk/)
  // Both /Workspace entries are still intact.
  assert.match(ui.textOf(tree), /goldweb/)

  // Hide staging host from the picker.
  const hideBtns = ui.elements(tree).filter((e) => e.type === 'button' && e.props['aria-label'] === '隐藏此主机（不作为工作区）')
  assert.ok(hideBtns.length >= 3)
  hideBtns[hideBtns.length - 1].props.onClick({ stopPropagation() {} })
  await flush()
  tree = await ui.settleComponent(chooser.type, chooserProps)
  assert.deepEqual(posts[1], { action: 'set-hidden', hidden: true, alias: 'staging' })
  assert.doesNotMatch(ui.textOf(tree), /staging/)
  assert.match(ui.textOf(tree), /已隐藏的主机（3）/)

  // Expand hidden hosts bar and restore bastion.
  ui.button(tree, /已隐藏的主机（3）/).el.props.onClick()
  tree = await ui.settleComponent(chooser.type, chooserProps)
  assert.match(ui.textOf(tree), /bastion/)
  assert.match(ui.textOf(tree), /jump-ignore/)
  assert.match(ui.textOf(tree), /由 ~\/\.ssh\/config 忽略/)

  const restoreBtns = ui.elements(tree).filter((e) => e.type === 'button' && ui.textOf(e).includes('恢复显示'))
  assert.equal(restoreBtns.length, 2) // bastion + staging (jump-ignore is config-ignored, no restore button)
  restoreBtns[0].props.onClick()
  await flush()
  tree = await ui.settleComponent(chooser.type, chooserProps)
  assert.deepEqual(posts[2], { action: 'set-hidden', hidden: false, alias: 'bastion' })
})

test('two registries hiding different aliases preserve both edits', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-hidden-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'machines.json')
  const first = openMachineRegistry(file), second = openMachineRegistry(file)
  first.hiddenAliases.push('alpha')
  second.hiddenAliases.push('beta')
  first.save(first.list, null, false)
  second.save(second.list, null, false)
  assert.deepEqual(loadMachines(file).hiddenAliases, ['alpha', 'beta'])
})

test('a top-level ignore marker between SSH hosts only hides the following host', () => {
  const text = [
    'Host dev', '  ProxyJump bastion', '',
    '# dsh-remote: ignore', 'Host bastion', '  HostName 10.0.0.1',
    'Host backup', '  # dsh-remote: ignore', '  User backup',
    'Host dev2', '  User dev',
  ].join('\n')
  assert.deepEqual(listAliases(text).map(h => h.alias), ['dev', 'dev2'])
  assert.equal(resolveSshHost('dev', text).proxyJump, 'bastion')
})
