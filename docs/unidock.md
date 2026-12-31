# Unidock — Cross-Agent Remote Workbench, Portable Bundles & Shared Team Sessions

**Bring your own agents. Keep your environments, workflows, and knowledge.**

`unidock` is the standalone, host-neutral CLI and stdio MCP server built on the `dsh-remote` remote engine (`MIT` licensed, zero DeepSeek Harness dependencies). It lets **DSH, Codex, Claude Code, Cursor, and OpenCode** share the same remote environments, portable Agent Bundles, and real-time collaborative team sessions.

---

## 1. Quick Start

```bash
npm install -g unidock

# Verify local environment and $UNIDOCK_HOME
unidock doctor

# Generate a starter unidock.yaml in your project
unidock init

# Review the changes for one editor
unidock setup codex --dry-run

# Open the local task board on 127.0.0.1
unidock ui --open
```

If the preview looks right, run `unidock setup codex --apply`. The other supported setup targets are `claude`, `cursor`, `opencode` and `all`. Review the changes for each editor you intend to configure.

### Upgrading to Unidock 0.4.1

For a global install, run `npm install -g unidock@0.4.1` and check `unidock --version`. Restart any MCP servers and live boards using that installation. Existing 0.4.0 SSH receipts remain readable in the same Unidock home. Use `unidock recipe-list` to find a task before checking it by ID. Reading a receipt does not submit the task again.

- Windows team dispatch starts supported Node launchers directly, preserving multiline instructions and quoted arguments. For an unsupported batch wrapper, point the agent's binary override at its native executable or npm Node launcher.
- The CLI, MCP server and board check the worker output for sensitive content before selecting the requested log tail. A withheld tail carries `logTailRedacted: true`. Treat the underlying local log as private.
- Open the local board at the URL printed by `unidock ui`. It checks the loopback host and port and rejects mismatched browser origins on both reads and cancellations.
- SSH preflight separates client options from the destination explicitly. The shared task monitor respects zero limits for either the beginning or end of a log.

### Cancelling existing runs

When another process calls `unidock team cancel SESSION RUN`, the owner of the run receives a cancellation request. A response of `cancelling` means the request is pending. Use `team runs SESSION --run RUN --json` to check the outcome. On POSIX the supervisor signals the worker's process group and checks for remaining processes. On Windows it controls the direct child. Check independently detached workers separately.

If the result is `unconfirmed`, check the worker before starting another run. For work started by an older supervisor, cancel in the original host. A new CLI does not send signals to a PID read from an older run file.

### DSH integration

dsh-remote 2.9.1 looks for Unidock 0.4.1 or later. When no compatible installation is available and automatic installation is enabled, the plugin installs or updates a private copy under `$UNIDOCK_HOME/runtime` with npm lifecycle scripts disabled. The default home is `~/.unidock`. Global executables, user-managed links and editor configurations stay in place. Upgrade external CLI installations separately, including those used by editor MCP servers.

Set `DSH_REMOTE_AUTO_UNIDOCK=0` in the DSH host environment before starting it, or set `autoInstallUnidock: false` in the plugin configuration to disable automatic installation. Existing CLIs remain usable. An unavailable registry does not block the team board or dispatch through an installed agent driver. In workspace-write mode, dispatch requires a local workspace mirror and the resolved working directory must stay inside it. The external CLI runs locally under its own permissions.

---

## 2. Portable Agent Environment Bundles (`pack` → `inspect` → `bind` → `run`)

Just like Docker packages application runtimes, **Unidock Agent Bundles (`.ubundle`)** package declarative, reviewable, secret-free Agent environments:

- **Included (whitelisted)**: `unidock.yaml` (runtime/toolchain/Docker image digest contract), project-level Skills, Instructions, Runbooks, curated project knowledge, logical MCP requirements, declarative `argv` recipes, verification expectations, and SHA-256 `manifest.json`.
- **Automatically excluded (hard redlines)**: SSH private keys, passwords, API tokens, `.env`, personal memories, chat transcripts, private RFC1918 IPs, internal hostnames, personal absolute paths, and host-specific dynamic shell skills.

```bash
# 1. Zero-write validation & secret/topology redline scan
unidock pack --dry-run

# 2. Build a deterministic, content-addressed .ubundle directory
unidock pack --out ./dist/payment-api.ubundle

# 3. Verify integrity, digest, required slots, and DSH/Codex/Claude compatibility matrix
unidock inspect ./dist/payment-api.ubundle

# 4. Bind local target & credential providers (stored privately in ~/.unidock/bindings/, never raw secrets)
unidock bind payment-api --transport local --target local-dev --source /path/to/payment-api --slot developer:local:me

# 5. Run 7-step verify → preflight → slot resolve → isolated host context activation
unidock run ./dist/payment-api.ubundle --agent codex
```

The `run` command checks the bundle and prepares the selected agent context. Use `--recipe ID` to review the plan. Local execution requires `--confirm-recipe`. Docker and the MCP tool `bundle_run_plan` only support preflight.

### SSH host recipes

Use a trusted SSH alias with a known host key and a POSIX host with the project already present. The CLI does not copy your checkout. Review that checkout separately. The digest covers the bundle, agent, target, resolved peer and recipe, including its arguments and expected exit code. It does not cover files already on the server.

```bash
unidock run ./dist/payment-api.ubundle --target dev --source /srv/payment-api --recipe test --plan-ssh
# Review the account, server address, physical path, argv, digest and expected exit.
# To cancel, stop here. To proceed within ten minutes, substitute the displayed ID.
unidock run ./dist/payment-api.ubundle --target dev --source /srv/payment-api --recipe test --confirm-recipe --ssh-plan ID
unidock recipe-status ID --json
```

The confirmation repeats preflight and checks the peer and directory again at dispatch. Each plan allows one submission. A foreground SSH recipe runs as the remote user with a fixed system PATH, LC_ALL=C and no interactive input. Foreground recipes expecting 125, 126 or 127 require Python 3 on the remote host. These codes can also come from a launcher. If a direct launch fails, the CLI reports FAILED with a null exit code and `launchFailed: true`. For an explicit `sh -c` recipe, the program being checked is the shell. Recipes with their own credential slots are unsupported. SSH agent forwarding is disabled. Treat commands such as `sh -c` as code and review them in full.

`recipe-status` reads the local receipt in `$UNIDOCK_HOME/recipe-plans` without contacting the server. Foreground receipts contain the plan digest, expiry and outcome. They omit command output. `TARGET_CHANGED` means the final peer check prevented execution. `UNCONFIRMED` covers an active submission, a lost reply or a five-minute client timeout. The remote process may still be running. Inspect the remote worktree before making a new plan. Reusing the same ID never resubmits the command.

### Background tasks and recovery

For a recoverable run, add `--background` at **both** review and confirmation. The remote host needs Python 3.9 or later. The plan ID also serves as the remote task ID. A successful submission means the remote supervisor accepted the command. Check the final exit code separately.

```bash
unidock run ./dist/payment-api.ubundle --target dev --source /srv/payment-api --recipe test --background --artifact build/report.txt --plan-ssh
unidock run ./dist/payment-api.ubundle --target dev --source /srv/payment-api --recipe test --background --artifact build/report.txt --confirm-recipe --ssh-plan ID
unidock recipe-status ID --remote --json
unidock recipe-status ID --remote --tail
unidock recipe-status ID --remote --out ./report.txt
# Only when you intend to stop the task
unidock recipe-status ID --remote --cancel
```

Use the original local Unidock home and the same SSH alias. The private plan stores the target, resolved peer and checkout fingerprint. Remote checks verify the user, server, physical directory, filesystem identity and Git branch when available. A different target blocks access. Restore the original target to recheck. The status command never submits a job. After a lost reply or expired heartbeat, treat `UNCONFIRMED` as unresolved. A cancellation request can return `STOPPING`. Poll again before starting another run.

Background tasks time out after one hour. The Studio supervisor retains the first 1 KiB and last 32 KiB of output in the remote account's private `~/.dsh-remote-studio` directory. Avoid commands that print secrets. Only `--tail` requests log text, with detected credentials suppressed. The local receipt omits output and records the last confirmed state, including RUNNING and STOPPING. This is an offline snapshot. Use `--remote` to refresh it. A lost launch reply can leave the receipt UNCONFIRMED until the first successful query.

An optional artifact must be a relative file path supplied at review and confirmation. Each component starts with a letter, digit or underscore and can also contain dots and hyphens. After completion the CLI can read the current file (up to 1 MiB), report its SHA-256 and save it with `--out` to a new local file. It refuses symlinks in the remote path and will not overwrite a local file. The remote file can change after the task finishes. If the local write fails, the CLI exits with code 6. The JSON error includes the filesystem code, remote task outcome and artifact metadata. Retry `recipe-status ID --remote --out FILE` with a new file in a writable directory. No new submission is needed.

### Recover a task from Studio

In the parent session, select the worktree in the file tree, open **Review worktree sessions** and choose **Find SSH tasks**. Full access is required. Use the same Unidock home, SSH alias (or host if no alias is configured) and absolute checkout path. The list uses the peer identity from the last worktree refresh. It does not probe tasks. Only an explicit refresh, log, download or confirmed cancellation contacts the task host. A changed peer or checkout blocks remote actions. Downloads use the current declared file (up to 1 MiB) and verify its digest.

### Recover a lost task ID

Run `unidock recipe-list` in the same Unidock home you used to submit the task. It reads only local receipts for background SSH plans that were claimed for dispatch. It never connects to SSH or retries a command. A claim alone does not guarantee the remote command started.

```sh
unidock recipe-list --target dev --source /srv/payment-api --since 2026-01-01 --json
unidock recipe-list --status running --limit 10 --offset 10
unidock recipe-status ID --remote
```

Target alias and remote path must match exactly. Results are sorted by plan creation time, newest first. The inclusive date starts at midnight UTC. Each page defaults to 25 entries (1–100). JSON includes the total matches before pagination and a separate count of unreadable or invalid records. Times are Unix milliseconds. Older records may have a null recipe ID or observation time. The status is the last saved observation and can be stale. Check the target before explicitly refreshing a single ID.

### Exit Codes (`pack` / `inspect` / `run`)

| Code | Meaning |
| --- | --- |
| `0` | The command completed. A `run` plan can still report `BLOCKED`. |
| `1` | An SSH plan was blocked, a recipe failed verification, or a run with `--confirm-recipe` was blocked from executing. |
| `2` | Schema or CLI argument error |
| `3` | Sensitive content or portable policy violation |
| `4` | Integrity / digest / manifest check failed |
| `5` | Unsupported bundle version or feature |
| `6` | Filesystem read/write error |

For automation, use `unidock run ./dist/payment-api.ubundle --dry-run --json` and check the top-level `status` field even when the command exits with `0`.

- `READY` means the runtime and required bindings passed preflight.
- `READY_WITH_LIMITATIONS` means some capabilities are unavailable. Check `slots` and `disabledRecipes` before choosing a recipe.
- `BLOCKED` means Unidock skipped activation and execution. Check `preflight` and `slots` for missing requirements.

A dry run only reviews the plan, even with `--confirm-recipe`. To verify an execution, look for both `recipe.confirmed: true` and `recipe.verified: true`. The latter checks the actual exit code against the expected code in the bundle.

---

## 3. Multi-Agent Shared Team Sessions (`col_*`)

Multiple heterogeneous agents (**DSH**, **Codex**, **Claude Code**, **Cursor**, **OpenCode**) can join a single file-backed shared session under `$UNIDOCK_HOME/sessions/` and collaborate like an engineering team:

- **Member roster**: each agent joins with `agentId`, `host`, `role` (`coordinator`, `backend`, `reviewer`, etc.), and `worktree`.
- **Task board & dependencies**: upstream `dependsOn` tasks must complete before downstream tasks can be claimed.
- **Path ownership conflict guard (`CLAIM_CONFLICT`)**: two agents working on the **same worktree** cannot claim overlapping file/directory paths; isolated Git worktrees work concurrently without false conflicts.
- **Shared `@mention` message board & scoped handoffs**: all posts pass secret redline scanning; task handoffs carry explicit TTLs and scoped read/inspect capabilities.

```bash
# Create a shared team session from CLI (or let the lead agent do it automatically)
unidock team create --title "Implement payment cache" --workspace ws_1234567890abcdef12345678 --agent dsh-lead --host dsh --role coordinator

# Detect installed local agent CLIs (Codex, Claude Code, OpenCode, Gemini)
unidock team drivers

# Automatically wake up and drive a sibling agent without switching windows
unidock team dispatch <col_id> --host codex --agent codex-rev --role reviewer --task <task_id> --prompt "Review cache invalidation edge cases"

# Monitor runs or launch the live minimalist browser board
unidock team runs <col_id>
unidock ui --open
```

### Exposed stdio MCP Tools (`unidock mcp`)

- **Bundle & Handoffs**: `bundle_inspect`, `bundle_run_plan`, `handoff_list`, `task_status`, `task_log_tail`
- **Multi-Agent Team & Auto-Dispatch**: `team_list`, `team_status`, `team_create`, `team_join`, `team_drivers`, `team_dispatch`, `team_dispatch_status`, `team_dispatch_cancel`, `team_task_create`, `team_task_claim`, `team_task_update`, `team_handoff`, `team_post`, `team_inbox`
- **Proactive Lead-Agent Awareness**: On MCP `initialize` (and inside DSH's remote system prompt), Unidock automatically detects installed sibling CLIs and instructs the lead agent to briefly offer multi-agent collaboration once on complex multi-part tasks — zero manual setup or window-switching.

> **Security boundary**: `unidock mcp` intentionally does **not** expose arbitrary remote shell execution. Task handoffs are time-limited, revocable, target-revision-pinned, and secret-redline-filtered.

---

## 4. License

MIT open source. Contributions and workflow feedback are welcome in [GitHub Discussions](https://github.com/flymysql/dsh-remote/discussions).
