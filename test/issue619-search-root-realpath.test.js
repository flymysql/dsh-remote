// Issue #619: POST /dsh-remote/search must verify physical containment via
// sftp.realpath() for body.root on remote workspaces.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSearchRoutes, WorkspaceSearches } from '../lib/workspace-search.js'

test('#619: POST /dsh-remote/search rejects symlinked body.root escaping workspace', async () => {
  const searches = new WorkspaceSearches({ maxConcurrent: 2 })
  let status = 0
  let payload = null
  const routes = createSearchRoutes({
    searches,
    sendJson: (_res, code, data) => { status = code; payload = data },
    readBody: async () => JSON.stringify({ sessionId: 's1', root: '/ws/escape', query: 'root', mode: 'content' }),
    requestSessionHint: () => ({ sessionId: 's1', local: false }),
    resolveRequestBinding: async () => ({
      bound: true,
      ws: '/ws',
      host: 'h',
      username: 'u',
      port: 22,
      pool: {
        local: false,
        platform: 'posix',
        async detect() {},
        async sftp() {
          return {
            async realpath(p) {
              if (p === '/ws') return '/ws'
              if (p === '/ws/escape') return '/etc'
              return p
            },
          }
        },
        async exec() { return { code: 1, stdout: '', stderr: '' } },
      },
    }),
    isIgnoredFor: () => () => false,
  })
  await routes[0].handler({ method: 'POST', url: '/dsh-remote/search' }, {})
  assert.equal(status, 403)
  assert.equal(payload.ok, false)
})
