// Read-only Studio projections. Profile membership gives a pointer, never a
// remote capability. Re-resolve the original session on both sides of an I/O.
import { matchesFlowTarget } from './studio-flows.js'
import { publicTask, taskSession } from './studio-tasks.js'

function requireTask(ok, message = 'Task target changed. Review the original workspace.', httpStatus = 409) {
  if (!ok) throw Object.assign(new Error(message), { httpStatus })
}

function verify(current, expected) {
  requireTask(expected.policy == null || current.policy === expected.policy, 'Session policy changed', 403)
  requireTask(matchesFlowTarget(current, expected))
}

function references(bridge, row) {
  // No bootstrap, grant issuance, refresh or log content on this path.
  const result = []
  try {
    const store = bridge()
    for (const { grantId, taskId } of store.listSharedTasks(row.workspaceId)) {
      if (taskId !== row.jobId || !/^grant_[0-9a-f]{16}$/.test(grantId)) continue
      try {
        const grant = store.grants.readAuthorized(grantId, { expectedTargetRevision: row.targetRevision })
        if (grant.grantId === grantId && grant.taskId === row.jobId && grant.workspaceId === row.workspaceId &&
            grant.targetRevision === row.targetRevision && Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > Date.now()) {
          result.push({ kind: 'unidock', id: grantId, status: grant.stale || grant.status !== row.status ? 'unknown' : row.status })
        }
      } catch { /* expired or revoked between listing and reading */ }
    }
  } catch { /* optional, independent of the original task */ }
  return result
}

export function taskReader({ ctx, tasks, resolve, storedTaskTarget, manager, handoffBridge, getAgent, mode, official }) {
  const restoring = new Map()

  // Only inspect the durable local header and its registered mirror. An
  // unloaded session has no live permission decision or verified job status.
  async function stored(id, signal) {
    try {
      if (!storedTaskTarget || typeof ctx.get?.('sessionController')?.resolveAgent !== 'function') return
      const archived = ctx.get('workspaceRegistry')?.archivedSessionIds
      if (Array.isArray(archived) ? archived.includes(id) : archived?.has(id)) return
      const saved = await ctx.get('sessionPersistence')?.stat?.(id, { signal })
      const header = saved?.header
      if (header?.id !== id || typeof header.cwd !== 'string' || !header.cwd ||
          header.origin === 'subagent' || header.archived || header.hidden) return
      return storedTaskTarget(id, header.cwd)
    } catch { /* missing or unreadable sessions cannot be restored here */ }
  }

  const sameMirror = (target, expected) => target?.scope === expected.scope &&
    target?.workspaceId === expected.workspaceId && !!expected.workspaceId

  async function list(ids, signal) {
    requireTask(tasks.enabled, 'Task index disabled', 404)
    requireTask(Array.isArray(ids) && ids.length <= 256 && ids.every(taskSession), 'Invalid session list', 400)
    const cold = new Map(), visible = []
    for (const row of tasks.list(new Set(ids))) {
      signal?.throwIfAborted()
      const id = row.sessionId
      const agent = getAgent(id)
      if (agent && !restoring.has(id)) {
        if (agent.session?.id === id && !official(agent)) visible.push(publicTask(row, mode(agent) === row.policy))
      } else {
        if (!cold.has(id)) cold.set(id, await stored(id, signal))
        if (sameMirror(cold.get(id), row)) visible.push({ ...publicTask(row, false), access: 'available' })
      }
      if (visible.length === 100) break
    }
    return { ok: true, version: 1, tasks: visible, ...(tasks.partial && { partial: true }) }
  }

  // Only explicit reads of an owned, indexed run may resume an ordinary
  // session. Never create a session, send a prompt or retry a worker command.
  async function activate(row, expected, signal) {
    const id = expected.sessionId
    signal?.throwIfAborted()
    if (!getAgent(id) || restoring.has(id)) {
      requireTask(sameMirror(await stored(id, signal), expected), 'Original session unavailable or changed.', 409)
      signal?.throwIfAborted()
      requireTask(tasks.get(row.runId)?.taskId === row.taskId)
      let pending = restoring.get(id)
      if (!pending && !getAgent(id)) {
        pending = Promise.resolve().then(() => ctx.get('sessionController').resolveAgent(id))
          .then(result => !result?.error && result?.agent?.session?.id === id && getAgent(id)?.session?.id === id)
          .catch(() => false)
          .finally(() => restoring.delete(id))
        restoring.set(id, pending)
      }
      if (pending) requireTask(await pending, 'Original session unavailable.', 403)
      signal?.throwIfAborted()
      requireTask(tasks.get(row.runId)?.taskId === row.taskId)
    }
    const current = await resolve(id)
    verify(current, expected)
    return current
  }

  async function resolveRequest(data, signal) {
    const { op, sessionId, scope, runId, id } = data
    if (op !== 'taskDetail' && op !== 'taskStepLog' && !(runId != null && (op === 'log' || op === 'ctestReview'))) {
      return resolve(sessionId)
    }
    const row = tasks.get(runId)
    requireTask(row?.sessionId === sessionId && row.scope === scope)
    requireTask(op === 'taskDetail' ? id == null || id === row.jobId
      : row.kind === 'flow' ? op === 'taskStepLog' && row.steps.some(step => step.id === id)
        : id === row.jobId && (op === 'log' || op === 'ctestReview' && row.kind === 'ctest'))
    return activate(row, row, signal)
  }

  // Logs live on the SSH host and outlive a Docker container. Check the
  // recorded container identity, without contacting a replacement container.
  async function stepLog(target, flow, step, { id, sessionId, offset, tail }, signal, row) {
    if (flow.identity) verify(target, flow.identity)
    const current = row ? await activate(row, step, signal) : await resolve(step.sessionId)
    verify(current, step)
    requireTask(!step.container || current.policy === 'danger-full-access', 'Containers require full access', 403)
    const result = await current.run({ op: 'log', id, offset, tail: tail === true }, signal)
    requireTask(result.id === id && (result.kind === 'task' || !flow.identity && result.kind == null) && !result.ctest &&
      (result.container || '') === (step.container || '') && (result.containerId || '') === (step.containerId || ''))
    verify(await resolve(step.sessionId), step)
    if (flow.identity) verify(await resolve(sessionId), flow.identity)
    requireTask(manager().list(sessionId).includes(flow))
    return result
  }

  async function read(target, data, signal) {
    const { runId, sessionId, op, id } = data
    const row = tasks.get(runId)
    requireTask(row?.sessionId === sessionId)
    verify(target, row)
    const recheck = async () => {
      verify(await resolve(sessionId), row)
      requireTask(tasks.get(runId)?.taskId === row.taskId)
    }
    if (row.kind === 'flow') {
      const flow = manager().list(sessionId).find(f => f.id === row.taskId)
      requireTask(flow?.identity?.sessionId === sessionId && flow.steps.length === row.steps.length)
      verify(target, flow.identity)
      if (op === 'taskDetail') {
        for (const step of flow.steps) await activate(row, step, signal)
        await recheck()
        if (flow.runId === row.runId) tasks.recordFlow(flow)
        return { task: publicTask(tasks.get(runId)), references: [] }
      }
      const index = row.steps.findIndex(step => step.id === id)
      requireTask(op === 'taskStepLog' && index !== -1)
      // Repeats reuse the approved plan, but every iteration has its own step IDs.
      const result = await stepLog(target, flow, flow.steps[index], data, signal, row)
      requireTask(tasks.get(runId)?.taskId === row.taskId)
      return result
    }

    const detail = op === 'taskDetail'
    const review = row.kind === 'ctest' && (detail || op === 'ctestReview')
    requireTask(detail || (id === row.jobId && (op === 'log' || review)))
    // Delay the observation until the binding has been checked again.
    const result = await target.run(review ? { op: 'ctestReview', id: row.jobId }
      : { op: 'log', id: row.jobId, metadataOnly: detail || data.metadataOnly === true,
        offset: data.offset, tail: data.tail === true }, signal, { observe: false })
    await recheck()
    const observed = tasks.observe(row, review ? result.job : result)
    requireTask(observed)
    if (!detail) return result
    const value = { task: publicTask(observed), references: references(handoffBridge, observed) }
    if (review) {
      if (typeof result.current === 'boolean') value.current = result.current
      const counts = ['passed', 'failed', 'skipped', 'total']
      if (counts.every(k => Number.isSafeInteger(result.tests?.[k]) && result.tests[k] >= 0)) {
        value.tests = Object.fromEntries(counts.map(k => [k, result.tests[k]]))
      }
    }
    return value
  }
  return { list, read, stepLog, resolveRequest }
}
