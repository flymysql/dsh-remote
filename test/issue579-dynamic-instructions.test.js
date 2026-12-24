// Issue #579 — dynamic remote instruction injection.
//
// Two defects are pinned here:
//
//   1. `fetchInstruction` turned EVERY stat/readFile failure into `null`
//      (= "the file does not exist"), so a transient timeout or a dropped
//      channel made `refreshTouched` report a live instruction as removed and
//      inject a false `Removed on the remote host` system-reminder — telling
//      the model to ignore rules that are still in effect.
//   2. `refreshTouched` called `markInjected` for EVERY candidate BEFORE
//      `buildInstructionMessage` trimmed the batch to its byte budget, so an
//      instruction that was never delivered (over budget in that one turn) was
//      marked as delivered forever and could never enter the context again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createInjectionTracker, refreshTouched, buildInstructionMessage,
  INSTRUCTION_MESSAGE_MAX_BYTES,
} from '../lib/instructions-dynamic.js'
import { MemFs, makeSftp, seed } from './helpers.js'

const request = (sftp, extra = {}) => ({
  sftp, remoteRoot: '/root', touched: '/root/a/x.ts', mirrorDir: '',
  tracker: createInjectionTracker({ throttleMs: 0 }), sessionId: 's1', ...extra,
})

test('a transient stat failure is not reported as a removed instruction', async () => {
  const fs = new MemFs()
  seed(fs, { 'root/a/AGENTS.md': '# a rules\n', 'root/a/x.ts': 'x\n' })
  const args = request(makeSftp(fs))
  const first = await refreshTouched(args)
  assert.deepEqual(first.items.map(i => i.rel), ['a/AGENTS.md'])
  // The remote did not say "gone"; the request itself failed (timeout).
  const timedOut = {
    stat: async () => { throw Object.assign(new Error('sftp operation timed out'), { code: 'ETIMEDOUT' }) },
    readFile: async () => { throw new Error('unreachable') },
  }
  const during = await refreshTouched({ ...args, sftp: timedOut })
  assert.deepEqual(during, { items: [], removed: [] },
    'a timeout must not claim the rule was removed')
  assert.equal(buildInstructionMessage([], during.removed), null,
    'and therefore no "Removed on the remote host" reminder is rendered')
  assert.deepEqual([...args.tracker.injectedRels('s1')], ['a/AGENTS.md'],
    'the delivered record survives an unexamined sweep')
  const healthy = await refreshTouched({ ...args, sftp: makeSftp(fs) })
  assert.deepEqual(healthy, { items: [], removed: [] },
    'unchanged rules are not re-injected just because one sweep failed')
  // A real deletion — the SFTP server itself answers "no such file" — still
  // produces the notice.
  fs.root.delete('/root/a/AGENTS.md')
  const gone = await refreshTouched({ ...args, sftp: makeSftp(fs) })
  assert.deepEqual(gone.removed, ['a/AGENTS.md'])
})

test('a transient readFile failure is not reported as a removed instruction', async () => {
  const fs = new MemFs()
  seed(fs, { 'root/a/AGENTS.md': '# a rules\n', 'root/a/x.ts': 'x\n' })
  const args = request(makeSftp(fs))
  await refreshTouched(args)
  const broken = makeSftp(fs)
  const channelDied = {
    stat: broken.stat,
    readFile: async () => { throw new Error('sftp channel closed') },
  }
  const during = await refreshTouched({ ...args, sftp: channelDied })
  assert.deepEqual(during, { items: [], removed: [] })
})

test('the ssh2 SFTP "no such file" status code still counts as missing', async () => {
  const fs = new MemFs()
  seed(fs, { 'root/a/AGENTS.md': '# a rules\n', 'root/a/x.ts': 'x\n' })
  const args = request(makeSftp(fs))
  await refreshTouched(args)
  // ssh2 rejects with the numeric SFTP status (2 = SSH_FX_NO_SUCH_FILE), which
  // is what a real server sends for a deleted path.
  const sftp = { stat: async () => { throw Object.assign(new Error('No such file'), { code: 2 }) } }
  const gone = await refreshTouched({ ...args, sftp })
  assert.deepEqual(gone.removed, ['a/AGENTS.md'])
})

test('an instruction dropped by the byte budget is offered again, not marked delivered', async () => {
  const fs = new MemFs()
  // Two 12KB instructions do not fit one 16KB message together: the greedy
  // budget pass sends a/AGENTS.md and drops a/b/AGENTS.md.
  seed(fs, {
    'root/a/AGENTS.md': 'A'.repeat(12 * 1024),
    'root/a/b/AGENTS.md': 'B'.repeat(12 * 1024),
    'root/a/b/x.ts': 'x\n',
  })
  const args = request(makeSftp(fs), { touched: '/root/a/b/x.ts' })
  const first = await refreshTouched(args)
  assert.deepEqual(first.items.map(i => i.rel), ['a/AGENTS.md', 'a/b/AGENTS.md'],
    'both candidates are returned — the renderer reports what it dropped')
  const firstText = buildInstructionMessage(first.items, first.removed).content[0].text
  assert.match(firstText, /### \/root\/a\/AGENTS\.md/)
  assert.doesNotMatch(firstText, /### \/root\/a\/b\/AGENTS\.md/, 'the over-budget sibling is not in the batch')
  assert.match(firstText, new RegExp('Workspace instruction budget ' + INSTRUCTION_MESSAGE_MAX_BYTES + ' bytes: truncated'))
  assert.doesNotMatch(firstText, /B{64}/, 'its content was never delivered')
  // The deferred instruction must come back on the next touch; before the fix
  // both were marked delivered here and a/b/AGENTS.md was lost for good.
  const second = await refreshTouched(args)
  assert.deepEqual(second.items.map(i => i.rel), ['a/b/AGENTS.md'],
    'the over-budget instruction is retried once it fits alone')
  const secondText = buildInstructionMessage(second.items, second.removed).content[0].text
  assert.match(secondText, /### \/root\/a\/b\/AGENTS\.md/)
  const third = await refreshTouched(args)
  assert.deepEqual(third, { items: [], removed: [] }, 'delivered content is not re-sent')
})
