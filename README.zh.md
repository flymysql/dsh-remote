[English](https://github.com/flymysql/dsh-remote/blob/main/README.md) · **中文**

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

由 [@flymysql](https://github.com/flymysql) 维护 · [主页](https://flymysql.github.io/dsh-remote/) · [Unidock 跨 Agent 文档](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md) · [用量统计](https://flymysql.github.io/dsh-remote/stats/) · [博客](https://gitpull.cn) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [Issue](https://github.com/flymysql/dsh-remote/issues) · [English](https://github.com/flymysql/dsh-remote/blob/main/README.md)

**面向 DeepSeek Harness 与多 AI Coding Agent 的 SSH/Docker 远程研发工作台——支持可移植 Agent 环境打包（Unidock Bundle）与多 Agent 共用 Session 团队协作。**

dsh-remote 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 MIT 开源插件。你可以在本地 DSH 会话中打开 Linux 构建机或其他 SSH 主机上的目录，查看文件与 Git diff、使用终端，并让 Agent 在同一台主机上构建和测试。每个工作区独立绑定自己的主机和目录，不同项目可以并行运行。

**使用情况：** 2026 年 12 月 12 日至 18 日，[npm 包下载量为 192,332 次](https://api.npmjs.org/downloads/point/2026-12-12:2026-12-18/dsh-remote)。下载量可能包含自动化和重复请求，不等于用户数或活跃安装数。

**项目维护：** 由 [@flymysql](https://github.com/flymysql) 和社区贡献者维护。见[版本发布](https://github.com/flymysql/dsh-remote/releases)、[回归测试](https://github.com/flymysql/dsh-remote/blob/main/docs/testing.md)和[贡献指南](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md)。

![dsh-remote 工作区概览](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-overview.png)

可按习惯使用普通布局，或切换 **IDE 三栏布局**，并排查看远程文件、代码编辑器和原生 Agent 会话。切换布局会保留运行中的任务和未保存的编辑。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-ide.png" alt="DSH 远程工作区 IDE 模式：远程文件树、代码编辑器和原生 Agent 会话三栏" width="1200"/>

## 安装

在 DSH 中打开「插件 → 添加插件」，在「包名或地址」输入 `dsh-remote@2`，安装后点「立即启用」。使用 DSH Web 也可以在本机运行以下命令。

```bash
dsh plugin --profile web add dsh-remote@2
```

使用 **DSH 0.4.0-rc.2** 时，请安装 **dsh-remote 2.9.1**。1.x 和此前的 2.x 均可直接升级。如果插件市场选中了旧版，请在「添加插件」中输入 `dsh-remote@2.9.1`。[为什么会选到旧版？](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md#dsh-版本兼容性)

安装或升级后，重启 DSH Web 并刷新页面。自动更新状态在设置 → 远程工作区 → 插件偏好中查看。

### 使用 Codex、Claude Code、Cursor 或 OpenCode？（`unidock`）

独立 CLI 可用于检查可移植环境包和共享任务看板，无需安装 DSH。建议先预览编辑器的 MCP 配置差异，确认后再应用。使用 DSH 时可跳过全局安装。插件启动后默认检查本机是否有 Unidock 0.4.1 或更高版本，缺少时会通过 npm 安装私有副本。在启动 DSH 前设置 `DSH_REMOTE_AUTO_UNIDOCK=0` 可关闭自动安装。只有手动应用配置时才会修改编辑器的 MCP 设置。

Unidock 0.4.1 支持[恢复 SSH 后台任务](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md#background-tasks-and-recovery)。确认前核对 SSH 目标、目录和命令。保存计划 ID，重新连接后可查询结果。工作树关联失效时，在「并行开发」中核对并重新关联已打开的会话。

```bash
npm install -g unidock
unidock setup codex --dry-run
unidock ui --open
```

确认差异后可执行 `unidock setup codex --apply`。使用其他编辑器时，将 `codex` 换成 `claude`、`cursor` 或 `opencode`。详见 [Unidock 跨 Agent 与可移植环境文档](https://github.com/flymysql/dsh-remote/blob/main/docs/unidock.md)。

## 3 步开始

1. **配置主机**：设置 → 远程工作区，编辑 SSH 配置或保存主机凭据；直接写在 `~/.ssh/config` 里的 Host 会出现在主机列表中，点该行的「…」菜单 →「编辑」即可保存成机器并填写登录密码（保存前后入口都是同一个「…」菜单）。打开设置页只读取本地配置，不会登录任何主机；需要检查某台主机时点击该行的「检测连接」（或在编辑表单中测试连接），每次点击只探测这一台。
2. **创建工作区**：添加工作区 → 远程，选择主机，通过 SSH 选取或新建目录。可以单独移除最近项目记录，远端文件会保留。主机也可隐藏和恢复。每个工作区独立绑定主机，设置页不选目录或“当前远程机”。
3. **开始开发**：打开工作区文件或切换 IDE 模式，文件打开即可编辑并显示语法高亮，在远端搜索、运行命令并与 Agent 协作。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="选择远程目录：固定路径与确认栏，目录列表占据弹窗主要区域" width="720"/>

## AI 工作记录

**2.9.1** · 收紧 Windows SFTP 写入范围和协作日志访问。验收未启动时可以重新预览，预览页会刷新后来启动的任务。

**2.9.0** · 换浏览器或重启 DSH 后，可从项目选择器找回受管 SSH 任务、CTest 和流水线。欢迎页可直接打开项目文件和 AI 工作记录。手动工具面板已移除。

[验收 SSH 上的小型 CMake 项目](https://github.com/flymysql/dsh-remote/blob/main/docs/studio.md#项目验收)。核对 Agent 的执行位置，预览并确认检查，关掉页面后从最近项目找回原任务。

在对话末尾点「查看过程」，或从远程文件树、文件页、Git 页打开「AI 工作记录」。在「进展」选择一轮对话，回看改动和验证结果。「预览」通过 SSH 隧道在空闲的本机回环端口打开远程服务。「协作」展示共享任务、负责人和消息。详细报告在「更多细节」中。

以下 8 张图记录了旧版报告布局下的一次 DSH Web 实测。DSH 通过 SSH 连接远端 Linux 临时项目，本机配置的 Kimi 模型修复了 C 路由函数的编译错误，随后运行测试和基准程序。截图时远端命令已执行完，主会话仍在生成总结。点击图片可看大图。

| 概览 | 代码影响 |
| --- | --- |
| 三步计划已完成，先看测试结果和重试记录。<br><br>[![概览](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-overview.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-overview.png) | 展开差异，查看 `route_request` 补上的分号。<br><br>[![代码影响](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-impact.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-impact.png) |

| 构建测试 | 性能 |
| --- | --- |
| 对照 GCC 首次报错和修复后通过的 6 个用例。<br><br>[![构建测试](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-checks.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-checks.png) | 第 7 轮吞吐量最低，批次 P99 也最高，达到 80.71 μs。<br><br>[![性能](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-metrics.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-metrics.png) |

| 资源 | 多 Agent |
| --- | --- |
| 查看远端主机的 CPU、内存、磁盘和网络收发。<br><br>[![资源](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-resources.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-resources.png) | 两个 Agent 在独立工作树里分别复核路由边界和 P99 算法。<br><br>[![多 Agent](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-team.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-team.png) |

| 交付物 | 架构 |
| --- | --- |
| 下载的 CSV 和 Markdown 报告均与远端原件逐字节一致。<br><br>[![交付物](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-artifacts.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-artifacts.png) | 从改动推断 `route_request` 对 `strcmp` 和 `strncmp` 的调用。<br><br>[![架构](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-graph.png)](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/activity-graph.png) |

每轮计时 500 批，每批由 Python 调用 C 函数 256 次。P99 是整批耗时，包含 Python 调用开销。资源页只在可见时通过 SSH 采样，本次主机未返回 NVIDIA GPU 指标。本例中的调用关系来自编辑片段，未经全仓静态分析。

在[远程工作区](https://github.com/flymysql/dsh-remote/blob/main/docs/studio.md)的欢迎页打开项目文件或查看 AI 工作记录。从项目选择器继续已有任务。实时资源采样需要远端 POSIX 环境和 Python 3.9+。

## 本地工作区也能用

打开普通本地项目后，点击 **IDE 模式** 或 **工作区文件**，即可使用同一套文件树、高亮编辑、递归搜索、Git 差异与本地终端。无需配置 SSH；Agent 继续使用宿主原生文件和命令工具，多个本地、远程项目可并行工作。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-local.png" alt="本地工作区：文件搜索、高亮编辑和原生 Agent 会话，Agent 已实际完成本地构建" width="1200"/>

## 日常开发

### 搜索远端文件与内容

文件、目录和内容递归搜索，无需先展开目录或同步镜像。默认界面只显示搜索范围与进度摘要；按需展开搜索选项、扫描详情，支持大小写、忽略项、停止与重试。点击结果进入目录或文件对应行。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-search-results.png" alt="简洁远程搜索：名称搜索结果包含嵌套目录与文件" width="675"/>

### 查看远端 Git 和 SVN 改动

在远端文件树打开「远端 Git / SVN 改动」。如果当前目录只有 SVN 工作副本，面板会自动显示目录版本、文件状态和相对 BASE 的单文件差异。两者并存时默认显示 Git，点击 **SVN** 即可切换，会话仍绑定原目录。

SVN 只读查看需要 POSIX SSH 主机已安装 `svn` 和 Python 3。插件不会检出、更新、提交或还原文件。直接从磁盘移走的已跟踪文本文件也可查看本地 BASE 的删除差异。目录中新建了工作副本后，点「刷新」重新检测。

在 2.1 中，使用文件树顶部的「Git 工作树」即可浏览其他工作树，Agent 的工作目录保持不变。在 Git 面板打开「提交历史」，选中一次提交即可查看改动文件和逐文件差异，也可以继续查看父提交。

分别查看工作区和已暂存 diff，筛选文件，点击改动行定位源码。浏览面板保持只读。暂存、提交或推送前，请在终端核对目录和改动。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-git.png" alt="远端 Git 工作区与已暂存改动、文件列表和源码 diff" width="675"/>

### 在远端运行终端

终端进入当前会话的远程目录；像素鱼欢迎图后接真实 SSH shell。已保存凭据可自动应答，支持多终端并行。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-terminal.png" alt="DSH 远程终端：像素鱼欢迎图与实际 SSH 命令输出" width="1000"/>

### 跨会话共享记忆

把这次任务学到的东西（构建命令、机器怪癖、踩过的坑）用 `rw_memory_write` 存进本地记忆 hub，下次会话自动召回；项目记忆跨机器共享（换一台机器打开同一项目依然可见），写入前有凭据红线扫描。详见详细参考的「共享记忆」。

### 端口转发（SSH 隧道）

谁要发起访问，就在谁那边开监听口：监听口开在本机是本地转发（`ssh -L`），开在远端是远程转发（`ssh -R`）。可同时运行多条；添加转发时可以选择「主机」，每条转发只属于一台机器——给还没连接的主机也能先存下转发，连上后再启动。每条转发都可以点「编辑」调整方向、端口、目标或所属主机，运行中的会先停止、保存后按新配置重新启动。每行能直接勾选「自动重连」——只恢复上次运行中的转发，且按机器隔离，反向转发首次勾选会提示远端监听风险。

从旧版本升级：旧版没有 `lastActive` 的「自动重连」配置会暂停，行上显示「需重新确认」；重新勾选后才会参与自动恢复（反向转发需重新确认远端监听）。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/port-forwards.png" alt="端口转发面板：本地/反向方向、自动重连勾选框与添加转发表单" width="900"/>

### 与 Agent 一起修改和构建

工具卡展示已应用改动、实际退出码和构建输出，编译诊断可跳转源码。编辑器保存会检测远端冲突、保留 CRLF，并保护保存期间继续输入的内容。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workbench-applied-diff.png" alt="Agent 远程编辑成功后的已应用 diff、路径与增删行数" width="485"/>

## 兼容与边界

- 主要面向 **DSH Web 0.2.x**。**dsh-remote 2.9.1** 支持 DSH **0.3.0-rc.1** 至 **rc.5**、**0.4.0-alpha.1** 至 **alpha.3**、**0.4.0-rc.1** 和 **0.4.0-rc.2**。0.2.2 需要 **Node.js ≥24.9**。旧版宿主回退、Desktop/TUI 与 Agent diff 差异见[兼容说明](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md#dsh-版本兼容性)。
- 在 **0.2.3-alpha.4** 和上面列出的 0.3.0、0.4.0 预发布版上，同一 SSH config 别名绑定的工作区可显式选择官方 SSH Environment / 执行主机。会话顶部显示当前后端，可从这里切回。默认仍是 dsh-remote，官方沙箱失败不会回退到插件 SSH。前置条件与限制见[共存说明](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md#官方-ssh-environment-共存)。
- 文件栏直接访问远端；镜像按需同步。草稿在当前页面内存，崩溃或强制退出仍可能丢失。
- 插件不托管扩展。Agent 使用配置的 SSH 身份执行命令，请只配置可信主机。

## 文档与社区

[完整工具与配置参考](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md) · [排障](https://github.com/flymysql/dsh-remote/blob/main/docs/troubleshooting.md) · [自更新修复](https://github.com/flymysql/dsh-remote/blob/main/docs/self-heal.md) · [升级指南](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) · [更新记录](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)

[主页](https://flymysql.github.io/dsh-remote/) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [反馈问题](https://github.com/flymysql/dsh-remote/issues) · [贡献指南](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md) · [贡献者与致谢](#贡献者与致谢)

由 [@flymysql](https://github.com/flymysql) 与社区共同维护 · [MIT](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)

### 贡献者与致谢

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

<details>
<summary>贡献记录与早期贡献者</summary>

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

</details>
