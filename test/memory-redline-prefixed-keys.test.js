// The memory write gate must recognise the spellings real projects use.
//
// Every sample below is a credential the red line advertises itself as
// refusing ("密钥/token/密码赋值一律拒写"): prefixed environment-variable names,
// credentials embedded in a URI, and session headers. The gate is the LAST
// chance to stop a memory entry — entries are immutable and get synced, and
// autoRecall feeds them to the model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanSecrets } from '../lib/memory-store.js'

const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'

const mustRefuse = [
  ['prefixed env: AWS secret', 'AWS_SECRET_ACCESS_KEY=' + SECRET],
  ['prefixed env: lowercase + spaces', 'aws_secret_access_key = "' + SECRET + '"'],
  ['prefixed env: db password', 'DB_PASSWORD=p9Xq2Lm7Tz'],
  ['prefixed env: mysql pwd', 'MYSQL_PWD=p9Xq2Lm7Tz'],
  ['prefixed env: export github token', 'export GITHUB_TOKEN=abc123def456ghi789'],
  ['uri userinfo', 'postgres://app:p9Xq2Lm7Tz@db.internal:5432/prod'],
  ['cookie header', '-H "Cookie: session=abcd1234efgh5678"'],
  // The same leak in the other shells a user may be pasting from.
  ['cmd assignment', 'set GITHUB_TOKEN=abc123def456ghi789'],
  ['powershell env assignment', '$env:GITHUB_TOKEN = "abc123def456ghi789"'],
  ['powershell env setter', '[Environment]::SetEnvironmentVariable("GITHUB_TOKEN","abc123def456ghi789")'],
  ['fish set -gx', 'set -gx GITHUB_TOKEN abc123def456ghi789'],
  ['windows cmdkey', 'cmdkey /add:srv /user:admin /pass:S3cr3tPass'],
  ['windows net use', 'net use \\\\host\\share /user:admin S3cr3tPass'],
  // These already worked; they must keep working.
  ['password assignment', 'password=hunter2'],
  ['aws key id', 'AKIAIOSFODNN7EXAMPLE'],
  ['private key header', '-----BEGIN OPENSSH PRIVATE KEY-----'],
]

const mustAllow = [
  ['placeholder password', 'password: <your password>'],
  ['template token', 'token: ${GITHUB_TOKEN}'],
  ['prose about the field', 'the token field is required'],
  ['x placeholder', 'api_key: xxxxxxxx'],
  ['plain note', 'build with npm run build, tests with npm test'],
  // Shell syntax that merely uses the same keywords.
  ['fish path', 'set -gx PATH /usr/local/bin /usr/bin'],
  ['vim option', 'set timeout 30'],
  ['powershell setter on a boring var', '[Environment]::SetEnvironmentVariable("PATH","C:\\Windows")'],
  // Documenting a credential-bearing command is not a credential.
  ['note about net use', 'net use \\\\host\\share /user:admin disconnect'],
  ['note about a cookie', 'Cookie: session=abcdefghijklmnop'],
  ['note about a drive map', 'net use Z: \\\\host\\share /persistent:yes'],
]

test('the red line refuses prefixed, URI and header credentials', () => {
  const missed = []
  for (const [label, text] of mustRefuse) {
    const hits = scanSecrets(text, [])
    if (!hits.length) missed.push(label + ' -> ' + text)
  }
  assert.deepEqual(missed, [], 'these credential shapes were accepted by the write gate')
})

test('the red line still allows placeholders and ordinary prose', () => {
  const falsePositives = []
  for (const [label, text] of mustAllow) {
    const hits = scanSecrets(text, [])
    if (hits.length) falsePositives.push(label + ' -> ' + JSON.stringify(hits))
  }
  assert.deepEqual(falsePositives, [], 'these clean notes were refused')
})
