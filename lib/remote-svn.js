// Read-only inspection of an existing SSH working copy. Keep the helper isolated
// from workspace imports and the user's Subversion authentication/config cache.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { shq } from './paths.js'

const unavailable = reason => ({ ok: true, available: false, reason })
const reject = (httpStatus, message) => { throw Object.assign(new Error(message), { httpStatus }) }

export async function inspectRemoteSvn(binding, { action = 'status', path, target, signal } = {}) {
  const { pool, ws, host, username, port } = binding
  if (!binding.bound || binding.local || pool.local || !ws?.startsWith('/')) reject(403, 'SVN requires a bound SSH workspace')
  if (!['status', 'info', 'diff'].includes(action)) reject(400, 'Unsupported SVN action')
  if (action === 'diff' && (typeof path !== 'string' || path.length > 4096 || /[\x00-\x1f\x7f\\]/.test(path) ||
    path !== '.' && path.split('/').some(p => ['', '.', '..', '.svn'].includes(p)))) reject(400, 'Invalid SVN path')
  const id = createHash('sha256').update(JSON.stringify([host, username, port, ws])).digest('hex')
  if (action === 'diff' && (!/^[0-9a-f]{128}$/.test(target) || !target.startsWith(id))) return unavailable('changed')
  signal?.throwIfAborted()
  await pool.detect?.()
  signal?.throwIfAborted()
  if (pool.platform === 'windows') return unavailable('unsupported-shell')
  const script = readFileSync(new URL('./remote-svn.py', import.meta.url), 'utf8')
  const args = [script, ws, action, action === 'diff' ? path : '', action === 'diff' ? target.slice(64) : '']
  const cmd = 'command -v svn >/dev/null || exit 126; command -v python3 >/dev/null || exit 127; ' +
    'LC_ALL=C.UTF-8 python3 -I -B -c ' + args.map(shq).join(' ')
  // Read the stream before the pool's presentation limit can clip JSON.
  const chunks = []
  const maxBytes = 1024 * 1024
  let size = 0
  const result = await pool.exec(cmd, { signal, timeoutMs: 15000, onData(channel, chunk) {
    if (channel !== 'stdout') return
    size += Buffer.byteLength(chunk)
    if (size <= maxBytes) chunks.push(Buffer.from(chunk))
  } })
  signal?.throwIfAborted()
  if (result.code === 126) return unavailable('no-svn')
  if (result.code === 127) return unavailable('no-python')
  if (result.code !== 0) return unavailable(result.signal === 'TIMEOUT' ? 'timeout' : 'svn-error')
  if (size > maxBytes) return unavailable('too-large')
  let value
  try { value = JSON.parse(chunks.length ? Buffer.concat(chunks).toString() : result.stdout) }
  catch { return unavailable('svn-error') }
  if (!value?.available) return unavailable(value?.reason || 'svn-error')
  return { ...value, ok: true, workspace: ws, repo: ws, target: id + value.wc }
}
