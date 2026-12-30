import { readFileSync } from 'node:fs'
import { shq } from './paths.js'
import { legacyStudioScope } from './engine/core/identity.js'

const read = name => readFileSync(new URL('./studio/' + name + '.py', import.meta.url), 'utf8')
let worker
export function workerSource(request) {
  worker ??= ['core', 'history', 'repository', 'runtime', 'jobs', 'services', 'language', 'resources', 'dispatch'].map(read).join('\n')
  const needsMonitor = request.op === 'launch' || request.op === 'serviceStart' || request.op === 'serviceRestart'
  const check = ['ctestPlan', 'ctestStart', 'ctestReview'].includes(request.op) ? read('ctest') + '\n' : ''
  const monitor = request.op === 'ctestStart' ? [read('core'), check, read('monitor')].join('\n')
    : needsMonitor ? read('monitor') : ''
  return 'import json\nREQUEST = json.loads(' + JSON.stringify(JSON.stringify(request)) + ')\n'
    + 'MONITOR = ' + JSON.stringify(monitor) + '\n' + check + worker + '\n'
}

export const fingerprint = (binding, id) => legacyStudioScope(binding, id)

export async function runWorker(binding, scope, request, signal) {
  if (!binding.bound || binding.local || !binding.ws?.startsWith('/') || binding.ws === '/') {
    throw new Error('Open a remote POSIX project first')
  }
  const { pool, ws } = binding
  await pool.detect?.()
  if (pool.platform === 'windows') throw new Error('Workspace tools require a POSIX host and Python 3.9+')
  const chunks = []
  let size = 0
  const result = await pool.exec('cd ' + shq(ws) + ' && python3 -I -', {
    timeoutMs: 35000, signal, stdin: workerSource({ ...request, scope }),
    onData(channel, bytes) {
      if (channel !== 'stdout') return
      size += bytes.length
      if (size <= 2 * 1024 * 1024) chunks.push(Buffer.from(bytes))
    },
  })
  if (result.code !== 0 || result.signal) throw new Error(result.stderr?.slice(-400) || result.signal || 'Remote worker failed')
  if (size > 2 * 1024 * 1024) throw new Error('Result exceeds 2 MiB')
  let value
  try { value = JSON.parse(size ? Buffer.concat(chunks).toString() : result.stdout) }
  catch { throw new Error('No valid worker response. Verify Python 3.9+ and SSH shell startup output.') }
  if (!value.ok) {
    const error = new Error(value.error || 'Remote operation failed')
    if (request.op === 'ctestStart' && value.replan === true) Object.assign(error, { httpStatus: 409, replan: true })
    throw error
  }
  return value
}
