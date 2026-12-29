import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(arr, 0, 0, ms)
}

export function withFileLock(lockPath, fn, timeoutError) {
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + 5000
  let acquired = false
  while (!acquired) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 })
      acquired = true
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      try {
        const st = statSync(lockPath)
        if (Date.now() - st.mtimeMs > 15000) {
          rmSync(lockPath, { force: true })
          continue
        }
      } catch (statError) {
        if (statError.code !== 'ENOENT') throw statError
      }
      if (Date.now() >= deadline) {
        throw timeoutError()
      }
      sleepSync(20)
    }
  }
  try {
    return fn()
  } finally {
    try { rmSync(lockPath, { force: true }) } catch {}
  }
}
