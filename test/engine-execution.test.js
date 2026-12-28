// Unit tests for PR 4 pure-Node execution modules:
// segmented 2 MiB head + 6 MiB tail log buffer, service ownership validation,
// and container-vs-host preview port safety.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  SegmentedLogBuffer,
  assembleSegmentedLog,
  filterLogLines,
} from '../lib/engine/execution/log-buffer.js'
import {
  assertManagedService,
  resolvePreviewCandidates,
  validateServiceSpec,
} from '../lib/engine/execution/services.js'

test('SegmentedLogBuffer preserves head and tail when total output exceeds limit', () => {
  const buf = new SegmentedLogBuffer({ headLimit: 16, tailLimit: 24 })
  buf.append('HEAD_START_00001')
  buf.append('MIDDLE_NOISE_'.repeat(20))
  buf.append('FINAL_LINK_ERROR_999999!')

  assert.equal(buf.truncated, true)
  assert.ok(buf.omittedBytes > 0)
  const text = buf.toString()
  assert.ok(text.startsWith('HEAD_START_00001'))
  assert.ok(text.endsWith('FINAL_LINK_ERROR_999999!'))
  assert.match(text, /unidock log truncated: \d+ bytes omitted/)
})

test('SegmentedLogBuffer does not emit truncation banner when output fits within head+tail', () => {
  const buf = new SegmentedLogBuffer({ headLimit: 10, tailLimit: 20 })
  buf.append('0123456789abcdefghij')
  assert.equal(buf.truncated, false)
  assert.equal(buf.omittedBytes, 0)
  assert.equal(buf.toString(), '0123456789abcdefghij')
})

test('assembleSegmentedLog handles legacy single-head logs and segmented logs cleanly', () => {
  const legacy = assembleSegmentedLog({ head: 'old log output', totalBytes: 14, truncated: false })
  assert.equal(legacy.buffer.toString(), 'old log output')
  assert.equal(legacy.truncated, false)

  const segmented = assembleSegmentedLog({
    head: 'start\n',
    tail: 'fatal: undefined reference\n',
    totalBytes: 10000,
    truncated: true,
  })
  assert.equal(segmented.truncated, true)
  assert.ok(segmented.buffer.toString().includes('start\n'))
  assert.ok(segmented.buffer.toString().includes('fatal: undefined reference\n'))
  assert.equal(filterLogLines('info ok\nERROR: bad\ninfo 2\nerror: worse', { query: 'error' }).length, 2)
})

test('validateServiceSpec and assertManagedService enforce input and ownership guards', () => {
  const valid = validateServiceSpec({ name: 'api-server', command: 'npm run dev', port: 3000 })
  assert.equal(valid.name, 'api-server')
  assert.equal(valid.port, 3000)

  assert.throws(() => validateServiceSpec({ name: '../bad', command: 'node a.js' }), /Service name/)
  assert.throws(() => validateServiceSpec({ name: 'api', command: '   ' }), /Invalid service command/)
  assert.throws(() => validateServiceSpec({ name: 'api', command: 'node a.js', port: 80 }), /1024 and 65535/)

  assert.doesNotThrow(() => assertManagedService({ id: 'svc1', kind: 'service', owned: true }))
  assert.throws(() => assertManagedService({ id: 'ext1', kind: 'external', owned: false }), /external or unowned/)
  assert.throws(() => assertManagedService({ id: 'job1', kind: 'task', owned: true }), /external or unowned/)
})

test('resolvePreviewCandidates prevents confusing unpublished container ports with SSH host localhost', () => {
  const dockerResult = resolvePreviewCandidates({
    runtime: { kind: 'docker', instanceId: 'cid1' },
    listeningPorts: [
      { port: 3000, process: 'node', owned: true },
      { port: 5173, process: 'vite', owned: true },
    ],
    containerPublishedPorts: [
      { containerPort: 3000, hostPort: 13000, hostIp: '127.0.0.1' },
    ],
  })
  assert.equal(dockerResult.length, 2)
  assert.equal(dockerResult[0].port, 3000)
  assert.equal(dockerResult[0].targetPort, 13000)
  assert.equal(dockerResult[0].previewable, true)
  assert.equal(dockerResult[0].scope, 'container-published')

  assert.equal(dockerResult[1].port, 5173)
  assert.equal(dockerResult[1].targetPort, null)
  assert.equal(dockerResult[1].previewable, false)
  assert.equal(dockerResult[1].scope, 'container-private')
  assert.match(dockerResult[1].reason, /not published/)

  const hostNetResult = resolvePreviewCandidates({
    runtime: { kind: 'docker', instanceId: 'cid2' },
    containerNetworkMode: 'host',
    listeningPorts: [{ port: 8080, process: 'go-api', owned: true }],
  })
  assert.equal(hostNetResult[0].previewable, true)
  assert.equal(hostNetResult[0].targetPort, 8080)
  assert.equal(hostNetResult[0].scope, 'host-network')
})

test('quick preview only offers ports reachable through IPv4 loopback over TCP', () => {
  const host = resolvePreviewCandidates({
    listeningPorts: ['127.0.0.1', '0.0.0.0', '*', '::1', '192.0.2.1'].map((bind, i) => ({ port: 8000 + i, bind })),
  })
  assert.deepEqual(host.map(p => p.previewable), [true, true, true, false, false])
  const ports = resolvePreviewCandidates({
    runtime: { kind: 'docker' }, listeningPorts: [{ port: 8080 }],
    containerPublishedPorts: [
      { protocol: 'udp', hostIp: '127.0.0.1', containerPort: 8080, hostPort: 18080 },
      { protocol: 'tcp', hostIp: '::', containerPort: 8080, hostPort: 18081 },
    ],
  })
  assert.equal(ports[0].previewable, false)
})
