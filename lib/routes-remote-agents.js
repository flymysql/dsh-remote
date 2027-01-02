// HTTP route surface for detached remote headless agents (RFC #737).
//
// Exposes GET/POST `/dsh-remote/remote-agents` so UI panels and external
// clients can:
//   - list pluggable drivers (`drivers`)
//   - enumerate offline local plan receipts (`plans` / `list_plans`, no SSH needed)
//   - create & atomically execute single-use launch-consent plans (`plan`, `execute_plan`)
//   - probe remote CLI & auth readiness (`probe`)
//   - discover remote jobs under shared workspace scope (`list`)
//   - launch or follow-up (`launch`, `revise`), inspect walkthrough (`status`), cancel (`cancel`)

import { listRemoteAgentDrivers } from './engine/core/remote-agent-driver.js'
import { installRemoteAgents } from './engine/core/remote-agent-install.js'
import { resolveRemoteProvider, sanitizeProviderForReceipt } from './engine/core/remote-agent-provider.js'
import {
  remoteAgentProbeScript,
  remoteAgentLaunchScript,
  remoteAgentListScript,
  remoteAgentStatusScript,
  remoteAgentSteerScript,
  remoteAgentVerifyScript,
  remoteAgentMeasureScript,
  buildHandoffPrompt,
  buildRepairHandoffPrompt,
  parseRemoteAgentListResult,
  parseRemoteAgentJobResult,
  parseRemoteAgentVerifyResult,
  parseRemoteAgentMeasureResult,
} from './engine/core/remote-agent-job.js'
import {
  createRemoteAgentPlan,
  claimRemoteAgentPlan,
  updateRemoteAgentReceipt,
  getRemoteAgentPlanStatus,
  listRemoteAgentPlans,
  listWaitingOnYou,
  buildCompletionNotification,
  evaluateWatchFix,
} from './engine/core/remote-agent-plan.js'
import {
  DEFAULT_QUEUE_BRANCH,
  DEFAULT_QUEUE_REMOTE,
  queueSubmit,
  queueReadStatus,
} from './engine/core/remote-agent-queue.js'

export function createRemoteAgentRoutes({
  sendJson,
  readBody,
  parseJsonObject,
  resolveSessionBinding,
  resolveMachineBinding,
  persistDshPath,
  onCompletionNotification,
  syncBindingToMirror,
  planHome,
  resolveLocalProvider,
  installTimeoutMs = 180000,
}) {
  const homeArg = () => (typeof planHome === 'function' ? planHome() : undefined)
  const syncReceiptAndNotify = (planId, update) => {
    let priorStatus = ''
    try {
      priorStatus = String(getRemoteAgentPlanStatus(planId, { home: homeArg() }).status || '')
    } catch { /* ignore */ }
    const updated = updateRemoteAgentReceipt(planId, update, { home: homeArg() })
    if (typeof onCompletionNotification === 'function' && updated.status !== priorStatus) {
      const note = buildCompletionNotification(updated)
      if (note) {
        try { onCompletionNotification(note) } catch { /* best-effort outbound notify */ }
      }
    }
    return updated
  }
  const localProviderFor = (sessionId, explicit, allowInherit) => {
    if (allowInherit !== true) return null
    if (explicit) return explicit
    return typeof resolveLocalProvider === 'function' ? resolveLocalProvider(sessionId) : null
  }
  return [
    {
      kind: 'exact',
      path: '/dsh-remote/remote-agents',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const q = new URL(req.url, 'http://localhost').searchParams
            const action = String(q.get('action') || '').trim().toLowerCase()
            const jobId = String(q.get('jobId') || '').trim()
            const planId = String(q.get('planId') || '').trim()
            if (action === 'plans') {
              const target = String(q.get('target') || '').trim()
              const cwd = String(q.get('cwd') || '').trim()
              const status = String(q.get('status') || '').trim()
              const since = Number(q.get('since') || 0) || 0
              return sendJson(res, 200, {
                ok: true,
                ...listRemoteAgentPlans({ home: homeArg(), target, cwd, status, since, includeUnclaimed: q.get('includeUnclaimed') === '1' }),
              })
            }
            if (action === 'inbox') {
              const target = String(q.get('target') || '').trim()
              const cwd = String(q.get('cwd') || '').trim()
              const since = Number(q.get('since') || 0) || 0
              return sendJson(res, 200, {
                ok: true,
                ...listWaitingOnYou({ home: homeArg(), target, cwd, since }),
              })
            }
            if (planId && !jobId) {
              const plan = getRemoteAgentPlanStatus(planId, { home: homeArg() })
              return sendJson(res, 200, { ok: true, plan, notification: buildCompletionNotification(plan) })
            }
            if (!jobId && action !== 'list') {
              return sendJson(res, 200, { ok: true, drivers: listRemoteAgentDrivers() })
            }
            const sessionId = String(q.get('sessionId') || '').trim()
            const workspace = String(q.get('workspace') || '').trim()
            const binding = resolveSessionBinding({ sessionId, workspace })
            if (!binding || !binding.pool) {
              return sendJson(res, 400, { ok: false, error: 'no remote workspace bound for this session' })
            }
            if (action === 'list' && !jobId) {
              const execRes = await binding.pool.exec(remoteAgentListScript(), { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote job list failed').trim() })
              }
              return sendJson(res, 200, { ok: true, jobs: parseRemoteAgentListResult(execRes.stdout) })
            }
            const driverId = String(q.get('driver') || '').trim()
            const script = remoteAgentStatusScript({ jobId, tail: q.get('tail') !== '0', cancel: false, cwd: binding.ws || '' })
            const execRes = await binding.pool.exec(script, { timeoutMs: 15000 })
            if (execRes.code !== 0) {
              return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote status probe failed').trim() })
            }
            const job = parseRemoteAgentJobResult(driverId, execRes.stdout)
            if (planId) {
              try {
                syncReceiptAndNotify(planId, {
                  outcome: job.outcome,
                  rawStatus: job.status,
                  exitCode: job.exitCode,
                  timeoutReason: job.timeoutReason,
                  launchFailed: job.launchFailed,
                  sessionDir: job.sessionDir,
                  walkthrough: job.walkthrough,
                  observedTarget: String(binding.machine?.alias || binding.machine?.host || ''),
                  observedCwd: String(binding.ws || ''),
                })
              } catch { /* best-effort receipt sync */ }
            }
            let sync = null
            if (q.get('sync') === '1' || q.get('sync') === 'true') {
              if (typeof syncBindingToMirror === 'function') {
                try {
                  sync = await syncBindingToMirror(binding)
                } catch (err) {
                  sync = { ok: false, error: String((err && err.message) || err) }
                }
              } else {
                sync = { ok: false, error: 'incremental mirror sync is not configured' }
              }
            }
            return sendJson(res, 200, { ok: true, job, ...(sync ? { sync } : {}) })
          }

          if (req.method === 'POST') {
            const body = parseJsonObject(await readBody(req))
            const action = String(body.action || '').trim().toLowerCase()
            if (action === 'drivers') {
              return sendJson(res, 200, { ok: true, drivers: listRemoteAgentDrivers() })
            }
            if (action === 'list_plans') {
              return sendJson(res, 200, {
                ok: true,
                ...listRemoteAgentPlans({
                  home: homeArg(),
                  target: String(body.target || '').trim(),
                  cwd: String(body.cwd || '').trim(),
                  status: String(body.status || '').trim(),
                  since: Number(body.since || 0) || 0,
                  includeUnclaimed: body.includeUnclaimed === true,
                }),
              })
            }
            if (action === 'inbox') {
              return sendJson(res, 200, {
                ok: true,
                ...listWaitingOnYou({
                  home: homeArg(),
                  target: String(body.target || '').trim(),
                  cwd: String(body.cwd || '').trim(),
                  since: Number(body.since || 0) || 0,
                }),
              })
            }
            if (action === 'queue_submit') {
              const planId = String(body.planId || '').trim()
              const digest = String(body.digest || '').trim()
              const prompt = String(body.prompt || '')
              const repoDir = String(body.queueRepo || body.repoDir || '').trim()
              if (!repoDir) return sendJson(res, 400, { ok: false, error: 'queueRepo is required for action="queue_submit"' })
              // Check Phase 1 no-inherit red line BEFORE claiming the single-use plan
              const previewPlan = getRemoteAgentPlanStatus(planId, { home: homeArg() })
              if (String(previewPlan.provider?.source || 'remote-own').toLowerCase() === 'inherit') {
                return sendJson(res, 400, {
                  ok: false,
                  code: 'QUEUE_INHERIT_FORBIDDEN',
                  error: 'Phase 1 forbids provider.source="inherit" on the Git queue; use remote-own or pre-configured remote credentials',
                })
              }
              const { plan } = claimRemoteAgentPlan(planId, digest, { prompt, home: homeArg() })
              try {
                const queued = queueSubmit({
                  repoDir,
                  remote: body.queueRemote ? String(body.queueRemote) : DEFAULT_QUEUE_REMOTE,
                  branch: body.queueBranch ? String(body.queueBranch) : DEFAULT_QUEUE_BRANCH,
                  plan,
                  prompt,
                  push: body.push !== false,
                })
                return sendJson(res, 200, { ok: true, planId, queue: queued })
              } catch (err) {
                try { updateRemoteAgentReceipt(planId, { status: 'FAILED', launchFailed: true }, { home: homeArg() }) } catch { /* ignore */ }
                throw err
              }
            }
            if (action === 'queue_status') {
              const planId = String(body.planId || '').trim()
              const repoDir = String(body.queueRepo || body.repoDir || '').trim()
              if (!planId || !repoDir) {
                return sendJson(res, 400, { ok: false, error: 'planId and queueRepo are required for action="queue_status"' })
              }
              const qs = queueReadStatus({
                repoDir,
                remote: body.queueRemote ? String(body.queueRemote) : DEFAULT_QUEUE_REMOTE,
                branch: body.queueBranch ? String(body.queueBranch) : DEFAULT_QUEUE_BRANCH,
                planId,
                fetch: body.fetch !== false,
              })
              if (qs.receipt) {
                try {
                  syncReceiptAndNotify(planId, {
                    status: qs.receipt.status,
                    outcome: qs.receipt.outcome,
                    exitCode: qs.receipt.exitCode,
                    sessionDir: qs.receipt.sessionDir,
                    walkthrough: qs.receipt.walkthrough,
                  })
                } catch { /* best-effort receipt sync */ }
              }
              return sendJson(res, 200, { ok: true, ...qs })
            }
            const binding = resolveSessionBinding({
              sessionId: String(body.sessionId || '').trim(),
              workspace: String(body.workspace || '').trim(),
            }) || (body.machineId && typeof resolveMachineBinding === 'function'
              ? resolveMachineBinding(String(body.machineId).trim())
              : null)
            if (!binding || !binding.pool) {
              return sendJson(res, 400, { ok: false, error: 'no remote workspace bound for this session' })
            }
            if (action === 'install') {
              const probeOnly = body.probeOnly === true
              const recordPath = body.recordPath !== false
              const requested = body.drivers ?? body.driver ?? undefined
              const timeoutBudget = Number(body.timeoutMs) > 0 ? Number(body.timeoutMs) : installTimeoutMs
              const out = await installRemoteAgents({
                drivers: requested,
                versions: body.versions && typeof body.versions === 'object' ? body.versions : null,
                probeOnly,
                installTimeoutMs: timeoutBudget,
                runRemote: (script, opts) => binding.pool.exec(script, { timeoutMs: opts?.timeoutMs || 15000 }),
                onInstalled: recordPath && binding.machine && typeof persistDshPath === 'function'
                  ? (driverId, info) => (driverId === 'dsh-headless' ? persistDshPath(binding.machine, info.path) : false)
                  : null,
              })
              return sendJson(res, 200, out)
            }
            if (action === 'plan') {
              const driverId = String(body.driver || 'dsh-headless').trim()
              const sessionId = String(body.sessionId || '').trim()
              const resolved = resolveRemoteProvider({
                mode: body.providerMode ? String(body.providerMode) : (body.taskProvider ? 'task' : 'remote-own'),
                taskProvider: body.taskProvider || null,
                remoteProfile: body.remoteProfile || null,
                localProvider: localProviderFor(sessionId, body.localProvider || null, body.allowInherit === true),
                tierPolicy: body.tierPolicy || null,
                allowInherit: body.allowInherit === true,
              })
              const plan = createRemoteAgentPlan({
                home: homeArg(),
                target: String(binding.machine?.alias || binding.machine?.host || 'remote'),
                cwd: String(body.cwd || binding.ws || ''),
                driverId,
                label: body.label ? String(body.label) : '',
                prompt: String(body.prompt || ''),
                timeout: body.timeout,
                idleTimeout: body.idleTimeout,
                permissionMode: body.permissionMode ? String(body.permissionMode) : '',
                addDirs: Array.isArray(body.addDirs) ? body.addDirs : [],
                sessionId: body.agentSessionId ? String(body.agentSessionId) : '',
                acceptance: Array.isArray(body.acceptance) ? body.acceptance : [],
                verify: body.verify ? String(body.verify) : '',
                measurements: Array.isArray(body.measurements) ? body.measurements : [],
                repairLimit: body.repairLimit,
                providerSummary: sanitizeProviderForReceipt(resolved),
              })
              return sendJson(res, 200, { ok: true, plan })
            }
            if (action === 'execute_plan') {
              const planId = String(body.planId || '').trim()
              const digest = String(body.digest || '').trim()
              const sessionId = String(body.sessionId || '').trim()
              const prompt = String(body.prompt || '')
              const { plan } = claimRemoteAgentPlan(planId, digest, {
                prompt,
                target: String(binding.machine?.alias || binding.machine?.host || ''),
                cwd: String(body.cwd || binding.ws || ''),
                home: homeArg(),
              })
              const launch = remoteAgentLaunchScript({
                jobId: plan.jobId,
                driverId: plan.driver,
                label: plan.label,
                prompt,
                cwd: plan.cwd,
                timeout: plan.timeout,
                idleTimeout: plan.idleTimeout,
                permissionMode: plan.permissionMode,
                addDirs: plan.addDirs,
                acceptance: plan.acceptance,
                sessionId: plan.sessionId,
                sessionDir: body.sessionDir ? String(body.sessionDir) : '',
                providerMode: plan.provider?.source || 'remote-own',
                taskProvider: body.taskProvider || null,
                remoteProfile: plan.provider?.source === 'remote-own' ? plan.provider : null,
                localProvider: localProviderFor(sessionId, body.localProvider || null, body.allowInherit === true),
                tierPolicy: body.tierPolicy || plan.provider?.tierPolicy || null,
                allowInherit: body.allowInherit === true,
              })
              const execRes = await binding.pool.exec(launch.script, { timeoutMs: 20000 })
              if (execRes.code !== 0) {
                updateRemoteAgentReceipt(planId, { status: 'FAILED', exitCode: execRes.code, launchFailed: true }, { home: homeArg() })
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'launch failed').trim() })
              }
              const job = parseRemoteAgentJobResult(plan.driver, execRes.stdout)
              syncReceiptAndNotify(planId, {
                outcome: job.outcome,
                rawStatus: job.status,
                exitCode: job.exitCode,
                timeoutReason: job.timeoutReason,
                launchFailed: job.launchFailed,
                sessionDir: job.sessionDir,
                walkthrough: job.walkthrough,
              })
              return sendJson(res, 200, { ok: true, planId, job })
            }
            if (action === 'list') {
              const execRes = await binding.pool.exec(remoteAgentListScript(), { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote job list failed').trim() })
              }
              return sendJson(res, 200, { ok: true, jobs: parseRemoteAgentListResult(execRes.stdout) })
            }
            if (action === 'probe') {
              const driver = String(body.driver || 'dsh-headless').trim()
              const execRes = await binding.pool.exec(remoteAgentProbeScript(driver, { cwd: binding.ws || '' }), { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'probe failed').trim() })
              }
              const lines = String(execRes.stdout || '').trim().split(/\r?\n/).filter(Boolean)
              return sendJson(res, 200, { ok: true, probe: JSON.parse(lines[lines.length - 1]) })
            }
            if (action === 'verify') {
              const planId = String(body.planId || '').trim()
              if (!planId) return sendJson(res, 400, { ok: false, error: 'planId is required for action="verify"' })
              const plan = getRemoteAgentPlanStatus(planId, { home: homeArg() })
              const verifyCmd = String(plan.verify || body.verify || '').trim()
              if (!verifyCmd) return sendJson(res, 400, { ok: false, error: 'plan has no verify recipe' })
              const script = remoteAgentVerifyScript({ cwd: plan.cwd || binding.ws || '', command: verifyCmd, timeout: body.timeout || 300 })
              const execRes = await binding.pool.exec(script, { timeoutMs: Math.min((Number(body.timeout) || 300) * 1000 + 5000, 305000) })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'verify execution failed').trim() })
              }
              const artifact = parseRemoteAgentVerifyResult(verifyCmd, execRes.stdout)
              try {
                updateRemoteAgentReceipt(planId, {
                  appendArtifact: artifact,
                  observedTarget: String(binding.machine?.alias || binding.machine?.host || ''),
                  observedCwd: String(binding.ws || ''),
                }, { home: homeArg() })
              } catch { /* unclaimed plan: return artifact without receipt update */ }
              return sendJson(res, 200, { ok: true, planId, verify: artifact })
            }
            if (action === 'measure') {
              const planId = String(body.planId || '').trim()
              if (!planId) return sendJson(res, 400, { ok: false, error: 'planId is required for action="measure"' })
              const plan = getRemoteAgentPlanStatus(planId, { home: homeArg() })
              const list = Array.isArray(body.measurements) && body.measurements.length > 0
                ? body.measurements
                : (Array.isArray(plan.measurements) ? plan.measurements : [])
              if (list.length === 0) return sendJson(res, 400, { ok: false, error: 'plan has no measurements to execute' })
              const script = remoteAgentMeasureScript({ cwd: plan.cwd || binding.ws || '', measurements: list, timeout: body.timeout || 300 })
              const execRes = await binding.pool.exec(script, { timeoutMs: Math.min((Number(body.timeout) || 300) * 1000 + 5000, 305000) })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'measure execution failed').trim() })
              }
              const artifact = parseRemoteAgentMeasureResult(list, execRes.stdout)
              try {
                updateRemoteAgentReceipt(planId, {
                  appendArtifact: artifact,
                  observedTarget: String(binding.machine?.alias || binding.machine?.host || ''),
                  observedCwd: String(binding.ws || ''),
                }, { home: homeArg() })
              } catch { /* unclaimed plan: return artifact without receipt update */ }
              return sendJson(res, 200, { ok: true, planId, measurements: artifact })
            }
            if (action === 'watch_fix') {
              const planId = String(body.planId || '').trim()
              if (!planId) return sendJson(res, 400, { ok: false, error: 'planId is required for action="watch_fix"' })
              let receipt = getRemoteAgentPlanStatus(planId, { home: homeArg() })
              const runChecks = body.runChecks !== false
              const checkTimeout = Number(body.timeout) || 300
              if (runChecks && receipt.verify) {
                const vScript = remoteAgentVerifyScript({ cwd: receipt.cwd || binding.ws || '', command: receipt.verify, timeout: checkTimeout })
                const vRes = await binding.pool.exec(vScript, { timeoutMs: Math.min(checkTimeout * 1000 + 5000, 305000) })
                if (vRes.code !== 0) return sendJson(res, 500, { ok: false, error: String(vRes.stderr || vRes.stdout || 'watch_fix verify failed').trim() })
                const vArt = parseRemoteAgentVerifyResult(receipt.verify, vRes.stdout)
                receipt = updateRemoteAgentReceipt(planId, { appendArtifact: vArt }, { home: homeArg() })
              }
              if (runChecks && Array.isArray(receipt.measurements) && receipt.measurements.length > 0) {
                const mScript = remoteAgentMeasureScript({ cwd: receipt.cwd || binding.ws || '', measurements: receipt.measurements, timeout: checkTimeout })
                const mRes = await binding.pool.exec(mScript, { timeoutMs: Math.min(checkTimeout * 1000 + 5000, 305000) })
                if (mRes.code !== 0) return sendJson(res, 500, { ok: false, error: String(mRes.stderr || mRes.stdout || 'watch_fix measure failed').trim() })
                const mArt = parseRemoteAgentMeasureResult(receipt.measurements, mRes.stdout)
                receipt = updateRemoteAgentReceipt(planId, { appendArtifact: mArt }, { home: homeArg() })
              }
              const decision = evaluateWatchFix(receipt)
              if (!decision.shouldRepair) {
                if (typeof onCompletionNotification === 'function') {
                  const baseNote = buildCompletionNotification(receipt) || {
                    event: decision.stopReason === 'passed' ? 'completed' : 'watch_fix_stopped',
                    planId: String(receipt.planId || planId),
                    jobId: String(receipt.jobId || ''),
                    driver: String(receipt.driver || ''),
                    target: String(receipt.target || ''),
                    cwd: String(receipt.cwd || ''),
                    status: String(receipt.status || ''),
                    repairRounds: decision.repairRounds,
                    repairLimit: decision.repairLimit,
                    verifyOk: decision.verifyOk,
                    measurementsOk: decision.measurementsOk,
                    observedAt: Date.now(),
                  }
                  try { onCompletionNotification({ ...baseNote, watchFixStopReason: decision.stopReason }) } catch { /* best-effort */ }
                }
                return sendJson(res, 200, { ok: true, planId, action: 'stopped', ...decision })
              }
              const repairPrompt = buildRepairHandoffPrompt({
                plan: receipt,
                receipt,
                verifyArtifact: decision.lastVerify,
                measureArtifact: decision.lastMeasure,
                round: decision.nextRound,
                repairLimit: decision.repairLimit,
              })
              const launch = remoteAgentLaunchScript({
                driverId: receipt.driver,
                label: `${receipt.driver} repair ${decision.nextRound}/${decision.repairLimit}`,
                prompt: repairPrompt,
                cwd: receipt.cwd || binding.ws || '',
                timeout: receipt.timeout,
                idleTimeout: receipt.idleTimeout,
                permissionMode: receipt.permissionMode,
                addDirs: receipt.addDirs,
                acceptance: receipt.acceptance,
                providerMode: receipt.provider?.source || 'remote-own',
                taskProvider: body.taskProvider || null,
                remoteProfile: receipt.provider?.source === 'remote-own' ? receipt.provider : null,
                localProvider: localProviderFor(String(body.sessionId || '').trim(), body.localProvider || null, body.allowInherit === true),
                tierPolicy: body.tierPolicy || receipt.provider?.tierPolicy || null,
                allowInherit: body.allowInherit === true,
              })
              const execRes = await binding.pool.exec(launch.script, { timeoutMs: 20000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'watch_fix launch failed').trim() })
              }
              const job = parseRemoteAgentJobResult(receipt.driver, execRes.stdout)
              const updated = updateRemoteAgentReceipt(planId, {
                outcome: job.outcome,
                rawStatus: job.status,
                exitCode: job.exitCode,
                sessionDir: job.sessionDir,
                newSession: true,
                incrementRepairRound: true,
                appendArtifact: {
                  type: 'repair-round',
                  round: decision.nextRound,
                  maxRounds: decision.repairLimit,
                  reasons: decision.failureReasons,
                  jobId: job.id,
                  observedAt: Date.now(),
                },
              }, { home: homeArg() })
              const note = buildCompletionNotification(updated)
              if (note && typeof onCompletionNotification === 'function') {
                try { onCompletionNotification({ ...note, repairRoundDispatched: decision.nextRound }) } catch { /* best-effort */ }
              }
              return sendJson(res, 200, {
                ok: true,
                planId,
                action: 'dispatched',
                round: decision.nextRound,
                repairLimit: decision.repairLimit,
                reasons: decision.failureReasons,
                job,
              })
            }
            if (action === 'steer') {
              const jobId = String(body.jobId || '').trim()
              if (!jobId) return sendJson(res, 400, { ok: false, error: 'jobId is required' })
              const script = remoteAgentSteerScript({
                jobId,
                message: String(body.message || body.prompt || ''),
                kind: body.kind === 'queue' ? 'queue' : 'steer',
              })
              const execRes = await binding.pool.exec(script, { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'steer failed').trim() })
              }
              const lines = String(execRes.stdout || '').trim().split(/\r?\n/).filter(Boolean)
              return sendJson(res, 200, JSON.parse(lines[lines.length - 1]))
            }
            if (action === 'launch' || action === 'revise') {
              const driverId = String(body.driver || 'dsh-headless').trim()
              const reviseMode = action === 'revise' ? String(body.reviseMode || 'resume').trim().toLowerCase() : ''
              let agentSessionId = String(body.agentSessionId || '').trim()
              let sessionDir = String(body.sessionDir || '').trim()
              let resumeFromJobId = ''
              let promptText = String(body.prompt || '')
              const prevPlan = action === 'revise' && body.planId
                ? getRemoteAgentPlanStatus(String(body.planId), { home: homeArg() })
                : null
              if (action === 'revise' && reviseMode === 'handoff') {
                promptText = buildHandoffPrompt({ previousJob: prevPlan?.walkthrough || null, previousPlan: prevPlan, instruction: promptText })
                agentSessionId = ''
                sessionDir = ''
              } else if (action === 'revise') {
                if (driverId === 'pi' && !sessionDir) {
                  sessionDir = String(prevPlan?.sessionDir || '').trim()
                  if (!sessionDir) {
                    resumeFromJobId = String(body.resumeFromJobId || body.jobId || prevPlan?.jobId || '').trim()
                  }
                }
                if (!agentSessionId && !sessionDir && !resumeFromJobId) {
                  return sendJson(res, 400, { ok: false, error: 'agentSessionId (dsh-headless) or sessionDir / jobId / planId (pi) is required for action="revise" with reviseMode="resume"' })
                }
              }
              const addDirs = Array.isArray(body.addDirs) ? body.addDirs : []
              const launch = remoteAgentLaunchScript({
                jobId: action === 'launch' && body.jobId ? String(body.jobId) : undefined,
                driverId,
                label: body.label ? String(body.label) : (action === 'revise' ? `${driverId} ${reviseMode}` : ''),
                prompt: promptText,
                cwd: String(body.cwd || binding.ws || ''),
                timeout: body.timeout,
                idleTimeout: body.idleTimeout,
                permissionMode: body.permissionMode ? String(body.permissionMode) : '',
                addDirs,
                sessionId: agentSessionId,
                sessionDir,
                resumeFromJobId,
                providerMode: body.providerMode ? String(body.providerMode) : (body.taskProvider ? 'task' : 'remote-own'),
                taskProvider: body.taskProvider || null,
                remoteProfile: body.remoteProfile || null,
                localProvider: localProviderFor(String(body.sessionId || '').trim(), body.localProvider || null, body.allowInherit === true),
                tierPolicy: body.tierPolicy || null,
                allowInherit: body.allowInherit === true,
              })
              const execRes = await binding.pool.exec(launch.script, { timeoutMs: 20000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'launch failed').trim() })
              }
              const job = parseRemoteAgentJobResult(driverId, execRes.stdout)
              if (action === 'revise' && body.planId) {
                try {
                  updateRemoteAgentReceipt(String(body.planId), {
                    outcome: job.outcome,
                    rawStatus: job.status,
                    exitCode: job.exitCode,
                    sessionDir: job.sessionDir,
                    newSession: true,
                  }, { home: homeArg() })
                } catch { /* best-effort sessionCount increment */ }
              }
              return sendJson(res, 200, { ok: true, job })
            }
            if (action === 'status' || action === 'cancel') {
              const jobId = String(body.jobId || '').trim()
              if (!jobId) return sendJson(res, 400, { ok: false, error: 'jobId is required' })
              const script = remoteAgentStatusScript({ jobId, tail: body.tail !== false, cancel: action === 'cancel', cwd: binding.ws || '' })
              const execRes = await binding.pool.exec(script, { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote job query failed').trim() })
              }
              const job = parseRemoteAgentJobResult(String(body.driver || '').trim(), execRes.stdout)
              if (body.planId) {
                try {
                  syncReceiptAndNotify(String(body.planId), {
                    outcome: job.outcome,
                    rawStatus: job.status,
                    exitCode: job.exitCode,
                    timeoutReason: job.timeoutReason,
                    launchFailed: job.launchFailed,
                    sessionDir: job.sessionDir,
                    walkthrough: job.walkthrough,
                    observedTarget: String(binding.machine?.alias || binding.machine?.host || ''),
                    observedCwd: String(binding.ws || ''),
                  })
                } catch { /* best-effort receipt sync */ }
              }
              let sync = null
              if (action === 'status' && body.sync === true) {
                if (typeof syncBindingToMirror === 'function') {
                  try {
                    sync = await syncBindingToMirror(binding)
                  } catch (err) {
                    sync = { ok: false, error: String((err && err.message) || err) }
                  }
                } else {
                  sync = { ok: false, error: 'incremental mirror sync is not configured' }
                }
              }
              return sendJson(res, 200, { ok: true, job, ...(sync ? { sync } : {}) })
            }
            return sendJson(res, 400, { ok: false, error: 'action must be drivers, install, probe, plan, execute_plan, queue_submit, queue_status, list_plans, inbox, list, steer, verify, measure, watch_fix, launch, revise, status, or cancel' })
          }

          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        } catch (err) {
          const status = Number(err?.httpStatus) || (err?.code && /^(INVALID_|INHERIT_|PROTOCOL_|PROVIDER_|UNKNOWN_DRIVER|PROMPT_REQUIRED|AGENT_PLAN_|QUEUE_)/.test(String(err.code)) ? 400 : 500)
          return sendJson(res, status, { ok: false, error: String((err && err.message) || err), ...(err?.code ? { code: err.code } : {}) })
        }
      },
    },
  ]
}
