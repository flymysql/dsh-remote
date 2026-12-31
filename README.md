**English** · [中文](https://github.com/flymysql/dsh-remote/blob/main/README.zh.md)

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

Maintained by [@flymysql](https://github.com/flymysql) · [Homepage](https://flymysql.github.io/dsh-remote/) · [Unidock (Cross-Agent)](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md) · [Usage stats](https://flymysql.github.io/dsh-remote/stats/) · [Blog](https://gitpull.cn) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Issues](https://github.com/flymysql/dsh-remote/issues) · [中文说明](https://github.com/flymysql/dsh-remote/blob/main/README.zh.md)

**SSH remote development for DeepSeek Harness and AI coding agents — with Docker runtimes, portable Agent Bundles, and multi-agent shared sessions.**

dsh-remote is an MIT-licensed plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Open a directory on a Linux build server or another SSH host from your local DSH session. Inspect files and Git diffs, run a terminal, and let the agent build and test on that same host. Each workspace binds to its own host and directory, so related projects can run side by side without sharing an active host.

**Usage:** [192,332 npm package downloads](https://api.npmjs.org/downloads/point/2026-12-12:2026-12-18/dsh-remote) from December 12 to 18, 2026. Downloads can include automated or repeat requests; they are not a count of people or active installations.

**Maintenance:** [@flymysql](https://github.com/flymysql) maintains the project with community contributors. Follow [releases](https://github.com/flymysql/dsh-remote/releases), [regression tests](https://github.com/flymysql/dsh-remote/blob/main/docs/testing.md), and [contribution guidelines](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md).

![dsh-remote workspace overview](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-overview.png)

Choose the standard layout or the **three-column IDE layout** to see the file tree, editor, and native agent conversation side by side. Switching layouts keeps running tasks and unsaved edits.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-ide.png" alt="DSH remote IDE with file tree, native code editor and agent conversation" width="1200"/>

## Install

In DSH, open **Plugins → Add plugin**, enter `dsh-remote@2` in **Package name or address**, then click **Install** and **Enable now**. For DSH Web, you can also run this command locally.

```bash
dsh plugin --profile web add dsh-remote@2
```

For **DSH 0.4.0-rc.2**, install **dsh-remote 2.9.1**. You can upgrade directly from 1.x or earlier 2.x releases. If Plugin Hub selects an older version, enter `dsh-remote@2.9.1` under **Add plugin**. [Why did DSH select an older version?](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md#dsh-version-compatibility)

After installation or an upgrade, restart DSH Web and refresh the page. Check automatic-update status under Settings → Remote workspaces → Preferences.

### Using Codex, Claude Code, Cursor, or OpenCode? (`unidock`)

The standalone CLI works without DSH. Use it to inspect portable bundles and share a task board. Preview the MCP changes for your editor before applying them. DSH users can skip the global install. The plugin checks for Unidock 0.4.1 or later at startup and uses npm to install a private copy if needed. To opt out, set `DSH_REMOTE_AUTO_UNIDOCK=0` before starting DSH. Editor MCP settings only change when you explicitly apply them.

[Recover SSH tasks](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md#background-tasks-and-recovery) with Unidock 0.4.1. Review the SSH peer, directory and command before confirming. Save the plan ID to check status after reconnecting. In Studio, review the active session and its worktree before repairing a stale link.

```bash
npm install -g unidock
unidock setup codex --dry-run
unidock ui --open
```

After reviewing the preview, run `unidock setup codex --apply`. Replace `codex` with `claude`, `cursor` or `opencode` for another editor. See [docs/unidock.md](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md) for `pack` / `inspect` / `bind` / `run`, auto-dispatch, and multi-agent shared team sessions.

## Start in 3 steps

1. **Configure a host**: open Settings → Remote workspaces to edit SSH configuration or save credentials. Hosts already in `~/.ssh/config` are listed there — open the row's `…` menu and choose **Edit** to save it as a machine and fill in its login password (the entry is the same `…` menu before and after saving). Opening settings only reads local configuration and never logs in to any host. To check a host, click **Test connection** on that row (or test from its edit form); each click probes only that host.
2. **Create a workspace**: Add workspace → Remote, then choose a host and select or create a folder over SSH. You can remove a recent project without deleting its files, or hide and restore hosts in the picker. Each workspace binds its own host; settings have no folder selection or global active host.
3. **Develop remotely**: open workspace files or enter IDE mode to edit with syntax highlighting, search, run commands and collaborate with the agent. Files open ready to edit.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="Remote folder picker with fixed path and confirmation controls and a large directory list" width="720"/>

## AI activity

**2.9.1** · Tighten Windows SFTP write boundaries and access to collaboration logs. Preview a rejected check again and see new tasks in an open preview.

**2.9.0** · Reopen tracked SSH jobs, CTest runs and workflows from the project picker after switching browsers or restarting DSH. Welcome now opens project files and AI activity. The manual tools panel has been removed.

[Review a small CMake project over SSH](https://github.com/flymysql/dsh-remote/blob/main/docs/studio.md#project-review). Check where the Agent runs, confirm a CTest run and reopen its log from recent projects.

Open **AI activity** from the remote file tree, file view or Git panel. In **Progress**, select a turn to see what changed and how it was checked. **Preview** opens a remote service through an SSH tunnel on a free loopback port. **Team** shows shared tasks, owners and messages. Choose **More** for the detailed reports.

These screenshots show the earlier report layout in a real DSH Web session. DSH connected to a temporary Linux project over SSH. The locally configured Kimi model fixed a build error in a C routing function, then ran the tests and benchmark. The remote commands had finished while the main session was still generating its summary. Select an image to enlarge it.

| Overview | Code impact |
| --- | --- |
| Check the three completed steps, test totals and retry count.<br><br>[![Overview](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-overview.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-overview.png) | Expand the diff to see the missing semicolon in `route_request`.<br><br>[![Code impact](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-impact.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-impact.png) |

| Build and tests | Performance |
| --- | --- |
| Compare the initial GCC errors with the six passing tests on retry.<br><br>[![Build and tests](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-checks.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-checks.png) | Run 7 of 8 had the lowest throughput and the highest batch P99 at 80.71 μs.<br><br>[![Performance](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-metrics.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-metrics.png) |

| Resources | Agents |
| --- | --- |
| Inspect remote CPU, memory, disk usage and network traffic.<br><br>[![Resources](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-resources.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-resources.png) | Two agents review test coverage and the P99 calculation in separate worktrees.<br><br>[![Agents](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-team.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-team.png) |

| Artifacts | Architecture |
| --- | --- |
| The downloaded CSV and Markdown report matched the remote files byte for byte.<br><br>[![Artifacts](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-artifacts.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-artifacts.png) | Follow the inferred calls from `route_request` to `strcmp` and `strncmp`.<br><br>[![Architecture](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-graph.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-graph.png) |

Each run timed 500 batches of 256 C function calls from Python. P99 measures a whole batch, including Python overhead. Host charts sample over SSH only while visible. This host returned no NVIDIA GPU metrics. The call graph here was inferred from the edit, without a full static analysis.

Open files or AI activity from the [workspace welcome tab](https://github.com/flymysql/dsh-remote/blob/main/docs/studio.md#english). Continue existing tasks from the project picker. Live resource charts require Python 3.9+ on a POSIX remote.

## Local workspaces too

Open a normal local project and choose **IDE mode** or **Workspace files** to use the same file tree, highlighted editor, recursive search, Git diffs and local terminal. No SSH setup is required. Agents keep using the host’s native file and command tools; local and remote projects can run in parallel.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-local.png" alt="Local workspace with file search, highlighted editing and a native Agent conversation after an actual local build" width="1200"/>

## Everyday development

### Search remote names and contents

Find files, directories or content recursively without expanding folders or syncing a mirror first. The default view keeps scope and progress compact; expand search options or scan details when needed. Case sensitivity, ignored directories, stop and retry remain available. Results reveal a directory or open the matching file line.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-results.png" alt="Compact remote recursive search results with a nested directory and file" width="675"/>

### Inspect remote Git and SVN changes

Open **Remote Git / SVN changes** in the remote file tree. An SVN-only working copy opens with its directory revision, file status and per-file diff against BASE. Where both are present, Git opens first. Select **SVN** to switch without moving the session.

Read-only SVN inspection requires an existing working copy, `svn` and Python 3 on a POSIX SSH host. The plugin performs no checkout, update, commit or revert. Preview tracked text files removed outside SVN as deletions against the local BASE. Refresh to detect a newly created working copy.

In 2.1, use the file tree’s **Git worktree** selector to browse another checkout without moving the agent’s working directory. In the Git panel, open **Commit history** to inspect a commit’s files and patches or follow its parents.

Switch between working-tree and staged diffs, filter files and jump from a changed line to source. The browsing panel stays read-only. Check the checkout and diff in the terminal before staging, committing or pushing.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-git.png" alt="Remote Git working-tree and staged changes with file list and source diff" width="675"/>

### Run a remote terminal

The terminal starts in the session's remote directory. A pixel fish welcomes you before the real SSH shell; saved credentials can answer authentication automatically, and multiple terminals can run together.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-terminal.png" alt="Native remote terminal with pixel fish and actual SSH command output" width="1000"/>

### Shared memories across sessions

Persist what this task taught you (build commands, machine quirks, dead ends) with `rw_memory_write` into the local memory hub; the next session recalls it automatically. Project memories are shared across machines (open the same project on another host and they are there), and writes pass a credential red line first. See the detailed reference for the full memory section.

### Port forwarding (SSH tunnels)

Open the listener on the side that initiates the connection: a listener here is a local forward (`ssh -L`); one on the remote is a reverse forward (`ssh -R`). Run several at once. Each forward names its **host**, so you can define a tunnel for a machine that is not connected yet and start it once that machine is. Every forward can be edited in place — direction, ports, target or owning host; a running one is stopped first and restarted with the new settings. Tick auto reconnect per row to restore only the forwards that were running, scoped to their machine — enabling it for a reverse forward first warns that the remote will listen again.

Upgrading from an older version: auto-reconnect entries that predate `lastActive` are paused and marked "Re-confirm" in the row; tick them again to opt back in (reverse forwards also need the remote-listening warning acknowledged).

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/port-forwards.png" alt="Port forwarding panel with local/reverse directions, per-row auto reconnect and the add form" width="900"/>

### Edit and build with the agent

Tool cards show applied changes, actual exit codes and build output, with compiler diagnostics linking to source. Saving detects remote conflicts, preserves CRLF and protects newer input typed during the save.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-applied-diff.png" alt="Applied remote agent edit with diff, file path and added/deleted line counts" width="485"/>

## Compatibility and limits

- Primarily targets **DSH Web 0.2.x**. **dsh-remote 2.9.1** supports DSH **0.3.0-rc.1** through **rc.5**, **0.4.0-alpha.1** through **alpha.3**, **0.4.0-rc.1** and **0.4.0-rc.2**. DSH 0.2.2 needs **Node.js ≥24.9**. See the [compatibility reference](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md#dsh-version-compatibility) for older-host fallbacks, Desktop/TUI and agent-diff differences.
- On **0.2.3-alpha.4** and the 0.3.0 and 0.4.0 prereleases listed above, a workspace bound through a concrete SSH config alias can explicitly opt into official SSH Environment / exec-host. The header shows the active backend and lets you switch back. The default is dsh-remote. Official sandbox failures never fall back to plugin SSH. See [coexistence requirements and limits](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md#official-ssh-environment-coexistence).
- Files access the remote host directly; mirrors sync on demand. Drafts live in page memory and can be lost after a crash or forced exit.
- The plugin does not host extensions. Only connect to trusted hosts. The agent runs commands as your configured SSH user.

## Documentation and community

[Full tool and configuration reference](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md) · [Troubleshooting](https://github.com/flymysql/dsh-remote/blob/main/docs/troubleshooting.en.md) · [Self-update recovery](https://github.com/flymysql/dsh-remote/blob/main/docs/self-heal.md) · [Upgrade guide](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) · [Changelog](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)

[Homepage](https://flymysql.github.io/dsh-remote/) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Report an issue](https://github.com/flymysql/dsh-remote/issues) · [Contributing](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md) · [Contributors and credits](#contributors-and-credits)

Maintained by [@flymysql](https://github.com/flymysql) and the community · [MIT](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)

### Contributors and credits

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

<details>
<summary>Contribution highlights and earlier contributors</summary>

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
[@zhz1667](https://github.com/zhz1667) (#43) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi) (per-session SSH pool fix)

> The wall updates with releases; a well-written issue report, a repro, or a root-cause lead
> is worth as much as a patch — about half of this repo's fixes started as a clear issue.

</details>
