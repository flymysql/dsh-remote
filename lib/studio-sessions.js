import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

// Index existing host sessions, never replay prompts or create agents on load.
// Both the file name and the stored child scope include the SSH identity,
// workspace path and session id. Keep prompts and job data in their owners.
export function worktreeSessions(home) {
  const dir = join(home, 'studio-worktrees')
  const cache = new Map()
  function entries(scope) {
    if (!cache.has(scope)) {
      const rows = new Map()
      try {
        const saved = JSON.parse(readFileSync(join(dir, scope + '.json'), 'utf8'))
        if (saved?.scope === scope && Array.isArray(saved.children)) {
          for (const row of saved.children) {
            if (typeof row?.name === 'string' && /^[a-zA-Z0-9][\w.-]{0,94}$/.test(row.name) &&
                typeof row.sessionId === 'string' && row.sessionId && typeof row.childScope === 'string' && /^[a-f0-9]{64}$/.test(row.childScope)) {
              rows.set(row.name, { sessionId: row.sessionId, childScope: row.childScope })
            }
          }
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      }
      cache.set(scope, rows)
    }
    return cache.get(scope)
  }
  function update(scope, name, record) {
    const rows = new Map(entries(scope))
    if (record) rows.set(name, record)
    else if (!rows.delete(name)) return
    const children = Array.from(rows, ([name, { sessionId, childScope }]) => ({ name, sessionId, childScope }))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = join(dir, randomUUID() + '.tmp')
    writeFileSync(tmp, JSON.stringify({ scope, children }), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, join(dir, scope + '.json'))
    cache.set(scope, rows)
  }
  return { entries, update }
}
