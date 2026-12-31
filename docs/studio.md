# dsh-remote 远程工作台

## 升级到 2.8.2

新版会在流水线丢失启动回执时核对原任务。取消后续调度与进程退出分别显示。回退前请确认所有在途任务已经结束。

DSH 0.4.0-rc.2 从 dsh-remote 2.6.1 起获得支持。如需回退到 2.6.1，可继续使用 rc.2，但该版本不含 SVN 面板和 #701 切换修复。

1.x 和旧版 2.x 可直接升级到 2.8.2。沿用已有 SSH 配置和工作区。先保存编辑，在本地安装插件，重启 DSH Web 并刷新页面。

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.8.2
```

文件浏览、编辑和终端仍可独立使用。先打开「AI 工作记录」查看会话，实时资源和「手动工具」需要远端 POSIX 环境及 Python 3.9+。如需回退，先停止定时计划，再按本文末尾的步骤操作。

如果使用 OpenSSH，请在升级前检查 `<DSH_HOME>/remote-workspaces/known_hosts`。文件存在时，插件会同时读取它和 `~/.ssh/known_hosts`，临时覆盖自定义的 `UserKnownHostsFile`。任一文件中的普通密钥匹配都可能通过校验。请核实指纹，确认所需记录都已迁入 SSH 配置指定的文件后，再移走旧文件。原生后端的 JSON 记录不受影响。

在 Windows 上连接 POSIX 远端时，可以直接打开会话中指向本地报告的盘符和 UNC 链接。镜像内文件仍从远端读取。如果同步状态损坏，自动推送会暂停。请先对比本地和远端文件，确认要保留的改动，再手动推送。

## 项目验收

从 2.8.0 起，在原会话查看执行位置、验收结果和原任务日志。

1. **确认执行位置。** 会话头部显示项目名，悬停看完整路径。切换文件树里的工作树只改变浏览位置。当两者不同时，可以「回到 Agent 目录」，也可以「查看工作树会话」，核对受管工作树后再打开相应会话。原会话仍绑定原目录。
2. **从改动开始。** 最近一轮远程编辑或命令结束后，点「验收当前项目」。也可以从「AI 工作记录」进入。展开编辑记录查看对话里的修改，点「查看工作区差异」回到执行目录的版本改动。工作区可能包含其他人或其他工具的修改。
3. **先看，再运行。** 在可信的小型 CMake 项目里点「预览项目检查」，核对目录、文件数量、大小和固定命令。预览只读取输入。五分钟内确认一次。启动前再次核对执行位置、权限和输入。输入已变时，重新预览。响应丢失时，先按原任务编号核实。
4. **离开再回来。** 在同一浏览器的远程项目选择器中，搜索会话标题或任务编号，点「找回任务」。插件切回原会话，核对目标后读取原日志。CTest 任务可继续点「核对测试结果」。不会重新执行命令。只能找到本浏览器记录、仍可匹配原会话和最近项目的 Studio 主机任务。原会话或绑定变化时，先恢复原会话。Unidock 任务按下一节操作。

浏览器最多保留 24 个快捷入口，默认展示 3 个。每条只保存会话和任务编号、工作区及目标标识、时间。移除入口不会停止任务或删除服务器上的记录。阻止本地存储时可从原会话的任务列表查找。

### 检查覆盖什么

需要插件管理的 POSIX SSH 会话、允许执行的会话权限、远端 Python 3.9+、CMake 和 CTest 3.21+ 以及所需的编译工具链。打开有顶层 `CMakeLists.txt` 的目录。官方 SSH 模式和选中的容器暂不支持此检查。

确认后，独立监控进程在远端任务私有目录内复制输入，配置、构建并运行测试，最长 30 分钟。**只运行你信任的项目。** 构建和测试脚本使用当前 SSH 用户的权限，能访问副本外的文件和网络。正常结束时清理副本，保留日志和结果。断电或强制杀死监控进程可能留下副本，此时先核实远端进程状态。

- 包含未跟踪和被忽略的文件，排除 `.git` 和顶层 `build`。上限为 2,048 个目录及文件、16 MiB 文件内容。链接、跨设备目录、特殊文件及常见敏感文件名会阻止预览。文件名检查无法识别所有密钥。依赖 Git 元数据、指定构建目录或自定义命令的项目请继续使用原有手动工具。
- 「重新核对」读取当前输入，不启动测试。比较文件内容和项目结构、可执行标记、目录身份、固定命令、工具标识与部分构建环境。改动后点「复验当前改动」才能启动新检查。这里无法证明外部库、系统环境或运行时依赖完全一致。
- 只有进程成功退出、JUnit 报告完整、至少一项测试且全部通过、无跳过或禁用项、输入核对一致时，才给出通过副本与本次核对一致的结论。以面板中的核对时间为准。保存远端文件、打开新一轮对话或重新聚焦窗口后，点「重新核对」确认当前输入。没有测试时 CTest 会报错，具体原因见原任务日志。普通命令日志中的成功字样不能作为项目验收依据。

## 找回 SSH 后台任务

在原父会话的「AI 工作记录 → 手动工具 → 并行开发」中，找到工作树并点击「找回 SSH 任务」。需要完全访问权限。插件和 Unidock 需使用同一用户目录、相同 SSH 别名（未设别名时使用主机名）和远端绝对路径。工作树页会刷新远端目录，任务列表只读取本地回执，按计划创建时间倒序显示，每页十条。旧回执可能没有观测时间。结果未知时先刷新，避免重新提交。

点击「刷新状态」或「查看日志」才查询该任务。取消前需确认工作树和任务 ID。下载的是当前声明的产物文件，最大 1 MiB，校验摘要后交给浏览器保存。SSH 账号、实际主机、端口、工作树目录或分支不符时拒绝远端操作。若当前没有记录，请核对用户目录、目标与路径，或在原 CLI 使用 `unidock recipe-list`。

## 修复工作树关联

在原父会话的「并行开发」中刷新。原会话未加载时，先试「恢复原会话」。若会话已改绑，打开指向原工作树的会话，点击「查找匹配会话」选择候选，也可手动填入会话 ID。点击「核对绑定」。核对主机、用户、端口、目录、分支和会话 ID，再点击「确认重新关联」。五分钟内有效。只有完整访问模式可以操作，仓库、分支或 Git 索引异常时请先修复工作树。

重新关联只修改父会话的索引。它不会移动目录、迁移任务、重放提示词，也不会把旧会话的任务授权给新会话。独立 CLI 的 SSH 后台任务按计划 ID 恢复，见 [Unidock](unidock.md#background-tasks-and-recovery)。

## 2.8.2 的 AI 工作记录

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

## 手动工具

在「AI 工作记录」右上角进入「手动工具」。从文件页进入时会带入当前路径和光标位置。

在「运行与联调」管理服务、打开预览或查看实时日志。手动工具通过已有的 SSH 连接在 POSIX 远端调用 `python3 -I -`，要求 Python 3.9 及以上。没有常驻安装程序。浏览器和宿主之间复用 DSH 的连接授权。没有项目绑定、处于只读模式、已改用官方 SSH 时，工作台不执行远端命令。设置页不会因为工作台而自动登录。原有文件浏览、编辑和终端仍可独立使用。

如需从 GitHub Release 的压缩包安装，将示例路径换成实际的绝对路径，重启 Web 后刷新页面。

```sh
dsh plugin --profile web add /path/to/dsh-remote-2.8.2.tgz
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
2. 任务默认超时 24 小时，最长 7 天，合并输出超过 8 MiB 后保留开头 2 MiB 和末尾 6 MiB。日志续读会标明已跳过的内容。停止时请求远端监督进程终止任务进程组。宿主机重启、远端进程回收策略或磁盘故障可能中断任务。心跳丢失后状态为 unknown，需要核实远端，不会自动重提交。
3. 可在「任务」中列出运行中的 Docker 容器，指定容器和容器内目录执行命令。需要会话完全访问权限和远端 Docker 权限。确认时核对完整容器 ID、挂载、工作目录和命令。未匹配工作区挂载时，请先核对代码来源。普通任务和流水线步骤均按确认的 ID 启动。若容器被同名替换、挂载或端口映射改变，请重新核对计划。取消或超时会请求容器内进程组退出。停止请求受理后请查看退出状态。未确认退出时，保留任务记录，暂停相关流水线的下一轮调度。请登录远端核查进程后再安排新任务。
4. 在「流水线」逐行配置步骤，或展开高级配置编辑 JSON。可从其他会话的流水线页复制目标 sessionId。依赖只允许指向前面已定义的步骤，可用逗号分隔。省略 sessionId 使用当前会话。确认后按已审查的目标执行。每步单独检查绑定，前置步骤失败时跳过依赖它的步骤。各主机需要自行准备相同代码或明确的产物传输步骤。
5. 每个计划最多 16 步。间隔 0 表示只执行一次。重复任务间隔最短 5 分钟，从上次完成后计时。定时调度依赖 DSH 宿主运行和对应会话可用。关闭浏览器不影响调度。重启宿主后重新读取记录，通过相同任务 ID 跟踪远端执行。停止计划会取消定时并尝试终止还在运行的步骤。计划正文会写入宿主磁盘，请勿在命令中放入密钥。
6. 启动回执丢失时，流水线会按原编号核实，不会再提交一次。停止计划后如显示“进程退出待核实”，请检查原日志，确认主机、目录和权限，恢复连接后点“重新核实并请求停止”。若进程已结束，步骤会保留真实退出结果。未确认前不能删除记录或复用计划。旧版已具备启动条件的排队步骤也需要先核实。

```json
[
  {"name":"build","command":"make -j4"},
  {"name":"test","command":"make test","dependsOn":["build"]},
  {"name":"lint","command":"make lint"}
]
```

在「运行与联调」中停止 Docker 服务或服务超时时，插件会请求容器内的服务进程组退出。无法确认退出时会阻止重启。自行脱离进程组的守护进程仍需手动检查。旧版启动的普通任务缺少退出回执，停止客户端后仍需检查容器。若开发版启动的服务缺少控制信息，请在容器中手动检查并停止旧服务，再用当前版本重新创建。

手动建立预览时，在 1024–65535 范围内指定远端和本机端口。直接点击服务旁的「预览」或「AI 工作记录」中的「打开」时，系统自动分配本机端口。通过 SSH 转发至 DSH 宿主的回环地址后，在该宿主上使用浏览器。服务禁止 iframe 时可另开标签。用完点击「关闭预览」。

## Git 和并行开发

Git 浏览页保持只读。进入工作台后，使用会话的仓库根目录。选中文件可按块暂存、查看历史和归属。先审查暂存区再提交。暂存内容变更后需要重新审查。支持分支、储藏、提交比较、拣选、回退、冲突三方内容查看和手动编辑。推送到 origin 的同名分支。创建草稿 PR 或 MR 依赖远端已授权的 gh 或 glab，目标分支由用户填写。外部操作和本地 Git 写操作均需要用户确认。

**只用远端源码并行开发**（[#596](https://github.com/flymysql/dsh-remote/discussions/596)）

1. 在 DSH 中通过 SSH 选择远端 Git 项目作为会话工作区。本地无需克隆仓库或启用镜像。
2. 在「并行开发」填写工作树名，点「创建并打开会话」。不填写任务即可先检查新目录。对第二个任务重复此操作，或按下面的格式批量启动。
3. 在每个新会话中核对工作树路径和分支，再让 Agent 修改文件。文件树切换只改变浏览位置。要在已有工作树执行任务，请回到它绑定的会话，或在该工作树下点「新开会话」。

「并行开发」需要完全访问权限，因为工作树位于原仓库目录之外。每个任务使用独立分支和 DSH 会话。展开「批量启动 Agent」，每行填写工作树名、竖线、任务。每批最多六个。工作树从当前 HEAD 创建，不包含主目录尚未提交的修改。每个新会话按宿主规则取得自己的权限，父会话使用的模型会被选中。

```text
parser | 修复解析器处理空输入的行为，运行单元测试
fixtures | 为边界条件补上回归样例
```

文件树浏览目录与 Agent 执行目录分别显示。宿主重启后，打开原父会话，在「并行开发」刷新工作树。插件会核对工作树路径、分支、SSH 身份和子会话，如果原子会话尚未载入，点击「恢复原会话」。核对通过后显示原会话 ID。回到对应会话查看任务和产物。会话不可用或绑定失效时，请重新选择，不会自动创建会话或重发任务。宿主的 `studio-worktrees` 索引只记录工作树名、会话 ID 和绑定摘要，旧版本未记录的对应关系不会自动推断。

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

DSH 0.4.0-alpha.2、0.4.0-alpha.3 和 0.4.0-rc.1 需要 2.2.1 或明确兼容的后续版本。回退至 2.2.1 时，在原 profile 手动安装 `dsh-remote@2.2.1`，详见[升级指南](./migration-1.0.md)。DSH 0.4.0-alpha.1 也可使用 2.2.0。以下回退命令适用于 DSH 0.3.0-rc.3 等仍兼容 1.6.12 的宿主。支持 DSH 0.3.0-rc.4 的最低插件版本是 2.0.1，支持 0.3.0-rc.5 的最低版本是 2.1.2。

```sh
dsh plugin --profile web add --save-exact dsh-remote@1.6.12
```

## English

Workflow steps retain their original job IDs across lost replies. Cancelling a schedule can leave a worker running. If its exit is unconfirmed, check the original log and target, then use **Recheck and request stop** after reconnecting. Keep the record until the exit is confirmed. Activity reports show observations from command logs. A current project check requires a complete report bound to the checked inputs.

### Project review

Switching the file tree to another checkout leaves the Agent in its original directory. Check the two paths, return to the Agent root or review the managed worktree's session. After the latest remote edit or command, select **Review current project**. Expand recorded edits or open the execution directory's working tree changes. Select **Preview project check** to see the exact command before confirming one run within five minutes.

Use a trusted, small project with a top-level `CMakeLists.txt`, Python 3.9+, CMake/CTest 3.21+ and a toolchain on a plugin-managed POSIX SSH host. Requires permission to execute. Official SSH and selected containers are unsupported. The private copy includes untracked and ignored files except `.git` and top-level `build`. Limits are 2,048 entries and 16 MiB. Links, cross-device entries, special files and common sensitive filenames block the check. **Build scripts run with the SSH user's privileges and may access files and networks outside the copy.** The supervisor removes the copy on normal completion. A power loss or forced termination may leave it behind.

Only a successful exit, a complete JUnit report with at least one test, no failures or skips, and matching inputs support a match at review time. File content, project structure, executable flags, directory identity, the command, tool metadata and selected environment variables are checked. External dependencies may differ. **Refresh result** compares inputs without launching a job.

Use **Resume task** in the remote project picker to reopen the original session and log after a disconnect. The same browser stores up to 24 shortcuts with identifiers and timestamps only. The project, session and execution target must still match. Removing a shortcut leaves the job intact. Never resubmit an unconfirmed run to find its status.

### Installation and existing workflows

DSH 0.4.0-rc.2 support started in dsh-remote 2.6.1. You can keep rc.2 when rolling back to 2.6.1, which lacks the SVN panel and the switch fix for #701.

To upgrade to 2.8.2, save your edits, run `dsh plugin --profile web add --save-exact dsh-remote@2.8.2` locally, restart DSH Web and refresh the page. Existing SSH settings and workspaces carry over.

Open **AI activity** and choose **Progress**, **Preview** or **Team**. Other reports are under **More**. Quick preview uses an available IPv4 loopback port on the DSH host. Closing it releases the tunnel and keeps the service running. Bound Docker services require host networking or a published TCP port reachable over IPv4 loopback. See [Unidock setup and opt-out](./unidock.md) for local agent permissions and private CLI installation.

If you use OpenSSH, check for `<DSH_HOME>/remote-workspaces/known_hosts`. While that file exists, the plugin checks both it and `~/.ssh/known_hosts` in place of custom `UserKnownHostsFile` settings. Either file can supply a matching key. Verify fingerprints and migrate the records you need to your configured SSH files before moving the legacy file aside.

On Windows with a POSIX remote, drive and UNC links outside the mirror open local reports. Files inside the mirror still come from the remote. If sync state is corrupt, automatic pushes pause. Compare both copies and decide which changes to keep before pushing manually.

Switch worktrees in the file tree to browse a different checkout while the agent keeps its original working directory. In the Git panel, **Commit history** shows per-file diffs against the first parent.

Open **AI activity** from the remote file tree, file view or Git panel. Historical data in Progress, Impact, Checks, Benchmarks, Artifacts and Architecture comes from the loaded transcript. Symbol names and diagram edges are inferred from visible edits and simple arrow notation. Only opening or downloading a file reads its contents. Team shows shared tasks, owners and messages alongside recorded delegations and live worktree sessions. Resources samples the current SSH host through Python every five seconds while visible and keeps at most 60 samples in memory. GPU reporting requires NVIDIA tools on Linux. Command totals count attempts, including failed retries. File totals cover recorded edits only. **Manual tools** require POSIX SSH hosts with Python 3.9+. Select the plugin SSH backend and a writable session. Worktrees and containers require full access. Existing SSH and SFTP features remain independent.

- **Snapshots** compare Git-tracked and unignored files. Capture manually or opt into capture around agent edits for this session. Restore selected files or a hunk after reviewing other writers’ changes. Maximum 24 snapshots, 1 MiB per file and 128 MiB per capture. Restore checks the current revision and leaves the Git index alone.
- **Tasks** run detached on the remote and keep the first 2 MiB and most recent 6 MiB when logs exceed 8 MiB. A gap marker indicates skipped output. Choose an existing Docker container and its working directory to run a container task. Review the container ID, mounts, directory and command. Tasks and workflow steps use that ID. Review again if a container is replaced or its mounts or published ports change. Stops and timeouts request process group termination inside the container. Older jobs without an exit receipt still require manual verification. Check the exit status after requesting a stop. Unconfirmed exits keep the job record and pause scheduled repeats. Check the remote process before starting another run.
- **Run & Debug** requests termination of a Docker service’s process group inside the container on stop or timeout. If shutdown cannot be confirmed, the restart is blocked. Check separately for daemons that have left the group. For services created by a development build without shutdown control, check and stop the old process in the container before creating a new service.
- **Git** supports staging, committing, branches, stash, conflicts, pushes and draft PRs or MRs through configured gh or glab clients. **Agents** creates up to six independent worktrees and sessions per batch. To work entirely over SSH, select the remote repository, enter a worktree name in **Agents** and choose **Create session**. Check the path and branch in each new session. The browser directory and agent execution directory are shown separately. After a restart, refresh the worktrees in the parent session to find the original child session, tasks and artifacts. Use **Restore session** to load a saved session on demand. Invalid bindings require reselection. Restoring these links never resubmits a prompt. Return to the corresponding session or use **New session** on that worktree. Commit before merging, stop running tasks and remove only clean, merged worktrees.
- **Language** queries saved files through clangd, Pyright, gopls, rust-analyzer or TypeScript. Breakpoint runs launch a fresh program with LLDB or GDB.
- **Workflows** use the current session or another session ID per step. Review targets and commands. Schedule intervals start at five minutes. The DSH host and referenced sessions must be available. Arrange code and artifact transport explicitly. **Preview** opens a loopback-only SSH tunnel for a browser on the DSH host.
- Plans under `$DSH_HOME/studio-flows/` contain commands. Keep secrets out. Remote data lives under `~/.dsh-remote-studio/`. Stop schedules and jobs before rolling back. On DSH 0.4.0-alpha.2, 0.4.0-alpha.3 or 0.4.0-rc.1, keep 2.2.1 or a later compatible version. To roll back to 2.2.1, reinstall `dsh-remote@2.2.1` in the same profile. See the [upgrade guide](./migration-1.0.md). DSH 0.4.0-alpha.1 can also load 2.2.0. The earliest compatible plugin is 2.0.1 for DSH 0.3.0-rc.4 and 2.1.2 for DSH 0.3.0-rc.5. Do not delete active worktrees.
