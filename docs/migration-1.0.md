# 工作区升级指南 / Upgrade guide

## 2.9.2

原有工作区和任务回执继续可用。插件会在启用自动安装时检查 Unidock 0.4.1，必要时更新私有副本。若单独安装了 CLI，请另行升级并重启 MCP 和本地看板。Windows 自定义批处理包装脚本无法识别时，请改用原生可执行文件或受支持的 Node 启动器。

Existing workspaces and receipts remain usable. With auto-install enabled, the plugin checks for Unidock 0.4.1 and updates its private copy when needed. Update any separate CLI installation and restart its MCP servers and board. Replace unrecognized custom Windows batch wrappers with native executables or supported Node launchers.

## 2.9.0

升级后，在同一 DSH 宿主的同一用户目录中，可以从项目选择器找回新记录的受管 SSH 任务、CTest 和流水线。旧浏览器书签仍可用。手动工具面板已移除，已有任务和计划不会因此停止。回退前请在原工作区核实任务并按需停止计划。详见[继续工作](studio.md)。

After upgrading, reopen newly tracked SSH jobs, CTest runs and workflows from the project picker in the same DSH user directory. Existing browser shortcuts still work. Removing the manual tools panel leaves running jobs and schedules active. Check the original workspace and stop any unwanted schedules before downgrading. See [Continuing work](studio.md).

## 2.8.2

旧版流水线中已经具备启动条件、但仍在排队的步骤，升级后可能显示“提交待核实”。插件按原任务编号检查，不自动重发。若找不到记录，请在原主机确认进程是否仍在运行。回退前先停止调度并核实所有在途步骤。

没有项目声明或 Git 来源时，新记忆保存在当前 SSH 工作区的临时范围内。旧版仅按路径生成的项目目录保留在记忆库中，需核实归属后手动转移。

After an upgrade, an eligible queued step from an older workflow may need confirmation. Check the original job and host before running another build or downgrading. New memories without a project declaration or Git origin stay scoped to the SSH workspace. Review older path-based entries before moving them.

## 2.8.1

工作区、最近任务、验收面板和 SSH 设置更新了布局。从 2.8.0 升级无需重新配置连接，原任务编号和日志仍可用。

The workspace, recent tasks, review panel and SSH settings have new layouts. Upgrading from 2.8.0 preserves connection settings, task IDs and logs.

## 2.8.0

在原会话进入[项目验收](studio.md#项目验收)。无需迁移现有项目。升级前启动的任务可从原会话的任务列表查看。新快捷入口只记录升级后在当前浏览器内提交的受支持任务。

Open [Project review](studio.md#project-review) in the existing session. Existing projects require no migration. Use the original task list for older jobs. Recent project shortcuts cover supported jobs submitted in this browser after the upgrade.

DSH 0.4.0-rc.2 从 dsh-remote 2.6.1 起获得支持。如需回退到 2.6.1，可继续使用 rc.2，但该版本不含 SVN 面板和 #701 切换修复。

DSH 0.4.0-rc.2 support started in dsh-remote 2.6.1. You can keep rc.2 when rolling back to 2.6.1, which lacks the SVN panel and the switch fix for #701.

DSH 0.4.0-alpha.2、0.4.0-alpha.3 和 0.4.0-rc.1 请安装 `dsh-remote@2.9.2`。1.x 和此前的 2.x 可直接升级，无需先装 2.1.2。保存编辑后，在原 profile 的「添加插件」中输入完整包名和版本。Web 用户也可以在本机运行下方命令。安装后重启 DSH 并刷新页面。

On DSH 0.4.0-alpha.2, 0.4.0-alpha.3 or 0.4.0-rc.1, install `dsh-remote@2.9.2`. Upgrade directly from 1.x or any earlier 2.x release. You can skip 2.1.2. Save edits, then enter the exact package name and version in **Add plugin** in the same profile. On Web, you can also run the following command locally. Restart DSH and refresh the page.

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.9.2
```

已有 Docker 定时计划需要重新核对容器和目录。升级前启动的普通任务仍然只能停止 Docker 客户端，请在容器内核查。从 2.4.0 起记录了工作树关联。关联失效后，在「并行开发」核对并重新关联已打开的会话，不会重发任务。

Review existing Docker schedules and their target directories again. For tasks started on older versions, check the processes inside the container after stopping the client. Worktree links have been recorded since 2.4.0. Review and relink an open session in Parallel development without replaying tasks.

**升级后**，打开「AI 工作记录」查看「进展」「预览」和「协作」。原有报告在「更多细节」中。插件启动后默认检查本机是否有 Unidock 0.4.1 或更高版本，缺少时会通过 npm 安装到 `$UNIDOCK_HOME/runtime`（默认 `~/.unidock/runtime`）。如需关闭自动安装，请在首次启动前设置 `DSH_REMOTE_AUTO_UNIDOCK=0` 或将插件配置 `autoInstallUnidock` 设为 `false`。编辑器 MCP 设置需手动应用。

**After upgrading**, open **AI activity** for Progress, Preview and Team. Find detailed reports under **More**. The plugin checks for Unidock 0.4.1 or later at startup. If needed, it uses npm to install a private copy in `$UNIDOCK_HOME/runtime` (default `~/.unidock/runtime`). To opt out before first launch, set `DSH_REMOTE_AUTO_UNIDOCK=0` or configure `autoInstallUnidock: false`. Editor MCP setup requires explicit action.

**回退前检查宿主版本。** 在上述三个 DSH 版本上，可在原 profile 手动安装 `dsh-remote@2.3.0` 或 `dsh-remote@2.2.1` 回退。若需保留旧版，请先关闭插件自动更新。这三个宿主均无法加载插件 2.2.0。DSH 0.4.0-alpha.1 支持插件 2.2.0，无法加载 2.1.2。

**Check the host before rolling back.** On the three DSH versions above, reinstall `dsh-remote@2.3.0` or `dsh-remote@2.2.1` in the same profile. Turn off automatic updates first if you need to stay on that version. These hosts cannot load 2.2.0. DSH 0.4.0-alpha.1 supports plugin 2.2.0 and rejects 2.1.2.

## 1.0

1.0 继续使用现有 SSH 主机、镜像目录和工作区记录，不需要重新创建远程项目。发布状态和安装版本以 [npm](https://www.npmjs.com/package/dsh-remote) 与 [Releases](https://github.com/flymysql/dsh-remote/releases) 为准；候选版不覆盖 `latest`。

## 1.3.1 连接与更新修复

如需保留 1.x 且旧版本无法连接 npm，可通过插件管理器安装兼容宿主的 1.3.1 或更高的 1.x 版本，再重启 DSH Web 并刷新页面。代理与 GitHub 下载回退由新版本更新器提供，不能修复仍运行中的旧更新器。若同机终端 SSH 可用、插件 native 后端仍失败，在对应主机的高级配置中选择 `openssh`，使用与终端一致的 SSH 配置后测试保存。

## 升级前

- 保存正在编辑的文件。页面内未保存草稿不会抵御浏览器崩溃、强制退出或升级时重新加载客户端。
- 记录当前插件/DSH 版本与实际使用的 profile。备份你自己的 `$DSH_HOME/remote-workspaces` 配置；其中可能有敏感信息，请妥善存放。
- DSH 0.2.2 要求 Node.js ≥24.9。新界面主要针对 DSH Web 0.2.x；Desktop GUI 和旧宿主的能力范围见 README。

## 安装与升级

使用 DSH 的插件管理器或已有的插件更新入口。Web profile 示例：

```sh
dsh plugin --profile web add --save-exact dsh-remote@2.9.2
```

本机全局 `npm install` 不会自动替你配置另一个 DSH profile。升级后如果仍显示旧界面，先保存工作再刷新客户端；需要时重启当前 DSH profile。不要为了修复界面删除远程项目或镜像目录。

## 行为变化

- 远程入口先帮助你查找最近项目和主机。取消打开会停止本次准备过程，不关闭其他会话共享连接。
- 文件与终端以宿主标签页打开，避免默认分栏挤窄内容；分屏与全屏仍由宿主控制。
- 命令结果区分成功、失败、停止、超时和后台执行。旧会话若没有可靠退出状态，显示“结果待确认”。
- 编译诊断可以打开远程文件行。再次打开同一文件会读取远端最新内容；若已有未保存草稿，保留草稿并检查冲突。
- 文件栏直接读写远端，本地镜像仍通过 `rw_sync` / `rw_push` 或显式启用 autoPush 更新。同步状态不代表持续一致。

## 出现问题时

先保存脱敏的错误、退出码、版本和复现步骤，查看 [troubleshooting](troubleshooting.md) 或 [SUPPORT](../SUPPORT.md)。需要回滚时，使用相同 profile 的插件管理器安装先前已知可用版本；不要删除 `$DSH_HOME`。本次发布门禁会实演旧更新器升级和候选更新器回滚，并检查完整文件树及引用。

## English

Existing hosts, mirrors and workspace records are retained. Save edits before updating: unsaved drafts are page-memory only. Use the plugin manager in the same profile; DSH 0.2.2 requires Node.js ≥24.9. Files and terminals now use native tabs, command cards show actual outcomes, compiler diagnostics navigate to remote source, and reopening a file revalidates agent changes while preserving conflicting drafts. Local mirrors remain distinct from direct remote file access. For rollback, reinstall a known-good version in the same profile without deleting DSH_HOME. Report redacted versions, steps and execution mode through [SUPPORT](../SUPPORT.md).
