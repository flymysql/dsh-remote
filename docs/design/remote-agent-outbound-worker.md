# M2.2 Outbound Worker（Git-as-Queue + Git Ref CAS）设计说明

> 关联：[remote-headless-agents.md](./remote-headless-agents.md)（M2.2）

## 1. 形态与设计共识

对标 Devin Outposts、copilotd 与 Droid Computers 的工程共识：
- **控制侧（本地 / 任意客户端）**只做「出计划（`plan` → `queue_submit`）、收回执（`queue_status`）」；
- **执行侧（NAT 后主机 / 云端按需机 / 持久开发机）**运行纯出站 `scripts/remote-agent-worker.mjs`（默认 30s 轮询，支持 `--once`），全程零入站端口；
- **本地关机、断网或切换网络均不影响任务认领与执行**。

## 2. 四个关键决策

1. **传输选 Git-as-queue（不引入常驻队列服务）**：
   - 零新增服务端基础设施，守住仓库「不引入常驻服务 / 不暴露入站端口」红线；
   - 使用独立 orphan 队列分支 `refs/heads/dsh-agent-queue`（或独立队列仓库），不污染代码主历史；
   - Git 历史天然构成不可篡改审计日志，并与现有 `memory hub git-sync` 同构；文件化协议让传输层未来可平滑扩展 HTTP 实时通道（Phase 2）；明确不做反向隧道。
2. **原子认领用 Git ref CAS（`refs/cas/claims/<planId>`）**：
   - Worker 构造空树 commit（commit message 携带 `{ planId, workerId, cwd, claimedAt, leaseUntil }`），以**非强制** `git push origin <sha>:refs/cas/claims/<planId>` 抢推；
   - Git 原生保证首个成功者胜出，其余并发竞争者因 `non-fast-forward` 落败回队，无需任何服务端协调逻辑；
   - 心跳不刷高频 commit，认领续期搭 `TASK.md` checkpoint 便车。
3. **凭据红线更严（Phase 1 禁止 `inherit` 入队）**：
   - 由于队列文件落盘在 Git 仓库中，**任何密钥绝不得入队**；
   - 控制侧 `queue_submit` 与执行侧 `validateQueueEnvelope` 双重强校验：`provider.source !== 'inherit'`、无任何 `apiKey` 字段、且 `prompt` 经 `secret-scan` 扫描无疑似密钥；违规立即拒收（`QUEUE_INHERIT_FORBIDDEN` / `QUEUE_SECRET_FORBIDDEN` / `QUEUE_SECRET_DETECTED`）。
   - `remote-own` 或远端预配置模型完全不受影响。
4. **最大程度复用既有原语**：
   - 完整复用单次授权 `plan` 状态机（`digest` / `promptDigest` / `TARGET_CHANGED` / 10 分钟 TTL）、`monitor.py` 托管、driver 注册表、`verify` / `measure` / `watch_fix`、`TASK.md` 协议、Waiting-on-you 收件箱与 `distill_memory`；
   - 净新增仅三部分：队列协议（`lib/engine/core/remote-agent-queue.js`）、worker 运行时与 CLI（`lib/engine/core/remote-agent-worker.js`、`scripts/remote-agent-worker.mjs`）、以及 `queue_submit` / `queue_status` 两个 action。

## 3. 安全边界

- **队列仓库即不受信任数据面**：worker 将 `plans/<planId>.json` 严格当作数据解析，必须通过 schema、`digest`、`sha256(prompt) === promptDigest`、过期检查与 `provider.source !== 'inherit'` 才允许认领与执行；仓库被污染最坏结果是拒收/失败，不会执行篡改内容。
- **最小权限鉴权**：推荐为 worker 配置仅授予队列仓库读写权限的 Deploy Key（或细粒度 token）。
- **持久化 Worker 身份**：`resolvePersistentWorkerId()` 将 `workerId` 持久化在 `~/.dsh-remote-worker/worker-id`（或通过 `--worker-id` 显式指定），重启保持同身份；挂起/恢复最小要求为同 `cwd` + 持久卷。
- **全部 8 条既有红线沿用**：argv-only、stdin prompt、无入站端口、全链路 secret-scan、单次授权、`--approval-policy never`、特权 CI 批准门、worktree 隔离。
