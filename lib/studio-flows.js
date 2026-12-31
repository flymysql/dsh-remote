import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildDockerRuntimeTarget, verifyDockerTargetConsistency } from './engine/runtime/docker.js'

// Only the host keeps the approved plan. A remote checkout is never consulted for commands or targets.
const live = new Set(['queued', 'submitting', 'starting', 'running', 'stopping'])
const unconfirmed = step => step.status === 'unknown' || step.exitConfirmed === false ||
  (step.container && ['cancelled', 'timed-out'].includes(step.status) && step.exitConfirmed !== true)

function queueStep(step) {
  const id = randomUUID()
  // Only steps explicitly recorded as unsent may launch (or be skipped on stop).
  Object.assign(step, { id, queuedFor: id, status: 'queued', exitCode: undefined,
    error: undefined, warning: undefined, exitConfirmed: undefined })
}

function queueRun(flow) {
  const runAt = Date.now()
  Object.assign(flow, { runId: randomUUID(), runAt, started: runAt, state: 'running', next: null })
  flow.steps.forEach(queueStep)
}

// Scope is still the worker's lookup key. Only newer plans also pin the
// workspace, runtime and policy, which can change independently of scope.
export function matchesFlowTarget(current, expected) {
  return current.scope === expected.scope &&
    (expected.workspaceId === undefined || current.workspaceId === expected.workspaceId) &&
    (expected.targetRevision === undefined || current.targetRevision === expected.targetRevision) &&
    (expected.policy === undefined || current.policy === expected.policy)
}

function verifyTarget(flow, current, expected) {
  if (matchesFlowTarget(current, expected)) return
  if (flow.state === 'stopping') throw new Error('Target changed. Restore the original target before retrying.')
  // Do not resume the plan on a later timer tick if the binding changes back.
  // An explicit stop can still reconcile submitted jobs against their pins.
  flow.targetChanged = true
  flow.next = null
  throw new Error('Target changed. Workflow paused. Stop and review the plan again.')
}

function recoverQueue(flow) {
  // Through 2.8.1 a queued step might already have reached its worker. A
  // dependency still waiting on disk rules this out: parents were saved first.
  if (!['running', 'stopping'].includes(flow.state)) return
  for (const step of flow.steps) {
    if (step.status !== 'queued' || (step.id && step.queuedFor === step.id)) continue
    if (flow.steps.some(row => step.dependsOn.includes(row.name) && row.status !== 'succeeded')) {
      step.queuedFor = step.id
    } else {
      step.status = 'submitting'
    }
  }
}

async function readStep(current, step) {
  const job = await current.run({ op: 'log', id: step.id, metadataOnly: true })
  if (!job.id || job.id !== step.id || job.kind !== 'task' ||
      (job.containerId || '') !== (step.containerId || '') || (job.container || '') !== (step.container || '')) {
    throw new Error('Workflow task target changed')
  }
  if (!['starting', 'running', 'stopping', 'succeeded', 'failed', 'cancelled', 'timed-out', 'unknown'].includes(job.status)) {
    throw new Error('Unexpected workflow task status')
  }
  return job
}

function pauseUnconfirmed(flow) {
  const uncertain = flow.steps.some(unconfirmed)
  if (uncertain) {
    flow.next = null
    flow.warning = 'Schedule paused. Check unconfirmed remote processes before running again.'
  }
  return uncertain
}

function stopUnconfirmed(step, error) {
  step.status = 'unknown'
  step.exitConfirmed = false
  step.error = ('Remote stop unconfirmed: ' + String(error?.message || error)).slice(0, 300)
}

// Pin a reviewed task independently of any service binding. Re-inspect by
// the original reference, then exec by immutable ID only.
async function inspectTask(current, container, expectedId) {
  if (current.policy !== 'danger-full-access') throw Object.assign(new Error('Containers require full access'), { httpStatus: 403 })
  const reply = await current.run({ op: 'runtimeInspect', name: container, expectedId })
  if (reply.containers?.length !== 1) throw new Error('Container not available')
  return reply.containers[0]
}

export async function checkTaskTarget(current, step) {
  if (!step.container) return
  if (!step.containerId || step.docker?.runtime?.instanceId !== step.containerId ||
      step.directory !== step.docker.runtime.cwd) throw new Error('Review the Docker target again.')
  const live = await inspectTask(current, step.container, step.containerId)
  verifyDockerTargetConsistency(step.docker, live)
  // Published ports can change without changing the workspace identity.
  const ports = rows => (rows || []).map(p =>
    JSON.stringify([p.protocol, p.containerPort, p.hostIp, p.hostPort])).sort().join(',')
  if (ports(step.docker.network.publishedPorts) !== ports(live.ports)) {
    throw new Error('Docker port bindings changed. Review the target again.')
  }
}

export async function planFlow(request, owner, resolve) {
  const { steps, minutes = 0 } = request
  if (!Array.isArray(steps) || !steps.length || steps.length > 16) throw new Error('Expected 1–16 steps')
  if (!Number.isInteger(minutes) || (minutes !== 0 && (minutes < 5 || minutes > 525600))) throw new Error('Invalid interval')
  const names = new Set()
  const result = []
  for (const step of steps) {
    const { name, command, sessionId = owner, dependsOn = [], container, directory } = step
    if (!/^[\w.-]{1,64}$/.test(name) || typeof name !== 'string' || names.has(name) ||
        !Array.isArray(dependsOn) || !dependsOn.every(item => names.has(item))) throw new Error('Use unique names and earlier dependencies')
    if (typeof command !== 'string' || !command.trim() || command.length > 8192) throw new Error('Invalid command')
    // The worker rejects invalid timeouts before creating a job record.
    // Reject them at preview, before the submission can become ambiguous.
    let timeout = step.timeout
    if (timeout === '' || timeout == null) timeout = undefined
    else {
      if (typeof timeout === 'string' && /^\d+$/.test(timeout)) timeout = Number(timeout)
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 604800) {
        throw new Error('Use a timeout from 1 to 604800 seconds')
      }
    }
    const current = await resolve(sessionId)
    const { scope, workspaceId, targetRevision, policy, binding } = current
    const planned = { name, sessionId, scope, workspaceId, targetRevision, policy,
      command, dependsOn, container, directory, timeout,
      target: binding.host + ':' + binding.ws }
    if (container) {
      const live = await inspectTask(current, container)
      const docker = buildDockerRuntimeTarget(live, binding.ws, { cwdOverride: directory })
      verifyDockerTargetConsistency(docker, live)
      Object.assign(planned, { docker, containerId: live.id, directory: docker.runtime.cwd })
    }
    result.push(planned)
    names.add(name)
  }
  return { owner, minutes, steps: result }
}

export class StudioFlows {
  constructor(home, resolve, onRecord) {
    this.root = join(home, 'studio-flows')
    this.resolve = resolve
    this.onRecord = onRecord
    this.plans = new Map()
    this.busy = new Set()
    if (!home) throw new Error('Missing home')
    try {
      for (const name of readdirSync(this.root)) {
        if (!/^[a-f0-9-]+\.json$/.test(name)) continue
        try {
          const flow = JSON.parse(readFileSync(join(this.root, name), 'utf8'))
          if (flow.id + '.json' === name && Array.isArray(flow.steps)) {
            recoverQueue(flow)
            this.plans.set(flow.id, flow)
            // Restore a missing projection after a crash between the two atomic writes.
            if (flow.runId && flow.identity) this.record(JSON.stringify(flow))
          }
        } catch { /* leave unreadable files untouched */ }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref?.()
  }

  close() { this.closed = true; clearInterval(this.timer) }

  record(snapshot, options) {
    // The index is a projection, never a participant in dispatch. A failed
    // projection must not send a durable submission back to the launch queue.
    try { this.onRecord?.(JSON.parse(snapshot), options) } catch { /* best effort */ }
  }

  save(flow) {
    // An old SSH call can settle after its manager has been replaced.
    if (this.closed) return
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const file = join(this.root, flow.id + '.json')
    const tmp = file + '.' + randomUUID()
    const snapshot = JSON.stringify(flow)
    writeFileSync(tmp, snapshot, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
    this.plans.set(flow.id, flow)
    this.record(snapshot)
  }

  start(plan) {
    const flow = { ...plan, id: randomUUID() }
    queueRun(flow)
    this.save(flow)
    return flow
  }

  list(owner) { return [...this.plans.values()].filter(flow => flow.owner === owner) }

  change(owner, id, remove) {
    const flow = this.plans.get(id)
    if (flow?.owner !== owner || this.busy.has(id)) throw new Error('Unknown or busy workflow. Retry shortly.')
    if (remove) {
      if (flow.state === 'running' || flow.state === 'stopping') throw new Error('Stop workflow first')
      if (flow.steps.some(unconfirmed)) throw new Error('Remote exit unconfirmed. Recheck and stop the original task before deleting.')
      unlinkSync(join(this.root, id + '.json'))
      this.plans.delete(id)
      this.record(JSON.stringify(flow), { deleted: true })
    } else {
      flow.minutes = 0
      flow.next = null
      const recheck = flow.steps.some(unconfirmed)
      if (flow.state === 'running' || recheck) {
        // A fresh explicit stop can retry unresolved steps after reconnection.
        // Never reset their IDs or return them to the launch queue.
        flow.state = 'stopping'
        delete flow.targetChanged
        for (const step of flow.steps) if (unconfirmed(step)) step.status = 'submitting'
        if (recheck) delete flow.warning
        delete flow.stopUnconfirmed
      }
      this.save(flow)
    }
    return { id }
  }

  async tick() {
    if (this.closed) return
    await Promise.all([...this.plans.values()].map(async flow => {
      if (this.busy.has(flow.id) || flow.targetChanged) return
      if (flow.next && pauseUnconfirmed(flow)) {
        try { this.save(flow) } catch (error) { flow.error = String(error.message) }
        return
      }
      if (flow.next && flow.next <= Date.now()) queueRun(flow)
      if (!['running', 'stopping'].includes(flow.state)) return
      this.busy.add(flow.id)
      try {
        // Persist new repeat IDs before dispatch. If the host dies during the
        // SSH call, the worker can reconcile the same ID on the next tick.
        if (flow.steps.some(step => step.status === 'queued')) this.save(flow)
        await this.advance(flow)
        delete flow.error
      } catch (error) {
        // Never start a different task or fall back to another session on a lost reply.
        flow.error = String(error.message).slice(0, 300)
      } finally {
        try { this.save(flow) } catch (error) { flow.error = String(error.message) }
        this.busy.delete(flow.id)
      }
    }))
  }

  async advance(flow) {
    // Check downstream destinations before the first dispatch. Check each
    // step again at the point of use, including after a restart.
    if (flow.identity && flow.state === 'running' && flow.steps.every(step => step.status === 'queued')) {
      const resolved = new Map()
      for (const target of flow.steps.slice(1)) {
        if (this.closed) return
        if (!resolved.has(target.sessionId)) resolved.set(target.sessionId, await this.resolve(target.sessionId))
        verifyTarget(flow, resolved.get(target.sessionId), target)
      }
    }
    for (const step of flow.steps) {
      if (this.closed || !live.has(step.status)) continue
      const cancel = flow.state === 'stopping'
      const parents = flow.steps.filter(row => step.dependsOn.includes(row.name))
      if (step.status === 'queued') {
        if (cancel || parents.some(row => !live.has(row.status) && row.status !== 'succeeded')) {
          step.status = 'skipped'
          continue
        }
        if (parents.some(row => row.status !== 'succeeded')) continue
      }
      let current
      try {
        current = await this.resolve(step.sessionId)
        verifyTarget(flow, current, step)
        // The owner can be a different session. Losing it must block new
        // submissions without blocking reconciliation of earlier jobs.
        if (step.status === 'queued' && flow.identity) {
          const owner = flow.owner === step.sessionId ? current : await this.resolve(flow.owner)
          verifyTarget(flow, owner, flow.identity)
        }
        if (cancel && step.container && current.policy !== 'danger-full-access') throw new Error('Containers require full access')
      } catch (error) {
        if (cancel) {
          stopUnconfirmed(step, error)
          this.save(flow)
          continue
        }
        throw error
      }
      if (this.closed) return
      if (step.status === 'queued' && step.container) {
        try {
          await checkTaskTarget(current, step)
        } catch (error) {
          step.status = 'failed'
          step.error = String(error.message).slice(0, 300)
          flow.warning = 'Docker target unavailable or changed. Review the plan again.'
          flow.minutes = 0
          flow.next = null
          this.save(flow)
          continue
        }
        if (this.closed) return
      }
      let job
      if (step.status === 'queued') {
        // A lost launch reply (including host death) must only lead to log
        // reads of this ID. Persist the transition before touching SSH.
        step.status = 'submitting'
        delete step.queuedFor
        try { this.save(flow) } catch (error) {
          step.status = 'queued'
          step.queuedFor = step.id
          throw error
        }
        job = await current.run({ op: 'launch', jobId: step.id, label: step.name, command: step.command,
          container: step.container, containerId: step.containerId, directory: step.directory, timeout: step.timeout })
      } else {
        try {
          job = await readStep(current, step)
          if (cancel && step.container && ['starting', 'running'].includes(job.status)) await checkTaskTarget(current, step)
        } catch (error) {
          if (!cancel) throw error
          stopUnconfirmed(step, error)
          this.save(flow)
          continue
        }
      }
      if (this.closed) return
      if (cancel && ['starting', 'running'].includes(job.status)) {
        try {
          job = await current.run({ op: 'cancel', id: step.id })
        } catch (cancelError) {
          // The worker can finish between the status read and cancellation.
          // Reconcile once on the same target, without sending another stop.
          try {
            job = await readStep(current, step)
          } catch { job = null }
          if (!['succeeded', 'failed', 'cancelled', 'timed-out', 'stopping'].includes(job?.status)) {
            stopUnconfirmed(step, cancelError)
            this.save(flow)
            continue
          }
        }
      }
      if (this.closed) return
      step.status = job.status
      step.exitCode = job.exitCode
      step.exitConfirmed = job.exitConfirmed
      step.warning = job.warning
      step.error = job.error
      this.save(flow)
    }
    if (flow.steps.every(row => !live.has(row.status))) {
      flow.state = flow.state === 'stopping' ? 'cancelled' : flow.steps.every(row => row.status === 'succeeded') ? 'succeeded' : 'failed'
      if (flow.state === 'cancelled' && flow.steps.some(unconfirmed)) {
        flow.stopUnconfirmed = true
        flow.warning = 'Schedule cancelled. Remote exit unconfirmed. Check the original task before running again.'
      }
      if (flow.minutes && !pauseUnconfirmed(flow)) flow.next = Date.now() + flow.minutes * 60000
    }
  }
}
