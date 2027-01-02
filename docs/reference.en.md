[Back to overview](../README.md) · [中文说明](./reference.zh.md)

# dsh-remote detailed reference

Tools, configuration, remote interfaces, TUI, troubleshooting and contributor credits are retained here. Start with the [overview](../README.md) for everyday use.

[Tools and features](#features) · [Configuration](#configuration) · [Troubleshooting](#faq--troubleshooting) · [Compatibility](#dsh-version-compatibility)

**English** · [中文](https://github.com/flymysql/dsh-remote/blob/main/README.zh.md)

---

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

Maintained by [@flymysql](https://github.com/flymysql) · [Homepage](https://flymysql.github.io/dsh-remote/) · [Usage stats](https://flymysql.github.io/dsh-remote/stats/) · [Blog](https://gitpull.cn) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Issues](https://github.com/flymysql/dsh-remote/issues) · [中文说明](https://github.com/flymysql/dsh-remote/blob/main/README.zh.md)

![dsh-remote — make any SSH machine a real DSH workspace](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/cover.png)

**Remote-work assistant for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).**

Manage several SSH machines, then pick a **remote workspace** (or a **local** one) and let the agent operate right there without leaving the harness — listing files, reading code, running builds & commands over the remote host, and keeping that remote directory mirrored into a real local workspace object.

The harness Web UI intentionally binds `127.0.0.1` (the CLI rejects `--host 0.0.0.0` for safety). This plugin goes the other way: **you connect out** to the machines you maintain, pick a workspace, and work in it through the normal DSH workspace + agent fs flows — no changes to `dsh-workspace` or the harness core.

It works the other way too: **you can open the remote machine's own DSH Web UI as a page in your local browser** — again without exposing any port on the remote. The remote dsh must be installed by you (the plugin no longer installs it).

## 1.0 workspace experience

Search and reopen recent remote projects directly. The explorer keeps session context and files use native tabs. Agent command cards show actual exit codes, duration and compiler diagnostics; a diagnostic opens the remote file at the reported line. Files support search, wrapping, Markdown preview and save shortcuts. Reopening a file revalidates changes made by the agent.

Unsaved drafts remain in page memory, with an unload warning; browser crashes or forced termination can still lose them. The file pane accesses the remote host directly. Mirrors update through `rw_sync` / `rw_push`, or explicitly enabled autoPush. A completed sync describes that operation, not continuous equality.

The new interface primarily targets DSH Web 0.2.x; DSH 0.2.2 requires Node.js ≥24.9. Older hosts use the available fallback interfaces. The plugin does not host extensions. The Git panel is read-only. Verify the checkout in the terminal before writing.


---

## Screen previews

**Agent diagnostics and remote source navigation** — inspect actual exit codes and open the reported remote file line:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-agent.png" alt="Remote compiler diagnostics, exit code and source navigation" width="1000"/>

**File viewing and search** — line numbers, syntax highlighting, match navigation and wrapping:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-file.png" alt="Remote file search, match count, wrapping and highlighting" width="620"/>

**Native remote terminal** — explicitly launch remote ssh in the current session's remote directory:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-terminal.png" alt="Actual keyboard input and command output in the DSH remote terminal" width="1000"/>

## Features

![1.0 capabilities: recent projects, files, agent results, remote terminals, mirror sync and recovery](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/features.png)

The image above is the overview. What follows is only what the image does not make obvious.

### Daily development workflow

Agent diff compatibility: the DSH 0.2.0-rc.2 PTC host does not persist `presentationMeta`; successful edits retain replacement snippets without a complete applied-diff label. Native calls on 0.2.0 and native/PTC calls on 0.2.1/0.2.2 support the complete diff.

- **IDE mode**: place the remote file tree on the left, native editor in the center and native conversation on the right, with adjustable column widths. Narrow screens switch between files, editor and chat. Returning to the normal layout preserves the session, tasks and unsaved edits; hosts missing the required native interfaces show a fallback notice.
- **Remember sidebar widths.** In IDE mode, drag either divider or focus it and press the left or right arrow key. The same browser profile restores both widths across reloads and session changes. Double-click a divider or press Home to reset that side. In normal mode, drag the left edge of the right sidebar shared by DSH tabs.
- **Keep files with their session**: the native explorer reads the directory on that session's remote host. Open files in tabs with highlighting, in-file search, line navigation, editing and saving, without first syncing the project into its local mirror.
- **Quote code into the conversation**: selecting code in the remote file editor (edit mode or the read-only code view) shows a “Quote to chat” button. It inserts the selection, its file path, line range and a code fence as one quote in the current Session composer without sending. The button stays available if the composer cannot accept the quote yet.
- **Download to this computer**: a row button in the file tree, the context menu and the file tab toolbar save a file on the machine running the browser (`GET /dsh-remote/download`, streamed in 1 MiB chunks and capped by `maxFileBytes`). "Download to local mirror" still writes on the DSH host; downloads from a local workspace stay fenced to that session's root.
- **Open local reports.** When DSH runs on Windows and connects to a POSIX workspace, absolute drive and UNC links outside the mirror open in the DSH viewer. For example, use `D:/Reports/summary.md` or `\\server\share\summary.md`. Relative images resolve next to the local report. Relative session links, mirror paths and POSIX absolute paths still read from the remote. Drive paths on Windows remotes remain remote.
- **Search the remote project recursively**: search file and directory names, files only, directories only, or file contents. Preparation appears immediately; the default view keeps a compact status, result count and scan summary with stop and retry controls. Expand scan details for directory/file counts, elapsed time and skipped items. Results reveal directories or open a content match at its line. Dependencies, build folders and configured ignores are skipped by default; expand search options to include ignored directories or enable case sensitivity when needed. Limits produce an explicit partial-result status.
- **Multiple checkouts and a commit graph (#353)**: switch among the root repository, all of its worktrees and independent clones below the workspace root. Working/staged diffs and the graph follow the selected checkout, with common-dir identifying a shared object database. Lanes are computed from git parents and merge edges are drawn read-only, without requiring a mirrored `.git` or changing commits/the index.
- **Switch worktrees from the IDE file tree**: the file tree header offers the same checkout list as the Git tab (root repository, its worktrees and independent clones below the workspace root). Switching re-roots the file tree and relative file-link resolution for this page and session; it does not move the session working directory, mirror binding or `rw_*` targets. A local workspace only offers checkouts that stay inside its root.
- **Commit history and one-commit details**: next to the existing Commit graph, the Git tab adds a Commit history view (the graph keeps its own toggle, and its lane layout is fixed too): commits are listed in topological order with continuous lanes (merge and fork edges end on the node they target; long subjects are no longer clipped by the SVG). Selecting a commit shows its author, time, message and changes relative to the first parent; the changes are grouped per file with line numbers, added/removed row highlighting, per-file +/- counts and host syntax highlighting. Parent commits can be opened in turn, and the list loads more pages. Everything stays read-only.
- **Protect edits while saving**: a content revision/hash detects external changes, including changes with an unchanged timestamp, while conflicts retain the draft. Saving preserves CRLF line endings. Older responses cannot discard newer input when typing continues during a save or the file/session changes. Writes use a neighboring temporary file and recheck the baseline before replacement; this is optimistic conflict detection, not a cross-process file lock.
- **Review what the agent changed**: successful remote writes, edits and appends show an applied diff, added/deleted line counts and the file path in their tool cards. Large files, binary files and unavailable baselines explain preview limits. Command cards retain actual exit codes, build output and clickable compiler diagnostics.
- **Review remote edits by turn (#403)** On DSH 0.3.0-rc.3 and 0.3.0-rc.4, expand the summary at the end of a turn to review successful writes, edits and appends. Select a filename to open the remote file in that session. Each path counts once. Line counts sum the individual edits and are marked incomplete when a diff is unavailable. Individual tool cards remain available on older hosts.

DSH 0.2.0-rc.2 does not persist presentation metadata for PTC subcalls, so edit cards show requested replacement snippets without claiming an applied diff; verified 0.2.0 native calls and 0.2.1-rc.5 / 0.2.2-rc.1 native and PTC calls support the full change display.
- **Room to browse and a quieter terminal**: the folder list fills the picker, with fixed path and action bars and keyboard entry, back and cancel controls; a 640px-tall viewport displays eight directory rows. A small DSH pixel fish replaces repeated connection details before the real SSH shell starts.

**Remote search progress** — traverse folders that have never been expanded in the explorer, with actual scan counts:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-progress.png" alt="Recursive remote search showing scanned directories, files, elapsed time and stop control" width="675"/>

**Search results** — distinguish files and directories and open their remote locations:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-results.png" alt="Remote recursive name search results containing a nested directory and file" width="675"/>

**Remote Git** shows working-tree and staged changes separately. Click a line in the diff to open the source file.

The visible tab checks for changes every 15 seconds and when the window regains focus. Unchanged polls leave the current diff and scroll position in place. For working files over 192 KiB, the check uses file metadata. Use **Refresh** to force a new diff if an edit preserves that metadata or file details are unavailable.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-git.png" alt="Read-only remote Git changes and working-tree diff" width="675"/>

**Remote SVN working copies** (#690) require an existing working copy, `svn` and Python 3 on a POSIX SSH host. Open **Remote Git / SVN changes** from the file tree. A directory with only SVN opens in SVN mode. When both are present, Git opens first. Select **SVN** to inspect the bound directory and its children, or **Git** to switch back. Switching leaves the session binding and Git checkout selection intact.

The panel shows the directory revision, working copy status and a single file’s diff against BASE. In mixed-revision working copies, directory and file revisions can differ. Untracked regular text files appear as additions. The list shows up to 500 entries. Directories, symlinks, binary files and files or diffs over 96 KiB have no text preview. Externals are not traversed. Bind a smaller directory if the change list exceeds the limit.

Inspection uses the installed command-line client and reads the local working copy without connecting to the SVN repository server. It saves no credentials and performs no checkout, update, commit or revert.

**Workspace folder picker** — the list uses the dialog's main area; confirm a path before creating the workspace:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="Remote folder picker with fixed controls and eight visible directory rows in a compact viewport" width="720"/>

**Settings** — independent host connectivity checks and connection-test duration, with host configuration separate from workspace creation:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="Remote host settings with independent connectivity checks, duration and host configuration; no global active host or folder picker" width="1000"/>

The rest:

- **30 model tools** (listed so they can be copied or searched): `rw_studio`, `rw_environment`, `rw_info`, `rw_connect`, `rw_machines`, `rw_pick_workspace`, `rw_list_dir`, `rw_stat`, `rw_read_file`, `rw_write_file`, `rw_edit`, `rw_append`, `rw_mkdir`, `rw_remove`, `rw_move`, `rw_exec`, `rw_search`, `rw_download`, `rw_upload`, `rw_dsh_install`, `rw_sync`, `rw_push`, `rw_forward`, `rw_disconnect`, `rw_memory_write`, `rw_memory_search`, `rw_memory_list`, `rw_memory_export`, `rw_memory_peer`, `rw_remote_agent`.
- **Tell local and remote Sessions apart in the sidebar** (`0.8.43+`) — a remote Session row carries a **green dot** and its hover card names `user@host:port` plus the remote path; opening it also shows a host chip in the conversation header (a local Session shows neither). A Session counts as remote only when its cwd sits inside a `$DSH_HOME/remote-workspaces/…` mirror, so a machine that is merely saved never labels a local Session.
- **A terminal in a remote Session opens on the remote host out of the box** (`0.8.75+`) — the shell menu's **remote ssh** entry routes by cwd (a mirror cwd → ssh into the remote workspace; anything else → transparent local-shell fallback), and it is the **default shell** whenever neither the host nor you picked one. Saved passwords are answered through the local credential bridge (`0.8.81+`, including OS-keychain ones) — no more `password:` prompt every time a terminal opens.
- **Remote file previews have line numbers and syntax highlighting** (`0.8.86+`) — code files render through the host's own Shiki engine, and chat links carrying `file:line` (or `#L<n>`) land on that line with a flash.
- **Remote project skills need no prior sync** (issue #120) — `.dsh/skills` and `.agents/skills` on a remote workspace appear in the DSH skill catalog, including directory bundles and top-level Markdown files; full bodies load over SFTP on demand, and the remote candidate wins a same-named stale mirror copy. Resolve adjacent resources with `rw_list_dir` / `rw_read_file`. Writes, pushes and autoPush invalidate the catalog immediately; background/external edits are covered by a five-minute **invalidate-only** timer that performs no SFTP traffic of its own. Ordinary local Sessions keep the host's original skill discovery.
- **Shared memories across sessions, workspaces and machines** — a LOCAL hub (default `$DSH_HOME/remote-memory`, append-only Markdown entries) makes anything a session learned instantly recallable in the next one: a remote session starts with the project's/machine's recent memories auto-injected, and `rw_memory_write` / `rw_memory_search` / `rw_memory_list` read/write on demand. Declare `.dsh-memory/project.json` or use the same detected Git origin to share memories across machines. Otherwise memories remain scoped to the SSH workspace and can be found offline. Review old path-based entries before moving them. Writes pass a credential red line first (memories get synced and shared — secrets are always refused); machine-scope entries stay on this host by default. Optional sync: `memory.gitRemote` turns the hub into a git repo (multiple local hosts share it; entries are immutable, so merges are always a union); `rw_memory_peer` pushes/pulls over SFTP with a remote autonomous agent's `~/.dsh/memory` (union merge); `rw_memory_export` renders the project's memories into a portable `.dsh/MEMORY.md` inside the workspace.
- **Detached remote headless sub-agents (`rw_remote_agent`)** — delegates multi-turn autonomous work to a headless Coding Agent (`dsh-headless` or `pi`) on the bound remote POSIX host under `monitor.py` so tasks keep running after the local machine shuts down. Defaults to `remote-own` (zero local credentials exported; only explicit `allowInherit: true` injects a local provider via ephemeral `0600` files) and always passes `--approval-policy never` for unattended runs. Exposes 17 actions (the 16 HTTP actions on `/dsh-remote/remote-agents` plus `distill_memory`): `drivers`, `install` (single-select or multi-select remote headless agent installer/prober, defaulting to `dsh-headless`), `probe`, `plan`, `execute_plan`, `list_plans` (offline + `since`), `inbox` (offline Waiting-on-you queue), `list`, `steer` (non-interrupting queue), `verify` (independent verification recipe runner), `measure` (independent measurements runner with baseline drift tracking), `watch_fix` (opt-in bounded repair loop gated by `repairLimit`, default OFF), `launch`, `revise` (`resume` in-place or `handoff` fresh task), `status`, `cancel`, and `distill_memory` (writes redacted walkthroughs into the shared memory hub). Launch-consent flow: `probe` -> `plan` (SHA-256 digest + 10m TTL) -> review -> `execute_plan` (enforces `promptDigest` and target/cwd lock, writes `UNCONFIRMED` receipt before dispatch) -> reconnect via `list_plans` / `inbox` / `status` / `verify` -> `revise` or `distill_memory`.
- **Open a remote machine's DSH Web UI locally** (`0.8.36+`) — nothing has to be exposed on the remote: the plugin SSHes out, starts a `dsh web` there that binds **`127.0.0.1` only**, and tunnels its port back to a loopback port on this machine. The URL carries a one-time login token, consumed once by a redirect.
- **The audit log opens locally** — preview recent entries in the panel, or use 「打开日志文件」/「在文件夹中显示」 to open the log with a local program (the log lives on the DSH host, so a browser cannot open it).
- **Cross-platform remotes** — all file access is SFTP-protocol-level (no POSIX shell), so Linux/macOS/Windows remotes all work.
- **Windows remotes** — the platform is auto-detected and commands go through `bash -s` over stdin, so quoting and backslash escaping are never an issue (`config.shell` can pin a path or `native` disables wrapping); `C:\Users\dev` and `/c/Users/dev` are both accepted.
- **Async long tasks** — `rw_sync`/`rw_push` with `async: true` return a `taskId` with progress/result/cancel.
- **Data lives under the harness home** — machines and mirrors follow `$DSH_HOME`; pre-0.6 data migrates automatically on first run.
- **No `dsh-workspace` core changes** — everything ships as a normal plugin.
- **Pages in the terminal UI too (dsh-tui)** — `/dsh-remote` opens a server management page (add/edit/delete, connect, browse remote directories; press `w` there to set the current directory as a workspace), and the new-workspace picker can list remote project directories directly — again without patching dsh-tui. See "Use it from the TUI" below.

## 1.0.1 upgrade fixes

Stale settings styles are replaced during a client upgrade. SSH configuration opens in an in-app editor with save and external-change protection. The native workspace-files action opens the remote tree, including files not present in the local mirror. DSH 0.2.1-rc.5 is explicitly supported alongside the 0.2.0 and 0.2.2 acceptance hosts.

Automatic mode starts checking immediately when enabled, checks every 30 minutes by default, retries failures and displays progress/errors in Preferences. An already installed disk update also triggers a loader reload. After a CLI installation, restart DSH Web and refresh the browser if the running process still serves the previous version.

## Install

### DSH version compatibility

DSH 0.4.0-rc.2 support started in dsh-remote 2.6.1. You can keep rc.2 when rolling back to 2.6.1, which lacks the SVN panel and the switch fix for #701.

**DSH 0.4.0-rc.1, 0.4.0-alpha.3 and 0.4.0-alpha.2** require dsh-remote 2.2.1 or a later release that explicitly supports your host ([#664](https://github.com/flymysql/dsh-remote/issues/664)). If Plugin Hub selects 2.2.0, enter `dsh-remote@2.9.2` in **Add plugin**. On Web, run `dsh plugin --profile web add --save-exact dsh-remote@2.9.2` locally. Restart DSH and refresh the page. Support for 0.4.0-alpha.1 started in 2.2.0.

In 2.2.1, the built-in file browser reads remote files using the new workspace roots, including in multi-folder workspaces. Requests with an explicit host ID stay with DSH. You can select a remote folder when editing a workspace and see its SSH host and directory in the session’s **Environment** section.

**DSH 0.3.0-rc.4 rejects 2.0.0 ([#461](https://github.com/flymysql/dsh-remote/issues/461)).** In Desktop, open **Plugins → Add plugin** and enter `dsh-remote@2.9.2`. For Web, run `dsh plugin --profile web add --save-exact dsh-remote@2.9.2`. Restart DSH after installation. Version 2.0.1 adds rc.4 support, so no compatibility exemption is needed.

**DSH 0.3.0-rc.3 rejects 1.6.11 ([#453](https://github.com/flymysql/dsh-remote/issues/453)).** During pnpm’s [default 24-hour waiting period](https://pnpm.io/settings/dependency-resolution#minimumreleaseage), both a bare package name and `@latest` can select an older release. Use `dsh-remote@2` to request the 2.x line or enter `dsh-remote@2.0.0` in the **Package name or address** field under **Add plugin**. `dsh-remote@1.6.12` also supports rc.3. The plugin’s automatic updater is enabled by default and may upgrade it to 2.x. If your environment strictly enforces the waiting period, retry once the release is old enough. Leave compatibility checks enabled.

DSH checks compatibility before loading a bundle. When the versions are incompatible, it skips the entire bundle, including the settings panel and `rw_*` tools. The log shows a message like this.

```
dsh: skipping profile bundle "dsh-remote": Error: Plugin dsh-remote@… is incompatible …
```

A caret on `0.x` is locked to that minor line (`^0.1.x` cannot admit `0.2.x`, and vice versa), so since **0.8.29** the ranges are cross-line intervals. The current legacy cap is `<0.2.3-0`, with exact exceptions for the verified `0.2.3-alpha.4`, `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-alpha.1`, `0.4.0-alpha.2`, `0.4.0-alpha.3` and `0.4.0-rc.1` / `0.4.0-rc.2`. These loaders prefer top-level `engines.dsh`, while normal npm peer resolution uses default semver rules. The package covers both checks. **If you are below 0.8.29, upgrade the plugin before you upgrade DSH.**

### Official SSH Environment coexistence

Execution remains on the existing `rw_*` / dsh-remote path by default; workspaces are not migrated automatically. To opt in:

1. Enable the official exec-host client bundle in the same Web profile (`@deepseek-ai/dsh-client-ui-exec-host` on the supported 0.3.0 and 0.4.0 prereleases listed above, `@deepseek-ai/dsh-client-ui-environment` on 0.2.3-alpha.4) so the concrete `Host` alias used by your workspace is registered as an exec host. Using official exec-host independently in a plain local workspace does not require this plugin.
2. Create the dsh-remote mirror through **that same alias**, open a session in it, then click **Use official SSH** in the session header or call `rw_environment(action="official")`. The plugin validates the alias, official handle and canonical directory before recording through the host service (`execHostPolicy` and `execHosts` on supported 0.4.0 prereleases, `toolExecHosts` on 0.3.0 RCs, `toolEnvironments` on 0.2.3-alpha.4). Literal connections, mismatched directories, Windows and other connection types keep the existing path.
3. Use built-in `read` / `write` / `edit` / `grep` / `glob` / `bash` for source, builds and runs. Legacy `rw_*` entries are hidden from native schemas, the PTC SDK and dispatch, leaving only the independent `rw_environment` status/switch entry so plugin SSH cannot bypass official permissions. The header identifies the active backend; **Return to dsh-remote** switches back explicitly.

The file tree, editor, Git diff and terminal keep their workspace binding; only Agent tool execution changes. The remote needs a POSIX shell, supported Node (`^24.22.3 || >=26.13.1`) and a trusted or pinned host key. Restricted shell commands also need an official sandbox runner (normally bubblewrap on Linux); if it is missing, the official error is preserved rather than falling back to plugin SSH. The 0.4.0 coexistence tests run on alpha.1, alpha.2, alpha.3 and rc.1 with matching SSH config aliases.

### Official Desktop compatibility (experimental)

A compatibility path for the [official DeepSeek Harness Desktop](https://github.com/deepseek-ai/deepseek-harness), tested against the `0.1.5-rc.2` Host transport; it does not replace the harness core or require a listening Web server:

- SSH settings and the directory picker use `/api/dsh-remote/*` over the Desktop's `dsh-app:` carrier (registered on `ctx.connection.fetch`).
- A native Remote Files entry uses `sidebarRightTabs`, giving remote files session-scoped resource addresses instead of sending remote paths to the local Files viewer.
- `dsh-better-sidebar` is not bundled; official Desktop uses the native right sidebar.

Host checks cover startup, IPC, SSH reads and per-session routing. On macOS arm64, the signed 0.4.0-rc.1 Desktop app was also tested in a fresh profile with plugin 2.3.0. This covered SSH directory selection, saving a remote file in the IDE, opening Preview and Team, and viewing Git status. Desktop used a local model fixture. Live model checks ran separately on Web. Failure and cancellation dialogs and non-macOS hosts remain experimental. Windows terminal resizing is tracked in [#503](https://github.com/flymysql/dsh-remote/discussions/503).

### Published Web bundle

```bash
dsh plugin --profile web add dsh-remote@2
```

Since **v0.8.18** it installs and mounts only itself; the Web sidebar ([dsh-better-sidebar](https://www.npmjs.com/package/dsh-better-sidebar)) is optional. DSH Web hosts with the native sidebar already have a remote file explorer/editor; better-sidebar is an optional alternative.

> **Upgrading from 0.7.2–0.8.17:** the embedded sidebar goes away; any old profile override for `id: dsh-remote-sidebar` can be removed.

(or `npm install dsh-remote` + add `- id: dsh-remote / name: dsh-remote` in `cordis.patch.yml`).

## Quick start

1. **Configure hosts** — Settings → Remote workspaces lists SSH config entries and saved hosts. Opening the page, refreshing the list and registry polling only read local configuration and never log in over SSH. To check a host, click **Test connection** on its row: each click runs one connection test for that host and shows its duration. Checks do not select a host, open a folder or change any workspace. Add Host blocks with **Edit SSH config**, then **Refresh**. Saved hosts provide credential and connection editing through their actions menu.
2. **Create a remote workspace** — use the sidebar Add workspace flow, choose a host and remote folder, or reopen a recent project. Confirmation creates or reuses the local mirror and opens it through the host. Each workspace binds its own host, so multiple remote hosts work in parallel; settings have no global active-host selector. Local projects use the system folder chooser or built-in browser.
3. **Work with the agent** — treat it like any workspace: `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_exec` / `rw_search` / `rw_sync` / `rw_push` / `rw_forward` (full list above).

> **Remote context is session-scoped:** the "Remote workspace" system-prompt section appears only when the current session's workspace is a remote mirror; local sessions are unaffected and the model will not call `rw_*` on its own.

## Open a remote machine's DSH Web UI locally

The `dsh web` running on a remote machine can also be opened **as a page on this machine** (issue #46). The direction stays "this machine dials out":

> **The remote opens no port.** DSH deliberately refuses `--host 0.0.0.0` (it would put remote
> code execution on the network), so the correct shape is: SSH out, start a `dsh web` on the remote
> that listens on **127.0.0.1 only**, and carry its port back over the SSH connection to a loopback
> port here.

Usage: Settings → Remote workspaces → **"Remote DSH Web UI"** → pick a machine → **Connect & open**.
A new tab opens showing that remote machine's full DSH interface (chat, tool tree, settings).

- The URL looks like `http://127.0.0.1:3088/?token=…`. That token is a one-time credential the remote
  process prints at startup and is used once, on this machine, by that redirect: DSH exchanges it for a
  30-day signed cookie and lands on a clean `/`. **Do not share that tokenized URL.**
- "Disconnect" only closes the tunnel and deliberately does **not** kill the remote process (it may be
  an instance you use elsewhere). "Disconnect & stop remote" also ends the process — but only one this
  plugin started.
- If the remote already runs an interface (for example one you started in a terminal), pick the machine
  and paste its `http://127.0.0.1:<port>/?token=…` into the field, then "Attach to running instance" —
  no second instance will be started.
- For a **boot-start / resident remote DSH**, manual pasting is unnecessary: configure
  `webAttachDiscoverCommand` on the machine card → "Advanced" → "Discover command" (per machine only;
  empty keeps the historical always-spawn behaviour). Before "Connect & open", the plugin runs this command
  on the remote and takes the last `http(s)://…` line with a valid port and token. If that address answers
  a health probe, the resident instance is reused: no second process is spawned, and disconnect never stops
  it. Empty output, a failing command, an 8-second timeout, or a failed health probe all fall back to the
  normal launch, with the reason shown in the UI. Raw discovery output and its token never enter the audit log.

  Have the resident instance's startup script save its launch URL in `$HOME/.dsh-web-url` (on Windows,
  `%USERPROFILE%\.dsh-web-url`). The file contains one line, `http://127.0.0.1:<port>/?token=…`; then use
  the command appropriate for that remote:

  ```bash
  # Linux / macOS (sh / bash)
  cat "$HOME/.dsh-web-url" 2>/dev/null

  # Windows remote (PowerShell; works with cmd or PowerShell as the SSH login shell)
  powershell -NoProfile -Command "Get-Content $env:USERPROFILE\.dsh-web-url -ErrorAction SilentlyContinue"
  ```

  The discover command runs verbatim in the remote **login shell** — the plugin does not rewrite it as a
  POSIX command — so Windows remotes can use PowerShell directly. A missing file produces empty output and
  the plugin starts a fresh instance as before.
- When the remote `dsh` is not on the SSH login PATH, point `webAttachCommand` at its absolute path; to
  keep an attached instance out of the remote user's own sessions and settings, point `webAttachDshHome`
  at a scratch directory. This is **per machine**: Settings → Remote workspace → the machine card →
  expand "Advanced" → "Remote dsh command" (e.g.
  `/home/you/.nvm/versions/node/v22.19.0/bin/node /home/you/.dsh-remote/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`).
  Empty falls back to the global `webAttachCommand`.
- The tunnel follows the SSH connection: when it drops, the UI shows "Disconnected" and the local DSH
  process is **not** affected. After the pool reconnects the plugin re-resolves the remote port (restarting
  the remote process it started, if that one died), so hitting "Reconnect" is enough to carry on.
- The remote node must be **≥ 20.12** (booting dsh needs `parseEnv` from `node:util`, which only exists
  from 20.12). On an older node npm only warns (EBADENGINE) and installs anyway, and the crash arrives
  later as `does not provide an export named 'parseEnv'` — check the version before you install.

## Use it from the TUI (dsh-tui)

The plugin ships a TUI adaptation layer: once installed into a `dsh-tui` profile, the same
machine registry, SSH pool and remote workspaces work in the terminal UI — **without patching
dsh-tui itself** (everything registers through its plugin seams).

```bash
# On a machine that already runs dsh-tui this is the only step; a local checkout works too
dsh plugin --profile dsh-tui add dsh-remote
# or: dsh plugin --profile dsh-tui add /path/to/dsh-remote
```

Restart dsh-tui afterwards. What you get:

- `/dsh-remote` — a full-screen server page (add/edit/delete, connect, probe, browse, set-as-workspace, cleanup);
- the `/workspace` picker lists remote projects directly (or go straight: `dshremote://<machine>/<path>`);
- the status bar names the current remote machine (remote Sessions only; hover for details).

Web profiles are unaffected: without the terminal seams the layer stays off, silently. Keymap,
cleanup semantics, the host-API contract and the limits live in **[docs/tui.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/tui.md)** (Chinese).

## CLI defaults (optional)

Provide a default machine in `cordis.patch.yml`:

```yaml
# Example only — use values for your own machine.
- id: dsh-remote
  name: dsh-remote
  config:
    host: 203.0.113.10   # or your real host / hostname
    port: 22
    username: dev
    privateKeyPath: ~/.ssh/id_rsa
    # or password: '…'
    workspace: ~/project
```

If `host` is empty the plugin starts disconnected and you configure machines in the UI.

## CLI quick reference

Installing and driving DSH may live in different shells, so both the `dsh` binary and the `npx` form are shown. Always tell DSH **which profile** to use with `--profile <name>` (usually `web`).

```bash
# install the bundle into a profile (npm is pulled by pnpm; recommended)
dsh plugin --profile web add dsh-remote@2
# same but when `dsh` is not on PATH (e.g. Windows PowerShell inside a repo)
npx --yes @deepseek-ai/dsh plugin --profile web add dsh-remote@2

# confirm it is installed wire
dsh plugin --profile web list
npx --yes @deepseek-ai/dsh plugin --profile web list

# start the web surface (reload profile; the plugin activates on boot)
dsh --profile web
npx --yes @deepseek-ai/dsh --profile web   # http://127.0.0.1:3080

# use a local checkout instead of the npm version (dev iteration)
npx --yes @deepseek-ai/dsh plugin --profile web add /path/to/dsh-remote
npx --yes @deepseek-ai/dsh plugin --profile web remove dsh-remote   # back to release
```

After a successful start, `Settings → 远程工作区` appears and the "Add workspace" flow gains the 本机 / 远程 tabs (screenshots above).

## Development (sandbox, not product)

Iterate in the sandbox — hand-editing a product profile is reverted by the plugin manager on reinstall:

```bash
scripts/dev-run.sh --restart   # start / restart the isolated sandbox
scripts/dev-run.sh --stop      # stop it
scripts/dev-run.sh --status    # is it running?
```

- The sandbox runs its own DSH instance (`dev-harness/harness`), serving on `http://127.0.0.1:50599`.
- **Host-half** (`lib/index.js`) changes need `--restart`; **client-half** (`lib/client.js`) changes need only a page refresh.
- The script hardlink-copies `lib/` into the sandbox rather than symlinking — a symlink breaks `@deepseek-ai/*` resolution.
- Before committing: `node check.mjs` (framework-constraint gate) and `npm test`; `scripts/boot-smoke.sh` proves the plugin still starts.
- Full rules live in `scripts/dev-standards.md`.

Deploying to a product profile is a separate, explicit action (`./sync.sh`) for releases only.

## Configuration

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `host` | string | `''` | default SSH host (else start disconnected) |
| `port` | int | `22` | default SSH port |
| `username` | string | `''` | default SSH user |
| `password` | string | `''` | default SSH password (non-empty overrides key) |
| `privateKeyPath` | string | `''` | private key path (used only when explicitly provided) |
| `passphrase` | string | `''` | passphrase for an encrypted private key |
| `workspace` | string | `''` | default remote workspace path |
| `shell` | string | `''` | remote command terminal strategy: `''`=auto-detect (Git Bash on Windows remotes), `'git-bash'`=prefer Git Bash, `'native'`=never wrap, anything else=explicit bash.exe path (e.g. `C:\Program Files\Git\bin\bash.exe`) |
| `commandTimeoutMs` | int | 20000 | per remote command timeout |
| `connectTimeoutMs` | int | 15000 | SSH connect timeout |
| `maxOutputChars` | int | 200000 | cap on captured stdout/stderr per remote command |
| `maxFileBytes` | int | 52428800 | skip mirroring/reading files larger than this (0 = no cap) |
| `hostKeyMode` | string | `accept-new` | host-key policy: `accept-new` (TOFU), `verify` (reject unknown hosts), `off` (skip) |
| `useAgent` | bool | `false` | authenticate via the OpenSSH agent (`SSH_AUTH_SOCK`) |
| `keyboardInteractive` | bool | `false` | allow keyboard-interactive auth (OTP/MFA) with the configured password |
| `backend` | string | `native` | SSH transport backend (issue #51). `native` = the built-in ssh2 client (password / private key / agent / OTP); `openssh` = **drive the local `ssh` command**, which is the only way to reach hosts whose sole authentication method is GSSAPI/Kerberos (log in once with `kinit`), and which also honours `ProxyCommand`, `PKCS11Provider`, `Match` blocks and the rest of `~/.ssh/config`. **Settable per machine.** The cost is a fresh connection per command (slower than native); SFTP still reuses one session. The host name is handed to ssh **verbatim** (so `~/.ssh/config` stays the single source of truth) and host keys are checked by ssh against your own `known_hosts` |
| `sshBinary` | string | `''` | the `ssh` executable the `openssh` backend drives (empty = the `ssh` on PATH) |
| `proxy` | object | — | jump host: `{ host, port?, username?, password?, privateKeyPath? }`; it means "reach the target host:port from the bastion", which is also what reaches a docker container's sshd on the bastion (see the issue #56 entry in the FAQ) |
| `autoPush` | bool | `false` | auto-push edited mirror files back to the remote (watcher, debounced) |
| `auditLog` | bool | `true` | append executed commands to `$DSH_HOME/remote-workspaces/audit.log` |
| `encoding` | string | `utf-8` | default `utf-8` auto-detects UTF-8 (with/without BOM), GBK/GB18030, GB2312-compatible, UTF-16 LE/BE and ASCII per file; any other value (e.g. `gbk`) keeps the legacy explicit fallback/override. The editor status bar can also reopen or save a single file with a chosen encoding |
| `fileReference` | bool | `true` | remote `@` completion: in a remote session `@` lists the **remote** tree over SFTP (issue #39); off → only the local mirror |
| `fileReferenceMaxResults` | int | `20` | max `@` candidates rendered for one query |
| `fileReferenceMaxEntries` | int | `3000` | max entries retained in one remote workspace's `@` index |
| `fileReferenceExcludedDirectories` | string[] | `[.git, node_modules, dist, build, out, coverage, target, .next, .nuxt, .turbo, .venv, __pycache__, .pytest_cache, .mypy_cache, .gradle]` | directory basenames the remote `@` traversal skips |
| `fileReferenceTimeoutMs` | int | `4000` | wall-clock budget for one remote `@` index pass (on expiry the partial index answers rather than making the caret wait) |
| `searchTimeoutMs` | int | `60000` | Cooperative budget (ms) for `rw_search`: declared as the tool's `timeoutMs` for DSH's timeout policy and used as the search's own wall-clock cap; on expiry it returns partial results marked `TRUNCATED` (issue #44). |
| `searchMaxEntries` | int | `50000` | Max files `rw_search` scans before returning partial results. |
| `updateMode` | string | `auto` | self-update behaviour: `auto` checks npm on load, when enabled and every 30 minutes and applies a newer release; `manual` only checks when asked; `off` disables checks. **Default changed to `auto` in 0.8.27** — safe because 0.8.24 added the host-half hot swap |
| `updateCheckIntervalMs` | int | 1800000 (30 min) | how often `auto` mode checks npm (floor 60000) |
| `updateAutoReload` | bool | `true` | hot-swap the host half after an update lands; `false` defers it to the next process start and the panel reports `pendingReload` |
| `webAttachPortStart` | int | `3088` | first local port for the "Remote DSH Web UI" tunnel (later ports are tried when taken; loopback only) |
| `webAttachCommand` | string | `dsh` | command used to start `dsh web` on the remote; change it when the remote `dsh` is not on the SSH login PATH (also settable per machine under "Advanced" in the settings page, which wins over this default) |
| `webAttachDshHome` | string | `''` | `DSH_HOME` exported on the remote when attaching; empty reuses the remote user's own harness home |
| `webAttachWaitSeconds` | int | `45` | how long to wait for a freshly started remote `dsh web` to print its launch token |
| `localTools` | string | `bootstrap` | which `rw_*` tools a LOCAL session (cwd outside every remote mirror) sees (issue #63): `bootstrap` keeps only the configuration loop `rw_machines`/`rw_connect`/`rw_pick_workspace` (the other 24 either refuse a local session with "this session is LOCAL" or — the rw_memory_* tools — offer only the global pool, so none of them is exposed by default; set `all` if you want memories locally too); `none` hides all `rw_*` (remote setup happens via the settings page only); `all` restores the legacy full surface. REMOTE sessions (cwd inside a mirror) always see everything; an invalid value degrades to `bootstrap` |
| `telemetry` | bool | `true` | anonymous running-install heartbeat (including background runtimes, not unique people; checked at startup and every 15 minutes, once successful per Asia/Shanghai day, failures retried on the next check; only HMAC pseudonym, version, platform, architecture and Node version, no hosts or projects). `false` disables it (the admin path); the 0.8.78 settings checkbox was removed in 0.8.81 — a previously persisted user opt-out is still honored |
| `remoteTerminalDefault` | bool | `true` | make the shell menu's "remote ssh" launcher the terminal's DEFAULT shell when neither the host (`config.shell`) nor the user (a remembered menu choice) has picked one: a session rooted in a remote mirror opens a terminal already sshed into the remote workspace, any other session transparently falls back to a local shell (issue #55); `false` keeps it menu-only |
| `remoteUserSkillDirs` | string[] | `['.dsh/skills', '.agents/skills']` | also discover user-level skills under the SSH login user's HOME (issue #349): relative entries stay confined to that HOME, absolute paths are explicit opt-in, and `[]` disables HOME-level discovery. An invalid HOME (including `/`) skips only this machine's user roots, never unrelated directories |
| `persistentPowerShell` | bool | `false` | keep one PowerShell runspace alive on Windows remotes (issue #352): cwd, environment variables and loaded modules persist across `rw_exec`, results use Base64 frames, and timeout/cancel/close reaps the worker. Requires remote `pwsh`; `false` keeps the existing Git Bash/native path |
| `tui` | bool | `true` | master switch for the TUI (dsh-tui) layer; `false` registers no `/dsh-remote` page, workspace provider or status field |
| `tuiProviderListRecent` | bool | `true` | list each machine's recent remote projects in the TUI workspace picker |
| `tuiProviderRecentLimit` | int | `5` | recent remote projects listed per machine (1–20) |
| `tuiAutoSwitchWorkspace` | bool | `true` | switch the session right after pressing `w` (set as workspace) in the directory browser |
| `tuiLang` | string | `''` | language of the TUI layer's own copy: `''` = auto (zh, or en when `DSH_TUI_LANG=en`), `zh` / `en` pins it |
| `memory` | object | — | the shared memory hub (design: docs/design/memory-sharing.md): `enabled` (default `true`); `hubDir` (`''` = `$DSH_HOME/remote-memory`); `gitRemote` (opt-in: sync the hub to a git remote, sharing it across multiple local hosts); `autoSync` (default `true`, pull --rebase + push after writes); `autoRecall` (default `true`, inject recent memories when a remote session starts); `recallLimit` (default 5); `syncMachineScope` (default `false`: machine-scope entries never leave this host); `denyPatterns` (extra credential red-line regexes); `digestSuggestAfter` (after 12 `rw_exec` calls, suggest persisting memories once — 0 disables) |
| `remoteSandbox` | string | `inherit` | which sandbox semantics remote operations follow (0.8.54+): `inherit` reads the mode the local `ctx.sandboxPolicy` resolved (read-only refuses remote writes/commands/forwards, workspace-write fences remote writes to the workspace root, danger-full-access allows everything); `off` disables the fence (legacy behaviour); an explicit mode name is also accepted. **This is containment, not a security boundary** — deploy hard boundaries on the remote side |
| `credentialFallback` | string | `refuse` | what to do when the OS secure store refuses a password (0.8.54+): `refuse` saves no password (the machine is still saved, the UI reports why, and nothing is written to machines.json in plaintext); `plain` restores the legacy plaintext fallback (with a warning). Turning encryption off explicitly (`backend: plain`) is unaffected |

> The authoritative list is the `Config` schema in `lib/index.js`; this table mirrors it.

### File encodings

The remote file editor, `/dsh-remote/read`, `/dsh-remote/write`, `/dsh-remote/fs`, workspace search and the `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_append` tools detect common legacy encodings on read (UTF-8 with or without BOM, GBK, GB2312-compatible, GB18030, UTF-16 LE/BE with BOM, ASCII) and preserve the original encoding and BOM when saving. New files default to UTF-8 without a BOM. Saves validate that every character is representable in the target encoding and reject lossy conversions (for example an emoji saved as GBK) without touching disk.

Click the encoding label in the editor status bar (for example `GBK` or `UTF-8 with BOM`) to **Reopen with Encoding** (re-reads the raw bytes; saves with the confirmed encoding afterwards) or **Save with Encoding** (converts the current draft to the target encoding; source and target are shown before saving). The picker supports search by name or alias (`CP936`, `Windows-936`, `GB18030`, …). `GB2312` uses the GBK-compatible range in `iconv-lite`, which the picker notes in place. Binary, image, truncated-preview and read-only files disable **Save with Encoding** with a reason (read-only files can still be reopened read-only).

## FAQ / troubleshooting

Quick answers first — the long root-cause stories moved to [docs/troubleshooting.en.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.en.md):

- **The sidebar Files panel may show a LOCAL directory** — the panel better-sidebar hosts still
  reads the mirror working copy (until the upstream data-source API, upstream #1247); the core
  file previews and workspace listings already read the remote (`workspaceFilesRemote: false`
  restores mirror behavior), and the live remote tree lives in the Remote Files tab (auto-opens
  on remote Sessions since 0.8.82).
- **Does the remote terminal still ask for the password?** — no: saved passwords are answered through
  the local credential bridge (0.8.81+); OTP codes excepted.
- **A terminal in a remote Session opens on the remote host** — the shell menu's remote ssh is the
  default shell (0.8.75+; `remoteTerminalDefault: false` opts out).
- **Host key changed** — `/remote forget-key` (or Settings → machine → trust again). For `openssh`, verify the fingerprint with the host administrator before updating records. While `<DSH_HOME>/remote-workspaces/known_hosts` exists, it and `~/.ssh/known_hosts` override any custom `UserKnownHostsFile`. Either file can supply a matching key. Check both for stale records. Once all required keys are in your configured SSH files, move the legacy file aside to restore normal SSH file selection.
- **Authentication failed** — check username/password/key path; encrypted keys need the passphrase;
  OTP needs keyboard-interactive.
- **Unreachable intranet host** — fill the Jump host field (register the bastion itself first);
  multi-hop chains work (ProxyJump equivalent).
- **A container as a workspace** — yes; two recipes by whether the container exposes a port, see the manual.

The full troubleshooting handbook: **[docs/troubleshooting.en.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.en.md)**
(including the "remote DSH UI won't connect" chapter).

## Safety

Giving the plugin a machine's credentials lets the agent run **shell commands as your user** on that host — only add machines you trust. Passwords live in a local file (or the OS keychain); treat them as sensitive. With `auditLog` on, every command is recorded.

## License

MIT

## Contributing & credits

See [SUPPORT.md](https://github.com/flymysql/dsh-remote/blob/main/SUPPORT.md) for help and reporting, and the [1.0 upgrade guide](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) for migration details.


Contributions are welcome — see [CONTRIBUTING.md](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md). Questions, setups and "is this supported?" go to [Discussions](https://github.com/flymysql/dsh-remote/discussions); reproducible bugs go to [Issues](https://github.com/flymysql/dsh-remote/issues).


Thanks to everyone who makes this project better (avatars link to profiles; bots excluded):

<p align="left">
  <a href="https://github.com/flymysql"><img src="https://avatars.githubusercontent.com/u/37113068?s=80&v=4" width="40" height="40" alt="@flymysql" title="@flymysql" /></a>
  <a href="https://github.com/Luca4Don3"><img src="https://avatars.githubusercontent.com/u/105400920?s=80&v=4" width="40" height="40" alt="@Luca4Don3" title="@Luca4Don3" /></a>
  <a href="https://github.com/baiseraku"><img src="https://avatars.githubusercontent.com/u/139727690?s=80&v=4" width="40" height="40" alt="@baiseraku" title="@baiseraku" /></a>
  <a href="https://github.com/glzhangzhi"><img src="https://avatars.githubusercontent.com/u/36995275?s=80&v=4" width="40" height="40" alt="@glzhangzhi" title="@glzhangzhi" /></a>
  <a href="https://github.com/hjwsm1989"><img src="https://avatars.githubusercontent.com/u/1067541?s=80&v=4" width="40" height="40" alt="@hjwsm1989" title="@hjwsm1989" /></a>
  <a href="https://github.com/airforce81192"><img src="https://avatars.githubusercontent.com/u/129962763?s=80&v=4" width="40" height="40" alt="@airforce81192" title="@airforce81192" /></a>
  <a href="https://github.com/j10ha0"><img src="https://avatars.githubusercontent.com/u/72346906?s=80&v=4" width="40" height="40" alt="@j10ha0" title="@j10ha0" /></a>
  <a href="https://github.com/FoolishWiser"><img src="https://avatars.githubusercontent.com/u/104308087?s=80&v=4" width="40" height="40" alt="@FoolishWiser" title="@FoolishWiser" /></a>
  <a href="https://github.com/kakaa-nju"><img src="https://avatars.githubusercontent.com/u/79886619?s=80&v=4" width="40" height="40" alt="@kakaa-nju" title="@kakaa-nju" /></a>
  <a href="https://github.com/4FMTWRV"><img src="https://avatars.githubusercontent.com/u/190457700?s=80&v=4" width="40" height="40" alt="@4FMTWRV" title="@4FMTWRV" /></a>
  <a href="https://github.com/dahaipeng"><img src="https://avatars.githubusercontent.com/u/25660610?s=80&v=4" width="40" height="40" alt="@dahaipeng" title="@dahaipeng" /></a>
  <a href="https://github.com/davidlin2k"><img src="https://avatars.githubusercontent.com/u/17074619?s=80&v=4" width="40" height="40" alt="@davidlin2k" title="@davidlin2k" /></a>
  <a href="https://github.com/FlintyLemming"><img src="https://avatars.githubusercontent.com/u/19165511?s=80&v=4" width="40" height="40" alt="@FlintyLemming" title="@FlintyLemming" /></a>
  <a href="https://github.com/GDWhisper"><img src="https://avatars.githubusercontent.com/u/129148123?s=80&v=4" width="40" height="40" alt="@GDWhisper" title="@GDWhisper" /></a>
  <a href="https://github.com/YiHui-Liu"><img src="https://avatars.githubusercontent.com/u/30190271?s=80&v=4" width="40" height="40" alt="@YiHui-Liu" title="@YiHui-Liu" /></a>
  <a href="https://github.com/Minggle"><img src="https://avatars.githubusercontent.com/u/35053182?s=80&v=4" width="40" height="40" alt="@Minggle" title="@Minggle" /></a>
  <a href="https://github.com/nekomona"><img src="https://avatars.githubusercontent.com/u/25474483?s=80&v=4" width="40" height="40" alt="@nekomona" title="@nekomona" /></a>
  <a href="https://github.com/shis23"><img src="https://avatars.githubusercontent.com/u/189869650?s=80&v=4" width="40" height="40" alt="@shis23" title="@shis23" /></a>
  <a href="https://github.com/xgdgsc"><img src="https://avatars.githubusercontent.com/u/1189869?s=80&v=4" width="40" height="40" alt="@xgdgsc" title="@xgdgsc" /></a>
  <a href="https://github.com/vantis-zh"><img src="https://avatars.githubusercontent.com/u/6478721?s=80&v=4" width="40" height="40" alt="@vantis-zh" title="@vantis-zh" /></a>
</p>

Recent highlight contributions (there is always room on this list):

| Contributor | What they did |
| --- | --- |
| [@Luca4Don3](https://github.com/Luca4Don3) | three batches of 30+ robustness fixes: mirror identity, sync cancellation and caps, path safety, download lifecycle, search/update/web-attach/registry/ssh-config/exec ([#280](https://github.com/flymysql/dsh-remote/pull/280), [#281](https://github.com/flymysql/dsh-remote/pull/281), [#316](https://github.com/flymysql/dsh-remote/pull/316)) |
| [@baiseraku](https://github.com/baiseraku) | the whole dsh-tui adaptation layer ([#92](https://github.com/flymysql/dsh-remote/pull/92)) + the status-bar fix ([#98](https://github.com/flymysql/dsh-remote/pull/98)) |
| [@hjwsm1989](https://github.com/hjwsm1989) | both remote-.md renderer fixes: the memo guard ([#102](https://github.com/flymysql/dsh-remote/pull/102)) and the labels contract ([#107](https://github.com/flymysql/dsh-remote/pull/107)) |
| [@shis23](https://github.com/shis23) | rw_sync path-mapping fix + SFTP timeout resilience ([#105](https://github.com/flymysql/dsh-remote/pull/105)) |
| [@davidlin2k](https://github.com/davidlin2k) | dialing credential-less machines through the user's own ssh ([#100](https://github.com/flymysql/dsh-remote/pull/100)) |
| [@xgdgsc](https://github.com/xgdgsc) | hosts reachable only via a ~/.ssh/config ProxyCommand now dial through the system OpenSSH backend ([#370](https://github.com/flymysql/dsh-remote/pull/370)) |
| [@airforce81192](https://github.com/airforce81192) | the terminal falls back to interactive password input instead of hanging when the credential bridge fails ([#381](https://github.com/flymysql/dsh-remote/pull/381)) |
| [@vantis-zh](https://github.com/vantis-zh) | a remote browser gets the in-app directory browser instead of an OS dialog on the host's screen ([#385](https://github.com/flymysql/dsh-remote/pull/385), issue #384) |
| [@GDWhisper](https://github.com/GDWhisper) | the per-keystroke completion reconnect fix ([#42](https://github.com/flymysql/dsh-remote/pull/42), issue #41) |
| [@glzhangzhi](https://github.com/glzhangzhi) | the per-session SSH pool isolation behind issue #25 |

The older hand-kept roll of merged PRs (with their numbers):


[@dahaipeng](https://github.com/dahaipeng) (#31) ·
[@YiHui-Liu](https://github.com/YiHui-Liu) (#28) ·
[@nekomona](https://github.com/nekomona) (#24) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi) (per-session SSH pool fix)

> The wall updates with releases; a well-written issue report, a repro, or a root-cause lead
> is worth as much as a patch — about half of this repo's fixes started as a clear issue.

## Changelog

See [CHANGELOG.md](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md).
