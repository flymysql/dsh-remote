import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveRemoteProvider,
  buildDriverProviderMaterial,
  sanitizeProviderForReceipt,
  extractLocalDshProvider,
  RemoteAgentProviderError,
} from '../lib/engine/core/remote-agent-provider.js'

test('resolveRemoteProvider defaults to remote-own with zero exported credentials', () => {
  const r = resolveRemoteProvider({
    localProvider: { protocol: 'deepseek', apiKey: 'sk-secret-local-1234567890123456', model: 'deepseek-chat' },
    remoteProfile: { protocol: 'openai', model: 'gpt-4o' },
  })
  assert.equal(r.source, 'remote-own')
  assert.equal(r.apiKey, '')
  assert.equal(r.model, 'gpt-4o')
  assert.equal(r.protocol, 'openai')
})

test('resolveRemoteProvider refuses inherit mode without explicit allowInherit opt-in', () => {
  assert.throws(
    () => resolveRemoteProvider({
      mode: 'inherit',
      localProvider: { protocol: 'deepseek', apiKey: 'sk-secret-local-1234567890123456' },
    }),
    (err) => err instanceof RemoteAgentProviderError && err.code === 'INHERIT_NOT_AUTHORIZED',
  )
})

test('resolveRemoteProvider allows inherit mode when explicitly authorized and validates protocol', () => {
  const r = resolveRemoteProvider({
    mode: 'inherit',
    allowInherit: true,
    localProvider: {
      protocol: 'openai-compatible',
      baseURL: 'https://gateway.example.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-secret-local-1234567890123456',
    },
    supportedProtocols: ['openai', 'anthropic'],
  })
  assert.equal(r.source, 'inherit')
  assert.equal(r.protocol, 'openai')
  assert.equal(r.baseURL, 'https://gateway.example.com/v1')
  assert.equal(r.model, 'deepseek-chat')
  assert.equal(r.apiKey, 'sk-secret-local-1234567890123456')

  assert.throws(
    () => resolveRemoteProvider({
      mode: 'inherit',
      allowInherit: true,
      localProvider: { protocol: 'google', apiKey: 'sk-secret-local-1234567890123456' },
      supportedProtocols: ['openai'],
    }),
    (err) => err instanceof RemoteAgentProviderError && err.code === 'PROTOCOL_UNSUPPORTED',
  )
})

test('resolveRemoteProvider rejects non-http URLs and embedded URI credentials', () => {
  assert.throws(
    () => resolveRemoteProvider({
      mode: 'task',
      taskProvider: { protocol: 'openai', baseURL: 'file:///etc/passwd', apiKey: 'sk-12345678901234567890' },
    }),
    (err) => err.code === 'INVALID_PROVIDER_CONFIG',
  )
  assert.throws(
    () => resolveRemoteProvider({
      mode: 'task',
      taskProvider: { protocol: 'openai', baseURL: 'https://user:pass@api.example.com/v1', apiKey: 'sk-12345678901234567890' },
    }),
    (err) => err.code === 'INVALID_PROVIDER_CONFIG',
  )
})

test('buildDriverProviderMaterial maps dsh-headless and pi without leaking secrets into receipts', () => {
  const resolved = resolveRemoteProvider({
    mode: 'inherit',
    allowInherit: true,
    localProvider: {
      protocol: 'openai',
      baseURL: 'https://proxy.example.com/v1',
      model: 'gpt-4.1',
      apiKey: 'sk-test-key-1234567890123456',
    },
  })

  const dshMat = buildDriverProviderMaterial('dsh-headless', resolved)
  assert.equal(dshMat.env.OPENAI_API_KEY, 'sk-test-key-1234567890123456')
  assert.equal(dshMat.env.OPENAI_BASE_URL, 'https://proxy.example.com/v1')
  assert.deepEqual(dshMat.files, [])

  const piMat = buildDriverProviderMaterial('pi', resolved)
  assert.equal(piMat.env.PI_SKIP_VERSION_CHECK, '1')
  assert.equal(piMat.env.PI_TELEMETRY, '0')
  assert.equal(piMat.env.DSH_REMOTE_AGENT_API_KEY, 'sk-test-key-1234567890123456')
  assert.equal(piMat.files.length, 1)
  assert.equal(piMat.files[0].relPath, 'pi-agent/models.json')
  assert.equal(piMat.files[0].mode, 0o600)
  const parsedModels = JSON.parse(piMat.files[0].content)
  assert.equal(parsedModels.providers.openai.baseUrl, 'https://proxy.example.com/v1')
  assert.equal(parsedModels.providers.openai.apiKey, '$DSH_REMOTE_AGENT_API_KEY')

  const receipt = sanitizeProviderForReceipt(resolved)
  assert.equal(receipt.apiKey, undefined)
  assert.equal(receipt.source, 'inherit')
  assert.equal(receipt.model, 'gpt-4.1')
})

test('extractLocalDshProvider reads active DSH session model, env, and .env gateway config', () => {
  const local = extractLocalDshProvider({
    selection: { provider: 'deepseek', model: 'deepseek-reasoner' },
    env: {},
    dotenvText: 'DEEPSEEK_API_KEY=sk-local-ds-1234567890123456\nDEEPSEEK_BASE_URL=https://gw.example.com/v1\n',
  })
  assert.equal(local.protocol, 'deepseek')
  assert.equal(local.model, 'deepseek-reasoner')
  assert.equal(local.baseURL, 'https://gw.example.com/v1')
  assert.equal(local.apiKey, 'sk-local-ds-1234567890123456')

  // auto mode inherits local DSH config by default when allowInherit=true,
  // and falls back to remote-own when no local key is available.
  const autoInherited = resolveRemoteProvider({ mode: 'auto', allowInherit: true, localProvider: local })
  assert.equal(autoInherited.source, 'inherit')
  assert.equal(autoInherited.model, 'deepseek-reasoner')

  const autoFallback = resolveRemoteProvider({ mode: 'auto', allowInherit: true, localProvider: null })
  assert.equal(autoFallback.source, 'remote-own')
  assert.equal(autoFallback.apiKey, '')

  // Negative regression: mode='auto' without explicit allowInherit=true must
  // NEVER export local credentials even when localProvider is present.
  const deniedExplicit = resolveRemoteProvider({ mode: 'auto', allowInherit: false, localProvider: local })
  assert.equal(deniedExplicit.source, 'remote-own')
  assert.equal(deniedExplicit.apiKey, '')

  const deniedOmitted = resolveRemoteProvider({ mode: 'auto', localProvider: local })
  assert.equal(deniedOmitted.source, 'remote-own')
  assert.equal(deniedOmitted.apiKey, '')
})

test('high-low model tiering overlays selected tier onto inherited or task provider without leaking tier secrets', () => {
  const local = { protocol: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-local-1234567890123456' }
  const resolved = resolveRemoteProvider({
    mode: 'auto',
    allowInherit: true,
    localProvider: local,
    tierPolicy: {
      strategy: 'high-low',
      selectedTier: 'low',
      high: { protocol: 'deepseek', model: 'deepseek-reasoner' },
      low: { protocol: 'deepseek', model: 'deepseek-chat' },
    },
  })
  assert.equal(resolved.source, 'inherit')
  assert.equal(resolved.model, 'deepseek-chat')
  const receipt = sanitizeProviderForReceipt(resolved)
  assert.deepEqual(receipt.tierPolicy, { strategy: 'high-low', selectedTier: 'low' })
  assert.equal(receipt.apiKey, undefined)
})
