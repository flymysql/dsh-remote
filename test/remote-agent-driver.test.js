import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  listRemoteAgentDrivers,
  getRemoteAgentDriver,
  registerRemoteAgentDriver,
  unregisterRemoteAgentDriver,
  parseRemoteAgentOutput,
  RemoteAgentDriverError,
} from '../lib/engine/core/remote-agent-driver.js'
import { resolveRemoteProvider, buildDriverProviderMaterial } from '../lib/engine/core/remote-agent-provider.js'

test('built-in registry ships dsh-headless and pi drivers', () => {
  const ids = listRemoteAgentDrivers().map(d => d.id)
  assert.deepEqual(ids, ['dsh-headless', 'pi'])
})

test('dsh-headless builds strict argv with prompt on stdin and never embeds API keys in argv', () => {
  const driver = getRemoteAgentDriver('dsh-headless')
  const resolved = resolveRemoteProvider({
    mode: 'inherit',
    allowInherit: true,
    localProvider: { protocol: 'deepseek', apiKey: 'sk-super-secret-1234567890123456' },
    supportedProtocols: driver.supportedProtocols,
  })
  const mat = buildDriverProviderMaterial('dsh-headless', resolved)
  const spec = driver.buildLaunchSpec({
    prompt: 'Fix the failing build and run tests\nwith `quotes` and $VARS',
    permissionMode: 'workspace-write',
    sessionId: 'sess-001',
    providerMaterial: mat,
  })
  assert.deepEqual(spec.argv, ['dsh', '--profile', 'headless', '--json', '--permission-mode', 'workspace-write', '--session-id', 'sess-001', '-'])
  assert.match(spec.stdin, /Fix the failing build/)
  assert.equal(spec.argv.join(' ').includes('sk-super-secret'), false)
  assert.equal(spec.env.DEEPSEEK_API_KEY, 'sk-super-secret-1234567890123456')
})

test('pi builds strict argv with JSON mode, session dir, and custom models.json config subdir', () => {
  const driver = getRemoteAgentDriver('pi')
  const resolved = resolveRemoteProvider({
    mode: 'task',
    taskProvider: {
      protocol: 'openai',
      baseURL: 'https://api.custom.example/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-pi-secret-1234567890123456',
    },
    supportedProtocols: driver.supportedProtocols,
  })
  const mat = buildDriverProviderMaterial('pi', resolved)
  const spec = driver.buildLaunchSpec({
    prompt: 'Refactor parser module',
    sessionDir: '/tmp/task-1/session',
    providerMaterial: mat,
  })
  assert.deepEqual(spec.argv, ['pi', '-p', '--mode', 'json', '--provider', 'openai', '--model', 'gpt-4o-mini', '--session-dir', '/tmp/task-1/session'])
  assert.equal(spec.argv.includes('--api-key'), false)
  assert.equal(spec.agentConfigSubdir, 'pi-agent')
  assert.equal(spec.agentConfigEnvVar, 'PI_CODING_AGENT_DIR')
  assert.equal(spec.files.length, 1)
})

test('parseRemoteAgentOutput normalizes dsh-headless and pi JSONL and redacts secrets', () => {
  const dshLog = [
    JSON.stringify({ type: 'tool/call', time: 1, data: { name: 'edit', input: { path: 'src/app.js' } } }),
    JSON.stringify({ type: 'tool/result', time: 2, data: { name: 'edit', summary: 'ok' } }),
    JSON.stringify({ type: 'turn/end', time: 3, data: { text: 'Done; leaked sk-1234567890abcdef12345678' } }),
  ].join('\n')
  const dshParsed = parseRemoteAgentOutput('dsh-headless', dshLog)
  assert.equal(dshParsed.toolCalls, 1)
  assert.deepEqual(dshParsed.filesTouched, ['src/app.js'])
  assert.equal(dshParsed.summary.includes('sk-1234567890abcdef12345678'), false)

  const piLog = [
    JSON.stringify({ type: 'tool_execution_start', toolName: 'edit', args: { file_path: 'lib/foo.ts' } }),
    JSON.stringify({ type: 'tool_execution_end', toolName: 'edit', isError: false }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'All tests pass.' }] } }),
    JSON.stringify({ type: 'agent_end' }),
  ].join('\n')
  const piParsed = parseRemoteAgentOutput('pi', piLog)
  assert.equal(piParsed.toolCalls, 1)
  assert.deepEqual(piParsed.filesTouched, ['lib/foo.ts'])
  assert.equal(piParsed.summary, 'All tests pass.')
})

test('pluggable registry allows registering custom headless drivers without touching built-ins', () => {
  registerRemoteAgentDriver({
    id: 'custom-cli',
    label: 'Custom CLI',
    supportedProtocols: ['openai'],
    buildLaunchSpec: ({ prompt }) => ({ argv: ['custom-cli', '--json'], stdin: prompt, env: {}, files: [] }),
    parseEvent: (line) => ({ kind: 'log', summary: line }),
  })
  try {
    assert.equal(getRemoteAgentDriver('custom-cli').label, 'Custom CLI')
    assert.equal(unregisterRemoteAgentDriver('pi'), false, 'built-in drivers cannot be unregistered')
  } finally {
    assert.equal(unregisterRemoteAgentDriver('custom-cli'), true)
  }
  assert.throws(() => getRemoteAgentDriver('nonexistent'), (err) => err instanceof RemoteAgentDriverError && err.code === 'UNKNOWN_DRIVER')
})
