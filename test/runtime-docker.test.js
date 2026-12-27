import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkspaceDescriptor } from '../lib/engine/core/workspace.js'
import { buildHostRuntimeTarget, createHostNetwork, createHostRuntime } from '../lib/engine/runtime/host.js'
import {
  buildDockerRuntimeTarget,
  resolveContainerPreviewPort,
  resolveContainerWorkspaceMount,
  verifyDockerTargetConsistency,
} from '../lib/engine/runtime/docker.js'

const root = '/home/dev/app'
const mount = { source: root, target: '/work', readOnly: false }
const port = { containerPort: 8080, protocol: 'tcp', hostIp: '127.0.0.1', hostPort: 38080 }
const live = {
  id: 'a'.repeat(64), name: 'dev-api', image: 'node:22', imageDigest: 'sha256:' + 'b'.repeat(64),
  status: 'running', running: true, workingDir: '/opt', mounts: [mount], ports: [port], networkMode: 'bridge',
}

test('both runtime modules load in standalone Node without a DSH host', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { createHostRuntime } from './lib/engine/runtime/host.js'
    import { buildDockerRuntimeTarget } from './lib/engine/runtime/docker.js'
    console.log(createHostRuntime().kind, buildDockerRuntimeTarget({ id: 'c1' }, '/src').runtime.kind)
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' })
  assert.equal(out.trim(), 'ssh docker')
})

test('host runtime and network produce the PR 2 SSH revision', () => {
  const options = { machineRef: 'devbox', cwd: root + '/', os: 'linux', arch: 'amd64', tools: [{ name: 'git', version: '2' }] }
  const runtime = createHostRuntime(options)
  const network = createHostNetwork(options)
  assert.equal(runtime.kind, 'ssh')
  assert.equal(runtime.cwd, root)
  assert.equal(runtime.os, options.os)
  assert.equal(runtime.arch, options.arch)
  assert.deepEqual(runtime.tools, options.tools)
  assert.deepEqual(network, { kind: 'ssh-host', namespaceRef: 'devbox', accessVia: 'ssh-host' })
  const { targetRevision } = createWorkspaceDescriptor({ source: { alias: 'devbox', root } })
  assert.deepEqual(buildHostRuntimeTarget(options), { runtime, network, targetRevision })
})

test('bind matching handles exact, nested, root and deepest read-only mappings', () => {
  assert.deepEqual(resolveContainerWorkspaceMount(root + '/', [mount]), {
    matched: true, containerCwd: '/work', mount, readOnly: false, warning: '',
  })
  const deep = { source: root + '/pkg/', target: '/src/', readOnly: true }
  const result = resolveContainerWorkspaceMount(root + '/pkg/lib', [mount, deep])
  assert.equal(result.containerCwd, '/src/lib')
  assert.equal(result.mount.source, root + '/pkg')
  assert.equal(result.readOnly, true)
  assert.match(result.warning, /read-only/)
  assert.equal(resolveContainerWorkspaceMount(root, [{ source: '/', target: '/host' }]).containerCwd, '/host' + root)
  assert.equal(resolveContainerWorkspaceMount(root + '/lib', [{ ...mount, target: '/' }]).containerCwd, '/lib')
})

test('siblings, traversal, shadowed paths and missing binds never imply shared source', () => {
  for (const [path, mounts] of [
    [root + '2', [mount]], [root + '/../other', [mount]], [root, []],
    [root + '/lib', [mount, { source: '/elsewhere', target: '/work/lib' }]],
  ]) {
    const result = resolveContainerWorkspaceMount(path, mounts)
    assert.equal(result.matched, false)
    assert.equal(result.containerCwd, '')
    assert.equal(result.mount, null)
    assert.equal(result.readOnly, false)
    assert.match(result.warning, /bind mount/)
  }
})

test('Docker target includes the mapped cwd, namespace, ports and PR 2 revision', () => {
  const target = buildDockerRuntimeTarget(live, root + '/src')
  assert.deepEqual(target.runtime, {
    kind: 'docker', instanceId: live.id, name: live.name, image: live.image, imageDigest: live.imageDigest,
    cwd: '/work/src', mounts: [mount], mountVerified: true, mountWarning: '',
  })
  assert.deepEqual(target.network, {
    kind: 'container', namespaceRef: live.id, accessVia: 'ssh-host', publishedPorts: [port],
  })
  const descriptor = createWorkspaceDescriptor({ source: { root: root + '/src' }, ...target })
  assert.equal(target.targetRevision, descriptor.targetRevision)
  assert.equal(verifyDockerTargetConsistency(descriptor, live).ok, true)
})

test('fallback cwd and arbitrary overrides remain unverified', () => {
  const fallback = buildDockerRuntimeTarget(live, '/unmounted')
  assert.equal(fallback.runtime.cwd, live.workingDir)
  assert.equal(fallback.runtime.mountVerified, false)
  assert.ok(fallback.runtime.mountWarning)
  const override = buildDockerRuntimeTarget(live, root, { cwdOverride: '/other/' })
  assert.equal(override.runtime.cwd, '/other')
  assert.equal(override.runtime.mountVerified, false)
  assert.ok(override.runtime.mountWarning)
  assert.equal(verifyDockerTargetConsistency(override, live).ok, true)
  assert.throws(() => buildDockerRuntimeTarget(live, root, { cwdOverride: '../unsafe' }), /Absolute/)
})

test('live checks reject stopped and same-name replacement containers, mount drift and stale revisions', () => {
  const saved = buildDockerRuntimeTarget(live, root)
  const check = changes => verifyDockerTargetConsistency(saved, { ...live, ...changes })
  assert.throws(() => check({ running: false }), { code: 'CONTAINER_NOT_RUNNING' })
  assert.throws(() => check({ status: 'paused' }), /CONTAINER_NOT_RUNNING/)
  assert.throws(() => check({ id: 'c'.repeat(64) }), { code: 'CONTAINER_REPLACED' })
  for (const mounts of [[], [{ ...mount, source: '/other' }], [{ ...mount, target: '/new' }], [{ ...mount, readOnly: true }]]) {
    assert.notEqual(buildDockerRuntimeTarget({ ...live, mounts }, root).targetRevision, saved.targetRevision)
    assert.throws(() => check({ mounts }), { code: 'MOUNT_DRIFT' })
  }
  assert.throws(() => verifyDockerTargetConsistency({ ...saved, targetRevision: 'stale' }, live), /TARGET_REVISION_CHANGED/)
  assert.throws(() => verifyDockerTargetConsistency({ ...saved, runtime: { ...saved.runtime, cwd: '/' } }, live),
    /TARGET_REVISION_CHANGED/)
  const extra = { source: '/data', target: '/mnt' }
  const multi = buildDockerRuntimeTarget({ ...live, mounts: [mount, extra] }, root)
  assert.equal(verifyDockerTargetConsistency(multi, { ...live, mounts: [extra, mount] }).ok, true)
})

test('preview uses the published TCP host port or the host network', () => {
  for (const hostIp of ['127.0.0.1', '0.0.0.0']) {
    const ports = [{ ...port, protocol: 'udp', hostPort: 80 }, { ...port, hostIp }]
    assert.deepEqual(resolveContainerPreviewPort({ ...live, ports }, '8080'), { reachable: true, hostPort: 38080 })
  }
  assert.deepEqual(resolveContainerPreviewPort({ networkMode: 'host' }, 8080), { reachable: true, hostPort: 8080 })
})

test('preview refuses unpublished, non-loopback, stopped, invalid and UDP-only targets', () => {
  for (const changes of [
    { ports: [] }, { running: false }, { ports: [{ ...port, hostIp: '192.0.2.5' }] },
    { ports: [{ ...port, protocol: 'udp' }] }, { ports: [{ ...port, hostPort: 0 }] },
    { ports: [{ ...port, containerPort: 80 }] },
  ]) {
    const result = resolveContainerPreviewPort({ ...live, ...changes }, 8080)
    assert.equal(result.reachable, false)
    assert.ok(result.reason)
  }
  assert.equal(resolveContainerPreviewPort({ networkMode: 'host' }, 65536).reachable, false)
})

const python = spawnSync('python3', ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim()
const workerOptions = { skip: !python || process.platform === 'win32' }
const worker = ['core', 'runtime'].map(name =>
  readFileSync(new URL('../lib/studio/' + name + '.py', import.meta.url), 'utf8')).join('\n')

// Restrict PATH even when testing a missing CLI. Never contact a real daemon.
function dockerWorker(t, install = true) {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-docker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (install) writeFileSync(join(dir, 'docker'), `#!/bin/sh
exec "$PYTHON" -I - "$@" <<'PY'
import json, os, sys
args = sys.argv[1:]
mode = os.environ["MODE"]
ident = "a" * 64
image = "sha256:" + "f" * 64
if args == ["ps", "-q", "--no-trunc"]:
    if mode == "denied":
        sys.exit("permission denied")
    if mode == "many":
        for i in range(70):
            print("%064x" % i)
    elif mode != "empty":
        print(ident)
elif args[:2] == ["inspect", "--type=container"]:
    refs = args[2:]
    assert 0 < len(refs) <= 64
    if mode != "many":
        assert refs in ([ident], ["dev-api"])
    row = dict(Name="/dev-api", Image=image, Config=dict(Image="node:22", WorkingDir="/opt", Env=["SECRET=private"]),
               State=dict(Status="paused" if mode == "paused" else "running", Running=True),
               Mounts=[dict(Type="bind", Source="/home/dev/app", Destination="/work", RW=False),
                       dict(Type="volume", Source="/data", Destination="/cache", RW=True)],
               HostConfig=dict(NetworkMode="bridge"),
               NetworkSettings=dict(Ports={"8080/tcp": [dict(HostIp="127.0.0.1", HostPort="38080")],
                                           "5000/udp": None}))
    print(json.dumps([dict(row, Id=ident if ref == "dev-api" else ref) for ref in refs]))
elif args == ["image", "inspect", image]:
    if mode == "no-image":
        sys.exit("image not found")
    print(json.dumps([dict(Id=image, RepoDigests=["node@sha256:" + "b"*64, "node@sha256:" + "c"*64])]))
else:
    sys.exit("unexpected docker arguments")
PY
`, { mode: 0o700 })
  return (request = {}, mode = '') => {
    const input = worker + `
try:
    print(json.dumps(runtime_action(json.loads(os.environ["REQUEST"]))))
except ValueError as error:
    print(json.dumps(dict(error=str(error))))
`
    const env = { ...process.env, PATH: dir, PYTHON: python, MODE: mode, REQUEST: JSON.stringify({ op: 'runtimeInspect', ...request }) }
    return JSON.parse(execFileSync(python, ['-I', '-'], { cwd: dir, env, input, encoding: 'utf8' }))
  }
}

test('Python runtimeInspect projects only bind mounts, published ports and safe metadata', workerOptions, t => {
  const run = dockerWorker(t)
  const result = run()
  assert.equal(result.available, true, result.reason)
  assert.deepEqual(result.containers, [{ ...live, mounts: [{ ...mount, readOnly: true }] }])
  assert.equal(resolveContainerPreviewPort(result.containers[0], 8080).hostPort, 38080)
  assert.equal(run({ op: 'dockerInspect' }, 'no-image').containers[0].imageDigest, '')
  assert.equal(run({}, 'many').containers.length, 64)
  assert.deepEqual(run({}, 'empty'), { available: true, reason: '', containers: [] })
})

test('Python discovery degrades gracefully for missing or inaccessible Docker', workerOptions, t => {
  for (const result of [dockerWorker(t, false)(), dockerWorker(t)({}, 'denied')]) {
    assert.equal(result.available, false)
    assert.deepEqual(result.containers, [])
    assert.match(result.reason, /docker/i)
  }
})

test('Python verifies live names and IDs and rejects replacements, paused containers and options', workerOptions, t => {
  const run = dockerWorker(t)
  assert.equal(run({ containerId: live.id }).containers[0].id, live.id)
  assert.equal(run({ name: live.name, expectedId: live.id }).containers[0].id, live.id)
  assert.match(run({ name: live.name, expectedId: 'c'.repeat(64) }).error, /CONTAINER_REPLACED/)
  assert.match(run({ name: live.name, expectedId: live.id.slice(0, 12) }).error, /CONTAINER_REPLACED/)
  assert.match(run({ name: live.name }, 'paused').error, /CONTAINER_NOT_RUNNING/)
  assert.match(run({ name: '--help' }).error, /Invalid identifier/)
})
