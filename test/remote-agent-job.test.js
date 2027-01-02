import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  remoteAgentProbeScript,
  remoteAgentLaunchScript,
  remoteAgentListScript,
  remoteAgentStatusScript,
  remoteAgentVerifyScript,
  parseRemoteAgentListResult,
  parseRemoteAgentJobResult,
  parseRemoteAgentVerifyResult,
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

test('remoteAgentLaunchScript + monitor.py runs detached pi agent, verifies $ENV models.json, session-dir, discovery list, and SIGKILL stale cleanup', { skip: process.platform === 'win32' || !hasPython3 }, (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-agent-test-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const fakeBin = path.join(tmp, 'bin')
  const stateHome = path.join(tmp, 'home')
  const workDir = path.join(tmp, 'work')
  mkdirSync(fakeBin, { recursive: true })
  mkdirSync(stateHome, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  // Mock `pi` CLI that verifies `--version`, `auth check --json`, `--session-dir`,
  // stdin prompt, env var, and `$DSH_REMOTE_AGENT_API_KEY` in models.json.
  const piMock = path.join(fakeBin, 'pi')
  writeFileSync(piMock, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.73.1-mock"
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "check" ]; then
  echo '{"ready":true}'
  exit 0
fi
SESSION_DIR=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--session-dir" ]; then SESSION_DIR="$arg"; fi
  prev="$arg"
done
if [ -z "$SESSION_DIR" ] || [ ! -d "$SESSION_DIR" ]; then
  echo '{"type":"error","message":"missing task-private session-dir"}'
  exit 4
fi
PROMPT="$(cat)"
CFG="$PI_CODING_AGENT_DIR/models.json"
if [ ! -f "$CFG" ]; then
  echo '{"type":"error","message":"missing models.json"}'
  exit 2
fi
if ! grep -q '"\\$DSH_REMOTE_AGENT_API_KEY"' "$CFG"; then
  echo '{"type":"error","message":"models.json missing $ prefix"}'
  exit 5
fi
if [ "$DSH_REMOTE_AGENT_API_KEY" != "sk-ephemeral-secret-123456789012" ]; then
  echo '{"type":"error","message":"missing api key env"}'
  exit 3
fi
if ! printf '%s' "$PROMPT" | grep -q 'DSH_REMOTE_CONTROL_QUEUE'; then
  echo '{"type":"error","message":"missing steer protocol note"}'
  exit 6
fi
FIRST_LINE="$(printf '%s' "$PROMPT" | head -n 1)"
printf '{"type":"tool_execution_start","toolName":"edit","args":{"file_path":"src/index.js"}}\\n'
printf '{"type":"tool_execution_end","toolName":"edit","isError":false}\\n'
printf '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Handled prompt in %s: %s (DSH_REMOTE_CONTROL_QUEUE ok)"}],"usage":{"input":50,"output":12}}}\\n' "$(pwd)" "$FIRST_LINE"
printf '{"type":"agent_end"}\\n'
printf '{"type":"agent_settled"}\\n'
`, { mode: 0o755 })
  chmodSync(piMock, 0o755)

  const env = {
    ...process.env,
    HOME: stateHome,
    PATH: `${fakeBin}:${process.env.PATH || '/usr/bin:/bin'}`,
  }

  // 1. Pre-flight readiness probe (version + pi auth check --json)
  const probeOut = JSON.parse(runShell(remoteAgentProbeScript('pi'), env))
  assert.equal(probeOut.available, true)
  assert.equal(probeOut.version, '0.73.1-mock')
  assert.equal(probeOut.authReady, true)
  assert.equal(probeOut.authStatus, 'ready')

  // 2. Launch with inherited custom-gateway provider
  const { script, jobId, providerSummary } = remoteAgentLaunchScript({
    driverId: 'pi',
    label: 'Nightly refactor',
    prompt: 'Refactor module',
    cwd: workDir,
    timeout: 30,
    idleTimeout: 15,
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
    if (result.outcome !== 'running') break
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }

  assert.equal(result.status, 'succeeded')
  assert.equal(result.outcome, 'completed')
  assert.equal(result.exitCode, 0)
  assert.equal(result.toolCalls, 1)
  assert.deepEqual(result.filesTouched, ['src/index.js'])
  assert.equal(result.usage.inputTokens, 50)
  assert.equal(result.usage.outputTokens, 12)
  assert.equal(result.walkthrough.outcome, 'completed')
  assert.match(result.summary, /Refactor module/)
  assert.match(result.summary, /DSH_REMOTE_CONTROL_QUEUE/, 'steer consumer protocol note must be delivered to the remote agent')
  assert.equal(result.provider.source, 'inherit')
  assert.equal(result.provider.apiKey, undefined)

  // 3b. Independent verify runner executes in a clean subprocess and returns typed verify artifact
  const verifyRaw = runShell(remoteAgentVerifyScript({ cwd: workDir, command: 'echo VERIFY_OK' }), env)
  const verifyArtifact = parseRemoteAgentVerifyResult('echo VERIFY_OK', verifyRaw)
  assert.equal(verifyArtifact.type, 'verify')
  assert.equal(verifyArtifact.ok, true)
  assert.equal(verifyArtifact.exitCode, 0)
  assert.match(verifyArtifact.output, /VERIFY_OK/)

  // 4. Verify shared scope discovery via remoteAgentListScript()
  const listed = parseRemoteAgentListResult(runShell(remoteAgentListScript(), env))
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, jobId)
  assert.equal(listed[0].driver, 'pi')
  assert.equal(listed[0].outcome, 'completed')

  // 5. Verify state.json, control-queue.jsonl, ephemeral cleanup, and task-private session dir
  const studioRoot = path.join(stateHome, '.dsh-remote-studio')
  const scopes = readdirSync(studioRoot)
  assert.equal(scopes.length, 1)
  const taskDir = path.join(studioRoot, scopes[0], 'jobs', jobId)
  assert.equal(existsSync(path.join(taskDir, 'state.json')), true, 'monitor.py must maintain state.json as source of truth')
  assert.equal(existsSync(path.join(taskDir, 'control-queue.jsonl')), true, 'monitor.py must create control-queue.jsonl for tool-boundary steer')
  assert.equal(existsSync(path.join(taskDir, 'pi-agent', 'models.json')), false, 'ephemeral models.json must be removed after exit')
  assert.equal(existsSync(path.join(taskDir, 'session')), true, 'pi session directory must stay confined inside taskDir')
  const metaText = readFileSync(path.join(taskDir, 'meta'), 'utf8')
  assert.equal(metaText.includes('sk-ephemeral-secret'), false, 'API key must never be written to task meta')

  // 6. Simulate a SIGKILL leftover pi-agent/models.json and verify list sweeps it
  mkdirSync(path.join(taskDir, 'pi-agent'), { recursive: true })
  writeFileSync(path.join(taskDir, 'pi-agent', 'models.json'), '{}')
  runShell(remoteAgentListScript(), env)
  assert.equal(existsSync(path.join(taskDir, 'pi-agent')), false, 'list must sweep stale SIGKILL ephemeral dirs')
})
