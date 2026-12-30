// Read-only Git inspection in the session's execution world, never the mirror.
import { shq, normalizeRemotePath, joinRemotePath, relPathUnder, toShellPath } from './paths.js'
import { inspectRemoteSvn } from './remote-svn.js'
import { previewRemoteFile } from './remote-fs.js'

const LIMIT = 192 * 1024
const safeRelative = value => typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\x7f\\:]/.test(value) && !value.startsWith('/') && !value.split('/').some(p => p === '..' || p === '.')
const errorText = result => result.signal === 'TIMEOUT' ? 'Git inspection timed out; narrow the workspace and retry' : String(result.stderr || result.stdout || 'Git command failed').slice(0, 2000)
const gitPath = value => /^[a-z]:[\\/]/i.test(value) ? value.replace(/\\/g, '/') : value
// Git inspection sends POSIX-quoted scripts (`git '--no-pager' …`,
// `cd … && find`). A Windows remote reaches them through Git Bash, but a
// persistent PowerShell runspace (issue #352) takes priority over gitBashPath
// and would parse them as PowerShell: every Git endpoint answered 500, and a
// workspace path containing a quote could inject a statement. Decline exactly
// like the missing-Git-Bash case instead of adding a second quoting layer.
const unsupportedGitShell = pool => !pool.local && pool.platform === 'windows' && (!!pool.config?.persistentPowerShell || !pool.gitBashPath)

export function parseGitStatus(text, { repo, workspace = repo, limit = 500 } = {}) {
  const parts = text.split('\0'), files = []
  const head = {}
  let truncated = !text.endsWith('\0') && text.length > 0
  // Never turn a clipped record into a plausible filename.
  if (truncated) parts.pop()
  for (let i = 0; i < parts.length; i++) {
    let record = parts[i]
    if (!record) continue
    // Porcelain v2 supplies HEAD and index object IDs even if the XY flags
    // stay "M". Keep the v1 path handling below, including the second
    // NUL-delimited path for renames. Never split a filename on whitespace.
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.oid ')) head.oid = record.slice(13)
      if (record.startsWith('# branch.head ')) {
        const name = record.slice(14)
        head.detached = name === '(detached)'
        head.branch = head.detached ? '' : name
      }
      continue
    }
    let indexRevision
    if (record.startsWith('? ')) record = '?' + record
    else if (/^[12u] /.test(record)) {
      // Ordinary, renamed/copied and unmerged entries carry 8, 9 and 10
      // fixed fields respectively before their repository-relative path.
      const count = record[0] === '1' ? 8 : record[0] === '2' ? 9 : 10
      const fields = record.split(' ', count)
      if (fields.length !== count || fields[1].length !== 2) { truncated = true; continue }
      indexRevision = record[0] === 'u' ? fields.slice(3).join(' ') : fields[4] + ':' + fields[7]
      record = fields[1].replaceAll('.', ' ') + ' ' + record.slice(fields.join(' ').length + 1)
    }
    if (record.length < 4 || record[2] !== ' ') { truncated = true; continue }
    const indexStatus = record[0], worktreeStatus = record[1], path = record.slice(3)
    let previousPath
    if (/[RC]/.test(indexStatus + worktreeStatus)) { previousPath = parts[++i]; if (!previousPath) { truncated = true; continue } }
    if (!safeRelative(path)) { truncated = true; continue }
    const absolutePath = joinRemotePath(repo, path)
    if (relPathUnder(workspace, absolutePath) === null) continue
    if (files.length >= limit) { truncated = true; break }
    files.push({ path, absolutePath, ...(previousPath ? { previousPath } : {}), indexStatus, worktreeStatus, ...(indexRevision ? { indexRevision } : {}),
      untracked: indexStatus === '?', deleted: worktreeStatus === 'D' || indexStatus === 'D' && worktreeStatus === ' ',
      conflict: indexStatus === 'U' || worktreeStatus === 'U' || ['AA','DD'].includes(indexStatus + worktreeStatus) })
  }
  return { ...head, files, truncated }
}

// An unstaged file can change repeatedly without changing its Git status.
// Probe just the open file, never every entry in a repository. Git inspection
// must still work with an unavailable SFTP subsystem or a missing file.
async function worktreeStamp(pool, repo, relative, signal) {
  try {
    const target = joinRemotePath(repo, relative)
    if (pool.local) await pool.checkPath(target)
    const stat = await (await pool.sftp()).lstat(target)
    // SFTP timestamps commonly have one-second resolution. For small regular
    // files ask Git for the raw blob ID in place, without filters or writes.
    // Large files and links use metadata only, keeping the poll bounded.
    if (stat.isFile?.() && stat.size <= LIMIT) {
      const result = await runGit(pool, repo, ['hash-object', '--no-filters', '--', relative], signal, 128)
      if (result.code === 0 && /^[a-f0-9]{40,64}$/.test(result.stdout.trim())) return stat.mode + ':' + result.stdout.trim()
    }
    return [stat.mtime, stat.size, stat.mode].join(':')
  } catch { signal?.throwIfAborted(); return null }
}

async function runGit(pool, cwd, args, signal, limit = LIMIT) {
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  if (signal?.aborted) cancel.abort()
  signal?.addEventListener('abort', abort, { once: true })
  let output = [], size = 0, tapped = false, truncated = false
  try {
    cancel.signal.throwIfAborted()
    const argv = [ '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'color.ui=false', '-C', gitPath(cwd), ...args]
    const options = { timeoutMs: 15000, signal: cancel.signal, onData(channel, chunk) {
      if (channel !== 'stdout') return
      tapped = true
      const bytes = Buffer.from(chunk)
      if (size < limit) output.push(bytes.subarray(0, limit - size))
      size += bytes.length
      if (size > limit) { truncated = true; cancel.abort() }
    } }
    const result = pool.local ? await pool.execFile('git', argv, options) : await pool.exec(['git', ...argv].map(shq).join(' '), options)
    const stdout = tapped ? Buffer.concat(output).toString('utf8') : String(result.stdout || '').slice(0, limit)
    return { ...result, stdout, truncated: truncated || !tapped && String(result.stdout || '').length > limit }
  } finally { signal?.removeEventListener('abort', abort) }
}

/**
 * Enumerate the checkouts a workspace can offer: the root repository and all
 * its worktrees, or independent repositories below a non-repository root.
 * `commonDir` identifies the shared object database, so worktrees of one
 * repository can be labelled as such instead of mistaken for independent ones.
 */
export async function listRemoteCheckouts(binding, { signal, maxResults = 50 } = {}) {
  const { pool, ws } = binding
  if (!binding.bound || !ws) throw Object.assign(new Error('Git inspection requires a session bound to a remote workspace'), { httpStatus: 403 })
  signal?.throwIfAborted()
  await pool.detect()
  signal?.throwIfAborted()
  if (unsupportedGitShell(pool)) return { ok: true, available: false, reason: 'unsupported-shell' }

  let limited = false
  const entries = []
  const seen = new Set()
  const inspect = async (candidate) => {
    signal?.throwIfAborted()
    const path = normalizeRemotePath(candidate)
    if (seen.has(path) || entries.length >= maxResults) return
    if (pool.local) {
      try { await pool.checkPath(path) } catch { return }
    }
    const top = await runGit(pool, path, ['rev-parse', '--show-toplevel', '--git-common-dir', '--is-inside-work-tree'], signal, 16384)
    if (top.code !== 0) return
    const lines = top.stdout.replace(/\r\n/g, '\n').split('\n')
    if (lines.length < 3 || lines[2].trim() !== 'true') return
    const repo = normalizeRemotePath(lines[0] || path)
    if (!repo || seen.has(repo)) return
    if (pool.local) {
      try { await pool.checkPath(repo) } catch { return }
    }
    const commonRaw = String(lines[1] || '').trim()
    const commonIsAbsolute = commonRaw.startsWith('/') || (commonRaw.length > 2 && commonRaw[1] === ':') || commonRaw.startsWith(String.fromCharCode(92, 92))
    const commonDir = commonRaw && !commonIsAbsolute ? joinRemotePath(repo, commonRaw) : normalizeRemotePath(commonRaw)
    const head = await runGit(pool, repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal, 4096)
    const detached = head.code === 1
    const branch = head.code === 0 ? head.stdout.trim() : 'HEAD'
    seen.add(repo)
    entries.push({ path: repo, commonDir, branch, detached, label: `${branch} · ${repo}` })
  }

  // Root repository + its worktrees (including worktrees outside the root).
  if (pool.local) await pool.checkPath(ws)
  const worktrees = await runGit(pool, ws, ['worktree', 'list', '--porcelain'], signal, 64 * 1024)
  if (worktrees.code === 0) {
    for (const line of worktrees.stdout.split('\n')) {
      if (line.startsWith('worktree ')) await inspect(line.slice(9).trim())
    }
  } else if (pool.local || typeof pool.exec !== 'function') {
    // Local workspace pools do not expose shell exec (issue #491). Walk via
    // sftp.readdir up to depth 4, skipping symlinks, to discover nested repos
    // cross-platform (POSIX + Windows) without spawning `find`.
    const sftp = await pool.sftp()
    const maxDirs = 500
    let visitedDirs = 0
    const walkLocal = async (dir, depth) => {
      if (entries.length >= maxResults || visitedDirs >= maxDirs) return
      signal?.throwIfAborted()
      visitedDirs += 1
      let list
      try { list = await sftp.readdir(dir) } catch { return }
      const hasGit = list.some((e) => e && e.filename === '.git')
      if (hasGit && depth > 0) {
        await inspect(dir)
        return
      }
      if (depth >= 4) return
      for (const e of list) {
        if (entries.length >= maxResults || visitedDirs >= maxDirs) { limited = true; break }
        const name = String(e?.filename || '')
        if (!name || name === '.' || name === '..' || name === '.git' || name === 'node_modules') continue
        if (e.attrs?.isSymbolicLink?.() || !e.attrs?.isDirectory?.()) continue
        await walkLocal(joinRemotePath(dir, name), depth + 1)
      }
    }
    await walkLocal(ws, 0)
  } else {
    // A non-repository root: find .git entries at a bounded depth, including
    // .git FILES (worktree/submodule pointers), then let rev-parse decide.
    const shellWs = pool.platform === 'windows' ? toShellPath(ws) : ws
    const script = `cd ${shq(shellWs)} && find . -maxdepth 4 -name .git -print0`
    const res = await pool.exec(script, { timeoutMs: 15000, signal })
    if (res.signal === 'TIMEOUT') throw new Error('checkout discovery timed out')
    if (res.signal === 'ABORTED') throw new Error('checkout discovery cancelled')
    if (res.code !== 0 && res.code !== 1 && res.code !== 127) throw new Error(String(res.stderr || `find exited ${res.code}`))
    for (const record of String(res.stdout || '').split('\0')) {
      if (!record) continue
      const rel = record.replace(/^\.\//, '').replace(/\/\.git$/, '')
      if (rel && rel !== '.') await inspect(joinRemotePath(ws, rel))
      if (entries.length >= maxResults) break
    }
  }
  return {
    ok: true, available: true, workspace: ws,
    repo: entries[0]?.path || '',
    entries,
    truncated: limited || entries.length >= maxResults,
  }
}

export async function inspectRemoteGit(binding, { action = 'status', path: relative, staged = false, signal, decodeBuf, encoding, count = 50, branch = '', repoPath = '', skip = 0, hash = '' } = {}) {
  const { pool, ws: workspace } = binding
  const boundWs = normalizeRemotePath(workspace || '')
  const ws = normalizeRemotePath(repoPath || workspace)
  if (!binding.bound || !ws) throw Object.assign(new Error('Git inspection requires a session bound to a remote workspace'), { httpStatus: 403 })
  if (!['status', 'diff', 'graph', 'commit'].includes(action)) throw Object.assign(new Error('action must be status, diff, graph or commit'), { httpStatus: 400 })
  if (action === 'diff' && !safeRelative(relative)) throw Object.assign(new Error('A repository-relative Git file path is required'), { httpStatus: 400 })
  signal?.throwIfAborted()
  await pool.detect()
  signal?.throwIfAborted()
  if (unsupportedGitShell(pool)) return { ok: true, available: false, reason: 'unsupported-shell' }
  if (pool.local) await pool.checkPath(ws)
  if (!pool.local && repoPath && boundWs && relPathUnder(boundWs, ws) === null) {
    const checkouts = await listRemoteCheckouts(binding, { signal })
    const allowed = Array.isArray(checkouts.entries)
      && checkouts.entries.some((e) => normalizeRemotePath(e.path) === ws)
    if (!allowed) {
      throw Object.assign(new Error('repoPath must belong to the bound workspace or one of its Git worktrees'), { httpStatus: 403 })
    }
  }
  const top = await runGit(pool, ws, ['rev-parse', '--show-toplevel', '--show-prefix'], signal, 8192)
  if (top.code !== 0) {
    if (top.code === 127 || /not recognized|command not found/i.test(top.stderr || '')) return { ok: true, available: false, reason: 'git-unavailable' }
    if (/not a git repository/i.test(top.stderr || '')) return { ok: true, available: false, reason: 'not-repository' }
    throw new Error(errorText(top))
  }
  const rootLines = top.stdout.replace(/\r\n/g, '\n').split('\n')
  const repo = normalizeRemotePath(rootLines[0] || '')
  const prefix = (rootLines[1] || '').replace(/\/$/, '')
  if (top.truncated || rootLines.length !== 3 || rootLines[2] !== '' || !repo || /[\x00-\x1f\x7f]/.test(repo) || prefix && !safeRelative(prefix)) throw new Error('Git returned an unsupported repository path')
  // Git canonicalizes symlinked workspace roots. Keep filtering in that same
  // world, but return navigation paths under the user's original workspace.
  const gitWorkspace = prefix ? joinRemotePath(repo, prefix) : repo
  if (pool.local) await pool.checkPath(gitWorkspace)
  const navigationPath = target => {
    const within = relPathUnder(gitWorkspace, target)
    return within === null ? null : within ? joinRemotePath(ws, within) : ws
  }
  if (signal?.aborted) throw new Error('Git inspection cancelled')
  if (action === 'graph') {
    // Issue #260: a read-only commit graph for the remote workspace. The UI
    // (better-sidebar's Git tab) can render history only when the DATA comes
    // from the remote — the local mirror deliberately never carries .git.
    // parents drives fork/merge edges, refs drives the ref badges.
    const limit = Math.min(Math.max(Math.trunc(Number(count)) || 50, 1), 200)
    const offset = Math.min(Math.max(Math.trunc(Number(skip)) || 0, 0), 100000)
    const branchArg = branch && /^refs\/heads\/[\w./-]+$/.test(branch) ? [branch] : ['--all']
    const format = '%H%x1f%h%x1f%P%x1f%an%x1f%ad%x1f%D%x1f%s%x1e'
    // --topo-order guarantees a parent is listed after every child, which is
    // what the client's lane layout needs. The extra record decides hasMore.
    // A workspace that is a subdirectory of a wider repository owns only its
    // own past: `log --all` without a pathspec listed every sibling directory's
    // commits (issue #574). The local workspace adapter is a jail, so Git must
    // also RUN inside it — an outer repository root is outside the sandbox and
    // is refused; a remote workspace may legitimately live in a subdirectory
    // and is trimmed by the pathspec instead.
    if (pool.local) await pool.checkPath(repo)
    const scope = prefix ? ['--', prefix] : []
    const log = await runGit(pool, repo, ['--literal-pathspecs', 'log', ...branchArg, '--topo-order', `--skip=${offset}`, `--max-count=${limit + 1}`, '--date=iso-strict', `--pretty=format:${format}`, ...scope], signal, 512 * 1024)
    if (log.code !== 0 && !log.truncated) throw new Error(errorText(log))
    const forEachRef = await runGit(pool, repo, ['for-each-ref', '--format=%(refname:short)%1f%(objectname)%1f%(refname)', 'refs/heads', 'refs/remotes'], signal, 256 * 1024)
    if (forEachRef.code !== 0 && !forEachRef.truncated) throw new Error(errorText(forEachRef))
    const head = await runGit(pool, repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal, 4096)
    if (![0, 1].includes(head.code)) throw new Error(errorText(head))
    const entries = []
    for (const record of log.stdout.split('\x1e')) {
      const fields = record.replace(/^[\r\n]+/, '').split('\x1f')
      if (fields.length < 7) continue
      const [hashFull, hash, parentsRaw, author, date, refsRaw, ...subjectRest] = fields
      entries.push({
        hashFull, hash,
        parents: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [],
        author, date,
        refs: refsRaw.trim() ? refsRaw.trim().split(',').map((r) => r.trim()).filter(Boolean) : [],
        subject: subjectRest.join('\x1f').trim(),
      })
    }
    const branches = []
    for (const line of forEachRef.stdout.split('\n')) {
      if (!line.trim()) continue
      const [name, hashFull, ref] = line.split('\x1f')
      if (name && ref && /^refs\/(heads|remotes)\//.test(ref)) branches.push({ ref, name, hashFull })
    }
    const hasMore = entries.length > limit
    if (hasMore) entries.length = limit
    return {
      ok: true, available: true, repo,
      current: head.code === 0 ? head.stdout.trim() : '',
      detached: head.code === 1,
      entries,
      branches,
      hasMore,
      skip: offset,
      truncated: log.truncated || forEachRef.truncated,
    }
  }
  if (action === 'commit') {
    // Read one commit the history view selected: metadata, its file statuses
    // against the first parent and the bounded patch. Read-only like `graph`.
    // Same boundary as `graph`: the local adapter may not run Git outside its
    // root, and a subdirectory workspace only sees its own files (issue #574).
    if (pool.local) await pool.checkPath(repo)
    const scope = prefix ? ['--', prefix] : []
    const wanted = String(hash || '').trim()
    if (!/^[0-9a-fA-F]{4,64}$/.test(wanted)) throw Object.assign(new Error('A hexadecimal commit hash is required'), { httpStatus: 400 })
    const resolved = await runGit(pool, repo, ['rev-parse', '--verify', '--quiet', wanted + '^{commit}'], signal, 4096)
    const hashFull = resolved.stdout.trim()
    if (resolved.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(hashFull)) throw Object.assign(new Error('Commit not found'), { httpStatus: 404 })
    const meta = await runGit(pool, repo, ['show', '-s', '--date=iso-strict', '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd%x1f%D', hashFull], signal, 32 * 1024)
    if (meta.code !== 0) throw new Error(errorText(meta))
    const fields = meta.stdout.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\x1f')
    if (fields.length < 10) throw new Error('Git returned an unsupported commit record')
    const [fullHash, shortHash, parentsRaw, author, authorEmail, date, committer, committerEmail, committerDate, ...decorFields] = fields
    const decor = decorFields.join('\x1f').trim()
    const messageResult = await runGit(pool, repo, ['show', '-s', '--format=%B', fullHash], signal, 128 * 1024)
    if (messageResult.code !== 0) throw new Error(errorText(messageResult))
    const message = messageResult.stdout.replace(/\r\n/g, '\n').replace(/\n+$/, '')
    const parents = parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : []
    const base = parents[0] || ''
    const diffOptions = ['-M', '--ignore-submodules=none', '--submodule=short']
    const changed = base
      ? await runGit(pool, repo, ['--literal-pathspecs', 'diff-tree', '--no-commit-id', '-r', '-z', '--name-status', ...diffOptions, base, fullHash, ...scope], signal, 512 * 1024)
      : await runGit(pool, repo, ['--literal-pathspecs', 'diff-tree', '--root', '--no-commit-id', '-r', '-z', '--name-status', ...diffOptions, fullHash, ...scope], signal, 512 * 1024)
    if (changed.code !== 0 && !changed.truncated) throw new Error(errorText(changed))
    const files = []
    const tokens = changed.stdout.split('\0')
    if (changed.truncated) tokens.pop()
    for (let i = 0; i < tokens.length;) {
      const status = tokens[i++] || ''
      if (!status) continue
      const first = tokens[i++] || ''
      if (!first) continue
      const kind = status[0]
      let filePath = first
      let previousPath
      if (kind === 'R' || kind === 'C') { previousPath = first; filePath = tokens[i++] || '' }
      if (!filePath) break
      files.push({ path: filePath, ...(previousPath !== undefined ? { previousPath } : {}), status: kind, score: status.slice(1) || '' })
    }
    const patchResult = base
      ? await runGit(pool, repo, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...diffOptions, '--patch', base, fullHash, ...scope], signal, 512 * 1024)
      : await runGit(pool, repo, ['--literal-pathspecs', 'show', '--format=', '--patch', '--no-ext-diff', '--no-textconv', '--no-color', ...diffOptions, fullHash, ...scope], signal, 512 * 1024)
    if (patchResult.code !== 0 && !patchResult.truncated) throw new Error(errorText(patchResult))
    return {
      ok: true, available: true, repo,
      commit: {
        hashFull: fullHash, hash: shortHash, parents, author, authorEmail, date,
        committer, committerEmail, committerDate,
        refs: decor ? decor.split(',').map((r) => r.trim()).filter(Boolean) : [],
        subject: message.split('\n')[0] || '', message,
      },
      files,
      firstParentDiff: parents.length > 1,
      patch: patchResult.stdout,
      truncated: changed.truncated || patchResult.truncated,
    }
  }
  if (action === 'status') {
    const args = ['-z', '--untracked-files=all', '--ignore-submodules=all', '--', '.']
    let status = await runGit(pool, ws, ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', ...args], signal)
    // Older Git versions do not support porcelain v2 or --no-ahead-behind.
    if (status.code === 129) status = await runGit(pool, ws, ['status', '--porcelain=v1', ...args], signal)
    if (status.code !== 0 && !status.truncated) throw new Error(errorText(status))
    const parsed = parseGitStatus(status.stdout, { repo, workspace: gitWorkspace })
    if (parsed.branch === undefined) {
      const head = await runGit(pool, ws, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal, 4096)
      if (![0,1].includes(head.code)) throw new Error(errorText(head))
      parsed.branch = head.code === 0 ? head.stdout.trim() : ''
      parsed.detached = head.code === 1
      parsed.truncated ||= head.truncated
    }
    const watched = relative && !staged && parsed.files.find(file => file.path === relative)
    if (watched) parsed.worktreeStamp = await worktreeStamp(pool, repo, watched.path, signal)
    return { ok: true, available: true, repo, workspace: ws,
      ...parsed, files: parsed.files.map(file => ({ ...file, absolutePath: navigationPath(file.absolutePath) })),
      truncated: parsed.truncated || status.truncated }
  }
  const target = joinRemotePath(repo, relative)
  if (relPathUnder(gitWorkspace, target) === null) throw Object.assign(new Error('The requested file is outside this remote workspace'), { httpStatus: 403 })
  // Literal pathspecs matter: filenames such as "[test].js" are not patterns.
  const diff = await runGit(pool, repo, ['--literal-pathspecs', 'diff', ...(staged ? ['--cached'] : []), '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', '--', relative], signal)
  if (diff.code !== 0 && !diff.truncated) throw new Error(errorText(diff))
  if (diff.stdout || staged) return { ok: true, available: true, repo, path: relative, absolutePath: navigationPath(target), staged,
    worktreeStamp: staged ? null : await worktreeStamp(pool, repo, relative, signal), patch: diff.stdout, truncated: diff.truncated }
  // Git diff intentionally omits untracked files. Only read files Git confirms
  // are untracked; do not follow symlinks into an unrelated execution target.
  const untracked = await runGit(pool, repo, ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', relative], signal, 8192)
  if (untracked.code !== 0) throw new Error(errorText(untracked))
  if (!untracked.stdout.split('\0').includes(relative)) return { ok: true, available: true, path: relative, absolutePath: navigationPath(target), patch: '', truncated: false }
  const sftp = await pool.sftp()
  const stat = await sftp.lstat(target)
  if (stat.isSymbolicLink?.()) return { ok: true, available: true, path: relative, absolutePath: navigationPath(target), patch: '', reason: 'symlink', untracked: true }
  const stamp = await worktreeStamp(pool, repo, relative, signal)
  const preview = await previewRemoteFile(sftp, target, { maxBytes: 64 * 1024, decodeBuf, encoding })
  if (preview.binary || preview.image || preview.truncated) return { ok: true, available: true, path: relative, absolutePath: navigationPath(target), worktreeStamp: stamp, patch: '', reason: preview.truncated ? 'too-large' : 'binary', untracked: true, truncated: !!preview.truncated }
  const content = preview.content || ''
  const lines = content ? content.split('\n') : []
  if (content.endsWith('\n')) lines.pop()
  const patch = content ? `--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map(line => '+' + line).join('\n') + (content.endsWith('\n') ? '\n' : '\n\\ No newline at end of file\n') : ''
  return { ok: true, available: true, path: relative, absolutePath: navigationPath(target), worktreeStamp: stamp, untracked: true, truncated: false,
    patch, empty: content.length === 0 }
}

export function createGitRoutes({ sendJson, resolveRequestBinding, decodeBuf, config }) {
  return ['/dsh-remote/git', '/dsh-remote/svn'].map(path => ({ kind: 'exact', path, async handler(req, res) {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    const cancel = new AbortController(), close = () => cancel.abort()
    const signal = req.signal ? AbortSignal.any([req.signal, cancel.signal]) : cancel.signal
    res.on?.('close', close)
    try {
      signal.throwIfAborted()
      const q = new URL(req.url, 'http://localhost').searchParams
      if (!q.get('sessionId') && !q.get('local')) return sendJson(res, 400, { ok: false, error: 'sessionId or local workspace context is required' })
      const binding = await resolveRequestBinding(req)
      signal.throwIfAborted()
      const action = q.get('action') || 'status'
      const result = path === '/dsh-remote/svn'
        ? await inspectRemoteSvn(binding, { action, path: q.get('path'), target: q.get('target'), signal })
        : action === 'checkouts'
          ? await listRemoteCheckouts(binding, { signal })
          : await inspectRemoteGit(binding, { action, path: q.get('path'), staged: q.get('staged') === '1', count: q.get('count'), branch: q.get('branch') || '', repoPath: q.get('repoPath') || '', skip: q.get('skip') || 0, hash: q.get('hash') || '', signal, decodeBuf, encoding: config.encoding })
      if (!signal.aborted) sendJson(res, 200, result)
    } catch (error) { if (!signal.aborted) sendJson(res, error.httpStatus || 500, { ok: false, error: error.message || String(error) }) }
    finally { res.off?.('close', close) }
  } }))
}
