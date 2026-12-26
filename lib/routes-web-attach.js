// Remote-Web-UI attach routes: /web-attach.
//
// Extracted from lib/index.js (issue #82: the god-file split). Handler bodies
// moved VERBATIM; the mechanism lives in ./web-attach.js (WebAttach), this
// file only adapts the HTTP surface to it. The state it drives belongs to the
// plugin entry and arrives as `deps`: the live-attach map, the machine
// registry array, the per-identity pool resolver, and the audit sink.
import { WebAttach, stopRemoteReport } from './web-attach.js'

/**
 * @param {object} deps
 * @param {(res: object, status: number, body: object) => void} deps.sendJson
 * @param {(req: object) => Promise<string>} deps.readBody
 * @param {(raw: string) => object} deps.parseJsonObject - 400-throwing object parser.
 * @param {object} deps.config - validated plugin Config.
 * @param {Map<string, WebAttach>} deps.webAttaches - machineId → live attach session.
 * @param {object} deps.store - machine-registry store (`currentId` default target).
 * @param {Array<object>} deps.machines - the LIVE registry array (shared reference).
 * @param {(target: object) => object} deps.poolForMachine - per-identity pool resolver.
 * @param {(m: object) => {host: string, port: number, username: string}} deps.identityOf
 * @param {(machine: object) => string} deps.webAttachCommandFor - remote launch command.
 * @param {(machine: object) => string} deps.webAttachDiscoverCommandFor - issue #125
 *   per-machine discover command ('' = discovery disabled, spawn as before).
 * @param {(op: string, cmd: string, code: number, target?: object) => void} deps.audit
 * @returns {Array<object>} route descriptors for registerHttpTransports.
 */
export function createWebAttachRoutes({ sendJson, readBody, parseJsonObject, config, webAttaches, store, machines, poolForMachine, identityOf, webAttachCommandFor, webAttachDiscoverCommandFor, audit }) {
  // Concurrent-open gate for the `open` action: machineId → the promise of
  // the open currently holding the slot. The factory is mounted exactly once
  // per boot (main.js route table), so closure scope is all the state this
  // serialization needs. Continues the web-attach lifecycle line — #54
  // (stale client), #125 (discovery), #204 (self-reconnect): those fixes
  // made one SESSION survive its connection; this one makes one MACHINE
  // hold one session even when two opens are fired at it at once. Without
  // the gate, the live-check ran before the multi-second `await
  // attach.open()`, so both requests saw "no live tunnel" and both
  // proceeded; the second `webAttaches.set` overwrote the first session,
  // stranding a local listener that stayed bound but invisible (status
  // lists map values, close touches the map entry, the unload sweeper in
  // main.js iterates map values) — and on the launch path an extra remote
  // `dsh web` kept running that nothing could stop.
  const opening = new Map()
  return [
    {
      kind: 'exact',
      path: '/dsh-remote/web-attach',
      // Issue #46: open/reuse/close a tunnel to a remote machine's DSH Web UI.
      // Actions: status (GET) | open | close. `open` either starts a remote
      // `dsh web` (default) or attaches to one the user already runs by passing
      // its `http://127.0.0.1:<port>/?token=…` URL.
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const q = new URL(req.url, 'http://localhost').searchParams
            const id = q.get('machineId') || ''
            const attach = id ? webAttaches.get(id) : undefined
            return sendJson(res, 200, {
              ok: true,
              attach: attach ? attach.describe() : null,
              attaches: [...webAttaches.values()].map((a) => a.describe()),
            })
          }
          if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
          const body = parseJsonObject(await readBody(req))
          const action = String(body.action || '')
          const machineId = String(body.machineId || store.currentId || '').trim()
          if (!machineId) return sendJson(res, 400, { ok: false, error: '选择一台机器后再操作（missing machineId）' })

          if (action === 'open') {
            // Reuse a live tunnel for this machine: re-opening would start a
            // second remote DSH and leak the first one's process.
            const live = webAttaches.get(machineId)
            if (live && live.active) return sendJson(res, 200, { ok: true, attach: live.describe(), reused: true })
            for (;;) {
              const pending = opening.get(machineId)
              if (!pending) {
                // This request holds the slot: the WHOLE open sequence —
                // stale teardown included — runs as one task, so a concurrent
                // request can neither double-close a stale entry nor land its
                // own `webAttaches.set` between the live-check above and the
                // first one's.
                const task = (async () => {
                  // A tunnel that is no longer listening still owns sockets and
                  // a log path; release it before this machine gets a fresh
                  // session. Its remote process is left alone — stopping it
                  // stays an explicit act. Re-read the registry: this request
                  // may have waited behind an earlier open (or its failure)
                  // that changed it in the meantime.
                  const stale = webAttaches.get(machineId)
                  if (stale) { try { await stale.close() } catch { /* already torn down */ } }
                  const machine = machines.find((m) => m.id === machineId)
                  if (!machine) return sendJson(res, 404, { ok: false, error: `机器不存在：${machineId}` })
                  const attachPool = poolForMachine(identityOf(machine))
                  const attach = new WebAttach({
                    localPortStart: config.webAttachPortStart,
                    // Issue #54: follow the chosen pool's lifecycle so a dropped
                    // SSH connection degrades to "disconnected" and then
                    // self-heals, instead of leaving a dead client that crashes
                    // the host process.
                    trackPool: true,
                  })
                  try {
                    await attach.open({
                      pool: attachPool,
                      machineId,
                      command: webAttachCommandFor(machine),
                      profile: 'web',
                      existingUrl: String(body.existingUrl || ''),
                      discoverCommand: typeof webAttachDiscoverCommandFor === 'function' ? webAttachDiscoverCommandFor(machine) : '',
                      dshHome: config.webAttachDshHome || '',
                      waitSeconds: config.webAttachWaitSeconds,
                    })
                  } catch (err) {
                    try { await attach.close() } catch { /* nothing was listening */ }
                    const msg = String((err && err.message) || err)
                    audit('web-attach', `open ${machine.host} failed: ${msg}`, 1, machine)
                    return sendJson(res, 500, { ok: false, error: msg })
                  }
                  webAttaches.set(machineId, attach)
                  // The audit line records WHICH path opened the tunnel, but
                  // never the discovered URL itself — it carries a live login
                  // token.
                  audit('web-attach', `open ${machine.host} → 127.0.0.1:${attach.localPort}`
                    + (attach.discovery ? ` (discover: ${attach.discovery})` : ''), 0, machine)
                  return sendJson(res, 200, { ok: true, attach: attach.describe() })
                })()
                opening.set(machineId, task)
                try {
                  await task
                } finally {
                  // Hand the slot back only when it still holds THIS task: a
                  // joiner that fell through after a failure installs its own.
                  if (opening.get(machineId) === task) opening.delete(machineId)
                }
                return
              }
              // Another request is already opening this machine. Its own
              // outcome (200 or 500) was answered on ITS response, so only
              // "did it leave a live tunnel" matters here.
              try { await pending } catch { /* already answered as a 500 */ }
              const winner = webAttaches.get(machineId)
              if (winner && winner.active) {
                return sendJson(res, 200, { ok: true, attach: winner.describe(), reused: true })
              }
              // No live tunnel (the in-flight open failed, or its session was
              // closed again): loop — join the next in-flight open if one
              // started, or claim the slot and run it ourselves.
            }
          }

          if (action === 'close') {
            // An open for this machine may still be in flight (the multi-second
            // `attach.open()`); joining it here is what keeps "the user closed
            // it" true. Without this, close found no entry, answered 404-ish,
            // and the open then installed a live tunnel (and possibly a remote
            // `dsh web`) that nothing would ever stop — the exact leak the
            // per-machine open gate above exists to prevent.
            const pendingOpen = opening.get(machineId)
            if (pendingOpen) { try { await pendingOpen } catch { /* its own response reported the failure */ } }
            const attach = webAttaches.get(machineId)
            if (!attach) return sendJson(res, 200, { ok: true, closed: false, error: '该机器没有活动的远程界面' })
            const stopRemote = body.stopRemote === true
            // `close()` refuses to signal anything without a recorded PID, so a
            // tunnel onto the user's own running instance stays hands-off.
            const machineRecord = machines.find((m) => m.id === machineId) || null
            const attachPool = attach.pool || (machineRecord ? poolForMachine(identityOf(machineRecord)) : null)
            const exec = attachPool
              ? (cmd) => attachPool.exec(cmd, { timeoutMs: 10000 })
              : async () => { throw new Error('machine record removed and no live pool available') }
            const auditTarget = machineRecord
              ? identityOf(machineRecord)
              : (attachPool && attachPool.config ? { host: attachPool.config.host, username: attachPool.config.username, port: attachPool.config.port } : undefined)
            const managed = attach.remotePid > 0
            const stop = await attach.close({ stopRemote, exec })
            // Issue #529: a concurrent open() may have already replaced the map
            // entry while close() was awaiting server shutdown or remote stop.
            if (webAttaches.get(machineId) === attach) webAttaches.delete(machineId)
            // Honest reporting, continuing the #271/#272 line (recursive remove
            // reports incompleteness): `stoppedRemote` is what the stop command
            // PROVED, never a restatement of the request. close() classifies the
            // command's markers; the one legacy shape kept on purpose is the
            // /proc-less remote, which cannot be checked either way — there the
            // old `true` survives but is labelled unverified.
            const report = !stopRemote
              ? { stoppedRemote: false, note: '' }
              : managed
                ? stopRemoteReport(stop && stop.stopOutcome)
                : { stoppedRemote: false, note: 'remote stop skipped: no pid of ours' }
            const closeBody = { ok: true, closed: true, stoppedRemote: report.stoppedRemote }
            if (report.note) closeBody.stoppedRemoteNote = report.note
            // An honestly-failed stop is audited as a failure; the audit line
            // used to claim "(remote stopped)" unconditionally.
            const outcome = managed ? (stop && stop.stopOutcome) : null
            const failedStop = outcome === 'failed' || outcome === 'refused' || outcome === 'error'
            audit('web-attach', `close ${attach.cleanUrl}${stopRemote ? (report.note ? ` (${report.note})` : ' (remote stopped)') : ''}`, failedStop ? 1 : 0, auditTarget)
            return sendJson(res, 200, closeBody)
          }

          return sendJson(res, 400, { ok: false, error: 'action must be open | close' })
        } catch (err) {
          return sendJson(res, (err && err.httpStatus) || 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
  ]
}
