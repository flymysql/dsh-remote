// Unit tests for Multi-Agent Shared Session & Team Collaboration Engine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  CollabError,
  claimPathsOverlap,
  createCollabStore,
} from '../lib/engine/collab/session.js'

test('claimPathsOverlap catches exact, nested directory, and wildcard overlaps cleanly', () => {
  assert.equal(claimPathsOverlap('lib/studio.js', 'lib/studio.js'), true)
  assert.equal(claimPathsOverlap('lib/engine', 'lib/engine/core/workspace.js'), true)
  assert.equal(claimPathsOverlap('lib/engine/runtime/*', 'lib/engine/runtime/docker.js'), true)
  assert.equal(claimPathsOverlap('lib/engine/runtime/*', 'lib/engine/core/workspace.js'), false)
  assert.equal(claimPathsOverlap('lib/app', 'lib/app2/index.js'), false)
})

test('heterogeneous agents (DSH, Codex, Claude) collaborate in one shared session with path conflict protection and handoffs', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'unidock-collab-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createCollabStore({ rootDir: dir })

  // 1. DSH coordinator creates shared session bound to a workspaceId
  const session = store.createSession({
    title: 'Implement Docker Runtime & Services Panel',
    workspaceId: 'ws_111122223333444455556666',
    creator: { agentId: 'dsh-lead', host: 'dsh', role: 'coordinator', worktree: 'main' },
  })
  assert.match(session.sessionId, /^col_[0-9a-f]{16}$/)

  // 2. Codex (backend) and Claude (reviewer) join the same session
  store.joinSession(session.sessionId, { agentId: 'codex-runtime', host: 'codex', role: 'backend', worktree: 'main' })
  store.joinSession(session.sessionId, { agentId: 'claude-review', host: 'claude', role: 'reviewer', worktree: 'main' })
  store.joinSession(session.sessionId, { agentId: 'codex-wt2', host: 'codex', role: 'backend', worktree: 'wt-docker' })

  // 3. Coordinator creates tasks with dependencies and target paths
  const t1 = store.createTask(session.sessionId, {
    actorId: 'dsh-lead',
    title: 'Build Docker runtime module',
    targetPaths: ['lib/engine/runtime/*'],
  })
  const t2 = store.createTask(session.sessionId, {
    actorId: 'dsh-lead',
    title: 'Build runtime conflict test on same files',
    targetPaths: ['lib/engine/runtime/docker.js'],
  })
  const t3 = store.createTask(session.sessionId, {
    actorId: 'dsh-lead',
    title: 'Wire Studio integration after Docker module',
    dependsOn: [t1.taskId],
    targetPaths: ['lib/studio.js'],
  })

  // 4. Cannot claim t3 while dependency t1 is unfinished
  assert.throws(
    () => store.claimTask(session.sessionId, { taskId: t3.taskId, agentId: 'dsh-lead' }),
    (err) => err instanceof CollabError && err.code === 'COLLAB_DEPENDENCY_PENDING',
  )

  // 5. Codex claims t1 on `main` worktree -> second agent claiming overlapping path on `main` is blocked!
  store.claimTask(session.sessionId, { taskId: t1.taskId, agentId: 'codex-runtime' })
  assert.throws(
    () => store.claimTask(session.sessionId, { taskId: t2.taskId, agentId: 'claude-review' }),
    (err) => err instanceof CollabError && err.code === 'CLAIM_CONFLICT' && err.details.owner === 'codex-runtime',
  )

  // 6. An agent on an ISOLATED worktree (`wt-docker`) CAN claim overlapping paths without false conflict
  const wtClaim = store.claimTask(session.sessionId, { taskId: t2.taskId, agentId: 'codex-wt2' })
  assert.equal(wtClaim.owner, 'codex-wt2')
  assert.equal(wtClaim.worktree, 'wt-docker')

  // 7. Codex hands off t1 to Claude for review with scoped read/inspect capabilities
  const hoff = store.handoffTask(session.sessionId, {
    taskId: t1.taskId,
    fromAgentId: 'codex-runtime',
    toAgentId: 'claude-review',
    summary: 'Docker mount verification and container replacement guards implemented; 12 tests pass.',
    nextAction: 'review',
    grantCapabilities: ['files.read', 'jobs.inspect'],
    ttlMinutes: 15,
  })
  assert.match(hoff.handoffId, /^hoff_[0-9a-f]{8}$/)

  const claudeInbox = store.getInbox(session.sessionId, { agentId: 'claude-review' })
  assert.equal(claudeInbox.activeHandoffs.length, 1)
  assert.ok(claudeInbox.messages.some((m) => m.kind === 'handoff' && m.to.includes('claude-review')))

  // 8. Claude approves and marks t1 done with verification evidence -> t3 unlocks!
  store.updateTask(session.sessionId, {
    taskId: t1.taskId,
    agentId: 'claude-review',
    status: 'done',
    note: 'LGTM, mount boundary checks are solid.',
    verification: { command: 'npm test', exitCode: 0, sha: 'abc1234' },
  })
  const t3Claim = store.claimTask(session.sessionId, { taskId: t3.taskId, agentId: 'dsh-lead' })
  assert.equal(t3Claim.owner, 'dsh-lead')

  // 9. Shared board rejects secrets cleanly without leaking raw tokens
  assert.throws(
    () => store.postMessage(session.sessionId, {
      fromAgentId: 'codex-runtime',
      text: 'Use token=ghp_1234567890abcdef1234567890abcdef to push',
    }),
    (err) => err instanceof CollabError && err.code === 'COLLAB_SECRET_REJECTED' && !err.message.includes('ghp_'),
  )

  const listed = store.listSessions({ workspaceId: 'ws_111122223333444455556666' })
  assert.equal(listed.length, 1)
  assert.equal(listed[0].members, 4)
  assert.equal(listed[0].tasks, 3)
})
