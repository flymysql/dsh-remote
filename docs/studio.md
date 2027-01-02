# dsh-remote 远程工作台

## 升级到 2.9.1

新版从项目选择器找回已记录的任务，欢迎页直接进入文件和 AI 工作记录。流水线丢失启动回执时仍会核对原任务。取消后续调度与进程退出分别显示。回退前请确认所有在途任务已经结束。

DSH 0.4.0-rc.2 从 dsh-remote 2.6.1 起获得支持。如需回退到 2.6.1，可继续使用 rc.2，但该版本不含 SVN 面板和 #701 切换修复。

1.x 和旧版 2.x 可直接升级到 2.9.1。沿用已有 SSH 配置和工作区。先保存编辑，在本地安装插件，重启 DSH Web 并刷新页面。

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.9.1
```

文件浏览、编辑和终端仍可独立使用。先打开「AI 工作记录」查看会话，实时资源与项目验收需要远端 POSIX 环境及 Python 3.9+。如需回退，先停止定时计划，再按本文末尾的步骤操作。

如果使用 OpenSSH，请在升级前检查 `<DSH_HOME>/remote-workspaces/known_hosts`。文件存在时，插件会同时读取它和 `~/.ssh/known_hosts`，临时覆盖自定义的 `UserKnownHostsFile`。任一文件中的普通密钥匹配都可能通过校验。请核实指纹，确认所需记录都已迁入 SSH 配置指定的文件后，再移走旧文件。原生后端的 JSON 记录不受影响。

在 Windows 上连接 POSIX 远端时，可以直接打开会话中指向本地报告的盘符和 UNC 链接。镜像内文件仍从远端读取。如果同步状态损坏，自动推送会暂停。请先对比本地和远端文件，确认要保留的改动，再手动推送。

## 项目验收

从 2.8.0 起，在原会话查看执行位置、验收结果和原任务日志。

1. **确认执行位置。** 会话头部显示项目名，悬停看完整路径。切换文件树里的工作树只改变浏览位置。当两者不同时，可以「回到 Agent 目录」，也可以「查看工作树会话」，核对受管工作树后再打开相应会话。原会话仍绑定原目录。
2. **从改动开始。** 最近一轮远程编辑或命令结束后，点「验收当前项目」。也可以从「AI 工作记录」进入。展开编辑记录查看对话里的修改，点「查看工作区差异」回到执行目录的版本改动。工作区可能包含其他人或其他工具的修改。
3. **先看，再运行。** 在可信的小型 CMake 项目里点「预览项目检查」，核对目录、文件数量、大小和固定命令。预览只读取输入。五分钟内确认一次。启动前再次核对执行位置、权限和输入。输入已变时，重新预览。响应丢失时，先按原任务编号核实。
4. **离开再回来。** 在项目选择器按会话名或任务编号搜索。打开记录，核对位置、状态和原始日志。对 CTest 结果可重新核对项目输入。只有重新预览并确认后才会开始新检查。

浏览器原有的 24 个本地快捷入口继续可用。移除本地入口不会停止任务或删除宿主历史。旧版本未记录的任务不会自动导入。

### 对照当前改动与最近检查（2.10.0 开发版）

从对话末尾、AI 工作记录或执行目录的 Git / SVN 差异页打开「验收当前项目」。从差异页进入时可点「返回差异」继续查看刚才的文件。从验收页点「查看工作区差异」后，点「返回验收」会重新读取原任务。切到其他工作树、Git 暂存区或提交历史时，先回到实际执行目录的工作区改动。

「最近检查」按时间倒序列出本会话、当前工作区、执行目标和权限下最多五条 CTest 记录。每条记录回答两个问题。

- **当时跑得怎样？** 显示任务编号、时间、通过数和总数。缺少完整用例数据或存在跳过用例时显示「部分验证」。无法确认退出状态时显示「待核实」。
- **当前输入还一样吗？** 查看「输入一致」「输入已变化」或「输入未核实」。即使上次 2/2 通过，之后新增未跟踪文件也可能让这份结果过期。输入一致只说明核对时的项目输入与检查副本一致，无法证明每个改动文件都被测试覆盖。

选择旧记录会重新核对原任务，可查看当时的输入摘要和原任务日志。点「查看最近检查」回到最新一次。切换记录、返回差异页或刷新均不会启动新的构建或测试。预览并明确确认后才会启动新任务。若原任务回执缺失，先核实该任务，不能用其他记录代替。

保存文件、会话出现新一轮或窗口重新获得焦点后，需要点「重新核对」确认输入。检查仍在运行时只轮询任务状态，结束后统一核对输入。如果索引不可用或只有部分记录，面板会提示历史可能不完整。更换机器、目录或权限后请回到原会话检查绑定。

### 检查覆盖什么

需要插件管理的 POSIX SSH 会话、允许执行的会话权限、远端 Python 3.9+、CMake 和 CTest 3.21+ 以及所需的编译工具链。打开有顶层 `CMakeLists.txt` 的目录。官方 SSH 模式和选中的容器暂不支持此检查。

确认后，独立监控进程在远端任务私有目录内复制输入，配置、构建并运行测试，最长 30 分钟。**只运行你信任的项目。** 构建和测试脚本使用当前 SSH 用户的权限，能访问副本外的文件和网络。正常结束时清理副本，保留日志和结果。断电或强制杀死监控进程可能留下副本，此时先核实远端进程状态。

- 包含未跟踪和被忽略的文件，排除 `.git` 和顶层 `build`。上限为 2,048 个目录及文件、16 MiB 文件内容。链接、跨设备目录、特殊文件及常见敏感文件名会阻止预览。文件名检查无法识别所有密钥。依赖 Git 元数据、指定构建目录或自定义命令的项目请继续使用原有终端。
- 「重新核对」读取当前输入，不启动测试。比较文件内容和项目结构、可执行标记、目录身份、固定命令、工具标识与部分构建环境。改动后点「复验当前改动」才能启动新检查。这里无法证明外部库、系统环境或运行时依赖完全一致。
- 只有进程成功退出、JUnit 报告完整、至少一项测试且全部通过、无跳过或禁用项、输入核对一致时，才给出通过副本与本次核对一致的结论。以面板中的核对时间为准。保存远端文件、打开新一轮对话或重新聚焦窗口后，点「重新核对」确认当前输入。没有测试时 CTest 会报错，具体原因见原任务日志。普通命令日志中的成功字样不能作为项目验收依据。

## 找回 SSH 后台任务

在原父会话的文件树中切换到对应工作树，点击「查看工作树会话」，再点击「找回 SSH 任务」。需要完全访问权限。插件和 Unidock 需使用同一用户目录、相同 SSH 别名（未设别名时使用主机名）和远端绝对路径。工作树页会刷新远端目录，任务列表只读取本地回执，按计划创建时间倒序显示，每页十条。旧回执可能没有观测时间。结果未知时先刷新，避免重新提交。

点击「刷新状态」或「查看日志」才查询该任务。取消前需确认工作树和任务 ID。下载的是当前声明的产物文件，最大 1 MiB，校验摘要后交给浏览器保存。SSH 账号、实际主机、端口、工作树目录或分支不符时拒绝远端操作。若当前没有记录，请核对用户目录、目标与路径，或在原 CLI 使用 `unidock recipe-list`。

## 修复工作树关联

在原父会话切换到对应工作树，打开「查看工作树会话」。原会话未加载时，先试「恢复原会话」。若会话已改绑，打开指向原工作树的会话，点击「查找匹配会话」选择候选，也可手动填入会话 ID。点击「核对绑定」。核对主机、用户、端口、目录、分支和会话 ID，再点击「确认重新关联」。五分钟内有效。只有完整访问模式可以操作，仓库、分支或 Git 索引异常时请先修复工作树。

重新关联只修改父会话的索引。它不会移动目录、迁移任务、重放提示词，也不会把旧会话的任务授权给新会话。独立 CLI 的 SSH 后台任务按计划 ID 恢复，见 [Unidock](unidock.md#background-tasks-and-recovery)。

## 2.9.1 的 AI 工作记录

轮次正常结束后，同一主机和目录下有其他命令随后成功时，先前的非零退出记录标为「历史失败」。只有原命令重试成功才显示「重试成功」。

打开「AI 工作记录」后，可在以下三个页签之间切换。页面可见时，当前页签约每 4 秒刷新一次运行状态。暂时失联时提示实时状态不可用，并有限次重试。权限或目标变化时请重新打开面板核实。

- **进展** 汇总当前轮次的计划、编辑和验证结果。从「更多细节」进入代码影响、构建测试、性能曲线、机器资源、交付文件或调用架构。
- **预览** 在点击「打开」后通过 SSH 创建仅绑定 `127.0.0.1` 的临时转发，由系统分配空闲端口。浏览器应与 DSH 宿主在同一台机器上。切换页签后可继续查看。「关闭预览」只断开隧道，远端服务会继续运行。已绑定容器的服务需使用 host 网络，或发布可经宿主机 IPv4 回环访问的 TCP 端口。容器被替换时需重新绑定。
- **协作** 展示共享会话的成员、任务认领和最新消息。使用同一 `UNIDOCK_HOME` 的进程可共享看板。外部 Agent 在本机运行，使用自己的权限。工作区写入模式要求本地镜像，工作目录解析符号链接后必须仍在镜像内。

插件启动后默认检查本机的 Unidock CLI，缺少兼容版本时会通过 npm 在后台安装到 `~/.unidock/runtime`，可通过 `UNIDOCK_HOME` 指定其他根目录。启动 DSH 前设置 `DSH_REMOTE_AUTO_UNIDOCK=0` 或将插件配置 `autoInstallUnidock` 设为 `false` 可关闭自动安装。已有 CLI 仍可使用。编辑器的 MCP 配置需要[手动预览和应用](./unidock.md)。

## 从这里开始

2.1 支持在文件树顶部切换 Git 工作树。文件树、搜索和相对链接跟随选择，Agent 仍在原会话目录工作。在 Git 页签选择「提交历史」可逐文件查看差异。合并提交展示相对第一父提交的改动。

在 DSH Web 打开已绑定 SSH 工作目录的会话。对话末尾会自动汇总已记录的编辑和命令。点击「查看过程」回看该轮，或从文件树、文件页和 Git 改动页打开「AI 工作记录」跟随最新一轮。

时间线展示远程工具调用的结果、耗时和编译诊断，耗时条以本轮最长的一项为基准。展开文件查看修改，展开事件查看已记录的输出。命令成功数按调用次数统计。同一主机和工作目录中，相同命令失败后又成功时会标记「重试成功」。这不能证明全部测试都已通过。

进展中的历史记录、代码影响、构建测试、性能曲线、交付文件和调用架构使用已加载的会话数据，不会重新执行命令或启动语言服务器。文件统计只包含已记录的成功编辑，多次编辑按次累计。Shell 写入和历史记录中缺失的内容可能没有显示。

## 各视图的数据来源

| 视图 | 数据和解读 |
|---|---|
| 进展 | 展示本轮目标、最新成功写入的 todo_write 计划、执行中步骤、阻塞和最近测试。没有计划时仅统计已观察到的调用，不估算任务完成百分比。 |
| 预览 | 查看当前工作区的服务和运行状态。点击「打开」可建立临时 SSH 隧道。 |
| 协作 | 展示共享看板中的成员、任务和消息，以及本轮委派工具记录和本次宿主运行期间由当前会话创建的工作树会话。回看历史轮次时实时部分仍对应当前会话。 |
| 代码影响 | 从成功编辑的差异上下文提取模块、附近定义、依赖及调用名。可能的调用方按其他改动文件里的同名调用匹配。只覆盖可见片段，重载、跨文件解析和动态调用可能不准确。 |
| 构建测试 | 按次展示命令结果、诊断和重试。支持 Node/TAP、pytest、CTest 等摘要。日志计数仅供参考。跳过、输出不完整或通过数未知时不显示通过率。普通 CTest 汇总行无法区分通过与跳过，请在项目验收中核实结构化报告。 |
| 性能曲线 | 从本轮最近 120 次调用的命令输出识别 QPS、P99、吞吐量、延迟和 Go Benchmark 等。每条曲线按主机、目录、名称及单位区分，最多 24 组，每组 240 点。首末变化率只反映样本差异，工作负载和参数是否可比由读者判断。 |
| 机器资源 | 展示当前绑定主机的 CPU、内存、工作区磁盘和非回环网络。Linux 使用 /proc，有可用 nvidia-smi 时报告 NVIDIA GPU 及显存，macOS 使用系统计数器。仅页面可见时通过 SSH 和 Python 3.9+ 每 5 秒采样，保留最近 60 次。切走暂停，关闭面板后丢弃。CPU 和网络速率需要两个有效样本。内存为系统口径的估算值，网络为各接口合计，可能包含虚拟接口。 |
| 交付文件 | 从成功编辑、命令输出、编译器目标、重定向和回答链接提取候选路径。明确点击后才读取或下载绝对路径，不自动运行 HTML 或可执行文件。 |
| 调用架构 | 从编辑片段推断模块依赖和调用链。可识别 AI 回答中的简单箭头关系和消息序列，复杂 Mermaid 语法可能无法识别。 |

例如，以下命令输出会自动生成两条按样本排列的曲线。

```text
baseline QPS=1200 P99=8.4 ms
candidate QPS=1450 P99=7.2 ms
```

AI 回答中单独成行的 `Client -> API -> Store` 可展示调用关系，`Client->>API: read` 和 `API-->>Client: result` 可生成带方向的消息时序。
## 继续工作（2.9.1）

欢迎页显示当前项目。点击「浏览项目文件」进入文件树，或点击「查看 AI 工作记录」回看本轮工作。窄屏和标准侧栏也能直接进入。Git 和终端仍在各自的入口。

同一 DSH 宿主与用户目录下，项目选择器最多显示最近 100 次运行。它只查询本机索引和原会话的本地信息。换浏览器后仍可按项目和任务编号找回插件管理的 SSH 后台任务、CTest 检查及流水线。旧版宿主若不提供会话恢复接口，请先打开原会话。

- 打开详情时才恢复原会话并核对执行位置、权限和编号。位置或权限变化后请先恢复原绑定。打开记录不会重新运行原命令。
- CTest 的每次明确复验、定时流水线的每一轮都有独立记录。选择旧轮次会读取当时的原步骤。只展示仍获授权的 Unidock 交接引用。
- 「AI 工作记录 → 预览」仅在有相应任务时提供停止操作。取消定时计划后，若仍提示进程退出待核实，请检查原主机。关闭端口预览只会断开转发。
- 宿主将每次运行的标识、目标摘要、权限和最近 16 次状态变化保存在 `$DSH_HOME/studio-task-index/`。索引不保存命令、路径、提示词或日志。保留最近 256 条已结束记录，未确认项单独保留。损坏的条目单独隔离。启动前设置 `DSH_REMOTE_TASK_INDEX=0` 可关闭索引。
- 既有计划与后台任务不会因界面调整而停止。新版不再提供创建快照、运行命令、调试、编排流水线或设置端口转发的独立表单。可在对话中描述需求，或在终端直接操作。

## 数据和回退

- 远端数据位于 `~/.dsh-remote-studio/<hash>/`。其中有快照、内容对象、任务日志和独立工作树。不要直接删除包含 Git 工作树的目录。先停止相关任务。确认分支已合并、工作树没有未保存的改动后，在原仓库用 `git worktree remove <工作树路径>` 移除工作树。
- 宿主流水线保存在 `$DSH_HOME/studio-flows/`。回退前停止定时计划，按需保留日志。回退不会自动删除远端数据或停止已分离的进程。
- Agent 可用 `rw_studio` 查看任务和日志、等待任务、查看快照差异、工作树或调用语言查询。它不能提交新的工作台任务、创建 PR 或撤销文件。
- 仅在信任的项目中运行构建、Git、语言服务器和调试器。远端程序使用已登录账户的权限。工作台没有额外的远程操作系统隔离层。

DSH 0.4.0-alpha.2、0.4.0-alpha.3 和 0.4.0-rc.1 需要 2.2.1 或明确兼容的后续版本。回退至 2.2.1 时，在原 profile 手动安装 `dsh-remote@2.2.1`，详见[升级指南](./migration-1.0.md)。DSH 0.4.0-alpha.1 也可使用 2.2.0。以下回退命令适用于 DSH 0.3.0-rc.3 等仍兼容 1.6.12 的宿主。支持 DSH 0.3.0-rc.4 的最低插件版本是 2.0.1，支持 0.3.0-rc.5 的最低版本是 2.1.2。

```sh
dsh plugin --profile web add --save-exact dsh-remote@1.6.12
```

## English

Workflow steps retain their original job IDs across lost replies. Cancelling a schedule can leave a worker running. If its exit is unconfirmed, check the original log and target, then reconnect and select **AI activity → Preview → Stop and unschedule → Confirm stop**. Keep the record until the exit is confirmed. Activity reports show observations from command logs. A current project check requires a complete report bound to the checked inputs.

### Project review

Switching the file tree to another checkout leaves the Agent in its original directory. Check the two paths, return to the Agent root or review the managed worktree's session. After the latest remote edit or command, select **Review current project**. Expand recorded edits or open the execution directory's working tree changes. Select **Preview project check** to see the exact command before confirming one run within five minutes.

Use a trusted, small project with a top-level `CMakeLists.txt`, Python 3.9+, CMake/CTest 3.21+ and a toolchain on a plugin-managed POSIX SSH host. Requires permission to execute. Official SSH and selected containers are unsupported. The private copy includes untracked and ignored files except `.git` and top-level `build`. Limits are 2,048 entries and 16 MiB. Links, cross-device entries, special files and common sensitive filenames block the check. **Build scripts run with the SSH user's privileges and may access files and networks outside the copy.** The supervisor removes the copy on normal completion. A power loss or forced termination may leave it behind.

Only a successful exit, a complete JUnit report with at least one test, no failures or skips, and matching inputs support a match at review time. File content, project structure, executable flags, directory identity, the command, tool metadata and selected environment variables are checked. External dependencies may differ. **Refresh result** compares inputs without launching a job.

### Continue work (2.9.1)

The welcome tab links directly to files and AI activity. The project picker shows up to 100 recent managed SSH, CTest and workflow runs across browsers using the same DSH home. The list reads local records only. Opening an item can restore its original session, checks its current permissions and target, and reads the selected attempt without running the command again. On older hosts open the original session first. Existing browser shortcuts remain independent.

Each explicit CTest retry and each workflow iteration keeps its own run and step IDs. Only currently authorized Unidock references appear. The host stores identifiers, target fingerprints, policy and up to 16 state changes per run in `$DSH_HOME/studio-task-index/`. It keeps up to 256 finished records plus unresolved submissions. Set `DSH_REMOTE_TASK_INDEX=0` before startup to disable indexing. Missing or damaged entries never trigger a retry.

Use **AI activity → Preview** to stop existing work. Confirm a remote process has exited before starting another run. Closing a preview only closes its tunnel. Existing schedules continue until stopped. Use chat or the terminal for new commands.

### Installation and existing workflows

DSH 0.4.0-rc.2 support started in dsh-remote 2.6.1. You can keep rc.2 when rolling back to 2.6.1, which lacks the SVN panel and the switch fix for #701.

To upgrade to 2.9.1, save your edits, run `dsh plugin --profile web add --save-exact dsh-remote@2.9.1` locally, restart DSH Web and refresh the page. Existing SSH settings and workspaces carry over.

Open **AI activity** and choose **Progress**, **Preview** or **Team**. Other reports are under **More**. Quick preview uses an available IPv4 loopback port on the DSH host. Closing it releases the tunnel and keeps the service running. Bound Docker services require host networking or a published TCP port reachable over IPv4 loopback. See [Unidock setup and opt-out](./unidock.md) for local agent permissions and private CLI installation.

If you use OpenSSH, check for `<DSH_HOME>/remote-workspaces/known_hosts`. While that file exists, the plugin checks both it and `~/.ssh/known_hosts` in place of custom `UserKnownHostsFile` settings. Either file can supply a matching key. Verify fingerprints and migrate the records you need to your configured SSH files before moving the legacy file aside.

On Windows with a POSIX remote, drive and UNC links outside the mirror open local reports. Files inside the mirror still come from the remote. If sync state is corrupt, automatic pushes pause. Compare both copies and decide which changes to keep before pushing manually.

Switch worktrees in the file tree to browse a different checkout while the agent keeps its original working directory. In the Git panel, **Commit history** shows per-file diffs against the first parent.

Open **AI activity** from the remote file tree, file view or Git panel. Historical data in Progress, Impact, Checks, Benchmarks, Artifacts and Architecture comes from the loaded transcript. Symbol names and diagram edges are inferred from visible edits and simple arrow notation. Only opening or downloading a file reads its contents. Team shows shared tasks, owners and messages alongside recorded delegations and live worktree sessions. Resources samples the current SSH host through Python every five seconds while visible and keeps at most 60 samples in memory. GPU reporting requires NVIDIA tools on Linux. Command totals count attempts, including failed retries. File totals cover recorded edits only. Live task inspection requires POSIX SSH hosts with Python 3.9+. Select the plugin SSH backend and a writable session. Worktrees and containers require full access. Existing SSH and SFTP features remain independent.

- Plans under `$DSH_HOME/studio-flows/` contain commands. Keep secrets out. Remote data lives under `~/.dsh-remote-studio/`. Stop schedules and jobs before rolling back. On DSH 0.4.0-alpha.2, 0.4.0-alpha.3 or 0.4.0-rc.1, keep 2.2.1 or a later compatible version. To roll back to 2.2.1, reinstall `dsh-remote@2.2.1` in the same profile. See the [upgrade guide](./migration-1.0.md). DSH 0.4.0-alpha.1 can also load 2.2.0. The earliest compatible plugin is 2.0.1 for DSH 0.3.0-rc.4 and 2.1.2 for DSH 0.3.0-rc.5. Do not delete active worktrees.
