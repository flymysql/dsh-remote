// HTTP route surface for detached remote headless agents (RFC #737).
//
// Exposes GET/POST `/dsh-remote/remote-agents` so UI panels and external
// clients can list pluggable drivers, probe remote CLIs, launch detached
// headless sub-agents, and recover status/logs after local reboot.

import { listRemoteAgentDrivers } from './engine/core/remote-agent-driver.js'
import {
  remoteAgentProbeScript,
  remoteAgentLaunchScript,
  remoteAgentStatusScript,
  parseRemoteAgentJobResult,
} from './engine/core/remote-agent-job.js'

export function createRemoteAgentRoutes({ sendJson, readBody, parseJsonObject, resolveSessionBinding }) {
  return [
    {
      kind: 'exact',
      path: '/dsh-remote/remote-agents',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const q = new URL(req.url, 'http://localhost').searchParams
            const jobId = String(q.get('jobId') || '').trim()
            if (!jobId) {
              return sendJson(res, 200, { ok: true, drivers: listRemoteAgentDrivers() })
            }
            const sessionId = String(q.get('sessionId') || '').trim()
            const workspace = String(q.get('workspace') || '').trim()
            const driverId = String(q.get('driver') || '').trim()
            const binding = resolveSessionBinding({ sessionId, workspace })
            if (!binding || !binding.pool) {
              return sendJson(res, 400, { ok: false, error: 'no remote workspace bound for this session' })
            }
            const script = remoteAgentStatusScript({ jobId, tail: q.get('tail') !== '0', cancel: false })
            const execRes = await binding.pool.exec(script, { timeoutMs: 15000 })
            if (execRes.code !== 0) {
              return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote status probe failed').trim() })
            }
            const job = parseRemoteAgentJobResult(driverId, execRes.stdout)
            return sendJson(res, 200, { ok: true, job })
          }

          if (req.method === 'POST') {
            const body = parseJsonObject(await readBody(req))
            const action = String(body.action || '').trim().toLowerCase()
            if (action === 'drivers') {
              return sendJson(res, 200, { ok: true, drivers: listRemoteAgentDrivers() })
            }
            const binding = resolveSessionBinding({
              sessionId: String(body.sessionId || '').trim(),
              workspace: String(body.workspace || '').trim(),
            })
            if (!binding || !binding.pool) {
              return sendJson(res, 400, { ok: false, error: 'no remote workspace bound for this session' })
            }
            if (action === 'probe') {
              const driver = String(body.driver || 'dsh-headless').trim()
              const execRes = await binding.pool.exec(remoteAgentProbeScript(driver), { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'probe failed').trim() })
              }
              const lines = String(execRes.stdout || '').trim().split(/\r?\n/).filter(Boolean)
              return sendJson(res, 200, { ok: true, probe: JSON.parse(lines[lines.length - 1]) })
            }
            if (action === 'launch') {
              const driverId = String(body.driver || 'dsh-headless').trim()
              const launch = remoteAgentLaunchScript({
                jobId: body.jobId ? String(body.jobId) : undefined,
                driverId,
                label: body.label ? String(body.label) : '',
                prompt: String(body.prompt || ''),
                cwd: String(body.cwd || binding.ws || ''),
                timeout: body.timeout,
                permissionMode: body.permissionMode ? String(body.permissionMode) : '',
                sessionId: body.agentSessionId ? String(body.agentSessionId) : '',
                providerMode: body.providerMode ? String(body.providerMode) : undefined,
                taskProvider: body.taskProvider || null,
                remoteProfile: body.remoteProfile || null,
                localProvider: body.localProvider || null,
                allowInherit: body.allowInherit === true,
              })
              const execRes = await binding.pool.exec(launch.script, { timeoutMs: 20000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'launch failed').trim() })
              }
              const job = parseRemoteAgentJobResult(driverId, execRes.stdout)
              return sendJson(res, 200, { ok: true, job })
            }
            if (action === 'status' || action === 'cancel') {
              const jobId = String(body.jobId || '').trim()
              if (!jobId) return sendJson(res, 400, { ok: false, error: 'jobId is required' })
              const script = remoteAgentStatusScript({ jobId, tail: body.tail !== false, cancel: action === 'cancel' })
              const execRes = await binding.pool.exec(script, { timeoutMs: 15000 })
              if (execRes.code !== 0) {
                return sendJson(res, 500, { ok: false, error: String(execRes.stderr || execRes.stdout || 'remote job query failed').trim() })
              }
              const job = parseRemoteAgentJobResult(String(body.driver || '').trim(), execRes.stdout)
              return sendJson(res, 200, { ok: true, job })
            }
            return sendJson(res, 400, { ok: false, error: 'action must be drivers, probe, launch, status, or cancel' })
          }

          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        } catch (err) {
          const status = Number(err?.httpStatus) || (err?.code && /^(INVALID_|INHERIT_|PROTOCOL_|PROVIDER_|UNKNOWN_DRIVER|PROMPT_REQUIRED)/.test(String(err.code)) ? 400 : 500)
          return sendJson(res, status, { ok: false, error: String((err && err.message) || err), ...(err?.code ? { code: err.code } : {}) })
        }
      },
    },
  ]
}
