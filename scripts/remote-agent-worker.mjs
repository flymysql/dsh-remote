#!/usr/bin/env node
// Standalone outbound pull-based worker CLI for dsh-remote (M2.2).
// Pure outbound Git polling — opens zero inbound ports.
//
// Usage:
//   node scripts/remote-agent-worker.mjs --repo /path/to/queue-checkout \
//     [--remote origin] [--branch dsh-agent-queue] [--worker-id host-1] \
//     [--target devbox] [--cwd /srv/app] [--poll-sec 30] [--once]

import { resolvePersistentWorkerId, runWorkerOnce } from '../lib/engine/core/remote-agent-worker.js'
import { DEFAULT_QUEUE_BRANCH, DEFAULT_QUEUE_REMOTE } from '../lib/engine/core/remote-agent-queue.js'

function parseArgs(argv) {
  const out = {
    repo: '',
    remote: DEFAULT_QUEUE_REMOTE,
    branch: DEFAULT_QUEUE_BRANCH,
    workerId: '',
    target: '',
    cwd: '',
    pollSec: 30,
    once: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--once') { out.once = true; continue }
    const next = argv[i + 1]
    if (a === '--repo' && next) { out.repo = next; i++ }
    else if (a === '--remote' && next) { out.remote = next; i++ }
    else if (a === '--branch' && next) { out.branch = next; i++ }
    else if (a === '--worker-id' && next) { out.workerId = next; i++ }
    else if (a === '--target' && next) { out.target = next; i++ }
    else if (a === '--cwd' && next) { out.cwd = next; i++ }
    else if (a === '--poll-sec' && next) { out.pollSec = Math.max(5, Number(next) || 30); i++ }
  }
  return out
}

const opts = parseArgs(process.argv.slice(2))
if (!opts.repo) {
  console.error('Usage: remote-agent-worker.mjs --repo <git-checkout-dir> [--remote origin] [--branch dsh-agent-queue] [--worker-id <id>] [--target <target>] [--cwd <cwd>] [--poll-sec 30] [--once]')
  process.exit(2)
}

const workerId = resolvePersistentWorkerId({ workerId: opts.workerId })
let stopping = false
process.on('SIGINT', () => { stopping = true })
process.on('SIGTERM', () => { stopping = true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  do {
    try {
      const res = await runWorkerOnce({
        repoDir: opts.repo,
        remote: opts.remote,
        branch: opts.branch,
        workerId,
        targetFilter: opts.target,
        allowedCwd: opts.cwd,
      })
      if (res.claimed) {
        console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'claimed-and-published', workerId, planId: res.planId, status: res.receipt?.status }))
      } else if (res.rejected.length) {
        console.warn(JSON.stringify({ ts: new Date().toISOString(), event: 'rejected', workerId, rejected: res.rejected }))
      }
    } catch (err) {
      console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'poll-error', workerId, error: String((err && err.message) || err) }))
    }
    if (opts.once || stopping) break
    await sleep(opts.pollSec * 1000)
  } while (!stopping)
}

main()
