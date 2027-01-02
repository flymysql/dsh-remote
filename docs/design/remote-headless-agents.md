# dsh-remote 远端离线无头子 Agent 托管（Remote Headless Agents）— 设计 RFC

> 状态：RFC #737（PR 1–3 实现中，已吸收评审意见）。

## 1. 背景与目标

当前 `dsh-remote` 的默认拓扑是「本机运行 DSH Agent 大脑 + SSH 把工具调用发到远端执行」：

- 对于**确定性命令 / 脚本 / 构建任务**，现有的 Studio / Unidock 监控进程（`lib/studio/monitor.py` + `lib/studio/jobs.py` + `lib/engine/core/ssh-job.js`）已经支持脱离 SSH 会话在远端后台持续运行，并在断线或关机后「找回 SSH 后台任务」。
- 但对于**多轮自主 AI 任务**（需要根据编译报错/测试结果持续调用 LLM 思考、改代码、重跑验证），一旦本地电脑关机或休眠，本地 DSH 进程退出，多轮循环便会中断。

**目标**

1. **关机不中断**：将多轮自主任务委派给远端机器上运行的无头 Coding Agent，由远端 `monitor.py` 脱离 SSH 会话托管；本地电脑关机/断网后任务继续运行，开机连上后可通过统一 `list` 发现任务、找回结构化 Walkthrough 验收回执与代码改动，并支持带 `--session-id` 的 `revise` 修订闭环。
2. **可插拔多无头 Agent 抽象**：参考 `lib/engine/collab/dispatch.js` 的可插拔 driver 模式，定义统一的 `RemoteAgentDriver` 接口。Phase 1 优先支持 **`dsh-headless`**（`dsh --profile headless --json --approval-policy never`）和 **`pi`**（earendil-works，文档见 https://docs.earendil.com/pi/latest/json ），后续平滑扩展 `codex`、`claude`、`opencode`、`gemini` 等。
3. **灵活的 Provider 配置与继承**：默认 `remote-own`（零凭据外发），也支持任务级覆盖（`task`）或显式授权继承本机 Agent Provider（`inherit`）。
4. **复用现有安全与工程底座**：复用现有 `monitor.py` 心跳/持续排空 stdout 防背压/分层超时/取消/脱敏日志、Git worktree 隔离与差异验收，不引入新的运行时依赖，不开放任何入站端口。

**非目标（刻意）**

- 不在远端部署新的常驻 HTTP/WebSocket 服务或暴露任何公网端口（坚持「只向外连、不暴露宿主」模型）。
- 不把远端无头 Agent 的私有会话格式强行合并进本地 DSH 主会话；开机后通过 `list` 发现、结构化 Walkthrough 回执与工作树 `git diff` 衔接。
- 不在未获用户显式授权的情况下自动把本机 API Key 下发到远端机器。

## 2. 总体架构

```
┌─ 本地 dsh-remote ──────────────────────────────────────────────────┐
│  lib/engine/core/remote-agent-driver.js   可插拔 Driver 注册表     │
│    ├─ dsh-headless  (dsh --profile headless --json                 │
│    │                 --approval-policy never [--add-dir ...])      │
│    └─ pi            (pi -p --mode json --session-dir <task>/session)│
│  lib/engine/core/remote-agent-provider.js 三层 Provider 解析与映射 │
│  lib/engine/core/remote-agent-job.js      probe/launch/list/status │
└───────────────────────────────┬────────────────────────────────────┘
                                │ SSH (仅在派发 / 找回 / 修订 / 取消时连接)
                                ▼
┌─ 远端 POSIX 主机（本地关机后独立存活）─────────────────────────────┐
│  共享工作区作用域: state_for("remote-agents")（重启可 list 找回）  │
│  monitor.py (detached supervisor, 持续 drain stdout 防背压,        │
│              分层超时: idleTimeout 600s + 硬超时 3600s/上限 86400s)│
│    ├─ 0700 任务私有目录 + 0600 一次性 models.json（finally & 巡检清）│
│    └─ 子进程: dsh --profile headless / pi（运行在指定 worktree）   │
│         └─ stdout NDJSON/JSONL → 四态 outcome + Walkthrough + usage│
└────────────────────────────────────────────────────────────────────┘
```

## 3. 核心抽象与协议细节

### 3.1 Phase 1 两个内置 Driver

| 维度 | `dsh-headless` | `pi`（earendil-works） |
|---|---|---|
| **启动 argv** | `['dsh', '--profile', 'headless', '--json', '--permission-mode', <p>, '--approval-policy', 'never', ...addDirs, ...sessionId, '-']` | `['pi', '-p', '--mode', 'json', ...provider/model, '--session-dir', '<taskDir>/session']` |
| **审批语义** | 恒定 `--approval-policy never`（含 `--session-id` 修订恢复），绝不挂起等待交互审批 | 无人值守非交互模式，未批准动作记录为 `blocked` |
| **worktree 授权** | 显式任务级 `addDirs`（默认关闭，因 `--add-dir` 会暴露 `.git` hooks/config 元数据） | 运行在指定 `cwd` |
| **前置就绪探测** | 检查 `dsh --version` 与启动环境 / `<cwd>/.env` / `$DSH_HOME/.env` | 检查 `pi --version` 与 `pi auth check --json`（exit 0/1/2 = ready/not_ready/invalid） |
| **继承本机 Provider** | 注入一次性 env（`DEEPSEEK_API_KEY` / `OPENAI_API_KEY` 等） | 标准内置 provider 注入 env；自定义 `baseURL` 在 `0700` 任务目录生成 `0600` 的 `pi-agent/models.json`（使用 `"apiKey": "$DSH_REMOTE_AGENT_API_KEY"` 环境插值） |
| **真终态判定** | `exitCode === 0` 且 `final.reason.kind === 'completed'` | `agent_settled`（`agent_end` 后仍可能有 retry/compaction，不视为终态） |

### 3.2 四态终态语义与结构化 Walkthrough

所有运行结果归一为明确终态（避免脚本只看 exit code 误判）：

- `completed`：`exitCode === 0`、已收到终态事件、无被拒绝动作；
- `completed-with-blocked`：`exitCode === 0`、已收到终态事件，但存在被策略拒绝的动作（记入 `blockedCount` / `blockedActions`）；
- `timed-out`：区分 `timeoutReason: 'idle' | 'hard'`；
- `crashed`：非零退出、错误事件、或退出 0 但未正常 settle。

`parseRemoteAgentJobResult` 输出结构化 `walkthrough`（`outcome` / `summary` / `filesTouched` / `toolCalls` / `blockedCount` / `blockedActions` / `exitCode` / `timeoutReason` / `usage`），并在重放路径经过 `secret-scan` 截断前脱敏。

### 3.3 审批时机、单次授权计划（复用 `ssh-recipe.js` 状态机）与记忆沉淀

- **单次授权计划（`lib/engine/core/remote-agent-plan.js`）**：复用 `ssh-recipe.js` 的「`plan`（SHA-256 内容指纹 + 10 分钟有效期 + 目标机器/目录锁定）→ 审查 → 单次原子放行（派发前先落 `UNCONFIRMED` 回执，防丢包重复派发）→ 回执状态机（`RUNNING` / `COMPLETED` / `COMPLETED_WITH_BLOCKED` / `TIMED_OUT` / `CANCELLED` / `FAILED` / `UNCONFIRMED` / `TARGET_CHANGED`）→ 离线枚举 `listRemoteAgentPlans`」。
- **审批只在派发时发生**：launch consent 一次性覆盖任务内容、权限档、审批策略（恒为 `never`）、分层超时、工作区与 provider 模式；运行期子 Agent 的待批动作一律按策略拒绝并记为 `blocked`，绝不挂起。
- **修订闭环**：开机 Review 差异后，可通过显式 `revise` action 携带 `sessionId`（自动重复显式 `--permission-mode`、`--approval-policy never` 与 `addDirs`）在同工作树发起下一轮修订。
- **知识沉淀回写记忆枢纽**：验收完成后，可直接调用 `distill_memory` 将结构化 Walkthrough 提炼为一条追加式 Markdown 记忆，写入现有的 `rw_memory_*` 枢纽（自动过写前凭据扫描、支持 `project`/`machine`/`global` 三池与 Git 同步，零新增存储）。

## 4. 安全与无人值守边界

1. **凭据不进 argv / meta / 回执**：API Key 仅通过 `monitor.py` stdin 注入内存环境或 `0600` 临时文件；正常/异常退出在 `finally` 清理，且 `jobs.py` 在每次 `jobs`/`log` 查询时顺带清扫因 `SIGKILL` 残留的过期 `pi-agent/` 目录。
2. **持续排空 stdout 防背压**：`monitor.py` 通过 `selectors` 持续 drain 子进程 stdout 到有界缓冲，避免 Pi/DSH 大量 JSONL 输出触发管道背压卡死子进程。
3. **分层超时**：默认 `idleTimeout = 600s`（10 分钟无输出软超时）+ `timeout = 3600s`（1 小时默认硬超时，上限 `86400s` / 24 小时）。
4. **Workspace Trust / Prompt 注入风险提示**：`remote-own` 模式下远端无头 Agent 会读取远端仓库内的配置与上下文文件，对不可信仓库存在 prompt 注入或仓库钩子执行风险；派发前应确保目标仓库可信，并在独立 Git worktree 中运行。

## 5. 分阶段实施计划（Small, Focused PRs）

- **PR 1（#738，已合入）**：设计文档 + `remote-agent-driver.js` + `remote-agent-provider.js` + 单元测试。
- **PR 2（#741）**：`monitor.py` / `jobs.py` / `remote-agent-job.js` 离线托管、`$DSH_REMOTE_AGENT_API_KEY` 修复、`--approval-policy never`、`--add-dir`、共享 `remote-agents` scope 发现、分层超时、SIGKILL 凭据巡检清扫、`agent_settled` 与四态 Walkthrough 回执。
- **PR 3（#740）**：`rw_remote_agent` 工具与 `/dsh-remote/remote-agents` 路由（含 `drivers` / `probe` / `launch` / `list` / `status` / `revise` / `cancel`）与契约测试。
