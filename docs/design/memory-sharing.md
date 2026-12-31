# dsh-remote 跨会话 / 跨工作区 / 跨机器记忆共享 — 设计

> 状态：已实现（P0–P3 全部落地：memory-store / memory-sync / 5 个 rw_memory_* 工具 / 召回注入 / git 同步 / SFTP peer 同步，见 CHANGELOG「Unreleased」）。实现与本文的差异：新增了第 5 个工具 `rw_memory_peer`（peer 同步的手动入口，设计里只描述了自动拉回，实现改为显式工具更可控）。

## 1. 目标与非目标

**目标**

1. **跨会话**：一次任务沉淀的结论（偏好、坑、方案、环境事实）在下次会话——无论本地还是远程工作区——开箱可召回。
2. **跨工作区**：同一项目在本地 mirror、远端机器 A、远端机器 B 上打开时，看到同一份项目记忆。
3. **跨机器**：在机器 A 上工作学到的"这台机器的"事实（构建命令、路径怪癖）在重新连上时自动回来；在任意机器上学到的"项目的"事实全局共享。

**非目标（刻意）**

- 不引入向量库 / embedding 服务——dsh-remote 是开源离线可用插件，召回用词法打分（tags + 关键词 + recency），够用且零依赖。语义检索可作为可插拔后端留给以后。
- 不做服务端常驻进程、不开新端口——一切同步复用现有 SSH pool / SFTP 通道。
- 不替代 `AGENTS.md`（项目静态指令）——记忆是**追加式经验流**，AGENTS.md 是**权威规则**，两者注入路径分开。

## 2. 核心洞察：hub 模型

dsh-remote 的拓扑里，**本地机器永远运行 harness**，远程机器只是被 SSH 操控的工作区（`web-attach` 反向场景除外）。所以：

- "跨远程机器共享" 在默认拓扑下 = **本地一个 hub，所有会话共用**。机器 A 和机器 B 上的会话本来就都经过本地插件，天然共享 hub，不需要任何同步协议。
- 只有两种情况需要真正的同步：
  - **多台本地主机**（公司电脑 + 家里电脑）→ hub 自身用 **git 远端**同步；
  - **远端自治 agent**（`web-attach` 在远端跑了独立 DSH 实例）→ 用 **SFTP peer 同步**把 hub 推/拉到远端 `~/.dsh/memory/`。

```
┌─ 本地 harness (dsh-remote 插件) ──────────────────────────┐
│  hub: ~/.dsh/remote-memory/            ← 唯一读写入口     │
│   ├─ global/*.md        全局记忆                          │
│   ├─ projects/<pid>/*.md 项目记忆（跨机器共享的主体）       │
│   └─ machines/<mid>/*.md 机器记忆（host/user/port/alias）  │
│                                                           │
│  rw_memory_write/search/list ──► memory-store (纯逻辑)     │
│  会话开始: recall 注入 top-N ──► instructions-dynamic      │
│  agent/disposed: 摘要建议写入 ──► memory-digest            │
└────────────┬──────────────────────────────┬───────────────┘
             │ SSH pool (机器A/B/C 会话)      │ git remote (opt-in)
             ▼                               ▼
     （默认无需同步，hub 已共享）      多台本地主机共享同一 hub
             │
             ▼ (opt-in, web-attach 场景)
     SFTP peer sync → 远端 ~/.dsh/memory/（union merge，无冲突）
```

## 3. 数据模型

### 3.1 记忆条目（一个 Markdown 文件一条，追加式不可变）

```markdown
---
id: 20260930-a1b2c3
scope: project            # global | project | machine
project: myproj           # scope=project 时必填（见 §3.2）
machine: alias:build238   # scope=machine 时必填（复用 sameMirrorMachine 身份）
tags: [build, gcc-mismatch]
origin:                   # 写入来源，审计与去重用
  agent: dsh
  session: <sessionId>
  host: build238          # 写入时所在机器（project 条目也记录，便于追溯）
  path: /root/work/myproj
created: 2026-09-30T10:00:00Z
supersedes: 20260801-xx   # 可选：取代旧条目（软链，不做物理删除）
---

这台机器 gcc 是 13.2，编译 kvstore 需先 `scl enable devtoolset-11 bash`，否则链接报 ...
```

设计要点：

- **一条一文件、追加式、不可变**——并发写永不冲突；git 合并 = 文件并集；"更新" = 新条目 + `supersedes` 链（召回时旧条目降权/隐藏）。与 `registry.js` 一样走临时文件 + `rename()` 原子写盘。
- 文件名 `<YYYYMMDD-hhmmss>-<rand>.md`，同一秒并发不碰撞；id 即文件名去后缀。
- 大小上限单条 16KB、单 scope 目录 2000 条（沿用 `remote-skills.js` 的 MAX 常量风格），超限时 `rw_memory_list` 提示清理。

### 3.2 项目身份（跨机器的关键，也是唯一难点）

远端路径、机器 host 都不稳定，跨机器共享需要一个**机器无关的项目 ID**，解析顺序：

1. **显式声明**：workspace 根下 `.dsh-memory/project.json`（`{"project": "myproj"}`）——用户可编辑、随 mirror 同步、跨机器自动一致；一次声明全局生效。
2. **git remote 归一化**：无声明时读 workspace 的 git remote URL，归一化（去协议/用户名/`.git`）取 `host/owner/repo`；同一仓库多台机器克隆天然同 ID。
3. **临时范围**。无法确认项目来源时，新条目使用当前 SSH 工作区标识，区分主机、别名、账号、端口和工作区路径。会话召回、搜索和列表可离线读取同一范围。旧版仅按路径命名的池不会自动导入。

本地镜像可缓存稳定项目标识。新增项目声明或识别出 Git 来源后，原临时池独立保留，请核实条目归属再手动转移。更正条目会追加文件。每个池最多 2,000 个条目文件，满池后请先备份，检查各同步副本，再将不再需要的文件移出记忆库。

### 3.3 机器身份

直接复用 `mirror-paths.js` 的 `sameMirrorMachine()`（host/user/port/alias，alias 优先——`rw_connect` 重绑定改地址后记忆仍跟随机器）。

## 4. 访问面（Agent / 用户）

### 4.1 新工具（`lib/main.js` 的 defineTool，rw_* 命名）

| 工具 | 参数 | 行为 |
|---|---|---|
| `rw_memory_write` | `content`, `scope` (global/project/machine), `tags[]`, `project?` | 写一条。**写前过 secret 红线检查**（§6）；project 条目自动带上当前 workspace 解析的 project ID |
| `rw_memory_search` | `query`, `scope?`, `limit?` | 词法打分召回：tag 精确命中 > 关键词命中 > recency；默认 project+global 两池合并，远程会话额外注入 machine 池 top-3 |
| `rw_memory_list` | `scope?`, `--limit/--offset` | 浏览/审计（对应 ctx-memory 的 list 心智） |
| `rw_memory_export` | `target: workspace` | 把 project 记忆渲染成 `.dsh/MEMORY.md` 写进 workspace——随 mirror/git 同步，是"便携导出"而非存储本体 |

### 4.2 自动召回（会话开始）

扩展 `instructions-dynamic.js` 已有的 `REMOTE_INSTRUCTIONS_KIND` 注入管线：workspace 绑定完成时（`rw_pick_workspace` / mirror 恢复），拉取 project + machine 池 top-N（默认 5 条，config 可调），渲染成一个紧凑上下文块随指令注入。**best-effort**：hub 读失败绝不阻塞 pick，与现有注入的容错哲学一致。

### 4.3 自动沉淀（会话结束）

`ctx.on('agent/disposed')` 已有先例（local-tool-restrictions 就挂在上面）。但**不自动写**——dispose 时机拿不到任务摘要，自动写只会产生噪音。做法：

- dispose 时若该会话曾用过 `rw_memory_search` 或执行过 ≥N 次远程命令，则在**下一条用户消息前注入一条提示**（复用动态注入通道）："本次会话有可沉淀结论？建议 rw_memory_write 或由我起草，你确认。"
- 由模型起草、用户确认后写入——与 ctx-memory 的"写入需用户确认"原则一致。

## 5. 同步（三期，全部 opt-in）

| 期 | 场景 | 机制 | 冲突处理 |
|---|---|---|---|
| P0 | 默认 | 无同步。hub 本地即共享 | N/A |
| P1 | 多台本地主机 | hub 即 git 仓库，`config.memory.gitRemote` 配置后，写操作后异步 `pull --rebase && push`（复用本地 git，不依赖远端机器装 git） | 追加式不可变 → 合并恒为 union，rebase 无冲突 |
| P2 | 远端自治 agent（web-attach） | SFTP 把 hub 打包（tar 流）推到远端 `~/.dsh/memory/`，远端会话结束拉回；复用 `pool.sftp`，频率限制 + 版本向量（每目录一个 `manifest.json` 记 mtime/hash 清单）做增量 | 双端各自追加 → union；`manifest` 不一致字段以条目文件为准 |

P1 优先于 P2：个人多机场景远多于远端自治 agent。

## 6. 安全与红线（沿插件既有硬约束）

- **secret 检查**：write 前用模式库扫内容（password/token/-----BEGIN/private key/cookie/Authorization 等，可配 `memory.denyPatterns`）；命中即拒绝并提示脱敏后重写。写入条目永远是明文 markdown，红线必须前置。
- **machine 池不出本地**：scope=machine 的条目默认不进 P1/P2 同步（机器事实含内网拓扑）；`config.memory.syncMachineScope: false` 默认。
- hub 目录 `0700`、条目 `0600`，与 `registry.js` 的权限处理一致。
- 写操作进 `audit.js` 审计流（谁/哪个会话/写了什么 id）。
- 移除/清理：`rw_memory_list` 展示 id，物理删除只提供 CLI/HTTP 路由（人执行，不给模型工具），模型侧只能 `supersedes`。

## 7. 代码落点

| 文件 | 职责 |
|---|---|
| `lib/memory-store.js` | 纯逻辑：条目 frontmatter 解析/序列化、原子写盘、打分检索、project ID 解析（git remote 归一化）、红线扫描。**无 IO 依赖以外的任何 dsh 服务，可单测** |
| `lib/memory-sync.js` | P1 git 同步 + P2 SFTP peer 同步、manifest 增量 |
| `lib/main.js` | 4 个 `rw_memory_*` defineTool；workspace 绑定处挂召回注入；`agent/disposed` 挂沉淀提示 |
| `lib/instructions-dynamic.js` | 加一个 `buildMemoryMessage()`，与 `buildInstructionMessage` 同构（自己的 message kind：`dsh-remote-memory`） |
| `test/memory-store.test.js` 等 | 纯逻辑全覆盖；sync 用 fake-ssh fixture（沿 `test/fixtures` 惯例） |
| `docs/reference.zh.md` | 工具与 config 文档 |

config 形态（`Config` 已有先例）：

```yaml
memory:
  enabled: true
  hubDir: ~/.dsh/remote-memory     # 默认
  gitRemote: ""                    # P1 opt-in
  autoRecall: true
  recallLimit: 5
  syncMachineScope: false          # machine 池不参与同步
  denyPatterns: []                 # 追加式红线
```

## 8. 分期

- **P0（跨会话）**：memory-store + 3 个工具 + 召回注入。纯本地，无网络，风险最低，一周内可交付。
- **P1（跨工作区→跨机器默认形态）**：project ID 解析 + meta 缓存 + export。同一 hub 下任意机器/工作区共享即达成。
- **P2（多本地主机）**：git 同步。
- **P3（远端自治）**：SFTP peer 同步 + manifest。

## 9. 与本机 ctx-memory 的关系

本机已有腾讯内部 ctx-longmemory 封装（ctx-memory skill：REST/tRPC、group_token、QPM 限流）。dsh-remote 是开源插件，不能依赖内部服务，但 `memory-store.js` 的检索/写入接口设计成**可替换后端**（`config.memory.backend: file | custom`），内部用户可以写一个 ctx-longmemory 后端适配器放进私有 fork/skill，与 CodeBuddy/Cursor 共享同一团队记忆池；开源主干只带 file 后端。
