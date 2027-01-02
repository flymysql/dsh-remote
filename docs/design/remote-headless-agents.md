# dsh-remote 远端离线无头子 Agent 托管（Remote Headless Agents）— 设计 RFC

> 状态：RFC 草案（待与维护者对齐边界后分 PR 实现）。

## 1. 背景与目标

当前 `dsh-remote` 的默认拓扑是「本机运行 DSH Agent 大脑 + SSH 把工具调用发到远端执行」：

- 对于**确定性命令 / 脚本 / 构建任务**，现有的 Studio / Unidock 监控进程（`lib/studio/monitor.py` + `lib/studio/jobs.py` + `lib/engine/core/ssh-job.js`）已经支持脱离 SSH 会话在远端后台持续运行，并在断线或关机后「找回 SSH 后台任务」。
- 但对于**多轮自主 AI 任务**（需要根据编译报错/测试结果持续调用 LLM 思考、改代码、重跑验证），一旦本地电脑关机或休眠，本地 DSH 进程退出，多轮循环便会中断。

**目标**

1. **关机不中断**：将多轮自主任务委派给远端机器上运行的无头 Coding Agent，由远端 `monitor.py` 脱离 SSH 会话托管；本地电脑关机/断网后任务继续运行，开机连上后可找回状态、结构化日志与代码改动。
2. **可插拔多无头 Agent 抽象**：参考 `lib/engine/collab/dispatch.js` 的可插拔 driver 模式，定义统一的 `RemoteAgentDriver` 接口。Phase 1 优先支持 **`dsh-headless`**（`dsh --profile headless`）和 **`pi`**（`@mariozechner/pi-coding-agent`），后续平滑扩展 `codex`、`claude`、`opencode`、`gemini` 等。
3. **灵活的 Provider 配置与继承**：允许远端无头 Agent 使用自己的 Provider 配置（默认，零凭据外发），也支持在任务级覆盖或显式继承本机 Agent 的 Provider 配置。
4. **复用现有安全与工程底座**：复用现有 `monitor.py` 心跳/硬超时/取消/脱敏日志、Git worktree 隔离与差异验收，不引入新的运行时依赖，不开放任何入站端口。

**非目标（刻意）**

- 不在远端部署新的常驻 HTTP/WebSocket 服务或暴露任何公网端口（坚持「只向外连、不暴露宿主」模型）。
- 不把远端无头 Agent 的私有会话格式强行合并进本地 DSH 主会话；开机后通过回执、统一事件摘要与工作树 `git diff` 衔接。
- 不在未获用户显式授权的情况下自动把本机 API Key 下发到远端机器。

## 2. 总体架构

复用仓库现有的两块成熟能力——`dispatch.js` 的无头 Agent Driver 抽象与 `studio/monitor.py` + `ssh-job.js` 的远端离线任务生命周期：

```
┌─ 本地 dsh-remote ──────────────────────────────────────────────────┐
│  lib/engine/core/remote-agent-driver.js   可插拔 Driver 注册表     │
│    ├─ dsh-headless  (dsh --profile headless --json)                │
│    └─ pi            (pi -p --mode json)                            │
│  lib/engine/core/remote-agent-provider.js 三层 Provider 解析与映射 │
│  lib/engine/core/ssh-job.js               远端启动 / 查状态 / 取消 │
└───────────────────────────────┬────────────────────────────────────┘
                                │ SSH (仅在派发 / 找回 / 取消时连接)
                                ▼
┌─ 远端 POSIX 主机（本地关机后独立存活）─────────────────────────────┐
│  monitor.py (detached supervisor, 硬超时 + 心跳 + 脱敏日志)        │
│    ├─ 0700 任务私有目录 + 0600 一次性 env/models.json（启动后清理）│
│    └─ 子进程: dsh --profile headless / pi（运行在指定 worktree）   │
│         └─ stdout NDJSON/JSONL → 归一事件 + 退出码 + 产物/git diff │
└────────────────────────────────────────────────────────────────────┘
```

## 3. 核心抽象设计

### 3.1 `RemoteAgentDriver`（`lib/engine/core/remote-agent-driver.js`）

零 DSH Host 依赖的纯逻辑注册表，每个 driver 实现统一契约：

| 方法 | 职责 |
|---|---|
| `id` / `label` | 稳定标识（如 `dsh-headless`、`pi`）与展示名 |
| `probeCommand()` | 远端只读探测命令（检查二进制存在性与版本，不产生副作用） |
| `buildLaunchSpec({ task, cwd, sessionDir, permissionMode, providerEnv, providerFiles })` | 返回严格 `argv` 数组（**禁止通过 shell 拼接**）、`stdin`（承载 prompt，避免超长和引号转义问题）、注入的环境变量及可选临时配置文件 |
| `parseEvent(line)` | 将 driver 原生 NDJSON/JSONL 归一为 `{ kind, timestamp, tool, summary, file, usage }`，供开机后「AI 工作记录」展示 |
| `supportedProtocols` | 声明该 driver 支持的 Provider 协议族（如 `['deepseek', 'openai', 'anthropic', 'google']`），用于 `inherit` 模式下的预检拦截 |

### 3.2 Phase 1 两个内置 Driver

| 维度 | `dsh-headless` | `pi`（`@mariozechner/pi-coding-agent`） |
|---|---|---|
| **启动 argv** | `['dsh', '--profile', 'headless', '--json', ...opts, '-']`（prompt 经 stdin 传入） | `['pi', '-p', '--mode', 'json', '--session-dir', '<taskDir>/session', ...opts]`（prompt 经 stdin/文件传入） |
| **远端自有 Provider** | 沿用远端 `$DSH_HOME/.env` / `<cwd>/.env` / 启动环境（忽略 GUI 密钥库） | 沿用远端 `~/.pi/agent/models.json` 与已有环境变量 |
| **继承本机 Provider** | 注入一次性 `0600` env 文件（如 `DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`OPENAI_BASE_URL` 等） | 标准内置 provider 注入对应 env；自定义 `baseURL` 时在任务私有目录生成一次性 `0600` 的 `PI_CODING_AGENT_DIR/models.json`（同时设置 `PI_SKIP_VERSION_CHECK=1`、`PI_TELEMETRY=0`） |
| **结构化事件流** | `--json` NDJSON 事件 | `--mode json` JSONL 事件 |

### 3.3 三层 Provider 解析（`lib/engine/core/remote-agent-provider.js`）

按优先级从高到低解析，缺省策略坚持「零凭据外发」：

1. **`task`（任务级覆盖）**：本次派发显式指定 provider profile 或 model（例如夜间长任务指定更低成本模型）。
2. **`remote-own`（默认）**：完全使用远端无头 Agent 自身已配置的 Provider，本机不传递任何 API Key。
3. **`inherit`（显式继承本机 Agent Provider）**：仅当用户对当前任务或受信任主机显式开启时，从本机 DSH 当前会话读取 `{ protocol, baseURL, model, apiKey }` 并映射为目标 driver 所需格式；若目标 driver 不支持该协议族，在派发前预检阶段直接报错拒绝，避免远端启动后才失败。

## 4. 安全与无人值守边界

1. **凭据不进 argv / meta / 回执**：
   - API Key 严禁出现在命令行参数（防 `ps` 泄露）、`.dsh-remote-meta.json` 或本地任务回执中。
   - `inherit` 模式下由 `monitor.py` 在 `0700` 任务私有目录写入 `0600` 一次性 env/config 文件，注入子进程环境后立即 `unlink`（对于需读取 `models.json` 的场景在子进程启动读取后及 `finally` 退出路径中强制删除）。
   - 所有日志输出继续经过 `secret-scan.js` 脱敏与大小上限截断。
2. **工作区隔离**：
   - 无人值守任务默认推荐/限定在独立 Git worktree 或独立分支运行，不直接修改用户主工作区；开机后通过现有工作树差异视图 Review 再合并。
3. **硬超时与失控兜底**：
   - `monitor.py` 外层强制执行最大耗时上限（例如默认 30–60 分钟，可配置上限），超时自动终止进程组并记录 `timed-out` 状态，防止死循环持续消耗 Token。
4. **严格无 shell 拼接**：
   - 沿用 `dispatch.js` 与 `jobs.py` 的红线，子进程启动全部采用 `argv` 数组直传，绝不经过 `/bin/sh -c` 拼接 prompt 或路径。

## 5. 分阶段实施计划（Small, Focused PRs）

遵循 `CONTRIBUTING.md`「One logical change per PR」原则，拆分为 3 个独立 PR：

- **PR 1（纯核心模块 + 离线单测）**：新增 `lib/engine/core/remote-agent-driver.js`（`dsh-headless` / `pi`）与 `lib/engine/core/remote-agent-provider.js`（三层 Provider 解析、协议校验与脱敏边界），补齐完整单元测试，零运行时依赖。
- **PR 2（远端离线托管与凭据清理）**：扩展 `lib/studio/monitor.py` / `jobs.py` / `lib/engine/core/ssh-job.js`，支持脱离 SSH 启动无头 Agent、一次性 `0600` 凭据注入与清理、开机找回状态与归一事件流。
- **PR 3（工具 / 路由 / UI 接入）**：接入 `rw_*` 工具与 `/dsh-remote/*` 路由（同步登记 `routes-matrix.test.js`），并在「AI 工作记录」与工作树差异面板中支持状态查看与验收。
