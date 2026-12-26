// Machine-registry routes: /machines (GET|POST) and /ssh-config.
//
// Extracted from lib/index.js (issue #82: the god-file split). Handler bodies
// moved VERBATIM; the record mechanics live in ./registry.js and ./sshconfig.js
// while the ENTRY owns the live store (machines array, current pointer) and the
// upsert/remove/probe orchestration closures — those arrive as `deps` because
// they are shared with the in-process API assembled in the entry.
import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync, rmSync, statSync, chmodSync, realpathSync, lstatSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { identityPath, listAliases, sshConfigPath, readSshConfigText, sshAliasTarget } from './sshconfig.js'

/**
 * @param {object} deps
 * @param {(res: object, status: number, body: object) => void} deps.sendJson
 * @param {(req: object) => Promise<string>} deps.readBody
 * @param {(raw: string) => object} deps.parseJsonObject - 400-throwing object parser.
 * @param {object} deps.store - machine-registry store (`currentId`).
 * @param {Array<object>} deps.machines - the LIVE registry array (shared reference).
 * @param {() => Array<object>} deps.machinesForClient - sanitized list view.
 * @param {(body: object) => Promise<object>} deps.upsertMachineRecord
 * @param {(id: string) => Promise<object>} deps.removeMachineRecord
 * @param {(id: string) => Promise<boolean>} deps.setCurrent
 * @param {(list: Array<object>, currentId: string|null, keepCurrentKey: boolean) => void} deps.saveMachines
 * @param {(m: object) => object} deps.sanitizeMachine
 * @param {() => string} deps.machineId - fresh record id.
 * @param {() => string} deps.sshConfigText - memoised ~/.ssh/config text.
 * @param {string} deps.defaultBackend - configured transport for new machines.
 * @param {() => object} deps.status - the entry's status snapshot.
 * @param {(target: string, action?: 'open'|'reveal') => Promise<object>} deps.openLocalPath
 * @returns {Array<object>} route descriptors for registerHttpTransports.
 */
export function createMachineRoutes({ sendJson, readBody, parseJsonObject, store, machines, machinesForClient, upsertMachineRecord, removeMachineRecord, setCurrent, saveMachines, sanitizeMachine, machineId, sshConfigText, defaultBackend = 'native', status, openLocalPath, onSshConfigWritten = () => {} }) {
  return [
    {
      kind: 'exact',
      path: '/dsh-remote/machines',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          try {
            store.refresh()
            return sendJson(res, 200, {
              machines: machinesForClient(),
              currentId: store.currentId,
              defaultBackend,
              hiddenAliases: Array.isArray(store.hiddenAliases) ? [...store.hiddenAliases] : [],
            })
          } catch (err) {
            return sendJson(res, err.httpStatus || 500, { ok: false, error: err.message })
          }
        }
        if (req.method === 'POST') {
          try {
            const body = JSON.parse((await readBody(req)) || '{}')
            const action = body.action || 'add'
            if (action === 'add' || action === 'update') {
              try {
                return sendJson(res, 200, { ok: true, ...(await upsertMachineRecord(body)) })
              } catch (err) {
                return sendJson(res, (err && err.httpStatus) || 500, { ok: false, error: String((err && err.message) || err) })
              }
            }
            // Issue #73: one click on a host listed from ~/.ssh/config. The settings
            // page no longer asks the user to understand "alias" vs "copy": it lists
            // the file's hosts and this action adopts one — upsert an alias machine
            // (never a duplicate), make it the current machine, and let the caller
            // connect/probe next. Nothing about the user's file is rewritten here:
            // the alias IS the source of truth (issue #50).
            if (action === 'from-ssh-config') {
              store.refresh()
              const alias = String(body.alias || body.host || '').trim()
              if (!alias) return sendJson(res, 400, { ok: false, error: 'alias required' })
              const known = listAliases(sshConfigText()).find((a) => a.alias === alias)
              if (!known) {
                return sendJson(res, 404, {
                  ok: false,
                  error: `~/.ssh/config 里没有 "${alias}"（改完文件后重新打开设置页即可刷新）`,
                })
              }
              const existing = machines.find((m) => m.useSshConfig && String(m.host) === alias)
              // Issue #211: an alias whose Host block carries an IdentityFile
              // (and nothing native cannot honor, like a jump host) can go on
              // the native backend — one persistent connection instead of a
              // `ssh` spawn per command, which costs a full TCP+SSH handshake
              // every time (6x per-command latency on a 72ms link). Only a Host
              // block with no key for ssh2 (agent/keychain/GSSAPI territory)
              // still needs the system `ssh`.
              const aliasTarget = sshAliasTarget(alias, { text: sshConfigText() })
              const aliasKeyPath = (aliasTarget && aliasTarget.privateKeyPath) || ''
              const aliasNeedsSsh = defaultBackend === 'openssh' || !aliasKeyPath || !!(aliasTarget?.proxy || aliasTarget?.requiresSystemSsh)
              let rec = existing
              if (!rec) {
                rec = {
                  id: machineId(),
                  name: alias,
                  host: alias,
                  useSshConfig: true,
                  port: Number(known.port) || 22,
                  username: String(known.user || ''),
                  password: '',
                  // A snapshot of the file's IdentityFile for the backend
                  // decision; the file itself stays the source of truth at dial
                  // time (withSshConfig re-resolves on every connect).
                  privateKeyPath: aliasKeyPath,
                  passphrase: '',
                  workspace: '',
                  hostKeyMode: '',
                  useAgent: false,
                  keyboardInteractive: false,
                  backend: aliasNeedsSsh ? 'openssh' : 'native',
                  sshBinary: '',
                  credentialBackend: 'plain',
                  recentWorkspaces: [],
                  lastConnectedAt: null,
                  latencyMs: null,
                }
                machines.push(rec)
                saveMachines(machines, store.currentId, false)
              } else if (!rec.privateKeyPath && aliasKeyPath) {
                // Older imports lack the key snapshot. Preserve the transport
                // chosen in Settings even if the alias has no usable key yet.
                rec.privateKeyPath = aliasKeyPath
                saveMachines(machines, store.currentId, false)
              }
              // Making it current is the whole point of the click: the picker and
              // every session route then act on this machine.
              const okSet = await setCurrent(rec.id)
              if (!okSet) return sendJson(res, 500, { ok: false, error: 'could not activate the machine' })
              return sendJson(res, 200, {
                ok: true,
                created: !existing,
                machine: sanitizeMachine(machines.find(m => m.id === rec.id)),
                machines: machinesForClient(),
                currentId: store.currentId,
                ...status(),
              })
            }
            if (action === 'delete') {
              try {
                return sendJson(res, 200, { ok: true, ...(await removeMachineRecord(String(body.id || ''))) })
              } catch (err) {
                return sendJson(res, (err && err.httpStatus) || 500, { ok: false, error: String((err && err.message) || err) })
              }
            }
            if (action === 'forget-recent') {
              store.refresh()
              const id = String(body.id || body.machineId || '').trim()
              const targetPath = String(body.path || '').trim()
              if (!id || !targetPath) return sendJson(res, 400, { ok: false, error: 'id and path are required' })
              const rec = machines.find((m) => m.id === id)
              if (!rec) return sendJson(res, 404, { ok: false, error: 'machine not found' })
              const list = Array.isArray(rec.recentWorkspaces) ? rec.recentWorkspaces : []
              const next = list.filter((entry) => String(entry) !== targetPath)
              const removed = list.length - next.length
              if (removed > 0) {
                rec.recentWorkspaces = next
                saveMachines(machines, store.currentId, false)
              }
              return sendJson(res, 200, {
                ok: true,
                removed,
                machine: sanitizeMachine(machines.find((m) => m.id === rec.id) || rec),
                machines: machinesForClient(),
                currentId: store.currentId,
                hiddenAliases: Array.isArray(store.hiddenAliases) ? [...store.hiddenAliases] : [],
              })
            }
            if (action === 'set-hidden') {
              store.refresh()
              if (typeof body.hidden !== 'boolean') return sendJson(res, 400, { ok: false, error: 'hidden must be boolean' })
              const hide = body.hidden
              const id = String(body.id || '').trim()
              const alias = String(body.alias || '').trim()
              if (!id && !alias) return sendJson(res, 400, { ok: false, error: 'id or alias is required' })
              if (id) {
                const rec = machines.find((m) => m.id === id)
                if (!rec) return sendJson(res, 404, { ok: false, error: 'machine not found' })
                if (hide) rec.hidden = true
                else delete rec.hidden
                saveMachines(machines, store.currentId, false)
              } else {
                const existing = machines.find((m) => m.useSshConfig && String(m.host) === alias)
                if (!Array.isArray(store.hiddenAliases)) store.hiddenAliases = []
                if (existing) {
                  if (hide) existing.hidden = true
                  else delete existing.hidden
                  const idx = store.hiddenAliases.indexOf(alias)
                  if (idx >= 0) store.hiddenAliases.splice(idx, 1)
                } else {
                  const idx = store.hiddenAliases.indexOf(alias)
                  if (hide && idx < 0) {
                    store.hiddenAliases.push(alias)
                    store.hiddenAliases.sort((a, b) => a.localeCompare(b))
                  } else if (!hide && idx >= 0) {
                    store.hiddenAliases.splice(idx, 1)
                  }
                }
                saveMachines(machines, store.currentId, false)
              }
              return sendJson(res, 200, {
                ok: true,
                hidden: hide,
                machines: machinesForClient(),
                currentId: store.currentId,
                hiddenAliases: Array.isArray(store.hiddenAliases) ? [...store.hiddenAliases] : [],
              })
            }
            return sendJson(res, 400, { ok: false, error: 'unknown action' })
          } catch (err) {
            return sendJson(res, err.httpStatus || 500, { ok: false, error: String((err && err.message) || err) })
          }
        }
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/ssh-config',
      handler: async (req, res) => {
        // GET lists hosts. POST {action:'open'|'reveal'} opens THAT file on the
        // machine running DSH — the same affordance as the audit log. The path
        // is always sshConfigPath(); a path in the body is ignored, so this is
        // not a general file launcher.
        if (req.method === 'POST') {
          try {
            const body = parseJsonObject(await readBody(req))
            const action = String(body.action || '')
            const file = sshConfigPath()
            const snapshot = () => {
              let text
              try { text = readFileSync(file, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error; text = '' }
              if (Buffer.byteLength(text, 'utf8') > 1024 * 1024) throw new Error('SSH config exceeds the 1 MiB editor limit')
              return { ok: true, file, text, revision: createHash('sha256').update(text).digest('hex') }
            }
            if (action === 'read') return sendJson(res, 200, snapshot())
            if (action === 'save') {
              if (typeof body.text !== 'string' || Buffer.byteLength(body.text, 'utf8') > 1024 * 1024 || !/^[a-f0-9]{64}$/.test(String(body.revision || ''))) {
                return sendJson(res, 400, { ok: false, error: 'SSH config text (up to 1 MiB) and its revision are required' })
              }
              const current = snapshot()
              if (current.revision !== body.revision) return sendJson(res, 409, { ok: false, code: 'SSH_CONFIG_CONFLICT', error: 'SSH config changed outside this editor. Reload before saving.' })
              mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
              const target = existsSync(file) ? realpathSync(file) : file
              if (!existsSync(file)) {
                try { if (lstatSync(file).isSymbolicLink()) throw new Error('SSH config is a dangling symbolic link') } catch (error) { if (error.code !== 'ENOENT') throw error }
              }
              const temporary = target + '.dsh-edit-' + randomUUID()
              try {
                let mode = 0o600
                try { mode = statSync(file).mode & 0o777 } catch (error) { if (error.code !== 'ENOENT') throw error }
                writeFileSync(temporary, body.text, { encoding: 'utf8', mode })
                // No await occurs between the revision check and replacement.
                renameSync(temporary, target)
                if (process.platform !== 'win32') chmodSync(target, mode)
              } finally { rmSync(temporary, { force: true }) }
              onSshConfigWritten()
              return sendJson(res, 200, { ...snapshot(), entries: listAliases(readSshConfigText()) })
            }
            if (action !== 'open' && action !== 'reveal') {
              return sendJson(res, 400, { ok: false, error: 'action must be read | save | open | reveal' })
            }
            mkdirSync(path.dirname(file), { recursive: true })
            // Create an empty config so the editor has a file. Never truncate
            // one the user already wrote.
            if (!existsSync(file)) writeFileSync(file, '', { encoding: 'utf8', mode: 0o600 })
            const r = await openLocalPath(file, action)
            if (!r.ok) return sendJson(res, r.httpStatus || 500, { ok: false, error: r.error, file })
            return sendJson(res, 200, { ok: true, action, file, how: r.how })
          } catch (err) {
            return sendJson(res, (err && err.httpStatus) || 500, { ok: false, error: String((err && err.message) || err) })
          }
        }
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const text = readSshConfigText()
          // Issue #73: the settings page lists the hosts of ~/.ssh/config the way
          // VSCode Remote-SSH does, so this must include EVERY concrete alias —
          // `importableEntries` filtered out a bare `Host mybox` with no options,
          // which is a perfectly normal entry to connect to. `host` is kept as an
          // alias of `alias` so existing callers keep working.
          const mapAlias = (a) => ({
            host: a.alias,
            alias: a.alias,
            hostName: a.hostName || a.alias,
            user: a.user || '',
            port: Number(a.port) || 22,
            identityFile: a.identityFile || '',
            privateKeyPath: identityPath(a.identityFile, { alias: a.alias, host: a.hostName || a.alias, user: a.user, port: Number(a.port) || 22 }),
            proxyJump: a.proxyJump || '',
            proxyCommand: a.proxyCommand || '',
          })
          const allAliases = listAliases(text, { includeIgnored: true })
          const entries = allAliases.filter((a) => !a.ignored).map(mapAlias)
          const ignoredEntries = allAliases.filter((a) => a.ignored).map(mapAlias)
          return sendJson(res, 200, { ok: true, file: sshConfigPath(), present: !!text, entries, ignoredEntries })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
  ]
}
