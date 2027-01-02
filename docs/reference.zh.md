[返回首页](../README.md) · [English reference](./reference.en.md)

# dsh-remote 详细参考

工具、配置、远程界面、TUI、排障与贡献者资料保留在本页。日常操作请先看[首页](../README.md)。

[工具与功能](#功能) · [配置](#配置) · [排障](#常见问题--排查) · [兼容性](#dsh-版本兼容性)

[English](https://github.com/flymysql/dsh-remote/blob/main/README.md) · **中文**

---

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

由 [@flymysql](https://github.com/flymysql) 维护 · [主页](https://flymysql.github.io/dsh-remote/) · [用量统计](https://flymysql.github.io/dsh-remote/stats/) · [博客](https://gitpull.cn) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [Issue](https://github.com/flymysql/dsh-remote/issues) · [English](https://github.com/flymysql/dsh-remote/blob/main/README.md)

![dsh-remote —— 把任意 SSH 机器变成真正的 DSH 工作区](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/cover.png)

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的远程工作助手。**

维护多台 SSH 机器，然后在「选择工作区」时选一个**远程工作区**（或**本地工作区**），Agent 就能在不离开 harness 的情况下直接操作——列文件、读代码、在远程主机上跑构建/命令，并把远程目录镜像成一个真实的本地工作区对象。

DSH 的 Web 界面刻意只监听 `127.0.0.1`（CLI 为安全拒绝 `--host 0.0.0.0`）。本插件反过来：**由你主动连出**到你维护的机器，选一个工作区，然后通过 DSH 原生的工作区 + 文件流来工作——**不改动 `dsh-workspace` 核心**。

反过来也成立：**你可以把远端那台机器的 DSH 网页界面，当成本机浏览器里的一个页面打开**——同样不需要在远端开放任何端口（详见 [在本地打开远程机器上的 DSH 界面](#在本地打开远程机器上的-dsh-界面)）。远端 dsh 需要你先装好（插件不再代装）。

## 1.0 工作区体验

最近远程项目可直接搜索并打开；文件树保留会话上下文，文件以原生标签页查看和编辑。Agent 的远程命令展示实际退出码、耗时和编译诊断，点击诊断可打开远程文件对应行。文件支持查找、换行、Markdown 预览和保存快捷键，重新打开会读取 Agent 的最新修改。

未保存草稿保存在当前页面内存，离开页面前会提醒；浏览器崩溃或强制退出仍可能丢失。文件栏直接访问远端；镜像通过 `rw_sync` / `rw_push` 按需同步，或显式启用 autoPush。同步完成表示该次操作的结果，不保证之后两端持续相等。

新界面以 DSH Web 0.2.x 为主要验收目标；DSH 0.2.2 要求 Node.js ≥24.9。旧宿主缺少扩展接口时使用现有回退路径。插件不托管扩展。Git 面板仅供检查改动，写操作前请在终端核对目录。

## 界面预览

**Agent 编译诊断与远程源码定位** —— 查看实际退出码和错误，点击诊断进入远程文件对应行：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-agent.png" alt="Agent 远程编译错误、退出码与源码行定位" width="1000"/>

**文件查看与查找** —— 行号、语法高亮、匹配跳转和自动换行：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-file.png" alt="远程文件中的查找、匹配计数、换行和高亮" width="620"/>

**原生远程终端** —— 明确启动 remote ssh，进入当前会话的远程目录：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-terminal.png" alt="DSH 原生远程终端实际输入与命令输出" width="1000"/>

**主机设置** —— 按需检测连通性与耗时，配置和工作区操作分开：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="远程主机设置：独立连接检测与耗时，编辑和删除主机，无全局当前主机或目录选择" width="1000"/>

## 功能

![1.0 核心能力：最近项目、文件、Agent 结果、远程终端、镜像同步与恢复](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/features.png)

上图是能力总览；下面只列**上图没说清、但用起来需要知道**的部分。

### 日常开发主路径

Agent diff 兼容性：DSH 0.2.0-rc.2 的 PTC 宿主不持久化 `presentationMeta`，成功编辑仍显示替换片段，不标为完整的已应用 diff。0.2.0 原生调用以及 0.2.1/0.2.2 的原生调用、PTC 支持完整 diff。

- **IDE 模式**：远程会话可切换为左侧文件树、中间原生编辑区、右侧原生会话的布局，支持调整栏宽；窄屏通过文件、编辑器、会话切换。切回普通模式时保留会话、任务和未保存编辑；缺少所需原生接口的宿主会提示返回普通模式。
- **记住侧栏宽度** 在 IDE 模式下拖动两条分隔线，或聚焦分隔线后用左右方向键调整。刷新页面或切换会话后，同一浏览器配置会恢复上次的宽度。双击分隔线或按 Home 可重置该侧。普通模式的右侧栏由 DSH 各标签页共享，请拖动右侧栏左边缘调整。
- **文件与会话一起工作**：原生文件树直接读取当前会话绑定的远端目录，文件在标签页中打开，支持代码高亮、文件内查找、行号定位、编辑和保存；无需先把项目同步到本地镜像。
- **引用代码到对话**：在远程文件编辑器（编辑态或只读代码视图）中选中代码，会浮出「引用到对话」按钮；点击后把所选文本连同文件路径、起止行号和代码围栏作为一条引用加入当前会话的输入框，不自动发送。
- **下载到本机**：文件树行尾按钮、右键菜单和文件标签页的工具栏都能把文件直接保存到运行浏览器的那台机器（`GET /dsh-remote/download`，按 1 MiB 分块流式返回，受 `maxFileBytes` 上限约束）；「下载到本地镜像」仍写到 DSH 主机，本地工作区的下载同样受会话根目录围栏约束。
- **打开本地报告** 在 Windows 上运行 DSH 并连接 POSIX 工作区时，点击会话里的绝对路径（如 `D:/Reports/summary.md` 或 `\\server\share\summary.md`）可用 DSH 查看镜像外的本地文件。报告中的相对图片路径以报告所在目录为准。相对文件链接、镜像内路径和 `/home` 等远端路径仍读取远端文件。连接 Windows 远端时，盘符路径仍表示远端文件。
- **递归搜索远端项目**：搜索文件与目录名称、仅文件、仅目录，或文件内容。输入后立即显示准备状态，默认只保留状态、结果与扫描摘要，可停止和重新搜索；展开「扫描详情」查看目录、文件、耗时与跳过项。结果支持展开目标目录，或打开内容匹配的对应行；默认跳过依赖、构建目录和配置的忽略项，展开「搜索选项」可切换包含忽略目录、区分大小写。达到数量或时间上限会提示部分结果。
- **多 checkout 与提交图（#353）**：Git 页签可切换主仓库、其全部 worktree，以及工作区子目录里的独立克隆；每个 checkout 的工作区/暂存 diff 和提交图都随选择更新，按 common-dir 识别共享对象库。提交图按 parents 计算 lane 并绘制合并边，不依赖镜像中的 `.git`，全程只读，不提交或修改暂存区。
- **IDE 文件树切换 worktree**：文件树顶部提供与 Git 页签同款的 checkout 列表（主仓库、其 worktree 及工作区子目录里的独立克隆）。切换会改变文件树与相对文件链接解析所用的根目录，并在当前页面按会话记住选择；不会改变会话的工作目录、镜像绑定或 `rw_*` 工具的目标。本地工作区只列出仍在工作区根目录内的 checkout。
- **提交历史与单提交详情**：Git 页签在原有「提交图」之外新增「提交历史」视图（提交图仍保留为独立开关，其 lane 布局也一并修正）：按拓扑顺序列出提交并画出连续的 lane（合并与分叉的边正好落在目标节点上，长标题不会再被 SVG 裁掉）。点击某条提交会读取它的作者、时间、消息和相对第一父提交的改动；改动按文件分块显示，带行号、增删行背景高亮、每文件 +/- 统计和宿主语法高亮；父提交可以继续点开，列表可「加载更多」。全部只读。
- **保存时保护已有修改**：远程编辑使用内容 revision/hash 检测外部修改，包括时间戳未变的内容变化，冲突时保留草稿。CRLF 文件保存后保留换行格式；保存期间继续输入、切换文件或会话时，较早请求的响应不会清掉较新的输入。写入先落入相邻临时文件、复核后替换，这是乐观冲突检测，不是跨进程文件锁。
- **看清 Agent 实际改动**：Agent 的远程写入、编辑与追加成功后，在工具卡中展示已应用的 diff、增删行数和路径；大文件、二进制或无法取得基线时说明预览范围。命令卡继续展示实际退出码、构建输出和可点击的编译诊断。
- **回看一轮远程修改（#403）** 在 DSH 0.3.0-rc.3 和 0.3.0-rc.4 上，轮末的「已编辑 N 个远程文件」卡片汇总成功的写入、编辑和追加。展开可查看每次差异，点击文件名可打开该会话的远端文件。同一文件只计一次，增删行数按操作累计。缺少完整差异时会提示统计不完整。宿主没有提供轮末接口或改动记录时，仍可查看原有的工具卡。

DSH 0.2.0-rc.2 的 PTC 子调用不保存展示元数据，编辑卡仅显示请求的替换片段，不标记已应用 diff；已验收的 0.2.0 原生调用及 0.2.1-rc.5 / 0.2.2-rc.1 原生与 PTC 调用支持完整改动展示。
- **目录选择与终端细节**：浏览目录时列表占据弹窗主要区域，固定路径和操作栏，支持键盘进入、返回与取消；640px 高窗口能看到 8 行目录。远程终端以轻量的 DSH 像素鱼欢迎图替代重复的连接说明，随后交给真实 SSH shell。

**远程搜索进度** —— 扫描尚未在文件树展开的目录，并显示实际进度：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-progress.png" alt="远端递归搜索进行中：已扫描目录、文件、耗时与停止操作" width="675"/>

**搜索结果** —— 区分文件和目录，点击进入远端位置：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-results.png" alt="远程工作区递归名称搜索结果，包含嵌套目录和文件" width="675"/>

**远端 Git** 分开显示工作区与已暂存改动。点击差异中的行号可以打开对应源码。

Git 页签可见时，每 15 秒以及窗口重新获得焦点时检查一次。没有变化时保留当前差异和滚动位置。超过 192 KiB 的工作区文件只检查文件元数据。如果修改前后元数据相同，或文件信息不可用，点击**刷新**可以强制重新读取差异。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-git.png" alt="只读远端 Git 改动与工作区 diff" width="675"/>

**远端 SVN 工作副本**（#690） 在 SSH 主机上准备好已有工作副本、`svn` 和 Python 3。在文件树中打开 **远端 Git / SVN 改动**。当前绑定目录只有 SVN 时会自动显示 SVN。两种仓库并存时默认打开 Git，点击 **SVN** 查看绑定目录及其子目录，点击 **Git** 切回。切换不会改变会话绑定或 Git 的 checkout 选择。

面板显示目录修订号、工作副本状态及单文件相对 BASE 的差异。混合版本下目录与文件的修订号可能不同。未跟踪的普通文本文件按新增内容预览。列表最多显示 500 项。二进制、符号链接、目录及超过 96 KiB 的文件或差异不展开。不会递归进入 externals。遇到变更过多时请缩小绑定目录。

仅支持 POSIX SSH 主机。插件使用远端已有的命令行客户端，仅读取本地工作副本，不连接 SVN 仓库服务器，不保存凭据，也不执行检出、更新、提交或还原。

**选择工作目录** —— 浏览列表使用弹窗主要高度，确认后再创建工作区：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="远程工作目录选择器：固定路径和操作栏，紧凑窗口可见八行目录" width="720"/>

其余要点：

- **30 个模型工具**（便于复制/检索）：`rw_studio`, `rw_environment`, `rw_info`、`rw_connect`、`rw_machines`、`rw_pick_workspace`、`rw_list_dir`、`rw_stat`、`rw_read_file`、`rw_write_file`、`rw_edit`、`rw_append`、`rw_mkdir`、`rw_remove`、`rw_move`、`rw_exec`、`rw_search`、`rw_download`、`rw_upload`、`rw_dsh_install`、`rw_sync`、`rw_push`、`rw_forward`、`rw_disconnect`、`rw_memory_write`、`rw_memory_search`、`rw_memory_list`、`rw_memory_export`、`rw_memory_peer`、`rw_remote_agent`。
- **会话列表里区分本地/远程**（`0.8.43+`）—— 远程会话的行首有一个**绿点**，悬停显示 `user@host:port` 与远端路径；打开该会话后，标题栏还会常显一个主机标签（本地会话两者都没有）。判定只看会话 cwd 是否落在 `$DSH_HOME/remote-workspaces/…` 镜像里，所以「保存过但没在用」的机器不会给本地会话打标。
- **远程会话的终端开箱即在远端**（`0.8.75+`）—— 侧栏终端的 shell 菜单里有插件贡献的 **remote ssh**：按 cwd 智能路由（远程镜像 → `ssh` 进远端工作目录；本地会话 → 自动回落本地 shell），在没人占位时它还是**默认 shell**。已保存的密码由本机凭据桥自动应答（`0.8.81+`，含操作系统钥匙串里的），不会再每次开终端都问一遍 `password:`。
- **远程文件预览带行号与语法高亮**（`0.8.86+`）—— 代码文件用宿主自家的 Shiki 引擎着色；AI 回答里的 `文件:行号`（或 `#L行号`）链接点开直接落到那一行并闪烁提示。
- **远程项目技能无需先同步**（issue #120）—— 远程工作区的 `.dsh/skills` 与 `.agents/skills` 会直接进入 DSH 技能目录，支持目录型 `SKILL.md` 和顶层 `.md`，完整正文按需经 SFTP 加载；同名时远端内容优先于本地镜像副本。技能里引用相邻资源时用 `rw_list_dir` / `rw_read_file` 读取。写入、推送、autoPush 会立即失效目录缓存；后台或外部进程的修改由每 5 分钟一次的**只失效、不联网**刷新兜底，不会制造定时 SFTP 流量。普通本地会话仍只使用宿主原有技能目录。
- **跨会话 / 跨工作区 / 跨机器的共享记忆** —— 本地 hub（默认 `$DSH_HOME/remote-memory`，追加式 Markdown 条目）让任意会话沉淀的经验在下次会话开箱可召回：远程会话启动时自动注入该项目/机器的最近记忆，`rw_memory_write` / `rw_memory_search` / `rw_memory_list` 随时可读写。若已声明 `.dsh-memory/project.json` 或识别到相同的 Git 来源，项目记忆可跨机器共享。否则记忆仅在当前 SSH 工作区内可见，可离线检索。旧的路径池需手动核实归属。写入前有凭据红线扫描（记忆会被同步共享，密钥一律拒写）；机器级条目默认不参与同步。可选同步：`memory.gitRemote` 把 hub 变成 git 仓库（多台本地主机共享，条目不可变故合并恒为并集）；`rw_memory_peer` 经 SFTP 与远端自治 agent 的 `~/.dsh/memory` 互推（union 合并）；`rw_memory_export` 把项目记忆导出成工作区里的 `.dsh/MEMORY.md` 便携副本。
- **远端离线无头子 Agent（`rw_remote_agent`）** —— 将多轮自主任务委派给远端 POSIX 主机上的无头 Agent（Phase 1 支持 `dsh-headless` 与 `pi`），由 `monitor.py` 脱离 SSH 会话托管，本地关机后继续运行。默认 `remote-own`（零凭据外发，仅显式传 `allowInherit: true` 才通过一次性 `0600` 注入继承本机 Provider），无人值守审批恒为 `--approval-policy never`。工具支持 17 个 action（对应 `/dsh-remote/remote-agents` 路由的 16 个操作外加 `distill_memory`）：`drivers`、`install`（支持单选或多选远端无头子 Agent 安装/探测，默认 `dsh-headless`）、`probe`、`plan`、`execute_plan`、`list_plans`（离线 + `since` 增量）、`inbox`（离线 Waiting-on-you 待办）、`list`、`steer`（不打断队列）、`verify`（独立重跑验收配方）、`measure`（独立重跑 `measurements` 并记录 drift）、`watch_fix`（按 `repairLimit` 有界自愈循环，默认关闭）、`launch`、`revise`（`resume` 原地续 / `handoff` 新目录）、`status`、`cancel`、`distill_memory`（Walkthrough 经凭据扫描回写共享记忆枢纽）。推荐单次授权派发闭环：`probe` → `plan`（SHA-256 指纹 + 10 分钟有效期）→ 人工审查 → `execute_plan`（强校验 `promptDigest` 与目标主机/目录锁定，先落 `UNCONFIRMED` 回执）→ 重连后 `list_plans` / `inbox` / `status` / `verify` → `revise` 或 `distill_memory`。
- **把远端机器的 DSH 界面挂到本机**（`0.8.36+`）—— 不用在远端开任何端口：插件主动 SSH 连过去，在远端**只监听 `127.0.0.1`** 地起一个 `dsh web`，再把端口经隧道搬回本机的一个 loopback 端口。地址带一次性登录令牌，只在本机这次跳转里用一次。
- **审计日志可以在本机直接打开** —— 面板里预览最近条目，另有「打开日志文件」「在文件夹中显示」直接调用本机程序打开那个日志（日志在运行 DSH 的机器上，浏览器打不开它）。
- **远端跨平台** —— 文件访问走 SFTP 协议层（不依赖 POSIX shell），Linux/macOS/Windows 远端都能列/读/写/搜索/同步。
- **Windows 主机** —— 自动探测平台并定位 Git Bash，命令经 `bash -s` 走 stdin 执行，不受引号/反斜杠转义困扰（`config.shell` 可指定或设 `native` 关闭）；`C:\Users\dev` 与 `/c/Users/dev` 两种写法都接受。
- **长任务异步化** —— `rw_sync`/`rw_push` 传 `async: true` 返回 `taskId`，可查询进度/结果/取消。
- **数据跟随 Harness 根目录** —— 机器清单与镜像在 `$DSH_HOME/remote-workspaces`；0.6 之前的数据首次启动自动迁移。
- **`~/.ssh/config` 是连接四字段的唯一来源**（`0.8.50+`，issue #50）—— 保存机器时把 主机/用户/端口/私钥 写入 `~/.ssh/config` 的受管块（`# dsh-remote: managed` 标记，只动自己的块；你手写的同名 Host 块绝不覆盖，会提示冲突）。之后**改这个文件立即生效**：任何 Host 块点名的主机（含字面 IP），连接都按文件解析（裸 `Host *` 是通用默认，不算点名）；机器记录里的副本只做兜底，插件自己的状态（最近工作区/延迟等）仍存注册表。
- **不改动 `dsh-workspace` 官方代码** —— 全部作为普通插件实现。
- **终端界面（dsh-tui）里也有页面** —— `/dsh-remote` 打开服务器管理页（增删改/连接/浏览远端目录），浏览时按 `w` 把当前目录设为工作区；同样不改 dsh-tui 本体。见下文「在 TUI 里使用」。

## 1.0.1 升级修复

自动更新支持运行中切换模式、立即检查、默认每 30 分钟检查、失败重试与状态提示；磁盘已升级时会尝试切换运行版本。

支持 DSH 0.2.1-rc.5。升级时会替换页面残留的旧样式；“编辑 SSH 配置”直接打开内置编辑器，支持保存、快捷键与外部修改冲突保护。远程会话点击原生“工作区文件”入口，会显示并读取该会话的远程目录；无需先同步到本地镜像。

通过 CLI 更新插件后，请完整重启 DSH Web 并刷新浏览器，使前后端同时切换。设置页会提示仍在运行的旧服务版本。

## 安装

### DSH 版本兼容性

DSH 0.4.0-rc.2 从 dsh-remote 2.6.1 起获得支持。如需回退到 2.6.1，可继续使用 rc.2，但该版本不含 SVN 面板和 #701 切换修复。

**DSH 0.4.0-rc.1、0.4.0-alpha.3 和 0.4.0-alpha.2** 需要 dsh-remote 2.2.1 或明确支持对应宿主的后续版本（[#664](https://github.com/flymysql/dsh-remote/issues/664)）。如果插件市场选中了 2.2.0，请在「添加插件」中输入 `dsh-remote@2.9.2`。Web 用户可在本机运行 `dsh plugin --profile web add --save-exact dsh-remote@2.9.2`。安装后重启 DSH 并刷新页面。对 0.4.0-alpha.1 的支持始于 2.2.0。

2.2.1 适配了 DSH 新的工作区根目录列表。即使工作区包含多个目录，内置文件浏览器也能从对应的远端读取文件。显式指定主机 ID 的请求仍由 DSH 处理。编辑工作区时可以选择远程目录，会话的「环境」栏会显示绑定的 SSH 主机和目录。

**DSH 0.3.0-rc.4 拒绝安装 2.0.0（[#461](https://github.com/flymysql/dsh-remote/issues/461)）**。桌面端打开「插件 → 添加插件」，输入 `dsh-remote@2.9.2`。Web 端运行 `dsh plugin --profile web add --save-exact dsh-remote@2.9.2`。安装后重启 DSH。2.0.1 已支持 rc.4，无需关闭版本检查。

**DSH 0.3.0-rc.3 提示 1.6.11 不兼容（[#453](https://github.com/flymysql/dsh-remote/issues/453)）**。pnpm 默认有 [24 小时的发布等待期](https://pnpm.io/settings/dependency-resolution#minimumreleaseage)。在此期间，只填包名或加 `@latest` 都可能选到旧版。用 `dsh-remote@2` 将范围限定在 2.x，或在「添加插件」的「包名或地址」中指定 `dsh-remote@2.0.0`。`dsh-remote@1.6.12` 也支持 rc.3，但默认开启的插件自动更新可能将其升级到 2.x。若环境严格执行等待期，请等所选版本满足要求后重试，无需关闭兼容性检查。

DSH 在加载前检查版本要求。版本不匹配时会跳过整个插件，设置面板和 `rw_*` 工具都不会出现。日志中会出现类似提示。

```
dsh: skipping profile bundle "dsh-remote": Error: Plugin dsh-remote@… is incompatible …
```

caret 在 `0.x` 上会锁死小版本线（`^0.1.x` 容不下 `0.2.x`，反之亦然），所以自 **0.8.29** 起改为跨线区间。当前旧版本上界为 `<0.2.3-0`，并单独精确支持已验证的 `0.2.3-alpha.4`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-alpha.1`、`0.4.0-alpha.2`、`0.4.0-alpha.3` 和 `0.4.0-rc.1` / `0.4.0-rc.2`，不向未验证的后续 alpha/rc 作承诺。这些版本的 loader 优先读取顶层 `engines.dsh`，普通 npm peer 解析则使用默认 semver 规则。插件已覆盖两种检查。**低于 0.8.29 请在升级 DSH 前先升级本插件**。

### 官方 SSH Environment 共存

默认执行仍是现有的 `rw_*` / dsh-remote，不自动迁移工作区。需要官方后端时：

1. 在同一 Web profile 启用官方执行主机的客户端 bundle（上面列出的 0.3.0 和 0.4.0 预发布版为 `@deepseek-ai/dsh-client-ui-exec-host`，0.2.3-alpha.4 为 `@deepseek-ai/dsh-client-ui-environment`），让工作区所用 SSH config 的具体 `Host` 别名注册为执行主机。普通本地工作区独立使用官方执行主机不需要本插件。
2. 通过**同一个别名**创建 dsh-remote 镜像并在此镜像中打开会话，点击会话头部的「改用官方 SSH」，或调用 `rw_environment(action="official")`。插件先校验别名、官方 handle 与规范化目录，再通过宿主服务记录选择。上述 0.4.0 预发布版使用 `execHostPolicy` 和 `execHosts`，0.3.0 RC 使用 `toolExecHosts`，0.2.3-alpha.4 使用 `toolEnvironments`。字面量连接、无法匹配的目录及 Windows/其他连接类型继续使用原路径。
3. 使用内置 `read` / `write` / `edit` / `grep` / `glob` / `bash` 读取、修改、编译和运行。native schema、PTC SDK 与 dispatch 会隐藏旧 `rw_*`，仅保留独立的 `rw_environment` 状态/切换入口，避免经插件 SSH 绕过官方权限。头部会显示当前后端，点击「切回 dsh-remote」可显式恢复。

文件树、编辑器、Git diff 和终端继续使用原工作区绑定；只有 Agent 工具执行环境改变。远端需 POSIX shell、受支持的 Node（`^24.22.3 || >=26.13.1`）及已信任或固定的 host key。受限模式的 Shell 还需要官方支持的沙箱 runner（Linux 通常为 bubblewrap）；缺失时官方会报错，不会回退到插件 SSH。0.4.0 的共存测试覆盖 alpha.1、alpha.2、alpha.3 和 rc.1，使用相同的 SSH config 别名。

### 官方 Desktop 兼容适配（实验性）

对 [DeepSeek 官方 Desktop](https://github.com/deepseek-ai/deepseek-harness) 的适配（以 `0.1.5-rc.2` Host 协议验证，不修改 Harness 核心）：

- 经 `ctx.connection.fetch` 注册 `/api/dsh-remote/*`，由 Desktop 的 `dsh-app:` 通道承载，不启动 Web Server。
- 经 `sidebarRightTabs` 提供原生「远程文件」入口，不把远端路径传给本地预览器。
- `dsh-better-sidebar` 不再内置；官方 Desktop 用原生右侧栏，不需要它。

已验证 Host 启动、IPC、SSH 只读访问和双机会话路由。macOS arm64 还使用已验签的官方 Desktop 0.4.0-rc.1 与插件 2.3.0，在全新配置中验证 SSH 目录选择、IDE 保存远端文件、打开预览和协作页、查看 Git 状态。桌面端使用本地测试模型，真实模型在 Web 端单独验收。失败和取消交互、其他操作系统的桌面端仍属实验性。Windows 终端分栏拖动问题见 [#503](https://github.com/flymysql/dsh-remote/discussions/503)。

### 已发布的 Web bundle

```bash
dsh plugin --profile web add dsh-remote@2
```

插件只安装并挂载自身。DSH Web 的原生侧栏支持远程文件浏览、编辑和终端；[dsh-better-sidebar](https://www.npmjs.com/package/dsh-better-sidebar) 为可选集成，无需安装即可使用工作区与 Agent 工具。

> **从 0.7.2–0.8.17 升级：** 内嵌侧边栏会消失，旧 profile 里 `id: dsh-remote-sidebar` 的覆盖可以删除。

（或 `npm install dsh-remote`，再在 `cordis.patch.yml` 加 `- id: dsh-remote / name: dsh-remote`。）

## 快速上手

1. **配置主机** —— 设置 → 远程工作区：列出 `~/.ssh/config` 与已保存的主机。打开页面、刷新列表或等待注册表轮询只读取本地配置，不会登录 SSH；需要检查时点击该行的「检测连接」，每次点击只对这台主机执行一次连接测试并显示耗时。检测不选目录、不切换工作区，也不要求先“连接”。点「编辑 SSH 配置」添加 Host 段，再「刷新」；已保存主机的更多菜单可编辑密码、认证方式等配置。
2. **新建远程工作区** —— 从侧栏「添加工作区」进入远程项目选择器，选择主机与远程目录，或直接打开最近项目。确认后创建/复用本地镜像并由宿主打开工作区。每个工作区独立绑定主机，可同时在多台远程主机上工作，设置页没有“当前远程机”。本机项目仍可通过系统文件夹选择或内置目录浏览器打开。
3. **让 Agent 工作** —— 当作普通工作区使用，例如 `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_exec` / `rw_search` / `rw_sync` / `rw_push` / `rw_forward`（完整列表见上文）。

> **Remote context 是 session 级的**：只有当前 session 的工作区是某个远程镜像时，system prompt 才注入「Remote workspace」段落；普通本地 session 不受影响，模型也不会主动调 `rw_*`。

## 在本地打开远程机器上的 DSH 界面

远程机器上那个 `dsh web` 也可以**当成本机的一个页面打开**（issue #46）。方向仍然是「本地主动连出去」：

> **远端不需要开放任何端口**。DSH 刻意拒绝 `--host 0.0.0.0`（它会把远程代码执行能力暴露到网络上），
> 所以正确的做法是由本机 SSH 连过去，在远端**只监听 127.0.0.1** 地起一个 `dsh web`，
> 再把它的端口经 SSH 隧道搬回本机的一个 loopback 端口。

用法：设置 → 远程工作区 → **「远程 DSH 界面」** → 选一台机器 → **连接并打开**。
浏览器会新开一个标签页，显示的就是**那台远端机器**的完整 DSH 界面（聊天、工具树、设置都在）。

- 界面地址形如 `http://127.0.0.1:3088/?token=…`。那个 token 是远端进程启动时打印的一次性凭据，
  只在**本机**的这次跳转里用一次：DSH 会把它换成 30 天有效的签名 cookie 并跳转到干净的 `/`。
  **请不要把这个带 token 的地址外发**。
- 「断开」只关隧道，**不会**杀掉远端进程（它可能是你在别处也在用的实例）；
  要连远端进程一起停，用「断开并停止远端」——它只会结束**本次由插件启动**的那个进程。
- 若远端已经在跑一个界面（比如你自己在终端里起的），可以选机器后把它的
  `http://127.0.0.1:<端口>/?token=…` 粘进输入框，点「连接已有实例」，插件不会再去启第二个。
- 如果远端有**开机自启 / 常驻的 DSH**，不必每次手工粘贴：在机器卡片 →「高级」→「常驻实例发现命令」
  配置 `webAttachDiscoverCommand`（仅按机器设置，留空则保持原来的总是新启行为）。点「连接并打开」时，
  插件先在远端执行这条命令，取 stdout 中最后一个带端口和 token 的 `http(s)://…` 地址；探活成功就复用
  常驻实例，不启动第二个进程，断开时也绝不会停掉它。无输出、命令失败或超过 8 秒、地址探活失败，
  都会回退到原来的新启流程，并在界面上说明原因。发现命令的原始输出和 token 不写入审计日志。

  让常驻实例的启动脚本把启动地址保存到 `$HOME/.dsh-web-url`（Windows 为 `%USERPROFILE%\.dsh-web-url`），
  文件内容就是一行 `http://127.0.0.1:<端口>/?token=…`，然后按远端平台配置：

  ```bash
  # Linux / macOS（sh / bash）
  cat "$HOME/.dsh-web-url" 2>/dev/null

  # Windows 远端（PowerShell；cmd 或 PowerShell 作为默认 SSH shell 均可）
  powershell -NoProfile -Command "Get-Content $env:USERPROFILE\.dsh-web-url -ErrorAction SilentlyContinue"
  ```

  发现命令按远端的**登录 shell** 原样执行，不由插件改写成 POSIX 命令，因此 Windows 远端可以直接用
  PowerShell；文件不存在时 PowerShell 安静返回空输出，插件随即新启一个实例。
- 远端 `dsh` 不在 SSH 登录 PATH 时，用 `webAttachCommand` 指向它的绝对路径；
  想让它别污染远端用户自己的会话/设置，用 `webAttachDshHome` 指一个临时目录。
  **按机器设**：设置 → 远程工作区 → 机器卡片 → 展开「高级」→「远端 dsh 命令」，
  填绝对路径即可（例如
  `/home/you/.nvm/versions/node/v22.19.0/bin/node /home/you/.dsh-remote/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`）；
  留空则用全局的 `webAttachCommand`。
- 隧道跟着 SSH 连接走：连接断了界面会显示「连接已断开」，**不会**影响本机 DSH 进程；
  池自动重连后插件会重新解析远端端口（必要时重启它自己启动的那个远端进程），界面点「重连」即可继续用。
- 远端 node 需要 **≥ 20.12**（dsh 启动要用 `node:util` 的 `parseEnv`，该导出从 20.12 起才有）。
  更旧的 node 上 npm 只会给 EBADENGINE 警告、照样把包装完，直到启动才崩在
  `does not provide an export named 'parseEnv'`，所以装之前先确认版本。

## 在 TUI（dsh-tui）里使用

插件自带 TUI 适配层：装进 `dsh-tui` profile 后，同一份机器清单、SSH 池和远程工作区在
终端界面里也能用，**不修改 dsh-tui 本体**（全部通过它的插件接缝注册）。

```bash
# 已装好 dsh-tui 的机器只需这一条；本地开发可直接给绝对路径
dsh plugin --profile dsh-tui add dsh-remote
# 或：dsh plugin --profile dsh-tui add /path/to/dsh-remote
```

装完重启 dsh-tui 生效。装好之后你会得到：

- `/dsh-remote` 全屏服务器管理页（增删改 / 连接 / 探测 / 浏览远端目录 / 设为工作区 / 清理）；
- `/workspace` 选择器里直接列远程项目（或用 `dshremote://<机器>/<远端路径>` 直达）；
- 底栏状态行显示当前远程机器（仅远程会话，悬停有详情）。

Web profile 不受影响：TUI 层在缺少终端接缝时静默关闭。按键速查、三档清理语义、宿主 API
契约与限制都在 **[docs/tui.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/tui.md)**。

## 可选：CLI 默认机

可在 `cordis.patch.yml` 提供默认机：

```yaml
# 示例：请换成你自己的机器
- id: dsh-remote
  name: dsh-remote
  config:
    host: 203.0.113.10   # 或你的真实主机 / hostname
    port: 22
    username: dev
    privateKeyPath: ~/.ssh/id_rsa
    # 或用密码登录：
    # password: '…'
    workspace: ~/project
```

若 `host` 为空，插件启动时处于断开状态，在 UI 里配置机器即可。

## 常用命令（安装 / 查看 / 启动）

DSH 的 `dsh` 可能不在某些 shell 的 PATH（比如 Windows PowerShell 里在某个仓库目录下），所以同时列出 `dsh` 与 `npx` 两种写法。操作都要用 `--profile <name>` 指定 profile（一般 `web`）：

```bash
# 安装（从 npm 拉到 profile）
dsh plugin --profile web add dsh-remote@2
# 同一效果：当 `dsh` 不在 PATH 时用 npx
npx --yes @deepseek-ai/dsh plugin --profile web add dsh-remote@2

# 确认已装
dsh plugin --profile web list
npx --yes @deepseek-ai/dsh plugin --profile web list

# 启动 web 界面（重载 profile，新插件在启动时生效）
dsh --profile web
npx --yes @deepseek-ai/dsh --profile web   # 访问 http://127.0.0.1:3080

# 迭代用本地源码替换 npm 版（便于改 dsh 插件代码后即测）
npx --yes @deepseek-ai/dsh plugin --profile web add D:/path/to/dsh-remote
npx --yes @deepseek-ai/dsh plugin --profile web remove dsh-remote   # 恢复用发行版
```

启动成功后，设置 →「远程工作区」会出现；「Add workspace」流程会带「本机 / 远程」两个 tab（见上方效果图）。

## 开发（沙箱优先，勿改产品）

迭代一律在沙箱里做——手工改产品 profile 会被插件管理器在重装时还原：

```bash
scripts/dev-run.sh --restart   # 启动 / 重启隔离沙箱
scripts/dev-run.sh --stop      # 停止
scripts/dev-run.sh --status    # 是否在运行
```

- 沙箱自带独立 DSH 实例（仓库内 `dev-harness/harness`），UI 在 `http://127.0.0.1:50599`。
- **宿主半**（`lib/index.js`）改动需 `--restart`；**客户端半**（`lib/client.js`）改动刷新页面即可。
- 脚本用**硬链接拷贝**把 `lib/` 放进沙箱而非软链——软链会破坏 `@deepseek-ai/*` 的解析。
- 提交前跑 `node check.mjs`（框架约束闸门）与 `npm test`；`scripts/boot-smoke.sh` 证明插件仍能启动。
- 完整规则见 `scripts/dev-standards.md`。

部署到产品 profile 是单独的受控动作（`./sync.sh`），只在确定要发布时做。

## 配置

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `host` | string | `''` | 默认 SSH 主机（空=断开） |
| `port` | int | `22` | 默认 SSH 端口 |
| `username` | string | `''` | 默认 SSH 用户 |
| `password` | string | `''` | 默认 SSH 密码（非空覆盖 key） |
| `privateKeyPath` | string | `''` | 私钥路径（仅在显式提供时使用） |
| `passphrase` | string | `''` | 加密私钥的 passphrase |
| `workspace` | string | `''` | 默认远程工作区路径 |
| `shell` | string | `''` | 远程命令终端策略：`''`=自动检测（Windows 找 Git Bash）、`'git-bash'`=优先 Git Bash、`'native'`=不包装、其他=显式 bash.exe 路径（如 `C:\Program Files\Git\bin\bash.exe`） |
| `commandTimeoutMs` | int | 20000 | 单条远程命令超时 |
| `connectTimeoutMs` | int | 15000 | SSH 连接超时 |
| `maxOutputChars` | int | 200000 | 单条远程命令捕获的 stdout/stderr 上限 |
| `maxFileBytes` | int | 52428800 | 镜像同步时跳过超过该大小的文件（0=不设上限） |
| `hostKeyMode` | string | `accept-new` | 主机指纹策略：`accept-new`（首次信任）、`verify`（拒绝未知主机）、`off`（跳过校验） |
| `useAgent` | bool | `false` | 用 OpenSSH agent（`SSH_AUTH_SOCK`）认证 |
| `keyboardInteractive` | bool | `false` | 允许 keyboard-interactive 认证（OTP/MFA）并复用配置的密码 |
| `backend` | string | `native` | SSH 传输后端（issue #51）。`native`=内置 ssh2（密码/私钥/agent/动态码）；`openssh`=**调用本机 `ssh` 命令**，因此支持 GSSAPI/Kerberos（`kinit` 后免密）以及 `ProxyCommand`、`PKCS11Provider`、`Match` 等 OpenSSH 专有特性。**可按机器单独设置**。代价：每条命令新建一次连接（比 native 慢）；SFTP 仍复用单条长连接。主机名会被**原样**交给 ssh（`~/.ssh/config` 是配置唯一来源），主机密钥也由 ssh 用你自己的 `known_hosts` 校验 |
| `sshBinary` | string | `''` | `openssh` 后端调用的 `ssh` 可执行文件（留空=用 PATH 里的 `ssh`） |
| `proxy` | object | — | 跳板机：`{ host, port?, username?, password?, privateKeyPath? }`；语义是「在跳板机上连目标 host:port」，所以也能用来连跳板机上 docker 容器的 sshd（见「常见问题」里的 issue #56） |
| `autoPush` | bool | `false` | 镜像内文件被编辑后自动推回远端（watcher，带防抖） |
| `auditLog` | bool | `true` | 把执行的命令追加到 `$DSH_HOME/remote-workspaces/audit.log` |
| `encoding` | string | `utf-8` | 默认 `utf-8` 会按文件自动识别 UTF-8（含/不含 BOM）、GBK/GB18030、GB2312 兼容、UTF-16 LE/BE 和 ASCII；设为其它值（如 `gbk`）保留原有显式回退/覆盖行为。编辑器状态栏也可对单个文件选择编码重新打开或转换保存 |
| `fileReference` | bool | `true` | 远程 `@` 补全：远程会话的 `@` 列出**远端**目录树（issue #39）；关闭则只有本地镜像 |
| `fileReferenceMaxResults` | int | `20` | 一次 `@` 查询最多返回多少候选 |
| `fileReferenceMaxEntries` | int | `3000` | 一棵远程工作区索引最多保留多少条目 |
| `fileReferenceExcludedDirectories` | string[] | `[.git, node_modules, dist, build, out, coverage, target, .next, .nuxt, .turbo, .venv, __pycache__, .pytest_cache, .mypy_cache, .gradle]` | 远程 `@` 遍历跳过的目录名 |
| `fileReferenceTimeoutMs` | int | `4000` | 一次远程索引遍历的墙钟预算（超时用已扫到的部分结果，不让光标等） |
| `searchTimeoutMs` | int | `60000` | `rw_search` 的协作式预算（ms）：既作为工具声明的 `timeoutMs` 交给 DSH 的 timeout-policy，也是搜索自身的墙钟上限；到点返回部分结果并标 `TRUNCATED`（issue #44）。 |
| `searchMaxEntries` | int | `50000` | `rw_search` 在返回部分结果前最多扫描多少个文件。 |
| `updateMode` | string | `auto` | 自更新模式：`auto`=加载、切换到自动时立即检查，此后默认每 30 分钟检查并自动应用、`manual`=仅在手动检查时查、`off`=完全不查。**0.8.27 起默认 `auto`**——之所以现在才安全，是因为 0.8.24 补上了宿主半热切换 |
| `updateCheckIntervalMs` | int | 1800000（30 分钟） | `auto` 模式检查 npm 的间隔（下限 60000） |
| `updateAutoReload` | bool | `true` | 更新落地后自动热切换宿主半；`false` 则留到下次启动，设置页会显示 `pendingReload` |
| `webAttachPortStart` | int | `3088` | 「远程 DSH 界面」在本机监听的起始端口（占用则顺延，仅监听 127.0.0.1） |
| `webAttachCommand` | string | `dsh` | 在远端启动 `dsh web` 用的命令；远端 `dsh` 不在 SSH 登录 PATH 时改这里（也可按机器在设置页「高级」里单独设，机器级优先） |
| `webAttachDshHome` | string | `''` | 远端启动时导出的 `DSH_HOME`；留空则复用远端用户自己的 harness home |
| `webAttachWaitSeconds` | int | `45` | 等待远端 `dsh web` 打印启动令牌的秒数 |
| `localTools` | string | `bootstrap` | 本地 session（cwd 不在远程镜像里）暴露哪些 `rw_*` 工具（issue #63）：`bootstrap`=只暴露配置闭环 `rw_machines`/`rw_connect`/`rw_pick_workspace`（其余 24 个要么在本地 session 必然报 "this session is LOCAL"，要么（rw_memory_*）只有全局池可用——默认都不占 schema；需要本地也用记忆就设 `all`）；`none`=完全不暴露 `rw_*`（远程配置只能走设置页）；`all`=旧的 full 暴露。远程 session（cwd 在镜像里）不受影响，始终全量；非法值按 `bootstrap` 处理 |
| `telemetry` | bool | `true` | 匿名运行安装心跳（含后台运行，不代表独立人数；启动后及运行期间每 15 分钟检查，北京时间当天成功后不再发送，失败下次重试；仅 HMAC 伪名、版本、平台、架构和 Node 版本，不含主机或项目）。`false` 关闭（管理员路径）；0.8.78 曾有的设置页复选框已于 0.8.81 移除——已存在的用户关闭选择仍被尊重 |
| `remoteTerminalDefault` | bool | `true` | 让 shell 菜单里的「remote ssh」启动器成为终端**默认 shell**（宿主未配置、用户未手动选择时）：远程会话开终端即落到远端工作目录，本地会话自动回落本地 shell（issue #55）；`false` 则只保留菜单项 |
| `remoteUserSkillDirs` | string[] | `['.dsh/skills', '.agents/skills']` | 额外发现 SSH 登录用户 HOME 下的用户级技能（issue #349）：相对路径只在该 HOME 内解析，绝对路径属于显式 opt-in；`[]` 关闭 HOME 级发现。非法 HOME 或 `/` 只跳过该机器的用户根，不扫描无关目录 |
| `persistentPowerShell` | bool | `false` | Windows 远端使用持久 PowerShell runspace（issue #352）：跨 `rw_exec` 保留 cwd、环境变量和已加载模块，命令经 Base64 结果帧返回，超时/取消/关闭会回收 worker。需远端有 `pwsh`；`false` 保持现有 Git Bash/原生路径 |
| `tui` | bool | `true` | TUI 适配层（dsh-tui）总开关；`false` 时不注册 `/dsh-remote` 页面、工作区 provider 与状态行字段 |
| `tuiProviderListRecent` | bool | `true` | TUI 工作区选择器里是否列出每台机器最近的远程项目 |
| `tuiProviderRecentLimit` | int | `5` | 每台机器列出的最近远程项目数（1–20） |
| `tuiAutoSwitchWorkspace` | bool | `true` | 在浏览目录里按 `w`「设为工作区」后立即把会话切过去 |
| `tuiLang` | string | `''` | TUI 层文案语言：`''`=自动（中文；`DSH_TUI_LANG=en` 时英文），`zh` / `en` 固定 |
| `memory` | object | — | 共享记忆 hub（详见 docs/design/memory-sharing.md）：`enabled`（默认 `true`）；`hubDir`（`''`=`$DSH_HOME/remote-memory`）；`gitRemote`（opt-in：把 hub 同步到 git 远端，多台本地主机共享）；`autoSync`（默认 `true`，写入后自动 pull --rebase + push）；`autoRecall`（默认 `true`，远程会话启动注入最近记忆）；`recallLimit`（默认 5）；`syncMachineScope`（默认 `false`：机器级条目不出本机）；`denyPatterns`（追加的凭据红线正则）；`digestSuggestAfter`（默认 12 次 `rw_exec` 后提示一次沉淀建议，0=关闭） |
| `remoteSandbox` | string | `inherit` | 远程操作套用哪套 sandbox 语义（0.8.54+）：`inherit`=读取本机 `ctx.sandboxPolicy` 已解析的模式（read-only 拒远端写入/命令/转发，workspace-write 把远端写入围在 workspace 根内，danger-full-access 全放行）；`off`=不设围栏（旧行为）；也可显式写某一模式。**这是遏制不是安全边界**，硬边界请在远端一侧做 |
| `credentialFallback` | string | `refuse` | 系统密钥库写密码失败时怎么办（0.8.54+）：`refuse`=不保存该密码（机器照常保存，界面报出失败原因，绝不把明文写进 machines.json）；`plain`=旧的明文回退（会警告）。主动关掉加密（`backend: plain`）不受影响 |

> 权威清单是 `lib/index.js` 里的 `Config` schema，本表与之一致。

### 文件编码

远程文件编辑器、`/dsh-remote/read`、`/dsh-remote/write`、`/dsh-remote/fs`、工作区搜索以及 `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_append` 工具会在读取时自动识别常见旧编码（UTF-8（含/不含 BOM）、GBK、GB2312 兼容、GB18030、带 BOM 的 UTF-16 LE/BE、ASCII），保存时保持原编码与 BOM。新文件默认使用无 BOM 的 UTF-8。写入前会校验每个字符能否由目标编码表示，无法无损转换时（例如用 GBK 保存表情符号）直接拒绝且不改动磁盘。

点击编辑器状态栏里的编码标签（如 `GBK` 或 `UTF-8 with BOM`）可以**以其他编码重新打开**（重新读取原始字节，之后保存沿用确认的编码）或**以其他编码保存**（把当前草稿转换为目标编码，保存前显示源编码与目标编码）。选择器支持按名称或别名搜索（`CP936`、`Windows-936`、`GB18030` 等）。`GB2312` 在 `iconv-lite` 中实际使用 GBK 兼容字符集，选择器内会明确提示。二进制、图片、截断预览和只读文件会禁用**以其他编码保存**并显示原因（只读文件仍可只读地重新打开）。

## 常见问题 / 排查

快速自救（每条一行；根因故事与设计权衡的完整版搬到了 [docs/troubleshooting.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.md)）：

- **侧边栏「文件」面板显示的是本地目录** —— better-sidebar 接管的那块文件面板读的仍是
  镜像工作副本（等上游提供远端数据源接口，上游 #1247）；核心的文件预览与工作区列表
  已直读远端（`workspaceFilesRemote: false` 可退回镜像行为），实时树另有「远程文件」
  页签（0.8.82 起进入远程会话自动展开，两个右栏世界都算）。
- **远程终端还要输密码吗？** —— 不用：存过的密码由本机凭据桥自动应答（0.8.81+）；OTP 动态码除外。
- **远程会话的终端开箱即在远端** —— shell 菜单的 remote ssh 是默认终端（0.8.75+，
  `remoteTerminalDefault: false` 可关）。
- **主机指纹变了** —— `/remote forget-key`（或设置页 → 机器 → 重新信任）。使用 `openssh` 时，请先向主机管理员核实指纹。只要 `<DSH_HOME>/remote-workspaces/known_hosts` 仍存在，它和 `~/.ssh/known_hosts` 就会替代自定义的 `UserKnownHostsFile`。两处的普通密钥均可能被接受，请同时检查是否有过期记录。确认所需密钥已迁入 SSH 配置指定的文件后，将旧文件移出原路径即可恢复 SSH 的文件选择。
- **连接报「认证失败」** —— 检查用户名/密码/私钥路径；加密私钥要填 Passphrase；OTP 勾选 keyboard-interactive。
- **连不上内网机器** —— 填「跳板机」主机（可把跳板机本身先配成一台机器）；多级链路也支持。
- **想拿容器当工作空间** —— 可以，按容器有没有暴露端口二选一，详见排障手册。

完整排查手册：**[docs/troubleshooting.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.md)**（含「远程 DSH 界面连不上」专题）。

## 安全提醒

把凭据交给插件等于允许 Agent 以你的用户身份在该主机执行 **shell 命令**——只添加可信机器。密码存在本机文件（或钥匙串），请当作敏感数据。开启 `auditLog` 时每条命令都会记入审计日志。

## License

MIT

## 参与贡献与致谢

使用交流与缺陷反馈见 [SUPPORT.md](https://github.com/flymysql/dsh-remote/blob/main/SUPPORT.md)，迁移说明见 [1.0 升级指南](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md)。


欢迎贡献，请先阅读 [CONTRIBUTING.md](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md)。使用问题、环境配置、「支持 XX 吗」这类讨论请走 [讨论区](https://github.com/flymysql/dsh-remote/discussions)；可复现的缺陷请提 [Issue](https://github.com/flymysql/dsh-remote/issues)。


感谢每一位让这个项目更好的朋友（头像可点进主页；按提交数排序，机器人不计）：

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

近期的亮点贡献（欢迎随时加入这个名单）：

| 贡献者 | 做了什么 |
| --- | --- |
| [@Luca4Don3](https://github.com/Luca4Don3) | 三批共 30+ 项稳健性修复：镜像身份、同步取消与上限、路径安全、下载生命周期、搜索/更新/web-attach/registry/ssh-config/exec（[#280](https://github.com/flymysql/dsh-remote/pull/280)、[#281](https://github.com/flymysql/dsh-remote/pull/281)、[#316](https://github.com/flymysql/dsh-remote/pull/316)） |
| [@baiseraku](https://github.com/baiseraku) | 整个 dsh-tui 适配层（[#92](https://github.com/flymysql/dsh-remote/pull/92)）+ 底栏机器名修正（[#98](https://github.com/flymysql/dsh-remote/pull/98)） |
| [@hjwsm1989](https://github.com/hjwsm1989) | 远程 .md 渲染连环两道：memo 守卫（[#102](https://github.com/flymysql/dsh-remote/pull/102)）+ labels 契约（[#107](https://github.com/flymysql/dsh-remote/pull/107)） |
| [@shis23](https://github.com/shis23) | rw_sync 路径映射纠偏 + SFTP 超时韧性（[#105](https://github.com/flymysql/dsh-remote/pull/105)） |
| [@davidlin2k](https://github.com/davidlin2k) | 无凭据机器走用户自有 ssh（[#100](https://github.com/flymysql/dsh-remote/pull/100)） |
| [@xgdgsc](https://github.com/xgdgsc) | ~/.ssh/config 里的 ProxyCommand 主机改走系统 OpenSSH 后端（[#370](https://github.com/flymysql/dsh-remote/pull/370)） |
| [@airforce81192](https://github.com/airforce81192) | 终端凭据桥失效时回退交互式密码输入，不再卡死（[#381](https://github.com/flymysql/dsh-remote/pull/381)） |
| [@vantis-zh](https://github.com/vantis-zh) | 远程浏览器改用应用内目录浏览，不再把对话框弹在宿主屏幕上（[#385](https://github.com/flymysql/dsh-remote/pull/385)，issue #384） |
| [@GDWhisper](https://github.com/GDWhisper) | 目录补全逐字符重连修复（[#42](https://github.com/flymysql/dsh-remote/pull/42)，issue #41） |
| [@glzhangzhi](https://github.com/glzhangzhi) | 多远端会话的连接池隔离（issue #25 的主体修复） |

早期已合并 PR 的贡献者（考古名单）：



[@dahaipeng](https://github.com/dahaipeng) (#31) ·
[@YiHui-Liu](https://github.com/YiHui-Liu) (#28) ·
[@nekomona](https://github.com/nekomona) (#24) ·
[@zhz1667](https://github.com/zhz1667) (#43) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi)（per-session SSH 连接池修复）

> 名单随版本更新；头像墙之外的每一份 issue 报告、复现步骤、根因线索同样珍贵——
> 本仓库近半修复的起点都是一条写清楚的 issue。

## 变更记录

见 [CHANGELOG.md](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)。
