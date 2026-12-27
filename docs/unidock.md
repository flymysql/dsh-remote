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

# Configure Codex, Claude Code, Cursor, OpenCode, or all detected hosts (preview first)
unidock setup all --dry-run
unidock setup all --apply

# Open the zero-form minimalist live board in your browser (loopback 127.0.0.1)
unidock ui --open
```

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

### Exit Codes (`pack` / `inspect` / `run`)

| Code | Meaning |
| --- | --- |
| `0` | Passed / Ready |
| `2` | Schema or CLI argument error |
| `3` | Sensitive content or portable policy violation |
| `4` | Integrity / digest / manifest check failed |
| `5` | Unsupported bundle version or feature |
| `6` | Filesystem read/write error |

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
