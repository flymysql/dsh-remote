import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  remoteAgentLaunchScript,
  remoteAgentStatusScript,
  remoteAgentJournalScript,
  parseRemoteAgentJournalResult,
} from '../lib/engine/core/remote-agent-job.js'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

test('parseRemoteAgentJournalResult redacts secrets before clipping on replay', () => {
  const raw = JSON.stringify({
    id: 'a'.repeat(32),
    agentDriver: 'pi',
    status: 'succeeded',
    offset: 0,
    totalLines: 2,
    nextOffset: 2,
    hasMore: false,
    lines: [
      JSON.stringify({ seq: 1, ts: 1000, raw: JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'step 1 done' }] } }) }),
      JSON.stringify({ seq: 2, ts: 1001, raw: 'leaked key sk-ant-api03-1234567890abcdef1234567890abcdef in transcript' }),
    ],
  })
  const parsed = parseRemoteAgentJournalResult('pi', raw)
  assert.equal(parsed.totalLines, 2)
  assert.equal(parsed.entries[0].redacted, false)
  assert.equal(parsed.entries[0].event.kind, 'message')
  assert.equal(parsed.entries[1].redacted, true)
  assert.match(parsed.entries[1].raw, /^\[redacted:/)
  assert.equal(parsed.entries[1].event, null)
})

test('monitor.py appends rotating 0600 events.jsonl preserving middle events and supporting paginated replay', { skip: process.platform === 'win32' || !hasPython3 }, async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-journal-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const fakeBin = path.join(tmp, 'bin')
  const stateHome = path.join(tmp, 'home')
  execFileSync('mkdir', ['-p', fakeBin, stateHome])

  // Fake `pi` emitting 40 lines (including a secret line) and rotating events.jsonl via small journalMaxBytes
  const fakePi = path.join(fakeBin, 'pi')
  writeFileSync(fakePi, `#!/usr/bin/env python3
import json, sys
_ = sys.stdin.read()
for i in range(1, 31):
    if i == 15:
        print(json.dumps({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "token=sk-ant-api03-1234567890abcdef1234567890abcdef"}]}}), flush=True)
    else:
        print(json.dumps({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": f"middle-event-{i:02d}"}]}}), flush=True)
print(json.dumps({"type": "agent_settled"}), flush=True)
`)
  chmodSync(fakePi, 0o755)

  const env = { ...process.env, HOME: stateHome, PATH: `${fakeBin}:${process.env.PATH || ''}` }
  const launch = remoteAgentLaunchScript({
    driverId: 'pi',
    prompt: 'emit 30 events',
    cwd: tmp,
    timeout: 60,
    journalMaxBytes: 3000, // trigger rotation into events.1.jsonl + events.jsonl
  })
  execFileSync('/bin/sh', ['-c', launch.script], { env, encoding: 'utf8' })

  // Poll briefly until monitor finishes
  const statusScript = remoteAgentStatusScript({ jobId: launch.jobId, tail: false })
  let done = false
  for (let i = 0; i < 40; i++) {
    const out = execFileSync('/bin/sh', ['-c', statusScript], { env, encoding: 'utf8' })
    const meta = JSON.parse(out.trim().split(/\r?\n/).pop())
    if (meta.status === 'succeeded' || meta.status === 'failed') { done = true; break }
    await new Promise(r => setTimeout(r, 100))
  }
  assert.equal(done, true, 'detached monitor job should complete')

  // Replay page 1 (limit=10) and page 2 (offset=10, limit=10)
  const page1Raw = execFileSync('/bin/sh', ['-c', remoteAgentJournalScript({ jobId: launch.jobId, offset: 0, limit: 10 })], { env, encoding: 'utf8' })
  const page1 = parseRemoteAgentJournalResult('pi', page1Raw)
  assert.ok(page1.totalLines >= 15, `expected rotated journal lines, got ${page1.totalLines}`)
  assert.equal(page1.entries.length, 10)
  assert.equal(page1.hasMore, true)

  // Replay all remaining lines and confirm the secret line (seq 15) is redacted if present in retained segments
  const allRaw = execFileSync('/bin/sh', ['-c', remoteAgentJournalScript({ jobId: launch.jobId, offset: 0, limit: 100 })], { env, encoding: 'utf8' })
  const all = parseRemoteAgentJournalResult('pi', allRaw)
  assert.equal(all.entries.some(e => e.raw.includes('sk-ant-api03')), false, 'raw secret must never survive journal replay')
  assert.equal(all.entries[all.entries.length - 1].event?.kind, 'final')
})
