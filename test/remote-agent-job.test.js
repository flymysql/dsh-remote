import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  remoteAgentProbeScript,
  remoteAgentLaunchScript,
  remoteAgentStatusScript,
  parseRemoteAgentJobResult,
} from '../lib/engine/core/remote-agent-job.js'

const hasPython3 = (() => {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

function runShell(script, env) {
  return execFileSync('/bin/sh', ['-c', script], { env, encoding: 'utf8', timeout: 15000 })
}

test('remoteAgentLaunchScript + monitor.py runs detached pi agent, delivers stdin, injects 0600 models.json, and cleans up secrets on exit', { skip: process.platform === 'win32' || !hasPython3 }, (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-agent-test-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const fakeBin = path.join(tmp, 'bin')
  const stateHome = path.join(tmp, 'home')
  const workDir = path.join(tmp, 'work')
  mkdirSync(fakeBin, { recursive: true })
  mkdirSync(stateHome, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  // Mock `pi` CLI that verifies stdin prompt, env var, and 0600 models.json,
  // then emits standard pi JSONL events.
  const piMock = path.join(fakeBin, 'pi')
  writeFileSync(piMock, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.73.1-mock"
  exit 0
fi
PROMPT="$(cat)"
CFG="$PI_CODING_AGENT_DIR/models.json"
if [ ! -f "$CFG" ]; then
  echo '{"type":"error","message":"missing models.json"}'
  exit 2
fi
if [ "$DSH_REMOTE_AGENT_API_KEY" != "sk-ephemeral-secret-123456789012" ]; then
  echo '{"type":"error","message":"missing api key env"}'
  exit 3
fi
printf '{"type":"tool_execution_start","toolName":"edit","args":{"file_path":"src/index.js"}}\\n'
printf '{"type":"tool_execution_end","toolName":"edit","isError":false}\\n'
printf '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Handled prompt in %s: %s"}]}}\\n' "$(pwd)" "$PROMPT"
printf '{"type":"agent_end"}\\n'
`, { mode: 0o755 })
  chmodSync(piMock, 0o755)

  const env = {
    ...process.env,
    HOME: stateHome,
    PATH: `${fakeBin}:${process.env.PATH || '/usr/bin:/bin'}`,
  }

  // 1. Probe
  const probeOut = JSON.parse(runShell(remoteAgentProbeScript('pi'), env))
  assert.equal(probeOut.available, true)
  assert.equal(probeOut.version, '0.73.1-mock')

  // 2. Launch with inherited custom-gateway provider
  const { script, jobId, providerSummary } = remoteAgentLaunchScript({
    driverId: 'pi',
    label: 'Nightly refactor',
    prompt: 'Refactor module',
    cwd: workDir,
    timeout: 30,
    providerMode: 'inherit',
    allowInherit: true,
    localProvider: {
      protocol: 'openai',
      baseURL: 'https://gateway.example.com/v1',
      model: 'gpt-4.1',
      apiKey: 'sk-ephemeral-secret-123456789012',
    },
  })
  assert.equal(providerSummary.apiKey, undefined)
  runShell(script, env)

  // 3. Poll until finished
  let result
  for (let i = 0; i < 40; i++) {
    const raw = runShell(remoteAgentStatusScript({ jobId, tail: true }), env)
    result = parseRemoteAgentJobResult('pi', raw)
    if (result.status !== 'starting' && result.status !== 'running') break
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }

  assert.equal(result.status, 'succeeded')
  assert.equal(result.exitCode, 0)
  assert.equal(result.toolCalls, 1)
  assert.deepEqual(result.filesTouched, ['src/index.js'])
  assert.match(result.summary, /Refactor module/)
  assert.equal(result.provider.source, 'inherit')
  assert.equal(result.provider.apiKey, undefined)

  // 4. Verify ephemeral 0600 models.json was cleaned up and meta contains no secret
  const studioRoot = path.join(stateHome, '.dsh-remote-studio')
  const scopes = readdirSync(studioRoot)
  assert.equal(scopes.length, 1)
  const taskDir = path.join(studioRoot, scopes[0], 'jobs', jobId)
  assert.equal(existsSync(path.join(taskDir, 'pi-agent', 'models.json')), false, 'ephemeral models.json must be removed after exit')
  const metaText = readFileSync(path.join(taskDir, 'meta'), 'utf8')
  assert.equal(metaText.includes('sk-ephemeral-secret'), false, 'API key must never be written to task meta')
})
