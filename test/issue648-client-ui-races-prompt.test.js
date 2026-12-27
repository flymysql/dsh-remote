// Issue #648: Client UI guards for RemoteExecutionChip.switchBackend,
// RemoteGitTab.loadCheckouts, PromptDialog button Enter, and RemoteFileTab copyNote.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('#648: client.js includes session/abort guards, PromptDialog button check, and flashNote timer', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.ok(src.includes("!e.target?.closest?.('button')"), 'PromptDialog must not hijack Enter when a button has focus')
  const chipStart = src.indexOf('function RemoteExecutionChip(')
  const chipEnd = src.indexOf('function readRemoteFile(', chipStart)
  const chipBody = src.slice(chipStart, chipEnd)
  assert.ok(chipBody.includes('switchAbortRef') && chipBody.includes('sessionRef.current === targetSession'))

  const gitStart = src.indexOf('const loadCheckouts = React.useCallback(')
  const gitEnd = src.indexOf('const loadGraph = React.useCallback(', gitStart)
  const gitBody = src.slice(gitStart, gitEnd)
  assert.ok(gitBody.includes('if (!alive.current || identity.current !== key || signal?.aborted) return'))
  assert.ok(gitBody.includes('checkoutsController?.abort()'))

  assert.ok(src.includes('const flashNote = (text, ms = 2200)'))
  assert.ok(src.includes("setCopyNote(''); setDlLocal('')"))
})
