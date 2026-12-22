// Issue #473: a machine whose password lives in the OS keychain stores an empty
// password field by design (lib/registry.js). The resolved password only ever
// reached opts.password, so the keyboard-interactive handler answered with an
// empty string — and ssh2 has no built-in answer, so a host that offers ONLY
// keyboard-interactive could never authenticate.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { keyboardInteractiveAnswers } from '../lib/pool.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('every keyboard-interactive prompt is answered with the RESOLVED password', () => {
  const prompts = [{ prompt: 'Password: ', echo: false }]
  assert.deepEqual(keyboardInteractiveAnswers(prompts, 'from-keychain'), ['from-keychain'])
  // A multi-prompt challenge gets the same secret for each prompt.
  assert.deepEqual(keyboardInteractiveAnswers([{ prompt: 'a' }, { prompt: 'b' }], 'x'), ['x', 'x'])
  // Nothing resolved → still answer (ssh2 requires a reply), just with an empty string.
  assert.deepEqual(keyboardInteractiveAnswers(prompts, ''), [''])
  assert.deepEqual(keyboardInteractiveAnswers(prompts, null), [''])
  // No prompts → no answers (ssh2 handles that case itself).
  assert.deepEqual(keyboardInteractiveAnswers(null, 'x'), [])
})

test('the pool answers from the resolved password, never from config.password', () => {
  const source = readFileSync(path.join(root, 'lib', 'pool.js'), 'utf8')
  assert.match(source, /finish\(keyboardInteractiveAnswers\(prompts, keyboardPassword\)\)/)
  assert.match(source, /return \{ opts, keyboardPassword: password \}/)
  assert.equal(
    /opts\.keyboardPassword/.test(source),
    false,
    'do not attach a custom secret field onto ssh2 ConnectConfig',
  )
  assert.equal(
    /finish\(prompts\.map\(\(\) => this\.config\.password/.test(source),
    false,
    'the handler must not read config.password again (empty for keychain machines)',
  )
})
