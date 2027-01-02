import { setTimeout as sleep } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import { ForwardManager } from './forwards.js'
import { listBoundTasks, readBoundTask } from './engine/core/ssh-recipe.js'
import { worktreeSessions } from './studio-sessions.js'
import { fingerprint, runWorker } from './studio-worker.js'
import { studioTasks, taskIdentity } from './studio-tasks.js'
import { taskReader } from './studio-task-reader.js'
import { StudioFlows, planFlow, checkTaskTarget, matchesFlowTarget } from './studio-flows.js'
import { descriptorFromDshBinding } from './adapters/dsh/binding.js'
import { summarizeWorkspaceDescriptor } from './engine/core/workspace.js'
import {
  buildDockerRuntimeTarget,
  resolveContainerPreviewPort,
  verifyDockerTargetConsistency,
} from './engine/runtime/docker.js'
import { resolvePreviewCandidates, validateServiceSpec } from './engine/execution/services.js'
import { createDshHandoffBridge } from './adapters/dsh/handoff.js'
import { discoverWorkspaceBundleCandidates, exportWorkspaceBundle } from './adapters/dsh/bundle-export.js'
import { assessCollabOpportunity } from './engine/collab/dispatch.js'

const operations = new Set((
  'resources history checkpoint delta undo watch jobs launch log cancel forget containers debug language ctestPlan ctestStart ctestReview ' +
  'runtimeInspect dockerInspect services ports serviceStart serviceStop serviceRestart ' +
  'refs stage unstage hunks stageHunk staged commit push stash stashPop stashApply switch newBranch deleteBranch ' +
  'compare merge cherryPick revert showCommit mergeContinue cherryContinue revertContinue blame fileHistory ' +
  'conflict ours theirs trees treeCreate treeOpen treeRemove pr mr'
).split(' '))
const passive = new Set(('history delta watch jobs log refs hunks staged compare showCommit blame fileHistory conflict trees treeReview treeCandidates treeTasks treeRefresh treeTail treeDownload ' +
  'resources team flows flowLog taskDetail taskStepLog plan planTask info runtimeInspect dockerInspect services ports handoffList ctestPlan ctestReview ' +
  'collabList collabState collabInbox collabDrivers collabDispatchStatus bundleDiscover bundlePreview liveSummary').split(' '))
// Keep tool access explicit. Adding a UI action must never implicitly authorize it for the agent.
const agentActions = new Set((
  'services ports runtimeInspect serviceStart serviceStop serviceRestart runtimeBind runtimeClear ' +
  'collabList collabState collabInbox collabCreate collabJoin collabTaskCreate collabTaskClaim ' +
  'collabTaskUpdate collabHandoff collabPost collabDrivers collabDispatch collabDispatchStatus collabDispatchCancel ' +
  'handoffList handoffShare handoffRevoke ' +
  'bundleDiscover bundlePreview bundleExport'
).split(' '))
const treeOps = new Set(['treeCreate', 'treeOpen', 'treeRemove'])

function check(ok, message, httpStatus = 400) {
  if (!ok) throw Object.assign(new Error(message), { httpStatus })
}

// The task list and workflow scheduler send only an id. Resolve its stored
// execution target before authorizing any stop, restart or record removal.
async function controlJob(run, policy, id, signal) {
  const saved = await run({ op: 'log', id, metadataOnly: true }, signal)
  check(!(saved.container || saved.containerId) || policy === 'danger-full-access', 'Containers require full access', 403)
  check(saved.status !== 'unknown', saved.error || 'Process exit unconfirmed. Check the remote process.', 409)
  return saved
}

function controlRequest(op, id, saved) {
  const expectedKind = saved.kind || 'task'
  return { op: op === 'cancel' && expectedKind === 'service' ? 'serviceStop' : op, id,
    expectedKind, expectedId: saved.containerId || null, expectedContainer: saved.container || null }
}

function dockerSummary(docker) {
  if (!docker) return null
  const { runtime, network, inspect } = docker
  const { name, instanceId, cwd, mountVerified, mountWarning } = runtime
  return { name, instanceId, cwd, mountVerified, mountWarning,
    publishedPorts: network.publishedPorts, networkMode: inspect.networkMode }
}

export function createStudio({ ctx, home, unidockHome, bindingForSession, storedTaskTarget, getAgent, listAgents = () => [], official, mode, audit, mirror, readBody, parseJsonObject, sendJson, ensureUnidock, getUnidockStatus }) {
  const previews = new Map()
  function stopPreview(id) {
    const preview = previews.get(id)
    previews.delete(id)
    preview?.forward.detach()
  }
  function previewUrl(id) {
    const active = previews.get(id)?.forward.list().find(d => d.active)
    return active ? 'http://127.0.0.1:' + active.listenPort + '/' : ''
  }
  const capture = new Map()
  const turns = new Map()
  const serial = new Set()
  const plans = new Map()
  const checks = new Map()
  const repairs = new Map()
  const treeScopes = new Map()
  const errors = new Map()
  const childSessions = worktreeSessions(home)
  const runtimeTargets = new Map()
  let flows
  let bridge
  const tasks = studioTasks(home)
  const manager = () => flows ??= new StudioFlows(home, resolve, tasks.recordFlow)
  const handoffBridge = () => bridge ??= createDshHandoffBridge({
    unidockHome,
    // The child driver and team store work independently of the optional CLI.
    dispatchOptions: { onValidated: () => {
      if (ensureUnidock) void Promise.resolve().then(() => ensureUnidock()).catch(() => {})
    } },
  })
  const reader = taskReader({ ctx, tasks, resolve, storedTaskTarget, manager, handoffBridge, getAgent, official, mode })
  async function resolve(id) {
    check(typeof id === 'string' && id.trim() && id.length < 256, 'Session required')
    const agent = getAgent(id)
    const active = agent?.session?.id === id && !official(agent)
    if (!active) stopPreview(id)
    check(active, 'An active dsh-remote session is required', 403)
    const policy = mode(agent)
    if (policy !== 'workspace-write' && policy !== 'danger-full-access') {
      stopPreview(id)
      check(false, 'Remote execution disabled by session policy', 403)
    }
    const checkPolicy = () => {
      const current = getAgent(id)
      check(current?.session?.id === id && !official(current) && mode(current) === policy, 'Session policy changed', 403)
    }
    const binding = await bindingForSession(id)
    checkPolicy()
    const remote = binding.bound && !binding.local && binding.ws?.startsWith('/') && binding.ws !== '/'
    if (!remote) stopPreview(id)
    check(remote, 'Open a remote POSIX project', 403)
    const scope = fingerprint(binding, id)
    if (policy !== 'danger-full-access' || runtimeTargets.get(id)?.scope !== scope) runtimeTargets.delete(id)
    const boundDocker = runtimeTargets.get(id) || null
    const descriptor = descriptorFromDshBinding(binding, {
      sessionId: id,
      policy,
      official: false,
      runtime: boundDocker?.runtime || null,
      network: boundDocker?.network || null,
    })
    const preview = previews.get(id)
    if (preview && (preview.scope !== scope || preview.revision !== descriptor.targetRevision || preview.policy !== policy)) stopPreview(id)
    const run = async (data, signal, { observe = true } = {}) => {
      check(operations.has(data.op), 'Unsupported workspace action')
      checkPolicy()
      if (data.op.startsWith('tree') || data.container || data.op === 'containers' || data.op === 'runtimeInspect' || data.op === 'dockerInspect') {
        check(policy === 'danger-full-access', 'Worktrees outside the checkout and containers require full access', 403)
      }
      let code = 1
      try {
        let request = data
        if (data.op === 'cancel' || data.op === 'forget') {
          const saved = await controlJob(run, policy, data.id, signal)
          checkPolicy()
          request = controlRequest(data.op, data.id, saved)
        }
        const result = await runWorker(binding, scope, request, signal)
        // A failed projection after dispatch must never invite re-submission.
        // Match the requested job before observing any returned metadata.
        if (observe && tasks.enabled && ['launch', 'ctestStart', 'ctestReview', 'log', 'cancel', 'forget'].includes(data.op)) {
          const meta = data.op === 'ctestReview' ? result.job : result
          const row = tasks.job(id, data.id ?? data.jobId ?? meta?.id)
          if (row && matchesFlowTarget({ ...descriptor, scope, policy }, row)) {
            try {
              checkPolicy()
              if (data.op === 'forget' && result.removed === row.jobId) tasks.remove(row)
              else tasks.observe(row, meta)
            } catch { /* retain the original submission for explicit recheck */ }
          }
        }
        code = 0
        return result
      } finally {
        if (!passive.has(data.op) && !agentActions.has(data.op)) audit('studio', data.op, code, binding)
      }
    }
    return { scope, binding, descriptor, dockerTarget: boundDocker, workspaceId: descriptor.workspaceId, targetRevision: descriptor.targetRevision, run, policy, checkPolicy }
  }

  // Only explicitly enabled sessions take checkpoints. Wait at the first mutating
  // tool so fast edits cannot outrun a turn/start listener's asynchronous SSH read.
  const checkpoint = async (id, label) => {
    try {
      const target = await resolve(id)
      if (capture.get(id) === target.scope) return await target.run({ op: 'checkpoint', label })
    } catch (error) { errors.set(id, error.message) }
  }
  if (typeof ctx.on === 'function') {
    ctx.on('tools/pre-execute', async (exec, next) => {
      const id = exec.agent?.session?.id
      if (capture.has(id) && /^rw_(write_file|edit|append|remove|move|mkdir|exec|upload|push)$/.test(exec.name)) {
        if (!turns.has(id)) turns.set(id, checkpoint(id, 'Before · ' + new Date().toISOString()))
        await turns.get(id)
      }
      return next()
    })
    ctx.on('agent/turn-stopping', async ({ agent }) => {
      const id = agent?.session?.id
      const before = turns.get(id)
      turns.delete(id)
      if (before && await before) await checkpoint(id, 'After · ' + new Date().toISOString())
    })
    ctx.on('session/disposed', session => {
      for (const [token, entry] of checks) if (entry.sessionId === session.id) checks.delete(token)
      capture.delete(session.id)
      turns.delete(session.id)
      errors.delete(session.id)
      runtimeTargets.delete(session.id)
      stopPreview(session.id)
    })
  }
  ctx.effect(() => {
    manager()
    return () => {
      tasks.close()
      flows?.close()
      checks.clear()
      bridge?.dispatcher?.dispose()
      for (const id of previews.keys()) stopPreview(id)
    }
  }, 'dsh-remote.studio')

  function matchesTree(remote, binding, tree) {
    return remote?.bound && !remote.local && remote.ws === tree.path && remote.host === binding.host &&
      remote.port === binding.port && remote.username === binding.username && remote.alias === binding.alias
  }

  async function linkedSession(saved, tree) {
    if (!saved || tree?.changed) return
    try {
      const current = await resolve(saved.sessionId)
      if (current.scope !== saved.childScope || (tree && current.binding.ws !== tree.path)) return
      return getAgent(saved.sessionId)
    } catch { /* closed, unbound or no longer authorized */ }
  }

  async function openTree(target, data) {
    check(/^[a-zA-Z0-9][\w.-]{0,94}$/.test(data.name), 'Use a short alphanumeric worktree name')
    check(!data.prompt || typeof data.prompt === 'string' && data.prompt.length <= 16000, 'Invalid prompt')
    const controller = ctx.get('sessionController')
    check(typeof controller?.create === 'function', 'Host has no session controller')
    const value = await target.run(data)
    check(typeof value.path === 'string' && /^\/[^\\\0]+\/\.dsh-remote-studio\/[0-9a-f]{64}\/worktrees\/[\w.-]+$/.test(value.path)
      && value.path.endsWith('/' + data.name) && !value.path.split('/').includes('..'), 'Invalid checkout path')
    const local = await mirror(value.path, target.binding)
    const workspace = await ctx.get('workspaceRegistry')?.resolveByPath?.(local)
    const { sessionId } = await controller.create(workspace?.id ? { workspaceId: workspace.id } : { cwd: local })
    const child = await bindingForSession(sessionId)
    check(child.bound && child.ws === value.path && child.host === target.binding.host &&
      child.username === target.binding.username && child.port === target.binding.port, 'Child workspace mismatch', 409)
    childSessions.update(target.scope, data.name, { sessionId, childScope: fingerprint(child, sessionId),
      task: data.prompt?.slice(0, 400) })
    if (data.prompt?.trim()) {
      const parent = getAgent(data.sessionId)
      const selection = parent?.model?.current?.()
      if (selection?.model && selection.provider && controller.selectModel) {
        await controller.selectModel({ sessionId, provider: selection.provider, model: selection.model })
      }
      await controller.prompt({ sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: data.prompt }] }, AbortSignal.timeout(15000))
    }
    return { ...value, sessionId }
  }

  // UI and agent writes share one per-workspace lock and one audit record, including
  // actions backed by the local stores that never go through the remote worker.
  async function dispatch(target, data, signal) {
    signal?.throwIfAborted()
    if (passive.has(data.op)) return act(target, data, signal)
    // A foreground dispatch owns the write lock until its child exits. Its
    // cancellation must be able to reach it without releasing that lock.
    const takeLock = data.op !== 'collabDispatchCancel'
    if (takeLock) {
      check(!serial.has(target.scope), 'Another workspace action is running', 409)
      serial.add(target.scope)
    }
    let code = 1
    try {
      const result = await act(target, data, signal)
      code = 0
      return result
    } finally {
      if (takeLock) serial.delete(target.scope)
      if (agentActions.has(data.op) || data.op === 'treeCancel') audit('studio', data.op, code, target.binding)
    }
  }

  async function liveSummary(target, data, signal) {
    // One remote read supplies both services and ports. Bound it to one refresh
    // interval and isolate the independent local stores from worker failures.
    const deadline = AbortSignal.timeout(3500)
    const workerSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
    const optional = async fn => {
      try { return await fn() } catch { return null }
    }
    const read = (op, extra) => optional(() =>
      act(target, { op, scope: target.scope, sessionId: data.sessionId, ...extra }, workerSignal))
    // Connection setup (pool.detect) may not yet be observing the worker signal.
    const timeout = new Promise(resolve => workerSignal.addEventListener('abort', () => resolve(null), { once: true }))
    const [services, handoffs, team, bundleSummary, workspaceDescriptor, dockerTarget] = await Promise.all([
      Promise.race([read('services'), timeout]), read('handoffList'), read('collabList'), read('bundleDiscover'),
      optional(() => summarizeWorkspaceDescriptor(target.descriptor)), optional(() => dockerSummary(target.dockerTarget)),
    ])
    const collabSessions = team?.sessions || []
    const collabSessionId = data.collabSessionId || collabSessions[0]?.sessionId
    const active = collabSessionId ? await read('collabState', { collabSessionId }) : null
    const runs = collabSessionId ? await read('collabDispatchStatus', { collabSessionId }) : null
    const collabOpportunity = assessCollabOpportunity({
      currentHost: 'dsh',
      detectedDrivers: handoffBridge().dispatcher.listDrivers(),
      activeSessions: collabSessions,
      workspaceKind: 'remote',
      policy: target.policy,
    })
    const cli = getUnidockStatus?.()
    return {
      workspaceDescriptor, dockerTarget,
      preview: previewUrl(data.sessionId),
      unidock: cli ? { status: cli.status, autoInstall: cli.autoInstall } : null,
      // Empty lists are observations only when the corresponding read succeeded.
      servicesUnavailable: services == null,
      collaborationUnavailable: team == null || !!(collabSessionId && (!active || !runs)),
      services: services?.services || [], ports: services?.ports || [],
      grants: handoffs?.grants || [], collabSessions,
      activeCollab: active?.session || null,
      activeDispatches: (runs?.runs || []).slice(0, 8),
      collabOpportunity,
      bundleSummary,
    }
  }

  async function act(target, data, signal) {
    const { scope, binding, run } = target
    const { op, sessionId } = data
    if (op === 'info') return { scope, sessionId, taskIndexVersion: tasks.enabled ? 1 : 0, workspace: binding.ws, host: binding.host, policy: target.policy,
      workspaceId: target.workspaceId, targetRevision: target.targetRevision,
      workspaceDescriptor: summarizeWorkspaceDescriptor(target.descriptor),
      dockerTarget: dockerSummary(target.dockerTarget),
      automatic: capture.get(sessionId) === scope, warning: errors.get(sessionId),
      preview: previewUrl(sessionId) }
    check(scope === data.scope || (op === 'liveSummary' && data.scope == null), 'Workspace changed. Reopen the panel.', 409)
    if (op === 'ctestReview') {
      check(!target.dockerTarget, 'CTest requires a host SSH workspace. A container is selected.', 409)
      check(data.id == null || typeof data.id === 'string' && /^[a-f0-9]{32}$/.test(data.id), 'Invalid check ID')
      if (data.includeEvidence === true) return reader.review(target, data, signal)
      if (data.runId == null) return run({ op, id: data.id }, signal)
    }
    if (op === 'taskDetail' || op === 'taskStepLog' || (data.runId != null && (op === 'log' || op === 'ctestReview'))) {
      return reader.read(target, data, signal)
    }
    if (op === 'liveSummary') return liveSummary(target, data, signal)
    if (!passive.has(op)) check(data.confirmed === true, 'Confirmation required', 403)
    if (op === 'ctestPlan' || op === 'ctestStart') {
      check(!target.dockerTarget, 'CTest requires a host SSH workspace. A container is selected.', 409)
      if (op === 'ctestPlan') {
        const plan = await run({ op }, signal)
        target.checkPolicy()
        check(/^[a-f0-9]{64}$/.test(plan.digest) && plan.command, 'Unable to identify project inputs', 409)
        const token = randomUUID(), jobId = randomUUID().replaceAll('-', '')
        if (checks.size >= 64) checks.delete(checks.keys().next().value)
        const prior = tasks.job(sessionId, data.previousJobId)
        const taskId = prior?.kind === 'ctest' && matchesFlowTarget(target, prior) ? prior.taskId : undefined
        checks.set(token, { ...taskIdentity(sessionId, target), taskId, jobId, digest: plan.digest, expires: Date.now() + 300000 })
        return { ...plan, token, jobId }
      }
      // Only the reviewed, fixed command may run. Consume the plan before
      // dispatch so a lost response can be queried by ID but never replayed.
      const entry = checks.get(data.token)
      if (entry?.sessionId === sessionId && entry.scope === scope && entry.expires <= Date.now()) {
        checks.delete(data.token)
        throw Object.assign(new Error('Review the CTest plan again'), { httpStatus: 409, replan: true })
      }
      check(entry?.sessionId === sessionId && matchesFlowTarget(target, entry) && entry.expires > Date.now(),
        'Review the CTest plan again', 409)
      checks.delete(data.token)
      const row = tasks.begin('ctest', entry, entry.jobId, entry.digest, entry.taskId)
      try {
        return await run({ op, digest: entry.digest, jobId: entry.jobId }, signal)
      } catch (error) {
        if (row && error.replan === true) tasks.remove(row)
        throw error
      }
    }
    if (op === 'runtimeClear' || op === 'runtimeBind') {
      check(target.policy === 'danger-full-access', 'Containers require full access', 403)
    }
    if (op === 'runtimeBind' || op === 'runtimeInspect') {
      const ref = String(data.containerId || data.container || data.name || '').trim()
      check(ref || op === 'runtimeInspect', 'Container name or ID is required')
      const inspected = await run({ op: 'runtimeInspect', ...(ref ? { name: ref } : {}),
        ...(data.expectedId ? { expectedId: String(data.expectedId) } : {}) }, signal)
      if (op === 'runtimeInspect') return inspected
      target.checkPolicy()
      check(inspected.available && inspected.containers?.length === 1, inspected.reason || 'Container not found')
      const live = inspected.containers[0]
      const built = buildDockerRuntimeTarget(live, binding.ws, { cwdOverride: data.directory || '' })
      const docker = { ...built, scope, inspect: live }
      stopPreview(sessionId)
      runtimeTargets.set(sessionId, docker)
      return { bound: true, targetRevision: built.targetRevision, dockerTarget: dockerSummary(docker) }
    }
    if (op === 'runtimeClear') {
      stopPreview(sessionId)
      runtimeTargets.delete(sessionId)
      return { bound: false }
    }
    if (op === 'services' || op === 'ports') {
      // The worker's standalone ports path has no job state. The services
      // operation initializes that state and uses the same listener discovery.
      const raw = await run({ op: 'services' }, signal)
      const docker = target.dockerTarget
      // The worker inspects the SSH host. A container service may publish
      // a different port, or have no host listener when Docker uses NAT.
      const listeningPorts = [...(raw.ports || [])]
      if (docker) {
        for (const svc of raw.services || []) {
          if (svc.containerId === docker.runtime.instanceId && svc.port && svc.status === 'running') {
            listeningPorts.push({ port: svc.port, scope: 'container', owned: true, process: svc.label })
          }
        }
      }
      const ports = resolvePreviewCandidates({
        listeningPorts,
        runtime: docker ? docker.runtime : { kind: 'ssh' },
        containerPublishedPorts: docker ? docker.network.publishedPorts : [],
        containerNetworkMode: docker ? docker.inspect.networkMode : '',
      })
      return op === 'ports' ? { ports } : { services: raw.services || [], ports }
    }
    if (op === 'serviceStart') {
      const spec = validateServiceSpec(data)
      const docker = target.dockerTarget
      if (docker) {
        check(!spec.container || spec.container === docker.runtime.name || spec.container === docker.runtime.instanceId,
          'Rebind before starting a service in another container', 409)
        const expectedId = spec.containerId || data.expectedId
        check(!expectedId || expectedId === docker.runtime.instanceId, 'Container ID changed. Rebind the service.', 409)
        const live = await run({ op: 'runtimeInspect', containerId: docker.runtime.instanceId, expectedId: docker.runtime.instanceId }, signal)
        check(live.containers?.length === 1, 'Bound container is no longer available', 409)
        verifyDockerTargetConsistency(docker, live.containers[0])
        spec.container = docker.runtime.name || docker.runtime.instanceId
        spec.containerId = docker.runtime.instanceId
        spec.directory = spec.directory || docker.runtime.cwd
      } else if (spec.container) {
        const expectedId = spec.containerId || data.expectedId
        const live = await run({ op: 'runtimeInspect', name: spec.container, ...(expectedId ? { expectedId } : {}) }, signal)
        check(live.containers?.length === 1 && live.containers[0].id, 'Container is not available', 409)
        const built = buildDockerRuntimeTarget(live.containers[0], binding.ws, { cwdOverride: spec.directory })
        spec.containerId = built.runtime.instanceId
        spec.directory = built.runtime.cwd
      }
      return run({
        op: 'serviceStart',
        name: spec.name,
        command: spec.command,
        port: spec.port,
        timeout: spec.timeout,
        ...(spec.container ? { container: spec.container, containerId: spec.containerId, directory: spec.directory || '/workspace' } : {}),
      }, signal)
    }
    if (op === 'serviceStop' || op === 'serviceRestart') {
      const saved = await controlJob(run, target.policy, data.id, signal)
      if (op === 'serviceRestart') {
        validateServiceSpec(saved)
        if (saved.container) {
          const id = saved.containerId
          check(id && (!target.dockerTarget || target.dockerTarget.runtime.instanceId === id),
            'Rebind the original container before restarting this service', 409)
          const live = await run({ op: 'runtimeInspect', name: saved.container, expectedId: id }, signal)
          check(live.containers?.[0]?.id === id, 'The original container is no longer available', 409)
          if (target.dockerTarget) verifyDockerTargetConsistency(target.dockerTarget, live.containers[0])
        }
      }
      return run(controlRequest(op, data.id, saved), signal)
    }
    if ((op.startsWith('collab') && op !== 'collabList' && op !== 'collabCreate' && op !== 'collabDrivers') ||
        (op === 'handoffShare' && data.collabSessionId)) {
      const session = handoffBridge().collab.getSessionState(data.collabSessionId)
      check(session.workspaceId === target.workspaceId, 'Shared session belongs to another workspace', 403)
      if (op === 'collabState') return { session }
    }
    if (op === 'handoffShare' || op === 'handoffRefresh') {
      check(typeof data.id === 'string' && data.id.trim(), 'Task ID is required')
      if (op === 'handoffRefresh') check(typeof data.grantId === 'string', 'Grant ID is required')
      const log = await run({ op: 'log', id: data.id, tail: true }, signal)
      target.checkPolicy()
      const snapshot = {
        descriptor: target.descriptor,
        taskMeta: { ...log, truncated: log.truncated || log.skippedBytes > 0 },
        logTail: Buffer.from(log.chunk || '', 'base64').toString('utf8'),
      }
      const grant = op === 'handoffRefresh'
        ? handoffBridge().refreshSharedTask(data.grantId, snapshot)
        : handoffBridge().shareTask({ ...snapshot,
          ttlMinutes: Number(data.ttlMinutes || 15),
          collabSessionId: data.collabSessionId || null,
        })
      return { grant }
    }
    if (op === 'handoffRevoke') {
      check(handoffBridge().listSharedTasks(target.workspaceId).some(g => g.grantId === data.grantId),
        'No active grant for this workspace', 403)
      return handoffBridge().revokeSharedTask(data.grantId)
    }
    if (op === 'handoffList') {
      return { grants: handoffBridge().listSharedTasks(target.workspaceId) }
    }
    if (op === 'collabList') {
      return { sessions: handoffBridge().collab.listSessions({ workspaceId: target.workspaceId }) }
    }
    if (op === 'collabCreate') {
      const session = handoffBridge().collab.createSession({
        title: data.title || `Workspace ${binding.ws}`,
        workspaceId: target.workspaceId,
        targetRevision: target.targetRevision,
        creator: {
          agentId: data.agentId || `dsh:${sessionId.slice(0, 12)}`,
          host: 'dsh',
          role: data.role || 'coordinator',
          worktree: binding.ws,
          capabilities: target.descriptor.authLease.capabilities,
        },
      })
      return { session }
    }
    if (op === 'collabJoin') {
      const member = handoffBridge().collab.joinSession(data.collabSessionId, {
        agentId: data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        host: data.host || 'dsh',
        role: data.role || 'worker',
        worktree: data.worktree || binding.ws,
        capabilities: data.capabilities || target.descriptor.authLease.capabilities,
      })
      return { member }
    }
    if (op === 'collabTaskCreate') {
      const task = handoffBridge().collab.createTask(data.collabSessionId, {
        actorId: data.actorId || data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        title: data.title,
        description: data.description || '',
        roleHint: data.roleHint || data.role || '',
        dependsOn: data.dependsOn || [],
        targetPaths: data.targetPaths || data.paths || [],
      })
      return { task }
    }
    if (op === 'collabTaskClaim') {
      const task = handoffBridge().collab.claimTask(data.collabSessionId, {
        taskId: data.taskId,
        agentId: data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        claimedPaths: data.claimedPaths ?? data.paths,
        worktree: data.worktree,
      })
      return { task }
    }
    if (op === 'collabTaskUpdate') {
      const task = handoffBridge().collab.updateTask(data.collabSessionId, {
        taskId: data.taskId,
        agentId: data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        status: data.status,
        note: data.note || '',
        artifacts: data.artifacts,
        verification: data.verification,
      })
      return { task }
    }
    if (op === 'collabHandoff') {
      const handoff = handoffBridge().collab.handoffTask(data.collabSessionId, {
        taskId: data.taskId,
        fromAgentId: data.fromAgentId || data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        toAgentId: data.toAgentId,
        summary: data.summary,
        nextAction: data.nextAction || 'review',
        grantCapabilities: data.grantCapabilities || ['files.read', 'jobs.inspect'],
        ttlMinutes: Number(data.ttlMinutes || 15),
      })
      return { handoff }
    }
    if (op === 'collabPost') {
      const message = handoffBridge().collab.postMessage(data.collabSessionId, {
        fromAgentId: data.fromAgentId || data.agentId || `dsh:${sessionId.slice(0, 12)}`,
        to: data.to || [data.toAgentId || 'all'],
        kind: data.kind || 'note',
        taskId: data.taskId || null,
        text: data.text,
      })
      return { message }
    }
    if (op === 'collabInbox') {
      return handoffBridge().collab.getInbox(data.collabSessionId, {
        agentId: data.agentId || '',
        sinceSeq: Number(data.sinceSeq || 0),
      })
    }
    if (op === 'collabDrivers') {
      const drivers = handoffBridge().dispatcher.listDrivers()
      const sessions = handoffBridge().collab.listSessions({ workspaceId: target.workspaceId })
      return {
        drivers,
        opportunity: assessCollabOpportunity({
          currentHost: 'dsh',
          detectedDrivers: drivers,
          activeSessions: sessions,
          workspaceKind: 'remote',
          policy: target.policy,
        }),
      }
    }
    if (op === 'collabDispatch') {
      target.checkPolicy()
      const defaultCwd = binding.mirrorDir || ''
      const cwd = String(data.cwd || '').trim()
      const requestedCwd = cwd && defaultCwd ? path.resolve(defaultCwd, cwd) : cwd || defaultCwd
      check(requestedCwd, 'Local workspace mirror directory or explicit cwd is required to wake an external agent', 409)
      const restricted = target.policy !== 'danger-full-access'
      const confinement = 'External agent cwd must stay inside the bound workspace mirror'
      if (restricted) check(defaultCwd, confinement, 403)
      check(statSync(requestedCwd, { throwIfNoEntry: false })?.isDirectory(), 'Working directory does not exist', 409)
      const resolvedCwd = realpathSync(requestedCwd)
      if (restricted) {
        const rel = path.relative(realpathSync(defaultCwd), resolvedCwd)
        check(rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel), confinement, 403)
      }
      const activeGrants = handoffBridge().listSharedTasks(target.workspaceId).map(g => g.grantId)
      return handoffBridge().dispatcher.dispatch({
        sessionId: data.collabSessionId,
        host: data.host,
        agentId: data.agentId || '',
        role: data.role || 'worker',
        worktree: data.worktree || 'main',
        taskId: data.taskId || null,
        prompt: data.prompt || '',
        cwd: resolvedCwd,
        model: data.model || '',
        timeoutSec: data.timeoutSec ?? data.timeout ?? 300,
        background: data.background === true,
        signal: data.background === true ? undefined : signal,
        autoJoin: data.autoJoin !== false,
        workspaceContext: {
          remoteHost: binding.host || '',
          remotePath: binding.ws || '',
          mirrorDir: binding.mirrorDir || '',
          dockerContainer: target.dockerTarget?.runtime?.name || '',
          grantIds: activeGrants,
        },
      })
    }
    if (op === 'collabDispatchStatus') {
      if (data.runId) {
        return { run: handoffBridge().dispatcher.getRun(data.collabSessionId, data.runId) }
      }
      return { runs: handoffBridge().dispatcher.listRuns(data.collabSessionId) }
    }
    if (op === 'collabDispatchCancel') {
      target.checkPolicy()
      return handoffBridge().dispatcher.cancel(data.collabSessionId, data.runId)
    }
    if (op === 'bundleDiscover') {
      check(binding.mirrorDir, 'Local mirror directory is required for bundle discovery', 409)
      const discovered = discoverWorkspaceBundleCandidates({
        workspaceDir: binding.mirrorDir,
        descriptor: target.descriptor,
      })
      return {
        projectName: discovered.projectName,
        runtime: discovered.runtime,
        candidates: discovered.candidates,
        excludedAutomatically: discovered.excludedAutomatically,
      }
    }
    if (op === 'bundlePreview' || op === 'bundleExport') {
      check(binding.mirrorDir, 'Local mirror directory is required for bundle export', 409)
      const dryRun = op === 'bundlePreview'
      const bundleName = String(data.name || '').trim()
      check(!/[\\/\0]/.test(bundleName), 'Bundle name must not contain a path')
      const outDir = dryRun
        ? ''
        : path.join(home || path.dirname(binding.mirrorDir), 'unidock-exports', `${bundleName || 'workspace'}.ubundle`)
      const exported = exportWorkspaceBundle({
        workspaceDir: binding.mirrorDir,
        descriptor: target.descriptor,
        name: bundleName,
        version: String(data.version || '1.0.0').trim(),
        includeSkills: Array.isArray(data.includeSkills) ? data.includeSkills : null,
        includeInstructions: data.includeInstructions !== false,
        includeRunbooks: Array.isArray(data.includeRunbooks) ? data.includeRunbooks : null,
        includeKnowledge: Array.isArray(data.includeKnowledge) ? data.includeKnowledge : [],
        outDir,
        dryRun,
      })
      return {
        dryRun: exported.dryRun,
        outDir: exported.outDir,
        bundleDigest: exported.bundleDigest,
        metadata: exported.spec.metadata,
        assets: exported.spec.assets,
        stats: exported.stats,
        excludedAutomatically: exported.excludedAutomatically,
      }
    }
    if (op === 'team') {
      const agents = []
      for (const [name, saved] of childSessions.entries(scope)) {
        if (agents.length >= 24) break
        const agent = await linkedSession(saved)
        const row = { name, status: 'unknown' }
        agents.push(row)
        if (!agent) { row.stale = true; continue }
        const { task, sessionId: childId } = saved
        row.sessionId = childId
        const events = agent.session.snapshotEvents?.().slice(-512) || []
        const latest = events.findLast(e => e.type === 'turn/start')
        const current = latest ? events.slice(events.indexOf(latest)) : events
        const last = type => current.findLast(e => e.type === type)?.data
        const text = m => m?.content?.filter?.(p => p.type === 'text').map(p => p.text).join(' ').slice(0, 400)
        const reason = last('turn/end')?.reason?.kind
        Object.assign(row, { status: reason || agent.status || 'unknown',
          task: task || text(events.findLast(e => e.type === 'user/message')?.data.message),
          result: text(last('assistant/message')?.message), todos: last('todo/write')?.todos?.slice(0, 20),
          calls: current.filter(e => e.type === 'tool/call').length,
          errors: current.filter(e => e.type === 'tool/result' && e.data.message?.isError).length,
          tool: last('tool/call')?.name })
      }
      return { agents }
    }
    if (op === 'automatic') {
      if (data.enabled) capture.set(sessionId, scope)
      else capture.delete(sessionId)
      errors.delete(sessionId)
      return { automatic: capture.has(sessionId) }
    }
    if (op === 'history') return { ...await run(data, signal), warning: errors.get(sessionId) }
    if (op === 'plan' || op === 'planTask') {
      const task = op === 'planTask'
      if (task) check(data.container, 'Container name or ID is required')
      const request = task ? { steps: [{ name: 'task', command: data.command, container: data.container,
        directory: data.directory, timeout: data.timeout }] } : data
      const plan = await planFlow(request, sessionId, resolve)
      const token = randomUUID()
      if (plans.size >= 64) plans.delete(plans.keys().next().value)
      plans.set(token, { ...taskIdentity(sessionId, target), plan, task, label: data.label, expires: Date.now() + 300000 })
      return { token, ...plan }
    }
    if (op === 'startFlow' || (op === 'launch' && (data.container || data.token))) {
      const entry = plans.get(data.token)
      check(entry?.sessionId === sessionId && entry.task === (op === 'launch') && entry.expires > Date.now(),
        'Review the plan again')
      check(matchesFlowTarget(target, entry), 'Review the plan again', 409)
      plans.delete(data.token)
      if (entry.task) {
        const [step] = entry.plan.steps
        await checkTaskTarget(target, step)
        const { command, container, containerId, directory, timeout } = step
        return run({ op, label: entry.label, command, container, containerId, directory, timeout }, signal)
      }
      const flow = manager().start({ ...entry.plan, identity: taskIdentity(sessionId, target) })
      void flows.tick()
      return { flow }
    }
    if (op === 'launch') {
      const { command, label } = data
      check(typeof command === 'string' && command.trim() && [...command.trim()].length <= 8192 &&
        command.isWellFormed() && !command.includes('\0'), 'Invalid task command')
      let timeout = data.timeout
      if (timeout === '' || timeout == null) timeout = 86400
      if (typeof timeout === 'string' && /^\d+$/.test(timeout)) timeout = Number(timeout)
      check(Number.isInteger(timeout) && timeout >= 1 && timeout <= 604800, 'Use a timeout from 1 to 604800 seconds')
      if (!tasks.enabled || target.dockerTarget) return run({ op, command, label, timeout }, signal)
      const jobId = randomUUID().replaceAll('-', '')
      const submissionDigest = createHash('sha256').update(JSON.stringify([jobId, scope, command, timeout])).digest('hex')
      tasks.begin('ssh', taskIdentity(sessionId, target), jobId, submissionDigest)
      return run({ op, command, label, timeout, jobId, submissionDigest }, signal)
    }
    if (op === 'flows') {
      // Leave the stop control reachable without transferring the old plan.
      return { flows: manager().list(sessionId).map(flow => {
        if (!flow.identity || matchesFlowTarget(target, flow.identity)) return flow
        const { id, state, started, next } = flow
        return { id, state, started, next, steps: [], targetChanged: true,
          warning: 'Restore the original workspace and permissions to view this workflow.' }
      }) }
    }
    if (op === 'stopFlow' || op === 'deleteFlow') {
      const flow = manager().list(sessionId).find(f => f.id === data.id)
      if (op === 'deleteFlow' && flow?.identity) check(matchesFlowTarget(target, flow.identity), 'Workflow target changed', 409)
      return manager().change(sessionId, data.id, op === 'deleteFlow')
    }
    if (op === 'flowLog') {
      const flow = manager().list(sessionId).find(f => f.steps.some(step => step.id === data.id))
      const step = flow?.steps.find(s => s.id === data.id)
      check(step, 'Unknown workflow step')
      return reader.stepLog(target, flow, step, data, signal)
    }
    if (op === 'parallel') {
      check(Array.isArray(data.tasks) && data.tasks.length > 0 && data.tasks.length <= 6, 'Provide 1–6 worktrees')
      const names = new Set()
      for (const task of data.tasks) {
        check(typeof task?.name === 'string' && /^[a-zA-Z0-9][\w.-]{0,94}$/.test(task.name)
          && !names.has(task.name) && typeof task.prompt === 'string' && task.prompt.trim() && task.prompt.length <= 16000, 'Invalid task or duplicate name')
        names.add(task.name)
      }
      // Serialize Git metadata writes. prompt() only queues the inbox item, so the agents run independently.
      const submitted = []
      for (const { name, prompt } of data.tasks) {
        try { submitted.push({ name, ...await openTree(target, { op: 'treeCreate', sessionId, name, prompt }) }) }
        catch (error) { submitted.push({ name, error: error.message }) }
      }
      return { submitted }
    }
    if (['treeTasks', 'treeRefresh', 'treeTail', 'treeDownload', 'treeCancel'].includes(op)) {
      check(target.policy === 'danger-full-access', 'Worktrees require full access', 403)
      const snapshot = treeScopes.get(scope)
      const source = snapshot?.paths.get(data.name)
      check(source && snapshot.expires > Date.now(), 'Refresh the worktree list first', 409)
      const ref = binding.alias || binding.host
      check(snapshot.peer && ref, 'SSH peer unavailable. Refresh the worktree list.', 409)
      const options = { home: unidockHome, target: ref, source, peer: snapshot.peer, signal }
      const offset = data.offset ?? 0
      check(Number.isSafeInteger(offset) && offset >= 0, 'Invalid page')
      const name = data.name
      if (op === 'treeTasks') {
        const listing = await listBoundTasks({ ...options, offset })
        target.checkPolicy()
        check(treeScopes.get(scope)?.paths.get(name) === source, 'Worktree changed', 409)
        return { history: { ...listing, name, offset } }
      }
      const tree = await run({ op: 'treeOpen', name }, signal)
      check(tree.path === source, 'Worktree changed', 409)
      const current = await resolve(sessionId)
      check(current.scope === scope && current.policy === target.policy, 'Parent binding changed', 409)
      const execute = async stdin => {
        signal?.throwIfAborted()
        target.checkPolicy()
        let size = 0
        const chunks = []
        const result = await current.binding.pool.exec('/bin/sh -s', {
          stdin, signal, timeoutMs: 30000,
          onData(channel, bytes) {
            if (channel !== 'stdout') return
            size += bytes.length
            if (size <= 2 * 1024 * 1024) chunks.push(Buffer.from(bytes))
          },
        })
        target.checkPolicy()
        check(result.code === 0 && !result.signal && size <= 2 * 1024 * 1024,
          'Task unavailable. Check the SSH target and checkout.', 409)
        return size ? Buffer.concat(chunks).toString() : result.stdout
      }
      const task = await readBoundTask(data.planId, { ...options, execute,
        tail: op === 'treeTail', cancel: op === 'treeCancel', download: op === 'treeDownload' })
      check(task.status !== 'TARGET_CHANGED', 'Task target or checkout changed', 409)
      return { task: { ...task, name } }
    }
    if (op === 'treeCandidates') {
      const { name } = data
      check(typeof name === 'string' && /^[a-zA-Z0-9][\w.-]{0,94}$/.test(name), 'Select a worktree')
      const tree = await run({ op: 'treeOpen', name }, signal)
      check(!await linkedSession(childSessions.entries(scope).get(name), tree), 'The worktree is already linked', 409)
      const candidates = new Set()
      for (const agent of listAgents()) {
        signal?.throwIfAborted()
        const id = agent?.session?.id
        if (typeof id !== 'string' || !id.trim() || id.length >= 256 || id === sessionId) continue
        try {
          if (official(agent) || !['workspace-write','danger-full-access'].includes(mode(agent))) continue
          const remote = await bindingForSession(id)
          const active = getAgent(id)
          if (active?.session?.id === id && !official(active) &&
              ['workspace-write','danger-full-access'].includes(mode(active)) && matchesTree(remote, binding, tree)) {
            candidates.add(id)
          }
        } catch { /* Unavailable sessions do not contribute identity or error details. */ }
      }
      target.checkPolicy()
      const current = await resolve(sessionId)
      check(current.scope === scope && current.policy === target.policy, 'Parent binding changed', 409)
      return { choices: { name, ids: [...candidates].sort() } }
    }
    if (op === 'treeReview' || op === 'treeRelink') {
      // Relinking updates only the parent index. Never create, redirect or
      // prompt an agent as a side effect of recovering an existing session.
      const apply = op === 'treeRelink'
      const prior = repairs.get(data.token)
      if (apply) {
        check(prior?.scope === scope && prior.expires > Date.now(), 'Review the binding again', 409)
        repairs.delete(data.token)
      }
      const { name, candidate } = apply ? prior : data
      check(typeof name === 'string' && /^[a-zA-Z0-9][\w.-]{0,94}$/.test(name) &&
        typeof candidate === 'string' && candidate.length > 0 && candidate !== sessionId, 'Select an active child session')
      const saved = childSessions.entries(scope).get(name)
      const tree = await run({ op: 'treeOpen', name }, signal)
      check(!await linkedSession(saved, tree), 'The worktree is already linked', 409)
      const child = await resolve(candidate)
      const remote = child.binding
      check(matchesTree(remote, binding, tree), 'Session is on another SSH target or checkout', 409)
      const current = await resolve(sessionId)
      check(current.scope === scope && current.policy === 'danger-full-access', 'Parent binding changed', 409)
      target.checkPolicy()
      child.checkPolicy()
      const review = { scope, name, candidate, childScope: child.scope, childPolicy: child.policy, previous: saved?.childScope,
        path: tree.path, ref: tree.ref, checkout: tree.checkout, host: binding.host, user: binding.username, port: binding.port }
      if (!apply) {
        const token = randomUUID()
        if (repairs.size >= 64) repairs.delete(repairs.keys().next().value)
        repairs.set(token, { ...review, expires: Date.now() + 300000 })
        return { repair: { ...review, token } }
      }
      check(Object.keys(review).every(key => prior[key] === review[key]), 'Binding changed. Review again.', 409)
      childSessions.update(scope, name, { sessionId: candidate, childScope: child.scope })
      return { sessionId: candidate, path: tree.path }
    }
    if (op === 'treeResume') {
      const saved = childSessions.entries(scope).get(data.name)
      check(saved && saved.childScope === data.childScope, 'Refresh the worktree list before restoring', 409)
      const tree = await run({ op: 'treeOpen', name: data.name }, signal)
      const controller = ctx.get('sessionController')
      check(typeof controller?.resolveAgent === 'function', 'Reopen the original session in DSH')
      target.checkPolicy()
      const result = await controller.resolveAgent(saved.sessionId)
      target.checkPolicy()
      check(!result?.error && await linkedSession(saved, tree), 'Original session unavailable or binding changed. Select a session again.', 409)
      return { sessionId: saved.sessionId, path: tree.path }
    }
    if (op === 'trees') {
      const { peer, ...result } = await run({ op, identifyPeer: true }, signal)
      const paths = new Map(result.trees.filter(t => !t.changed).map(t => [t.name, t.path]))
      treeScopes.delete(scope)
      if (treeScopes.size >= 128) treeScopes.delete(treeScopes.keys().next().value)
      treeScopes.set(scope, { paths, peer, expires: Date.now() + 300000 })
      for (const tree of result.trees) {
        const saved = childSessions.entries(scope).get(tree.name)
        if (!saved) continue
        const agent = await linkedSession(saved, tree)
        if (!agent) {
          tree.stale = true
          tree.reason = tree.changed ? 'checkout' : getAgent(saved.sessionId) ? 'binding' : 'inactive'
          if (!tree.changed && !getAgent(saved.sessionId) && typeof ctx.get('sessionController')?.resolveAgent === 'function') {
            tree.resumeScope = saved.childScope
          }
          continue
        }
        tree.sessionId = saved.sessionId
        tree.status = agent.status
      }
      return result
    }
    if (treeOps.has(op)) {
      if (op !== 'treeRemove') return openTree(target, data)
      const child = childSessions.entries(scope).get(data.name)?.sessionId
      check(!child || !getAgent(child)?.status || getAgent(child)?.status === 'idle', 'Stop the agent before removing this checkout')
      const value = await run(data, signal)
      childSessions.update(scope, data.name, null)
      return value
    }
    if (op === 'closePreview') {
      stopPreview(sessionId)
      return { closed: true }
    }
    if (op === 'preview') {
      const validPort = n => Number.isInteger(n) && n > 1023 && n <= 65535
      const auto = data.autoListen === true && data.listenPort === undefined
      check((auto || validPort(data.listenPort)) && validPort(data.targetPort), 'Use ports 1024–65535')
      let targetPort = data.targetPort
      if (data.containerPort != null) {
        const docker = target.dockerTarget
        check(docker, 'Bind a container before previewing a container port', 409)
        const id = docker.runtime.instanceId
        const live = await run({ op: 'runtimeInspect', containerId: id, expectedId: id }, signal)
        check(live.containers?.length === 1, 'Bound container is no longer available', 409)
        verifyDockerTargetConsistency(docker, live.containers[0])
        const mapped = resolveContainerPreviewPort(live.containers[0], data.containerPort)
        check(mapped.reachable && validPort(mapped.hostPort), mapped.reason || 'Unsafe host port', 409)
        check(!auto || mapped.hostPort === targetPort, 'Published port changed. Refresh the preview.', 409)
        targetPort = mapped.hostPort
      }
      target.checkPolicy()
      stopPreview(sessionId)
      const forward = new ForwardManager(binding.pool)
      const def = forward.define({ listenPort: auto ? 0 : data.listenPort, targetPort, targetHost: '127.0.0.1' })
      // Register before connecting so disposal also cancels an in-flight start.
      const preview = { forward, scope, revision: target.targetRevision, policy: target.policy }
      previews.set(sessionId, preview)
      try {
        const result = await forward.start(def)
        signal?.throwIfAborted()
        target.checkPolicy()
        check(previews.get(sessionId) === preview, 'Preview cancelled', 409)
        check(result.ok, result.error)
        return { url: previewUrl(sessionId), targetPort }
      } catch (error) {
        if (previews.get(sessionId) === preview) stopPreview(sessionId)
        throw error
      }
    }
    return run(data, signal)
  }

  const inspect = async (sessionId, args, signal) => {
    const { action, id, offset, before, after, path, method, line, column, symbol } = args
    const studioAction = agentActions.has(action)
    check(studioAction || ['jobs','log','wait','history','delta','trees','language'].includes(action), 'Inspection only: unsupported Studio action')
    check(action !== 'language' || method !== 'rename', 'Use the workbench to review a rename')
    const target = await resolve(sessionId)
    const end = Date.now() + 30000
    let result
    do {
      signal?.throwIfAborted()
      result = studioAction
        ? await dispatch(target, { ...args, op: action, sessionId, scope: target.scope, confirmed: true }, signal)
        : await target.run({ op: action === 'wait' ? 'log' : action, id, offset,
          tail: (action === 'log' || action === 'wait') && offset == null, before, after, path, method, line, column, symbol }, signal)
      if (action !== 'wait' || !['running','starting','stopping'].includes(result.status)) break
      await sleep(1500, undefined, { signal })
    } while (Date.now() < end)
    if (result.chunk != null) {
      result.text = Buffer.from(result.chunk, 'base64').toString()
      delete result.chunk
    }
    const text = JSON.stringify(result)
    return text.length <= 100000 ? text : text.slice(0, 100000) + '\n[partial output]'
  }
  const route = { kind: 'exact', path: '/dsh-remote/studio', handler: async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
    try {
      const data = parseJsonObject(await readBody(req))
      check(req.headers?.['x-dsh-studio'] === '2', 'Workspace UI header required', 403)
      if (data.op === 'taskIndex') return sendJson(res, 200, await reader.list(data.sessionIds, req.signal))
      check(data.sessionId && typeof data.op === 'string', 'Session and action required')
      const target = await reader.resolveRequest(data, req.signal)
      const value = await dispatch(target, data, req.signal)
      return sendJson(res, 200, { ...value, ok: true })
    } catch (error) {
      return sendJson(res, error.httpStatus || 400, { ok: false, error: String(error.message).slice(0, 4096),
        ...(error.replan === true ? { replan: true } : {}) })
    }
  } }
  return { route, inspect }
}
