import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { ForwardManager } from './forwards.js'
import { fingerprint, runWorker } from './studio-worker.js'
import { StudioFlows, planFlow } from './studio-flows.js'
import { descriptorFromDshBinding } from './adapters/dsh/binding.js'
import { summarizeWorkspaceDescriptor } from './engine/core/workspace.js'

const operations = new Set((
  'resources history checkpoint delta undo watch jobs launch log cancel forget containers debug language ' +
  'refs stage unstage hunks stageHunk staged commit push stash stashPop stashApply switch newBranch deleteBranch ' +
  'compare merge cherryPick revert showCommit mergeContinue cherryContinue revertContinue blame fileHistory ' +
  'conflict ours theirs trees treeCreate treeOpen treeRemove pr mr'
).split(' '))
const passive = new Set(('history delta watch jobs log refs hunks staged compare showCommit blame fileHistory conflict trees ' +
  'resources team flows flowLog plan info').split(' '))
const treeOps = new Set(['treeCreate', 'treeOpen', 'treeRemove'])

function check(ok, message, httpStatus = 400) {
  if (!ok) throw Object.assign(new Error(message), { httpStatus })
}

export function createStudio({ ctx, home, bindingForSession, getAgent, official, mode, audit, mirror, readBody, parseJsonObject, sendJson }) {
  const previews = new Map()
  const capture = new Map()
  const turns = new Map()
  const serial = new Set()
  const plans = new Map()
  const errors = new Map()
  const childSessions = new Map()
  let flows
  const manager = () => flows ??= new StudioFlows(home, resolve)
  async function resolve(id) {
    check(typeof id === 'string' && id.trim() && id.length < 256, 'Session required')
    const agent = getAgent(id)
    check(agent?.session?.id === id && !official(agent), 'An active dsh-remote session is required', 403)
    const policy = mode(agent)
    check(policy === 'workspace-write' || policy === 'danger-full-access', 'Remote execution disabled by session policy', 403)
    const binding = await bindingForSession(id)
    check(binding.bound && !binding.local && binding.ws?.startsWith('/') && binding.ws !== '/', 'Open a remote POSIX project', 403)
    const scope = fingerprint(binding, id)
    const descriptor = descriptorFromDshBinding(binding, { sessionId: id, policy, official: false })
    const run = async (data, signal) => {
      check(operations.has(data.op), 'Unsupported workspace action')
      check(!official(agent) && mode(agent) === policy, 'Session policy changed', 403)
      if (data.op.startsWith('tree') || data.container || data.op === 'containers') {
        check(policy === 'danger-full-access', 'Worktrees outside the checkout and containers require full access', 403)
      }
      let code = 1
      try {
        const result = await runWorker(binding, scope, data, signal)
        code = 0
        return result
      } finally {
        if (!passive.has(data.op)) audit('studio', data.op, code, binding)
      }
    }
    return { scope, binding, descriptor, workspaceId: descriptor.workspaceId, targetRevision: descriptor.targetRevision, run, policy }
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
      capture.delete(session.id)
      turns.delete(session.id)
      errors.delete(session.id)
      previews.get(session.id)?.detach()
      previews.delete(session.id)
    })
  }
  ctx.effect(() => {
    manager()
    return () => {
      flows?.close()
      for (const forward of previews.values()) forward.detach()
    }
  }, 'dsh-remote.studio')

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
    childSessions.set(target.scope + ':' + data.name, { sessionId, ws: child.ws, task: data.prompt?.slice(0, 400) })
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

  async function act(target, data, signal) {
    const { scope, binding, run } = target
    const { op, sessionId } = data
    if (op === 'info') return { scope, sessionId, workspace: binding.ws, host: binding.host, policy: target.policy,
      workspaceId: target.workspaceId, targetRevision: target.targetRevision,
      workspaceDescriptor: summarizeWorkspaceDescriptor(target.descriptor),
      automatic: capture.get(sessionId) === scope, warning: errors.get(sessionId),
      preview: previews.get(sessionId)?.list().find(d => d.active) ? 'http://127.0.0.1:' + previews.get(sessionId).list()[0].listenPort + '/' : '' }
    check(scope === data.scope, 'Workspace changed. Reopen the panel.', 409)
    if (!passive.has(op)) check(data.confirmed === true, 'Confirmation required', 403)
    if (op === 'team') {
      const agents = []
      for (const [key, { sessionId: childId, ws, task }] of childSessions) {
        if (!key.startsWith(scope + ':') || agents.length >= 24) continue
        const name = key.slice(scope.length + 1)
        const agent = getAgent(childId)
        const row = { name, status: 'unknown' }
        agents.push(row)
        if (!agent?.session || agent.session.id !== childId) continue
        const child = await bindingForSession(childId)
        if (!child?.bound || child.local || child.host !== binding.host || child.port !== binding.port || child.username !== binding.username ||
            child.ws !== ws) continue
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
    if (op === 'plan') {
      const plan = await planFlow(data, sessionId, resolve)
      const token = randomUUID()
      if (plans.size >= 64) plans.delete(plans.keys().next().value)
      plans.set(token, { scope, plan, expires: Date.now() + 300000 })
      return { token, ...plan }
    }
    if (op === 'startFlow') {
      const entry = plans.get(data.token)
      check(entry?.scope === scope && entry.expires > Date.now(), 'Review the plan again')
      plans.delete(data.token)
      const flow = manager().start(entry.plan)
      void flows.tick()
      return { flow }
    }
    if (op === 'flows') return { flows: manager().list(sessionId) }
    if (op === 'stopFlow' || op === 'deleteFlow') return manager().change(sessionId, data.id, op === 'deleteFlow')
    if (op === 'flowLog') {
      const step = manager().list(sessionId).flatMap(flow => flow.steps).find(s => s.id === data.id)
      check(step, 'Unknown workflow step')
      const current = await resolve(step.sessionId)
      check(current.scope === step.scope, 'Step target changed')
      return current.run({ op: 'log', id: data.id, offset: data.offset }, signal)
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
    if (op === 'trees') {
      const result = await run(data, signal)
      for (const tree of result.trees) {
        tree.sessionId = childSessions.get(scope + ':' + tree.name)?.sessionId
        if (tree.sessionId) tree.status = getAgent(tree.sessionId)?.status
      }
      return result
    }
    if (treeOps.has(op)) {
      if (op !== 'treeRemove') return openTree(target, data)
      const key = scope + ':' + data.name
      const child = childSessions.get(key)?.sessionId
      check(!child || !getAgent(child)?.status || getAgent(child)?.status === 'idle', 'Stop the agent before removing this checkout')
      const value = await run(data, signal)
      childSessions.delete(key)
      return value
    }
    if (op === 'preview' || op === 'closePreview') {
      previews.get(sessionId)?.detach()
      previews.delete(sessionId)
      if (op === 'closePreview') return { closed: true }
      const { listenPort, targetPort } = data
      check([listenPort, targetPort].every(n => Number.isInteger(n) && n > 1023 && n <= 65535), 'Use ports 1024–65535')
      const forward = new ForwardManager(binding.pool)
      const def = forward.define({ listenPort, targetPort, targetHost: '127.0.0.1' })
      const result = await forward.start(def)
      if (!result.ok) { forward.detach(); throw new Error(result.error) }
      previews.set(sessionId, forward)
      return { url: 'http://127.0.0.1:' + listenPort + '/' }
    }
    return run(data, signal)
  }

  const inspect = async (sessionId, args, signal) => {
    const { action, id, offset, before, after, path, method, line, column, symbol } = args
    check(['jobs','log','wait','history','delta','trees','language'].includes(action), 'Inspection only')
    check(action !== 'language' || method !== 'rename', 'Use the workbench to review a rename')
    const target = await resolve(sessionId)
    const end = Date.now() + 30000
    let result
    do {
      signal?.throwIfAborted()
      result = await target.run({ op: action === 'wait' ? 'log' : action, id, offset, before, after, path, method, line, column, symbol }, signal)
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
    let lock
    try {
      const data = parseJsonObject(await readBody(req))
      check(data.sessionId && typeof data.op === 'string', 'Session and action required')
      check(req.headers?.['x-dsh-studio'] === '2', 'Workspace UI header required', 403)
      const target = await resolve(data.sessionId)
      if (!passive.has(data.op)) {
        check(!serial.has(target.scope), 'Another workspace action is running', 409)
        serial.add(target.scope)
        lock = target.scope
      }
      const value = await act(target, data, req.signal)
      return sendJson(res, 200, { ...value, ok: true })
    } catch (error) {
      return sendJson(res, error.httpStatus || 400, { ok: false, error: String(error.message).slice(0, 4096) })
    } finally { if (lock) serial.delete(lock) }
  } }
  return { route, inspect }
}
