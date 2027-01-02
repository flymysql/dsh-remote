# dsh-remote 远端离线无头子 Agent 托管（Remote Headless Agents）— 设计 RFC

> 状态：RFC #737（PR 1 #738 已合入；PR 2 #741 与 PR 3 #740 已按多轮对标评审收敛）。

## 1. 背景与目标

当前 `dsh-remote` 的默认拓扑是「本机运行 DSH Agent 大脑 + SSH 把工具调用发到远端执行」：

- 对于**确定性命令 / 脚本 / 构建任务**，现有的 Studio / Unidock 监控进程（`lib/studio/monitor.py` + `lib/studio/jobs.py` + `lib/engine/core/ssh-job.js`）已经支持脱离 SSH 会话在远端后台持续运行，并在断线或关机后「找回 SSH 后台任务」。
- 但对于**多轮自主 AI 任务**（需要根据编译报错/测试结果持续调用 LLM 思考、改代码、重跑验证），一旦本地电脑关机或休眠，本地 DSH 进程退出，多轮循环便会中断。

**目标**

1. **关机不中断**：将多轮自主任务委派给远端机器上运行的无头 Coding Agent，由远端 `monitor.py` 脱离 SSH 会话托管；本地电脑关机/断网后任务继续运行，开机连上后可通过离线回执与远端 `list` 找回、按 `since` 增量同步，并在「Waiting-on-you」待办队列集中处理需人拍板的阻塞项。
2. **Task / Session 分离 + 软终态**：把「任务意图（Task）」与「执行尝试（Session）」拆成两层，引入 8 态任务状态机（`queued` / `in_progress` / `waiting_for_user` / `completed` / `failed` / `idle` / `timed_out` / `cancelled`）与 `waiting_for_user` 软终态（未批准动作或待人拍板点不粗暴算失败，而是零成本暂停待人工决策）。
3. **模型 Provider 继承、用户指定与高低搭配策略（严格显式选入）**：
   - **默认零凭据外发（`remote-own`）**：默认绝不外发本机 API Key；仅传 `model`/`protocol` 时也保持 `remote-own`，不会静默携带本机密钥。
   - **显式继承本机 DSH 配置（`inherit` / `auto` + `allowInherit: true`）**：当用户显式开启 `allowInherit: true` 时，直接从本机 DSH 当前会话 `agent.model.current()` + 环境变量 + `$DSH_HOME/.env` 提取 `{ protocol, model, baseURL, apiKey }`（含自定义模型网关），通过一次性 `0600` 注入下发；API Key 绝不暴露为 LLM 工具参数，也不会进入会话日志或回执。
   - **用户指定远端模型**：可通过远端自有配置或 UI/HTTP 路由的 `taskProvider` 为远端单独指定不同模型或网关（例如本机用 DeepSeek，远端指定其他模型）。
   - **高低搭配策略（`tierPolicy`）**：在 Provider 与计划摘要中预留 `tierPolicy: { strategy: 'single' | 'high-low', selectedTier: 'high' | 'low', high, low }`，支持后续与 DSH 官方高低搭配策略无缝对接。
4. **验收三元组 + 单次授权计划 + 记忆沉淀**：复用 `ssh-recipe.js` 的单次授权计划状态机，在 launch consent 固化 `acceptance[]` / `verify` / `measurements[]` 三元组（不采信主 Agent 自述）；验收完成后一键提炼为 `rw_memory_*` 共享记忆。

**非目标（刻意）**

- 不在远端部署新的常驻公网 HTTP/WebSocket 服务或暴露任何入站端口（坚持「纯出站 SSH、不暴露宿主」模型）。
- 不把远端无头 Agent 的私有会话格式强行合并进本地 DSH 主会话；开机后通过 `since` 增量回执、typed `artifacts[]`、结构化 Walkthrough 与工作树 `git diff` 衔接。
- 不在未获用户显式授权的情况下自动把本机 API Key 下发到远端机器。

## 2. 总体架构

```
┌─ 本地 dsh-remote ──────────────────────────────────────────────────┐
│  lib/engine/core/remote-agent-driver.js   可插拔 Driver 注册表     │
│  lib/engine/core/remote-agent-provider.js 三层 Provider 解析与映射 │
│  lib/engine/core/remote-agent-plan.js     单次授权计划 + 离线回执  │
│  lib/engine/core/remote-agent-job.js      probe/launch/list/steer  │
│  lib/routes-remote-agents.js + rw_remote_agent 工具                │
└───────────────────────────────┬────────────────────────────────────┘
                                │ SSH (仅在派发 / 找回 / steer / 修订时连接)
                                ▼
┌─ 远端 POSIX 主机（本地关机后独立存活）─────────────────────────────┐
│  共享工作区作用域: state_for("remote-agents")                      │
│  monitor.py (detached supervisor = 心跳与状态事实源)               │
│    ├─ state.json (唯一事实源) + control-queue.jsonl (tool 边界 steer)│
│    ├─ exit 100 计划性 checkpoint 重启 (有界重放)                   │
│    ├─ 0700 任务私有目录 + 0600 一次性 models.json (finally & 巡检清)│
│    ├─ 持续 drain stdout 防背压 + 分层超时 (idle 600s / hard 3600s) │
│    └─ 子进程: dsh --profile headless / pi (独立 worktree)          │
└────────────────────────────────────────────────────────────────────┘
```

## 3. 核心设计

### 3.1 Task / Session 分离与 8 态状态机

- **Task（意图层）**：由单次授权计划（`planId`）唯一标识，携带 `sessionCount`、typed `artifacts[]`（如 `{ type: 'diff' | 'walkthrough' | 'verify' | 'proof' | 'pr', ... }`）、验收三元组（`acceptance[]` / `verify` / `measurements[]`），支持按 `since` 时间戳增量拉取。
- **Session（执行尝试层）**：每次 `launch` 或 `revise` 对应同一 Task 下的一次执行尝试（`sessionCount += 1`），历史不可变。
- **8 态与软终态**：`queued` / `in_progress` / `waiting_for_user`（软终态：存在 `blocked` 动作或待人决策，零成本挂起并汇入 Waiting-on-you 收件箱）/ `completed` / `failed` / `idle` / `timed_out`（区分 `idle` / `hard`）/ `cancelled`。

### 3.2 审批时机、单次授权计划与验收三元组

1. **审批只在派发时发生**：复用 `ssh-recipe.js` 状态机（SHA-256 内容指纹 + 10 分钟有效期 + 目标机器/目录锁定 + 派发前先落 `UNCONFIRMED` 回执防重复派发）。launch consent 一次性覆盖任务内容、权限档、审批策略（恒定 `--approval-policy never`）、分层超时、显式 `addDirs`、provider 模式，以及 **验收三元组**：
   - `acceptance[]`：人类可读验收标准；
   - `verify`：可执行检查配方（通过 `action="verify"` 在远端独立重跑，不采信主 Agent 自述，并将结果作为 `{ type: 'verify' }` artifact 追加进回执）；
   - `measurements[]`：量化指标声明（通过 `action="measure"` 独立重跑命令，解析数值与 baseline 对比记录 drift 与容差，结果作为 `{ type: 'measurements' }` artifact 追加进回执）。
2. **运行中监督（不打断的 Steer）**：`monitor.py` 在 `0700` 任务目录维护 `control-queue.jsonl`，本地可在断线前或运行中投递追加指令/授权，由无头 Agent 在下一次工具调用边界消费，不打断当前动作。
3. **双模式修订闭环（`revise`）**：
   - `mode: "resume"`（原地保守续写）：携带 `--session-id` 并强制重传 `--permission-mode`、`--approval-policy never` 与 `addDirs`；
   - `mode: "handoff"`（改向 / 验收失败）：开新任务目录，prompt 引用旧任务的事件日志与 diff，历史不可变、新线程聚焦。
4. **知识沉淀回写记忆枢纽**：验收后调用 `distill_memory` 将结构化 Walkthrough 写入现有的 `rw_memory_*` 枢纽（append-only + `supersedes` + `project`/`machine`/`global` 三池 + 写前凭据扫描 + Git 同步）。

### 3.3 生命周期工程（`monitor.py`）

- **`state.json` 唯一事实源**：`monitor.py` 同步维护 `state.json`（状态、心跳、重启次数、控制队列游标、终态与 `timeoutReason`），并与现有 `progress` 兼容。
- **计划性 checkpoint 重启（exit 100）**：当子进程以约定退出码 `100` 退出且未超重启上限（默认 3 次）时，`monitor.py` 自动记录 checkpoint 并在同工作区重放启动（适用于长任务分段提交后优雅重启）。
- **持续排空 stdout 防背压**：`monitor.py` 通过 `selectors` 持续 drain stdout，防止 Pi/DSH 大量 JSONL 输出造成管道背压死锁。
- **真终态判定**：`dsh-headless` 要求 `exitCode === 0` 且 `final.reason.kind === 'completed'`；`pi` 仅把 `agent_settled` 视为真终态（`agent_end` 后仍可能有 retry/compaction）。

### 3.4 云端自托管形态（纯出站 + 挂起/唤醒语义）

参照 Devin Outposts、Droid Computers 与 copilotd 的工程实践：
- **纯出站、零入站**：远端主机作为「持久开发环境」（保留依赖、工具链与 `remote-own` 登录态），客户端断开不停止远端 `monitor.py`；
- **挂起 ≠ 终止**：当任务进入 `waiting_for_user` 软终态时零成本暂停，不消耗 Token；客户端重连即按 `since` 触发状态同步与唤醒，通过 `revise`（`resume` 或 `handoff`）继续推进。

## 4. 持久红线（8 条，任何阶段不得回退）

1. **零凭据外发缺省 + `allowInherit` 显式选入**：默认 `providerMode='remote-own'`、`allowInherit === true` 显式选入；未授权时绝不读取或外发本机密钥，API Key 绝不暴露为模型工具参数。
2. **argv-only + stdin prompt**：所有子进程启动严格数组 `argv`（禁用 shell 拼接），prompt 与凭据仅经 stdin / `0600` 临时文件传递，正常/异常退出在 `finally` 清理并由 `jobs.py` 巡检清扫 `SIGKILL` 残留。
3. **无入站端口**：坚持纯出站 SSH / 出站 worker 拉取，不在远端暴露任何监听公网的入站服务。
4. **secret-scan 全链路**：归一摘要、重放日志、Walkthrough、`verify` 输出与 `distill_memory` 写盘前均先经 `secret-scan` 脱敏再截断。
5. **单次授权**：计划携带 SHA-256 `digest` + `promptDigest` + 10 分钟 TTL + 目标机器/目录锁定 + 派发前原子 `claim` 落 `UNCONFIRMED` 回执。
6. **无人值守审批恒 `never`**：审批只在派发时发生，运行期恒为 `--approval-policy never`，未批准动作立即拒绝并记为 `blocked` 事件进入 `WAITING_FOR_USER`，绝不挂起等待。
7. **特权 CI 批准门**：由离线 Agent 推送的分支/PR 默认**不得自动触发持有生产 secrets 的特权 CI 工作流**，必须经人工审核批准后放行；任何自愈/watch 循环严禁绕过此限制。
8. **worktree 隔离 + diff 验收**：任务在独立 worktree 中执行，`--add-dir` 默认关闭、仅任务级显式授权；验收以真实 `git diff` + 独立 `verify` 输出为准。

**明确不做（反模式清单）**
- 不引入中心化 relay（吸取 vibe-kanban 关停教训）；
- 不在运行期挂起等待人工实时审批；
- 不强行合并远端无头 Agent 的私有会话格式到本地 DSH 主会话；
- 不提供默认全访问（always-approve）无头模式。

## 5. 完整演进路线图

> 排序理由：M1 排最前，是因为 watch-and-fix / 通知 / 增量镜像直接决定「无人任务敢不敢真的无人」，是其余一切的价值放大器；M2 紧跟其后回应云端自托管目标场景；M3 协议扩展可与 M2 并行，因为新 driver 接入不影响已稳定的核心。

### M0 — 合并前（P0，✅ 已全部合入 `main`）
- **✅ 0.1 合并主干**：PR #738（1/3）、PR #741（2/3，含 `pi` `models.json` `$DSH_REMOTE_AGENT_API_KEY` 修复）与 PR #740（3/3）均已合入 `main`。
- **✅ 0.2 `pi` `revise(resume)` 接线**：自动记录并在修订时携带前任务 `sessionDir`（支持从离线回执 `planId` 或 `resumeFromJobId` 自动解析）。
- **✅ 0.3 用户文档补齐**：在中英文参考文档补齐 `rw_remote_agent` 全部 action 与单次授权 consent 闭环流程图。
- **✅ 0.4 实用补位（PR #742 已合入）**：单选/多选远端无头子 Agent 安装器（默认 `dsh-headless`，支持版本锁定与设置页可视化安装）。

### M1 — 可见性与验收闭环（第一优先，✅ 6/6 已全部完成）
- **✅ 1.1 增量镜像**：`status(sync: true)` / `GET ?sync=1` 复用现有冲突感知 `syncTree` 基础设施（`force: false`，绝不覆盖本地修改），查询进度时即可增量拉取远端 worktree 改动到本地 mirror（对标 Amp `amp sync`）。
- **✅ 1.2 Evolving `TASK.md` checklist + checkpoint commit**：写端协议注入 + 读端 `remoteAgentStatusScript` 回读 `TASK.md` → `parseTaskChecklist` → 工具/路由/UI 展示 `X/Y` 进度（PR #743）。
- **✅ 1.3 完成通知**：脱敏通知载荷 `buildCompletionNotification` + 去重 `onCompletionNotification` 投递 hook（PR #743）。
- **✅ 1.4 `watch-and-fix`**：`action="watch_fix"` 有界修复循环，默认关闭（`repairLimit = 0`），显式开启后在 `verifyOk === false` / `measurementsOk === false` 时派发 `revise(handoff)`、记录 `{ type: 'repair-round' }` artifact 并受 `repairLimit` 上限约束（对标 Copilot Agent Merge）。
- **✅ 1.5 `measurements` 执行器**：`action="measure"` 独立重跑量化声明脚本、脱敏优先于取数、计算 baseline drift 与容差判定并入回执（PR #743）。
- **✅ 1.6 特权 CI 门**：已成文写入红线 #7 与 `buildRepairHandoffPrompt` 提示词红线——agent 触发的带 secrets 工作流一律批准才跑，自愈循环严禁绕过。

### M2 — 会话恢复与云端自托管
- **✅ 2.1 恢复语义清单**：在 `remote-agent-driver.js` 为每个内置 driver 声明结构化 `resumeSemantics` 并经 `listRemoteAgentDrivers()` 暴露：
  - `dsh-headless`（锚点 `--session-id`）：**保留**对话历史/工具上下文/工作区文件；**不保留**审批策略/权限档/`--add-dir`/临时凭据；resume **必须重传** `--approval-policy never`、`--permission-mode`、`--add-dir`。
  - `pi`（锚点 `--session-dir`）：**保留**任务会话目录转录与工作区文件；**不保留**临时 `models.json`/凭据环境变量/进程态；resume **必须重传** `--session-dir <prior>`、`--provider`、`--model`。
- **2.2 outbound worker 模型**：NAT 后主机出站拉取认领队列（原子 claim、持久 worker 身份、`suspended ≠ 终止`、恢复同 cwd + 持久卷）（对标 Devin Outposts、copilotd）。
- **✅ 2.3 持久开发环境**：新增 `remote-agent-env.js` 与 `action="env_prepare"`，支持声明式 `setupSteps` 幂等预检/准备（`checkOnly` 或执行后复验）、全链路 `secret-scan` 脱敏，以及确定性环境指纹（OS/arch/node/python3/git/branch/HEAD + `fingerprintSha256`）写入 `{ type: 'env-fingerprint' }` 首事件/回执 artifact（对标 Droid Computers）。
- **2.4 append-only 事件 journal**：远端落盘带轮转上限的 JSONL 事件日志，补齐 head/tail 各 256KB 的中段丢失（对标 Codex rollout、OpenHands）。

### M3 — 互操作与协议（可与 M2 并行）
- **3.1 OTel `gen_ai.*` 词表对齐**：归一事件对齐 OTel GenAI 语义约定，直接接入现成 Grafana / 告警巡检栈。
- **3.2 新 driver**：接入 `codex exec`、`claude -p --output-format stream-json --resume`、`opencode`、`gemini`。
- **3.3 RPC 双向通道**：`pi --mode rpc` / `droid stream-jsonrpc`，将 steer 从约定队列文件升级为协议级双向通道。
- **3.4 `spawn` / `wait` / `result` 原语**：独立 verifier 在干净环境执行验收。

### M4 — 知识沉淀与复用
- **4.1 Playbook 模板化**：将已验证 plan 固化为可命名 dispatch 模板，模板即预授权范围（对标 Devin Playbooks）。
- **4.2 定时派发**：接入 DSH schedule 系统，支持夜间长任务与周期巡检（对标 goose schedule）。
- **4.3 Wiki 化沉淀**：`distill_memory` 条目附来源锚点，定期汇总为项目知识库（对标 Devin Wiki）。

### Phase 3 — 生态与深化
- **5.1 多机并行编排 + 聚合看板**（对标 Cursor 2.0、vibe-kanban）。
- **5.2 Egress 白名单 / 凭据 broker**：云端自托管必配（对标 Antigravity network secrets）。
- **5.3 Workspace Trust**：远端仓库自身配置/hooks 的信任分级。
- **5.4 成本护栏**：per-task token / cost 上限执行策略。
- **5.5 重构任务的差分验证**（对标 Amp shadow systems）。
- **5.6 声明式预授权规则文件**（对标 Codex `.rules` / execpolicy）。
