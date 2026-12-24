// Isolated, nonce-guarded acceptance routes for official Environment coexistence.
// The launcher supplies only disposable directories and test credentials.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { createBuildAdapter, createOfficialBuildAdapter, createOfficialFailureAdapter, createMismatchAdapter } from '../../../test/harness/agent-build-model.js'
import { resolveOfficialService } from '../../../lib/official-environment.js'

const require = createRequire(path.join(process.env.IT_DSH_MODULES, '__environment_fixture__.cjs'))
const llm = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-llm')))
export const name = 'environment-build-e2e-fixture'
export const inject = ['llm', 'agents', 'webServer', 'sessionController']

export function apply(ctx) {
  if (process.env.DSH_AGENT_E2E !== '1' || !process.env.DSH_AGENT_E2E_NONCE) throw Error('test fixture requires an isolated E2E launcher')
  const guard = (req, res) => {
    if (req.headers['x-dsh-agent-e2e'] !== process.env.DSH_AGENT_E2E_NONCE) { res.statusCode = 403; res.end(); return false }
    return true
  }
  const ptc = process.env.IT_AGENT_PTC === '1'
  // 0.4.0: ctx.execHostPolicy + ctx.execHosts; 0.3.0: ctx.toolExecHosts; older lines: ctx.toolEnvironments.
  const toolEnvironments = () => resolveOfficialService(ctx)
  const pluginProject = process.env.DSH_E2E_PLUGIN_PROJECT
  const officialProject = process.env.DSH_E2E_OFFICIAL_PROJECT
  const handle = process.env.DSH_E2E_OFFICIAL_HANDLE
  const adapters = {
    plugin: pluginProject ? createBuildAdapter(llm, { project: pluginProject }) : null,
    official: officialProject ? createOfficialBuildAdapter(llm, { project: officialProject, ptc, hostPrompt: () => ctx.get('execHostPolicy') ? false : ctx.get('toolExecHosts')?.allowHostSwitch !== false, expectSwitch: process.env.IT_ENV_INTEGRATED === '1' && process.env.DSH_E2E_PROFILE === 'both' }) : null,
    failure: officialProject ? createOfficialFailureAdapter(llm, { project: officialProject, ptc }) : null,
    mismatch: createMismatchAdapter(llm, { ptc }),
  }
  for (const [kind, adapter] of Object.entries(adapters)) if (adapter) ctx.llm.registerAdapter(['scripted-env-' + kind], adapter)
  const runs = new Map()
  const body = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  }
  const json = (res, value, status = 200) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(value))
  }
  const create = async (kind, cwd) => {
    const sessionId = 'environment-' + kind + '-e2e'
    await ctx.sessionController.create({ sessionId, cwd, ...(ptc ? { agentPreset: 'ptc' } : {}) })
    await ctx.sessionController.selectModel({ sessionId, provider: 'scripted-env-' + kind, model: 'deterministic' })
    const agent = ctx.agents.get(sessionId)
    // macOS has no confined runner, so local acceptance explicitly uses
    // full access. Linux CI installs bubblewrap and keeps workspace-write,
    // exercising the official remote sandbox instead of bypassing it.
    if (process.platform === 'darwin') ctx.get('permissionPresets')?.set(agent.session, 'danger-full-access')
    return agent
  }
  let promptSequence = 0
  const prompt = async (agent, text) => {
    await ctx.sessionController.prompt({ sessionId: agent.id, requestId: agent.id + '-prompt-' + (++promptSequence), mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
  }
  const promptFor = (kind, agent) => prompt(agent, kind === 'plugin'
    ? '用 rw_* 读取、编译、修复并运行插件远程项目。'
    : kind === 'official'
      ? '用内置 read/bash/edit 在已选择的官方环境中完成真实编译、修复和运行。'
      : kind === 'failure'
        ? '读取不存在的文件并原样报告官方错误。'
        : '在同一会话依次使用 rw_exec 与 bash，记录当前双后端行为。')
  const start = async (kind, input) => {
    const agent = await create(kind, input.cwd)
    let selection = null
    if (kind !== 'plugin' && !input.defer) {
      selection = await toolEnvironments().set(agent.session, { host: handle, cwd: officialProject }, agent)
    }
    const run = { agent, adapter: adapters[kind], selection }
    runs.set(kind, run)
    if (!input.defer) await promptFor(kind, agent)
    return { sessionId: agent.id, selection }
  }
  const status = (kind) => {
    const run = runs.get(kind)
    return {
      step: run?.adapter.step ?? 0,
      status: run?.agent.status ?? 'not-started',
      selection: run?.agent ? toolEnvironments()?.selectionOf(run.agent.session) ?? null : null,
      toolsSeen: run?.adapter.toolsSeen ?? [],
      events: run?.agent.session.snapshotEvents() ?? [],
    }
  }
  ctx.webServer.register({ kind: 'exact', path: '/env-e2e/start', handler: async (req, res) => {
    if (!guard(req, res)) return
    try {
      const input = await body(req)
      const kind = String(input.kind || '')
      if (!['plugin', 'official', 'failure', 'mismatch'].includes(kind)) throw Error('unknown fixture kind')
      if (kind !== 'plugin' && !toolEnvironments()) throw Error('official Environment is not mounted')
      json(res, await start(kind, input))
    } catch (error) { json(res, { error: error.message, stack: error.stack }, 500) }
  } })
  ctx.webServer.register({ kind: 'exact', path: '/env-e2e/prompt', handler: async (req, res) => {
    if (!guard(req, res)) return
    try {
      const input = await body(req)
      const run = runs.get(String(input.kind || ''))
      if (!run) throw Error('fixture session has not been created')
      await promptFor(String(input.kind), run.agent)
      json(res, { sessionId: run.agent.id })
    } catch (error) { json(res, { error: error.message, stack: error.stack }, 500) }
  } })
  ctx.webServer.register({ kind: 'exact', path: '/env-e2e/status', handler: (req, res) => {
    if (!guard(req, res)) return
    const kind = new URL(req.url, 'http://localhost').searchParams.get('kind') || ''
    json(res, status(kind))
  } })
  ctx.webServer.register({ kind: 'exact', path: '/env-e2e/hosts', handler: (req, res) => {
    if (!guard(req, res)) return
    try { json(res, { hosts: toolEnvironments()?.hosts() ?? [] }) }
    catch (error) { json(res, { error: error.message, stack: error.stack }, 500) }
  } })
}
