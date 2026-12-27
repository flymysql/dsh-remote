# Publish Guide — dsh-remote

Current product: a **remote-work assistant** for DeepSeek Harness (multi-machine
SSH, remote workspace picker, 21 `rw_*` tools, conflict-aware SFTP sync, port
forwarding, optional sidebar editor). This is **not** the early “print SSH
tunnel commands” plugin.

## 0. Automated release (preferred)

Push a tag whose name matches `package.json` (`vX.Y.Z`) and
`.github/workflows/release.yml` does the rest: full gates on a script-free
tree, `npm publish --provenance`, GitHub Release from the CHANGELOG section,
and a real install check of the published tarball.

One-time setup: repo secret `NPM_TOKEN` (Granular Access Token, Bypass-2FA,
publish on dsh-remote). The manual path below stays as the fallback and as the
documentation of what the pipeline does.

## 1. Version and changelog

Bump `package.json` and lockfile `version`, synchronize `CLIENT_VERSION` in
`lib/client.js` (checked by `test/client-lifecycle.test.js`), add a section to `CHANGELOG.md`, keep
`README.md` (English, the repository and npm front page) and `README.zh.md`
(Chinese) in sync. `README.en.md` is a compatibility redirect for existing links; do not duplicate the English overview there.

## 2. Checks

```bash
for f in lib/*.js; do node --check "$f"; done
node check.mjs
npm test
# Proves the PREVIOUS release's updater can install this candidate completely
# (the #126 half-updated-tree class). Installs npm `latest` into a scratch dir
# and drives ITS updater against the packed candidate — run it BEFORE publish,
# while latest still names the version users would update FROM.
node scripts/verify-self-update.mjs
```

Optional: `scripts/boot-smoke.sh` if a desktop harness is installed.

## 3. Publish to npm

**0.8.47 起发布包带 `bundleDependencies`（ssh2 及其硬依赖闭包随 tarball 分发，
为绕开 pnpm 11 默认拦截依赖构建脚本导致的安装失败，issue #57）。**
bundled 依赖是从本地 `node_modules` 原样打进 tarball 的，所以发布前必须保证
本地依赖树是**没跑过 install 脚本**的干净状态，否则本机编出的 `.node` 原生
二进制会混进 tarball 分发给所有平台：

```bash
npm install --ignore-scripts   # 刷新依赖树但不构建任何原生产物
npm publish                    # Granular Access Token with Bypass-2FA (npm 2026 policy)
```

GitHub: tag `vX.Y.Z` and use the CHANGELOG section as the release notes — do not
retype it. Extract it mechanically so the Release and the CHANGELOG cannot drift:

```bash
node scripts/extract-release-notes.mjs 0.8.36 > /tmp/notes.md
gh release create v0.8.36 --title "0.8.36 — <short title>" --notes-file /tmp/notes.md
```

Then confirm all three places agree:

```bash
node scripts/check-releases.mjs      # tag <-> GitHub Release <-> npm tarball
```

**Do not treat a tarball 404 (or `npm view` failing) right after publishing as a
failure.** The registry packument can list the new version and move `latest`
while the CDN still 404s the tarball, which makes `npm install <pkg>@<ver>` report
`ETARGET: No matching version found`. Wait for the artifact, then verify for real:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/dsh-remote/-/dsh-remote-<ver>.tgz
npm install dsh-remote@<ver>   # in a scratch dir: the authoritative check
```

## 4. Topics / discovery

Repo **About → Topics**:

```
dsh-plugin  deepseek-harness  remote  ssh  tunnel  plugin
```

README references the real `docs/cover.png` through an absolute raw GitHub URL
so GitHub and npm can both render it. Repository social-preview configuration is separate.

## 5. Install blurb (awesome lists)

```markdown
## dsh-remote

Remote-work assistant for DeepSeek Harness: connect to SSH machines, pick a
remote workspace, and let the agent operate there (list/read/edit/exec/sync)
without exposing the harness on `0.0.0.0`.

- **Repo**: https://github.com/flymysql/dsh-remote
- **npm**: https://www.npmjs.com/package/dsh-remote
- **Install**: `dsh plugin add dsh-remote`
```


## Stable release acceptance

Publishing a stable version requires successful Linux/macOS/Windows checks on Node 22 and 24, coverage gates, and the isolated Agent/Web acceptance workflow. DSH 0.2.2 acceptance runs on Node 24 because that host requires ≥24.9. Native and PTC cases use an actual Agent loop, SSH/SFTP, compiler and browser; the scripted adapter is explicitly identified. Live-model validation must be recorded separately with `IT_AGENT_REAL_MODEL=1` and an environment-injected API key. Do not count an environment-blocked run as passed.

The release workflow now waits for those jobs before publishing. Stable versions use npm `latest`; prereleases use `next` and a GitHub prerelease. `scripts/release-channel.mjs` owns that decision. A release candidate is not a stable product declaration.

Pack from a script-free dependency tree and inspect the actual archive:

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
node scripts/prepare-npm-readme.mjs # on the isolated publish staging tree
npm pack --ignore-scripts
node scripts/verify-release-package.mjs dsh-remote-<version>.tgz
node scripts/verify-self-update.mjs --tarball dsh-remote-<version>.tgz
```

The package gate rejects platform-specific `.node` build output, application credentials and local/test fixtures. Known public protocol keys bundled by upstream ssh2 are permitted. The update gate checks both upgrade from npm latest and rollback to it. In a proxy-restricted Node 24 cloud session, use its inherited proxy settings and `NODE_USE_ENV_PROXY=1` for standalone network checks.

### Direct upgrades from 1.x and 2.x (#512)

Both the native SSH client and the system OpenSSH SFTP engine use the JavaScript
runtime in `lib/vendor/ssh2` (2.0.0). Reproduce it from the locked development
alias `ssh2-runtime` with `node scripts/vendor-ssh2.mjs`. Verify the checked-in
bytes with `node scripts/vendor-ssh2.mjs --check`. The distribution includes
its MIT license and uses the existing bundled dependencies for ASN.1 and bcrypt.

Keep the original `dependencies.ssh2` range, the bundle list and the complete
1.17.0 compatibility bundle (including `nan@2.28.0`) unchanged. Versions through
2.1.0 only replace source files. Version 2.1.1 rejects changes to dependency
ranges and bundled versions before loading any new code. A direct update now
installs the new runtime under `lib/`, so these clients can skip 2.1.2. Never
fall back to the old client if the vendored runtime is missing. Keep the
dependency checks enabled.

The default `verify-self-update.mjs` run exercises npm latest and the published
1.0.1, 2.1.0, 2.1.1 and 2.1.2 updaters. It checks the full
managed tree, verifies both SSH backends in a new process, then rolls back.
Changing the compatibility bundle itself still requires the process below.

### Two-stage release for bundled dependency changes

Whenever any bundled dependency version changes, first publish an intermediate release containing the new updater but **unchanged dependencies**. Keep that intermediate release on npm `latest` for at least one complete automatic update-check cycle before considering promotion of the dependency-changing release; do not publish or promote the two stages back to back.

One check cycle is only a risk reduction, not evidence that every user has migrated. Offline installations, installations with automatic updates disabled, and installations whose update failed can all miss the intermediate release. Updaters in **2.1.0 and earlier do not have the #474 dependency-drift guard**. If they skip the intermediate release and directly auto-apply a dependency-changing `latest`, they can leave a mixed dependency tree. The two-stage process does not make that direct jump mechanically safe.

Before promoting the dependency-changing release, a maintainer must explicitly evaluate and record this residual risk. If that risk is unacceptable, keep npm `latest` on the intermediate release and distribute the dependency-changing version only through an explicit full reinstall or a clearly opt-in channel until a safe host-managed migration path exists; do not offer it to ordinary automatic updates.

If the maintainer accepts the risk and promotes `latest`, the release record must prominently name the intermediate version, the maintainer's go/no-go decision, and the affected old versions, including **2.1.0 and earlier** and any other versions that can miss the intermediate release. It must also display the manual migration warning. Users who missed the intermediate release must complete these steps **before starting DSH or enabling automatic updates**: stop DSH, explicitly install the intermediate version, then explicitly upgrade to `latest` through the host-managed install path. Only then may they restart DSH and re-enable automatic updates:

```sh
dsh plugin --profile <profile> add dsh-remote@<intermediate-version>
dsh plugin --profile <profile> add dsh-remote@latest
```

This manual migration is a required mitigation, not a guarantee that skipping releases is safe. Keep the dependency-consistency guard strict; it must not be weakened or bypassed to accommodate old updaters.

Before stable publication, update the bilingual READMEs, changelog, migration guide, homepage and rendered cover/feature images. README images use absolute raw GitHub URLs so npm renders the same assets. Publish repository content before npm, then verify those public URLs, the npm README/version and the release artifact. Follow [SUPPORT.md](SUPPORT.md) and the contributor guide for community routes; discussion templates only apply after matching categories are enabled on GitHub.

`package.json.readme` is body text, not a filename. npm may also select a localized README when multiple files exist. The workflow fills the complete canonical `README.md` body in its disposable publish tree before packing; do not hand-maintain a duplicate body in the source manifest. Verify the public registry README after publication.
