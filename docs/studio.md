# dsh-remote 2.1 远程工作台

## 升级到 2.1.2

沿用已有 SSH 配置和工作区。先保存编辑，在本地安装插件，重启 DSH Web 并刷新页面。

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.1.2
```

文件浏览、编辑和终端仍可独立使用。先打开「AI 工作记录」查看会话，实时资源和「手动工具」需要远端 POSIX 环境及 Python 3.9+。如需回退，先停止定时计划，再按本文末尾的步骤操作。

如果使用 OpenSSH，请在升级前检查 `<DSH_HOME>/remote-workspaces/known_hosts`。文件存在时，2.1 会同时读取它和 `~/.ssh/known_hosts`，临时覆盖自定义的 `UserKnownHostsFile`。任一文件中的普通密钥匹配都可能通过校验。请核实指纹，确认所需记录都已迁入 SSH 配置指定的文件后，再移走旧文件。原生后端的 JSON 记录不受影响。

在 Windows 上连接 POSIX 远端时，可以直接打开会话中指向本地报告的盘符和 UNC 链接。镜像内文件仍从远端读取。如果同步状态损坏，自动推送会暂停。请先对比本地和远端文件，确认要保留的改动，再手动推送。

### #512 前的两阶段迁移

2.1.2 包含 #522 的事务性 bundled 更新器，运行依赖及其版本范围与 2.1.1 相同，不包含 ssh2 2.x 升级。维护者评估后续依赖变更版之前，应让 2.1.2 在 npm `latest` 至少保留一个完整的自动更新检查周期，不要将两个阶段背靠背发布或放量。

离线、关闭自动更新或更新失败的安装都可能错过中间版；**2.1.0 及更早版本还缺少 #474 依赖漂移 guard**。如果这些安装直接自动跳到依赖发生变化的 `latest`，可能留下混合依赖树。两阶段迁移只降低风险，不保证直接跳版安全。

维护者明确放行后续依赖变更版后，错过 2.1.2 的用户必须在启动 DSH 或启用自动更新之前完成手动迁移。先停止 DSH 并保持自动更新关闭，依次执行：

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.1.2
dsh plugin --profile web add --save-exact dsh-remote@latest
```

第二条命令只用于维护者已经放行的依赖变更版 `latest`。验证安装后，才能重启 DSH 并重新启用自动更新。这项手动迁移是必要的风险缓解措施，不是跳版安全保证；恢复 marker 的处理见[自更新修复](self-heal.md)。

## 从这里开始

2.1 支持在文件树顶部切换 Git 工作树。文件树、搜索和相对链接跟随选择，Agent 仍在原会话目录工作。在 Git 页签选择「提交历史」可逐文件查看差异。合并提交展示相对第一父提交的改动。

在 DSH Web 打开已绑定 SSH 工作目录的会话。对话末尾会自动汇总已记录的编辑和命令。点击「查看过程」回看该轮，或从文件树、文件页和 Git 改动页打开「AI 工作记录」跟随最新一轮。

时间线展示远程工具调用的结果、耗时和编译诊断，耗时条以本轮最长的一项为基准。展开文件查看修改，展开事件查看已记录的输出。命令成功数按调用次数统计。同一主机和工作目录中，相同命令失败后又成功时会标记「重试成功」。这不能证明全部测试都已通过。

概览、代码影响、构建测试、性能、交付物列表和架构视图读取当前会话已加载的记录，不会重新执行命令或启动语言服务器。文件统计只包含已记录的成功编辑，多次编辑按次累计。Shell 写入和历史记录中缺失的内容可能没有显示。

## 八个展示视图

| 视图 | 数据和解读 |
|---|---|
| 概览 | 展示本轮目标、最新成功写入的 todo_write 计划、执行中步骤、阻塞和最近测试。没有计划时仅统计已观察到的调用，不估算任务完成百分比。 |
| 代码影响 | 从成功编辑的差异上下文提取模块、附近定义、依赖及调用名。可能的调用方按其他改动文件里的同名调用匹配。只覆盖可见片段，重载、跨文件解析和动态调用可能不准确。 |
| 构建测试 | 按次展示命令结果、诊断和重试。支持 Node/TAP、pytest、CTest 等摘要。通过率为通过数除以通过数与失败数之和，跳过数单列。未识别用例数时不推测通过率。 |
| 性能 | 从本轮最近 120 次调用的命令输出识别 QPS、P99、吞吐量、延迟和 Go Benchmark 等。每条曲线按主机、目录、名称及单位区分，最多 24 组，每组 240 点。首末变化率只反映样本差异，工作负载和参数是否可比由读者判断。 |
| 资源 | 展示当前绑定主机的 CPU、内存、工作区磁盘和非回环网络。Linux 使用 /proc，有可用 nvidia-smi 时报告 NVIDIA GPU 及显存，macOS 使用系统计数器。仅页面可见时通过 SSH 和 Python 3.9+ 每 5 秒采样，保留最近 60 次。切走暂停，关闭面板后丢弃。CPU 和网络速率需要两个有效样本。内存为系统口径的估算值，网络为各接口合计，可能包含虚拟接口。 |
| 多 Agent | 展示本轮委派工具记录和本次宿主运行期间由当前会话创建的工作树会话。打开时每 5 秒向宿主读取子会话的状态和最近事件，显示任务、计划、调用和可见回答摘要。回看历史轮次时实时部分仍对应当前会话。 |
| 交付物 | 从成功编辑、命令输出、编译器目标、重定向和回答链接提取候选路径。明确点击后才读取或下载绝对路径，不自动运行 HTML 或可执行文件。 |
| 架构 | 从编辑片段推断模块依赖和调用链。可识别 AI 回答中的简单箭头关系和消息序列，复杂 Mermaid 语法可能无法识别。 |

例如，以下命令输出会自动生成两条按样本排列的曲线。

```text
baseline QPS=1200 P99=8.4 ms
candidate QPS=1450 P99=7.2 ms
```

AI 回答中单独成行的 `Client -> API -> Store` 可展示调用关系，`Client->>API: read` 和 `API-->>Client: result` 可生成带方向的消息时序。

## 手动工具

在「AI 工作记录」右上角进入「手动工具」。从文件页进入时会带入当前路径和光标位置。

本版在 DSH 0.3.0-rc.3 上验收。手动工具通过已有的 SSH 连接在 POSIX 远端调用 `python3 -I -`，要求 Python 3.9 及以上。没有常驻安装程序。浏览器和宿主之间复用 DSH 的连接授权。没有项目绑定、处于只读模式、已改用官方 SSH 时，工作台不执行远端命令。设置页不会因为工作台而自动登录。原有文件浏览、编辑和终端仍可独立使用。

如需从 GitHub Release 的压缩包安装，将示例路径换成实际的绝对路径，重启 Web 后刷新页面。

```sh
dsh plugin --profile web add /path/to/dsh-remote-2.1.2.tgz
dsh web
```

## 保护和审查修改

- **快照**　首次使用建议手动记录一次基线，修改后再记录一次。选择两个时间点查看工作区净变化。可下载所选文本补丁、撤销单个变化块或恢复所选文件。基线在左，从较晚状态恢复到基线。撤销只改工作区，Git 暂存区不变。
- **自动记录**　在当前会话打开「按轮自动快照」。本轮第一个受支持的远程写操作或 `rw_exec` 之前记录一次，结束时再记录一次。宿主重启、会话释放后需要重新开启。后台任务、外部进程和其他人的编辑也可能出现在对比中。记录失败会在历史中提示，不中断 Agent。
- **范围**　使用 Git 列出跟踪文件和未被忽略的新文件。每次最多 30000 条路径、128 MiB 内容，每个普通文件最多 1 MiB。跳过符号链接和不支持的文件。内容较大或二进制时不生成文本补丁。每个会话保留最近 24 份，按内容哈希去重。快照包含真实源码，启用前请确认远端存储范围合适。
- **冲突**　恢复前逐个验证当前内容和模式，写入前再次校验。后续编辑会阻止覆盖。多文件恢复不具备跨进程事务保证。目录已删除时先手动重建。修改块部分恢复后，需要新快照再比较。
- **自动刷新**　文件树可对根目录及展开目录开启定时刷新，最多 12 个目录。文本编辑器的刷新图标可以跟踪远端版本。打开草稿后遇到外部编辑会显示冲突。窗口不可见时暂停轮询。

## 任务、流水线和容器

1. 在「任务」中输入命令及超时，核对目标与命令后确认。进程在远端独立运行。关闭 SSH 后可回到同一会话查看输出、退出码和编译诊断。输入工作区相对路径可下载构建产物。
2. 任务默认超时 24 小时，最长 7 天，保留前 8 MiB 的合并输出。停止时请求远端监督进程终止任务进程组。宿主机重启、远端进程回收策略或磁盘故障可能中断任务。心跳丢失后状态为 unknown，需要核实远端，不会自动重提交。
3. 可在「任务」中列出运行中的 Docker 容器，指定容器和容器内目录执行命令。需要会话完全访问权限和远端 Docker 权限。工作区需要预先挂载。停止 Docker 客户端不能保证容器内子进程退出。
4. 在「流水线」逐行配置步骤，或展开高级配置编辑 JSON。可从其他会话的流水线页复制目标 sessionId。依赖只允许指向前面已定义的步骤，可用逗号分隔。省略 sessionId 使用当前会话。确认后按已审查的目标执行。每步单独检查绑定，前置步骤失败时跳过依赖它的步骤。各主机需要自行准备相同代码或明确的产物传输步骤。
5. 每个计划最多 16 步。间隔 0 表示只执行一次。重复任务间隔最短 5 分钟，从上次完成后计时。定时调度依赖 DSH 宿主运行和对应会话可用。关闭浏览器不影响调度。重启宿主后重新读取记录，通过相同任务 ID 跟踪远端执行。停止计划会取消定时并尝试终止还在运行的步骤。计划正文会写入宿主磁盘，请勿在命令中放入密钥。

```json
[
  {"name":"build","command":"make -j4"},
  {"name":"test","command":"make test","dependsOn":["build"]},
  {"name":"lint","command":"make lint"}
]
```

「预览」通过当前 SSH 连接，将远端回环服务映射到 DSH 宿主的回环地址。两侧端口范围 1024–65535。需要在 DSH 宿主上使用浏览器。服务禁止 iframe 时可另开标签。用完点击「关闭预览」。

## Git 和并行开发

Git 浏览页保持只读。进入工作台后，使用会话的仓库根目录。选中文件可按块暂存、查看历史和归属。先审查暂存区再提交。暂存内容变更后需要重新审查。支持分支、储藏、提交比较、拣选、回退、冲突三方内容查看和手动编辑。推送到 origin 的同名分支。创建草稿 PR 或 MR 依赖远端已授权的 gh 或 glab，目标分支由用户填写。外部操作和本地 Git 写操作均需要用户确认。

「并行开发」需要完全访问权限，因为工作树位于原仓库目录之外。每个任务使用独立分支和 DSH 会话。展开「批量启动 Agent」，每行填写工作树名、竖线、任务。每批最多六个。工作树从当前 HEAD 创建，不包含主目录尚未提交的修改。每个新会话按宿主规则取得自己的权限，父会话使用的模型会被选中。

```text
parser | 修复解析器处理空输入的行为，运行单元测试
fixtures | 为边界条件补上回归样例
```

查看工作树状态及提交，先在对应会话中检查并提交结果。回到主会话比较或合并分支。清理前先停掉任务，系统会检查工作目录、忽略文件及合并状态。不会强制删除有未提交内容的工作树。

## 代码智能与调试

查询以远端已保存版本为准。行、列从 1 开始。每次查询单独启动语言服务器，结果取决于服务器、依赖和索引状态。大型项目首次查询可能超时。C/C++ 项目建议准备 compile_commands.json。

| 语言 | 远端程序 |
|---|---|
| C、C++ | clangd |
| Python | pyright-langserver |
| Go | gopls |
| Rust | rust-analyzer |
| TypeScript、JavaScript | TypeScript 7 的 tsc --lsp，或 typescript-language-server 与兼容的 tsserver |

支持定义、引用、符号、悬浮信息、签名、补全候选和诊断。重命名先预览受影响的文件，再做版本校验。仅支持工作区内的文本编辑。断点运行需要带调试符号的可执行文件及 LLDB 或 GDB。每次启动独立进程，在断点后执行指定次数的单步并返回栈、参数和局部变量。

## 数据和回退

- 远端数据位于 `~/.dsh-remote-studio/<hash>/`。其中有快照、内容对象、任务日志和独立工作树。不要直接删除包含 Git 工作树的目录。先通过面板移除已合并的工作树，停止任务并清理记录。
- 宿主流水线保存在 `$DSH_HOME/studio-flows/`。回退前停止定时计划，按需保留日志。回退不会自动删除远端数据或停止已分离的进程。
- Agent 可用 `rw_studio` 查看任务和日志、等待任务、查看快照差异、工作树或调用语言查询。它不能提交新的工作台任务、创建 PR 或撤销文件。
- 仅在信任的项目中运行构建、Git、语言服务器和调试器。远端程序使用已登录账户的权限。工作台没有额外的远程操作系统隔离层。

以下回退命令适用于 DSH 0.3.0-rc.3 等仍兼容 1.6.12 的宿主。DSH 0.3.0-rc.4 需要保留 2.0.1 或其他明确支持 rc.4 的版本。

```sh
dsh plugin --profile web add --save-exact dsh-remote@1.6.12
```

## English

To upgrade to 2.1.2, save your edits, run `dsh plugin --profile web add --save-exact dsh-remote@2.1.2` locally, restart DSH Web and refresh the page. Existing SSH settings and workspaces carry over.

If you use OpenSSH, check for `<DSH_HOME>/remote-workspaces/known_hosts`. While that file exists, 2.1 checks both it and `~/.ssh/known_hosts` in place of custom `UserKnownHostsFile` settings. Either file can supply a matching key. Verify fingerprints and migrate the records you need to your configured SSH files before moving the legacy file aside.

On Windows with a POSIX remote, drive and UNC links outside the mirror open local reports. Files inside the mirror still come from the remote. If sync state is corrupt, automatic pushes pause. Compare both copies and decide which changes to keep before pushing manually.

### Staged migration before #512

2.1.2 contains the #522 transactional bundled updater, with runtime dependencies and ranges unchanged from 2.1.1; it does not include an ssh2 2.x upgrade. Before a maintainer evaluates the later dependency-changing release, keep 2.1.2 on npm `latest` for at least one complete automatic update-check cycle. Do not publish or promote the two stages back to back.

Offline installations and installations with automatic updates disabled or failed can miss the intermediate release. Updaters in **2.1.0 and earlier also lack the #474 dependency-drift guard**. If they directly auto-apply a dependency-changing `latest`, they can leave a mixed dependency tree. Two stages reduce this risk but do not make a direct jump safe.

Once a maintainer has explicitly approved the later dependency-changing release, users who missed 2.1.2 must complete manual migration before starting DSH or enabling automatic updates. Stop DSH, keep automatic updates disabled, and run:

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.1.2
dsh plugin --profile web add --save-exact dsh-remote@latest
```

Use the second command only for the dependency-changing `latest` approved by the maintainer. Verify the installation before restarting DSH and re-enabling automatic updates. This migration is a required mitigation, not a guarantee that skipping releases is safe. See [self-update recovery](self-heal.md) for recovery-marker handling.

Switch worktrees in the file tree to browse a different checkout while the agent keeps its original working directory. In the Git panel, **Commit history** shows per-file diffs against the first parent.

Open **AI activity** from the remote file tree, file view or Git panel. Overview, Impact, Checks, Benchmarks, Artifacts and Architecture use the loaded transcript. Symbol names and diagram edges are inferred from visible edits and simple arrow notation. Only opening or downloading a file reads its contents. The Agents view combines recorded delegations with the host’s live worktree sessions. Resources samples the current SSH host through Python every five seconds while visible and keeps at most 60 samples in memory. GPU reporting requires NVIDIA tools on Linux. Command totals count attempts, including failed retries. File totals cover recorded edits only. **Manual tools** target DSH Web 0.3.0-rc.3 on POSIX SSH hosts with Python 3.9+. Select the plugin SSH backend and a writable session. Worktrees and containers require full access. Existing SSH and SFTP features remain independent.

- **Snapshots** compare Git-tracked and unignored files. Capture manually or opt into capture around agent edits for this session. Restore selected files or a hunk after reviewing other writers’ changes. Maximum 24 snapshots, 1 MiB per file and 128 MiB per capture. Restore checks the current revision and leaves the Git index alone.
- **Tasks** run detached on the remote and retain the first 8 MiB of logs. Choose an existing Docker container and its working directory to run a container task. Stopping the Docker client may leave container processes running.
- **Git** supports staging, committing, branches, stash, conflicts, pushes and draft PRs or MRs through configured gh or glab clients. **Agents** creates up to six independent worktrees and sessions per batch. Commit before merging, stop running tasks and remove only clean, merged worktrees.
- **Language** queries saved files through clangd, Pyright, gopls, rust-analyzer or TypeScript. Breakpoint runs launch a fresh program with LLDB or GDB.
- **Workflows** use the current session or another session ID per step. Review targets and commands. Schedule intervals start at five minutes. The DSH host and referenced sessions must be available. Arrange code and artifact transport explicitly. **Preview** opens a loopback-only SSH tunnel for a browser on the DSH host.
- Plans under `$DSH_HOME/studio-flows/` contain commands. Keep secrets out. Remote data lives under `~/.dsh-remote-studio/`. Stop schedules and jobs before rolling back. DSH 0.3.0-rc.4 cannot load 1.6.12 or 2.0.0. Do not delete active worktrees.
