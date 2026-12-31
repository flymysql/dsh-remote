import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:net'
import { createStudio } from '../lib/studio.js'
import { createSshPreflightProbe, runBundle } from '../lib/engine/core/bundle-runner.js'
import { serializeBundleYaml } from '../lib/engine/core/bundle.js'
import { packBundleDirectory } from '../lib/engine/core/bundle-manifest.js'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'ai-studio-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function fixture(t) {
  const root = temp(t)
  const mirrorDir = join(root, 'project')
  mkdirSync(mirrorDir)
  writeFileSync(join(mirrorDir, 'AGENTS.md'), 'Run tests before reporting results.')
  const sessionId = 'agent-a'
  const state = { policy: 'workspace-write', official: false }
  const events = new EventEmitter()
  const dispose = () => events.emit('session/disposed', { id: sessionId })
  t.after(dispose)
  const calls = []
  const audit = []
  const pool = {
    platform: 'linux',
    connect: async () => new EventEmitter(),
    async exec(command, { stdin }) {
      const request = JSON.parse(JSON.parse(stdin.split('\n')[1].slice('REQUEST = json.loads('.length, -1)))
      calls.push(request)
      const value = await state.worker?.(request)
      if (value) return { code: 0, stdout: JSON.stringify({ ok: true, ...value }) }
      const stdout = execFileSync('python3', ['-I', '-'], {
        cwd: mirrorDir, input: stdin, encoding: 'utf8', env: { ...process.env, HOME: root }, timeout: 10000,
      })
      return { code: 0, stdout }
    },
  }
  const binding = { bound: true, ws: '/srv/project', mirrorDir, host: 'dev', username: 'dev', port: 22, pool }
  const studio = createStudio({
    ctx: { effect() {}, on: events.on.bind(events) }, home: root, unidockHome: join(root, '.unidock'),
    getAgent: id => id === sessionId ? { session: { id } } : null,
    official: () => state.official, mode: () => state.policy, bindingForSession: async () => binding,
    audit: (op, action, code) => audit.push({ op, action, code }),
    readBody: req => req.body, parseJsonObject: JSON.parse, sendJson: (_, status, data) => ({ status, ...data }),
  })
  const inspect = async (action, args = {}) => JSON.parse(await studio.inspect(sessionId, { action, ...args }))
  const http = (op, data = {}) => studio.route.handler({
    method: 'POST', headers: { 'x-dsh-studio': '2' }, body: JSON.stringify({ sessionId, op, ...data }),
  }, {})
  return { root, state, calls, audit, binding, inspect, http, dispose }
}

test('rw_studio coordinates shared tasks, exclusive claims, directed messages and review handoffs', async t => {
  const { inspect, audit, http, state, binding } = fixture(t)
  const { session } = await inspect('collabCreate', { title: 'Release', agentId: 'lead' })
  const team = { collabSessionId: session.sessionId, agentId: 'lead' }
  const peer = { ...team, agentId: 'reviewer' }
  await inspect('collabJoin', { ...peer, host: 'codex', role: 'reviewer' })
  const { task } = await inspect('collabTaskCreate', { ...team, title: 'Server', paths: ['src/api'] })
  const work = { ...team, taskId: task.taskId }
  const claimed = await inspect('collabTaskClaim', work)
  assert.deepEqual(claimed.task.claimedPaths, ['src/api'])
  const other = await inspect('collabTaskCreate', { ...team, title: 'Review' })
  await assert.rejects(inspect('collabTaskClaim', { ...peer, taskId: other.task.taskId, paths: ['src/api/index.js'] }),
    { code: 'CLAIM_CONFLICT' })
  await inspect('collabTaskUpdate', { ...work, status: 'in_progress' })
  await inspect('collabPost', { ...work, text: '@reviewer please check', toAgentId: 'reviewer' })
  await inspect('collabHandoff', { ...work, toAgentId: 'reviewer', summary: 'Tests green' })
  const board = (await inspect('collabState', team)).session
  assert.equal(board.tasks[0].owner, 'reviewer')
  assert.equal(board.tasks[0].status, 'review')
  assert.equal((await inspect('collabList')).sessions[0].sessionId, session.sessionId)
  const inbox = await inspect('collabInbox', peer)
  assert.ok(inbox.messages.some(m => m.text.startsWith('@reviewer') && m.to[0] === 'reviewer'))
  assert.equal(inbox.activeHandoffs[0].summary, 'Tests green')
  assert.ok(audit.some(e => e.action === 'collabHandoff' && e.code === 0))
  state.worker = () => { throw new Error('worker offline') }
  const live = await http('liveSummary')
  assert.deepEqual(live.activeCollab, board)
  assert.deepEqual(live.services, [])
  assert.equal(live.collabSessions.length, 1)
  binding.ws = '/srv/another'
  await assert.rejects(inspect('collabState', team), /another workspace/)
})

test('AI manages owned services through the worker, issues and revokes a scoped grant', { skip: process.platform === 'win32' }, async t => {
  const { inspect, http, audit, binding } = fixture(t)
  const spec = { name: 'web', command: 'sleep 15', port: 8080, timeout: 20 }
  await assert.rejects(inspect('serviceStart', { ...spec, port: 80 }), /port/)
  const service = await inspect('serviceStart', spec)
  assert.equal(service.owned, true)
  const { id } = service
  assert.equal((await inspect('services')).services[0].id, id)
  assert.ok(Array.isArray((await inspect('ports')).ports))
  const { grant } = await inspect('handoffShare', { id, ttlMinutes: 2 })
  assert.match(grant.grantId, /^grant_/)
  assert.equal(grant.expiresAt - grant.createdAt, 120000)
  assert.equal((await inspect('handoffList')).grants[0].grantId, grant.grantId)
  const live = await http('liveSummary')
  assert.equal(live.grants[0].grantId, grant.grantId)
  assert.equal(live.services[0].id, id)
  binding.ws = '/srv/another'
  await assert.rejects(inspect('handoffRevoke', grant), /workspace/)
  binding.ws = '/srv/project'
  assert.equal((await inspect('handoffRevoke', { grantId: grant.grantId })).revoked, true)
  assert.deepEqual((await inspect('handoffList')).grants, [])
  const restarted = await inspect('serviceRestart', { id })
  assert.notEqual(restarted.id, id)
  assert.equal((await inspect('log', { id })).status, 'cancelled')
  assert.equal((await inspect('serviceStop', { id: restarted.id })).status, 'stopping')
  // A stop request returns before the supervisor replaces its final progress file.
  // Wait for completion before the fixture removes the job directory.
  let final
  for (let i = 0; i < 50; i++) {
    final = await inspect('log', { id: restarted.id })
    if (final.status === 'cancelled') break
    await delay(100)
  }
  assert.equal(final.status, 'cancelled')
  for (const action of ['serviceStart', 'serviceRestart', 'serviceStop', 'handoffShare', 'handoffRevoke']) {
    assert.equal(audit.filter(e => e.action === action && e.code === 0).length, 1)
  }
})

test('bundle discovery, preview and export keep exact-byte redlines and output confinement', async t => {
  const { inspect, root, binding } = fixture(t)
  const name = 'demo'
  assert.equal((await inspect('bundleDiscover')).candidates.instructions[0].sourceRel, 'AGENTS.md')
  const preview = await inspect('bundlePreview', { name })
  assert.equal(preview.dryRun, true)
  assert.equal(existsSync(join(root, 'unidock-exports')), false)
  const saved = await inspect('bundleExport', { name })
  assert.equal(saved.bundleDigest, preview.bundleDigest)
  assert.ok(existsSync(join(saved.outDir, 'manifest.json')))
  await assert.rejects(inspect('bundleExport', { name: '../outside' }), /path/)
  writeFileSync(join(binding.mirrorDir, 'AGENTS.md'), 'ghp_' + '1234567890abcdef'.repeat(2))
  for (const op of ['bundlePreview', 'bundleExport']) {
    await assert.rejects(inspect(op, { name: 'unsafe' }), { code: 'BUNDLE_SENSITIVE_CONTENT' })
  }
  assert.equal(existsSync(join(root, 'unidock-exports', 'unsafe.ubundle')), false)
})

test('liveSummary reads services and ports once and isolates missing Docker, mirror, team and SSH', async t => {
  const { state, calls, binding, http, audit } = fixture(t)
  state.worker = () => ({ services: [{ id: 'web' }], ports: [{ port: 80 }, { port: 8080 }] })
  const { scope, workspaceDescriptor } = await http('info')
  const live = await http('liveSummary', { scope })
  assert.equal(live.status, 200)
  assert.deepEqual(live.workspaceDescriptor, workspaceDescriptor)
  assert.equal(live.dockerTarget, null)
  assert.deepEqual(live.services, [{ id: 'web' }])
  assert.equal(live.servicesUnavailable, false)
  assert.equal(live.collaborationUnavailable, false)
  assert.deepEqual(live.ports.map(p => p.previewable), [false, true])
  assert.deepEqual(live.grants, [])
  assert.deepEqual(live.collabSessions, [])
  assert.equal(live.activeCollab, null)
  assert.equal(live.bundleSummary.candidates.instructions.length, 1)
  assert.deepEqual(calls.map(c => c.op), ['services'])
  state.worker = () => ({ services: [], ports: [] })
  const empty = await http('liveSummary', { scope })
  assert.equal(empty.servicesUnavailable, false)
  assert.deepEqual(empty.services, [])
  const lostTeam = await http('liveSummary', { scope, collabSessionId: 'col_0000000000000000' })
  assert.equal(lostTeam.collaborationUnavailable, true)
  assert.equal(lostTeam.servicesUnavailable, false)
  binding.mirrorDir = null
  state.worker = () => { throw new Error('offline') }
  const partial = await http('liveSummary', { scope })
  assert.equal(partial.ok, true)
  assert.equal(partial.bundleSummary, null)
  assert.equal(partial.servicesUnavailable, true)
  assert.equal(partial.collaborationUnavailable, false)
  assert.deepEqual(partial.ports, [])
  assert.deepEqual(audit, [])
  assert.equal((await http('liveSummary', { scope: 'stale' })).status, 409)
})

test('agent allowlist, policy, official mode, UI confirmation and Docker pinning remain enforced', async t => {
  const { inspect, http, state, calls } = fixture(t)
  const spec = { name: 'web', command: 'sleep 15' }
  const { scope } = await http('info')
  assert.equal((await http('serviceStart', { scope, ...spec })).status, 403)
  await assert.rejects(inspect('launch', spec), /Inspection only/)
  await assert.rejects(inspect('language', { method: 'rename' }), /rename/)
  state.official = true
  await assert.rejects(inspect('collabCreate'), /active dsh-remote/)
  state.official = false
  state.policy = 'read-only'
  await assert.rejects(inspect('serviceStart', spec), /policy/)
  await assert.rejects(inspect('runtimeBind', { container: 'dev' }), /policy/)
  state.policy = 'workspace-write'
  for (const op of ['runtimeInspect', 'runtimeBind', 'runtimeClear']) {
    await assert.rejects(inspect(op, { container: 'dev' }), /full access/)
  }
  assert.equal(calls.length, 0)
  state.policy = 'danger-full-access'
  const container = { name: 'dev', id: 'abc123', running: true, status: 'running', networkMode: 'bridge',
    mounts: [{ source: '/srv/project', target: '/app' }], ports: [] }
  state.worker = req => req.op === 'runtimeInspect' ? { available: true, containers: [container] } : {}
  assert.equal((await inspect('runtimeInspect', { container: 'dev' })).containers[0].id, container.id)
  const bound = await inspect('runtimeBind', { container: 'dev', expectedId: container.id })
  assert.equal(bound.dockerTarget.mountVerified, true)
  assert.deepEqual((await http('liveSummary')).dockerTarget, bound.dockerTarget)
  await inspect('serviceStart', spec)
  assert.equal(calls.at(-1).containerId, container.id)
  assert.equal(calls.at(-1).directory, '/app')
  container.id = 'replaced'
  await assert.rejects(inspect('serviceStart', { ...spec, container: 'dev' }), /CONTAINER_REPLACED/)
  assert.equal((await inspect('runtimeClear')).bound, false)
})

test('service management keeps the resolved mount and checks the original container before restart', async t => {
  const { inspect, state, calls } = fixture(t)
  state.policy = 'danger-full-access'
  const container = { name: 'app', id: 'first', running: true, status: 'running', networkMode: 'bridge',
    mounts: [{ source: '/srv/project', target: '/app' }], ports: [] }
  const spec = { name: 'web', command: 'serve', container: 'app' }
  state.worker = req => {
    if (req.op === 'runtimeInspect') return { available: true, containers: [container] }
    if (req.op === 'log') return { ...spec, containerId: 'first' }
    return {}
  }
  await inspect('serviceStart', spec)
  assert.equal(calls.at(-1).directory, '/app')
  assert.equal(calls.at(-1).containerId, 'first')
  await inspect('serviceRestart', { id: 'web' })
  assert.equal(calls.at(-1).expectedId, 'first')
  container.id = 'second'
  await assert.rejects(inspect('serviceRestart', { id: 'web' }), /no longer available/)
  await inspect('runtimeBind', { container: 'app' })
  await assert.rejects(inspect('serviceStart', { ...spec, expectedId: 'first' }), /Container ID changed/)
  await assert.rejects(inspect('serviceRestart', { id: 'web' }), /Rebind the original/)
  state.policy = 'workspace-write'
  await assert.rejects(inspect('serviceStop', { id: 'web' }), /full access/)
  assert.equal(calls.filter(c => c.op === 'serviceRestart').length, 1)
})

test('task controls authorize saved targets, including services and policy changes during lookup', async t => {
  const { http, state, calls } = fixture(t)
  const { scope } = await http('info')
  const request = { scope, id: 'record', confirmed: true, container: '', expectedId: 'untrusted' }
  let saved = { kind: 'task', container: 'dev', containerId: null, status: 'running' }
  state.worker = req => req.op === 'log' ? saved : { status: 'stopping' }
  for (const op of ['cancel', 'forget']) assert.equal((await http(op, request)).status, 403)
  saved = { ...saved, kind: 'service', containerId: 'original', owned: true }
  for (const op of ['cancel', 'serviceStop', 'serviceRestart']) assert.equal((await http(op, request)).status, 403)
  assert.ok(calls.every(req => req.op === 'log' && req.metadataOnly))

  state.policy = 'danger-full-access'
  assert.equal((await http('cancel', request)).status, 'stopping')
  assert.equal(calls.at(-1).op, 'serviceStop')
  assert.equal(calls.at(-1).expectedContainer, 'dev')
  assert.equal(calls.at(-1).expectedId, 'original')
  assert.equal(calls.at(-1).expectedKind, 'service')
  saved = { ...saved, status: 'unknown', error: 'Missing supervisor heartbeat' }
  for (const op of ['cancel', 'forget', 'serviceStop', 'serviceRestart']) {
    const result = await http(op, request)
    assert.equal(result.status, 409)
    assert.match(result.error, /heartbeat/)
    assert.equal(calls.at(-1).op, 'log')
  }
  saved = { kind: 'task', status: 'running' }
  state.worker = () => { state.policy = 'workspace-write'; return saved }
  assert.equal((await http('cancel', request)).status, 403)
  assert.equal(calls.at(-1).op, 'log')
  state.worker = req => req.op === 'log' ? saved : { status: 'stopping' }
  assert.equal((await http('cancel', request)).status, 'stopping')
  assert.equal(calls.at(-1).op, 'cancel')
  assert.equal(calls.at(-1).expectedContainer, null)
})

test('quick preview chooses a separate loopback listener and releases it on close or scope change', async t => {
  const { http, inspect, binding, state } = fixture(t)
  const service = createServer().listen(0, '127.0.0.1')
  t.after(() => service.close())
  await once(service, 'listening')
  const { scope } = await http('info')
  const args = { scope, autoListen: true, targetPort: service.address().port }
  assert.equal((await http('preview', args)).status, 403)
  await assert.rejects(inspect('preview', args), /unsupported/)
  args.confirmed = true
  const { url, targetPort } = await http('preview', args)
  assert.equal(new URL(url).hostname, '127.0.0.1')
  assert.notEqual(Number(new URL(url).port), targetPort)
  assert.equal(targetPort, service.address().port)
  assert.equal((await http('preview', { ...args, listenPort: 0 })).status, 400)
  assert.equal((await http('preview', { ...args, targetPort: 80 })).status, 400)
  assert.equal((await http('info')).preview, url)
  state.worker = () => ({ services: [], ports: [] })
  assert.equal((await http('liveSummary')).preview, url)
  assert.equal((await http('closePreview', args)).closed, true)
  assert.equal((await http('info')).preview, '')
  const listenPort = Number(new URL(url).port)
  assert.equal((await http('preview', { ...args, listenPort, autoListen: false })).url, url)
  binding.ws = '/srv/another'
  assert.equal((await http('info')).preview, '')
  const reused = createServer().listen(listenPort, '127.0.0.1')
  t.after(() => reused.close())
  await once(reused, 'listening')
})

test('a disposed session cannot finish starting a preview', async t => {
  const { http, binding, dispose } = fixture(t)
  const { scope } = await http('info')
  const connecting = Promise.withResolvers()
  const connected = Promise.withResolvers()
  binding.pool.connect = () => { connecting.resolve(); return connected.promise }
  const opening = http('preview', { scope, autoListen: true, confirmed: true, targetPort: 8080 })
  await connecting.promise
  dispose()
  const client = new EventEmitter()
  connected.resolve(client)
  assert.equal((await opening).status, 409)
  assert.equal(client.listenerCount('close'), 0)
  assert.equal((await http('info')).preview, '')
})

test('bound container preview selects published TCP over a same-number host port and rejects stale mappings', async t => {
  const { inspect, http, state, calls } = fixture(t)
  state.policy = 'danger-full-access'
  const { scope } = await http('info')
  const container = { name: 'dev', id: 'abc123', running: true, status: 'running', networkMode: 'bridge',
    mounts: [{ source: '/srv/project', target: '/app' }], ports: [
      { containerPort: 3000, hostPort: 15200, protocol: 'udp', hostIp: '0.0.0.0' },
      { containerPort: 3000, hostPort: 15300, protocol: 'tcp', hostIp: '::1' },
      { containerPort: 3000, hostPort: 15400, protocol: 'tcp', hostIp: '127.0.0.1' },
    ] }
  const service = { status: 'running', label: 'web', port: 3000, container: 'dev', containerId: 'abc123' }
  state.worker = req => req.op === 'runtimeInspect'
    ? { available: true, containers: [container] }
    : { services: [service], ports: [{ scope: 'host', port: 3000 }] }
  const args = { scope, confirmed: true, autoListen: true, containerPort: 3000, targetPort: 15400 }
  assert.equal((await http('preview', args)).status, 409)
  await inspect('runtimeBind', { container: 'dev' })
  const { ports } = await http('liveSummary')
  assert.equal(ports.find(p => p.scope === 'host').targetPort, 3000)
  assert.equal(ports.find(p => p.scope === 'container-published').targetPort, 15400)
  assert.equal((await http('preview', args)).targetPort, 15400)
  assert.equal(calls.at(-1).expectedId, 'abc123')
  await inspect('runtimeClear')
  assert.equal((await http('info')).preview, '')
  await inspect('runtimeBind', { container: 'dev' })
  container.ports[2].hostPort = 15500
  assert.equal((await http('preview', args)).status, 409)
  container.ports.pop()
  assert.equal((await http('preview', args)).status, 409)
  container.id = 'replaced'
  assert.match((await http('preview', args)).error, /CONTAINER_REPLACED/)
})

test('agent and UI serialize writes while liveSummary remains available', async t => {
  const { inspect, http, state } = fixture(t)
  const { scope } = await http('info')
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  state.worker = req => {
    if (req.op !== 'serviceStart') return {}
    started.resolve()
    return pending.promise
  }
  const start = inspect('serviceStart', { name: 'web', command: 'serve' })
  await started.promise
  assert.equal((await http('collabCreate', { scope, confirmed: true })).status, 409)
  assert.equal((await http('liveSummary', { scope })).status, 200)
  pending.resolve({ id: 'web' })
  assert.equal((await start).id, 'web')
  assert.equal((await http('collabCreate', { scope, confirmed: true })).status, 200)
})

const digest = 'sha256:' + 'a'.repeat(64)
const remote = { transport: 'ssh', machineRef: 'dev', sourceRoot: '/srv/project' }
const hostRuntime = { kind: 'host', os: 'linux', arch: 'amd64', tools: [{ name: 'node', version: '>=22 <25' }] }
const dockerRuntime = { ...hostRuntime, kind: 'docker', image: { name: 'builder', digest } }
const response = 'platform Linux x86_64\ntool node v22.9.0\nunidock-end\n'

function bundle(t, runtime) {
  const root = temp(t)
  const bundleDir = join(root, 'probe.ubundle')
  const spec = {
    apiVersion: 'unidock/v1', kind: 'AgentBundle',
    metadata: { name: 'probe', version: '1.0.0' }, source: { project: 'probe', vcs: 'none' }, runtime,
  }
  writeFileSync(join(root, 'unidock.yaml'), serializeBundleYaml(spec))
  packBundleDirectory({ projectDir: root, outDir: bundleDir })
  return { bundleDir, unidockHome: join(root, 'home'), target: remote, dryRun: true }
}

test('one batch SSH probe checks container tools, platform and registry digest before activation', t => {
  const calls = []
  const target = { ...remote, container: 'build-dev' }
  const probe = createSshPreflightProbe({ ...target, execFileImpl(...args) {
    calls.push(args)
    return 'registry/builder@' + digest + '\n' + response
  } })
  const options = { ...bundle(t, dockerRuntime), target, probe }
  const report = runBundle(options)
  assert.equal(report.status, 'READY')
  assert.equal(report.preflight.status, 'compatible')
  assert.equal(calls.length, 1)
  const [[bin, argv, opts]] = calls
  assert.equal(bin, 'ssh')
  assert.deepEqual(argv.slice(0, 4), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6'])
  assert.deepEqual(argv.slice(-5, -1), ['--', 'dev', 'sh', '-lc'])
  assert.equal(opts.shell, false)
  assert.equal(opts.timeout, 8000)
  const script = argv.at(-1)
  for (const cmd of ['uname -s', 'uname -m', 'command -v node', 'node --version', 'docker inspect',
    'build-dev', 'docker image inspect', 'RepoDigests', 'docker exec -w /']) assert.ok(script.includes(cmd), cmd)
  assert.ok(!script.includes(target.sourceRoot))
  const mismatch = createSshPreflightProbe({ ...target, execFileImpl: () =>
    'registry/builder@sha256:' + 'b'.repeat(64) + '\n' + response.replace('v22.9.0', 'v25.0.0') })
  const blocked = runBundle({ ...options, probe: mismatch })
  assert.equal(blocked.status, 'BLOCKED')
  assert.deepEqual(blocked.preflight.incompatible.map(i => i.field), ['runtime.image.digest', 'runtime.tools.node'])
})

test('the quoted probe executes as one shell argument and uses pinned Docker identifiers', { skip: process.platform === 'win32' }, () => {
  const probe = createSshPreflightProbe({ ...remote, container: 'builder', execFileImpl(bin, argv, opts) {
    // Reproduce the two shell parsing layers offline. No Docker daemon or network.
    const script = execFileSync('/bin/sh', ['-c', 'printf "%s" ' + argv.at(-1)], opts)
    const docker = `docker() {
      case "$1" in
        inspect) echo "container-id image-id" ;;
        image) [ "$5" = image-id ] && echo "test/builder@${digest}" ;;
        exec) [ "$4" = container-id ] || exit 1; shift 4; "$@" ;;
        *) exit 1 ;;
      esac
    }`
    return execFileSync('/bin/sh', ['-c', docker + '\n' + script], opts)
  } })
  const facts = probe({ runtime: { ...dockerRuntime, tools: [{ name: 'git' }, { name: 'unidock-absent' }] } })
  assert.equal(facts.reachable, true)
  assert.equal(facts.imageDigest, digest)
  assert.match(facts.toolVersions.git, /^\d+\.\d+/)
  assert.equal(facts.tools['unidock-absent'], undefined)
})

test('unreachable, incomplete and invalid SSH probes never supply local capabilities', t => {
  const options = bundle(t, hostRuntime)
  for (const execFileImpl of [
    () => { throw Object.assign(new Error('Permission denied (password)'), { status: 255 }) },
    () => { throw Object.assign(new Error(), { code: 'ETIMEDOUT' }) },
    () => 'platform Linux x86_64\n',
  ]) {
    const probe = createSshPreflightProbe({ ...remote, execFileImpl })
    const facts = probe({ runtime: hostRuntime })
    assert.equal(facts.reachable, false)
    assert.match(facts.error, /SSH/)
    assert.equal(facts.os, undefined)
    const report = runBundle({ ...options, dryRun: false, probe })
    assert.equal(report.status, 'BLOCKED')
    assert.equal(report.instanceDir, null)
    assert.ok(report.preflight.missing.some(m => m.field === 'target.reachable'))
  }
  let calls = 0
  for (const args of [{ machineRef: '-V' }, { container: 'bad;exit' }, { container: '-h' }, {}]) {
    const probe = createSshPreflightProbe({ ...remote, ...args, execFileImpl() { calls++ } })
    assert.equal(probe({ runtime: dockerRuntime }).reachable, false)
  }
  const probe = createSshPreflightProbe({ ...remote, execFileImpl() { calls++ } })
  assert.equal(probe({ runtime: { ...hostRuntime, tools: [{ name: 'git;exit' }] } }).reachable, false)
  assert.equal(calls, 0)
})

test('runBundle selects SSH by default and blocks missing or unverified tool versions', { skip: process.platform === 'win32' }, t => {
  const options = bundle(t, hostRuntime)
  const bin = temp(t)
  const previous = process.env.PATH
  t.after(() => { process.env.PATH = previous })
  process.env.PATH = bin + ':' + previous
  const fakeSsh = stdout => writeFileSync(join(bin, 'ssh'), "#!/bin/sh\nprintf '%s' '" + stdout + "'\n", { mode: 0o700 })
  fakeSsh(response)
  assert.equal(runBundle(options).status, 'READY')
  for (const stdout of [response.replace('v22.9.0', ''), response.replace('node', 'other')]) {
    fakeSsh(stdout)
    const report = runBundle(options)
    assert.equal(report.status, 'BLOCKED')
    assert.equal(report.preflight.missing[0].field, 'runtime.tools.node')
  }
  fakeSsh('')
  assert.equal(runBundle(options).status, 'BLOCKED')
})

test('Docker task confirmation binds one immutable reviewed command, directory and container', async t => {
  const { state, calls, http } = fixture(t)
  const { scope } = await http('info')
  const live = { id: 'a'.repeat(64), name: 'dev', running: true, status: 'running',
    mounts: [{ source: '/srv', target: '/mnt', readOnly: true }] }
  state.worker = req => req.op === 'runtimeInspect' ? { containers: [live] } : { id: 'job' }
  const spec = { command: 'make', label: 'compile', container: 'dev', scope }
  assert.equal((await http('planTask', spec)).status, 403)
  state.policy = 'danger-full-access'
  assert.equal((await http('launch', { ...spec, confirmed: true })).ok, false)
  const { token, steps } = await http('planTask', spec)
  assert.equal(steps[0].directory, '/mnt/project')
  assert.equal(steps[0].docker.runtime.mounts[0].readOnly, true)
  const confirm = { scope, token, confirmed: true }
  assert.equal((await http('startFlow', confirm)).ok, false)
  assert.equal((await http('launch', { ...confirm, command: 'false', directory: '/', container: 'other' })).id, 'job')
  const launch = calls.at(-1)
  assert.equal(launch.command, 'make')
  assert.equal(launch.directory, '/mnt/project')
  assert.equal(launch.containerId, live.id)
  assert.equal((await http('launch', confirm)).ok, false)
  const next = await http('planTask', spec)
  live.id = 'b'.repeat(64)
  assert.match((await http('launch', { ...confirm, token: next.token })).error, /REPLACED/)
  assert.equal(calls.filter(req => req.op === 'launch').length, 1)
})
