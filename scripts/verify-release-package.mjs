// Inspect the tarball that will be distributed, including bundled dependencies.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function auditPackagePaths(paths) {
  // ssh2's published package includes public protocol-test keys. These are
  // upstream fixtures, not user credentials; do not reject the locked bundle.
  const publicFixtures = new Set(['id_rsa', 'https_cert.pem', 'https_key.pem'].map((name) => 'package/node_modules/ssh2/test/fixtures/' + name))
  const required = ['package/package.json', 'package/cordis.patch.yml', 'package/lib/boot.js', 'package/lib/client.js', 'package/lib/index.js', 'package/lib/main.js', 'package/lib/sync-status.js', 'package/lib/auto-update.js', 'package/lib/file-changes.js', 'package/lib/remote-write.js', 'package/lib/workspace-search.js', 'package/lib/remote-git.js', 'package/lib/remote-svn.js', 'package/lib/remote-svn.py',
    'package/lib/studio.js', 'package/lib/studio-worker.js', 'package/lib/studio-flows.js', 'package/lib/unidock-bootstrap.js', 'package/lib/habitat-bootstrap.js',
    'package/lib/engine/core/identity.js', 'package/lib/engine/core/capabilities.js', 'package/lib/engine/core/workspace.js', 'package/lib/engine/core/secret-scan.js', 'package/lib/engine/core/bundle.js', 'package/lib/engine/core/bundle-policy.js', 'package/lib/engine/core/bundle-manifest.js', 'package/lib/engine/core/bundle-bindings.js', 'package/lib/engine/core/bundle-runner.js', 'package/lib/engine/core/ssh-recipe.js', 'package/lib/engine/core/ssh-job.js', 'package/lib/engine/core/file-lock.js', 'package/lib/engine/core/task-ref.js',
    'package/lib/engine/runtime/host.js', 'package/lib/engine/runtime/docker.js',
    'package/lib/engine/execution/log-buffer.js', 'package/lib/engine/execution/services.js',
    'package/lib/engine/collab/session.js', 'package/lib/engine/collab/dispatch.js',
    'package/lib/adapters/dsh/binding.js', 'package/lib/adapters/dsh/handoff.js', 'package/lib/adapters/dsh/bundle-export.js',
    ...['core','repository','history','runtime','jobs','ctest','services','language','resources','monitor','dispatch'].map(part => 'package/lib/studio/' + part + '.py'),
    ...['package.json', 'LICENSE', 'SOURCE.md', 'lib/index.js', 'lib/client.js', 'lib/protocol/SFTP.js', 'lib/protocol/node-fs-compat.js'].map(file => 'package/lib/vendor/ssh2/' + file),
    'package/lib/vendor/jsdiff/patch/create.js', 'package/lib/vendor/jsdiff/diff/base.js', 'package/lib/vendor/jsdiff/diff/line.js', 'package/lib/vendor/jsdiff/util/params.js', 'package/lib/vendor/jsdiff/LICENSE', 'package/lib/vendor/jsdiff/SOURCE.md']
  const missing = required.filter((name) => !paths.includes(name))
  const forbidden = paths.filter((name) => !name.startsWith('package/') || name.split('/').includes('..')
    || /\.(?:node|pyc)$/i.test(name) || !publicFixtures.has(name) && (/\.(?:pem|key)$/i.test(name) || /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.git|\.ssh|machines\.json|id_rsa|id_ed25519)(?:\/|$)/.test(name))
    || /^package\/(?:test|scripts|artifacts|dev-harness|packages)\//.test(name))
  return { missing, forbidden }
}

export function verifyReleasePackage(file) {
  // Git Bash's GNU tar treats a Windows drive colon as a remote host.
  // Run beside the archive and pass only its basename; BSD tar accepts this too.
  const archive = path.resolve(file)
  const tarOptions = { encoding: 'utf8', cwd: path.dirname(archive) }
  const paths = execFileSync('tar', ['-tzf', path.basename(archive)], tarOptions).trim().split(/\r?\n/)
  const audit = auditPackagePaths(paths)
  if (audit.missing.length || audit.forbidden.length) throw new Error(`Invalid release package: ${JSON.stringify(audit)}`)
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', path.basename(archive), 'package/package.json'], tarOptions))
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const expected = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (manifest.name !== expected.name || manifest.version !== expected.version) throw new Error('Candidate manifest does not match this checkout')
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
  return { name: manifest.name, version: manifest.version, files: paths.length, sha256 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/verify-release-package.mjs <candidate.tgz>')
  console.log(JSON.stringify(verifyReleasePackage(process.argv[2]), null, 2))
}
