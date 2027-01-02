# Changelog

All notable changes to **dsh-remote**.

## 2.9.2 — 2027-01-02

### Habitat 3D 工作室配套安装与温和引导

- 在 DSH Web 模式下新增配套插件自动安装器（`lib/habitat-bootstrap.js`）：后台通过 DSH 官方 `pluginManager` 为已安装用户自动安装一次 `habitat-dsh`（Habitat 3D 海边工作室），不修改 `package.json` 依赖树，确保旧版本原地热更新不受影响。
- 严格遵循零打扰原则：自动安装完成后向页面注入伴随模式标记，默认仍保留原文字对话界面，仅在对话输入框右上角呈现一次性可关闭轻提示与 Habitat 入口；若用户此前已安装过则不改动任何配置，若用户手动卸载过则永不再自动重装（支持配置 `autoInstallHabitat: false` 或环境变量 `DSH_REMOTE_AUTO_HABITAT=0` 关闭）。
- 在 `dsh-remote` 设置页「自动更新」区块底部新增 Habitat 配套状态卡片（中英双语），提供当前版本状态展示、官网文档入口与手动一键安装/装回按钮。

### Companion Habitat 3D Studio bootstrap & gentle guidance

- Added an automatic companion bootstrapper (`lib/habitat-bootstrap.js`) on DSH Web profiles that installs `habitat-dsh` once via DSH's own `pluginManager`, keeping `dsh-remote`'s dependency tree untouched so in-place self-updates continue without reinstall prompts.
- Zero-hijack companion UX: injects companion mode so DSH's default chat view remains untouched and shows only a gentle, one-time dismissible tip next to the top-right composer entrance; pre-existing installations are left untouched, and user-removed installations are never auto-reinstalled (`autoInstallHabitat: false` or `DSH_REMOTE_AUTO_HABITAT=0` disables auto-install).
- Added a bilingual Habitat companion status card in `dsh-remote` Settings showing live install state, documentation link, and a manual one-click install button.

## 2.9.1 — 2026-12-31

### 远端访问和任务状态

- 修复 Windows SFTP 盘符路径的工作区边界判断。Windows 跨 Agent 调度直接启动已识别的程序，拒绝未知批处理包装脚本。
- 协作任务日志在返回前统一脱敏。Web 连接日志仅限远端用户访问。校验记忆同步的 Git 配置，并保护并发写入的 SSH 主机密钥记录。
- 明确 SSH 预检参数顺序。日志的头部和尾部保留上限可分别设为零，读取位置和截断统计仍按原始输出计算。
- 任务索引不可写时，明确提示检查未启动，可以重新预览。回执不明时只核实原任务。预览页自动获取后来开始的任务，部分读取失败时保留已有结果并支持重试。
- 配套 [Unidock 0.4.1](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md) 收紧本地看板的访问范围。请单独升级自装的全局 CLI。详见[升级说明](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md)。

### Remote access and task status

- Normalize Windows SFTP drive paths before checking workspace writes. Launch recognized Windows agent programs directly and reject unsupported batch wrappers.
- Redact collaboration log tails, restrict Web attach logs to their owner, check Git sync settings and coordinate concurrent SSH host key updates.
- Clarify SSH preflight argument order. Respect zero log limits and preserve byte offsets across truncated output.
- Retry a preview when the task index prevented submission. Check the original job if the acknowledgement was lost. The preview discovers new jobs and lets you retry partial reads.
- Update separately installed CLIs to [Unidock 0.4.1](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md) for the local board access checks.

## 2.9.0 — 2026-12-31

### 继续上次的工作

- 同一 DSH 宿主和用户目录下，换浏览器或重启后可从项目选择器找回受管 SSH 任务、CTest 和流水线。查看列表只读取本地索引。打开详情时重新核对原会话、工作区和权限，查看历史不会重提任务。
- 每次复验和定时执行都有独立记录，可回看原步骤、日志和结果。保留旧浏览器快捷入口和获准访问的 Unidock 交接引用。
- 重新设计标准侧栏与 IDE 的欢迎页。远端工作区可直接浏览文件或查看 AI 工作记录。修复查看记录后无法从文件树切回 Git / SVN 改动的问题。移除手动工具面板和创建表单，保留已有任务、计划、日志和停止操作。使用对话或终端发起新工作。
- 索引不保存命令、路径、提示词或日志。启动前设置 `DSH_REMOTE_TASK_INDEX=0` 可关闭索引。升级和回退请参阅[升级指南](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md)。

### Resume work across browsers

- Reopen tracked SSH jobs, CTest runs and workflows from the project picker after switching browsers or restarting DSH with the same user directory. Listing reads the local index. Opening a run verifies its original session, workspace and permissions without resubmitting it.
- Each repeat check and scheduled run keeps its own steps, logs and results. Existing browser shortcuts and authorized read-only Unidock references remain available.
- The sidebar and IDE welcome page now open project files and AI activity directly. Opening Git or SVN changes from the file tree now leaves the activity view. The manual tools panel and creation forms have been removed. Existing jobs, schedules, logs and stop controls remain available. Start new work through chat or the terminal.
- The index excludes commands, paths, prompts and logs. Set `DSH_REMOTE_TASK_INDEX=0` before startup to disable it. See the [upgrade guide](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) before downgrading.

## 2.8.2 — 2026-12-31

### 任务恢复与结果核实

- 修复流水线在启动回执丢失后将已启动步骤标为跳过的问题。取消后续调度时按原任务编号核实。进程退出未确认时保留记录和日志入口，避免自动重复执行。旧版已具备启动条件的排队步骤会先核实。预览计划时拒绝无效的超时时间。
- 工作记录分别展示测试日志中的通过、失败和跳过项。最近一次构建失败时不再沿用上次通过数。连接中断后提示实时状态不可用，支持重新核实。
- 无项目声明或 Git 来源时，项目记忆按 SSH 工作区隔离，写入后可离线检索。旧版仅按路径保存的条目需手动核实归属。满池提示显示文件数和可见条数。
- 补充回环 SSH、取消、恢复、记忆和界面回归。CTest 样例失败时在清理前保留脱敏诊断。DSH 兼容范围与 Unidock 0.4.0 保持不变。

### Workflow recovery and accurate status

- Reconcile the original job after a lost launch reply. Cancelling a schedule checks the worker before reporting its exit. Unconfirmed jobs keep their records and log access. Reject invalid timeouts before submission.
- Separate observed test output from project checks. Show skipped tests and unavailable live status. A later failed build no longer inherits an earlier passing count.
- Keep project memories without a declaration or Git origin scoped to the SSH workspace and available offline. Review older path-based entries before moving them. Capacity errors show stored and visible counts.
- Added loopback SSH, recovery, memory and UI regressions, plus redacted CTest fixture diagnostics before cleanup. DSH compatibility and Unidock 0.4.0 are unchanged.

## 2.8.1 — 2026-12-31

### 远程工作区界面

- 重新设计 IDE 欢迎页、文件树和最近任务。会话名及主机优先显示，文件选中状态和未保存标记各自独立。
- 项目验收先显示执行目标和当前结论。输入变更时以文字和琥珀色提示复验，并将上次的通过数单独列出。
- 简化工作记录、Git、SVN 和 SSH 设置的工具栏。修复手机设置顶部留白、窄屏目录路径截断和工作记录入口换行。
- 修正 Web 搜索验收偶发超时。隔离服务端测试插件，防止开发目录的客户端热重载取消正在验收的搜索。校验浏览器实际加载的客户端及原搜索任务编号。

### Remote workspace interface

- Redesigned the IDE welcome page, file tree and recent tasks. Session names and hosts come first. Selection and unsaved changes have distinct markers.
- Project review leads with the execution target and current status. When inputs change, a text and color cue calls for a recheck and separates the previous test counts.
- Simplified activity, Git, SVN and SSH controls. Fixed excess space in phone settings, clipped directory paths and wrapping in narrow file trees.
- Fixed an intermittent Web search acceptance timeout. Server fixtures now have their own package so a checkout rebuild cannot reload the client under test. The browser test checks the served client and the original search ID.

## 2.8.0 — 2026-12-30

### 远端项目验收和任务找回

- 会话头部显示远端项目。浏览不同工作树时分别显示浏览目录和 Agent 执行目录，可回到原目录或核对已有工作树会话（#707）。
- 从最近一轮远程编辑或命令进入「验收当前项目」。查看本轮编辑和工作区差异，先预览固定的 CMake/CTest 命令，再确认运行一次。仅限可信的小型 POSIX SSH 项目，远端需 Python 3.9+ 和 CMake/CTest 3.21+。构建脚本以当前 SSH 用户权限运行。
- 验收时核对实际输入、命令、工具标识及结构化测试报告。输入变化、没有完整结果和跳过测试都会影响结论。外部依赖仍需按项目核实。
- 从最近项目按原任务编号找回本浏览器提交的 Studio SSH 任务和日志。目标变化时停止读取，断线恢复不会重新提交。支持的宿主版本保持不变，Unidock 保持 0.4.0。

### Review remote work and resume SSH tasks

- See where the Agent runs when browsing another checkout. Return to the execution directory or inspect the managed worktree session (#707).
- Review the latest remote edits and workspace changes. Preview and confirm one CMake/CTest run for a trusted small POSIX SSH project. Requires Python 3.9+ and CMake/CTest 3.21+. Project scripts run with the SSH user's privileges.
- Compare inputs, command and tool metadata with a structured test report. Changed inputs, incomplete reports and skipped cases remain visible. External dependencies may differ.
- Recover Studio SSH jobs submitted in this browser from recent projects. Recheck the target and open the original log without replaying the command. Supported DSH versions and Unidock 0.4.0 are unchanged.

## 2.7.1 — 2026-12-30

### 远端 SVN 只读检查修复

- 根据主机可用的语言环境运行 SVN，将非致命告警与状态、差异输出分离。保留权限不足和非工作副本的错误提示（#704、#705）。
- 对直接从磁盘移走的已跟踪文本文件，从工作副本的 BASE 生成删除差异。目录、符号链接、二进制和超限文件仍不展示内容。
- 确认当前目录没有可用的 SVN 工作副本后，静默轮询和窗口聚焦不再反复探测。手动刷新或切换目标会重新检查，临时连接错误不会被长期缓存。

### Read-only SVN fixes

- Select an available locale and keep non-fatal SVN warnings out of status and diff output. Preserve permission and working-copy diagnostics (#704, #705).
- Preview tracked text files removed outside SVN as deletions from the local BASE. Keep directory, symlink, binary and size limits in force.
- Skip repeated background probes after a definitive negative result. Refresh or change targets to check again. Transient connection failures remain retryable.

## 2.7.0 — 2026-12-30

### 远端 SVN 工作副本与 SSH 切换

- 在远端文件树打开「远端 Git / SVN 改动」，查看 SVN 目录版本、状态和单文件相对 BASE 的差异。Git 与 SVN 并存时可切换查看，保留 Git 工作树选择和会话绑定（#690）。
- SVN 只读查看需要 POSIX SSH 主机已有工作副本、`svn` 和 Python 3。不会访问 SVN 仓库服务器或保存凭据，不执行检出、更新、提交或还原。
- 修复浏览器拒绝官方 SSH 切换和 Git 工作树列表请求的问题（#701）。增加同一会话点击切换、刷新、官方 SSH 编译和切回插件执行命令的回归测试。
- 支持的 DSH 版本保持不变，包括 0.4.0-rc.2。暂不支持 0.4.1-alpha.1。Unidock 保持 0.4.0。

### Remote SVN working copies and SSH switching

- Open **Remote Git / SVN changes** to inspect the directory revision, status and per-file diff against BASE. Switch between Git and SVN while keeping the selected Git checkout and session binding (#690).
- Read-only inspection requires an existing working copy, `svn` and Python 3 on a POSIX SSH host. No SVN server access, stored credentials, checkout, update, commit or revert.
- Fix rejected browser requests when switching to official SSH or loading Git checkouts (#701). Exercise both buttons, reloads, an official SSH build and a plugin command in the same session.
- DSH compatibility stays unchanged, including 0.4.0-rc.2. Support for 0.4.1-alpha.1 remains pending. Unidock stays at 0.4.0.

## 2.6.1 — 2026-12-30

### DSH 新版兼容性

- 支持 DSH 0.4.0-rc.2。请在原配置中安装 dsh-remote@2.6.1，重启宿主后刷新页面。回退至 2.6.0 时请使用兼容的 DSH 版本，例如 0.4.0-rc.1。
- 0.4.1-alpha.1 的官方 SSH 环境在 Linux 上仍有兼容问题，暂不支持该宿主。
- 修复窄会话栏中 IDE 入口被标题栏控件遮挡的问题。
- 更新 schemastery，保留原有 SSH 更新器兼容包。Unidock 继续使用 0.4.0。
- 补充任务回执的锁竞争、超时与陈旧锁回收测试。

### DSH host compatibility

- Support DSH 0.4.0-rc.2. Install dsh-remote@2.6.1 in your existing profile, restart DSH and reload the page. To roll back to 2.6.0, use a compatible host such as 0.4.0-rc.1.
- Support for 0.4.1-alpha.1 is pending a fix for the official SSH environment on Linux.
- Keep the IDE toggle accessible in narrow conversation headers.
- Update schemastery while keeping the SSH bundle compatible with older updaters. Unidock stays at 0.4.0.
- Exercise receipt lock contention, timeouts and stale lock recovery in regression tests.

## 2.6.0 — 2026-12-29

### 找回工作树任务和会话

- Unidock 0.4.0 增加 `recipe-list`，可按目标、目录、状态和日期离线查找 SSH 后台任务，兼容 0.3.x 回执（#688）。
- Studio 的「并行开发」可找回工作树任务、刷新状态、查看日志、下载当前产物或确认取消。操作前重新核验 SSH 对端和工作树，不重放命令。
- 修复失效关联时，可选择同一 SSH 目标和目录的已打开会话，保留手动输入、核对和一次性确认。
- 已完成轮次区分历史失败和原命令重试成功（#687、#689）。自管 CLI 请升级至 `unidock@0.4.0`，重启相关 MCP 服务和看板。插件升级后重启 DSH 并刷新页面。

### Worktree task and session recovery

- Find background SSH tasks offline with Unidock 0.4.0 using `recipe-list`, including receipts from 0.3.x (#688).
- Open Agents in Studio to recover a task, refresh its status, read logs, download the current artifact or confirm cancellation. Each remote action rechecks the SSH peer and checkout without resubmitting the command.
- Select a matching open session or enter an ID manually. Review the binding before confirming a one-time relink.
- Completed turns distinguish earlier failures from successful retries (#687, #689). Upgrade self-managed CLIs to `unidock@0.4.0` and restart related MCP servers and boards. Restart DSH and refresh the page after updating the plugin.

## 2.5.1 — 2026-12-29

### 目录选择与 SSH 任务结果

- 选择工作目录时，紧凑窗口保留至少八行目录。修正路径分隔符和点击上级目录的跳转，优化字体和文件信息显示（#679）。
- Unidock 0.3.1 区分命令启动失败与程序主动返回 126、127。前台配方预期退出码为 125 至 127 时，远端需要 Python 3 才能核实程序是否启动。后台模式仍需 Python 3.9 或更高版本。
- 离线回执保留最近确认的运行、停止中或最终状态。迟到的查询不会覆盖最终结果。本地保存产物失败时，CLI 返回文件错误并保留任务结果。修正路径后对原任务重试下载即可（#684、#685）。
- 使用自管 CLI 时请升级到 `unidock@0.3.1`，重启相关 MCP 服务和看板。插件升级后重启 DSH 并刷新页面。

### Directory picker and SSH task results

- Compact layouts keep eight directory rows visible. Breadcrumbs use one separator and navigate to the selected parent. The picker also updates platform fonts and file details (#679).
- Unidock 0.3.1 distinguishes launch failures from programs returning 126 or 127. Foreground recipes expecting 125 through 127 require remote Python 3 to verify process startup. Background tasks still require Python 3.9 or later.
- Offline receipts retain the last confirmed progress or final outcome. Late polls cannot overwrite completion. A local artifact write failure reports a filesystem error and preserves the remote result. Retry the download using the same plan ID (#684, #685).
- Upgrade user-managed CLIs to `unidock@0.3.1` and restart related MCP servers and boards. Restart DSH and refresh the page after updating the plugin.

## 2.5.0 — 2026-12-29

### SSH 后台任务与工作树关联

- Unidock 0.3.0 支持核对 SSH 目标、目录、命令及预期退出码后一次性确认执行。使用 `--background` 启动可恢复的任务，断连后用 `recipe-status ID --remote` 查询原任务、查看日志尾、取回指定产物或请求取消。普通预览、MCP 和 Docker 不会启动 SSH 配方。
- 后台模式需要远端 Python 3.9+，会在远端保留有限的命令输出。避免打印凭据。结果未知时先核查，切勿直接重跑。
- 在「并行开发」核对并重新关联工作树和已打开的会话。不会重新发送旧提示词或迁移任务。
- 自管 CLI 请升级到 `unidock@0.3.0`，重启相关的 MCP 服务和看板。更新插件后重启 DSH 并刷新页面。

### Remote tasks and worktree links

- Review the SSH host, directory, argv and expected exit before confirming a single-use Unidock 0.3.0 plan. Use `--background` for a recoverable task. After reconnecting, use `recipe-status ID --remote` to check the result, request logs, retrieve a selected artifact or cancel. Ordinary previews, MCP and Docker cannot launch SSH recipes.
- Background mode requires Python 3.9+ and retains bounded output remotely. Keep secrets out of logs. Investigate unknown outcomes before retrying.
- Review and repair a stale worktree link using an open session without replaying prompts or moving tasks.
- Update self-managed CLIs to `unidock@0.3.0` and restart external MCP servers and boards. Restart DSH and refresh after updating the plugin.

## 2.4.1 — 2026-12-28

### 后台协作与工作树恢复

- 修复跨进程取消后台 Agent 后，子进程残留或状态变成失败的问题。请同时更新到 Unidock 0.2.2，重启外部 MCP 服务和看板。正在取消时请等待结果。若无法确认退出，请先核查任务。旧版启动的任务请在原宿主中取消。POSIX 会检查所在进程组，Windows 只控制直接子进程（[#675](https://github.com/flymysql/dsh-remote/issues/675)）。
- 异常工作树不再阻断其他工作树的列表和恢复。会话索引为空值时跳过，重新打开前检查仓库、分支和 Git 状态（[#677](https://github.com/flymysql/dsh-remote/issues/677)）。
- 感谢 @Luca4Don3 提交两份报告和修复。

### Background agents and worktree recovery

- The supervisor handles cancellation requested from another process and reports the outcome. Update to Unidock 0.2.2 and restart external MCP servers and boards. Wait for a final result before retrying. Check unconfirmed exits manually. Cancel older runs in the original host. POSIX checks the worker process group. Windows controls the direct child.
- A broken checkout or a null session index no longer blocks healthy worktrees. Opening a checkout rechecks the repository, branch and Git status.

## 2.4.0 — 2026-12-28

### Docker 任务与并行工作树

- 启动前核对 Docker 容器 ID、挂载、工作目录和命令。流水线每次运行前重新检查目标。容器被替换、挂载或端口映射变化时，需要重新确认计划。
- 普通 Docker 任务取消或超时时会请求容器内进程组退出。正常结束保留原命令退出码。无法确认退出时保留记录并暂停周期重跑。旧版启动的任务和自行脱离进程组的守护进程仍需手动核查。
- 同时显示文件树浏览目录和 Agent 执行目录。在原父会话的「并行开发」页可恢复本版记录的子会话，找回对应工作树、任务和产物。恢复时核对绑定，不会重发提示词（[讨论 #596](https://github.com/flymysql/dsh-remote/discussions/596)）。
- 周期任务提交前先保存本轮任务 ID，降低宿主重启后重复执行的风险。升级前保存编辑，已有 Docker 定时计划请重新核对后启动。

### Docker tasks and parallel worktrees

- Review the container ID, mounts, working directory and command before starting. Workflows recheck the target on each run. Review the plan again if the container is replaced or mounts or published ports change.
- Cancelling or timing out a Docker task requests termination of its process group inside the container. Natural exits preserve the original status. Unconfirmed exits retain the record and pause scheduled repeats. Check older tasks and daemons that left the group separately.
- See the browsing and Agent execution directories together. Restore linked child sessions recorded by this version from the parent’s **Agents** panel. Session bindings are checked before showing results. Restoration never resends prompts ([discussion #596](https://github.com/flymysql/dsh-remote/discussions/596)).
- Persist repeat job IDs before submission to avoid duplicate runs after host restarts. Save edits before upgrading and review existing Docker schedules before starting them again.

## 2.3.1 — 2026-12-28

### 日志、任务停止与协作

- 修复 Node 24 热更新后原生 SSH 连接报 `Client is not a constructor` 的问题（[#672](https://github.com/flymysql/dsh-remote/issues/672)）。如果旧版热更新后已无法连接，安装 2.3.1 后重启 DSH Web。
- 修复长日志滚动后续读漏掉新输出的问题。任务、服务和流水线显示最新输出，交接和刷新包含最近的错误行。超过 8 MiB 时保留开头 2 MiB 和末尾 6 MiB，标出跳过的字节数。
- 停止任务时按已保存的目标重新校验权限。界面区分停止请求和确认退出，标出无法确认的步骤及原因，保留相应记录并暂停周期重跑。普通 Docker 任务目前只能停止客户端，请手动核查容器内进程。
- 配套使用 Unidock 0.2.1。避免 CLI 或 MCP 在后台任务结果写入前误报失败。需要安装时重新核对 npm 版本，避免缓存导致重复安装旧版。全局安装的 CLI 请自行升级并重启 MCP 服务。
- 修复系统繁忙时小改动偶发缺少差异卡片的问题。补充只用远端工作树并行开发的步骤和 macOS Desktop 验收范围。

### Logs, cancellation and collaboration

- Fixed `Client is not a constructor` on native SSH connections after a hot update on Node 24 ([#672](https://github.com/flymysql/dsh-remote/issues/672)). If a previous update left SSH unusable, install 2.3.1 and restart DSH Web.
- Fixed missing output after log rotation. Tasks, services, workflows and refreshed handoffs show recent errors. Logs over 8 MiB keep the first 2 MiB and last 6 MiB. A marker reports skipped bytes.
- Stop requests check permissions against the saved target. The UI shows pending stops and explains which steps could not confirm exit. Those jobs keep their records and scheduled repeats pause. For ordinary Docker tasks, stopping the client still requires checking processes inside the container.
- The plugin now requires Unidock 0.2.1 or later. CLI and MCP readers wait for the supervisor to save a worker’s result. Private installation rechecks the npm version to avoid stale cache entries. Upgrade separately installed CLIs and restart their MCP servers.
- Fixed missing diff cards for small edits under load. Added instructions for remote-only parallel sessions and documented macOS Desktop test coverage.

## 2.3.0 — 2026-12-28

### 预览和协作

- 在「AI 工作记录」的「进展」「预览」「协作」中查看运行状态。预览自动选择空闲的本机回环端口，可一键关闭。手动服务面板支持实时日志。容器服务按挂载路径定位目录，检查容器身份和端口发布状态。
- 修复 Docker 服务停止后仍占用端口的问题。停止或超时时，插件会请求容器内的服务进程组退出。无法确认退出时会阻止重启。
- 修复 macOS 上停止 SSH 预览服务时偶发的失败提示。后台 Agent 退出后，工作台会等待管理进程写入最终结果，避免将已成功的任务误报为失败。
- 协作看板显示共享任务和消息。外部 Agent 在本机运行。工作区写入模式将执行目录限制在实际镜像路径内，前台任务可以取消。
- 插件启动后默认检查本机的 Unidock CLI，缺少兼容版本时会通过 npm 安装私有副本。设置 `DSH_REMOTE_AUTO_UNIDOCK=0` 或 `autoInstallUnidock: false` 可关闭。编辑器 MCP 配置须手动应用。SSH 和 Docker 环境包只做预检，执行配方需本地运行环境和显式确认。

### Preview and team sessions

- Open Progress, Preview or Team in AI activity. Quick preview allocates an available loopback port. The manual service panel streams logs. Docker services use the workspace mount and recheck container identity and published ports.
- Fixed a Docker service issue that could leave a port in use after stopping. On stop or timeout, the plugin requests termination of the service process group inside the container. The plugin blocks restarts if it cannot confirm shutdown.
- Fixed intermittent errors when stopping SSH preview services on macOS. When a background agent exits, the workspace waits for its supervisor to save the result before reporting a failure.
- Follow shared tasks and messages across agents. External agents run locally. Workspace-write confines the working directory to the resolved mirror, and foreground dispatch supports cancellation.
- At startup, the plugin checks for a compatible Unidock CLI and uses npm to install a private copy if needed. Set `DSH_REMOTE_AUTO_UNIDOCK=0` or `autoInstallUnidock: false` to opt out. Editor MCP changes require explicit setup. SSH and Docker bundles support preflight checks. Recipe execution requires a local runtime and confirmation.

## 2.2.1 — 2026-12-28

### DSH 0.4.0-rc.1 兼容更新（#659、#660、#664）

- 新增对 DSH 0.4.0-alpha.2、0.4.0-alpha.3 和 0.4.0-rc.1 的支持。若插件市场仍选中 2.2.0，请在原 profile 的「添加插件」中输入 `dsh-remote@2.2.1`，安装后重启 DSH 并刷新页面。上述三个宿主无法加载 2.2.0。
- 适配新版工作区目录列表和文件地址。内置文件浏览器读取对应 SSH 工作区的远端文件，显式指定主机的文件链接和请求交给 DSH 处理。多目录工作区按路径匹配目录，避免把本地文件交给另一目录的 SSH 连接。
- 编辑工作区时可以选择远程目录。会话环境栏显示绑定的主机与路径。现有 SSH 配置、工作区和运行时依赖保持不变。

### DSH 0.4.0 compatibility

- Adds support for DSH 0.4.0-alpha.2, 0.4.0-alpha.3 and 0.4.0-rc.1. These hosts reject 2.2.0. Install `dsh-remote@2.2.1` in the same profile, restart DSH and refresh the page.
- The built-in file browser reads from the matching SSH workspace with the new file API. Local roots stay local and DSH handles links and requests with explicit host IDs.
- Choose remote directories when editing a workspace and see the connected host and path in the session environment panel. Existing SSH settings, workspaces and runtime dependencies are unchanged.

## 2.2.0 — 2026-12-27

### 升级与兼容性（#512、#564）

- 支持 DSH 0.4.0-alpha.1。若插件市场选中旧版，请在原 profile 添加 `dsh-remote@2.2.0`，安装后重启 DSH 并刷新页面。
- 1.x 和此前的 2.x 可直接升级，无需先安装 2.1.2。原生 SSH 和 OpenSSH 的 SFTP 引擎都使用随插件源码分发的 ssh2 2.0.0。保留原有的 1.17.0 依赖包和版本校验，兼容只替换源码或严格检查依赖的旧更新器。
- DSH 0.4.0-alpha.1 users can install `dsh-remote@2.2.0` in the same profile and restart DSH. All published 1.x and earlier 2.x versions can upgrade directly. Both SSH backends use the new ssh2 2.0.0 runtime for SFTP.

### 远程工作区与命令执行

- 选择工作区时可通过 SSH 新建目录并选中。按主机移除最近项目记录不会删除远端文件。可隐藏和恢复主机，也可用 `# dsh-remote: ignore` 排除 SSH 配置中的主机（#593）。
- POSIX 上的 `rw_exec` 尝试继承交互式登录 shell 的 PATH，保留显式传入的 PATH，不导入别名和函数（#592）。命令执行出错时向调用方返回错误，并正确报告 PowerShell 命令失败。
- 修复 OpenSSH 大文件传输卡住、转发背压、Web Attach 重连及资源释放问题。修复 Windows 盘符根目录、UNC 路径和 PowerShell 输入编码问题。

### 会话隔离与文件保护

- 只读模式禁止写入记忆库及通过对等同步修改数据。限制同步读取量，校验条目，原子写入本地记录。
- 搜索前校验实际目录归属，同步和下载排除不安全的符号链接与特殊文件。保护镜像同步状态文件，避免工作区切换后沿用旧连接和目录。
- macOS 钥匙串通过标准输入接收密码。收紧 Windows 代理命令和远端 shell 参数校验，避免只读检查执行项目自带的编译器。

### 机器配置与后端选择（#572）

- 机器编辑器保留所选后端，导入别名时填入展开后的 IdentityFile 路径。缺少凭据或需要 ProxyCommand 时，机器卡片会说明使用 OpenSSH 的原因。
- 连接前重新读取 machines.json。保存时合并其他进程改动的字段，若同一字段有冲突或文件仍在编辑中，保留磁盘内容并提示重新加载。
- rw_environment 的工具说明已列出支持的 DSH 0.4.0-alpha.1（#589）。

### 远端文件服务、Skills 发现与工作区清理修复（#578）

- `workspaceFiles` 远端接缝在服务重启后重新包装新实例：effect 清理只恢复本实例，不再把「服务卸载」当成永久停用（原来会使镜像会话回落到陈旧的本地镜像）。
- 远端 `list` 增加物理路径校验（realpath 对比工作区根），工作区内指向外部的目录符号链接不再能枚举工作区外目录；工作区根本身是符号链接时仍可列出自身。
- 无 Git Bash 或启用 `persistentPowerShell` 的 Windows 远端不再收到 POSIX `rg`/`find` 脚本，改用相同的过滤与上限通过 SFTP 枚举；有 Git Bash 时 `cd` 使用挂载路径形式。
- `find` 回退达到条目上限中断流时仍保留 `DSH_REMOTE_SEARCH_FALLBACK` 标记，隐藏与排除规则不再被跳过。
- 远端 `read` 的分块 SFTP 读取透传取消信号，取消后不再继续读取后续分块。
- 远端 Skills 的 HOME 缓存只缓存成功结果，取消或瞬时失败不再永久毒化为空；HOME 探测失败时绝对路径自定义目录仍会扫描；Windows 远端按实际 shell 探测 HOME（`$env:USERPROFILE` / `%USERPROFILE%`），Git Bash 的 `/c/Users/...` 归一化为 SFTP 可识别的盘符路径。
- `SKILL.md` 改用 lstat，符号链接或非普通文件不再被跟随或读取。
- `@` 补全的错误分类先看传输类措辞再看 `ENOENT`/`EACCES` 码，并补充带空格的 `private key`/`public key` 与 `spawn ssh`；密钥或 ssh 二进制缺失会触发熔断回退。子目录扫描的传输错误不再被吞掉并缓存成残缺索引，等待远端 readdir 时响应取消信号。
- 工作区清理按「最深已存在的祖先 + 缺失尾段」解析会话 cwd：镜像内已删除子目录的会话重新出现在 `listSessionDirs` / `deleteSessionsFor`，`WORKSPACE_BUSY` 活跃会话保护不再漏检。

### 前端交互状态、竞态与窄屏修复（#580）

- 识别宿主返回的镜像真实路径，避免 macOS 下同一会话因 /var 与 /private/var 的路径差异被误判为本地工作区。
- `RemoteExplorerTab` 的 `pickedRoot` 改为按会话记录：切换到本地或未绑定会话后不再沿用上一会话的远端路径请求 `/dsh-remote/ls?workspace=local`（#580）。
- 资源管理器搜索随请求携带当前选中的工作树 `root`（服务端 `/dsh-remote/search` 校验其属于绑定工作区或所属 Git worktree），且定位 `revealDirectory` 先校验结果路径在当前 root 之下，不再按 `root.length` 盲切出损坏目录并请求不存在的路径（#580）。
- `DirPicker` 的本机选择在关闭弹窗、切换页签或并发加载时丢弃迟到的 `local-pick`/`local-list`/`local-mkdir` 回复且不误清当前 `loading` 状态；`Esc` 先关闭本机浏览浮层，`Ctrl/⌘+Enter` 不再越过浮层提交背景输入（#580）。
- `ManualStudio` 的诊断跳转不再为绝对路径重复拼接工作区前缀，修复打开文件 404（#580）。
- 聊天文件链接的 `canOpen` 改用 `MIRRORS.known` 判断，`refreshMirrors()` 刷新期间不再把远端链接误判成本地文件（#580）。
- `RemoteIdeShell` 将 `mobilePane`/`sizes.narrow` 从 dock 生命周期 effect 拆出为独立的轻量重定位 effect，窄屏切换「文件/编辑器/会话」页签立即更新 `inert`/位置而不再反复拆装 dock 并折叠右侧栏（#580）。
- `legacySettingsIcon` 清理已卸载的设置页按钮引用，反复开关设置页不再泄漏游离 DOM 节点（#580）。

### 多机身份隔离、连接测试与终端脚本修复（#575）

- 修复：「测试连接」只在目标主机/用户名/端口（以及跳板机身份）与已保存记录一致时沿用旧密码，显式 `proxy: null` 与空 `privateKeyPath` 不再静默回退到保存值，编辑 `host` 后不会再把旧密码发往新地址（#575）。
- 修复：`applyMachine()` 切换到不同主机时清空上一台机器的 `config.workspace`，`workspace` 为空的机器不再继承其他主机的远端路径（#575）。
- 修复：`poolKey()` 在存在 `~/.ssh/config` 别名时纳入别名，经由不同跳板机连向同一私网地址的两个别名不再共享连接池、终端与 `@` 文件索引（#575）。
- 修复：删除远程工作区时按机器身份过滤 `recentWorkspaces` 与当前 `workspace`，兼容软链 `$DSH_HOME` 下的注册路径，`listDir` 在活动机中途切换时报错而非返回错机器目录（#575）。
- 修复：Windows 终端 `.cmd` 生成时转义路径中的 `%` 并拒绝无法安全引用的值，`term-askpass.cmd` 在无独立 node 的 Electron 宿主上回退到 `ELECTRON_RUN_AS_NODE`（#575）。
- 修复：`appendPathEntry()` 的 undo 增加单次防重，重复调用不再多次扣减引用计数、提前把仍在使用的启动器目录移出 `PATH`（#575）。

### 工作区搜索与动态指令刷新稳定性修复（#579）

- 工作区搜索在任一分支触达 `maxDepth` 时不再中止整场遍历：深度截断只剪掉该分支，同目录其它条目与队列中剩余目录继续扫描（#579）。
- 内容搜索跳过 FIFO、设备等非普通文件，避免对非普通文件发起读取而阻塞共享 SFTP 通道（#579）。
- `matchGlob` 改为动态规划匹配通配符，消除多个 `*a` 片段加不匹配后缀引发的正则回溯（ReDoS）阻塞 Node.js 主线程的问题（#579）。
- 动态远端指令刷新只在明确"路径不存在"（ENOENT/ENOTDIR/SFTP 状态码 2）时判定指令已删除；超时、断连等瞬态错误不再注入虚假的 `Removed on the remote host` 提示（#579）。
- 动态远端指令刷新只把真正纳入单条消息字节预算的指令标记为已注入，因单轮超预算被裁剪的指令会在后续轮次重新投递（#579）。

### Windows 平台探测与自更新 bundled 校验修复（#577）

- Windows 远端在 `shell: 'native'` 提前返回前先探测 sshd 默认 shell 并一并返回，修复 PowerShell `DefaultShell` 宿主上 `rw_exec` 因回退为 `'cmd'` 生成 `cd /d "…" && …` 而全部失败的问题（#577）。
- PowerShell `DefaultShell` 宿主改用 `Test-Path -LiteralPath` 探测 Git Bash、展开 `$env:LOCALAPPDATA` 候选路径，并校验 `where bash` 退出码且只接受 Windows 路径行，修复 cmd 括号语法被 PowerShell 先行解析、`%VAR%` 不展开以及 profile banner 被误当 bash 路径的问题（#577）。
- `prepareBundledUpdate()` 对候选包仍严格校验完整依赖闭包，但已安装旧目录改为宽容收集实际存在的 bundled 包根，修复旧安装缺少 bundled manifest（待自愈）或传递依赖被包管理器提升到上层 `node_modules` 时报 `UPDATE_REQUIRES_REINSTALL` 中止自愈与更新的问题（#577）。

### 双向同步与记忆库同步修复（#576）

- `lib/ignore.js` 为无尾部斜杠的规则同样生成「祖先目录」匹配：`.dsh-remote-ignore` 写 `secrets`（不带 `/`）时，`pushOneFile`/autoPush 不再把 `secrets/prod.key` 上传；`.dsh-remote-meta.json` 按大小写不敏感跳过，避免大小写变体覆盖镜像的机器绑定记录。
- `pushOneFile` 统一用规范 POSIX 相对路径查询/写入同步快照（Windows 反斜杠与 `./` 前缀不再绕过 `both-modified`/`remote-modified` 冲突保护，也不再写入重复键），并在远端文件缺失时先 `mkdirRemoteDirs()` 创建父目录，修复 autoPush 监听本地新建子目录时上传失败的问题。
- `syncTree`/`pushTree` 记录本轮 `seen` 集合，只在完整无错扫描后清理已删除条目的旧快照并准确统计 `staleRemote`/`staleLocal`，同名文件重建时不再因残留快照产生假冲突。
- 记忆库 git 同步不再用 `git add -A` 提交可变的 `manifest.json` 与 `*.tmp-*`，遇到冲突时只中止同步自身发起的 rebase，保留用户手动操作的状态；`ensureRemoteDir`/`peerPush`/`peerPull` 改用 `paths.js` 跨平台路径助手，Windows 远端不再拼出以 `/C:` 开头的盘符路径（#576）。

### 远程 Git、远端文件与本地工作区安全修复（#574）

- 修复 Windows 远端启用 `persistentPowerShell` 时 Git 接口把 POSIX 引号脚本直接交给 PowerShell 执行的问题（所有 Git 接口返回 500，工作区路径含 `'` 可注入语句）：`listRemoteCheckouts` 与 `inspectRemoteGit` 现在按“不支持的 Shell”降级，不再下发命令。
- 修复工作区为外层 Git 仓库子目录时 `action=graph`/`action=commit` 泄露兄弟目录提交与 diff 的问题：本地工作区先校验 `pool.checkPath(repo)`，存在 `prefix` 时用 pathspec 裁剪 `log`/`diff-tree`/`diff`。
- 修复 `listRemoteDrives` 从英文 `Drives:` 标签误造 `S:\`、不检查退出码就解析失败输出，以及 Git Bash 下 `cmd /c` 被 MSYS2 路径转换、探测输出被误当成盘符导致其余盘符缺失的问题（改为先探测已挂载盘符，且只在退出码为 0 时解析输出）。
- 修复远端预览把无后缀文件名（如 `png`、`svg`）误判为图片，以及 `previewRemoteFile`/`captureRemoteFile` 未拒绝 FIFO/设备文件、小文件走无界 `readFile` 的问题：现在检查 `isFile()` 并优先使用有界 `readPartial(0, cap + 1)`。
- 修复本地工作区 `readdir` 中单个临时文件消失（或不可读）就让整份列表误报 `missing: true`，以及 `rename` 在 exFAT/SMB 等无硬链文件系统和纯大小写改名时失败的问题。
- 修复 `planLiteralReplacement` 把裸 `\r` 当换行归一化、静默改写文件字节并造成匹配混淆的问题（现在只归一化 `\r\n`）。

### 路径与 HTTP 路由安全边界修复（#573）

- 全平台以大小写不敏感方式拦截镜像根目录的 `.dsh-remote-meta.json`（macOS 默认大小写不敏感，远端可借此覆盖本地机器绑定记录），并在复用旧镜像时同时收紧镜像根目录与机器目录的 `0700` 权限。
- `/dsh-remote/fs` 的 `remove` 与 `rename` 一致改用 `remoteDirname(p) === p` 判定文件系统根，拒绝递归删除 Windows 盘符根与 UNC 共享根。
- `/dsh-remote/download` 在客户端已中断（`res` 已销毁/关闭）时立即失败，不再永久挂起并泄漏分块缓冲；远端文件变小时中止响应，避免静默截断。
- `/dsh-remote/ls` 在 `detect()`/`sftp()` 之后回填主机身份，并发切机时不再把新主机列表标记为旧主机；`revealLocal` 兼容软链/junction 形态的 `$DSH_HOME`。
- `/dsh-remote/home` 仅裁剪换行与首尾空白，保留含空格的家目录；Desktop Fetch 传输向 `/dsh-remote/local-pick` 透传请求头，恢复 #384 的远端浏览器判定。
- `encodeSegmentSafe` 对齐 DSH 的 `~XXXX` 会话目录编码，`lookupSessionCwd` 改用 `lstatSync` 并校验日志头的 `id`，避免会话目录编码失配与跨会话绑错主机（#573）。

### 长时间运行状态回收（#570）

- 已完成的异步任务（rw_sync / rw_push）增加 30 分钟过期与 200 条上限，不再在进程内无限保留结果。
- agent 结束时清理动态指令注入 tracker 与记忆召回已投递标记，长期运行不再按会话累积。

### IDE 模式保留对话滚动位置（#569）

- 进入 IDE 模式时先设置面板位置和尺寸，再启用固定定位，保留对话的阅读位置，不再跳回会话开头。

### 远程工作区选择器（#566）

- 添加工作区时可以在当前远程目录下新建文件夹。创建成功后自动填入路径，确认后再打开。重名、权限不足或切换主机时会显示错误。

### HTTP 路由健壮性与官方环境生命周期修复（#556）

- `/dsh-remote/status` 移除对 `URLSearchParams.get('sessionId')` 的二次 `decodeURIComponent()`，避免含 `%` 的会话 ID 抛出未捕获 `URIError` 或查找失配。
- `/dsh-remote/environment` 改用 `parseJsonObject` 校验请求体并透传 `readBody` 的 HTTP 状态码（如 413），修复 POST `null` 触发未捕获 `TypeError` 的问题。
- `syncOfficialToolRestriction()` 返回异步清理 Promise 以消除与 `system-prompt/assemble` 的竞态；`officialSelections` 改用 `WeakMap` 并在 `agent/disposed` 时移除，避免长期持有已销毁的 `Agent` 实例。

### 远端执行、取消信号与跨平台桌面调用修复（#550）

- `rw_exec` 在无 Git Bash 的 Windows 远端上按实际默认壳使用 `cd /d` 或 `Set-Location -LiteralPath` 切换工作目录，并在 OpenSSH 启用 `persistentPowerShell` 时不再拼装 Git Bash `/c/...` 挂载路径。
- `rw_dsh_install` 向 `pool.exec()` 透传 `exec.signal`，使取消工具调用能及时中止远端安装命令。
- `openLocalPath` 仅在 Windows（`explorer.exe`）上忽略非零退出码，Linux/macOS 退出非零时正确回报失败；`runPick` 在 Linux 下识别 `zenity`/`kdialog` 取消退出码 `1` 并返回 `{ cancelled: true }`。

### 沙箱门禁加固（#551）

- `sandboxModeFor()` 在宿主已挂载 `sandboxPolicy` 但 `resolve()` 抛错或返回未识别模式时严格 fail-closed 为 `read-only`，不再回退到 `danger-full-access`。
- `rw_sync` 增加 `requireRemoteSandbox(exec, 'write', ...)` 检查，阻止 `read-only` 会话批量改写本地镜像文件。

### 凭据加密切换与 `rw_connect` 持久化修复（#553）

- 修复 `upsertMachineRecord()` 在开启加密但未重输密码时把明文留在 `machines.json`、前端传 `encryptPassword: false` 无法关闭加密、以及钥匙串→明文迁移失败时把 `credentialBackend` 改写为 `plain` 导致凭据孤立的问题。
- 修复 `rw_connect` 未传 `privateKeyPath` 时覆盖清空已有私钥路径的问题，并在更新钥匙串机器密码时经由 `persistPassword()` 持久化而非明文覆写。

### 端口转发与断开会话隔离及校验（#554）

- `rw_forward` 与 `rw_disconnect` 拦截本地会话，阻止误操作其他会话的活动连接池与转发；`rw_forward` 亦拒绝跨机绑定会话操作非当前激活机。
- `rw_forward` 按 `machineId` 隔离端口转发查重与删除，目标变化时替换已停止的旧定义，并严格校验 `listenPort` 与 `targetPort` 为 `1..65535` 整数。

### 同步、记忆导出与动态远端指令修复（#555）

- `rw_memory_export` 在写入 `.dsh/MEMORY.md` 前调用 `mkdirRemoteDirs()` 创建远端 `.dsh/` 目录，修复首次导出报 SFTP `ENOENT` 的问题。
- 动态远端指令注入（`tools/result`）改用 `resolveRemoteWorkspacePath()` 解析工作区相对路径与本地镜像路径，并在确认存在子目录候选且取得 SFTP 会话后才记录 30s 节流。
- `rw_sync` 执行期间挂起并排空对应镜像目录的 `autoPush` 监听事件与回传，消除长耗时同步与 `flushAutoPush` 并发反向回传竞态。

### 路由校验、IPv6 终端、取消派发与审计读取（#535）

- `askpassHelperSource` 直接向 `http.request(url, ...)` 传入 `URL` 对象，修复 IPv6 回环地址下终端密码登录报 `ENOTFOUND [::1]` 的问题。
- `execWithOptionalPromotion()` 在启动后台 job 前检查 `signal?.aborted`，已取消调用不再派发远端命令。
- 修复 `readAuditTail()` 倒序读块恰好落在 `\n`/`\r\n` 边界时误裁掉首条完整日志的问题。
- 补齐 `/dsh-remote/fs` `rename` 缺参校验、`/dsh-remote/term-secret` 非对象 body 与异步凭据异常处理、以及 `/dsh-remote/forwards` `define` 对无效 `targetPort`（`0`/`'abc'`）的严格 400 校验。

### 凭据读取（#530）

- 修复 Windows 读取旧版无前缀 DPAPI `.bin` 密码文件时返回原始 Base64 而非明文的回归问题。
- macOS/Linux 系统钥匙串读取仅去除命令末尾换行符，不再裁剪密码自身的首尾空白字符。

### 自动更新回滚锁清理（#533）

- 修复自动更新执行 `applyUpdate(..., { retainRollback: true })` 期间切换更新模式或停止自动更新后跳过 `reload()` 却未清理 `pendingRollbacks`，导致后续更新永久报 `update already in progress` 的问题。

### 前端界面交互修复（#531）

- `PromptDialog` 仅在无宿主 `Modal` 回退路径注册 `document` 键盘监听，且忽略 IME 组合输入与已消费事件，修复按回车双重提交与中文输入法选词回车误提交。
- 修复 `DirPicker.goUp()` 在顶层目录返回上级时传入 `toIndex = 1` 导致在两层目录间死循环来回跳的问题。
- `fwdAction()` 返回 Promise，修复“切换主机并启动转发”提前解除忙碌态的问题。
- 修复 `better-sidebar` 下全部折叠与搜索定位展开多级父目录时因读取过期 `props.tab` 导致展开状态持久化被覆盖的问题。

### 远端搜索上下文行（#532）

- 修复 `rw_grep` 在 POSIX `rg`/`grep` 快速路径下 `contextLines > 0` 时丢弃 `-<行号>-` 上下文行（及上下文正文含 `:数字:` 时错解析路径与行号）的问题。

### SFTP 分段读取（#526）

- `readPartial()` 循环读取直至读满请求字节数或遇到 EOF，修复在单包上限较小的 SFTP 服务端上大文件编辑、预览与搜索被提前截断或误报 409 冲突的问题；同时保护 `length <= 0` 与异步回调内同步异常，确保句柄正确关闭。

### SSH 连接池与 OpenSSH 后端（#528）

- 修复 `SshPool` 跳板机连接在目标断连重连后未关闭旧 `proxyPool` 导致的连接与保活定时器泄漏。
- `SshPool._sftp()` 在 `client.sftp()` 同步或异步报 `Not connected` 时自动 `invalidate()` 并重试一次。
- 修复 `SystemOpenSshPool` 持久 PowerShell 会话硬编码 `BatchMode=yes` 且忽略 askpass/密码凭据的问题。
- 修复 `SystemOpenSshPool._openSftpChannel()` 在异步读取密钥后未校验 `epoch` 导致覆盖或泄漏 `ssh -s sftp` 子进程的竞态。

### Web Attach 生命周期与并发保护（#529）

- 修复 `/dsh-remote/web-attach` 在异步关闭期间与并发 `open` 竞态导致误删新隧道映射的问题，并透传 400/413 HTTP 状态码。
- 修复 `WebAttach._restartRemote()` 丢失 `dshHome`/`profile` 参数以及启动超时未清理新建远端进程的问题。
- `WebAttach.close()` 入口即标记 `closed = true`，避免关闭过程中与 `_refreshRemotePort()` 竞态误拉起新实例。
- 修复 `localPortStart: 0` 记录端口 `0` 导致生成无效 `:0` URL 的问题，以及 `existingUrl`/复用常驻实例重连后 `lastError` 残留 `'ssh connection closed'` 的问题。

### SSH 配置解析与托管块（#527）

- 修复托管块定位、冲突检测与更新未识别 `Host=`/`Match=`/`Port=` 等号写法，导致紧随其后的用户未托管块被吞并、篡改或误删的问题。
- 修复 `parseProxyJump` 无法解析带方括号的 IPv6 跳板地址（如 `alice@[2001:db8::1]:2222`）的问题。
- 修复自定义目录配置中非 glob 相对 `Include` 未在 `~/.ssh` 缺失时回退到 `callerDir` 的问题，以及 `%l` 误展开为短主机名的问题。

### Studio Worker 与工作流（#525）

- 修复 `containers` 操作因 `STATE` 为 `None` 在访问 `STATE / "jobs"` 时必然抛出 `TypeError` 的崩溃。
- 修复在 Studio worktree 中执行 `checkpoint` 时因 `STATE.parent` 校验误跳过全部文件的问题（同时保留主目录下拒绝读取私有状态目录的保护）。
- 非交互 Git 执行显式设置 `GIT_EDITOR=:`，修复 `cherryContinue` 与 `revertContinue` 拉起交互编辑器导致失败或超时的问题。
- 修复 `StudioFlows` 在停止期间目标会话失效或切换工作区时永久卡在 `stopping` 且无法删除的问题。

### 多机连接池隔离与目标同步（#552）

- 启动时保留插件级默认策略基线，`applyActiveMachine()` / `clearActiveMachine()` 不再将当前激活机的 `hostKeyMode`、`shell`、`backend`、`proxy` 等污染给其他会话绑定连接池；`poolForMachine()` 正确传递每机 `shell`。
- `poolForMachine()` 的 `passwordResolver` 改为动态读取最新机器记录，修改凭据/策略/跳板机/shell 时统一经由 `setTarget()` 刷新连接与清理缓存密钥。
- `SshPool.setTarget()` 与 `SystemOpenSshPool.setTarget()` 支持显式清除 `proxy`；`rw_connect(save: false)` 不再残留上一台机器的跳板机或工作区，并正确解析字面主机在 `~/.ssh/config` 中的配置。
- `setCurrent()` 指纹纳入 `~/.ssh/config` 解析结果，并在写入 `~/.ssh/config` 后失效旧指纹。

### DSH 0.4.0-alpha.1 兼容

- 在 `engines.dsh`、`dsh.engines.dsh` 与 `@deepseek-ai/dsh-*` peerDependencies 中声明支持 DSH `0.4.0-alpha.1`，并将 `@deepseek-ai/cordis` peer 范围扩展以兼容 `~4.2.2-alpha.3`，同时补充兼容性单测与 Agent 验收矩阵。
- 适配 DSH `0.4.0-alpha.1` 的官方远程执行宿主服务变更（`execHostPolicy` + `execHosts` 取代 `toolExecHosts`），保留对 `0.3.0`（`toolExecHosts`）与 `0.2.3-alpha.4`（`toolEnvironments`）的兼容。

## 2.1.2 — 2026-12-24

### DSH 0.3.0-rc.5 兼容

- 在 `engines.dsh`、`dsh.engines.dsh` 与 `@deepseek-ai/dsh-*` peerDependencies 中声明支持 DSH `0.3.0-rc.5`，并同步补充兼容性单测与 Agent 验收矩阵。

### 记忆库召回与同步冲突副本（#534）

- `createMemoryStore().recall()` 在各作用域内先过滤已被 `supersedes` 取代的旧记忆，避免过期记忆继续注入新会话并挤占召回配额。
- `adoptPeerFile()` 处理同名不同内容冲突时生成合法条目 ID 与文件名并同步更新 frontmatter `id`，确保对端副本对 `list()`/`search()`/`recall()` 正常可见。
- 同名分歧的重复 `adoptPeerFile()`/`peerPull()` 会按内容复用已生成的合法副本，不再持续增加重复文件或扩散到 `list()`/`search()`/`recall()`/push。
- 冲突副本换新 ID 时仅改写原始 frontmatter 的 `id`，保留未知字段、正文及既有 `supersedes`/`tags`/`origin`；无法解析的同名对端文件不再落盘占用池容量。

### 本地目录、终端与端口转发（#513–#516）

- 本地目录选择器只读取名为 `path` 的参数，能正确处理空格和加号。路径编码不完整时，解析参数不再触发 HTTP 500。
- 同时打开多个终端时，正在连接的终端也计入 8 个会话的上限。修复中文和表情符号跨 SSH 数据包时出现乱码的问题。
- PowerShell 子进程退出或写入失败后可以重试。旧进程的退出通知和已完成命令的取消信号不会中断后续命令。
- 保存端口转发配置时，写完临时文件再替换原文件，并保留已有的符号链接。反向转发找不到有效目标时会拒绝连接，连接失败时会清理通道。

### Git 差异视图（#501、#504、#505）

- 后台轮询或窗口重新获得焦点时，Git 状态未变就保留当前差异和进行中的请求。更新同一文件的差异时保留滚动位置。手动刷新和失败重试仍会重新读取差异。

### 引用代码到对话（#502）

- 在远程文件编辑器或只读代码视图中选中代码，点击「引用到对话」即可把代码、文件路径和行号加入当前会话的输入框。内容不会自动发送。

### 开发依赖（#507–#510）

- 开发环境的 DSH 依赖统一使用 0.3.0-rc.4。支持的宿主版本范围保持不变。

## 2.1.1 — 2026-12-22

### 远程会话中的本地文件（#458）

- 在 Windows 上连接 POSIX 远端时，点击镜像外的盘符路径或 UNC 共享文件链接，会用 DSH 本地查看器打开。相对路径、镜像内文件和远端绝对路径继续读取远端内容。

### IDE 侧栏宽度（#368）

- 补充左右侧栏宽度的调整与重置说明，并增加刷新后恢复宽度的回归测试。普通模式的共享侧栏仍由 DSH 管理。

### SSH 连接和工作区

- 仅支持键盘交互认证的 SSH 主机现在可以使用钥匙串中保存的密码（#473）。首次连接时，OpenSSH 接受主机密钥的提示不会再中断反向转发（#480）。
- 保存 SSH 配置时先写临时文件，再原子替换原文件。保留已有的符号链接，目标无法解析时停止写入（#476）。
- Windows 盘符路径和 UNC 路径按大小写不敏感的方式比较，POSIX 路径仍区分大小写（#479）。
- 本地非 Git 工作区可以发现子仓库。执行 Git 命令前会检查本地目录是否属于工作区（#491）。
- 在文件管理器中定位镜像文件时，按系统规则比较路径，并拒绝经过镜像内部符号链接的路径（#492）。

### 文件和记忆同步

- 同步状态损坏或读取失败时，暂停自动推送并提示冲突风险。确认改动后可用 `force=true` 手动重建状态。保存状态失败时也会提示（#477）。
- 远程指令索引首次扫描失败后，下一次组装提示词时可在一分钟的等待期后重试（#478）。
- `rw_upload` 在受限写入模式下只允许上传工作区镜像内的文件，并检查文件类型、符号链接及大小限制（#481）。
- 记忆同步保留远端清单中的独有条目，过滤无效文件名，并正确显示 Git 同步的忙闲状态（#493）。

### 自更新

- 运行依赖或随包分发的依赖版本发生变化时，停止原地更新并提示重新安装（#474）。
- 自更新热切换失败时尝试恢复旧版文件并重新加载。自动更新在当前进程中跳过切换失败的版本，继续检查新版（#475）。

## 2.1.0 — 2026-12-22

### Git 工作树和提交历史（#464、#465）

- 在 IDE 文件树或「工作区文件」顶部切换工作树。搜索和相对文件链接跟随所选目录，Agent 的工作目录和会话绑定保持不变。
- 在 Git 页签打开「提交历史」，分页浏览提交，查看每个文件的改动、增删行数和语法高亮。点击父提交可继续回溯，合并提交默认与第一父提交比较。
- 修正提交图中分支与合并连线指向错误节点的问题。

### 远程编辑和会话权限（#457、#466、#467）

- `rw_read_file` 显示文件的换行风格和 BOM 信息。把读取结果中的多行文本交给 `rw_edit` 时，LF 和 CRLF 可互相匹配。写回保留 BOM，混合换行文件按命中行的风格写入。
- `rw_move` 同时检查源和目标路径。只读会话会拒绝 `rw_push`、`rw_dsh_install` 和 `rw_memory_peer` 的推送操作。

### OpenSSH 主机密钥迁移（#468）

- 如果旧版的 `<DSH_HOME>/remote-workspaces/known_hosts` 仍存在，OpenSSH 会同时读取 `~/.ssh/known_hosts` 和旧文件，向前者追加新接受的密钥。迁移期间这份列表会覆盖 SSH 配置里的自定义 `UserKnownHostsFile`。
- 同一主机在两份文件中的普通密钥不一致时，任一记录匹配都可能通过校验。请核实指纹并检查两处记录。确认所需记录都已迁入 SSH 实际使用的文件后，再将旧文件移出原路径。此后由 SSH 自行选择文件。原生后端继续使用独立的 JSON 记录。

### 命令名检查和桌面启动冒烟（#469）

- `check.mjs` 检查 `registerCommandDefinitions` 中的命令名，找不到任何字面命令定义时会报错。
- `boot-smoke.sh` 和 `dev-run.sh` 支持用 `DSH_APP_RESOURCES` 指定安装位置，也会查找系统、用户和本地开发安装。测试可通过 `DSH_HARNESS_SEARCH_DIRS` 替换默认搜索范围。
- CI 会报告启动失败。未安装桌面版时默认跳过，设置 `REQUIRE_SMOKE=1` 可要求必须安装。冒烟默认使用已安装的 profile，设置 `SMOKE_FROM_REPO=1` 可在临时副本中验证当前仓库的插件入口。

## 2.0.1 — 2026-12-20
### 支持 DSH 0.3.0-rc.4（#452、#461）

- 修复 DSH 0.3.0-rc.4 拒绝安装或加载 2.0.0 的问题。保留原有宿主支持，补齐插件和依赖的 rc.4 兼容声明。
- 如果插件市场仍选中 2.0.0，请在「添加插件」中输入 `dsh-remote@2.0.1`，安装后重启 DSH。无需关闭版本检查。
- 从会话轮末的改动汇总打开文件时，沿用该会话的远程工作区，避免误读本地文件。

## 2.0.0 — 2026-12-17
### 通过 AI 工作记录回看远程开发过程

- 新增任务概览、代码影响、构建测试、性能曲线、实时资源、多 Agent、交付物和架构图。
- 默认展示 AI 工作记录，按轮汇总远程调用、编辑差异、失败和重试结果。原操作面板收进「手动工具」。
- 新增远程工作台。沿用会话绑定，禁止脱离远程会话或在官方执行后端下借用插件执行。
- 增加手动及按轮快照、净差异、文本补丁导出、按文件或块撤销，以及可选的文件树和编辑器自动刷新。
- 远程持久化任务支持 SSH 断线后按字节恢复日志、停止、退出码、容器命令和产物下载。
- Git 写操作独立确认。支持暂存、提交、分支、储藏、冲突处理、合并、推送及草稿 PR / MR。
- 支持在独立远端 Worktree 创建多个 DSH 会话，分别分配任务并查看进度与修改。
- 新增 LSP 查询、重命名预览、断点运行、跨会话流水线、定时执行、SSH 服务预览，以及供 Agent 查询的 `rw_studio` 工具。
- 实时资源和手动工具要求 POSIX 远端及 Python 3.9+。从 1.x 升级无需重新配置 SSH。详见[升级与工作台指南](https://github.com/flymysql/dsh-remote/blob/main/docs/studio.md)。

## 1.6.12 — 2026-12-17
### 支持 DSH 0.3.0-rc.3，改为手动检测 SSH 连接（#446、#447）

- 1.6.11 在 DSH 0.3.0-rc.3 启动时会被跳过。新版补齐 rc.3 的兼容声明和 native、PTC 验收，保留此前支持的版本。
- 打开设置、轮询、切回窗口和刷新 SSH 配置时不再自动登录主机。点击「检测连接」只检测所选主机，检测期间重复点击不会发起新请求。

### 会话轮末汇总远程改动（#403）

- 在提供轮末展示接口和工具结果元数据的宿主中，按文件汇总本轮成功的写入、编辑和追加。展开可查看每次改动，点击文件路径可打开远端文件。
- 同一文件多次修改只计一个文件，行数按各次操作累计。缺少完整差异时标注统计不完整。展示使用已记录的工具结果，不会写入本地镜像。

### 远程工作区指令（#448）

- 初始扫描和子目录动态加载都支持 `AGENTS.local.md` 和 `CLAUDE.local.md`。同一目录先读取公共规则，再读取个人规则。个人规则也会进入模型上下文，请勿在其中保存密钥。镜像中未同步的修改会保留。

## 1.6.11 — 2026-12-16
### IDE、Git 和连接稳定性

- IDE 窄窗口中，从文件树打开终端会自动切到编辑区。桌面端工具栏按钮明确排除窗口拖拽。切换 Git 工作树后，差异、状态刷新和轮询跟随所选工作树，旧请求不会覆盖新结果。（#405、#441）
- 修复 SSH 断线重连、SFTP 子通道超时、换连接后转发意外停止、自动上传监听器异常和客户端资源清理问题。（#408、#410、#412、#437、#443）

### 工作区和更新保护

- 超出 1 MiB 的请求返回 HTTP 413，正确处理分块传入的中文。加强浏览器请求来源检查，Web 附加只使用已配置的启动和发现命令。（#406、#425、#433）
- 加强终端镜像识别、SSH 配置、OpenSSH 跳板机参数和多级代理凭据保护。切换主机时重置认证选项。（#414、#416、#418、#439）
- 规范 Windows UNC 路径，约束记忆同步目录及 Git 工作树范围，上传时跳过符号链接。（#421、#423、#429、#431）
- 避免同一进程同时更新同一安装目录，限制解压大小并检查包完整性。恢复主模块的发布前检查。（#427、#435）

## 1.6.10 — 2026-12-14
### 修复 DSH 0.3.0-rc.2 无法加载插件（#402）

- 1.6.9 的兼容范围缺少 `0.3.0-rc.2`，DSH 会在启动前跳过插件。升级到 1.6.10 后即可在 rc.2 上启用，原有版本支持保持不变。
- 新增 rc.2 的 native 和 PTC 验收，覆盖插件加载、远端文件操作、编译与官方 SSH 执行主机切换。

## 1.6.9 — 2026-12-14
### 兼容 DSH 0.3.0-rc.1（#397、#393、#394）

- 新增对 `0.3.0-rc.1` 的精确支持，保留原有 0.1 和 0.2 版本范围。后续 RC 和正式版仍需单独验证。
- `rw_environment` 支持新版官方 SSH 执行主机和旧版 Environment，可在同一 SSH 别名绑定的工作区显式切换，默认沿用插件 SSH。

### 修复 Windows 远端执行和写入（#395、#398、#399、#400）

- 远端 OpenSSH 使用 PowerShell 时，`rw_exec` 通过调用运算符启动 Git Bash，避免解析 `-s` 失败。cmd.exe 和 POSIX 默认 shell 继续使用原调用方式。
- `workspace-write` 现在能识别工作区内的 Windows 盘符路径，例如 `D:\work\file` 和 `/D:/work/file`。仍会拒绝跨盘、同级目录和越界写入。请给文件工具传带盘符冒号的路径，Git Bash 的 `/d/work` 不会自动映射。

## 1.6.8 — 2026-12-09
### 修复：非当前主机的端口转发可以直接切换并启动（#392）

- 转发行现在显示所属主机及「当前」标记；属于其他主机的转发提供「切换到该主机并启动」，先调用 `/dsh-remote/current` 并核对返回的主机身份，再启动隧道。切换失败或宿主未确认目标身份时绝不继续启动，服务端原有的 `machineId` fail-closed 校验保持不变。
- 已保存主机的「…」菜单新增「设为当前」，主机行也显示当前标记；不再需要离开设置页寻找切换入口。跨主机启动失败的服务端文案现在同时给出转发所属主机与当前主机名称，便于自查。
- 新增真实 React 交互回归：覆盖切换→启动的请求顺序、失败/旧宿主身份不符时禁止启动、主机菜单切换，以及具名错误；同步更新主机操作面板测试。

### 修复：远程浏览器不再把系统对话框弹在宿主屏幕上（#384 / PR #385）

- 经隧道/反向代理/局域网访问 web UI 时，「本机 → 打开」不再在宿主屏幕弹出一个远程用户看不到也点不到的文件夹对话框（浏览器会卡在「打开中…」直到 120 秒超时）。代理头（`cf-connecting-ip` / `true-client-ip` / `x-real-ip` / `x-forwarded-for`）或非 loopback 的 socket 对端任一证实浏览器不在本机时：宿主带 browse 能力则直接返回应用内目录浏览器，否则立刻 409 并提示手动填路径；宿主自己的 native picker（DSH Desktop 的 koffi 对话框）同样受此门控。`DSH_REMOTE_ALLOW_REMOTE_DIALOG=1` 为 X11/VNC/远程桌面等能看到宿主屏幕的场景保留旧行为。

### 修复：~/.ssh/config 里的 ProxyCommand 现在走系统 OpenSSH 后端（PR #370）

- 一个只能经 `~/.ssh/config` 的 `ProxyCommand` 到达的主机原先被交给 native（ssh2）后端：解析器保留了 `proxyCommand`，但 ssh2 无法执行本地命令，于是直接拨号解析后的地址——在只有跟跳机才能到达的环境里必然握手超时（#351 修了显式 `proxy` 配置路径，这是配置文件路径）。现在这样的目标标记 `requiresSystemSsh` 并钉在 openssh 后端，以别名拨号（不带 `-l/-p/-i`，让 ssh 自己展开 Host 块）；ProxyCommand 优先于 ProxyJump，与 ssh 一致，且不再携带任何跳板 proxy。后端选择与连接目标决策抽为纯模块（`lib/backend-choice.js` / `lib/connect-target.js`），带 13 个单测；「测试连接」探测与真实连接使用同一后端决策。

## 1.6.7 — 2026-12-03
### 安全：凭据红线与文件权限收紧（#375 / #376）

- **`rw_memory_write` 红线覆盖各 shell 拼写（#375 / PR #377）**：`` 边界无法命中 `AWS_SECRET_ACCESS_KEY`、`DB_PASSWORD`、`GITHUB_TOKEN` 这类前缀式变量名（`_` 是单词字符），现已支持标识符前后缀；新增 `uri-credential`（`scheme://user:pass@host`）、`session-header`（`Cookie: session=…`、`Authorization: Basic …`）、`shell-set-assignment`（fish `set -gx`）、`powershell-env-setter`（`[Environment]::SetEnvironmentVariable`）、`windows-credential-cli`（`cmdkey /pass:`、`net use … /user:`）五组模式。占位符与普通散文放行规则不变。
- **插件数据树私有权限（#376 / PR #378）**：审计日志（含远端命令原文）改为创建即 0600 并对既有文件 chmod；镜像根与镜像目录创建 0700、再次打开时收紧。轮转经 rename 权限保留；Windows 上 chmod 为 no-op，由用户配置文件 ACL 决定。

### 修复：终端凭据桥失效时回退交互式密码输入（#380 / PR #381）

- 保存密码的凭据桥返回 401 / 超时 / 坏响应时，不再被强制 askpass 卡死：先探测桥，失败则复用 plain-login 语义（移除本次启动的 cd-and-exec 远程命令，保留 `-tt` / 目标用户 / 端口），用户手动输入密码；200 且返回有效密码时保留原自动 cd 与强制 askpass。带回退提示（中英文）。

### 设置页：IDE 按钮开关与自动展开统一控件（PR #379）

- 「显示「IDE 模式」按钮」原先独立复选框，与紧邻的宿主 Switch 不一致；现统一为宿主 Switch（无 Switch 时回落 RwCheckbox，行为不变）。

## 1.6.6 — 2026-12-03
### 安全：保存密码不再出现在子进程命令行（#372）

- **macOS** 不再 `security add-generic-password … -w <密码>`（明文进 argv），改用官方 `-X <hex>` 通道：密码以 UTF-8 十六进制传递，无明文。`security` 的交互提示读的是 /dev/tty 而非 stdin（Apple SecurityTool 源码证实），headless 下无法脚本化喂密码，故不采用提示路径。
- **Windows** 的 DPAPI 保护脚本改为从 stdin 读密码（`[Console]::In.ReadToEnd()`，控制台输入编码显式钉为 UTF-8，5.1 默认 legacy 代码页会损坏非 ASCII 密码）；读回路径输出 base64 由 Node 按 UTF-8 解码，避开控制台输出代码页的有损转换；新 .bin 密文带版本前缀，避免密码文本本身恰为合法 base64 时的读回歧义（兼容旧文件）。已在 Windows PowerShell 5.1 上验证 ASCII、引号/$、中日韩+重音字符、emoji 密码逐字节往返。

### 修复：persistentPowerShell 已结束命令的定时器不再误杀后续命令（#373）

- 取消/超时/worker 崩溃的命令原先留下未清除的 deadline，到点后 `close()` 掉**当前** worker，把后续长命令（含提升出的后台任务）判为 CLOSED。现在所有结算路径统一走 `_settle()`：删除 pending、清定时器、恰好 resolve 一次。
- 输出中以结果标记 `__DSH_PWSH_RESULT__` 开头的非帧行（`Write-Host` 等绕过采集的原始 stdout）不再导致整个会话 `_failPending`，只如实判失败当前命令，后续正常结果帧照常解析。

### 修复：agent 验收在首次 rw_read_file 后卡死（#366）

- **根因**：#349 的远程 HOME skills 扫描会通过同一连接 SFTP 访问 fixture 工作区之外的路径（`$HOME/.dsh/skills` 等），而测试 harness 的 fake SFTP 处理器（`test/harness/fake-ssh.js`）对界外路径在 ssh2 事件回调里**直接 throw**。ssh2 吞掉异常并在不回包的情况下杀死 channel/连接：连接上所有后续请求（包括 agent 第一步的 `rw_read_file` 的 stat/readFile）只能等逐个操作超时（默认 20s），远超验收脚车的轮询预算——六条矩阵腿全部停在 `status.step=1`。空基线 PR 不成立：`pull_request` 事件检出的是 head 与当时 main 的合并结果，而 #349 已在 main 上。
- **修复**：界外路径现在像真实 sshd 一样回 SSH_FXP 状态（读类 NO_SUCH_FILE、写类 FAILURE），永不 throw；所有 SFTP 处理器外加 `guarded` 包装作为兜底，任何意外异常都变成状态回包而不是逃逸进 ssh2 的 channel 数据处理。
- **验收脚本诊断增强**：`agent-web-e2e.mjs` 断言失败时输出完整 `status.error`、首个 tool call/result 对和 dsh web 子进程日志尾部，不再只有最后三条事件。
- **回归测试**：`test/issue366-sftp-outside-path.test.js` 用 disk fixture 验证界外路径得到干净状态回包、且同一连接上的后续操作立即恢复（修复前此测试复现“挂到 20s 超时”）。

## 1.6.5 — 2026-11-30
### 跨会话 / 跨工作区 / 跨机器的共享记忆 hub

- **新增 5 个模型工具**：`rw_memory_write` / `rw_memory_search` / `rw_memory_list` / `rw_memory_export` / `rw_memory_peer`。本地 hub（默认 `$DSH_HOME/remote-memory`，`memory.hubDir` 可改）存追加式不可变 Markdown 条目，分三个池：`global` / `projects/<id>` / `machines/<id>`。设计见 docs/design/memory-sharing.md。
- **跨会话**：远程会话启动时自动注入该项目/机器的最近记忆（`memory.autoRecall`，默认开）；`rw_exec` 达到阈值后提示一次沉淀建议（`memory.digestSuggestAfter`，默认 12 次，0 关闭）。
- **跨机器**：项目身份机器无关——工作区里 `.dsh-memory/project.json` 声明 > git remote 归一化 > 路径哈希兑底，解析结果缓存进 mirror meta；机器身份复用 mirror 身份（alias 优先，重绑定不丢记忆）。
- **同步（均 opt-in）**：`memory.gitRemote` 把 hub 变 git 仓库（写入后 pull --rebase + push，条目不可变故合并恒为并集，多台本地主机共享）；`rw_memory_peer` 经 SFTP 与远端自治 agent 的 `~/.dsh/memory` 互推（union 合并，manifest 增量）；机器级条目默认不参与同步（`memory.syncMachineScope`）。
- **安全**：写入前凭据红线扫描（密钥/token/密码赋值一律拒写，`memory.denyPatterns` 可追加；peer 拉入同样过红线）；hub 目录 0600；写入进审计日志；`rw_memory_export` 可导出便携副本到工作区 `.dsh/MEMORY.md`。

## 1.6.5 — 2026-11-30
### 跳板机、HOME 技能、checkout 提交图与持久 PowerShell

- **同一跳板机的多目标连接修复（#351）**：系统 OpenSSH 的显式 `proxy` 改为携带完整参数的 `ProxyCommand`，内层 ssh 也继承端口/用户/私钥/StrictHostKeyChecking/BatchMode 等设置，不再卡在跳板机 host-key 提示后报 `Timed out while waiting for handshake`。
- **从远端 HOME 发现用户级技能（#349）**：新增 `remoteUserSkillDirs`（默认 `['.dsh/skills', '.agents/skills']`，`[]` 关闭）。相对路径只在登录用户 HOME 内解析，绝对路径必须显式 opt-in；非法 HOME 或 `/` 只跳过该机器用户根，不扫描无关目录。项目根优先级不变，用户 `.dsh`/`.agents` 为 380/480，自定义根递增。
- **多 checkout 与提交图（#353）**：`action=checkouts` 列出主仓库及其全部 worktree、以及子目录独立克隆；status/diff/graph 支持 `repoPath`。Git 页签新增 checkout 切换和 SVG 提交图，按 parents 计算 lane，合并提交也有边。
- **Windows 持久 PowerShell（#352）**：`persistentPowerShell: true` 时每个 pool 保持一个 pwsh runspace，跨 `rw_exec` 保留 cwd/env/模块；JSON-lines 任务与 Base64 结果帧避免转义歧义，超时/取消/关闭回收 worker。
- **CI 可靠性（#359）**：高亮编辑器等待行数与新文本并保留失败现场；coverage 单文件下限失败自动重跑一次并保留覆盖块证据，降低偶发 V8 块丢失导致的红 CI。

## 1.6.4 — 2026-11-30
### `rw_dsh_install`：可分类、可执行的安装失败诊断

- **每类安装失败都有类别与下一步（#323）**：`[network]`（SSH 传输、超时、registry 不可达）、`[permission]`（安装前缀不可写）、`[not-found]`（缺少 npm/pnpm/node+curl/wget）、`[platform-unsupported]`（Windows 远端没有可用 bash）、`[verification]`（安装完成但 dsh 不可运行）、`[cancelled]`（中途取消）。错误不再只是一个 exit code，网络错误会提示链路/代理，权限错误会提示安装前缀与 sudo/user-prefix。
- **安装后必须通过验证**：安装器返回 0 不代表可用；装后重新探测 dsh 的绝对路径与版本，找不到可运行二进制即抛 `[verification]`，不再把“装上了但不在 PATH”报成成功。已有幂等探测、npm/pnpm prefix 回退和“记录到会话绑定机器”的行为保持不变。
- **审计日志有界化（#321）**：`audit.log` 到 4 MiB 自动轮转并保留 `audit.log.1`，面板按尾部读取，不再一次把整个文件读进内存。
- **停止本地转发即断开既有连接（#319）**：停止本地端口转发时，除了关闭监听 socket，也关闭它已经接受的连接，不再出现“已停止但隧道仍通”的假象。

- **测试基建**：fake-SSH 关闭时等待 raw socket 的 close 事件并清理延迟回复/未结束的 exec channel，coverage 串行模式不再因测试资源未释放而失败；失败日志补充真实错误与原始输出。

## 1.6.3 — 2026-11-29
### 修复：SSH 多字节输出、会话头竞态与主机密钥读失败

- **SSH 流分块不再把中文/emoji 解码成乱码（#342）**：`rg --files` 文件名、后台任务输出以及 `pool.exec` / 系统 OpenSSH 的返回值，都改为每个输出流独立增量 UTF-8 解码。此前一个字符跨两个网络 chunk 时会变成 `�`，导致中文文件名搜不到、命令输出乱码。
- **会话日志头未写完不再被永久忽略（#344）**：#328 的索引提速会把第一次扫描得到的空 cwd 也缓存；如果会话目录已建、首条日志尚未落盘，该会话会一直被工作区列表和清理接口忽略。现在只缓存成功读取的 header，空结果下次重试，性能优化不变。
- **`known_hosts` 读失败改为 fail-closed（#346）**：内容损坏仍按既定 TOFU 重启；但暂时读不到文件（锁、权限、EIO 等）时不再把信任库当成空——`accept-new` 拒绝接受无法核验的新密钥，`forgetHost` 不写回，避免一次瞬时读失败造成信任降级或覆盖健康文件。

## 1.6.2 — 2026-11-29
### 修复：搜索快路径对齐、会话索引提速、关闭竞态与存储误隔离

- **搜索快路径与 walk 对齐（#327）**：rg 默认跳过隐藏文件、遵守 `.gitignore/.ignore`，于是 `.env`、`.github/**` 与被 gitignore 的本地目录在 POSIX 快路径上「搜不到」，而同一棵树的 SFTP walk 能找到（#304 那类静默漏结果）。现在带 `--hidden --no-ignore`（`.git/` 仍由插件自己的 `--glob=!.git/` 排除）；`--max-count` 是**每文件**上限，改为请求 `maxMatches + 1`，恰好填满时也能如实报截断。
- **工作区列表不再每次重读全部会话头（#328）**：会话日志首行（id/cwd）不可变，改为按目录缓存；每次调用只重读目录列表并刷新 `modifiedAt`。同一台 460 会话的机器实测：首次 660 → 340 ms，之后每次 600 → ~13 ms。
- **open 进行中的 close 不再漏关（#329）**：open 会持有多秒的 `attach.open()`，此前的 close 找不到条目就回「没有活动的远程界面」，随后 open 仍建起一条没人能关的隧道（本地监听 + 远端 `dsh web`）。close 现在先等待进行中的 open 再关闭；「停止远端」的 `/proc` 轮询从「至少 1 秒、最多 3 秒」改为 0.1 秒粒度（实测 1006 → 105 ms，仍在 ~1 秒内对拒杀进程如实报 FAILED）。
- **读取失败不再被当成损坏（#330/#331）**：`machines.json` 与 `known_hosts` 曾把**读错误**（杀软/同步盘/网络盘的 EBUSY/EPERM/EIO）也当作损坏改名隔离——前者会让机器列表整体消失，后者会静默丢弃所有已固定的主机密钥（下一次连接直接 TOFU 接受任何密钥）。现在只有解析/形状失败才隔离，读错误保留文件并上报；`known_hosts` 的告警按（文件, 原因）只打一次，`guard.lastError` 保留首因（存储事件移到 `lastIncident`），不再掩盖真正的连接错误。
- **镜像根可以是符号链接（#333）**：把 `~/.dsh` 或单个镜像软链到别的盘（Windows 上是 junction）时，`rw_sync`/下载曾以「必须是普通文件」拒绝一个目录。现在先解析镜像根再检查其**之下**的每一段：根本身允许是链接，镜像内部仍拒绝并给出具名错误。
- **浏览器下载提示回归（#334）**：http(s) 直下走 anchor 后不再返回文件名，「已下载到电脑」提示成为死代码；同时去掉 `target=_blank`，不再闪一个新标签页。

## 1.6.1 — 2026-11-29
### 修复：安装探针与 @ 补全的失败分类

- **`rw_dsh_install` 的探针从未真正运行（#324）**：探针脚本此前用 `'; '` 拼接多行，`for ...; do;` 在所有 shell 里都是语法错误——远端在第一条判断前就以 exit 2 退出。于是 `probeOnly` 对已装 dsh 的机器回答「未安装」，已安装分支成为死代码，普通调用会在可用安装上重跑 `npm install -g`。改为换行拼接，`report()` 统一输出绝对路径与版本并退出，补 npm/pnpm 全局 prefix 回退（nvm / 自定义 prefix 下 `command -v dsh` 拿不到可用路径）；安装后重新探测而不是解析 installer 输出，定位不到就如实报告、不记录裸 `dsh`；安装命令去掉 `&& dsh --version`（全局 bin 未进 PATH 时会把成功报成失败）。
- **`webAttachCommand` 落到错误的机器（#324）**：工具在会话绑定的机器上执行，却把路径写进 `store.currentId`（当前机器）；两台机器并存时会把 A 的路径写进 B 的记录。改为按 binding 反查（`machineRecordFor`）。
- **`@` 补全把 SSH 连接/认证失败当成路径错误（#325）**：`ssh failed (exit 255): … Permission denied (publickey).` 同时命中 `Permission denied`，被归为「单个目录不可读」——每次按键返回空结果且永不打开熔断，代价是每次按键都重连一次。transport 文案改为优先判定并补齐 connect/auth 家族（`ssh failed`、publickey / privatekey / identity file / load key、authentication、please try again 等），目录 EACCES 仍降级为空结果。

## 1.6.0 — 2026-11-28
### 提交图、IDE 偏好与一大批健壮性修复

**新能力**

- **远程提交图（#260）**：`/dsh-remote/git?action=graph` 返回远端仓库的提交历史——git log 携带 parents（驱动分叉/合并连线）与 refs（引用徽章）、for-each-ref 分支列表、symbolic-ref 当前分支；只读，复用既有 runGit 与取消/超时/容量边界，branch 参数只接受 `refs/heads/<word>`（恶意值回退 `--all`，不会到达 git）。better-sidebar 的 Git 页签现在可以显示远程工作区的提交图。
- **IDE 模式按钮可见性偏好（#279）**：设置 → 插件偏好新增「显示 IDE 模式按钮」开关（默认开）。隐藏它是独立偏好，不影响 `remoteIdeState.enabled`——已经打开的 IDE 会话保持可用，布局选择独立持久化。

**搜索与同步**

- rg 快路径修复（#314）：`-I` 在 rg 里是 `--no-filename`，此前快路径恒返回无匹配；快路径现在也应用忽略规则。
- 搜索上限填满即视为截断并停走（#303），不再静默漏报。
- @ 补全按路径的读取错误只影响该次查询，不再触发 30 秒全局熔断退化到镜像（#309）。
- 核心工作区搜索覆盖未同步远端文件（#228/#232/#259）：镜像会话的 search 接缝走远端 `rg --files`，空目录不报错、超 maxOutputChars 的截断如实标记、find 回退应用隐藏/排除过滤、effect 生命周期正确。
- rw_sync/rw_push 遵守 maxFiles 上限（#235），dryRun 不再创建远端目录（#234），上传失败如实报告（#233），批量下载复用镜像边界与符号链接校验（#230），取消后台同步后停止后续传输（#236），rw_exec 先检查取消信号再派发命令（#283）。
- 尾斜杠忽略规则只匹配目录（#307），终端环形缓冲按 UTF-8 字节计量（#301，中文输出不再超预算 3 倍）。

**连接与转发**

- 反向转发改听 ssh2 实际发出的 'tcp connection' 事件（#223），停止时关闭已建立的反向连接（#269），编辑后按实际绑定端口管理（#287）。
- OpenSSH 断开后回收命令与握手子进程（#285）。
- 并发打开同一台机器的远程界面按机器串行化，不再泄漏本地监听与远端进程（#299）；「停止远端」只在被证实后上报成功（#305）。
- 链路抖动后 Web attach 自驱重连循环（#204），本地端口全程保持绑定。
- SSH 通道建立往返窗口内连接被重置不再抛出未捕获异常崩宿主（#297）。

**自更新与注册表**

- 自更新回滚尝试每个文件（不在首次失败处中断），并删除新版本不再提供的文件（#311）。
- machines.json 与 known_hosts 原子写入；损坏文件被隔离可观测，不再静默加载为空（#295/#293）。
- 切换机器时新记录缺少的每机器字段重置为默认，不再继承上一台的 backend/hostKeyMode（#291）。
- ssh 配置的 Match 段被当作块边界，参数不再泄漏进上一个 Host 块（#289）。
- 镜像复用校验机器身份（#277）、镜像绑定校验实际物理根（#273）、工作区清理校验会话归属（#275）。
- webServer 路由登记中途失败时已登记的路由随子 fiber 撤销（#227）。

**其他**

- rw_connect 探测超时报成明确超时（带预算与主机），不再是裸 `exit -1`（外部贡献 xue1813，#221）。
- 远端递归删除部分失败如实报告（#271）；保存回滚失败报告备份位置（#267）；侧栏百分号路径查询复用会话/镜像解析（#265）；Desktop 取消 Git 请求后宿主不再执行（#263）；diff 正文行按 hunk 范围识别（#261）。
- per-machine shell 配置全链路生效（#206）；rw_pick_workspace 语义澄清（#205）；「下载到本地镜像」显示落地路径 + 在文件夹中显示（#207）；下载到运行浏览器的那台机器（#209）。
- 工程：release 后置安装验证加 packument 传播重试（#218）；#219/#220 的诊断与缓解落地（#222/#225）。

## 1.5.0 — 2026-11-25
### 链路自愈、浏览器下载与性能修复

- **Web 界面隧道路由自愈（#204）**：跨网段链路抖动 30–60 秒后，本地监听仍接受连接但全部 RST、远端 dsh web 进程一直健在、audit 无 close 记录——此前只能手动断开重连。现在 `ssh 连接丢失后自驱重连循环（退避 1s→30s 封顶，池内并发共享一次拨号），成功即沿既有 onReady 链重挂客户端并重解析远端端口；本地端口全程保持绑定，浏览器 URL 恢复后直接可用。
- **下载到运行浏览器的那台机器（#209）**：新增 `GET /dsh-remote/download`（会话作用域、maxFileBytes 上限、1 MiB 分块背压流式、RFC 6266/5987 中文文件名），文件树行尾图标、右键菜单与文件标签页工具栏三个入口把字节交给浏览器自己的下载管理器——DSH 宿主与浏览器不同机时不再需要 scp 回传。「下载到本地镜像」保持原样。
- **高 RTT 链路每条命令提速约 6 倍（#211）**：两个叠加缺陷修复：① ~/.ssh/config 别名机器采纳时不再无条件钉在 openssh 后端（每条命令 spawn 一个 ssh、重付 TCP+SSH 握手）——Host 块携带 IdentityFile 且无 ProxyJump 时改用 native 长连接；② native 池在连接 ready 后关闭 Nagle（ssh2 拆包写出叠加延迟 ACK 在 72ms 链路上实测 `echo ok` 856ms→146ms）。旧版本保存的别名机器需重新导入才能切到 native。
- **堡垒机终端可用（#212）**：JumpServer 类网关只给不带命令的登录分配远端 PTY，带命令会话无行纪律（回车不生效、ZLE 不启动、`script` 包装后字符重复）。新增每机器选项「终端用纯登录」（设置 → 高级）：launcher 发 `ssh -tt` 不带命令，拿到真 PTY（行编辑与窗口缩放正常），代价是放弃自动 cd。直连 sshd 机器不受影响。
- **per-machine shell 配置真正生效（#206）**：该字段此前在 schema 声明、后端读取，但 applyMachine 丢弃、setTarget 不认、保存机器时还会被抹掉。现在全链路生效（含设置页新增输入框与 rw_connect 参数），Windows 远端可指定 bash.exe 路径/包装脚本。
- **下载可见性（#207）**：文件树的下载动作此前丢弃响应（零反馈）。现在两处 UI 显示落地路径 + 「在文件夹中显示」（新增围栏限定的 revealLocal 路由，拒绝镜像树外路径）。
- **rw_pick_workspace 语义澄清（#205）**：描述与成功文案明确“不切换当前会话的 cwd”——已绑定会话的相对路径/exec cwd/sync 仍解析到原工作区，直至在新镜像里开会话；worktree 并行开发给出一镜像一会话的正确姿势。

## 1.4.1 — 2026-11-23
### Windows OpenSSH 探测修复与 IDE 底板加固

- **Windows cmd.exe 默认 shell 的主机可连接（#197/#198）**：系统 OpenSSH 后端的连接探针此前发送裸 `true`——cmd.exe 没有这个命令，健康主机被误报「不可用」，且 cmd.exe 的 GBK 错误文本按 UTF-8 解码后显示为乱码。探针改为 `echo ok`，cmd.exe / PowerShell / POSIX shell 通用。
- **平台探测链修复（#197/#199/#201）**：三处独立的 Windows 误判归并到共享探测器 `lib/detect-platform.js`（两个后端原先是两份已经漂移的拷贝）：① Windows OpenSSH 会把客户端命令重包成 `cmd.exe /c "…"`，裸的单 token `cmd /c ver` 到达内层 cmd 时多出一个游离引号（`'ver"' 不是内部或外部命令`），探针改为引号形式 `cmd /c "ver"`，Windows Server 2019 + cmd.exe 默认 shell 的主机不再被误判为 posix（工作区选择器此前连 `/` 都列不出驱动器）；② Git Bash 设为 sshd `DefaultShell` 时，`cmd /c ver` 同样成功，旧顺序会选中 POSIX 默认 shell 无法执行的 Windows 路径 bash 包装（引号反斜杠路径到达时已损坏）；现在 `uname -s` + `echo $0` 先行识别 POSIX 默认 shell，并以 POSIX 形式定位 bash（`command -v bash` → `/usr/bin/bash`）；③ `uname` 回答 MINGW 也可能是「cmd.exe 默认 shell + Git usr/bin 在 PATH 上」，`echo $0` 予以区分（cmd 原样回显 `$0`，PowerShell 输出空）。顺带：POSIX 主机的探测从两次降为一次（`uname` 成功即短路）。
- **IDE 模式底板加固（#200/#202）**：壁纸/玻璃主题会把 `--dsw-alias-bg-base`（玻璃档连 `--dsw-specific-sidebar-fill`）置为 transparent，而 IDE 壳的四处表面（壳层、顶栏、分隔条、重定位的编辑器/聊天面板）此前只用该 token 当唯一底板——整个壳变得透明：宿主会话列表穿出文件树列（两套文字交错重叠），欢迎页与聊天正文直接压在壁纸上。现在每个表面把原 token 作为顶层、叠在 `--dsw-alias-bg-layer-1` 实底之上：原生主题像素级不变（不透明顶层完全遮住底板），alpha 主题落到实底，宿主左栏重新被壳盖住（与原生主题下相同，无需猜测宿主 DOM 选择器做隐藏）。

## 1.4.0 — 2026-11-23
### 工作区文件直读远端与连接修复

- **镜像会话的核心文件表面直读远端**：宿主 `workspaceFiles`（文件预览、字节窗口、工作区列表）此前按会话 cwd——即本地镜像——解析，远端在插件外被改动时读到的是**陈旧镜像内容**。现在这些调用在命中镜像绑定时直达远端（SFTP），路径映射、容量上限与错误码与核心实现一致；`changes` 变更流仍观察本地镜像（SFTP 无 inotify，插件自身的写照常触发失效）。`workspaceFilesRemote: false` 可整体退回镜像行为（#194/#195）。
- 远程会话 Markdown 预览中的相对插图（png/svg 等）此前只显示替代文字，现从远程工作区实际渲染（#183/#184）。
- 系统OpenSSH 后端建连超时（ConnectTimeout 到期）重试一次：实测约 6% 的新建连接以 15.5s 超时失败，重试可吸收该瞬态（#188/#189）。
- 恢复远程工作区选择器，不再调用已失败的 registry local，镜像会话的项目选择不再空白（#180/#190）。
- 工程治理：e2e 脚本端口改为内核分配并加 CI 守卫，消除 agent-acceptance 偶发 `EADDRINUSE`（#192/#193）。
## 1.3.1 — 2026-11-22
### SSH 连接恢复与代理网络更新

- SSH 原生连接在认证前被断开时退避重试一次；并发调用共享恢复过程，认证失败、指纹不匹配及算法协商失败不自动重试。切换主机或卸载会关闭未完成握手，错误提示不再把原因直接归结为 sshd、防火墙或密码。
- 自更新读取进程的 HTTP(S) 代理与 NO_PROXY 配置；npm 不可达时可从官方 GitHub Release 查询和下载稳定版本，校验资产摘要后才替换文件。保留 npm SRI 校验、自修复独立加载能力与源码目录保护，代理证书仍严格验证。

## 1.3.0 — 2026-11-20
### 安全加固、主机感知转发与宿主控件统一

- **安全**：`rw_download` 此前是唯一写本机却无围栏的工具——read-only 会话也能把远端文件落到本机任意路径（例如 `~/.ssh/authorized_keys`）。现在它与 HTTP 下载路由对齐：read-only 会话拒绝落盘，workspace-write 把远程源约束在工作区内，目的地一律限制在会话的工作区镜像内（语法感知解析、Windows 保留名防护、落盘前拒绝符号链接），并补写审计记录。顺带修掉两个既有缺陷：默认路径按字符串前缀切片导致 `/data/proj` 与 `/data/proj2` 错位、远端文件名含反斜杠时在 Windows 宿主逃出镜像。
- **行为变更**：`rw_download` 的显式 `localPath` 现在必须位于工作区镜像内，没有远程工作区时不再接受任意绝对路径（报错说明下载落在镜像内）。这是恢复该工具声明的语义，失败为显式报错，不会静默写到错误位置。
- **安全**：`machines.json` 在默认 `credentialBackend: plain` 下携带明文密码与私钥 passphrase，此前权限走 umask（实测 0644）。现在每次保存后收紧到 0600，既有松权限一并收紧；Windows 上目录已私有，按既有惯例忽略错误。
- **安全**：自更新在下载前先取 npm 的 `dist.integrity`，解包前做 sha512/sha256 SRI 比对；元数据缺失时 fail-closed，非法/未知版本在 metadata 阶段即失败、不下载任何字节。此前唯一的“验证”是读 tarball 自述的版本号，完整性根只剩 TLS。离线 `--tarball` 修复路径保持零网络请求。
- **修复**：`~/.dsh` 是 junction/symlink 时（Windows 省 C 盘空间的常见做法），会话被判为 LOCAL，`rw_*` 工具全部拒绝。`resolveMirror()` 现在同时扫描注册根的字面与真实路径拼写，Windows 上大小写不敏感，返回的 `mirrorDir` 按会话 cwd 的拼写重新表达，避免“绑上了但路径对不上”；没有 meta 的目录依旧绝不绑定。
- **端口转发**：添加转发时可选「主机」，每条转发只属于一台机器——未连接的主机也能先存下转发，连上后再启动；已有转发可「编辑」方向、端口、目标与所属主机，运行中的会先停止、按新配置重启（服务端对运行中改 bind 返回 409，仍允许切换「自动重连」）。保存**当前**机器后会立即重指活动连接池，修掉“设置页显示新地址、启动仍连旧地址 → `Host is down`”；保存非当前机器不会抢占活动连接。
- **SSH config 主机**：直接写在 `~/.ssh/config` 里的 Host 与已保存机器共用同一个「…」菜单，可直接「编辑」保存成机器并填写登录密码，保存前后入口形状不再变化。
- **菜单锚定**：同时传 `anchorRef`/`anchorPoint`（DSH 0.2.2 起的 CSS 锚点）与 `getAnchorRect`（更早宿主），各自忽略不认识的属性；设置菜单贴按钮、右键菜单贴指针，关闭后焦点归还触发按钮。
- **控件统一**：设置与远程搜索面板改用宿主 Menu / Select / Disclosure / Checkbox / 图标 primitives，移除自绘下拉与 `▾` 折叠，样式变量对齐宿主；宿主未提供对应组件时仍回退到原生控件。
- **本地项目**：普通本地工作区不再被本插件的资源管理器接管，保留宿主自带的 reveal / 用其他应用打开 / 上传 / 新建 / 归档等动作；远程镜像会话继续使用插件 explorer。
- 已验证：1553 tests / 0 fail（23 skipped）、覆盖率 85.8%、发布包 436 个文件；1.2.1 / 1.2.0 / 0.8.94 / 0.8.72 到本版的升级、入口加载、文件树审计与回滚均通过。DSH 0.2.0-rc.2 / 0.2.1-rc.5 / 0.2.2-rc.1 的 native 与 PTC 验收全部通过，详见 `docs/release/1.3.0.md`。

## 1.2.1 — 2026-11-18
### 升级恢复、会话工作区与依赖闭包

- 修复旧 0.8.x 更新器首次升级到 1.x 时漏装 `.cjs` 与子目录文件、导致插件入口无法加载的问题：旧 `lib/index.js` 与当前 `lib/boot.js` 共用 self-heal guard，主体移至 `lib/main.js` 并保留 query 模块隔离；Node 22 失败 ESM 负缓存通过新 URL 重试，外部可用 `node lib/self-heal.js` 直接修复。
- 自更新改为按 tarball manifest 校验、写前备份、逐字节核对、原子 marker 与失败逆序回滚；回滚失败保留备份并如实报错。self-heal 用新 URL 加载刚落盘的 `update.js`，不复用缓存中的旧更新器。离线 `--tarball` 不访问 npm，tar 条目禁止绝对路径、盘符与 `..` 逃逸，支持相对 `--dir` 和 realpath CLI 入口。
- `rw_connect` 在 alias-native OpenSSH 下展示 alias 及实际 resolved user/HostName/Port，不再输出空的 `as .`；`lookupSessionCwd` 支持当前 DSH 的 `session.<format>.jsonl[.zst|.zstd|.gz]`，未知会话继续 fail-closed。
- 本地工作区刷新使用 `MIRRORS.known` 闩锁避免中途降级；刷新失败仍保留 `!MIRRORS.error`，不会把暂时缺失的远程目录误判为本地。
- 更新 `diff` 至 9.0.0 并同步 vendored structuredPatch 依赖闭包、文档与发布审计；同步 `semver` 7.8.6 与 `actions/upload-artifact` v7。
- 已验证：1523 tests / 0 fail、覆盖率 85.5%、发布包 436 个文件；0.8.72/0.8.91/0.8.93/0.8.94/1.2.0 到本版的升级与回滚均通过真实入口检查。DSH 0.2.0/0.2.1/0.2.2 native 与 PTC 验收全部通过，详见 `docs/release/1.2.1.md`。

## 1.2.0 — 2026-11-16
### 本地工作区工作台与挂载前缀修复

- 本地普通工作区也可使用工作区文件树、默认高亮编辑、递归搜索、只读 Git 差异、本地终端与可选三栏 IDE；不需要 SSH，Agent 保留宿主原生工具。文件操作绑定服务端会话项目目录，拒绝跨项目与符号链接越界；原有远程接口和 rw_* 的本地会话拒绝保护保留。

- 修复 harness 挂载在路径前缀下（fnOS 控制台 `/app/<app>/dsh/`、去前缀反向代理）时插件 API 请求逃出挂载点、远程工作区面板空白且无报错的问题：API 地址改为相对页面 base 解析，与插件 bundle 同源；Electron 载体与根挂载行为不变。
- 修复 DSH 长时间运行时跨日缺少安装心跳：启动后上报，运行期间每 15 分钟检查，按北京时间每日成功上报去重；请求失败和非 2xx 响应由下次检查重试。不同 DSH_HOME 独立节流，卸载会清理定时器并取消请求，关闭统计仍生效。
- 用量页明确运行安装数、独立人数与 npm 下载量的区别，并说明快照刷新延迟和旧客户端漏计；当天为零不再回退显示历史非零日。

## 1.1.2 — 2026-11-14
### IDE 欢迎页、默认编辑与窄栏布局

- IDE 初次进入与关闭最后一个文件后显示远程工作区欢迎页，介绍文件浏览、编辑保存及 Agent 协作；替换中栏空白“开始”或重复文件树，不关闭已打开的编辑、终端或 Git 页。
- 完整文本文件默认可编辑，编辑时复用宿主语法高亮与行号；保留中文输入、缩进、查找、诊断跳转、滚动及原生撤销。未知语法使用普通文本，超大行数安全降级；图片、二进制和截断预览继续只读。
- 保存后留在编辑区并更新基线，不重新载入文件；继续输入、CRLF、冲突及跨会话草稿保护保留。放弃更改恢复基线，Markdown 可显式切换预览。
- 原生文件标签保留已访问的编辑节点，避免切换标签或会话丢失编辑器撤销记录。
- IDE 会话头部改为适应栏宽的布局，移除重复 IDE 按钮与负边距。默认收起附加按钮和连接信息，可从“会话工具”展开；保留标题、视图和原生菜单，防止遮挡正文。
- 修复 Agent 普通写入仅落本地镜像、会话文件链接却去远端读取而报不存在的问题：远程会话的普通文件修改工具提示改用远程工具；已有本地副本可明确只读查看，再上传到远端打开。上传验证原副本版本并独占创建，不覆盖后来出现的远端文件。远程写入权限检查先解析工作区相对路径和镜像路径，避免误拒绝合法的 Agent 写入。
- README 保留原始宣传首图、下载量与 Topic 徽章、贡献者头像和完整致谢，并继续展示实际 IDE 界面。

## 1.1.1 — 2026-11-14
### 日常开发：IDE 布局、远程搜索与改动核对

- 新增可切换的 IDE 模式：左侧远程文件树、中间原生编辑器标签、右侧原生会话。支持拖动和键盘调整列宽、记住布局偏好；窄屏切换文件、编辑器和会话。切换保留原会话、执行中的任务和页面内未保存草稿。
- 文件栏搜索改为后台递归搜索，支持文件及目录名称、文件内容、大小写和包含忽略项。显示实际扫描目录、文件、结果数及耗时，支持取消、重试、部分结果提示、目录展开和匹配行跳转；不再只筛选已加载树。
- 新增只读远端 Git 改动面板，分开查看已暂存和工作区差异，支持未跟踪文件、冲突标记、改动筛选和行号跳转。不会自动暂存、提交或丢弃文件。
- 文件保存增加内容 revision 校验与暂存后提交，识别同秒、同大小的外部修改；保留纯 CRLF 文件换行。保存请求期间继续输入会保留新的未保存内容并更新基线，避免迟到响应清空草稿。
- Agent 写入、编辑、追加成功后记录真实应用差异，卡片显示上下文和增删行；未知原文、大文件或二进制显示明确限制。失败操作不标为已应用，历史记录缺少元数据时保留原有片段说明。
- 目录浏览器将空间用于实际文件夹列表，固定导航与确认区，消除空白建议区和重复操作区；补充窄屏与键盘操作验证。
- 远程终端使用紧凑像素 DSH 胖鱼，去掉重复的 SSH 目标与目录提示；修复 POSIX 启动器未导出凭据桥目录导致已保存密码无法传入的问题。
- 修复百分号镜像路径的重复解码，避免丢失会话绑定；下载严格限制到工作区镜像内，拒绝 Windows 路径歧义、已有本地符号链接及身份元数据覆盖。
- README 精简正文并以真实 IDE、搜索、Git、终端和 Agent 图片展示功能；保留原有 npm 下载量、Topic 徽章与贡献者头像、完整致谢，详细参考迁至独立双语文档。
- 差异生成使用带 BSD-3-Clause 许可的 jsdiff 9.0.0 最小源码集合，随插件发布，避免旧自动更新器缺少新增运行依赖。

IDE 布局适配 DSH Web 原生面板标记；不提供语言服务、扩展宿主或调试器。Git 面板要求远端 POSIX shell 与 Git，纯 Windows shell 会说明不支持。搜索取消停止排队及结果更新，不会关闭其他功能共享的 SSH 连接。

## 1.0.1 — 2026-11-13
### 升级样式、SSH 配置编辑、工作区文件与自动更新修复

- 自动更新在运行中启用后立即检查，默认每 30 分钟检查、失败退避重试；合并并发检查，支持已落盘版本切换，并显示更新状态与失败原因。
- 修复 DSH 0.2.2 / Loader 1.1 热切换后的启用状态持久化，防止刚启动的新版本被旧禁用记录再次停止；窄屏设置导航改为横向滚动，内容区保持可用宽度。
- 升级时刷新页面中已有的插件样式节点，避免新版内容复用旧版 CSS 后布局错乱；相同样式不重复写入。
- “编辑 SSH 配置”改为内置编辑器，支持保存、取消、快捷键和草稿保留；外部修改冲突会阻止覆盖，保留配置文件符号链接。
- 远程会话点击原生“工作区文件”入口时进入该会话的远程文件目录；文件继续通过 SSH/SFTP 读取，不展示本地镜像树。
- 补充 DSH 0.2.1 RC 的安装兼容范围和浏览器验收；旧宿主设置页使用远程终端图标兼容样式。
- 工具卡片按钮不再逐字折行，折叠状态不再显示孤立计数；前后端版本不一致时提示重启 DSH 并刷新页面。

## 1.0.0 — 2026-11-13
### 正式版：远程工作区与 Agent 执行体验

- 重整设置页为主机、连接工具与插件偏好；远程终端图标区分通用设置。主机列表自动检测连通性并显示 SSH 探测耗时，失败详情按需展开。移除设置页的目录选择、打开项目与全局当前主机；目录只在新建工作区时选择，各工作区独立连接。编辑页统一标签、输入与说明对齐，保留未保存草稿、取消确认和测试连接。

- 打开远程项目聚合跨主机最近项目、搜索与 SSH 配置发现，减少进入设置页的重复步骤；目录选择支持完整键盘导航、取消及失败恢复。
- 文件侧栏保留会话内展开、选中和阅读位置，增加筛选、折叠、明确的远程终端入口；文件按宿主标签页打开，避免自动分栏压窄编辑区。
- 文件支持查找、换行、Markdown 预览/源码、复制路径/内容及编辑快捷键。重新打开会校验 Agent 的最新修改；未保存草稿和原 mtime 保护保留，页面离开前提醒。草稿暂存在当前页面内存，不能抵御浏览器崩溃或强制退出。
- Agent 远程工具使用专用结果卡片。命令保留真实退出码、耗时、停止/超时和后台状态；编译错误不会显示为成功。GCC/TypeScript 诊断可跳转到远程文件行，编辑卡片展示记录中的替换前后文本。
- 远程命令的结构化执行信息写入会话展示元数据；PTC 子调用同样保留明确退出码。同步状态来自实际操作，不代表两端持续相等。
- 终端启动提示集中显示 SSH 目标和目录；在镜像子目录启动会映射到对应远程子目录。
- OpenSSH askpass 使用进程独立的私有目录并复用脚本，避免 Windows 多进程同时重写导致 EBUSY；退出时清理临时脚本。
- 系统凭据助手不再为无需 stdin 的命令创建管道；助手报错但已经写入时，读回核对所需秘密后再报告实际结果，默认仍拒绝明文降级。
- 增加真实 DSH AgentLoop、SSH/SFTP、磁盘文件、GCC 编译与 Chromium 会话验收；脚本模型与真实模型验收分开记录。

正式版本使用 npm `latest` 通道。新增中英文主页、实测工作区截图、升级指南、社区支持与 Agent 问题模板；发布门禁覆盖跨平台回归、实际安装包、Agent 原生/PTC 路径以及旧更新器升级和回滚。详细验收与能力边界见 `docs/release/1.0.0.md`。不提供远端语言服务、扩展宿主或完整 VS Code Remote 架构。

## 0.8.94 — 2026-11-12
### 新增：启动自愈 + 发布门禁（#126 类事故的纵深防御）；修复：审计面板时区、自动展开开关文案

- **启动自检自愈（#128）**：包入口变为薄壳 `lib/boot.js`，通过 dynamic import 加载插件主体；主体若以「缺本包文件」崩溃（`ERR_MODULE_NOT_FOUND`，即 0.8.92 半更新现场），自动从 npm 重铺当前版本完整文件树并重试一次——被旧更新器写坏的安装从此**下次启动可自行愈合**，无需人工重装。真代码 bug、缺外部依赖不触发下载；非 node_modules 安装（源码仓）绝不触碰。
- **发布门禁（#128）**：`scripts/verify-self-update.mjs` 在每次发布前用 npm `latest` 版本的**旧更新器**实演升级——候选包任一文件未落盘或任一相对 import 悬空即红色拦停（0.8.92 若有此门禁，发布前就会爆炸）。已接入 release workflow 与 PUBLISH.md。
- **审计面板本地时区（#124，感谢 @Luca4Don3 的精准定位）**：设置页「最近执行的远程命令」行首时间从原始 UTC 改按本机时区渲染（保留秒），悬浮可见原始 UTC；审计文件存储格式不变。
- **自动展开开关文案（#123，感谢 @zyx134）**：「自动展开远程文件」早已支持原生右侧栏且默认开启，开关文案却误标「需安装 better-sidebar」——已更正。

提醒：0.8.92 自更新写坏的安装请先升级到本版本后重装一次（或静待 ≥0.8.94 的自愈在下下次启动生效——前提是插件能活到运行自愈代码：已被 0.8.92 写坏的副本仍需一次手动重装）。

验证：1218 项测试 1210 pass / 0 fail / 8 skip；发布门禁本地 `--from 0.8.93` 实演通过。

## 0.8.93 — 2026-11-12
### 修复：自更新只装顶层 `lib/*.js`，0.8.92 更新后插件 import 直接失败（#126/#127）

- **`applyUpdate()` 递归安装 tarball 内的每一个文件**：此前只复制顶层 `lib/*.js`，一旦新版本新增 `.cjs` 助手（0.8.92 的 `lib/posix-shell.cjs`）或 `lib/` 子目录（`lib/tui/`），更新后就留下一棵"半新半旧"的安装树，下次启动 `web-attach.js` import 不到 `posix-shell.cjs` → `ERR_MODULE_NOT_FOUND`，整个插件条目加载失败，`rw_*` 工具、终端、Web attach、端口转发全部消失；且 `.dsh-remote-updated` 已被写成新版本号，auto 模式不会重试，无法自愈。
- **`clearSelfModuleCache()` 同步递归**，并清理 `.cjs`/`.mjs`：`.cjs` 经 `import()` 载入时同时落在 ESM `loadCache` 与 `require.cache`，只清顶层 `.js` 会让热切换继续用旧的 `posix-shell.cjs`。

提醒：已经在 0.8.92 自更新中被写坏的副本，其 `apply()` 本身就无法加载，**不能靠再升级一次自愈**，请在升级到 ≥0.8.93 后重装一次插件；本版本保证之后的自更新不会再犯。

验证：`node --test test/update.test.js` 32/32 通过；全量 `npm test` 1203 项 1194 pass / 0 fail / 9 skip。

## 0.8.92 — 2026-11-12
### 新增：远程项目技能 + 稳定性与远程体验集中修复

- **远程技能目录（#120）**：`.dsh/skills` 与 `.agents/skills` 直接进入 DSH 技能目录，目录 bundle 与顶层 Markdown 均可发现，完整正文按需经 SFTP 加载，无需先同步镜像；同名时远端权威内容优先于本地副本。写入/推送/autoPush 即时失效，后台或外部修改由每 5 分钟一次、只失效不联网的刷新兜底。
- **远程文件链接（#110）**：远程链接优先进入远程查看器，支持同 tab 换文件、换会话和行号导航，同时保留地址 anchor 优先与范围行号；畸形 URI 不再抛出宿主路由异常。
- **非 POSIX 登录 shell（#111）**：Remote SSH 与 WebAttach 内部生成的命令统一经安全 `sh -c` 边界执行，fish/csh 等登录 shell 不再被 POSIX 语法绊倒；用户的 `rw_exec` 语义不变。
- **PTC 工具可见性（#117）**：`localTools` 同时作用于 native、PTC SDK、`run_code` bindings 与 dispatch，覆盖新建/现存 agent、disposed 与热重载。
- **SSH 传输可靠性（#118/#121/#122）**：所有 OpenSSH 子进程 stdin 的异步 EPIPE 都有监听，不再导致 host 进程退出；native 每个 live client/epoch 复用一条 SFTP channel，避免 MaxSessions 打满后连坐断开其它通道；OpenSSH 与 native 的 known_hosts 存储分离。
- **跨入口侧栏偏好（#119）**：自动打开远程文件面板的开关持久化到 `$DSH_HOME`，tether/不同 origin 共享；首次打开前等待偏好，存储不可用时不再 fail-open。
- **服务器辨识度（#109）**：机器与会话标记使用按 endpoint 持久化的徽章颜色，首 8 个 endpoint 不撞色。
- **依赖与测试基架**：更新 schemastery、Cordis、React、dsh-llm、dsh-session；集中适配 React 18/19 dispatcher，fake-SSH host key 先验证再使用，消除偶发 malformed key CI 失败。

验证：1201 项测试 1193 pass / 0 fail / 8 skip，整体覆盖率 83.8%；真实 SkillRegistry 与 fake sshd 双后端（native / system-OpenSSH）验证远程技能，main CI 四 job 全绿。

## 0.8.91 — 2026-11-10
### 修复：远程文件链接被同装扩展抢走（本地镜像 ENOENT）+ 行号跳转接通 0.2.x 通道（issue #108）

@Arkos123 的深挖三连全部坐实并修复：

1. **认领仲裁**：注册表同档同 glob 时按注册先后决胜，dsh-better-sidebar 排前时把远程
   会话的文件链接抢去按本地镜像读 → ENOENT。我们把 glob 从 `dsh-resource://file/**`
   收窄为 `dsh-resource://file/session/**`——最长命中者优先，从此与装载顺序无关
   （语义上也恰好就是我们唯一能处理的 session 作用域）。
2. **行号通道**：0.2.x 的行号走 `openResource(url, {params:{line}})`，地址里根本没有
   `#L`——之前只读地址的我们等于从没收到过。现在两条通道都读（地址锚点 + params）。
3. **范围锚点**：`#L24-L30` / `:24-30`（核心提示词教模型这么写）以前被我们静默忽略
   （链接打得开但停在顶部，最难察觉的一种错）。现在范围取起始行，与核心解析器一致。

新增 3 例钉（glob 收窄注册面/params 通道驱动跳行/两种范围写法落首行）；#55 与
client-lifecycle 的旧 glob 钉桩按新契约改钉。全套 1134 例、check.mjs、覆盖率门全绿。

## 0.8.90 — 2026-11-10
### 架构债清偿：lib/index.js 按域拆完（issue #82）

252KB 的 god-file 拆完了。六个路由域各自成册，handler 原体搬移并附逐字符相等证明：

| 新文件 | 域 | 行覆盖 |
|---|---|---|
| `lib/routes-audit.js` | 审计日志 | 93.8% |
| `lib/routes-forwards.js` | 端口转发 | 96.2% |
| `lib/routes-web-attach.js` | 远程 DSH 界面 | 100% |
| `lib/routes-misc.js` | 遥测 / 终端凭据桥 / 工作区清理 | 88.0% |
| `lib/routes-machines.js` | 机器注册表 + ssh-config | 95.4% |
| `lib/routes-workspace.js` | 连接 / 镜像 / 目录选择辅助 | 77.1% |

（连同此前的 routes-fs / routes-term / routes-update 三个先例，九个工厂在 index.js
里各占一行。）index.js 从 5065 降到 4241 行：剩下的只有工具定义、apply 装配、
启动恢复与各域共享闭包。逐文件覆盖率下限全部 ≥60%，加权 83.1%；index.js 自己
从 59.7%（issue 立案时）爬到 78.9%——当年为它特批的 59% 例外早已不存在。
零行为变化：routes-matrix 清单一字未动且全绿。

## 0.8.89 — 2026-11-10
### 修复潜伏哑弹：GET /dsh-remote/telemetry 必抛 ReferenceError

#82 拆分工程中抓到：0.8.78 引入的遥测路由 GET 处理器调用了 `heartbeatEnabled()`，
但这个名字从没被 import——每次 GET 都抛 ReferenceError，宿主把被拒的处理器变成
一个空 400。整套测试之所以一路绿灯：矩阵只探它的 405 和畸形 POST 分支，从没真正
GET 过。补上 import，并新增一例真正 GET 它的路由测试（这类「名字解析失败藏在
没人走的路径上」的哑弹今后由它守着）。

## 0.8.88 — 2026-11-10
### 目录选择弹窗吃上宿主焦点层（issue #97）

DirPicker 现在采用宿主共享模块里的 `useModalLayer`（bundle 实证存在）：焦点圈禁
（Tab 不出弹窗）、打开自动聚焦路径框、关闭后焦点还原、**IME 输入法合成保护**
（中文输入组字时按 Esc 不再误关弹窗）。两条刻意的保留：①遮罩仍是我们自己的
按压原点守卫（宿主 Modal 的遮罩裸 onClick 关闭，会让 #52 的「内起外落手势误关」
回归）；②mkdir 小弹窗开着时 Esc 只关它不关大弹窗（宿主层栈自上而下派发，
加上我们自己的 mkdirPrompt 守卫双保险）。宿主没有该导出时（老版本/测试桩）退回
原 document 监听，逐字节不变。新增 5 例行为测试（层接线/Esc 层叠/mkdir 守卫/
自动聚焦标记/无层回退）。

## 0.8.87 — 2026-11-10
### Web/Desktop 也有了工作区清理页（issue #96）

TUI 在 PR #92 就有了「机器菜单 → m 工作区管理」的三档清理，Web/Desktop 一直没有
入口。现在设置页新增**「工作区清理」**折叠区块（审计日志旁边）：

- 列出每台机器的全部本地镜像：标题、远端路径、镜像大小、对话数、是否在用；
- 三档与 TUI 同语义：**删对话**（保留镜像与登记）/ **移出最近**（止住自动重建）/
  **彻底删除**（对话+登记+最近记录+镜像全清，远端目录不动）；
- 彻底删除走主题化确认对话框；有会话占用时被拒并说明（WORKSPACE_BUSY → 409）；
- 复用进程内宿主 API（与 TUI 同一实现），新路由 `GET /dsh-remote/workspace-mirrors` +
  `POST /dsh-remote/workspace-cleanup`。

验证：路由级 e2e（真实种子镜像+会话目录：列出→两档删除→消失；非镜像路径 400 拒绝；
错 mode 400；GET 405）+ 设置页行为测试（折叠不加载/展开列出/确认才删/取消不写/
轻档直接执行）。全套 1112 例、check.mjs、覆盖率门全绿。

## 0.8.86 — 2026-11-10
### 远程文件预览：行号 + 语法高亮 + 链接跳行（issue #104）

远程文件查看器从「裸文本墙」升级为正经的代码预览：

- **行号**：每个文本文件都带行号槽（右对齐、不可选中、等宽随字数伸缩）；
- **语法高亮**：走宿主共享模块里的 Shiki 引擎（`useCodeHighlighter` + `languageForPath`，
  bundle 实证契约：按行返回 `{text, style:{color}}` token 组）；宿主没有该引擎或
  不认得这个扩展名时，退化为带行号的纯文本，功能不残缺；
- **链接跳行**：AI 回答里的 `文件:行号` 或 `…#L行号` 链接点开时，先剥离锚点再解析
  （不会去查名叫 `main.c:42` 的文件），打开后目标行滚动到视口中央并闪烁一次；
- 编辑模式保持纯 textarea 不变；.md 仍走宿主 Markdown 渲染（互不干扰）。

验证：`test/remote-code-view.test.js` 6 例——无高亮器时行号照常、认得语法时 token 上色、
陌生扩展名不缺行号、`#L2` 与 `:42` 两种锚点都落到目标行且只有该行闪烁、无锚点时无闪烁；
驱动的是真实注册的页签体（render harness 的 primitives 桩新增了可选的高亮器面）。
全套 1107 例、check.mjs、覆盖率门全绿。

## 0.8.85 — 2026-11-10
### 修复：含代码块的远程 .md 打开是一片空白（PR #107，@hjwsm1989）

宿主的 `MarkdownText` 渲染围栏代码块/脚注时会**无守卫地**解引用 `labels.code.*`
与 `labels.footnotes`，而我们的查看器从没传过 `labels`——于是含 ``` 代码块的
.md 在宿主渲染器里抛 TypeError，被面板错误边界吞掉，打开就是空白页（无代码块的
.md 正常，所以看起来像"特定文件坏了"）。现在按宿主契约补齐本地化 labels，并给
宿主渲染器包一层错误边界：将来宿主再多要一个 label，降级成源码文本而不是空白。
测试桩升级为「严格模式」（与真实宿主做同样的解引用），此类断裂今后红灯伺候。

## 0.8.84 — 2026-11-10
### 心跳统计后端迁至 Cloudflare Workers + D1（CloudBase 三次停服的根治）

CloudBase 体验版的「套餐资源点」一周内两次把我们烧到 `InsufficientBalance` 停服
（最近一次 11-04 起，看板 DAU 断流一周）。新后端是自己的 Cloudflare Worker + D1
（免费层 10 万请求/天、D1 10 万写 500 万读/天——我们只用约 1%）。

- 端点：`https://dsh-remote-heartbeat.flymysql.workers.dev/dsh-hb/*`，路由路径与
  CloudBase 时代一致（/heartbeat /stats /health），客户端只换域名；
- 存储 `(day, idHash)` 主键去重（INSERT OR IGNORE），客户端重试不虚增；
- 统计读接口的输出形状与看板既有消费完全一致（日柱缺口补零、WAU/MAU/累计装机、
  版本/平台分布各取前 12）；
- 服务端强制隐私不变量：字段白名单 + idHash 必须是 32 位小写 hex 伪名
  （原始 UUID 直接 400），不存 IP/UA/时刻；
- 后端源码与部署手册入库 `infra/heartbeat/`（wrangler.toml / schema.sql / 8 例
  单测 / CI 新增 test-infra 腿）。

## 0.8.83 — 2026-11-09
### 修复：远程 .md 恢复渲染成排版文档（PR #102，@hjwsm1989；issue #101）

宿主把 `MarkdownText` 导出为 `React.memo` 包装（`typeof === 'object'`），而 #74
引入的守卫只认函数，于是每个远程 .md 都退化成一堵源码墙（字面 `#`、`**`、
反引号）。现在按「组件类型」检测宿主 primitive（函数，或带 symbol `$$typeof`
的对象均可），测试桩一并改成与宿主一致的 memo 形状并钉住 `$$typeof` 断言——
这类退化从此有了真正的看守。

### 修复：无凭据机器改走本机 ssh 拨号（PR #100，@davidlin2k；issue #99）

`~/.ssh/config` 里只写 HostName/User 的别名靠 OpenSSH 自己的默认私钥发现
（id_rsa/id_ed25519/agent/UseKeychain）认证，ssh2 后端一概不懂，连接与
「测试连接」一律误报「缺少凭据」。现在按机器实际持有的凭据选后端：密码 /
私钥 / agent / OTP / 钥匙串仍在 native，无凭据机器交给系统 `ssh`——行为与
`ssh <alias>` 完全一致；`from-ssh-config` 领养的修复前记录会在下次领养点击时
原地升级，「缺少凭据」提示也为这类机器指认了 openssh 选项。

### 修复：rw_sync 抗 SFTP 中途超时 + 镜像路径直投 rw_*（PR #105，@shis23）

- 同步改为「先文件后子目录」：深层子树撞上 maxFiles/超时时，根目录浅层文件
  不再被饿死；本地目录只在远端 readdir 成功后创建（dryRun 不建），通道死亡
  不再留下一片空壳目录还谎报 `Downloaded N file(s)`。
- SFTP 通道超时/关闭后透明换用新面（上限 2 次），仍失败则如实中止并在摘要
  里给出 `ABORTED early`，重跑即为增量续传。
- 远程会话里把 harness 运行上下文报告的本地镜像 cwd
  （`~/.dsh/remote-workspaces/...`）传给 rw_* 工具时，现在映射回远程工作区，
  不再发往 SFTP 变成 `/C:/...`；远程工作区的系统提示也点明了镜像目录的身份
  与 `rw_download` 的存在。

### TUI：删除失灵的「设为工作区」入口，新增 `o` 打开镜像根目录（PR #103，@baiseraku）

动作菜单里那个只会复用已记录路径、点了没反应的「设为工作区」已移除，建工作区
统一走 `b` 浏览远程目录 → `w`（菜单恰剩 6 项）。主列表新增 `o`：用系统文件
管理器打开 `$DSH_HOME/remote-workspaces`（macOS `open` / Windows `explorer` /
其他 `xdg-open`；目录不存在则报错且不创建，spawn 失败进页脚而不谎报成功，
旧宿主缺少对应方法时静默降级）。

验证：四个 PR 各自全套件绿，合流后 main 全量 1088 例 / 0 失败、check.mjs 干净。

## 0.8.82 — 2026-11-09
### 原生右栏也学会了「进远程会话自动展开远程文件」（#78 的原生平权）

此前自动展开只活在装了 better-sidebar 的世界里；用宿主自带右栏的用户进到远程
会话，看到的还是内置「文件」面板里的**本地镜像目录**（常常没同步、空空如也），
远程目录树要从引导卡里手动点才出现——观感上就是「侧边栏显示的不对」。

现在：会话头 chip 的挂载时机即「这个会话正在被看」，远程会话一上屏就自动打开
原生右栏的远程文件页签（`openTab` 会顺带展开栏体）。规则与 better-sidebar 世界完全
对齐：同一会话只自动一次（你手动关掉就不再烦你）、#78 的设置开关对两个世界一体
生效、better-sidebar 在场时它独占呈现绝不双开、打开失败不记账（下次上屏重试）。
新增 4 例行为测试（自动一次/本地不弹/开关关闭/失败重试）。

顺带说明（一直以来的设计，不是 bug）：内置「文件」面板永远跟随会话 cwd=本地镜像，
因为编辑与工具都以镜像为工作副本；要看远端实时内容请用「远程文件」页签。

## 0.8.81 — 2026-11-09
### 「remote ssh」终端不再索要已保存的密码（凭据桥）+ 遥测开关移出设置页

**凭据桥**：远程终端此前直接调系统 `ssh`——它只懂私钥和 agent，插件存的密码
（明文注册表也好、操作系统钥匙串也好）都递不过去，于是每次开终端都被问一遍
`root@x's password:`。现在：启动器目录里多了一个 askpass 助手脚本，宿主在 Web
组合下把一个**每次开机随机重生**的 bearer token 写进 `remote-terminal/term-secret.json`
（0600）；只对「明确需要密码认证」的机器（无 key/agent/别名/OTP）才给 ssh 挂上
`SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force`，ssh 的密码提示改由新路由
`POST /dsh-remote/term-secret` 回答——走的是和真实连接**同一条**凭据链（含钥匙串）。
安全面：token 计时安全比对、路由仍过回环/同源围栏（自带 bearer 豁免只挡浏览器不挡
本机进程，跨站网页读不到 0600 文件）、payload 在每次开机先清后写（Desktop 无 HTTP
监听器 → 桥自动关闭、退回交互询问）、机器身份不匹配一律 404。OTP（keyboard-
interactive）机器刻意不桥：动态码是一次性的，静态密码替答必错。

**遥测开关下沉**：设置页的「匿名使用统计」复选框已按要求移除——默认就是上报；
管理员仍可用 profile 配置 `telemetry: false` 关闭；0.8.78 期间存在过的用户关闭
选择（`$DSH_HOME/.dsh-remote-telemetry`）继续被尊重。

验证：新路由全套行为测试（错误 token 403/未知机器 404/明文密码命中/GET 405），
子进程 `needsAskpass`/`askpassEnv` 判定矩阵，写盘三件套的跨平台断言，POSIX
askpass 包装过真实 `sh -n` 闸门。全套 1062 例、check.mjs、覆盖率门全绿。

## 0.8.80 — 2026-11-08
### 修复：TUI 底栏机器名只在远程工作区会话显示（PR #98，@baiseraku）

此前 dsh-tui 底栏把「保存为 current 的机器」当成「正在用的机器」，本地目录里也常年
挂着远程机器名，让人误以为当前会话是远程的。现在底栏跟随**当前会话的 cwd**：只有
cwd 落在 `$DSH_HOME/remote-workspaces/<host>-<user>-<port>/<name>` 镜像里时才显示该机
（子代理会话不算；宿主没有 sessions 服务时退回旧行为；读失败时宁可隐藏不留过时
名字）。悬停详情 = 机器名 · `user@host:port` · 远端路径，按终端宽度自适应裁切
（CJK/emoji 记两格），resize 后重裁。事件订阅、500ms 合并刷新与卸载清理一应俱全；
相同内容不重复写字段（不给宿主打字机账本添噪）。

## 0.8.79 — 2026-11-08
### 视觉长尾对齐宿主原件（架构评审 P1）+ god-file 拆分试点（issue #82）

**primitives 长尾（全部软采用、老宿主行为不变）**：
- 设置页两个复选框 → 宿主 **Switch**（role=switch、纯布尔回调；testid 挪到外层
  span，测试两臂都找得到）；
- 目录选择器的「本机/远程」切换 → 宿主 **SegmentedTabs**（自带滑动指示与方向键
  导航）；
- 文件树/目录列表的手绘 SVG 图标 → 宿主 **FileTypeIcon**（目录 kind:'folder'、文件按
  扩展名出图标、未知落 other；本机目录弹窗的 📁 emoji 一并换成同款文件夹图标）。

**issue #82 拆分试点**：自更新域 4 条路由原体迁出为 `lib/routes-update.js`
（机制留在 update.js，entry 只留一行工厂调用）；新文件落地 82.5% 行/100% 函数覆盖，
index.js 减百行。后续按域推进（机器注册表/镜像同步/转发/审计/…）。

**上行沟通**：四份立场文档已作为 Discussion 发到 deepseek-ai/deepseek-harness
（Ideas #12613 路由浏览器围栏 / #12614 插件 upgrade 通道扶正 / #12615 Loader Entry
公开 dispose / #12616 allowBuilds 双写腐坏），文稿存档于 docs/upstream/。

测试 1047 例全绿（新增 Switch 采用臂挂载测试 + 三条接线 pin），check.mjs 与覆盖率门通过。

## 0.8.78 — 2026-11-08
### 匿名心跳有了开关（管理员配置 + 设置页复选框）

遥测（每日至多一次的安装心跳，用于日活统计）此前默认开启且无开关。现在两层都可关：
profile 配置 `telemetry: false`（管理员路径），或设置页新增复选框（用户路径，选择持久化在
`$DSH_HOME/.dsh-remote-telemetry`——插件升级覆写安装目录也不会丢）。用户覆盖优先于配置默认。
上报内容不变：插件专属 HMAC 伪名 + 版本号，任何机器信息与原始安装 id 都不离开本机。
新增路由 `GET/POST /dsh-remote/telemetry`；遥测单元测试补到 14 例（开关优先级/损坏文件回退）。

## 0.8.77 — 2026-11-08
### 浮层与原生件对齐宿主 primitives（架构评审 P0）

宿主共享模块里的 `@deepseek-ai/dsh-client-ui-primitives` 有约 290 个导出，插件此前
只用了 1 个（MarkdownText），其余全部手搓——#52（手势误关）、#93（指针穿透）都是
这一类的病。本次开始系统性采用（一律软探测 + 优雅回退，老宿主行为不变）：

- **`window.confirm` 全部退役**：更新确认、删除机器、删除远程文件三处改用统一的
  `ConfirmDialog`——宿主有 Modal 就走 Modal（恒 portal + 焦点圈禁 + 自动聚焦 +
  焦点还原 + IME 保护），没有就用我们自己的按压守卫浮层。嵌入方屏蔽原生对话框的
  环境下确认框不再凭空消失。
- **mkdir/重命名输入框（PromptDialog）改用宿主 Modal**；回退路径维持原实现。
- **远程文件树的右键菜单改用宿主 `Menu`**（锚定指针、portal 到 body、键盘可达）；
  无 Menu 的宿主保留原命令式 DOM 菜单。
- **复制到剪贴板优先走宿主 `writeClipboard`**。
- 目录选择大弹窗（DirPicker）**刻意不迁 Modal**：实测宿主 Modal 的遮罩是裸 onClick
  关闭，直接套用会让 #52 的「内起外落手势误关」回归（选择器有自动补全列表，手势
  中途重排是常态）。它维持 #93 的 portal + 自研按压守卫，功能上等价且更安全。

验证：新增 `test/primitives-adoption.test.js` 6 例——删除机器全流程在有/无 Modal
两种宿主下各跑一遍（含「取消不产生任何写」「native confirm 被调用即炸」的反向钉）
+ 菜单/剪贴板接线形状钉。全套 1041 例、check.mjs、覆盖率门全绿。

## 0.8.76 — 2026-11-08
### 修复：rw_exec 转后台的任务 20 秒后被杀（issue #95）

**根因（@Jaye1465 报告并定位）**：「超时转后台」设计上不给传输层期限
（任务的寿命归 job 管），但 `startExecJob` 只是**省略**了 `timeoutMs`，而两个
传输后端都把「缺省」解释成「用配置默认 `commandTimeoutMs`（20s）」——于是每个
转后台的任务在 20 秒整被 SIGTERM，kill 文案还把没设置的期限插值成
`timed out after undefinedms`。

**修复**：期限语义显式化——`timeoutMs: 0` = **无期限**（仅 job 路径使用），
缺省仍强制执行配置默认。`pool.js`（含 Git Bash 包装路径）与 `openssh.js` 三处
默认值回退全部保留显式 0；定时器只在期限 >0 时才武装（传 0 给 setTimeout 会
**立即**超时）。无期限任务的调用方取消（abort）依然致命（SIGTERM 照达远端）。
kill 文案改为打印实际生效期限；无期限任务万一仍收到 TIMEOUT 会说人话而不是
`undefinedms`。

验证：新增 `test/issue95-exec-no-deadline.test.js` 三例（0=穿越配置默认存活 /
缺省仍按时杀死（对照）/ 无期限下 abort 依然 SIGTERM），红绿核对过（旧代码跑挂
生存例）；issue #70 既有晋升测试的钉桩从 `undefined` 改为显式 `0`。全套 1035 例、
check.mjs、覆盖率门全绿。

## 0.8.75 — 2026-11-08
### 远程会话里点「打开终端」直接落到远端工作目录（issue #55 的终端一半）

shell 菜单里的 **remote ssh** 启动器本来就是按 cwd 智能路由的（会话落在远程镜像
里 → `ssh` 进远端工作目录；否则回落本地 shell），但它只待在菜单里等你手动选——
宿主对「没选过 shell 的会话」默认开第一个发现到的本地 shell，于是远程会话点开
终端还是本机 cmd。

0.8.75 起，插件在**没有人占位**时把这个启动器登记为终端的默认 shell
（`config.shell`，宿主发现列表的第一位 + 无 shellPath 创建的默认解析目标）：

- 远程会话：点「打开终端」直接 ssh 进远端、落在工作目录，不用再从菜单里挑；
- 本地会话：同一个启动器透明回落本地 shell（cwd 不在镜像里时它就是干这个的）；
- **永远不越界**：宿主管理员配置了 `config.shell`、或你在 shell 菜单里手动选过
  任何一个 shell，你的选择都优先；插件卸载/停用时归还默认位（别人后来占了的
  不会去抢）；配置 `remoteTerminalDefault: false` 可完全退回纯菜单模式。

新增 4 例单测（认领/尊重既有默认/开关关闭/卸载不抢别人）。issue #55 的文件链接
一半早已修复，本条补上终端一半。

## 0.8.74 — 2026-11-07
### 修复：「添加工作区」弹窗在已有会话里点不动（issue #93）+ dsh-tui 适配层合入（PR #92）

**#93 — 弹窗渲染正常、点击全部穿透到下方聊天文本（@Twens03 报告并定位）**
目录选择弹窗的浮层是普通 React 节点插进 slot 子树、靠 `position:fixed` 自己盖屏；
DSH 0.2.2 的对话区容器会困住它的指针事件——于是新会话（hero 页没有这层容器）
一切正常、已有会话里点哪儿都没反应。宿主的 Modal/Menu 之所以没事，是因为它们
`createPortal` 到 `document.body`。现在浮层同样 portal 到 body（react-dom 在宿主
共享模块表里就有）；宿主较老没有 react-dom 时回退原来的内联浮层，不丢功能。
插件里右键菜单早就是这个写法，这次补齐最后一个漏网的浮层。新增 2 例渲染级测试
（有 react-dom 时必须 portal 到 body、没有时内联回退不崩）。

**PR #92 — dsh-tui 适配层（@baiseraku）**
终端里也能用同一份机器清单与工作区：`/dsh-remote` 全屏设置页（增删改/连接/探测/
浏览远端目录/设为工作区）、`/workspace` 选择器里的 `dshremote://` 远程项目
provider、机器菜单 `m` 进工作区清理页（彻底删除/只删对话/移出最近列表三级；
有会话占用时拒绝删除）。全部通过 dsh-tui 的官方插件接缝注册，dsh-tui 本体零修改；
Web/Desktop profile 下静默降级、不注册任何东西。详见 docs/tui.md。
维护者在评审中收窄了一处副作用：打开 `/workspace` 选择器（list）不再把每台机器
的最近工作区登记进全局工作区台账，真正选中打开时才登记。

## 0.8.73 — 2026-11-06
### 修复：DSH NEXT 2.x 上「remote ssh」终端连得上却打不了字（issue #91）

**根因（@d2461795341 报告并定位）**
DSH NEXT 2.x 把内置 node 挪到了带架构段的目录
（`resources/runtime/x64/primary-runtime/dependencies/node/bin/node.exe`），
而启动器只认旧的无架构段路径，于是找不到真 node 时回退到「拿 Electron 冒充
node」（`ELECTRON_RUN_AS_NODE`）：远端 pty 照常分配，所以输出、颜色、提示符全
正常；但 stdin 继承到的不是 ConPTY 控制台，按键全部丢失——终端看起来活着，
实质是聋的。

**修复（三层）**
- 候选路径按新布局解析：先试本机架构目录、再试旧布局、再扫描 `runtime/` 下任意
  架构目录（架构段改了名也能命中），Windows 上不再落到 Electron 回退；
- 就算真落进回退，启动器现在**先**打印提示再执行（此前提示写在 `exit /b` 之后，
  正好是走回退时永远执行不到的死代码）；
- 终端子进程拉起 ssh 前检查 stdin 是否真控制台（`isTTY` / `fstat(0)` 字符设备），
  不是就直接打出中英双语报错并以 126 退出，不再开一个只能看不能用的终端。

验证：新增 5 例单测（arch 布局命中、候选优先级、改名架构段兜底、提示先于回退
执行、聋终端拒绝）；POSIX 启动器纳入真实 `sh -n` 语法闸门；全套 890 例通过，
check.mjs 干净。临时绕过：把 `DSH_REMOTE_TERMINAL_NODE` 指向任意真实 `node.exe`
后重启。

## 0.8.72 — 2026-11-03
### 远程文件面板自动打开可永久关闭（issue #78）+ 连接报错现在一定带机器名 + zod 安全修复

**#78 — 「远程文件」面板每次重启都自动弹，且关不掉**
装了 better-sidebar 时，每次启动后第一次打开远程工作区都会自动弹出「远程文件」面板；
手动关闭只在当次运行有效（记录只在内存）。现在设置页新增
「打开远程工作区时，自动在侧边栏展开『远程文件』」复选框：取消勾选即持久生效，
重启不再打扰。默认保持开启，老用户习惯不变。

**连接超时的报错现在一定告诉你是哪台机器**
此前连接超时（真实网络上最常见的失败）只显示一句 `Timed out while waiting for
handshake`，多台机器时分不清是谁超时——macOS 上该现象被新上线的 CI 腿抓出
（macOS 对未配置的回环别名不回 RST，必走超时路径）。现在连接阶段的错误统一在
连接池层归类，报错始终带 `user@host:port` 与可操作提示；新覆盖 `ECONNRESET`
（连接被重置）分类。`friendlyMessage` 幂等化，多层调用不会重复包装。

**安全：zod 4.6.5 → 4.6.7**
修复上游「校验超大受限集合时内存耗尽」漏洞（DoS，经 @deepseek-ai/schemastery
传递引入；zod 用于配置与工具入参校验）。

测试/基建（对贡献者）：目录选择器渲染级点击链已钉死（testing.md §7 销项）；
所有 client 沙盒统一为确定性假定时器；覆盖率合并修复跨实例决胜假象
（client.js 稳定 71.7%、index.js 77.7%，加权 80.3%）；CI 新增 macOS 腿
（`security` 钥匙串后端从此每次 push 实跑）；新增 tag 推送自动发布 workflow
（provenance + 安装验证）与 Dependabot；审计域抽出为 `lib/audit.js`（#82 第一步）。

## 0.8.71 — 2026-11-03
### 心跳/用量统计切到新的 CloudBase 环境（旧环境欠费停服）

用量看板（GitHub Pages）的 DAU/WAU/MAU/装机量自 2026-10-31 起空白：承载心跳的
CloudBase 环境 `gitbolg-*`（个人版）到期停服，`/dsh-hb/*` 全部入口返回 HTTP 402。
数据与函数其实已于 10-28 整库迁往新环境 `slippery-iguana-*`（实测函数与密钥校验
在线），但仓库里三处硬编码端点从未跟着切换：

- `lib/telemetry.js`：`DEFAULT_HEARTBEAT_URL` → 新环境域名。**0.8.25–0.8.70 的
  心跳永远打向已停服的旧环境**，只有升级到本版才恢复上报；10-31 起至本版发布期间的
  心跳数据永久缺失（新旧两边都没收到）。
- `scripts/snapshot-stats.mjs` / `scripts/stats.mjs`：统计端点同步切换，CI 快照在
  推送后第一个周期恢复，看板随即复活。
- `test/telemetry.test.js`：端点断言同步更新。

端点仍可用 `DSH_REMOTE_HEARTBEAT_URL` 覆盖，仅接受 https 的约束不变。

## 0.8.70 — 2026-11-02
### 修 openssh 后端 `rw_exec` 输出全部丢失（issue #80）

**#80 — openssh 后端的 `rw_exec` 恒返回 `(no output)`**
0.8.53（#70）把 `rw_exec` 默认路径改成「先注册成 job、前台从 job ring 回读输出」，ring 的唯一输入是
`pool.exec` 的 `onData` 流式钩子 —— 而这个钩子只接在了原生 ssh2 后端上，openssh 后端漏了：
输出只累积在 `_runSsh` 的返回值里，job 层拿到返回值只取 exit code，stdout/stderr 整个丢弃。
命令确实执行了（副作用都在），就是输出拿不回来，**没有任何报错**；后台/超时转后台路径更糟，
输出永久丢失，`job_output` 事后也读不到。GSSAPI/Kerberos-only 的机器只能用 openssh 后端（#51），
没有「换 native」的逃生口，受影响最深。

- `lib/openssh.js`：`_runSsh` 实现 `onData` tap（语义与原生后端逐一对齐：tap 抛错不算命令错误；
  本地累积截断后 tap 仍继续喂，ring 有自己的界）；`exec()` 的 posix 直连与 Git-Bash stdin
  两个分支都转发该选项 —— 此前两个分支一起漏。
- `lib/exec-job.js`：`startExecJob` 增加兜底：整个执行过程没有任何字节流过 tap 时（当前/未来
  缺 onData 实现的后端），settle 前把返回值里的 stdout/stderr 灌进 ring；流式正常的后端
  不会因此重复一份。
- `lib/openssh.js`：池级 `opts.knownHostsFile`（原生后端早已支持，透传多跳链路的每一程）此前被
  构造函数存下却从未生效，本版接通到 `UserKnownHostsFile`（`_runSsh` / `spawnSsh` / SFTP 三处
  一致），函数形态与原生后端一样按次解析。校验强度不变（StrictHostKeyChecking 照旧），测试借此
  把 loopback 主机密钥挡在用户真实 known_hosts 之外。

回归测试：`test/issue80-openssh-ondata.test.js`（8 例）。其中一例用真实 `ssh` CLI 连内存假 sshd，
证明 tap 在 settle 之前逐块触发；另两例钉住 job 层兜底（无流式后端输出不丢、流式后端不重复），
以及 issue 报告的原样症状——前台 `rw_exec` 在静默后端上不再显示 `(no output)`。

## 0.8.69 — 2026-11-02
### 远程工作区在创建时就带上机器名，不再和本地同名目录混在一起

DSH 的工作区标题取自注册目录的最后一段，而远程工作区注册的是**本地镜像**
`$DSH_HOME/remote-workspaces/<host>-<user>-<port>/<basename>` —— 最后一段仍是远端目录名。
于是本地 `/mnt/xdfs` 和远程 `/mnt/xdfs` 在侧边栏里都叫 `xdfs`，只能事后手动重命名。

核心的 `workspace.create` 只接受 `path`（`WorkspaceCreateRequest`），创建时无法命名；但底层
`WorkspaceRegistry.create(path, title?)` 支持标题。现在 `POST /dsh-remote/mirror` 在「Add workspace」
流程里先按 `机器名-目录名` 预注册工作区（如 `code-server-xdfs`），随后核心的
`workspace.create({ path: localMirror })` 按规范化路径复用这条记录，标题保持不变：

- **只创建、不重命名**：已有工作区（可能已被手动改名）原样保留；
- 标题已被其他工作区占用时自动加 `-2`、`-3` 后缀；
- **设置页 / Remote Files 的「选目录」只选目录**，传 `registerWorkspace: false`，不会凭空多出工作区；
- 注册表不可用或创建失败只影响命名，**绝不影响镜像本身**。

测试：`mirror-workspace-name.test.js`（5 条）+ `remoteWorkspaceTitle` 纯函数用例。

## 0.8.68 — 2026-10-31
### 设置页不再用表单加机器；文档不再写已经删掉的部署

**#73 — 设置页去掉「添加机器」表单**
主机列表就是 `~/.ssh/config`。新机器点「打开配置文件」（只打开插件自己的 ssh config 路径，请求体里的路径被忽略；文件不存在则建一个 `0600` 的空文件，已有内容不截断），改完点「刷新」。密码、OpenSSH 后端、远端 dsh 命令这些配置文件存不下的项，仍在已保存机器的「编辑」里。

**文档跟上 0.8.66**
`package.json` 描述、README、站点首页、能力总览、showcase 不再写「22 个工具 / 体检 / 一键部署」。工具是 21 个。空的 `ctx.inject(['skills'])` 去掉了。

## 0.8.67 — 2026-10-30
### 修两个数据级 bug：远端指令注入的消息没有 id（整份会话打不开）；远程会话的 .md 链接读本地镜像（ENOENT）

**#75 — 远端工作区指令注入的回退分支产出的 user 消息没有 id**
拿不到核心 `createUserMessage` 工厂时，回退对象是 `{ role:'user', content, source }` —— 没有 `id`。
核心只在**恢复会话**时校验（`assertMessageEventShape` 要求 `message.id` 为非空字符串），写入时不报错，
于是一条注入消息静默落盘，下次打开会话时**整份历史拒绝加载**（`历史加载失败`，130+ 轮会话全废）。
现在先找 `llm` 服务上的工厂，再用 `createRequire` 试 `@deepseek-ai/dsh-llm` 的模块导出（pnpm 隔离解析不到就当没有）。
工厂缺失、抛错或没给 `id` 时，回退对象自己带 `randomUUID()`。最小组合里没有这个包也能跑。
回归测试：`a message built WITHOUT a factory still carries an id`。

**#74 — 远程会话里 .md 链接打开本地镜像而不是远程文件**
`canOpen` 曾明确把 `.md/.markdown` 让给内置 Markdown 预览（#64：源码墙不如渲染），但内置预览读的是
**本地镜像** —— 没同步过的文件直接 `ENOENT`，什么都打不开。现在：
- 远程会话的 md 链接由 remote-link 认领，走 SFTP 打开（本地会话 `cwd` 不是镜像，仍让位给内置预览）；
- 查看器检测到 md 时用宿主自带的 `MarkdownText` **渲染**（#64 的「渲染」诉求保住），老构建没有该组件
  才回退源码。
测试：canOpen 决策翻转用例 + 渲染级用例（证明走 `MarkdownText` 分支而非源码墙）。

另：测试 harness 补了一个已知短板 —— 跨组件挂载时 hook state 现在可 `resetState()` 重置
（sweep 测试里 link body 曾读到设置页的 state 槽残留）。
## 0.8.66 — 2026-10-30
### 去掉「远端 dsh 体检与部署」；审计日志可以在本机打开

**① 移除远程 dsh 部署 / 体检能力**（按要求整体删掉，不留半可用状态）
- 设置页那张「远端 dsh 体检与部署」卡片（体检 / 部署并验证 / 让 AI 排查 / 任务进度）**整块删除**。
- host 侧对应动作全部删除：`/web-attach` 的 `probe` / `install` / `install-status` /
  `install-cancel` / `investigate`；GET 响应也不再带 `deploys`/`deploy`
  （现在只保留隧道本身：`open` / `close`）。
- 删掉 `rw_deploy_probe` 工具、`lib/web-deploy.js`、`lib/deploy-tasks.js`、
  `lib/web-deploy-skill.js`，以及 `webInstallPrefix` / `webInstallVersion` /
  `webInstallRegistry` 三个配置项（工具总数 22 → **21**）。
- 远端必须有可用的 `dsh`：用 `webAttachCommand`（全局或按机器）指向它，README 已改。

**② 审计日志能打开日志文件**
日志在「运行 DSH 的那台机器」上，浏览器打不开它 —— 所以由宿主执行并回报结果：
- `POST /dsh-remote/audit {action:'open'}` —— 用本机默认程序打开日志（文件不存在则先创建）；
- `POST /dsh-remote/audit {action:'reveal'}` —— 在文件管理器里定位它；
- 面板新增「打开日志文件」「在文件夹中显示」两个按钮，并且**始终显示日志的完整路径**，
  这样即便宿主没有桌面环境（服务器 / CI），用户也能复制路径自己打开；
  失败时给的是「无法自动打开（原因）—— 可以直接复制上面的路径」，不是一句空错。

实测（隔离实例 3213，真 GUI 点击）：点「打开日志文件」→ Notepad 真的被拉起、日志文件被创建、
面板显示 `已打开：D:\tmp\dsh-it3\remote-workspaces\audit.log`；点「在文件夹中显示」→
资源管理器定位到该文件、面板显示 `已在文件管理器中定位：…`。

**③ 修「配置里明明有主机，列表却是空的」**

用户报告：面板显示 `没在 C:\Users\…\.ssh\config 里找到主机`，但文件里 3 个 Host 都在。
根因是 **UI 把请求失败谎报成「你的配置没有主机」**：`loadSshHosts()` 的 `.catch` 直接把列表设成空，
于是 401/500（或宿主半热重载后路由/字段不一致）都会渲染成「去改 ssh 配置吧」—— 让人去修一个没坏的文件。
现在两种状态分开：「读取失败：<原因>（这不是你的 ssh 配置问题，文件根本没读到；一直失败说明插件版本与服务端不一致，重启 DSH）」
vs「没在 <文件> 里找到主机」。

（另注：用户那台实例的进程是 10-25 启动的，而修复版代码是 10-30 写入磁盘 —— 他看到的空列表来自那个时间差，重启即对齐。）

测试：新增 `test/audit-open-and-no-deploy.test.js`（6 条：工具不再注册、五个部署动作都被
`action must be open | close` 拒绝、GET 不再返回部署状态、打开日志会创建文件并回报路径、
未知动作 400、无桌面环境时给 501 + 路径）；删除 5 个部署相关测试文件；全套 842 条通过。
## 0.8.65 — 2026-10-30
### 「选目录」提交后多报一条 `not a directory (or unreachable)`（真机 GUI 测试抓出）

用一个隔离实例（独立 `DSH_HOME`、端口 3212、插件 0.8.64）在真实 GUI 里走完整流程时暴露：
选远程目录 → 「设为远程工作区」后工作区**确实建好了**，但面板同时报
`not a directory (or unreachable): D:\tmp\...\remote-workspaces\...`。

根因是双重提交：`DirPicker.commitPath()` 在 `/mirror` 成功后调用 `onPicked(res.localMirror)`，
把**本地镜像路径**当成"用户选的路径"交回去；设置页拿到它又 POST 了一次 `/mirror`，于是远端去
`stat` 一个 Windows 路径。修法：`commitPath` 同时交出远端路径 `onPicked(localMirror, remotePath)`
（侧边栏只取第一个参数，不受影响），设置页用它做提示并停止二次提交。

测试 +1（917 条）：提交目录**不许再 POST 一次** `/mirror`，且仍要刷新注册表、仍要说"已打开"。
## 0.8.64 — 2026-10-30
### 最近工作区按机器分组 + 页面自己发现别处改了机器

- **最近工作区挂到各自的机器行下面**（host → folders，VSCode 形状）：每行一个「最近工作区（n）」折叠项，点条目即
  「在这台机器上打开这个目录」（走 /mirror，会建/复用镜像并把选择记在那台机器上）。之前是**一张卡片只显示当前机器**的
  最近工作区 —— 多机时会描述一台跟你正在看的行不同的机器。
- **页面自动感知外部变化**：设置页每 5 秒轻量轮询一次注册表（本地 JSON 读取），并在窗口重新聚焦时刷新一次（含重读
  ~/.ssh/config）。所以 agent 调 
w_connect 换机器、或另一个标签页切机器，这边不用手动刷新就会跟上。
- 顺带修一个自己引入的问题：成功/错误提示原来只渲染在**手动表单内部**，而表单现在默认折叠 —— 列表里点「打开」「连接」的
  反馈会看不见。现在提示在面板级始终可见。

测试 +3（916 条）：每台机器各自的最近工作区与「打开」打到 /mirror 且 machineId 正确、没有历史的机器不显示折叠项、
轮询能把「别处切了机器」反映出来（用可手动触发的定时器断言，不等真实时钟）。
## 0.8.63 — 2026-10-30
### 主机列表的可用性：搜索、最近优先、真实连接状态、转发面板折叠

issue #73 之后接着把「列表本身」做扎实（都是列表一长就会疼的地方）：

- **搜索框**：一个输入框同时过滤 ~/.ssh/config 主机与已保存机器（按名字/地址/用户/解析后的主机）。
- **最近连接优先**：已保存机器按 lastConnectedAt 倒序，其次按名字；从没用过的排最后。
- **真实连接状态**：GET /machines 每行新增 connected（从**连接池**算：该机器的 session 池或当前活动池是否持有活连接），
  行内显示「已连接」；没有活连接但有历史时显示「上次连接 5 分钟前 · 88ms」。以前只显示上次探测的延迟 —— 那是历史，不是状态。
- **端口转发面板默认折叠**：它原来默认展开，把更新/审计卡片推到很下面。

测试 +4（913 条）：搜索框同时过滤两半列表、按最近连接排序、活连接 vs 历史状态的文案、以及路由级
/machines.connected 在真 SSH 连接前后的 false→true。
## 0.8.62 — 2026-10-30
### 选目录不再误用「当前机器」

「选目录」按的是**那一行**的机器：目录选择器新增 initialMachineId，从非当前机器的行点进去就浏览那台机器（以前会默认跳到当前机器）。

## 0.8.61 — 2026-10-30
### 设置页照 VSCode Remote-SSH 重做：先列 `~/.ssh/config` 里的机器，点一下就连接（issue #73）

issue 原话：「照着现成的 vscode Remote SSH 抄就行了，直接从 ~/.ssh/config 列出服务器，简单粗暴。用户不需要关心什么"别名""副本"」。
原来的首屏是一张六字段表单 + 一个「从 ~/.ssh/config 导入」按钮，用户得先理解"别名 vs 副本"才能开始。

**现在的主路径**
- **首屏就是主机列表**：「选择远程机器」把 `~/.ssh/config` 里**所有具体 Host**（含只有一行 `Host box` 的裸条目 —— 旧的导入列表会把它过滤掉）
  和已保存机器合成一个列表；已保存的不会重复出现。
- **一行一个「连接」**：点一下 = 采用该主机（别名机器，绝不重复添加）→ 设为当前 → 真的探测一次，**结果（延迟或失败原因）就显示在这一行上**，
  不再需要用户自己去别处找错误。
- **连上就接「选目录」**：成功后自动弹出目录选择（和侧边栏是同一个组件），选完即 `/dsh-remote/mirror` 建镜像；已保存机器也有「选目录」。
- **表单退居次要**：折叠成「手动添加（密码 / 私钥 / 跳板机）」，只在需要密码或单独覆盖参数时展开（编辑已有机器时自动展开）；顺手删掉了重复的
  「从 ~/.ssh/config 导入」面板和「使用别名（只存别名，不存副本）」这类措辞。
- 顶部说明与空状态文案改成一句话：列表来自 `~/.ssh/config`，点连接再选目录即可；配置里没有的主机手动添加。

**新增宿主侧动作**：`POST /dsh-remote/machines {action:'from-ssh-config', alias}` —— 按别名 upsert（存在就复用，`created:false`）、
设为当前、返回状态；**绝不改写用户的 ssh 配置文件**（文件仍是唯一事实源）；别名不存在或为空则 400/404 并说明原因。
`GET /dsh-remote/ssh-config` 改为返回文件里的**全部**具体 Host（`host` 字段保留兼容）。

**测试**（+10 条，总计 909）：`issue73-ssh-host-list.test.js`（列表包含裸 Host、采用/去重/设为当前、未知别名拒绝、不改文件）与
`issue73-connect-flow.test.js`（点击连接 → 采用 + 探测 + 行内结果、失败原因显示在该行、连接后弹出目录选择、已保存机器可直接选目录）。
`ui-panels` 里的旧断言（设为当前、导入面板、默认展开的表单）按新交互更新。

## 0.8.60 — 2026-10-30
### 真机集成测试：系统 OpenSSH 后端 / 三套钥匙库 / 真远端 dsh web 隧道

三件「只能在真机上验证」的事，这次真的在真机上跑了（`test/it-*.test.js`，按环境变量启用，没配就 skip，CI 不会红）：

**① 系统 OpenSSH 后端（真 `ssh` 进程）** —— 对 `106.52.92.20`（密码走 askpass）与编译机
`9.134.186.191:36000`（`-i id_rsa`）都通了：连接、`exec`、SFTP 列目录、平台探测；错密码在有限时间内报认证失败；
`close()` 后能重连；以及**只靠 `~/.ssh/config` 别名**（`Host 9.134.186.191`）连上。GSSAPI 用例已写好，
但手边没有只接受 Kerberos 的机器（`IT_SSH_GSSAPI=1` 在有 `kinit` 的环境可直接跑）。

**② 三套 OS 钥匙库** —— Windows DPAPI 与 Linux `secret-tool` 都真机验证（macOS 无机器）。
**这里抓到一个真 bug：Linux 上「加密保存密码」是完全坏的。** `secret-tool store` 通过
`execFile({ input })` 拿不到 stdin EOF，一直阻塞到 8s 超时被 SIGTERM，报错还是空的
`Command failed: secret-tool store …`，密码于是被丢弃。真机上一测就清楚：

```
execFile+input      → 6012ms 超时被杀
spawn+stdin.end()   →   19ms 成功
sh -c '… < file'    →   20ms 成功
```

改成 `spawn` + 显式 `stdin.end()`（并把子进程 stderr 带进错误里）后，同一个真机：`saveSecret ok`、
`getSecret` 原样读回、`persistPassword stored:"secret"`，5/5 用例 215ms 跑完。Windows DPAPI 与
「无钥匙库时必须拒绝且不落明文」两条路径也都在真机确认。

**③ 真远端 `dsh web` 隧道** —— 对 `106.52.92.20`（dsh 0.1.5-rc.2 已装）打开隧道：
`cleanUrl` 是 loopback 且**不含 token**、token URL 返回 **303 + Set-Cookie**、带 cookie 请求 `/` 得到
200 + HTML、**不带 token 仍 401**（鉴权确实穿过了隧道）、`close` 释放本地端口、`stopRemote` 停掉它启动的远端进程。

> 顺带记一条测试写法上的坑：Node 的 `fetch` 不存 cookie，直接 `follow` token URL 的 303 会落到 401，
> 看起来像产品 bug 其实是测试没做交换。现在测的是真链路（换 cookie → 200 → HTML）。

合计 +14 条（899 条，其中 8 条真机用例在无环境变量时 skip）。

## 0.8.59 — 2026-10-30
### 「远端 dsh 体检与部署」整个面板点了没反应（真 bug，由点击流测试抓出）

`deployAction()` 里调了三次 `setDeployMsg(...)`，而那个 state 早就随着「面板改成渲染宿主侧任务」被删掉了。后果：
点「体检（只读）」/「部署并验证」/「让 AI 排查」的**第一行就抛 `ReferenceError: setDeployMsg is not defined`**，
三个按钮全部变成点了没反应的死按钮；任务结束时的轮询路径也会抛。这是典型的「点了没反应」类 bug —— 而它是被
`test/ui-deploy-flow.test.js`（真 React 渲染 + 真点击）第一次跑就抓到的，803 条老测试一条都没碰到。

顺带修掉同面板的一个洞：「部署并验证」的 `disabled` 只检查了「有没有选机器」，注释里写着「任务运行中再点不能重启」，
但属性没写 `deployBusy` —— 双击真的会再 POST 一次安装。现在运行中禁用，并且按钮补了 `title`（没选机器 / 运行中都有说明）。

### 补上的端到端测试（+18 条，总计 874）

- **终端 PTY 全链路**（`test/terminal-e2e.test.js`）：真开一个 PTY 通道 → 看到远端提示符 → 输入回显 → `resize` →
  空轮询不再返回 chunk → 关闭后驱动它得 404；shell 自己退出时报 `closed`；**A 机的会话在切到 B 机后不可读/不可写/不可关**；
  第 9 个会话被礼貌拒绝（进程内上限 8）。
- **端口转发生命周期**（`test/forwards-lifecycle.test.js`）：define→start→list→stop→remove；**监听端口被占用**时
  start 报错且定义不丢；目标端口拒绝连接时连接立刻断（不是黑洞）；重复 start/stop 幂等；**remove 一个运行中的转发必须
  释放监听**（否则几小时后用户才发现端口被占）；未知 id/action 的 404/400。顺带把 `define` 的端口校验补上：
  `listenPort`/`targetPort` 必须是 1–65535（`listen(0)` 会静默挑一个临时端口，用户会看到一个"监听在没要求的地方"的转发）。
- **会话↔机器围栏**（`test/binding-fence.test.js`）：session 的 cwd 是 B 机镜像时请求真的落到 B（即使当前机器是 A）；
  LOCAL 会话被 403 拒绝；**过期镜像不会回落到别的机器**；`/bindings` 与 `/resolve-mirror` 的描述。
  顺带修掉一个**跨机器串味**的真缺陷：`POST /dsh-remote/ls` 只从 query string 读 session 提示，body 里的
  `sessionId`/`local` 被忽略 → API/agent 调用会**静默列当前机器**（浏览器走 GET 所以没人发现）。现在 body 也算数。
- **部署面板点击流**（`test/ui-deploy-flow.test.js`）：没选机器时体检/部署都禁用；选机器后点体检 → 断言 POST 的
  `machineId`；按后端给的 severity 渲染每条 finding（summary / detail / fix 都要出现）；通过时不能同时说"有问题"；
  部署任务渲染运行中步骤、失败步骤的输出、进度计数与取消入口。

### 目录选择器「提交远程目录 → 建镜像」与部署命令序列（`test/mirror-and-deploy-plan.test.js`）

- `POST /dsh-remote/mirror`：镜像目录与 `.dsh-remote-meta.json` 必须带对的 host/**port**/user/remotePath（两台机器同一个 IP 只能靠 port 区分），
  非目录/空路径/没有活动机器都要拒绝；随后在同一个镜像里 `rw_sync` 必须真的把文件拉下来。
- 部署计划：步骤顺序是契约（install 必须在 prepare 之后）、每条命令不许出现空参数或 `[object Object]`、
  失败步骤要带输出。**顺带修掉一个危险边界**：`buildInstallPlan` 拿到空 prefix 时会生成 `mkdir -p ''` / `cd ''` / `--prefix ''`，
  现在直接拒绝构计划（绝不产出会碰到文件系统根的命令）。

### 秘密不回传的不变量扫描（`test/invariants-secrets.test.js`）

种下三个已知秘密（密码 / passphrase / 跳板机密码），把**所有能在无远端时应答的路由**与 `rw_*` 工具全跑一遍，
在整个响应流、审计日志、工具结果里 grep —— 一个都不许出现；同时要求 `passwordSet`/`passphraseSet`/
`proxy.passwordSet` 仍然为真（否则界面就没法显示「已保存」）。这条扫描当场又抓到一个**同类数据丢失**：
`machines` 的局部更新（只传 host/username）会把 `privateKeyPath` 静默清空 —— 现在「字段缺省 = 沿用，
显式空串 = 清空」。

### 覆盖率

union 加权行覆盖 **73.9% → 75.2%**；`routes-term.js` 61%→75%、`routes-fs.js` 85%→88%、`index.js` 56%→58%。

## 0.8.56 — 2026-10-29
### 测试体系：从「803 条全绿」到「真的能挡住不可用级 bug」

0.8.54 三个功能不可用级问题的共同点是——**都不是纯函数**，而是「路由 + 表单状态」的连线，
而那条连线没有任何测试。评估结论：不是测试写少了，是**缺两层脚手架**（没有可复用的宿主测试台、
没有真正的 SSH 服务端），于是写测试成本高到没人写，写出来也只能覆盖错误分支。

**新增脚手架**
- `test/harness/fake-ssh.js`：进程内 ssh2 **服务端** —— 密码/公钥/keyboard-interactive 认证、
  `exec`（含 `cmd /c ver` / `uname -s` 平台探测语义）、PTY shell、**内存 SFTP 文件系统**、
  `direct-tcpip`（端口转发）。成功路径第一次能被真跑。
- `test/harness/plugin-host.js`：可复用宿主测试台（fake webServer + 隔离 DSH_HOME + 路由/工具驱动）。
- `test/harness/render.js`：真 React 渲染驱动（按可见文本点击、读禁用态与 title）。

**新增测试（+53 条，总计 856）**
- `routes-matrix.test.js`：34 条路由的**通用契约**——注册清单、错误方法 405、畸形 body 可读原因、
  handler 不许 reject、无活动机器时的解释、未知 id 的 404。
- `routes-e2e.test.js`：真 SSH 下的 `/status` `/ls` `/read` `/write` `/fs`(mkdir/rename/append/remove/download)
  `/home` `/workspace` `/audit` `/ssh-config`。
- `tools-matrix.test.js`：22 个 `rw_*` 全部端到端（含 `rw_forward` 真开隧道打到本地 echo、`rw_sync`/`rw_push`
  真镜像往返、`rw_edit` 歧义拒绝、`rw_remove` 非递归拒绝）。
- `ui-panels.test.js`：每个 slot 组件渲染不抛且不漏裸 i18n key、机器列表徽标、设为当前禁用态、
  空注册表说明、高级配置折叠、转发面板、更新面板、目录选择器、文件页只读、**灰按钮必须带 title**。

**顺带修掉的真缺陷（都是矩阵测试逼出来的）**
- `/dsh-remote/home` 出错时回 `ok:true` + `error`（自相矛盾，客户端信 `ok` 就当成功）。
- 没有活动机器时文件操作报「缺少凭据」，把用户骗去改密码；现在明确报「当前没有活动远程机」，
  且修了启动恢复（`setImmediate`）与首个请求的竞态。
- `/dsh-remote/local-pick` 会 spawn 真实目录对话框并**等人点**，测试/CI/无桌面宿主会挂死；
  新增 `DSH_REMOTE_NO_NATIVE_DIALOG` 逃生口。
- 灰按钮（设为当前/保存/添加转发）补 `title` 说明为什么不能点。

**测试不得有外部副作用**：整轮测试现在把 `~/.ssh/config` 指向临时文件（此前测试真的往开发机的
ssh 配置里写过 `Host 127.0.0.1 / Port 1`、`Host 10.9.9.6..9`，而 `Host 127.0.0.1` 又反过来劫持
后续要连 127.0.0.1 的测试）；目录选择器对话框关闭；心跳继续指向必失败地址。

**可信的覆盖率**：`--experimental-test-coverage` 对本仓库不可用（缓存破坏导入让同一源文件被算成
N 份脚本，加测试反而掉百分比）。新增 `npm run test:coverage`（`scripts/coverage-union.mjs`，
`NODE_V8_COVERAGE` + `v8.takeCoverage()` 活过 `--test-force-exit`，按源文件取并集）：
**加权行覆盖 41.3% → 73.9%**，CI 加 `--gate 70` 硬门禁。评估与 recipe 见 `docs/testing.md`。

## 0.8.55 — 2026-10-29
### 「编辑一台已经连上的机器 → 点测试连接 → 缺少凭据」修好了

用户原话：「该填写都填了」「最恶心的是已经连接上的再次编辑点测试依然还是这个报错」「目前为止没有成功连接过第二台远程主机」。
复现出来是两个独立的缺陷撞在同一个报错上：

**① `/dsh-remote/test-connect` 只用请求体里的凭据，从不看这台机器已保存的凭据。**
设置表单**永远不会拿到密码**（宿主会把密文/明文一起剥掉），所以「编辑 → 测试」提交的是 `password: ''`；而真正的连接走的是
pool 的 `passwordResolver`（钥匙串/明文），于是**能连的机器在测试里报「没有凭据」**。现在探针是**表单覆盖已存记录**的合并
（`resolveProbeCredentials`）：表单留空的 password / privateKeyPath / passphrase 一律沿用已保存的值，`useAgent` /
`keyboardInteractive` / 跳板机密码也一并沿用（以前探针根本不传这些，agent 机器必然失败）。成功响应新增
`usedSavedCredential`，界面会注明「本次测试使用了已保存的密码」。

**② `passwordSet` 说的是「machines.json 里有明文密码」，钥匙串机器永远报 false。**
钥匙串后端按设计把 `password` 存成 `''`，于是「已存密码」被报成「没存密码」——机器列表不显示密码标签，密码框空着也没任何说明。
现在记录会写入 `secretStored`（由钥匙库写入结果决定），`sanitizeMachine` 据此给出**真实**的 `passwordSet` / `passphraseSet`。

**真机验证（用用户自己的 machines.json 副本，只跑 `true`）**：旧代码对 `106.52.92.20` 复现出与用户一模一样的报错；新代码同
一个请求 `ok:true, latencyMs 690, usedSavedCredential:true`。没有任何凭据的机器仍然报「缺少凭据」，但报错里带上了主机名和
「若你确信填过 = 保存时没落盘」的指引。

### 交互：密码框显示星号、保存后可以立刻测试

- **密码框不再是「空白 + 中性提示」**：已保存时占位符是 `••••••••（已保存，留空 = 不修改）`，下方一行绿字说明「留空保存 = 沿用，
  填新值 = 覆盖」；passphrase 与跳板机密码同理。密码框内容仍然**永不回填**（安全边界不变）。
- **保存后表单不再被清空**：`save()` 以前调 `clearForm()`，把 `host` 一起清掉，而「测试连接」按钮没有 host 就是禁用的 ——
  所以「点保存后不能点测试」不是错觉。现在保存后表单**留在该机器上**，只清空密文输入，测试按钮立刻可用；想重来点「取消编辑」。
- 机器没有密码/私钥/agent 时，**编辑表单里就标黄提醒**，不用等连接失败。
- 「测试连接」禁用时给出原因（`title`），不再是一个点了没反应的灰按钮。

### 顺带修掉的「编辑即删凭据」缺陷

设置页**从不回显** passphrase 和跳板机密码，但保存路由把空值当成「删除」：任何一次不重输的编辑都会**静默清掉**已保存的
passphrase / 跳板机密码，下一次连接就会莫名报「no passphrase given」。现在这两者都是**空值 = 沿用**；把「加密保存密码」取消勾选时
则会把钥匙串里的密码**真的搬回明文并删除钥匙串条目**（以前这个勾选框是空操作，勾了等于没勾）。

### 报错分类更可执行

- 勾了 agent 但宿主进程没有 `SSH_AUTH_SOCK`（Windows 默认没有 agent）现在单独报「SSH agent 不可用」，不再混进「你什么都没配」。
- `Connection lost before handshake` 这类「TCP 连上了但 SSH 没握上手」以前原样丢给用户（连主机名都没有），现在归类为网络问题并列出
  常见原因（端口没跑 sshd / 被安全组拒绝 / 算法不兼容）。
- 未归类的错误也会补上 `(host:port)`，多机场景下至少能看出是哪台机器挂了。

## 0.8.54 — 2026-10-28
### 远程操作现在受 sandbox 约束（能力对齐，安全修复）

以前本地会话有 `ctx.sandboxPolicy`（read-only / workspace-write / danger-full-access），而 `rw_*`
工具在远端执行**完全没有策略** —— 一个 read-only 会话照样能改任意可达机器上的任意文件。沙箱没有被
绕过，它对另一台机器根本没有发言权。

现在插件在**工具边界**套用同一套已解析的模式：`read-only` 拒绝远端写入/命令/端口转发（读与连接仍
可用）；`workspace-write` 把远端写入围在工作区根内、放行命令与转发；`danger-full-access` 全放行。
新增 `remoteSandbox` 配置（默认 `inherit`，`off` 可关）。

**为什么是工具层而非 `ctx.sandbox.confine()`**：后者把 argv 包起来在**本机** spawn，而我们的进程跑在
SSH 通道另一端；核心文档写明「远端执行**替换**周边 capability seam」。拒绝时抛**官方同形状**的
`FS_SANDBOX_DENIED`（带 `[sandbox: …]` 与升级提示），模型的升级路径不受影响。

**威胁模型如实说明**：这是**遏制，不是安全边界**（与官方 `dsh-fs-sandbox` 同口径）。路径按字典比较，
远端机上的符号链接与 TOCTOU 可绕过；bash 跑起来就是该用户自己的权限。它买到的是「受限会话不会
**误**改工作区外文件，read-only 会话不会偷偷跑命令」。硬边界请在远端一侧做。

> 实现中修了一个自己引入的真缺陷：`normalizeRemotePath` 会把相对路径补成绝对（`tmp/foo` → `/tmp/foo`），
> 于是「相对的 workspace 根」会被当成可信根。围栏判定改为**先要求绝对路径再归一化**。

### 密钥库失败不再静默降级为明文

以前系统密钥库写入失败（keychain 锁着 / 缺 secret-tool / Windows DPAPI 缺程序集）会**回退明文**写进
`machines.json` 并给警告 —— 你要的是加密，结果反而更不安全，而「密钥库正好坏了」恰恰是最不容易注意
到的时候。新增 `credentialFallback`（默认 `refuse`）：不保存该密码，机器照常保存但没有凭据，界面明确
报出失败原因；设 `plain` 恢复旧的明文回退。主动关掉加密（`backend: 'plain'`）不受影响。

### 主机分组标签

新增 `environment` / `location` / `description` / `tags` 四个**纯标签**字段（不改变任何连接行为），
`rw_machines` 支持按它们筛选（维度间 AND，标签间 OR）；筛不到时列出**当前存在的分组**。机器一多，
「选对机器」从记性变成筛选。

### 多跳跳板机链路

`proxy` 以前在建跳板连接时被强塞 `proxy: undefined`，链路最深一跳。现在支持 **`ProxyJump a,b,c`
语义**：跳板机自带 `proxy`，从最远一跳往里建。两个约束：**凭据不跨跳继承**（绝不把目标机私钥递给
中间机）；深度超 8 跳明确报错，把**配置成环**变成清晰错误而不是无限递归。顺带修了原先
`...this.config` 会把目标机密钥带进跳板机池的问题。

### 内嵌 PTY 交互终端

`rw_exec` 是「跑一条命令就关」，没有 PTY、stdin 回不去，`vim`/`top`/`sudo` 提示符/全屏 TUI 都用不了。
新增 `pool.shell()` 打开**持久 PTY 通道**（ssh2 `shell()` + 窗口尺寸协商），终端会话归宿主所有：
关浏览器不杀远端 shell（写了一半的 vim 能活过刷新），30 分钟空闲回收、进程内最多 8 个（免得打爆远端
`MaxSessions`）、插件卸载全部挂断。

传输刻意朴素：远端会话在**宿主**，浏览器**轮询**输出增量（输入单独请求、立即写入，打字不排队等轮询），
不依赖宿主是否暴露 WebSocket 升级路径。路由 `/dsh-remote/term/{open,input,output,resize,close,list}`，
每个先按**会话**解析绑定 —— A 机上开的终端，绑到 B 机的请求既看不到也驱动不了。

**真机验证（编译机 9.134.186.191，8/8）**：PTY 提示符出现、`export` 的状态跨命令保持（exec 做不到）、
`tty` 显示 `/dev/pts/2`、`stty size` 显示 `30 100`、resize 后显示 `40 120`、Ctrl-C 中断 `sleep 60`
且 shell 存活、会话未被误标关闭。

### 其它

- 新增 `lib/remote-sandbox.js`、`lib/terminal.js`、`lib/routes-term.js`。
- 新增测试 4 组共 38 条：`remote-sandbox`(11)、`credential-fallback`(7)、`machine-groups`(11)、
  `proxy-chain`(7)、`terminal`(13)。改写 2 条旧的「明文回退」断言（那正是本次有意改变的行为）。
- 全量 **778 tests / 774 pass**；4 条失败是 `route-errors`/`issue48` 里 ssh2 网络错误文案的
  **既有环境性失败**（干净 main 上同样 4 败）。

## 0.8.53 — 2026-10-27

## 0.8.53 — 2026-10-27
### 远程子目录的 AGENTS.md 会自动进上下文了（issue #71）

#68 修的是静态部分（工作区浅扫 + 镜像 + prompt 索引行），动态部分仍然断着。三个断点，任一都足以让
注入永不发生：核心的增量注入只认 `read`/`write`/`edit` 三个工具名（`rw_read_file` 不在名单）、只认
`file_path` 参数（`rw_read_file` 用的是 `path`）、且作用域扩展用的是**本地**路径（远程绝对路径
`/root/proj/x.md` 映射不到镜像 cwd）。核心那侧要动 `ctx.fs` 的进程级单例，短期没解法——所以插件
自己做完，**不改核心一行**。

**实现**（新增 `lib/instructions-dynamic.js`）：在 `tools/result` 里接 `rw_read_file` /
`rw_write_file` / `rw_edit` / `rw_list_dir` 的成功调用，取「被访问目录 → 工作区根」的**整条目录链**
（与本地会话一致：读 `a/b/c.ts` 同时收 `a/AGENTS.md` 与 `a/b/AGENTS.md`，不是只取最近一层），逐层
`stat` 后把当前内容合成**一条** user message 注入 inbox 的 `next-step`。

**边界（都按 issue 的验收标准钉了测试）**：

- cwd 自己那层不重扫（核心 baseline 已覆盖）——读工作区根下的文件**不触发任何额外扫描**；
- per-session 按**内容摘要**去重，同内容只注入一次；重复读同目录不再重复注入；
- 远端改了内容，下次触碰即重新注入（镜像副本同步刷新）；
- 注入过的文件在远端被删除，发一条「已移除」提示（否则模型会一直按旧规矩办事）；删除判定**按本轮
  覆盖的目录链**限定，别的子树的记录不会被误删也不会被误报；
- 单次注入 16 KB 预算，超出截断并注明；超大指令文件只报「过大」不给正文；
- 触碰节流 30 秒；机器离线时整条链路静默降级，**既不挂工具调用也不挂 prompt 组装**。

**为什么不和核心打架**：注入消息用插件自己的 `source.kind`（`dsh-remote-instructions`），而核心的
reconcile 只认领 `agent-instructions` —— 两条注入路径互相看不见对方的消息。

### rw_exec 对齐内置 shell：单次超时 / 真取消 / 转后台（issue #70）

底层 `pool.exec` 本来就支持 `opts.timeoutMs` 与 `opts.signal`，缺的一直是接线：

1. **`timeoutMs` 参数**（clamp 到 `[1000, 600000]`，缺省仍用 `commandTimeoutMs`）。超时文案打印
   **实际生效**的值——旧代码固定打印配置值，一旦有单次覆盖就会印错。
2. **`exec.signal` 透传**给 `pool.exec`（`rw_search` 早就有，`rw_exec` 漏了）。此前点「停止」不会中止，
   远端命令继续跑、界面干等满 20 秒；现在真的 SIGTERM 远端进程并立即返回。
3. **`run_in_background: true`** 立即返回 job id（`job_output` 读、`job_kill` 停），以及
   **超时转后台**而不是直接杀（`promoteOnTimeout`，默认开）——长跑构建不再只有「等满被杀」和
   「调大全局超时干等」两种结局。后台任务接核心 `jobs` 服务（`kind: 'rw-exec'`），远端输出经新增的
   `onData` 流式钩子实时进 job ring；`job_kill` 走**同一条 AbortSignal**，所以杀的是远端进程，不是
   只是放弃等待。

`jobs` 是可选服务：没有它的组合（最小嵌入、测试替身）自动退化为只有前台执行，即 0.8.52 的行为，
**不会因此加载失败**。

### 其它

- `lib/pool.js` 新增 `onData` 流式输出钩子（后台任务的输出必须实时入环，而不是只留返回值）。
- 新增 `test/issue70-exec-timeout.test.js`（11 条）+ `test/issue71-dynamic-instructions.test.js`
  （17 条）。
- 全量 **727 tests / 723 pass**；4 条失败是 `route-errors` / `issue48` 里 ssh2 网络错误文案相关的
  **既有环境性失败**（在干净的 main 上同样 4 败，与本次改动无关）。

## 0.8.52 — 2026-10-27
### 一次 SFTP 超时不再拖死整台机器（issue #65）

**问题**：只要有一次 SFTP 操作撞满 `commandTimeoutMs`（默认 20s），这台机器之后
**所有** SFTP 操作就永久失败——每次再等满 20s，跨 session 传染（池是进程级单例），
只有断连/重启能恢复；而同一时刻 `rw_exec` 完全正常。根因是超时只 `reject`、不做任何
清理：通道不置 dead、不关闭、不通知池，后续请求继续排在卡死的通道后面逐个等超时。

**修复**（`lib/sftp-surface.js` + `lib/pool.js` + `lib/openssh.js`）：

- 超时回调里 `markDead()`——同一 surface 的后续请求**立即**失败（"sftp channel
  closed"），不再各付一次 20s；迟到回调不得二次 settle 已拒绝的 promise；
- 新增 `onTimeout` 钩子交给后端：native 后端 `sftp.end()` 关掉卡死子通道并记一次
  strike，**连续两次**超时 `invalidate()` 整条连接重新握手（成功 open 会清零计数，
  两次相隔数小时的偶发抖动不会误拆健康连接）；openssh 后端 `kill` 掉卡死的 sftp
  子进程并丢弃缓存会话，下次调用重建；
- EOF/close 事件仍走 issue #44 的 fail-fast 路径，不算 timeout、不记 strike。

**`rw_edit` 改原子写**（同 issue 的附加伤害）：原来是 readFile→stat→writeFile 直写
目标文件，超时中断会把文件**截成 0 字节**（真实损失过两个远端文件）。现在先写同目录
临时文件、再 `renameOverwrite` 覆盖——新增了真正的覆盖语义：服务端宣告
`posix-rename@openssh.com` 时走扩展单次原子替换，否则走 move-aside 回退（先把原文件
挪开、新文件落位、失败回滚）；rename 换入的是新 inode，写完会按原 mode 补一次
`setstat`（可执行位/0600 不丢），临时文件残留尽力清理。

### 工作区机器换 IP/用户名不用重建（issue #67）

保存机器时改了 host/user/port，或在 `rw_connect` 里 `machineId` 与新地址**同传**，会把
该机器名下**全部工作区镜像原地重绑**到新地址：镜像的 `.dsh-remote-meta.json` 是唯一
绑定来源（session 路由、连接池键、侧栏徽标都读它），改写 meta 即完成重指——本地内容
保留、无需重新同步，旧地址的连接池立即作废。别名机器按记录的 alias 匹配，重绑只在
别名真实解析成功时才刷新解析出的地址字段。镜像目录名不改（活 session 的 cwd 在其中，
改名会把它们悬成 "session is LOCAL"），目录名只是显示标签。设置页保存后会提示重绑了
几个镜像。

### 远程图片预览内联渲染（issue #66）

侧栏远程文件树点开 png/jpg/jpeg/gif/webp/svg/bmp 不再只显示「二进制文件请下载」：
`previewRemoteFile` 对图片扩展名跳过 256KB 文本截断上限、按 2MB 硬顶读全量，前端以
`<img src="data:…">` 内联渲染（`<img>` 对 SVG 也是安全宿主——不会执行文件内脚本）。
超过 2MB 的图片退回下载提示（半截图只会渲染成坏图，不如诚实给下载）。编辑按钮对图片
禁用。其余二进制类型行为不变。

### .md 文件链接交还内置 Markdown 渲染（issue #64）

issue #55 的地址接管（`dsh-resource://file/**`）把 .md 也拽进了远程编辑器——只能看
源码，丢掉了内置 Markdown 渲染，是纯损失。现在 `canOpen` 对 `.md`/`.markdown`（大小写
不限）**拒绝接管**，这些地址落回内置文档预览（读本地镜像副本；要最新内容先 `rw_sync`，
这条边界本就在 issue #55 的说明里）。其余文本扩展名行为不变。

### 远程会话能「看见」工作区的 AGENTS.md 了（issue #68）

核心的指令加载链路只认本地文件系统：远程会话的 cwd 是本地镜像（`rw_sync` 之前是空），
远端仓库的 AGENTS.md 永远进不了模型上下文——丢的不是文件访问（`rw_read_file` 本来
能读），是「模型不知道该读」。按 issue 给的两条廉价路径修：

- **索引行进 prompt**：对绑定的远程工作区做**浅扫**（根 + 向下 ≤2 层，只匹配
  `AGENTS.md`/`CLAUDE.md`，跳过 node_modules/.git/隐藏目录/符号链接，目录与文件数有
  硬顶），把命中的路径+标题层级渲染进 dsh-remote 的 system prompt 段，提示模型编辑
  前用 `rw_read_file` 读它。这是**索引**而非全文注入，不开第二条与核心 baseline 并行
  的注入管线（issue 明确不要的那个做法）；
- **同步进镜像**：命中的文件按三向安全规则写进本地镜像对应相对路径（写后对
  `.dsh-remote-sync-state.json` 记账，本地改过的绝不覆盖），于是根级 AGENTS.md 恰好落在
  核心加载器会看的位置——与本地会话同一条注入链路，插件不另起逻辑。

扫描时机：`rw_pick_workspace` 成功后**立即**扫（保证首次 pre-step 前镜像就位）；
prompt 组装时惰性补扫（fire-and-forget，失败负缓存 60s——机器离线不会把每次组装
变成连接尝试）；`rw_sync` 完成后刷新。新增 `lib/instructions.js` +
`test/issue68-remote-instructions.test.js` 10 条。

### 其它

- 新增 `DSH_REMOTE_SSH_CONFIG` 环境变量可替换 `~/.ssh/config` 路径（测试与隔离部署用）。
- 全量 **703/703** 通过。

## 0.8.51 — 2026-10-22
### 本地 session 的 rw_* 工具可见性分层（issue #63）

**问题**：纯本地 session（cwd 不在任何远程镜像里）每次请求都带上全部 22 个
`rw_*` 工具的 schema（约 4k tokens），但其中 16 个操作类工具在本地 session
必然被 `bindingFor()` 拒绝（"this session is LOCAL"）——占着 schema 预算，
却不可能成功执行。

**默认行为（`localTools: 'bootstrap'`）**：本地 session 只暴露配置闭环
`rw_machines` / `rw_connect` / `rw_pick_workspace`，其余 19 个被隐藏。远程
session（cwd 落在镜像里）不受影响，始终全量。判定复用 prompt 注入同一条
`resolveMirrorForLocal(cwd)` 链路（机器被删掉的镜像按本地处理，与
`bindingFor` 一致）；无 agent/cwd 的 assembly 原样放行。

**实现**：注册 `system-prompt/assemble` waterfall 监听器，在每次请求的
最终工具列表（带着 `context.agent`）上按 session cwd 过滤——工具仍在
`apply()` 全局注册（注册时没有 session 可言），可见性按请求裁。无事件
能力的最小宿主/测试替身自动退化为旧的全量行为。

**新配置 `localTools`**：`bootstrap`（默认）/ `none`（本地 session 完全
不暴露 `rw_*`，远程配置只能走设置页）/ `all`（旧行为，22 个全暴露）。
非法值按 `bootstrap` 处理。

**文案修正**：`rw_pick_workspace` 在本地 session 的收尾提示从「Run
rw_sync…」（该指令在本地 session 必然失败）改为「本 session 是本地会话，
请用上面的 mirror 路径新开会话再执行 rw_sync」；镜像内 session 保持原文案。

**勘误**：`PUBLISH.md` 的 rw_* 工具计数 21 → 22。

## 0.8.50 — 2026-10-22
### ~/.ssh/config 成为连接四字段的唯一来源（issue #50）

**读方向（文件优先）**：任何 Host 块**点名**的主机——含字面 IP——连接都按
`~/.ssh/config` 实时解析（HostName/User/Port/IdentityFile/ProxyJump），机器记录里的
副本只兜底填空。裸 `Host *` 是通用默认、**不算点名**（否则一条通配会劫持全部机器）；
组模式（`*.corp`、`web-?`）与真实 ssh 一样算点名。之前只有别名机器（issue #38）走这条路，
这正是 issue 讨论里「还没做完的那半」。openssh 后端对这类机器同样**原样递交字面主机名**，
不预解析——否则 ssh 匹配不上 `Host 别名` 块，GSSAPI/ProxyCommand 会静默丢失（issue #51 的教训）。

**写方向（受管块）**：保存字面机器时把 主机/用户/端口/私钥 upsert 进 `~/.ssh/config`
的 **`# dsh-remote: managed` 标记块**——只写非默认字段（HostName≠别名才写、Port≠22 才写），
只重写这四个自有行，块内你加的其它行（如 `ForwardAgent yes`）原样保留；**你手写的同名
Host 块绝不覆盖**，作为冲突在保存响应里报告。改名机器会退役旧受管块（那是插件自己的编辑
产物）；删除机器**不动**配置——Host 块是你的 ssh 访问权，不是插件状态。写入按 OpenSSH
习惯设权限（POSIX：目录 0700、文件 0600）。

**行为变更（有意）**：`rw_connect` 传字面主机名且该名字被 Host 块点名时，现在解析该块
（旧测试钉的「字面绝不解析」契约被 issue #50 取代——真实 `ssh build` 本来就会解析
`Host build`）。机器状态（recentWorkspaces/lastConnectedAt/latencyMs）仍在注册表，
与连接配置分离。

设置页：被文件驱动的机器行同样显示 `ssh_config` 徽标与解析结果；表单在非别名模式下提示
「保存会写入受管块」。新增 `test/issue50-sshconfig-single-source.test.js` 16 条 +
改写 1 条旧契约测试。全量 **661/661** 通过，`check.mjs` 干净。

## 0.8.49 — 2026-10-21
### 开始页卡片单一归属（#61）+ 远程 ssh 进宿主终端菜单（#62）

**#61 fix(sidebar)**：开始页「远程文件」卡片是原生 tab 类型的 `guide` 条目，dsh-remote 与
better-sidebar 各发一条且宿主聚合不去重——better-sidebar 的开关只撤自己那条，卡片永远不消失。
现在卡片唯一归属：better-sidebar 在场时归它（开关真正生效），缺席时归本插件；两种激活顺序、
移除后归还都有测试钉住。同时移除无效的 `remote:file` 描述符（hidden 开关唯一效果是"文件开不了"），
树改为经 `sidebarRight.openResource` 按地址打开文件，与原生 explorer 同一条路。

**#62 feat(terminal)**：侧边栏新建终端的 shell 列表多出 **remote ssh**——往宿主自己的
shell 候选里贡献一项，pty/resize/回滚/括号粘贴全留在宿主。launcher 是薄转发器
（`~/.dsh/remote-terminal`），child 从终端所在目录向上找 `.dsh-remote-meta.json` 解析目标，
**alias 优先**匹配 `machines.json`（改 `~/.ssh/config` 依然有效）；Windows 提交裸名 + PATH
追加（引用计数）保持菜单标签干净；Windows 远端只发 `ssh -tt` 不猜 POSIX 命令。
合并前修复了 7 条 Linux CI 失败（测试把 win32 路径拼写喂给运行时 path 模块的平台耦合）。

## 0.8.48 — 2026-10-20
### 工作区可以是文件系统根目录（issue #60）

**守卫的错位**：`rw_pick_workspace`、`POST /dsh-remote/workspace`、`POST /dsh-remote/mirror`
三处的 `if (!p || p === '/')` 表面上拦空输入，实际上拦的是**根目录** ——
`normalizeRemotePath('')` 本来就返回 `'/'`，`!p` 永远不会真。而 `/` 恰恰就是"绝对目录"，
报错文案自相矛盾。现在只拒**空白的原始输入**（原始字符串 trim 后为空），
`/`、`D:\` 等根路径一律交给真实的 `isRemoteDir()` 探测回答（不存在的路径照旧被拒）。

**配套保护（ROOT_IGNORE）**：放开根目录的唯一真实风险是镜像/搜索撞进合成文件系统 ——
`/proc`、`/sys` 每次 readdir 都长出新 pid、`/proc/kcore` 号称 128TB，`/dev` 有永不结束的
字符设备，`/var/lib/docker` 动辄几十 GB。新增 `ROOT_IGNORE`（`/proc/ /sys/ /dev/ /run/ /boot/
/var/lib/docker/`，全部根锚定 + 仅目录），**仅当工作区就是根时**才合并进忽略表：
`/` 会跳过 `/proc`，而 `/home/u/proc` 是普通内容照常镜像；非根工作区行为与之前逐字节一致。

**顺手修了一条沉睡的语义缺口**：`rw_search` 的忽略匹配一直只传** basename**，
根锚定规则（包括默认搜索忽略集里的 `Library/Caches/`）在搜索里从未生效。
现在搜索和同步一样传**相对搜索根的路径**，ROOT_IGNORE 与锚定规则在搜索里同样活着。

新增 `test/root-workspace.test.js` 8 条：三处守卫（根过守卫、空仍被拒、失败落在探测阶段）、
`isFilesystemRoot`、`ROOT_IGNORE` 只对根生效、锚定规则只作用顶层、从 `/` 同步跳过合成树
但保留真实内容、非根工作区照常镜像自己的 `proc/`、从 `/` 搜索不下钻合成树。
全量 **590/590** 通过，`check.mjs` 干净。

## 0.8.47 — 2026-10-20
### 三个真机验证的修复：中文目录选择（issue #58）、符号链接跳转（issue #59）、pnpm 11 装不上插件（issue #57）

**issue #58 — 系统文件夹选择器打不开中文目录（Windows）**：插件兜底弹的
PowerShell `FolderBrowserDialog` 把选中的路径按**控制台 OEM 代码页**（中文系统是 GBK）写到
stdout，而 Node 按 UTF-8 解码 —— 中文目录名变成乱码，随后打开工作区报「不是目录」。
现在脚本输出 `base64(UTF-8)` 编码的路径（任何代码页下都是纯 ASCII），宿主侧解码，
中文/emoji/空格目录名都原样回来。直接输入路径、macOS/Linux 选择器本来就没这个问题。
抽出 `decodePickStdout` / `win32FolderPickScript` 两个纯函数并钉了 5 条单测
（与 issue #30 的 DPAPI 脚本同一套「只在 Windows 桌面可观察」的测试模式）。

**issue #59 — 远程目录选择器双击符号链接不跳转**：`listDirStructured()` 解析符号链接指向时
用的是 `lstat` —— 它描述的是**链接本身**，所以指向目录的符号链接永远被标成 `'file'`，
选择器自然不进去。改成 `stat`（跟随链接）：指向目录的链接现在标 `'dir'` 可直接进入，
并带 `link: true` 标记；悬空链接按注释承诺的那样降级为 `'file'`（旧代码注释说降级、
实际留下了 `'symlink'`，顺手对齐）。3 条单测。

**issue #57 — Plugin Hub 安装后重启报错 / 装不上**：真实桌面端（0.2.1-rc.2, win32）复现出两条独立因果：

1. **安装失败**：桌面端内置 pnpm 11 默认拦截依赖的构建脚本并以
   `ERR_PNPM_IGNORED_BUILDS` 退出（exit 1），`ssh2`/`cpu-features` 都在被拦名单里 ——
   `pnpm add dsh-remote` 在桌面 profile 直接失败。而 ssh2 的 install 脚本只编**可选**原生
   crypto 绑定，纯 JS 路径完全可用（实测 `--ignore-scripts` 下 import 正常）。
   **修法**：把 ssh2 及其硬依赖闭包（`asn1`/`bcrypt-pbkdf`/`tweetnacl`）打进发布包
   （`bundleDependencies`）—— bundled 依赖不跑 install 脚本，`pnpm add dsh-remote`
   在 pnpm 11 下干净退出 0。已在真实桌面 profile 验证：装包 → 启动 → 插件激活 → 重启，全绿。
2. **「host exited with 1」的日志里没有真错误**：桌面 shell 起 host 的方式触发了
   DEP0190 警告，真正的 fatal 经 IPC 上报时与 stderr 竞争，崩溃报告只抓到 stderr 尾巴
   （那条警告）—— DEP0190 是烟幕弹。评论里 10-03 的日志才是真相：那是**已下架的旧包
   `dsh-remote-ssh`**（2026-09-16 unpublish）会用同名条目**顶替核心服务**（shell/fs/subprocess），
   它 import 失败会把 required 核心条目拖死 → 整个 host 退出 1。**当前的 `dsh-remote` 不顶替任何
   核心服务**（只插入一个 `dsh-remote` 条目），实测在 0.2.1-rc.2 桌面端安装+重启无此问题；
   遇到过旧包的用户卸载 `dsh-remote-ssh` 即可。

另外修了一条**仓库自伤**的测试缺陷：`test/i18n.test.js` 的字典标记是 LF 字面量，
Windows 克隆（`core.autocrlf=true` → CRLF）下永远找不到、整条测试永远红 —— 读入后先归一化换行。

全量 **582/582** 通过（新增 11 条），`check.mjs` 干净；#58 的 PowerShell→Node 中文回路、
#57 的桌面端安装→激活→重启都在真机上端到端跑通。

> 发布注意：本版本起发布包含 bundled 依赖（`node_modules/ssh2` 等随 tarball 分发）。
> 发布前请 `npm install --ignore-scripts` 保证本地 node_modules 不带本机编出的原生产物
> （详见 PUBLISH.md）。

## 0.8.46 — 2026-10-16
### 修掉 0.8.45 里远程文件链接的路径分隔符缺陷（issue #55 的真机验证发现）

**这条是真机验证找出来的，单测没覆盖到。** 我在隔离实例（独立 `DSH_HOME` + 独立端口 50601）
上拿**真实的镜像记录**跑 #55 的解析链路，发现：

```
remoteRoot = '/home/jimmycppliu/QQMail'          ← Linux 主机
地址       = dsh-resource://file/session/m1/<本地镜像目录>/x.c
旧结果     = '/home/jimmycppliu/QQMail\x.c'      ← 打不开的混合分隔符
```

**根因**：分隔符是从**被解析的地址**里推出来的，而「**Windows 客户端连 Linux 主机**」正是这个插件的
**常规场景** ⇒ 于是 POSIX 的根被用 `\` 拼上了。分隔符属于**远端**，与本机路径风格无关；
现在只看 `mirror.remotePath` 决定，本机侧只用于剥掉镜像前缀，且**比较时忽略分隔符**
（本机侧像 Windows 路径时再折叠大小写，因为 Windows 路径大小写不敏感，而 `@` 补全可能插入任意一种写法）。

顺带两处"宁可拒绝也不猜"的修正，都在同一个函数里：

- **盘符路径在 POSIX 远端上直接判无法解析**：`D:/elsewhere/x.c` 是**本机**路径（落在镜像之外），
  Linux 远端无法命名它。旧逻辑会拼成 `/home/u/app/D:/elsewhere/x.c`，读的时候报一个看不懂的
  "找不到文件"；现在返回 null，由 UI 明确说明"这个链接无法对应到远端路径"。
- **远端根本身是 POSIX 绝对路径时**，即使地址里带反斜杠也用 `/` 拼接，所以 Windows 侧写出来的链接照样能开。

**验证到端到端**：解析出的路径 `/home/jimmycppliu/QQMail/jimmy_shanghai_ip.txt`
在真机上经 SFTP 读回了**真实文件内容**（`ok: true`）—— 这才是 issue #55「链接能打开」的本体，
而不只是"字符串看着对"。

新增 3 条单测（Windows 客户端连 POSIX 主机 / 两种分隔符与小写形态的前缀剥离 / 盘符路径拒绝），
全量 **574/574** 通过，`check.mjs` 干净。

> 为什么发 0.8.46 而不是改 0.8.45：0.8.45 已经发布，同一个版本号下悄悄换内容会让
> 已经装过的用户与 npm 上的包不一致。修一个**真实可用性缺陷**值得一个新版本号。

## 0.8.45 — 2026-10-16
### 连接池失效不再把整个 host 进程带走（issue #54）+ 远程会话的文件链接能打开了（issue #55）+ 文档回答「容器当工作空间」（issue #56）

**1）致命崩溃：SSH 连接池失效后，隧道上的任意请求都会杀掉 host 进程（issue #54）**

现象是**整个 DSH host 进程退出**（不是"隧道断开"）：当前会话全丢、浏览器里所有页面失联，
而且远端的 `dsh web` 变成没人回收的孤儿进程，反复崩溃会不断累积。稳定复现：

```
dsh: fatal uncaught exception: Error: Not connected
    at Client.forwardOut (.../ssh2/lib/client.js:1400:13)
    at WebAttach._pipe (.../dsh-remote/lib/web-attach.js:404)
    at Server.<anonymous> (.../dsh-remote/lib/web-attach.js:376)
    at TCP.onconnection (node:net:2310:8)
```

两个缺陷叠加，**缺一不可**：

- **`forwardOut` 是同步抛出的，而调用处只处理了回调错误。** ssh2 在连接已死时
  `throw new Error('Not connected')`（`if (!this._sock || !isWritable(this._sock))`），
  **回调根本不会被调用**，所以 `if (err) { socket.destroy(); return }` 这条兜底对这条路径完全无效。
  异常从 `net.Server` 的 connection 回调一路冒到进程顶层。修法：把 `forwardOut` 包进
  `try/catch`，接住后只把隧道标成不可用（`lastError`）并销毁 socket —— 崩在"隧道不可用"上是把
  一个可降级的 UI 状态当成了"进程该退出"。`lib/openssh.js`（issue #51 的系统 OpenSSH 后端）
  在连接已关闭时 `spawnSsh()` 也是同步抛出，属同类风险，同一层兜住。

- **`WebAttach` 借用了池的连接，却从未订阅它的生命周期。** 池失效时只清**自己**的引用
  （`pool.js` 的 `close` 处理器与 `invalidate()`），`WebAttach.client` **永远是那个死句柄**，
  于是下一次请求必然走到上面那条同步抛出的路径。仓库里 `ForwardManager` 早就做对了
  （`forwards.js` 注册 `client.on('close', …)`），所以这是遗漏而非设计。
  修法：`_attach()` 登记 `close` 监听（幂等、换客户端时先摘旧监听，`close()` 里摘干净），
  并按 `ForwardManager` 的范式接上池的 `onReady` / `onCloseHook`。

**1b）同一缺陷还有两个调用点，一并修掉（`grep -n forwardOut lib/*.js`）**

同步抛出是 **ssh2 这个库**的性质，不是 `WebAttach` 的性质 —— 三个调用点里另外两个同样可达：

- **`forwards.js` 的本地端口转发**（`_startLocal`）：它的 `net.Server` connection 回调就是
  issue #54 那条致命栈本身。`attach()` 确实登记了 `close → stopAll()`，但那只能救"close 事件
  先于请求到达"的时序；先来一个请求照样崩。现已走统一的 `forwardOutChannel()`。
- **`pool.js` 的 ProxyJump 通道**（`pclient.forwardOut`）：它在 `new Promise` executor 里裸调。
  executor 里的 `throw` **不会 reject 这个 promise**，而是变成 unhandled rejection ——
  同样致命，而且更难归因（连接会永远 pending）。跳板机连接已死时就是这个场景。

为此把「调一次 forwardOut 并拿到 channel」抽成导出的 `forwardOutChannel(client, spec)`，
三个调用点共用一份带 `try/catch` 的实现（回调错误与同步抛出都变成普通的 reject）。

**2）顺带把"崩溃"升级成"自愈"：隧道跟着连接池走**

池是唯一既**发现**连接已死、又**拿到**新连接的地方，它正好暴露两个钩子：
`onCloseHook`（在 `close()` / `invalidate()` 里触发 —— 后者就是"channel open 失败，
连接在服务端已死"的自愈路径，也是本次最可能的触发点）与 `onReady`（每次连上后触发）。
这两个槽位是**单槽属性**、插件已经用它们挂 `ForwardManager`，所以本会话是**串接**
（转发给原钩子）而不是覆盖，`_detachPool()` 只在自己装的那个包装还在槽位里时才还原 ——
别的拥有者接管了槽位就绝不抢回来。

重连后远端端口可能已经变了（`--port 0` 是远端挑的，连接断开时进程可能一起死了），
所以 `onReady` 会重新解析 (token, port)：先读本会话的远端日志，再用
`/proc/<pid>/fd` 的 socket inode 去 `/proc/net/tcp{,6}` 里查该进程**实际 LISTEN** 的端口 ——
日志里会有**两条**启动行（死掉的 + 重启的），位置判断不了哪条是活的，实证才能。
进程真死了就重启它（**只重启本会话自己启动的进程**：挂到别人已在跑的实例上时一律不动）。

**3）体检补上 node 最低版本（issue #54 附带问题）**

"远端 dsh 体检"以前只问 node **在不在**、不校验版本，于是在 node 18 的机器上判定
`can auto-install: yes`。安装会成功（npm 只给 EBADENGINE 警告、**不拦截**，535 个包照装），
崩在启动时：

```
SyntaxError: The requested module 'node:util' does not provide an export named 'parseEnv'
```

而这条错误读起来完全不像"node 版本太低"。现在按 **Node ≥ 20.12** 判定 blocker
（`parseEnv` 从 20.12.0 引入，21.7.0 也有），并给出去向：升级 node，
把 `webAttachCommand` 指向新 node 的绝对路径。版本读不到时**不报** ——
凭缺失的证据拒绝安装，会弄坏今天本来能用的机器。

**4）`webAttachCommand` 终于有输入框了（同一 issue 的文档缺口）**

README 一直写着"远端 `dsh` 不在 SSH 登录 PATH 时用 `webAttachCommand` 指向绝对路径"，
但设置页里**没有**这个字段（`grep webAttachCommand lib/client.js` → 0 处），
只能靠"部署并验证"成功时自动写入，或手改 `machines.json` —— README 也没说改哪个文件。
现在它是机器的普通字段：设置页「高级」→「远端 dsh 命令」（机器级优先于全局），
`rw_connect` 也能传。

验证：新增 **29 个单测**（`test/issue54-stale-client.test.js` 22 个 +
`test/issue54-webattach-command.test.js` 6 个 + web-deploy 的 node 版本判定），
全量 **548/548** 通过；`node check.mjs` 闸门通过。
崩溃修复的断言方式是"进程活着"本身：用会同步抛出的 client 驱动
`net.Server` 的 connection 回调，`assert.doesNotThrow` 就是原始失效模式的对照。

### 文档：远程主机上的 docker 容器怎么当工作空间（issue #56）

需求是「把远程主机上的 docker 容器当工作空间」。**核对后不需要改任何代码** ——
插件对容器零感知（全仓 `docker`/`container`/`podman`/`kubectl`/`nsenter` 扫描只命中
`lib/ignore.js` 的一条 `~/.docker` 搜索忽略与几处截图版式字段），但两条**既有**配置已经完整覆盖：

- **容器映射了 sshd 端口**（`docker run -p 127.0.0.1:2222:22`）⇒ 纯「跳板机」配置。
  关键在 `proxy` 的语义就是「**在跳板机上**连 `<host>:<port>`」
  （`lib/pool.js` 的 `pclient.forwardOut(...this.config.host, this.config.port...)`），
  拿到的通道被当作主连接自己的 transport（`opts.sock`）⇒ SFTP 走**容器自己的 sshd**，
  `rw_list_dir`/`rw_read_file`/`rw_write_file`/`rw_sync` 读写的都是容器内文件。
- **容器没有暴露端口** ⇒ 纯 `~/.ssh/config`：`ProxyCommand ssh <主机> docker exec -i <容器> sh -c 'exec socat - TCP:127.0.0.1:22'`
  + `backend: openssh`。`openssh` 后端把别名原样交给 `ssh` 且**刻意不生成自己的 `ProxyCommand`**
  （`lib/openssh.js`，就是为了让 `~/.ssh/config` 说了算），而 `ssh -s <目标> sftp` 与
  `ssh -- <目标> <命令>` 走同一条流 ⇒ 命令与文件操作**都**进容器。

**为什么没有走「给 exec 套一层 `docker exec`」这条捷径**：那会造成**脑裂** ——
SFTP 是 ssh2 的子系统通道（native）/ `ssh -s sftp`（openssh），
远端的 `sftp-server` 由 sshd 在**宿主命名空间**里拉起，**没有任何 shell 包装能改变这一点**，
于是 17+ 处文件操作（`rw_sync`/`rw_push`/侧栏读文件/`@` 补全/自动推回）会继续读写宿主。
真要实现必须换掉唯一的那道缝 `buildSftpSurface`，那就不是"小改"了。

把「Windows 自带 OpenSSH 不展开 `ProxyCommand`」的实测结论写进了 README
（POSIX OpenSSH 会交给 shell，Windows 9.5 当字面 argv），并标注 `docker exec -i` 的二进制保真度
**未验证**（本机没有 docker）—— 不能用没验证过的结论冒充结论。

### 远程会话里的文件链接现在能打开了（issue #55）

**1）根因：链接交给了读「本机」文件的预览器**

DSH 把消息里的 `[x](src/main.c)`、`@src/main.c` 都渲染成按钮，点下去由 chat 转成
`dsh-resource://file/session/<会话>/<路径>`，再交给侧栏的地址路由。唯一认领这个地址的是**内置文本预览**，
它按**会话自己的 cwd** 去读**本机的 `ctx.fs`**；而远程会话的 cwd 正是本插件建的**本地镜像目录**
（`rw_sync` 之前是空的）⇒ 打开必然失败。

**2）修法：认领同一个地址，但用 SFTP 打开**

不能改成"教内置预览走 SSH"：`ctx.resources` **每个协议只允许一个提供者**，而 `file` 已被占用；
也不能改核心包。可用的缝是**再注册一个 tab 类型**去认领**同一个地址** ——
按契约 `extension` 频段**优先级高于**产品自带的 `fallback`，所以不声明 `priority` 即可压过内置预览。
正文复用侧栏「远程文件」同一个编辑器（`RemoteFileTab`），只是把路径先解析成**远端绝对路径**。

**3）安全边界才是重点：`canOpen` 必须保守**

这是本次唯一有破坏性的风险面 —— 一个 `extension` 类型对**所有**会话生效，
**只要它错认了本地会话的链接，全产品的本地文件链接就会被打到 SFTP 上去**。
所以 `canOpen` 只在**两条同时成立**时返回 true：该会话的 cwd **确实落在某个镜像目录里**
（复用已有 `mirrorForCwd`，它按分隔符判定，`/a/mirror` 不会被 `/a/mirror-2` 误命中），
**且**镜像表已加载。空表证明不了任何事，于是**冷启动一律不接管**，退回内置预览（行为与改动前完全一致）；
未知的会话 id 也一律拒绝（否则一个伪造链接就能借某个镜像去读任意远端路径）。
映射不出来时给明确提示，而不是渲染一个空编辑器。

**4）第二个诉求（「终端也应该是远程的」）：如实回答，没有硬凑**

DSH 的侧栏终端是**核心功能**：PTY 来自**全局唯一**的 `subprocess` 服务，
cwd 取会话自己的工作区目录（远程会话就是本地镜像）。插件既不能替换那个服务、也不能把核心终端重定向到 SSH，
所以**没有**去注册一个假的 `kind:'terminal'`（有一条单测把这个"不要做"钉住）。
等效方案写进了 README：用「远程 DSH 界面」（issue #46）打开**远端机器自己**的 DSH，
那个界面里的终端真的跑在远端；只跑单条命令则用 `rw_exec`（要交互式加 `pty: true`）。

验证：新增 **16 个单测**（`test/issue55-remote-file-links.test.js`），其中 **5 条是负向对照**
（非 session 地址 / 本地会话 / 冷启动 / 未知会话 / 无法映射），并测了正文真正产出的**远端绝对路径**
（相对链接接到远端根、镜像前缀被剥掉而不是重复拼接、已是绝对路径的原样保留、Windows 形态的盘符路径）。
全量 **567/567** 通过。

## 0.8.44 — 2026-10-14
### 支持只允许 GSSAPI/Kerberos 的机器（issue #51）+ 修好目录选择器被弹出（issue #52）

**1）新增「系统 OpenSSH」后端：企业 Kerberos 机器现在能连了（issue #51）**

有些企业的机器既不开密码也不开公钥认证，只认 `gssapi-with-mic` —— 你在终端里 `kinit` 之后
`ssh <别名>` 一切正常，但插件连不上：内置的 ssh2 **不知道该怎样出示本地 Kerberos 票据**。

新增的 `openssh` 后端把传输交给**本机的 `ssh` 命令**，于是「ssh 能做的事，它都能做」：

- 认证完全交给 ssh：GSSAPI/Kerberos（`kinit` 后免密）、`~/.ssh/config`、agent、硬件/PKCS11 密钥；
- `ProxyCommand`、`Match` 块、`ControlPath`、`IdentityFile` 等等**全部照 `~/.ssh/config` 生效**；
- 主机名**原样**交给 ssh（不会先解析成 IP）—— 这点很关键：ssh 是按「你给它的名字」去匹配 `Host` 块的，
  若传解析后的 HostName，`Host <别名>` 里的 GSSAPI 设置就**不会命中**，等于白配。因此「别名模式 + openssh 后端」
  就是 issue #50 想要的「配置唯一来源」；
- 主机密钥由 ssh 用**你自己的** `known_hosts` 校验（`hostKeyMode` 映射成 `StrictHostKeyChecking`）。

实现上没有重写文件传输：`ssh -s <目标> sftp` 在 stdio 上就是一条**标准 SFTP v3 字节流**，
于是直接把我们本来就在用的 ssh2 SFTP 协议引擎接在这条流上（`lib/openssh.js` 里一个几十行的 `_protocol` 适配），
所以读写语义、大包优化与 native 后端完全一致。`exec`/`forwardOut`/反向转发分别走
`ssh -- <目标> <命令>` / `ssh -W host:port` / `ssh -N -R`。

代价（已写进文档，不藏着）：每条 `exec` 新建一次连接，比 native 慢；SFTP 复用单条长连接，
所以选目录、浏览文件不受影响。**`backend` 按机器独立设置**，Kerberos 机器用 `openssh`，其余机器不受影响。

验证：真机（编译机 `9.134.186.191:36000`）端到端 **15/15** —— `connect`/`exec`（含退出码与 stderr 透传）/
`detect`/`readdir`(286 项)/`stat`/`readFile`(5746B)/`readPartial`/写入读回删除/`ssh -W` 隧道打通远端 sshd
(拿到 `SSH-2.0-OpenSSH_8.0` banner)/超时/`AbortSignal`；另一个用真实 `~/.ssh/config` **别名**
（`Host` 块里带 `GSSAPIAuthentication yes`）的用例 **5/5**；native 后端回归也确认仍正常。新增 30 个单测。

**大文件传输的流量控制（同一 issue，实测才发现）**：把 ssh2 的 SFTP 引擎接在裸管道上时，**发送窗口必须
按 `packetSize` 的整数倍授予、且只能在管道 `drain` 时补回**。ssh2 只在「自己的减法把窗口减到 0」那一瞬间
才会挂上 flush 回调；如果在 `channelData` 里看到管道写满就顺手把窗口改成 0，就绕过了它自己的减法 ⇒
回调永不挂上 ⇒ 缓冲的剩量永不发出 ⇒ **传 4MB 会卡在 32KB 不动**（`_buffer.length` 恒为 1）。
8MB/64MB 上传下载现均逐字节校验一致（11~13 MB/s 上行、6.7~8.9 MB/s 下行），
并补了 `integration-openssh-large.mjs` 与一条单测把这条契约钉住 —— 小文件用例**看不到**这个问题。

**2）目录选择器：点补全项不再把整个弹窗关掉（issue #52）**

「选择工作目录 → 远程」里打字出补全、点其中一项，会**整个弹窗被关掉**且底部「设为远程工作区」按钮还会被推走。
两个缺陷叠加：

- **遮罩用了裸 `onClick`**：`click` 是"按下与抬起落在同一元素"才触发，而补全项是 `onMouseDown` 触发后
  面板**同步重排**（垂直居中 ⇒ 上下边缘一起挪），于是 mouseup 已经落在遮罩上，浏览器把这次 click
  报给遮罩 ⇒ 命中裸 `onClick` ⇒ 关掉整个弹窗。现在三处遮罩（选择器主遮罩、本机浏览浮层、PromptDialog）
  都只在**按下起点**就是遮罩时才关闭：拖拽到外面松手不再误关，「点外面关掉」照旧好使。
- **补全下拉在文档流里**：展开就把主按钮往下推，用户瞄着按钮点、按钮自己跑。现在下拉
  `position:absolute` 脱离文档流（面板高度不再变，这也是上面那条守卫能精确成立的前提），
  底部按钮行抬到 `zIndex:70` 并给不透明背景，让列表从它后面滑过而不是盖住它；滚动容器在展开时
  改为 `visible` 以免裁掉绝对定位的下拉。补全项还额外 `preventDefault+stopPropagation` 吞掉本次手势。

验证：新增 8 个用例，**带反向对照** —— 把两处缺陷分别改回原样，对应用例确实转红（2 个 / 3 个），
证明用例真的在测这两处而不是恒绿。全量单测 **513 pass / 0 fail**。

## 0.8.43 — 2026-10-11
### 会话列表里一眼看出「这是远程会话，连的是哪台机」（issue #49）

以前侧栏的会话行长得都一样：**分不清一个会话是本机的还是远程的，更不知道它连的是哪台机**。
现在远程会话多了一个绿点，悬停能看到主机与远端路径，当前会话的标题栏还会常显一个主机标签。

- **会话行前导位（16px 单元格）一个绿点** —— 与 DSH 自带的「定时任务」时钟标记共用同一个座位：
  行处于空闲态时显示绿点；正在跑/待授权时该座位仍归状态点，这时**悬停卡片**里也能看到主机。
- **悬停卡片新增一行**：`user@host:port`（端口为 22 时省略）+ 远端路径，例如
  `root@9.134.186.191:36000` / `/home/jimmycppliu/QQMail/blocksvr`。机器在设置页有名字时，标签里补上名字。
- **当前会话标题栏的主机标签** —— 行内 16px 格子放不下地址，所以打开会话后标题右侧常显
  `● root@106.52.92.20`（本地会话不显示）。
- **判定口径与 issue #13 一致**：只有 cwd 落在 `$DSH_HOME/remote-workspaces/<host-user-port>/…`
  镜像里的会话才算远程；**仅仅是「保存过/设为当前」的机器不会给本地会话打标**。没有镜像 → 不打标
  （宁可不显示，也不猜一个主机）。
- **一次请求**：宿主新增 `GET /dsh-remote/bindings` 返回整张镜像登记表，浏览器半只发这一发，
  再用每个会话自己的 cwd 本地匹配；不是每行一个请求。
- 三个座位都用 `slots.inject(...)` 注入（而不是假定存在），所以换掉侧栏的组合里不会崩，只是没有标记。

验证：隔离实例（独立 `DSH_HOME` + 独立 Chrome）上对着真实数据端到端跑通 **12/12** —
绿点只出现在远程行、本地行没有；每个绿点的无障碍标签都指向登记表里真实存在的主机；悬停出主机+路径；
打开远程会话标题栏出现主机标签、打开本地会话不出现、切回远程又出现。新增 19 个单测（宿主 5 + 浏览器 14），全量单测 **476 pass / 0 fail**。

## 0.8.42 — 2026-10-09
### 部署高可用：窗口关了，进度不丢

### 部署改为宿主侧后台任务

`install` 原来是**一条长 HTTP 请求**，而 npm 合理地可能跑几分钟。部署过程中窗口一关，响应没了、
进度全丢——用户无法知道装没装成功，再点一次按钮还会对同一个目录**并发跑第二个 npm**（会损坏
依赖树）。现在部署跑在**宿主侧**，与任何请求的生命周期解耦：

- **请求 4ms 返回任务句柄**（实测），npm 在后台继续；
- **每一步的结果实时记录**（含正在执行的步骤名），失败时连结构化详情（步骤列表、提示）一起保留；
- **重新打开窗口即可续看**：`GET /dsh-remote/web-attach` 现在携带部署任务状态，页面轮询第一拍就能捡回进行中的部署；点「部署并验证」也会**恢复**而不是重启；
- **一机一次**：同一台机器部署中再点一次，返回同一个任务（实测双击并发：第二个 `resumed:true`、同一个 taskId）；不同机器的部署**并行**（刻意不走全局单飞的 TaskManager）；
- 完成时结果照常落库（`webAttachCommand` 记到机器上），**没有任何人在看也一样**；
- 「部署任务」卡片实时渲染：状态、当前步骤 ▶、逐步 ✓/✗、n/m 计数、取消按钮；完成即出现「继续」入口（连接并打开）。

### 真实断连验证（E2E，全部通过）

在独立实例 + 真实远端上按用户场景跑：**发起部署 → 30 秒完全无人观测（= 窗口关闭）→ 重新打开** →
任务在宿主侧照常跑完（5/5 步全绿）、完整结果与最终命令可读、可再次部署。另外实测双击并发恢复
（`sameId:true`）。

### 顺带

- 新增 `install-status` / `install-cancel` 动作；`lib/deploy-tasks.js` + 7 个单测
  （恢复不重启、并发防护、失败详情存活、协作取消、跨机并行）。

## 0.8.41 — 2026-10-09
### 工作区备份能力整体下线

应用户要求，把 0.8.38 引入、0.8.40 简化的「工作区压缩备份 / 恢复」**整个能力移除**：

- 工具：`rw_backup` / `rw_backup_list` / `rw_restore` 不再注册（25 → **22** 个 `rw_*` 工具）。
- 设置页「工作区备份」卡片删除；相关 i18n 键（中英各 26 个）全部移除。
- 路由 `/dsh-remote/backup` 与 `lib/archive.js`、`lib/backup.js`、`lib/routes-backup.js` 三个模块删除。
- 配置项 `backupDir` / `backupExcludes` / `maxBackupTransferBytes` 从 schema 移除（profile 里残留的这几个键会被 schemastery 忽略，无需清理）。
- 测试：备份相关 4 个测试文件删除；`settings-render` 改为**断言备份 UI 不再出现**（展开所有折叠区后仍无残留），防止能力回潮。

保留：**远程 dsh 体检/部署**（0.8.40 起部署按钮不再需要先体检）与「远程 DSH 界面挂到本机」。

### 修复：远程 dsh 部署链路上两个真实缺陷（E2E 实测发现）

把「部署 → 在本机窗口打开」在真实远端跑通时抓到两个 bug，均已修复并带回归测试：

1. **`truncate()` 遇到缺失上限会摧毁整个输出**。裸 `new SshPool({...})`（没传 `maxOutputChars`，生产 `apply()` 路径有 schema 默认值所以不触发，但所有直接建池的调用方都中招）时：`'x'.length <= undefined` 恒为 `false` ⇒ 永远走截断分支 ⇒ `s.length - undefined` 打出 `NaN` ⇒ **每一条远程命令的 stdout 都被毁成 29 个字符的截断标记**。后果链条：probe 的 facts 全空 → 装到 `/tmp` 而非 `$HOME` → web-attach 的启动 token 解析不出来 →「90 秒内未报告 token」。修法：非法上限（undefined/NaN/≤0）直接**不截断**返回原串。
2. **attach 超时路径泄漏远程进程**。等 token 超时抛错时，PID 已解析但清理发生在抛错**之后**且实际不会执行 ⇒ 每次失败重试都在远端多漏一个 `dsh --port 0`（实测连挂三次漏了三个）。修法：抛错**前**先 kill 已记录的 PID（进程自己死掉的场景不 kill，避免无谓指令）。

### 验证

真实远端（Linux）端到端全绿：**体检 → 部署到 `$HOME/.dsh-remote/dsh`（5 步全过）→ 启动远程 `dsh web` → SSH 隧道拉回本机 → 真实 HTTP 303 token 交换 → 真实 WebSocket 升级 `/api/remote.mux` 成功 → 干净关闭（远程进程停止、无残留）**。这就是「远程的 dsh 在本机窗口打开」的完整证明。全量单测 **448 pass / 0 fail**。

## 0.8.40 — 2026-10-08
### 备份简化成两个按钮 + 远程 dsh 部署不再只给体检

### 备份：只剩「备份」和「恢复」两个按钮

0.8.38 的备份面板把「留个底」做成了配置题：排除项文本框、存放位置（远端/本机/两边）、
恢复模式（替换/合并），外加每个归档一行的校验/下载/传回/删除。实际用法只有一件事——
**留个底，需要时再回来**。现在：

- **「备份」** —— 一键把**侧边栏里的所有远程工作区**打包成**一个** `.tar.gz`。
- **「恢复」** —— 从下拉里选一个备份时间点，一键把**全部**工作区还原。
- 依赖/构建目录（`node_modules`、`.git`、`dist`、`build`、`target`、`__pycache__`、`.venv`…）
  **顶层与嵌套都自动排除**，不需要用户决定。校验/下载/删除仍在，但只在选中某个备份后才出现。

**归档是自描述的**：里面带 `dsh-remote-backup.json/manifest.json`（机器、时间、工作区清单、
排除项、sha256）和一份 `paths.tsv`（归档成员 ↔ 绝对路径）。恢复端**不需要 JSON 解析器**就能
知道每个工作区该放回哪里；原来的绝对路径建不出来时（例如把另一台机器的归档恢复过来）会退到
`/tmp/<名字>`，而不是整批失败。

**安全属性没有让步**（都带实测用例）：

- 归档**先校验再动手**：损坏/截断 ⇒ 拒绝，目标**一个字节都不动**。
- 每个工作区是「旧目录先移到一旁 → 换入新的 → 最后才删旧的」，换入失败会把原目录**移回去**。
- 归档先写 staging 再 `mv`，**绝不发布截断的归档**；且**先检查所有工作区都存在**，
  缺一个就整体拒绝——否则「我备份过了」会变成假话。
- 备份目录在某个工作区里时，会自动排除自己，避免每次备份把上一次的增长进去。
- 生成脚本里**永不出现 `-P`/`--absolute-names`**（否则越界成员能写出目标之外）。

**这里由真实 shell 抓出三个 bug**（字符串断言全都通过）：

1. `paths.tsv` 注入在 `tar` **之后**，于是 tar 报 `Cannot stat` → 改为两个 manifest 文件都在
   tar 之前由构造器写出。
2. 存在性检查用了**归档成员名**（`allws/w1`）而不是**真实路径**（`/tmp/allws/w1`）→ 每次
   `these workspaces do not exist`。
3. manifest 文件写在了 staging 目录根下，而 tar 是以 `dsh-remote-backup.json/` 这个**目录**
   为成员去加的 → 改为先 `mkdir` 这个子目录。

另外修掉一个**不可见的**缺陷：手写的 `*/` 前缀模式里混进了一个零宽空格（U+200B），
在 diff 里完全看不出来但让模式**匹配不到任何东西**。现在这类模式由裸目录名**派生**，
并用用例断言全部是可打印 ASCII。

### 远程 dsh 部署：按钮不再被体检门控

「部署并验证」以前只在**先跑过体检、且体检判定有毛病**时才出现
（`deploy.verdict.canAutoInstall && !deploy.verdict.ok`）。于是只看到体检按钮的用户
**永远点不到真正干活的按钮**——它在等一次你没有理由去做的检查。宿主侧的 install 动作
本来就会自己重新体检，所以现在**按钮始终可用**，点击即显式同意。

### 顺带

- 设置页 i18n 清掉 17 个随面板一起作废的键（中英同步，用例保证两边键集一致）。
- README ×2 的备份说明与配置表按新行为更新。

## 0.8.39 — 2026-10-08
### 热更新不再丢掉设置页

DSH 0.2 在插件 fiber 被卸载时会把该行写成 `disabled: true` 并写回配置。客户端扫描会跳过禁用行，所以热切换之后宿主还在、设置页的 client 不再下发。`reloadSelf` 现在只清掉卸载期间新打上的禁用标记，再重新挂上；用户本来就禁用的行保持禁用。

## 0.8.38 — 2026-10-06
### 工作区压缩备份 / 恢复（`rw_backup` / `rw_backup_list` / `rw_restore`）

**新增**

- **`rw_backup`** —— 把远程工作区（或其子目录）打成 `.tar.gz`，可选拉到本机或**两边都留**。
  归档默认落在远端 `$HOME/.dsh-remote/backups/<工作区><哈希>/`，每个归档配一个
  `.meta.json` sidecar（工作区路径、条目数、sha256、排除项、时间）。
- **`rw_backup_list`** —— 列出远端与本机两侧的归档（大小/条目数/时间/校验值）。
- **`rw_restore`** —— 从某个归档恢复工作区；`mode=replace`（默认）整树替换、
  `mode=merge` 只覆盖不删除；`where=local` 可从本机副本恢复（先自动传回远端）。
- **设置页新增「工作区备份」卡片** —— 新建 / 校验 / 下载 / 传回远端 / 恢复 / 删除，
  含排除项文本框与「整树替换 / 合并」模式选择。
- **三个新配置项**：`backupDir`、`backupExcludes`（**默认空**）、`maxBackupTransferBytes`。

### 设计取舍（都写在代码注释里，这里给结论）

- **默认全量收录。** 排除项默认为空：备份**静默少打包目录**正是「恢复时静默丢数据」的
  成因，所以宁可归档大一点，也要让「我备份过」这句话成立。要小归档时显式传 `excludes`
  （或配 `backupExcludes`）。
- **归档不可信 ⇒ 恢复前先自证。** 恢复脚本**先** `tar -tzf` 校验归档完整性，归档损坏或
  被截断就**直接拒绝、目标目录一个字节都不动**。这条有专门的实测用例（往好归档后面追加
  垃圾字节 ⇒ `ARCH_VERIFY=bad` ⇒ 目标里的 `precious.txt` 仍在）。
- **替换是「分阶段 → 换入 → 再删旧」而非原地覆盖。** 先解到**兄弟**暂存目录（同一文件系统，
  所以 `mv` 是原子的），再把旧目录挪到一边、把暂存目录换进目标位，最后才删旧目录；
  换入失败会把原目录**移回去**。⇒ 一次失败的恢复不会把工作区变成两不像。
- **备份目录绝不会被自己打进归档。** 若备份目录恰好在工作区内，该子树会被自动排除，
  否则每次备份都会把上一次的归档再打进去、越滚越大。
- **文件名安全是一等的。** 所有接受 `file` 参数的动作（列出/校验/恢复/删除/下载）都先过
  `isSafeArchiveName`：只接受纯 `.tar.gz` 基名，`../`、绝对路径、`a/b`、`; rm -rf /` 一律拒绝。
  `excludes` 里的 `..` 与绝对路径同样拒绝（**改写会排除得比用户要的更多**，所以是拒绝而非纠正）。
- **`--exclude` 的语义坑（实测）**：GNU tar 把模式与**归档成员名**匹配，而我们的成员是
  `./x/y`。实测 `--exclude=src/dist` 能命中任意深度，但 `--exclude=/src/dist` **一条都不排**
  （静默失效）、`--exclude=./src/dist` 只锚定根。所以用户写的 `/build/`、`./node_modules`
  都先被规范化成裸模式，且**构建命令前会断言不变量**（传进去就抛错）。
- **`-P` / `--absolute-names` 永不出现。** 没有它，tar 默认会拒绝 `../` 成员、剥掉绝对路径前缀，
  归档里的越界路径写不到目标之外。代码里有断言 + 用例。

### 验证

- 新增 **4 个测试文件 / 72 个用例**（`archive` 17、`backup` 31、`backup-routes` 20、
  `backup-shell-syntax` 4），全绿；`npm test` 与 `check.mjs` 通过。
- **生成的 shell 过真实 `sh -n`**：4 类构造器 × 路径/引号/`$(...)`/反引号/空格的对抗性输入矩阵，
  并带**负对照**（`do;`、未闭合 `if`、未闭合引号必须被拒），以及「通配/命令替换必须原样作为
  **单个**参数传递」的实测断言。
- **在真实 Linux 主机上跑通全链路**（不是 mock）：`create → list → verify → restore(replace) →
  restore(merge) → delete → pull → push`；含**字节级往返一致**（递归 `diff -r` 干净、二进制
  NUL 字节保留）、**损坏归档不破坏目标**、**同名归档不互相覆盖**、**路径含空格**、
  **文件名以 `-` 开头**、以及跨机往返后 **sha256 不变**。

### 坏配置让整机崩溃 + Agent 连不上已配好的机器（issue #48）

**症状**（issue #48 三连）：①机器用**加密私钥**但没填 passphrase 时，整个 DSH 进程直接
`fatal load failure: Cannot parse privateKey: Encrypted private OpenSSH key detected, but no
passphrase given`，且**每次重启都再崩一次**（启动恢复会重拨保存的当前机器）；②Agent 侧
`rw_connect` 只能填 host/username/port/password/privateKeyPath——passphrase / useAgent /
keyboardInteractive / hostKeyMode 全都给不了，需要这些字段的机器对 Agent 来说**根本连不上**；
③也没法让 Agent 复用界面上**已经配好**的机器，只能把整张配置重新敲一遍。

**崩溃根因**：ssh2 在 `Client.connect()` 里**同步**解析私钥，解析失败**同步 throw**。这个
throw 落在 `buildOpts().then(onFulfilled)` 的回调里，而那条 promise 链没人接管 ⇒ 变成
**unhandled rejection**（Node 默认行为 = 杀进程），同时外层连接 promise **永远挂起**。
启动恢复那段 `try/catch` 本来写明了"失败要吞掉"，但它 await 的是挂起的外层 promise，
对孤儿链上的崩溃**完全无效**——所以坏配置才会每次都把整机带走。

**修法**：
1. **pool.js**：`client.connect(opts)` 包 try/catch，同步 throw 转成正常的 promise 拒绝。
   一处改动同时治好三件事：不再崩溃、不再挂起、所有调用点（启动恢复 / test-connect /
   rw_connect）的 try/catch 恢复生效——坏配置现在就是一条普通错误提示；
2. **rw_connect 补全字段**：新增 `passphrase` / `useAgent` / `keyboardInteractive` /
   `hostKeyMode` / `name`；upsert 时**未提供的 secret 保留原值**（以前只保 password，
   passphrase 会被默认空串抹掉）；
3. **复用已存机器**：`rw_connect(machineId=...)` 直接用注册表里的整条记录（含钥匙串密码、
   已存 passphrase、跳板机、ssh-config 别名）并设为当前机器；新增 **`rw_machines`** 工具
   列出已存机器（id / 地址 / 认证方式旗标 / 别名解析 / 当前标记，**只给旗标不给秘密值**）；
4. **errors.js**：`Cannot parse privateKey / no passphrase given` 归类为 credentials，提示
   「私钥已加密但未提供 passphrase」。

测试 +13（`test/issue48.test.js`）：崩溃组带**负对照**——回退 pool 修复后 A1/A4/B3 准时变红
（连接 promise 挂起 + 捕获到 unhandledRejection），恢复修复后全绿；其余覆盖字段透传、
passphrase 保留、machineId 连接、rw_machines 脱敏。

顺带修一处**测试隔离缺陷**（本机全量套件因此永挂）：`search-cancel.test.js` 的预算用例
用 schema 默认值挂载真实插件，而默认 `updateMode=auto`（发起真实 registry 检查）、真实
`DSH_HOME` 注册表里又存着「当前机器」⇒ 启动恢复**真的 SSH 拨号**（keepalive 长连接），
用例全绿后进程仍存活 10 分钟以上。现钉 `updateMode:'off'` + 隔离 HOME/DSH_HOME；
`update-default.test.js` 的挂载门禁同步补上**动态 import** 形态（它原先只认静态
`from '../lib/index.js'`，这个文件正是从缺口溜出去的）。

## 0.8.37 — 2026-10-05
### 修复自动更新：热切换从未真正执行过（卸载钩子用了 cordis Entry 不存在的名字）

**症状**：自动更新和「立即更新」都不生效。面板一直停在「磁盘已是 v0.8.36，运行中的仍是
v0.8.35」—— 新版本已经落盘，但运行中的代码永远换不过去。更糟的是它**静默失败**：
接口如实返回 `scheduled: true`，所以看上去只是「还没重启」。

**根因**：`reloadSelf` 用来卸载运行中插件的那两个名字，cordis 的 `Entry` **一个都没有**：

```js
if (typeof entry._dispose === 'function') await entry._dispose()            // undefined
else if (typeof entry.dispose === 'function') await entry.dispose()          // undefined
else return { ok: false, reason: 'entry exposes no dispose hook' }            // ← 每次都走这里
```

0.2.0 实测 `Entry` 的方法集是 `constructor / disabledOf / evaluate / _patchContext /
refresh / update / _commitVolatile / init / _init`，真正的卸载在 `Entry.update()` 里：
`this.fiber?.dispose()`。所以每次热切换都在**做任何事之前**就返回失败了，而
`scheduleSelfReload` 里的 `.catch(() => {})` 把它彻底吞掉。`entry.refresh()` 也**不能**替代
—— 它是 `if (this.fiber) return; await this.init()`，fiber 还活着时直接返回，等于没重启。

**修法三处**：
1. 卸载回退到 **`entry.fiber.dispose()`**（宿主若真提供 `_dispose`/`dispose` 仍优先用它）；
2. **不再吞掉失败** —— 新增 `lastSelfReload()`，`/dsh-remote/update-check` 返回 `lastReload`，
   失败时打一条日志。会静默失败的自动更新是最糟的一种，这次就是它把缺陷藏了整整两个版本；
3. 补 3 条回归测试，专门覆盖**真实 Entry 形态**。

**为什么原有测试没抓到**：测试桩 `makeEntryLoader` **总是**提供 `_dispose`，于是永远走第一条
分支，从未测过真实形态。新测试刻意构造「只有 fiber、没有任何 dispose 钩子」的 entry。

**验证（干净 A/B，唯一变量 = 被测的 update.js）**：用真实安装副本（依赖可解析、`selfDir()`
正确）对真实 cordis Loader 跑：

| | `reloadSelf` 返回 | 热切换后 apply 记录 |
|---|---|---|
| 原版 | `{ok:false, reason:'entry exposes no dispose hook'}` | `["0.8.35"]` ❌ 未切换 |
| 修复版 | `{ok:true, cleared:2}` | `["0.8.35","0.8.36"]` ✅ 新代码生效 |

### README 移除遥测章节

按用户要求，从 `README.md` 与 `README.en.md` 里删掉「数据采集 / 遥测」整节（含字段表、
隐私段落与看板链接）。npm 页面渲染的是 `README.md`，所以 npm 介绍同步生效；`package.json`
的 `description` / `keywords` 从未提及遥测，无需改动。

**心跳实现未动**，隐私边界仍在 `lib/telemetry.js` 顶部注释里（改动者该看的地方）。
`CONTRIBUTING.md` 中「不接受新增遥测」的贡献政策也保留。

`test/readme-parity.test.js` 的守卫**反转**为「不得再有遥测节」，并能同时抓回潮与
「删了标题忘删字段表」的残留。

### 顺带

- README 与站点补上「远端 DSH 界面 + 一键体检部署」的能力说明，并重做配图
- `PUBLISH.md` 固化两件事：Release notes 从 CHANGELOG **机械提取**（防漂移），
  以及「刚发布时 tarball 404 / `ETARGET` 不是失败」的判据

## 0.8.36 — 2026-10-03
### 自动部署远端 dsh 并验证（体检 → 一键装 → 交给 AI 兜底）+ 新增 `rw_deploy_probe`

接着上面的「远程 DSH 界面」：**连不上大多不是插件的问题，而是远端 dsh 版本或环境不对。**
最典型的一种是这次真机踩到的——dsh 0.1.0-rc.6 依赖 `node-pty@1.1.0`，而**那个版本发布的包里
没有 `linux-x64` 预编译产物**，于是 `dsh web` 在 Linux 上**根本起不来**
（`Failed to load native module: pty.node`）。以前用户只会看到「没拿到启动令牌」，无从判断。
现在分三层解决。

**1）`体检（只读）`** —— 探测远端平台/架构、node/npm、现有 dsh 及版本、
**原生模块能否启动**、是否认识 `--no-open`、代理变量、npm 源，并给出结论与修复建议。
分级是 blocker/warn/info/ok，UI 原样渲染、不做二次判定。**严格只读**：不写、不装、不改，
所以可以在用户还没同意任何事之前随便跑。刻意不用 `; ` 拼接语句（launch 命令被 `do;` 坑过一次），
并由**真实 `sh -n` 的语法闸门**兜底 —— 这道闸门当场抓出了一个我自己写的 `||` 续行语法错。

**2）`部署并验证`** —— 只在体检判定「需要且可以自动装」时出现，点击时明确告知会装到
**私有目录**（默认 `$HOME/.dsh-remote/dsh`）：**不写系统目录、不改 PATH、不覆盖用户在用的版本**，
删掉目录即完全回滚。装完**逐步校验**（二进制 / 原生模块 / `web` 子命令），成功后**按机器**
记住这条 dsh 路径，之后连接自动使用。默认**不覆盖**远端 npm 源，所以内网镜像仍然生效。

**3）`让 AI 排查`** —— 只在失败后出现，且**只有点击才创建会话**（会消耗模型额度，绝不自动）。
它把体检结论、原始事实、真实报错**原样**交给内置的 `dsh-remote-deploy` 技能，覆盖确定性流程
表达不了的长尾：没有 npm、要 sudo、代理、内网镜像源、Windows 远端、报错不匹配任何已知签名。
技能正文把这次实测的坑写在最前面——`pty.node` 与 `--no-open` 两个失败签名、
哪些报错**不是**部署问题（`NO_ADAPTER`/`no API key`/`QUOTA`）、以及一个会误导判断的
符号链接陷阱：`dirname(dirname(realpath(.bin/dsh)))` 落在包**内部**、那里没有兄弟 `node-pty`，
**好安装会被判成缺 pty**（这个 bug 就是我在真机上撞到并修的）。

其余覆盖面：Windows 远端**有 Git Bash 即可部署**（`pool.exec` 会经 `bash -s` 执行，之前一律判不支持）；
代理与自定义 registry 只**报告**不改；版本可配置（默认 `0.1.5-rc.2`，第一个 Linux 上能起 web 的版本）。

新增配置：`webInstallPrefix` / `webInstallVersion` / `webInstallRegistry`。
新增工具 **`rw_deploy_probe`**（只读环境体检，输出结论 + 原始事实 + 修复建议）——
AI 排查时可以先拿到结构化结果，而不是自己拼命令猜。

真机验证（编译机 9.134.186.191，从「坏的」状态开始）：体检精确复现手工定位的结论
（0.1.0-rc.6 + pty=no ⇒ blocker 且给出修复版本）→ 安装 5/5 步通过 → 重新体检转为 ok 且选中新装命令
→ **用自动装出来的 dsh 端到端起 web**（token 换取 303、SPA 200 且含 `__DSH_BOOT__`）。
真实 GUI 里点「体检（只读）」也复现了同样的结论卡片与「部署并验证」按钮。

**默认安装前缀必须由远端解析。** 修一个只有真机能发现的 bug：调用方在探测前用
`resolvePrefix({home:''})` 猜了个 `/tmp/...`，于是报告的是**与真实安装位置无关**的目录可写性
（那台机器的 `$HOME` 还是指向 `/data/...` 的符号链接）。现在默认前缀由远端 `$HOME` 解析并回报，
只有用户显式配置 `webInstallPrefix` 才在本地拼绝对路径。

测试：423 通过（原 316）。新增两处**平台无关但必要**的测试基建：
`sh -n` 真实语法闸门（用 stdin 投喂——Windows 下 `bash -c` 会破坏内嵌双引号、把合法脚本
误报成 EOF），以及 i18n 静态守卫（不允许「声明了却从未渲染」的字符串，
这正是之前 token 警告文案悄悄没显示的原因）。

### 安全修复 + 新能力：把远程机器的 DSH 网页界面挂到本机（issue #46）

**issue #46 问的是「能连接远程的 dsh-web 吗？」，补一句「只当客户端用」—— 这句话决定了方向。**
它排除"让远端把界面暴露出来给人连"，指向"让本地这个 DSH 主动连出去，把远端那个 `dsh web`
当目标"。这与插件既有定位完全同构（本来就是把远程机器变成工作区），所以本次把「远程工作区」
扩展成「远程界面」。

**顺带发现并修掉一个真实安全缺陷（本身独立成立，且是新端点的前置条件）。**
插件自己注册的 `/dsh-remote/*` 路由**完全没有 DSH 的 Host/Origin 栅栏，也没有浏览器认证** ——
DSH 的 `requestRejection` 只挂在 `/api` 前缀与 `/api/remote.mux` 升级路由上。在 0.8.35 的实机
（127.0.0.1:3080）实测：

- `POST /dsh-remote/forwards` 带 `Origin: https://evil.example.com`（且用 `text/plain`，
  浏览器**不会**发 preflight）返回 **200**，而且那个转发定义**真的落进了 `forwards.json`**；
- `Host: evil.com` 也返回 200（DNS rebinding 根本不需要 Origin）；
- `GET /dsh-remote/machines` 直接吐出 host/user/port/workspace。

同样的请求打 DSH 自家的 `/api` 是 403。**能触发就能作恶**：任何用户访问过的网页都可以借此
建隧道、改机器清单、甚至触发 `update-apply`（装包 + 重载插件）。

修法是复用 DSH 的权威判定而不是另写一套：`lib/http-transport.js` 现在用 `guardRoute()`
包住每一个 `webServer` 路由，优先问 `connection.requestRejection`，没有该服务时退回到
**fail-closed** 的兜底（跨站 / Origin 与 Host 不符 / 非 loopback Host 一律拒绝）。
非浏览器调用方（curl、脚本）与进程内调用方不受影响 —— 与 DSH 自己的语义一致；
`/api` 那条孪生路由**刻意不重复包一层**。

**新能力：`lib/web-attach.js`。** SSH 连出去，在选定机器上启动（或复用）一个**只监听
127.0.0.1** 的 `dsh web`，再把它的端口经 SSH 隧道搬到本机的 loopback 端口。在一台真实
Linux 主机上验证：**一个纯 TCP 转发就够了** —— SPA、静态资源、以及 `/api/remote.mux` 的
WebSocket 升级（HTTP/1.1 101）全部正常通过，不需要反代、不需要改写 host。原因是 DSH 把
认证 cookie 绑定在请求 authority 上，所以按 `127.0.0.1:<本地端口>` 签发的 cookie 正好就是
浏览器随后发回同一 authority 的那一个。

启动令牌**只存在于 stdout**（进程内 `randomBytes`，不落盘、无环境变量入口），所以解析
`dsh web: http://127.0.0.1:<port>/?token=…` 这一行拿到它；`--port 0` 让远端自己挑端口，
而同一行会把挑到的端口报回来，两者从同一行读出因而必然一致。默认**不会**杀远端进程，
要用「断开并停止远端」，且只作用于本次由插件启动的进程。

设置页新增「远程 DSH 界面」卡片：选机器 → 连接并打开 / 打开 / 断开 / 断开并停止远端，
也可以粘贴远端已在运行的 `http://127.0.0.1:<端口>/?token=…` 直接接上（不会再启第二个）。

**三个只有真机才能发现的缺陷**（单测全都"通过"了，实机第一次跑就露出来，各补了一条回归）：

1. 语句用 `; ` 连接，而 `while …; do` 被当成独立元素 ⇒ 生成出 `do;`，POSIX 语法错误。
   每次 attach 都失败在 `syntax error near unexpected token ';'`，而等价的手写脚本却是好的。
   （`sh -c` 正是 sshd 执行命令的方式，所以必须是合法 POSIX sh。）
2. `stopRemote` 实际什么都没做：它 `pkill -f` 会话日志路径，而那个路径只作为**重定向**出现、
   从不进入 argv，所以匹配不到任何进程 —— 实机观察到远端 DSH 仍在监听。
3. 给 (2) 打的第一版补丁改成匹配 argv 里的**端口**，同样永远不会命中：启动刻意用
   `--port 0`，真实端口是事后才从启动行读到的。

现在改为向记录的 PID 的**进程组**发信号（启动走 `setsid`，子进程即组长，组内正好是我们
启动的那棵树 —— 不会误伤用户自己的 DSH，也不会误伤另一个 attach 会话），发信号前先用
`/proc/<pid>/cmdline` 复核它仍然像个 `dsh` 进程，避免 PID 复用误杀；顺带清掉本次的日志文件。

**测试**：346 通过（原 316）。新增 `test/route-fence.test.js`（12 例）做了负对照 ——
把栅栏去掉后其中 7 例立刻变红，而 5 例"必须仍然可用"的对照保持绿色。
`scripts/integration-web-attach.mjs`（10 项断言）与
`scripts/integration-route-web-attach.mjs`（13 项断言）打真实主机，全绿。

## 0.8.35 — 2026-10-02
### 修 issue #44：`rw_search` 大目录搜索会把会话永久卡死；并入 PR #45 的 `rw_edit` 别名

**issue #44 是真缺陷，报告人的根因分析逐条成立**，且比"跑得慢"更严重：不是慢，
而是**逐条目等满超时定时器**，等效永久卡死。实测复现：SFTP 通道死掉后，每次
`stat` 都要等满 `commandTimeoutMs`（默认 20s）才失败 —— 一条 `stat`+`readFile`
就是 40s，数万条目 ≈ 天级，而 `session/cancel`、steer、timeout-policy 全部无效
（DSH 的工具取消是**协作式**的：工具不响应 `exec.signal`，谁也叫不停它）。

四处修复（对应报告的四点建议）：

- **搜索可取消**（`lib/search.js`）：`searchTree` / `searchViaShell` 接收
  `exec.signal`，在每个目录、每个条目检查；取消时**返回已扫到的部分结果**
  并标 `CANCELLED`，而不是抛错丢掉进度。
- **通道死了要立即失败**（`lib/pool.js`）：ssh2 的 SFTP 通道 EOF 时只清理
  "当时挂起"的请求，之后新发的请求永远没有回调 —— 现在在 `end`/`close`/`error`
  上标记通道已死，后续操作立刻以 `sftp channel closed` 拒绝。
  另给 `c.sftp(cb)` 打开子通道本身加了超时（此前远端无响应会永久挂起）。
- **搜索有预算上限**：新增配置 `searchTimeoutMs`（默认 60s）、
  `searchMaxEntries`（默认 50000），也可用工具参数 `maxDurationMs`/`maxEntries`
  覆盖；超限返回部分结果并标 `TRUNCATED`。
- **工具声明 `timeoutMs`**：`rw_search` 现在把预算作为 `timeoutMs` 交给
  `@deepseek-ai/dsh-tool-call-timeout-policy`，配合上面的取消支持才会真正生效
  （该策略只能"请求"工具停止，工具不配合就等于没有）。
- **默认跳过机器级缓存树**：搜索默认忽略 `~/.npm`、`~/.cache`、`~/.cargo` 等
  （报告里点名的 `~/.npm/_cacache` 正是元凶）。**镜像同步的忽略集刻意不变** ——
  静默把缓存目录移出同步会丢数据；显式传 `path` 仍可搜索任何位置。

**防回归**：`test/search-cancel.test.js`（8 例）覆盖时间预算、abort 中途停止、
已 abort 不产生任何 IO、取消后不回退到慢路径、死通道立即失败、打开子通道超时、
以及"搜索忽略缓存但同步不忽略"。每条都做了**负对照**：去掉对应修复即变红
（取消类 3 例失败且耗时升到 5-8s，正是失控遍历的特征）。

### PR #45（@moesnow）已并入并扩展

`rw_edit` 现在同时接受 `old`/`new` 与 `old_string`/`new_string` 两种拼写。
PR 的论证经核实成立：宿主原生 `edit` 工具（`dsh-tool-fs`）声明的正是
`file_path`/`old_string`/`new_string`，模型照抄这个习惯时会被
`invalid arguments: missing required property "old"` 拒掉。

并入时发现并补了两个缺口：

- **补上 `file_path` 别名**。PR 只做了 `old_string`/`new_string`，但 `path` 仍
  在 schema 里 `required` —— 于是模型若一并照抄原生拼写（`file_path`），依然被拒。
  三个参数的 `required` 都从 schema 移到 resolver，别名才真正生效。
- **修一个因放宽 schema 引入的回归**：`resolveRemoteArg` 对空路径会回退到
  工作区根，所以仅去掉 `required` 会让"没给路径"的 `rw_edit` 静默改写工作区根。
  现在先校验**原始参数**是否存在，再解析。

**同时修了我上一轮引入的一个缺陷**：`test/docs-images.test.js` 依赖 Python +
Pillow 做像素级检测，在没有 PIL 的环境（PR 作者的环境）会**误报失败**。
现在探测不到 PIL 就 **skip** 并说明原因，有 PIL 时照常实跑。

---

## 0.8.34 — 2026-09-30
### 主页也修同一类问题：DAU 不再显示 0，版本号不再显示「—」

0.8.33 只修了看板，**主页漏了** —— 渲染线上主页时发现同样的两类问题：

- **主页的 DAU 仍固定取"最近一个完整日"**，于是所有心跳都在今天时显示 `0`，
  与同屏的累计装机自相矛盾。现已改为与看板一致的规则：取**最近一个有数据**的日。
- **版本号显示 `—`**：主页直接请求 `registry.npmjs.org`，而该请求在浏览器里失败
  （实测 `Failed to fetch`）。现在改为**优先读同源快照**（CI 已从 npm 拉到并落盘），
  直连只在快照缺该字段时兜底 —— 这样 registry 被拦也不会留下空徽章。
- `scripts/snapshot-stats.mjs` 增补 `npm.latest` 字段。注意它在 registry 不可达时为
  `null`：本机因频繁查询撞到 **HTTP 429**（环境限流，非脚本问题 —— npm CLI 仍能取到）。
  页面有"字段存在才写"的守卫，`null` 不会渲染成假版本；CI 的出口 IP 未被限流。
- 提交前**还原了本机生成的快照**：我的限流运行把 `latest=null` 写进了数据文件，
  而那份数据应由 CI 产出。

## 0.8.33 — 2026-09-30
### 用量看板：DAU 不再显示 0，npm 摘要不再粘连

跑上线后的页面时实测发现两个真缺陷：

- **DAU 显示 `0`，而同一屏的累计装机显示 `53`** —— 自相矛盾且误导。
  根因：早先为了避免把"今天只过了一半"读成暴跌，DAU 卡片固定取**最近一个完整日**；
  但当所有数据都落在今天时（新项目很常见），那一天的 0 就成了唯一可见的数字。
  现在改为显示**最近一个有数据的日**，并且当它就是今天时明确标注
  **「（进行中）」** —— 既不隐瞒也不假装是终值。
- **npm 摘要三项糊成一片**：渲染成 `近一周 1,814近一月 8,2414 天为 npm 上报缺口`。
  已拆成独立项并加分隔线。

- 验证方式：本地起静态服务器用**真实 GitHub Pages 数据**渲染（`file://` 下
  fetch 取不到同源 JSON，会显示 "—"，那是测试环境限制而非页面问题），
  确认 DAU=53 且标注「进行中」、摘要为三个独立项、切 EN 后标注与表头同步切换。
- 全量 `npm test` 269/269；`node check.mjs` 通过。

## 0.8.32 — 2026-09-30
### GitHub Pages 站点改为中文优先，并修掉站点里与代码不符的事实错误

**中文优先**（与仓库首页切换为中文化的口径一致）：
- 两个页面（插件主页 `/` 与用量看板 `/stats/`）现在**默认中文**。
  中文写在 HTML 骨架里，不是靠脚本注入 —— 因此**禁用 JS 或首屏那一刻就是中文**，
  不会闪英文（`<html lang="zh-CN">`）。
- 右上角提供 **中文 / EN** 切换，选择存 `localStorage`；只有显式选过 EN 才用英文。
- 图表内嵌文案（柱图 tooltip、分布表头、空态提示）也随语言切换重绘。

**修掉两处站点的真错误**（站点等于第二份产品说明，会和代码漂移）：
- **4 个工具名写错**：站点列的是 `rw_workspace` / `rw_list` / `rw_read` / `rw_write`，
  而真实名字是 `rw_pick_workspace` / `rw_list_dir` / `rw_read_file` / `rw_write_file`
  （以 `lib/index.js` 的 `defineTool` 为准）。用户照抄会直接失败。
- **默认值写错**：站点写 `auditLog` 默认 `false`，真源是 `true`。
  同时补上 `maxOutputChars`，并改为只列常用项 + 指回 README 的完整表（26 项）。

**修复过程中撞出并修掉的一个真缺陷**：语言切换原本对**容器**也整体写
`innerHTML`，把内部的 `data-zh` 子元素连同属性一起抹掉 —— 表现为"点一次 EN 后
标题永久卡在英文，切不回来"。现在只重写**叶子节点**（内部不再含 `data-zh` 的
元素），并顺带修好 `<h1>` 里 `<br>` 两侧文案粘连（"变成真正的DSH 工作区"）。

- **新增 `test/docs-i18n.test.js`（7 例）**，把"中文优先"与"站点不得与代码矛盾"
  变成机器判据：
  1. 两个页面都声明 `lang="zh-CN"`；
  2. 去掉 `<script>`/`<style>` 后**骨架本身**必须有足量中文（防"靠脚本注入中文"）；
  3. `data-zh` / `data-en` 数量相等且**按序成对**（防切语言时配错句）；
  4. `applyLang` 必须跳过含子 `data-zh` 的容器（守住上面那个真缺陷）；
  5. 默认语言变量必须是 `'zh'`，只有显式存过 `'en'` 才切英文；
  6. 站点文档里出现的每个 `rw_*` 都必须真实存在，且总数恰为 20；
  7. 站点配置表里的默认值必须与 `Config` schema 一致（含常量解析，
     如 `updateMode` → `DEFAULT_UPDATE_MODE` → `auto`）。
  已用**负对照**验证：把 `rw_list_dir` 改回错名 ⇒ 立即变红；把默认语言改成 `en`
  ⇒ 立即变红；恢复后全绿。

- **测试**：全量 `npm test` **269/269**；`node check.mjs` 通过。

## 0.8.31 — 2026-09-30
### 补齐缺失的 GitHub Release，并加发布完整性检查

- **补齐 7 个缺失的 Release**：`v0.8.24` ~ `v0.8.30` 此前只有 tag、没有 Release 页
  （最早从 0.8.19 之后就断档，一直到这轮才发现）。每个 Release 都包含：
  - 该版定位与**是否值得升级**的说明；
  - **是否需要重启才生效**（0.8.24 之前不能热切换）；
  - 升级命令、npm 版本页与完整变更记录链接；
  - 行为变更与关键修复的显著标注（0.8.27 的默认值变更、0.8.29 的"插件整个消失"）。
  `Latest` 标记已正确落到 `v0.8.30`。
- **说明原因**：tag 与 Release 是两件事。用户从 Release 页判断"要不要升级"，
  而 npm 上的版本、GitHub 上的 Release、代码里的 tag 会各自漂移——这次就是
  tag 一直在打、Release 一直没建。
- **新增 `scripts/check-releases.mjs`**：一条命令核对每个 tag 是否**同时**
  有 GitHub Release 与可下载的 npm tarball，缺失即非零退出（可挂 CI）。
  支持 `--all`（全量，默认只看最近 15 个）与 `--json`。
  实测：41 个 tag 全部齐全；并用"查询不存在的版本"做负对照，确认它真的能报缺失。

## 0.8.30 — 2026-09-30
### README 更新，并把仓库首页切换为中文

- **主 README 改为中文**：`README.md` = 中文（仓库首页），`README.en.md` = 英文。
  GitHub 只把 `README.md` 当首页，所以"主语言"就是文件名本身。
  用 `git mv` 重命名，历史保留；`README.zh.md` 留成**跳转占位**，
  让 npm 页、博客、镜像等既有外链不至于 404（此前 npm 的 `readmeFilename`
  恰好解析成 `README.zh.md`，也在 `package.json` 里显式钉为 `README.md`）。
- **补两版缺失的内容**（对齐 `lib/index.js` 的 `Config` schema 与真实实现）：
  - 配置表补 `passphrase`、`maxOutputChars`(200000)、
    `updateMode`(`auto`)、`updateCheckIntervalMs`(6h)、`updateAutoReload`(true)；
    并按 schema 补上 `useAgent` / `keyboardInteractive` / `proxy` / `autoPush` / `encoding`；
  - 中文版补回原先缺失的「常见问题 / 排查」整节（英文版一直有）；
  - 两版补「DSH 版本兼容性」小节，说明 0.8.29 为何把 peer 改成跨线区间、
    以及"升级 DSH 后插件整个消失"这一现象的原因与修法。
- **修正与代码不符的描述**：`rw_search` 实际是 **`rg` → `grep -R -E` → SFTP 遍历回退**
  （英文版原写"SFTP tree walk"，中文版写"POSIX 优先"，只有后者对）；
  `rw_edit`/`rw_remove`/`rw_forward`/`rw_download` 等条目补上真实行为与上限。
- **删掉英文 README 里的一整段中文重复内容**：0.8.25 加遥测章节时误把中文版
  也插进了 `README.md`（用 `<!--中文-->` 分隔），英文读者会看到重复段落、
  两版也更容易漂移。现在每种语言只有一份、只在自己的文件里。
- **贡献者名单补上 #43 的 @zhz1667**（该 PR 虽未直接合并，但它定位到
  `evaluatePluginCompatibility()`，0.8.29 的修复建立在它之上）。

- **新增 `test/readme-parity.test.js`（9 例）**：把两版必须一致的部分交给机器守，
  不再靠人工同步。检查项：
  1. 两版互指的语言切换行存在且不指向旧文件名；
  2. `README.zh.md` 只能是跳转占位（防止它又长成第二份全文）；
  3. 章节**按位置显式配对**（只比数量不够——把某节内容搬走仍会"各 14 节"）；
  4. 两版配置表的键集合完全相同；
  5. 配置表的每个键都**真实存在于 `Config` schema**（防文档发明配置项或留下幽灵行）；
  6. 两版列出的 `rw_*` 工具集合相同且为 20 个；
  7. 兼容性小节双语都在且都提到 0.8.29；
  8. 遥测政策每种语言只出现一次（守住上面那个回归）。
  已用负对照验证：故意让英文版漏掉一个配置键 ⇒ 测试立即变红。

- **测试**：全量 `npm test` **262/262**；`node check.mjs` 通过。

## 0.8.29 — 2026-09-30
### 兼容 DSH 0.2.0-rc.2：peer 范围改为**同时**相容 0.1 与 0.2 两条线

**问题（真实故障）**：DSH 在 profile 导入插件前会校验 `peerDependencies` 中所有
`@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 声明，**任一条不匹配就在 boot 时整包丢弃**
（没有设置页、没有 `rw_*` 工具）。判定谓词（已从 `@deepseek-ai/dsh-app-boot@0.2.0-rc.2`
的实际代码与原样切出的判定函数验证）：

```js
semver.satisfies(runtimeVersion, range, { includePrerelease: true })
```

而 npm 上 `@deepseek-ai/dsh` 的 **`latest` 已经是 `0.2.0-rc.2`**，插件原先声明的
`^0.1.0-rc.6` / `^0.1.2-rc.1` 在 0.x 上被 caret 锁死在 `<0.2.0` ⇒ **在 DSH 主线上一装就被丢弃**。
感谢 @zhz1667 在 PR #43 报告并定位到 `evaluatePluginCompatibility()`。

**为什么没有直接采用 PR #43 的改法**：它把 peer 全部提升到 `^0.2.0-rc.1`，
这**只是把故障从 0.2 线挪到了 0.1 线**——`^0.2.x` 同样被 caret 锁死在 `[0.2.0, 0.3.0)`，
于是所有仍在 0.1 线的安装（含作者本机 `0.1.5-rc.2`）会反过来被判不兼容、整包丢弃。
用官方判定函数实测的对照：

| 清单 | dsh 0.1.2-rc.1 | dsh 0.1.5-rc.2 | dsh 0.2.0-rc.1 | dsh 0.2.0-rc.2 |
|---|---|---|---|---|
| 改动前（`^0.1`） | ✅ | ✅ | ❌ 丢弃 | ❌ 丢弃 |
| PR #43（`^0.2`） | ❌ 丢弃 | ❌ 丢弃 | ✅ | ✅ |
| **本次（跨线区间）** | ✅ | ✅ | ✅ | ✅ |

**本 PR 的改法**：peer 范围改为**跨线开区间** `>=0.1.0-rc.6 <0.3.0`
（client 侧三条按各自原有下界为 `>=0.1.2-rc.1 <0.3.0`），同时容纳两条线，
并在 `dsh.engines.dsh` 写上同样的边界（仅供人阅读——官方 README 明确
"These checks use peer declarations, not `engines.dsh`"，它**不参与**判定）。

- 保留全部原有下界：扩展下界时**不抬高**任何既有门槛，0.1 线用户不受影响。
- 上界止于 0.3：0.3 未知，不盲目承诺（当前 `0.3.0-rc.1` 仍会被区间容纳，
  这是 semver 预发布比较的既有语义，非本次承诺；有测试覆盖上界有效）。
- `@deepseek-ai/cordis` 不是 `@deepseek-ai/dsh-*`，**不参与**该校验，保持 caret。
- **`lib/` 一行未改**——本次只用 0.1 与 0.2 都存在的 API，无需适配。
- 新增 `test/compat.test.js`（7 例）：范围不得使用 caret（0.x 上必然锁死一条线）、
  必须同时有下界与上界、必须容纳两条线、原始下界必须仍在范围内、
  上界必须拦住 0.3、`engines.dsh` 与 peer 一致、cordis 保持 caret。

- **测试**：全量 `npm test` **253/253**；`node check.mjs` 通过。
- 新增 devDependency `semver`（仅为复现 DSH 自己的判定谓词）。

## 0.8.28 — 2026-09-30
### 修 `isInstalledCopy` 的跨平台路径判断（0.8.27 CI 红）

0.8.27 的"拒绝对非安装副本自更新"逻辑在 Linux CI 上误判：`isInstalledCopy`
只按 `path.sep` 切分路径，于是在 Linux 上判断 Windows 风格路径时
（`C:\...\node_modules\dsh-remote`）切不开，被判为"非安装副本"——本机 Windows
全绿、CI 直接红（246 例 fail 1）。现在同时把 `\` 与 `/` 归一化，两种平台的
路径都给出正确答案。

- 教训同 `os.homedir()` 那一类：**跨平台判断不能依赖本机的 `path.sep`**，
  这类缺陷只在另一种平台上暴露，必须让判定函数自身与分隔符无关。
- 测试补充了 5 条路径用例（Windows/POSIX × 安装副本/源码检出 + CI 检出路径）。

## 0.8.27 — 2026-09-30
### 更新模式默认改为 `auto`（自动更新）

**为什么现在才敢改默认**：`auto` 在 0.8.24 之前不可能是安全的默认值——那时更新只把文件写到磁盘、必须重启才生效，用户会处在"浏览器半是新版、宿主半是旧版"的错位状态且毫无提示。0.8.24 补上了宿主半热切换（以及关闭时的 `pendingReload` 提示），自动更新现在才真正落地生效。

- **默认值**：`updateMode` 从 `manual` 改为 **`auto`**（加载时 + 每 6 小时检查并自动应用，随后热切换宿主半）。
  三层优先级不变：**设置页持久化的 `update-mode` 文件 > profile 配置 > 默认值**。
  想保持手动的人不受影响（设置页选一次 `manual` 即持久化），需要彻底关掉可设 `off`。
- **默认值收敛到单一常量 `DEFAULT_UPDATE_MODE`**：`manual` 这个字面量原先散落在
  三处（schema 默认、`/update-check` 响应、auto 开关判断）。改默认时漏掉任何一处
  就会出现"schema 说 auto、实际行为还是 manual"的不一致——第一版改动就是这样漏了
  两个 `|| 'manual'` 兜底。现在改默认只需改一行，并有测试钉住不得回退成字面量。
- **新增防护：拒绝对非安装副本自更新**。实测依据：`selfDir()` 基于
  `import.meta.url`，而 **Node 的 ESM 解析会对符号链接做 realpath**（已实测：经
  symlink 导入时 `import.meta.url` 报的是 realpath）。于是以 `link:`/开发模式安装时
  `selfDir()` 指向**用户的源码仓库**，`auto` 一旦落地就会用 npm 包覆盖源码
  （丢改动、脏工作树）。现在 `applyUpdate` 在目录不在 `node_modules` 下时直接拒绝，
  设置页也会明确提示原因。默认改成 `auto` 正是把这个风险从"手点才触发"放大成
  "自动发生"，所以必须同时补上。
- **修掉一个进程挂起**：`fetchLatestVersion` 的 8s 看门狗定时器没有 `unref`，
  于是任何"挂载后即空闲"的进程都会被它拖住。实测表现：`upload.test.js` 因默认变
  `auto` 而启动更新定时器，该测试的 `effect` 桩不保存 disposer 故定时器无法清理，
  **`npm test` 直接超时 420s**。现在看门狗 `unref`，且所有调用真实 `apply()` 的测试
  必须显式钉住 `updateMode`（有测试强制这一点）。

- **测试**：新增 `test/update-default.test.js`（7 例：常量即默认、schema 用常量而非字面量、
  无 `manual` 硬编码兜底、auto 开关读同一常量、设置页初始态、看门狗 unref、
  所有挂载插件的测试都钉住 updateMode）+ 2 例安装副本判定与拒绝自更新。
  全量 `npm test` **244/244**（6.8s，恢复正常）。
- **验证**：真实沙箱启动后 `/dsh-remote/update-check` 返回
  `updateMode:"auto"` 且 `selfUpdateAllowed:true`；并用同版本源实测 auto 的判定链与落地
  （`auto would update? true` → 文件被替换 → 磁盘版本推进）。

## 0.8.26 — 2026-09-30
### 插件主页 + 实时用量看板（GitHub Pages）；修掉会污染统计的两处缺陷

**Pages 站点**（`https://flymysql.github.io/dsh-remote/`，源目录切到 `/docs`）：
- `docs/index.html` **插件主页**：hero + 实时计数（版本 / 周下载 / star / 日活）、能力卡片、
  20 个 `rw_*` 工具面、界面截图、安装块（含"0.8.24 之前首次升级需重启一次"的提示）、
  以及遥测与隐私表格。
- `docs/stats/index.html` **用量看板**：DAU / WAU / MAU / 累计装机 KPI、逐日日活柱图、
  npm 下载对照图、版本与平台分布。
- 图表是**手写 SVG**：本仓库刻意零构建，为了一个看板引入图表库不划算。

**架构上的硬约束（决定了不能"前端直连云端"）**：
- GitHub Pages 是**完全公开**静态站 ⇒ 统计口令**绝不能进前端**；
- CloudBase 的 HTTP 访问服务**不返回 CORS 头**，浏览器本来也直连不了 `/stats`。
- 因此由 `scripts/snapshot-stats.mjs` 在 CI 里拉数据（口令放 GitHub Secrets），
  写成同源的 `docs/data/{stats,history}.json` 给页面读；`.github/workflows/pages-data.yml`
  每 6 小时刷新一次，且**只在数据真的变化时才 commit**（避免空提交噪声）。

**顺手修掉两个会污染统计的真缺陷**（都是端到端验证时发现的）：
1. **测试会往生产统计灌数据**：`upload.test.js` 调用真实 `apply()`，而 `apply()` 里有
   `void sendHeartbeat(...)` ⇒ 跑一次 `npm test` 就在线上日活表写下假装机
   （实测表现为"一台只跑过 Windows 的机器冒出两个 Linux 装机"）。现在端点可用
   `DSH_REMOTE_HEARTBEAT_URL` 覆盖（仅接受 https），并由 `test/setup-telemetry-off.mjs`
   通过 `--import` 在**任何业务代码加载前**重定向整个测试进程；另加一条断言，
   一旦 URL 指回生产就失败。
2. **延迟发送可能永远发不出去**：启动延迟定时器被 `unref()`，而 await 一个已 unref 的
   定时器不会让事件循环保活 ⇒ 进程若无其他 pending 句柄会**直接退出**，心跳一次都发不出
   （CI 每轮必现，本地因其它测试占着句柄而侥幸变绿）。延迟的目的是让发送成功，就必须留住进程。

**看板刻意"暴露"而不是隐藏的数据质量问题**：
- npm 的零值日画成灰色并标注为**上报缺口**（对照包零值日完全一致 ⇒ 管线缺口，非真实零使用）；
- 今天的柱**压暗**表示"未完整"，且 DAU 卡片显示的是**最近一个完整日**，避免把半天读成暴跌；
- 页面明确写出**版本覆盖偏差**（只有升级到含心跳版本的安装会上报 ⇒ 这些数字是下限，不是全部用户）。

- **测试**：`npm test` 236/236；`node check.mjs` 通过。

## 0.8.25 — 2026-09-30
### 安装心跳：可测的真实日活（去重装机 / 在跑版本 / 平台分布）

**背景**：到 0.8.24 为止，"有多少人在用"只能靠代理指标，而且都不成立——
npm 下载量由**发版**驱动（活跃版本占近周 1955/2078、旧版本地板 ≤21），且日粒度存在
**上报缺口**（dsh-remote 2026-09 的零值日为 09-03/07/08/15/29/30；用 dsh-better-sidebar
与 dsh-vision-router 对照，**零值日完全相同** ⇒ 是 npm 管线缺口，不是真实零使用）；
GitHub clone 里混着 CI 与爬虫。这些都无法回答"多少人真的在用、用的哪一版、在哪个平台"。

- **新增每次启动一次的匿名心跳**（同安装最少间隔 6 小时），落库到 CloudBase：
  `dsh_remote_hb_daily`（`_id = day:idHash`，每天每装机一条）+ `dsh_remote_hb_install`
  （`_id = idHash`，装机量/留存）。**日活 = 当天文档数**，靠确定性 `_id` 天然幂等去重，
  不用唯一索引以避免竞态。
- **隐私边界（硬约束，写进 `lib/telemetry.js` 顶部注释与 README）**：
  上报字段严格白名单 `{idHash, version, platform, arch, node}`；`idHash` 是
  `HMAC-SHA256('dsh-remote/telemetry/v1', installId)[:32]`，**原始 installId 不离开本机**，
  服务端无法与其他数据交叉关联。本插件能拿到 SSH 主机/路径/机器列表，这些**一律不上报**。
  测试里有一条断言专门守"请求体不得包含原始 installId"。
- **身份存放位置是刻意的**：`<DSH_HOME>/.dsh-remote-install-id`（**不是**插件目录）。
  插件目录每次 pnpm 重装都被覆盖，放那里会让同一台机器每次升级都换身份，
  把 1 个用户算成 N 个。进程内缓存**按身份文件路径分键**（同一进程出现第二个
  DSH_HOME 时不会串号）——这条是测试抓出来的真 bug。
- **心跳是尽力而为的旁路**：`void sendHeartbeat(...)`，不 await、不阻塞加载、
  失败静默；失败时**回滚节流**，避免一次网络抖动让该身份静默 6 小时，
  把"网络不可达"错记成"用户当天没来"。
- **避开启动高峰**：首帧 fetch 会因 DSH 启动期并发初始化被饿死
  （实测 5s 超时下稳定 `This operation was aborted`，只剩 250~520ms 的端点却发不出去），
  故超时放宽到 15s 且首次发送延迟 3s —— 延迟是为了**让它成功**，不是为了让人等。
- **新增 `scripts/stats.mjs`**：一条命令读出「逐日日活 + 累计装机 + 版本分布 + 平台分布」，
  并在输出里直接写明口径提醒（只有装了含心跳版本的安装会上报 ⇒ 首发后前几周
  日活会被系统性低估，应配合 npm/GitHub 做总量校准）。
- **配置**：无开关，默认开启（按作者要求）。`updateAutoReload` 等既有配置不变。

- **测试**：新增 `test/telemetry.test.js`（10 例：身份跨进程稳定/坏文件自愈/伪名不等于原始 id/
  两安装伪名不同/字段白名单/失败静默且可重试/节流/启动延迟）。全量 `npm test` 234/234。
  **真机端到端**：隔离沙箱启动真实 DSH → 云端出现该装机的行，且
  `HMAC(salt, 本地 id)` 与云端 `idHash` **逐字节吻合**（证明上限就是伪名）。

## 0.8.24 — 2026-09-30
### 更新落地即生效：宿主半在线热切换 + 原子落盘 + 「已应用 vs 已加载」版本区分

**背景**：`auto`/手动更新此前只把新文件写到磁盘，宿主半（`lib/index.js`：`rw_*` 工具、
`/dsh-remote/*` 路由、SSH 池）要等下次启动 Harness 才生效 —— 而浏览器半（`lib/client.js`）
会被 DSH 的 `client-hmr` 自动热替换。于是更新后 UI 是新版、工具还是旧版，两者长期错位。

- **宿主半在线热切换（新增 `POST /dsh-remote/update-reload`，更新后默认自动执行）**：
  `lib/update.js` 的 `reloadSelf()` 先清掉本包自身模块的 Node 缓存
  （ESM `loadCache` + CJS `require.cache`），再 `_dispose()` 我们自己的 loader entry
  （工具、路由、SSH 池随 fiber 一起回收），最后 `init()` 重新 import 磁盘上的新代码。
  - **为什么必须自己清缓存**：ESM 按 URL 缓存模块，只用 `_dispose()+init()` 会拿到**旧模块对象**，
    看起来"热更新成功"实际一行没换。已用真实 cordis Loader 的进程内 E2E 证明
    （`scripts/hotswap-e2e.mjs`，9/9：改写磁盘模块 → 切换 → 运行中的代码确实变成新版本）。
  - **Node 24 细节**：`loader.internal.loadCache` 是 `LoadCache extends SafeMap`，
    `instanceof Map` 为 **false**，但 `Map.prototype.has/delete.call(loadCache, url)` 实测有效
    （已实证），故用显式 `Map.prototype` 调用而不是 `loadCache.delete()`。
  - **失败不致命**：切到坏模块会像启动失败一样**响亮报错**并保持进程存活；此时旧代码已 dispose，
    需修好文件后重启（与"boot 到坏文件"同样的结局，不会静默跑半个插件）。
- **原子落盘**：`applyUpdate` 从 `copyFileSync` 改为**临时文件 + `rename`**。
  这不是洁癖 —— client 半每 500ms 被 `dsh-client-hmr` stat-poll 并按**内容哈希**重算 rev，
  一次撕裂写会被当场 re-hash 并推给浏览器；且写一半的 `lib/index.js` 会让下次启动直接崩。
  另：**逐文件跳过字节相同的文件**，所以重复 apply 同一版本不再无谓搅动 mtime。
- **修正 `auto` 模式会反复重下同一个包**：`currentVersion` 原先在定时器闭包外只取一次，
  成功更新后它仍停在旧版 ⇒ 每个 `updateCheckIntervalMs` 都重新下载并覆盖写一遍全部 lib 文件。
  改为每轮取「磁盘版本 / 已加载版本」中较新者。
- **`loaded` vs `disk` 版本区分**：新增 `LOADED_VERSION`（import 时快照）与 `diskVersion()`。
  `/dsh-remote/update-check` 现在返回 `loaded` / `disk` / `pendingReload`，
  `current` 保持为**运行中**版本（UI 兼容）。`readVersion()` 读的是磁盘，更新后它立刻显示新版，
  此前会让设置页在成功后仍报"有新版本"。
- **修正 `/dsh-remote/update-apply` 的 `from` 字段**：原先在 `applyUpdate()` **之后**取版本，
  于是 `from === to`（永远显示 `0.8.24 → 0.8.24`）。现在 apply 前取。
- **新增配置 `updateAutoReload`（默认 `true`）**：设为 `false` 时只落盘不热切，
  由 `pendingReload` 提示用户重启。
- **UI**：更新成功后延迟 2s 再复查（宿主半约 300ms 后才切换，立即复查会问到旧 fiber 而误报"仍有新版本"）；
  新增 `pendingReload` 提示条；确认框与成功文案改为"在线热切换（不重启 Harness）"。

- **测试**：新增 `test/update.test.js`（15 例：tarball 安装/版本不匹配拒绝/失败不落地/
  原子写/幂等跳过/缓存清理/entry 重挂/失败降级）+ `scripts/hotswap-e2e.mjs`（真实 Loader 端到端）。
  全量 `npm test` 224/224。

## 0.8.23 — 2026-09-28
### 性能修复：远程路径自动补全逐字符卡顿（issue #41，PR #42 by @GDWhisper）+ 机器身份硬化

**issue #41 —— 在工作目录选择器里输入远程路径，每敲一个字符都重连一次 SSH**

- **现象**：远程 tab 的路径输入框里补全每敲一个字符卡 0.5–2 秒，打字快了请求还会排队、
  越打越慢；与目录条目多少关系不大，链路稍有延迟就非常明显。
- **根因**：输入时每敲一个字符都会 `POST /dsh-remote/current`，而该路由会经
  `applyActiveMachine → pool.setTarget` **无条件关闭 SSH 连接**并清空平台检测缓存
  （`setTarget` 里 `this.close()` 是唯一的收尾分支）。于是每次按键的真实成本是
  「重连 + 重新探测平台 + 重列同一目录」，而不是单纯查目录。
- **修复（PR #42，@GDWhisper）**：三层，缺一不可。
  1. **`SshPool.setTarget` 目标未变即空操作**：不再关闭活连接、不再清平台缓存。
     调用方若因共享 config 已被就地改写而无法与自身比较，可传入**改动前的快照**
     作为 diff 基线（`previous` 参数）—— 这是"切换机器必须断开旧连接"（issue #25
     的错主机隐患）得以保留的关键。
  2. **`setCurrent` 幂等**：同一台机器且已生效时，不重写注册表、不重读凭据、不重设池。
     指纹在 `applyActiveMachine` 内部维护，因此开机恢复、`rw_connect save:true`、
     `POST /current` 三条路径都不会漂移。
  3. **选择器客户端缓存**：`POST /current` 只在**切换机器**时发（`ensureCurrent`，
     并发调用共享同一个 in-flight promise，失败则 reject 而不是污染缓存）；
     目录列表按 `(机器, 目录)` 做 30s TTL 缓存 + 同键并发合并（`fetchDirList`）；
     过期的补全响应按序号丢弃，不会覆盖新输入；重新打开选择器整体重置。
- **实测（真机 9.134.186.191:36000，真实 SSH/SFTP + 从 `lib/client.js` 提取的真实
  选择器逻辑，非 mock）**：预热后**单字符补全 1099ms → 31ms**（**35 倍**），
  每字符主机请求 **2 → 0**；重打同一路径 1146ms → 31ms、0 次请求。首次按键
  （必然冷拨号）仍约 1.1s，之后同一目录内连续输入基本秒出。
- **顺手修掉的两个正确性缺陷（同一 PR 自审）**：切换机器时 `applyMachine` 会**就地
  改写共享 config**（`pool.config` 就是这个 config），于是与自身比较恒等、空操作恒成立、
  机器切换后仍复用旧 SSH 客户端（错主机）；映射改为显式传改动前快照。另外
  `invalidate()` 现在与 `close()` 一样触发 `onCloseHook`，避免转发管理器挂在已死客户端
  上的 `close → stopAll()` 监听器把重新挂到新客户端的转发拆掉。
- **机器身份硬化（0.8.23 补丁，合并后追加）**：PR #42 删掉了**每次按键**的
  `POST /current`，而那正是「让 active pool 钉在选择器机器上」的机制；配合新的客户端
  缓存，**缓存命中的重打字是零主机请求**，于是 commit 前没有任何东西重新应用选择器
  机器，而 `/mirror` 不携带机器身份 ⇒ 会用**当时 active 的机器**建镜像。`/ls` 的
  identity 回显挡不住这一点：缓存按 machine id 键控，命中时不校验任何东西。
  真机复现：选择器显示 A 的目录树，外部「设为当前」切到 B 后提交，镜像 identity
  变成 B。pre-0.8.23 因 commit 前总会重发 `/current` 而偶然掩盖。修法：`/mirror` 与
  `/home` 接受**可选 `machineId`** 命名调用方所展示的机器，host 在**目录探测之前**
  重新断言该机器；**未知 id 返回 404 拒绝**（静默回退到 active 本身就是危险）；
  缺省 id 保持原语义，老客户端与设置页的 workspace 流程完全不受影响。
  新增 `test/mirror-machine-identity.test.js`（4 种路由层顺序 + 客户端调用形状）。

## 0.8.22 — 2026-09-23
### 新功能：远程会话里的 `@` 文件补全（issue #39）+ `~/.ssh/config` 别名实时解析（issue #38）

**issue #39 —— 在 dsh 中使用 `@` 无法检索到远程目录中的文件**

- **现象**：本地工作区里输入 `@` 会列出目录下的文件；用插件选了**远程**工作区后，
  `@` 什么都搜不到。
- **根因**：harness 的 `@` 候选来自 `ctx.fileReferences`，其唯一随包提供的 provider
  （`@deepseek-ai/dsh-file-reference-local`）索引的是**该 agent 会话 cwd 的本地文件系统**。
  而远程会话的 cwd 是**本地镜像目录** —— `ensureMirror()` 只创建目录和
  `.dsh-remote-meta.json`，**内容要等用户 `rw_sync` 才出现**（实测目录里除 meta 外为空），
  于是 `@` 列出 0 项。seam 的官方文档恰好点名了这个缺口：
  "other namespaces (remote or virtual filesystems) need a provider whose discovery
  matches the effective tools"。
- **修复**：新增 `lib/file-reference.js`。`ctx.fileReferences` 是单属主服务，不能再挂一个
  provider，因此**包装 `fileReferences.list`**：agent 的 cwd 落在某个镜像里 → 改从**远端**
  经 SFTP 列目录/建索引；**其余调用一律原样委派**给原实现（本地会话完全不受影响）。
- **语义与本地一致**：候选是**相对远程工作区根**的路径（`@src/main.c`），目录逐级下钻；
  无斜杠的查询在整棵远端树上模糊匹配（排序与本地 provider 同源）；隐藏项只有在查询以 `.`
  开头时出现；`.git`/`node_modules` 等默认跳过；`..` 段永远不能逃出工作区根。
- **成本控制**：条目上限 3000、目录上限 300、墙钟预算 4s、索引缓存 10s
  （过期时旧索引先答、新遍历在背后重建）、失败的远端在 30s 内**熔断**直接回退本地镜像 ——
  否则一个连不上的主机能让每次按键都等一次 SSH 超时。
- **口径对齐**：`rw_*` 工具现在接受**工作区相对路径**（新增 `resolveRemoteArg`，绝对路径
  行为不变），所以 `@` 提示出的相对路径可以直接喂给 `rw_read_file`；系统提示的
  `## Remote workspace` 段落也明确写了「`@path` 是相对**远端**根的路径、harness 内置
  read 工具只看得到本地镜像」。
- **实测（真机，非 mock）**：`scripts/integration-real.mjs` 新增第 18 节，对
  `jimmycppliu@9.134.186.191:36000` 的真机 + 真 SFTP 断言：`@` 列出的是**远端**条目
  （工作区根 + 下钻 + 模糊查询都命中远端真实文件）、候选是相对路径、本地会话仍拿到原
  provider 的答案、dispose 后 `fileReferences.list` 被还原。**56 项通过 / 0 失败**
  （唯一 skip 项是本机 `/root` 无权限读取属环境所致，已改成跳过而非误报失败）。

**issue #38 —— 支持从 `~/.ssh/config` 解析读取配置（插件自己不存副本）**

- **诉求**：像 VSCode Remote-SSH 那样把 `~/.ssh/config` 当**唯一事实来源**；插件只做解析，
  不再自己复制一份配置。
- **实现**：机器可以按**别名**保存（`useSshConfig: true`，`host` 就是 `Host` 名字）。
  注册表里**不存** HostName/用户/端口/私钥/跳板机 —— 每次连接**实时解析**，改
  `~/.ssh/config` 立刻生效，不需要重新导入（配置文本 memo 2s，避免一次请求里多台机器
  反复读盘）。设置页「从 ~/.ssh/config 导入」里点别名即按别名保存，另有「复制字段」
  按钮保留旧的"填表单"路径；机器行/表单会显示 **别名 → 解析到 user@host:port**。
- **OpenSSH 语义**（不是"读取几个字段"那么简单，全部有单测）：
  `Host a b` 多别名、`*`/`?` 通配、`!` 取反、`Include`（通配展开、相对路径按 ssh_config(5)
  先相对 `~/.ssh`、含深度与环检测）、行尾 `\` 续行、参数名/主机名大小写不敏感、引号值，
  以及最容易被忽略的一条：**ssh_config(5) 的"首个取值优先"是跨 block 的**（后面的
  `Host x` 不会覆盖前面已设过的参数；`Host *` 放在文件开头会赢得它设的参数）。
- **跳板机**：`ProxyJump` 的**单跳**会映射到插件的 `proxy`，并**递归解析跳板机自己的
  配置**（host/user/port/IdentityFile）。多跳链、`ProxyCommand` 插件无法照做 ——
  于是**显式告警**（设置页黄字 + `rw_connect` 返回文本 + 服务端 logger），绝不静默降级。
- **不跨机器串味**：镜像 meta 记录创建时的别名（`alias`），`machineRecordFor` 先按别名、
  再按**解析后的身份**（host/port/user）匹配 —— 于是别名的主机名/端口在
  `~/.ssh/config` 里改过之后，老镜像仍然能找回自己的机器与凭据。
- **默认关闭**：没有 `useSshConfig` 的机器行为**完全不变**（单测断言：同名 `build` 在未开
  别名时仍然连 `build:22`，不会被 `~/.ssh/config` 偷偷改道）。
- **实测**：新增 `test/sshconfig-alias.test.js`（25 项）。其中最关键的一条复现了 issue 的
  完整工作流：把 `HOME` 指向带 `~/.ssh/config` 的临时目录 → 保存别名机器 → **改写
  配置文件** → 同一条 `/dsh-remote/machines` 响应里的解析结果变成新主机/新用户/新端口，
  而 `machines.json` **一个字节都没动**（断言里不含 `127.0.0.1`/`mmdev`）。另外用真实
  `~/.ssh/config` 跑了一次解析：`9.134.186.191` → `jimmycppliu@…:36000` +
  `IdentityFile ~/.ssh/id_rsa` —— 与"只有 id_rsa 能过 ssh2 认证"的实测结论一致。

**其它**

- `scripts/integration-real.mjs`：支持 `DSH_IT_KEY`（用私钥跑真机集成；本次实测发现
  9.134.186.191 对 ssh2 **只认 id_rsa，不认 id_ed25519**）；启动前把机器写进隔离
  registry（否则会话绑定的池拿不到凭据）；收集插件 logger 警告；修正一个**早就失效**的
  断言（系统提示段落是会话级的，之前用 `text()` 无参调用恒为空 → 现在用真实镜像 cwd
  断言，并补上"本地会话不该有远程段落"）；`/root` 不可读时 sync 断言改为 skip 而非误报。
- 测试：`npm test` **179 项全绿**（原 128 + file-reference 26 + sshconfig-alias 25）；
  `node check.mjs` 通过。

## 0.8.21 — 2026-09-18
### 修复：主色按钮/分段页签的文字用了「填充 token」，导致对比度不足甚至不可见

**现象**：0.8.20 的分段页签（本机/远程）与主按钮，文字发灰、糊在黑底上；禁用的主按钮几乎看不清字。

- **根因**：0.8.20 把 `--dsw-alias-button-contrast-fill` 当成了"亮底上的文字色"。它是一个
  **填充（fill）token** —— 宿主自己拿它做 `background`，而非前景色。宿主主按钮的正确配对是：

  ```css
  ._primary { background: var(--dsw-alias-button-primary-fill);
              color:      var(--dsw-alias-label-primary-foreground) }
  ```

- **实测对比度**（浅色主题，浏览器内实测）：

  | 配对 | 背景 | 文字 | 对比度 |
  |---|---|---|---|
  | 0.8.20（错误） | `#0f1115` | `#61666b` | **3.26:1** ❌ |
  | 0.8.21（修复） | `#0f1115` | `#ffffff` | **18.90:1** ✅ |

  分段页签这种**正常尺寸的文字需要 ≥4.5:1**，3.26:1 明显不达标。
  更糟的是 `.dsh-rw-btn:disabled{opacity:.45}` 会把整颗按钮一起压淡：文字 `#61666b`
  与底色 `#0f1115` 一起被冲淡成 `#B8BABC` on `#939495`，只剩 **1.56:1** —— 基本读不出字。
  深色主题下两个 token 同为 `#f9fafb`，等于**白底白字，完全不可见**。

- **修复**：文字改用 `--dsw-alias-label-primary-foreground`（宿主的官方配对），两处：
  `T.onPrimary` 与 `.dsh-rw-tab.is-active` 的 `color`。

- **修复（禁用态）**：填充型主色按钮**禁用时保持纯黑实底**，不再整颗压淡。原来的
  `.dsh-rw-btn:disabled{opacity:.45}` 会让近黑的主色底褪成灰 `#939495`，白色文字再叠上去
  只剩 3:1。现改为：

  ```css
  .dsh-rw-btn:disabled{cursor:not-allowed}
  .dsh-rw-btn:disabled:not(.dsh-rw-primary){opacity:.45}   /* 次要按钮仍然淡化 */
  ```

  实测：主色按钮 **启用/禁用均为 `#0f1115` 纯黑底 + 白字 = 18.90:1**；禁用态由
  `cursor:not-allowed` 表达。次要按钮的淡化行为不变。

- **回归闸门**：`check.mjs` 新增第 6 条静态检查 `theme-token lint` —— 禁止把任何
  `--dsw-alias-*-fill` 用作文字色（`color:` / `onPrimary:`）。用 0.8.20 的代码验证该规则会
  命中 **2 处**并拦下发布；修复后为 0。

**验证**：`npm test` 128/128；`node check.mjs`（含新 lint）通过；隔离实例（独立 `DSH_HOME`，
端口 7391）装入修复后的 bundle，浏览器内用 CDP 对**实际下发的 CSS** 建按钮实测：主色按钮
启用/禁用都比对 18.90:1 且为纯黑底，并设「禁用次要按钮仍为 0.45」的对照样本来确认规则集
真的生效（避免注入失败导致的假阳性）。

## 0.8.20 — 2026-09-17
### 界面与操作：主题跟随、主按钮、键盘与内联对话框

- 设置页：机器行 hover / 状态胶囊（当前、密码、钥匙串、跳板）替代 emoji 堆叠；标签列加宽；**保存 / 设为当前 / 添加转发 / 立即更新** 使用主色按钮。
- 端口转发与审计日志可折叠；审计增加「刷新日志」，默认收起减少一屏噪音。
- 工作区选择器：分段式 本机/远程 tab；路径框 **Enter** 确认、**Esc** 关闭、**Ctrl/⌘+Enter** 设为工作区；列表 hover；主操作高亮。
- 远程文件树：新建目录 / 重命名改为主题内联对话框（不再 `window.prompt`）；右键菜单跟随 light/dark token。
- 文件 tab：编辑器文字色跟主题（不再写死深色 `#e4e4e7`）；未保存标记；**Ctrl/⌘+S** 保存、**Esc** 取消。
- 注入 `.dsh-rw-*` 焦点/hover CSS（无 `document` 的测试环境自动跳过）。hover 用中性半透明灰而不是
  `--dsw-alias-interactive-bg-hover`：宿主该 token 只有 6% 浓度，在设置页背景上几乎看不见；
  主按钮 hover 用 `opacity`，因为宿主的 primary fill 在浅色主题下本就接近纯黑，`brightness` 无效。

**验证**：`npm test`；另起一个 DSH web 实例（独立 `DSH_HOME`，端口 7391）安装 0.8.20 tarball 实测：
插件路由 200、设置页机器行/胶囊/折叠区、选择器分段 tab 与 Enter/Esc 均正常。

## 0.8.19 — 2026-09-17
### 侧栏文件接口按会话绑定机器（Desktop 多机阻断项）

- `/dsh-remote/ls`、`/read`、`/write`、`/fs` 接受 `sessionId`（或 `local=` 镜像路径），走与 `rw_*` 相同的 mirror binding；本地会话返回 403，不再落到「当前机器」连接池。
- 工作区选择器仍不带 `sessionId`，继续使用当前机器（设为当前后再浏览）。
- 客户端 explorer / 文件 tab / 原生右侧栏都会把 `sessionId` 附在请求上；保存使用 `expectedMtime` 乐观锁。
- 大文件预览改为 SFTP `readPartial` 范围读，不再整文件 `fastGet` 到可预测的临时路径。
- 同步默认 `depth=8` / `maxFiles=2000`，结果带明确 `TRUNCATED`；POSIX 远端 `rw_search` 优先 `rg`/`grep -R`，失败再 SFTP walk。
- 拆出 `lib/pool.js`、`lib/routes-fs.js`、`lib/remote-fs.js`；host-key TOFU 守卫进 `lib/hostkey.js`。
- 文档：中英文 README / `package.json` 工具数（20）/ `PUBLISH.md` 对齐当前功能。

**验证**：`npm test`；新增 session-fs / desktop-fs / remote-fs 回归。Desktop 完整 GUI 仍标实验性，但侧栏选机阻断项已修。

## 0.8.18 — 2026-09-16
### 变更：解除 dsh-better-sidebar 硬绑定

- README 首图换成由 `docs/cover.html` 渲染的 1280×640 产品封面。
- 从 `dependencies` 删除 `dsh-better-sidebar`。
- bundle patch 不再自动插入 `dsh-remote-sidebar`；安装 `dsh-remote` 现在只挂载
  `dsh-remote` 自身，避免侧边栏版本/API 变化拖垮整个插件树。
- 保留可选集成：用户单独安装 `dsh-better-sidebar` 后，client 仍会动态发现
  `betterSidebar` service 并注册远程文件浏览/编辑 tab。
- 官方 Desktop 的原生右侧栏集成不受影响；不安装 sidebar 时，`rw_*` 工具、设置页、
  同步、审计日志与端口转发均照常工作。
- README 更新为显式的双插件安装方式，并补回归测试确保 bundle 不再硬挂 sidebar。

## 0.8.17 — 2026-09-16
### 文档：README 截图改用仓库内相对路径（PR #33）

- README 截图不再走 jsDelivr CDN，改为**仓库内相对路径**（`docs/cover.png`、`docs/*.png`），
  这样 GitHub 才能把它选为 [dsh-plugin topic](https://github.com/topics/dsh-plugin)
  的卡片图；新增 1280×640 的 `docs/cover.png`（工作区选择器裁剪）作为 README 首图。

### 修复：Windows 上远程工作区路径被按盘符根解析 → `D:\home\...` ENOENT（issue #32）

**现象**（仅 Windows 触发）：连接 Linux 远端、选定远程工作区（如 `/home/os/IsaacLab`）后，
锚点与 `.dsh-remote-meta.json` 都正常，但打开该工作区立刻报：

```
cannot resolve target "D:\home\os\IsaacLab": ENOENT: no such file or directory,
realpath 'D:\home\os\IsaacLab'
```

聊天里的 `rw_*` 工具一切正常（走 SSH），只有侧边栏文件面板受影响。

- **根因**：侧边栏的**目录展开集合（`expanded`）是按会话共享的**，内核自带的本地文件树
  会把其中每一项当作**本地目录**，经 `/sidebar/api fs.tree` 交给
  `dsh-better-sidebar` 的 `path-security` 做本地 `fs.realpath()` 与工作区围栏校验。
  远程树此前通过同一个 `onToggleDir` 记录展开状态，于是**远端路径 `/home/...` 被写进了
  这个共享集合**。在 win32 上 `/home/...` 被 Node 判定为“绝对路径”（相对当前盘符），
  于是被补全成 `D:\home\os\IsaacLab` 而真实不存在 → ENOENT。
  macOS/Linux 上 `/home/...` 本身就是合法本地路径，所以该缺陷只在 Windows 暴露。
- **修复（治本）**：远程树的展开状态改为**由它自己持有**并持久化在**该 tab 的 `meta`**
  （`remoteExpanded`）里，绝不再写进会话共享集合。外观与交互不变。
- **修复（照顾已受影响用户）**：那个共享集合是**持久化在 localStorage 的**
  （`dsh-sidebar:v1:<sessionId>`），不清就一直失败。因此插件激活时先做一次**幂等迁移**，
  在本地文件树读取之前清掉其中的远端残留；tab 侧也会在解析出远程根目录后兜底再清一次。
- **删除范围刻意收窄**：只删“在本机不可能成为合法本地路径”的条目 —— 即 Windows 上的
  POSIX 绝对路径（`/home/...`）。真实 Windows 路径（`C:\...`、`D:\...`）与**本地镜像路径**
  （`$DSH_HOME/remote-workspaces/...`）一律保留；非 Windows 宿主不做这项广泛清理
  （那里的 `/home/...` 本身合法），只按当前远程根目录范围清理。
  面板几何、已开 tab、tab meta、底部面板等其余状态均原样保留。

**验证**：`npm test` 117/117（client-lifecycle 新增 3 例：共享集合不再被当作树状态 /
Windows 全量清扫 / 启动期迁移；并断言非 Windows 不误删、无关键与不可解析值保持原样）；
`check.mjs` 通过。真机（隔离 profile + 新端口）实测：注入污染状态后刷新，
远程路径的 `fs.tree` 请求由 **2 次（均 400）降为 0**，持久化集合被清空，
正常加载与本地会话无回归。

## 0.8.16 — 2026-09-15
### 新增（实验性）：官方 Desktop 传输 + 原生右栏远程文件（PR #31），并就评审发现加固 4 处

**PR #31（@dahaipeng）—— 官方 DeepSeek Harness Desktop 兼容路径**

官方 Desktop 组合会禁用旧的 `webServer` / `webRuntime` row，而 0.8.15 的硬
`webServer` 注入 + 内置旧侧栏会让该组合起不来。本版加一条兼容路径（**实验性**，
不含新监听端口、不代理、不伪造 WebServer 服务、不改核心）：

- Web 传输改为**响应式/可选**：`inject` 从 `['tools','systemPrompt','webServer']`
  收敛为 `['tools','systemPrompt']`，两种 UI 传输在 `registerHttpTransports()` 里
  各自 `ctx.inject` 挂载。服务晚到也能注册上（已用真 cordis 实测：插件先 apply、
  `webServer` 后提供，25 条路由全部注册）。
- 新增 Connection Fetch 路由（`lib/http-transport.js`），把同一批有界 JSON
  handler 同时挂到 `/api/dsh-remote/*`，供无端口的 `dsh-app:` carrier 使用；
  旧 `/dsh-remote/*` 路由原样保留。鉴权仍归 carrier 负责。
- 派发**之前**强制 1 MiB 请求体上限（超限回 413，绝不退化成空对象触发默认动作）；
  跨 IPC chunk 传一个整体 buffer，避免 UTF-8 被切断。路由前缀在发送前选定，
  **不重试** POST。
- 核心 Web-server row 被**显式禁用**时（官方 Desktop 组合），内置
  `dsh-better-sidebar` row 保持禁用；独立侧栏 / 顺序无关的去重守卫照旧保留。
- 新增原生 `sidebarRightTabs` / `sidebar.right.pane.tab` 注册，复用现有远程
  资源管理器与文件编辑器，并给远程文件独立的、按会话隔离的
  `dsh-resource://dsh-remote/<sessionId>/<path>` 地址（不再把远程路径当本地
  Files 路径）。
- 回归测试 + 中英文文档。

**评审后加固（对 Web 行为零改变，113/113 通过）**

- `connectionRoute()` 删掉 `route.kind === 'exact'` 要求。`kind`
  （`WebRouteKind`）是 `dsh-host-webserver` 的概念；Connection 的
  `ConnectionFetchRoute` **没有**这个字段，真实的 `assertFetchRoute()` 只校验
  路径形状与 methods。要求一个 API 从未定义的字段，会让将来漏写 `kind` 的路由
  直接抛错。已对真实 `dsh-client-connection` 0.1.5-rc.2 registry 实测。
- Connection Fetch 路由改为**逐个注册**。原单个 `.map()` 在遇到第一条坏路由时
  会中断，**静默丢掉其后所有路由**，同时泄漏前面已注册路由的 disposer；而这段
  代码跑在 `ctx.inject` 子 fiber 里，loader 只 log 不 rethrow，父插件仍是 ACTIVE，
  所以这种「部分注册」完全不可见。现在部分失败会经 `console.warn` 报出来。
- CI 语法检查改为 glob `lib/*.js`，不再用手工清单——原清单**已漏 4 个文件**
  （`binding.js`、`registry.js`、`update.js` 以及本次的 `http-transport.js`），
  新文件里的语法错误可以一路进 main。
- 补 `@deepseek-ai/dsh-client-connection` 为 optional peer，并把
  `@deepseek-ai/dsh-host-webserver` 的 peer 标为 optional：Desktop 组合会禁用
  该 row，插件已不再硬依赖它。

**仍是发布闸门（未在本版解决，见 README 兼容性说明）**

- 原生右栏的文件打开/编辑/同步端到端验收（当前原生 slot/resource/生命周期测试
  用的是组件替身）。
- **侧栏文件操作绑定到「本会话的那台机器」**，并测两台不同主机的并发会话。
  现有 `/ls`、`/read`、`/write` 等仍走 active-machine 池，**仅靠按会话隔离的
  资源地址并不能修好这个后端行为** —— 这是多机场景的发布阻断项。
- 在受支持的 Web 版本上跑完整旧 Web UI 回归。
- 非 macOS 远端/宿主，以及失败/取消的交互。

> 版本号与 npm 发布仅代表代码状态：**Desktop 支持仍属实验性**，不构成本版本
> 对多机 Desktop 生产可用的承诺。

## 0.8.15 — 2026-09-12
### 修复：连接失败永远只显示空 HTTP 400（issue #30）+ 依赖改为 dsh-better-sidebar 0.18（issue #29）

**issue #30 —— 失败路径自己先崩了，真正的错误永远发不出去**

- **根因 1（主因）**：`/dsh-remote/test-connect` 与 `/dsh-remote/connect` 的
  `const body/payload = JSON.parse(...)` 声明在 `try` 块**内部**，而 `catch` 里又读了
  它 —— `try` 内的 `const` 在 `catch` 中不可见，所以只要连接失败，`catch` 自己先抛
  `ReferenceError: body is not defined`，本该发出的
  `{ok:false, error:"认证失败 / 端口不通 / …"}` 永远发不出去；harness 的
  `dsh-host-webserver` 对 rejected handler 统一回空 body 的 400，前端只能显示
  「HTTP 400」。密码错误、缺凭据、DNS 失败、非法 JSON 全都长一个样。
  修复：`body`/`payload` 提到 `try` 之前用 `let` 声明并初始化为 `{}`，两个路由的
  handler 现在**永不 reject**（test-connect → 200 + `{ok:false,error}`；
  connect → 500 + 同结构；请求体非法 → 400 + 同结构，新增 `parseJsonObject()`）。
- **根因 2**：`POST /dsh-remote/machines` 丢弃了 `saveSecret()` 的返回值 ——
  Windows 上 DPAPI 脚本缺 `Add-Type -AssemblyName System.Security`
  （PowerShell 5.1 不预加载），`ProtectedData` 直接「找不到类型」，密码被静默丢掉，
  只留下 `credentialBackend:"windows"` 的空壳，之后每次连接必然失败。
  修复：`credential.js` 两个 DPAPI 脚本都补上 `Add-Type`；新增
  `persistPassword()` 统一凭据落盘决策 —— 密钥库失败时**回退明文**（`credentialBackend`
  改回 `plain`）、经 `warning`/`warningDetail` 回传，设置页用
  `settings.secretStoreFailed` 明确告知，不再静默保存一台没有凭据的机器。
  诊断文本会剥离密码（`execFile` 的 error message 含完整命令行 argv）。
- **验证**：新增 `test/route-errors.test.js`（10 个用例）直接驱动真实注册的路由
  handler：失败探测 → 200 + JSON + 命中主机名、非法 JSON → 200/400 + JSON、
  明文保存 → 落盘且有 `passwordSet` 且不回显密码、`persistPassword` 四条分支
  （失败回退 / 成功不入库 / 抛出时脱敏 / plain 不碰密钥库）。
  该文件在修复前 4/10 失败（正是 ReferenceError 路径），修复后全绿；
  全量 `npm test` 97/97、`node --check` + `check.mjs` OK、
  `npm ci --legacy-peer-deps` 用新 lockfile 可用。

**issue #29 —— 依赖范围把自己锁在了会崩的旧版侧边栏上**

- `@deepseek-ai/dsh-settings` 在 0.1.2-alpha.2 起移除了 `settingsNamespace` 导出
  （改为私有的 `parseSettingsNamespace`），而 `dsh-better-sidebar` 直到 0.18.0
  才适配：0.14.0 ~ 0.17.1 的 `lib/index.js` 仍然
  `import { SettingsConflictError, settingsNamespace } from "@deepseek-ai/dsh-settings"`，
  静态导入失败 → 整个插件树加载失败。dsh-remote 却把范围写成 `^0.14.0`
  （只允许 <0.15.0），装不上已修复的版本。
- **修复**：`dsh-better-sidebar` 依赖改为 `^0.18.1`（与 dsh-remote 自身
  `^0.1.2-rc.1` 的 harness peer 线一致），并同步 `package-lock.json`。
  集成面已核对 0.18.1 未变：服务名仍是 `ctx.provide('betterSidebar')`，
  `registerTab` / `openTab(seed, scope)` / `getSnapshot` / `subscribeState`、
  `single` / `dedupeKey` 语义一致，`dsh.bundle.patch` 与 client 入口名不变。
  （在 dsh 0.1.5-rc.1+ 上可再评估 0.19.x。）
- **⚠ 兼容性变化（新端口隔离实例实测）**：因为 0.18.x 会
  `import { SessionLogOffset } from "@deepseek-ai/dsh-session"`（该导出从 dsh 0.1.2-rc.1 才有），
  **0.8.15 起要求 `dsh ≥ 0.1.2-rc.1`**。实测四组组合：
  | harness | 插件 | 结果 |
  |---|---|---|
  | 0.1.2-rc.1 | dsh-remote 0.8.15 + sidebar 0.18.1 | ✅ 启动，0 加载错误，路由全部正常 |
  | 0.1.0-rc.8 | dsh-remote 0.8.14 + sidebar 0.14.0（改动前基线） | ✅ 启动 |
  | 0.1.0-rc.8 | dsh-remote 0.8.15 + sidebar 0.18.1 | ❌ 启动失败（整个插件树，dsh 起不来） |
  | 0.1.0-rc.8 | dsh-remote 0.8.15 + 关闭内嵌侧边栏行 | ✅ 启动，#30 的修复照常生效 |
  老 harness 用户请留在 **0.8.14**，或按 README 关闭内嵌侧边栏行（`- id: dsh-remote-sidebar / disabled: true`）。

## 0.8.14 — 2026-09-09
### 修复：dsh 0.1.2-rc.1 上 Settings → 远程工作区 页面缺失（PR #28，issue #26 后续）

- **现象**：dsh 0.1.2-rc.1 / 使用替换 workspace/sidebar 组件的 profile 上，Settings 里
  看不到「远程工作区」页面；0.8.13 虽已消除启动报错，但 `apply()` 里
  `if (slots === undefined) return` 的早退让注册永远不执行。
- **根因**：
  1. client 插件未声明硬依赖：`apply()` 需要 `slots`/`locale` 服务，但既没放进
     `exports.inject` 也没等待，服务未就绪时注册被跳过；
  2. `settings.section` 注册用了 `priority: 40`——rc.1 的 slot 列表按 **`order`** 排序
     （`priority` 是死字段，缺省当 0），导致条目被排到最前/不生效；
  3. 两个 directoryFlow 席位（`conversation.hero.workspace.directoryFlow` +
     `sidebar.workspaces.directoryFlow`）嵌套在一个 `slots.inject` 里，任一席位缺失
     会连带阻塞另一个；原生 `ui-workspace` 被替换时 `settings` 也受影响；
  4. `WORKSPACES` 是纯死代码（只赋值从不读取）。
- **修复**（来自贡献者 YiHui-Liu，PR #28）：
  - `exports.inject = ['slots', 'locale']`：硬依赖声明，服务就绪才 apply；
  - `settings.section` 改 `order: 40`（置于 dsh-remote-debug 之前、内置页之后）；
  - 两个 directoryFlow 各自独立 `slots.inject`，互不阻塞；
  - `sessions`/`betterSidebar` 用 `ctx.inject` 可选生命周期化，provider 卸载时清理
    过期 sessions 引用；
  - 删除 `WORKSPACES` 死代码与 `if (slots === undefined) return` 早退；
  - client 清单 peer 从已废弃的 `dsh-client-runtime`/`dsh-client-ui-workspace` 换成
    rc.1 实际提供的 `dsh-client-ui-renderer`/`dsh-client-locale` @0.1.2-rc.1；
  - 新增 `test/client-lifecycle.test.js`：8 个 VM 全包回归测试（延迟注册、provider
    移除/重加、dispose）。
- **CI 修复**：main 自 0.8.10（bd61cc4b）起 CI 就红——`upload.test.js`/
  `session-routing.test.js` 顶层 import `lib/index.js` → 静态 import
  `@deepseek-ai/dsh-tools`（仅 peerDependency，`npm ci --legacy-peer-deps` 不装）→
  `ERR_MODULE_NOT_FOUND`；其模块图还加载 `cordis`/`dsh-scope`/`dsh-llm`/
  `dsh-session`/`dsh-timeout`。修复：这套 import-time 闭包声明为 devDependencies
  （`files` 仅 lib+cordis.patch.yml，永不发布；生产仍由 dsh host 提供 peer）。
- **验证**：干净 LF 检出 `npm ci --legacy-peer-deps` + `node --check` + `check.mjs` +
  `npm test` 87/87 全绿（真实 GitHub Actions 亦绿）。

## 0.8.13 — 2026-09-04
### 修复：dsh 0.1.2-rc.1 上安装后启动报 "cannot get property \"workspaces\" without inject"（issue #26）

- **现象**：`dsh 0.1.2-rc.1 + dsh-better-sidebar 0.18.0 + dsh-remote 0.8.12`，启动 dsh web
  报 `Failed to load plugins — dsh-remote — failed to apply loader entry … (dsh-remote):
  cannot get property "workspaces" without inject`，整个 client 半加载失败。
- **根因**：`lib/client.js` 的 `apply()` 里
  `WORKSPACES = (ctx.get && ctx.get('workspaces')) || ctx.workspaces` —— `ctx.get(name)` 是
  可选查找（服务不在时返回 `undefined`），但第二段的 `|| ctx.workspaces` 是**裸属性读**。
  dsh 0.1.2-rc.1 的 cordis 上下文代理对未声明/不可用服务的任何属性访问直接抛
  `cannot get property "workspaces" without inject`（rc.8 及更早只是返回 undefined）。
  该兜底本身还是死代码：`WORKSPACES` 全文件只有赋值、从无读取；`SESSIONS` 的读取点
  （better-sidebar session cwd）已有 host 侧 `/dsh-remote/resolve-mirror?sessionId=` 兜底。
- **修复**：删掉 `|| ctx.workspaces` 裸读兜底，`WORKSPACES/SESSIONS` 一律只走
  `ctx.get`（可选、不抛），取不到就是 `null`。对 dsh 全版本兼容：rc.8 前行为不变，
  0.1.2-rc.1+ 不再触发严格代理报错。
- **验证**：独立 DSH_HOME + 0.1.2-rc.1 CLI + 新端口实例复现（页面报错与 issue 截图一致）
  → 真包应用补丁后刷新，插件树干净加载（无 Failed banner、console 无异常、
  `/dsh-remote/{machines,status,update-check}` 全部 200）→ `npm test` 79/79、
  `check.mjs` OK。

## 0.8.12 — 2026-09-03
### 修复：多远端会话互相抢占同一个 SSH 连接 —— 命令会被静默发往错误的主机（issue #25）

- **根因**：SSH 连接与远程工作区都是**进程级单例**。插件经 `cordis.patch.yml` 挂进
  host composition（非 preset `isolate` realm），整个进程只 `apply()` 一次，于是
  `const pool = new SshPool(config)` 与 `wsPath() = config.workspace` 被所有会话共享。
  任一会话切换机器时 `setTarget()` 改写共享的 `config` 身份**并调用 `this.close()`**
  掐断另一会话正在用的连接。而 18 个 `rw_*` 工具全部写作 `execute(args)`，从不接 DSH
  传入的第二个参数 `exec: ToolRunContext`，因此拿不到 `exec.agent.session` —— 只能认
  pool 的当下状态。后果不是"连接被反复重建"这类性能问题，而是**命令静默发往错误主机**：
  连接本身健康，只是连错了机器，所以没有任何报错。
- **issue #13 只修了「读」的一半**：`sessionRemotePath()` / systemPrompt / resolve-mirror
  端点确实按 `session.header.cwd` 反查镜像，所以*提示词*是对的；但*执行路径*一行未动。
  读写不对称正是本问题的根因。
- **修复**：
  - 新增 `lib/binding.js`：`resolveMirror(local, root)` 从会话 cwd 反查其所属镜像的
    `.dsh-remote-meta.json`，返回该镜像记录的 `host/port/username` 与 `remotePath`；
    `poolKey(m)` 给出规范化的 `user@host:port` 连接键。
  - **per-machine 连接池**：`machinePools: Map<poolKey, SshPool>` 取代单例。同一台机器
    的多个会话仍共享一条连接（保留 keepalive / 断线重连模型），不同机器的会话彼此独立。
  - **工具按会话绑定**：会话相关的 `rw_*` 接 `exec` 参数，经 `bindingFor(exec)` 解析出
    「该用哪台机器 + 哪个工作区根」，不再读共享的 `config.host` / `wsPath()`。无法解析时
    **明确报错而不回退到当前机器**（静默回退正是错投的来源）。
  - `rw_connect` 保持"切换当前机器"语义；`rw_disconnect` 改为关闭**本会话自己**那条连接
    （原先关的是当前机器的连接，对已绑定会话形同空操作）。
  - **审计日志按真实目标机器归属**：`audit()` 新增 `target` 参数。原先记录的是*当前机器*
    身份，会把操作错记到别的主机名下。
  - **auto-push 按被监视镜像解析目标**：原先以"当前机器"为条件，另一会话切换后 watcher
    会静默停止回传。
  - **systemPrompt 身份错配**：原先把本会话的 remotePath 与*当前机器*的
    `config.username@config.host` 拼在一起，可能给出一个并不存在的 host:path 组合。
  - **Windows/Git Bash 次生竞态**：0.8.11 把 `platform` / `gitBashPath` / `shellMode`
    挂在单例 pool 上并在 `setTarget()` 重置，Windows 与 Linux 会话会互相重置对方的 shell
    探测结果。改为随各自的 per-machine pool 走，并在 `rw_exec` 决定 cwd 形式前先
    `await detect()`（新建的池初始为 `unknown`，否则首条命令会漏掉 Git Bash 路径改写）。
  - **凭据刷新**：复用已有池时从注册表重读密码/密钥/策略，使设置页的修改能到达早先创建的池。
- **回归测试**：
  - `test/binding.test.js`（9 项）—— 两台机器各自解析到自己的 remotePath 且 pool 键不相等、
    嵌套路径归属、basename 冲突（`-<hash>` 后缀）区分、同名前缀兄弟目录不误判、纯本地 cwd
    无绑定、meta 损坏或缺 host 时跳过而不猜测、poolKey 按 host/user/port 分裂且默认端口归一。
  - `test/session-routing.test.js`（5 项）—— 走**真实 `apply()`** 注册出的 `rw_*` 工具，
    用隔离 `DSH_HOME` + 两个镜像验证端到端路由：两会话各打到自己的主机、A/B/A/B 交替
    互不改道、绑定会话用镜像工作区而非当前机器工作区、纯本地会话明确拒绝而不回退、
    同机器两工作区共享一个 pool 键但工作区根独立。
    这 5 项**在修复前的 0.8.11 上有 4 项失败**（断言输出显示绑定到 `.11` 的会话把命令
    发到了 `.22`，即错投本身），修复后全部通过 —— 这是该修复的判别性证据。
  - **维护补充**：`machineRecordFor()` 同时把 `rw_connect save:false` 的**临时连接**
    （ephemeral）视为凭据来源 —— 否则在临时连接上 `rw_pick_workspace` 建立镜像后，
    后续会话解析同一身份会得到空凭据的池而无法连接。凭据刷新逻辑保持一致。

## 0.8.11 — 2026-08-31
### 新增：Web UI 国际化（i18n）—— zh / en 双语文案 + 英文回退（issue #14）

- **词典**：`lib/client.js` 内置 `L.zh` / `L.en` 两套键集完全一致的文案词典
  （设置页、目录选择器、远程文件侧边栏、文件查看/编辑等全部用户可见字符串）。
- **跟随宿主语言**：通过 DSH 原生 client `locale` 服务（`ctx.locale.register`
  注册 `dsh-remote` 命名空间 + `bind` 翻译函数），活动语言切换时文案实时更新；
  宿主 locale 不可用时回退到浏览器语言（`navigator.languages`），再不行默认英文。
- **英文回退链**：查找顺序 活动语言 → `en` → 原始 key（缺失文案保持可见，绝不空白）。
- **宿主错误信息本地化**：`lib/index.js` 返回的已知中文错误（目录选择超时、选择器
  程序缺失、Windows 无 `~` 解析、npm registry 不可达等）在客户端 `api()` / `apiRaw()`
  层按词典翻译，非 zh 界面不再出现中文报错。
- **回归测试**：新增 `test/i18n.test.js`（4 项）—— zh/en 键集一致、`tr()` 引用的
  key 全部存在、无空翻译、zh/en 插值占位符集合一致。

## 0.8.10 — 2026-08-31
### 修复：`rw_upload` 自引入即坏 —— `sftp.fastPut` 参数顺序颠倒（ssh2 契约为 `fastPut(本地, 远程)`）

- **根因**：`rw_upload` 调用的是 `sftp.fastPut(rp, lp)`，把**远程路径当本地路径**传给了
  ssh2。ssh2 的真实签名是 `fastPut(localPath, remotePath)`（与
  `fastGet(remotePath, localPath)` 恰好相反），于是 ssh2 尝试把远程路径当本地文件打开：
  Windows 上 `/home/…` 按当前盘解析为
  `C:\home\…` → `ENOENT: no such file or directory, open 'C:\home\…'`。即使传入
  完全正确的 `localPath`（如 `D:/…`）也必然失败 —— 该工具自
  0.6.x 引入以来从未成功过。`rw_push` / `rw_sync` / `rw_download` 走 `writeFile` /
  `fastGet`，参数顺序本来就正确，不受影响。
- **修复**：改为 `sftp.fastPut(lp, rp)`（本地在前）；SFTP wrapper 的参数名同步改为
  `(lp, p)` 并注明 ssh2 契约，防止回归。
- **回归测试**：新增 `test/upload.test.js` —— 原型替换 `ssh2.Client`（完全离线），
  驱动真实 `apply()` + 连接池 + SFTP wrapper，断言 `fastPut` 收到 `(本地, 远程)` 顺序；
  该测试对旧顺序如约失败。
- **连带纠正**：`test/helpers.js` 的 `MemFs.fastPut` mock 此前也编码了颠倒的顺序
  （潜在坑：任何基于它的测试都无法发现这类 bug），已纠正为真实契约。

## 0.8.9 — 2026-08-29
### 新增：Git Bash 默认终端（Windows 主机）+ 「此电脑」多盘根视图 + Windows 路径自动改写；修复浏览浮层「回上一级」与路径栏残留上次选择

- **Git Bash 默认终端** —— 连接后自动探测远程平台（`cmd /c ver`，附 `uname -s` 的
  MINGW/MSYS 兜底）；Windows 机器自动定位 Git Bash（`config.shell` 可显式指定 bash.exe
  路径、`'git-bash'` 或 `'native'` 关闭），所有命令经 `bash -s` 从 exec 通道 stdin 管道
  执行 —— 不经过 cmd/PowerShell 解析，引号/反斜杠/换行内容原样执行。`rw_exec` 的 cwd
  在 Git Bash 模式下自动改写为 `/c/Users/…` 挂载形式。`/dsh-remote/status`、`rw_info`、
  设置页「测试连接」均报告检测到的 `platform` / `shell` / `gitBash`。
- **「此电脑」多盘根视图** —— 远程选择器在 Windows 主机根级显示驱动器列表
  （`C:\` `D:\` `E:\`…，经 `cmd /c fsutil fsinfo drives`，回退 `ls -d /[a-z]`），不再
  显示 Git Bash 的 MSYS 根目录；平台探测未决时也尝试枚举（POSIX 主机自然回落）。
- **Windows 路径自动改写** —— 输入 `C:\Users\…` / `C:/…` / `/c/…` / `/C:/…` 统一规范为
  Git Bash 形式 `/c/Users/…` 供 shell 命令执行，工作区存储与展示为 Windows 形式
  `C:\Users\…`；`/dsh-remote/ls` 条目携带完整展示形路径，客户端不再自行拼接路径。
  `paths.js` 新增纯函数 `toShellPath` / `toDisplayPath`（含单测）。
- **浏览浮层修复** —— 「回上一级」在任意深度可用：浮层直接打开在路径栏当前路径
  （levels 仅一层）时，向上导航会加载父目录而非置灰；浏览弹层打开时与路径栏同步。
- **路径栏修复** —— 选择器每次打开/切换 tab/切换机器时重置路径栏，不再残留上一次
  在 DSH 页面选择的路径；面包屑 Windows 化（`此电脑 / C:\ / Users / dev` 可点击跳级）。
- 新增配置项 `shell`；文档（README / README.zh / CHANGELOG）同步更新。

## 0.8.8 — 2026-08-24
### 修复：Remote context 改为 session 级隔离，保存的机器不再自动成为全局 Agent 上下文（issue #13）

**核心语义变化：`Saved Connections ≠ Active Remote Context`。** 保存 SSH 机器只是备用连接；
只有用户显式「设为当前」（或调用 `rw_connect`）才会激活 remote context。普通本地 session
不再被任何已保存/当前机器拖入远程上下文。

- **问题 1 — 没有「当前无远程上下文」状态**：旧逻辑 `currentId` 为空时 fallback 到第一台
  机器、添加第一台机器自动设为 current、删除当前机器后自动换到另一台，导致「保存了一台
  SSH 机器」几乎等价于「Agent 永远有一个 remote context」。
  - **修复**：`loadMachines` 不再 fallback；add/update 不再自动设 current（保留原有
    `currentId` 字段）；删除当前机器后 `currentId` 置 null（不自动换机）；`/dsh-remote/
    current` 支持 `{ id: '' }` 显式「active remote = none」；设置页新增「取消设为当前」
    按钮。`currentId: null` 会持久化（`explicitNone`），重启后配置级默认 host 也不会
    静默重新激活被用户取消的上下文。
- **问题 2 — 切换/删除远程 workspace 后侧边栏仍显示旧远程目录**：`resolve-mirror` 对
  非 mirror 的 session cwd fallback 到 `machine.workspace`，把别台机器记住的默认目录
  显示到本地 session 的「远程文件」tab。
  - **修复**：`resolve-mirror` 不再 fallback —— 非 mirror session 返回
    `remotePath: ''`、`mode: 'local'`；侧边栏 `RemoteExplorerTab` 也不再回退到
    `status().workspace`，本地 session 显示「当前会话未使用远程工作区」；新 session 的
    「远程文件」tab 只在 session 确为远程时自动打开。
- **问题 3 — 本地 session 突然自动分析远程项目**：system prompt 只要有 `config.host +
  workspace` 就注入「Current remote workspace: user@host:/path … Treat this directory as
  the working root」，完全不看当前 session 是否真的选择了该 remote workspace。
  - **修复**：prompt 注入改为 session-aware —— section 的 `text()` 按本次 assembly 的
    `context.agent.session.header.cwd` 判断，只有 cwd 能映射到 dsh-remote mirror（即用户
    确实把远程 mirror 选为 session 工作区）时才注入；普通本地 session 不注入 remote
    段落，模型自然也不会被引导去调用 `rw_*`。
- **配套**：`/dsh-remote/status` 新增 `sessionMode` / `sessionRemotePath`（支持
  `?sessionId=` 按 session 查询）；`rw_info` 输出增加「Session remote context」行并说明
  session-scoped 语义；机器注册表纯逻辑抽到 `lib/registry.js` 并新增 `test/registry.test.js`
  （56 项测试全绿，覆盖：不 fallback、不自动激活、删除不换机、explicitNone 持久化、
  keepCurrentKey 保留语义）。

## 0.8.7 — 2026-08-21
### 修复：内嵌侧边栏 guard 与 bundle 顺序无关（issue #12）+ 本机目录选择器支持 browse 后端（issue #11）
- **issue #12 — 自动挂载 better-sidebar 的守卫失效导致启动崩溃**：当 profile 显式装有
  独立 `dsh-better-sidebar` 且排在 `dsh-remote` **之后**时，两个 better-sidebar 实例同时
  启用，第二个注册 `/sidebar/api` 报 `duplicate prefix route`，整个插件树启动失败。
  - **根因**：loader 按 bundle 顺序创建条目，每行的 `!!js` disabled 表达式在创建时求值，
    只能看到**排在自己前面**的行。`dsh-remote-sidebar` 的 guard 查不到后面的独立
    better-sidebar，两边都认为自己没有对手 → 双挂载。
  - **修复**：guard 不再依赖 `ctx.loader.entries()` 的创建顺序，改为扫描**已合成的 patch
    栈**（`include.subtree.config.patches`，即所有 bundle 层 + profile/home/overlay 层的
    全部插入行）——该数据在任意行 guard 求值前已完整物化，因此无论独立 better-sidebar
    排在 bundle 列表的什么位置结果都一致。纯数据访问、不读其它行的 `disabled`，无递归。
    原 `entries()` 检查保留作兜底（覆盖运行时注入的行）。
  - **验证**：`bundles: [..., "dsh-remote", "dsh-better-sidebar"]`（复现原崩溃）与
    `[..., "dsh-better-sidebar", "dsh-remote"]` 均正常启动、侧边栏仅挂载一份。
- **issue #11 — 本机目录选择器在 DSH Desktop（browse 后端）不可用**：桌面版启动器在
  win32 故意挂载 browse 后端（native 后端的 Win32 对话框 worker 在 Electron 壳里
  无法运行），但插件只认 `kind === 'native'`，导致 browse 能力被完全忽略。
  - **修复**（合入 PR #10）：`local-pick` 按能力分支 native → 自持 OS 对话框
    （PowerShell/osascript/zenity-kdialog）→ browse 兜底；新增 `GET /dsh-remote/local-list`
    与 `POST /dsh-remote/local-mkdir` 代理 browse 后端，客户端新增本机目录浏览浮层
    （面包屑 / 盘符切换 / 新建目录 / 选择回填），无显示器宿主也能选目录。
  - **验证**：DSH Desktop（win32）本机 tab 正常弹出系统文件夹选择器；无 zenity/kdialog
    的 Linux 宿主走应用内目录浏览器。

## 0.8.6 — 2026-08-21
### 修复：设置页底部版本号硬编码为 v0.8.3
- **现象**：设置页底部「dsh-remote v0.8.3」永远显示 0.8.3，即使安装的是更新版本。
- **根因**：版本号字符串硬编码在 client.js，没有跟随实际安装版本。
- **修复**：改用 `/dsh-remote/update-check` 返回的 `current` 版本（页面加载时已静默获取），
  取不到时显示 `?.?.?` 兜底。

## 0.8.5 — 2026-08-21
### 新功能：侧边栏远程文件树跟随会话工作区 + 目录选择器补全体验
- **远程文件 tab 跟随会话工作区**：每个会话的「远程文件」侧边栏目录不再固定显示
  机器级默认 workspace，而是跟随会话自身 cwd。新增 host 端点
  `GET /dsh-remote/resolve-mirror?local=<abs>|?sessionId=<id>`：遍历
  `$DSH_HOME/remote-workspaces/` 下各镜像目录的 `.dsh-remote-meta.json`，把会话 cwd
  （镜像目录）映射回真实远程路径；`?sessionId=` 时优先读 host sessions 服务的
  `header.cwd`，活跃会话查不到（历史会话）时走会话日志兜底——按 sessionId 定位
  `$DSH_HOME/sessions/**/<sessionId>/session.jsonl.zstd`（或 .jsonl/.gz），解第一帧
  zstd 读 header.cwd。无匹配回退机器 workspace。
- **侧边栏远程文件树形展开**：RemoteExplorerTab 从「面包屑 + 单级列表」重写为树形
  文件树，与 better-sidebar 内置本地文件树交互一致——目录点击展开/收起（📂/📁，
  黑色 SVG 图标）、子目录递归、缩进、右键菜单（打开/下载到本地镜像/重命名/删除）；
  根目录默认展开显示第一级；行 hover 高亮。数据走 `/dsh-remote/ls`，条目用
  joinRemote 补绝对路径。展开状态复用框架 `expanded`/`onToggleDir`，与本地树
  互不干扰。
- **新会话自动打开远程文件 tab**：auto-open 的集成级单例 flag 改为按 sessionId
  记忆（`autoOpenedFor` Set），每个会话独立 auto-open 一次，修复「新会话没有
  远程文件页签、旧会话才有」的问题。
- **会话 cwd 时序修复**：RemoteExplorerTab 的 `refreshStatus` 依赖改为
  `[scopeCwd, sessionId]`——better-sidebar 的 scope.cwd 可能异步到达（fetchedCwd
  经 `api.sessionCwd` 拉取），原先空依赖只在挂载时解析一次，cwd 落地后不重新解析，
  导致所有会话都显示机器 workspace；现在切换会话 / cwd 落地都会自动重新
  resolve-mirror，A 工作区会话显示 A、B 工作区会话显示 B。
- **目录选择器补全体验**：选择子目录后路径自动补全尾部 `/`（或 Windows `\`），
  可继续输入下一级；选择子目录后弹出的下一级候选不再只列目录（原来过滤掉文件，
  看起来列表不齐），改为目录+文件全部显示，与输入时的补全一致。
- **UI 视觉**：树行文字改为跟随主题的正文字色（去掉绿色强调），文件图标统一为
  黑色 SVG。

## 0.8.4 — 2026-08-21
### 修复：dsh 0.1.0-rc.8 安装 0.8.3 启动崩溃（issue #9）
- **现象**：`dsh web` 启动报 `unsupported JSON schema: parameters.env.additionalProperties
  must be explicitly true or false`，插件树加载失败、整个 Harness 无法启动。
- **根因**：`rw_exec` 工具的 `env` 参数 schema 是 `{ type: 'object' }`，没有显式
  `additionalProperties`。dsh 0.1.0-rc.8 内嵌的 dsh-tools（0.1.0-rc.8）schema 编译器
  强制 `type:'object'` 必须显式声明 `additionalProperties: true|false`，缺失即抛
  `JsonSchemaError`（0.7.1/0.6.7 能启动是因为它们自带/解析到宽松的 dsh-tools 版本）。
- **修复**：`rw_exec.env` 补上 `additionalProperties: true`（env 是任意 key 的环境变量
  映射，语义上就是 open map）。
- **回归防护**：`check.mjs` 新增「defineTool 参数里 `type:'object'` 必须显式
  `additionalProperties`」静态检查，部署前闸门会拦截同类问题。

## 0.8.3 — 2026-08-21
### 新功能：添加机器表单折叠高级配置
- 基础字段（名称 / 主机 / 端口 / 用户 / 密码）始终可见，覆盖最常见的
  IP + 用户名 + 密码场景。
- 私钥 / Passphrase / 默认工作区 / HostKey 模式 / agent·OTP·钥匙串开关 /
  跳板机全部收进「▼ 高级配置」折叠区，展开后与原布局一致。
- 编辑使用了高级配置的机器时自动展开；清空/取消时自动收起。

## 0.8.2 — 2026-08-21
### 修复：设置页 UI 拥挤 + updateMode schema 兼容
- **设置页排版优化**：表单行增加上下间距（row 统一 marginBottom 8）；跳板
  「端口/用户/密码」拆成两行并 flex-wrap，不再溢出；跳板私钥独立一行；
  checkbox 行与底部操作按钮行补间距 + 自动换行；机器列表「设为当前」按钮
  nowrap；工作区弹窗路径行 flex-wrap。
- **兼容修复**：`updateMode` 改用 `z.string()`（schemastery 3.18 无 `.enum`），
  在读取处以 manual/auto/off 白名单校验，避免插件树加载失败。

## 0.8.1 — 2026-08-21
### 新功能：版本更新提示 + 手动/自动更新模式
- **设置页新增「更新」区块**：显示当前版本 / 最新版本（自动查询 npm registry）、
  「检查更新」按钮、发现新版本时「立即更新」按钮。
- **更新模式可选**：`手动`（默认，仅点检查时查询）、`自动`（加载时 + 每 6 小时
  静默应用新版本）、`关闭`。模式写入安装目录 `update-mode` 文件，重启后保留。
- **更新机制**：零构建插件 = 下载 npm tarball → 内置 tar 解析（zlib gunzip +
  迷你 ustar reader，见 lib/update.js）→ 校验版本 → 原子替换 lib/*.js +
  cordis.patch.yml + package.json，写 `.dsh-remote-updated` 标记；host 半重启、
  client 半刷新后生效。
- 失败安全：下载/解析/校验任一步失败即中止，不动现有文件；auto 模式错误静默。
- 验证：tar 解析器对真实 tarball 解出 package/lib 正确；fetchLatestVersion 真实
  查询 npm 返回最新版；check.mjs 通过。

## 0.8.0 — 2026-08-21
### 大版本：远程 = 一等公民（设计文档全量落地）
按「状态一致性 → 工具完备 → 同步安全 → 企业网络 → 打磨」五条主线实施：

**状态一致性与正确性（P0）**
- 单一状态源：`rw_connect` 默认 `save:true` 把机器 upsert 进注册表并设为当前，
  工具/UI/系统提示三者的"当前机器"永远一致；`rw_pick_workspace` 把工作区持久化到
  **实际连接**的机器（修复旧 bug：工具连 A 机却把 workspace 存到注册表当前 B 机）。
  新增 `activeSource: machine|ephemeral|config` 状态字段。
- 设置页表单补全：passphrase / 默认工作区 / hostKeyMode / SSH agent /
  keyboard-interactive / 跳板机 / 加密保存密码；机器行显示最近测试延迟。
- Windows 宿主本机目录选择器（PowerShell FolderBrowserDialog）。
- 大文件保护：`rw_read_file` 先 stat 超限即拒绝；`rw_download`/`rw_upload` 走
  fastGet/fastPut 流式落盘；侧边栏 `/dsh-remote/read` 大文件只预览头部。

**Agent 工具完备（P1）**
- 新增 6 个工具：`rw_stat` / `rw_edit`（字面替换 + mtime 乐观锁）/
  `rw_append` / `rw_mkdir` / `rw_remove`（recursive 有界）/ `rw_move`。
- `rw_search` 重写为 **SFTP 遍历搜索**（lib/search.js）：Windows 远程可用、
  忽略规则生效、支持 glob/contextLines/maxMatches，不再依赖 POSIX find+grep。
- `rw_exec` 支持 `pty` / `env`；错误统一走分类提示（auth/network/hostkey/timeout）。

**同步安全（P1）**
- `rw_sync`/`rw_push` 升级为**三方冲突检测**（lib/sync.js：远端 vs 本地 vs
  上次同步快照）：任一侧改过的文件不再被静默覆盖——报冲突 + 路径 + 原因，
  `force=true` 覆盖；`dryRun` 预演；`async:true` 后台任务（lib/tasks.js）。
- **gitignore 式忽略规则**（lib/ignore.js）：默认跳过 .git/node_modules/target/
  dist/build 等，用户文件 `$DSH_HOME/remote-workspaces/.dsh-remote-ignore`；
  新增 `/remote-ignore` 命令查看。
- 镜像同步状态快照 `.dsh-remote-sync-state.json`（原子写，pull 后对齐本地 mtime、
  push 后对齐远端 mtime，保证下次同步增量跳过）。

**企业网络（P2）**
- **端口转发**（lib/forwards.js + `rw_forward` + 设置页面板）：本地→远端 /
  远端→本地(reverse)，定义持久化、可自动重连、断连全部清理。
- **跳板机 ProxyJump**：机器可配置 proxy（经跳板 forwardOut 到目标），TOFU 双段
  校验；test-connect 支持带跳板探测。
- **认证扩展**：SSH agent（SSH_AUTH_SOCK）、keyboard-interactive（OTP）、
  从 ~/.ssh/config 导入（只引用私钥路径，绝不读密钥内容）。
- **OS 钥匙串密码**（lib/credential.js）：macOS Keychain / Windows DPAPI /
  Linux secret-tool，可选、失败自动回退明文。

**打磨（P3）**
- **侧边栏远程文件可编辑**：编辑 → 保存到远程（`POST /dsh-remote/write` +
  mtime 乐观锁，409 提示重读）；explorer 右键菜单（下载到镜像/重命名/删除/
  新建目录）；行内显示文件大小、目录优先排序。
- **命令审计日志** audit.log（时间|user@host|op|exit|command），设置页展示最近 30 条。
- **编码支持**：rw_read_file/rw_write_file/read/write 路由支持 `gbk` 等（iconv-lite）。
- **书签/快捷**：每机最近工作区（picker 内"最近"一键进入 + 设置页快速切换）、
  `~` 主目录快捷、浏览弹层"新建目录"。
- **测试与 CI**：`test/` 45 项单测（node:test：路径/忽略规则/错误分类/ssh config/
  三方同步冲突/TOFU 指纹回归/SFTP 搜索/任务管理/单文件推送，mock SFTP + 真实本地
  目录）；`scripts/integration-real.mjs` 真实主机集成实测（mock ctx 驱动 apply +
  真实 SSH，覆盖 status/test-connect/ls/read/write+乐观锁/fs/search/sync/forward/
  audit/forget-key）；check.mjs 扩展（工具名 rw_ 前缀、路由 /dsh-remote/ 前缀扫描）；
  `.github/workflows/ci.yml`。
- 配置新增：`useAgent` / `keyboardInteractive` / `proxy` / `autoPush` / `auditLog` /
  `encoding` / `passphrase`。
- 依赖新增：`iconv-lite`；随 0.7.2 已内嵌 `dsh-better-sidebar`。
- 健壮性：移植 0.7.3 的 stale-connection 恢复（channel open failure 时
  `invalidate()` + 新连接重试一次，exec/sftp 双路径）；迁移旧数据仅在本机默认
  DSH_HOME 时执行（显式 DSH_HOME 指向他处时不再搬走该目录下的真实数据）。
- 真实主机实测（root@9.134.186.191:36000，45/45 通过）发现并修复 3 个问题：
  Config 的 `z.object(...).optional()` 在 schemastery 3.18.1（部署同版本）不存在
  （会导致插件加载失败，改为全字段默认值）；`mkdirRemoteDirs` 不建目标目录
  （rw_mkdir/fs mkdir 无效，改为真 mkdir -p，文件类调用点传父目录）；反向转发
  误用 `openssh_forwardIn`（ssh2 ≥1.16 为 stream-local，改回 `forwardIn`）。

## 0.7.4 — 2026-08-21
### 新功能：设置页 / 工作区弹窗角落引导链接
- **设置页底部**：新增「⭐ 去 GitHub 点个 Star · 💬 反馈建议 / 提 issue」引导行
  （含版本号），低调置底、不影响任何表单操作。
- **选择工作目录弹窗底部**：新增居中角落「⭐ Star dsh-remote · 提建议 / 报问题」
  链接，同样不遮挡确认按钮。
- 目的：把 star / issue 回流入口放到用户高频路径上，提升社区活跃度。
- 验证：语法 + check.mjs 通过；链接 `target=_blank` + `rel=noopener`，弹窗内
  点击不会触发 backdrop 关闭。

## 0.7.3 — 2026-08-21
### 修复：远程目录读取间歇性失败（"Channel open failure: open failed"）
- **现象**：浏览远程目录（远程文件侧边栏 / `rw_list_dir` / `rw_sync`）偶发
  `browse failed: ssh sftp failed: (SSH) Channel open failure: open failed`。
- **根因**：连接池持有"僵尸连接"——SSH 连接在服务器端已死（空闲超时 / 网络
  重置），但 keepalive 尚未触发 close 事件，池里的 `client` 仍被复用；对死连接
  调 `client.sftp()` / `client.exec()` 打开新通道时服务器拒绝，报 channel open
  failure，且旧连接永远不被清理，故障持续。
- **修复**：新增 `SshPool.invalidate()`——当 `sftp()` / `exec()` 通道打开失败
  且错误匹配 `channel open failure|open failed` 时，丢弃缓存 client（end + epoch
  失效）并在**全新连接上重试一次**；持续性错误仍正常报错。exec 的流处理提取为
  `runStream()`，SFTP 包装提取为 `wrapSftp()`，避免重连路径重复代码。
- 验证：单元测试（僵尸连接 → invalidate → 新连接重试成功 ✅）+ 真实 SSH 集成
  测试（readdir 87 entries ✅）。

## 0.7.2 — 2026-08-20
### 新功能：内嵌 dsh-better-sidebar，一条命令装齐
- **`dsh plugin add dsh-remote` 自动带出侧边栏**：`dsh-better-sidebar` 从可选
  集成升级为**硬依赖**（`dependencies`），安装 dsh-remote 时自动装上；`cordis.patch.yml`
  同时挂载两个插件（`dsh-remote` + `dsh-remote-sidebar`），无需再单独
  `dsh plugin add dsh-better-sidebar`。
- **防重复挂载**：内嵌侧边栏行使用独立 id `dsh-remote-sidebar` 并带 guard——
  若已存在其他 enabled 的 `dsh-better-sidebar` 条目（用户单独装过、或聚合 bundle
  已提供），内嵌行自动禁用，避免两个实例同时注册 `/sidebar/api` 导致整个插件树
  启动失败。
- 说明：若你已单独安装侧边栏，升级后无需卸载——guard 保证只挂载一份。
- **要求 `nodeLinker: hoisted`**：loader 从 profile 根解析插件包，内嵌侧边栏
  必须能在顶层 `node_modules` 解析到。这是 DSH profile 的默认 linker；若
  `pnpm-workspace.yaml` 被重写丢失该行，需补回 `nodeLinker: hoisted` 并
  `pnpm install` 一次（否则报 `Cannot find package 'dsh-better-sidebar'`）。
- 验证（verify9）：全新 profile `dsh plugin add dsh-remote`（nodeLinker:
  hoisted）→ pnpm 自动装 better-sidebar 并提升到顶层 → boot 成功、侧边栏
  「🌐 远程文件」tab 可用；已单独装侧边栏的 profile 升级后无重复挂载。

## 0.7.1 — 2026-08-20
### 修复：侧边栏显示本地镜像而非远程文件（issue #8 反馈）
- **现象**：安装 dsh-better-sidebar 后，侧边栏（better-sidebar 右侧面板）默认
  打开的是内置「文件」tab，显示**本地镜像目录**，而不是远程主机的文件。
- **修复**（纯客户端）：
  1. **有远程工作区时自动打开「🌐远程文件」tab** —— 注册 explorer 后监听
     better-sidebar snapshot，一旦有活动 session 且已配置远程工作区，就用
     `openTab`（带 path seed）把远程文件树打开到右侧面板并**激活**（内置
     `openTabInActivePane` 会把新 tab 设为 active），用户打开侧边栏直接看到
     远程文件，无需再点底部面板的卡片。
  2. **explorer 打开时自动加载目录** —— `refreshStatus` 首次设 levels 时立即
     `loadDir(workspace, 0)`，修复之前打开 explorer 显示「（空目录）」直到
     手动点 ↻ 的问题。
- 验证（verify8：dsh-better-sidebar@0.14.0 + dsh-remote 0.7.1）：
  - 右侧面板 tab 条：`Files 🌐远程文件`，远程文件激活显示
  - 内容：`远程工作区: /home/mmdev (root@9.134.186.191)` + 远程目录（gcc7）
  - 点击 gcc7 进入显示其子目录（lib64/libexec/bin/lib/include/share）

## 0.7.0 — 2026-08-20
### 新功能：dsh-better-sidebar 远程文件浏览（issue #8）
- **解决 issue #8「是否支持在 dsh-better-sidebar 中显示 ssh 远程主机的文件」**：
  之前 dsh-better-sidebar 的文件列表显示的是**本地 SFTP 镜像目录**，现在
  dsh-remote 注册两个侧边栏 tab，实时显示**远程主机**的文件：
- **`dsh-remote:explorer`（远程文件 🌐 tab）**：实时远程文件树——目录展开走
  `/dsh-remote/ls`（SSH 直连，不是本地镜像）；顶部显示当前远程工作区与
  主机；「…」按钮可打开目录选择器切换工作区；面包屑跳转上级目录。
- **`dsh-remote:file`（远程文件 tab）**：explorer 点文件打开，通过
  `/dsh-remote/read`（SFTP 实时读）渲染文本（UTF-8/CRLF→LF，256KB 截断），
  二进制文件显示大小与提示。**只读**——侧边栏编辑器保存会写本地 fs，
  远程文件若可编辑会静默存进镜像，所以编辑保持在 rw_* 工具/镜像工作流。
- **设计取舍**：不注册 file viewer（better-sidebar 的 viewer 匹配按扩展名/
  优先级，无法区分远程/本地路径，catch-all 会劫持所有本地文件打开）；
  改为专用 tab，只从 explorer 打开。
- dsh-better-sidebar 未安装时优雅跳过（`ctx.get('betterSidebar')` 守卫），
  现有功能零回归。
- 依赖：dsh-better-sidebar **v0.4.0+**（`registerTab` API；issue 报告者用的
  v0.14.0 验证通过）。

## 0.6.9 — 2026-08-20
### 修复 issue #4「选择目录时，如果有子目录时，选择框会遮挡确定菜单」
- **现象**：远程目录自动补全下拉从路径输入框向下绝对定位展开（`top: 100%`），
  展开后漂浮覆盖弹窗右下角的「设为远程工作区」确认按钮，用户无法点击确认。
- **根因**：补全下拉不参与文档流（`position: absolute`），且弹窗底部空间不足
  （`maxHeight: min(620px, 90vh)`），列表展开必然压住确认按钮；弹窗本身
  `overflow: hidden`，也没有滚动兜底。
- **修复**（纯客户端，刷新即生效）：
  - 自动补全下拉改为**流式展开**（参与文档流），展开时把确认按钮**推到下方**
    而不是覆盖，与目录浏览面板（`renderDirPopup`）既有的内联处理一致。
  - 远程 tab 容器 `overflow: hidden` → `overflowY: auto`：补全列表/浏览面板
    展开后弹窗内容超高时可滚动，确认按钮始终可达。
- 视觉验证：headless Chrome 渲染修复前后对比 —— before 中确认按钮被补全列表
  完全遮挡，after 中按钮完整可见、可点。

## 0.6.8 — 2026-08-20
### Windows 远程（cmd.exe / PowerShell）兼容
- **修复 issue #5「不兼容 Windows SSH 连接」**：远程机器为 Windows 时输入
  `D:\Code` 报 `not a directory (or unreachable): /D:\Code`。
- **根因**：`normalizeRemotePath` 按 POSIX 处理路径，把 `D:\Code` 破坏成
  `/D:\Code`；目录校验用 `if [ -d ]`（POSIX shell 语法），Windows 默认
  cmd.exe 下不可用。
- **路径层**：`normalizeRemotePath` 现支持 Windows 盘符（`D:\`、`C:/`）与
  UNC（`\\server\share`）路径，保留盘符与反斜杠分隔；`remoteDirname` /
  `remotePathBase` / `joinRemotePath` 同步支持两种分隔符。
- **SFTP 层**：新增 `toSftpPath`（`D:\Code` → `/D:/Code`，Win32-OpenSSH
  sftp-server 的 POSIX 风格）；`pool.sftp()` 所有方法自动转换路径并加
  超时保护（避免卡死的服务器挂住工具调用）。
- **浏览/校验**：`listDirStructured` 与 `rw_list_dir` 改用 **SFTP readdir**
  （协议级，不再依赖远程 `ls`）；目录存在性校验 `isRemoteDir` 用 SFTP
  stat 替代 `if [ -d ]`（rw_pick_workspace / workspace 路由 / mirror 路由）。
- **读写**：`rw_read_file` 从 `sed -n` 改为 SFTP readFile（分页不变）；
  `rw_write_file` / `rw_upload` 的 mkdir -p 用共享 `mkdirRemoteDirs`（支持
  `D:\a\b` 逐级创建）；`rw_search` 对 Windows 路径给出 PowerShell 提示。
- **连接探针**：`rw_info` / `rw_connect` 的 `echo ok; hostname; pwd` 改为
  `echo ok`（`;` 分隔在 cmd.exe 不可用）。
- 客户端 `lib/client.js`：远程目录浏览的路径拼接/补全支持反斜杠分隔符。
- POSIX 行为零回归（34 项单测通过：路径归一化 / dirname / SFTP 转换 /
  mkdir 链 / 回归）。

## 0.6.7 — 2026-08-20
### 远程目录浏览崩溃修复 + TOFU 主机指纹校验复活
- 修复「远程」目录选择器点浏览报 `The "data" argument must be of type string or
  an instance of Buffer, TypedArray, or DataView. Received undefined`。
- **根因**：ssh2 v1.17 的 `hostVerifier` 回调传入的是**裸 Buffer**（SSH
  host-key 二进制块，SSH wire 格式），而 v0.6.1 的 TOFU 实现按旧版
  `{ algo, hash }` 对象写的——`keyFingerprint` 对 `key.hash`（undefined）调
  `createHash().update()` 在**每次 SSH 连接**都抛错。ls/浏览走 SSH 连接 →
  每次必崩（单元测试用 mock 对象掩盖了契约漂移）。
- **修复**：`keyFingerprint` 兼容裸 Buffer（对整块 blob 做 SHA-256）与
  `{algo,hash}` 旧形态；算法名从 blob 头部解析（`blobAlgorithm`），known_hosts
  记录 `algo=ssh-ed25519`。
- 沙箱实测：ls 返回 myTower 真实目录列表（HTTP 200）；known_hosts 首次正确
  写入指纹；第二次连接指纹匹配；篡改指纹后新连接被**拒绝**（MITM 告警 +
  `/remote-forget-key` 重信任提示）。v0.6.1 的 TOFU 主机指纹校验首次在真实
  ssh2 下真正生效。

## 0.6.6 — 2026-08-20
### 本机目录选择器：真根因修复（DSH directoryPicker 服务实测缺失）
- 运行时诊断（沙箱临时路由）证实：`ctx.get('directoryPicker')` 实测为 **null**，
  `directoryPicker` 从未注册——web-app 的 `-auto` 行（`-auto` → native/browse
  后端）在桌面启动路径里不物化成 loader 条目（`loader.store` 只有 include+hmr；
  即便 `loader.create` 手动挂载 native 后端，服务也不出现）。之前"服务存在、
  只是 cordis 属性访问崩"的判断是错的，那只是 `without inject` 报错造成的误导。
- `/dsh-remote/local-pick` 改为**两级策略**：优先 `ctx.get('directoryPicker')`
  native 后端；服务缺位/非原生/抛错时**自持兜底**——插件自带原生选择器
  （macOS `osascript choose folder` / Linux `zenity→kdialog`，与 DSH native
  后端同一套调用约定），120s 超时 + 取消码识别。
- 沙箱端到端实测（真实对话框交互）：取消 → `{ok:true,cancelled:true,via:'own'}`；
  正选 → `{ok:true,path:"/Users/…",via:'own'}`，两分支均 HTTP 200。
- 客户端 `chooseLocal()` 无需改动（已兼容 path/cancelled/error 形状）。

## 0.6.5 — 2026-08-20
### 合并上游 0.5.8–0.5.10（客户端 UI 修复）
- 机器下拉从原生 `<select>` 改为自绘 dropdown（`ddRef` + 点击外部关闭），
  避免原生 select 的弹出层常驻遮挡下方按钮。
- 路径自动补全下拉支持点击外部空白处收起（`suggestRef` + `mousedown`）。
- 纯客户端改动：刷新页面即生效，无需重启。
### 开发模式
- 新增 `scripts/dev-run.sh`：**开发/沙箱模式**——在隔离的 DSH_HOME + 独立
  profile（硬链接拷贝产品 profile，`node_modules/dsh-remote` 换成指向源码的
  symlink）上启动桌面 harness，改源码即加载，**绝不触碰产品实例**。
  `--stop/--status/--refresh` 子命令见脚本头部。
- `scripts/dev-standards.md` 增加「沙箱优先」规则：日常迭代一律在沙箱验证；
  产品 profile 里的 `dsh-remote` 声明为 `^0.5.10`，任何 npm/plugin 重装都会
  覆盖手工部署的文件（v0.6.4 曾被重装回 0.5.10 顶掉，实证）。

## 0.6.4 — 2026-08-19
### Fixes（本机目录选择器崩溃）
- 修复「本机」目录选择器报错 `cannot get property "directoryPicker" without
  inject`：`/dsh-remote/local-pick` 路由取 picker 服务时用
  `ctx.directoryPicker` 属性访问作为兜底，但 cordis 规定**属性形式必须先在
  该插件的 `inject` 列表里声明**，未声明即抛错（与服务是否注册无关）。
  改为只用 `ctx.get('directoryPicker')`（按名解析、不要求 inject、缺失返回
  null）。修复后 DSH Desktop（macOS/loopback 绑定）下的**原生系统文件夹
  选择器可正常弹出**，不再需要退而手动填路径。
- 规范化补充：可选服务一律用 `ctx.get(name)`，禁用 `ctx.<name>` 属性形式
  （已并入 `scripts/dev-standards.md`，为第二条 cordis 约束教训）。

## 0.6.3 — 2026-08-19
### Fixes（启动崩溃）
- 修复 0.6.1 引入的**阻塞启动**回归：slash 命令原注册为 `remote.forget-key`，
  但 dsh-commands 框架要求命令名匹配 `/^[a-z][a-z0-9_-]*$/u`（不允许点号）。
  非法命令名导致**插件树加载失败、DSH Desktop 无法启动**。已改名为合法的
  `remote-forget-key`（帮助文案同步更新）。
### 开发流程硬化
- 新增 `check.mjs`（部署前闸门：校验所有 `commands.register()` 名符合框架约束）
  与 `scripts/boot-smoke.sh`（在隔离的 profile 拷贝上启动桌面 harness，证明
  插件树能加载）。`./sync.sh` 现在**拷贝前跑静态闸门、拷贝后跑启动冒烟**，
  阻塞启动的改动无法再被静默部署。
- 新增 `scripts/dev-standards.md`（dsh 插件开发规范，固化本次事故教训）。

## 0.6.2 — 2026-08-19
### Fixes
- **Remote directory picker**: structured listings now run `ls -1A -F` (classifies
  entries from readdir `d_type`, no per-entry `stat`) instead of a
  `for f in .[!.]* *` loop that stat'ed every entry. This fixes two real
  failure modes when browsing remote directories:
  - Directories with **no dotfiles** no longer fail with
    `zsh:1: no matches found: .[!.]*` (zsh `nomatch` aborts the old glob) —
    they now list normally.
  - Listing a directory that contains a **stuck FUSE/network mount** (e.g. an
    unresponsive s3fs/bucket mount) no longer hangs: the old loop's `[ -d ]`
    stat blocked in an uninterruptible kernel D-state (immune to SIGTERM),
    holding the SSH channel until the exec timeout. `ls -F` reads d_type
    without stat, so a dead mount can't stall the listing.
- Symlinked directories (`/bin@` …) remain enterable: symlink entries get one
  bounded `[ -d ]` follow-up (only symlinks are touched, never a stuck mount);
  if that stat is slow or fails the symlink degrades to a non-enterable file
  instead of failing the whole browse.

## 0.6.1 — 2026-08-18
### Security: host-key verification (TOFU)
- **New `hostKeyMode` config** (`accept-new` default · `verify` · `off`): the SSH host
  key is verified on every connect.
  - `accept-new` records a host's key on first connect and rejects any CHANGE
    afterwards (mirrors ssh's `StrictHostKeyChecking accept-new`) — closes the
    man-in-the-middle gap where ssh2 silently accepted any host key.
  - `verify` also rejects hosts never recorded before (strict).
  - `off` disables verification (not recommended).
- Trusted keys are stored at `$DSH_HOME/remote-workspaces/known_hosts.json`
  (SHA-256 base64 fingerprint per `host:port`), so they migrate with the data root.
- `rw_info` / `/remote` report host-key state; **`/remote forget-key`** and the
  `/dsh-remote/forget-key` endpoint drop a stale/mistrusted record so the next
  connect re-records it.
### Robustness
- `/dsh-remote/ls` parses `path` via URL search params (literal `+` decodes to space).
- POST request bodies are capped at 1 MiB.
- `/dsh-remote/mirror` now always verifies the directory over SSH (connecting if
  needed) instead of silently minting a mirror when disconnected.

## 0.6.0 — 2026-08-18
### Cross-platform & correctness fixes
- **Portable remote commands** — `rw_list_dir` and `rw_read_file` no longer use the
  GNU-only `ls --color=never` / `sed -n … --` forms, so macOS/BSD remotes work too.
- **Timeout now kills the remote process** — a timed-out `rw_exec`/`rw_read_file` sends
  `SIGTERM` to the remote command (then hard-closes the channel), instead of silently
  leaving it running and holding the SSH connection.
- **SSH connect race fixed** — `SshPool` gained a generational token; switching targets
  or closing mid-connect can no longer let a stale handshake claim the pool and point it
  at the old host. Dropped in-flight connects are swallowed, not unhandled rejections.
- **Mirror collision safety** — local mirrors are named `<host>-<user>-<port>/<base>`;
  when a different remote path already took that basename, a short path-hash suffix is
  appended so `/a/project` and `/b/project` never share a directory. First use keeps the
  clean basename label.
- **Persistent workspace** — picking a workspace (tool or UI) now saves it on the machine
  record, so it survives a restart.
- System-prompt injection text now says `rw_*` (matching the real tool names).
### Data location
- Machines + mirrors now follow `$DSH_HOME` (`remote-workspaces` under the harness home);
  pre-0.6 data under `~/.dsh/remote-workspaces` is migrated automatically on first run.
### Sync performance
- `rw_sync` / `rw_push` are **incremental** — files whose size+mtime match are skipped;
  local mtime is aligned on download so repeated syncs are cheap.
- New `maxFileBytes` cap (default 50 MiB) skips oversized files instead of yanking them
  into the mirror.
- Directory sweeps run with **bounded parallelism** (4-way) per level.
### New tools
- `rw_exec` accepts `cwd` and defaults to the current remote workspace.
- `rw_search(pattern, path?, glob?, ignoreCase?)` — portable recursive grep.
- `rw_download(path, localPath?)` / `rw_upload(localPath, path)` — single-file transfers.

## 0.5.7 — 2026-08-15
- **Fix boot crash (regression in 0.5.5/0.5.6):** tool schemas again use the DSH value-schema
  DSL form — `required: true` on leaf properties (the compiler derives the `required[]` array).
  The 0.5.5 "fix" moved `required` to a top-level array, which the DSL rejects
  (`schema.required is not supported by the value schema DSL`), making `dsh web` fail to boot
  with dsh-remote installed. Verified against the official `valueSchemaSpecToJsonSchema`
  compiler for both `parameters` and `output` schemas.

## 0.5.6 — 2026-08-15
- README previews now load from the jsDelivr CDN (`cdn.jsdelivr.net/gh/...`) instead of
  `raw.githubusercontent.com`, which is blocked/unstable in many networks. npm page README
  updated to match.

## 0.5.5 — 2026-08-15
- **Compliance fixes from the WhaleHarness audit** (https://github.com/flymysql/dsh-remote/issues/1):
  - Tool schemas no longer put `required: true` on leaf properties — required fields are now
    declared as a top-level `required: [ ... ]` array (the DSH-supported form).
  - Removed the implicit `~/.ssh/id_rsa` private-key default. `privateKeyPath` is now used
    **only when explicitly provided**; otherwise the plugin requires a password and fails with a
    clear message instead of silently reading a real key off disk.

## 0.5.4 — 2026-08-15

- **Publish metadata** — added `homepage` / `repository` / `author` / `bugs` so the
  npm page links back to the GitHub repo.

## 0.5.3 — 2026-08-15

### Workspace directory picker (fills the native “Add workspace” flow)
- The picker now renders as a **centered modal** (opaque panel + scrim), so it is
  never squeezed into the narrow sidebar.
- **Opens on the 本机 (local) tab** by default; the 远程 tab is one click away.
- **远程 / Remote**:
  - Path field **auto-prefills `/`** with a **live completion list** — selecting a
    directory immediately reveals its next level (OS/VSCode-style cascade).
  - A **浏览…** floating browser (opaque, height-capped, scrollable, follows symlinks)
    fills the field without committing; you review / edit, then **设为远程工作区**.
  - Fix: the modal no longer clips the native machine `<select>` dropdown.
- Real (desensitized, placeholder host) screenshot published in README.

## 0.5.2 — (baseline)
- Multi-machine SSH registry (add / edit / delete / set-current).
- `rw_info` `rw_connect` `rw_pick_workspace` `rw_list_dir` `rw_read_file`
  `rw_write_file` `rw_exec` `rw_sync` `rw_push` `rw_disconnect`.
- **测试连接** test-connection button. Password stored locally, never echoed.
- Directory-flow holes injected (client) at priority −100 — no `dsh-workspace`
  core is modified.
