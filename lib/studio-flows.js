import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildDockerRuntimeTarget, verifyDockerTargetConsistency } from './engine/runtime/docker.js'

// Only the host keeps the approved plan. A remote checkout is never consulted for commands or targets.
const live = new Set(['queued', 'starting', 'running', 'stopping'])
function pauseUnconfirmed(flow) {
  // A schedule loaded after upgrade may predate exitConfirmed.
  const uncertain = flow.steps.some(step => step.status === 'unknown' || step.exitConfirmed === false ||
    (step.container && ['cancelled', 'timed-out'].includes(step.status) && step.exitConfirmed !== true))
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
    const { name, command, sessionId = owner, dependsOn = [], container, directory, timeout } = step
    if (!/^[\w.-]{1,64}$/.test(name) || typeof name !== 'string' || names.has(name) ||
        !Array.isArray(dependsOn) || !dependsOn.every(item => names.has(item))) throw new Error('Use unique names and earlier dependencies')
    if (typeof command !== 'string' || !command.trim() || command.length > 8192) throw new Error('Invalid command')
    const current = await resolve(sessionId)
    const { scope, binding } = current
    const planned = { name, sessionId, scope, command, dependsOn, container, directory, timeout,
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
  constructor(home, resolve) {
    this.root = join(home, 'studio-flows')
    this.resolve = resolve
    this.plans = new Map()
    this.busy = new Set()
    if (!home) throw new Error('Missing home')
    try {
      for (const name of readdirSync(this.root)) {
        if (!/^[a-f0-9-]+\.json$/.test(name)) continue
        try {
          const flow = JSON.parse(readFileSync(join(this.root, name), 'utf8'))
          if (flow.id + '.json' === name && Array.isArray(flow.steps)) this.plans.set(flow.id, flow)
        } catch { /* leave unreadable files untouched */ }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref?.()
  }

  close() { this.closed = true; clearInterval(this.timer) }

  save(flow) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const file = join(this.root, flow.id + '.json')
    const tmp = file + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(flow), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
    this.plans.set(flow.id, flow)
  }

  start(plan) {
    const flow = { ...plan, id: randomUUID(), state: 'running', started: Date.now() }
    for (const step of flow.steps) Object.assign(step, { id: randomUUID(), status: 'queued' })
    this.save(flow)
    return flow
  }

  list(owner) { return [...this.plans.values()].filter(flow => flow.owner === owner) }

  change(owner, id, remove) {
    const flow = this.plans.get(id)
    if (flow?.owner !== owner || this.busy.has(id)) throw new Error('Unknown or busy workflow. Retry shortly.')
    if (remove) {
      if (flow.state === 'running' || flow.state === 'stopping') throw new Error('Stop workflow first')
      unlinkSync(join(this.root, id + '.json'))
      this.plans.delete(id)
    } else {
      flow.minutes = 0
      flow.next = null
      if (flow.state === 'running') flow.state = 'stopping'
      this.save(flow)
    }
    return { id }
  }

  async tick() {
    if (this.closed) return
    await Promise.all([...this.plans.values()].map(async flow => {
      if (this.busy.has(flow.id)) return
      if (flow.next && pauseUnconfirmed(flow)) {
        try { this.save(flow) } catch (error) { flow.error = String(error.message) }
        return
      }
      if (flow.next && flow.next <= Date.now()) {
        Object.assign(flow, { state: 'running', next: null, started: Date.now() })
        for (const step of flow.steps) Object.assign(step, { id: randomUUID(), status: 'queued', exitCode: undefined,
          error: undefined, warning: undefined, exitConfirmed: undefined })
      }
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
        if (current.scope !== step.scope) throw new Error('Target changed. Workflow paused.')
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
      try {
        job = step.status === 'queued'
          ? await current.run({ op: 'launch', jobId: step.id, label: step.name, command: step.command,
            container: step.container, containerId: step.containerId, directory: step.directory, timeout: step.timeout })
          : await current.run({ op: 'log', id: step.id, metadataOnly: true })
      } catch (error) {
        if (!cancel) throw error
        // Cancellation independently checks the original job and its policy.
      }
      if (cancel && (!job || ['starting', 'running'].includes(job.status))) {
        try {
          job = await current.run({ op: 'cancel', id: step.id })
        } catch (cancelError) {
          // The worker can finish between the status read and cancellation.
          // Reconcile once on the same target, without sending another stop.
          try {
            job = await current.run({ op: 'log', id: step.id, metadataOnly: true })
          } catch { job = null }
          if (!['succeeded', 'failed', 'cancelled', 'timed-out', 'stopping'].includes(job?.status)) {
            stopUnconfirmed(step, cancelError)
            this.save(flow)
            continue
          }
        }
      }
      step.status = job.status
      step.exitCode = job.exitCode
      step.exitConfirmed = job.exitConfirmed
      step.warning = job.warning
      step.error = job.error
      this.save(flow)
    }
    if (flow.steps.every(row => !live.has(row.status))) {
      flow.state = flow.state === 'stopping' ? 'cancelled' : flow.steps.every(row => row.status === 'succeeded') ? 'succeeded' : 'failed'
      if (flow.minutes && !pauseUnconfirmed(flow)) flow.next = Date.now() + flow.minutes * 60000
    }
  }
}
