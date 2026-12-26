// Old updaters install lib/** but cannot replace node_modules. Keep the JS
// runtime reproducible from a locked, build-only alias, with no native builds.
import { createRequire } from 'node:module'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const source = path.dirname(require.resolve('ssh2-runtime/package.json'))
const target = fileURLToPath(new URL('../lib/vendor/ssh2/', import.meta.url))
const { name, version, main } = require('ssh2-runtime/package.json')
if (name !== 'ssh2' || version !== '2.0.0') throw new Error('Expected ssh2@2.0.0')
const check = process.argv.includes('--check')
const files = new Map()
for (const rel of readdirSync(path.join(source, 'lib'), { recursive: true })) {
  if (rel.endsWith('.js')) files.set(path.join('lib', rel), readFileSync(path.join(source, 'lib', rel)))
}
files.set('LICENSE', readFileSync(path.join(source, 'LICENSE')))
files.set('package.json', Buffer.from(JSON.stringify({ name, version, main, type: 'commonjs', license: 'MIT' }, null, 2) + '\n'))
files.set('SOURCE.md', Buffer.from([
  'Source: https://www.npmjs.com/package/ssh2/v/' + version,
  'Unmodified JavaScript files and MIT license. Minimal CommonJS manifest.',
  'No optional native addon. Uses the existing bundled asn1 and bcrypt-pbkdf.',
  'Rebuild: npm ci --legacy-peer-deps --ignore-scripts && node scripts/vendor-ssh2.mjs',
  '',
].join('\n')))
for (const [rel, data] of files) {
  const file = path.join(target, rel)
  if (check) {
    if (!readFileSync(file).equals(data)) throw new Error('Vendored ssh2 mismatch: ' + rel)
  } else {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
}
for (const entry of readdirSync(target, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue
  const rel = path.relative(target, path.join(entry.parentPath ?? entry.path, entry.name))
  if (!entry.isFile() || !files.has(rel)) throw new Error('Unexpected ssh2 vendor file: ' + rel)
}
console.log('Verified ssh2@' + version + ' (' + files.size + ' files)')
