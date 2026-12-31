// Profile-local pointers, never a queue. No command, labels, paths, input
// contents or log text belong here. Remote jobs and host plans own the facts.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, lstatSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
// A checksum isolates an accidentally damaged pointer even if its JSON
// remains valid. It never substitutes for current session and worker checks.
const checksum = row => createHash('sha256').update(JSON.stringify(row)).digest('hex')
const hex = /^[a-f0-9]{32}$/
const statusNames = new Set(['submitting', 'queued', 'starting', 'running', 'stopping', 'unknown',
  'cancelled', 'failed', 'succeeded', 'timed-out', 'skipped'])
const terminal = new Set(['cancelled', 'failed', 'succeeded', 'timed-out'])
const stamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
const match = (value, pattern) => typeof value === 'string' && pattern.test(value)
const stateOf = value => statusNames.has(value) ? value : 'unknown'
export const taskSession = id => typeof id === 'string' && id.length > 0 && id.length < 256 && !/[\x00-\x1f]/.test(id)
export const taskIdentity = (sessionId, { scope, workspaceId, targetRevision, policy }) =>
  ({ sessionId, scope, workspaceId, targetRevision, policy })

function validIdentity(row) {
  return taskSession(row.sessionId) && match(row.scope, /^[a-f0-9]{64}$/) &&
    match(row.workspaceId, /^ws_[a-f0-9]{24}$/) && match(row.targetRevision, /^rev_[a-f0-9]{16}$/) &&
    ['workspace-write','danger-full-access'].includes(row.policy)
}

// Store a single file per attempt. Map an existing worker ID to its own file
// without a second lookup table. A repeated flow has a new run ID each time.
function runForJob(id) {
  return match(id, hex) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null
}

function valid(row) {
  if (row?.version !== 1 || !validIdentity(row) || !match(row.runId, uuid) || !match(row.taskId, uuid) ||
      !stamp(row.at) || !(row.checkedAt === null || stamp(row.checkedAt)) || !statusNames.has(row.status) ||
      !Array.isArray(row.events) || row.events.length > 16 ||
      !row.events.every(e => stamp(e.at) && statusNames.has(e.status))) return false
  if (row.kind === 'flow') {
    return row.jobId === row.taskId && Array.isArray(row.steps) && row.steps.length > 0 && row.steps.length <= 16 &&
      row.steps.every(step => match(step.id, uuid) && statusNames.has(step.status))
  }
  return (row.kind === 'ssh' || row.kind === 'ctest') && row.runId === runForJob(row.jobId) &&
    match(row.digest, /^[a-f0-9]{64}$/)
}

export function publicTask(row, allowed = true) {
  const { taskId, runId, kind, sessionId, scope, workspaceId, targetRevision, jobId, at } = row
  const base = { taskId, runId, kind, sessionId, scope, workspaceId, targetRevision, jobId, at }
  if (!allowed) return { ...base, status: 'unknown', checkedAt: null, events: [], access: 'denied' }
  return { ...base, access: 'available', status: row.status, checkedAt: row.checkedAt,
    events: row.events.map(({ status, at }) => ({ status, at })),
    ...(kind === 'flow' && { steps: row.steps.map(({ id, status }) => ({ id, status })) }) }
}

export function studioTasks(home, enabled = process.env.DSH_REMOTE_TASK_INDEX !== '0') {
  const root = join(home, 'studio-task-index')
  const records = new Map()
  let closed = false, partial = false
  const pathOf = id => join(root, id + '.json')
  function load() {
    if (!enabled) return
    try {
      if (!lstatSync(root).isDirectory()) { partial = true; return }
      for (const file of readdirSync(root)) {
        if (!file.endsWith('.json') || !uuid.test(file.slice(0, -5))) continue
        try {
          const path = join(root, file)
          const info = lstatSync(path)
          if (!info.isFile() || info.size > 16384) { partial = true; continue }
          const { checksum: saved, ...row } = JSON.parse(readFileSync(path, 'utf8'))
          if (saved === checksum(row) && valid(row) && file === row.runId + '.json') records.set(row.runId, row)
          else partial = true
        } catch { partial = true }
      }
    } catch (error) { if (error.code !== 'ENOENT') partial = true }
  }
  load()

  function remove(row) {
    if (closed) return
    try { unlinkSync(pathOf(row.runId)) } catch (e) { if (e.code !== 'ENOENT') return }
    records.delete(row.runId)
  }
  function save(row, status, checkedAt) {
    try { return persist(row, status, checkedAt) }
    catch {
      partial = true
      // Never forward host paths from a filesystem error. Before dispatch
      // the client can safely request a new plan, after dispatch it cannot.
      const beforeDispatch = status === 'submitting' && checkedAt === null
      throw Object.assign(new Error(beforeDispatch ? 'Task index unavailable. No job was submitted.' : 'Cannot update task history.'),
        { httpStatus: 503, replan: beforeDispatch && row.kind === 'ctest' })
    }
  }
  function persist(row, status, checkedAt) {
    if (closed) throw new Error('Task index closed')
    const events = row.events.slice()
    if (status !== row.status || !events.length) events.push({ status, at: checkedAt || row.at })
    const next = { ...row, checkedAt, status, events: events.slice(-16) }
    if (!valid(next)) throw new Error('Invalid task receipt')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!lstatSync(root).isDirectory()) throw new Error('Invalid task index')
    const temp = join(root, randomUUID() + '.tmp')
    try {
      writeFileSync(temp, JSON.stringify({ ...next, checksum: checksum(next) }), { flag: 'wx', mode: 0o600 })
      renameSync(temp, pathOf(row.runId))
    } catch (error) {
      try { unlinkSync(temp) } catch { /* no temporary file */ }
      throw error
    }
    records.set(next.runId, next)
    // Retain unresolved submissions. Eviction drops only the local reference.
    if (records.size > 256 && terminal.has(next.status)) {
      const candidates = [...records.values()].filter(r => terminal.has(r.status)).sort((a, b) => a.at - b.at)
      for (const old of candidates.slice(0, Math.max(0, candidates.length - 256))) remove(old)
    }
    return next
  }
  function begin(kind, identity, jobId, digest, taskId = randomUUID()) {
    if (!enabled) return
    const runId = runForJob(jobId)
    if (!runId || records.has(runId)) throw new Error('Task identity conflict')
    return save({ ...taskIdentity(identity.sessionId, identity), version: 1, digest, kind, runId, jobId, taskId,
      at: Date.now(), events: [] }, 'submitting', null)
  }
  function recordFlow(flow, { deleted } = {}) {
    if (!enabled || !flow.identity || !flow.runId) return
    if (deleted) {
      for (const row of records.values()) if (row.kind === 'flow' && row.taskId === flow.id) remove(row)
      return
    }
    const previous = records.get(flow.runId)
    const steps = flow.steps.map(({ id, status, exitConfirmed }) => ({
      id, status: exitConfirmed === false ? 'unknown' : stateOf(status),
    }))
    const state = flow.stopUnconfirmed || flow.targetChanged || steps.some(x => x.status === 'unknown')
      ? 'unknown' : stateOf(flow.state)
    if (previous?.status === state && JSON.stringify(steps) === JSON.stringify(previous.steps)) return
    save({ ...taskIdentity(flow.owner, flow.identity), version: 1, kind: 'flow', runId: flow.runId, taskId: flow.id,
      jobId: flow.id, at: flow.runAt, steps, status: previous?.status, events: previous?.events || [] }, state, Date.now())
  }
  function job(sessionId, id) {
    const row = records.get(runForJob(id))
    if (row && row.sessionId === sessionId && row.kind !== 'flow') return row
  }
  function observe(row, result) {
    const latest = records.get(row?.runId)
    if (!latest || latest.taskId !== row.taskId || latest.digest !== row.digest) return
    row = latest
    if (!result || result.id !== row.jobId || result.kind !== 'task' || result.container || result.containerId ||
        (row.kind === 'ctest' ? result.ctest?.digest !== row.digest : result.ctest || result.submissionDigest !== row.digest)) return
    const status = result.exitConfirmed === false ? 'unknown' : stateOf(result.status)
    if (terminal.has(row.status) && status !== row.status) return
    if ((row.status === 'stopping' && ['starting', 'running'].includes(status)) ||
        (row.status === 'running' && status === 'starting')) return row
    if (status === row.status && Date.now() - row.checkedAt < 1000) return row
    return save(row, status, Date.now())
  }
  return { enabled, job, begin, recordFlow, observe, remove,
    get partial() { return partial },
    close() { closed = true; records.clear() },
    get: id => records.get(id),
    list: ids => [...records.values()].filter(r => ids.has(r.sessionId))
      .sort((a, b) => b.at - a.at || b.runId.localeCompare(a.runId)) }
}
