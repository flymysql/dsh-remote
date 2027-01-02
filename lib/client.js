// dsh-remote — client half.
// Settings → 远程工作区: a multi-machine SSH registry (configuration and independent connectivity checks;
// passphrase / host-key mode / proxy jump / agent / keychain password; password
// stored host-side and kept private). Plus a port-forward panel, the command
// audit log view and SSH configuration management.
//
// A unified workspace directory picker fills ui-workspace's two directory-flow
// holes (sidebar + conversation hero):
//   • 本机 tab → opens the NATIVE OS folder chooser (/dsh-remote/local-pick)
//     and returns the picked local path (works with local workspaces).
//   • 远程 tab → pick a machine (dropdown), list its directories over
//     /dsh-remote/ls, choose or type a remote path → /dsh-remote/mirror builds a
//     real LOCAL mirror → onPicked(localMirror) so host adopts it as a workspace.
//
// better-sidebar integration (optional): a live remote file explorer tab and a
// read-only-by-default remote file tab with an explicit「编辑 → 保存到远程」flow
// (mtime optimistic lock via POST /dsh-remote/write).
//
// Client entries must be classic scripts registered via window.__ModuleLoader__.load
// ({ id, factory }); the factory receives a synchronous `require`.
window.__ModuleLoader__.load({
  id: 'dsh-remote',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const name = 'dsh-remote'
    const CLIENT_VERSION = '2.9.2'

    // ── optional host primitives ────────────────────────────────────────────
    // Issue #74: a remote session's .md link must open over SFTP, NOT via the
    // built-in preview that reads the local mirror and dies with ENOENT when the
    // file was never synced. remote-link therefore claims .md again (issue #64's
    // objection was "source is a downgrade from a rendered doc") — but the viewer
    // RENDERS the markdown with the host's own MarkdownText when this build ships
    // one, so there is no downgrade. Older builds / the test harness fall back to
    // plain source.
    const Primitives = (() => { try { return require('@deepseek-ai/dsh-client-ui-primitives') } catch { return null } })()
    // A host primitive is a component TYPE, and a component type is not always a
    // function: the host ships MarkdownText as a `React.memo` wrapper, i.e.
    // `typeof === 'object'` with `$$typeof === Symbol.for('react.memo')`, which
    // createElement accepts just fine. Testing `typeof === 'function'` therefore
    // threw the renderer away and every remote .md silently degraded to the
    // raw-source wall (issue #101).
    const isComponentType = (value) => typeof value === 'function'
      || (typeof value === 'object' && value !== null && typeof value.$$typeof === 'symbol')
    const MarkdownText = (Primitives && isComponentType(Primitives.MarkdownText)) ? Primitives.MarkdownText : null
    const NativeDiffBlock = Primitives && isComponentType(Primitives.DiffBlock) ? Primitives.DiffBlock : null
    // Host visual primitives adopted incrementally, always with a graceful
    // fallback (the shared map's contents vary by host version — the bundle
    // ships ~290 exports, older type packages fewer):
    //   Modal — always-portaled dialog with focus trap/autofocus/restore and
    //     IME-composition guards (useModalLayer underneath). Its mask dismisses
    //     on bare click, so the DIR PICKER keeps its own press-origin-guarded
    //     overlay (issue #52); simple dialogs without mid-gesture re-layouts
    //     (PromptDialog, ConfirmDialog) adopt Modal wholesale.
    //   HostMenu — anchored menu with optional body portal; replaces our
    //     imperative-DOM context menu when present.
    //   useModalLayer — the focus/escape layer on its own, applied to the picker's
    //     custom overlay (which keeps its #52 mask guard).
    //   writeClipboard — replaces the scratch-textarea copy hack.
    //   Switch — settings toggles (bundle-verified contract: onChange delivers
    //     a bare BOOLEAN, not an event, and unknown props are swallowed, so the
    //     stable data-testids ride on a wrapper span, never on the Switch).
    //   SegmentedTabs — the dir picker's 本机/远程 switch (items[{value,label}],
    //     value, onChange(value)); brings the sliding-indicator tablist.
    //   FileTypeIcon — explorer/picker row glyphs ({kind:'folder'} for dirs,
    //     {path:name} for files; unknown extensions land on 'other').
    const Modal = (Primitives && typeof Primitives.Modal === 'function') ? Primitives.Modal : null
    const HostMenu = (Primitives && typeof Primitives.Menu === 'function') ? Primitives.Menu : null
    const useModalLayerFn = (Primitives && typeof Primitives.useModalLayer === 'function') ? Primitives.useModalLayer : null
    const writeClipboardFn = (Primitives && typeof Primitives.writeClipboard === 'function') ? Primitives.writeClipboard : null
    // The host's Shiki-backed code highlighter (issue #104). Contract verified
    // against the bundle: useCodeHighlighter(lang) → highlight(text) → per-line
    // token arrays [{text, style:{color}}], or undefined for unknown grammars.
    // languageForPath maps a file extension to a grammar id. Either missing ⇒
    // plain text with line numbers (the fallback still answers the issue).
    const useCodeHighlighterFn = (Primitives && typeof Primitives.useCodeHighlighter === 'function') ? Primitives.useCodeHighlighter : null
    const languageForPathFn = (Primitives && typeof Primitives.languageForPath === 'function') ? Primitives.languageForPath : null
    const HostSwitch = (Primitives && typeof Primitives.Switch === 'function') ? Primitives.Switch : null
    const HostSegmentedTabs = (Primitives && typeof Primitives.SegmentedTabs === 'function') ? Primitives.SegmentedTabs : null
    const HostFileTypeIcon = (Primitives && typeof Primitives.FileTypeIcon === 'function') ? Primitives.FileTypeIcon : null
    const HostCheckbox = (Primitives && typeof Primitives.Checkbox === 'function') ? Primitives.Checkbox : null
    const HostChevronDownIcon = (Primitives && typeof Primitives.IconChevronDownOutlineRegular === 'function') ? Primitives.IconChevronDownOutlineRegular : null
    const HostChevronRightIcon = (Primitives && typeof Primitives.IconChevronRightOutlineRegular === 'function') ? Primitives.IconChevronRightOutlineRegular : null
    const HostChevronLeftIcon = (Primitives && typeof Primitives.IconChevronLeftOutlineRegular === 'function') ? Primitives.IconChevronLeftOutlineRegular : null
    const HostChevronUpIcon = (Primitives && typeof Primitives.IconChevronUpOutlineRegular === 'function') ? Primitives.IconChevronUpOutlineRegular : null
    const HostEllipsisIcon = (Primitives && typeof Primitives.IconEllipsisOutlineRegular === 'function') ? Primitives.IconEllipsisOutlineRegular : null
    const HostCloseIcon = (Primitives && typeof Primitives.IconCloseOutlineRegular === 'function') ? Primitives.IconCloseOutlineRegular : null
    const HostGlobeIcon = (Primitives && typeof Primitives.IconGlobeOutlineRegular === 'function') ? Primitives.IconGlobeOutlineRegular : null
    const HostForwardIcon = (Primitives && typeof Primitives.IconRightUpOutlineRegular === 'function') ? Primitives.IconRightUpOutlineRegular : null
    const HostLogIcon = (Primitives && typeof Primitives.IconListPenOutlineRegular === 'function') ? Primitives.IconListPenOutlineRegular : null
    const HostCleanupIcon = (Primitives && typeof Primitives.IconTrashOutlineRegular === 'function') ? Primitives.IconTrashOutlineRegular : null
    const HostSlidersIcon = (Primitives && typeof Primitives.IconSlidersTwoOutlineRegular === 'function') ? Primitives.IconSlidersTwoOutlineRegular : null

    // Issue #93: floating layers must PORTAL to document.body, exactly like the
    // host's own Modal/Menu (and like our context menu already does with an
    // imperative append). An inline `position:fixed` overlay stays inside the
    // slot's subtree, where the 0.2.2 conversation layout traps its pointer
    // events in existing sessions — the dialog paints but every click falls
    // through to the chat text beneath (the hero page has no such container,
    // which is why new sessions "worked"). react-dom is in the host's shared
    // module map; when it is not (older host, test harness), keep the inline
    // overlay rather than lose the dialog altogether.
    const ReactDOM = (() => { try { return require('react-dom') } catch { return null } })()
    const portalize = (element) => (
      ReactDOM && typeof ReactDOM.createPortal === 'function'
        && typeof document !== 'undefined' && document.body
        ? ReactDOM.createPortal(element, document.body)
        : element
    )

    // ── i18n (issue #14) ────────────────────────────────────────────────────
    // Dictionaries are keyed by stable ids, zh + en share the same key set.
    // Lookup order: active locale → en fallback → the key itself (so a missing
    // translation stays visible instead of blanking the UI).
    const NS = 'dsh-remote'
    const L = {
      zh: {
        'workbench.savedWithDraft': '已保存，仍有新的未保存输入',
        'change.applied': "已应用到远端",
        'change.turn': '已编辑 {n} 个远程文件', 'change.cumulative': '累计', 'change.partial': '统计不完整',
        'change.unchanged': "内容未变化",
        'change.expand': "展开其余 {n} 行",
        'change.collapse': "收起差异",
        'change.hunk': "改动片段 {n}",
        'change.binary': "已写入。二进制内容不展示文本差异。",
        'change.noBaseline': "已写入。原文件较大，未读取完整基线；不把本次覆盖误显示为新建文件。",
        'change.truncated': "改动较大，仅展示部分差异。可打开远端文件查看当前内容。",
        'change.legacy': "请求的替换片段 · 当前记录未保存完整差异",

        'file.mixedEol': "混合换行",
        'encoding.triggerTitle': "编码：{encoding}。点击重新打开或转换保存编码。",
        'encoding.menuLabel': "编码操作",
        'encoding.menuReopen': "以其他编码重新打开",
        'encoding.menuSave': "以其他编码保存",
        'encoding.pickerReopenTitle': "以其他编码重新打开",
        'encoding.pickerSaveTitle': "以其他编码保存",
        'encoding.searchPlaceholder': "搜索编码或别名…",
        'encoding.searchLabel': "搜索编码",
        'encoding.optionsLabel': "可选编码",
        'encoding.noMatch': "没有匹配的编码。",
        'encoding.auto': "自动检测",
        'encoding.autoHint': "根据文件原始字节重新判断编码（仅重新打开时可用）",
        'encoding.autoDetected': "自动检测",
        'encoding.current': "当前",
        'encoding.source': "源编码：{encoding}",
        'encoding.sourceToTarget': "源编码：{source} → 目标编码：{target}",
        'encoding.reopenHint': "选择如何解码文件的原始字节。自动检测会重新读取字节并自动判断编码。",
        'encoding.saveHint': "选择保存当前文本使用的编码。无法表示的字符会被拒绝，文件不会被修改。",
        'encoding.gb2312Note': "本机上的 GB2312 按 GBK 兼容字符集处理，不保证严格限定在 GB2312 子集。",
        'encoding.pickerClose': "关闭编码选择器",
        'encoding.reopenDirtyTitle': "以 {encoding} 重新打开？",
        'encoding.reopenDirtyMessage': "当前有未保存的更改。请选择保存后重新打开、放弃更改后重新打开，或取消。",
        'encoding.reopenDirtySave': "保存并重新打开",
        'encoding.reopenDirtyDiscard': "放弃更改并重新打开",
        'encoding.reopenDirtyCancel': "取消",
        'encoding.decodeLossyNotice': "{encoding} 无法无损解码这些字节，部分字符已被替换。保存前请用「自动检测」或其他编码重新打开。",
        'encoding.lossySaveError': "无法以 {encoding} 无损保存：文本包含 {encoding} 无法表示的字符。请改用 UTF-8 保存。",
        'encoding.undetectedSaveError': "无法可靠判断现有文件的编码，已取消自动保存。请选择明确的编码后再保存。",
        'encoding.unsupportedError': "不支持的文本编码。",
        'encoding.reopenFailed': "重新读取文件失败：{msg}",
        'encoding.reopenDisabledBusy': "当前正在读取或保存，请稍后再试。",
        'encoding.reopenDisabledUnsupported': "二进制或图片文件不能按文本重新打开。",
        'encoding.saveDisabledBusy': "当前正在保存或读取，请稍后再试。",
        'encoding.saveDisabledTruncated': "截断预览不能转换编码保存。",
        'encoding.saveDisabledConflict': "请先解决文件冲突，再以其他编码保存。",
        'encoding.saveDisabledLossy': "当前解码有损，请先以「自动检测」或其他编码重新打开后再保存。",
        'encoding.saveDisabledUnsupported': "二进制或图片文件不能按文本保存。",
        'encoding.saveDisabledReadonly': "当前文件不能以其他编码保存。",
        'encoding.saveDisabledReadOnlyFile': "只读文件不能保存修改或转换编码。",
        'encoding.lossyBadge': "有损解码",
        'changes.title': "远端 Git 改动",
        'changes.failed': "无法读取远端 Git 状态",
        'changes.noGit': "远端未安装 Git，安装后点击刷新。",
        'changes.noRepository': "此工作区不在 Git 仓库中。",
        'changes.unsupportedShell': "当前 Windows 远端未检测到 Git Bash，暂不能查看 Git 状态。",
        'changes.unavailable': "当前无法查看远端 Git 状态。",
        'changes.binary': "二进制文件不提供文本差异。",
        'changes.symlink': "此未跟踪项是符号链接，未读取链接目标。",
        'changes.large': "文件较大，未读取完整内容。可打开文件查看受限预览。",
        'changes.emptyFile': "新建的未跟踪空文件。",
        'changes.noDiff': "当前模式下没有文本差异。",
        'changes.openLine': "打开文件第 {line} 行",
        'changes.detached': "分离 HEAD",
        'changes.readOnly': "查看远端仓库，不自动提交或更改暂存区。",
        'changes.checkout': "选择 checkout",
        'changes.graph': "提交图",
        'changes.history': "提交历史",
        'changes.historyLoading': "正在读取提交历史…",
        'changes.historyEmpty': "没有可显示的提交。",
        'changes.loadMore': "加载更多",
        'changes.commitLoading': "正在读取提交详情…",
        'changes.commitFailed': "无法读取该提交。",
        'changes.commitFiles': "改动文件",
        'changes.commitNoFiles': "此提交没有文件改动。",
        'changes.commitParents': "父提交",
        'changes.commitFirstParent': "合并提交：以下为相对第一父提交的改动。",
        'changes.commitTruncated': "提交差异较大，仅显示部分内容。",
        'changes.commitDiff': "提交差异",
        'changes.staged': "已暂存",
        'changes.working': "工作区",
        'changes.filter': "筛选改动文件",
        'changes.refreshing': "正在刷新远端状态…",
        'changes.loading': "正在读取远端 Git 状态…",
        'changes.stale': "当前显示上次成功读取的结果。",
        'changes.partial': "改动列表过大或部分路径不受支持，仅显示部分结果。",
        'changes.clean': "工作区干净，暂无改动。",
        'changes.conflict': "冲突",
        'changes.untracked': "未跟踪",
        'changes.noMatch': "没有匹配的改动文件。",
        'changes.emptyGroup': "此分组暂无改动。",
        'changes.openFile': "打开远端文件",
        'changes.stagedDiff': "已暂存改动 · 相对 HEAD",
        'changes.workingDiff': "工作区改动 · 相对暂存区",
        'changes.loadingDiff': "正在读取差异…",
        'changes.diff': "远端文件差异",
        'changes.partialDiff': "差异较大，当前仅显示部分内容。",
        'changes.chooseFile': "选择改动文件查看差异。",

      'ide.welcome': '欢迎',
      'ide.welcomeTitle': '远程工作区',
      'ide.welcomeHint': '选择文件开始编辑',
      'ide.guideFiles': '浏览项目文件',
      'ide.guideAgent': '查看 AI 工作记录',
      'ide.documentation': '使用指南',
      'ide.tools': '会话工具', 'ide.toolsHint': '展开或收起会话附加工具与连接信息',
      "local.explorer.tabTitle": "本地文件",
      "local.workbench.openTerminal": "打开本地终端",
      "local.workbench.terminalUnavailable": "本地终端尚不可用，请检查宿主终端插件。",
      "local.workbench.filter": "搜索本地工作区",
      "local.workbench.remote": "本地工作区",
      "local.workbench.copyPath": "复制本地路径",
      "local.workbench.saved": "已保存到本地",
      "local.workbench.loadingFile": "正在读取本地文件…",
      "local.file.readFail": "本地读取失败：{msg}",
      "local.file.listFail": "本地目录读取失败：{msg}",
      "local.file.conflictHelp": "本地文件已变化，草稿已保留。请重新读取并比较后合并修改。",
      "local.file.discardReload": "舍弃草稿并重新读取",
      "local.file.incompletePreview": "当前文件预览不完整，请在终端编辑完整文件。",
      "local.explorer.connection.loading": "正在读取本地目录…",
      "local.explorer.connection.interrupted": "本地访问失败 · 已保留文件列表",
      "local.explorer.connection.ready": "本地目录已就绪",
      "local.ide.welcomeTitle": "本地工作区",
      "local.ide.chooseFile": "从左侧选择项目文件，在这里编辑。",
      "local.file.saveToRemote": "保存到本地",
      "local.file.binary": "二进制文件（{size}），请使用本机应用打开。",
      "local.file.truncated": "… 内容已截断，请在本机应用中查看完整文件。",
      "local.file.conflict": "本地文件已变化，请重新读取",
      "local.changes.title": "本地 Git 改动",
      "local.changes.failed": "无法读取本地 Git 状态",
      "local.changes.noGit": "本机未安装 Git，安装后点击刷新。",
      "local.changes.unavailable": "当前无法查看本地 Git 状态。",
      "local.changes.readOnly": "查看本地仓库，不自动提交或更改暂存区。",
      "local.changes.refreshing": "正在刷新本地状态…",
      "local.changes.loading": "正在读取本地 Git 状态…",
      "local.changes.diff": "本地文件差异",
      "local.changes.openFile": "打开本地文件",
      "workspace.files": "工作区文件",
      "workspace.git": "版本改动",
      'ide.enter': 'IDE 模式', 'ide.exit': '返回普通模式', 'ide.files': '文件',
      'ide.editor': '编辑器', 'ide.chat': '会话', 'ide.openEditor': '打开编辑区',
      'ide.chooseFile': '从左侧选择远程文件，在这里编辑。',
      'ide.unavailable': '当前宿主无法停靠原生会话，请返回普通模式继续工作。',
      'ide.leftWidth': '调整文件栏宽度', 'ide.rightWidth': '调整会话栏宽度',
      'ide.help': '切换布局会保留会话、任务和未保存的编辑。',
      'ide.unsupported': '当前宿主未提供原生编辑区，无法启用 IDE 模式。',

        'workspaceSearch.options': '搜索选项',
        'workspaceSearch.matches': '{n} 个结果',
        'workspaceSearch.scanned': '已扫描 {n} 项',
        'workspaceSearch.activeOptions': '搜索选项 · {n}',

        'workspaceSearch.query': "搜索远程工作区",
        'workspaceSearch.placeholder': "搜索名称，或切换到文件内容",
        'workspaceSearch.mode': "搜索范围",
        'workspaceSearch.names': "文件和目录",
        'workspaceSearch.files': "仅文件",
        'workspaceSearch.directories': "仅目录",
        'workspaceSearch.content': "文件内容",
        'workspaceSearch.caseSensitive': "区分大小写",
        'workspaceSearch.includeIgnored': "包含忽略目录",
        'workspaceSearch.ignoreHint': "默认跳过依赖、构建目录及配置的忽略项；内容搜索跳过二进制和超大文件。",
        'workspaceSearch.results': "远程搜索结果",
        'workspaceSearch.starting': "准备搜索…",
        'workspaceSearch.running': "正在搜索…",
        'workspaceSearch.completed': "搜索完成",
        'workspaceSearch.partial': "已找到部分结果",
        'workspaceSearch.cancelled': "搜索已停止",
        'workspaceSearch.failed': "搜索失败",
        'workspaceSearch.progress': "{dirs} 个目录 · {files} 个文件 · {results} 个结果 · {seconds} 秒",
        'workspaceSearch.stop': "停止",
        'workspaceSearch.retry': "重新搜索",
        'workspaceSearch.partialHint': "达到搜索预算、结果上限或有目录无法读取。缩小关键词范围后重试，当前结果仍可打开。",
        'workspaceSearch.skipped': "跳过 {skipped} 项 · {errors} 项读取失败",
        'workspaceSearch.wait': "正在遍历远端目录，找到的结果会陆续显示。",
        'workspaceSearch.empty': "未找到匹配项。可切换搜索范围，或包含忽略目录后重试。",
        'workspaceSearch.noneYet': "尚无结果。可修改关键词或重新搜索。",
        'workspaceSearch.directory': "目录",
        'workspaceSearch.file': "文件",
        'workspaceSearch.line': "第 {n} 行",

        'settings.sshConfigEditorTitle': "SSH 配置",
        'settings.sshConfigEditorHint': "编辑运行 DSH 的主机上的 SSH 配置，保存后重新检测主机。",
        'settings.sshConfigReload': "重新载入",
        'settings.sshConfigReloadHint': "从磁盘重新读取；有未保存修改时会先确认",
        'settings.sshConfigSaveHint': "保存配置（Ctrl/Cmd+S）",
        'settings.sshConfigClean': "没有未保存的修改",
        'settings.sshConfigSaved': "SSH 配置已保存，主机列表已刷新。",
        'settings.sshConfigReadFailed': "无法读取 SSH 配置：{msg}",
        'settings.sshConfigSaveFailed': "无法保存 SSH 配置：{msg}",
        'settings.sshConfigConflict': "SSH 配置已被其他程序修改。你的草稿已保留，请先复制需要的修改，再重新载入。",
        'settings.discardSshChanges': "放弃 SSH 配置中未保存的修改？",
        'settings.sshEditorUnavailable': "运行中的插件尚不支持内置编辑器，请完全重启 DSH 并刷新页面。",
        'settings.runtimeMismatch': "界面 v{client} 与运行中的服务 v{host} 不一致（磁盘 v{disk}）。请完全重启 DSH 并刷新此页面。",

        'agent.exec': '远程命令',
        'agent.read': '读取远程文件',
        'agent.edit': '修改远程文件',
        'agent.write': '写入远程文件',
        'agent.search': '搜索远程文件',
        'agent.list': '浏览远程目录',
        'agent.sync': '拉取远程文件',
        'agent.push': '推送本地改动',
        'agent.other': '远程操作',
        'agent.preparing': '准备中',
        'agent.running': '执行中',
        'agent.completed': '已完成',
        'agent.failed': '执行失败',
        'agent.stopped': '已停止',
        'agent.timeout': '执行超时',
        'agent.background': '后台运行中',
        'agent.unknown': '结果待确认',
        'agent.diagnostics': '编译诊断',
        'agent.diagnosticErrors': '{n} 项编译错误',
        'agent.raw': '命令输出',
        'agent.inspect': '查看执行记录',
        'agent.exit': '退出码 {code}',
        'agent.duration': '耗时 {n} 秒',
        'agent.open': '打开 {path} 第 {line} 行',
        'agent.before': '替换前',
        'agent.after': '替换后',
        'agent.truncated': '此处显示前 100,000 个字符，可复制输出或查看执行记录。',
        'settings.title': '远程工作区（dsh-remote）',
        'settings.probeDetails': '查看原因',
        'settings.reachable': '可用',
        'settings.unreachable': '不可用',
        'settings.latencyHint': 'SSH 连接与执行探测的总耗时；不影响任何工作区',
        'settings.pageTitle': '远程工作区',
        'settings.categories': '远程工作区设置分类',
        'settings.category.hosts': '主机',
        'settings.category.tools': '连接工具',
        'settings.category.preferences': '插件偏好',
        'settings.hostActions': '{name} 的更多操作',
        'settings.backHosts': '返回主机列表',
        'settings.unsaved': '有未保存的更改',
        'settings.draftRestored': '已恢复上次未保存的主机设置。',
        'settings.discardChanges': '放弃这台主机尚未保存的更改？',
        'explorer.emptyFolder': '此文件夹为空',
        'explorer.connection.loading': '正在读取远程目录…',
        'explorer.connection.interrupted': '远程访问中断 · 已保留文件列表',
        'explorer.connection.ready': '远程目录已就绪',
        'file.conflictHelp': '远端文件已变化，草稿已保留。请复制草稿后重新读取远端版本，再合并修改；当前不会覆盖远端。',
        'file.copyDraft': '复制草稿',
        'project.hostKeyHelp': '请核对服务器指纹是否发生变更，确认可信后在主机设置中处理。',
        'project.authHelp': '请检查这台主机的 SSH 凭据或认证方式；已输入的路径会保留。',
        'project.pathHelp': '请确认目录存在且当前 SSH 用户有访问权限，或重新浏览选择目录。',
        'project.networkHelp': '请检查网络与 SSH 服务后再次打开。若确认请求已发出但响应丢失，工作区可能已创建，请先检查工作区列表。',
        'file.discardConfirm': '舍弃尚未保存的草稿？如需保留，请先复制草稿。',
        'file.discardReload': '舍弃草稿并读取远端',
        'sync.unknown': '镜像同步 · 尚无本次运行记录',
        'sync.running': '镜像同步中…',
        'sync.completed': '上次镜像同步已完成',
        'sync.partial': '镜像同步部分完成',
        'sync.conflicts': '镜像同步存在冲突',
        'sync.failed': '镜像同步失败',
        'sync.pending': '本地改动待推送',
        'sync.explain': '此状态记录实际同步操作，不代表本地与远端始终一致。使用 rw_sync 拉取远端，rw_push 推送本地；文件栏直接访问远端。',
        'sync.conflictHelp': '冲突文件未覆盖。请比较本地镜像与远端版本后合并修改，再执行同步。',
        'explorer.cannotResolve': '暂时无法读取此会话的远程工作区，请重试连接。',
        'project.machineChanged': '浏览期间目标主机发生变化，请重新选择主机后重试。',
        'file.incompletePreview': '当前文件预览不完整。请在远程终端编辑完整文件，避免覆盖未读取的内容。',
        'workbench.explorer': '资源管理器',
        'workbench.openTerminal': '打开远程终端',
        'workbench.terminalUnavailable': '远程终端尚不可用，请检查宿主终端插件与 remote ssh Shell。',
        'workbench.filter': '搜索远程工作区',
        'workbench.collapse': '折叠全部目录',
        'workbench.remote': '远程工作区',
        'workbench.backToFiles': '返回文件树',
        'workbench.copyPath': '复制远程路径',
        'workbench.copyContent': '复制文件内容',
        'workbench.quoteToChat': '引用到对话',
        'workbench.quoteLabel': '代码引用',
        'workbench.find': '在文件中查找',
        'workbench.wrap': '自动换行',
        'workbench.previous': '上一个匹配',
        'workbench.next': '下一个匹配',
        'workbench.closeFind': '关闭查找',
        'workbench.preview': '预览',
        'workbench.source': '源码',
        'workbench.refreshing': '正在刷新…',
        'workbench.lines': '{n} 行',
        'workbench.position': '第 {line} 行，第 {col} 列',
        'workbench.saved': '已保存到远端',
        'workbench.loadingFile': '正在读取远端文件…',
        'workbench.noMatches': '无匹配',
        'workbench.matches': '{current} / {total}',
        'workbench.openFolder': '打开所属目录',
        'project.search': '搜索项目、主机或路径…',
        'project.recent': '最近打开的项目',
        'project.hosts': 'SSH 主机',
        'project.removeRecent': '从最近项目中移除',
        'project.hideHost': '隐藏此主机（不作为工作区）',
        'project.unhideHost': '恢复显示',
        'project.hiddenHosts': '已隐藏的主机（{count}）',
        'project.ignoredByConfig': '由 ~/.ssh/config 忽略',
        'project.noMatches': '没有匹配的项目或主机，试试其他关键词。',
        'project.noHosts': '尚无主机。在运行 DSH 的机器上配置 ~/.ssh/config，然后重试。',
        'project.retry': '重试',
        'project.addingHost': '正在添加主机…',
        'project.configHint': '选择项目直接打开，或从主机浏览目录。主机列表来自 DSH 所在机器的 ~/.ssh/config。',
        'project.back': '切换主机或项目',
        'project.opening': '正在打开远程项目…',
        'project.cancel': '取消打开',
        'project.failed': '打开失败，路径已保留。检查连接或路径后重试。',
        'project.details': '诊断详情',
        'project.cancelled': '已取消打开。',
        'project.folder': '选择远程目录',
        'settings.intro': '管理 SSH 主机与连接配置。每个远程工作区独立连接，可同时使用多台主机。',
        'settings.noMachines': '暂无主机。编辑 SSH 配置添加主机，在新建远程工作区时选择主机和目录。',
        // ── issue #73：首屏就是 ssh 配置里的主机列表（像 VSCode Remote-SSH）──
        'settings.pickHost': 'SSH 主机',
        'settings.hostListSource': '来自 ~/.ssh/config',
        'settings.hostListLoading': '正在读取 ~/.ssh/config…',
        'settings.hostListRefresh': '刷新',
        'settings.hostListRefreshHint': '重新读取 ~/.ssh/config（改完文件点这里，不用重开设置页）',
        'settings.hostListEmpty': '没在 {file} 里找到主机。写好 Host 段后点「刷新」。',
        'settings.hostListFailed': '读取失败：{msg}。这不是你的 ssh 配置有问题（文件根本没读到）——点「刷新」重试；一直失败说明插件版本与服务端不一致，重启 DSH 即可。',
        'settings.openSshConfig': '编辑 SSH 配置',
        'settings.openSshConfigHint': '用本机编辑器打开 ~/.ssh/config。改完点「刷新」，新的 Host 会出现在列表里。',
        'settings.badgeKey': '私钥',
        // 列表的搜索、排序与连接状态（机器一多就要用）。
        'settings.hostFilter': '搜索主机（名字 / 地址 / 用户）',
                'settings.edit': '编辑',
        'settings.hideHost': '隐藏',
        'settings.unhideHost': '取消隐藏',
        'settings.hiddenHosts': '已隐藏的主机（{count}）',
        'settings.hiddenHostsHint': '已隐藏的主机不会出现在「选择工作目录」中；也可以在 ~/.ssh/config 的 Host 块上方或内部添加一行 # dsh-remote: ignore 隐藏。',
        'settings.hostHidden': '已隐藏主机 {name}。',
        'settings.hostShown': '已恢复显示主机 {name}。',
        'settings.badgeIgnoredConfig': 'ssh ignore',
        'settings.badgeSaved': '已保存',
        'settings.delete': '删除',
        'settings.editMachine': '编辑机器',
        'settings.addMachine': '新增机器',
        'settings.adoptAliasHint': '把 {alias} 保存为机器，可在这里填写登录密码（保存后即可继续编辑）',
        'settings.badgeSshConfig': 'ssh cfg',
        // Issue #51 — transport backend (GSSAPI/Kerberos via system OpenSSH).
        'settings.badgeOpenssh': 'openssh',
        'settings.backend': '连接后端',
        'settings.backendNative': 'native（内置 ssh2：密码 / 私钥 / agent / 动态码）',
        'settings.backendOpenssh': 'openssh（调用本机 ssh 命令）',
        'settings.backendOpensshHint': '调用本机 ssh，因此完全遵循 ~/.ssh/config：支持 GSSAPI/Kerberos（kinit 后免密登录）、ProxyCommand、PKCS11Provider、Match 等 OpenSSH 专有特性；主机密钥由 ssh 用你自己的 known_hosts 校验。代价是每条命令都要新建一次连接（比 native 慢），文件浏览（SFTP）仍保持长连接。',
        'settings.backendOpensshAliasOk': '已勾选「使用 ssh_config 别名」：主机名原样交给 ssh，端口/用户/私钥/跳板机一律由 ~/.ssh/config 的 Host 块决定，对应的输入框在 openssh 后端下填了也不生效（这就是「配置唯一来源」，issue #50）。密码/Passphrase 仍会通过 askpass 交给 ssh，仅当 Host 块里没有可用认证时才用得上。',
        'settings.sshBinary': 'ssh 路径',
        'settings.sshBinaryPlaceholder': '留空 = 用 PATH 里的 ssh',
        // Issue #206: the per-machine shell was only reachable by hand-editing
        // machines.json — and applyMachine dropped it anyway. It is an ordinary
        // machine field with an input now.
        'settings.shell': '远端 Shell',
        'settings.shellPlaceholder': '留空 = 自动探测（where bash）',
        'settings.shellHint': 'Windows 远端专用：指定 bash.exe 的路径或包装脚本，覆盖自动探测。例如自动探测到的是 WSL 启动器 stub、或 Git Bash 需要包装才能在 sshd 的 stdio 下存活时使用。POSIX 远端留空即可。',
        // Issue #212: JumpServer 类网关对带命令的会话不分配远端 PTY。
        'settings.terminalNoCommand': '终端纯登录',
        'settings.terminalNoCommandLabel': '终端用纯登录（堡垒机 / 网关适用）',
        'settings.terminalNoCommandHint': 'JumpServer 类网关只给「不带命令的登录」分配远端 PTY：带命令时（即使 -tt）没有行纪律，回车不生效、按键看似无响应。勾选后生成的终端 launcher 只发纯登录，不再自动 cd 到工作区，但拿到真 PTY（zsh 行编辑、窗口缩放正常）。直连普通 sshd 的机器不要勾。',
        // Issue #54: the README told users to point `webAttachCommand` at a
        // private-prefix dsh, but the settings UI offered nowhere to type it —
        // it could only be written by the deploy flow or by hand-editing
        // machines.json. It is an ordinary per-machine field now.
        'settings.webAttachCmd': '远端 dsh 命令',
        'settings.webAttachCmdPlaceholder': '留空 = 用全局 webAttachCommand（默认 dsh）',
        'settings.webAttachCmdHint': '远端 dsh 不在 SSH 登录 PATH 时（私有前缀 / nvm 装的 node）填它的绝对路径，例如 /home/you/.nvm/versions/node/v22.19.0/bin/node /home/you/.dsh-remote/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js。留空则用全局的 webAttachCommand。',
        // Issue #125: reuse a resident remote instance instead of always
        // spawning a second one that shares the same DSH_HOME.
        'settings.webAttachDiscover': '常驻实例发现命令',
        'settings.webAttachDiscoverPlaceholder': '留空 = 总是新起一个远端 dsh web',
        'settings.webAttachDiscoverHint': '「连接并打开」前先在远端执行这条命令：stdout 最后一行打出 http://127.0.0.1:<端口>/?token=… 形式的地址 = 复用那个常驻实例（不会再启新的，断开时也不会停它）；没输出 / 失败 / 超时就照旧新起一个。命令按远端的登录 shell 执行，所以 Windows 远端可以直接写 PowerShell，例如 powershell -NoProfile -Command "Get-Content $env:USERPROFILE\\.dsh-web-url -ErrorAction SilentlyContinue"。',
        'settings.sshImport': '从 ~/.ssh/config 导入',
        'settings.useSshConfig': '使用 SSH 别名',
        'settings.useSshConfigHint': '连的时候会按 ~/.ssh/config 里这个 Host 的实际配置去连（用户/端口/私钥/跳板机都从文件读，改文件就生效）；这里留空即可。',
        'settings.saveWritesSshConfig': '保存后也会更新 SSH 配置中的主机记录。随后可直接编辑 SSH 配置。',
        'settings.sshResolvedTo': '→ {user}@{host}:{port}',
        'settings.sshResolvedNone': '~/.ssh/config 中没有匹配「{alias}」的 Host 条目',
        'settings.sshResolvedWarn': '注意：{msg}',
        'settings.sshAliasSaved': '已按别名保存（连接时解析）',
        'settings.name': '名称',
        'settings.host': '主机',
        'settings.port': '端口',
        'settings.user': '用户',
        'settings.password': '密码',
        // 密码框永远是空的（宿主不会把密文/明文回传），所以「有没有存过密码」
        // 只能靠 placeholder 表达：星号 = 已保存。空框 + 中性提示会让人以为
        // 插件把密码弄丢了。
        'settings.passwordPlaceholder': 'SSH 密码（隐藏输入；不用密码可留空）',
        'settings.secretSavedPlaceholder': '••••••••••••（已保存，留空 = 不修改）',
        'settings.secretSavedHint': '已保存密码。留空可保留，输入新密码后保存即可替换。',
        'settings.passphraseSavedHint': '已保存私钥 passphrase ••••••••••••：留空保存 = 沿用，填新值 = 覆盖。',
        'settings.proxyPwdSavedHint': '已保存跳板机密码 ••••••••••••：留空保存 = 沿用，填新值 = 覆盖。',
        'settings.noCredentialHint': 'native 还没有任何凭据，暂用 OpenSSH。要使用 native，请在高级配置中填写私钥路径，或配置密码、SSH agent 或交互式认证。',
        'settings.proxyCommandHint': '此主机配置了 ProxyCommand，需要使用 OpenSSH。',
        'settings.testUsedSaved': '（本次测试使用了已保存的密码）',
        'settings.testHint': '用上面的配置测试连接；留空的密码/私钥/passphrase 会自动沿用已保存的值',
        'settings.testNeedsHost': '先填写主机地址才能测试',
        'settings.testHost': '检测连接',
        'settings.testManualHint': '仅在点击后执行 SSH 登录探测；打开设置页不会自动连接',
        // 灰按钮必须能解释自己：用户「点了没反应」时唯一能拿到的线索就是 hover 提示。
        'settings.saveNeedsHost': '先填写主机地址才能保存',
        'settings.saveHint': '保存这台机器（留空的密码/私钥/passphrase 沿用已保存的值）',
        'settings.poolRepointFailed': '机器已保存，但切换当前连接失败：{msg}。请重新选择这台机器，或重启 DSH。',
        'settings.fwdNeedsPort': '先填写监听端口才能添加转发',
        'settings.fwdAddHint': '添加一条端口转发',
        'settings.advCollapse': '收起高级配置',
        'settings.advExpand': '高级配置：认证与连接选项',
        'settings.privateKey': '私钥路径',
        'settings.passphrase': 'Passphrase',
        'settings.hostKeyMode': 'HostKey 模式',
        'settings.hkDefault': '（默认 accept-new）',
        'settings.hkAccept': 'accept-new（信任首次，之后校验）',
        'settings.hkVerify': 'verify（严格：拒绝陌生主机）',
        'settings.hkOff': 'off（不校验，不推荐）',
        'settings.agent': 'SSH agent（SSH_AUTH_SOCK）',
        'settings.keyboardInteractive': 'keyboard-interactive（OTP/动态码）',
        'settings.encryptPassword': '加密保存密码（系统钥匙串）',
        'settings.proxyHost': '跳板机',
        'settings.proxyPortUser': '端口/用户',
        'settings.proxyKey': '跳板私钥',
        'settings.cancelEdit': '取消编辑',
        'settings.testing': '连接中…',
        'settings.testOk': '✓ 连接成功',
        'settings.testConn': '测试连接',
        'settings.saving': '保存中…',
        'settings.save': '保存',
        'settings.forwards': '端口转发（SSH 隧道）',
        'settings.forwardsHint': '谁要发起访问，就在谁那边开监听口：监听口开在本机就是本地转发（ssh -L），开在远端就是远程转发（ssh -R）。',
        'settings.fwdLocalHint': '监听口开在本机，连接转发到远端目标。',
        'settings.fwdSideLocal': '本机 -L',
        'settings.fwdSideReverse': '远端 -R',
        'settings.fwdReverseHint': '监听口开在远端，连接转发回本机目标。',
        'settings.fwdStop': '停止',
        'settings.fwdStart': '启动',
        'settings.fwdStarting': '启动中…',
        'settings.fwdSwitchStart': '切换到该主机并启动',
        'settings.fwdSwitchStarting': '切换并启动中…',
        'settings.fwdSwitchHint': '先切换到「{name}」，再启动这条转发（当前：{current}）',
        'settings.fwdHostUnknown': '未指定主机',
        'settings.setCurrent': '设为当前',
        'settings.settingCurrent': '切换中…',
        'settings.currentSet': '已切换当前机器：{name}',
        'settings.currentSetFailed': '切换当前机器失败：{msg}',
        'settings.currentMismatch': '主机端未切换到「{name}」，已取消后续操作',
        'settings.fwdRemove': '删除',
        'settings.fwdDirLocal': '本地 (-L)',
        'settings.fwdDirReverse': '远程 (-R)',
        'settings.fwdListen': '监听端口',
        'settings.fwdTargetHost': '目标主机',
        'settings.fwdTargetPort': '目标端口',
        'settings.fwdAuto': '自动重连',
        'settings.fwdAutoHint': '掉线重连后自动恢复这条转发',
        'settings.fwdLegacyBadge': '需重新确认',
        'settings.fwdLegacyHint': '旧版「自动重连」配置已暂停：重新勾选，并在需要时手动启动一次。',
        'settings.fwdAutoNoticeTitle': '自动重连会做什么？',
        'settings.fwdAutoNoticeBody': '勾选后，这条转发会记住“上次是否在运行”。\n\ndsh-web 启动时会自动连接当前机器，连上后恢复这条转发。\n\n如果机器连不上、凭据失效或端口被占用，本次恢复会失败，但不影响其他功能。\n\nDSH 重启后，只会恢复上次运行中的转发（从没启动过的不会自动启动）。',
        'settings.fwdAutoNoticeTitleReverse': '反向转发的自动重连会做什么？',
        'settings.fwdAutoNoticeBodyReverse': '勾选后，这条反向转发会记住“上次是否在运行”。\n\ndsh-web 启动时会自动连接当前机器，并在这台机器上重新监听端口、把连接转发回你本机；也就是说，重启后它会在远端自动重新打开监听。\n\n只有上次运行中的反向转发会被恢复；如果机器连不上、远端 AllowTcpForwarding 被关闭或端口被占用，本次恢复会失败，但不影响其他功能。\n\n如果不想让远端自动重新监听，请取消勾选或手动停止。',
        'settings.fwdAutoNoticeConfirm': '仍然勾选',
        'settings.fwdAutoNoticeCancel': '取消',
        'settings.fwdAutoNoticeDontShow': '不再提示',
        'settings.fwdAdd': '添加转发',
        'settings.fwdHost': '主机',
        'settings.fwdHostHint': '这条转发属于哪台主机；只有连上该主机时才能启动。可以给还没连接的主机先存下转发。',
        'settings.fwdHostCurrent': '当前',
        'settings.fwdHostEmpty': '（暂无主机）',
        'settings.fwdHostNeeds': '先选择一台主机才能添加转发',
        'settings.fwdAddedOther': '已添加：连上 {name} 后即可启动这条转发',
        'settings.fwdHostStale': '当前运行的插件宿主端还是旧版本，不认识“主机”字段；已撤销这条转发。请重启 DSH 后再添加。',
        'settings.fwdEdit': '编辑',
        'settings.fwdEditHint': '修改方向、监听端口、目标或所属主机；运行中的转发会先停止，保存后按新配置重新启动',
        'settings.fwdSaveChanges': '保存修改',
        'settings.fwdCancelEdit': '取消',
        'settings.fwdUpdated': '已保存修改',
        'settings.fwdEditingBadge': '编辑中',
        'settings.fwdUpdateStale': '当前运行的插件宿主端还是旧版本，没能保存这些修改；已恢复原来的转发。请重启 DSH 后再编辑。',
        'settings.cleanup': '工作区清理（本地镜像与对话）',
        'settings.cleanupRefresh': '刷新',
        'settings.cleanupEmpty': '没有本地镜像。选定一个远程工作区后它会出现在这里。',
        'settings.cleanupChats': ' 个对话',
        'settings.cleanupLive': '有会话在用',
        'settings.cleanupSessions': '删对话',
        'settings.cleanupSessionsHint': '只删该工作区的全部对话（保留镜像与登记）；被占用的会话会跳过',
        'settings.cleanupRecent': '移出最近',
        'settings.cleanupRecentHint': '把工作区从「最近列表/当前工作区」移出，不删镜像（止住自动重建）',
        'settings.cleanupAll': '彻底删除',
        'settings.cleanupAllHint': '对话 + 登记 + 最近记录 + 本地镜像全部删除（远端目录不动），不可恢复',
        'settings.cleanupConfirmAll': '彻底删除工作区「{path}」？它的全部对话、工作区登记、最近记录和本地镜像都会被删除（远端目录不动）。此操作不可恢复。',
        'settings.cleanupConfirmSessions': '删除工作区「{path}」的全部对话？镜像与登记保留。',
        'settings.cleanupDone': '已删除',
        'settings.cleanupFailed': '操作失败：{msg}',
        'settings.audit': '最近执行的远程命令（审计日志）',
        'settings.auditEmpty': '暂无记录（在远端执行的命令会记录到 $DSH_HOME/remote-workspaces/audit.log）',
        'settings.auditRefresh': '刷新日志',
        'settings.auditOpen': '打开日志文件',
        'settings.auditReveal': '在文件夹中显示',
        'settings.auditOpenHint': '用本机默认程序打开审计日志文件（日志在运行 DSH 的这台机器上）',
        'settings.auditRevealHint': '在本机文件管理器里定位这个日志文件',
        'settings.auditOpened': '已打开：{file}',
        'settings.auditRevealed': '已在文件管理器中定位：{file}',
        'settings.auditOpenFailed': '无法自动打开（{msg}）——可以直接复制上面的路径自己打开。',
        'settings.webAttach': '远程 DSH 界面',
        'settings.webAttachHint': '在本机浏览器里打开远程机器上的 DSH 网页界面。不需要在远端开放任何端口：插件会主动 SSH 连出去，在远端启一个只监听 127.0.0.1 的 dsh web，再把它的端口通过 SSH 隧道搬回本机。',
        'settings.webAttachMachine': '机器',
        'settings.webAttachOpen': '连接并打开',
        'settings.webAttachOpening': '正在连接…',
        'settings.webAttachReopen': '打开',
        'settings.webAttachClose': '断开',
        'settings.webAttachCloseStop': '断开并停止远端',
        'settings.webAttachReconnect': '重连',
        'settings.webAttachDropped': '连接已断开',
        'settings.webAttachNone': '尚未连接任何远程界面',
        'settings.webAttachExisting': '或粘贴远端已在运行的界面地址（http://127.0.0.1:<端口>/?token=…）',
        'settings.webAttachExistingGo': '连接已有实例',
        'settings.webAttachTokenWarn': '地址含登录令牌，仅供本机使用，请勿外发。',
        'settings.webAttachFailed': '连接失败：',
        // Issue #125: the discovery outcome, shown on the attach row.
        'settings.webAttachDiscoveryHit': '复用常驻实例',
        'settings.webAttachDiscoveryMiss': '未发现常驻实例，已新起一个',
        'settings.webAttachDiscoveryTimeout': '发现命令超时，已新起一个',
        'settings.webAttachDiscoveryError': '发现命令执行失败，已新起一个',
        'settings.webAttachDiscoveryProbeFailed': '发现的常驻实例未响应探活，已新起一个',
        'settings.remoteAgents': '远端无头子 Agent 安装',
        'settings.remoteAgentsHint': '选择要在远端机器上安装或检测的无头子 Agent（支持单选或多选，默认勾选 DSH Headless）。优先使用远端 npm/pnpm 全局安装；若均缺失，DSH 会回退执行官方远端安装脚本（curl | sh）。',
        'settings.remoteAgentsMachine': '目标机器',
        'settings.remoteAgentsProbe': '检测状态',
        'settings.remoteAgentsInstall': '安装所选',
        'settings.remoteAgentsBusy': '执行中…',
        'settings.remoteAgentsDefault': '默认',
        'settings.remoteAgentsEmpty': '请先添加至少一台远程机器。',
        'settings.remoteAgentsStatusInstalled': '已安装',
        'settings.remoteAgentsStatusNew': '安装成功',
        'settings.remoteAgentsStatusMissing': '未安装',
        'settings.remoteAgentsStatusFailed': '失败',
        'settings.remoteTasks': '远端离线任务与待办（Waiting-on-you）',
        'settings.remoteTasksHint': '离线展示本机保存的远端无头子 Agent 计划回执、需人工拍板的待办队列，以及独立 verify / measurements 验收结果。',
        'settings.remoteTasksRefresh': '刷新回执',
        'settings.remoteTasksInbox': '待你拍板（Waiting-on-you）',
        'settings.remoteTasksEmpty': '暂无远端离线任务回执。',
        'settings.remoteTasksVerify': '验收',
        'settings.remoteTasksMeasure': '量化指标',
        'settings.remoteTasksSessions': '轮次',
        'settings.badgePwd': '密码',
        'settings.badgeKeychain': '钥匙串',
        'settings.badgeProxy': '跳板',
        'settings.update': '更新',
        'settings.updateChecking': '版本信息加载中…',
        'settings.checking': '检查中…',
        'settings.autoUpdate.idle': '自动更新准备中',
        'settings.autoUpdate.checking': '正在自动检查更新',
        'settings.autoUpdate.downloading': '正在下载并安装更新',
        'settings.autoUpdate.reloading': '正在切换到新版本',
        'settings.autoUpdate.current': '自动检查完成，已是最新版本',
        'settings.autoUpdate.paused': '自动更新已暂停',
        'settings.autoUpdate.unsupported': '开发链接安装不执行自动更新',
        'settings.autoUpdate.restart-required': '新版本已安装，请重启 DSH 并刷新页面',
        'settings.autoUpdate.error': '自动更新失败，将自动重试',
        'settings.nextUpdateCheck': '下次检查 {time}',
        'settings.updateReloadFailed': '版本切换未完成：{reason}。请重启 DSH 并刷新页面。',
        'settings.checkUpdate': '检查更新',
        'settings.updateNow': '立即更新',
        'settings.updateMode': '更新模式：',
        'settings.explorerAutoOpen': '打开远程工作区时，自动在侧边栏展开「远程文件」',
        // Issue #279: hide the IDE-mode button for users who prefer the plain layout.
        'settings.ideToggleVisible': '显示「IDE 模式」按钮',
        'settings.updateManual': '手动',
        'settings.updateAuto': '自动',
        'settings.updateOff': '关闭',
        'settings.like': '项目与支持',
        'settings.star': '源代码',
        'settings.feedback': '报告问题',
        'settings.deleted': '已删除',
        'settings.saved': '已保存更新',
        'settings.rebound': '已将 {n} 个本地工作区镜像重新绑定到新地址（内容保留，无需重新同步）',
        'settings.added': '已添加 — 可设为当前',
        'settings.secretStoreFailed': '密码未能写入系统密钥库（{msg}），已按 credentialFallback=plain 回退为明文保存在 machines.json。',
        'settings.secretStoreRefused': '密码未能写入系统密钥库（{msg}），已放弃保存该密码（不会以明文落盘）。修复密钥库后重新保存，或把 credentialFallback 设为 plain 以接受明文回退。',
        'settings.connOk': '连接成功',
        'settings.connOkWith': '连接成功（{user}@{host}，{latency}ms）{shell}',
        'settings.connFail': '连接失败',
        'settings.shellWin': '（Windows · Git Bash）',
        'settings.shellWinNoGit': '（Windows · 未找到 Git Bash）',
        'settings.shellPosix': '（POSIX）',
        'settings.updateFail': '检查更新失败',
        'settings.updateAvailable': '发现新版本 v{version}',
        'settings.updateLatest': '已是最新版本（v{version}）',
        'settings.updateConfirm': '将更新 dsh-remote 到 v{version}，替换本机插件文件并在线热切换宿主半（不重启 Harness）。继续？',
        'settings.updateApplied': '✅ 已更新到 v{to}（{from} → {to}），宿主半已在线热切换。',
'settings.updateAppliedNoReload': '✅ 已更新到 v{to}（{from} → {to}）。重启 Harness 生效。',
'settings.updatePendingReload': '磁盘已是 v{disk}，运行中仍是 v{loaded}。请完全重启 DSH 并刷新页面。',
'settings.selfUpdateBlocked': 'ℹ️ 当前是 link:/开发模式安装（不在 node_modules 下），已禁止自动更新以免覆盖源码——请在你的源码仓库里更新。',
'settings.updateRegistryError': '更新来源查询失败：{msg}',
        'settings.updateFailed': '更新失败',
        'settings.updateFailedMsg': '更新失败: {msg}',
        'settings.registryUnreachable': '无法连接 npm registry',
        'settings.updateModeSet': '更新模式已设为「{mode}」',
        'settings.updateModeSaveFail': '模式保存失败: {msg}',
        'settings.deleteConfirm': '确定删除这台机器？',
        'settings.delFail': '删除失败: {msg}',
        'settings.addFail': '保存失败: {msg}',
        'settings.modeAuto': '自动',
        'settings.modeOff': '关闭',
        'settings.modeManual': '手动',
        'settings.habitatTitle': 'Habitat 3D 海边工作室（配套插件）',
        'settings.habitatDesc': '在可交互 3D 工作室中实时观看各 AI Agent 的原生终端、工作区与协作过程，不影响默认对话界面。',
        'settings.habitatReady': '已就绪 v{version} · 点击对话输入框右上角 Habitat 图标即可进入 3D 工作室。',
        'settings.habitatRestart': '已安装 v{version} · 重启 DSH 并刷新页面即可体验 3D 工作室。',
        'settings.habitatInstalling': '正在后台安装 Habitat 3D 工作室…',
        'settings.habitatDisabledByUser': '已安装（当前在 DSH 插件管理中已停用），可随时在插件列表重新启用。',
        'settings.habitatNotInstalled': '尚未安装（不影响远程工作区正常使用）。',
        'settings.habitatInstallBtn': '安装 Habitat 3D 工作室',
        'settings.habitatInstallingBtn': '安装中…',
        'settings.habitatDocs': '了解 Habitat ↗',
        'settings.habitatInstallFail': '安装失败：{msg}',
        'picker.title': '选择工作目录',
        'picker.close': '关闭',
        'picker.tabLocal': '本机',
        'picker.tabRemote': '远程',
        'picker.localIntro': '弹出系统文件夹对话框选择；不可用时用内置目录浏览，也可直接输入本机目录。',
        'picker.localPlaceholder': '本机目录，如 C:\\Users\\you\\project',
        'picker.useLocalPath': '选用此本地路径',
        'picker.openSysPicker': '打开系统文件夹选择器',
        'picker.opening': '打开中…',
        'picker.remoteMachine': '远程机器:',
        'picker.chooseMachine': '— 选择机器 —',
        'picker.noMachines': '还没有机器，请先在设置里添加',
        'picker.recent': '最近:',
        'picker.pathPlaceholder': '输入远程路径（自动补全）',
        'picker.suggestionsHint': '输入路径查看目录建议，或点击“浏览…”选择文件夹。',
        'picker.pathPlaceholderWin': '输入远程路径，如 C:\\Users\\…（自动补全）',
        'picker.chooseMachineFirst': '先选远程机器',
        'picker.browse': '浏览…',
        'picker.home': '~ 主目录',
        'picker.setRemoteWs': '设为远程工作区',
        'picker.mirroring': '镜像中…',
        'picker.cancel': '取消',
        'confirm.title': '请确认',
        'picker.selectDir': '选择工作目录',
        'picker.selected': '所选: {path}',
        'picker.driveRoot': '（驱动器根）',
        'picker.emptyDir': '（空目录）',
        'picker.loading': '加载中…',
        'picker.readingRoot': '正在读取根目录…',
        'picker.back': '回上一级',
        'picker.closeBtn': '关闭',
        'picker.newDir': '新建目录',
        'picker.newFolder': '新建文件夹',
        'picker.creating': '正在创建文件夹…',
        'picker.invalidFolder': '请输入单个文件夹名称，不能包含路径分隔符或使用 .、..。',
        'picker.create': '新建',
        'picker.chooseThis': '选用此路径',
        'picker.enterDir': '进入 {name}',
        'picker.enterDrive': '进入驱动器 {name}',
        'picker.fileAt': '文件: {name}',
        'picker.cancelled': '已取消选择',
        'picker.noSysPicker': '无法打开系统文件夹选择器，可直接在输入框填本地路径',
        'picker.timeout': '目录选择已超时，请重试或直接在输入框填本地路径',
        'picker.pickerBinNotFound': '未找到目录选择器程序',
        'picker.noSysPickerHost': '当前系统不支持自动打开目录选择器，请在输入框直接填本地路径',
        'picker.noHomeWin': 'Windows 远程暂不支持 ~ 解析，请直接输入绝对路径',
        'picker.typePath': ' — 可直接在输入框填本地路径',
        'picker.noHome': '无法解析主目录',
        'picker.newDirName': '新建目录名（在 {path} 下）',
        'picker.noSubdir': '（没有子目录 — 可直接选用当前目录）',
        'picker.truncated': '（条目过多已截断）',
        'picker.thisPc': '此电脑',
        'picker.chooseDrive': ' 选择驱动器',
        'picker.homeBtn': '🏠',
        'picker.goHome': '回家目录',
        'picker.hintKeys': '↑↓ 选择补全 · Enter 补全/确认 · Esc 返回 · Ctrl/⌘+Enter 打开工作区',
        'picker.hintBrowse': 'Enter 进入目录 · Esc 返回路径输入',
        'picker.star': '⭐ Star dsh-remote',
        'picker.feedback': '反馈 / 提 issue',
        'explorer.refresh': '刷新',
        'explorer.newDir': '新建目录',
        'explorer.more': '…',
        'explorer.pickRemote': '选择远程工作区',
        'explorer.pickRemoteHint': '在远程主机上选择要浏览的目录（只影响这个会话的文件面板，不改动会话的工作区绑定）',
        'explorer.checkoutLabel': 'Git 工作树',
        'explorer.checkoutHint': '切换文件树使用的 worktree / checkout（只影响文件面板与相对链接的根目录，不改会话的工作目录）',
        'explorer.checkoutSession': '会话工作区',
        'explorer.retry': '重试',
        'explorer.registryUnavailable': '暂时无法读取远程工作区列表，因此无法判断这个会话是不是远程会话。请重试。',
        'explorer.remoteWs': '远程工作区: {path}{host}',
        'explorer.hostTag': '  ({user}@{host})',
        'explorer.noRemoteWs': '未设置远程工作区',
        'explorer.sessionLocal': '当前会话未使用远程工作区',
        'explorer.localSession': '当前会话是本地工作区，未使用远程文件。\n\n如需访问远程，可在设置页将某台机器「设为当前」，再用上方「…」选择远程工作区。',
        // issue #49：会话列表里标识「这是远程会话，连的是哪台机」
        'session.remoteBadge': '远程会话：{target}',
        'session.remoteHover': '远程主机：{target}',
        'execution.plugin': 'dsh-remote 执行',
        'execution.official': '官方 SSH 执行',
        'execution.useOfficial': '改用官方 SSH',
        'execution.usePlugin': '切回 dsh-remote',
        'execution.title': '执行后端：{backend}\n主机：{host}\n目录：{cwd}\n工作区绑定：{workspace}',
        'explorer.loading': '加载中…',
        'explorer.dirMissing': '目录不存在或已被删除',
        'explorer.notConnected': '未连接远程主机（重启后需在设置中将机器「设为当前」，或刷新右侧列）',
        'explorer.softError': '⚠ {msg}（显示缓存，可点 ↻ 刷新）',
        'explorer.busy': '处理中… ',
        'explorer.menuExpand': '📂 展开/收起',
        'explorer.menuOpen': '📄 打开文件',
        'explorer.menuDownload': '⬇ 下载到本地镜像',
        'explorer.menuDownloadLocal': '⬇ 下载到本机',
        'explorer.downloadLocal': '下载到本机',
        // Issue #207: mirror downloads are invisible without a picker — say
        // where the file landed and offer to reveal it.
        'explorer.downloadedNote': '已下载到本地镜像：{path}',
        'explorer.showInFolder': '在文件夹中显示',
        'explorer.dismissNote': '关闭提示',
        'explorer.menuCopyRel': '📋 复制相对地址',
        'explorer.menuCopyAbs': '📋 复制绝对地址',
        'explorer.menuRename': '✏ 重命名',
        'explorer.menuDelete': '🗑 删除',
        'explorer.menuDeleteDir': '🗑 删除（含子目录）',
        'explorer.renamePrompt': '重命名为（新名字）',
        'explorer.renameTitle': '重命名',
        'explorer.mkdirTitle': '新建目录',
        'explorer.namePlaceholder': '名称',
        'explorer.deleteConfirm': '确认删除 {path}？',
        'explorer.copied': '已复制',
        'explorer.tabTitle': '远程文件',
        'file.readonly': '只读',
        'file.editing': '编辑中',
        'file.saveToRemote': '保存到远程',
        'file.saving': '保存中…',
        'file.cancel': '取消',
        'file.discardChanges': '放弃更改',
        'file.edit': '编辑',
        'file.download': '下载',
        'file.loading': '加载中…',
        'file.binary': '二进制文件 ({size}) — 请用「下载」或 rw_download / 本地镜像查看。',
        'file.unknownSize': '未知大小',
        'file.empty': '（空文件）',
        'file.truncated': '… 内容已截断（只读远程查看，完整文件请用 rw_read_file / 下载）',
        'file.conflict': '远端文件已变化，请重新读取',
        'file.dirty': '未保存',
        'file.saveHint': 'Ctrl/⌘+S 保存',
        'file.downloaded': '已下载到本地镜像{local}',
        'file.downloadedToComputer': '已开始下载到本机',
        'file.downloadedAt': ': {path}',
        'file.localCopyMissing': '远端没有此文件，但本地镜像中有同名副本。',
        'file.localCopyHelp': '可先只读查看，确认后上传到远端。上传仅创建新文件，不覆盖已有文件。',
        'file.localCopyView': '查看本地副本',
        'file.localCopyPublish': '上传到远端并打开',
        'file.localCopySource': '本地镜像副本 · 只读，尚未上传到远端',
        'file.readFail': '远程读取失败: {msg}',
        'file.listFail': '远程目录读取失败: {msg}',
        // Issue #55: a file link in a remote Session cannot be mapped onto the
        // remote host (no mirror for the Session's cwd), so say so instead of
        // rendering an empty editor.
        // The host MarkdownText renders code blocks / footnotes with chrome
        // strings from its `labels` prop and dereferences them unguarded.
        'file.markdown.copy': '复制',
        'file.markdown.copied': '已复制',
        'file.markdown.code': '代码块',
        'file.markdown.wrap': '自动换行',
        'file.markdown.unwrap': '取消换行',
        'file.markdown.footnotes': '脚注',
        'file.linkUnresolved': '这个文件链接无法对应到远端路径（该会话的工作区不是一个远程镜像目录）。请用侧栏「远程文件」打开，或用 rw_read_file 读取。',
        'common.refresh': '刷新',
        'common.close': '关闭',
        'common.confirm': '确认',
      },
      en: {
        'workbench.savedWithDraft': 'Saved; newer edits are still unsaved',
        'change.applied': "Applied on remote",
        'change.turn': 'Edited remote files ({n})', 'change.cumulative': 'Cumulative', 'change.partial': 'Incomplete counts',
        'change.unchanged': "Content unchanged",
        'change.expand': "Expand {n} more lines",
        'change.collapse': "Collapse diff",
        'change.hunk': "Change hunk {n}",
        'change.binary': "Written successfully. Binary content has no text diff.",
        'change.noBaseline': "Written successfully. The original file was too large to capture a baseline; this overwrite is not shown as a new file.",
        'change.truncated': "The change is large; only part of its diff is shown. Open the remote file to inspect current content.",
        'change.legacy': "Requested replacement · full applied diff is unavailable in this record",

        'file.mixedEol': "Mixed EOL",
        'encoding.triggerTitle': "Encoding: {encoding}. Click to reopen or save with another encoding.",
        'encoding.menuLabel': "Encoding actions",
        'encoding.menuReopen': "Reopen with Encoding",
        'encoding.menuSave': "Save with Encoding",
        'encoding.pickerReopenTitle': "Reopen with Encoding",
        'encoding.pickerSaveTitle': "Save with Encoding",
        'encoding.searchPlaceholder': "Search encodings or aliases…",
        'encoding.searchLabel': "Search encodings",
        'encoding.optionsLabel': "Encoding options",
        'encoding.noMatch': "No matching encodings.",
        'encoding.auto': "Auto-detect",
        'encoding.autoHint': "Detect the encoding from the file's raw bytes again (reopen only)",
        'encoding.autoDetected': "Auto-detected",
        'encoding.current': "Current",
        'encoding.source': "Source: {encoding}",
        'encoding.sourceToTarget': "Source: {source} → Target: {target}",
        'encoding.reopenHint': "Choose how the file's raw bytes should be decoded. Auto-detect re-reads bytes and detects the encoding again.",
        'encoding.saveHint': "Choose the encoding used to save the current text. Characters that cannot be represented are rejected without changing the file.",
        'encoding.gb2312Note': "GB2312 uses GBK-compatible character coverage on this host; strict GB2312 subset coverage is not guaranteed.",
        'encoding.pickerClose': "Close encoding picker",
        'encoding.reopenDirtyTitle': "Reopen with {encoding}?",
        'encoding.reopenDirtyMessage': "You have unsaved changes. Save them and reopen, discard changes and reopen, or cancel.",
        'encoding.reopenDirtySave': "Save and Reopen",
        'encoding.reopenDirtyDiscard': "Discard changes and reopen",
        'encoding.reopenDirtyCancel': "Cancel",
        'encoding.decodeLossyNotice': "{encoding} could not decode these bytes cleanly; some characters were replaced. Reopen with Auto-detect or another encoding before saving.",
        'encoding.lossySaveError': "Cannot save losslessly as {encoding}: the text contains characters that {encoding} cannot represent. Save with UTF-8 instead.",
        'encoding.undetectedSaveError': "Could not determine the existing file encoding reliably, so the automatic save was cancelled. Choose an explicit encoding to save.",
        'encoding.unsupportedError': "Unsupported text encoding.",
        'encoding.reopenFailed': "Could not reopen the file: {msg}",
        'encoding.reopenDisabledBusy': "A read or save is already in progress. Try again shortly.",
        'encoding.reopenDisabledUnsupported': "Binary and image files cannot be reopened as text.",
        'encoding.saveDisabledBusy': "A save or read is already in progress. Try again shortly.",
        'encoding.saveDisabledTruncated': "Truncated previews cannot be saved with a new encoding.",
        'encoding.saveDisabledConflict': "Resolve the file conflict before saving with another encoding.",
        'encoding.saveDisabledLossy': "The current decoding is lossy. Reopen with Auto-detect or another encoding before saving.",
        'encoding.saveDisabledUnsupported': "Binary and image files cannot be saved as text.",
        'encoding.saveDisabledReadonly': "The current file cannot be saved with another encoding.",
        'encoding.saveDisabledReadOnlyFile': "Read-only files cannot be modified or converted.",
        'encoding.lossyBadge': "Lossy decode",
        'changes.title': "Remote Git changes",
        'changes.failed': "Could not read remote Git status",
        'changes.noGit': "Git is unavailable on the remote host. Install it, then refresh.",
        'changes.noRepository': "This workspace is not inside a Git repository.",
        'changes.unsupportedShell': "Git inspection requires Git Bash on this Windows remote.",
        'changes.unavailable': "Remote Git inspection is unavailable.",
        'changes.binary': "Binary files have no text diff.",
        'changes.symlink': "This untracked item is a symbolic link; its target was not read.",
        'changes.large': "This file is large; open it for a bounded preview.",
        'changes.emptyFile': "New untracked empty file.",
        'changes.noDiff': "No text diff in this mode.",
        'changes.openLine': "Open file at line {line}",
        'changes.detached': "Detached HEAD",
        'changes.readOnly': "Inspect the remote repository without changing commits or the index.",
        'changes.checkout': "Choose a checkout",
        'changes.graph': "Commit graph",
        'changes.history': "Commit history",
        'changes.historyLoading': "Reading commit history…",
        'changes.historyEmpty': "No commits to show.",
        'changes.loadMore': "Load more",
        'changes.commitLoading': "Loading commit…",
        'changes.commitFailed': "Could not read this commit.",
        'changes.commitFiles': "Changed files",
        'changes.commitNoFiles': "This commit changes no files.",
        'changes.commitParents': "Parents",
        'changes.commitFirstParent': "Merge commit: showing changes against its first parent.",
        'changes.commitTruncated': "The commit diff is large; showing only part of it.",
        'changes.commitDiff': "Commit diff",
        'changes.staged': "Staged",
        'changes.working': "Working tree",
        'changes.filter': "Filter changed files",
        'changes.refreshing': "Refreshing remote status…",
        'changes.loading': "Reading remote Git status…",
        'changes.stale': "Showing the last successfully read snapshot.",
        'changes.partial': "The change list is large or has unsupported paths; showing partial results.",
        'changes.clean': "The working tree is clean.",
        'changes.conflict': "Conflict",
        'changes.untracked': "Untracked",
        'changes.noMatch': "No changed files match.",
        'changes.emptyGroup': "No changes in this group.",
        'changes.openFile': "Open remote file",
        'changes.stagedDiff': "Staged changes · against HEAD",
        'changes.workingDiff': "Working changes · against the index",
        'changes.loadingDiff': "Loading diff…",
        'changes.diff': "Remote file diff",
        'changes.partialDiff': "This diff is large; showing partial content.",
        'changes.chooseFile': "Select a changed file to inspect its diff.",

      'ide.welcome': 'Welcome',
      'ide.welcomeTitle': 'Remote workspace',
      'ide.welcomeHint': 'Choose a file to start editing',
      'ide.guideFiles': 'Browse project files',
      'ide.guideAgent': 'View AI activity',
      'ide.documentation': 'User guide',
      'ide.tools': 'Chat tools', 'ide.toolsHint': 'Show or hide extra conversation tools and connection details',
      "local.explorer.tabTitle": "Local files",
      "local.workbench.openTerminal": "Open local terminal",
      "local.workbench.terminalUnavailable": "Local terminal unavailable. Check the host terminal plugin.",
      "local.workbench.filter": "Search local workspace",
      "local.workbench.remote": "Local workspace",
      "local.workbench.copyPath": "Copy local path",
      "local.workbench.saved": "Saved locally",
      "local.workbench.loadingFile": "Reading local file…",
      "local.file.readFail": "Local read failed: {msg}",
      "local.file.listFail": "Local listing failed: {msg}",
      "local.file.conflictHelp": "Local file changed. Your draft is retained; reload and compare before merging.",
      "local.file.discardReload": "Discard draft and reload",
      "local.file.incompletePreview": "Incomplete preview; edit the complete file in the terminal.",
      "local.explorer.connection.loading": "Reading local directory…",
      "local.explorer.connection.interrupted": "Local access failed · file list retained",
      "local.explorer.connection.ready": "Local directory ready",
      "local.ide.welcomeTitle": "Local workspace",
      "local.ide.chooseFile": "Select a project file on the left to edit here.",
      "local.file.saveToRemote": "Save locally",
      "local.file.binary": "Binary file ({size}); open it with a local application.",
      "local.file.truncated": "… Preview truncated; open the complete file with a local application.",
      "local.file.conflict": "Local file changed; reload before saving",
      "local.changes.title": "Local Git changes",
      "local.changes.failed": "Could not read local Git status",
      "local.changes.noGit": "Git is unavailable on this host. Install it and refresh.",
      "local.changes.unavailable": "Local Git status is unavailable.",
      "local.changes.readOnly": "Inspect the local repository without changing commits or the index.",
      "local.changes.refreshing": "Refreshing local status…",
      "local.changes.loading": "Reading local Git status…",
      "local.changes.diff": "Local file diff",
      "local.changes.openFile": "Open local file",
      "workspace.files": "Workspace files",
      "workspace.git": "Changes",
      'ide.enter': 'IDE mode', 'ide.exit': 'Return to standard mode', 'ide.files': 'Files',
      'ide.editor': 'Editor', 'ide.chat': 'Chat', 'ide.openEditor': 'Open editor area',
      'ide.chooseFile': 'Choose a remote file on the left to edit it here.',
      'ide.unavailable': 'This host cannot dock the native conversation. Return to standard mode to continue.',
      'ide.leftWidth': 'Resize file column', 'ide.rightWidth': 'Resize chat column',
      'ide.help': 'Switch layouts without losing conversations, running tasks, or unsaved edits.',
      'ide.unsupported': 'This host does not expose the native editor area required by IDE mode.',

        'workspaceSearch.options': 'Search options',
        'workspaceSearch.matches': '{n} results',
        'workspaceSearch.scanned': '{n} scanned',
        'workspaceSearch.activeOptions': 'Search options · {n}',

        'workspaceSearch.query': "Search remote workspace",
        'workspaceSearch.placeholder': "Search names, or switch to file contents",
        'workspaceSearch.mode': "Search scope",
        'workspaceSearch.names': "Files and folders",
        'workspaceSearch.files': "Files only",
        'workspaceSearch.directories': "Folders only",
        'workspaceSearch.content': "File contents",
        'workspaceSearch.caseSensitive': "Match case",
        'workspaceSearch.includeIgnored': "Include ignored folders",
        'workspaceSearch.ignoreHint': "Skips dependencies, build folders and configured ignores by default; content search skips binary and oversized files.",
        'workspaceSearch.results': "Remote search results",
        'workspaceSearch.starting': "Preparing search…",
        'workspaceSearch.running': "Searching…",
        'workspaceSearch.completed': "Search complete",
        'workspaceSearch.partial': "Partial results",
        'workspaceSearch.cancelled': "Search stopped",
        'workspaceSearch.failed': "Search failed",
        'workspaceSearch.progress': "{dirs} folders · {files} files · {results} results · {seconds}s",
        'workspaceSearch.stop': "Stop",
        'workspaceSearch.retry': "Search again",
        'workspaceSearch.partialHint': "Reached a search budget or result limit, or some folders were unreadable. Narrow the query and retry; current results remain available.",
        'workspaceSearch.skipped': "{skipped} skipped · {errors} read failures",
        'workspaceSearch.wait': "Scanning remote folders. Results will appear as they are found.",
        'workspaceSearch.empty': "No matches. Change the search scope or include ignored folders and retry.",
        'workspaceSearch.noneYet': "No results yet. Change the query or search again.",
        'workspaceSearch.directory': "Folder",
        'workspaceSearch.file': "File",
        'workspaceSearch.line': "Line {n}",

        'settings.sshConfigEditorTitle': "SSH configuration",
        'settings.sshConfigEditorHint': "Edit SSH configuration on the host running DSH. Saving rechecks the host list.",
        'settings.sshConfigReload': "Reload from disk",
        'settings.sshConfigReloadHint': "Reload from disk after confirming any unsaved changes",
        'settings.sshConfigSaveHint': "Save configuration (Ctrl/Cmd+S)",
        'settings.sshConfigClean': "No unsaved changes",
        'settings.sshConfigSaved': "SSH configuration saved; host list refreshed.",
        'settings.sshConfigReadFailed': "Could not read SSH configuration: {msg}",
        'settings.sshConfigSaveFailed': "Could not save SSH configuration: {msg}",
        'settings.sshConfigConflict': "SSH configuration changed outside this editor. Your draft is retained; copy your changes before reloading.",
        'settings.discardSshChanges': "Discard unsaved SSH configuration changes?",
        'settings.sshEditorUnavailable': "The running plugin does not support the built-in editor yet. Restart DSH and refresh this page.",
        'settings.runtimeMismatch': "UI v{client} differs from running service v{host} (disk v{disk}). Restart DSH and refresh this page.",

        'agent.exec': 'Remote command',
        'agent.read': 'Read remote file',
        'agent.edit': 'Edit remote file',
        'agent.write': 'Write remote file',
        'agent.search': 'Search remote files',
        'agent.list': 'Browse remote directory',
        'agent.sync': 'Pull remote files',
        'agent.push': 'Push local changes',
        'agent.other': 'Remote operation',
        'agent.preparing': 'Preparing',
        'agent.running': 'Running',
        'agent.completed': 'Completed',
        'agent.failed': 'Failed',
        'agent.stopped': 'Stopped',
        'agent.timeout': 'Timed out',
        'agent.background': 'Running in background',
        'agent.unknown': 'Outcome unknown',
        'agent.diagnostics': 'Compiler diagnostics',
        'agent.diagnosticErrors': '{n} compiler errors',
        'agent.raw': 'Command output',
        'agent.inspect': 'Inspect execution',
        'agent.exit': 'Exit code {code}',
        'agent.duration': '{n} seconds',
        'agent.open': 'Open {path} at line {line}',
        'agent.before': 'Before replacement',
        'agent.after': 'After replacement',
        'agent.truncated': 'Showing the first 100,000 characters. Copy the output or inspect the execution for more.',
        'settings.title': 'Remote workspace (dsh-remote)',
        'settings.probeDetails': 'Show reason',
        'settings.reachable': 'Reachable',
        'settings.unreachable': 'Unavailable',
        'settings.latencyHint': 'Total time for SSH connection and command probe; no workspace is changed',
        'settings.pageTitle': 'Remote workspace',
        'settings.categories': 'Remote workspace settings categories',
        'settings.category.hosts': 'Hosts',
        'settings.category.tools': 'Connection tools',
        'settings.category.preferences': 'Preferences',
        'settings.hostActions': 'More actions for {name}',
        'settings.backHosts': 'Back to hosts',
        'settings.unsaved': 'Unsaved changes',
        'settings.draftRestored': 'Your unsaved host settings have been restored.',
        'settings.discardChanges': 'Discard the unsaved changes to this host?',
        'explorer.emptyFolder': 'This folder is empty',
        'explorer.connection.loading': 'Reading remote directory…',
        'explorer.connection.interrupted': 'Remote access interrupted · File list preserved',
        'explorer.connection.ready': 'Remote directory ready',
        'file.conflictHelp': 'The remote file changed. Your draft is preserved. Copy it, reload the remote version, and merge your edits before saving.',
        'file.copyDraft': 'Copy draft',
        'project.hostKeyHelp': 'Verify the server fingerprint. Resolve trusted host-key changes in host settings before retrying.',
        'project.authHelp': 'Check the SSH credentials or authentication method for this host. Your path is preserved.',
        'project.pathHelp': 'Check that the directory exists and your SSH user can access it, or browse to another folder.',
        'project.networkHelp': 'Check the network and SSH service before opening again. If the response was lost after submission, the workspace may already exist; check your workspace list first.',
        'file.discardConfirm': 'Discard the unsaved draft? Copy it first if you want to keep your changes.',
        'file.discardReload': 'Discard draft and reload remote',
        'sync.unknown': 'Mirror sync · No activity recorded this run',
        'sync.running': 'Syncing mirror…',
        'sync.completed': 'Last mirror sync completed',
        'sync.partial': 'Mirror sync partially completed',
        'sync.conflicts': 'Mirror sync has conflicts',
        'sync.failed': 'Mirror sync failed',
        'sync.pending': 'Local changes pending upload',
        'sync.explain': 'This records actual sync operations, not continuous equality. Use rw_sync to download and rw_push to upload. The file explorer reads the remote host directly.',
        'sync.conflictHelp': 'Conflicting files were not overwritten. Compare and merge the local mirror and remote versions before syncing again.',
        'explorer.cannotResolve': 'Could not resolve this session’s remote workspace. Retry the connection.',
        'project.machineChanged': 'The active host changed while browsing. Select your intended host and try again.',
        'file.incompletePreview': 'This preview is incomplete. Edit the full file in the remote terminal to avoid overwriting unseen content.',
        'workbench.explorer': 'Explorer',
        'workbench.openTerminal': 'Open remote terminal',
        'workbench.terminalUnavailable': 'Remote terminal is unavailable. Check the host terminal plugin and remote ssh shell.',
        'workbench.filter': 'Search remote workspace',
        'workbench.collapse': 'Collapse all folders',
        'workbench.remote': 'Remote workspace',
        'workbench.backToFiles': 'Back to explorer',
        'workbench.copyPath': 'Copy remote path',
        'workbench.copyContent': 'Copy file content',
        'workbench.quoteToChat': 'Quote to chat',
        'workbench.quoteLabel': 'Code quote',
        'workbench.find': 'Find in file',
        'workbench.wrap': 'Word wrap',
        'workbench.previous': 'Previous match',
        'workbench.next': 'Next match',
        'workbench.closeFind': 'Close find',
        'workbench.preview': 'Preview',
        'workbench.source': 'Source',
        'workbench.refreshing': 'Refreshing…',
        'workbench.lines': '{n} lines',
        'workbench.position': 'Ln {line}, Col {col}',
        'workbench.saved': 'Saved to remote',
        'workbench.loadingFile': 'Reading remote file…',
        'workbench.noMatches': 'No matches',
        'workbench.matches': '{current} / {total}',
        'workbench.openFolder': 'Open containing folder',
        'project.search': 'Search projects, hosts or paths…',
        'project.recent': 'Recent projects',
        'project.hosts': 'SSH hosts',
        'project.removeRecent': 'Remove from recent projects',
        'project.hideHost': 'Hide host from workspace picker',
        'project.unhideHost': 'Show',
        'project.hiddenHosts': 'Hidden hosts ({count})',
        'project.ignoredByConfig': 'Ignored in ~/.ssh/config',
        'project.noMatches': 'No matching projects or hosts. Try another search.',
        'project.noHosts': 'No hosts yet. Configure ~/.ssh/config on the DSH host, then retry.',
        'project.retry': 'Retry',
        'project.addingHost': 'Adding host…',
        'project.configHint': 'Open a recent project directly, or select a host to choose a folder. New hosts come from ~/.ssh/config on the DSH host.',
        'project.back': 'Switch host or project',
        'project.opening': 'Opening remote project…',
        'project.cancel': 'Cancel opening',
        'project.failed': 'Could not open this project. Your path is preserved; check the connection or path and retry.',
        'project.details': 'Diagnostic details',
        'project.cancelled': 'Opening cancelled.',
        'project.folder': 'Choose remote folder',
        'settings.intro': 'Manage SSH hosts and connection settings. Each remote workspace connects independently; multiple hosts can be used in parallel.',
        'settings.noMachines': 'No hosts yet. Add hosts to your SSH configuration, then choose a host and folder when creating a remote workspace.',
        'settings.pickHost': 'Choose a remote machine',
        'settings.hostListSource': 'from ~/.ssh/config',
        'settings.hostListLoading': 'Reading ~/.ssh/config…',
        'settings.hostListRefresh': 'Refresh',
        'settings.hostListRefreshHint': 'Re-read ~/.ssh/config (no need to reopen this page)',
        'settings.hostListEmpty': 'No hosts found in {file}. Add Host blocks, then hit Refresh.',
        'settings.hostListFailed': 'Could not read it: {msg}. This is NOT a problem with your ssh config (the file was never read) — hit Refresh; if it keeps failing the plugin versions are out of sync, so restart DSH.',
        'settings.openSshConfig': 'Edit SSH config',
        'settings.openSshConfigHint': 'Open ~/.ssh/config in your editor. Hit Refresh afterwards and the new Host shows up here.',
        'settings.badgeKey': 'key',
        'settings.hostFilter': 'Search hosts (name / address / user)',
                'settings.edit': 'Edit',
        'settings.hideHost': 'Hide',
        'settings.unhideHost': 'Unhide',
        'settings.hiddenHosts': 'Hidden hosts ({count})',
        'settings.hiddenHostsHint': 'Hidden hosts are omitted from the workspace picker. You can also add # dsh-remote: ignore above or inside a Host block in ~/.ssh/config.',
        'settings.hostHidden': 'Hid host {name}.',
        'settings.hostShown': 'Restored host {name}.',
        'settings.badgeIgnoredConfig': 'ssh ignore',
        'settings.badgeSaved': 'saved',
        'settings.delete': 'Delete',
        'settings.editMachine': 'Edit machine',
        'settings.addMachine': 'New machine',
        'settings.adoptAliasHint': 'Save {alias} as a machine so you can set its login password here (it stays editable afterwards)',
        'settings.badgeSshConfig': 'ssh cfg',
        // Issue #51 — transport backend (GSSAPI/Kerberos via system OpenSSH).
        'settings.badgeOpenssh': 'openssh',
        'settings.backend': 'Backend',
        'settings.backendNative': 'native (built-in ssh2: password / key / agent / OTP)',
        'settings.backendOpenssh': 'openssh (drive the local ssh command)',
        'settings.backendOpensshHint': 'Delegates the transport to the local `ssh`, so the whole of ~/.ssh/config applies: GSSAPI/Kerberos (log in once with kinit and no secret is needed), ProxyCommand, PKCS11Provider, Match blocks… Host keys are checked by ssh against your own known_hosts. The cost is a fresh connection per command (slower than native); file browsing over SFTP still reuses one session.',
        'settings.backendOpensshAliasOk': '"Use a ~/.ssh/config alias" is on: the name is handed to ssh verbatim, and Port/User/IdentityFile/ProxyJump come from that Host block — the matching fields below have no effect (this is the "one source of truth" case, issue #50). A password/passphrase is still offered to ssh through askpass, and is only used if the Host block has no usable authentication.',
        'settings.sshBinary': 'ssh path',
        'settings.sshBinaryPlaceholder': 'Empty = the ssh on PATH',
        // Issue #206: the per-machine shell gets a settings input.
        'settings.shell': 'Remote shell',
        'settings.shellPlaceholder': 'Empty = auto-detect (where bash)',
        'settings.shellHint': 'Windows remotes only: the bash.exe path (or a wrapper script) to use as the remote shell, overriding auto-detection — e.g. when auto-detect finds the WSL launcher stub, or your Git Bash needs a wrapper to survive sshd. Leave empty on POSIX remotes.',
        // Issue #212: gateways that allocate a remote PTY only for plain logins.
        'settings.terminalNoCommand': 'Plain-login terminal',
        'settings.terminalNoCommandLabel': 'Terminal dials a plain login (bastion / gateway hosts)',
        'settings.terminalNoCommandHint': 'JumpServer-class gateways allocate a remote PTY only for logins WITHOUT a command: with one (even with -tt) there is no line discipline — Return does nothing and keys look dead. When checked, the generated terminal launcher sends a plain login instead of the cd-and-exec line: you get a real PTY (zsh line editing, window resize) at the cost of the automatic cd into the workspace. Leave unchecked for direct sshd hosts.',
        // Issue #54: the README documented `webAttachCommand` but the settings
        // UI had no field for it.
        'settings.webAttachCmd': 'Remote dsh command',
        'settings.webAttachCmdPlaceholder': 'Empty = the global webAttachCommand (default: dsh)',
        'settings.webAttachCmdHint': 'Set the absolute path when the remote dsh is not on the SSH login PATH (a private prefix, or node installed with nvm), e.g. /home/you/.nvm/versions/node/v22.19.0/bin/node /home/you/.dsh-remote/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js. Empty falls back to the global webAttachCommand.',
        // Issue #125: reuse a resident remote instance instead of always
        // spawning a second one that shares the same DSH_HOME.
        'settings.webAttachDiscover': 'Discover command',
        'settings.webAttachDiscoverPlaceholder': 'Empty = always start a new remote dsh web',
        'settings.webAttachDiscoverHint': 'Before "Connect & open", run this on the remote first: when its LAST stdout line prints an address like http://127.0.0.1:<port>/?token=…, the running instance is reused (no second process, and disconnect never stops it); on no output / failure / timeout a fresh one is started as before. The command runs in the remote login shell, so a Windows remote can use PowerShell directly, e.g. powershell -NoProfile -Command "Get-Content $env:USERPROFILE\\.dsh-web-url -ErrorAction SilentlyContinue".',
        'settings.sshImport': 'Import from ~/.ssh/config',
        'settings.useSshConfig': 'Use SSH alias',
        'settings.useSshConfigHint': 'Connecting follows that Host block in ~/.ssh/config (user / port / key / jump host are read from the file, so editing it takes effect). Leave the other fields empty.',
        'settings.saveWritesSshConfig': 'Saving also updates this host in your SSH configuration. Later edits to that file take precedence.',
        'settings.sshResolvedTo': '→ {user}@{host}:{port}',
        'settings.sshResolvedNone': 'no ~/.ssh/config block matches "{alias}"',
        'settings.sshResolvedWarn': 'Heads-up: {msg}',
        'settings.sshAliasSaved': 'Saved as an alias (resolved on connect)',
        'settings.name': 'Name',
        'settings.host': 'Host',
        'settings.port': 'Port',
        'settings.user': 'User',
        'settings.password': 'Password',
        'settings.passwordPlaceholder': 'SSH password (hidden; leave blank if unused)',
        'settings.secretSavedPlaceholder': '•••••••••••• (saved — leave blank to keep)',
        'settings.secretSavedHint': 'A password is saved. Leave this empty to keep it, or enter and save a new one to replace it.',
        'settings.passphraseSavedHint': 'A private-key passphrase is saved (••••••••••••): leave the box empty to keep it, type a new value to replace it.',
        'settings.proxyPwdSavedHint': 'A jump-host password is saved (••••••••••••): leave the box empty to keep it, type a new value to replace it.',
        'settings.noCredentialHint': 'Using OpenSSH for now. To use native, add a private key in Advanced settings, a password, an SSH agent or interactive authentication.',
        'settings.proxyCommandHint': 'This host uses ProxyCommand and requires OpenSSH.',
        'settings.testUsedSaved': '(this test used the saved password)',
        'settings.testHint': 'Probe with the values above; a blank password/key/passphrase falls back to the saved one',
        'settings.testNeedsHost': 'Fill in the host before testing',
        'settings.saveNeedsHost': 'Fill in the host before saving',
        'settings.saveHint': 'Save this machine (a blank password/key/passphrase keeps the saved one)',
        'settings.poolRepointFailed': 'The machine was saved, but re-pointing the active connection failed: {msg}. Select the machine again or restart DSH.',
        'settings.fwdNeedsPort': 'Fill in the listen port before adding a forward',
        'settings.fwdAddHint': 'Add a port forward',
        'settings.advCollapse': 'Hide advanced options',
        'settings.advExpand': 'Advanced authentication and connection options',
        'settings.privateKey': 'Private key path',
        'settings.passphrase': 'Passphrase',
        'settings.hostKeyMode': 'HostKey mode',
        'settings.hkDefault': '（default accept-new）',
        'settings.hkAccept': 'accept-new (trust first, verify later)',
        'settings.hkVerify': 'verify (strict: reject unknown hosts)',
        'settings.hkOff': 'off (no verification, not recommended)',
        'settings.agent': 'SSH agent (SSH_AUTH_SOCK)',
        'settings.keyboardInteractive': 'keyboard-interactive (OTP / dynamic code)',
        'settings.encryptPassword': 'Encrypt saved password (system keychain)',
        'settings.proxyHost': 'Proxy jump host',
        'settings.proxyPortUser': 'Port / user',
        'settings.proxyKey': 'Proxy jump private key',
        'settings.cancelEdit': 'Cancel edit',
        'settings.testing': 'Connecting…',
        'settings.testOk': '✓ Connected',
        'settings.testConn': 'Test connection',
        'settings.testHost': 'Test connection',
        'settings.testManualHint': 'Runs an SSH login probe only when clicked; opening this page never connects automatically',
        'settings.saving': 'Saving…',
        'settings.save': 'Save',
        'settings.forwards': 'Port forwarding (SSH tunnels)',
        'settings.forwardsHint': 'Open the listener on the side that starts the connection: a listener here is a local forward (ssh -L); one on the remote is a reverse forward (ssh -R).',
        'settings.fwdLocalHint': 'The listener is on this machine; connections go to the remote target.',
        'settings.fwdSideLocal': 'Local -L',
        'settings.fwdSideReverse': 'Remote -R',
        'settings.fwdReverseHint': 'The listener is on the remote; connections come back to the local target.',
        'settings.fwdStop': 'Stop',
        'settings.fwdStart': 'Start',
        'settings.fwdStarting': 'Starting…',
        'settings.fwdSwitchStart': 'Switch to this host & start',
        'settings.fwdSwitchStarting': 'Switching & starting…',
        'settings.fwdSwitchHint': 'Switch to {name} before starting this forward (current: {current})',
        'settings.fwdHostUnknown': 'No host assigned',
        'settings.setCurrent': 'Set as current',
        'settings.settingCurrent': 'Switching…',
        'settings.currentSet': 'Current machine: {name}',
        'settings.currentSetFailed': 'Could not switch the current machine: {msg}',
        'settings.currentMismatch': 'The host did not switch to {name}; the follow-up action was cancelled',
        'settings.fwdRemove': 'Remove',
        'settings.fwdDirLocal': 'Local (-L)',
        'settings.fwdDirReverse': 'Remote (-R)',
        'settings.fwdListen': 'Listen port',
        'settings.fwdTargetHost': 'Target host',
        'settings.fwdTargetPort': 'Target port',
        'settings.fwdAuto': 'Auto reconnect',
        'settings.fwdAutoHint': 'Restore this forward automatically after a reconnect',
        'settings.fwdLegacyBadge': 'Re-confirm',
        'settings.fwdLegacyHint': 'The legacy auto-reconnect setting was paused: tick it again and start the forward once if needed.',
        'settings.fwdAutoNoticeTitle': 'What does Auto reconnect do?',
        'settings.fwdAutoNoticeBody': 'When checked, this forward remembers whether it was running.\n\ndsh web connects the current machine on startup and restores the forward once connected.\n\nIf the host is unreachable, credentials fail, or the port is taken, that restore fails without affecting anything else.\n\nAfter a DSH restart only forwards that were running come back (one that was never started stays down).',
        'settings.fwdAutoNoticeTitleReverse': 'What does Auto reconnect do for a reverse forward?',
        'settings.fwdAutoNoticeBodyReverse': 'When checked, this reverse forward remembers whether it was running.\n\ndsh web connects the current machine on startup and makes the REMOTE listen again, piping connections back to your machine. In other words, it re-opens the remote listener automatically after a restart.\n\nOnly reverse forwards that were running are restored; if the host is unreachable, AllowTcpForwarding was disabled, or the port is taken, that restore fails without affecting anything else.\n\nUncheck this or stop the forward if the remote must not listen again on its own.',
        'settings.fwdAutoNoticeConfirm': 'Enable anyway',
        'settings.fwdAutoNoticeCancel': 'Cancel',
        'settings.fwdAutoNoticeDontShow': "Don't show again",
        'settings.fwdAdd': 'Add forward',
        'settings.fwdHost': 'Host',
        'settings.fwdHostHint': 'Which host this tunnel belongs to. It can start only while that host is connected; you can still define it for a host that is not connected yet.',
        'settings.fwdHostCurrent': 'current',
        'settings.fwdHostEmpty': '(no hosts yet)',
        'settings.fwdHostNeeds': 'Pick a host before adding a forward',
        'settings.fwdAddedOther': 'Added — start it once {name} is connected',
        'settings.fwdHostStale': 'The running host half predates the host field and would have attached this tunnel to the connected machine. The forward was removed — restart DSH and add it again.',
        'settings.fwdEdit': 'Edit',
        'settings.fwdEditHint': 'Change the direction, listen port, target or host; a running forward is stopped first and then restarted with the new settings',
        'settings.fwdSaveChanges': 'Save changes',
        'settings.fwdCancelEdit': 'Cancel',
        'settings.fwdUpdated': 'Changes saved',
        'settings.fwdEditingBadge': 'Editing',
        'settings.fwdUpdateStale': 'The running host half predates forward editing and could not store these changes; the previous forward was restored. Restart DSH and edit again.',
        'settings.cleanup': 'Workspace cleanup (local mirrors & chats)',
        'settings.cleanupRefresh': 'Refresh',
        'settings.cleanupEmpty': 'No local mirrors yet. Pick a remote workspace and it shows up here.',
        'settings.cleanupChats': ' chats',
        'settings.cleanupLive': 'in use',
        'settings.cleanupSessions': 'Delete chats',
        'settings.cleanupSessionsHint': 'Delete only this workspace\'s chats (mirror and registration stay); occupied sessions are skipped',
        'settings.cleanupRecent': 'Forget',
        'settings.cleanupRecentHint': 'Remove the workspace from the recent/current lists without deleting the mirror (stops auto-recreation)',
        'settings.cleanupAll': 'Delete forever',
        'settings.cleanupAllHint': 'Chats + registration + recent entry + the local mirror all go (the REMOTE directory is untouched). Irreversible',
        'settings.cleanupConfirmAll': 'Permanently delete workspace "{path}"? All its chats, the registration, the recent entry and the local mirror are removed (the remote directory stays). This cannot be undone.',
        'settings.cleanupConfirmSessions': 'Delete all chats of workspace "{path}"? The mirror and registration stay.',
        'settings.cleanupDone': 'Deleted',
        'settings.cleanupFailed': 'Failed: {msg}',
        'settings.audit': 'Recent remote commands (audit log)',
        'settings.auditEmpty': 'No records yet (commands run remotely are logged to $DSH_HOME/remote-workspaces/audit.log)',
        'settings.auditRefresh': 'Refresh log',
        'settings.auditOpen': 'Open log file',
        'settings.auditReveal': 'Show in folder',
        'settings.auditOpenHint': 'Open the audit log with the host machine default application (the log lives on the machine running DSH)',
        'settings.auditRevealHint': 'Reveal this log file in the host file manager',
        'settings.auditOpened': 'Opened: {file}',
        'settings.auditRevealed': 'Revealed in the file manager: {file}',
        'settings.auditOpenFailed': 'Could not open it automatically ({msg}) — copy the path above and open it yourself.',
        'settings.webAttach': 'Remote DSH Web UI',
        'settings.webAttachHint': 'Open the DSH web interface of a remote machine in this browser. The remote never opens an inbound port: this plugin SSHes out, starts a loopback-only dsh web there, and carries its port back over the SSH connection.',
        'settings.webAttachMachine': 'Machine',
        'settings.webAttachOpen': 'Connect & open',
        'settings.webAttachOpening': 'Connecting…',
        'settings.webAttachReopen': 'Open',
        'settings.webAttachClose': 'Disconnect',
        'settings.webAttachCloseStop': 'Disconnect & stop remote',
        'settings.webAttachReconnect': 'Reconnect',
        'settings.webAttachDropped': 'Disconnected',
        'settings.webAttachNone': 'No remote UI attached',
        'settings.webAttachExisting': 'Or paste the URL of an interface already running there (http://127.0.0.1:<port>/?token=…)',
        'settings.webAttachExistingGo': 'Attach to running instance',
        'settings.webAttachTokenWarn': 'The URL carries a login token. It is for this machine only — do not share it.',
        'settings.webAttachFailed': 'Could not attach: ',
        // Issue #125: the discovery outcome, shown on the attach row.
        'settings.webAttachDiscoveryHit': 'resident instance reused',
        'settings.webAttachDiscoveryMiss': 'no resident instance found — started a new one',
        'settings.webAttachDiscoveryTimeout': 'discover command timed out — started a new one',
        'settings.webAttachDiscoveryError': 'discover command failed — started a new one',
        'settings.webAttachDiscoveryProbeFailed': 'the found instance did not answer a probe — started a new one',
        'settings.remoteAgents': 'Remote headless sub-agents',
        'settings.remoteAgentsHint': 'Choose one or more headless sub-agents to probe or install on a remote host (single-select or multi-select; DSH Headless is selected by default). Prefers remote npm/pnpm global install; if both are absent, DSH falls back to executing the official remote install script (curl | sh).',
        'settings.remoteAgentsMachine': 'Target host',
        'settings.remoteAgentsProbe': 'Probe',
        'settings.remoteAgentsInstall': 'Install selected',
        'settings.remoteAgentsBusy': 'Working…',
        'settings.remoteAgentsDefault': 'default',
        'settings.remoteAgentsEmpty': 'Add a remote machine first.',
        'settings.remoteAgentsStatusInstalled': 'installed',
        'settings.remoteAgentsStatusNew': 'installed now',
        'settings.remoteAgentsStatusMissing': 'not installed',
        'settings.remoteAgentsStatusFailed': 'failed',
        'settings.remoteTasks': 'Remote headless tasks & inbox',
        'settings.remoteTasksHint': 'Offline view of remote headless sub-agent plan receipts, the Waiting-on-you decision inbox, and independent verify / measurements drift artifacts.',
        'settings.remoteTasksRefresh': 'Refresh receipts',
        'settings.remoteTasksInbox': 'Waiting on you',
        'settings.remoteTasksEmpty': 'No remote headless task receipts yet.',
        'settings.remoteTasksVerify': 'Verify',
        'settings.remoteTasksMeasure': 'Measurements',
        'settings.remoteTasksSessions': 'sessions',
        'settings.badgePwd': 'password',
        'settings.badgeKeychain': 'keychain',
        'settings.badgeProxy': 'jump',
        'settings.update': 'Update',
        'settings.updateChecking': 'Loading version info…',
        'settings.checking': 'Checking…',
        'settings.autoUpdate.idle': 'Automatic updates are getting ready',
        'settings.autoUpdate.checking': 'Checking for updates automatically',
        'settings.autoUpdate.downloading': 'Downloading and installing the update',
        'settings.autoUpdate.reloading': 'Switching to the new version',
        'settings.autoUpdate.current': 'Automatic check complete; up to date',
        'settings.autoUpdate.paused': 'Automatic updates are paused',
        'settings.autoUpdate.unsupported': 'Linked development installs do not update automatically',
        'settings.autoUpdate.restart-required': 'Update installed; restart DSH and refresh this page',
        'settings.autoUpdate.error': 'Automatic update failed; retry scheduled',
        'settings.nextUpdateCheck': 'Next check {time}',
        'settings.updateReloadFailed': 'Version switch did not complete: {reason}. Restart DSH and refresh this page.',
        'settings.checkUpdate': 'Check for updates',
        'settings.updateNow': 'Update now',
        'settings.updateMode': 'Update mode:',
        'settings.explorerAutoOpen': 'Auto-open the Remote Files sidebar tab for remote workspaces',
        // Issue #279: hide the IDE-mode button for users who prefer the plain layout.
        'settings.ideToggleVisible': 'Show the IDE mode button',

        'settings.updateManual': 'Manual',
        'settings.updateAuto': 'Auto',
        'settings.updateOff': 'Off',
        'settings.like': 'Project & support',
        'settings.star': 'Source code',
        'settings.feedback': 'Report an issue',
        'settings.deleted': 'Deleted',
        'settings.saved': 'Saved',
        'settings.rebound': 'Rebound {n} local workspace mirror(s) to the new address (content kept — no re-sync needed)',
        'settings.added': 'Added — you can set it as current',
        'settings.secretStoreFailed': 'The OS keychain refused the password ({msg}); credentialFallback=plain wrote it to machines.json in plaintext.',
        'settings.secretStoreRefused': 'The OS keychain refused the password ({msg}); the password was NOT saved (it will not be written to disk in plaintext). Repair the keychain and save again, or set credentialFallback to plain to accept the plaintext fallback.',
        'settings.connOk': 'Connection successful',
        'settings.connOkWith': 'Connection successful ({user}@{host}, {latency}ms){shell}',
        'settings.connFail': 'Connection failed',
        'settings.shellWin': ' (Windows · Git Bash)',
        'settings.shellWinNoGit': ' (Windows · no Git Bash found)',
        'settings.shellPosix': ' (POSIX)',
        'settings.updateFail': 'Failed to check for updates',
        'settings.updateAvailable': 'New version found: v{version}',
        'settings.updateLatest': 'Already up to date (v{version})',
        'settings.updateConfirm': 'Update dsh-remote to v{version}? This replaces the local plugin files and hot-swaps the host half in place (no Harness restart). Continue?',
        'settings.updateApplied': '✅ Updated to v{to} ({from} → {to}); the host half hot-swapped in place.',
'settings.updateAppliedNoReload': '✅ Updated to v{to} ({from} → {to}). Restart Harness to apply.',
'settings.updatePendingReload': 'v{disk} is on disk; v{loaded} is still running. Restart DSH and refresh this page.',
'settings.selfUpdateBlocked': 'ℹ️ This is a link:/dev install (not under node_modules), so self-update is disabled to avoid overwriting source — update it from its source repo.',
        'settings.updateRegistryError': 'Update sources unavailable: {msg}',
        'settings.updateFailed': 'Update failed',
        'settings.updateFailedMsg': 'Update failed: {msg}',
        'settings.registryUnreachable': 'Cannot reach the npm registry',
        'settings.updateModeSet': 'Update mode set to "{mode}"',
        'settings.updateModeSaveFail': 'Failed to save mode: {msg}',
        'settings.deleteConfirm': 'Delete this machine?',
        'settings.delFail': 'Delete failed: {msg}',
        'settings.addFail': 'Save failed: {msg}',
        'settings.modeAuto': 'Auto',
        'settings.modeOff': 'Off',
        'settings.modeManual': 'Manual',
        'settings.habitatTitle': 'Habitat 3D Studio (Companion Plugin)',
        'settings.habitatDesc': 'Watch your AI agents work inside an interactive 3D seaside studio with live native terminals and workspaces — leaves default chat untouched.',
        'settings.habitatReady': 'Ready v{version} · Click the Habitat button at the top-right of the chat composer to enter the 3D studio.',
        'settings.habitatRestart': 'Installed v{version} · Restart DSH and refresh this page to enter the 3D studio.',
        'settings.habitatInstalling': 'Installing Habitat 3D Studio in the background…',
        'settings.habitatDisabledByUser': 'Installed (currently disabled in DSH Plugins) — re-enable it anytime in DSH Plugins.',
        'settings.habitatNotInstalled': 'Not installed (remote workspaces keep working normally).',
        'settings.habitatInstallBtn': 'Install Habitat 3D Studio',
        'settings.habitatInstallingBtn': 'Installing…',
        'settings.habitatDocs': 'Learn about Habitat ↗',
        'settings.habitatInstallFail': 'Install failed: {msg}',
        'picker.title': 'Select working directory',
        'picker.close': 'Close',
        'picker.tabLocal': 'Local',
        'picker.tabRemote': 'Remote',
        'picker.localIntro': 'Opens the system folder dialog; when unavailable, uses the built-in directory browser. You can also type a local path directly.',
        'picker.localPlaceholder': 'Local directory, e.g. C:\\Users\\you\\project',
        'picker.useLocalPath': 'Use this local path',
        'picker.openSysPicker': 'Open system folder picker',
        'picker.opening': 'Opening…',
        'picker.remoteMachine': 'Remote machine:',
        'picker.chooseMachine': '— choose a machine —',
        'picker.noMachines': 'No machines yet — add one in Settings first',
        'picker.recent': 'Recent:',
        'picker.pathPlaceholder': 'Enter remote path (auto-complete)',
        'picker.suggestionsHint': 'Type a path for suggestions, or browse to choose a folder.',
        'picker.pathPlaceholderWin': 'Enter remote path, e.g. C:\\Users\\… (auto-complete)',
        'picker.chooseMachineFirst': 'Choose a remote machine first',
        'picker.browse': 'Browse…',
        'picker.home': '~ Home',
        'picker.setRemoteWs': 'Set as remote workspace',
        'picker.mirroring': 'Mirroring…',
        'picker.cancel': 'Cancel',
        'confirm.title': 'Please confirm',
        'picker.selectDir': 'Select working directory',
        'picker.selected': 'Selected: {path}',
        'picker.driveRoot': ' (drive root)',
        'picker.emptyDir': ' (empty directory)',
        'picker.loading': 'Loading…',
        'picker.readingRoot': 'Reading root directory…',
        'picker.back': 'Back',
        'picker.closeBtn': 'Close',
        'picker.newDir': 'New directory',
        'picker.newFolder': 'New folder',
        'picker.creating': 'Creating folder…',
        'picker.invalidFolder': 'Enter one folder name without path separators, not . or ..',
        'picker.create': 'Create',
        'picker.chooseThis': 'Use this path',
        'picker.enterDir': 'Enter {name}',
        'picker.enterDrive': 'Enter drive {name}',
        'picker.fileAt': 'File: {name}',
        'picker.cancelled': 'Selection cancelled',
        'picker.noSysPicker': 'Cannot open the system folder picker — you can type a local path in the input box',
        'picker.timeout': 'Directory selection timed out — retry or type a local path directly',
        'picker.pickerBinNotFound': 'Directory picker program not found',
        'picker.noSysPickerHost': 'This system cannot auto-open a directory picker — type a local path in the input box',
        'picker.noHomeWin': 'Windows remotes do not support ~ resolution — enter an absolute path',
        'picker.typePath': ' — type a local path in the input box instead',
        'picker.noHome': 'Cannot resolve home directory',
        'picker.newDirName': 'New directory name (under {path})',
        'picker.noSubdir': ' (no subdirectories — you can use the current directory)',
        'picker.truncated': ' (too many entries, truncated)',
        'picker.thisPc': 'This PC',
        'picker.chooseDrive': ' choose a drive',
        'picker.homeBtn': '🏠',
        'picker.goHome': 'Go to home',
        'picker.hintKeys': '↑↓ select · Enter completes/confirms · Esc goes back · Ctrl/⌘+Enter opens workspace',
        'picker.hintBrowse': 'Enter opens a folder · Esc returns to the path input',
        'picker.star': '⭐ Star dsh-remote',
        'picker.feedback': 'Feedback / report issue',
        'explorer.refresh': 'Refresh',
        'explorer.newDir': 'New directory',
        'explorer.more': '…',
        'explorer.pickRemote': 'Pick a remote workspace',
        'explorer.pickRemoteHint': 'Pick a directory on the remote host (affects only this session’s file panel; the session’s workspace binding is untouched)',
        'explorer.checkoutLabel': 'Git worktree',
        'explorer.checkoutHint': 'Switch the worktree/checkout the file tree uses (affects only this file panel and relative link roots; the session working directory is untouched)',
        'explorer.checkoutSession': 'Session workspace',
        'explorer.retry': 'Retry',
        'explorer.registryUnavailable': 'Could not read the remote workspace list, so this session cannot be classified as local or remote. Please retry.',
        'explorer.remoteWs': 'Remote workspace: {path}{host}',
        'explorer.hostTag': '  ({user}@{host})',
        'explorer.noRemoteWs': 'No remote workspace set',
        'explorer.sessionLocal': 'This session does not use a remote workspace',
        'explorer.localSession': 'This session is a local workspace and does not use remote files.\n\nTo access remote, set a machine as "current" in Settings, then pick a remote workspace with the "…" button above.',
        // issue #49: tell a remote Session apart in the Session list, and name its host.
        'session.remoteBadge': 'Remote session: {target}',
        'session.remoteHover': 'Remote host: {target}',
        'execution.plugin': 'dsh-remote execution',
        'execution.official': 'Official SSH execution',
        'execution.useOfficial': 'Use official SSH',
        'execution.usePlugin': 'Return to dsh-remote',
        'execution.title': 'Backend: {backend}\nHost: {host}\nDirectory: {cwd}\nWorkspace binding: {workspace}',
        'explorer.loading': 'Loading…',
        'explorer.dirMissing': 'Directory does not exist or was deleted',
        'explorer.notConnected': 'Not connected to the remote host (after a restart, set a machine as "current" in Settings, or refresh the right column)',
        'explorer.softError': '⚠ {msg} (showing cache, click ↻ to refresh)',
        'explorer.busy': 'Processing… ',
        'explorer.menuExpand': '📂 Expand/collapse',
        'explorer.menuOpen': '📄 Open file',
        'explorer.menuDownload': '⬇ Download to local mirror',
        'explorer.menuDownloadLocal': '⬇ Download to this computer',
        'explorer.downloadLocal': 'Download to this computer',
        // Issue #207: mirror downloads are invisible without a picker — say
        // where the file landed and offer to reveal it.
        'explorer.downloadedNote': 'Downloaded to the local mirror: {path}',
        'explorer.showInFolder': 'Show in folder',
        'explorer.dismissNote': 'Dismiss',
        'explorer.menuCopyRel': '📋 Copy relative path',
        'explorer.menuCopyAbs': '📋 Copy absolute path',
        'explorer.menuRename': '✏ Rename',
        'explorer.menuDelete': '🗑 Delete',
        'explorer.menuDeleteDir': '🗑 Delete (with contents)',
        'explorer.renamePrompt': 'Rename to (new name)',
        'explorer.renameTitle': 'Rename',
        'explorer.mkdirTitle': 'New directory',
        'explorer.namePlaceholder': 'Name',
        'explorer.deleteConfirm': 'Delete {path}?',
        'explorer.copied': 'Copied',
        'explorer.tabTitle': 'Remote Files',
        'file.readonly': 'read-only',
        'file.editing': 'editing',
        'file.saveToRemote': 'Save to remote',
        'file.saving': 'Saving…',
        'file.cancel': 'Cancel',
        'file.discardChanges': 'Discard changes',
        'file.edit': 'Edit',
        'file.download': 'Download',
        'file.loading': 'Loading…',
        'file.binary': 'Binary file ({size}) — use "Download", rw_download or the local mirror to view.',
        'file.unknownSize': 'unknown size',
        'file.empty': ' (empty file)',
        'file.truncated': '… content truncated (read-only remote view; use rw_read_file / Download for the full file)',
        'file.conflict': 'The remote file changed, please re-read it',
        'file.dirty': 'unsaved',
        'file.saveHint': 'Ctrl/⌘+S to save',
        'file.downloaded': 'Downloaded to local mirror{local}',
        'file.downloadedToComputer': 'Download started on this computer',
        'file.downloadedAt': ': {path}',
        'file.localCopyMissing': 'This file is missing remotely. A copy exists in the local mirror.',
        'file.localCopyHelp': 'Preview the local copy, then upload it. Upload creates a new remote file and never replaces an existing file.',
        'file.localCopyView': 'View local copy',
        'file.localCopyPublish': 'Upload and open remotely',
        'file.localCopySource': 'Local mirror copy · Read only, not uploaded',
        'file.readFail': 'Failed to read remote: {msg}',
        'file.listFail': 'Failed to list remote directory: {msg}',
        'file.markdown.copy': 'Copy',
        'file.markdown.copied': 'Copied',
        'file.markdown.code': 'Code block',
        'file.markdown.wrap': 'Wrap lines',
        'file.markdown.unwrap': 'Unwrap lines',
        'file.markdown.footnotes': 'Footnotes',
        'file.linkUnresolved': 'This file link does not map onto a remote path (the Session workspace is not a remote mirror directory). Open it from the sidebar "Remote Files" tab, or read it with rw_read_file.',
        'common.refresh': 'Refresh',
        'common.close': 'Close',
        'common.confirm': 'Confirm',
      },
    }

    // Active dictionary: resolved from the DSH locale service when available
    // (its active locale + en fallback), else from the browser language, else en.
    let ACTIVE_LANG = 'en'
    try {
      const nav = (typeof navigator !== 'undefined' && navigator.languages) ? navigator.languages : (typeof navigator !== 'undefined' ? [navigator.language] : [])
      for (const tag of nav) {
        const primary = String(tag || '').toLowerCase().split('-')[0]
        if (primary === 'zh') { ACTIVE_LANG = 'zh'; break }
        if (primary === 'en') { ACTIVE_LANG = 'en'; break }
      }
    } catch { /* keep en */ }

    // The DSH locale service binds a translate thunk; we call it first and fall
    // back to our own dictionary so missing keys never blank the UI.
    function makeTr() {
      const dict = L[ACTIVE_LANG] || L.en
      return (key, params) => {
        let text = dict[key]
        if (text === undefined && ACTIVE_LANG !== 'en') text = L.en[key]
        if (text === undefined) text = key
        if (params) text = String(text).replace(/\{(\w+)\}/g, (m, p) => (p in params ? String(params[p]) : m))
        return text
      }
    }
    let tr = makeTr()
    // Called from apply() once the real locale service is reachable; registers
    // both dictionaries and rebinds tr so live locale switches take effect.
    function wireLocale(ctx) {
      try {
        const locale = ctx && ctx.get && ctx.get('locale')
        if (!locale || typeof locale.register !== 'function') return
        const dispose = locale.register(NS, { zh: L.zh, en: L.en })
        const bound = locale.bind(NS)
        tr = (key, params) => {
          let text = bound(key, params)
          if (text === key) {
            const d = L[ACTIVE_LANG] || L.en
            text = d[key] !== undefined ? d[key] : L.en[key]
            if (text === undefined) text = key
            if (params) text = String(text).replace(/\{(\w+)\}/g, (m, p) => (p in params ? String(params[p]) : m))
          }
          return text
        }
        if (ctx.effect) ctx.effect(() => dispose, 'dsh-remote.locale')
      } catch (e) { /* keep local dict fallback */ }
    }

    // Known host-side error messages (lib/index.js) are Chinese. Map them to
    // dictionary keys so non-zh locales see localized errors instead of raw
    // zh text. Unknown / server-generated messages pass through untouched.
    const HOST_ERROR_KEYS = {
      '目录选择已超时，请重试或直接在输入框填本地路径': 'picker.timeout',
      '无法打开系统文件夹选择器': 'picker.noSysPicker',
      '当前系统不支持自动打开目录选择器，请在输入框直接填本地路径': 'picker.noSysPickerHost',
      'Windows 远程暂不支持 ~ 解析，请直接输入绝对路径': 'picker.noHomeWin',
      '无法连接 npm registry': 'settings.registryUnreachable',
    }
    const HOST_ERROR_PREFIX = [
      ['未找到目录选择器程序', 'picker.pickerBinNotFound'],
    ]
    const HOST_ERROR_SUFFIX = [
      [' — 可直接在输入框填本地路径', 'picker.typePath'],
    ]
    function trHostError(msg) {
      if (!msg || ACTIVE_LANG === 'zh') return msg
      if (HOST_ERROR_KEYS[msg]) return tr(HOST_ERROR_KEYS[msg])
      for (const [prefix, key] of HOST_ERROR_PREFIX) {
        if (msg.startsWith(prefix)) {
          const en = L.en[key]
          if (en !== undefined) return en + msg.slice(prefix.length)
        }
      }
      for (const [suffix, key] of HOST_ERROR_SUFFIX) {
        if (msg.endsWith(suffix)) {
          const en = L.en[key]
          if (en !== undefined) return msg.slice(0, -suffix.length) + en
        }
      }
      return msg
    }

    // The official Electron shell serves the shared API over its private
    // dsh-app carrier. Legacy browser hosts keep their existing route prefix.
    // Choose before sending: never retry a mutating request on another route.
    //
    // A browser host may mount the harness UNDER A PATH PREFIX (the fnOS
    // console serves it at /app/<app>/dsh/, and any prefix-stripping reverse
    // proxy does the same). The routes are registered at the server ROOT, so a
    // ROOT-ABSOLUTE '/dsh-remote/...' request would leave the mount and hit
    // the gateway's own SPA — a 404 with an empty body, and the remote
    // workspace panel then shows no hosts at all.
    //
    // The page's <base href="./"> makes every relative resource resolve
    // against the mount DIRECTORY, so the route must resolve the same way:
    // drop the leading slash and let the base carry the prefix. Resolving
    // against the base's own directory ('.' against the base URL) is exactly
    // what the browser does for the plugin bundle URL, so the API and the
    // bundle can never disagree about where the mount lives.
    function apiPath(path) {
      if (window.location && window.location.protocol === 'dsh-app:') return '/api' + path
      const base = typeof document !== 'undefined' ? document.baseURI : ''
      if (!base) return path
      try {
        const baseUrl = new URL(base)
        if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') return path
        return new URL('.', baseUrl).pathname + path.replace(/^\/+/, '')
      } catch {
        return path
      }
    }

    function sessionQuery(sessionId) {
      return sessionId ? 'sessionId=' + encodeURIComponent(sessionId) + (localWorkspaceSession(sessionId) ? '&workspace=local' : '') : ''
    }
    function withSessionQuery(path, sessionId) {
      const q = sessionQuery(sessionId)
      if (!q) return path
      return path + (path.includes('?') ? '&' : '?') + q
    }
    function withSessionBody(body, sessionId) {
      if (!sessionId) return body
      return Object.assign({}, body || {}, { sessionId }, localWorkspaceSession(sessionId) ? { workspace: 'local' } : {})
    }

    /**
     * Save a remote (or local-workspace) file on the machine running the BROWSER.
     *
     * The mirror download (POST /dsh-remote/fs op=download) only writes on the
     * DSH host, so a user who opens the page from their own desktop had no way to
     * get the file. The host streams it from /dsh-remote/download.
     */
    async function downloadRemoteFileToClient(sessionId, filePath) {
      const url = withSessionQuery(apiPath('/dsh-remote/download') + '?path=' + encodeURIComponent(filePath), sessionId)
      const { protocol, origin } = window.location || {}
      if (protocol === 'http:' || protocol === 'https:') {
        const anchor = document.createElement('a')
        anchor.href = origin + url
        // No `target=_blank`: the response is a Content-Disposition attachment
        // from the SAME origin, so the browser downloads it without leaving the
        // workspace. A new tab only flashed open and closed for nothing.
        anchor.rel = 'noopener'
        anchor.style.display = 'none'
        document.body.appendChild(anchor)
        try { anchor.click() } finally { anchor.remove() }
        // The click is fire-and-forget (the browser owns the transfer), but the
        // callers show their "downloaded" note from this value — returning
        // undefined here silently turned that note into dead code.
        return String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'download'
      }
      return fetch(url, { credentials: 'same-origin' }).then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(trHostError((data && (data.error || data.message))) || 'HTTP ' + res.status)
        }
        const named = res.headers.get('X-Dsh-Download-Name') || ''
        let name = String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'download'
        if (named) { try { name = decodeURIComponent(named) } catch { /* keep the basename */ } }
        const blob = await res.blob()
        const href = URL.createObjectURL(blob)
        try {
          const anchor = document.createElement('a')
          anchor.href = href
          anchor.download = name
          anchor.rel = 'noopener'
          anchor.style.display = 'none'
          document.body.appendChild(anchor)
          anchor.click()
          window.setTimeout(() => { try { anchor.remove(); URL.revokeObjectURL(href) } catch { /* ignore */ } }, 1000)
        } catch (err) { URL.revokeObjectURL(href); throw err }
        return name
      })
    }

    async function api(method, path, body, signal) {
      const opts = { method, headers: {}, ...(signal ? { signal } : {}) }
      if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body) }
      const res = await fetch(apiPath(path), opts)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(trHostError((data && (data.error || data.message))) || 'HTTP ' + res.status)
        error.code = data?.code
        error.localCopy = data?.localCopy
        throw error
      }
      return data
    }

    // Like api() but returns {status, data} so callers can handle 409 etc.
    async function apiRaw(method, path, body) {
      const opts = { method, headers: {} }
      if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body) }
      const res = await fetch(apiPath(path), opts)
      const data = await res.json().catch(() => ({}))
      if (data && typeof data.error === 'string') data.error = trHostError(data.error)
      if (data && typeof data.message === 'string') data.message = trHostError(data.message)
      return { status: res.status, data }
    }

    // Theme via DSH design tokens so this follows the harness light/dark theme.
    const v = (name, fb) => `var(${name}, ${fb})`
    const T = {
      bg: v('--dsw-alias-bg-layer-2', 'rgba(128,128,128,0.07)'),
      bg2: v('--dsw-alias-interactive-bg-hover', 'rgba(128,128,128,0.10)'),
      border: v('--dsw-alias-border-l2', 'rgba(128,128,128,0.35)'),
      borderStrong: v('--dsw-alias-border-l3', 'rgba(128,128,128,0.5)'),
      danger: v('--dsw-static-red-500', '#e06c75'),
      dangerText: v('--dsw-static-red-400', '#e06c75'),
      ok: v('--dsw-static-green-500', '#4caf7d'),
      warn: v('--dsw-static-yellow-500', '#e6c07b'),
      // Tint toward the host's text colour to keep status labels legible on both surfaces.
      accent: 'color-mix(in srgb, var(--dsw-static-blue-500, #407bfa) 70%, var(--dsw-alias-label-primary, currentColor))',
      accentSoft: 'color-mix(in srgb, var(--dsw-static-blue-500, #407bfa) 10%, transparent)',
      secondary: v('--dsw-alias-label-secondary', 'color-mix(in srgb, currentColor 72%, transparent)'),
      subtle: 'color-mix(in srgb, var(--dsw-alias-label-primary, currentColor) 4%, transparent)',
      rule: 'color-mix(in srgb, var(--dsw-alias-label-primary, currentColor) 11%, transparent)',
      positive: 'color-mix(in srgb, #15946e 70%, var(--dsw-alias-label-primary, currentColor))',
      caution: 'color-mix(in srgb, #d68612 64%, var(--dsw-alias-label-primary, currentColor))',
      negative: 'color-mix(in srgb, #e5484d 74%, var(--dsw-alias-label-primary, currentColor))',
      radius: 8,
      muted: v('--dsw-alias-label-tertiary', 'rgba(128,128,128,0.7)'),
      label: v('--dsw-alias-label-primary', '#e4e4e7'),
      primary: v('--dsw-alias-button-primary-fill', '#2563eb'),
      // Text ON a --dsw-alias-button-primary-fill surface must use the *label*
      // token, which is the pairing the harness's own primary button uses
      // (._primary{background:button-primary-fill;color:label-primary-foreground}).
      // --dsw-alias-button-contrast-fill is a FILL token (the harness uses it as a
      // `background`), so it is NOT the light-on-dark colour: in the light theme it
      // is #61666b (gray on #0f1115 = 3.3:1, and 1.6:1 once :disabled fades it),
      // and in the dark theme it collapses to #f9fafb on a #f9fafb fill (invisible).
      onPrimary: v('--dsw-alias-label-primary-foreground', '#fff'),
      // Hover tints are a neutral translucent gray rather than a theme token:
      // the harness's own interactive-bg-hover is a 6% tint that disappears on
      // the settings surface, while a gray overlay darkens light themes and
      // lightens dark ones.
      hoverBg: 'rgba(128,128,128,0.14)',
    }
    const CLIENT_PLATFORM = typeof navigator !== 'undefined' ? String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '') : ''
    const IS_WINDOWS_CLIENT = /Win/i.test(CLIENT_PLATFORM)
    const IS_MAC_CLIENT = /Mac|iPhone|iPad|iPod/i.test(CLIENT_PLATFORM)
    const FONT_SANS = IS_MAC_CLIENT
      ? '-apple-system, BlinkMacSystemFont, system-ui, sans-serif'
      : IS_WINDOWS_CLIENT
        ? '"MiSans", "MiSans VF", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif'
        : '-apple-system, BlinkMacSystemFont, "MiSans", "Noto Sans CJK SC", system-ui, sans-serif'
    const FONT_MONO = IS_MAC_CLIENT
      ? '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace'
      : IS_WINDOWS_CLIENT
        ? '"Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace'
        : 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    const inputS = { flex: 1, padding: '6px 10px', borderRadius: T.radius, border: '1px solid ' + T.border, background: T.bg, color: T.label, outline: 'none' }
    const buttonS = { padding: '6px 12px', borderRadius: T.radius, border: '1px solid ' + T.border, background: T.bg, color: T.label, cursor: 'pointer' }
    const primaryBtnS = { padding: '6px 12px', borderRadius: T.radius, border: 'none', background: T.primary, color: T.onPrimary, cursor: 'pointer', fontWeight: 600 }
    const box = { border: '1px solid ' + T.border, borderRadius: 10, background: T.bg, padding: 12 }
    const boxS = box
    const LABEL_W = 108
    const CHROME_CSS_ID = 'dsh-remote-chrome'
    const CHROME_CSS_TEXT = [
          '[data-rw-settings-legacy-icon]{position:relative}[data-rw-settings-legacy-icon]>svg{opacity:0}[data-rw-settings-legacy-icon]::before{content:"";position:absolute;left:12px;top:50%;transform:translateY(-50%);width:16px;height:16px;background:currentColor;mask:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22black%22%20stroke-width%3D%221.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M3%204h18v12H3zM8%2020h8M12%2016v4M7%208l3%202-3%202M13%2012h4%22%2F%3E%3C%2Fsvg%3E") center/contain no-repeat;-webkit-mask:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22black%22%20stroke-width%3D%221.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M3%204h18v12H3zM8%2020h8M12%2016v4M7%208l3%202-3%202M13%2012h4%22%2F%3E%3C%2Fsvg%3E") center/contain no-repeat;pointer-events:none}',
          '.dsh-rw-search-scope{display:flex;gap:8px;align-items:center;margin-top:6px;font-size:11px}.dsh-rw-search-detail-body{padding:7px 0 2px;line-height:1.7;color:var(--dsw-alias-label-tertiary,#777)}',
          '.dsh-rw-search-controls{margin-top:8px;min-width:0}.dsh-rw-search-panel{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0}.dsh-rw-search-progress{display:flex;align-items:flex-start;gap:8px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));font-size:12px}.dsh-rw-search-progress button{flex-shrink:0;white-space:nowrap}.dsh-rw-search-indicator{width:100%;height:3px;flex-shrink:0;border:0}.dsh-rw-search-results{overflow:auto;flex:1;min-height:0}.dsh-rw-search-result{width:100%;box-sizing:border-box;display:flex;gap:8px;align-items:flex-start;text-align:left;border:0;border-bottom:1px solid rgba(128,128,128,.12);background:transparent;color:inherit;padding:9px 10px;cursor:pointer}.dsh-rw-search-result:hover{background:rgba(128,128,128,.08)}.dsh-rw-search-result:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-git{height:100%;min-height:0;display:flex;flex-direction:column;font-size:12px;overflow:hidden;color:inherit}.dsh-rw-git-header{padding:10px;display:flex;flex-direction:column;gap:7px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));flex-shrink:0}.dsh-rw-git-title{display:flex;align-items:center;gap:7px}.dsh-rw-git-title>strong{flex:1}.dsh-rw-git-repo{font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-rw-git-hint{font-size:11px;opacity:.7;line-height:1.5}.dsh-rw-git-mode{display:flex;gap:6px}.dsh-rw-git-mode button{padding:4px 8px;white-space:nowrap}.dsh-rw-git-mode button[aria-pressed=true]{font-weight:600;background:rgba(128,128,128,.14)}.dsh-rw-git-header input{box-sizing:border-box;width:100%;font-size:12px}.dsh-rw-git-message{padding:10px;line-height:1.6;overflow-wrap:anywhere}.dsh-rw-git-message button{margin-left:8px}.dsh-rw-git-files{flex:0 1 auto;max-height:34%;overflow:auto;padding:4px;min-height:40px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2))}.dsh-rw-git-file{display:flex;gap:7px;align-items:center;width:100%;min-height:30px;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer;text-align:left}.dsh-rw-git-file:hover,.dsh-rw-git-file[aria-selected=true]{background:rgba(128,128,128,.13)}.dsh-rw-git-file:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}.dsh-rw-git-file-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-rw-git-status{flex-shrink:0;font-size:11px;font-family:monospace}.dsh-rw-git-preview{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}.dsh-rw-git-preview-title{display:flex;align-items:center;gap:8px;padding:8px 10px}.dsh-rw-git-preview-title>strong{font-size:12px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-rw-git-preview>.dsh-rw-git-hint{padding:0 10px 7px}.dsh-rw-git-diff{flex:1;min-height:0;overflow:auto;font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4;padding:4px 0}.dsh-rw-git-diff-line{display:flex;min-width:max-content;white-space:pre}.dsh-rw-git-diff-line>span:last-child{padding-right:12px}.dsh-rw-git-diff-line[data-rw-diff-kind=added]{background:rgba(34,197,94,.11)}.dsh-rw-git-diff-line[data-rw-diff-kind=removed]{background:rgba(239,68,68,.11)}.dsh-rw-git-diff-line[data-rw-diff-kind=hunk]{background:rgba(59,130,246,.1)}.dsh-rw-git-line-number{box-sizing:border-box;flex:0 0 48px;width:48px;padding:0 7px;border:0;background:transparent;color:inherit;opacity:.6;font:inherit;text-align:right;user-select:none}.dsh-rw-git-diff button.dsh-rw-git-line-number{cursor:pointer}.dsh-rw-git-diff button.dsh-rw-git-line-number:hover{opacity:1;text-decoration:underline}.dsh-rw-commit-file{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:7px;margin-top:8px;overflow:hidden;min-width:0}.dsh-rw-commit-file-head{display:flex;align-items:center;gap:6px;padding:5px 8px;font-size:11px;background:rgba(128,128,128,.06)}.dsh-rw-commit-file-status{flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:600}.dsh-rw-commit-file-path{flex:1;min-width:0;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.dsh-rw-commit-file-stat{flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px}.dsh-rw-commit-diff{overflow-x:auto;font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4;padding:2px 0}.dsh-rw-commit-diff .dsh-rw-git-line-number{flex:0 0 40px;width:40px;padding:0 6px}',
          '.dsh-rw-applied-change{border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));min-width:0;overflow:hidden}.dsh-rw-change-heading{display:flex;gap:8px;align-items:center;padding:7px 10px;font-size:11px}.dsh-rw-change-heading strong{font-weight:500}.dsh-rw-change-hunk{margin:0 8px 6px}',
          '.dsh-rw-btn{transition:background .12s ease,opacity .12s ease,border-color .12s ease}',
          '.dsh-rw-btn:hover:not(:disabled){background:rgba(128,128,128,.18)}',
          '.dsh-rw-btn:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:1px}',
          // A disabled FILLED primary keeps its solid fill. Fading the whole
          // button (opacity) turned the near-black primary fill into a muddy
          // gray and dragged the white label down to ~1.5:1 — the fill is the
          // affordance here, so keep it pure; the cursor carries "disabled".
          '.dsh-rw-btn:disabled{cursor:not-allowed}',
          '.dsh-rw-btn:disabled:not(.dsh-rw-primary){opacity:.45}',
          // A filled primary keeps its own fill on hover; opacity is the only
          // cue that stays visible whether that fill is near-black or near-white.
          '.dsh-rw-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-fill,#2563eb);opacity:.85}',
          '.dsh-rw-input{transition:border-color .12s ease,box-shadow .12s ease}',
          '.dsh-rw-input:focus{border-color:var(--dsw-alias-button-primary-fill,#2563eb)!important;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-button-primary-fill,#2563eb) 28%,transparent)}',
          '.dsh-rw-row{border-radius:8px;margin:0 -6px;padding-left:8px;padding-right:8px;transition:background .12s ease}',
          '.dsh-rw-row:hover{background:rgba(128,128,128,.14)}',
          '.dsh-rw-list-item{transition:background .1s ease}',
          '.dsh-rw-action{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex-shrink:0;border:0;border-radius:var(--dsw-radius-sm,5px);background:transparent;color:var(--dsw-alias-label-secondary,#929298);cursor:pointer}',
          '.dsh-rw-action:hover:not(:disabled),.dsh-rw-action[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,#e4e4e7)}',
          '.dsh-rw-action:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-action:disabled{opacity:.4;cursor:default}',
          '.dsh-rw-select{display:inline-flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;max-width:100%;box-sizing:border-box;border:0;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,#e4e4e7);font:inherit;line-height:1.35;cursor:pointer;text-align:left;transition:background .12s ease}.dsh-rw-select:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18))}.dsh-rw-select:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:1px}.dsh-rw-select:disabled{opacity:.5;cursor:default}.dsh-rw-select-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-rw-select-chevron{flex:none;color:var(--dsw-alias-label-secondary,#929298)}',
          '.dsh-rw-select-anchor{min-width:0;max-width:100%}.dsh-rw-search-scope>.dsh-rw-select-anchor{flex:1;min-width:0}.dsh-rw-search-scope>.dsh-rw-select-anchor>.dsh-rw-select{width:100%}.dsh-rw-settings-field>.dsh-rw-select-anchor,.dsh-rw-settings-field>select{justify-self:start;min-width:0}.dsh-rw-settings-field>.dsh-rw-check{justify-self:start}',
          '.dsh-rw-disclosure{width:100%;min-width:0}.dsh-rw-disclosure-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}.dsh-rw-disclosure-head[data-open]{margin-bottom:8px}.dsh-rw-disclosure-head>*:not(.dsh-rw-disclosure-row){flex-shrink:0;white-space:nowrap}.dsh-rw-disclosure-row{flex:1 1 auto;display:inline-flex;align-items:center;gap:6px;min-width:0;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.dsh-rw-disclosure-row:hover{opacity:.78}.dsh-rw-disclosure-row:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:2px;border-radius:4px}.dsh-rw-disclosure-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e4e4e7)}.dsh-rw-disclosure-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-rw-disclosure-chevron,.dsh-rw-disclosure-icon{flex:none;color:var(--dsw-alias-label-tertiary,#929298)}.dsh-rw-disclosure-icon{display:inline-flex}',
          '.dsh-rw-check{display:inline-flex;align-items:center;gap:8px;font-size:12px;line-height:20px;color:inherit;cursor:pointer}.dsh-rw-check input{width:16px;height:16px;margin:0;flex:none;accent-color:var(--dsw-alias-button-primary-fill,#2563eb);cursor:inherit}',
          '.dsh-rw-tree-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.10))!important}',
          '.dsh-rw-tree-row[aria-selected=true]{background:color-mix(in srgb,var(--dsw-alias-button-primary-fill,#2563eb) 10%,transparent)!important}',
          '.dsh-rw-tree-row .dsh-rw-row-meta{opacity:0;transition:opacity .1s}',
          '.dsh-rw-tree-row:hover .dsh-rw-row-meta,.dsh-rw-tree-row:focus .dsh-rw-row-meta{opacity:.65}',
          '.dsh-rw-path{font-size:11px;color:var(--dsw-alias-label-tertiary,#929298);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '.dsh-rw-file-status{display:flex;gap:12px;align-items:center;flex-wrap:wrap;min-height:26px;padding:3px 12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));font-size:11px;color:var(--dsw-alias-label-tertiary,#929298)}',
          '.dsh-rw-encoding-anchor{display:inline-flex;align-items:center;min-width:0;max-width:100%}',
          '.dsh-rw-encoding-trigger{display:inline-flex;align-items:center;justify-content:center;height:20px;max-width:150px;padding:0 5px;border:1px solid transparent;border-radius:4px;background:transparent;color:inherit;font:inherit;line-height:1;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease}',
          '.dsh-rw-encoding-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e4e4e7)}',
          '.dsh-rw-encoding-trigger:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:1px}',
          '.dsh-rw-encoding-trigger:disabled{opacity:.5;cursor:default}',
          '.dsh-rw-encoding-trigger[data-encoding-lossy="true"]{color:var(--dsw-static-yellow-500,#d68612)}',
          '.dsh-rw-encoding-menu{position:fixed;z-index:1000002;min-width:220px;max-width:min(320px,90vw);padding:4px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#18181b);color:var(--dsw-alias-label-primary,#e4e4e7);box-shadow:0 10px 32px rgba(0,0,0,.28);outline:none}',
          '.dsh-rw-encoding-menu-item{width:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;cursor:pointer}',
          '.dsh-rw-encoding-menu-item:hover:not(:disabled),.dsh-rw-encoding-menu-item[data-kbd-active="true"]:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16))}',
          '.dsh-rw-encoding-menu-item:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-encoding-menu-item:disabled{opacity:.45;cursor:not-allowed}',
          '.dsh-rw-encoding-menu-note{padding:0 9px 5px;font-size:10.5px;line-height:1.45;color:var(--dsw-alias-label-tertiary,#929298)}',
          '.dsh-rw-encoding-option{width:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer}',
          '.dsh-rw-encoding-option:hover,.dsh-rw-encoding-option[data-highlighted="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}',
          '.dsh-rw-encoding-option:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-encoding-option-meta{display:inline-flex;align-items:center;gap:6px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#929298)}',
          '.dsh-rw-encoding-check{color:var(--dsw-static-blue-500,#2563eb);font-weight:700}',
          '.dsh-rw-code-wrap [data-line]{white-space:pre-wrap!important;overflow-wrap:anywhere}',
          '.dsh-rw-code-wrap [data-line]>span:last-child{min-width:0}',
          '.dsh-rw-code-hit{background:color-mix(in srgb,var(--dsw-static-yellow-500,#e6c07b) 16%,transparent)}',
          '.dsh-rw-code-current{background:color-mix(in srgb,var(--dsw-alias-button-primary-fill,#2563eb) 18%,transparent)}',

          '.dsh-rw-agent-card{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:8px;overflow:hidden;margin:5px 0;min-width:0}',
          '.dsh-rw-agent-header{display:flex;align-items:center;gap:7px;width:100%;min-width:0;padding:8px 10px;border:0;background:transparent;color:inherit;cursor:pointer;text-align:left;font:inherit;font-size:12px}',
          '.dsh-rw-agent-header:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1))}',
          '.dsh-rw-agent-header:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-agent-summary{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
          '.dsh-rw-agent-output{margin:0;padding:10px 12px;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;tab-size:2}',
          '.dsh-rw-agent-diagnostic{display:block;max-width:100%;border:0;background:transparent;color:inherit;text-align:left;font:inherit;font-size:12px;line-height:1.5;padding:5px 0;cursor:pointer;overflow-wrap:anywhere}',
          '.dsh-rw-agent-diagnostic:hover{text-decoration:underline}',
          '.dsh-rw-tree-chevron{display:inline-flex;align-items:center;justify-content:center;width:14px;flex-shrink:0;color:var(--dsw-alias-label-tertiary,#929298)}',

          '[data-rw-tree-row]:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}',
          '.dsh-rw-list-item:hover{background:rgba(128,128,128,.18)}',
          // The line a chat link jumped to flashes once (issue #104).
          '@keyframes dshRwLineFlash{0%{background:var(--dsw-alias-state-warning-secondary,rgba(255,213,79,.40))}100%{background:transparent}}',
          '.dsh-rw-line-flash{animation:dshRwLineFlash 1.6s ease-out}',
          '.dsh-rw-tabs{display:inline-flex;padding:3px;gap:2px;border-radius:10px;background:rgba(128,128,128,.14);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35))}',
          '.dsh-rw-tab{border:none!important;background:transparent!important}',
          '.dsh-rw-tab.is-active{background:var(--dsw-alias-button-primary-fill,#2563eb)!important;color:var(--dsw-alias-label-primary-foreground,#fff)!important;font-weight:600}',
          '.dsh-rw-pill{display:inline-flex;align-items:center;font-size:11px;line-height:1.3;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));opacity:.9;white-space:nowrap}',
          // DSH 0.4.1 clips header actions when the chat shares a row with the editor.
          '@container (max-width: 660px){[data-rw-ide-toggle] span{display:none}[data-rw-ide-toggle]{padding:4px!important}[data-dsh-remote-chip]{max-width:84px!important}}',
          '@container (max-width: 660px){[data-dsh-remote-chip] [data-rw-header-host],[data-dsh-remote-chip] [data-rw-header-drift]{display:none}}',
          '.dsh-rw-pill.is-ok{color:var(--dsw-static-green-500,#4caf7d);border-color:currentColor}',

          '.dsh-rw-settings{padding:22px 24px;display:flex;flex-direction:column;gap:16px;min-width:0;max-width:860px;box-sizing:border-box}',
          '.dsh-rw-settings-tabs{display:flex;gap:20px;position:sticky;top:0;z-index:4;background:var(--dsw-alias-background-primary,#fff);border-bottom:1px solid var(--dsw-alias-border-primary,#ddd);padding-top:6px}',
          '.dsh-rw-settings-tabs [role=tab]{background:none;border:0;border-bottom:2px solid transparent;padding:8px 0 12px;cursor:pointer;font:inherit;font-size:12px;color:inherit;opacity:.6;white-space:nowrap}',
          '.dsh-rw-settings-tabs [aria-selected=true]{opacity:1;border-bottom-color:currentColor;font-weight:600}',
          '[data-rw-settings] button:focus-visible,.dsh-rw-settings-tabs button:focus-visible{outline:2px solid currentColor;outline-offset:3px}',
          '.dsh-rw-settings-panel{flex-direction:column;gap:16px;min-width:0}',
          '.dsh-rw-settings-card{min-width:0}',
          '.dsh-rw-settings-hosts{border:0!important;padding:0!important}',
          '.dsh-rw-settings-hosts .dsh-rw-row{margin:0;padding:12px 8px!important;border-radius:5px}',
          '.dsh-rw-settings-hosts .dsh-rw-row code{font-size:11px!important;line-height:1.7;color:inherit;opacity:.55}',
          '.dsh-rw-settings-host-actions{display:flex;gap:6px;align-items:center;flex-shrink:0}',
          '.dsh-rw-settings-host-row{display:grid!important;grid-template-columns:minmax(0,1fr) 152px;column-gap:16px!important;align-items:start!important}',
          '.dsh-rw-settings-host-row>div:first-child{min-width:0!important}',
          '.dsh-rw-settings-identity{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0}',
          '.dsh-rw-settings-identity>div:first-child,.dsh-rw-settings-identity>span:first-child{font-size:13px;font-weight:600;line-height:20px}',
          '.dsh-rw-settings-identity>code{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:18px}',
          '.dsh-rw-settings-host-flags:empty{display:none}.dsh-rw-settings-host-flags{display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-height:16px}',
          '.dsh-rw-settings-host-actions{display:grid!important;grid-template-columns:116px 28px;gap:8px;width:152px;align-items:center;padding-top:3px}',
          '.dsh-rw-settings-probe{font-size:12px;line-height:28px;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}',
          '.dsh-rw-settings-editor-heading{flex-direction:column;align-items:flex-start!important;gap:12px!important}',
          '.dsh-rw-settings-editor-heading>div>strong{font-size:16px;line-height:24px;font-weight:600}',
          '.dsh-rw-settings-check{display:flex;align-items:center;gap:8px;font-size:12px;min-height:28px;line-height:1.6;cursor:pointer}',
          '.dsh-rw-settings-check input{margin:0;flex-shrink:0}',
          '.dsh-rw-settings-field-note{margin:-6px 0 16px 120px;font-size:11px;line-height:1.65}',
          '@media(max-width:600px){.dsh-rw-settings-field.is-toggle{display:block}.dsh-rw-settings-field.is-toggle>span{display:none}.dsh-rw-settings-field-note{margin-left:0}.dsh-rw-settings-host-row{column-gap:12px!important}}',
          '.dsh-rw-settings-menu{position:relative}',
          '.dsh-rw-settings-menu summary{display:flex;align-items:center;justify-content:center;list-style:none;width:28px;height:30px;border-radius:5px;cursor:pointer;opacity:.65}',
          '.dsh-rw-settings-menu summary::-webkit-details-marker{display:none}',
          '.dsh-rw-settings-menu[open] summary,.dsh-rw-settings-menu summary:hover{background:rgba(128,128,128,.12);opacity:1}',
          '.dsh-rw-settings-menu-items{position:absolute;right:0;top:34px;z-index:6;min-width:142px;padding:5px;display:flex;flex-direction:column;gap:2px;border:1px solid;border-radius:8px;box-shadow:0 8px 24px #0002}',
          '.dsh-rw-settings-menu-items button{border:0!important;text-align:left;background:transparent!important;padding:8px 10px!important}',
          '.dsh-rw-settings-menu-items button:hover{background:rgba(128,128,128,.1)!important}',
          '.dsh-rw-settings .dsh-rw-pill{border-color:transparent!important;background:rgba(128,128,128,.07);color:inherit!important;font-size:10px}',
          '.dsh-rw-settings-editor{border:0!important;padding:0!important}',
          '.dsh-rw-settings-editor-heading{display:flex;gap:12px;align-items:center;padding:0 0 4px}',
          '.dsh-rw-settings-editor-heading>button{display:flex;gap:4px;align-items:center;border:0!important;padding:4px 0!important;font-size:11px;opacity:.7}',
          '.dsh-rw-settings-editor-actions{position:sticky;top:47px;z-index:3;display:flex;justify-content:flex-end;gap:8px;padding:10px 0 14px;border-bottom:1px solid;margin-bottom:16px}',
          '.dsh-rw-settings-field{display:grid;grid-template-columns:108px minmax(0,1fr);gap:12px;align-items:center;margin-bottom:14px}',
          '.dsh-rw-settings-field input:not([type=checkbox]),.dsh-rw-settings-field select{min-width:0;max-width:100%;box-sizing:border-box}',
          '.dsh-rw-settings-message{padding:9px 12px;border-radius:6px;background:rgba(128,128,128,.06);overflow-wrap:anywhere}',
          '@media(max-width:600px){[data-shortcut-modal=settings]:has([data-rw-settings]){display:flex!important;flex-direction:column!important;overflow:hidden!important}[data-shortcut-modal=settings]:has([data-rw-settings])>nav{flex:0 0 auto!important;width:100%!important;max-width:none!important;padding:16px 16px 0!important;box-sizing:border-box}[data-shortcut-modal=settings]:has([data-rw-settings])>nav>div:first-child{padding:0!important;margin:0 0 10px!important;min-height:32px}[data-shortcut-modal=settings]:has([data-rw-settings])>nav>div:last-child{display:flex!important;flex-direction:row!important;overflow-x:auto!important;gap:4px;padding-bottom:8px}[data-shortcut-modal=settings]:has([data-rw-settings]) nav button{flex:0 0 auto!important;white-space:nowrap;padding:8px 10px!important}[data-shortcut-modal=settings]:has([data-rw-settings])>nav+div:has([data-rw-settings]){flex:1!important;min-width:0!important;min-height:0!important;width:100%!important;overflow:auto}[data-shortcut-modal=settings]:has([data-rw-settings])>nav+div:has([data-rw-settings])>div:first-child{position:absolute!important;top:16px;right:16px;padding:0!important;min-height:30px;z-index:1}[data-shortcut-modal=settings]:has([data-rw-settings])>nav+div:has([data-rw-settings])>div:last-child{padding:0 16px 16px!important;min-width:0!important}[data-rw-settings]{box-sizing:border-box}.dsh-rw-settings{padding:16px 0!important}}',
          '@media(max-width:600px){.dsh-rw-settings{padding:16px;gap:14px}.dsh-rw-settings-tabs{gap:18px}.dsh-rw-settings-field{grid-template-columns:1fr;gap:5px}.dsh-rw-settings-editor [style*="margin-left"]{margin-left:0!important}.dsh-rw-settings-editor [style*="padding-left"]{padding-left:0!important}.dsh-rw-settings-editor-actions{flex-wrap:wrap;top:47px}.dsh-rw-settings-panel>div{min-width:0}.dsh-rw-settings-panel [style*="min-width: 260px"]{min-width:0!important}}',
          '@keyframes dsh-rw-in{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}',
          '.dsh-rw-modal-panel{animation:dsh-rw-in .14s ease-out}',
          '.dsh-rw-project-list{padding:4px 6px}',
          '.dsh-rw-project-row-wrap{position:relative;display:flex;align-items:center;gap:2px;border-radius:8px;transition:background .12s ease}',
          '.dsh-rw-project-row-wrap:hover,.dsh-rw-project-row-wrap:focus-within{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.09))}',
          '.dsh-rw-project-row{flex:1;min-width:0;display:flex;gap:12px;align-items:center;text-align:left;padding:9px 10px;background:transparent!important;border:0!important;border-radius:8px;color:inherit;font:inherit;cursor:pointer}',
          '.dsh-rw-project-row:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-project-row:disabled{opacity:.5;cursor:not-allowed}',
          '.dsh-rw-project-row-icon{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:6px;flex-shrink:0}',
          '.dsh-rw-project-row-icon.is-ssh{font-size:10px;font-weight:700;letter-spacing:.02em;background:rgba(128,128,128,.12);color:var(--dsw-alias-label-secondary,#71717a)}',
          '.dsh-rw-project-row-action{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;margin-right:2px;flex-shrink:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#929298);cursor:pointer;opacity:0;transform:scale(.92);transition:opacity .12s ease,transform .12s ease,background .12s ease,color .12s ease}',
          '.dsh-rw-project-row-wrap:hover .dsh-rw-project-row-action,.dsh-rw-project-row-wrap:focus-within .dsh-rw-project-row-action,.dsh-rw-project-row-action:focus-visible{opacity:1;transform:scale(1)}',
          '.dsh-rw-project-row-action:hover:not(:disabled){background:rgba(128,128,128,.16);color:var(--dsw-alias-label-primary,inherit)}',
          '.dsh-rw-project-row-action.is-remove:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 13%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}',
          '.dsh-rw-project-row-action:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
          '.dsh-rw-project-row-action:disabled{opacity:.35;cursor:not-allowed}',
          '.dsh-rw-hidden-bar{border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));margin-top:6px;padding-top:4px}',
          '.dsh-rw-hidden-toggle{width:100%;display:flex;align-items:center;gap:6px;padding:7px 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#8e8e93);font:inherit;font-size:11px;font-weight:500;cursor:pointer;text-align:left;transition:background .12s ease,color .12s ease}',
          '.dsh-rw-hidden-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit)}',
          '.dsh-rw-hidden-row{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:7px;opacity:.8;transition:opacity .12s ease,background .12s ease}',
          '.dsh-rw-hidden-row:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.07))}',
          '.dsh-rw-hidden-restore{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;flex-shrink:0;transition:background .12s ease,border-color .12s ease}',
          '.dsh-rw-hidden-restore:hover:not(:disabled){background:rgba(128,128,128,.12);border-color:rgba(128,128,128,.45)}',
          '.dsh-rw-hidden-restore:disabled{opacity:.45;cursor:not-allowed}',
          '[data-rw-dir-picker],[data-rw-local-popup]{font-family:' + FONT_SANS + ';font-size:13px;line-height:1.45;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:optimizeLegibility}',
          '[data-rw-dir-picker] button,[data-rw-dir-picker] input,[data-rw-local-popup] button,[data-rw-local-popup] input{font-family:inherit}',
          '.dsh-rw-picker-title{font-size:15.5px;font-weight:600;letter-spacing:-.015em;line-height:1.3}',
          '.dsh-rw-picker-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,rgba(160,160,170,.85));white-space:nowrap}',
          '.dsh-rw-picker-machine-btn{display:inline-flex;align-items:center;justify-content:space-between;gap:10px;height:32px;padding:0 10px;min-width:200px;max-width:320px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,.35)) 80%,transparent);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,#e4e4e7);font-size:13px;font-weight:500;cursor:pointer;text-align:left;transition:background .12s ease,border-color .12s ease}',
          '.dsh-rw-picker-machine-btn:hover:not(:disabled){background:rgba(128,128,128,.14);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.5))}',
          '.dsh-rw-picker-ghost{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,rgba(175,175,185,.9));font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease}',
          '.dsh-rw-picker-ghost:hover:not(:disabled){background:rgba(128,128,128,.13);color:var(--dsw-alias-label-primary,#e4e4e7)}',
          '.dsh-rw-picker-ghost:disabled{opacity:.4;cursor:not-allowed}',
          '.dsh-rw-picker-ghost.is-bordered{border-color:color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,.3)) 75%,transparent);background:rgba(128,128,128,.06)}',
          '.dsh-rw-picker-ghost.is-bordered:hover:not(:disabled){background:rgba(128,128,128,.14);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.48))}',
          '.dsh-rw-picker-path-input{height:34px;box-sizing:border-box;padding:0 11px;font-family:' + FONT_MONO + '!important;font-size:12.5px;letter-spacing:-.01em}',
          '.dsh-rw-picker-action-btn{height:34px;box-sizing:border-box;padding:0 13px;font-size:12.5px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}',
          '.dsh-rw-picker-browser{border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,.35)) 88%,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#1c1c1f);display:flex;flex-direction:column;flex:1 1 0;min-height:0;overflow:hidden}',
          '.dsh-rw-picker-browser-head{display:flex;gap:8px;align-items:center;flex-shrink:0;padding:7px 10px;background:rgba(128,128,128,.045);border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,.28)) 72%,transparent)}',
          '.dsh-rw-picker-crumb-bar{font-size:12px;font-family:' + FONT_MONO + ';letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;display:flex;align-items:center}',
          '.dsh-rw-picker-crumb{display:inline-flex;align-items:center;padding:2px 5px;border-radius:5px;transition:background .12s ease,color .12s ease}',
          '.dsh-rw-picker-crumb:hover{background:rgba(128,128,128,.15);color:var(--dsw-alias-label-primary,#e4e4e7)!important}',
          '.dsh-rw-picker-crumb-sep{color:var(--dsw-alias-label-tertiary,rgba(128,128,128,.7));opacity:.48;padding:0 1px;user-select:none}',
          '.dsh-rw-picker-list{padding:6px;scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.28) transparent}',
          '.dsh-rw-picker-list::-webkit-scrollbar{width:7px}',
          '.dsh-rw-picker-list::-webkit-scrollbar-thumb{background:rgba(128,128,128,.26);border-radius:999px;border:2px solid transparent;background-clip:content-box}',
          '.dsh-rw-picker-list::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.42);border:2px solid transparent;background-clip:content-box}',
          '.dsh-rw-picker-row{padding:7px 10px;min-height:34px;box-sizing:border-box;border-radius:7px;display:flex;gap:10px;align-items:center;font-size:13px;line-height:1.35;white-space:nowrap;overflow:hidden;transition:background .1s ease}',
          '@media (max-height:700px){.dsh-rw-picker-row{padding-block:5px;min-height:28px}}',
          '.dsh-rw-picker-row.is-dir{cursor:pointer;font-weight:500;color:var(--dsw-alias-label-primary,#e4e4e7)}',
          '.dsh-rw-picker-row.is-dir:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.13))}',
          '.dsh-rw-picker-row.is-dir:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.13))}',
          '.dsh-rw-picker-row.is-file{cursor:default;font-weight:400;color:var(--dsw-alias-label-primary,#e4e4e7);opacity:.78}',
          '.dsh-rw-picker-row.is-hidden{opacity:.56}',
          '.dsh-rw-picker-row-name{overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;letter-spacing:-.005em}',
          '.dsh-rw-picker-row-chevron{display:inline-flex;flex-shrink:0;color:var(--dsw-alias-label-tertiary,#929298);opacity:0;transition:opacity .12s ease,transform .12s ease}',
          '.dsh-rw-picker-row.is-dir:hover .dsh-rw-picker-row-chevron,.dsh-rw-picker-row.is-dir:focus-visible .dsh-rw-picker-row-chevron{opacity:.75;transform:translateX(1px)}',
          '.dsh-rw-picker-row-meta{display:inline-flex;align-items:center;gap:14px;flex-shrink:0;font-size:11.5px;color:var(--dsw-alias-label-tertiary,rgba(155,155,165,.78));font-variant-numeric:tabular-nums;letter-spacing:-.01em}',
          '.dsh-rw-picker-row-size{min-width:54px;text-align:right}',
          '.dsh-rw-picker-row-time{min-width:106px;text-align:right;opacity:.84}',
          '.dsh-rw-picker-browser-foot{display:flex;gap:10px;justify-content:flex-end;align-items:center;flex-shrink:0;padding:9px 12px;background:rgba(128,128,128,.04);border-top:1px solid color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,.28)) 72%,transparent)}',
          '.dsh-rw-picker-selected{font-size:12px;font-family:' + FONT_MONO + ';letter-spacing:-.01em;color:var(--dsw-alias-label-secondary,rgba(180,180,190,.88));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}',
          '.dsh-rw-picker-primary{padding:7px 16px!important;border-radius:8px!important;font-size:13px!important;font-weight:600!important;letter-spacing:-.01em;white-space:nowrap}',
          '.dsh-rw-picker-hints{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,rgba(145,145,155,.78));padding-top:10px;line-height:1.4}',
          '.dsh-rw-picker-dropdown{position:absolute;top:100%;left:0;z-index:1000;margin-top:4px;min-width:300px;max-height:260px;overflow:auto;background:var(--dsw-alias-bg-layer-2,#1f1f23);color:var(--dsw-alias-label-primary,#e4e4e7);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;padding:4px;box-shadow:0 12px 32px rgba(0,0,0,.42)}',
          '.dsh-rw-picker-machine-item{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:6px;cursor:pointer;font-size:13px;transition:background .1s ease}',
          '.dsh-rw-picker-machine-item:hover{background:rgba(128,128,128,.15)}',
          '.dsh-rw-picker-machine-meta{font-family:' + FONT_MONO + ';font-size:11px;color:var(--dsw-alias-label-tertiary,rgba(155,155,165,.75));white-space:nowrap}',
          // Remote workspace surfaces
          `
/* Git and SVN share the same toolbar. Keep revision context separate from actions. */
.dsh-rw-git-header{padding:14px 16px 12px;gap:9px}
.dsh-rw-git-title{align-items:center;flex-wrap:wrap}
.dsh-rw-git-title>strong{font-size:14px;min-width:7em}
.dsh-rw-git-repo{font:12px/1.55 ${FONT_MONO};color:${T.secondary}}
.dsh-rw-git-hint{color:${T.secondary};font-size:12px;opacity:1}
.dsh-rw-git-browse{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dsh-rw-git-browse select{font:12px/1.5 ${FONT_SANS};max-width:100%;min-width:0;flex:1 1 150px;background:${T.subtle};color:${T.label};border:none;border-radius:8px;padding:6px 9px}
.dsh-rw-git-browse button,.dsh-rw-git-mode button,.dsh-rw-git-title button:not(.dsh-rw-action){
  display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:29px;cursor:pointer;
  background:transparent;border:none;font:500 12px/1.5 ${FONT_SANS};color:${T.secondary};padding:5px 8px;border-radius:7px
}
.dsh-rw-git-header button[aria-pressed=true],.dsh-rw-git-file[aria-selected=true] {color:${T.accent};background:${T.accentSoft};font-weight:600}
.dsh-rw-git-file{border-radius:7px;min-height:33px}
.dsh-rw-git-files{padding:5px 8px}
.dsh-rw-git-mode{flex-wrap:wrap}
:is([data-rw-git],[data-rw-explorer]) .dsh-rw-input:focus {
  border-color:${T.accent}!important;box-shadow:0 0 0 3px ${T.accentSoft}
}

/* Project checks follow the host palette. Keep old test counts separate from the current verdict. */
[data-rw-project-review] {
  height:100%; min-width:0; overflow:auto; box-sizing:border-box; container-type:inline-size;
  padding:14px clamp(14px,4%,26px) 26px; color:${T.label}; font:13px/1.6 ${FONT_SANS}; overflow-wrap:anywhere;
}
.dsh-rw-review-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.dsh-rw-review-row :is(h2,h3) { font:600 16px/1.45 ${FONT_SANS}; margin:0 auto 0 0; letter-spacing:-.015em }
.dsh-rw-review-row h3 { font-size:14px }
[data-rw-project-review] code,.dsh-rw-review-file>summary { font:12px/1.6 ${FONT_MONO} }
[data-rw-project-review]>p,.dsh-rw-verdict p,.dsh-rw-review-meta,.dsh-rw-review-location {
  font-size:12px; color:${T.secondary}; line-height:1.65; font-variant-numeric:tabular-nums;
}
.dsh-rw-review-location { margin:14px 0 18px }
.dsh-rw-review-location>.dsh-rw-review-row { margin-bottom:4px; gap:7px }
.dsh-rw-review-location svg { color:${T.accent} }
.dsh-rw-review-location strong { font-size:14px; color:${T.label} }
.dsh-rw-review-location span { margin-left:3px }
.dsh-rw-verdict {
  padding:16px; margin-bottom:22px; border-radius:14px;
  background:linear-gradient(108deg,color-mix(in srgb,var(--rw-ink) 8%,transparent),color-mix(in srgb,var(--rw-ink) 3%,transparent));
}
.dsh-rw-result-icon {
  display:grid; place-items:center; width:36px; height:36px; border-radius:50%; margin-right:3px;
  color:var(--rw-ink); background:color-mix(in srgb,var(--rw-ink) 11%,transparent);
}
.dsh-rw-result-icon svg { stroke-width:1.65 }
.dsh-rw-check-label { color:var(--rw-ink); font:600 11.5px/1.5 ${FONT_SANS}; letter-spacing:.02em }
.dsh-rw-verdict>.dsh-rw-review-row:first-child strong { display:block; font-size:15px; line-height:1.5; font-weight:600 }
.dsh-rw-verdict .dsh-rw-review-row:not(:first-child) { margin-top:14px; gap:5px }
.dsh-rw-verdict p { margin:12px 0 0 }
.dsh-rw-review-counts { display:flex; flex-wrap:wrap; gap:4px 16px; align-items:baseline; margin:12px 0 6px }
.dsh-rw-review-counts strong { font-size:13px; font-weight:550 }
[data-rw-phase=passed] .dsh-rw-review-counts strong { color:var(--rw-ink); font-size:15px; font-weight:650 }
[data-rw-ctest-plan] pre { background:${T.subtle}; border-radius:9px; padding:11px 13px; margin:10px 0; font:12px/1.7 ${FONT_MONO}; white-space:pre-wrap; overflow-wrap:anywhere; color:${T.label} }
.dsh-rw-trust { display:flex; gap:7px }
.dsh-rw-trust svg { color:${T.caution}; margin-top:2px }
[data-rw-check],[data-rw-review-turn] {
  display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:30px;
  color:${T.secondary}; background:transparent; border:none; border-radius:8px; padding:6px 10px;
  cursor:pointer; font:500 12px/1.5 ${FONT_SANS}; transition:background .15s ease;
}
[data-rw-check]:enabled:hover, [data-rw-turn-activity]:enabled:hover { color:${T.label}; background:${T.subtle} }
[data-rw-check].dsh-rw-cta { background:${T.primary}; color:${T.onPrimary}; font-weight:600; padding-inline:13px }
[data-rw-check].dsh-rw-cta:enabled:hover { background:color-mix(in srgb,${T.primary} 87%,${T.onPrimary}); color:${T.onPrimary} }
[data-rw-check]:disabled { cursor:wait }
[data-rw-project-review]>p { margin:5px 0 12px }
[data-rw-project-review] summary { cursor:pointer }
.dsh-rw-review-file[open]>summary>span { display:none }
.dsh-rw-review-file>summary { padding:9px 3px; border-top:1px solid ${T.rule} }
.dsh-rw-review-file>summary::marker,.dsh-rw-review-meta summary::marker { color:${T.secondary}; font-size:.85em }
.dsh-rw-review-file>summary:hover,.dsh-rw-review-meta summary:hover { color:${T.accent} }
@container (max-width:380px) {
  .dsh-rw-verdict { padding:12px }
  .dsh-rw-result-icon { width:28px; height:28px }
  .dsh-rw-review-row [data-rw-check] { padding-inline:7px; gap:4px }
  .dsh-rw-review-row h2 { font-size:15px }
}
[data-rw-turn-activity] {
  background:transparent; color:${T.label}; border:0; cursor:pointer; display:flex; align-items:center; text-align:left;
  gap:5px 9px; flex-wrap:wrap; width:100%; font:12px/1.6 ${FONT_SANS}; padding:7px 12px; border-radius:7px;
}
[data-rw-turn-activity] strong { display:inline-flex; align-items:center; gap:6px; font-weight:550 }
[data-rw-turn-activity] strong svg { color:${T.secondary} }
[data-rw-review-turn] { margin:4px 7px 7px; color:${T.accent}; background:${T.accentSoft}; font-weight:600 }
[data-rw-review-turn]:hover { background:color-mix(in srgb,${T.accent} 16%,transparent) }
[data-rw-turn-changes]>.dsh-rw-disclosure>.dsh-rw-disclosure-head { padding-block:3px; border-bottom:1px solid ${T.rule} }
[data-rw-turn-changes]>.dsh-rw-disclosure .dsh-rw-disclosure-row { font-size:13px }
[data-rw-studio=activity] [data-rw-view]:hover { color:${T.accent} }
:is([data-rw-studio],[data-rw-project-review]) :is(button,summary,select):focus-visible,
:is([data-rw-turn-activity],[data-rw-review-turn]):focus-visible { outline:2px solid ${T.accent}; outline-offset:1px }
@media (prefers-reduced-motion:reduce) {
  [data-rw-check],[data-rw-review-turn],.dsh-rw-btn { transition:none }
  .dsh-rw-line-flash { animation:none; background:${T.accentSoft} }
}
`,
          `
.dsh-rw-picker-head{display:flex;align-items:center;gap:12px;flex:none;margin-bottom:14px}
.dsh-rw-picker-head .dsh-rw-picker-title{flex:1;min-width:0;font-size:16px;line-height:1.4}
.dsh-rw-picker-head .dsh-rw-tabs{background:var(--rw-pick-subtle);border:0}
.dsh-rw-picker-head .dsh-rw-tab.is-active{background:var(--rw-pick-active)!important;color:var(--rw-pick-accent)!important}
.dsh-rw-project-search{display:flex;align-items:center;gap:9px;flex:none;height:38px;padding:0 12px;border-radius:9px;background:var(--rw-pick-subtle);color:var(--rw-pick-detail);box-shadow:inset 0 0 0 1px var(--rw-pick-rule)}
.dsh-rw-project-search:focus-within{color:var(--rw-pick-accent);box-shadow:inset 0 0 0 1px currentColor,0 0 0 3px var(--rw-pick-active)}
.dsh-rw-project-search input{min-width:0;flex:1;padding:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:24px}
.dsh-rw-project-search input::placeholder{color:var(--rw-pick-detail)}
[data-rw-dir-picker] .dsh-rw-project-list{padding:0 2px 4px;scrollbar-width:thin;overscroll-behavior:contain}
.dsh-rw-project-heading{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap;padding:10px 8px 5px;font-weight:600;font-size:12px;color:var(--rw-pick-detail)}
.dsh-rw-project-heading:not(:first-child){margin-top:9px}
.dsh-rw-project-heading{padding:12px 9px 6px;font-weight:500}
.dsh-rw-project-list .dsh-rw-project-row-wrap{border-radius:12px}
.dsh-rw-project-row-wrap .dsh-rw-project-row-icon{width:34px;height:34px;border-radius:11px;background:color-mix(in srgb,currentColor 9%,transparent)}
[data-rw-kind=resume] .dsh-rw-project-detail{grid-row:1;line-height:20px}
[data-rw-kind=resume] .dsh-rw-project-detail strong{font-size:13px;color:${T.label}}
[data-rw-kind=resume] .dsh-rw-project-title{font-weight:400;color:var(--rw-pick-detail);font-size:11.5px}
[data-rw-kind=resume] .dsh-rw-project-time{font-size:11.5px}
[data-rw-kind=resume] .dsh-rw-picker-ghost{flex:none;padding:4px 7px;font-size:12px;color:var(--rw-pick-accent)}
.dsh-rw-task-detail{display:flex;flex-direction:column;gap:12px;overflow:auto;max-height:min(456px,56vh);padding:4px 8px;font-size:12.5px;line-height:1.65;overflow-wrap:anywhere}
.dsh-rw-task-line,.dsh-rw-task-events li{display:flex;align-items:center;flex-wrap:wrap;gap:5px 12px}
.dsh-rw-task-line:first-child>span{flex:1}
.dsh-rw-task-events{list-style:none;margin:0 0 0 4px;padding:0 0 0 13px;border-left:1px solid var(--rw-pick-rule)}
.dsh-rw-task-events li{position:relative;padding:2px 0;font-variant-numeric:tabular-nums}
.dsh-rw-task-events li:before{position:absolute;content:'';left:-16px;width:5px;height:5px;border-radius:50%;background:var(--rw-pick-detail)}
.dsh-rw-task-events li:last-child:before{background:var(--rw-pick-accent)}
[data-rw-dir-picker] .dsh-rw-project-list{padding:0 2px}
[data-rw-dir-picker] .dsh-rw-project-search{border-radius:11px}
[data-rw-dir-picker] .dsh-rw-project-search:focus-within{box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 58%,transparent),0 0 0 3px var(--rw-pick-active)}
.dsh-rw-picker-crumb-bar{overflow-x:auto;scrollbar-width:thin}
.dsh-rw-picker-crumb-bar>*{flex-shrink:0}
@media(max-width:520px){
  [data-rw-dir-picker] .dsh-rw-picker-browser-head{flex-wrap:wrap;padding:5px 7px}
  .dsh-rw-picker-browser-head .dsh-rw-picker-crumb-bar{order:-1;flex-basis:100%;min-height:22px}
  .dsh-rw-picker-browser-head .dsh-rw-picker-ghost:first-child{margin-right:auto}
  .dsh-rw-project-copy{grid-template-columns:minmax(0,1fr) auto}
}
.dsh-rw-project-heading span{font-size:11.5px;font-weight:400;margin-left:auto}
.dsh-rw-project-list .dsh-rw-project-row{gap:9px;padding:8px}
.dsh-rw-project-list .dsh-rw-project-row-wrap:is(:hover,:focus-within){background:var(--rw-pick-active)}
.dsh-rw-project-list .dsh-rw-project-row:focus-visible,.dsh-rw-project-list .dsh-rw-project-row-action:focus-visible{outline-color:var(--rw-pick-accent)}
.dsh-rw-project-list>.dsh-rw-project-row{color:var(--rw-pick-accent);font-size:12px;padding-left:41px}
.dsh-rw-project-list>.dsh-rw-project-row:hover{background:var(--rw-pick-active)!important}
.dsh-rw-project-copy{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;flex:1;min-width:0}
.dsh-rw-project-copy>span,.dsh-rw-picker-recent button>span,.dsh-rw-picker-machine-meta{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-rw-project-title{font-size:13px;line-height:19px;font-weight:600;font-variant-numeric:tabular-nums}
.dsh-rw-project-time,.dsh-rw-project-detail{font-size:11.5px;line-height:17px;color:var(--rw-pick-detail)}
.dsh-rw-project-time{font-variant-numeric:tabular-nums;align-self:center}
.dsh-rw-project-detail{grid-column:1/-1}
.dsh-rw-project-next{display:inline-flex;flex:none;opacity:.5;color:var(--rw-pick-detail)}
.dsh-rw-project-row-wrap:is(:hover,:focus-within) .dsh-rw-project-next{color:var(--rw-pick-accent);opacity:1}
.dsh-rw-picker-location{display:flex;align-items:center;gap:8px;flex:none}
.dsh-rw-picker-location .dsh-rw-picker-ghost{padding-left:2px;margin-right:auto}
.dsh-rw-picker-location .dsh-rw-picker-machine-btn{min-width:0;max-width:100%;width:clamp(156px,34vw,270px);background:var(--rw-pick-subtle);border-color:transparent;gap:8px}
.dsh-rw-picker-machine-btn>span{flex:1}
.dsh-rw-picker-machine-btn>svg,.dsh-rw-picker-recent svg{flex:none}
.dsh-rw-picker-location .dsh-rw-picker-dropdown{right:0;left:auto;width:min(360px,100vw - 80px);min-width:0;box-shadow:0 10px 28px #0002}
.dsh-rw-picker-location .dsh-rw-picker-machine-item{width:100%;text-align:left;border:0;color:inherit;background:transparent;white-space:nowrap}
.dsh-rw-picker-location .dsh-rw-picker-machine-item:is(:hover,[aria-pressed=true]){background:var(--rw-pick-active);color:var(--rw-pick-accent)}
.dsh-rw-picker-machine-item[aria-pressed=true]{font-weight:600}
.dsh-rw-picker-machine-item .dsh-rw-picker-machine-meta{max-width:60%;color:var(--rw-pick-detail)}
.dsh-rw-picker-recent{display:flex;align-items:center;gap:6px;flex:none;overflow-x:auto;scrollbar-width:thin}
.dsh-rw-picker-recent .dsh-rw-picker-ghost{flex:none;max-width:80%;padding:0 8px;color:var(--rw-pick-detail);font-size:11.5px}
.dsh-rw-picker-recent svg{color:var(--rw-pick-accent)}
[data-rw-dir-picker] .dsh-rw-picker-path-input{min-width:0}
[data-rw-dir-picker] .dsh-rw-picker-path-input:focus{border-color:var(--rw-pick-accent)!important;box-shadow:0 0 0 2px var(--rw-pick-active)}
.dsh-rw-picker-empty{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;box-sizing:border-box;height:100%;padding:10px;color:var(--rw-pick-detail);font-size:12.5px;line-height:1.6;text-align:center}
[data-rw-dir-picker] .dsh-rw-picker-browser{border-inline:0;border-radius:0;border-color:var(--rw-pick-rule);background:transparent}
[data-rw-dir-picker] .dsh-rw-picker-browser-head,[data-rw-dir-picker] .dsh-rw-picker-browser-foot{background:var(--rw-pick-subtle);border-color:var(--rw-pick-rule)}
[data-rw-dir-picker] .dsh-rw-picker-browser-head .dsh-rw-picker-ghost{background:transparent;border-color:transparent;color:inherit}
[data-rw-dir-picker] .dsh-rw-picker-row.is-dir:is(:hover,:focus-visible){background:var(--rw-pick-active);outline-color:var(--rw-pick-accent)}
[data-rw-dir-picker] .dsh-rw-picker-row.is-file,[data-rw-dir-picker] .dsh-rw-picker-row.is-hidden{opacity:1;color:var(--rw-pick-detail)}
[data-rw-dir-picker] .dsh-rw-picker-row-meta{color:var(--rw-pick-detail)}
[data-rw-dir-picker] .dsh-rw-picker-hints{color:var(--rw-pick-detail);align-items:center;border-top:1px solid var(--rw-pick-rule);margin-top:12px;padding-top:12px;gap:6px 16px}
[data-rw-dir-picker] .dsh-rw-picker-hints>span{white-space:nowrap}
.dsh-rw-picker-hints kbd{display:inline-block;padding:1px 5px;margin-right:2px;border-radius:4px;background:var(--rw-pick-subtle);box-shadow:inset 0 -1px 0 var(--rw-pick-rule);font:inherit;font-size:11px;font-weight:500}
@media(hover:none){.dsh-rw-project-list .dsh-rw-project-row-action{opacity:1;transform:none}}
@media(max-width:500px){
.dsh-rw-picker-head{display:grid;grid-template-columns:1fr auto;gap:8px}
.dsh-rw-picker-head>:nth-child(2){grid-row:2;grid-column:1/-1;justify-self:start}
.dsh-rw-picker-location .dsh-rw-picker-label,[data-rw-dir-picker] .dsh-rw-picker-row-time{display:none}
[data-rw-kind=resume] .dsh-rw-project-time{max-width:105px}
[data-rw-kind=resume] .dsh-rw-project-title{min-width:0}
@media(max-width:380px){[data-rw-kind=resume] .dsh-rw-project-copy{grid-template-columns:minmax(0,1fr)}[data-rw-kind=resume] .dsh-rw-project-time{max-width:none}}
.dsh-rw-picker-browser-head{gap:4px}
.dsh-rw-picker-browser-foot{flex-wrap:wrap}
[data-rw-local-popup] .dsh-rw-picker-selected{flex-basis:100%;order:-1}
}
@media(max-height:500px){
[data-rw-dir-picker] .dsh-rw-picker-hints>span{display:none}
[data-rw-dir-picker] .dsh-rw-picker-hints{border:0;padding-top:0;margin-top:4px}
.dsh-rw-picker-head{margin-bottom:6px}
}
@media(forced-colors:active){.dsh-rw-project-search:focus-within{outline:2px solid Highlight}}
`,
          `
[data-rw-explorer-toolbar] .dsh-rw-action{width:26px;height:26px}
:is([data-rw-explorer-toolbar],[data-rw-file-toolbar]) .dsh-rw-action[aria-pressed=true]{color:var(--rw-work-accent);background:var(--rw-work-selected)}
[data-rw-explorer] .dsh-rw-tree-row[aria-selected=true]{background:var(--rw-work-selected)!important;box-shadow:inset 2px 0 var(--rw-work-accent);font-weight:550}
[data-rw-target-drift]>div+div{margin-top:6px}
[data-rw-target-drift]>div:first-child{font-weight:600}
:is([data-rw-target-drift],[data-rw-target-bar])>div>svg{display:inline-block;vertical-align:-2px;margin-inline-end:6px}
:is([data-rw-target-drift],[data-rw-target-bar]) code{font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere;white-space:pre-wrap}
[data-rw-target-drift] code{display:block;color:var(--rw-work-secondary);margin-top:2px}
[data-rw-studio-tree],[data-rw-studio-file],[data-rw-activity-back],[data-rw-target-drift] button{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:4px 6px;min-height:26px;border:0;border-radius:6px;background:transparent;color:var(--rw-work-accent);font:inherit;font-size:12px;font-weight:500;cursor:pointer}
[data-rw-target-drift] button{padding-inline:0;text-align:left}
[data-rw-file-toolbar]{container:rw-filebar / inline-size}
[data-rw-file-toolbar] .dsh-rw-btn{min-height:27px}
[data-rw-file-actions] button:not(.dsh-rw-primary){border:0;background:transparent}
[data-rw-file-toolbar]>div:first-child>svg{color:var(--rw-work-accent)}
[data-rw-file] [role=alert]>svg{display:inline-block;vertical-align:-2px}
@container rw-filebar (max-width:560px){[data-rw-studio-file] span{display:none}[data-rw-studio-file]{width:28px}}
@container rw-filebar (max-width:480px){[data-rw-file-toolbar]>div:first-child{flex-basis:100%!important}[data-rw-file-toolbar] .dsh-rw-action{width:25px}}

`,
          `
[data-rw-settings] .dsh-rw-settings-tabs{padding-top:0;gap:22px;overflow-x:auto}
[data-rw-settings] .dsh-rw-settings-tabs [role=tab]{padding:10px 1px 11px;font-size:13px;line-height:20px;opacity:1;color:var(--rw-settings-secondary)}
[data-rw-settings] .dsh-rw-settings-tabs [role=tab]:is(:hover,[aria-selected=true]){color:var(--rw-settings-accent)}
[data-rw-settings] .dsh-rw-settings-tabs [role=tab]:focus-visible{outline-offset:-2px}
.dsh-rw-settings-toolbar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:10px}
.dsh-rw-settings-toolbar button,.dsh-rw-settings-host-actions .dsh-rw-settings-probe{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:0;background:transparent;color:var(--rw-settings-secondary);cursor:pointer;border-radius:6px;padding:0 8px;min-height:30px;line-height:1.4;font-size:12px;white-space:nowrap}
.dsh-rw-settings-toolbar button:hover:not(:disabled),.dsh-rw-settings-host-actions .dsh-rw-settings-probe:hover:not(:disabled){background:var(--rw-settings-subtle);color:var(--rw-settings-accent)}
.dsh-rw-settings-search{position:relative;display:flex;align-items:center;margin-bottom:8px;color:var(--rw-settings-secondary)}
.dsh-rw-settings-search>svg{position:absolute;left:10px;pointer-events:none}
[data-rw-settings] .dsh-rw-settings-host-row{border-radius:11px;margin-block:2px}
[data-rw-settings] .dsh-rw-settings-host-row+.dsh-rw-settings-host-row{border-top:0}
[data-rw-settings] .dsh-rw-input:focus{border-color:var(--rw-settings-accent)!important;box-shadow:0 0 0 3px var(--rw-settings-current)}
[data-rw-settings] .dsh-rw-settings-host .dsh-rw-settings-identity>code{font-size:11.5px!important}
[data-rw-settings] .dsh-rw-settings-tools .dsh-rw-disclosure-head .dsh-rw-btn{border:none!important;color:var(--rw-settings-secondary)!important;background:var(--rw-settings-subtle)!important;border-radius:7px}
[data-rw-settings] .dsh-rw-settings-tools .dsh-rw-disclosure-head .dsh-rw-btn:hover{color:var(--rw-settings-accent)!important}
[data-rw-settings] .dsh-rw-settings-host-row:hover{background:var(--rw-settings-subtle)}
[data-rw-settings] .dsh-rw-settings-host-row[data-current]{background:var(--rw-settings-current)}
.dsh-rw-settings-host{display:flex;align-items:flex-start;gap:10px;font-size:13px;overflow-wrap:anywhere}
.dsh-rw-settings-host>svg{flex:none;box-sizing:content-box;background:var(--rw-settings-subtle);padding:8px;border-radius:10px;color:var(--rw-settings-secondary)}
.dsh-rw-settings-host-row[data-current] .dsh-rw-settings-host>svg{color:var(--rw-settings-accent);background:var(--rw-settings-current)}
.dsh-rw-settings-host-name{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:10px}
.dsh-rw-settings-host-flags>span+span{padding-left:6px;border-left:1px solid var(--rw-settings-rule);line-height:1.1}
.dsh-rw-settings-host .dsh-rw-settings-identity>code{opacity:1}
.dsh-rw-settings-host-actions .dsh-rw-settings-probe{background:var(--rw-settings-subtle);padding:4px;white-space:normal;overflow-wrap:anywhere;font-size:11.5px}
.dsh-rw-settings-host-actions .dsh-rw-action{color:var(--rw-settings-secondary)}
.dsh-rw-settings-editor-heading>div{max-width:100%;overflow-wrap:anywhere}
[data-rw-settings] .dsh-rw-settings-editor-heading>button{opacity:1;color:var(--rw-settings-accent)!important;font-size:12px}
[data-rw-settings] .dsh-rw-settings-editor-actions{top:44px;flex-wrap:wrap}
[data-rw-settings] .dsh-rw-settings-tools{gap:0}
.dsh-rw-settings-tools>div{min-width:0;padding:12px 0}
.dsh-rw-settings-tools>div:first-child{padding-top:0}
.dsh-rw-settings-tools>div+div{border-top:1px solid var(--rw-settings-rule)}
.dsh-rw-settings-tools .dsh-rw-disclosure-row{min-height:30px;gap:9px}
.dsh-rw-settings-tools .dsh-rw-disclosure-row[aria-expanded=true],.dsh-rw-settings-tools .dsh-rw-disclosure-row[aria-expanded=true] .dsh-rw-disclosure-icon{color:var(--rw-settings-accent)}
.dsh-rw-settings-tools .dsh-rw-disclosure-label{white-space:normal;overflow-wrap:anywhere}
.dsh-rw-settings-tools .dsh-rw-disclosure-head .dsh-rw-btn{min-height:28px}
@media(max-width:600px){
  /* New hosts render title, nav, header and scrollable options as siblings. */
  [data-shortcut-modal=settings]:has(>nav+div+div [data-rw-settings])>nav+div {
    position:absolute;top:18px;right:14px;display:flex;gap:8px;align-items:center;min-height:30px;padding:0!important;z-index:1
  }
  [data-shortcut-modal=settings]>nav+div+div:has([data-rw-settings]){flex:1;min-height:0;overflow:auto}
  [data-rw-settings] .dsh-rw-settings-tabs{gap:14px}
  .dsh-rw-settings-toolbar button{padding:0 5px}
  [data-rw-settings] .dsh-rw-settings-host-row{grid-template-columns:minmax(0,1fr) 124px;column-gap:6px!important}
  [data-rw-settings] .dsh-rw-settings-host-actions{width:124px;grid-template-columns:minmax(0,1fr) 28px;gap:4px}
  .dsh-rw-settings-host{gap:7px}
  .dsh-rw-settings-host>svg{padding:5px}
}
@media(max-width:375px){
  .dsh-rw-settings-host>svg,.dsh-rw-settings-toolbar button>svg{display:none}
}
`,
        ].join('')
    function ensureChromeCss() {
      try {
        if (typeof document === 'undefined' || !document.head || typeof document.getElementById !== 'function') return
        const existing = document.getElementById(CHROME_CSS_ID)
        const el = existing || document.createElement('style')
        // A hot upgrade keeps document.head. Refresh the legacy node in place,
        // and avoid rewriting the sheet on unchanged component mounts.
        if (el.textContent !== CHROME_CSS_TEXT) el.textContent = CHROME_CSS_TEXT
        if (!existing) { el.id = CHROME_CSS_ID; document.head.appendChild(el) }
      } catch { /* vm tests / no DOM */ }
    }
    /**
     * Issue #52 — a backdrop may close its dialog only when the PRESS began on
     * the backdrop itself.
     *
     * `click` is dispatched on the nearest common ancestor of the mousedown and
     * mouseup targets. A gesture that pressed an element INSIDE the panel and
     * released on the backdrop — because the panel re-laid-out mid-gesture (the
     * remote autocomplete list used to sit in document flow, so expanding it
     * pushed a centred panel's edges out from under the pointer) — is therefore
     * reported as a click ON THE BACKDROP, and a bare `onClick` closed the whole
     * dialog. Selecting a suggestion kicked the user out of the picker.
     *
     * Guarding on the press origin keeps "click outside to dismiss" while a
     * drag that merely ENDS outside can no longer dismiss anything. The panel's
     * own `stopPropagation` stays as a second line of defence.
     *
     * @returns {{onMouseDown: Function, onClick: (e: object) => boolean}} props to
     *   spread on the backdrop; `onClick` reports whether the press started there.
     */
    function useBackdropGuard() {
      const pressedOnBackdrop = React.useRef(false)
      return {
        onMouseDown: (e) => { pressedOnBackdrop.current = e.target === e.currentTarget },
        onClick: (e) => {
          const startedOnBackdrop = pressedOnBackdrop.current
          pressedOnBackdrop.current = false
          return startedOnBackdrop && e.target === e.currentTarget
        },
      }
    }

    function PromptDialog(props) {
      const { title, initial, placeholder, onSubmit, onCancel } = props
      const backdrop = useBackdropGuard()
      const [val, setVal] = React.useState(initial || '')
      const submit = () => { const t = val.trim(); if (t) onSubmit(t) }
      React.useEffect(() => {
        // Only register document-level Escape/Enter on the fallback path (no host
        // Modal): when Modal is present it already owns Escape (onClose) and Enter
        // (onKeyDownCapture), so a second document listener double-fired submit()
        // and submitted prematurely during IME composition (issue #531).
        if (Modal) return undefined
        try {
          if (typeof document === 'undefined') return undefined
          const onKey = (e) => {
            if (e.defaultPrevented || e.isComposing) return
            if (e.key === 'Escape') { e.preventDefault(); onCancel() }
            if (e.key === 'Enter' && !e.target?.closest?.('button')) { e.preventDefault(); submit() }
          }
          document.addEventListener('keydown', onKey)
          return () => document.removeEventListener('keydown', onKey)
        } catch { return undefined }
      }, [val, onSubmit, onCancel])
      // Host Modal when available: portal + focus trap + autofocus + restore +
      // IME-composition guard come from its useModalLayer.
      if (Modal) {
        return React.createElement(Modal, {
          open: true,
          onClose: onCancel,
          title,
          closeLabel: tr('picker.close'),
          onKeyDownCapture: (e) => {
            if (e.key === 'Enter' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229 && !e.defaultPrevented && !e.target?.closest?.('button')) {
              e.preventDefault(); e.stopPropagation(); submit()
            }
          },
        },
          React.createElement('input', { autoFocus: true, 'data-modal-autofocus': true, value: val, onChange: (e) => setVal(e.target.value), placeholder: placeholder || '', className: 'dsh-rw-input', style: inputS }),
          React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: onCancel }, tr('file.cancel')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, onClick: submit, disabled: !val.trim() }, tr('common.confirm')),
          ),
        )
      }
      return React.createElement('div', {
        style: { position: 'fixed', inset: 0, zIndex: 1000000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: backdrop.onMouseDown,
        // Issue #52: only a press that STARTED here may dismiss (a gesture that
        // began inside the panel and ended on the backdrop must not).
        onClick: (e) => { if (backdrop.onClick(e)) onCancel() },
      },
        React.createElement('div', {
          className: 'dsh-rw-modal-panel',
          style: { background: v('--dsw-alias-bg-layer-2', '#1e1e1e'), border: '1px solid ' + T.borderStrong, borderRadius: 10, padding: 14, width: 'min(420px, 92vw)', display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 12px 40px rgba(0,0,0,0.4)' },
          onClick: (e) => e.stopPropagation(),
        },
          React.createElement('div', { style: { fontSize: 13, fontWeight: 600, color: T.label } }, title),
          React.createElement('input', { autoFocus: true, value: val, onChange: (e) => setVal(e.target.value), placeholder: placeholder || '', className: 'dsh-rw-input', style: inputS }),
          React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: onCancel }, tr('file.cancel')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, onClick: () => { const t = val.trim(); if (t) onSubmit(t) }, disabled: !val.trim() }, tr('common.confirm')),
          ),
        ),
      )
    }

    /**
     * Themed confirm dialog. Uses the host Modal when the build ships one
     * (always portaled, focus trap, autofocus, focus restore, Escape, IME
     * guard); otherwise our own press-guarded portalized overlay. Either way it
     * replaces `window.confirm`, which is visually alien and may be suppressed
     * by embedders. Safe for Mask adoption here because the content never
     * re-lays-out mid-gesture (no autocomplete list — that is why the DIRECTORY
     * picker keeps its custom guarded overlay).
     */
    function ConfirmDialog(props) {
      const { message, onAnswer } = props
      const cancelBtn = React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => onAnswer(false) }, tr('file.cancel'))
      const okBtn = React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, 'data-modal-autofocus': true, onClick: () => onAnswer(true) }, tr('common.confirm'))
      if (Modal) {
        return React.createElement(Modal, {
          open: true,
          onClose: () => onAnswer(false),
          title: tr('confirm.title'),
          closeLabel: tr('picker.close'),
        },
          React.createElement('div', { style: { fontSize: 13, color: T.label, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxWidth: 'min(460px, 86vw)' } }, message),
          React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 } }, cancelBtn, okBtn),
        )
      }
      const backdrop = useBackdropGuard()
      return portalize(React.createElement('div', {
        style: { position: 'fixed', inset: 0, zIndex: 1000001, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: backdrop.onMouseDown,
        onClick: (e) => { if (backdrop.onClick(e)) onAnswer(false) },
      },
        React.createElement('div', { style: { background: v('--dsw-alias-bg-layer-1', '#18181b'), color: T.label, border: '1px solid ' + T.borderStrong, borderRadius: 12, boxShadow: '0 12px 48px rgba(0,0,0,0.5)', padding: 16, maxWidth: 'min(460px, 86vw)' }, onClick: (e) => e.stopPropagation() },
          React.createElement('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 10 } }, tr('confirm.title')),
          React.createElement('div', { style: { fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, message),
          React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 } }, cancelBtn, okBtn),
        ),
      ))
    }

    /** Promise-style confirm: `if (!(await confirm.ask(msg))) return`. Render
     * `confirm.node` anywhere in the component's tree. */
    function useConfirm() {
      const [req, setReq] = React.useState(null)
      const ask = React.useCallback((message) => new Promise((resolve) => setReq({ message, resolve })), [])
      const node = req
        ? React.createElement(ConfirmDialog, {
          message: req.message,
          onAnswer: (ok) => { setReq(null); req.resolve(ok) },
        })
        : null
      return { ask, node }
    }

    function humanSize(n) {
      if (n == null) return ''
      if (n < 1024) return n + ' B'
      const units = ['KB', 'MB', 'GB', 'TB']
      let i = -1
      let v = n
      while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
      return v.toFixed(v >= 100 ? 0 : 1) + ' ' + units[i]
    }
    function fmtTime(ts) {
      if (!ts) return ''
      const d = new Date(ts * 1000)
      const pad = (x) => String(x).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    // Audit lines arrive with a leading UTC ISO stamp (the on-disk format stays
    // UTC — sortable and machine-comparable across timezones). Render it in the
    // user's LOCAL timezone like the file browser's mtime (fmtTime above), so
    // "when did that command run" needs no mental +N conversion. Seconds are
    // kept: command ordering inside a minute matters for audit reading.
    // Unparseable lines render unchanged (issue #124).
    function fmtAuditLine(line) {
      return String(line).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z/, (iso) => {
        const d = new Date(iso)
        if (isNaN(d.getTime())) return iso
        const pad = (x) => String(x).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      })
    }

    // Write text to the clipboard. Order: the host primitive (its behavior is
    // the reference), then the async Clipboard API (works on http://127.0.0.1
    // secure contexts), then the legacy execCommand('copy') path.
    function copyToClipboard(text) {
      if (writeClipboardFn) {
        try { return Promise.resolve(writeClipboardFn(String(text))).then(() => true).catch(() => false) } catch { /* fall through to the manual paths */ }
      }
      if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text).then(() => true).catch(() => false)
      }
      try {
        const ta = document.createElement('textarea')
        ta.value = String(text)
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.focus()
        ta.select()
        const ok = document.execCommand('copy')
        ta.remove()
        return Promise.resolve(ok)
      } catch (e) {
        return Promise.resolve(false)
      }
    }

    let SESSIONS = null // optional sessions service, tracked by ctx.inject in apply()
    let UI_WORKSPACE = null
    let WEB_TERMINALS = null
    let SIDEBAR_RIGHT = null // optional native right-column controller (ctx.sidebarRight)
    // Which world currently owns the remote-explorer presentation: set by the
    // guide-card handshake in registerNativeSidebar (better-sidebar arrival
    // moves the card there; its departure brings it back).
    let explorerOwnedByBs = false
    // Sessions whose native explorer tab we already auto-opened. Per-session,
    // never persisted: a user who closed the tab keeps it closed for the
    // session, but tomorrow's visit opens it again (same rule as the
    // better-sidebar world's autoOpenedFor).
    const autoOpenedNative = new Set()

    // ── Settings → 远程工作区 (machine registry + forwards + audit) ──────────
    let settingsEditorDraft = null
    let settingsSshDraft = null
    let nativeSettingsIcon = false
    // DSH 0.2.1 does not declare the icon seat. Keep React's nav structure
    // intact and apply a scoped visual fallback to this plugin's label only.
    function legacySettingsIcon() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function' || !document.body || typeof document.querySelectorAll !== 'function') return
      const marked = new Set()
      const sync = () => {
        if (nativeSettingsIcon) {
          for (const button of marked) button.removeAttribute('data-rw-settings-legacy-icon')
          marked.clear()
          observer.disconnect()
          return
        }
        // Issue #580: opening and closing the settings page replaces its nav
        // buttons; a button React unmounted can never match again, so keeping
        // it in the set only grew it (one detached node per cycle) until the
        // listener was disposed.
        for (const button of marked) if (!button.isConnected) marked.delete(button)
        for (const button of document.querySelectorAll('[role="dialog"] nav button')) {
          if (button.textContent.trim() !== tr('settings.pageTitle') || !button.querySelector('svg')) continue
          button.setAttribute('data-rw-settings-legacy-icon', 'true'); marked.add(button)
        }
      }
      const observer = new MutationObserver(sync)
      if (!nativeSettingsIcon) observer.observe(document.body, { childList: true, subtree: true })
      sync()
      return () => { observer.disconnect(); for (const button of marked) button.removeAttribute('data-rw-settings-legacy-icon') }
    }
    // dsh-remote-fix4: identity, not alias, is what a probe may dial once, and
    // what a list row may show once. `dogyun`, `dg` and `dogyun.up2mountain.top`
    // are one machine; showing or probing them three times was how the same
    // server came out green, red and green in one sweep.
    const identityKeyOf = (host, port, username) => String(host || '').trim().toLowerCase() + '|' + (Number(port) || 22) + '|' + String(username || '').trim()
    /** Resolved identity of a ~/.ssh/config entry — the alias is only a name. */
    const hostIdentityKey = (h) => identityKeyOf(h && (h.hostName || h.alias || h.host), h && h.port, h && h.user)
    /** A discovered alias may share a probe only when its effective SSH
     * connection settings match, not merely when HostName/User/Port match. */
    const discoveredConfigKey = (h) => JSON.stringify([hostIdentityKey(h), String((h && h.identityFile) || ''), String((h && h.proxyJump) || ''), String((h && h.proxyCommand) || '')])
    /** Effective SSH settings of a saved alias, in the same key shape as a
     * discovered entry. Missing metadata never becomes an endpoint fallback. */
    const machineConfigKey = (m) => {
      const r = m && m.sshConfigResolved
      if (!r || !r.matched) return ''
      return discoveredConfigKey({ hostName: r.host, port: r.port, user: r.username,
        identityFile: r.identityFile, proxyJump: r.proxyJump, proxyCommand: r.proxyCommand })
    }
    /** Git-only hosts: SSH works, but there is no shell and no workspace. */
    const isGitHost = (value) => /(^|\.)github\.com$/i.test(String(value || '').trim())
    // Saved GitHub rows remain manageable, but a known shell-less endpoint is
    // not probed as if it were a remote workspace host.
    const shouldProbeMachine = (m) => !isGitHost(m && m.host) && !isGitHost(m && m.sshConfigResolved && m.sshConfigResolved.host)
    /**
     * One entry per resolved identity, preferring the block's canonical name
     * (the alias that equals HostName) over a short alias.
     */
    function dedupeHostEntries(hosts) {
      const byIdentity = new Map()
      for (const host of hosts || []) {
        const name = String((host && (host.alias || host.host)) || '')
        if (isGitHost(name) || isGitHost(host && host.hostName) || isGitHost(host && host.host)) continue
        const key = discoveredConfigKey(host)
        const current = byIdentity.get(key)
        if (!current) { byIdentity.set(key, host); continue }
        const currentName = String(current.alias || current.host || '')
        const canonical = String((host && host.hostName) || '')
        if (currentName !== String(current.hostName || '') && name === canonical) byIdentity.set(key, host)
      }
      return [...byIdentity.values()]
    }

    /** Saved records keep their own management and probe identity. Only a
     * resolved SSH identity or an exact alias may suppress a discovered row. */
    function savedSshIdentitySets(machines) {
      const resolvedIdentities = new Set(), aliases = new Set()
      for (const m of machines || []) {
        if (m && m.sshConfigResolved && m.sshConfigResolved.matched) resolvedIdentities.add(machineConfigKey(m))
        if (m && m.useSshConfig && m.host) aliases.add(String(m.host))
      }
      return { resolvedIdentities, aliases }
    }
    function dedupeDiscoveredForSaved(hosts, machines) {
      const { resolvedIdentities, aliases } = savedSshIdentitySets(machines)
      const suppressed = new Set(resolvedIdentities)
      // Resolve an exact saved alias through the discovered config itself. This
      // suppresses the whole alias group before canonical-name selection, so a
      // saved short alias cannot reappear under its full HostName sibling.
      for (const h of hosts || []) {
        const alias = String((h && (h.alias || h.host)) || '')
        if (aliases.has(alias)) suppressed.add(discoveredConfigKey(h))
      }
      return dedupeHostEntries(hosts).filter((h) => !suppressed.has(discoveredConfigKey(h)))
    }

    const IconClose = (size = 13) => React.createElement('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', style: { flexShrink: 0 },
    },
      React.createElement('path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }))
    const IconEyeOff = (size = 13) => React.createElement('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flexShrink: 0 },
    },
      React.createElement('path', { d: 'M2.2 2.2l11.6 11.6' }),
      React.createElement('path', { d: 'M6.6 6.7a2 2 0 0 0 2.7 2.7' }),
      React.createElement('path', { d: 'M9.8 11.6A6.8 6.8 0 0 1 8 11.9c-3.2 0-5.4-2.4-6.3-3.9a9.5 9.5 0 0 1 2.4-2.6' }),
      React.createElement('path', { d: 'M6.4 4.2A6.6 6.6 0 0 1 8 4.1c3.2 0 5.4 2.4 6.3 3.9a9.7 9.7 0 0 1-1.6 2' }))
    const IconEye = (size = 13) => React.createElement('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flexShrink: 0 },
    },
      React.createElement('path', { d: 'M1.7 8C2.6 6.5 4.8 4.1 8 4.1s5.4 2.4 6.3 3.9C13.4 9.5 11.2 11.9 8 11.9S2.6 9.5 1.7 8Z' }),
      React.createElement('circle', { cx: 8, cy: 8, r: 2 }))
    // dsh-remote-fix4: the old discoveredProbeTargets() built one probe target
    // per ~/.ssh/config alias and only filtered exact-name duplicates. The sweep
    // now derives its targets from the deduped lists inside each component, so
    // keeping a second, differently-deduped builder here would invite the two to
    // drift apart.
    function RemoteWorkspacePage() {
      const settingsId = React.useId()
      const [settingsTab, setSettingsTab] = React.useState('hosts')
      const [settingsMenu, setSettingsMenu] = React.useState(null)
      const [sshEditor, setSshEditor] = React.useState(() => settingsSshDraft)
      const [sshEditorBusy, setSshEditorBusy] = React.useState(false)
      const sshEditorDirty = !!sshEditor && sshEditor.text !== sshEditor.baseline
      React.useEffect(() => { settingsSshDraft = sshEditorDirty ? sshEditor : null }, [sshEditor, sshEditorDirty])
      React.useEffect(() => { if (sshEditor) document.getElementById(settingsId + '-ssh-text')?.focus?.() }, [!!sshEditor])
      const settingsLabels = { hosts: 'settings.category.hosts', tools: 'settings.category.tools', preferences: 'settings.category.preferences' }
      const formBaseline = React.useRef(settingsEditorDraft?.baseline || null)
      const probeRevision = React.useRef(0)
      const [machines, setMachines] = React.useState([])
      // Which machine the pool is on: the forwards form defaults its host select
      // to it, marks it as 当前, and uses it to tell the user when a newly added
      // forward belongs to a different host.
      const [currentId, setCurrentId] = React.useState('')
      const [currentBusy, setCurrentBusy] = React.useState('')
      const [hostsLoaded, setHostsLoaded] = React.useState(false)
      const [defaultBackend, setDefaultBackend] = React.useState('native')
      // The machine editor also serves NEW records (adopting a ~/.ssh/config
      // host or a manual machine), so it cannot be keyed on `form.id`.
      const [formOpen, setFormOpen] = React.useState(() => !!settingsEditorDraft)
      const [form, setForm] = React.useState(() => settingsEditorDraft?.form || {
        name: '', host: '', port: '22', username: 'root', password: '', privateKeyPath: '',
        passphrase: '', workspace: '', hostKeyMode: '', useAgent: false, keyboardInteractive: false,
        encryptPassword: false, proxyHost: '', proxyPort: '22', proxyUser: '', proxyPassword: '', proxyKey: '', id: '',
        // Issue #38: alias mode — `host` is a ~/.ssh/config Host name and the
        // resolved values are never copied into the registry.
        useSshConfig: false,
        // Secrets never come back from the host (it strips them), so the form
        // tracks only WHETHER one is saved: the boxes then show
        // "••••••••（已保存）" instead of looking empty, which is the difference
        // between "the plugin remembered my password" and "the plugin lost it".
        passwordSet: false, passphraseSet: false, proxyPasswordSet: false,
      })
      React.useEffect(() => { if (formOpen) document.getElementById(settingsId + '-field-n')?.focus?.() }, [formOpen])
      const formDirty = formOpen && formBaseline.current !== null && JSON.stringify(form) !== formBaseline.current
      React.useEffect(() => {
        settingsEditorDraft = formDirty ? { form, baseline: formBaseline.current } : null
      }, [form, formDirty])
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(() => settingsEditorDraft ? tr('settings.draftRestored') : '')
      const [err, setErr] = React.useState('')
      const [tst, setTst] = React.useState('') // idle | testing | ok | failing
      const [forwards, setForwards] = React.useState([])
      const [fwdForm, setFwdForm] = React.useState({ listenPort: '', targetHost: '127.0.0.1', targetPort: '', direction: 'local', autoStart: false, machineId: '' })
      // Which saved definition the form is editing ('' = the form adds a new one).
      const [fwdEditId, setFwdEditId] = React.useState('')
      const [auditLines, setAuditLines] = React.useState([])
      // The audit LOG FILE on the host machine: its path plus the outcome of the last
      // 打开/显示 attempt. The browser cannot open a file that lives on the host, so
      // the host opens it and reports how it went.
      const [auditFile, setAuditFile] = React.useState('')
      const [auditMsg, setAuditMsg] = React.useState('')
      const [advOpen, setAdvOpen] = React.useState(false) // 高级配置折叠
      // Collapsed by default: the forwards panel sits BELOW the host list and used to
      // push the update/audit cards far down the page for a feature most sessions
      // never touch.
      const [fwdOpen, setFwdOpen] = React.useState(false)
      // id → true while a start/stop request is in flight; the row shows a
      // pending label and cannot be clicked twice (a second click used to race
      // the first one for the same listen port).
      const [fwdBusy, setFwdBusy] = React.useState({})
      // First-time explanation for 自动重连. `fwdNotice.target` is either
      // {kind:'row', id} or {kind:'form'} (the add-forward form's checkbox).
      const [fwdNotice, setFwdNotice] = React.useState(null)
      const [fwdNoticeDontShow, setFwdNoticeDontShow] = React.useState(false)
      const [auditOpen, setAuditOpen] = React.useState(false)
      const [raOpen, setRaOpen] = React.useState(false)
      const [raDrivers, setRaDrivers] = React.useState([])
      const [raSelected, setRaSelected] = React.useState(['dsh-headless'])
      const [raMachineId, setRaMachineId] = React.useState('')
      const [raBusy, setRaBusy] = React.useState(false)
      const [raResults, setRaResults] = React.useState([])
      const [raErr, setRaErr] = React.useState('')
      const [raTasksOpen, setRaTasksOpen] = React.useState(false)
      const [raInbox, setRaInbox] = React.useState([])
      const [raPlans, setRaPlans] = React.useState([])
      const [raTasksBusy, setRaTasksBusy] = React.useState(false)
      const loadRemoteTasks = () => {
        setRaTasksBusy(true)
        return Promise.all([
          api('GET', '/dsh-remote/remote-agents?action=inbox').catch(() => ({ items: [] })),
          api('GET', '/dsh-remote/remote-agents?action=plans&includeUnclaimed=1').catch(() => ({ plans: [] })),
        ]).then(([inb, pl]) => {
          setRaInbox(Array.isArray(inb && inb.items) ? inb.items : [])
          setRaPlans(Array.isArray(pl && pl.plans) ? pl.plans : [])
        }).finally(() => setRaTasksBusy(false))
      }
      const openRaTasksSection = (v) => { setRaTasksOpen(v); if (v) loadRemoteTasks() }
      const loadRemoteAgentDrivers = () => api('GET', '/dsh-remote/remote-agents')
        .then((r) => {
          if (!r || !Array.isArray(r.drivers)) return
          setRaDrivers(r.drivers)
          setRaSelected((prev) => {
            if (prev.length > 0) return prev
            const defaults = r.drivers.filter((d) => d.defaultSelected).map((d) => d.id)
            return defaults.length > 0 ? defaults : ['dsh-headless']
          })
        })
        .catch(() => {})
      const openRaSection = (v) => {
        setRaOpen(v)
        if (v) {
          loadRemoteAgentDrivers()
          if (!raMachineId && (currentId || (machines[0] && machines[0].id))) {
            setRaMachineId(currentId || machines[0].id)
          }
        }
      }
      const toggleRaDriver = (id, checked) => {
        setRaSelected((prev) => {
          if (checked) return prev.includes(id) ? prev : [...prev, id]
          return prev.filter((x) => x !== id)
        })
      }
      const runRaInstall = async (probeOnly) => {
        const targetId = raMachineId || currentId || (machines[0] && machines[0].id) || ''
        if (!targetId) { setRaErr(tr('settings.remoteAgentsEmpty')); return }
        const chosen = raSelected.length > 0 ? raSelected : ['dsh-headless']
        setRaBusy(true); setRaErr('')
        try {
          const r = await api('POST', '/dsh-remote/remote-agents', {
            action: 'install',
            machineId: targetId,
            drivers: chosen,
            probeOnly: !!probeOnly,
          })
          setRaResults(Array.isArray(r && r.results) ? r.results : [])
          if (r && r.ok === false && (!r.results || !r.results.length)) setRaErr(String(r.error || 'failed'))
        } catch (e) {
          setRaErr(String((e && e.message) || e))
        } finally {
          setRaBusy(false)
        }
      }
      // Issue #96: workspace cleanup on Web/Desktop (the TUI's machine-menu
      // cleanup page has an in-process API; here it is these two routes).
      const [cleanupOpen, setCleanupOpen] = React.useState(false)
      const [cleanupRows, setCleanupRows] = React.useState([])
      const [cleanupBusy, setCleanupBusy] = React.useState('')
      const [cleanupMsg, setCleanupMsg] = React.useState('')
      const loadCleanup = () => api('GET', '/dsh-remote/workspace-mirrors')
        .then((r) => { if (r && r.ok) setCleanupRows(r.mirrors || []) })
        .catch(() => {})
      // Opening the section loads the list: a wrapped setter, not an effect —
      // the effect would refire on every cleanupOpen-keyed re-render.
      const openCleanupSection = (v) => { setCleanupOpen(v); if (v) loadCleanup() }
      const cleanupAct = async (row, mode) => {
        const label = row.remotePath || row.localMirror
        if (mode === 'all' && !(await confirmUi.ask(tr('settings.cleanupConfirmAll', { path: label })))) return
        if (mode === 'sessions' && !(await confirmUi.ask(tr('settings.cleanupConfirmSessions', { path: label })))) return
        setCleanupBusy(row.localMirror + ':' + mode)
        setCleanupMsg('')
        try {
          const r = await api('POST', '/dsh-remote/workspace-cleanup', { localMirror: row.localMirror, mode })
          if (r && r.ok) { setCleanupMsg(tr('settings.cleanupDone')); await loadCleanup() }
          else setCleanupMsg(tr('settings.cleanupFailed', { msg: (r && r.error) || 'unknown' }))
        } catch (e) {
          // api() throws with the host's user-facing message (incl. WORKSPACE_BUSY).
          setCleanupMsg(tr('settings.cleanupFailed', { msg: String((e && e.message) || e) }))
        }
        setCleanupBusy('')
      }
      // Issue #46: attach a REMOTE machine's DSH Web UI as a local page. One
      // session per machine; `webAttach` holds the machineId currently opening.
      const [webAttaches, setWebAttaches] = React.useState([])
      const [webAttachMachine, setWebAttachMachine] = React.useState('')
      const [webAttachOpen, setWebAttachOpen] = React.useState(false)
      const [webAttachBusy, setWebAttachBusy] = React.useState('')
      const [webAttachErr, setWebAttachErr] = React.useState('')
      const [webAttachExisting, setWebAttachExisting] = React.useState('')
      // Hosts from SSH configuration and their independent connectivity checks.
      const [sshHosts, setSshHosts] = React.useState(null) // null = not loaded yet
      const [ignoredSshHosts, setIgnoredSshHosts] = React.useState([])
      const [hiddenAliases, setHiddenAliases] = React.useState([])
      const [hiddenOpen, setHiddenOpen] = React.useState(false)
      const [hideBusy, setHideBusy] = React.useState('')
      const [sshFile, setSshFile] = React.useState('')
      const [sshError, setSshError] = React.useState('')
      const [rowState, setRowState] = React.useState({}) // key → { ok, text }
      const [hostFilter, setHostFilter] = React.useState('')
      React.useEffect(() => { ensureChromeCss() }, [])

      /** Load the ~/.ssh/config host list (cheap: the host reads a local file).
       *
       * A FAILED request must not look like "your ~/.ssh/config has no hosts": the
       * old catch swallowed it and set an empty list, so a 401/500 (or a host half
       * that predates this route) rendered 没在 … 里找到主机 — sending the user to
       * edit a file that was perfectly fine. The failure is surfaced instead. */
      const loadSshHosts = () => {
        setSshError('')
        return api('GET', '/dsh-remote/ssh-config')
          .then((r) => {
            setSshHosts(Array.isArray(r && r.entries) ? r.entries : [])
            setIgnoredSshHosts(Array.isArray(r && r.ignoredEntries) ? r.ignoredEntries : [])
            setSshFile(String((r && r.file) || ''))
          })
          .catch((e) => {
            setSshHosts([])
            setIgnoredSshHosts([])
            setSshError(String((e && e.message) || e || 'unknown error'))
          })
      }
      React.useEffect(() => { loadSshHosts() }, [])

      // Edit the host's fixed SSH config inside settings. OS launch success is
      // not evidence that an editor appeared on the browser user's computer.
      const openSshConfig = async () => {
        if (sshEditorBusy) return
        if (sshEditorDirty && !(await confirmUi.ask(tr('settings.discardSshChanges')))) return
        setSshEditorBusy(true); setErr(''); setMsg('')
        try {
          const result = await api('POST', '/dsh-remote/ssh-config', { action: 'read' })
          if (!result?.ok || typeof result.text !== 'string' || !result.revision) throw new Error(tr('settings.sshEditorUnavailable'))
          setSshEditor({ file: result.file, text: result.text, baseline: result.text, revision: result.revision })
        } catch (error) { setErr(tr('settings.sshConfigReadFailed', { msg: /action must.*open.*reveal/i.test(String(error.message || error)) ? tr('settings.sshEditorUnavailable') : String(error.message || error) })) }
        finally { setSshEditorBusy(false) }
      }
      const closeSshConfig = async () => {
        if (sshEditorBusy || sshEditorDirty && !(await confirmUi.ask(tr('settings.discardSshChanges')))) return
        settingsSshDraft = null; setSshEditor(null); setErr(''); setMsg('')
      }
      const saveSshConfig = async () => {
        if (!sshEditor || !sshEditorDirty || sshEditorBusy) return
        setSshEditorBusy(true); setErr(''); setMsg('')
        try {
          const { status, data } = await apiRaw('POST', '/dsh-remote/ssh-config', { action: 'save', text: sshEditor.text, revision: sshEditor.revision })
          if (status === 409) { setErr(tr('settings.sshConfigConflict')); return }
          if (status >= 400 || !data?.ok || typeof data.text !== 'string' || !data.revision) throw new Error(data?.error || tr('settings.sshEditorUnavailable'))
          settingsSshDraft = null
          setSshEditor({ file: data.file, text: data.text, baseline: data.text, revision: data.revision })
          setMsg(tr('settings.sshConfigSaved'))
          refreshHosts()
        } catch (error) { setErr(tr('settings.sshConfigSaveFailed', { msg: String(error.message || error) })) }
        finally { setSshEditorBusy(false) }
      }

      const setRow = (key, next) => setRowState((prev) => ({ ...prev, [key]: next }))

      const testConn = () => {
        if (!form.host.trim() || tst === 'testing') return
        const revision = ++probeRevision.current
        setTst('testing'); setErr(''); setMsg('')
        api('POST', '/dsh-remote/test-connect', {
          // `id` lets the host resolve THIS machine's saved credential: the form
          // cannot send the password back (the host strips secrets), so without
          // it "编辑一台连得上的机器 → 测试连接" always failed with
          // 「缺少凭据」 even though connecting worked.
          id: form.id || undefined,
          host: form.host, port: Number(form.port) || 22, username: form.username || 'root',
          password: form.password, privateKeyPath: form.privateKeyPath, passphrase: form.passphrase,
          useSshConfig: !!form.useSshConfig,
          // Auth METHOD flags: a probe that ignores them tests a different
          // authentication than the machine will use.
          useAgent: !!form.useAgent,
          keyboardInteractive: !!form.keyboardInteractive,
          hostKeyMode: form.hostKeyMode || undefined,
          sshBinary: form.sshBinary || undefined,
          // Issue #51: the probe must exercise the SAME backend the machine will
          // use — a host reachable only via GSSAPI fails the native probe.
          backend: form.backend || 'native',
          // #575: an EMPTY jump-host box posts an explicit null (= "remove the
          // jump host"). `undefined` drops the key from the JSON body, which the
          // host reads as "the form said nothing" and answers with the SAVED jump
          // host — so removing a bastion could never be tested.
          proxy: form.proxyHost ? { host: form.proxyHost, port: Number(form.proxyPort) || 22, username: form.proxyUser || '', password: form.proxyPassword || '', privateKeyPath: form.proxyKey || '' } : null,
        })
          .then((r) => {
            if (revision !== probeRevision.current) return
            if (r && r.ok) {
              const shellTag = r.platform === 'windows' ? (r.gitBash ? tr('settings.shellWin') : tr('settings.shellWinNoGit')) : (r.platform === 'posix' ? tr('settings.shellPosix') : '')
              setTst('ok'); setMsg(r.latencyMs != null ? tr('settings.connOkWith', { user: r.user, host: r.host, latency: r.latencyMs, shell: shellTag }) : tr('settings.connOk'))
              // Say WHEN the probe used the saved credential: an empty password
              // box next to "连接成功" is otherwise indistinguishable from magic.
              if (r.usedSavedCredential) setMsg((m) => m + ' ' + tr('settings.testUsedSaved'))
              // Issue #38: show where an alias resolved to (and what could not
              // be honoured), instead of leaving the user guessing.
              if (r.alias) {
                setMsg((m) => m + ' ' + tr('settings.sshResolvedTo', { user: r.alias.user || '?', host: r.alias.host, port: r.alias.port }))
                if (r.alias.warnings && r.alias.warnings.length) setErr(tr('settings.sshResolvedWarn', { msg: r.alias.warnings.join(' ') }))
              }
              refresh()
            }
            else { setTst('failing'); setErr((r && r.error) || tr('settings.connFail')) }
          })
          .catch((e) => { if (revision !== probeRevision.current) return; setTst('failing'); setErr(String((e && e.message) || e)) })
      }

      const refresh = () => api('GET', '/dsh-remote/machines').then((r) => {
        setDefaultBackend(r.defaultBackend === 'openssh' ? 'openssh' : 'native')
        setMachines(r.machines || []); setCurrentId(String((r && r.currentId) || '')); setHostsLoaded(true)
        setHiddenAliases(Array.isArray(r && r.hiddenAliases) ? r.hiddenAliases : [])
      })
      const setHostHidden = async ({ id, alias, hidden, label }) => {
        const key = id ? 'machine:' + id : 'ssh:' + alias
        if (hideBusy) return
        setHideBusy(key); setErr(''); setMsg('')
        try {
          const r = await api('POST', '/dsh-remote/machines', { action: 'set-hidden', hidden: !!hidden, ...(id ? { id } : { alias }) })
          if (r && Array.isArray(r.machines)) setMachines(r.machines)
          if (r && Array.isArray(r.hiddenAliases)) setHiddenAliases(r.hiddenAliases)
          setMsg(tr(hidden ? 'settings.hostHidden' : 'settings.hostShown', { name: label || alias || id }))
        } catch (e) { setErr(String((e && e.message) || e)) }
        finally { setHideBusy('') }
      }
      React.useEffect(() => { refresh().catch(error => setErr(String(error.message || error))) }, [])

      // Issue #73 follow-up: the settings page must notice changes made ELSEWHERE —
      // an agent calling rw_connect, or another tab switching machines — without the
      // user reloading. A light poll of the registry (a local JSON read) plus a
      // refresh on window focus; the ssh-config list is re-read on focus only, since
      // that one touches the filesystem.
      React.useEffect(() => {
        const poll = () => { refresh().catch(() => {}) }
        const timer = setInterval(poll, 5000)
        const onFocus = () => { poll(); loadSshHosts() }
        try { window.addEventListener('focus', onFocus) } catch { /* headless host */ }
        return () => {
          clearInterval(timer)
          try { window.removeEventListener('focus', onFocus) } catch { /* headless host */ }
        }
      }, [])

      React.useEffect(() => {
        setFwdForm((prev) => {
          if (!machines.length) return prev.machineId ? { ...prev, machineId: '' } : prev
          if (prev.machineId && machines.some((m) => m.id === prev.machineId)) return prev
          const next = machines.some((m) => m.id === currentId) ? currentId : machines[0].id
          return next === prev.machineId ? prev : { ...prev, machineId: next }
        })
      }, [machines, currentId])

      // ── update state ────────────────────────────────────────────────────────
      const [upd, setUpd] = React.useState(null) // { current, latest, updateAvailable, updateMode, updatedMarker }
      const [updBusy, setUpdBusy] = React.useState(false)
      const [updMsg, setUpdMsg] = React.useState('')
      const [habitat, setHabitat] = React.useState(null)
      const [habitatBusy, setHabitatBusy] = React.useState(false)
      const [habitatMsg, setHabitatMsg] = React.useState('')
      // Mirrors the host default (DEFAULT_UPDATE_MODE = 'auto') so the panel
      // does not flash "manual" before the first /update-check answers.
      const [updMode, setUpdMode] = React.useState('auto')
      // Render the local fallback immediately, then reconcile the shared host
      // value. The auto-open paths await the SAME promise, so a slow false never
      // arrives after an eager openTab.
      const [explorerAuto, setExplorerAuto] = React.useState(() => explorerAutoOpenEnabled())
      React.useEffect(() => {
        let cancelled = false
        explorerAutoOpenPreference().then((on) => { if (!cancelled) setExplorerAuto(on) })
        return () => { cancelled = true }
      }, [])
      // Issue #279: the IDE-button visibility is the same kind of preference as
      // the auto-open toggle, so it renders with the same control. Read once per
      // render (it is a hook); both branches of that row reuse this value.
      const ideVisible = useIdeToggleVisible()
      // One applier per toggle, shared by the native-checkbox fallback (event
      // semantics) and the host Switch (bare-boolean callback), so both paths
      // behave identically.
      const applyExplorerAutoOpen = (on) => {
        setExplorerAuto(on)
        void updateExplorerAutoOpenPreference(on)
      }
      const checkUpdate = (quiet) => {
        if (updBusy) return
        setUpdBusy(true); setUpdMsg('')
        api('GET', '/dsh-remote/update-check')
          .then((r) => {
            if (!r) { setUpdMsg(tr('settings.updateFail')); return }
            // 即使 registry 查不到（限流/离线/超时），也先用本地状态填充面板，
            // 否则 latest 永远为 null，界面会一直停在「版本信息加载中…」——
            // 看起来像卡死，而本地版本/更新模式其实都是已知的。
            if (r.ok) { setUpd(r); if (r.updateMode) setUpdMode(r.updateMode) }
            if (r.registryError) {
              // 把真实原因说出来：限流是"稍后自动恢复"，与"网络坏了"处置不同。
              setUpdMsg(tr('settings.updateRegistryError', { msg: r.registryError }))
              return
            }
            if (!r.ok) { setUpdMsg(r.error || tr('settings.updateFail')); return }
            if (!quiet) setUpdMsg(r.updateAvailable ? tr('settings.updateAvailable', { version: r.latest }) : tr('settings.updateLatest', { version: r.current }))
          })
          .catch((e) => setUpdMsg(String((e && e.message) || e)))
          .finally(() => setUpdBusy(false))
      }
      const confirmUi = useConfirm()
      const applyUpdateNow = async () => {
        if (!upd || !upd.latest) return
        if (!(await confirmUi.ask(tr('settings.updateConfirm', { version: upd.latest })))) return
        setUpdBusy(true); setUpdMsg('')
        api('POST', '/dsh-remote/update-apply', { version: upd.latest })
          .then((r) => {
            if (r && r.ok) setUpdMsg(tr(r.reloadScheduled ? 'settings.updateApplied' : 'settings.updateAppliedNoReload', { to: r.to, from: (r.from || '') }))
            else setUpdMsg((r && r.error) || tr('settings.updateFailed'))
            // The host half swaps itself ~300ms after answering, so the panel
            // must not re-check immediately: it would still be talking to the
            // outgoing fiber and report the pre-swap version, i.e. "update
            // available" right after a successful update.
            window.setTimeout(() => checkUpdate(true), 2000)
          })
          .catch((e) => setUpdMsg(tr('settings.updateFailedMsg', { msg: String((e && e.message) || e) })))
          .finally(() => setUpdBusy(false))
      }
      const saveUpdateMode = (mode) => {
        setUpdMode(mode); setUpdMsg(tr('settings.updateModeSet', { mode: mode === 'auto' ? tr('settings.modeAuto') : mode === 'off' ? tr('settings.modeOff') : tr('settings.modeManual') }))
        api('POST', '/dsh-remote/update-mode', { mode }).then((r) => {
          if (!r || !r.ok) throw new Error(r?.error || tr('settings.updateFail'))
        }).catch((e) => { setUpdMode(upd?.updateMode || 'auto'); setUpdMsg(tr('settings.updateModeSaveFail', { msg: String((e && e.message) || e) })) })
      }
      const refreshHabitat = () => {
        api('GET', '/dsh-remote/habitat-status')
          .then((r) => { if (r && r.ok) setHabitat(r) })
          .catch(() => {})
      }
      const installHabitatNow = () => {
        if (habitatBusy) return
        setHabitatBusy(true); setHabitatMsg('')
        api('POST', '/dsh-remote/habitat-install', {})
          .then((r) => {
            if (r && r.ok) {
              setHabitat(r)
              setHabitatMsg('')
            } else {
              if (r) setHabitat(r)
              setHabitatMsg(tr('settings.habitatInstallFail', { msg: (r && r.error) || tr('settings.updateFail') }))
            }
          })
          .catch((e) => setHabitatMsg(tr('settings.habitatInstallFail', { msg: String((e && e.message) || e) })))
          .finally(() => setHabitatBusy(false))
      }
      React.useEffect(() => { checkUpdate(true); refreshHabitat() }, [])
      React.useEffect(() => {
        let disposed = false, pending = false
        const timer = setInterval(() => {
          if (pending) return
          pending = true
          api('GET', '/dsh-remote/update-check?statusOnly=1').then((r) => {
            if (!disposed && r?.ok) { setUpd((old) => ({ ...old, ...r })); setUpdMode(r.updateMode) }
          }).catch(() => {}).finally(() => { pending = false })
        }, 3000)
        return () => { disposed = true; clearInterval(timer) }
      }, [])

      const refreshForwards = () => api('GET', '/dsh-remote/forwards').then((r) => setForwards(r.forwards || [])).catch(() => {})
      React.useEffect(() => { refreshForwards(); api('GET', '/dsh-remote/audit?limit=30').then((r) => setAuditLines(r.lines || [])).catch(() => {}) }, [])

      // ── 远程 DSH 界面（issue #46）─────────────────────────────────────────
      // The remote never opens an inbound port; we SSH out and carry the remote
      // loopback web UI back to a local port. One tunnel per machine.
      //
      // Poll the live tunnels so a reopened window re-attaches to them.
      const refreshWebAttaches = () => api('GET', '/dsh-remote/web-attach')
        .then((r) => { setWebAttaches(r.attaches || []) })
        .catch(() => {})
        .catch(() => {})
      React.useEffect(() => {
        refreshWebAttaches()
        const t = setInterval(() => {
          refreshWebAttaches()
        }, 15000)
        return () => clearInterval(t)
      }, [])
      const webAttachAction = (action, machineId, extra) => {
        setWebAttachBusy(machineId + ':' + action); setWebAttachErr('')
        return api('POST', '/dsh-remote/web-attach', { action, machineId, ...(extra || {}) })
          .then((r) => { refreshWebAttaches(); return r })
          .catch((e) => { setWebAttachErr(String((e && e.message) || e)); return null })
          .then((r) => { setWebAttachBusy(''); return r })
      }

      const setF = (k) => (ev) => { probeRevision.current++; setTst(''); setForm({ ...form, [k]: ev.target.value }) }
      const setV = (k) => (value) => { probeRevision.current++; setTst(''); setForm({ ...form, [k]: value }) }
      const setB = (k) => (checked) => { probeRevision.current++; setTst(''); setForm({ ...form, [k]: checked === true }) }
      // Issue #125: attach rows relay WHY a tunnel is a fresh spawn (or that it
      // reuses the resident instance). Declared as a table so the i18n dead-key
      // guard sees each status string referenced.
      const WEB_ATTACH_DISCOVERY_KEYS = {
        hit: 'settings.webAttachDiscoveryHit',
        miss: 'settings.webAttachDiscoveryMiss',
        timeout: 'settings.webAttachDiscoveryTimeout',
        error: 'settings.webAttachDiscoveryError',
        'probe-failed': 'settings.webAttachDiscoveryProbeFailed',
      }
      const beginEdit = (m) => {
        probeRevision.current++; setTst(''); setErr(''); setMsg(''); setSettingsTab('hosts')
        const next = {
          name: m.name, host: m.host, port: String(m.port || 22), username: m.username || 'root',
          password: '', privateKeyPath: m.privateKeyPath || '', passphrase: '', workspace: m.workspace || '',
          hostKeyMode: m.hostKeyMode || '', useAgent: !!m.useAgent, keyboardInteractive: !!m.keyboardInteractive,
          encryptPassword: !!(m.credentialBackend && m.credentialBackend !== 'plain'),
          proxyHost: (m.proxy && m.proxy.host) || '', proxyPort: String((m.proxy && m.proxy.port) || 22),
          proxyUser: (m.proxy && m.proxy.username) || '', proxyPassword: '', proxyKey: (m.proxy && m.proxy.privateKeyPath) || '',
          // Issue #51: the transport backend is per machine.
          backend: m.backend || defaultBackend, sshBinary: m.sshBinary || '',
          // Issue #206: the per-machine remote shell (Windows remotes).
          shell: m.shell || '',
          // Issue #212: plain-login terminal for PTY-stingy gateways.
          terminalNoCommand: !!m.terminalNoCommand,
          // Issue #54: the per-machine remote-dsh command for Web UI attach.
          webAttachCommand: m.webAttachCommand || '',
          // Issue #125: its resident-instance discover sibling.
          webAttachDiscoverCommand: m.webAttachDiscoverCommand || '',
          id: m.id,
          useSshConfig: !!m.useSshConfig,
          // "which secrets are already saved" — the boxes stay empty on purpose,
          // their placeholders show the dots.
          passwordSet: !!m.passwordSet,
          passphraseSet: !!m.passphraseSet,
          proxyPasswordSet: !!(m.proxy && m.proxy.passwordSet),
        }
        formBaseline.current = JSON.stringify(next)
        setForm(next)
        setFormOpen(true)
        // 编辑时若该机器用了高级配置(私钥/agent/跳板/钥匙串/系统 OpenSSH 后端),自动展开折叠区
        setAdvOpen(!!(m.privateKeyPath || m.useAgent || m.keyboardInteractive || (m.proxy && m.proxy.host) || m.backend === 'openssh' || m.shell || m.webAttachCommand || m.webAttachDiscoverCommand || (m.credentialBackend && m.credentialBackend !== 'plain')))
      }
      const startEdit = (machine) => {
        if (busy) return
        if (formDirty) { confirmUi.ask(tr('settings.discardChanges')).then(ok => { if (ok) beginEdit(machine) }); return }
        beginEdit(machine)
      }
      const closeEditor = async () => {
        if (busy || formDirty && !(await confirmUi.ask(tr('settings.discardChanges')))) return
        probeRevision.current++; settingsEditorDraft = null; formBaseline.current = null
        const focusId = settingsId + '-actions-' + form.id
        clearForm(); setErr(''); setMsg(''); setTst(''); setAdvOpen(false)
        window.setTimeout(() => document.getElementById(focusId)?.focus?.(), 0)
      }
      const clearForm = () => {
        setFormOpen(false)
        setForm({ name: '', host: '', port: '22', username: 'root', password: '', privateKeyPath: '', passphrase: '', workspace: '', hostKeyMode: '', useAgent: false, keyboardInteractive: false, encryptPassword: false, proxyHost: '', proxyPort: '22', proxyUser: '', proxyPassword: '', proxyKey: '', backend: 'native', sshBinary: '', shell: '', terminalNoCommand: false, webAttachCommand: '', webAttachDiscoverCommand: '', id: '', useSshConfig: false, passwordSet: false, passphraseSet: false, proxyPasswordSet: false })
      }
      const save = (action) => {
        if (busy) return
        probeRevision.current++
        setBusy(true); setErr(''); setMsg('')
        if (action === 'delete') {
          api('POST', '/dsh-remote/machines', { action: 'delete', id: form.id }).then(refresh).then(() => { clearForm(); setMsg(tr('settings.deleted')) }).catch((e) => setErr(String((e && e.message) || e))).finally(() => setBusy(false))
          return
        }
        api('POST', '/dsh-remote/machines', {
          action: form.id ? 'update' : 'add', id: form.id || undefined, name: form.name, host: form.host, port: Number(form.port) || 22,
          username: form.username, password: form.password, privateKeyPath: form.privateKeyPath, passphrase: form.passphrase,
          workspace: form.workspace, hostKeyMode: form.hostKeyMode, useAgent: form.useAgent, keyboardInteractive: form.keyboardInteractive,
          encryptPassword: form.encryptPassword, useSshConfig: !!form.useSshConfig,
          // Issue #51: the transport backend (and, for `openssh`, the executable).
          backend: form.backend || 'native', sshBinary: form.sshBinary || '',
          // Issue #206: the per-machine remote shell (Windows remotes).
          shell: form.shell || '',
          // Issue #212: plain-login terminal for PTY-stingy gateways.
          terminalNoCommand: !!form.terminalNoCommand,
          // Issue #54: the per-machine remote-dsh command for Web UI attach.
          webAttachCommand: form.webAttachCommand || '',
          // Issue #125: the per-machine resident-instance discover command.
          webAttachDiscoverCommand: form.webAttachDiscoverCommand || '',
          // `proxy: null` (NOT `undefined`) when the jump-host field is empty:
          // JSON.stringify drops undefined keys, so `undefined` reads as "not
          // mentioned" and the host would KEEP a stored jump host — the field
          // could never be cleared. `null` states "this machine has no jump host".
          proxy: form.proxyHost ? { host: form.proxyHost, port: Number(form.proxyPort) || 22, username: form.proxyUser || '', password: form.proxyPassword || '', privateKeyPath: form.proxyKey || '' } : null,
        }).then((r) => {
          refresh()
          // Keep the form BOUND to the machine that was just saved instead of
          // wiping it. The old code called clearForm(), which emptied `host` —
          // and the 测试连接 button requires a host, so "保存后想立刻验证" was
          // impossible: the button went dead the moment the save succeeded. The
          // secret inputs are cleared (the host strips them anyway) while the
          // *_Set flags tell the placeholders a credential is stored.
          const rec = r && r.machine
          if (rec && rec.id) {
            setForm((f) => {
              const next = { ...f,
              id: rec.id,
              password: '', passphrase: '', proxyPassword: '',
              passwordSet: !!rec.passwordSet,
              passphraseSet: !!rec.passphraseSet,
              proxyPasswordSet: !!(rec.proxy && rec.proxy.passwordSet),
              encryptPassword: !!(rec.credentialBackend && rec.credentialBackend !== 'plain'),
              }
              formBaseline.current = JSON.stringify(next)
              settingsEditorDraft = null
              return next
            })
            setTst('')
          } else {
            clearForm()
          }
          // Issue #30: "加密保存密码"失败时服务端回退明文并带警告 —— 不能再静默
          // 保存一台没有凭据的机器（那会让之后每次连接都失败且没有原因）。
          if (r && r.warning === 'secret-store-failed') setErr(tr('settings.secretStoreFailed', { msg: r.warningDetail || 'unknown' }))
          else if (r && r.warning === 'secret-store-refused') setErr(tr('settings.secretStoreRefused', { msg: r.warningDetail || 'unknown' }))
          // Issue #67: an edited address rebinds the machine's existing mirrors —
          // say so, or the user cannot tell their workspaces came along.
          else if (r && r.reboundMirrors) setMsg(tr('settings.saved') + ' — ' + tr('settings.rebound', { n: r.reboundMirrors }))
          else setMsg(form.id ? tr('settings.saved') : tr('settings.added'))
          // The record is saved, but the LIVE pool could not be re-pointed at
          // the new address — say so, or the next 启动 still dials the old host.
          if (r && r.poolWarning) setErr(tr('settings.poolRepointFailed', { msg: r.poolWarning }))
          resetProbeStates()
        }).catch((e) => setErr(String((e && e.message) || e))).finally(() => setBusy(false))
      }
      const del = async (id) => { if (!(await confirmUi.ask(tr('settings.deleteConfirm')))) return; api('POST', '/dsh-remote/machines', { action: 'delete', id }).then(refresh).then(() => setMsg(tr('settings.deleted'))).catch((e) => setErr(String((e && e.message) || e))) }

      // Issue #392: the settings page used to tell users to switch machines
      // without offering any way to do it. Verify the identity echoed by the
      // host before a follow-up forward start; a stale host half must never
      // turn this into a tunnel through the wrong machine.
      const switchCurrentMachine = async (id) => {
        const machine = machines.find((m) => m.id === id)
        const name = (machine && (machine.name || machine.host)) || id
        const result = await api('POST', '/dsh-remote/current', { id })
        if (!result || result.currentId !== id) throw new Error(tr('settings.currentMismatch', { name }))
        setCurrentId(id)
        return result
      }
      const setCurrentFromMenu = async (machine) => {
        if (!machine || !machine.id || currentBusy) return
        setCurrentBusy(machine.id); setErr(''); setMsg('')
        try {
          await switchCurrentMachine(machine.id)
          setMsg(tr('settings.currentSet', { name: machine.name || machine.host }))
        } catch (error) {
          setErr(tr('settings.currentSetFailed', { msg: String((error && error.message) || error) }))
        } finally { setCurrentBusy('') }
      }

      // Opening settings is local-only. Never dial SSH from a mount, poll, focus
      // or config refresh: simply viewing the page must not create login attempts
      // (which look like a brute-force attack to the remote). A host is probed
      // only by an explicit click on that row; one click sends one request.
      const probeInFlight = React.useRef(new Map())
      React.useEffect(() => () => {
        for (const controller of probeInFlight.current.values()) controller.abort()
        probeInFlight.current.clear()
      }, [])
      // Derivation stays above the explicit probe map below so it reads the
      // same deduped lists as the host rows.
      // Saved records are NEVER collapsed: the same endpoint can intentionally
      // use different credentials, backends or proxies. Only discovered rows
      // are deduped, and explicit saved records (including GitHub) stay visible.
      const uniqueMachines = machines
      const hiddenAliasSet = new Set(hiddenAliases)
      const allDiscovered = dedupeDiscoveredForSaved(sshHosts || [], machines)
      const discovered = allDiscovered.filter((h) => !hiddenAliasSet.has(String(h.alias || h.host)))
      const hiddenDiscovered = allDiscovered.filter((h) => hiddenAliasSet.has(String(h.alias || h.host)))
      const visibleMachines = uniqueMachines.filter((m) => !m.hidden)
      const hiddenMachines = uniqueMachines.filter((m) => !!m.hidden)
      const ignoredDiscovered = dedupeHostEntries(ignoredSshHosts)
      const hiddenTotal = hiddenMachines.length + hiddenDiscovered.length + ignoredDiscovered.length

      // A discovered ~/.ssh/config entry is not a registry record yet; the menu
      // edits it through the SAME machine form, prefilled as an alias.
      const discoveredMachine = (h) => {
        const alias = String(h.alias || h.host)
        return {
          name: alias, host: alias, port: Number(h.port) || 22, username: h.user || '',
          useSshConfig: true, privateKeyPath: h.privateKeyPath || '',
          backend: h.privateKeyPath && !h.proxyCommand && !h.proxyJump ? defaultBackend : 'openssh',
        }
      }

      // Open the shared host menu ATTACHED to the `...` button that was pressed.
      //
      // DSH 0.2.2-alpha.2 replaced `getAnchorRect` with CSS anchors
      // (`anchorRef` / `anchorPoint`). An older host ignores the new props, a
      // newer host ignores the old one, so pass BOTH: before the refactor the
      // rect was the only way to anchor a body-portaled menu to a host-owned
      // trigger, and after it the ref is. Passing only the rect (the old code)
      // left the menu unattached on a current host.
      const openHostMenu = (event, key, machine, discovered) => {
        const el = event.currentTarget
        setSettingsMenu({
          key, machine, discovered: !!discovered, el,
          anchorRef: { current: el },
          getAnchorRect: () => el.getBoundingClientRect(),
        })
      }

      // Keep row order stable while connectivity results arrive.
      const sortedMachines = [...visibleMachines].sort((a, b) => String(a.name || a.host).localeCompare(String(b.name || b.host)))
      // Saved records keep their own probe (credentials/backend are per record);
      // a discovered config identity gets one target under its alias. This map
      // feeds explicit row actions only and is never swept automatically.
      const probeTargets = new Map()
      for (const machine of visibleMachines) {
        if (!shouldProbeMachine(machine)) continue
        probeTargets.set('machine:' + machine.id, { key: 'machine:' + machine.id, body: { id: machine.id, host: machine.host, port: machine.port, username: machine.username, useSshConfig: !!machine.useSshConfig } })
      }
      for (const host of discovered) {
        const alias = String(host.alias || host.host)
        probeTargets.set('ssh:' + alias, { key: 'ssh:' + alias, body: { host: alias, port: Number(host.port) || 22, username: host.user || '', useSshConfig: true } })
      }
      const resetProbeStates = () => {
        for (const controller of probeInFlight.current.values()) controller.abort()
        probeInFlight.current.clear()
        setRowState({})
      }
      const runProbe = (key) => {
        const target = probeTargets.get(key)
        if (!target || probeInFlight.current.has(key)) return
        const controller = new AbortController()
        probeInFlight.current.set(key, controller)
        setRow(key, { pending: true })
        api('POST', '/dsh-remote/test-connect', target.body, controller.signal).then((result) => {
          if (controller.signal.aborted || probeInFlight.current.get(key) !== controller) return
          setRow(key, { ok: !!result?.ok, latencyMs: result?.latencyMs, text: result?.ok ? '' : result?.error || tr('settings.connFail') })
        }).catch((error) => {
          if (controller.signal.aborted || probeInFlight.current.get(key) !== controller) return
          setRow(key, { ok: false, text: String(error.message || error) })
        }).finally(() => {
          if (probeInFlight.current.get(key) === controller) probeInFlight.current.delete(key)
        })
      }
      const refreshHosts = () => { resetProbeStates(); refresh().catch(error => setErr(String(error.message || error))); loadSshHosts() }

      // ── forwards panel ────────────────────────────────────────────────────
      const fwdSwitchAndStart = async (forward) => {
        const id = forward.id
        setFwdBusy((m) => ({ ...m, [id]: true })); setErr(''); setMsg('')
        try {
          await switchCurrentMachine(forward.machineId)
          // fwdAction owns the response/list handling. The server repeats its
          // own fail-closed identity check, closing any external-switch race.
          await fwdAction('start', id)
        } catch (error) {
          setErr(String((error && error.message) || error))
          refreshForwards()
        } finally {
          setFwdBusy((m) => { const next = { ...m }; delete next[id]; return next })
        }
      }
      const fwdAction = (action, id, extra) => {
        setFwdBusy((m) => ({ ...m, [id]: true }))
        // apiRaw, not api: a failed start still carries the CURRENT list (a
        // concurrent autoStart pass may have bound the port already), and the UI
        // must not keep showing 启动 for a tunnel that is listening.
        // Return the promise so callers like fwdSwitchAndStart() actually await
        // completion before clearing busy state (issue #531).
        return apiRaw('POST', '/dsh-remote/forwards', { action, id, ...(extra || {}) })
          .then(({ status, data }) => {
            const body = data || {}
            if (Array.isArray(body.forwards)) setForwards(body.forwards)
            if (status >= 400 || body.ok === false) {
              setErr(String(body.error || ('HTTP ' + status)))
              if (!Array.isArray(body.forwards)) refreshForwards()
              return
            }
            setErr('')
            setMsg('')
          })
          .catch((e) => { setErr(String((e && e.message) || e)); refreshForwards() })
          .finally(() => setFwdBusy((m) => {
            if (!m[id]) return m
            const next = { ...m }
            delete next[id]
            return next
          }))
      }
      // The two directions carry different risks, so they are explained (and
      // remembered) separately: dismissing the local notice must not silence
      // the reverse-listener warning.
      const fwdNoticeKey = (direction) => 'dsh-remote.fwd-auto-notice-' + (direction === 'reverse' ? 'reverse' : 'local') + '-v1'
      const fwdNoticeDismissed = (direction) => {
        try { return window.localStorage.getItem(fwdNoticeKey(direction)) === '1' } catch { return false }
      }
      const dismissFwdNotice = (direction) => {
        try { window.localStorage.setItem(fwdNoticeKey(direction), '1') } catch { /* private mode */ }
      }
      const applyFwdAutoStart = (target, value) => {
        if (target.kind === 'form') { setFwdForm((form) => ({ ...form, autoStart: !!value })); return }
        fwdAction('update', target.id, { autoStart: !!value })
      }
      // The semantics are not obvious on first use: explain once, with a
      // "不再提示" opt-out stored in the browser.
      const requestFwdAutoStart = (target, value, direction) => {
        if (!value) { applyFwdAutoStart(target, false); return }
        if (fwdNoticeDismissed(direction)) { applyFwdAutoStart(target, true); return }
        setFwdNoticeDontShow(false)
        setFwdNotice({ target, direction })
      }
      const confirmFwdNotice = () => {
        if (!fwdNotice) return
        if (fwdNoticeDontShow) dismissFwdNotice(fwdNotice.direction)
        applyFwdAutoStart(fwdNotice.target, true)
        setFwdNotice(null)
      }
      const resetFwdForm = () => setFwdForm((form) => ({ listenPort: '', targetHost: '127.0.0.1', targetPort: '', direction: 'local', autoStart: false, machineId: form.machineId }))
      const fwdFields = () => ({
        direction: fwdForm.direction,
        listenPort: Number(fwdForm.listenPort),
        targetHost: fwdForm.targetHost || '127.0.0.1',
        targetPort: Number(fwdForm.targetPort) || Number(fwdForm.listenPort),
        autoStart: !!fwdForm.autoStart,
        machineId: fwdForm.machineId,
      })
      const beginFwdEdit = (f) => {
        setFwdEditId(f.id); setErr(''); setMsg('')
        setFwdForm({
          listenPort: String(f.listenPort ?? ''), targetHost: String(f.targetHost || '127.0.0.1'),
          targetPort: String(f.targetPort ?? ''), direction: f.direction === 'reverse' ? 'reverse' : 'local',
          autoStart: !!f.autoStart, machineId: f.machineId || '',
        })
        setFwdOpen(true)
        // With several forwards the form sits below all rows; bring it into view
        // so the click visibly lands somewhere.
        window.setTimeout(() => {
          document.getElementById(settingsId + '-fwd-form')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
        }, 0)
      }
      const cancelFwdEdit = () => { setFwdEditId(''); setErr(''); resetFwdForm() }
      const fwdDefine = () => {
        if (!fwdForm.listenPort) return
        if (!fwdForm.machineId) { setErr(tr('settings.fwdHostNeeds')); return }
        const machineId = fwdForm.machineId
        api('POST', '/dsh-remote/forwards', { action: 'define', ...fwdFields() })
          .then((r) => {
            const added = r && r.forward
            // A running HOST half that predates this field ignores `machineId` and
            // tags the ACTIVE machine instead — the tunnel would silently belong to
            // the wrong host. Detect it, undo the definition and say what to do.
            if (added && added.machineId !== machineId) {
              api('POST', '/dsh-remote/forwards', { action: 'remove', id: added.id }).then(refreshForwards).catch(() => {})
              setErr(tr('settings.fwdHostStale'))
              return
            }
            setForwards(r.forwards || [])
            resetFwdForm()
            // Defining for a host that is not connected is legitimate (it becomes
            // startable once that host is), but the row gives no other clue — say
            // which host the tunnel now belongs to.
            if (added && added.machineId && added.machineId !== currentId) {
              const target = machines.find((m) => m.id === added.machineId)
              setMsg(tr('settings.fwdAddedOther', { name: (target && (target.name || target.host)) || added.machineId }))
            }
          })
          .catch((e) => setErr(String((e && e.message) || e)))
      }
      // Editing an EXISTING definition, including one that is running. A live
      // tunnel keeps its old bind until it is torn down, so the client stops it,
      // patches the record and starts it again — "adjust it and keep it running"
      // is what the button promises.
      const fwdSaveEdit = async () => {
        const id = fwdEditId
        const target = forwards.find((f) => f.id === id)
        if (!id || !target) { setFwdEditId(''); resetFwdForm(); return }
        if (!fwdForm.listenPort) return
        if (!fwdForm.machineId) { setErr(tr('settings.fwdHostNeeds')); return }
        const wasActive = !!target.active
        setFwdBusy((m) => ({ ...m, [id]: true })); setErr(''); setMsg('')
        const fields = fwdFields()
        try {
          if (wasActive) await api('POST', '/dsh-remote/forwards', { action: 'stop', id })
          const r = await api('POST', '/dsh-remote/forwards', { action: 'update', id, ...fields })
          const saved = r && r.forward
          // An older HOST half only knows `autoStart` and ignores the bind
          // fields — it would answer "ok" while nothing changed. Compare what it
          // stored with what was asked, put the tunnel back and say so.
          const applied = saved && saved.direction === fields.direction
            && saved.listenPort === fields.listenPort && saved.targetHost === fields.targetHost
            && saved.targetPort === fields.targetPort
            && (saved.machineId || null) === (fields.machineId || null)
          if (saved && !applied) {
            setErr(tr('settings.fwdUpdateStale'))
            refreshForwards()
            if (wasActive) api('POST', '/dsh-remote/forwards', { action: 'start', id }).catch(() => {})
            return
          }
          if (Array.isArray(r.forwards)) setForwards(r.forwards)
          setFwdEditId(''); resetFwdForm(); setMsg(tr('settings.fwdUpdated'))
          if (wasActive) {
            const s = await api('POST', '/dsh-remote/forwards', { action: 'start', id })
            if (Array.isArray(s.forwards)) setForwards(s.forwards)
          }
        } catch (e) {
          setErr(String((e && e.message) || e))
          refreshForwards()
        } finally {
          setFwdBusy((m) => { const next = { ...m }; delete next[id]; return next })
        }
      }

      const fieldNote = text => React.createElement('div', { className: 'dsh-rw-settings-field-note', style: { color: T.secondary } }, text)
      const fieldLabel = { fontSize: 12, color: T.secondary }
      const row = (label, ctrl, k) => {
        const id = ctrl.props.id || settingsId + '-field-' + k
        if (ctrl.type === RwSelect) return React.createElement('div', { key: k, className: 'dsh-rw-settings-field' }, React.createElement('span', { style: fieldLabel }, label), React.cloneElement(ctrl, { id, label }))
        if (ctrl.type === RwCheckbox) return React.createElement('div', { key: k, className: 'dsh-rw-settings-field is-toggle' }, React.createElement('span', { 'aria-hidden': true }), React.cloneElement(ctrl, { id, label }))
        return React.createElement('div', { key: k, className: 'dsh-rw-settings-field' },
          React.createElement('label', { htmlFor: id, style: fieldLabel }, label),
          React.cloneElement(ctrl, { id }))
      }
      const hostFlag = key => React.createElement('span', { key, style: { fontSize: 11, fontWeight: 400, color: key === 'settings.fwdHostCurrent' ? T.accent : T.secondary } }, tr(key))
      const hostIdentity = (name, target, flags, ...notes) => React.createElement('div', { className: 'dsh-rw-settings-host' },
        uiGlyph('server', 16),
        React.createElement('div', { className: 'dsh-rw-settings-identity' },
          React.createElement('div', { className: 'dsh-rw-settings-host-name' },
            React.createElement('span', { title: name }, name),
            React.createElement('span', { className: 'dsh-rw-settings-host-flags' }, flags.filter(Boolean).map(hostFlag))),
          React.createElement('code', { title: target, style: { fontFamily: FONT_MONO, color: T.secondary } }, target),
          ...notes))
      const sectionIcon = (Icon) => Icon ? React.createElement(Icon, { size: 14 }) : null
      const sectionToggle = (open, setOpen, title, extra, icon) => disclosureRow({ open, onToggle: () => setOpen(!open), title, icon, accessory: extra || null, titleClassName: 'dsh-rw-disclosure-title' })

      // Issue #73: hosts from ~/.ssh/config that are NOT saved yet — they are the
      // first thing the page shows, because that is the whole list a VSCode
      // Remote-SSH user expects. A saved alias machine hides its file entry (the row
      // below it is the same host, with the actions that belong to a saved machine).

      // One filter box for BOTH halves of the list (ssh-config hosts + saved ones).
      const needle = hostFilter.trim().toLowerCase()
      const matches = (...fields) => !needle || fields.some((f) => String(f || '').toLowerCase().includes(needle))
      const shownDiscovered = discovered.filter((h) => matches(h.alias, h.host, h.hostName, h.user))
      const shownMachines = sortedMachines.filter((m) => matches(m.name, m.host, m.username, m.sshConfigResolved && m.sshConfigResolved.host))

      const hostProbe = key => {
        if (!probeTargets.has(key)) return null
        const result = rowState[key]
        const pending = !!result?.pending
        const color = pending || !result ? T.secondary : result.ok ? T.positive : T.negative
        const label = pending ? tr('settings.testing') : !result ? tr('settings.testHost') : result.ok ? tr('settings.reachable') + (result.latencyMs != null ? ' · ' + result.latencyMs + ' ms' : '') : tr('settings.unreachable')
        const title = pending ? tr('settings.testing') : !result ? tr('settings.testManualHint') : (result.ok ? tr('settings.latencyHint') : result.text) + ' · ' + tr('settings.testManualHint')
        return React.createElement('button', {
          type: 'button', className: 'dsh-rw-btn dsh-rw-settings-probe',
          disabled: pending, onClick: () => runProbe(key), title,
          'aria-busy': pending,
          style: { color, cursor: pending ? 'wait' : 'pointer' },
        }, !pending && result ? uiGlyph(result.ok ? 'check' : 'alert', 13) : null, label)
      }
      const rowResult = key => rowState[key]?.ok === false ? React.createElement(RwDetails, { className: 'dsh-rw-settings-probe-error', title: tr('settings.probeDetails') }, React.createElement('div', { style: { fontSize: 11, color: T.muted, lineHeight: 1.6, overflowWrap: 'anywhere', paddingTop: 2 } }, rowState[key].text)) : null

      return React.createElement('div',
        { className: 'dsh-rw-settings', 'data-rw-settings': true, 'aria-label': tr('settings.title'), style: {
          color: T.label, '--rw-settings-accent': T.accent, '--rw-settings-current': T.accentSoft,
          '--rw-settings-secondary': T.secondary, '--rw-settings-subtle': T.subtle, '--rw-settings-rule': T.rule,
        } },
        confirmUi.node,
        fwdNotice ? React.createElement('div', {
          style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000 },
        },
        React.createElement('div', {
          role: 'dialog', 'aria-modal': 'true',
          'aria-label': tr(fwdNotice.direction === 'reverse' ? 'settings.fwdAutoNoticeTitleReverse' : 'settings.fwdAutoNoticeTitle'),
          className: 'dsh-rw-forward-notice',
          style: { width: 480, maxWidth: '92vw', background: T.bg, border: '1px solid ' + T.border, borderRadius: 12, padding: '18px 20px', boxShadow: '0 16px 48px rgba(0,0,0,0.35)', color: T.label },
        },
        React.createElement('div', { style: { fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em', marginBottom: 10 } }, tr(fwdNotice.direction === 'reverse' ? 'settings.fwdAutoNoticeTitleReverse' : 'settings.fwdAutoNoticeTitle')),
        React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          tr(fwdNotice.direction === 'reverse' ? 'settings.fwdAutoNoticeBodyReverse' : 'settings.fwdAutoNoticeBody').split('\n\n').map((paragraph, index) => React.createElement('div', {
            key: index,
            style: { fontSize: 12.5, lineHeight: 1.6, color: index === 0 ? T.label : T.muted },
          }, paragraph))),
        React.createElement('div', { style: { marginTop: 16 } }, React.createElement(RwCheckbox, { checked: fwdNoticeDontShow, onChange: (next) => setFwdNoticeDontShow(next === true), label: tr('settings.fwdAutoNoticeDontShow') })),
        React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 } },
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '4px 14px' }, onClick: () => setFwdNotice(null) }, tr('settings.fwdAutoNoticeCancel')),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: { ...primaryBtnS, padding: '4px 14px' }, onClick: confirmFwdNotice }, tr('settings.fwdAutoNoticeConfirm'))))) : null,
        React.createElement('div', null,
          React.createElement('h2', { style: { margin: 0, fontSize: 17, fontWeight: 650, lineHeight: 1.45, letterSpacing: '-0.01em' } }, tr('settings.pageTitle')),
          React.createElement('div', { style: { marginTop: 5, fontSize: 12, color: T.secondary, lineHeight: 1.6 } }, tr('settings.intro'))),
        React.createElement('div', { role: 'tablist', 'aria-label': tr('settings.categories'), className: 'dsh-rw-settings-tabs', style: { background: T.bg, borderColor: T.rule } },
        ...['hosts', 'tools', 'preferences'].map(key => React.createElement('button', { type: 'button', role: 'tab', key, id: settingsId + '-tab-' + key, 'aria-controls': settingsId + '-' + key, 'aria-selected': settingsTab === key, tabIndex: settingsTab === key ? 0 : -1, onClick: () => setSettingsTab(key), onKeyDown: event => { const keys = ['hosts', 'tools', 'preferences']; let next = keys.indexOf(key); if (event.key === 'ArrowRight') next = (next + 1) % keys.length; else if (event.key === 'ArrowLeft') next = (next + keys.length - 1) % keys.length; else if (event.key === 'Home') next = 0; else if (event.key === 'End') next = keys.length - 1; else return; event.preventDefault(); setSettingsTab(keys[next]); event.currentTarget.parentElement?.querySelectorAll('[role=tab]')[next]?.focus() } }, tr(settingsLabels[key])))),
        upd && (upd.pendingReload || upd.current && upd.current !== CLIENT_VERSION) ? React.createElement('div', { role: 'status', className: 'dsh-rw-settings-message', style: { fontSize: 12, lineHeight: 1.6, color: T.muted } }, tr('settings.runtimeMismatch', { client: CLIENT_VERSION, host: upd.loaded || upd.current, disk: upd.disk || upd.current })) : null,
        msg ? React.createElement('div', { role: 'status', 'aria-live': 'polite', className: 'dsh-rw-settings-message', style: { color: T.muted, fontSize: 12, lineHeight: 1.5 } }, msg) : null,
        err ? React.createElement('div', { role: 'alert', className: 'dsh-rw-settings-message', style: { color: T.danger, fontSize: 13, lineHeight: 1.5 } }, err) : null,
        React.createElement('div', { id: settingsId + '-hosts', role: 'tabpanel', 'aria-labelledby': settingsId + '-tab-hosts', hidden: settingsTab !== 'hosts', className: 'dsh-rw-settings-panel', style: { display: settingsTab === 'hosts' ? 'flex' : 'none' } },
        React.createElement('div', { className: 'dsh-rw-settings-card dsh-rw-settings-hosts', hidden: formOpen || !!sshEditor, style: { ...boxS, display: formOpen || sshEditor ? 'none' : undefined } },
          React.createElement('div', { className: 'dsh-rw-settings-toolbar' },
            React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', columnGap: 8, flexWrap: 'wrap', marginRight: 'auto' } },
              React.createElement('span', { style: { fontSize: 13, fontWeight: 600 } }, tr('settings.pickHost')),
              React.createElement('span', { style: { fontSize: 11, color: T.secondary } }, tr('settings.hostListSource'))),
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-btn',
              onClick: () => openSshConfig(),
              title: tr('settings.openSshConfigHint') + (sshFile ? '\n' + sshFile : ''),
            }, uiGlyph('file', 14), tr('settings.openSshConfig')),
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-btn',
              onClick: refreshHosts,
              title: tr('settings.hostListRefreshHint'),
            }, uiGlyph('refresh', 14), tr('settings.hostListRefresh'))),
          // One search box for BOTH halves of the list — with a dozen hosts, "scroll
          // until you find it" stops working.
          React.createElement('div', { className: 'dsh-rw-settings-search' }, uiGlyph('search', 15),
            React.createElement('input', {
              className: 'dsh-rw-input',
              value: hostFilter,
              onChange: (e) => setHostFilter(e.target.value),
              placeholder: tr('settings.hostFilter'),
              'aria-label': tr('settings.hostFilter'),
              style: { ...inputS, width: '100%', boxSizing: 'border-box', padding: '8px 10px 8px 32px', fontSize: 12, background: T.subtle, borderColor: T.rule },
            })),
          // SSH config hosts are probed without adopting or selecting them.
          sshHosts === null
            ? React.createElement('div', { style: { fontSize: 12, opacity: 0.6 } }, tr('settings.hostListLoading'))
            : (shownDiscovered.length
              ? shownDiscovered.map((h) => {
                const alias = String(h.alias || h.host)
                const key = 'ssh:' + alias
                const target = (h.user ? h.user + '@' : '') + (h.hostName || alias) + (Number(h.port) && Number(h.port) !== 22 ? ':' + h.port : '')
                return React.createElement('div', { key, className: 'dsh-rw-row dsh-rw-settings-host-row' },
                  hostIdentity(alias, target, [
                    h.proxyJump && 'settings.badgeProxy', h.identityFile && 'settings.badgeKey',
                  ], rowResult(key)),
                  React.createElement('div', { className: 'dsh-rw-settings-host-actions' },
                    hostProbe(key),
                    // Same `...` entry as a saved machine, so the row does not
                    // change shape the moment it is adopted. The menu only holds
                    // 编辑 (there is no registry record to delete — the alias
                    // lives in ~/.ssh/config).
                    HostMenu ? React.createElement('button', {
                      type: 'button', className: 'dsh-rw-action',
                      title: tr('settings.adoptAliasHint', { alias }), 'aria-label': tr('settings.adoptAliasHint', { alias }),
                      id: settingsId + '-actions-ssh-' + alias, 'aria-haspopup': 'menu',
                      'aria-expanded': settingsMenu?.key === key,
                      onClick: event => openHostMenu(event, key, discoveredMachine(h), true),
                    }, React.createElement(WorkbenchIcon, { name: 'more' }))
                      : React.createElement('details', { className: 'dsh-rw-settings-menu' },
                        React.createElement('summary', { 'aria-label': tr('settings.adoptAliasHint', { alias }) }, React.createElement(WorkbenchIcon, { name: 'more', size: 16 })),
                        React.createElement('div', { className: 'dsh-rw-settings-menu-items', style: { background: T.bg, borderColor: T.border } },
                          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => startEdit(discoveredMachine(h)) }, tr('settings.edit')),
                          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: !!hideBusy, onClick: () => setHostHidden({ alias, hidden: true, label: alias }) }, tr('settings.hideHost'))))))
              })
              : (sshError
                ? React.createElement('div', { style: { fontSize: 11, color: T.danger, lineHeight: 1.6, marginBottom: 6, wordBreak: 'break-all' } },
                    tr('settings.hostListFailed', { msg: sshError }))
                : (sshHosts.length
                  ? null
                  : React.createElement('div', { style: { fontSize: 11, opacity: 0.65, lineHeight: 1.6, marginBottom: 6 } },
                      tr('settings.hostListEmpty', { file: sshFile || '~/.ssh/config' }))))),
          ...shownMachines.map(m => React.createElement('div', { key: m.id, className: 'dsh-rw-row dsh-rw-settings-host-row', 'data-current': m.id === currentId || undefined },
            hostIdentity(m.name || m.host,
              m.sshConfigResolved?.matched ? (m.sshConfigResolved.username || m.username || '?') + '@' + m.sshConfigResolved.host + ':' + (m.sshConfigResolved.port || m.port || 22) : m.useSshConfig ? m.host : (m.username || 'root') + '@' + m.host + ':' + (m.port || 22),
              [
                m.id === currentId && 'settings.fwdHostCurrent',
                (m.useSshConfig || m.sshConfigResolved?.matched) && 'settings.badgeSshConfig',
                (m.effectiveBackend || m.backend) === 'openssh' && 'settings.badgeOpenssh',
                m.passwordSet && 'settings.badgePwd',
                m.credentialBackend && m.credentialBackend !== 'plain' && 'settings.badgeKeychain',
                m.proxy?.host && 'settings.badgeProxy',
              ],
              m.backend === 'native' && m.effectiveBackend === 'openssh'
                ? React.createElement('div', { style: { fontSize: 11, color: T.warn } }, m.sshConfigResolved?.requiresSystemSsh ? tr('settings.proxyCommandHint') : tr('settings.noCredentialHint'))
                : null,
              m.sshConfigResolved?.warnings?.length ? React.createElement('div', { style: { fontSize: 11, color: T.warn } }, tr('settings.sshResolvedWarn', { msg: m.sshConfigResolved.warnings.join(' ') })) : null,
              rowResult('machine:' + m.id)),
            React.createElement('div', { className: 'dsh-rw-settings-host-actions' },
              hostProbe('machine:' + m.id),
              HostMenu ? React.createElement('button', { type: 'button', className: 'dsh-rw-action', title: tr('settings.hostActions', { name: m.name || m.host }), 'aria-label': tr('settings.hostActions', { name: m.name || m.host }), id: settingsId + '-actions-' + m.id, 'aria-haspopup': 'menu', 'aria-expanded': settingsMenu?.key === 'machine:' + m.id, onClick: event => openHostMenu(event, 'machine:' + m.id, m, false) }, HostEllipsisIcon ? React.createElement(HostEllipsisIcon, { size: 16 }) : React.createElement(WorkbenchIcon, { name: 'more' }))
                : React.createElement('details', { className: 'dsh-rw-settings-menu' },
                  React.createElement('summary', { 'aria-label': tr('settings.hostActions', { name: m.name || m.host }) }, React.createElement(WorkbenchIcon, { name: 'more', size: 16 })),
                  React.createElement('div', { className: 'dsh-rw-settings-menu-items', style: { background: T.bg, borderColor: T.border } },
                    m.id !== currentId ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: !!currentBusy, onClick: () => setCurrentFromMenu(m) }, currentBusy === m.id ? tr('settings.settingCurrent') : tr('settings.setCurrent')) : null,
                    React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => startEdit(m) }, tr('settings.edit')),
                    React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: !!hideBusy, onClick: () => setHostHidden({ id: m.id, hidden: true, label: m.name || m.host }) }, tr('settings.hideHost')),
                    React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => del(m.id) }, tr('settings.delete'))))))),
          !shownMachines.length && !shownDiscovered.length && !hostFilter ? React.createElement('div', { style: { fontSize: 12, color: T.muted } }, tr('settings.noMachines')) : null,
          hiddenTotal > 0 ? React.createElement('div', { className: 'dsh-rw-hidden-bar', style: { marginTop: 14, paddingTop: 10 } },
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-hidden-toggle', 'aria-expanded': hiddenOpen,
              onClick: () => setHiddenOpen((x) => !x),
            },
              IconEyeOff(13),
              React.createElement('span', { style: { flex: 1 } }, tr('settings.hiddenHosts', { count: hiddenTotal })),
              React.createElement(Chevron, { dir: hiddenOpen ? 'down' : 'right', size: 11 })),
            hiddenOpen ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 } },
              React.createElement('div', { style: { fontSize: 11, color: T.muted, padding: '0 10px 4px', lineHeight: 1.55 } }, tr('settings.hiddenHostsHint')),
              ...hiddenMachines.map((m) => React.createElement('div', { key: 'hidden-m:' + m.id, className: 'dsh-rw-hidden-row' },
                React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                    React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600 } }, m.name || m.host),
                    hostFlag('settings.badgeSaved')),
                  React.createElement('code', { style: { fontSize: 11, opacity: 0.6 } }, (m.username ? m.username + '@' : '') + m.host + (Number(m.port) && Number(m.port) !== 22 ? ':' + m.port : ''))),
                React.createElement('button', {
                  type: 'button', className: 'dsh-rw-hidden-restore', disabled: !!hideBusy,
                  onClick: () => setHostHidden({ id: m.id, hidden: false, label: m.name || m.host }),
                }, IconEye(12), tr('settings.unhideHost')))),
              ...hiddenDiscovered.map((h) => {
                const alias = String(h.alias || h.host)
                const target = (h.user ? h.user + '@' : '') + (h.hostName || alias) + (Number(h.port) && Number(h.port) !== 22 ? ':' + h.port : '')
                return React.createElement('div', { key: 'hidden-ssh:' + alias, className: 'dsh-rw-hidden-row' },
                  React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                      React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600 } }, alias),
                      hostFlag('settings.badgeSshConfig')),
                    React.createElement('code', { style: { fontSize: 11, opacity: 0.6 } }, target)),
                  React.createElement('button', {
                    type: 'button', className: 'dsh-rw-hidden-restore', disabled: !!hideBusy,
                    onClick: () => setHostHidden({ alias, hidden: false, label: alias }),
                  }, IconEye(12), tr('settings.unhideHost')))
              }),
              ...ignoredDiscovered.map((h) => {
                const alias = String(h.alias || h.host)
                const target = (h.user ? h.user + '@' : '') + (h.hostName || alias) + (Number(h.port) && Number(h.port) !== 22 ? ':' + h.port : '')
                return React.createElement('div', { key: 'ignored-ssh:' + alias, className: 'dsh-rw-hidden-row' },
                  React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                      React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600 } }, alias),
                      hostFlag('settings.badgeIgnoredConfig')),
                    React.createElement('code', { style: { fontSize: 11, opacity: 0.6 } }, target)),
                  React.createElement('span', { style: { fontSize: 11, color: T.muted, whiteSpace: 'nowrap' } }, tr('project.ignoredByConfig')))
              })) : null) : null),
        sshEditor ? React.createElement('div', { className: 'dsh-rw-settings-editor', 'data-rw-ssh-editor': true },
          React.createElement('div', { className: 'dsh-rw-settings-editor-heading' },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: sshEditorBusy, onClick: closeSshConfig }, uiGlyph('arrowLeft', 14), tr('settings.backHosts')),
            React.createElement('div', null, React.createElement('strong', null, tr('settings.sshConfigEditorTitle')), React.createElement('div', { style: { fontSize: 11, color: T.muted, overflowWrap: 'anywhere' } }, sshEditor.file))),
          React.createElement('div', { className: 'dsh-rw-settings-editor-actions', style: { background: T.bg, borderColor: T.border } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: sshEditorBusy, onClick: closeSshConfig }, tr('settings.cancelEdit')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: sshEditorBusy, title: tr('settings.sshConfigReloadHint'), onClick: openSshConfig }, tr('settings.sshConfigReload')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, disabled: sshEditorBusy || !sshEditorDirty, title: tr('settings.sshConfigSaveHint'), onClick: saveSshConfig }, sshEditorBusy ? tr('settings.saving') : tr('settings.save'))),
          React.createElement('label', { htmlFor: settingsId + '-ssh-text', style: { fontSize: 12, color: T.muted } }, tr('settings.sshConfigEditorHint')),
          React.createElement('textarea', { id: settingsId + '-ssh-text', 'aria-label': tr('settings.sshConfigEditorTitle'), spellCheck: false, autoCapitalize: 'off', readOnly: sshEditorBusy, value: sshEditor.text, onChange: event => setSshEditor({ ...sshEditor, text: event.target.value }), onKeyDown: event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); saveSshConfig() } }, style: { ...inputS, width: '100%', boxSizing: 'border-box', minHeight: 320, resize: 'vertical', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, lineHeight: 1.7, whiteSpace: 'pre', tabSize: 2, marginTop: 8 } }),
          React.createElement('div', { role: 'status', style: { fontSize: 11, color: T.muted, marginTop: 6 } }, sshEditorDirty ? tr('settings.unsaved') : tr('settings.sshConfigClean'))) : null,
        formOpen ? React.createElement('div', { className: 'dsh-rw-settings-card dsh-rw-settings-editor', style: boxS },
          React.createElement('div', { className: 'dsh-rw-settings-editor-heading' },
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: closeEditor, disabled: busy, 'aria-label': tr('settings.backHosts') }, uiGlyph('arrowLeft', 14), tr('settings.backHosts')),
        React.createElement('div', { style: { minWidth: 0, flex: 1 } }, React.createElement('strong', {}, form.name || form.host), React.createElement('div', { style: { color: formDirty ? T.warn : T.muted, fontSize: 11 } }, formDirty ? tr('settings.unsaved') : (form.id ? tr('settings.editMachine') : tr('settings.addMachine'))))),
          React.createElement('div', { className: 'dsh-rw-settings-editor-actions', style: { background: T.bg, borderColor: T.border } },
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: closeEditor, disabled: busy }, tr('settings.cancelEdit')),
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: testConn, disabled: busy || !form.host.trim() || tst === 'testing', title: form.host.trim() ? tr('settings.testHint') : tr('settings.testNeedsHost') }, tst === 'testing' ? tr('settings.testing') : tst === 'ok' ? tr('settings.testOk') : tr('settings.testConn')),
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, onClick: () => save('update'), disabled: busy || !form.host.trim(), title: form.host.trim() ? tr('settings.saveHint') : tr('settings.saveNeedsHost') }, busy ? tr('settings.saving') : tr('settings.save'))) ,
        React.createElement(React.Fragment, null,
          row(tr('settings.name'), React.createElement('input', { className: 'dsh-rw-input', value: form.name, onChange: setF('name'), placeholder: tr('settings.name') + ' (e.g. build-server)', style: inputS }), 'n'),
          row(tr('settings.host'), React.createElement('input', { className: 'dsh-rw-input', value: form.host, onChange: setF('host'), placeholder: form.useSshConfig ? tr('settings.sshImport') + ' Host 别名' : 'IP or hostname', style: inputS }), 'h'),
          row(tr('settings.useSshConfig'), React.createElement(RwCheckbox, { checked: !!form.useSshConfig, onChange: setB('useSshConfig') }), 'sshc'),
          form.useSshConfig ? fieldNote(tr('settings.useSshConfigHint')) : null,
          // Issue #50: a literal save also touches ~/.ssh/config (managed
          // block) — say so where the choice is made.
          !form.useSshConfig ? fieldNote(tr('settings.saveWritesSshConfig')) : null,
          form.useSshConfig ? (() => {
            // Preview where the alias points, from the same resolution the
            // connect path uses (the host list carries it — issue #38).
            const preview = machines.find((m) => m.host === form.host && m.useSshConfig)
            const res = preview && preview.sshConfigResolved
            if (!res) return null
            return React.createElement('div', { style: { fontSize: 11, marginBottom: 8, color: res.matched ? T.ok : T.warn, lineHeight: 1.5 } },
              res.matched
                ? form.host + ' ' + tr('settings.sshResolvedTo', { user: res.username || '?', host: res.host, port: res.port })
                : tr('settings.sshResolvedNone', { alias: form.host }),
              (res.warnings && res.warnings.length) ? React.createElement('div', { style: { opacity: 0.85 } }, tr('settings.sshResolvedWarn', { msg: res.warnings.join(' ') })) : null)
          })() : null,
          row(tr('settings.port'), React.createElement('input', { className: 'dsh-rw-input', value: form.port, onChange: setF('port'), placeholder: '22', style: { ...inputS, width: 70 } }), 'p'),
          row(tr('settings.user'), React.createElement('input', { className: 'dsh-rw-input', value: form.username, onChange: setF('username'), placeholder: 'root', style: inputS }), 'u'),
          // The password box is EMPTY by design (the host never echoes a secret
          // back) — but an empty box with a neutral placeholder reads as "this
          // machine has no password", which is exactly the wrong conclusion to
          // reach while debugging a connection. When a secret IS stored, the
          // placeholder shows dots and says what an empty box will do.
          row(tr('settings.password'), React.createElement('input', {
            className: 'dsh-rw-input',
            type: 'password',
            value: form.password,
            onChange: setF('password'),
            placeholder: form.passwordSet ? tr('settings.secretSavedPlaceholder') : tr('settings.passwordPlaceholder'),
            style: inputS,
            title: form.passwordSet ? tr('settings.secretSavedHint') : '',
          }), 'w'),
          form.passwordSet
            ? React.createElement('div', { style: { marginLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, color: T.muted } },
                tr('settings.secretSavedHint'))
            : null,
          // A native preference can temporarily fall back to the system ssh.
          (form.backend !== 'openssh' && !form.passwordSet && !form.password && !form.privateKeyPath.trim() && !form.useAgent && !form.keyboardInteractive
            && !(sshHosts || []).some(h => (h.alias || h.host) === form.host && h.identityFile))
            ? React.createElement('div', { style: { marginLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, color: T.warn } },
                tr('settings.noCredentialHint'))
            : null,
          // 高级配置折叠开关
          React.createElement('div', { style: { marginBottom: advOpen ? 0 : 6 } }, disclosureRow({ open: advOpen, onToggle: () => setAdvOpen(!advOpen), title: advOpen ? tr('settings.advCollapse') : tr('settings.advExpand'), icon: sectionIcon(HostSlidersIcon) })),
          advOpen ? React.createElement('div', { key: 'adv', style: { paddingTop: 2 } },
            // Issue #51 — transport backend. Placed FIRST in the advanced block
            // because it changes what the fields below even mean: with the
            // system-OpenSSH backend, host/user/port/key all come from
            // ~/.ssh/config and only the machine name (an alias) matters.
            row(tr('settings.backend'), React.createElement(RwSelect, { value: form.backend || 'native', options: [{ value: 'native', label: tr('settings.backendNative') }, { value: 'openssh', label: tr('settings.backendOpenssh') }], onChange: setV('backend'), label: tr('settings.backend'), style: { maxWidth: 260 } }), 'be'),
            (form.backend === 'openssh')
              ? React.createElement('div', { style: { fontSize: 11, opacity: 0.85, marginBottom: 8, marginLeft: LABEL_W + 12, lineHeight: 1.55 } },
                  React.createElement('div', null, tr('settings.backendOpensshHint')),
                  form.useSshConfig
                    ? React.createElement('div', { style: { color: T.ok, marginTop: 2 } }, tr('settings.backendOpensshAliasOk'))
                    : null)
              : null,
            (form.backend === 'openssh')
              ? row(tr('settings.sshBinary'), React.createElement('input', { value: form.sshBinary || '', onChange: setF('sshBinary'), placeholder: tr('settings.sshBinaryPlaceholder'), style: inputS }), 'sb')
              : null,
            // Issue #206: where the Git Bash wrapper comes from on Windows
            // remotes (empty = auto-detect). Both backends' detection reads it,
            // so it renders for either backend, right after sshBinary.
            row(tr('settings.shell'), React.createElement('input', { 'data-testid': 'machine-shell', value: form.shell || '', onChange: setF('shell'), placeholder: tr('settings.shellPlaceholder'), style: inputS }), 'msh'),
            React.createElement('div', { style: { paddingLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, opacity: 0.7 } }, tr('settings.shellHint')),
            row(tr('settings.privateKey'), React.createElement('input', { value: form.privateKeyPath, onChange: setF('privateKeyPath'), placeholder: 'Empty = password or agent', style: inputS }), 'k'),
            row(tr('settings.passphrase'), React.createElement('input', { type: 'password', value: form.passphrase, onChange: setF('passphrase'), placeholder: form.passphraseSet ? tr('settings.secretSavedPlaceholder') : 'Encrypted private key passphrase', style: inputS, title: form.passphraseSet ? tr('settings.secretSavedHint') : '' }), 'pp'),
            form.passphraseSet
              ? React.createElement('div', { style: { marginLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, color: T.muted } }, tr('settings.passphraseSavedHint'))
              : null,
            row(tr('settings.hostKeyMode'), React.createElement(RwSelect, { value: form.hostKeyMode || '', options: [{ value: '', label: tr('settings.hkDefault') }, { value: 'accept-new', label: tr('settings.hkAccept') }, { value: 'verify', label: tr('settings.hkVerify') }, { value: 'off', label: tr('settings.hkOff') }], onChange: setV('hostKeyMode'), label: tr('settings.hostKeyMode'), style: { maxWidth: 220 } }), 'hkm'),
            React.createElement('div', { style: { display: 'flex', gap: 16, paddingLeft: LABEL_W + 12, flexWrap: 'wrap', marginBottom: 8 } },
              React.createElement(RwCheckbox, { checked: form.useAgent, onChange: setB('useAgent'), label: tr('settings.agent') }),
              React.createElement(RwCheckbox, { checked: form.keyboardInteractive, onChange: setB('keyboardInteractive'), label: tr('settings.keyboardInteractive') }),
              React.createElement(RwCheckbox, { checked: form.encryptPassword, onChange: setB('encryptPassword'), label: tr('settings.encryptPassword') })),
            // Issue #212: gateways (JumpServer-class bastions) that allocate a
            // remote PTY only for plain logins need the terminal launcher to
            // dial WITHOUT the cd-and-exec command; otherwise the shell has no
            // line discipline and keys look dead.
            row(tr('settings.terminalNoCommand'), React.createElement(RwCheckbox, { 'data-testid': 'terminal-no-command', checked: !!form.terminalNoCommand, onChange: () => setForm((f) => ({ ...f, terminalNoCommand: !f.terminalNoCommand })), label: tr('settings.terminalNoCommandLabel') }), 'tnc'),
            React.createElement('div', { style: { paddingLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, opacity: 0.7 } }, tr('settings.terminalNoCommandHint')),
            row(tr('settings.proxyHost'), React.createElement('input', { value: form.proxyHost, onChange: setF('proxyHost'), placeholder: 'Route through this host (optional)', style: inputS }), 'ph'),
            row(tr('settings.proxyPortUser'), React.createElement('div', { style: { display: 'flex', gap: 6, flex: 1, flexWrap: 'wrap' } },
              React.createElement('input', { value: form.proxyPort, onChange: setF('proxyPort'), placeholder: 'Port (22)', style: { ...inputS, minWidth: 90, maxWidth: 120 } }),
              React.createElement('input', { value: form.proxyUser, onChange: setF('proxyUser'), placeholder: 'Jump user', style: { ...inputS, minWidth: 140 } }),
              React.createElement('input', { type: 'password', value: form.proxyPassword, onChange: setF('proxyPassword'), placeholder: form.proxyPasswordSet ? tr('settings.secretSavedPlaceholder') : 'Jump password', style: { ...inputS, minWidth: 140 }, title: form.proxyPasswordSet ? tr('settings.proxyPwdSavedHint') : '' })), 'pu'),
            row(tr('settings.proxyKey'), React.createElement('input', { value: form.proxyKey, onChange: setF('proxyKey'), placeholder: 'Jump private key path (optional)', style: inputS }), 'pk'),
            // Issue #54: where "远程 DSH 界面" gets its remote dsh. The README
            // pointed at `webAttachCommand` and there was no field for it.
            row(tr('settings.webAttachCmd'), React.createElement('input', { value: form.webAttachCommand || '', onChange: setF('webAttachCommand'), placeholder: tr('settings.webAttachCmdPlaceholder'), style: inputS }), 'wac'),
            React.createElement('div', { style: { paddingLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, opacity: 0.7 } }, tr('settings.webAttachCmdHint')),
            // Issue #125: reuse a resident remote `dsh web` instead of always
            // spawning a twin that shares its DSH_HOME (also the only attach
            // path that needs no POSIX shell on the remote).
            row(tr('settings.webAttachDiscover'), React.createElement('input', { 'data-testid': 'web-attach-discover-command', value: form.webAttachDiscoverCommand || '', onChange: setF('webAttachDiscoverCommand'), placeholder: tr('settings.webAttachDiscoverPlaceholder'), style: inputS }), 'wad'),
            React.createElement('div', { style: { paddingLeft: LABEL_W + 12, marginBottom: 8, fontSize: 11, lineHeight: 1.5, opacity: 0.7 } }, tr('settings.webAttachDiscoverHint')),
          ) : null,

          ),
        ) : null),
        React.createElement('div', { id: settingsId + '-tools', role: 'tabpanel', 'aria-labelledby': settingsId + '-tab-tools', hidden: settingsTab !== 'tools', className: 'dsh-rw-settings-panel dsh-rw-settings-tools', style: { display: settingsTab === 'tools' ? 'flex' : 'none' } },
        React.createElement('div', null,
          sectionToggle(webAttachOpen, setWebAttachOpen, tr('settings.webAttach'), null, sectionIcon(HostGlobeIcon)),
          webAttachOpen ? React.createElement(React.Fragment, null,
            React.createElement('div', { style: { opacity: 0.65, fontSize: 11, lineHeight: 1.5, marginBottom: 6 } }, tr('settings.webAttachHint')),
            // The URL below carries a one-time login token. It stays on loopback,
            // but a user could paste it into a chat — say so where the URL is.
            React.createElement('div', { style: { color: T.warn, fontSize: 11, lineHeight: 1.5, marginBottom: 6 } }, tr('settings.webAttachTokenWarn')),
            // Live tunnels, one row per machine.
            webAttaches.length ? webAttaches.map((a) => React.createElement('div', { key: a.machineId || a.localPort, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', fontSize: 12, flexWrap: 'wrap' } },
              React.createElement('span', { style: { color: a.active ? T.ok : T.muted } }, a.active ? '●' : '○'),
              React.createElement('code', { style: { fontFamily: 'monospace' } }, a.cleanUrl || ''),
              React.createElement('span', { style: { opacity: 0.6, fontFamily: 'monospace' } }, '→ :' + a.remotePort),
              // Issue #125: say where this tunnel came from — a reused resident
              // instance, or a fresh spawn after discovery missed/timed out.
              a.discovery && WEB_ATTACH_DISCOVERY_KEYS[a.discovery]
                ? React.createElement('span', {
                    style: { fontSize: 11, color: a.discovery === 'hit' ? T.ok : T.muted },
                  }, tr(WEB_ATTACH_DISCOVERY_KEYS[a.discovery]))
                : null,
              a.active ? React.createElement('a', {
                className: 'dsh-rw-btn dsh-rw-primary', style: { ...primaryBtnS, textDecoration: 'none' },
                // The token rides on this loopback URL only; DSH exchanges it
                // for a signed cookie and redirects to a clean '/'.
                href: a.url, target: '_blank', rel: 'noopener noreferrer',
              }, tr('settings.webAttachReopen')) : null,
              // A tunnel whose listener died (remote restart, sshd drop) keeps
              // its row so the user can see what happened and reconnect. The
              // remote process is NOT auto-restarted: that would silently
              // resurrect a server on a machine the user may be done with.
              !a.active ? React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' },
                disabled: !!webAttachBusy, onClick: () => webAttachAction('open', a.machineId),
              }, tr('settings.webAttachReconnect')) : null,
              !a.active ? React.createElement('span', { style: { color: T.muted, fontSize: 11 } }, a.error || tr('settings.webAttachDropped')) : null,
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' },
                disabled: !!webAttachBusy, onClick: () => webAttachAction('close', a.machineId) }, tr('settings.webAttachClose')),
              // Only offered for a process we started: an attach onto the user's
              // own running DSH must never signal it.
              a.managed
                ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' },
                    disabled: !!webAttachBusy, onClick: () => webAttachAction('close', a.machineId, { stopRemote: true }) }, tr('settings.webAttachCloseStop'))
                : null)) : React.createElement('div', { style: { opacity: 0.6, fontSize: 12 } }, tr('settings.webAttachNone')),
            React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' } },
              React.createElement(RwSelect, { value: webAttachMachine, options: [{ value: '', label: tr('settings.webAttachMachine') + '…' }, ...machines.map((m) => ({ value: m.id, label: `${m.name || m.host} (${m.username}@${m.host})` }))], onChange: (next) => setWebAttachMachine(next), label: tr('settings.webAttachMachine'), style: { maxWidth: 200 } }),
              React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS,
                disabled: !!webAttachBusy || !webAttachMachine,
                // The machine is named explicitly in the request, so attaching
                // never has to move the user's "current machine" selection.
                onClick: () => webAttachAction('open', webAttachMachine),
              }, webAttachBusy.endsWith(':open') ? tr('settings.webAttachOpening') : tr('settings.webAttachOpen'))),
            React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' } },
              React.createElement('input', { className: 'dsh-rw-input', value: webAttachExisting, onChange: (e) => setWebAttachExisting(e.target.value), placeholder: tr('settings.webAttachExisting'), style: { ...inputS, flex: 1, minWidth: 260 } }),
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' },
                disabled: !!webAttachBusy || !webAttachMachine || !webAttachExisting.trim(),
                onClick: () => webAttachAction('open', webAttachMachine, { existingUrl: webAttachExisting.trim() }).then(() => setWebAttachExisting('')) }, tr('settings.webAttachExistingGo'))),
            webAttachErr ? React.createElement('div', { style: { color: T.danger, fontSize: 12, marginTop: 6, wordBreak: 'break-all' } }, tr('settings.webAttachFailed') + webAttachErr) : null,
          ) : null,
        ),
        React.createElement('div', null,
          sectionToggle(fwdOpen, setFwdOpen, tr('settings.forwards'), null, sectionIcon(HostForwardIcon)),
          fwdOpen ? React.createElement(React.Fragment, null,
            React.createElement('div', { style: { opacity: 0.65, fontSize: 11, lineHeight: 1.5, marginBottom: 8 } }, tr('settings.forwardsHint')),
            forwards.length ? forwards.map((f) => {
              const busy = !!fwdBusy[f.id]
              const editing = fwdEditId === f.id
              const owner = machines.find((m) => m.id === f.machineId)
              const ownerName = (owner && (owner.name || owner.host)) || f.machineId || tr('settings.fwdHostUnknown')
              const otherMachine = !!f.machineId && f.machineId !== currentId
              const currentOwner = machines.find((m) => m.id === currentId)
              const currentName = (currentOwner && (currentOwner.name || currentOwner.host)) || currentId || tr('settings.fwdHostUnknown')
              return React.createElement('div', {
                key: f.id, className: 'dsh-rw-row', 'data-fwd-editing': editing ? 'true' : undefined,
                'aria-current': editing ? 'true' : undefined,
                style: {
                  display: 'flex', gap: 8, rowGap: 4, alignItems: 'center', flexWrap: 'wrap', padding: '6px 8px', margin: '0 -8px', fontSize: 12, fontFamily: 'monospace',
                  // The row the form below is editing must stay identifiable while
                  // the user is typing in fields that hide the original values.
                  borderRadius: 6, transition: 'background .12s ease, box-shadow .12s ease',
                  background: editing ? T.bg2 : undefined,
                  boxShadow: editing ? 'inset 3px 0 0 ' + T.primary : undefined,
                },
              },
                React.createElement('span', { style: { color: f.active ? T.ok : T.muted } }, f.active ? '●' : '○'),
                React.createElement('span', {
                  title: f.direction === 'reverse' ? tr('settings.fwdDirReverse') : tr('settings.fwdDirLocal'),
                  style: { flex: '0 0 auto', color: T.muted, opacity: 0.85 },
                }, f.direction === 'reverse' ? '-R' : '-L'),
                editing ? React.createElement('span', { style: { flex: '0 0 auto', fontSize: 10, fontWeight: 600, color: T.onPrimary, background: T.primary, borderRadius: 4, padding: '0 5px', whiteSpace: 'nowrap' } }, tr('settings.fwdEditingBadge')) : null,
                React.createElement('span', {
                  title: otherMachine ? tr('settings.fwdSwitchHint', { name: ownerName, current: currentName }) : tr('settings.fwdHostHint'),
                  style: { flex: '0 1 auto', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: otherMachine ? T.warn : T.muted },
                }, ownerName + (otherMachine ? '' : ' · ' + tr('settings.fwdHostCurrent'))),
                React.createElement('span', {
                  title: tr(f.direction === 'reverse' ? 'settings.fwdReverseHint' : 'settings.fwdLocalHint'),
                  style: { flex: 1 },
                }, `127.0.0.1:${f.listenPort} → ${f.targetHost}:${f.targetPort}`),
                f.needsReconsent ? React.createElement('span', {
                  title: tr('settings.fwdLegacyHint'),
                  style: { fontSize: 10, color: T.warn, border: '1px solid ' + T.border, borderRadius: 4, padding: '0 4px', whiteSpace: 'nowrap' },
                }, tr('settings.fwdLegacyBadge')) : null,
                React.createElement(RwCheckbox, { checked: !!f.autoStart, disabled: busy, title: tr('settings.fwdAutoHint'), label: tr('settings.fwdAuto'), onChange: (next) => requestFwdAutoStart({ kind: 'row', id: f.id }, next === true, f.direction) }),
                React.createElement('button', { type: 'button', className: 'dsh-rw-btn', 'data-testid': 'fwd-edit', style: { ...buttonS, padding: '2px 8px' }, disabled: busy, title: tr('settings.fwdEditHint'), onClick: () => beginFwdEdit(f) }, tr('settings.fwdEdit')),
                f.active
                  ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' }, disabled: busy, onClick: () => fwdAction('stop', f.id) }, tr('settings.fwdStop'))
                  : React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' }, disabled: busy,
                      title: otherMachine ? tr('settings.fwdSwitchHint', { name: ownerName, current: currentName }) : tr('settings.fwdHostHint'),
                      onClick: () => (otherMachine ? fwdSwitchAndStart(f) : fwdAction('start', f.id)),
                    }, busy ? tr(otherMachine ? 'settings.fwdSwitchStarting' : 'settings.fwdStarting') : tr(otherMachine ? 'settings.fwdSwitchStart' : 'settings.fwdStart')),
                React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px' }, disabled: busy, onClick: () => fwdAction('remove', f.id) }, tr('settings.fwdRemove')))
            }) : null,
            React.createElement('div', {
              // Scroll anchor for 编辑: the form can sit below a long row list.
              id: settingsId + '-fwd-form',
              style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' },
            },
              React.createElement('div', {
                role: 'group', 'aria-label': tr('settings.forwards'),
                style: { display: 'flex', alignItems: 'stretch', flex: '0 0 auto', height: 30, border: '1px solid ' + T.border, borderRadius: T.radius, overflow: 'hidden' },
              },
              ['local', 'reverse'].map((value) => React.createElement('button', {
                key: value, type: 'button',
                'aria-pressed': fwdForm.direction === value,
                onClick: () => setFwdForm({ ...fwdForm, direction: value }),
                style: {
                  border: 'none', cursor: 'pointer', padding: '0 8px', fontSize: 11, whiteSpace: 'nowrap',
                  background: fwdForm.direction === value ? T.primary : 'transparent',
                  color: fwdForm.direction === value ? T.onPrimary : T.muted,
                },
              }, tr(value === 'local' ? 'settings.fwdSideLocal' : 'settings.fwdSideReverse')))),
              React.createElement('input', { className: 'dsh-rw-input', value: fwdForm.listenPort, onChange: (e) => setFwdForm({ ...fwdForm, listenPort: e.target.value }), placeholder: tr('settings.fwdListen'), style: { ...inputS, flex: '0 0 90px', width: 90, minWidth: 0, boxSizing: 'border-box', padding: '6px 8px' } }),
              React.createElement('span', { style: { opacity: 0.55, fontSize: 12, flex: '0 0 auto' } }, '→'),
              React.createElement('input', { className: 'dsh-rw-input', value: fwdForm.targetHost, onChange: (e) => setFwdForm({ ...fwdForm, targetHost: e.target.value }), placeholder: tr('settings.fwdTargetHost'), style: { ...inputS, flex: '1 1 100px', width: 'auto', minWidth: 90, maxWidth: 240, boxSizing: 'border-box', padding: '6px 8px' } }),
              React.createElement('span', { style: { opacity: 0.55, fontSize: 12, flex: '0 0 auto' } }, ':'),
              React.createElement('input', { className: 'dsh-rw-input', value: fwdForm.targetPort, onChange: (e) => setFwdForm({ ...fwdForm, targetPort: e.target.value }), placeholder: tr('settings.fwdTargetPort'), style: { ...inputS, flex: '0 0 72px', width: 72, minWidth: 0, boxSizing: 'border-box', padding: '6px 8px' } })),
            // Fields on their own row, then the option + primary action: this is
            // the plugin's existing form pattern (.dsh-rw-settings-editor-actions
            // right-aligns its primary button), and it keeps 添加转发 from sitting
            // alone on a wrapped third line.
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 } },
                // Which host this tunnel belongs to. Without it the form silently
                // attached the forward to whatever machine happened to be
                // connected, so a host that was not connected yet could never be
                // given one.
                React.createElement('label', { htmlFor: settingsId + '-fwd-host', style: { fontSize: 12, display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap', color: T.muted } }, tr('settings.fwdHost')),
                React.createElement('select', {
                  id: settingsId + '-fwd-host', className: 'dsh-rw-input', 'data-testid': 'fwd-host',
                  value: fwdForm.machineId,
                  onChange: (e) => setFwdForm({ ...fwdForm, machineId: e.target.value }),
                  disabled: !machines.length,
                  title: tr('settings.fwdHostHint'),
                  'aria-label': tr('settings.fwdHost'),
                  style: { ...inputS, maxWidth: 260, minWidth: 130, padding: '6px 8px' },
                },
                !machines.length ? React.createElement('option', { value: '' }, tr('settings.fwdHostEmpty')) : null,
                machines.map((m) => React.createElement('option', { key: m.id, value: m.id },
                  `${m.name || m.host} (${m.username || 'root'}@${m.host})` + (m.id === currentId ? ' · ' + tr('settings.fwdHostCurrent') : '')))),
                React.createElement(RwCheckbox, { checked: fwdForm.autoStart, label: tr('settings.fwdAuto'), onChange: (next) => requestFwdAutoStart({ kind: 'form' }, next === true, fwdForm.direction) })),
              React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                fwdEditId ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: cancelFwdEdit, disabled: !!fwdBusy[fwdEditId] }, tr('settings.fwdCancelEdit')) : null,
                React.createElement('button', {
                  type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS,
                  onClick: () => (fwdEditId ? fwdSaveEdit() : fwdDefine()),
                  disabled: !fwdForm.listenPort || !fwdForm.machineId || !!fwdBusy[fwdEditId],
                  title: !fwdForm.listenPort ? tr('settings.fwdNeedsPort') : !fwdForm.machineId ? tr('settings.fwdHostNeeds') : (fwdEditId ? tr('settings.fwdEditHint') : tr('settings.fwdAddHint')),
                }, fwdEditId ? tr('settings.fwdSaveChanges') : tr('settings.fwdAdd')))),
            React.createElement('div', { style: { opacity: 0.6, fontSize: 11, lineHeight: 1.5, marginTop: 6 } },
              tr(fwdForm.direction === 'reverse' ? 'settings.fwdReverseHint' : 'settings.fwdLocalHint')),
          ) : null,
        ),
        React.createElement('div', null,
          sectionToggle(raOpen, openRaSection, tr('settings.remoteAgents'), null, sectionIcon(HostSlidersIcon)),
          raOpen
            ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 } },
              React.createElement('div', { style: { fontSize: 12, color: T.muted, lineHeight: 1.5 } }, tr('settings.remoteAgentsHint')),
              !machines.length
                ? React.createElement('div', { style: { fontSize: 12, opacity: 0.65 } }, tr('settings.remoteAgentsEmpty'))
                : React.createElement(React.Fragment, null,
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    React.createElement('label', { htmlFor: settingsId + '-ra-host', style: { fontSize: 12, color: T.muted, whiteSpace: 'nowrap' } }, tr('settings.remoteAgentsMachine')),
                    React.createElement('select', {
                      id: settingsId + '-ra-host', className: 'dsh-rw-input', 'data-testid': 'remote-agents-host',
                      value: raMachineId || currentId || (machines[0] && machines[0].id) || '',
                      onChange: (e) => { setRaMachineId(e.target.value); setRaResults([]); setRaErr('') },
                      style: { ...inputS, maxWidth: 280, minWidth: 150, padding: '6px 8px' },
                    },
                    machines.map((m) => React.createElement('option', { key: m.id, value: m.id },
                      `${m.name || m.alias || m.host} (${m.username || 'root'}@${m.alias || m.host})`)))),
                  React.createElement('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' } },
                    (raDrivers.length ? raDrivers : [
                      { id: 'dsh-headless', label: 'DSH Headless', defaultSelected: true, packageName: '@deepseek-ai/dsh' },
                      { id: 'pi', label: 'Pi Coding Agent', defaultSelected: false, packageName: '@earendil-works/pi-coding-agent' },
                    ]).map((d) => React.createElement(RwCheckbox, {
                      key: d.id,
                      checked: raSelected.includes(d.id),
                      label: `${d.label || d.id}` + (d.defaultSelected ? ` (${tr('settings.remoteAgentsDefault')})` : ''),
                      onChange: (next) => toggleRaDriver(d.id, next === true),
                    }))),
                  React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                    React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: raBusy,
                      onClick: () => runRaInstall(true),
                    }, raBusy ? tr('settings.remoteAgentsBusy') : tr('settings.remoteAgentsProbe')),
                    React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, disabled: raBusy || raSelected.length === 0,
                      onClick: () => runRaInstall(false),
                    }, raBusy ? tr('settings.remoteAgentsBusy') : tr('settings.remoteAgentsInstall'))),
                  raErr ? React.createElement('div', { style: { fontSize: 12, color: T.warn, wordBreak: 'break-word' } }, raErr) : null,
                  raResults.length
                    ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontFamily: 'monospace' } },
                      raResults.map((r) => React.createElement('div', { key: r.driver, style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' } },
                        React.createElement('strong', null, r.label || r.driver),
                        React.createElement('span', { style: { color: r.status === 'failed' ? T.warn : (r.status === 'not-installed' ? T.muted : T.ok) } },
                          r.status === 'already-installed' ? tr('settings.remoteAgentsStatusInstalled')
                            : r.status === 'installed' ? tr('settings.remoteAgentsStatusNew')
                              : r.status === 'not-installed' ? tr('settings.remoteAgentsStatusMissing')
                                : tr('settings.remoteAgentsStatusFailed')),
                        r.version ? React.createElement('span', { style: { color: T.muted } }, r.version) : null,
                        r.path ? React.createElement('span', { style: { color: T.muted, wordBreak: 'break-all' } }, r.path) : null,
                        r.error ? React.createElement('span', { style: { color: T.warn, wordBreak: 'break-word' } }, r.error) : null)))
                    : null),
            )
            : null,
        ),
        React.createElement('div', null,
          sectionToggle(raTasksOpen, openRaTasksSection,
            tr('settings.remoteTasks') + (raInbox.length ? ` (${raInbox.length})` : ''),
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 12, marginLeft: 'auto' },
              disabled: raTasksBusy,
              onClick: (e) => { e.stopPropagation(); loadRemoteTasks() },
            }, tr('settings.remoteTasksRefresh')),
            sectionIcon(HostLogIcon)),
          raTasksOpen
            ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 } },
              React.createElement('div', { style: { fontSize: 12, color: T.muted, lineHeight: 1.5 } }, tr('settings.remoteTasksHint')),
              raInbox.length
                ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid ' + T.border, borderRadius: 6 } },
                  React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: T.warn } }, `${tr('settings.remoteTasksInbox')} (${raInbox.length})`),
                  raInbox.map((item) => React.createElement('div', { key: item.planId, style: { fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    React.createElement('strong', null, `[${item.status}]`),
                    React.createElement('span', null, `${item.driver} @ ${item.target}:${item.cwd}`),
                    React.createElement('span', { style: { color: T.muted } }, (item.walkthrough && item.walkthrough.summary) || item.label || item.planId))))
                : null,
              !raPlans.length
                ? React.createElement('div', { style: { fontSize: 12, opacity: 0.65 } }, tr('settings.remoteTasksEmpty'))
                : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  raPlans.slice(0, 10).map((p) => {
                    const artifacts = Array.isArray(p.artifacts) ? p.artifacts : []
                    const verifyArt = [...artifacts].reverse().find((a) => a && a.type === 'verify') || null
                    const measureArt = [...artifacts].reverse().find((a) => a && a.type === 'measurements') || null
                    return React.createElement('div', { key: p.planId, style: { padding: '6px 8px', border: '1px solid ' + T.border, borderRadius: 6, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 } },
                      React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' } },
                        React.createElement('strong', { style: { color: (p.status === 'COMPLETED' || p.status === 'VERIFIED') ? T.ok : (p.status === 'FAILED' || p.status === 'TIMED_OUT' || p.status === 'TARGET_CHANGED' ? T.warn : T.fg) } }, p.status),
                        React.createElement('span', { style: { fontFamily: 'monospace' } }, p.driver),
                        React.createElement('span', { style: { color: T.muted } }, `${p.target}:${p.cwd}`),
                        React.createElement('span', { style: { color: T.muted } }, `${tr('settings.remoteTasksSessions')}: ${p.sessionCount || 0}`),
                        (p.repairLimit > 0 || p.repairRounds > 0)
                          ? React.createElement('span', { style: { color: T.muted, fontFamily: 'monospace' } }, `repair: ${p.repairRounds || 0}/${p.repairLimit || 0}`)
                          : null),
                      (p.walkthrough && p.walkthrough.summary)
                        ? React.createElement('div', { style: { color: T.fg, lineHeight: 1.45, wordBreak: 'break-word' } }, p.walkthrough.summary)
                        : null,
                      (p.walkthrough && p.walkthrough.checklist && p.walkthrough.checklist.total > 0)
                        ? React.createElement('div', { style: { fontFamily: 'monospace', fontSize: 11, color: p.walkthrough.checklist.pending === 0 ? T.ok : T.muted } },
                          `TASK.md: ${p.walkthrough.checklist.completed}/${p.walkthrough.checklist.total}`)
                        : null,
                      verifyArt
                        ? React.createElement('div', { style: { fontFamily: 'monospace', fontSize: 11, color: verifyArt.ok ? T.ok : T.warn } },
                          `${tr('settings.remoteTasksVerify')}: ${verifyArt.ok ? 'PASS' : 'FAIL'} (${verifyArt.command})`)
                        : null,
                      measureArt && Array.isArray(measureArt.results)
                        ? React.createElement('div', { style: { fontFamily: 'monospace', fontSize: 11, display: 'flex', gap: 8, flexWrap: 'wrap' } },
                          React.createElement('span', { style: { color: measureArt.ok ? T.ok : T.warn } }, `${tr('settings.remoteTasksMeasure')}: ${measureArt.ok ? 'PASS' : 'DRIFT'}`),
                          measureArt.results.map((m, idx) => React.createElement('span', { key: idx, style: { color: m.ok ? T.muted : T.warn } },
                            `${m.name}=${m.value !== null ? m.value + (m.unit || '') : 'n/a'}${m.driftPct !== null ? ` (${m.driftPct >= 0 ? '+' : ''}${m.driftPct}%)` : ''}`)))
                        : null)
                  })),
            )
            : null,
        ),
        React.createElement('div', null,
          sectionToggle(auditOpen, setAuditOpen, tr('settings.audit'),
            React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%', gap: 6, marginLeft: 'auto' } },
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 12 }, onClick: (e) => { e.stopPropagation(); api('GET', '/dsh-remote/audit?limit=30').then((r) => { setAuditLines(r.lines || []); if (r && r.file) setAuditFile(String(r.file)) }).catch(() => {}) } }, tr('settings.auditRefresh')),
              React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 12 },
                title: tr('settings.auditOpenHint'),
                onClick: (e) => {
                  e.stopPropagation()
                  setAuditMsg('')
                  api('POST', '/dsh-remote/audit', { action: 'open' })
                    .then((r) => { if (r && r.file) setAuditFile(String(r.file)); setAuditMsg(tr('settings.auditOpened', { file: (r && r.file) || auditFile })) })
                    .catch((err) => setAuditMsg(tr('settings.auditOpenFailed', { msg: String((err && err.message) || err) })))
                },
              }, tr('settings.auditOpen')),
              React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 12 },
                title: tr('settings.auditRevealHint'),
                onClick: (e) => {
                  e.stopPropagation()
                  setAuditMsg('')
                  api('POST', '/dsh-remote/audit', { action: 'reveal' })
                    .then((r) => { if (r && r.file) setAuditFile(String(r.file)); setAuditMsg(tr('settings.auditRevealed', { file: (r && r.file) || auditFile })) })
                    .catch((err) => setAuditMsg(tr('settings.auditOpenFailed', { msg: String((err && err.message) || err) })))
                },
              }, tr('settings.auditReveal'))),
            sectionIcon(HostLogIcon)),
          auditOpen
            ? React.createElement(React.Fragment, null,
              // The path is always shown: even where the OS cannot open it (headless
              // host), the user can copy it into their own editor.
              auditFile
                ? React.createElement('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 4, fontFamily: 'monospace', wordBreak: 'break-all' } }, auditFile)
                : null,
              auditMsg ? React.createElement('div', { style: { fontSize: 11, marginBottom: 4, lineHeight: 1.5, wordBreak: 'break-all', color: /无法|failed|error/i.test(auditMsg) ? T.warn : T.ok } }, auditMsg) : null,
              auditLines.length
                ? React.createElement('div', { style: { maxHeight: 180, overflowY: 'auto', fontSize: 11, fontFamily: 'monospace', lineHeight: 1.6 } },
                    auditLines.map((l, i) => React.createElement('div', { key: i, title: String(l), style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, fmtAuditLine(l))))
                : React.createElement('div', { style: { opacity: 0.6, fontSize: 12 } }, tr('settings.auditEmpty')))
            : null,
        ),
        React.createElement('div', null,
          sectionToggle(cleanupOpen, openCleanupSection, tr('settings.cleanup'),
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 12, marginLeft: 'auto' },
              onClick: (e) => { e.stopPropagation(); loadCleanup() },
            }, tr('settings.cleanupRefresh')),
            sectionIcon(HostCleanupIcon)),
          cleanupOpen
            ? (cleanupRows.length
              ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  cleanupRows.map((row) => React.createElement('div', {
                    key: row.localMirror,
                    style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px', borderRadius: 6, border: '1px solid ' + T.border, fontSize: 12 },
                  },
                    React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                      React.createElement('div', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || row.machineName || row.host),
                      React.createElement('code', { style: { fontSize: 11, opacity: 0.7, wordBreak: 'break-all' } }, row.remotePath)),
                    React.createElement('span', { style: { fontSize: 11, opacity: 0.65, flexShrink: 0, whiteSpace: 'nowrap' } },
                      humanSize(row.mirrorBytes) + (row.mirrorSizeTruncated ? '+' : '') + ' · ' + row.sessionCount + tr('settings.cleanupChats') + (row.liveSessionCount > 0 ? ' · ' + tr('settings.cleanupLive') : '')),
                    React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 11 },
                      disabled: cleanupBusy !== '', title: tr('settings.cleanupSessionsHint'),
                      onClick: () => cleanupAct(row, 'sessions'),
                    }, tr('settings.cleanupSessions')),
                    React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 11 },
                      disabled: cleanupBusy !== '', title: tr('settings.cleanupRecentHint'),
                      onClick: () => cleanupAct(row, 'recent'),
                    }, tr('settings.cleanupRecent')),
                    React.createElement('button', {
                      type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 8px', fontSize: 11, color: T.dangerText },
                      disabled: cleanupBusy !== '', title: tr('settings.cleanupAllHint'),
                      onClick: () => cleanupAct(row, 'all'),
                    }, tr('settings.cleanupAll')))))
              : React.createElement('div', { style: { opacity: 0.6, fontSize: 12 } }, tr('settings.cleanupEmpty')))
            : null,
          cleanupOpen && cleanupMsg
            ? React.createElement('div', { style: { fontSize: 11, marginTop: 6, lineHeight: 1.5, wordBreak: 'break-all', color: /失败|failed|拒绝|busy/i.test(cleanupMsg) ? T.warn : T.ok } }, cleanupMsg)
            : null,
        ),
        null),
        React.createElement('div', { id: settingsId + '-preferences', role: 'tabpanel', 'aria-labelledby': settingsId + '-tab-preferences', hidden: settingsTab !== 'preferences', className: 'dsh-rw-settings-panel', style: { display: settingsTab === 'preferences' ? 'flex' : 'none' } },
        React.createElement('div', null,
          React.createElement('div', { style: { marginBottom: 12, fontSize: 13, fontWeight: 600 } }, tr('settings.update')),
          React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 } },
            upd
              ? React.createElement('span', { style: { opacity: 0.85 } },
                  'v' + upd.current,
                  upd.updateAvailable ? React.createElement('b', { style: { color: T.ok, marginLeft: 6 } }, '→ v' + upd.latest) : null)
              : React.createElement('span', { style: { opacity: 0.6 } }, tr('settings.updateChecking')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 10px' }, onClick: () => checkUpdate(false), disabled: updBusy }, updBusy ? tr('settings.checking') : tr('settings.checkUpdate')),
            upd && upd.updateAvailable
              ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: { ...primaryBtnS, padding: '2px 10px' }, onClick: applyUpdateNow, disabled: updBusy }, tr('settings.updateNow'))
              : null,
          ),
          React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12 } },
            React.createElement('span', { style: { opacity: 0.8 } }, tr('settings.updateMode')),
            ['manual', 'auto', 'off'].map((m) =>
              React.createElement('button', {
                key: m, style: { ...buttonS, padding: '2px 10px', fontWeight: updMode === m ? 700 : 400, color: updMode === m ? T.ok : 'inherit' },
                onClick: () => saveUpdateMode(m), disabled: updBusy,
              }, m === 'manual' ? tr('settings.modeManual') : m === 'auto' ? tr('settings.modeAuto') : tr('settings.modeOff')),
            ),
          ),
          upd?.autoUpdate
            ? React.createElement('div', { role: 'status', style: { marginTop: 8, fontSize: 12, lineHeight: 1.6, color: upd.autoUpdate.error ? T.warn : 'inherit' } },
                tr(({ idle: 'settings.autoUpdate.idle', checking: 'settings.autoUpdate.checking', downloading: 'settings.autoUpdate.downloading', reloading: 'settings.autoUpdate.reloading', current: 'settings.autoUpdate.current', paused: 'settings.autoUpdate.paused', unsupported: 'settings.autoUpdate.unsupported', 'restart-required': 'settings.autoUpdate.restart-required', error: 'settings.autoUpdate.error' })[upd.autoUpdate.phase] || 'settings.autoUpdate.idle'),
                upd.autoUpdate.error ? '：' + upd.autoUpdate.error : '',
                updMode === 'auto' && upd.autoUpdate.nextCheckAt ? ' · ' + tr('settings.nextUpdateCheck', { time: new Date(upd.autoUpdate.nextCheckAt).toLocaleTimeString() }) : '')
            : null,
          React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12 } },
            // Host Switch when shipped: its onChange hands back a bare boolean
            // and it does not forward unknown props, so the stable test id lives
            // on the tight wrapper span. The caption keeps label-like behaviour
            // (click toggles) so the swap is purely visual. Every other host gets
            // the unified checkbox under the same wrapper: one id on either path.
            HostSwitch
              ? React.createElement('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', opacity: 0.85 } },
                  React.createElement('span', { 'data-testid': 'explorer-auto-open', style: { display: 'inline-flex' } },
                    React.createElement(HostSwitch, {
                      checked: explorerAuto,
                      label: tr('settings.explorerAutoOpen'),
                      onChange: (on) => applyExplorerAutoOpen(on === true),
                    })),
                  React.createElement('span', { style: { cursor: 'pointer' }, onClick: () => applyExplorerAutoOpen(!explorerAuto) }, tr('settings.explorerAutoOpen')),
                )
              : React.createElement('span', { 'data-testid': 'explorer-auto-open', style: { display: 'inline-flex', opacity: 0.85 } }, React.createElement(RwCheckbox, { checked: explorerAuto, label: tr('settings.explorerAutoOpen'), onChange: (on) => applyExplorerAutoOpen(on === true) })),
          ),
          React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12 } },
            // Issue #279: offer the IDE-mode button only when the user wants it
            // — the layout itself keeps working for those who already use it.
            // Branch structure follows the auto-open row above: host Switch when
            // shipped, the unified checkbox under the same wrapper otherwise.
            HostSwitch
              ? React.createElement('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', opacity: 0.85 } },
                  React.createElement('span', { 'data-testid': 'ide-toggle-visible', style: { display: 'inline-flex' } },
                    React.createElement(HostSwitch, {
                      checked: ideVisible,
                      label: tr('settings.ideToggleVisible'),
                      onChange: (on) => ideToggleSetVisible(on === true),
                    })),
                  React.createElement('span', { style: { cursor: 'pointer' }, onClick: () => ideToggleSetVisible(!ideVisible) }, tr('settings.ideToggleVisible')),
                )
              : React.createElement('span', { 'data-testid': 'ide-toggle-visible', style: { display: 'inline-flex', opacity: 0.85 } }, React.createElement(RwCheckbox, { checked: ideVisible, label: tr('settings.ideToggleVisible'), onChange: (on) => ideToggleSetVisible(on === true) })),
          ),
          upd?.lastReload?.ok === false
            ? React.createElement('div', { role: 'status', style: { marginTop: 8, fontSize: 12, lineHeight: 1.6, color: T.warn } }, tr('settings.updateReloadFailed', { reason: upd.lastReload.reason || '' }))
            : null,
          upd && upd.pendingReload
            ? React.createElement('div', { style: { marginTop: 6, fontSize: 12, color: T.warn } },
                tr('settings.updatePendingReload', { disk: upd.disk, loaded: upd.loaded }))
            : null,
          upd && upd.selfUpdateAllowed === false
            ? React.createElement('div', { style: { marginTop: 6, fontSize: 12, color: T.warn } },
                tr('settings.selfUpdateBlocked'))
            : null,
          updMsg ? React.createElement('div', { style: { marginTop: 6, fontSize: 12, color: updMsg.startsWith('✅') ? T.ok : 'inherit', opacity: 0.9 } }, updMsg) : null,
          habitat && habitat.supported !== false
            ? React.createElement('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid ' + T.rule } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
                  React.createElement('span', { style: { fontSize: 13, fontWeight: 600 } }, tr('settings.habitatTitle')),
                  React.createElement('a', { href: 'https://flymysql.github.io/Habitat/', target: '_blank', rel: 'noopener noreferrer', style: { fontSize: 11, color: T.secondary, marginLeft: 'auto' } }, tr('settings.habitatDocs')),
                ),
                React.createElement('div', { style: { fontSize: 12, opacity: 0.8, lineHeight: 1.5, marginBottom: 8 } }, tr('settings.habitatDesc')),
                React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 } },
                  React.createElement('span', { role: 'status', style: { opacity: 0.9, color: habitat.status === 'ready' ? T.ok : habitat.status === 'error' ? T.warn : 'inherit' } },
                    habitat.status === 'ready'
                      ? tr('settings.habitatReady', { version: habitat.version || 'latest' })
                      : habitat.status === 'restart-required'
                        ? tr('settings.habitatRestart', { version: habitat.version || 'latest' })
                        : habitat.status === 'installing' || habitatBusy
                          ? tr('settings.habitatInstalling')
                          : habitat.status === 'disabled-by-user'
                            ? tr('settings.habitatDisabledByUser')
                            : tr('settings.habitatNotInstalled')),
                  !habitat.installed && habitat.status !== 'installing'
                    ? React.createElement('button', {
                        type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '2px 10px' },
                        disabled: habitatBusy, onClick: installHabitatNow,
                      }, habitatBusy ? tr('settings.habitatInstallingBtn') : tr('settings.habitatInstallBtn'))
                    : null,
                ),
                (habitatMsg || habitat.error)
                  ? React.createElement('div', { style: { marginTop: 6, fontSize: 12, color: T.warn } }, habitatMsg || tr('settings.habitatInstallFail', { msg: habitat.error }))
                  : null,
              )
            : null,
        )),
        React.createElement('div', { style: { display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: T.secondary, borderTop: '1px solid ' + T.rule, paddingTop: 14 } },
          React.createElement('span', {}, tr('settings.like')),
          React.createElement('a', { href: 'https://github.com/flymysql/dsh-remote', target: '_blank', rel: 'noopener noreferrer', style: { color: 'inherit' } }, tr('settings.star')),
          React.createElement('span', {}, '·'),
          React.createElement('a', { href: 'https://github.com/flymysql/dsh-remote/issues/new', target: '_blank', rel: 'noopener noreferrer', style: { color: 'inherit' } }, tr('settings.feedback')),
          React.createElement('span', { style: { marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' } }, 'dsh-remote v' + CLIENT_VERSION),
        ),
        settingsMenu && HostMenu ? React.createElement(HostMenu, {
          open: true, portal: true,
          // Anchor the popup to the `...` button itself, right-aligned under it,
          // and hand focus back to that button when the menu closes.
          anchor: null, anchorRef: settingsMenu.anchorRef,
          getAnchorRect: settingsMenu.getAnchorRect,
          returnFocus: () => settingsMenu.el,
          align: 'end', side: 'bottom',
          // A discovered alias has no registry record to delete: 编辑 is the only
          // action it can offer, exactly like the saved rows' first item.
          items: settingsMenu.discovered
            ? [
                { id: 'edit', label: tr('settings.edit') },
                { id: 'hide', label: tr('settings.hideHost'), disabled: !!hideBusy },
              ]
            : [
                ...(settingsMenu.machine.id !== currentId ? [{ id: 'set-current', label: currentBusy === settingsMenu.machine.id ? tr('settings.settingCurrent') : tr('settings.setCurrent'), disabled: !!currentBusy }] : []),
                { id: 'edit', label: tr('settings.edit') },
                { id: 'hide', label: tr('settings.hideHost'), disabled: !!hideBusy },
                { id: 'delete', label: tr('settings.delete'), danger: true },
              ],
          onClose: () => setSettingsMenu(null),
          onSelect: id => { const menu = settingsMenu; setSettingsMenu(null); if (id === 'set-current') setCurrentFromMenu(menu.machine); else if (id === 'edit') startEdit(menu.machine); else if (id === 'hide') setHostHidden({ id: menu.discovered ? undefined : menu.machine.id, alias: menu.discovered ? menu.machine.host : undefined, hidden: true, label: menu.machine.name || menu.machine.host }); else if (id === 'delete') del(menu.machine.id) },
        }) : null)
    }

    // ── Unified picker (fill the directory-flow holes) ───────────────────
    function parseLs(text) {
      const out = []
      for (const ln of String(text || '').split('\n')) {
        const t = ln.trim()
        if (!t || !t.length || /^total\b/i.test(t)) continue
        const parts = t.split(/\s+/).filter(Boolean)
        if (parts.length < 8) continue
        const mode = parts[0]
        const name = parts.slice(8).join(' ')
        if (!name || name === '.' || name === '..') continue
        const isDir = mode.charAt(0) === 'd'
        out.push({ name, dir: isDir })
      }
      return out
    }

    // Clickable breadcrumb of the current remote path. Windows remotes show a
    // "This PC" root and `\` separators (此电脑 / C:\ / Users / dev); POSIX `/`.
    function breadcrumb(active, cur, win, jumpTo) {
      const raw = String(cur || '')
      const isWinPath = win && (raw === '' || /^[a-zA-Z]:/.test(raw))
      const rootLabel = isWinPath ? tr('picker.thisPc') : '/'
      const crumbs = []
      const atRoot = raw === '' || (!isWinPath && raw === '/')
      const rootStyle = { cursor: active ? 'pointer' : 'default', color: atRoot ? T.label : T.muted, fontWeight: atRoot ? 600 : 400, whiteSpace: 'nowrap' }
      crumbs.push(React.createElement('span', { key: 'root', className: 'dsh-rw-picker-crumb', style: rootStyle, onClick: active ? () => jumpTo('') : undefined }, rootLabel))
      if (isWinPath && raw !== '') {
        const driveM = raw.match(/^([a-zA-Z]):(.*)$/)
        const drive = driveM[1].toUpperCase() + ':\\'
        crumbs.push(React.createElement('span', { key: 'sep0', className: 'dsh-rw-picker-crumb-sep' }, '\\'))
        crumbs.push(React.createElement('span', { key: 'drive', className: 'dsh-rw-picker-crumb', style: { cursor: active ? 'pointer' : 'default', color: raw === drive ? T.label : T.muted, fontWeight: raw === drive ? 600 : 400, whiteSpace: 'nowrap' }, onClick: active ? () => jumpTo(drive) : undefined }, drive))
        let acc = drive
        for (const s of (driveM[2] || '').split('\\')) {
          if (!s) continue
          const first = acc === drive
          acc += s + '\\'
          const target = acc.slice(0, -1)
          if (!first) crumbs.push(React.createElement('span', { key: 's|' + target, className: 'dsh-rw-picker-crumb-sep' }, '\\'))
          crumbs.push(React.createElement('span', { key: target, className: 'dsh-rw-picker-crumb', style: { cursor: active ? 'pointer' : 'default', color: target === raw ? T.label : T.muted, fontWeight: target === raw ? 600 : 400, whiteSpace: 'nowrap' }, onClick: active ? () => jumpTo(target) : undefined }, s))
        }
      } else if (!isWinPath && raw !== '' && raw !== '/') {
        const segs = raw.replace(/\/+$/, '').split('/').filter(Boolean)
        let acc = ''
        segs.forEach((s, idx) => {
          acc += '/' + s
          const target = acc
          if (idx > 0) crumbs.push(React.createElement('span', { key: s + '|' + acc, className: 'dsh-rw-picker-crumb-sep' }, '/'))
          crumbs.push(React.createElement('span', { key: acc, className: 'dsh-rw-picker-crumb', style: { cursor: active ? 'pointer' : 'default', color: acc === raw ? T.label : T.muted, fontWeight: acc === raw ? 600 : 400, whiteSpace: 'nowrap' }, onClick: active ? () => jumpTo(target) : undefined }, s))
        })
      }
      if (crumbs.length === 1 && isWinPath) crumbs.push(React.createElement('span', { key: 'empty', style: { color: T.muted, paddingLeft: 4 } }, tr('picker.chooseDrive')))
      return React.createElement('span', { key: 'crumb', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', maxWidth: '100%' } }, crumbs)
    }

    function ProjectOpenError({ error }) {
      if (!error) return null
      const cancelled = error === tr('project.cancelled')
      const key = /host.?key|fingerprint|主机密钥|指纹/i.test(error) ? 'project.hostKeyHelp'
        : /auth|password|credential|认证|密码|私钥/i.test(error) ? 'project.authHelp'
        : /not a directory|no such file|目录|ENOENT/i.test(error) ? 'project.pathHelp'
        : 'project.networkHelp'
      return React.createElement('div', { role: cancelled ? 'status' : 'alert', style: { padding: '10px 12px', border: '1px solid ' + T.border, borderRadius: 8, color: cancelled ? T.muted : T.danger, fontSize: 12, lineHeight: 1.6, overflowWrap: 'anywhere' } },
        React.createElement('div', { style: { fontWeight: 600 } }, cancelled ? error : tr('project.failed')),
        !cancelled ? React.createElement(React.Fragment, null,
          React.createElement('div', {}, tr(key)),
          React.createElement('div', { style: { marginTop: 4 } }, React.createElement(RwDetails, { title: tr('project.details') }, React.createElement('div', { style: { whiteSpace: 'pre-wrap', fontFamily: 'monospace', paddingTop: 6 } }, error)))) : null)
    }

    // Local bookmarks only. Never store editable labels, commands, paths, logs
    // or an executable plan. Rebuild display names from the current registry.
    const recentJobKey = () => 'dsh-remote.jobs.v1:' + apiPath('/dsh-remote/studio')
    function recentStudioJobs() {
      try {
        const items = JSON.parse(window.localStorage.getItem(recentJobKey()))
        if (Array.isArray(items)) return items.slice(0, 24).filter(item =>
          typeof item?.sessionId === 'string' && item.sessionId.length > 0 && item.sessionId.length < 256 &&
          typeof item.jobId === 'string' && typeof item.scope === 'string' && typeof item.workspaceId === 'string' &&
          typeof item.targetRevision === 'string' && /^[a-f0-9]{32}$/.test(item.jobId) && /^[a-f0-9]{64}$/.test(item.scope) &&
          /^ws_[a-f0-9]{24}$/.test(item.workspaceId) && /^rev_[a-f0-9]{16}$/.test(item.targetRevision) &&
          Number.isFinite(item.at) && item.at > 0 && item.at <= 8640000000000000)
          .map(({ sessionId, jobId, scope, workspaceId, targetRevision, at }) => ({ sessionId, jobId, scope, workspaceId, targetRevision, at }))
      } catch { /* storage blocked or corrupt */ }
      return []
    }
    function rememberStudioJob(sessionId, info, job) {
      if (job?.kind === 'service' || job?.container || job?.containerId ||
          typeof job?.id !== 'string' || !/^[a-f0-9]{32}$/.test(job.id) || info?.sessionId !== sessionId) return
      const entry = { sessionId, jobId: job.id, scope: info.scope, workspaceId: info.workspaceId,
        targetRevision: info.targetRevision, at: Date.now() }
      const saved = recentStudioJobs().filter(item => item.sessionId !== sessionId || item.jobId !== job.id)
      try { window.localStorage.setItem(recentJobKey(), JSON.stringify([entry, ...saved].slice(0, 24))) } catch { /* optional */ }
    }
    function forgetStudioJob(sessionId, id) {
      const saved = recentStudioJobs().filter(item => item.sessionId !== sessionId || item.jobId !== id)
      try { window.localStorage.setItem(recentJobKey(), JSON.stringify(saved)) } catch { /* optional */ }
    }
    function taskEntries() {
      try { return SESSIONS?.list?.getSnapshot?.()?.byId || {} } catch { return {} }
    }
    function matchesTaskHost(mirror, machine) {
      const r = machine.useSshConfig && machine.sshConfigResolved
      return (mirror.alias || '') === (machine.useSshConfig ? machine.host : '') &&
        identityKeyOf(mirror.host, mirror.port, mirror.username) === identityKeyOf(r?.host || machine.host, r?.port || machine.port, r?.username || machine.username)
    }
    // A session is eligible only at a registered mirror root. Recents can
    // roll off independently, so host records don't require a browser bookmark.
    function taskSession(id, entry, machines) {
      if (!id || id.length >= 256 || /[\x00-\x1f]/.test(id) || !entry?.cwd ||
          entry.archived || entry.archivedAt || entry.hidden || MIRRORS.error) return
      const cwd = String(entry.cwd)
      const mirror = mirrorForCwd(cwd, MIRRORS.list)
      if (!mirror || !(sameMirrorDir(mirror.dir, cwd) || sameMirrorDir(mirror.realDir, cwd))) return
      const machine = machines.find(m => !m.hidden && matchesTaskHost(mirror, m))
      if (!machine) return
      const path = mirror.remotePath
      return { machine, path, title: String(entry.title || id),
        key: JSON.stringify([id, cwd, path, machine.id, mirror.alias, mirror.host, mirror.port, mirror.username]) }
    }
    const runIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
    const taskStamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
    function usableTask(item) {
      const match = (value, pattern) => typeof value === 'string' && pattern.test(value)
      return item && match(item.runId, runIdPattern) && match(item.taskId, runIdPattern) &&
        ['ssh', 'ctest', 'flow'].includes(item.kind) && ['available', 'denied'].includes(item.access) &&
        match(item.jobId, item.kind === 'flow' ? runIdPattern : /^[a-f0-9]{32}$/) &&
        match(item.scope, /^[a-f0-9]{64}$/) && match(item.workspaceId, /^ws_[a-f0-9]{24}$/) &&
        match(item.targetRevision, /^rev_[a-f0-9]{16}$/) && taskStamp(item.at)
    }
    const sameTaskTarget = (a, b) => ['sessionId', 'jobId', 'scope', 'workspaceId', 'targetRevision'].every(k => a[k] === b[k])
    const taskKind = item => item.kind === 'ctest' ? 'CTest' : item.kind === 'flow' ? studioText('流水线', 'Workflow') : 'SSH'
    function taskStatus(item) {
      const t = studioText
      if (item.access === 'denied') return t('无权限', 'Access denied')
      const labels = {
        submitting: t('提交中', 'Submitting'), queued: t('排队中', 'Queued'), starting: t('启动中', 'Starting'),
        running: t('运行中', 'Running'), stopping: t('停止中', 'Stopping'), succeeded: t('已完成', 'Completed'),
        failed: t('失败', 'Failed'), 'timed-out': t('超时', 'Timed out'), cancelled: t('已取消', 'Cancelled'), skipped: t('跳过', 'Skipped'),
      }
      return Object.hasOwn(labels, item.status) ? labels[item.status] : t('待核实', 'Unverified')
    }
    function taskError(status) {
      const t = studioText
      if (status === 401 || status === 403) return t('无权查看此任务，请检查原会话权限。', 'Access denied. Check permissions in the original session.')
      if (status === 409) return t('会话或执行位置已变化，无法读取原任务。', 'Session or target changed. Original task unavailable.')
      if (status === 404 || status === 410) return t('找不到原任务记录。', 'Original record unavailable.')
      return t('暂时无法连接，任务结果未知。可重试核实，不会重复提交。', 'Connection unavailable. Retry to check the original without resubmitting.')
    }
    function useTaskHome(enabled, machines, onResume) {
      const [, redraw] = React.useState(0)
      const [refresh, reload] = React.useState(0)
      const [index, setIndex] = React.useState({})
      const [detail, setDetail] = React.useState(null)
      const request = React.useRef(null)
      React.useEffect(() => {
        if (!enabled) return
        const update = () => redraw(n => n + 1)
        const dispose = SESSIONS?.list?.subscribe?.(update)
        mirrorWatchers.add(update)
        ensureMirrors()
        return () => { dispose?.(); mirrorWatchers.delete(update) }
      }, [enabled])
      const sessions = new Map()
      if (enabled && MIRRORS.list.length) {
        const entries = taskEntries()
        for (const id of Object.keys(entries)) {
          const session = taskSession(id, entries[id], machines)
          if (session) sessions.set(id, session)
        }
      }
      // Use the full local identity to invalidate in-flight reads. Only ids
      // cross the wire, never the identity key, session title or a project path.
      const key = JSON.stringify([...sessions.values()].map(x => x.key).sort())
      React.useEffect(() => {
        setDetail(null)
        setIndex({})
        if (!sessions.size) return
        const controller = new AbortController()
        const { signal } = controller
        const load = async () => {
          const ids = [...sessions.keys()], rows = new Map()
          let partial = false
          for (let i = 0; i < ids.length && !signal.aborted; i += 256) {
            const sessionIds = ids.slice(i, i + 256)
            const result = await studioCall(null, null, 'taskIndex', { sessionIds }, signal)
            if (result.version !== 1 || !Array.isArray(result.tasks)) return
            if (result.partial === true) partial = true
            for (const item of result.tasks) {
              if (usableTask(item) && sessionIds.includes(item.sessionId)) rows.set(item.runId, item)
            }
          }
          if (!signal.aborted) setIndex({ key, partial, tasks: [...rows.values()].sort((a, b) => b.at - a.at).slice(0, 100) })
        }
        load().catch(e => {
          // Older Studio hosts don't advertise the index. Keep the original picker.
          if (!signal.aborted && ![400, 404, 405].includes(e.httpStatus)) setIndex({ key, unavailable: true })
        })
        return () => { controller.abort(); request.current?.abort() }
      }, [key, refresh])
      const back = () => { request.current?.abort(); setDetail(null) }
      const sameSession = item => {
        const current = taskSession(item.sessionId, taskEntries()[item.sessionId], machines)
        return current && current.key === sessions.get(item.sessionId)?.key
      }
      const inspect = async item => {
        request.current?.abort()
        const controller = new AbortController()
        request.current = controller
        const show = state => { if (!controller.signal.aborted) setDetail({ key, item, ...state }) }
        const update = next => {
          if (!controller.signal.aborted) setIndex(old => old.key !== key ? old : {
            ...old, tasks: old.tasks.map(x => x.runId === item.runId ? next : x),
          })
        }
        const fail = status => {
          // A failed recheck invalidates the visible list entry too.
          update({ ...item, checkedAt: null, events: [], steps: [], status: 'unknown',
            access: [401, 403].includes(status) ? 'denied' : item.access })
          show({ error: taskError(status) })
        }
        if (!sameSession(item)) return fail(409)
        if (item.access === 'denied') return fail(403)
        show({ busy: true })
        try {
          const data = await studioCall(item.sessionId, item.scope, 'taskDetail', { runId: item.runId }, controller.signal)
          const live = data.task
          if (!sameSession(item) || !usableTask(live) || !sameTaskTarget(item, live) ||
              live.runId !== item.runId || live.taskId !== item.taskId || live.kind !== item.kind) return fail(409)
          if (live.access !== 'available') return fail(403)
          update(live)
          show({ data })
        } catch (e) { fail(e.httpStatus) }
      }
      const open = (tab, stepId) => {
        const item = detail.data.task
        if (!sameSession(item)) return setDetail({ key, item, error: taskError(409) })
        resumeStudioJob(item, tab, stepId)
        onResume()
      }
      return { sessions, sameSession, tasks: index.key === key && index.tasks || [], unavailable: index.key === key && index.unavailable,
        partial: index.key === key && index.partial, detail: detail?.key === key ? detail : null,
        back, inspect, open, retry: () => reload(n => n + 1) }
    }

    function taskDetailView(home, locked) {
      const t = studioText, h = React.createElement
      const { item, busy, data, error } = home.detail
      const { title, machine, path } = home.sessions.get(item.sessionId)
      const live = data?.task, tests = data?.tests
      const action = (id, label, onClick, primary, attrs) => h('button', {
        type: 'button', 'data-rw-task-action': id, className: primary ? 'dsh-rw-btn dsh-rw-primary' : 'dsh-rw-btn',
        style: { ...(primary ? primaryBtnS : buttonS), fontSize: 12 }, disabled: locked, onClick, ...attrs,
      }, label)
      const row = (...children) => h('div', { className: 'dsh-rw-task-line' }, ...children)
      const meta = text => h('span', { style: { color: 'var(--rw-pick-detail)' } }, text)
      const stamp = at => new Date(at).toLocaleString()
      const events = Array.isArray(live?.events) ? live.events.filter(e => taskStamp(e?.at)) : []
      const steps = live?.kind === 'flow' && Array.isArray(live.steps) ? live.steps.filter(s => typeof s?.id === 'string' && runIdPattern.test(s.id)) : []
      const related = live ? home.tasks.filter(x => x.taskId === live.taskId && x.sessionId === live.sessionId &&
        x.runId !== live.runId && x.kind === live.kind && x.scope === live.scope && x.workspaceId === live.workspaceId &&
        x.targetRevision === live.targetRevision && x.access === 'available') : []
      const links = Array.isArray(data?.references) ? data.references.filter(r => r?.kind === 'unidock' &&
        typeof r.id === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(r.id)) : []
      return h('div', { 'data-rw-task-detail': item.runId, className: 'dsh-rw-task-detail' },
        row(action('back', t('返回列表', 'Back'), home.back, false, { autoFocus: true }),
          meta(taskKind(item) + ' · ' + item.runId.slice(0, 8)),
          !busy && item.access !== 'denied' && action('refresh', t('核实原任务', 'Check original task'), () => home.inspect(item))),
        h('div', {}, h('strong', { style: { fontSize: 15 } }, title),
          h('div', {}, meta((machine.name || machine.host) + ' · ' + path))),
        busy && h('div', { role: 'status' }, t('正在核实原任务…', 'Checking the original task…')),
        error && h('div', { role: 'alert', style: { color: T.caution } }, error),
        live && h(React.Fragment, {},
          row(h('strong', { style: { color: T.accent } }, taskStatus(live)),
            meta(taskStamp(live.checkedAt) ? t('上次核实 ', 'Last checked ') + stamp(live.checkedAt) : t('尚未核实', 'Not yet verified'))),
          live.kind === 'ctest' && row(
            typeof data.current === 'boolean' ? data.current ? t('核实时输入一致', 'Inputs matched at last check') : t('输入已变化，需复验', 'Inputs changed. Recheck needed.')
              : t('输入尚未核对', 'Inputs not compared'),
            ['passed','failed','skipped','total'].every(k => Number.isSafeInteger(tests?.[k]) && tests[k] >= 0) && tests.total > 0 &&
              meta(t('通过 ', 'Passed ') + tests.passed + ' / ' + tests.total + t(' · 失败 ', ' · Failed ') + tests.failed + t(' · 跳过 ', ' · Skipped ') + tests.skipped)),
          live.kind !== 'flow' && row(
            action('log', t('查看原日志', 'View original log'), () => home.open('jobs'), live.kind === 'ssh'),
            live.kind === 'ctest' && action('review', t('核对测试结果', 'Review check'), () => home.open('review'), true)),
          steps.length > 0 && row(steps.map((step, i) =>
            action('step', t('步骤 ', 'Step ') + (i + 1) + ' · ' + taskStatus(step), () => home.open('flow', step.id), false, {
              key: step.id, 'data-rw-step-id': step.id, title: t('查看步骤日志 ', 'View step log ') + step.id,
              disabled: locked || ['queued','skipped'].includes(step.status),
            }))),
          h('ol', { className: 'dsh-rw-task-events' },
            h('li', {}, meta(stamp(live.at)), t('创建任务', 'Task created')),
            events.map((event, i) => h('li', { key: i }, meta(stamp(event.at)), taskStatus(event)))),
          related.length > 0 && h('details', { key: live.runId },
            h('summary', {}, t('同一任务的其他轮次', 'Other runs of this task') + ' · ' + related.length),
            row(related.map(other => action('run', stamp(other.at) + ' · ' + taskStatus(other),
              () => home.inspect(other), false, { key: other.runId, 'data-rw-other-run': other.runId })))),
          links.length > 0 && h('div', {}, meta(t('Unidock · 只读引用', 'Unidock · Read-only references')),
            links.map(ref => h('div', { key: ref.id }, ref.id, typeof ref.status === 'string' && ' · ' + ref.status)))))
    }

    // Shared project-first entry inside both native directory-flow seats.
    // Discovery is read-only; adopting an SSH alias happens only on selection.
    function RemoteProjectChooser({ machines, hiddenAliases = [], busy, registryLoading, onMachine, onProject, onMachinesChange, onError, onResume }) {
      const [query, setQuery] = React.useState('')
      const [hosts, setHosts] = React.useState(null)
      const [ignoredHosts, setIgnoredHosts] = React.useState([])
      const [hiddenOpen, setHiddenOpen] = React.useState(false)
      const [error, setError] = React.useState('')
      const [opening, setOpening] = React.useState('')
      const [mutating, setMutating] = React.useState('')
      const [localOverride, setLocalOverride] = React.useState(null)
      const requestRef = React.useRef(null)
      const listRef = React.useRef(null)
      const effectiveMachines = localOverride && Array.isArray(localOverride.machines) ? localOverride.machines : machines
      const effectiveHiddenAliases = localOverride && Array.isArray(localOverride.hiddenAliases) ? localOverride.hiddenAliases : hiddenAliases
      React.useEffect(() => { setLocalOverride(null) }, [machines, hiddenAliases])
      const load = () => {
        if (requestRef.current) requestRef.current.abort()
        const controller = new AbortController()
        requestRef.current = controller
        setError(''); setHosts(null)
        api('GET', '/dsh-remote/ssh-config', undefined, controller.signal)
          .then((r) => {
            if (controller.signal.aborted) return
            setHosts(r.entries || [])
            setIgnoredHosts(Array.isArray(r.ignoredEntries) ? r.ignoredEntries : [])
          })
          .catch((e) => { if (!controller.signal.aborted) { setError(String(e.message || e)); setHosts([]); setIgnoredHosts([]) } })
      }
      React.useEffect(() => { load(); return () => { if (requestRef.current) requestRef.current.abort() } }, [])
      const applyRegistryUpdate = (nextMachines, nextHidden) => {
        const mList = Array.isArray(nextMachines) ? nextMachines : effectiveMachines
        const hList = Array.isArray(nextHidden) ? nextHidden : effectiveHiddenAliases
        if (onMachinesChange) onMachinesChange(mList, hList)
        else setLocalOverride({ machines: mList, hiddenAliases: hList })
      }
      const removeRecent = async (m, targetPath) => {
        if (busy || opening || mutating) return
        setMutating('recent:' + m.id + ':' + targetPath); setError('')
        try {
          const r = await api('POST', '/dsh-remote/machines', { action: 'forget-recent', id: m.id, path: targetPath })
          applyRegistryUpdate(r && r.machines, r && r.hiddenAliases)
        } catch (e) { setError(String((e && e.message) || e)); if (onError) onError(e) }
        finally { setMutating('') }
      }
      const setHostHidden = async ({ id, alias, hidden }) => {
        if (busy || opening || mutating) return
        setMutating('hide:' + (id || alias)); setError('')
        try {
          const r = await api('POST', '/dsh-remote/machines', { action: 'set-hidden', hidden: !!hidden, ...(id ? { id } : { alias }) })
          applyRegistryUpdate(r && r.machines, r && r.hiddenAliases)
        } catch (e) { setError(String((e && e.message) || e)); if (onError) onError(e) }
        finally { setMutating('') }
      }
      const needle = query.trim().toLowerCase()
      const matches = (...fields) => !needle || fields.some((f) => String(f || '').toLowerCase().includes(needle))
      const hiddenAliasSet = new Set(effectiveHiddenAliases || [])
      const sorted = (effectiveMachines || []).slice().sort((a, b) => (Date.parse(b.lastConnectedAt) || 0) - (Date.parse(a.lastConnectedAt) || 0))
      const visibleMachines = sorted.filter((m) => !m.hidden)
      const hiddenMachines = sorted.filter((m) => !!m.hidden)
      const projects = visibleMachines.flatMap(m => (m.recentWorkspaces || []).map(path => ({ machine: m, path })))
      const recentProjects = projects.filter(({ machine: m, path }) => matches(m.name, m.host, path))
      const [bookmarks, setBookmarks] = React.useState(recentStudioJobs)
      const [showAll, setShowAll] = React.useState(false)
      const canResume = !!(onResume && UI_WORKSPACE?.openSession && SIDEBAR_RIGHT?.openTabIn)
      const home = useTaskHome(canResume, visibleMachines, onResume)
      // Combine the two sources in one row but keep their targets separate.
      // A changed bookmark must still fail its own original-target check.
      const focusRun = React.useRef(null)
      React.useEffect(() => {
        if (home.detail) focusRun.current = home.detail.item.runId
        else if (focusRun.current) {
          listRef.current?.querySelector('[data-rw-task-run="' + focusRun.current + '"]')?.focus()
          focusRun.current = null
        }
      }, [home.detail?.item.runId])
      const resume = home.tasks.map(task => ({ task, item: task, project: home.sessions.get(task.sessionId) }))
      if (canResume) for (const item of bookmarks) {
        const project = home.sessions.get(item.sessionId)
        if (!project || !project.machine.recentWorkspaces?.includes(project.path)) continue
        const match = resume.find(row => row.item.jobId === item.jobId && row.item.sessionId === item.sessionId)
        if (match) Object.assign(match, { item, project, local: true })
        else resume.push({ item, project, local: true })
      }
      resume.sort((a, b) => b.item.at - a.item.at)
      const titles = new Map()
      for (const row of resume) {
        row.title = home.sessions.get(row.item.sessionId).title
        const key = JSON.stringify([row.title, row.task ? taskKind(row.task) : 'SSH'])
        row.ordinal = (titles.get(key) || 0) + 1
        titles.set(key, row.ordinal)
      }
      const matching = resume.filter(({ item, task, project, title }) =>
        matches(project.machine.name, project.machine.host, project.path, title, item.jobId,
          task?.taskId, task?.runId, task && taskKind(task), task && taskStatus(task)))
      // The picker keeps every saved record too; only discovered aliases are
      // deduped or hidden behind a saved SSH identity / exact alias.
      const allDiscovered = dedupeDiscoveredForSaved(hosts || [], sorted)
      const discovered = allDiscovered.filter((h) => !hiddenAliasSet.has(String(h.alias || h.host)) && matches(h.alias, h.hostName, h.host, h.user))
      const hiddenDiscovered = allDiscovered.filter((h) => hiddenAliasSet.has(String(h.alias || h.host)))
      const ignoredDiscovered = dedupeHostEntries(ignoredHosts)
      const hiddenTotal = hiddenMachines.length + hiddenDiscovered.length + ignoredDiscovered.length
      const saved = visibleMachines.filter((m) => matches(m.name, m.host, m.username))
      const chooseAlias = async (h) => {
        if (busy || opening || mutating) return
        const controller = new AbortController()
        if (requestRef.current) requestRef.current.abort()
        requestRef.current = controller
        setOpening(h.alias || h.host); setError('')
        try {
          const r = await api('POST', '/dsh-remote/machines', { action: 'from-ssh-config', alias: h.alias || h.host }, controller.signal)
          if (controller.signal.aborted) return
          const next = await api('GET', '/dsh-remote/machines', undefined, controller.signal)
          if (!controller.signal.aborted) onMachine((next.machines || []).find((m) => m.id === r.currentId), next.machines)
        } catch (e) { if (!controller.signal.aborted) { setError(String(e.message || e)); if (onError) onError(e) } }
        finally { if (!controller.signal.aborted) setOpening('') }
      }
      const locked = busy || !!opening || !!mutating
      const result = (key, title, subtitle, action, secondary, timestamp, sessionTitle, attrs, extra) => React.createElement('div', {
        key, className: 'dsh-rw-project-row-wrap', 'data-rw-kind': timestamp ? 'resume' : key.startsWith('project:') ? 'project' : 'host',
      },
        React.createElement('button', {
          ...attrs, type: 'button', className: 'dsh-rw-project-row', disabled: locked,
          onClick: action, title: title + (timestamp ? ' · ' + timestamp : '') + '\n' + subtitle,
        },
          React.createElement('span', { className: 'dsh-rw-project-row-icon', 'aria-hidden': true,
            style: { color: key.startsWith('project:') ? T.caution : timestamp ? T.accent : T.secondary } },
            uiGlyph(key.startsWith('project:') ? 'folder' : timestamp ? 'history' : 'server', 17)),
          React.createElement('span', { className: 'dsh-rw-project-copy' },
            React.createElement('span', { className: 'dsh-rw-project-title' }, title),
            timestamp && React.createElement('span', { className: 'dsh-rw-project-time' }, timestamp),
            React.createElement('span', { className: 'dsh-rw-project-detail' },
              sessionTitle ? React.createElement(React.Fragment, {},
                React.createElement('strong', {}, sessionTitle),
                React.createElement('span', {}, subtitle.slice(sessionTitle.length))) : subtitle)),
          React.createElement('span', { 'aria-hidden': true, className: 'dsh-rw-project-next' }, uiGlyph('chevron', 13))),
        extra,
        secondary ? React.createElement('button', {
          type: 'button',
          className: 'dsh-rw-project-row-action' + (secondary.kind === 'remove' ? ' is-remove' : ''),
          disabled: locked,
          title: secondary.label,
          'aria-label': secondary.label,
          onClick: (e) => { e.stopPropagation(); secondary.onClick() },
        }, secondary.icon) : null)
      const heading = (text, note) => React.createElement('div', { className: 'dsh-rw-project-heading' }, text,
        note && React.createElement('span', {}, note))
      if (home.detail) return taskDetailView(home, locked)
      return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, gap: 8 } },
        React.createElement('label', { className: 'dsh-rw-project-search' },
          uiGlyph('search', 16),
          React.createElement('input', { 'data-modal-autofocus': true, 'aria-label': tr('project.search'), placeholder: tr('project.search'), value: query, disabled: locked,
            onChange: (e) => setQuery(e.target.value), onKeyDown: (e) => { if (e.key === 'ArrowDown' && !e.isComposing) { e.preventDefault(); listRef.current && listRef.current.querySelector('.dsh-rw-project-row:not(:disabled)')?.focus() } } })),
        React.createElement('div', { ref: listRef, className: 'dsh-rw-project-list', style: { overflowY: 'auto', minHeight: 0, maxHeight: 'min(408px, 49vh)' },
          onKeyDown: (e) => {
            if (e.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            const rows = Array.from(e.currentTarget.querySelectorAll('.dsh-rw-project-row:not(:disabled)'))
            const at = rows.indexOf(document.activeElement)
            if (at < 0 || !rows.length) return
            e.preventDefault()
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
            rows[next].focus()
          },
        },
          home.unavailable && React.createElement('button', { type: 'button', className: 'dsh-rw-project-row', disabled: locked,
            onClick: home.retry }, studioText('任务列表暂不可用，点击重试', 'Task list unavailable. Retry')),
          home.partial && React.createElement('div', { role: 'status', style: { color: T.caution, padding: '5px 9px', fontSize: 12 } },
            studioText('部分记录损坏，请到原会话核实', 'Some records are damaged. Check the original session.')),
          matching.length ? heading(studioText('继续工作', 'Continue work'), home.tasks.length
            ? studioText('上次状态，打开后核实', 'Last known status, checked on open')
            : studioText('本机记录，打开后核实', 'Local history, checked on open')) : null,
          matching.slice(0, showAll ? matching.length : 3).map(({ item, task, project, title, local, ordinal }) => {
            const { machine, path } = project
            const label = studioText('找回任务 ', 'Resume task ') + item.jobId.slice(0, 8)
            const name = task && (taskKind(task) + ' #' + ordinal + ' · ' + taskStatus(task))
            const taskAttrs = task && { 'data-rw-task-run': task.runId, 'data-rw-task-kind': task.kind, 'data-rw-task-job': task.jobId }
            const shortcut = () => {
              try {
                if (!home.sameSession(item)) throw new Error(studioText('会话已变化', 'Session changed'))
                if (task?.access === 'denied') return home.inspect(task)
                resumeStudioJob(item)
                onResume()
              } catch (e) { setError(String(e.message || e)) }
            }
            return result('resume:' + (task?.runId || item.sessionId + ':' + item.jobId),
              !local ? name + ' · ' + task.runId.slice(0, 8) : !task ? label : label + ' · ' +
                (sameTaskTarget(item, task) ? name : studioText('位置不一致', 'Target mismatch')),
              title + ' · ' + (machine.name || machine.host) + ' · ' + path,
              local ? shortcut : () => home.inspect(task),
              local && { kind: 'remove', label: studioText('仅移除此快捷入口', 'Remove this shortcut only'), icon: IconClose(13),
                onClick: () => { forgetStudioJob(item.sessionId, item.jobId); setBookmarks(recentStudioJobs()) } },
              new Date(task?.checkedAt || item.at).toLocaleString(), title, !local && taskAttrs,
              local && task && React.createElement('button', { ...taskAttrs, type: 'button', className: 'dsh-rw-picker-ghost',
                disabled: locked, 'aria-label': name + ' · ' + title, onClick: () => home.inspect(task) }, studioText('详情', 'Details')))
          }),
          matching.length > 3 && React.createElement('button', { type: 'button', className: 'dsh-rw-project-row',
            disabled: locked, 'aria-expanded': showAll, onClick: () => setShowAll(!showAll) },
            showAll ? studioText('收起任务', 'Show fewer tasks') : studioText('查看更多任务', 'Show more tasks')),
          recentProjects.length ? heading(tr('project.recent')) : null,
          recentProjects.map(({ machine: m, path }) => result(
            'project:' + m.id + ':' + path,
            path.split(/[\\/]/).filter(Boolean).pop() || path,
            (m.name || m.host) + ' · ' + path,
            () => onProject(m, path),
            { kind: 'remove', label: tr('project.removeRecent'), icon: IconClose(13), onClick: () => removeRecent(m, path) },
          )),
          saved.length || discovered.length ? heading(tr('project.hosts')) : null,
          saved.map((m) => result(
            'host:' + m.id,
            m.name || m.host,
            (m.username ? m.username + '@' : '') + m.host,
            () => onMachine(m),
            { kind: 'hide', label: tr('project.hideHost'), icon: IconEyeOff(13), onClick: () => setHostHidden({ id: m.id, hidden: true }) },
          )),
          discovered.map((h) => {
            const alias = h.alias || h.host
            return result(
              'ssh:' + alias,
              alias,
              (h.user ? h.user + '@' : '') + (h.hostName || h.host || h.alias),
              () => chooseAlias(h),
              { kind: 'hide', label: tr('project.hideHost'), icon: IconEyeOff(13), onClick: () => setHostHidden({ alias, hidden: true }) },
            )
          }),
          hosts === null || registryLoading ? React.createElement('div', { role: 'status', style: { padding: 12, color: T.muted, fontSize: 12 } }, tr('settings.hostListLoading')) : null,
          hosts !== null && !registryLoading && !error && !saved.length && !discovered.length && !recentProjects.length && !matching.length ? React.createElement('div', { role: 'status', className: 'dsh-rw-picker-empty' }, uiGlyph(needle ? 'search' : 'server', 20), tr(needle ? 'project.noMatches' : 'project.noHosts')) : null,
          hiddenTotal > 0 ? React.createElement('div', { className: 'dsh-rw-hidden-bar' },
            React.createElement('button', {
              type: 'button', className: 'dsh-rw-hidden-toggle', 'aria-expanded': hiddenOpen,
              onClick: () => setHiddenOpen((x) => !x),
            },
              IconEyeOff(12),
              React.createElement('span', { style: { flex: 1 } }, tr('project.hiddenHosts', { count: hiddenTotal })),
              React.createElement(Chevron, { dir: hiddenOpen ? 'down' : 'right', size: 11 })),
            hiddenOpen ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 0 4px' } },
              hiddenMachines.map((m) => React.createElement('div', { key: 'hidden-m:' + m.id, className: 'dsh-rw-hidden-row' },
                React.createElement('span', { className: 'dsh-rw-project-row-icon', 'aria-hidden': true }, uiGlyph('server')),
                React.createElement('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                  React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.name || m.host),
                  React.createElement('span', { style: { fontSize: 11, color: T.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (m.username ? m.username + '@' : '') + m.host)),
                React.createElement('button', {
                  type: 'button', className: 'dsh-rw-hidden-restore', disabled: locked,
                  onClick: () => setHostHidden({ id: m.id, hidden: false }),
                }, IconEye(12), tr('project.unhideHost')))),
              hiddenDiscovered.map((h) => {
                const alias = h.alias || h.host
                return React.createElement('div', { key: 'hidden-ssh:' + alias, className: 'dsh-rw-hidden-row' },
                  React.createElement('span', { className: 'dsh-rw-project-row-icon', 'aria-hidden': true }, uiGlyph('server')),
                  React.createElement('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                    React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, alias),
                    React.createElement('span', { style: { fontSize: 11, color: T.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (h.user ? h.user + '@' : '') + (h.hostName || alias))),
                  React.createElement('button', {
                    type: 'button', className: 'dsh-rw-hidden-restore', disabled: locked,
                    onClick: () => setHostHidden({ alias, hidden: false }),
                  }, IconEye(12), tr('project.unhideHost')))
              }),
              ignoredDiscovered.map((h) => {
                const alias = h.alias || h.host
                return React.createElement('div', { key: 'ignored-ssh:' + alias, className: 'dsh-rw-hidden-row' },
                  React.createElement('span', { className: 'dsh-rw-project-row-icon', 'aria-hidden': true }, uiGlyph('server')),
                  React.createElement('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                    React.createElement('span', { style: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, alias),
                    React.createElement('span', { style: { fontSize: 11, color: T.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (h.user ? h.user + '@' : '') + (h.hostName || alias))),
                  React.createElement('span', { className: 'dsh-rw-pill', style: { fontSize: 10, color: T.muted } }, tr('project.ignoredByConfig')))
              })) : null) : null,
        ),
        error ? React.createElement('div', { role: 'alert', style: { color: T.danger, fontSize: 12, overflowWrap: 'anywhere' } }, error,
          React.createElement('button', { type: 'button', style: buttonS, className: 'dsh-rw-btn', onClick: load }, tr('project.retry'))) : null,
        opening ? React.createElement('div', { role: 'status', style: { fontSize: 12, color: T.muted } }, tr('project.addingHost')) : null,
        React.createElement('div', { style: { fontSize: 11.5, color: T.secondary, lineHeight: 1.55 } }, tr('project.configHint')),
      )
    }

    function DirPicker(props) {
      // initialMachineId lets a caller open the picker FOR a specific machine. The
      // settings page needs it: 选目录 on a non-current machine must not silently
      // browse the current one.
      // registerWorkspace: this picker is the CORE's "Add workspace" directory
      // flow, which adopts the returned mirror as a workspace right after we
      // commit. The plugin's own pickers (settings, Remote Files) only choose a
      // folder, so they pass false and never grow a stray workspace.
      const { open, busy: externalBusy, onPicked, onCancel, initialMachineId, initialTab, registerWorkspace } = props
      const [tab, setTab] = React.useState(initialMachineId || initialTab === 'remote' ? 'remote' : 'local')
      const [machines, setMachines] = React.useState([])
      const [machineId, setMachineId] = React.useState('')
      const [path, setPath] = React.useState('')
      const [items, setItems] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [loading, setLoading] = React.useState(false)
      const [levels, setLevels] = React.useState(null)
      const [popOpen, setPopOpen] = React.useState(false)
      const [suggest, setSuggest] = React.useState([])
      const [suggestOpen, setSuggestOpen] = React.useState(false)
      const [recent, setRecent] = React.useState([])
      const [win, setWin] = React.useState(false) // remote platform: windows = Git-Bash host
      // 本机浏览浮层（browse 后端）：{ path, home, crumbs, entries, truncated }。
      const [localPop, setLocalPop] = React.useState(null)
      const [newDirName, setNewDirName] = React.useState('')
      const [mkdirPrompt, setMkdirPrompt] = React.useState(false)
      const suggestTimer = React.useRef(null)
      const suggestRef = React.useRef(null)
      // Issue #52 defect 1: the modal backdrop must dismiss only when the press
      // STARTED on it (a suggestion click whose mouseup landed on the backdrop
      // used to close the whole picker). The local-browse popup below is its own
      // full-screen overlay, so it gets its own guard ref — sharing one ref
      // would make a press on either backdrop arm the other.
      const backdrop = useBackdropGuard()
      const localBackdrop = useBackdropGuard()
      // Autocomplete performance (slow per-keystroke remote scans):
      //  - postedCurrentRef/currentPromiseRef: POST /current once per machine
      //    switch; concurrent callers share ONE in-flight promise and a failed
      //    switch REJECTS (never run /ls — or cache its listing — on the wrong
      //    machine)
      //  - lsCacheRef/lsInflightRef: one /ls per (machine, dir), TTL-cached
      //  - lsGenRef/fetchSeqRef: per-key fetch generation — a cache write from
      //    a superseded fetch (fresh navigation, picker reopen) is dropped
      //  - suggestSeqRef: drop stale suggestion responses (older keystrokes)
      const postedCurrentRef = React.useRef('')
      const currentPromiseRef = React.useRef(null)
      const lsCacheRef = React.useRef(new Map())
      const lsInflightRef = React.useRef(new Map())
      const lsGenRef = React.useRef(new Map())
      const fetchSeqRef = React.useRef(0)
      const suggestSeqRef = React.useRef(0)
      React.useEffect(() => {
        if (!suggestOpen) return
        const onDown = (ev) => { if (suggestRef.current && !suggestRef.current.contains(ev.target)) { suggestSeqRef.current++; setSuggestOpen(false) } }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
      }, [suggestOpen])
      const [mOpen, setMOpen] = React.useState(false)
      const [suggestIndex, setSuggestIndex] = React.useState(0)
      const [hiddenAliases, setHiddenAliases] = React.useState([])
      const [choosingProject, setChoosingProject] = React.useState(!initialMachineId)
      const [operationPhase, setOperationPhase] = React.useState('')
      const [registryLoading, setRegistryLoading] = React.useState(false)
      const operationRef = React.useRef(null)
      const pickerEpochRef = React.useRef(0)
      const browseSeqRef = React.useRef(0)
      // Issue #580: a local-picker reply can outlive the dialog that asked for
      // it (the OS picker stays open after our dialog closes or the user
      // switches to the remote tab). `pickerEpochRef` fences a closed/reopened
      // picker, `localSeqRef` fences tab switches and overlapping local loads,
      // and `tabRef` mirrors the CURRENT tab.
      const localSeqRef = React.useRef(0)
      const tabRef = React.useRef(tab)
      tabRef.current = tab
      const busy = !!externalBusy || !!operationPhase
      const cancelOperation = () => {
        const op = operationRef.current
        operationRef.current = null
        if (op) op.abort()
        setOperationPhase('')
      }
      const closePicker = () => { cancelOperation(); pickerEpochRef.current++; onCancel() }
      const runPickerOperation = async (phase, task) => {
        if (externalBusy || operationRef.current) return
        const controller = new AbortController()
        operationRef.current = controller
        setOperationPhase(phase); setErr('')
        const current = () => operationRef.current === controller && !controller.signal.aborted
        try { await task(controller.signal, current) }
        catch (e) { if (current()) setErr(String(e.message || e)) }
        finally { if (operationRef.current === controller) { operationRef.current = null; setOperationPhase('') } }
      }
      React.useEffect(() => {
        if (!open) {
          cancelOperation()
          if (suggestTimer.current) { clearTimeout(suggestTimer.current); suggestTimer.current = null }
        }
        return () => {
          if (suggestTimer.current) { clearTimeout(suggestTimer.current); suggestTimer.current = null }
          if (operationRef.current) { operationRef.current.abort(); operationRef.current = null }
          pickerEpochRef.current++
        }
      }, [open])
      const suggestListId = React.useId()
      const activeSuggestion = Math.min(suggestIndex, Math.max(0, suggest.length - 1))
      React.useEffect(() => { setSuggestIndex(0) }, [suggest])
      React.useEffect(() => {
        if (!suggestOpen) return
        const row = suggestRef.current && suggestRef.current.querySelector('[aria-selected="true"]')
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' })
      }, [suggestOpen, activeSuggestion, suggest])
      const ddRef = React.useRef(null)
      React.useEffect(() => {
        if (!mOpen) return
        const onDown = (ev) => { if (ddRef.current && !ddRef.current.contains(ev.target)) setMOpen(false) }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
      }, [mOpen])
      React.useEffect(() => { if (open) ensureChromeCss() }, [open])

      const sortItems = (list) => {
        const dirs = list.filter((it) => it.dir)
        const files = list.filter((it) => !it.dir)
        dirs.sort((a, b) => a.name.localeCompare(b.name))
        files.sort((a, b) => a.name.localeCompare(b.name))
        return dirs.concat(files)
      }

      // Client-side full-path fallback: when the server did not attach a `path`
      // (older host half), join base + name with the base's own separator.
      const joinDisplay = (base, name) => {
        const b = String(base || '')
        const n = String(name || '')
        if (!b || b === '/') return '/' + n
        const sep = /^[a-zA-Z]:/.test(b) || b.includes('\\') ? '\\' : '/'
        return b.replace(/[\\/]+$/, '') + sep + n
      }

      // Identity of the machine a listing was answered for (the /ls response
      // echoes it), checked against the machine the fetch INTENDED. The picker
      // memoizes "machine already active", but the settings page can switch
      // machines too — validate every listing before trusting the memo. A
      // machine may show up as its ~/.ssh/config alias OR its resolved host, so
      // accept either identity; nothing to compare against → accept.
      const echoMatches = (id, echo) => {
        if (!echo || !echo.host) return true // older host half without an echo
        const m = (machines || []).find((x) => x && x.id === id)
        if (!m) return true
        const cands = [{ host: String(m.host || ''), port: Number(m.port) || 22, username: String(m.username || '') }]
        const r = m.sshConfigResolved
        if (r && r.host) cands.push({ host: String(r.host), port: Number(r.port) || 22, username: String(r.username || m.username || '') })
        // System OpenSSH hands the alias to ssh and deliberately emits no -l/-p.
        // Its pool echo is therefore alias/22/'' even when the registry and
        // resolved config name a concrete user and a non-default SSH Port.
        // Accept that exact transport identity without making '' a wildcard.
        //
        // Issue #351: a host whose ~/.ssh/config carries a ProxyCommand is
        // auto-pinned to the system-OpenSSH backend even when the SAVED record
        // still says `native` (only `ssh` can run a local command), so its pool
        // echo is that same alias/22/'' identity. The resolver's
        // `requiresSystemSsh` — not the stale saved field — decides this;
        // without it a listing retried once and then reported "the active host
        // changed while browsing".
        const effectiveOpenssh = String(m.effectiveBackend || m.backend || '').toLowerCase() === 'openssh'
          || !!(r && r.requiresSystemSsh)
        const aliasOpenssh = effectiveOpenssh && (m.useSshConfig || (r && r.matched))
        if (aliasOpenssh) cands.push({ host: String(m.host || ''), port: 22, username: '' })
        return cands.some((c) => c.host === String(echo.host) && c.port === (Number(echo.port) || 22) && c.username === String(echo.username || ''))
      }

      // POST /current once per machine switch. The picker used to post it before
      // EVERY /ls; the host re-applies the machine on that route, which used to
      // close the live SSH connection — so each autocomplete keystroke paid a
      // full reconnect. The memo is set only on SUCCESS and concurrent callers
      // share ONE in-flight promise, so no request can overtake a pending switch
      // and read the OLD machine's listing. A failed switch REJECTS: the
      // caller's fetch chain aborts WITHOUT writing the cache.
      const ensureCurrent = (id) => {
        if (!id) return Promise.resolve()
        if (postedCurrentRef.current === id) return Promise.resolve()
        const inflight = currentPromiseRef.current
        if (inflight) {
          if (inflight.id === id) return inflight.promise
          // Serialize switches: ours must land AFTER any pending one (the host
          // applies whichever POST arrives last), never race it.
          return inflight.promise.then(() => ensureCurrent(id), () => ensureCurrent(id))
        }
        const p = api('POST', '/dsh-remote/current', { id }).then(() => {
          postedCurrentRef.current = id
        })
        const entry = { id, promise: p }
        currentPromiseRef.current = entry
        const clear = () => { if (currentPromiseRef.current === entry) currentPromiseRef.current = null }
        p.then(clear, clear)
        return p
      }

      const LS_TTL_MS = 30000
      // Cached remote listing per (machine, dir): typing inside one parent
      // directory used to re-fetch the identical list on every keystroke.
      // `fresh` bypasses the cache (browse navigation / post-mkdir refresh) and
      // SUPERSEDES older fetches for the key: a cache write from a superseded
      // fetch is dropped (it still resolves its own callers), so a pre-mkdir
      // listing can never overwrite the post-mkdir one. Concurrent identical
      // requests share one in-flight fetch.
      const fetchDirList = (id, dirParam, fresh) => {
        const key = String(id) + '\u0000' + String(dirParam)
        const hit = lsCacheRef.current.get(key)
        if (!fresh && hit && Date.now() - hit.at < LS_TTL_MS) return Promise.resolve(hit.node)
        const inflight = fresh ? null : lsInflightRef.current.get(key)
        if (inflight) return inflight
        const gen = ++fetchSeqRef.current
        lsGenRef.current.set(key, gen)
        const toNode = (res) => {
          const real = res && res.path ? res.path : String(dirParam)
          // Server returns [{ type, name, size, mtime, path }] where `path` is
          // the FULL display-form path (C:\Users\dev on Windows) — the client
          // never joins paths itself, so drives and Windows paths just work.
          const list = Array.isArray(res && res.items)
            ? res.items.map((it) => ({ name: it.name, dir: it.type === 'dir', size: it.size, mtime: it.mtime, path: it.path || joinDisplay(real, it.name), drive: !!it.drive }))
            : parseLs(res && res.text)
          return {
            path: real,
            machine: res && res.machine,
            platform: !!(res && res.platform === 'windows'),
            dirs: sortItems(list.filter((it) => it.dir)),
            all: sortItems(list),
          }
        }
        const run = (retried) => ensureCurrent(id)
        .then(() => api('GET', '/dsh-remote/ls?path=' + encodeURIComponent(dirParam)))
        .then((res) => {
          // External-switch defense: on an identity-echo mismatch the host is
          // no longer on the machine this fetch intended — bust the memo, force
          // one re-switch and retry ONCE. A mismatched listing is never cached.
          if (!echoMatches(id, res && res.machine)) {
            postedCurrentRef.current = ''
            if (retried) throw new Error(tr('project.machineChanged'))
            return run(true)
          }
          const node = toNode(res)
          if (lsGenRef.current.get(key) === gen) lsCacheRef.current.set(key, { at: Date.now(), node })
          return node
        })
        const p = run(false)
        .finally(() => { if (lsInflightRef.current.get(key) === p) lsInflightRef.current.delete(key) })
        lsInflightRef.current.set(key, p)
        return p
      }

      // Fresh session on every open: forget everything a previous open left
      // behind. A stale in-flight response must not repopulate the cache
      // (generation fence) and a stale suggestion response must not reopen the
      // dropdown on the now-live tree.
      const resetPickerFetchState = () => {
        pickerEpochRef.current++
        postedCurrentRef.current = ''
        lsCacheRef.current.clear()
        lsInflightRef.current.clear()
        lsGenRef.current.clear()
        suggestSeqRef.current++
      }

      const loadLevels = (id, p, toIndex) => {
        if (!id) return
        const epoch = pickerEpochRef.current
        const request = ++browseSeqRef.current
        const current = () => epoch === pickerEpochRef.current && request === browseSeqRef.current
        setLoading(true); setErr('')
        fetchDirList(id, p || '', true)
        .then((node) => {
          if (!current()) return
          setWin(node.platform)
          const level = { path: node.path, dirs: node.dirs, all: node.all, machine: node.machine }
          setLevels((prev) => {
            const base = prev && prev.length ? prev.slice() : []
            let idx = typeof toIndex === 'number' && toIndex >= 0 ? toIndex : base.length
            if (idx >= base.length) return base.concat([level])
            base[idx] = level
            return base.slice(0, idx + 1)
          })
        })
        .catch((e) => { if (current()) setErr(String(e.message || e)) })
        .finally(() => { if (current()) setLoading(false) })
      }

      const loadRegistry = () => {
        const epoch = pickerEpochRef.current
        setRegistryLoading(true); setErr('')
        api('GET', '/dsh-remote/machines').then((r) => {
          if (epoch !== pickerEpochRef.current) return
          const list = r.machines || []
          setMachines(list)
          setHiddenAliases(Array.isArray(r && r.hiddenAliases) ? r.hiddenAliases : [])
          const visible = list.filter((m) => !m.hidden)
          const cur = list.find((m) => m.id === r.currentId)
          const selected = list.find((m) => m.id === initialMachineId) || (cur && !cur.hidden ? cur : visible[0]) || cur
          setRecent((selected && selected.recentWorkspaces) || [])
          setMachineId(initialMachineId || (selected && selected.id) || '')
        }).catch((e) => { if (epoch === pickerEpochRef.current) setErr(String(e.message || e)) })
        .finally(() => { if (epoch === pickerEpochRef.current) setRegistryLoading(false) })
      }

      React.useEffect(() => { if (open) {
        // Bug fix: the picker must NOT reopen with the previous selection's
        // path — reset the path bar (and the browse state) on every open.
        setPath(''); setLevels(null); setWin(false); setPopOpen(false); setMOpen(false); killSuggestions()
        setChoosingProject(!initialMachineId)
        if (initialMachineId || initialTab === 'remote') setTab('remote')
        setLocalPop(null); setNewDirName('')
        // Fresh session: re-post /current on the first request and forget
        // everything a previous open left behind (TTL bounds staleness within
        // one open; reopening should see the live tree) — cached AND in-flight
        // listings, plus any pending suggestion response.
        resetPickerFetchState()
        if (suggestTimer.current) { clearTimeout(suggestTimer.current); suggestTimer.current = null }
        loadRegistry()
      } }, [open])

      // 本机目录浏览（browse 后端兜底）：列出 path 的子目录；path 为空 → 宿主家目录。
      const loadLocal = (p) => {
        const epoch = pickerEpochRef.current
        const seq = ++localSeqRef.current
        const current = () => epoch === pickerEpochRef.current && seq === localSeqRef.current && tabRef.current === 'local'
        setLoading(true); setErr('')
        api('GET', '/dsh-remote/local-list' + (p ? '?path=' + encodeURIComponent(p) : ''))
          .then((r) => {
            if (!current()) return
            setLocalPop({ path: (r && r.path) || p || '', home: (r && r.home) || '', crumbs: (r && r.crumbs) || [], entries: (r && r.entries) || [], truncated: !!(r && r.truncated), drives: (r && r.drives) || [] })
          })
          .catch((e) => { if (current()) setErr(String((e && e.message) || e)) })
          .finally(() => { if (current()) setLoading(false) })
      }

      const chooseLocal = () => {
        const epoch = pickerEpochRef.current
        const seq = ++localSeqRef.current
        const current = () => epoch === pickerEpochRef.current && seq === localSeqRef.current && tabRef.current === 'local'
        setLoading(true); setErr('')
        api('POST', '/dsh-remote/local-pick')
          .then((r) => {
            // Issue #580: the OS dialog can answer long after this dialog was
            // cancelled or moved to the remote tab — committing the path then
            // opens a workspace the user no longer asked for.
            if (!current()) return
            if (r && r.path) { setLoading(false); onPicked(String(r.path)) }
            // browse 后端（DSH Desktop / 无显示的远程宿主）：没有 OS 对话框可开
            // → 打开内置本机目录浏览器。
            else if (r && r.kind === 'browse') loadLocal('')
            else if (r && r.cancelled) { setLoading(false); setErr(tr('picker.cancelled')) }
            else { setLoading(false); setErr((r && r.error) || tr('picker.noSysPicker')) }
          })
          .catch((e) => {
            if (!current()) return
            setErr(String((e && e.message) || e) + tr('picker.typePath'))
            setLoading(false)
          })
      }

      // 在浮层当前目录下新建文件夹（browse 后端 createDirectory），成功后刷新列表。
      const mkdirLocal = () => {
        const cur = localPop
        const name = newDirName.trim()
        if (!cur || !cur.path || !name || loading) return
        const epoch = pickerEpochRef.current
        const seq = ++localSeqRef.current
        const current = () => epoch === pickerEpochRef.current && seq === localSeqRef.current && tabRef.current === 'local'
        setLoading(true); setErr('')
        api('POST', '/dsh-remote/local-mkdir', { path: cur.path, name })
          .then(() => {
            if (!current()) return
            setNewDirName(''); loadLocal(cur.path)
          })
          .catch((e) => {
            if (!current()) return
            setErr(String((e && e.message) || e))
            setLoading(false)
          })
      }

      // 选用浮层中的本机目录：回填输入框（不直接提交），复核后再点「选用此本地路径」。
      const acceptLocalPick = (p) => {
        setPath(String(p || ''))
        setErr('')
        setLocalPop(null)
      }

      const switchTab = (t) => {
        if (busy) return
        localSeqRef.current++
        killSuggestions()
        setLocalPop(null)
        setLoading(false)
        setTab(t); setErr('')
        // each tab keeps its own path — never leak the other tab's selection
        setPath('')
        if (t === 'remote') {
          // Windows remotes show a "This PC" drive view at the root; POSIX shows
          // the filesystem root. Either way loadLevels('') lists that root.
          if (machineId) loadLevels(machineId, '', 0)
        }
      }

      // Parent path of a display-form remote path (client-side, both separators).
      const parentOf = (p) => {
        const t = String(p || '')
        if (!t || t === '/') return null
        const win = /^[a-zA-Z]:/.test(t)
        if (win && /^[a-zA-Z]:\\?$/.test(t)) return null // drive root: no parent
        const sep = win ? '\\' : '/'
        const idx = t.lastIndexOf(sep)
        if (idx <= 0) return null
        const par = t.slice(0, idx)
        if (win && /^[a-zA-Z]:$/.test(par)) return par + '\\'
        return par || '/'
      }

      // enterDir(it): drive into the given entry — `it.path` is the FULL
      // display-form path from the server (drives C:\, Windows and POSIX alike).
      const enterDir = (it) => {
        if (busy || loading || !it || !it.dir) return
        loadLevels(machineId, it.path, (levels ? levels.length : 0))
      }

      // Navigate one level up in the browse popup. When the current level was
      // opened directly at a deep path (levels.length === 1 — e.g. the popup
      // was opened at the path bar's value) the parent is loaded as the new top
      // level instead of being disabled.
      const goUp = () => {
        if (loading) return
        const last = levels && levels.length ? levels[levels.length - 1] : null
        if (!last) return
        if (levels.length > 1) { setLevels((p) => p.slice(0, p.length - 1)); return }
        const par = parentOf(last.path)
        // Replace level 0 with the parent instead of appending at index 1, or
        // clicking Back again slices back into the child forever (issue #531).
        if (par) loadLevels(machineId, par, 0)
      }

      // Drop any pending suggestion response and close the dropdown.
      const killSuggestions = () => {
        suggestSeqRef.current++
        setSuggest([])
        setSuggestOpen(false)
      }

      // One seq-guarded "fetch listing → derive suggestion paths" pipeline
      // shared by loadSuggestions (typing: dirs matching a prefix) and
      // continueSuggest (expanding a picked dir: all its entries) — the
      // differing parts stay at the call sites as the `pick` parameter. Only
      // the newest request owns the dropdown: a slow older /ls must never
      // overwrite the suggestions for the text now in the input. The catch
      // keeps the seq-guarded empty fallback (a failed machine switch rejects
      // too, and must leave the dropdown closed and empty).
      const suggestFrom = (id, dirParam, pick, fresh) => {
        const seq = ++suggestSeqRef.current
        return fetchDirList(id, dirParam, fresh).then((node) => {
          if (seq !== suggestSeqRef.current) return
          const matches = pick(node).slice(0, 40)
          setSuggest(matches)
          setSuggestOpen(!!matches.length)
        }).catch(() => {
          if (seq !== suggestSeqRef.current) return
          setSuggest([]); setSuggestOpen(false)
        })
      }

      const loadSuggestions = (raw, mid) => {
        const id = mid || machineId
        const t = String(raw || '').trim()
        if (!id || !t) { killSuggestions(); return }
        // Separator-aware split: `\` when the input looks like a Windows path.
        const backslash = t.includes('\\') || /^[a-zA-Z]:/.test(t)
        const sep = backslash ? '\\' : '/'
        const idx = t.lastIndexOf(sep)
        let parent, lastSeg
        if (idx < 0) { parent = backslash ? t + '\\' : '/'; lastSeg = backslash ? '' : t }
        else if (idx === t.length - 1) { parent = t.slice(0, idx) || '/'; lastSeg = '' }
        else { parent = t.slice(0, idx) || '/'; lastSeg = t.slice(idx + 1) }
        suggestFrom(id, parent || '/', (node) => node.dirs
          .filter((it) => !lastSeg || it.name.toLowerCase().startsWith(String(lastSeg).toLowerCase()))
          .map((it) => it.path))
      }

      const onPathChange = (raw) => {
        setPath(raw); setErr(''); suggestSeqRef.current++; setSuggestOpen(false)
        if (suggestTimer.current) clearTimeout(suggestTimer.current)
        suggestTimer.current = setTimeout(() => loadSuggestions(raw), 220)
      }

      const continueSuggest = (dir) => {
        if (!machineId || !dir) { killSuggestions(); return }
        setSuggestOpen(false)
        const target = String(dir).replace(/[\\/]+$/, '') || '/'
        // Expanding a just-selected directory is a NAVIGATION step: the caching
        // spec only sanctions "typing inside one parent directory, local
        // filtering", so fetch fresh instead of serving up to 30s-stale entries.
        suggestFrom(machineId, target, (node) => node.all.map((it) => it.path), true)
      }

      const selectSuggestion = (s) => {
        if (!s) { setSuggestOpen(false); return }
        // Auto-append the trailing separator so the path reads as a directory
        // and the user can keep typing the next segment right away.
        const sep = String(s).includes('\\') ? '\\' : '/'
        const withSep = String(s).replace(/[\\/]+$/, '') + sep
        setPath(withSep); setErr(''); setSuggestOpen(false)
        continueSuggest(withSep)
      }

      const commitPath = (p, selectedMachineId = machineId) => {
        const target = String(p || '').trim()
        if (!target || !selectedMachineId || busy) return
        setPopOpen(false); killSuggestions()
        return runPickerOperation('opening', async (signal, current) => {
          await ensureCurrent(selectedMachineId)
          if (!current()) return
          const res = await api('POST', '/dsh-remote/mirror', { path: target, machineId: selectedMachineId, registerWorkspace: registerWorkspace !== false }, signal)
          if (!current()) return
          if (!res || !res.localMirror) throw new Error((res && res.error) || tr('project.failed'))
          // dsh-remote-fix2: mirror-cache — record the mirror BEFORE the host adopts it.
          // `localWorkspaceSession()` classifies a session as local when its
          // cwd is outside every cached mirror, and the host rejects local
          // requests for a mirror it binds remotely (409 "Workspace execution
          // context changed"). The registry here is normally loaded once at
          // startup, so a mirror created a second ago is missing from it: the
          // first requests of the new session would be misclassified. Adding
          // the entry now makes the new session remote from request one; the
          // delayed refresh below then replaces it with the on-disk record.
          const newMirror = res.machine || {}
          const newMirrorDir = String(res.localMirror || '')
          mirrorGeneration += 1 // supersede any registry request started before this mutation
          if (newMirrorDir && !MIRRORS.list.some((m) => m && sameMirrorDir(m.dir, newMirrorDir))) {
            MIRRORS.list.push({
              dir: newMirrorDir,
              host: String(newMirror.host || ''),
              port: Number(newMirror.port) || 22,
              username: String(newMirror.username || ''),
              remotePath: String(res.path || target),
              alias: String(newMirror.alias || newMirror.sshAlias || ''),
              name: String(newMirror.name || ''),
            })
          }
          // Keep loaded/error tied to the latest authoritative GET. An optimistic
          // entry is confirmed, but a partial or failed registry is not healthy.
          notifyMirrors()
          setTimeout(() => { void refreshMirrors() }, 2000)
          await onPicked(res.localMirror, res.path || target)
        })
      }

      // A listing or mkdir error belongs to this browser, not to the next
      // workspace open. Fence late responses before returning to the form.
      const closeRemoteBrowser = () => {
        browseSeqRef.current++
        setLoading(false)
        setErr('')
        setPopOpen(false)
      }
      const acceptBrowserPick = (p) => {
        setPath(String(p || ''))
        killSuggestions()
        closeRemoteBrowser()
      }

      const pickHome = () => {
        // Same identity contract as commitPath: /home is answered by the active
        // pool, so name the machine this picker is showing.
        const epoch = pickerEpochRef.current
        ensureCurrent(machineId)
          .then(() => api('POST', '/dsh-remote/home', { machineId }))
          .then((r) => {
            if (epoch !== pickerEpochRef.current) return
            if (r && r.home) { setPath(r.home); setErr(''); loadSuggestions(r.home) }
            else setErr((r && (r.hint || r.error)) || tr('picker.noHome'))
          }).catch((e) => { if (epoch === pickerEpochRef.current) setErr(String(e.message || e)) })
      }

      const mkdirHere = () => {
        const last = levels && levels.length ? levels[levels.length - 1] : null
        if (!last?.path || !last.machine?.host || !echoMatches(machineId, last.machine)) return setErr(tr('project.machineChanged'))
        setMkdirPrompt({ base: last.path, machine: last.machine })
      }
      const confirmMkdirHere = (nm) => {
        const { base, machine } = mkdirPrompt
        setMkdirPrompt(false)
        const name = String(nm || '').trim()
        if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f]/.test(name)) return setErr(tr('picker.invalidFolder'))
        return runPickerOperation('mkdir', async (signal, current) => {
          const result = await api('POST', '/dsh-remote/fs', { op: 'pickerMkdir', parent: base, name, machine }, signal)
          if (!current()) return
          if (!result.ok || !result.path) throw new Error(result.error || tr('project.failed'))
          resetPickerFetchState()
          acceptBrowserPick(result.path)
        })
      }

      // 本机浏览浮层的面包屑：browse 后端给出完整祖先链（含盘符根），可点击跳转。
      const localCrumbs = (cur) => {
        const crumbs = (cur && cur.crumbs) || []
        if (!crumbs.length) return React.createElement('span', null, '/')
        const out = []
        crumbs.forEach((c, i) => {
          if (i > 0) out.push(React.createElement('span', { key: 'sep' + i, style: { color: T.muted, display: 'inline-flex', flexShrink: 0 } }, React.createElement(Chevron, { dir: 'right', size: 12 })))
          out.push(React.createElement('span', {
            key: c.path || i,
            title: c.path,
            onClick: () => loadLocal(c.path),
            style: { cursor: 'pointer', color: i === crumbs.length - 1 ? T.label : T.accent, fontWeight: i === crumbs.length - 1 ? 600 : 400 },
          }, c.name))
        })
        return React.createElement('span', null, out)
      }

      // 本机目录浏览浮层（browse 后端）：进入子目录 / 面包屑跳转 / 回家目录 /
      // 新建文件夹 / 选用回填。与远程浏览弹层同一套交互。
      function renderLocalPopup() {
        const cur = localPop
        if (!cur) return null
        const crumbs = cur.crumbs || []
        const parent = crumbs.length >= 2 ? crumbs[crumbs.length - 2].path : null
        return React.createElement('div', {
          style: { position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 },
          onMouseDown: localBackdrop.onMouseDown,
          onClick: (e) => { if (localBackdrop.onClick(e)) setLocalPop(null) },
        },
          React.createElement('div', { 'data-rw-local-popup': true, style: { background: v('--dsw-alias-bg-layer-2', '#1e1e21'), border: '1px solid ' + T.rule, borderRadius: 12, boxShadow: '0 18px 54px #0003', width: 'min(580px, 94vw)', display: 'flex', flexDirection: 'column', maxHeight: 'min(480px, 84vh)', overflow: 'hidden' }, onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-rw-picker-browser-head' },
              React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost is-bordered', onClick: () => parent && loadLocal(parent), disabled: !parent || loading, title: parent || '' }, React.createElement(Chevron, { dir: 'up', size: 12 }), tr('picker.back')),
              cur.home ? React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost is-bordered', onClick: () => loadLocal(cur.home), disabled: loading, title: tr('picker.goHome') }, tr('picker.homeBtn')) : null,
              React.createElement('div', { className: 'dsh-rw-picker-crumb-bar' }, localCrumbs(cur)),
              React.createElement(CloseButton, { label: tr('picker.closeBtn'), onClick: () => setLocalPop(null) }),
            ),
            // 盘符切换行（Windows 无统一根目录，browse 面包屑到不了其他盘）。
            (cur.drives && cur.drives.length > 1) ? React.createElement('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', padding: '6px 12px', borderBottom: '1px solid ' + T.border } },
              cur.drives.map((d) => {
                const active = String(cur.path).toUpperCase().startsWith(String(d.name).toUpperCase())
                return React.createElement('button', {
                  key: d.path,
                  onClick: () => loadLocal(d.path),
                  disabled: loading,
                  title: d.path,
                  style: { ...buttonS, padding: '3px 8px', fontSize: 12, fontFamily: FONT_MONO, fontWeight: active ? 600 : 400, color: active ? T.accent : T.label, background: active ? T.accentSoft : T.subtle, border: 0 },
                }, d.name)
              }),
            ) : null,
            React.createElement('div', { className: 'dsh-rw-picker-list', style: { overflowY: 'auto', overflowX: 'hidden', flex: 1, minHeight: 0 } },
              loading ? React.createElement('div', { style: { opacity: 0.7, padding: 14, fontSize: 12.5 } }, tr('picker.loading'))
                : (cur.entries.length ? cur.entries.slice(0, 400).map((it, i) => React.createElement('div', {
                    key: it.path || i, title: tr('picker.enterDir', { name: it.name }),
                    onClick: () => loadLocal(it.path),
                    className: 'dsh-rw-picker-row is-dir',
                  },
                    React.createElement('span', { style: { display: 'inline-flex', flexShrink: 0, color: T.accent } }, IconFolder()),
                    React.createElement('span', { className: 'dsh-rw-picker-row-name' }, it.name),
                    React.createElement('span', { className: 'dsh-rw-picker-row-chevron', 'aria-hidden': true }, React.createElement(Chevron, { dir: 'right', size: 12 })),
                  )) : React.createElement('div', { style: { opacity: 0.6, padding: 14, fontSize: 12.5 } }, tr('picker.noSubdir'))),
              cur.truncated ? React.createElement('div', { style: { opacity: 0.6, padding: '6px 12px', fontSize: 11.5 } }, tr('picker.truncated')) : null,
            ),
            err ? React.createElement('div', { style: { color: T.danger, fontSize: 12, padding: '4px 12px' } }, err) : null,
            React.createElement('div', { className: 'dsh-rw-picker-browser-foot' },
              React.createElement('input', { className: 'dsh-rw-input', value: newDirName, onChange: (e) => setNewDirName(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') mkdirLocal() }, placeholder: tr('picker.newFolder'), style: { ...inputS, width: 120, flex: '0 0 auto', padding: '5px 9px', fontSize: 12 } }),
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '5px 10px', fontSize: 12, whiteSpace: 'nowrap' }, onClick: mkdirLocal, disabled: loading || !newDirName.trim() || !cur.path }, tr('picker.create')),
              React.createElement('span', { className: 'dsh-rw-picker-selected' }, tr('picker.selected', { path: cur.path })),
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary dsh-rw-picker-primary', style: { ...primaryBtnS, whiteSpace: 'nowrap' }, onClick: () => acceptLocalPick(cur.path) }, tr('picker.chooseThis')),
            ),
          ),
        )
      }

      function renderDirPopup() {
        if (!levels || !levels.length) {
          return React.createElement('div', { 'data-rw-directory-browser': true, role: 'status', className: 'dsh-rw-picker-browser', style: { flex: '1 1 0', minHeight: 120, padding: 20, color: T.muted, fontSize: 12.5, alignItems: 'center', justifyContent: 'center' } }, (loading ? tr('picker.loading') : tr('picker.readingRoot')))
        }
        const last = levels[levels.length - 1]
        const entries = last.all || []
        return React.createElement('div', { 'data-rw-directory-browser': true, className: 'dsh-rw-picker-browser' },
          React.createElement('div', { className: 'dsh-rw-picker-browser-head' },
            React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost is-bordered', onClick: goUp, disabled: loading || (levels.length <= 1 && !parentOf(last.path)) }, React.createElement(Chevron, { dir: 'up', size: 12 }), tr('picker.back')),
            React.createElement('div', { className: 'dsh-rw-picker-crumb-bar' }, breadcrumb(!!machineId, last.path, win, (p) => { if (loading) return; const cut = (levels || []).findIndex((lv) => lv.path === p); if (cut >= 0) setLevels(levels.slice(0, cut + 1)); else loadLevels(machineId, p, 0) })),
            React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost is-bordered', disabled: busy || loading || !last.path, onClick: mkdirHere }, tr('picker.newFolder')),
            React.createElement(CloseButton, { label: tr('picker.closeBtn'), onClick: closeRemoteBrowser }),
          ),
          React.createElement('div', { 'data-rw-directory-list': true, role: 'region', 'aria-label': tr('picker.browse'), className: 'dsh-rw-picker-list', style: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' } },
            loading ? React.createElement('div', { style: { color: T.muted, padding: '18px 14px', fontSize: 12.5 } }, tr('picker.loading'))
              : (entries.length ? entries.slice(0, 400).map((it, i) => {
                  const isHidden = typeof it.name === 'string' && it.name.startsWith('.')
                  const rowCls = 'dsh-rw-picker-row ' + (it.dir ? 'is-dir' : 'is-file') + (isHidden ? ' is-hidden' : '')
                  return React.createElement('div', {
                    key: it.path || i, role: it.dir ? 'button' : undefined, tabIndex: it.dir ? 0 : undefined, title: it.drive ? tr('picker.enterDrive', { name: it.name }) : (it.dir ? tr('picker.enterDir', { name: it.name }) : tr('picker.fileAt', { name: it.name })),
                    onClick: it.dir ? () => enterDir(it) : undefined,
                    onKeyDown: it.dir ? (e) => { if (!e.isComposing && e.keyCode !== 229 && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); enterDir(it) } } : undefined,
                    className: rowCls,
                  },
                    React.createElement('span', { 'aria-hidden': true, style: { flexShrink: 0, display: 'inline-flex', color: it.dir ? T.accent : T.secondary } }, it.drive ? uiGlyph('layers') : (it.dir
                      ? IconFolder()
                      : IconFile(it.name))),
                    React.createElement('span', { className: 'dsh-rw-picker-row-name' }, it.name),
                    it.dir
                      ? React.createElement('span', { className: 'dsh-rw-picker-row-chevron', 'aria-hidden': true }, React.createElement(Chevron, { dir: 'right', size: 12 }))
                      : React.createElement('span', { className: 'dsh-rw-picker-row-meta' },
                          React.createElement('span', { className: 'dsh-rw-picker-row-size' }, humanSize(it.size)),
                          it.mtime ? React.createElement('span', { className: 'dsh-rw-picker-row-time' }, fmtTime(it.mtime)) : null,
                        ),
                  )
                }) : React.createElement('div', { style: { color: T.muted, padding: '20px 14px', fontSize: 12.5, textAlign: 'center' } }, tr('picker.emptyDir'))),
          ),
          React.createElement('div', { className: 'dsh-rw-picker-browser-foot' },
            React.createElement('span', { className: 'dsh-rw-picker-selected', title: last.path || '' }, tr('picker.selected', { path: (last.path || (win ? tr('picker.driveRoot') : '/')) })),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary dsh-rw-picker-primary', style: { ...primaryBtnS, whiteSpace: 'nowrap' }, disabled: loading || busy || !last.path, onClick: () => acceptBrowserPick(last.path) }, tr('picker.chooseThis')),
          ),
        )
      }

      // Issue #97: the layered Escape, one home for both owners. The host's
      // modal layer (when shipped) drives it for us — focus trap, autofocus,
      // focus restore and the IME-composition guard included; without it, our
      // document listener below does the same cascade. The mask stays OURS:
      // the host Modal's mask dismisses on bare click, which the autocomplete
      // re-layout would turn into a mid-gesture close (issue #52).
      const dismissLayered = React.useCallback(() => {
        if (mkdirPrompt) return // the mkdir prompt owns Escape while open
        // Issue #580: the local-browse popup is its own full-screen overlay, so
        // Escape dismisses it — taking the whole picker (and the path already
        // chosen) with it was the wrong layer.
        if (localPop) { setLocalPop(null); return }
        if (popOpen) { cancelOperation(); closeRemoteBrowser(); return }
        if (suggestOpen) { suggestSeqRef.current++; setSuggestOpen(false); return }
        if (!externalBusy) closePicker()
      }, [mkdirPrompt, localPop, popOpen, suggestOpen, externalBusy, onCancel])
      // Conditional on a MODULE-level constant → hook order is stable forever.
      // The layer keeps a stack per document: the mkdir prompt's own Modal sits
      // above ours while open, so nested Escape reaches it first.
      const pickerLayerRef = React.useRef(null)
      React.useEffect(() => {
        if (!open) return
        const previous = document.activeElement
        const focus = () => pickerLayerRef.current?.querySelector('[data-modal-autofocus]:not(:disabled), button:not(:disabled)')?.focus()
        const timer = setTimeout(focus, 0)
        const trap = (e) => {
          if (useModalLayerFn || e.key !== 'Tab') return
          const nodes = Array.from(pickerLayerRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea, a[href], [tabindex="0"]') || []).filter((n) => n.getClientRects().length)
          if (!nodes.length) return
          if (e.shiftKey && document.activeElement === nodes[0]) { e.preventDefault(); nodes[nodes.length - 1].focus() }
          else if (!e.shiftKey && document.activeElement === nodes[nodes.length - 1]) { e.preventDefault(); nodes[0].focus() }
        }
        if (!useModalLayerFn) document.addEventListener('keydown', trap)
        return () => { clearTimeout(timer); document.removeEventListener('keydown', trap); if (!useModalLayerFn && previous && previous.isConnected) previous.focus() }
      }, [open])
      React.useEffect(() => {
        if (!open) return
        const timer = setTimeout(() => pickerLayerRef.current?.querySelector('[data-modal-autofocus]:not(:disabled)')?.focus(), 0)
        return () => clearTimeout(timer)
      }, [open, choosingProject, tab])

      if (useModalLayerFn) {
        try { useModalLayerFn(pickerLayerRef, open, dismissLayered) } catch { /* a partial face degrades to our own listener */ }
      }

      React.useEffect(() => {
        if (!open) return
        try {
          if (typeof document === 'undefined') return
          const onKey = (e) => {
            // The host modal layer owns Escape when present (composition-safe,
            // focus-aware); ours only handles it where the layer is absent.
            if (!useModalLayerFn && e.key === 'Escape') {
              e.preventDefault()
              dismissLayered()
              return
            }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              // Issue #580: the local-browse popup owns Enter while it is open —
              // Ctrl/Cmd+Enter must not submit the input behind it.
              if (busy || e.isComposing || e.keyCode === 229 || popOpen || localPop || mkdirPrompt) return
              e.preventDefault()
              if (tab === 'local' && path.trim()) onPicked(path)
              else if (tab === 'remote' && path.trim()) commitPath(path)
            }
          }
          document.addEventListener('keydown', onKey)
          return () => document.removeEventListener('keydown', onKey)
        } catch { return undefined }
      }, [open, busy, tab, path, machineId, popOpen, localPop, suggestOpen, mkdirPrompt, dismissLayered])

      if (!open) return null
      const tabBtn = (t, lbl) => React.createElement('button', {
        type: 'button',
        className: 'dsh-rw-btn dsh-rw-tab' + (tab === t ? ' is-active' : ''),
        'aria-pressed': tab === t,
        onClick: () => switchTab(t),
        style: { ...buttonS, fontWeight: tab === t ? 600 : 400, padding: '5px 12px' },
      }, lbl)
      const keyHints = tab === 'local' ? 'Enter · Esc'
        : choosingProject && !path ? studioText('↑↓ 选择 · Enter 打开 · Esc 关闭', '↑↓ navigate · Enter open · Esc close')
          : tr(popOpen ? 'picker.hintBrowse' : 'picker.hintKeys')
      return portalize(React.createElement('div', {
        // Match the host Modal's 1000 layer: newer host dialogs must remain above us.
        style: { position: 'fixed', inset: 0, zIndex: useModalLayerFn ? 1000 : 9999, background: 'rgba(8,15,30,.25)', backdropFilter: 'blur(5px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: backdrop.onMouseDown,
        // Issue #52 defect 1: this was a bare onClick, so picking an autocomplete
        // suggestion (mousedown inside the panel, panel re-laid-out, mouseup on
        // the backdrop) closed the whole dialog. Only a press that began on the
        // backdrop dismisses now.
        onClick: (e) => { if (backdrop.onClick(e) && !externalBusy && !mkdirPrompt) closePicker() },
      },
        React.createElement('div', { ref: pickerLayerRef, tabIndex: -1, role: 'dialog', 'aria-modal': true, 'aria-labelledby': suggestListId + '-title', 'data-rw-dir-picker': true, className: 'dsh-rw-modal-panel', style: {
          '--rw-pick-accent': T.accent, '--rw-pick-active': T.accentSoft, '--rw-pick-subtle': T.subtle, '--rw-pick-rule': T.rule, '--rw-pick-detail': T.secondary,
          background: v('--dsw-alias-bg-layer-1', '#18181b'), color: T.label, border: '1px solid ' + T.rule, borderRadius: 16,
          boxShadow: '0 18px 65px rgba(0,0,0,.20),0 3px 12px rgba(0,0,0,.08)', width: 'min(720px, 94vw)',
          height: popOpen && tab === 'remote' ? 'min(760px, calc(100dvh - 32px))' : undefined, maxHeight: 'min(760px, calc(100dvh - 32px))',
          display: 'flex', flexDirection: 'column', padding: '14px clamp(12px, 3vw, 20px)', boxSizing: 'border-box',
        }, onClick: (e) => e.stopPropagation() },
        React.createElement('div', { className: 'dsh-rw-picker-head' },
          React.createElement('div', { id: suggestListId + '-title', className: 'dsh-rw-picker-title' }, tr('picker.title')),
          // Keep the host's tab keyboard navigation when available.
          HostSegmentedTabs
            ? React.createElement(HostSegmentedTabs, {
                items: [
                  { value: 'local', label: tr('picker.tabLocal') },
                  { value: 'remote', label: tr('picker.tabRemote') },
                ],
                value: tab,
                onChange: switchTab,
                label: tr('picker.title'),
              })
            : React.createElement('div', { className: 'dsh-rw-tabs' },
                tabBtn('local', tr('picker.tabLocal')),
                tabBtn('remote', tr('picker.tabRemote'))),
          React.createElement(CloseButton, { label: tr('picker.close'), onClick: closePicker, disabled: !!externalBusy }),
        ),
        tab === 'local'
          ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              React.createElement('div', { style: { fontSize: 12.5, color: T.secondary, lineHeight: 1.55 } }, tr('picker.localIntro')),
              React.createElement('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                React.createElement('input', { className: 'dsh-rw-input dsh-rw-picker-path-input', value: path, onChange: (e) => setPath(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter' && path.trim()) { e.preventDefault(); onPicked(path) } }, placeholder: tr('picker.localPlaceholder'), 'data-modal-autofocus': true, style: inputS }),
                React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary dsh-rw-picker-primary', style: primaryBtnS, onClick: () => (path.trim() ? onPicked(path) : undefined), disabled: !path.trim() }, tr('picker.useLocalPath')),
              ),
              React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-picker-action-btn', style: { ...buttonS, alignSelf: 'flex-start' }, onClick: chooseLocal, disabled: loading }, loading ? tr('picker.opening') : tr('picker.openSysPicker')),
              err ? React.createElement(ProjectOpenError, { error: err }) : null,
              localPop ? renderLocalPopup() : null,
            )
          : (choosingProject && !path)
            ? React.createElement(RemoteProjectChooser, {
                machines, hiddenAliases, busy, registryLoading, onResume: closePicker,
                onMachinesChange: (nextMachines, nextHidden) => {
                  if (Array.isArray(nextMachines)) {
                    setMachines(nextMachines)
                    const active = nextMachines.find((m) => m.id === machineId)
                    if (active) setRecent(active.recentWorkspaces || [])
                  }
                  if (Array.isArray(nextHidden)) setHiddenAliases(nextHidden)
                },
                onMachine: (m, list) => {
                  if (!m) { setErr(tr('project.failed')); return }
                  if (list) setMachines(list)
                  resetPickerFetchState(); killSuggestions()
                  setMachineId(m.id); setRecent(m.recentWorkspaces || []); setLevels(null); setPath(''); setErr(''); setChoosingProject(false)
                },
                onProject: (m, p) => { setMachineId(m.id); setRecent(m.recentWorkspaces || []); setPath(p); setChoosingProject(false); commitPath(p, m.id) },
              })
            : React.createElement('div', { 'data-rw-picker-remote': true, style: { display: 'flex', flexDirection: 'column', flex: popOpen ? '1 1 0' : '0 1 auto', gap: 8, minHeight: 0, overflowY: popOpen ? 'hidden' : 'auto' } },
              React.createElement('div', { className: 'dsh-rw-picker-location' },
                React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost', disabled: busy, onClick: () => { killSuggestions(); resetPickerFetchState(); setPath(''); setChoosingProject(true) } }, uiGlyph('arrowLeft', 14), tr('project.back')),
                React.createElement('label', { className: 'dsh-rw-picker-label' }, tr('picker.remoteMachine')),
                React.createElement('div', { ref: ddRef, style: { position: 'relative', minWidth: 0 } },
                  React.createElement('button', { type: 'button', className: 'dsh-rw-picker-machine-btn', disabled: busy, 'aria-expanded': mOpen, onClick: () => setMOpen((x) => !x) },
                    uiGlyph('server', 15),
                    React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      (machines.find((m) => m.id === machineId) || {}).name || (machineId ? '…' : tr('picker.chooseMachine')),
                    ),
                    React.createElement(Chevron, { dir: 'down', size: 12, className: 'dsh-rw-select-chevron' }),
                  ),
                  mOpen
                    ? React.createElement('div', { className: 'dsh-rw-picker-dropdown' },
                        machines.filter((m) => !m.hidden || m.id === machineId).length
                          ? machines.filter((m) => !m.hidden || m.id === machineId).map((m) => React.createElement('button', { type: 'button', key: m.id, className: 'dsh-rw-picker-machine-item', 'aria-pressed': m.id === machineId, onClick: () => { setMachineId(m.id); setRecent(m.recentWorkspaces || []); setLevels(null); setPath(''); setMOpen(false); resetPickerFetchState(); killSuggestions(); setLoading(false); setErr(''); if (m.id) loadLevels(m.id, '', 0) } },
                              React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.name),
                              React.createElement('span', { className: 'dsh-rw-picker-machine-meta' }, m.username + '@' + m.host + ':' + m.port),
                            ))
                          : React.createElement('div', { style: { padding: 8, opacity: 0.6, fontSize: 12 } }, tr('picker.noMachines')),
                      )
                    : null,
                ),
              ),
              !popOpen && recent.length ? React.createElement('div', { className: 'dsh-rw-picker-recent' },
                React.createElement('span', { className: 'dsh-rw-picker-label' }, tr('picker.recent')),
                recent.map((w, i) => React.createElement('button', { type: 'button', className: 'dsh-rw-picker-ghost', key: w + i, title: w, onClick: () => { setPath(w); setErr(''); continueSuggest(w) }, style: { fontFamily: FONT_MONO } },
                  uiGlyph('folder', 13), React.createElement('span', {}, w)))) : null,
              React.createElement('div', { ref: suggestRef, style: { position: 'relative', flexShrink: 0 } },
                React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  React.createElement('input', {
                    className: 'dsh-rw-input dsh-rw-picker-path-input',
                    value: path,
                    onChange: (e) => onPathChange(e.target.value),
                    onFocus: () => loadSuggestions(path),
                    role: 'combobox',
                    'aria-label': win ? tr('picker.pathPlaceholderWin') : tr('picker.pathPlaceholder'),
                    'aria-autocomplete': 'list',
                    'aria-expanded': suggestOpen && !!suggest.length,
                    'aria-controls': suggestOpen && suggest.length ? suggestListId : undefined,
                    'aria-activedescendant': suggestOpen && suggest.length ? suggestListId + '-' + activeSuggestion : undefined,
                    onKeyDown: (e) => {
                      // Composition Enter belongs to the IME; modified Enter is
                      // handled once by the modal's workspace shortcut.
                      if (busy || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return
                      if (e.key === 'Escape') {
                        e.preventDefault(); e.stopPropagation()
                        if (suggestTimer.current) clearTimeout(suggestTimer.current)
                        if (suggestOpen) killSuggestions()
                        else dismissLayered()
                      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        if (!suggestOpen || !suggest.length) { loadSuggestions(path); return }
                        setSuggestIndex((activeSuggestion + (e.key === 'ArrowDown' ? 1 : -1) + suggest.length) % suggest.length)
                      } else if (e.key === 'Enter') {
                        e.preventDefault(); e.stopPropagation()
                        if (suggestOpen && suggest.length) selectSuggestion(suggest[activeSuggestion])
                        else if (path.trim()) commitPath(path)
                      }
                    },
                    placeholder: (machineId ? (win ? tr('picker.pathPlaceholderWin') : tr('picker.pathPlaceholder')) : tr('picker.chooseMachineFirst')),
                    disabled: !machineId || busy, 'data-modal-autofocus': true, style: { ...inputS, flex: 1, minWidth: 120 },
                  }),
                  React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-picker-action-btn', style: buttonS, onClick: () => { if (!machineId) return; killSuggestions(); if (suggestTimer.current) clearTimeout(suggestTimer.current); const p = path.trim(); loadLevels(machineId, p || '', 0); setPopOpen(true) }, disabled: !machineId || busy }, tr('picker.browse')),
                  React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-picker-action-btn', style: buttonS, onClick: pickHome, disabled: !machineId || busy }, tr('picker.home')),
                ),
                // Reserve the same space with or without results: suggestions
                // never move the dialog or sit beneath the workspace action.
                !popOpen ? React.createElement('div', { className: 'dsh-rw-suggestions', style: { position: 'relative', height: 'min(180px, 25vh)', marginTop: 8, borderBlock: '1px solid ' + T.rule } },
                (suggestOpen && suggest.length)
                  ? React.createElement('div', { id: suggestListId, role: 'listbox', 'aria-label': tr('picker.pathPlaceholder'), className: 'dsh-rw-picker-list', style: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 60, color: T.label, borderRadius: 10, maxHeight: 200, overflowY: 'auto' } },
                      // Issue #52 defect 1, local belt-and-braces: swallow the
                      // gesture so no ancestor (least of all the backdrop) can
                      // observe a click that began on a suggestion.
                      suggest.map((s, i) => React.createElement('div', { key: s + i, title: s, id: suggestListId + '-' + i, role: 'option', 'aria-selected': i === activeSuggestion, onMouseEnter: () => setSuggestIndex(i), className: 'dsh-rw-list-item', onMouseDown: (e) => { e.preventDefault(); e.stopPropagation(); selectSuggestion(s) }, style: { padding: '7px 10px', borderRadius: 6, background: i === activeSuggestion ? T.accentSoft : undefined, color: i === activeSuggestion ? T.accent : T.label, cursor: 'pointer', fontSize: 12.5, fontFamily: FONT_MONO, letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, s)),
                    )
                  : React.createElement('div', { className: 'dsh-rw-picker-empty' }, uiGlyph('folder', 20), tr('picker.suggestionsHint')),
                ) : null,
              ),
              popOpen && operationPhase !== 'mkdir' ? renderDirPopup() : null,
              err && popOpen && err !== tr('project.cancelled')
                ? React.createElement('div', { role: 'alert', style: { fontSize: 12, lineHeight: 1.5, color: T.danger, maxHeight: 80, overflowY: 'auto', overflowWrap: 'anywhere' } }, err)
                : err ? React.createElement(ProjectOpenError, { error: err }) : null,
              // The action stays below the reserved results region, in a
              // separate opaque layer with a stable hit target.
              !popOpen ? React.createElement('div', { 'data-rw-picker-commit': true, style: { display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center', position: 'relative', zIndex: 70, paddingTop: 2, background: v('--dsw-alias-bg-layer-1', '#18181b') } },
                React.createElement('span', { title: path, className: 'dsh-rw-picker-selected' }, path ? tr('picker.selected', { path }) : ''),
                React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary dsh-rw-picker-primary', style: primaryBtnS, onClick: () => commitPath(path), disabled: busy || !machineId || !path.trim() }, busy ? tr('project.opening') : tr('picker.setRemoteWs')),
              ) : null,
            ),
        choosingProject && !path && err ? React.createElement('div', {},
          React.createElement(ProjectOpenError, { error: err }),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, marginTop: 6 }, onClick: loadRegistry, disabled: registryLoading }, tr('project.retry'))) : null,
        operationPhase ? React.createElement('div', { role: 'status', 'aria-live': 'polite', style: { display: 'flex', gap: 8, alignItems: 'center', paddingTop: 10, fontSize: 12 } },
          React.createElement('span', { style: { flex: 1, color: T.muted } }, tr(operationPhase === 'mkdir' ? 'picker.creating' : 'project.opening')),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => { cancelOperation(); setErr(tr('project.cancelled')) } }, tr('project.cancel'))) : null,
        React.createElement('div', { className: 'dsh-rw-picker-hints' },
          keyHints.split(' · ').map((hint) => {
            const key = hint.split(' ')[0]
            return React.createElement('span', { key: hint }, React.createElement('kbd', {}, key), hint.slice(key.length))
          }),
          tab === 'local' && React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, marginLeft: 'auto' }, onClick: onCancel }, tr('picker.cancel'))),
        mkdirPrompt ? React.createElement(PromptDialog, {
          title: tr('picker.newDirName', { path: mkdirPrompt.base || '/' }),
          placeholder: tr('explorer.namePlaceholder'),
          onSubmit: confirmMkdirHere,
          onCancel: () => setMkdirPrompt(false),
        }) : null,
        ),
      ))
    }

    // ── better-sidebar integration (optional) ────────────────────────────────
    // One descriptor only: the explorer page. The per-file viewer is a native
    // resource type, never a better-sidebar card (see registerSidebarIntegration).
    const SIDEBAR_EXPLORER_ID = 'dsh-remote:explorer'

    // Issue #78 + #119: durable opt-out for BOTH sidebar worlds. localStorage
    // remains a fallback/migration source, but it is origin-scoped and tether can
    // give the same DSH_HOME a fresh origin. The host file is authoritative once
    // set; the first auto-open waits for this shared value instead of racing a
    // late `enabled:false` and popping the panel before it arrives.
    const EXPLORER_AUTO_OPEN_KEY = 'dsh-remote:explorerAutoOpen'
    const EXPLORER_AUTO_OPEN_ROUTE = '/dsh-remote/explorer-auto-open'
    let explorerAutoEffective = true
    let explorerAutoPreferencePromise = null
    let explorerAutoPreferenceRevision = 0
    function localExplorerAutoOpenPreference() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return null
        const value = window.localStorage.getItem(EXPLORER_AUTO_OPEN_KEY)
        return value === '0' ? false : value === '1' ? true : null
      } catch { return null }
    }
    explorerAutoEffective = localExplorerAutoOpenPreference() ?? true
    function explorerAutoOpenEnabled() { return explorerAutoEffective }
    function explorerAutoOpenPreference() {
      if (explorerAutoPreferencePromise) return explorerAutoPreferencePromise
      const revision = explorerAutoPreferenceRevision
      const local = localExplorerAutoOpenPreference()
      if (local !== null) explorerAutoEffective = local
      explorerAutoPreferencePromise = api('GET', EXPLORER_AUTO_OPEN_ROUTE).then((r) => {
        // A user click after this request started always wins over its response.
        if (revision !== explorerAutoPreferenceRevision) return explorerAutoEffective
        if (r && typeof r.enabled === 'boolean') {
          if (r.persisted === true) {
            explorerAutoEffective = r.enabled
          } else if (local !== null) {
            // Upgrade path: the host has no explicit choice yet. Carry this
            // origin's old value into DSH_HOME; a failed migration still leaves
            // the local fallback in force for this run.
            explorerAutoEffective = local
            void api('POST', EXPLORER_AUTO_OPEN_ROUTE, { enabled: local }).catch(() => {})
          } else {
            explorerAutoEffective = r.enabled
          }
        } else if (local !== null) {
          explorerAutoEffective = local
        }
        return explorerAutoEffective
      }).catch(() => {
        // Host unreachable is not permission to ignore an explicit local OFF.
        if (revision === explorerAutoPreferenceRevision && local !== null) explorerAutoEffective = local
        return explorerAutoEffective
      })
      return explorerAutoPreferencePromise
    }
    function updateExplorerAutoOpenPreference(on) {
      explorerAutoPreferenceRevision++
      explorerAutoEffective = on
      try { window.localStorage.setItem(EXPLORER_AUTO_OPEN_KEY, on ? '1' : '0') } catch { /* session-only fallback */ }
      // Keep a working local fallback if the host is temporarily unreachable.
      return api('POST', EXPLORER_AUTO_OPEN_ROUTE, { enabled: on }).catch(() => null)
    }

    // A registry read at least once, plus the session's own cwd, proves local vs
    // remote. `known` rather than `loaded` is deliberate: `refreshMirrors()`
    // clears `loaded` while /bindings is in flight, and classifying against that
    // window demoted a local session to "remote with no root" mid-refresh, which
    // reset the pane and discarded the refresh the user had just asked for.
    // Registry failure still never turns an unrecognised mirror into local.
    function localWorkspaceSession(sessionId) {
      // Explicit remote resources and the host's realpath-aware resolver are
      // stronger evidence than lexical mirror-prefix matching.
      if (MIRRORS.remoteSessions?.has(sessionId)) return false
      const cwd = sessionCwdFor(sessionId)
      return !!(cwd && MIRRORS.known && !MIRRORS.error && !mirrorForCwd(cwd, MIRRORS.list))
    }
    function workspaceText(key, sessionId, params) {
      return tr(localWorkspaceSession(sessionId) && L.en['local.' + key] ? 'local.' + key : key, params)
    }
    function workspaceSummary(sessionId) {
      const cwd = sessionCwdFor(sessionId)
      const remote = mirrorForCwd(cwd, MIRRORS.list)
      if (remote) return remote
      return localWorkspaceSession(sessionId) ? { local: true, remotePath: cwd, name: workspaceText('workbench.remote', sessionId) } : null
    }
    function workspaceMemoryKey(sessionId) {
      return localWorkspaceSession(sessionId) ? 'local:' + sessionCwdFor(sessionId) + ':' + sessionId : String(sessionId || '')
    }
    function fetchWorkspaceContext(sessionId) {
      return api('GET', '/dsh-remote/workspace-context?sessionId=' + encodeURIComponent(sessionId))
    }

    function fetchRemoteStatus(sessionId) {
      if (localWorkspaceSession(sessionId)) return fetchWorkspaceContext(sessionId).then(value => ({ ...value, local: true, connected: true, workspace: value.root })).catch(() => null)
      return api('GET', withSessionQuery('/dsh-remote/status', sessionId)).catch(() => null)
    }

    // Resolve the remote path this session shows. Issue #13: the ONLY source
    // of truth is the session's own cwd mapped through /dsh-remote/resolve-
    // mirror — a cwd outside any mirror dir means "this session is NOT a
    // remote session", and the sidebar must NOT fall back to the machine
    // workspace (that made an unrelated saved machine leak into local
    // sessions).
    function resolveSessionRemote(sessionId, strict = false) {
      if (!sessionId) return Promise.resolve('')
      // 1) Prefer the client-side session list cwd (mirror dir under
      //    $DSH_HOME/remote-workspaces/...) passed as ?local=.
      let local = ''
      try {
        const list = SESSIONS && SESSIONS.list && typeof SESSIONS.list.getSnapshot === 'function'
          ? SESSIONS.list.getSnapshot()
          : null
        const entry = list && list.byId && list.byId[sessionId]
        if (entry && entry.cwd) local = String(entry.cwd)
      } catch { /* sessions store shape differs */ }
      if (local) {
        return api('GET', '/dsh-remote/resolve-mirror?local=' + encodeURIComponent(local))
          .then((r) => (r && r.remotePath) || '')
          .catch((e) => { if (strict) throw e; return '' })
      }
      // 2) Fall back to host-side session header cwd.
      return api('GET', '/dsh-remote/resolve-mirror?sessionId=' + encodeURIComponent(sessionId))
        .then((r) => (r && r.remotePath) || '')
        .catch((e) => { if (strict) throw e; return '' })
    }

    // ── which sessions are remote (issue #49) ────────────────────────────────
    //
    // The sidebar must say, at a glance, whether a Session row is a LOCAL
    // session or one working on a remote host — and which host. The truth is
    // already on the client: every Session summary carries its own cwd, and a
    // cwd that lives inside a `$DSH_HOME/remote-workspaces/<host-user-port>/…`
    // mirror IS a remote session bound to that mirror's recorded origin (the
    // same invariant lib/binding.js uses host-side; see issue #13).
    //
    // So one GET /dsh-remote/bindings (the whole mirror registry, with each
    // mirror's recorded host/port/user/path) answers every row, instead of one
    // request per row. The active machine is deliberately NOT consulted: a saved
    // machine that happens to be "current" must never label a local session.
    //
    // Failure is not fatal and not retried in a loop: no registry means no
    // badge, which is exactly what a user with zero mirrors sees.

    // `loaded` is cleared for the duration of a forced refresh; `known` latches
    // on the first successful read, so "which workspace is this?" does not
    // depend on a /bindings round-trip being in flight.
    const MIRRORS = { list: [], loaded: false, known: false, error: '' }
    const mirrorWatchers = new Set()
    let mirrorLoad = null // { generation, promise } for the current request only
    let mirrorGeneration = 0
    let mirrorTimer = null

    const notifyMirrors = () => {
      for (const fn of mirrorWatchers) { try { fn() } catch { /* one watcher must not stop the rest */ } }
    }
    /** Load the mirror registry once (concurrent callers share the request). */
    function ensureMirrors() {
      if (MIRRORS.loaded) return Promise.resolve(MIRRORS)
      if (mirrorLoad && mirrorLoad.generation === mirrorGeneration) return mirrorLoad.promise
      const generation = ++mirrorGeneration
      const promise = api('GET', '/dsh-remote/bindings')
        .then((r) => {
          if (generation !== mirrorGeneration) return MIRRORS
          MIRRORS.list = (r && Array.isArray(r.mirrors)) ? r.mirrors : []
          MIRRORS.error = ''
          MIRRORS.known = true
        })
        .catch((e) => {
          if (generation === mirrorGeneration) MIRRORS.error = String((e && e.message) || e)
        })
        .then(() => {
          if (generation === mirrorGeneration) {
            MIRRORS.loaded = true
            notifyMirrors()
          }
          // An old request must not clear the pointer of a newer one.
          if (mirrorLoad && mirrorLoad.generation === generation) mirrorLoad = null
          return MIRRORS
        })
      mirrorLoad = { generation, promise }
      return promise
    }
    /** Force a refresh (mirrors appear when a workspace is picked). */
    function refreshMirrors() {
      MIRRORS.loaded = false
      mirrorGeneration += 1
      return ensureMirrors()
    }

    /** A client-safe path grammar: Windows drive/UNC paths fold case and
     * separators; POSIX paths keep case and backslashes. */
    function mirrorPathKey(value) {
      const raw = String(value || '')
      if (!raw) return { windows: false, key: '' }
      // Detect the grammar BEFORE trimming: C:\ and UNC roots must stay
      // Windows, while POSIX / remains a real root instead of an empty key.
      const windows = /^(?:[a-z]:[\\/]|[a-z]:$|[\\/]{2})/i.test(raw)
      const trimmed = raw.replace(/[\\/]+$/, '')
      return { windows, key: windows ? trimmed.replace(/\\/g, '/').toLowerCase() : (trimmed || '/') }
    }
    function sameMirrorDir(a, b) {
      const left = mirrorPathKey(a), right = mirrorPathKey(b)
      return !!(left.key && right.key && left.windows === right.windows && left.key === right.key)
    }
    /**
     * The mirror containing a local path, or null.
     *
     * Separator-aware on purpose: `/a/mirror-2` must NOT be treated as living
     * inside `/a/mirror` (the same trap lib/binding.js documents). The deepest
     * match wins, so a future nested layout stays stable. Windows paths compare
     * case-insensitively because the platform does.
     */
    function mirrorForCwd(cwd, mirrors) {
      const base = mirrorPathKey(cwd)
      if (!base.key) return null
      const list = Array.isArray(mirrors) ? mirrors : []
      let best = null, bestKey = ''
      for (const m of list) {
        for (const spelling of m?.realDir ? [m.dir, m.realDir] : [m?.dir]) {
          const dir = mirrorPathKey(spelling)
          if (!dir.key || dir.windows !== base.windows) continue
          const prefix = dir.key === '/' ? '/' : dir.key + '/'
          if (base.key !== dir.key && !base.key.startsWith(prefix)) continue
          if (dir.key.length > bestKey.length) { best = m; bestKey = dir.key }
        }
      }
      return best
    }
    // Server identity colors are independent of SSH health and workspace path.
    // Persist allocations per browser so adding a server never recolors old ones.
    const serverPalette = ['#5489d8', '#a579d5', '#d99a45', '#49a5ab', '#d8799c', '#858ed2', '#91a650', '#c5825c']
    const serverColorKey = 'dsh-remote.server-colors.v1'
    let serverColors = {}
    try {
      const saved = JSON.parse(localStorage.getItem(serverColorKey) || '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [key, value] of Object.entries(saved)) {
          if (/^#[0-9a-f]{6}$/i.test(value)) serverColors[key] = value
        }
      }
    } catch { /* storage may be unavailable */ }
    function mirrorColor(m) {
      // Ignore username: two accounts on the same endpoint are one server.
      const key = JSON.stringify([String(m.host || '').trim().toLowerCase(), Number(m.port) || 22])
      if (serverColors[key]) return serverColors[key]
      let hash = 2166136261
      for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0
      const used = new Set(Object.values(serverColors))
      const start = hash % serverPalette.length
      let color = serverPalette[start]
      for (let i = 0; i < serverPalette.length; i++) {
        const candidate = serverPalette[(start + i) % serverPalette.length]
        if (!used.has(candidate)) { color = candidate; break }
      }
      serverColors[key] = color
      try { localStorage.setItem(serverColorKey, JSON.stringify(serverColors)) } catch { /* memory fallback */ }
      return color
    }
    /** `user@host:port` for a mirror record (port omitted when it is 22). */
    function mirrorTarget(m) {
      if (!m) return ''
      const user = m.username ? m.username + '@' : ''
      const port = Number(m.port) && Number(m.port) !== 22 ? ':' + m.port : ''
      return user + String(m.host || '') + port
    }
    /** Display target: `user@alias` when an SSH config alias is known, else `user@host[:port]`. */
    function mirrorDisplayTarget(m) {
      if (!m) return ''
      const alias = String(m.alias || '').trim()
      if (alias) {
        const user = m.username ? m.username + '@' : ''
        return user + alias
      }
      return mirrorTarget(m)
    }
    /** Host as the reader asked for it: `user@alias` (or address), plus the saved machine name. */
    function mirrorLabel(m) {
      if (!m) return ''
      const target = mirrorDisplayTarget(m)
      const alias = String(m.alias || '').trim()
      return m.name && m.name !== m.host && m.name !== alias ? target + ' · ' + m.name : target
    }
    /**
     * The remote binding of one Session row, read from that row's own cwd.
     *
     * A row with no cwd (a blank New Session) is not remote — a blank session
     * has no workspace yet, and must never inherit the badge from a neighbor.
     *
     * Hook shape is CONSTANT: when the framework does not hand the entry a
     * `useSessions` (older sidebar), a stable no-op hook is selected instead of
     * skipping the call, so the hook count cannot change across renders (a
     * conditional hook is a crash, not a degraded badge).
     */
    const NO_SELECT = () => undefined
    function useMirrorForCwd(cwd) {
      // `mirrorVersion` is only a re-render trigger: the registry arrives
      // asynchronously, and every mounted mark must repaint when it does.
      const [, bumpMirrorVersion] = React.useState(0)
      React.useEffect(() => {
        const fn = () => bumpMirrorVersion((n) => n + 1)
        mirrorWatchers.add(fn)
        ensureMirrors()
        // Mirrors change when a remote workspace is picked in THIS tab; a slow
        // poll covers a pick made in another tab without a per-render request.
        if (!mirrorTimer && typeof setInterval === 'function') {
          mirrorTimer = setInterval(refreshMirrors, 60000)
        }
        return () => {
          mirrorWatchers.delete(fn)
          if (!mirrorWatchers.size && mirrorTimer) { clearInterval(mirrorTimer); mirrorTimer = null }
        }
      }, [])
      return mirrorForCwd(cwd, MIRRORS.list)
    }
    function useSessionMirror(sessionId, useSessions) {
      const select = typeof useSessions === 'function' ? useSessions : NO_SELECT
      const cwd = select((s) => (sessionId && s && s.byId && s.byId[sessionId] ? s.byId[sessionId].cwd : undefined))
      return useMirrorForCwd(cwd)
    }

    // DSH 0.4.0+ Session panel Environment row: displays the bound SSH host
    // and remote directory inside the native Environment section without
    // colliding with core's `environment` row (order 0) or exec-host (order 10).
    function RemoteEnvironmentRow(props) {
      const useProj = typeof props?.useProjection === 'function' ? props.useProjection : NO_SELECT
      const projectedCwd = useProj('workingDirectory')
      const m = useMirrorForCwd(projectedCwd)
      if (!m) return null
      const target = mirrorTarget(m)
      const clickable = Boolean(SIDEBAR_RIGHT && typeof SIDEBAR_RIGHT.openTab === 'function')
      return React.createElement('div', {
        'data-session-panel-row': '',
        'data-dsh-remote-environment-row': '',
        role: clickable ? 'button' : undefined,
        tabIndex: clickable ? 0 : undefined,
        onClick: clickable ? () => SIDEBAR_RIGHT.openTab(NATIVE_EXPLORER) : undefined,
        onKeyDown: clickable ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            SIDEBAR_RIGHT.openTab(NATIVE_EXPLORER)
          }
        } : undefined,
        title: tr('session.remoteHover', { target }) + (m.remotePath ? '\n' + m.remotePath : ''),
        style: { cursor: clickable ? 'pointer' : 'default' },
      },
        React.createElement('span', { 'data-row-part': 'body', style: { display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, width: '100%' } },
          React.createElement('span', {
            'data-row-part': 'icon',
            'aria-hidden': 'true',
            style: { width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
          }, React.createElement('span', {
            style: {
              width: 8, height: 8, borderRadius: '50%',
              background: mirrorColor(m),
              boxShadow: '0 0 0 2px color-mix(in srgb, ' + mirrorColor(m) + ' 22%, transparent)',
            },
          })),
          React.createElement('span', {
            'data-row-part': 'content',
            style: { display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 },
          },
            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, mirrorLabel(m)),
            m.remotePath
              ? React.createElement('span', { style: { fontSize: 11, opacity: 0.72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.remotePath)
              : null,
          ),
        ),
      )
    }

    // Leading seat of a Session row: the 16px cell before the title. A colored dot
    // identifies the remote server (not connection health); a local session renders
    // nothing at all, so the cell stays blank exactly as before. The owner only
    // mounts this seat while the row is idle (a running/pending row keeps its
    // own status dot there) — the hover card below therefore carries the host
    // for every row, running or not.
    function RemoteSessionMark(props) {
      const m = useSessionMirror(props.sessionId, props.useSessions)
      if (!m) return null
      const target = mirrorTarget(m)
      return React.createElement('span', {
        'data-dsh-remote-mark': '',
        role: 'img',
        'aria-label': tr('session.remoteBadge', { target }),
        title: tr('session.remoteBadge', { target }) + (m.remotePath ? '\n' + m.remotePath : ''),
        style: { width: 16, height: 20, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
      }, React.createElement('span', {
        'aria-hidden': 'true',
        style: {
          width: 8, height: 8, borderRadius: '50%',
          background: mirrorColor(m),
          boxShadow: '0 0 0 2px color-mix(in srgb, ' + mirrorColor(m) + ' 22%, transparent)',
        },
      }))
    }

    // Hover-card section of a Session row, between its relative time and its
    // trailing status line: names the remote host (and the remote path it
    // works on) for a remote row. A local row renders nothing.
    function RemoteSessionHover(props) {
      const m = useSessionMirror(props.sessionId, props.useSessions)
      if (!m) return null
      return React.createElement('div', { 'data-dsh-remote-hover': '', style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, lineHeight: '16px' } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          React.createElement('span', {
            'aria-hidden': 'true',
            style: { width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: mirrorColor(m) },
          }),
          React.createElement('span', { style: { color: '#cfd3d6', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, mirrorLabel(m)),
        ),
        m.remotePath
          ? React.createElement('div', { style: { color: '#adb2b8', wordBreak: 'break-all', paddingLeft: 13 } }, m.remotePath)
          : null,
      )
    }

    // Keep the shortest suffix that distinguishes this project on this host.
    // The full path is still available in the tooltip and the explorer.
    function mirrorProjectLabel(m) {
      if (!m.remotePath) return ''
      const parts = path => String(path || '').split(/[\\/]/).filter(Boolean)
      const own = parts(m.remotePath)
      const siblings = MIRRORS.list.filter(other => other && mirrorTarget(other) === mirrorTarget(m) &&
        other.remotePath !== m.remotePath).map(other => parts(other.remotePath))
      for (let n = 1; n <= own.length; n++) {
        const suffix = own.slice(-n).join('/')
        if (!siblings.some(path => path.slice(-n).join('/') === suffix)) return suffix
      }
      return m.remotePath
    }

    // Conversation header chip for the CURRENT session: the one place the host
    // can stay visible without hovering anything (the row's 16px cell is too
    // narrow for an address). Renders nothing for a local session.
    //
    // This seat is session-scoped, so the owner hands the entry its `sessionId`
    // (exactly like the shipped "open in app" utility) and the chip needs
    // nothing from the sidebar.
    function RemoteSessionChip(props) {
      const m = useSessionMirror(props.sessionId, props.useSessions)
      const checkout = useExplorerCheckout(props.sessionId)
      // Native-right-column counterpart of the better-sidebar auto-open (#78):
      // this chip mounts exactly when a session is on screen, making it the
      // trigger for "a remote session on screen surfaces its remote files".
      // When better-sidebar is installed it owns the presentation (the
      // guide-card handshake arbitrates that); never open twice.
      React.useEffect(() => {
        if (!m || !props.sessionId) return undefined
        if (explorerOwnedByBs) return undefined
        if (autoOpenedNative.has(props.sessionId)) return undefined
        const right = SIDEBAR_RIGHT
        if (!right || typeof right.openTab !== 'function') return undefined
        let cancelled = false
        const sessionId = props.sessionId
        void explorerAutoOpenPreference().then((enabled) => {
          if (cancelled || !enabled || explorerOwnedByBs || autoOpenedNative.has(sessionId)) return
          autoOpenedNative.add(sessionId)
          try {
            right.openTab(NATIVE_EXPLORER)
          } catch {
            autoOpenedNative.delete(sessionId) // unregistered kind, etc: retry next time
          }
        })
        return () => { cancelled = true }
      }, [m, props.sessionId])
      if (!m) return null
      const target = mirrorTarget(m)
      const displayTarget = mirrorDisplayTarget(m)
      const project = mirrorProjectLabel(m)
      const drift = checkout && checkout !== m.remotePath
      const title = [tr('session.remoteHover', { target }), m.alias, m.remotePath,
        drift && studioText('正在浏览 ', 'Browsing ') + checkout,
        studioText('文件树和终端使用原工作区绑定。', 'Files and terminals keep the workspace binding.')].filter(Boolean).join('\n')
      return React.createElement(SIDEBAR_RIGHT && typeof SIDEBAR_RIGHT.openTab === 'function' ? 'button' : 'span', {
        type: 'button',
        onClick: () => { if (SIDEBAR_RIGHT && typeof SIDEBAR_RIGHT.openTab === 'function') SIDEBAR_RIGHT.openTab(NATIVE_EXPLORER) },
        'data-dsh-remote-chip': '',
        className: 'dsh-rw-btn',
        title, 'aria-label': title,
        style: { cursor: SIDEBAR_RIGHT ? 'pointer' : 'default', color: T.label, maxWidth: 220,
          display: 'inline-flex', alignItems: 'center', gap: 6, border: 'none', borderRadius: 7,
          background: drift ? 'rgba(213,142,21,.12)' : T.subtle, padding: '4px 8px', fontSize: 12, lineHeight: 1.35 },
      },
        React.createElement('span', {
          'aria-hidden': 'true',
          style: { width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: mirrorColor(m) },
        }),
        React.createElement('span', { 'data-rw-header-host': project ? '' : undefined, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, displayTarget + (project ? ' · ' : '')),
        project && React.createElement('span', { 'data-rw-header-project': '', style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project),
        drift && React.createElement('span', { style: { color: T.caution, fontWeight: 650, flexShrink: 0 } }, '!',
          React.createElement('span', { 'data-rw-header-drift': '' }, studioText(' 浏览已切换', ' View differs'))),
      )
    }

    // Visible execution-backend state and explicit switch. This is separate
    // from the workspace chip: file/editor/terminal binding never moves when
    // the official tool execution selection changes.
    function RemoteExecutionChip(props) {
      const sessionId = props.sessionId
      const [data, setData] = React.useState(null)
      const [pending, setPending] = React.useState(false)
      const sessionRef = React.useRef(sessionId)
      const switchAbortRef = React.useRef(null)
      sessionRef.current = sessionId
      React.useEffect(() => {
        switchAbortRef.current?.abort()
        switchAbortRef.current = null
        setPending(false)
        setData(null)
        if (!sessionId) return undefined
        let active = true
        const load = () => api('GET', withSessionQuery('/dsh-remote/environment', sessionId))
          .then(value => { if (active) setData(value) })
          .catch(() => { if (active) setData(null) })
        load()
        const timer = setInterval(load, 10000)
        return () => {
          active = false
          clearInterval(timer)
          switchAbortRef.current?.abort()
          switchAbortRef.current = null
        }
      }, [sessionId])
      if (!data?.bound || (data.sessionId && data.sessionId !== sessionId)) return null
      const official = data.mode === 'official'
      if (!official && !data.canUseOfficial) return null
      const action = official ? 'plugin' : 'official'
      const enabled = official ? data.canUsePlugin : data.canUseOfficial
      const backend = tr(official ? 'execution.official' : 'execution.plugin')
      const title = tr('execution.title', { backend, host: data.host || '—', cwd: (official ? data.cwd : data.workspace) || '—', workspace: data.workspace || '—' }) +
        '\n' + studioText('只切换 Agent 工具的执行环境，文件树和终端保持原绑定。', 'Only Agent tools switch environments. Files and terminals keep the original binding.') +
        (data.error || data.availabilityError ? '\n' + (data.error || data.availabilityError) : '')
      const switchBackend = async () => {
        if (pending || !enabled) return
        const targetSession = sessionId
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        switchAbortRef.current?.abort()
        switchAbortRef.current = controller
        setPending(true)
        try {
          const value = await api('POST', '/dsh-remote/environment', withSessionBody({ action }, targetSession), controller?.signal)
          if (sessionRef.current === targetSession && !controller?.signal.aborted) setData(value)
        } catch (error) {
          if (sessionRef.current === targetSession && !controller?.signal.aborted) {
            setData(old => ({ ...old, error: String(error?.message || error) }))
          }
        } finally {
          if (switchAbortRef.current === controller) switchAbortRef.current = null
          if (sessionRef.current === targetSession && !controller?.signal.aborted) setPending(false)
        }
      }
      return React.createElement('button', {
        type: 'button', className: 'dsh-rw-pill dsh-rw-btn', 'data-rw-execution': data.mode,
        title: title, 'aria-label': title, disabled: pending || !enabled, onClick: switchBackend,
        style: { background: 'transparent', maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', color: data.error ? T.danger : undefined },
      }, pending ? '…' : official
        ? (data.supported === false ? studioText('目标异常', 'Check target') : studioText('官方 SSH', 'Official SSH')) + ' · ' + tr('execution.usePlugin')
        : tr('execution.useOfficial'))
    }

    function readRemoteFile(path, maxBytes, sessionId, remoteResource = false, encoding) {
      return ensureMirrors().then(() => {
        const body = withSessionBody({ path, maxBytes, ...(encoding ? { encoding: String(encoding) } : {}) }, sessionId)
        // A dsh-remote resource is already an explicit remote authority. Do not
        // demote it when a host canonicalizes the Session cwd differently from
        // the mirror registry (notably macOS /var vs /private/var).
        if (remoteResource) delete body.workspace
        return api('POST', '/dsh-remote/read', body)
      }).catch((e) => {
        const raw = String((e && e.message) || e)
        const error = new Error(workspaceText('file.readFail', sessionId, { msg: raw }))
        error.code = e?.code; error.localCopy = e?.localCopy; error.rawMessage = raw
        throw error
      })
    }

    function listRemoteDir(path, sessionId) {
      return ensureMirrors().then(() => api('GET', withSessionQuery('/dsh-remote/ls?path=' + encodeURIComponent(path || ''), sessionId))).catch((e) => {
        throw new Error(workspaceText('file.listFail', sessionId, { msg: ((e && e.message) || e) }))
      })
    }

    function joinRemote(base, name) {
      if (!base) return name
      return base.replace(/[\\/]+$/, '') + (base.includes('\\') ? '\\' : '/') + name
    }

    // ── Remote explorer tab ────────────────────────────────────────────────
    // Row glyphs: the host FileTypeIcon when the bundle ships one —
    // directories take its 'folder' kind (the host glyph has no open/closed
    // variant, matching our old SVG which drew the same path for both states),
    // files derive the kind from the file name (an unknown extension lands on
    // the 'other' glyph). Older hosts keep the inline monochrome SVGs
    // (fill: currentColor → follows the row text color, i.e. black on the
    // sidebar). The (open)/(name) parameters survive so call sites stay
    // meaningful on both paths.
    const IconFolder = (open) => HostFileTypeIcon
      ? React.createElement(HostFileTypeIcon, { kind: 'folder', size: 14 })
      : React.createElement('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'currentColor', style: { flexShrink: 0 },
      },
        React.createElement('path', { d: 'M1.5 3.5A1.5 1.5 0 0 1 3 2h3.2a1.5 1.5 0 0 1 1.06.44L8.5 3.7h4.5A1.5 1.5 0 0 1 14.5 5.2V12A1.5 1.5 0 0 1 13 13.5H3A1.5 1.5 0 0 1 1.5 12V3.5Zm2.5 1a.5.5 0 0 0 0 1h1.2a.5.5 0 0 0 0-1H4Z' }),
      )
    const IconFile = (name) => HostFileTypeIcon
      ? React.createElement(HostFileTypeIcon, { path: String(name || ''), size: 14 })
      : React.createElement('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'currentColor', style: { flexShrink: 0, opacity: 0.85 },
      },
        React.createElement('path', { d: 'M3.5 1.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V5.2a1 1 0 0 0-.29-.7L10.5 1.79a1 1 0 0 0-.7-.29H3.5Zm1.5 3h2.25a.75.75 0 0 1 0 1.5H5a.75.75 0 0 1 0-1.5ZM5 9.5h6a.75.75 0 0 1 0 1.5H5a.75.75 0 0 1 0-1.5Zm0 2.25h4a.75.75 0 0 1 0 1.5H5a.75.75 0 0 1 0-1.5Z' }),
      )

    // Issue #32: the remote tree's expansion list travels on the TAB (`meta`),
    // never on better-sidebar's session-shared `expanded` array. Best-effort:
    // an older sidebar without tab meta simply forgets the expansion on reload.
    const TAB_EXPANDED_META = 'remoteExpanded'
    /** The tab's persisted expansion list, or null when the tab records none
     *  (so a caller can tell "never expanded" from "expanded then collapsed
     *  everything"). */
    function readTabExpanded(tab) {
      try {
        const meta = tab && tab.meta
        if (!meta || typeof meta !== 'object' || !(TAB_EXPANDED_META in meta)) return null
        const list = meta[TAB_EXPANDED_META]
        return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : []
      } catch { return null }
    }
    /** Fallback store when the sidebar predates tab meta (no persistence then,
     *  but the tree still opens and closes within the page's lifetime). */
    const tabExpandedFallback = new Map()
    function tabExpandedOf(tab) {
      const fromMeta = readTabExpanded(tab)
      if (fromMeta !== null) return fromMeta
      const id = tab && tab.id
      return (id && tabExpandedFallback.get(id)) || []
    }
    function writeTabExpanded(ctx, tab, next) {
      const id = tab && tab.id
      if (id) tabExpandedFallback.set(id, next)
      try {
        if (!ctx || !tab || !id || typeof ctx.get !== 'function') return next
        const bs = ctx.get('betterSidebar')
        if (!bs || typeof bs.updateTab !== 'function') return next
        const meta = tab.meta && typeof tab.meta === 'object' ? tab.meta : {}
        bs.updateTab(id, { meta: { ...meta, [TAB_EXPANDED_META]: next } })
      } catch { /* expansion memory is best-effort */ }
      return next
    }
    function toggleTabExpanded(ctx, tab, path, current) {
      const cur = Array.isArray(current) ? current : tabExpandedOf(tab)
      const next = cur.includes(path) ? cur.filter((p) => p !== path) : [...cur, path]
      return writeTabExpanded(ctx, tab, next)
    }

    // Issue #32 healing, kept pure so it is directly testable: an older
    // dsh-remote pushed REMOTE paths into better-sidebar's session-shared
    // `expanded` set through onToggleDir. That set is PERSISTED (localStorage
    // `dsh-sidebar:v1:<sessionId>`) and the built-in local Files tree loads
    // every entry through a LOCAL fs.realpath, so those remote paths kept
    // failing with ENOENT until the set was cleaned.
    //
    // Return exactly the entries this tree owns: the current remote root and
    // anything under it. That range is remote-only by construction (the root
    // comes from resolve-mirror), so a legitimate local directory cannot
    // match. A LOCAL MIRROR path is never evicted — on a host whose own home is
    // an ancestor of the remote root (a macOS host driving a macOS remote) the
    // mirror under $DSH_HOME/remote-workspaces would otherwise fall inside it.
    //
    // On a WINDOWS host the sweep is broader and complete: a POSIX-absolute
    // entry (`/home/...`) can never be a valid local path there (Windows paths
    // are drive- or UNC-rooted), which is exactly why the bug only bit Windows.
    // That also cleans pollution left by an earlier remote root, which no
    // per-root rule could find.
    function isPosixAbsolutePath(p) {
      return typeof p === 'string' && p.startsWith('/') && !p.startsWith('//')
    }
    function windowsHost() {
      try {
        const nav = typeof navigator !== 'undefined' ? navigator : null
        if (!nav) return false
        if (nav.userAgentData && typeof nav.userAgentData.platform === 'string') {
          return /win/i.test(nav.userAgentData.platform)
        }
        if (typeof nav.platform === 'string' && nav.platform) return /win/i.test(nav.platform)
        return typeof nav.userAgent === 'string' && /windows/i.test(nav.userAgent)
      } catch { return false }
    }
    function strayRemoteSharedPaths(root, shared, hostIsWindows = windowsHost()) {
      if (!Array.isArray(shared) || !shared.length) return []
      let prefix = ''
      if (typeof root === 'string' && root !== '' && root !== '/') prefix = root.replace(/[\\/]+$/, '')
      const isMirror = (p) => p.includes('/remote-workspaces/') || p.includes('\\remote-workspaces\\')
      return shared.filter((p) => {
        if (typeof p !== 'string' || p === '' || isMirror(p)) return false
        if (prefix !== '' && (p === prefix || p === root ||
          p.startsWith(prefix + '/') || p.startsWith(prefix + '\\'))) return true
        return hostIsWindows && isPosixAbsolutePath(p)
      })
    }

    // Issue #32: the remote tree must NOT use better-sidebar's `expanded` /
    // `onToggleDir` props. That pair is the SESSION-shared expansion set, which
    // the built-in local Files tree also reads and loads as local directories
    // through /sidebar/api fs.tree. Feeding it remote paths (/home/...) made the
    // core tree run a LOCAL fs.realpath on them; on win32 a POSIX path counts as
    // absolute (drive-rooted), so it resolved to `D:\home\...` and failed with
    // ENOENT. Own the expansion here and persist it on the tab instead.
    //
    // Because that shared set is PERSISTED, an already-affected user stays
    // broken across reloads, so the stray entries are also migrated eagerly (see
    // migratePollutedSidebarState) and healed again from the tab (below).
    const SIDEBAR_STATE_PREFIX = 'dsh-sidebar:v1:'
    /**
     * Strip remote paths a pre-fix dsh-remote left in PERSISTED sidebar state,
     * before the built-in Files tree loads them. Only entries that cannot be a
     * valid local path on this host are removed (see strayRemoteSharedPaths).
     * Best-effort: any storage failure just leaves the tab-level healing to do
     * the job on the next load.
     *
     * @param storage - a Storage-like object (window.localStorage).
     * @param hostIsWindows - overrides host detection (tests).
     * @returns how many stray entries were removed.
     */
    function migratePollutedSidebarState(storage, hostIsWindows = windowsHost()) {
      if (!storage || typeof storage.length !== 'number') return 0
      let cleaned = 0
      try {
        const keys = []
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i)
          if (key && key.startsWith(SIDEBAR_STATE_PREFIX)) keys.push(key)
        }
        for (const key of keys) {
          const raw = storage.getItem(key)
          if (typeof raw !== 'string' || raw === '') continue
          let parsed
          try { parsed = JSON.parse(raw) } catch { continue }
          if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.expanded)) continue
          const stray = strayRemoteSharedPaths('', parsed.expanded, hostIsWindows)
          if (!stray.length) continue
          const drop = new Set(stray)
          parsed.expanded = parsed.expanded.filter((p) => !drop.has(p))
          storage.setItem(key, JSON.stringify(parsed))
          cleaned += stray.length
        }
      } catch { /* storage unavailable: the tab-level healing still runs */ }
      return cleaned
    }

    // `evictStray` heals state an older dsh-remote already polluted: the tree
    // calls it once it knows its remote root, and it drops exactly those paths
    // from the shared set. It is a plain function (not an effect) so the rule is
    // directly testable.
    function RemoteExplorerTabOwned(props) {
      const [expanded, setExpanded] = React.useState(tabExpandedOf(props.tab))
      // Track synchronous multi-toggle loops (e.g. revealDirectory) within a
      // render so each call accumulates onto the latest list instead of reading
      // stale props.tab (issue #531).
      let currentExpanded = expanded
      const sharedExpanded = Array.isArray(props.expanded) ? props.expanded : []
      const evictShared = typeof props.onToggleDir === 'function' ? props.onToggleDir : null
      // Heal without needing the remote root: on a Windows host a POSIX-absolute
      // entry can never be a valid local path, so the sweep is complete there.
      // (The root-scoped sweep for the session's own remote tree runs inside the
      // tab, which is where the resolved root becomes known.)
      const sharedKey = sharedExpanded.join('\u0000')
      React.useEffect(() => {
        if (!evictShared || localWorkspaceSession(props.scope?.sessionId)) return
        const stray = strayRemoteSharedPaths('', sharedKey ? sharedKey.split('\u0000') : [])
        for (const p of stray) evictShared(p)
      }, [sharedKey, evictShared])
      // Explicitly drop the framework's session-shared pair from the child.
      const owned = { ...props }
      delete owned.expanded
      delete owned.onToggleDir
      return React.createElement(RemoteExplorerTab, {
        ...owned,
        evictStray: (root) => {
          if (!evictShared || !sharedExpanded.length || localWorkspaceSession(props.scope?.sessionId)) return []
          const stray = strayRemoteSharedPaths(root, sharedExpanded)
          for (const p of stray) evictShared(p)
          return stray
        },
        expanded,
        onCollapseAll: () => {
          currentExpanded = []
          writeTabExpanded(props.ctx, props.tab, [])
          setExpanded([])
        },
        onToggleDir: (path) => {
          currentExpanded = toggleTabExpanded(props.ctx, props.tab, path, currentExpanded)
          setExpanded(currentExpanded)
        },
      })
    }

    const explorerMemory = new Map()
    const fileViewMemory = new Map()
    const explorerSelectionListeners = new Set()
    function rememberRemoteSelection(sessionId, path) {
      const key = sessionId || ''
      const state = explorerMemory.get(key) || {}
      explorerMemory.set(key, { ...state, selected: path })
      for (const notify of explorerSelectionListeners) notify(key, path)
    }
    // Session-scoped Git checkout picked in the FILE TREE. It is a view-only
    // preference: the session working directory, its mirror binding and the
    // rw_* tools are untouched. Empty means "follow the session workspace root".
    const explorerCheckoutMemory = new Map()
    const checkoutListeners = new Set()
    function useExplorerCheckout(sessionId) {
      const [, repaint] = React.useState(0)
      React.useEffect(() => {
        const listener = key => { if (key === sessionId) repaint(n => n + 1) }
        checkoutListeners.add(listener)
        return () => checkoutListeners.delete(listener)
      }, [sessionId])
      return explorerCheckoutOf(sessionId)
    }
    function explorerCheckoutOf(sessionId) {
      return explorerCheckoutMemory.get(String(sessionId || '')) || ''
    }
    function rememberExplorerCheckout(sessionId, path) {
      const key = String(sessionId || '')
      const value = String(path || '')
      if (explorerCheckoutOf(key) === value) return
      if (value) explorerCheckoutMemory.set(key, value)
      else explorerCheckoutMemory.delete(key)
      // A checkout can be cleared inside a state updater when a worktree disappears.
      Promise.resolve().then(() => { for (const notify of checkoutListeners) notify(key) })
    }
    /** Lexical containment for LOCAL paths (case-folded only for Windows drives). */
    function localPathWithin(root, target) {
      return !!mirrorForCwd(target, [{ dir: root }])
    }
    function useRemoteTerminal(sessionId, onOpened) {
      const [pending, setPending] = React.useState(false)
      const [error, setError] = React.useState('')
      const lifetime = React.useRef(null)
      React.useEffect(() => { setPending(false); setError(''); return () => { lifetime.current?.abort(); lifetime.current = null } }, [sessionId])
      const open = async () => {
        if (lifetime.current) return
        const controller = new AbortController()
        lifetime.current = controller
        setPending(true); setError('')
        try {
          const right = SIDEBAR_RIGHT
          const terminals = WEB_TERMINALS
          if (!right || !terminals || typeof terminals.launchShells !== 'function') throw new Error(workspaceText('workbench.terminalUnavailable', sessionId))
          const choices = await terminals.launchShells(sessionId, controller.signal)
          if (controller.signal.aborted) return
          if (right.mounted && typeof right.mounted.getSnapshot === 'function' && right.mounted.getSnapshot() !== sessionId) return
          const shells = choices.shells || []
          const isRemote = s => s.name === 'remote ssh' || /(^|[\\/])remote ssh(?:\.cmd)?$/i.test(s.path || '')
          const local = localWorkspaceSession(sessionId)
          const shell = local
            ? shells.find(s => !isRemote(s) && (s.path === choices.selectedShell || s.name === choices.selectedShell)) || shells.find(s => !isRemote(s))
            : shells.find(isRemote)
          if (!shell) throw new Error(workspaceText('workbench.terminalUnavailable', sessionId))
          right.openTab('terminal', { params: { shellPath: shell.path } })
          onOpened?.()
        } catch (e) { if (!controller.signal.aborted) setError(String(e.message || e)) }
        finally { if (lifetime.current === controller) { lifetime.current = null; setPending(false) } }
      }
      return { open, pending, error }
    }
    function WorkbenchIcon({ name, size = 16, className }) {
      const paths = {
        remote: 'M2 3h12v8H2zM6 14h4M8 11v3m-3-7 2 2-2 2m4 0h2',
        terminal: 'm3 4 4 4-4 4m6 0h4',
        refresh: 'M13 6a5 5 0 1 0 0 5M13 2v4H9',
        collapse: 'M4 5h9v8H4zM1 10V2h8',
        search: 'M10.5 10.5 14 14M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0',
        branch: 'M5 2v8a3 3 0 0 0 3 3h3M5 5h4a2 2 0 0 0 2-2M4 2h2M10 2h2M10 13h2',
        close: 'm4 4 8 8m0-8-8 8',
        copy: 'M5 5h8v9H5zM2 11V2h8',
        wrap: 'M2 4h12M2 8h9a2 2 0 0 1 0 4H8m2-2-2 2 2 2M2 12h3',
        folder: 'M2 4h5l2 2h5v7H2z',
        file: 'M4 2h5l3 3v9H4zM9 2v4h3',
        down: 'm5 6 3 3 3-3',
        up: 'm5 10 3-3 3 3',
        right: 'm6 4 4 4-4 4',
        left: 'm10 4-4 4 4 4',
        more: 'M3 8h.01M8 8h.01M13 8h.01',
        server: 'M2 2.5h12V7H2zM2 9h12v4.5H2zM4.5 4.8h.1m-.1 6.4h.1',
        watch: 'M1 8Q8-2 15 8Q8 18 1 8ZM10.25 8a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0',
        history: 'M1.6 3v3.5h3.5M2 6.5a6.2 6.2 0 1 1 .4 4M8 4.6V8l2 1.4',
        clock: 'M14.3 8A6.3 6.3 0 1 1 1.7 8a6.3 6.3 0 0 1 12.6 0M8 4.5V8l2.4 1.5',
        play: 'M4.5 2.5v11L13 8z',
        check: 'M2.5 8.2 6 11.5 13.5 4',
        alert: 'M7.1 2.4a1 1 0 0 1 1.8 0l5.4 9.8a1 1 0 0 1-.9 1.5H2.6a1 1 0 0 1-.9-1.5zM8 6v3m0 2.2v.1',
        arrowLeft: 'M13.5 8h-11m4.5-4.5L2.5 8 7 12.5',
        layers: 'm1.5 5 6.5-3.5L14.5 5 8 8.5zM1.5 8 8 11.5 14.5 8M1.5 11 8 14.5 14.5 11',
        code: 'M5 4.5 1.5 8 5 11.5m6-7L14.5 8 11 11.5M9.5 2.5l-3 11',
        download: 'M8 2v8m0 0 3.2-3.2M8 10 4.8 6.8M2.5 13h11',
      }
      return React.createElement('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className, style: { flexShrink: 0 } }, React.createElement('path', { d: paths[name] || paths.file }))
    }
    function uiGlyph(name, size = 16) {
      return React.createElement(WorkbenchIcon, { name: ({ git: 'branch', chevron: 'right' })[name] || name, size })
    }
    function WorkbenchAction({ icon, label, onClick, disabled, pressed }) {
      return React.createElement('button', { type: 'button', className: 'dsh-rw-action', title: label, 'aria-label': label, 'aria-pressed': pressed, disabled, onClick }, React.createElement(WorkbenchIcon, { name: icon }))
    }

    function CloseButton({ label, onClick, disabled, title, size = 14 }) {
      return React.createElement('button', { type: 'button', className: 'dsh-rw-action', 'aria-label': label, title: title === undefined ? label : title, disabled, onClick },
        HostCloseIcon ? React.createElement(HostCloseIcon, { size }) : React.createElement(WorkbenchIcon, { name: 'close', size: size + 2 }))
    }
    function Chevron({ dir = 'right', size = 14, className }) {
      const host = dir === 'down' ? HostChevronDownIcon : dir === 'up' ? HostChevronUpIcon : dir === 'left' ? HostChevronLeftIcon : HostChevronRightIcon
      return host ? React.createElement(host, { size, className }) : React.createElement(WorkbenchIcon, { name: dir, size: size + 2, className })
    }
    function RwCheckbox({ checked, onChange, label, disabled, title, className }) {
      if (HostCheckbox) return React.createElement(HostCheckbox, { checked: !!checked, onChange, label, disabled, title, className })
      return React.createElement('label', { className: 'dsh-rw-check' + (className ? ' ' + className : ''), title }, React.createElement('input', { type: 'checkbox', checked: !!checked, disabled, onChange: (event) => onChange(event.target.checked) }), label)
    }
    function disclosureRow({ open, onToggle, title, icon, accessory, className, titleClassName }) {
      return React.createElement('div', { className: 'dsh-rw-disclosure-head' + (className ? ' ' + className : ''), 'data-open': open || undefined },
        React.createElement('button', { type: 'button', className: 'dsh-rw-disclosure-row' + (titleClassName ? ' ' + titleClassName : ''), 'aria-expanded': open, onClick: onToggle },
          React.createElement(Chevron, { dir: open ? 'down' : 'right', size: 14, className: 'dsh-rw-disclosure-chevron' }),
          icon ? React.createElement('span', { className: 'dsh-rw-disclosure-icon' }, icon) : null,
          React.createElement('span', { className: 'dsh-rw-disclosure-label' }, title)),
        accessory || null)
    }
    function RwDisclosure({ open, onToggle, title, icon, accessory, children, className, titleClassName }) {
      return React.createElement('div', { className: 'dsh-rw-disclosure' + (className ? ' ' + className : '') },
        disclosureRow({ open, onToggle, title, icon, accessory, titleClassName }), open && children ? children : null)
    }
    function RwDetails({ title, accessory, children, className, defaultOpen = false, icon, titleClassName }) {
      const [open, setOpen] = React.useState(defaultOpen)
      return React.createElement(RwDisclosure, { open, onToggle: () => setOpen(!open), title, icon, accessory, className, titleClassName }, children)
    }
    function RwSelect({ id, label, value, options, onChange, disabled, size = 'md', style, align = 'end', title, className }) {
      const [open, setOpen] = React.useState(false)
      const compact = size === 'sm'
      const current = options.find(option => option.value === value)
      const text = current ? current.label : (value || '')
      const triggerStyle = { ...(compact ? { height: 26, padding: '0 8px', gap: 4, fontSize: 11 } : { height: 32, padding: '0 12px', gap: 6, fontSize: 13 }), ...style }
      const cls = 'dsh-rw-select' + (className ? ' ' + className : '')
      if (!HostMenu) return React.createElement('select', { id, value, disabled, title: title === undefined ? label : title, 'aria-label': label, className: cls, onChange: (event) => onChange(event.target.value), style: triggerStyle },
        options.map(option => React.createElement('option', { key: option.value, value: option.value }, option.label)))
      return React.createElement(HostMenu, {
        open, onClose: () => setOpen(false), portal: true, align, selectedId: value,
        className: 'dsh-rw-select-anchor', items: options.map(option => ({ id: option.value, label: option.label })),
        onSelect: (next) => { setOpen(false); if (next !== value) onChange(next) },
        anchor: React.createElement('button', { id, type: 'button', className: cls, disabled, title: title === undefined ? text : title, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: (event) => { event.preventDefault(); event.stopPropagation(); setOpen(v => !v) }, style: triggerStyle },
          React.createElement('span', { className: 'dsh-rw-select-value' }, text),
          React.createElement(Chevron, { dir: 'down', size: compact ? 12 : 14, className: 'dsh-rw-select-chevron' })),
      })
    }
    // Tree-style remote file explorer. Data is listed live from the remote host
    // over /dsh-remote/ls, rooted at this session's remote workspace dir.
    function RemoteWorkspaceSearch(props) {
      const { sessionId, query, mode, includeIgnored, caseSensitive } = props
      const viewKey = JSON.stringify([sessionId, props.root, query, mode, includeIgnored, caseSensitive])
      const [state, setState] = React.useState(null)
      const [retry, setRetry] = React.useState(0)
      const [focused, setFocused] = React.useState(0)
      const stopRef = React.useRef(null)
      React.useEffect(() => {
        let disposed = false, id = null, pollTimer = null
        const initial = { viewKey, query, mode, status: 'starting', results: [], scannedDirs: 0, scannedFiles: 0, skipped: 0, errors: 0, elapsedMs: 0 }
        setState(initial); setFocused(0)
        const cancelRemote = () => { if (id) void api('POST', '/dsh-remote/search', withSessionBody({ action: 'cancel', id }, sessionId)).catch(() => {}) }
        const stop = () => {
          if (disposed) return
          disposed = true; clearTimeout(startTimer); if (pollTimer) clearTimeout(pollTimer)
          cancelRemote(); setState(old => ({ ...(old || initial), status: 'cancelled' }))
        }
        stopRef.current = stop
        const receive = response => {
          if (!response?.ok || !response.search) throw new Error(response?.error || tr('workspaceSearch.failed'))
          const search = response.search
          id = search.id
          if (disposed) { cancelRemote(); return }
          setState({ ...search, viewKey })
          if (search.status === 'running') pollTimer = setTimeout(poll, 750)
        }
        const failed = error => { if (!disposed) setState(old => ({ ...(old || initial), status: 'failed', error: error.message || String(error) })) }
        const poll = () => {
          if (!disposed && id) api('GET', withSessionQuery('/dsh-remote/search?id=' + encodeURIComponent(id), sessionId)).then(receive).catch(failed)
        }
        const startTimer = setTimeout(() => {
          const body = { action: 'start', query, mode, includeIgnored, caseSensitive }
          if (props.root) body.root = props.root
          api('POST', '/dsh-remote/search', withSessionBody(body, sessionId)).then(receive).catch(failed)
        }, props.retryKey || retry ? 0 : 350)
        return () => { disposed = true; clearTimeout(startTimer); if (pollTimer) clearTimeout(pollTimer); cancelRemote(); if (stopRef.current === stop) stopRef.current = null }
      }, [sessionId, props.root, query, mode, includeIgnored, caseSensitive, props.retryKey, retry])
      const current = state && state.viewKey === viewKey ? state : { status: 'starting', results: [], scannedDirs: 0, scannedFiles: 0, elapsedMs: 0 }
      const running = current.status === 'starting' || current.status === 'running'
      const statusKey = ({ starting: 'workspaceSearch.starting', running: 'workspaceSearch.running', completed: 'workspaceSearch.completed', partial: 'workspaceSearch.partial', cancelled: 'workspaceSearch.cancelled', failed: 'workspaceSearch.failed' })[current.status] || 'workspaceSearch.starting'
      const navigate = event => {
        if (event.isComposing || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
        const rows = Array.from(event.currentTarget.querySelectorAll('[data-rw-search-result]'))
        const index = rows.indexOf(event.target.closest?.('[data-rw-search-result]'))
        if (index < 0) return
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
        setFocused(next); rows[next]?.focus()
      }
      return React.createElement('section', { className: 'dsh-rw-search-panel', 'aria-label': tr('workspaceSearch.results'), 'aria-busy': running },
        React.createElement('div', { className: 'dsh-rw-search-progress' },
          React.createElement('div', { role: 'status', 'aria-live': 'polite', style: { flex: 1, minWidth: 0 } },
            React.createElement(RwDetails, { className: 'dsh-rw-search-details', title: [tr(statusKey), tr('workspaceSearch.matches', { n: current.results.length }), running ? tr('workspaceSearch.scanned', { n: (current.scannedDirs || 0) + (current.scannedFiles || 0) }) : null].filter(Boolean).join(' · ') },
              React.createElement('div', { className: 'dsh-rw-search-detail-body' },
                React.createElement('div', {}, tr('workspaceSearch.progress', { dirs: current.scannedDirs || 0, files: current.scannedFiles || 0, results: current.results.length, seconds: ((current.elapsedMs || 0) / 1000).toFixed(1) })),
                current.skipped || current.errors ? React.createElement('div', {}, tr('workspaceSearch.skipped', { skipped: current.skipped || 0, errors: current.errors || 0 })) : null,
                current.currentPath ? React.createElement('div', { className: 'dsh-rw-path', title: current.currentPath }, current.currentPath) : null))),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, fontSize: 11, padding: '3px 7px' }, onClick: () => running ? stopRef.current?.() : setRetry(value => value + 1) }, tr(running ? 'workspaceSearch.stop' : 'workspaceSearch.retry'))),
        current.error ? React.createElement('div', { role: 'alert', style: { padding: '8px 10px', fontSize: 12, color: T.danger, overflowWrap: 'anywhere' } }, current.error) : null,
        current.status === 'partial' ? React.createElement('div', { style: { padding: '6px 10px', fontSize: 11, color: T.warn } }, tr('workspaceSearch.partialHint')) : null,
        running ? React.createElement('progress', { className: 'dsh-rw-search-indicator', 'aria-label': tr('workspaceSearch.running') }) : null,
        React.createElement('div', { role: 'list', 'aria-label': tr('workspaceSearch.results'), className: 'dsh-rw-search-results', onKeyDown: navigate },
          current.results.map((result, index) => React.createElement('button', {
            key: result.path + ':' + (result.line || 0), type: 'button', role: 'listitem', className: 'dsh-rw-search-result', 'data-rw-search-result': result.relative,
            tabIndex: index === focused ? 0 : -1, onFocus: () => setFocused(index), title: result.path,
            onClick: () => result.type === 'directory' ? props.onRevealDirectory(result.path) : props.onOpenFile(result.path, result.line),
          },
            React.createElement('span', { style: { marginTop: 2, flexShrink: 0 } }, result.type === 'directory' ? IconFolder(false) : IconFile(result.name)),
            React.createElement('span', { style: { minWidth: 0, flex: 1 } },
              React.createElement('span', { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                React.createElement('strong', { className: 'dsh-rw-path', style: { fontWeight: 500, flex: 1 } }, result.name),
                React.createElement('span', { style: { color: T.muted, fontSize: 10, flexShrink: 0 } }, result.line ? tr('workspaceSearch.line', { n: result.line }) : null)),
              React.createElement('span', { className: 'dsh-rw-path', style: { display: 'block', color: T.muted, fontSize: 11, marginTop: 3 } }, result.relative.includes('/') ? result.relative.slice(0, result.relative.lastIndexOf('/')) : ''),
              result.text != null ? React.createElement('span', { style: { display: 'block', marginTop: 4, fontFamily: 'monospace', fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, result.text) : null))),
          !current.results.length ? React.createElement('div', { style: { padding: '20px 12px', fontSize: 12, color: T.muted, lineHeight: 1.7 } }, tr(running ? 'workspaceSearch.wait' : current.status === 'completed' ? 'workspaceSearch.empty' : 'workspaceSearch.noneYet')) : null))
    }

    function RemoteExplorerTab(props) {
      const tr = (key, params) => workspaceText(key, props.scope?.sessionId, params)
      const [status, setStatus] = React.useState(null)
      const [root, setRoot] = React.useState('') // execution-world project root for this session
      const [data, setData] = React.useState({}) // dir -> { entries | error | loading }
      const dataRef = React.useRef(data)
      const [err, setErr] = React.useState('')
      const [busy, setBusy] = React.useState('')
      // Issue #207: the local path of the last mirror download from the tree's
      // context menu — shown with a "show in folder" action, because the
      // download itself is invisible (no path picker is involved by design).
      const [dlNote, setDlNote] = React.useState(null)
      const revealDlNote = (p) => api('POST', '/dsh-remote/fs', withSessionBody({ op: 'revealLocal', path: p }, sessionId)).catch(() => { /* best-effort; the path is still shown */ })
      const [picker, setPicker] = React.useState(false)
      // Issue #180: the remote root the user EXPLICITLY picked in this panel.
      // It only ever overrides what this session's explorer shows — it is never
      // written into the session's workspace binding and never used as a
      // fallback for "the current machine" (issue #13).
      // Issue #580: remember WHICH session picked it. Switching to a local or
      // unbound session kept listing the previous session's remote path
      // (`/dsh-remote/ls?workspace=local` with a remote path fails), so a pick
      // now only applies to the session that made it.
      const [pickedRoot, setPickedRoot] = React.useState({ sessionId: '', path: '' })
      const [menu, setMenu] = React.useState(null) // { x, y, path, isDir, name }
      const [rootOpen, setRootOpen] = React.useState(true) // first level expanded by default
      const [hoverPath, setHoverPath] = React.useState('') // row hover highlight
      /** Row whose path was just copied — shows a brief「已复制」label. */
      const [copiedPath, setCopiedPath] = React.useState('')
      const [selectedPath, setSelectedPath] = React.useState(() => explorerMemory.get(props.scope?.sessionId || '')?.selected || '')
      const [filter, setFilter] = React.useState('')
      const [filterOpen, setFilterOpen] = React.useState(false)
      const [searchMode, setSearchMode] = React.useState('names')
      const [searchIgnored, setSearchIgnored] = React.useState(false)
      const [searchCase, setSearchCase] = React.useState(false)
      const [searchOptionsOpen, setSearchOptionsOpen] = React.useState(false)
      const [searchRetry, setSearchRetry] = React.useState(0)
      const revealPending = React.useRef(null)
      const filterRef = React.useRef(null)
      const remoteTerminal = useRemoteTerminal(props.scope && props.scope.sessionId, props.onTerminalOpened)
      const [namePrompt, setNamePrompt] = React.useState(null) // { kind, path, name }
      const confirmUi = useConfirm()
      React.useEffect(() => { ensureChromeCss() }, [])
      const expanded = Array.isArray(props.expanded) ? props.expanded : []
      const scopeCwd = props.scope && props.scope.cwd
      const sessionId = props.scope && props.scope.sessionId
      React.useEffect(() => {
        setSelectedPath(explorerMemory.get(sessionId || '')?.selected || '')
        const select = (key, path) => { if (key === (sessionId || '')) setSelectedPath(path) }
        explorerSelectionListeners.add(select)
        return () => explorerSelectionListeners.delete(select)
      }, [sessionId])
      React.useEffect(() => {
        const node = treeRef.current
        if (!node) return
        node.scrollTop = explorerMemory.get(sessionId || '')?.scrollTop || 0
      }, [root, sessionId])
      React.useEffect(() => { if (filterOpen) filterRef.current?.focus() }, [filterOpen])

      const storeLevel = (path, level) => {
        dataRef.current = { ...dataRef.current, [path]: level }
        setData(dataRef.current)
      }

      // ── Git worktree / checkout switcher ──────────────────────────────────
      // The explorer-scoped view choice: it re-roots the file tree (and the
      // relative-link base the editor resolves against) without touching the
      // session's working directory or its mirror binding.
      const [checkout, setCheckout] = React.useState(() => explorerCheckoutOf(sessionId))
      const [checkouts, setCheckouts] = React.useState([])
      const [sessionRoot, setSessionRoot] = React.useState('')
      const checkoutRequest = React.useRef(0)
      React.useEffect(() => {
        setCheckout(explorerCheckoutOf(sessionId))
        setCheckouts([])
        return () => { checkoutRequest.current++ }
      }, [sessionId])
      const loadCheckouts = React.useCallback(() => {
        if (!sessionId) return
        const ticket = ++checkoutRequest.current
        api('GET', withSessionQuery('/dsh-remote/git?action=checkouts', sessionId))
          .then((result) => {
            if (ticket !== checkoutRequest.current) return
            const entries = (Array.isArray(result?.entries) ? result.entries : []).filter(entry =>
              entry?.path && (!localWorkspaceSession(sessionId) || localPathWithin(sessionCwdFor(sessionId), entry.path)))
            setCheckouts(entries)
            setCheckout((current) => {
              if (current && !entries.some((entry) => entry && entry.path === current)) {
                rememberExplorerCheckout(sessionId, '')
                return ''
              }
              return current
            })
          })
          .catch(() => { /* not a Git repo / Git unavailable: switcher stays hidden */ })
      }, [sessionId])
      const checkoutScope = React.useRef(null)

      const viewKey = workspaceMemoryKey(sessionId) + '\0' + String(scopeCwd || '') + '\0' + String(checkout || '')
      const viewRef = React.useRef({ key: viewKey, requests: new Map() })
      if (viewRef.current.key !== viewKey) {
        viewRef.current = { key: viewKey, requests: new Map() }
        dataRef.current = {}; setData({}); setRoot(''); setStatus(null); setBusy(''); setErr('')
      }
      React.useEffect(() => () => { viewRef.current = { key: '', requests: new Map() } }, [])
      const expandedRef = React.useRef(expanded)
      expandedRef.current = expanded
      const treeRef = React.useRef(null)
      const [focusedPath, setFocusedPath] = React.useState('')
      React.useEffect(() => {
        if (!focusedPath || !treeRef.current) return
        const exists = Array.from(treeRef.current.querySelectorAll('[data-rw-tree-row]')).some((row) => row.getAttribute('data-rw-tree-row') === focusedPath)
        if (!exists) setFocusedPath(root)
      }, [data, root, rootOpen, expanded, focusedPath])


      const loadDir = React.useCallback((dir, opts) => {
        const view = viewRef.current
        const existing = dataRef.current[dir]
        if (existing && existing.loading && view.requests.has(dir) && !(opts && opts.force)) return
        if (!(opts && opts.force) && existing && !existing.loading) return
        const request = {}
        view.requests.set(dir, request)
        const current = () => viewRef.current === view && view.requests.get(dir) === request
        if (!opts?.quiet || !existing?.entries) storeLevel(dir, { ...existing, loading: true })
        return listRemoteDir(dir, sessionId)
          .then((res) => {
            if (!current()) return
            const items = Array.isArray(res && res.items) ? res.items : []
            const sorted = items.slice().sort((a, b) => {
              if (a.type === 'dir' && b.type !== 'dir') return -1
              if (a.type !== 'dir' && b.type === 'dir') return 1
              return String(a.name).localeCompare(String(b.name))
            })
            storeLevel(dir, { entries: sorted, missing: !!(res && res.missing) })
          })
          .catch((e) => {
            if (!current()) return
            if (existing && existing.entries) storeLevel(dir, { ...existing, loading: false, softError: String(e.message || e) })
            else storeLevel(dir, { loading: false, error: String(e.message || e) })
          })
      }, [sessionId])

      // Resolve this session's remote root, then load it and every expanded dir.
      // Re-runs whenever the session scope changes (switching conversations, or
      // the async sessionCwd fetch landing), so the sidebar follows the session's
      // own workspace dir.
      const rootRef = React.useRef('')
      const refreshStatus = React.useCallback((opts) => {
        const view = viewRef.current
        const refresh = {}
        view.refresh = refresh
        const current = () => viewRef.current === view && view.refresh === refresh
        setErr('')
        const applyRoot = (r, connected) => {
          if (!current()) return
          const prevRoot = rootRef.current
          rootRef.current = r
          setRoot(r)
          // Full reset ONLY when the session's remote root actually changed
          // (different workspace / different conversation). When we just come
          // back to this tab with the same workspace, keep the loaded tree so
          // expanded dirs and their contents stay put.
          const sameRoot = prevRoot && r && prevRoot === r
          if (!sameRoot) {
            setData({})
            dataRef.current = {}
          }
          if (r) {
            // Not connected (e.g. freshly restarted, machine no longer active):
            // show a clear disconnected state instead of firing ls requests
            // that all fail with AggregateError / 500 in a loop.
            // A bound remote session lists on demand even if this process has
            // not yet opened the SSH socket; only an unbound/disconnected
            // machine-scoped view should show the empty "未连接" state.
            if (!connected && !sessionId) {
              storeLevel(r, { error: tr('explorer.notConnected') })
              return
            }
            if (!sameRoot) {
              storeLevel(r, { loading: true })
            }
            loadDir(r, { force: true })
            for (const dir of expandedRef.current) if (dir !== r) loadDir(dir, { force: true })

          }
        }
        const resolveRoot = async () => {
          if (opts?.force) await refreshMirrors()
          else await ensureMirrors()
          // An explicit pick wins over everything below, but ONLY while this
          // session has no mirror of its own to honour: a session that IS bound
          // to a remote workspace must always show that binding (issue #13).
          const picked = pickedRoot.sessionId === sessionId ? String(pickedRoot.path || '') : ''
          if (localWorkspaceSession(sessionId)) {
            if (picked) return picked
            return fetchWorkspaceContext(sessionId).then(value => value.root || '')
          }
          if (scopeCwd) {
            return api('GET', '/dsh-remote/resolve-mirror?local=' + encodeURIComponent(scopeCwd))
              .then((r) => (r && r.remotePath) || picked || '')

          }
          if (sessionId) return resolveSessionRemote(sessionId, true).then((r) => r || picked || '')
          return Promise.resolve(picked)
        }
        resolveRoot().then((resolved) => {
          if (!current()) return
          const base = resolved || ''
          // Classify the workspace before building the first checkout query.
          const scope = workspaceMemoryKey(sessionId) + '\0' + base
          if (opts?.force || checkoutScope.current !== scope) {
            checkoutScope.current = scope
            loadCheckouts()
          }
          setSessionRoot(base)
          // The explorer's explicit checkout replaces the session workspace root
          // for this file tree only; the session cwd is never moved.
          const r = String(checkout || '') || base
          return fetchRemoteStatus(sessionId).then((s) => {
            if (!current()) return
            if (s) setStatus(s)
            // Issue #180: with the mirror registry unreadable we cannot tell a
            // local session from a remote one we failed to recognise, so the
            // "this session is a local workspace" copy is a guess. Say what
            // actually happened instead of silently showing an empty local pane.
            if (!r && !localWorkspaceSession(sessionId) && MIRRORS.error) {
              setErr(tr('explorer.registryUnavailable'))
              return
            }
            // Issue #13: NEVER fall back to the machine-level workspace here —
            // a session whose cwd is not a mirror is a LOCAL session and shows
            // the "no remote workspace" empty state instead.
            applyRoot(r || '', !!(s && s.connected))
          })
        }).catch((e) => {
          if (!current()) return
          setErr(String(e.message || e))
          const r = rootRef.current
          const previous = dataRef.current[r]
          if (r && previous && previous.entries) storeLevel(r, { ...previous, loading: false, softError: String(e.message || e) })
        })
      }, [scopeCwd, sessionId, pickedRoot, checkout, loadCheckouts])

      const [watchTree, setWatchTree] = React.useState(false)
      React.useEffect(() => {
        if (!watchTree || props.visible === false || !root) return
        const timer = setInterval(() => {
          if (!document.hidden) {
            for (const dir of [root, ...expandedRef.current.filter(p => p !== root)].slice(0, 12)) loadDir(dir, { force: true })
          }
        }, 6000)
        return () => clearInterval(timer)
      }, [watchTree, props.visible, root, loadDir])
      React.useEffect(() => { setWatchTree(false) }, [sessionId, root])
      React.useEffect(() => { refreshStatus() }, [refreshStatus])
      React.useEffect(() => { if (props.visible) refreshStatus({ visible: true }) }, [props.visible])
      // Load dirs as they get expanded (keep already-loaded content).
      React.useEffect(() => { if (root) for (const dir of expanded) loadDir(dir, { keep: true }) }, [root, expanded, loadDir])
      // Issue #32 healing: once the remote root is known, drop the paths an
      // older dsh-remote left in better-sidebar's PERSISTED session-shared
      // expansion set (the built-in local tree was loading them through a local
      // fs.realpath and failing). See strayRemoteSharedPaths().
      React.useEffect(() => {
        if (root && typeof props.evictStray === 'function') props.evictStray(root)
      }, [root, props.evictStray])
      /** Shared dispatch for the context menu (host Menu or the DOM fallback). */
      const runMenuAction = (id, m) => {
        if (!m) return
        if (id === 'open') { if (m.isDir) { if (props.onToggleDir) props.onToggleDir(m.path) } else openFile(m.path); return }
        if (id === 'download') { doFs('download', { path: m.path }); return }
        if (id === 'download-client') { downloadToComputer(m.path); return }
        if (id === 'copy-rel') { copyPath(relPath(m.path), m.path); return }
        if (id === 'copy-abs') { copyPath(m.path, m.path); return }
        if (id === 'rename') { setNamePrompt({ kind: 'rename', path: m.path, name: m.name }); return }
        if (id === 'delete') { confirmUi.ask(tr('explorer.deleteConfirm', { path: m.path })).then((ok) => { if (ok) doFs('remove', { path: m.path }, true) }) }
      }
      // ── Context-menu portal: append to document.body so the sidebar's
      //    overflow/transform cannot clip it. Pure DOM, no React portal needed.
      //    Only the FALLBACK when the host ships no Menu primitive: the main
      //    path renders HostMenu (anchored, body-portaled, keyboard-navigable).
      React.useEffect(() => {
        if (!menu || HostMenu) return
        const host = document.createElement('div')
        host.style.cssText = 'position:fixed;z-index:999999;pointer-events:auto'
        const box = document.createElement('div')
        box.style.cssText = 'position:fixed;left:' + menu.x + 'px;top:' + menu.y + 'px;z-index:999999;background:var(--dsw-alias-bg-layer-2,#1f1f23);border:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,0.5));border-radius:8px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,0.4);min-width:170px;font-family:system-ui,sans-serif;color:var(--dsw-alias-label-primary,#e4e4e7)'
        const mkItem = (label, danger, fn) => {
          const d = document.createElement('div')
          d.textContent = label
          d.style.cssText = 'padding:6px 10px;cursor:pointer;font-size:12px;color:' + (danger ? 'var(--dsw-static-red-400,#e06c75)' : 'inherit') + ';border-radius:4px;white-space:nowrap;transition:background 0.1s'
          d.onmouseenter = () => { d.style.background = 'var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.14))' }
          d.onmouseleave = () => { d.style.background = 'transparent' }
          d.addEventListener('click', (e) => { e.stopPropagation(); setMenu(null); fn() })
          return d
        }
        box.appendChild(mkItem(menu.isDir ? tr('explorer.menuExpand') : tr('explorer.menuOpen'), false, () => runMenuAction('open', menu)))
        if (!menu.isDir) box.appendChild(mkItem(tr('explorer.menuDownloadLocal'), false, () => runMenuAction('download-client', menu)))
        if (!menu.isDir && !localWorkspaceSession(sessionId)) box.appendChild(mkItem(tr('explorer.menuDownload'), false, () => runMenuAction('download', menu)))
        box.appendChild(mkItem(tr('explorer.menuCopyRel'), false, () => runMenuAction('copy-rel', menu)))
        box.appendChild(mkItem(tr('explorer.menuCopyAbs'), false, () => runMenuAction('copy-abs', menu)))
        box.appendChild(mkItem(tr('explorer.menuRename'), false, () => runMenuAction('rename', menu)))
        box.appendChild(mkItem(menu.isDir ? tr('explorer.menuDeleteDir') : tr('explorer.menuDelete'), true, () => runMenuAction('delete', menu)))
        host.appendChild(box)
        document.body.appendChild(host)
        const close = (e) => { if (!box.contains(e.target)) { setMenu(null) } }
        // Delay adding listener so the same mousedown that opened the menu doesn't close it
        const tid = setTimeout(() => document.addEventListener('mousedown', close), 0)
        return () => { clearTimeout(tid); document.removeEventListener('mousedown', close); host.remove() }
        // confirmUi.ask is stable (useCallback); depending on the wrapper object
        // would rebuild the menu DOM on every render.
      }, [menu, confirmUi.ask])

      // Open one remote file. The viewer is a RESOURCE tab type: the address
      // names the file, and the HOST's tab registry picks the type that claims
      // it (ours, `dsh-resource://dsh-remote/**`). That is the same call the
      // native explorer makes through `onOpenFile`, so one file behaves
      // identically in both compositions — and it needs no better-sidebar
      // descriptor, whose only effect would have been a switch that unregisters
      // the viewer.
      const openFile = (p, line) => {
        if (props.onOpenFile) { props.onOpenFile(p, line); return }
        const sessionId = (props.scope && props.scope.sessionId) || ''
        try {
          const right = props.ctx && props.ctx.get && props.ctx.get('sidebarRight')
          if (right && typeof right.openResource === 'function') {
            right.openResource(remoteFileAddress(sessionId, p), Number.isSafeInteger(line) && line > 0 ? { params: { line } } : undefined)
            return
          }
        } catch (e) {
          console.warn('[dsh-remote] remote file open failed:', e)
          return
        }
        console.warn('[dsh-remote] no right-sidebar resource opener; remote file not opened')
      }

      const revealDirectory = (path) => {
        const trimRoot = (value) => {
          const text = String(value || '')
          if (!text) return ''
          if (/^\/+$/.test(text)) return '/'
          if (/^[A-Za-z]:[\\/]+$/.test(text)) return text.slice(0, 2) + '\\'
          return text.replace(/[\\/]+$/, '')
        }
        const rootPath = trimRoot(root)
        const target = trimRoot(path)
        // Issue #580: a search result is not guaranteed to live under THIS tree's
        // root (for example, a stale result from before switching worktrees).
        // Slicing such a path by root.length produced a corrupted directory and
        // listed a path that cannot exist, so refuse it instead.
        const within = rootPath === '/'
          ? target.startsWith('/')
          : (target === rootPath || localPathWithin(rootPath, target))
        if (!rootPath || !target || !within) return
        setFilter(''); setFilterOpen(false); setRootOpen(true)
        const relative = target.slice(rootPath.length).replace(/^[\\/]+/, '')
        let current = root
        loadDir(root, { force: true })
        for (const segment of relative.split(/[\\/]+/).filter(Boolean)) {
          current = joinRemote(current, segment)
          if (!expandedRef.current.includes(current)) props.onToggleDir?.(current)
          loadDir(current, { force: true })
        }
        rememberRemoteSelection(sessionId, path); revealPending.current = path
      }
      React.useEffect(() => {
        if (!revealPending.current || !treeRef.current) return
        const row = Array.from(treeRef.current.querySelectorAll('[data-rw-tree-row]')).find(element => element.getAttribute('data-rw-tree-row') === revealPending.current)
        if (row) { row.scrollIntoView?.({ block: 'nearest' }); row.focus?.(); revealPending.current = null }
      }, [data, expanded, filterOpen])

      const doFs = (op, payload, refreshParent) => {
        const view = viewRef.current
        const refreshTree = () => {
          if (!refreshParent) return
          if (root) loadDir(root, { force: true })
          for (const dir of expanded) if (dir !== root) loadDir(dir, { force: true })
        }
        setBusy(op)
        return api('POST', '/dsh-remote/fs', withSessionBody({ op, ...payload }, sessionId))
          .then((r) => {
            if (viewRef.current !== view) return
            setErr('')
            // Issue #207: the explorer used to discard the download response —
            // the file landed in the local mirror with zero feedback, reading
            // as "the download did nothing".
            if (op === 'download' && r && r.local) setDlNote({ path: String(r.local) })
            refreshTree()
          })
          .catch((e) => {
            if (viewRef.current !== view) return
            setErr(String(e.message || e))
            if (e.code === 'REMOTE_REMOVE_INCOMPLETE') refreshTree()
          })
          .finally(() => { if (viewRef.current === view) setBusy('') })
      }

      const onCtx = (e, path, isDir, name) => {
        e.preventDefault(); e.stopPropagation()
        setMenu({ x: e.clientX, y: e.clientY, path, isDir, name })
      }
      const ctxItem = (label, danger, fn) => React.createElement('div', {
        onClick: (e) => { e.stopPropagation(); setMenu(null); fn() },
        className: 'dsh-rw-list-item',
        style: { padding: '6px 10px', cursor: 'pointer', fontSize: 12, color: danger ? T.danger : T.label, borderRadius: 4, whiteSpace: 'nowrap' },
      }, label)

      // The path shown by「复制相对地址」: relative to this session's remote
      // workspace root (mirror of the built-in local tree's cwd-relative copy).
      const relPath = (p) => {
        if (!root) return p
        const r = String(root).replace(/[\\/]+$/, '')
        const s = String(p)
        if (s === r) return '.'
        if (s.startsWith(r + '/')) return s.slice(r.length + 1)
        if (s.startsWith(r + '\\')) return s.slice(r.length + 1)
        return s
      }
      // Copy `text`, then briefly flag the row whose path was copied.
      const copyPath = (text, path) => {
        copyToClipboard(text).then((ok) => {
          if (!ok) return
          setCopiedPath(path)
          window.setTimeout(() => {
            setCopiedPath((cur) => (cur === path ? '' : cur))
          }, 1200)
        })
      }
      /** Trailing「已复制」feedback for a row (after a successful copy). */
      const copiedMark = (path) => (copiedPath === path
        ? React.createElement('span', { style: { fontSize: 11, opacity: 0.75, flexShrink: 0, color: T.ok } }, tr('explorer.copied'))
        : null)

      const downloadToComputer = (p) => {
        setErr('')
        downloadRemoteFileToClient(sessionId, p).catch((e) => setErr(String((e && e.message) || e)))
      }

      // One tree row (dir toggles via the framework's onToggleDir; file opens).
      // Text uses the normal foreground (theme-following) — no accent green.
      const treeKeyDown = (e) => {
        if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
        const rows = Array.from(e.currentTarget.querySelectorAll('[data-rw-tree-row]'))
        const at = rows.indexOf(e.target)
        if (at < 0) return
        const row = rows[at]
        const path = row.getAttribute('data-rw-tree-row')
        const expanded = row.getAttribute('aria-expanded')
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault()
          const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
          rows[next]?.focus()
        } else if (e.key === 'ArrowRight' && expanded !== null) {
          e.preventDefault()
          if (expanded === 'false') row.click()
          else rows[at + 1]?.focus()
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          if (expanded === 'true') row.click()
          else {
            const level = Number(row.getAttribute('aria-level'))
            for (let i = at - 1; i >= 0; i--) if (Number(rows[i].getAttribute('aria-level')) < level) { rows[i].focus(); break }
          }
        } else if (e.key === 'F2') {
          e.preventDefault(); setNamePrompt({ kind: 'rename', path, name: path.split(/[\\/]/).pop() })
        } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault()
          const rect = row.getBoundingClientRect()
          setMenu({ path, name: path.split(/[\\/]/).pop(), isDir: expanded !== null, x: rect.left + 12, y: rect.bottom })
        }
      }

      const row = (entry, depth) => {
        const pad = depth * 22 + 6
        const hovered = hoverPath === entry.path
        const base = {
          display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', paddingLeft: pad, minHeight: 28, boxSizing: 'border-box',
          borderRadius: 4, cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap',
          overflow: 'hidden', textOverflow: 'ellipsis', transition: 'background 0.12s ease',
          background: hovered ? 'rgba(128,128,128,0.14)' : 'transparent',
          color: T.label,
        }
        if (entry.type === 'dir') {
          const isOpen = expanded.includes(entry.path)
          return React.createElement('div', { key: entry.path, role: 'none' },
            React.createElement('div', {
              role: 'treeitem', className: 'dsh-rw-tree-row', 'aria-selected': selectedPath === entry.path, 'data-rw-tree-row': entry.path, 'aria-level': depth + 1, tabIndex: focusedPath === entry.path ? 0 : -1, onFocus: () => setFocusedPath(entry.path),
              'aria-expanded': isOpen,
              onClick: () => { setSelectedPath(entry.path); if (props.onToggleDir) props.onToggleDir(entry.path) },
              onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (props.onToggleDir) props.onToggleDir(entry.path) } },
              onContextMenu: (e) => onCtx(e, entry.path, true, entry.name),
              onMouseEnter: () => setHoverPath(entry.path),
              onMouseLeave: () => setHoverPath((p) => (p === entry.path ? '' : p)),
              style: base,
              title: entry.path,
            },
              React.createElement('span', { className: 'dsh-rw-tree-chevron' }, React.createElement(Chevron, { dir: isOpen ? 'down' : 'right', size: 12 })),
              React.createElement('span', { style: { flexShrink: 0, color: T.label, display: 'inline-flex' } }, IconFolder(isOpen)),
              React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, fontWeight: 500 } }, entry.name),
              copiedMark(entry.path),
            ),
            isOpen ? renderLevel(entry.path, depth + 1) : null,
          )
        }
        return React.createElement('div', {
          role: 'treeitem', className: 'dsh-rw-tree-row', 'aria-selected': selectedPath === entry.path, 'data-rw-tree-row': entry.path, 'aria-level': depth + 1, tabIndex: focusedPath === entry.path ? 0 : -1, onFocus: () => setFocusedPath(entry.path), key: entry.path,
          onClick: () => { rememberRemoteSelection(sessionId, entry.path); openFile(entry.path) },
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rememberRemoteSelection(sessionId, entry.path); openFile(entry.path) } },
          onContextMenu: (e) => onCtx(e, entry.path, false, entry.name),
          onMouseEnter: () => setHoverPath(entry.path),
          onMouseLeave: () => setHoverPath((p) => (p === entry.path ? '' : p)),
          style: base,
          title: entry.path,
        },
          React.createElement('span', { className: 'dsh-rw-tree-chevron' }),
          React.createElement('span', { style: { flexShrink: 0, display: 'inline-flex' } }, IconFile(entry.name)),
          React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 } }, entry.name),
          copiedMark(entry.path),
          hovered ? React.createElement('span', {
            className: 'dsh-rw-row-download',
            role: 'button',
            tabIndex: -1,
            title: tr('explorer.downloadLocal'),
            'aria-label': tr('explorer.downloadLocal'),
            onClick: (e) => { e.preventDefault(); e.stopPropagation(); downloadToComputer(entry.path) },
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); downloadToComputer(entry.path) } },
            style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', color: T.muted, cursor: 'pointer', padding: '0 2px' },
          }, React.createElement(WorkbenchIcon, { name: 'download', size: 13 })) : null,
          (entry.size != null || entry.mtime)
            ? React.createElement('span', { className: 'dsh-rw-row-meta', style: { fontSize: 10, flexShrink: 0, fontFamily: 'monospace' }, title: entry.mtime ? fmtTime(entry.mtime) : '' }, humanSize(entry.size))
            : null,
        )
      }

      const renderLevel = (dir, depth) => {
        const level = data[dir]
        if (level === undefined || (level.loading && !level.entries)) {
          return React.createElement('div', { key: dir + ':loading', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', paddingLeft: depth * 22 + 6, fontSize: 13, opacity: 0.6 } }, tr('explorer.loading'))
        }
        if (level.missing) {
          return React.createElement('div', { key: dir + ':missing', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', paddingLeft: depth * 22 + 6, fontSize: 13, opacity: 0.6 } }, tr('explorer.dirMissing'))
        }
        if (level.error !== undefined) {
          return React.createElement('div', { key: dir + ':err', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', paddingLeft: depth * 22 + 6, fontSize: 13, color: T.danger } }, React.createElement('span', { role: 'alert' }, level.error), React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => loadDir(dir, { force: true }) }, tr('project.retry')))
        }
        const items = level.entries || []
        const soft = level.softError
            ? React.createElement('div', { key: dir + ':softerr', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', paddingLeft: depth * 22 + 6, fontSize: 11, opacity: 0.6, color: T.warn } }, tr('explorer.softError', { msg: level.softError }), React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => loadDir(dir, { force: true }) }, tr('project.retry')))
          : null
        if (!items.length) return soft || React.createElement('div', { style: { padding: '8px 12px', paddingLeft: depth * 22 + 6, color: T.muted, fontSize: 12 } }, tr('explorer.emptyFolder'))
        return React.createElement('div', { key: dir + ':list' },
          items.map((it) => row({ ...it, path: joinRemote(dir, it.name) }, depth)),
          soft,
        )
      }

      React.useEffect(() => {
        if (!root || props.visible === false) return
        const view = viewRef.current
        const timer = setInterval(() => {
          fetchRemoteStatus(sessionId).then((next) => { if (next && viewRef.current === view) setStatus(next) })
          if (localWorkspaceSession(sessionId)) {
            loadDir(root, { force: true, quiet: true })
            for (const dir of expandedRef.current) if (dir !== root) loadDir(dir, { force: true, quiet: true })
          }
        }, 5000)
        return () => clearInterval(timer)
      }, [root, sessionId, props.visible])

      const rootName = root ? String(root).split(/[\\/]/).filter(Boolean).pop() || root : ''
      const rootLevel = data[root]
      const connectionState = !rootLevel || rootLevel.loading ? 'loading' : (rootLevel.error || rootLevel.softError) ? 'interrupted' : 'ready'
      // The local-workspace pool fences every read to its original root, so a
      // sibling worktree it would refuse is not offered as a checkout there.
      const checkoutList = checkouts.filter((entry) => entry && typeof entry.path === 'string' && entry.path
        && (!localWorkspaceSession(sessionId) || localPathWithin(sessionCwdFor(sessionId), entry.path)))
      const checkoutOptions = (() => {
        const list = [], seen = new Set()
        const add = (path, label) => {
          if (!path || seen.has(path)) return
          seen.add(path); list.push({ path, label: label || path })
        }
        if (sessionRoot && !checkoutList.some((entry) => entry.path === sessionRoot)) {
          add(sessionRoot, tr('explorer.checkoutSession') + ' · ' + sessionRoot)
        }
        for (const entry of checkoutList) add(entry.path, entry.label || entry.path)
        if (root) add(root, root)
        return list
      })()
      // '' follows the session workspace root; any other value is the explicit
      // checkout the user picked for this file tree.
      const checkoutValue = checkout || root || sessionRoot
      const official = status?.execution?.mode === 'official'
      const officialMismatch = official && status.execution.supported === false
      const canReviewCheckout = !localWorkspaceSession(sessionId) && !official && SIDEBAR_RIGHT?.openTabIn &&
        checkoutList.some(entry => entry.path === checkout)
      const chooseCheckout = (value) => {
        const next = value === sessionRoot ? '' : value
        if (next === checkout) return
        setCheckout(next)
        rememberExplorerCheckout(sessionId, next)
        setPickedRoot({ sessionId: '', path: '' })
        setSelectedPath('')
        props.onCollapseAll?.()
        setRootOpen(true)
      }

      const watchLabel = watchTree ? studioText('停止监听', 'Stop watching files') : studioText('监听', 'Watch files')
      const treeHostRaw = status?.host ? (status.username ? status.username + '@' : '') + status.host : tr('workbench.remote')
      const treeHostAlias = String(status?.alias || '').trim()
      const treeHost = treeHostAlias ? (status?.username ? status.username + '@' : '') + treeHostAlias : treeHostRaw
      const treeHostTitle = treeHostAlias && status?.host ? treeHost + ' (' + treeHostRaw + ')' : treeHost
      return React.createElement('div', { 'data-rw-explorer': '', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0,
        '--rw-work-accent': T.accent, '--rw-work-selected': T.accentSoft, '--rw-work-secondary': T.secondary } },
        React.createElement('div', { style: { padding: '8px 10px', borderBottom: '1px solid ' + T.rule, maxHeight: '65%', overflowY: 'auto' } },
          React.createElement('div', { 'data-rw-explorer-toolbar': '', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', flex: '1 0 100%', gap: 6, minWidth: 0, minHeight: 26 } },
              React.createElement('span', { 'data-rw-explorer-title': '', style: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 } }, tr('workbench.explorer')),
              !localWorkspaceSession(sessionId) && SIDEBAR_RIGHT?.openTabIn && React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn', 'data-rw-studio-tree': true, onClick: () => openStudio(sessionId, { tab: 'activity' }),
              }, uiGlyph('history', 14), studioText('AI 工作记录', 'AI activity'))),
            React.createElement(WorkbenchAction, { icon: 'terminal', label: tr('workbench.openTerminal'), disabled: !root || remoteTerminal.pending, onClick: remoteTerminal.open }),
            React.createElement(WorkbenchAction, { icon: 'branch', label: localWorkspaceSession(sessionId) ? tr('changes.title') : studioText('远端 Git / SVN 改动', 'Remote Git / SVN changes'), disabled: !root, onClick: () => openWorkspaceChanges(sessionId, props.onOpenChanges) }),
            React.createElement(WorkbenchAction, { icon: 'search', label: tr('workbench.filter'), pressed: filterOpen, disabled: !root, onClick: () => { setFilterOpen((v) => !v); setFilter('') } }),
            !localWorkspaceSession(sessionId) && React.createElement(WorkbenchAction, { icon: 'watch', label: watchLabel, pressed: watchTree, onClick: () => setWatchTree(v => !v) }),
            React.createElement(WorkbenchAction, { icon: 'refresh', label: tr('explorer.refresh'), onClick: () => refreshStatus({ force: true }) }),
            // Issue #180: this entry point disappeared in 1.0.0 (b28fcc3) while
            // the empty state still told the user to click it, so "pick a remote
            // workspace" had no way in at all. `explorer.more` ("…") survived
            // only as an unused translation string.
            React.createElement(WorkbenchAction, { icon: 'more', label: tr('explorer.pickRemote'), pressed: picker, onClick: () => setPicker((v) => !v) }),
            React.createElement(WorkbenchAction, { icon: 'collapse', label: tr('workbench.collapse'), disabled: !root, onClick: () => { props.onCollapseAll?.(); setRootOpen(true) } }),
          ),
          React.createElement('div', { className: 'dsh-rw-path', title: treeHostTitle, style: { marginTop: 5, paddingInline: 4, display: 'flex', alignItems: 'center', gap: 7, color: T.secondary } },
            React.createElement('span', { 'aria-hidden': true, style: { width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: connectionState === 'ready' ? T.ok : connectionState === 'interrupted' ? T.warn : T.muted } }),
            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: FONT_MONO } }, treeHost)),
          checkoutOptions.length > 1 ? React.createElement('div', { 'data-rw-explorer-checkout-row': '', style: { marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
            React.createElement('span', { style: { fontSize: 11, color: T.muted, whiteSpace: 'nowrap' }, title: tr('explorer.checkoutHint') }, tr('explorer.checkoutLabel')),
            React.createElement('select', {
              'data-rw-explorer-checkout': true, 'aria-label': tr('explorer.checkoutLabel'), title: tr('explorer.checkoutHint'),
              className: 'dsh-rw-select dsh-rw-input', value: checkoutValue, onChange: (event) => chooseCheckout(event.target.value),
              style: { ...inputS, background: T.subtle, borderColor: T.rule, flex: 1, minWidth: 0, width: '100%', maxWidth: '100%', fontSize: 12, boxSizing: 'border-box', padding: '5px 6px' },
            }, checkoutOptions.map((option) => React.createElement('option', { key: option.path, value: option.path }, option.label)))) : null,
          checkout && sessionRoot && checkout !== sessionRoot ? React.createElement('div', {
            'data-rw-target-drift': 'true', role: 'status',
            style: { marginTop: 9, padding: '8px 10px', borderInlineStart: '2px solid ' + T.caution, background: T.subtle, color: T.label, fontSize: 12, lineHeight: 1.55, overflowWrap: 'anywhere' },
          },
            React.createElement('div', {}, uiGlyph('alert', 14), studioText('仅切换了浏览目录 ', 'Browsing only '), React.createElement('code', {}, checkout)),
            React.createElement('div', {}, official ? studioText('会话工作区 ', 'Session workspace ') : studioText('Agent 执行目录 ', 'Agent runs in '), React.createElement('code', {}, sessionRoot)),
            official && React.createElement('div', {}, officialMismatch ? studioText('官方 SSH 目标异常 ', 'Check official SSH target ') : studioText('官方 SSH 执行目录 ', 'Official SSH directory '),
              React.createElement('code', {}, status.execution.cwd || '—'), studioText('。当前无法管理工作树会话。', '. Worktree session controls are unavailable.')),
            React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginTop: 4 } },
              React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn',
                onClick: () => chooseCheckout(sessionRoot),
              }, uiGlyph('arrowLeft', 13), official ? studioText('回到会话目录', 'Back to workspace') : studioText('回到 Agent 目录', 'Back to Agent root')),
              canReviewCheckout && React.createElement('button', {
                type: 'button', className: 'dsh-rw-btn',
                'data-rw-review-checkout': checkout,
                onClick: () => {
                  if (explorerCheckoutOf(sessionId) === checkout) openStudio(sessionId, { tab: 'trees', checkout })
                },
              }, uiGlyph('git', 13), studioText('查看工作树会话', 'Review worktree sessions')))) : null,
          filterOpen ? React.createElement('div', { className: 'dsh-rw-search-controls' },
            React.createElement('input', { ref: filterRef, type: 'search', className: 'dsh-rw-input', 'aria-label': tr('workspaceSearch.query'), placeholder: tr('workspaceSearch.placeholder'), value: filter, onChange: e => setFilter(e.target.value), onKeyDown: e => { if (e.isComposing) return; if (e.key === 'Escape') { e.stopPropagation(); setFilter(''); setFilterOpen(false) } else if (e.key === 'Enter') { e.preventDefault(); setSearchRetry(value => value + 1) } }, style: { ...inputS, boxSizing: 'border-box', width: '100%', fontSize: 12 } }),
            React.createElement('div', { className: 'dsh-rw-search-scope' },
              React.createElement(RwSelect, { value: searchMode, options: ['names', 'files', 'directories', 'content'].map(value => ({ value, label: tr(({ names: 'workspaceSearch.names', files: 'workspaceSearch.files', directories: 'workspaceSearch.directories', content: 'workspaceSearch.content' })[value]) })), onChange: (next) => setSearchMode(next), label: tr('workspaceSearch.mode'), size: 'sm', style: { flex: 1, minWidth: 0 } }),
              HostMenu ? React.createElement(HostMenu, { open: searchOptionsOpen, onClose: () => setSearchOptionsOpen(false), portal: true, align: 'end', selectedIds: [searchCase ? 'case' : null, searchIgnored ? 'ignored' : null].filter(Boolean),
                items: [{ id: 'case', label: tr('workspaceSearch.caseSensitive') }, { id: 'ignored', label: React.createElement('span', { title: tr('workspaceSearch.ignoreHint') }, tr('workspaceSearch.includeIgnored')) }],
                onSelect: (id) => { if (id === 'case') setSearchCase(value => !value); else setSearchIgnored(value => !value) },
                anchor: React.createElement('button', { type: 'button', className: 'dsh-rw-select', 'aria-haspopup': 'menu', 'aria-expanded': searchOptionsOpen, 'aria-label': tr('workspaceSearch.options'), onClick: () => setSearchOptionsOpen(value => !value), style: { height: 26, padding: '0 8px', gap: 4, fontSize: 11, flex: 'none' } },
                  React.createElement('span', { className: 'dsh-rw-select-value' }, searchCase || searchIgnored ? tr('workspaceSearch.activeOptions', { n: Number(searchCase) + Number(searchIgnored) }) : tr('workspaceSearch.options')),
                  React.createElement(Chevron, { dir: 'down', size: 12, className: 'dsh-rw-select-chevron' })) })
                : React.createElement('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexShrink: 0 } },
                React.createElement(RwCheckbox, { checked: searchCase, onChange: setSearchCase, label: tr('workspaceSearch.caseSensitive') }),
                React.createElement(RwCheckbox, { checked: searchIgnored, onChange: setSearchIgnored, title: tr('workspaceSearch.ignoreHint'), label: tr('workspaceSearch.includeIgnored') })))) : null,
        ),
        connectionState === 'interrupted' && root ? React.createElement('div', { role: 'status', style: { padding: '8px 10px', display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: T.caution, background: T.subtle } },
          uiGlyph('alert', 14),
          React.createElement('span', { style: { flex: 1 } }, tr('explorer.connection.interrupted')),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => refreshStatus({ force: true }) }, tr('project.retry'))) : null,
        dlNote ? React.createElement('div', { role: 'status', style: { padding: '6px 10px', display: 'flex', gap: 6, fontSize: 11, alignItems: 'center', background: T.bg } },
          React.createElement('span', { style: { flex: 1, wordBreak: 'break-all' }, title: dlNote.path }, tr('explorer.downloadedNote', { path: dlNote.path })),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => revealDlNote(dlNote.path) }, tr('explorer.showInFolder')),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => setDlNote(null), 'aria-label': tr('explorer.dismissNote') }, '✕')) : null,
        remoteTerminal.error ? React.createElement('div', { role: 'alert', style: { padding: '6px 10px', color: T.danger, fontSize: 12 } }, remoteTerminal.error) : null,
        picker ? React.createElement('div', { style: { padding: 8 } }, React.createElement(DirPicker, {
          open: true, busy: false, registerWorkspace: false, initialTab: 'remote',
          // Issue #180: the picked path used to be dropped on the floor — the
          // picker closed, refreshStatus() re-resolved the SAME session cwd, and
          // the pane did not change. Adopt the picked remote root instead;
          // `pickedRoot` is part of refreshStatus' identity, so the tree reloads.
          onPicked: (localMirror, remotePath) => {
            setPicker(false)
            setCheckout('')
            rememberExplorerCheckout(sessionId, '')
            const next = String(remotePath || '')
            if (next) setPickedRoot({ sessionId, path: next })
            else refreshStatus({ force: true })
          },
          onCancel: () => setPicker(false),
        })) : null,
        root && filterOpen && filter.trim() ? React.createElement(RemoteWorkspaceSearch, { key: sessionId + ':' + root, root, sessionId, query: filter.trim(), mode: searchMode, includeIgnored: searchIgnored, caseSensitive: searchCase, retryKey: searchRetry, onOpenFile: openFile, onRevealDirectory: revealDirectory }) : null,
        React.createElement('div', { role: 'tree', 'aria-label': tr('explorer.tabTitle'), ref: treeRef, onScroll: (e) => explorerMemory.set(sessionId || '', { ...explorerMemory.get(sessionId || ''), scrollTop: e.currentTarget.scrollTop }), onKeyDown: treeKeyDown, style: { flex: 1, overflowY: 'auto', minHeight: 0, padding: '6px 5px', display: filterOpen && filter.trim() ? 'none' : undefined } },
          !root
            ? React.createElement('div', { style: { opacity: 0.6, padding: 12, fontSize: 13 } },
                err ? tr('explorer.cannotResolve') : tr('explorer.localSession'),
                // A failure the user can act on must not look like a fact.
                err ? React.createElement('div', { style: { marginTop: 6, fontSize: 11, opacity: 0.85, wordBreak: 'break-word' }, title: err }, err) : null,
                err ? React.createElement('div', { style: { marginTop: 8 } },
                  React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => refreshStatus({ force: true }) }, tr('explorer.retry'))) : null)
            : React.createElement('div', { key: root },
                React.createElement('div', {
                  role: 'treeitem', className: 'dsh-rw-tree-row', 'data-rw-tree-row': root, 'aria-level': 1, 'aria-expanded': rootOpen, tabIndex: !focusedPath || focusedPath === root ? 0 : -1, onFocus: () => setFocusedPath(root),
                  onClick: () => setRootOpen((v) => !v),
                  onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setRootOpen((v) => !v) } },
                  onContextMenu: (e) => onCtx(e, root, true, rootName),
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', paddingLeft: 6, borderRadius: 5, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: T.label, fontWeight: 600 },
                  title: root,
                },
                  React.createElement('span', { className: 'dsh-rw-tree-chevron' }, React.createElement(Chevron, { dir: rootOpen ? 'down' : 'right', size: 12 })),
                  React.createElement('span', { style: { flexShrink: 0, color: T.label, display: 'inline-flex' } }, IconFolder(rootOpen)),
                  React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 } }, rootName || root),
                ),
                rootLevel && rootOpen ? renderLevel(root, 1) : null,
              ),
        ),
        !(filterOpen && filter.trim()) ? React.createElement('div', { style: { display: 'flex', gap: 6, padding: '6px 10px', borderTop: '1px solid ' + T.rule, alignItems: 'center' } },
          React.createElement('span', { className: 'dsh-rw-path', style: { flex: 1, color: T.secondary, fontFamily: FONT_MONO }, title: root }, root),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, fontSize: 11, padding: '3px 8px' }, disabled: !root || !!busy, onClick: () => setNamePrompt({ kind: 'mkdir', path: root, name: '' }) }, tr('explorer.newDir')) ) : null,
        // context menu — host Menu primitive when available (anchored at the
        // pointer, body-portaled), otherwise the DOM portal in the effect above
        menu && HostMenu ? React.createElement(HostMenu, {
          open: true,
          portal: true,
          // Pointer menu: a current host takes client coordinates (`anchorPoint`),
          // an older one the equivalent zero-size rect. `contextual` adds the
          // standard cursor clearance.
          anchor: null,
          anchorPoint: { x: menu.x, y: menu.y },
          getAnchorRect: () => ({ left: menu.x, top: menu.y, right: menu.x, bottom: menu.y, width: 0, height: 0 }),
          contextual: true,
          items: [
            { id: 'open', label: menu.isDir ? tr('explorer.menuExpand') : tr('explorer.menuOpen') },
            ...(menu.isDir ? [] : [{ id: 'download-client', label: tr('explorer.menuDownloadLocal') }]),
            ...(!menu.isDir && !localWorkspaceSession(sessionId) ? [{ id: 'download', label: tr('explorer.menuDownload') }] : []),
            { id: 'copy-rel', label: tr('explorer.menuCopyRel') },
            { id: 'copy-abs', label: tr('explorer.menuCopyAbs') },
            { id: 'rename', label: tr('explorer.menuRename') },
            { id: 'delete', label: menu.isDir ? tr('explorer.menuDeleteDir') : tr('explorer.menuDelete'), danger: true },
          ],
          onSelect: (id) => { const m = menu; setMenu(null); runMenuAction(id, m) },
          onClose: () => setMenu(null),
        }) : null,
        confirmUi.node,
        err ? React.createElement('div', { style: { color: T.danger, fontSize: 12, padding: '4px 8px' } }, (busy ? tr('explorer.busy') : '') + err) : null,
        namePrompt ? React.createElement(PromptDialog, {
          title: namePrompt.kind === 'rename' ? tr('explorer.renameTitle') : tr('explorer.mkdirTitle'),
          initial: namePrompt.name || '',
          placeholder: namePrompt.kind === 'rename' ? tr('explorer.renamePrompt') : tr('explorer.namePlaceholder'),
          onCancel: () => setNamePrompt(null),
          onSubmit: (nm) => {
            const name = String(nm || '').trim()
            const cur = namePrompt
            setNamePrompt(null)
            if (!name) return
            if (cur.kind === 'rename') {
              if (name === cur.name) return
              doFs('rename', { path: cur.path, dest: joinRemote(String(cur.path).replace(/[\\/][^\\/]*$/, ''), name) }, true)
            } else {
              doFs('mkdir', { path: joinRemote(cur.path, name) }, true)
            }
          },
        }) : null,
      )
    }

    // ── Code view with line numbers + syntax highlighting (issue #104) ────────

    /** Split a link-carried line anchor off a path: trailing `:42` (the way
     *  models cite lines) or nothing. Returns { path, line } with line ≥ 1 or
     *  null. A Windows drive colon never trails a digit sequence after a path
     *  separator, and `path:0` is meaningless, so the strip is unambiguous. */
    function splitLineAnchor(rawPath) {
      // Trailing `:42` or range `:24-30` / `:24:7` (the latter two keep the
      // start line, mirroring the core's own resolver).
      const m = /:(\d+)(?::\d+|-\d+)?$/.exec(String(rawPath || ''))
      if (!m) return { path: String(rawPath || ''), line: null }
      const line = Number(m[1])
      const path = String(rawPath).slice(0, m.index)
      if (!path || line < 1) return { path: String(rawPath || ''), line: null }
      return { path, line }
    }

    /**
     * Line-numbered code body. Tokens come from the host's Shiki highlighter
     * when the grammar is known; otherwise the same rows render unstyled.
     * `jumpLine` scrolls the row into view and flashes it once per open.
     */
    function CodeView(props) {
      const { code, path, jumpLine } = props
      const lang = languageForPathFn ? languageForPathFn(path || '') : undefined
      // useCodeHighlighterFn is a module-level constant, so this hook's
      // presence cannot change between renders — the order stays lawful.
      const highlight = useCodeHighlighterFn ? useCodeHighlighterFn(lang) : null
      const tokenLines = React.useMemo(() => {
        if (!highlight) return null
        try { return highlight(code) || null } catch { return null }
      }, [highlight, code])
      const lines = React.useMemo(() => tokenLines || String(code).split('\n').map((t) => [{ text: t, style: null }]), [tokenLines, code])
      const rowRefs = React.useRef(new Map())
      const digits = String(lines.length).length
      React.useEffect(() => {
        if (!jumpLine) return undefined
        const row = rowRefs.current.get(jumpLine)
        try { if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' }) } catch { /* non-DOM harness */ }
        return undefined
      }, [jumpLine, code, props.jumpRevision])
      return React.createElement('div', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, lineHeight: 1.55, padding: '8px 0', color: T.label, minWidth: props.wrap ? 0 : 'min-content', width: props.wrap ? '100%' : undefined } },
        lines.map((tokens, i) => {
          const ln = i + 1
          const isTarget = jumpLine === ln
          return React.createElement('div', {
            key: isTarget ? ln + 'jump' + String(props.jumpRevision || 0) : ln,
            ref: (el) => { if (el) rowRefs.current.set(ln, el); else rowRefs.current.delete(ln) },
            'data-line': ln,
            className: [isTarget ? 'dsh-rw-line-flash' : '', props.currentMatchLine === ln ? 'dsh-rw-code-current' : (props.matchingLines || []).includes(ln) ? 'dsh-rw-code-hit' : ''].filter(Boolean).join(' ') || undefined,
            style: { display: 'flex', whiteSpace: 'pre', ...(isTarget ? { borderRadius: 4 } : {}) },
          },
            React.createElement('span', {
              'aria-hidden': 'true',
              style: {
                flexShrink: 0, width: digits + 'ch', paddingRight: 12, marginRight: 12,
                textAlign: 'right', userSelect: 'none', color: T.muted, background: v('--dsw-alias-bg-layer-1', '#18181b'), position: 'sticky', left: 0, zIndex: 1,
                borderRight: '1px solid ' + T.border,
              },
            }, String(ln)),
            React.createElement('span', { style: { flex: 1, paddingRight: 12 } },
              tokens.map((tk, ti) => React.createElement('span', { key: ti, style: tk.style || undefined }, tk.text))),
          )
        }),
      )
    }

    // ── Remote file tab (live read, editable text and conflict-aware saves) ──
    /**
     * The host's MarkdownText reads chrome strings off `labels` while rendering
     * fenced code blocks (`labels.code.*`) and footnotes (`labels.footnotes`),
     * and those reads are NOT guarded. A caller that passes only `text` throws
     * inside the host renderer; the error boundary around the pane swallows it
     * and a `.md` containing a code fence opens to a blank page. Wrap the host
     * renderer so an unmet host expectation degrades to source instead.
     */
    const MarkdownGuard = React.Component
      ? class MarkdownGuard extends React.Component {
          constructor(props) { super(props); this.state = { failed: false } }
          static getDerivedStateFromError() { return { failed: true } }
          render() { return this.state.failed ? this.props.fallback : this.props.children }
        }
      // A partial React face (some registries/harnesses) has no `Component`.
      // Passing children through is the right degradation there: there is no
      // host renderer to guard in the first place.
      : (props) => props.children

    function indentRemoteDraft(text, start, end, reverse) {
      const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
      if (start === end && !reverse) {
        const padding = ' '.repeat(2 - (start - lineStart) % 2)
        return { text: text.slice(0, start) + padding + text.slice(end), start: start + padding.length, end: start + padding.length }
      }
      const lineEnd = end > start && text[end - 1] === '\n' ? end - 1 : end
      const nextBreak = text.indexOf('\n', lineEnd)
      const blockEnd = nextBreak < 0 ? text.length : nextBreak
      const block = text.slice(lineStart, blockEnd)
      const lines = block.split('\n')
      let adjustment = 0, firstAdjustment = 0
      const indented = lines.map((line, i) => {
        const remove = reverse ? (line.startsWith('\t') ? 1 : (line.match(/^ {1,2}/)?.[0].length || 0)) : 0
        const delta = reverse ? -remove : 2
        adjustment += delta
        if (i === 0) firstAdjustment = delta
        return reverse ? line.slice(remove) : '  ' + line
      }).join('\n')
      return { text: text.slice(0, lineStart) + indented + text.slice(blockEnd), start: Math.max(lineStart, start + firstAdjustment), end: Math.max(lineStart, end + adjustment) }
    }

    // Keeps the native textarea as the editor: selection, IME, accessibility,
    // clipboard and the browser undo stack never depend on token DOM nodes.
    function HighlightedEditor(props) {
      const value = String(props.value ?? '')
      const lang = languageForPathFn ? languageForPathFn(props.path || '') : undefined
      const highlight = useCodeHighlighterFn ? useCodeHighlighterFn(lang) : null
      const lines = React.useMemo(() => value.split('\n'), [value])
      const large = value.length > 300000 || lines.length > 10000
      const tokenLines = React.useMemo(() => {
        if (!highlight || large) return null
        try {
          const result = highlight(value)
          if (!Array.isArray(result)) return null
          // Never hide native text behind stale, clipped or malformed tokens.
          if (!lines.every((line, index) => Array.isArray(result[index] || []) && (result[index] || []).every(token => token && typeof token.text === 'string') && (result[index] || []).map(token => token.text).join('') === line)) return null
          return result
        } catch { return null }
      }, [highlight, value, lines, large])
      const ownEditorRef = React.useRef(null)
      const paintRef = React.useRef(null)
      const gutterRef = React.useRef(null)
      const compositionRef = React.useRef(false)
      const publishedRef = React.useRef(0)
      const [composing, setComposing] = React.useState(false)
      const [metrics, setMetrics] = React.useState({ width: 0, gutterHeights: [] })
      const layoutEffect = React.useLayoutEffect || React.useEffect
      const lineHeight = 20
      const marked = new Set(props.matchingLines || [])
      const colored = !!tokenLines && !composing
      const paintText = !composing && !large
      const typography = {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13,
        lineHeight: lineHeight + 'px', fontWeight: 400, fontStyle: 'normal', fontVariantLigatures: 'none',
        fontKerning: 'none', fontFeatureSettings: '"liga" 0, "calt" 0', letterSpacing: 0,
        tabSize: 2, textIndent: 0, textAlign: 'left', textTransform: 'none', direction: 'ltr',
        whiteSpace: props.wrap ? 'pre-wrap' : 'pre', overflowWrap: props.wrap ? 'anywhere' : 'normal', wordBreak: 'normal',
      }
      const syncScroll = node => {
        if (paintRef.current) paintRef.current.style.transform = 'translate(' + (-node.scrollLeft) + 'px,' + (-node.scrollTop) + 'px)'
        if (gutterRef.current) gutterRef.current.style.transform = 'translateY(' + (-node.scrollTop) + 'px)'
      }
      const publish = event => { publishedRef.current++; props.onChange?.(event) }
      const notifySelection = node => props.onSelect?.({ currentTarget: node, target: node })
      const measure = () => {
        const node = ownEditorRef.current, paint = paintRef.current
        if (!node || !paint) return
        const heights = Array.from(paint.children, row => row.getBoundingClientRect().height)
        setMetrics(previous => previous.width === node.clientWidth && previous.gutterHeights.length === heights.length && heights.every((height, index) => height === previous.gutterHeights[index])
          ? previous : { width: node.clientWidth, gutterHeights: heights })
        syncScroll(node)
      }
      layoutEffect(() => {
        const node = ownEditorRef.current
        measure()
        if (!node || typeof ResizeObserver !== 'function') return undefined
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        if (paintRef.current) observer.observe(paintRef.current)
        return () => observer.disconnect()
      }, [])
      layoutEffect(measure, [value, props.wrap, tokenLines, metrics.width])
      const revealLine = (requested, select) => {
        const node = ownEditorRef.current, paint = paintRef.current
        if (!node || !paint || !Number.isFinite(Number(requested))) return
        const number = Math.max(1, Math.min(lines.length, Math.trunc(Number(requested))))
        const row = paint.children[number - 1]
        if (select) {
          const offset = lines.slice(0, number - 1).reduce((sum, line) => sum + line.length + 1, 0)
          try { node.focus({ preventScroll: true }) } catch { node.focus() }
          node.setSelectionRange(offset, offset)
          notifySelection(node)
        }
        node.scrollTop = Math.max(0, (row ? row.offsetTop : 10 + (number - 1) * lineHeight) - (node.clientHeight - (row ? row.offsetHeight : lineHeight)) / 2)
        if (select) node.scrollLeft = 0
        syncScroll(node)
        props.onScroll?.({ currentTarget: node, target: node })
      }
      layoutEffect(() => {
        const node = ownEditorRef.current
        if (!node) return undefined
        node.dshScrollToLine = line => revealLine(line, false)
        return () => { delete node.dshScrollToLine }
      }, [value, props.wrap])
      layoutEffect(() => {
        if (!props.jumpLine) return undefined
        const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 0)
        const cancel = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout
        const frame = schedule(() => revealLine(props.jumpLine, true))
        return () => cancel(frame)
      }, [props.path, props.jumpLine, props.jumpRevision])
      layoutEffect(() => { if (props.currentMatchLine) revealLine(props.currentMatchLine, false) }, [props.currentMatchLine])
      const indentSelection = (node, reverse) => {
        const transform = props.indent || indentRemoteDraft
        const result = transform(node.value, node.selectionStart, node.selectionEnd, reverse)
        if (result.text === node.value) return
        // Replace only the changed range. Native insertText records a genuine
        // editing transaction; assigning .value would discard browser undo.
        const before = node.value
        let from = 0, oldEnd = before.length, newEnd = result.text.length
        while (from < oldEnd && from < newEnd && before[from] === result.text[from]) from++
        while (oldEnd > from && newEnd > from && before[oldEnd - 1] === result.text[newEnd - 1]) { oldEnd--; newEnd-- }
        const published = publishedRef.current
        node.setSelectionRange(from, oldEnd)
        let inserted = false
        try { inserted = document.execCommand('insertText', false, result.text.slice(from, newEnd)) } catch { /* unsupported browser */ }
        if (!inserted || node.value !== result.text) node.setRangeText(result.text.slice(from, newEnd), from, oldEnd, 'end')
        // execCommand fires React's input event on supported browsers. The
        // fallback must publish explicitly, without emitting a duplicate edit.
        if (publishedRef.current === published) publish({ currentTarget: node, target: node })
        node.setSelectionRange(result.start, result.end)
        notifySelection(node)
        syncScroll(node)
      }
      return React.createElement('div', {
        'data-rw-highlight-editor': '', 'data-rw-editor-highlighted': colored ? 'true' : 'false',
        style: { position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', overflow: 'hidden', ...typography, background: 'transparent' },
      },
        React.createElement('style', {}, '[data-rw-editor-input]::selection{background:rgba(74,144,226,.32);color:inherit;-webkit-text-fill-color:inherit}'),
        React.createElement('div', { 'aria-hidden': true, 'data-rw-editor-gutter': '', style: { display: large ? 'none' : undefined, flex: '0 0 ' + (Math.max(3, String(lines.length).length) + 2) + 'ch', overflow: 'hidden', borderRight: '1px solid ' + T.border, color: T.muted, userSelect: 'none', ...typography } },
          React.createElement('div', { ref: gutterRef, style: { paddingTop: 10, paddingBottom: 10 } }, (large ? [] : lines).map((_, index) => React.createElement('div', { key: index, style: { height: metrics.gutterHeights[index] || lineHeight, textAlign: 'right', paddingRight: 10, boxSizing: 'border-box' } }, index + 1)))),
        React.createElement('div', { style: { position: 'relative', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' } },
          React.createElement('pre', { ref: paintRef, 'aria-hidden': true, 'data-rw-editor-paint': '', style: { ...typography, position: 'absolute', left: 0, top: 0, margin: 0, border: 0, padding: '10px 12px', boxSizing: 'border-box', width: metrics.width || '100%', pointerEvents: 'none', visibility: paintText ? 'visible' : 'hidden', color: T.label } },
            (large ? [] : lines).map((line, index) => React.createElement('span', {
              key: index + (Number(props.jumpLine) === index + 1 ? '-jump-' + String(props.jumpRevision || 0) : ''),
              'data-line': index + 1, 'data-rw-editor-line': index + 1,
              className: [Number(props.jumpLine) === index + 1 ? 'dsh-rw-line-flash' : '', props.currentMatchLine === index + 1 ? 'dsh-rw-code-current' : marked.has(index + 1) ? 'dsh-rw-code-hit' : ''].filter(Boolean).join(' ') || undefined,
              style: { display: 'block', minHeight: lineHeight, ...typography },
            }, tokenLines && tokenLines[index]?.length
              ? tokenLines[index].map((token, tokenIndex) => React.createElement('span', { key: tokenIndex, 'data-rw-editor-token': '', style: { color: token.style?.color || T.label } }, token.text))
              : line || '\u200b'))),
          React.createElement('textarea', {
            ref: node => { ownEditorRef.current = node; if (typeof props.editorRef === 'function') props.editorRef(node); else if (props.editorRef) props.editorRef.current = node },
            'data-rw-editor-input': '', 'aria-label': props['aria-label'], value, wrap: props.wrap ? 'soft' : 'off',
            spellCheck: false, autoCorrect: 'off', autoCapitalize: 'off', autoComplete: 'off',
            onChange: publish, onSelect: props.onSelect, onMouseUp: props.onMouseUp, onBlur: props.onBlur,
            onScroll: event => { syncScroll(event.currentTarget); props.onScroll?.(event) },
            onCompositionStart: () => { compositionRef.current = true; setComposing(true) },
            onCompositionEnd: event => { compositionRef.current = false; setComposing(false); publish(event) },
            onKeyDown: event => {
              if (compositionRef.current || event.isComposing || event.nativeEvent?.isComposing) return
              if (event.key === 'Tab') { event.preventDefault(); indentSelection(event.currentTarget, event.shiftKey); return }
              props.onKeyDown?.(event)
            },
            style: { ...typography, position: 'absolute', inset: 0, width: '100%', height: '100%', padding: '10px 12px', boxSizing: 'border-box', border: 0, outline: 'none', margin: 0, resize: 'none', background: 'transparent', color: paintText ? 'transparent' : T.label, WebkitTextFillColor: paintText ? 'transparent' : T.label, caretColor: T.label, overflow: 'auto' },
          }),
        ),
      )
    }

    // ── Remote Markdown illustrations ──────────────────────────────────────
    // The host renderer draws `![alt](destination)` two ways: an absolute
    // HTTP(S) destination is used as authored, and EVERYTHING ELSE needs the
    // owner's `pathImages` vocabulary to turn it into a displayable absolute
    // URL (primitives: `imageSource` → `vocabularyImageUrl`). A miss is not an
    // error — it degrades to the alt text, which is exactly why a remote .md
    // showed captions where its figures belong: this pane never passed a
    // vocabulary at all.
    //
    // The built-in document preview supplies one from the LOCAL document path
    // (`markdownImageUrl` → `api/file?path=…`). That answer is wrong for a
    // remote document twice over: the path names a different file (or none) on
    // THIS host, and the host's file route cannot carry bytes that only exist
    // on the far side of the SSH connection. The remote owner therefore answers
    // with `data:` URLs built from the bytes the EXISTING `/dsh-remote/read`
    // route already returns for image extensions (issue #66). `data:` is on the
    // renderer's rewritten-image allowlist, so the host contract needs no
    // change — and a data URL cannot alias a local file the way a path could.
    const MARKDOWN_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|bmp)$/i
    // Per-document and per-cache ceilings: a figure set is normally a handful,
    // and one pathological document must not turn a preview into hundreds of
    // SFTP reads or megabytes of retained base64.
    const MARKDOWN_IMAGE_MAX_PER_DOC = 32
    const MARKDOWN_IMAGE_CACHE_LIMIT = 32
    const MARKDOWN_IMAGE_MAX_BYTES = 2 * 1024 * 1024
    /** `sessionId\0remotePath` → data URL, or null when no readable image exists there. */
    const markdownImageBytes = new Map()
    /** `sessionId\0remotePath` → the in-flight read, so two tabs of one file share it. */
    const markdownImageReads = new Map()

    /**
     * The filesystem path a markdown image destination names.
     *
     * Mirrors the host's own reading of a destination (primitives
     * `markdownImageUrl`): a query/fragment suffix is dropped and the remainder
     * percent-decoded. A destination carrying a URL scheme is either an
     * absolute image the renderer handles itself or another owner's address, so
     * it is NOT resolved here — only local paths are. Windows drive letters are
     * paths, not schemes.
     */
    function markdownImageDestination(value) {
      const authored = String(value == null ? '' : value)
      const cut = authored.search(/[?#]/)
      let path = cut === -1 ? authored : authored.slice(0, cut)
      try { path = decodeURIComponent(path) } catch { return '' }
      if (!path) return ''
      if (/^[a-z]:[\\/]/i.test(path)) return path
      if (/^[a-z][a-z\d+.-]*:/i.test(path)) return ''
      // `//host/x` is protocol-relative (a URL the host renderer refuses), not
      // a remote path; do not turn it into a doomed read.
      if (path.startsWith('//')) return ''
      return path
    }

    /** Parent directory of a POSIX or Windows remote path (string-level). */
    function remoteParentPath(p) {
      const value = String(p || '').replace(/[\\/]+$/, '')
      const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
      if (index < 0) return ''
      if (index === 0) return value.startsWith('\\\\') ? value : '/'
      const parent = value.slice(0, index)
      // A drive root needs its separator back before a child can be joined.
      return /^[a-z]:$/i.test(parent) ? parent + (value.includes('\\') ? '\\' : '/') : parent
    }

    /**
     * Normalize dot segments and separators for file links and Markdown images.
     *
     * The read route normalizes again, so this is not a security boundary —
     * it keeps the CACHE KEY canonical (`a/../img/x.png` and `img/x.png` are
     * one illustration, not two reads) and keeps audit/log entries legible.
     * The rules mirror `normalizeRemotePath` on the host side.
     */
    function normalizeResourcePath(value) {
      const raw = String(value || '')
      if (!raw) return ''
      let prefix = ''
      let rest = raw
      const unc = raw.match(/^(\\\\[^\\/]+\\[^\\/]+)(.*)$/s)
      const drive = raw.match(/^([a-zA-Z]:)(.*)$/s)
      if (unc) { prefix = unc[1]; rest = unc[2] || '' }
      else if (drive) { prefix = drive[1]; rest = drive[2] || '' }
      else if (raw.startsWith('/')) prefix = '/'
      const windows = prefix.startsWith('\\\\') || /^[a-zA-Z]:$/.test(prefix)
      const separator = windows ? '\\' : '/'
      const parts = []
      for (const segment of rest.split(/[\\/]+/)) {
        if (!segment || segment === '.') continue
        if (segment === '..') { parts.pop(); continue }
        parts.push(segment)
      }
      if (prefix === '/') return '/' + parts.join('/')
      if (!prefix) return parts.join(separator)
      const root = prefix.replace(/[\\/]$/, '')
      if (!parts.length) return windows ? root + separator : root
      return root + separator + parts.join(separator)
    }

    /**
     * Resolve one authored image destination against the document's directory.
     * Absolute POSIX / Windows / UNC destinations are taken as authored.
     */
    function resolveMarkdownImagePath(documentPath, destination) {
      const dest = String(destination || '')
      if (!dest) return ''
      if (dest.startsWith('/') || dest.startsWith('\\\\') || /^[a-z]:[\\/]/i.test(dest)) return normalizeResourcePath(dest)
      const doc = String(documentPath || '')
      // The tab always carries an absolute document path; a relative one has
      // no directory to resolve against and must not become a root-relative
      // read on the far side.
      if (!doc || !(doc.startsWith('/') || doc.startsWith('\\\\') || /^[a-z]:[\\/]/i.test(doc))) return ''
      const parent = remoteParentPath(doc)
      return normalizeResourcePath(parent ? joinRemote(parent, dest) : dest)
    }

    /** `sessionId + NUL + path` — the cache and in-flight identity of one illustration. */
    function markdownImageKey(sessionId, path) {
      return String(sessionId || '') + '\0' + String(path || '')
    }

    /**
     * Every image destination one markdown document can plausibly render,
     * resolved to remote absolute paths, deduped and capped.
     *
     * Deliberately a SUPERSET of what the renderer will ask for: inline
     * `![alt](dest)` plus link/reference definitions (`[id]: dest`, which also
     * feed `![alt][id]`). Non-image destinations are dropped BEFORE any read,
     * so a document's ordinary links never cost a round trip. `resolve()` may
     * still miss a destination this scan did not predict — the renderer then
     * keeps the alt text, exactly as before.
     */
    function markdownImageTargets(sessionId, documentPath, text) {
      const targets = []
      const seen = new Set()
      const add = (destination) => {
        if (targets.length >= MARKDOWN_IMAGE_MAX_PER_DOC) return
        const path = markdownImageDestination(destination)
        if (!path || !MARKDOWN_IMAGE_EXTENSION.test(path)) return
        const absolute = resolveMarkdownImagePath(documentPath, path)
        if (!absolute) return
        const key = markdownImageKey(sessionId, absolute)
        if (seen.has(key)) return
        seen.add(key)
        targets.push({ key, path: absolute })
      }
      const source = String(text || '')
      const inline = /!\[[^\]]*\]\(\s*(?:<([^<>]*)>|([^\s()]+))/g
      let match
      while ((match = inline.exec(source)) !== null) add(match[1] !== undefined ? match[1] : match[2])
      const definition = /^[ \t]*\[[^\]]*\]:[ \t]*(?:<([^<>]*)>|([^\s]+))/gm
      while ((match = definition.exec(source)) !== null) add(match[1] !== undefined ? match[1] : match[2])
      return targets
    }

    /**
     * Read one illustration over the session's binding and remember its data
     * URL. Failures are cached as null (alt text stays) so a missing or
     * oversized image costs ONE round trip, not one per render.
     */
    function readMarkdownImage(sessionId, target) {
      const existing = markdownImageReads.get(target.key)
      if (existing) return existing
      const request = api('POST', '/dsh-remote/read',
        withSessionBody({ path: target.path, maxBytes: MARKDOWN_IMAGE_MAX_BYTES }, sessionId))
        .then((payload) => {
          markdownImageBytes.set(target.key, (payload && payload.image && payload.content && payload.mime)
            ? 'data:' + String(payload.mime) + ';base64,' + String(payload.content)
            : null)
        })
        .catch(() => { markdownImageBytes.set(target.key, null) })
        .then(() => {
          while (markdownImageBytes.size > MARKDOWN_IMAGE_CACHE_LIMIT) {
            markdownImageBytes.delete(markdownImageBytes.keys().next().value)
          }
        })
      markdownImageReads.set(target.key, request)
      void request.then(() => { markdownImageReads.delete(target.key) })
      return request
    }

    /**
     * The `pathImages` vocabulary of one remote markdown document.
     *
     * `resolve()` must be synchronous and MarkdownText memoizes the vocabulary
     * (a fresh identity per render would rebuild the host's component table),
     * so the bytes are prefetched by an effect and the object identity changes
     * only when new bytes land: revision is the identity knob, not the clock.
     * Nothing is read while the document is in source mode — the pane only pays
     * for the figures it actually draws.
     */
    function useRemoteMarkdownImages(sessionId, documentPath, text, enabled) {
      const [revision, setRevision] = React.useState(0)
      React.useEffect(() => {
        if (!enabled || !documentPath || !text) return undefined
        const targets = markdownImageTargets(sessionId, documentPath, text)
        const missing = targets.filter((target) => !markdownImageBytes.has(target.key))
        if (!missing.length) return undefined
        let cancelled = false
        ;(async () => {
          for (const target of missing) {
            if (cancelled) return
            await readMarkdownImage(sessionId, target)
            if (cancelled) return
            setRevision((value) => value + 1)
          }
        })()
        return () => { cancelled = true }
      }, [enabled, sessionId, documentPath, text])
      return {
        pathImages: React.useMemo(() => ({
          resolve(value) {
            const path = markdownImageDestination(value)
            if (!path || !MARKDOWN_IMAGE_EXTENSION.test(path)) return undefined
            const absolute = resolveMarkdownImagePath(documentPath, path)
            if (!absolute) return undefined
            const hit = markdownImageBytes.get(markdownImageKey(sessionId, absolute))
            return typeof hit === 'string' && hit ? hit : undefined
          },
        }), [sessionId, documentPath, revision]),
      }
    }

    // ── Editor encoding helpers ─────────────────────────────────────────────
    // The server owns decoding/encoding and lossless validation. The client
    // keeps the picker metadata, per-file encoding state and the UI flows.
    const ENCODING_OPTIONS = [
      { id: 'utf-8', encoding: 'utf-8', bom: false, label: 'UTF-8', aliases: ['utf8', '65001', 'unicode-1-1-utf-8'] },
      { id: 'utf-8-bom', encoding: 'utf-8', bom: true, label: 'UTF-8 with BOM', aliases: ['utf8-bom', 'utf8bom', 'utf-8bom', 'utf-8-with-bom', 'utf8-with-bom'] },
      { id: 'gbk', encoding: 'gbk', bom: false, label: 'GBK', aliases: ['cp936', 'windows-936', 'windows936', 'ms936', '936', 'x-gbk'] },
      { id: 'gb18030', encoding: 'gb18030', bom: false, label: 'GB18030', aliases: ['gb-18030', '54936'] },
      { id: 'gb2312', encoding: 'gb2312', bom: false, label: 'GB2312', aliases: ['gb-2312', 'gb2312-80', 'gb-2312-80', 'euc-cn'] },
      { id: 'utf-16le', encoding: 'utf-16le', bom: true, label: 'UTF-16 LE', aliases: ['utf16le', 'utf-16-le', 'utf16-le', 'ucs-2', 'ucs2', 'unicode'] },
      { id: 'utf-16be', encoding: 'utf-16be', bom: true, label: 'UTF-16 BE', aliases: ['utf16be', 'utf-16-be', 'utf16-be'] },
      { id: 'big5', encoding: 'big5', bom: false, label: 'Big5', aliases: ['big-5', 'cp950'] },
      { id: 'shift_jis', encoding: 'shift_jis', bom: false, label: 'Shift_JIS', aliases: ['shift-jis', 'sjis', 'cp932'] },
      { id: 'windows-1252', encoding: 'windows-1252', bom: false, label: 'Windows-1252', aliases: ['cp1252', 'win1252'] },
      { id: 'iso-8859-1', encoding: 'iso-8859-1', bom: false, label: 'ISO-8859-1', aliases: ['latin1', 'latin-1'] },
      { id: 'euc-kr', encoding: 'euc-kr', bom: false, label: 'EUC-KR', aliases: ['euckr', 'cp949'] },
    ]
    for (const option of ENCODING_OPTIONS) option.search = [option.id, option.label, ...option.aliases].join(' ').toLowerCase()
    function encodingChoiceId(encoding, bom) {
      const base = String(encoding || 'utf-8').toLowerCase()
      if (base === 'utf-8' || base === 'utf8') return bom ? 'utf-8-bom' : 'utf-8'
      if (base === 'utf-16le' || base === 'utf16le') return 'utf-16le'
      if (base === 'utf-16be' || base === 'utf16be') return 'utf-16be'
      if (base === 'shift_jis' || base === 'cp932' || base === 'sjis') return 'shift_jis'
      if (base === 'big5' || base === 'cp950') return 'big5'
      if (base === 'windows-1252' || base === 'cp1252') return 'windows-1252'
      if (base === 'iso-8859-1' || base === 'latin1') return 'iso-8859-1'
      if (base === 'euc-kr' || base === 'cp949') return 'euc-kr'
      if (base === 'gb18030') return 'gb18030'
      if (base === 'gb2312') return 'gb2312'
      if (base === 'gbk') return 'gbk'
      return base
    }
    function clientEncodingLabel(encoding, bom) {
      const base = String(encoding || 'utf-8').toLowerCase()
      const option = ENCODING_OPTIONS.find(item => item.id === encodingChoiceId(base, bom))
      return option ? option.label : (bom && (base === 'utf-8' || base === 'utf8') ? 'UTF-8 with BOM' : base.toUpperCase())
    }
    function encodingChoiceLabel(id) {
      if (!id || id === 'auto') return null
      const option = ENCODING_OPTIONS.find(item => item.id === String(id).toLowerCase())
      return option ? option.label : String(id).toUpperCase()
    }
    function encodingMetaForChoice(id) {
      if (!id || id === 'auto') return null
      const key = String(id).toLowerCase()
      if (key === 'utf-8-bom') return { encoding: 'utf-8', bom: true }
      const option = ENCODING_OPTIONS.find(item => item.id === key)
      if (option) return { encoding: option.encoding, bom: !!option.bom }
      return { encoding: key, bom: false }
    }
    function encodingPickerEntries(mode, query, tr) {
      const entries = []
      if (mode === 'reopen') {
        entries.push({ id: 'auto', label: tr('encoding.auto'), hint: tr('encoding.autoHint'), search: 'auto 自动 自动检测 encoding.auto' })
      }
      for (const option of ENCODING_OPTIONS) {
        entries.push({ id: option.id, label: option.label, hint: option.id === 'gb2312' ? tr('encoding.gb2312Note') : '', search: option.search })
      }
      const needle = String(query || '').trim().toLowerCase()
      if (!needle) return entries
      return entries.filter(entry => entry.search.includes(needle) || entry.id.toLowerCase().includes(needle) || entry.label.toLowerCase().includes(needle))
    }
    function encodingUiError(tr, code, fallback, targetLabel) {
      if (code === 'ENCODING_LOSSY') return tr('encoding.lossySaveError', { encoding: targetLabel || '?' })
      if (code === 'ENCODING_UNDETECTED') return tr('encoding.undetectedSaveError')
      if (code === 'UNSUPPORTED_ENCODING') return tr('encoding.unsupportedError')
      return fallback
    }
    function encodingMenuView({ pos, items, activeIndex, onHover, onKeyDown, onAction, tr, menuRef, itemRefs }) {
      return portalize(React.createElement('div', {
        ref: menuRef, role: 'menu', tabIndex: -1, className: 'dsh-rw-encoding-menu',
        'aria-label': tr('encoding.menuLabel'), 'data-rw-encoding-menu': '',
        onKeyDown,
        style: {
          position: 'fixed',
          left: Math.max(8, Number(pos && pos.left) || 12),
          bottom: Math.max(8, Number(pos && pos.bottom) || 40),
        },
      },
        items.map((item, i) => React.createElement('div', { key: item.id, 'data-rw-encoding-item': item.id },
          React.createElement('button', {
            ref: (el) => { if (itemRefs) itemRefs.current[i] = el },
            type: 'button', role: 'menuitem', className: 'dsh-rw-encoding-menu-item',
            'data-rw-encoding-action': item.id,
            'data-kbd-active': i === activeIndex ? 'true' : undefined,
            disabled: !!item.disabled,
            title: item.reason || '',
            onMouseEnter: () => onHover(i),
            onClick: () => { if (!item.disabled) onAction(item) },
          }, item.label),
          item.disabled && item.reason ? React.createElement('div', { className: 'dsh-rw-encoding-menu-note' }, item.reason) : null,
        )),
      ))
    }
    function encodingPickerView({
      mode, query, index, entries, currentChoiceId, sourceLabel, highlighted,
      tr, inputRef, onQueryChange, onKeyDown, onPick, onHover, onClose, backdrop,
    }) {
      const title = mode === 'reopen' ? tr('encoding.pickerReopenTitle') : tr('encoding.pickerSaveTitle')
      const targetLabel = highlighted ? highlighted.label : '—'
      const list = entries.map((entry, i) => {
        const current = entry.id === currentChoiceId
        return React.createElement('button', {
          key: entry.id,
          type: 'button', role: 'option', className: 'dsh-rw-encoding-option',
          'data-rw-encoding-option': entry.id,
          'data-highlighted': i === index ? 'true' : undefined,
          'data-current': current ? 'true' : undefined,
          'aria-selected': current,
          'aria-label': current ? entry.label + ' (' + tr('encoding.current') + ')' : entry.label,
          title: entry.hint || '',
          onMouseEnter: () => onHover(i),
          onClick: () => { onPick(entry) },
          onKeyDown,
        },
          React.createElement('span', null, entry.label),
          current ? React.createElement('span', { className: 'dsh-rw-encoding-option-meta' },
            React.createElement('span', { className: 'dsh-rw-encoding-check', 'aria-hidden': 'true' }, '✓'),
            React.createElement('span', null, tr('encoding.current'))) : null,
        )
      })
      const body = [
        React.createElement('div', { key: 'title', style: { fontSize: 14, fontWeight: 600 } }, title),
        React.createElement('div', { key: 'hint', style: { fontSize: 12, color: T.secondary, lineHeight: 1.5 } },
          mode === 'reopen' ? tr('encoding.reopenHint') : tr('encoding.saveHint')),
        React.createElement('input', {
          key: 'search', ref: inputRef, type: 'search', className: 'dsh-rw-input',
          autoFocus: true, 'data-modal-autofocus': true,
          'aria-label': tr('encoding.searchLabel'),
          placeholder: tr('encoding.searchPlaceholder'),
          value: query,
          onChange: (e) => onQueryChange(e.target.value),
          onKeyDown,
          style: { ...inputS, width: '100%', flex: 'none', boxSizing: 'border-box' },
        }),
        React.createElement('div', {
          key: 'list', role: 'listbox', 'aria-label': tr('encoding.optionsLabel'),
          style: { overflow: 'auto', flex: '1 1 auto', minHeight: 120, maxHeight: 300, border: '1px solid ' + T.rule, borderRadius: 8, padding: 4, background: T.subtle },
        },
          entries.length ? list : React.createElement('div', { style: { fontSize: 12, color: T.muted, padding: 12 } }, tr('encoding.noMatch'))),
        React.createElement('div', {
          key: 'footer',
          style: { display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', fontSize: 11, color: T.secondary },
        },
          React.createElement('span', { 'data-rw-encoding-source-target': '' },
            tr('encoding.sourceToTarget', { source: sourceLabel, target: targetLabel })),
          React.createElement('span', null,
            mode === 'reopen' && !highlighted ? tr('encoding.autoDetected') : '')),
        highlighted && highlighted.id === 'gb2312'
          ? React.createElement('div', { key: 'gbnote', style: { fontSize: 10.5, color: T.muted, lineHeight: 1.5 } }, tr('encoding.gb2312Note'))
          : null,
      ]
      if (Modal) {
        return React.createElement(Modal, {
          open: true, onClose, title, closeLabel: tr('encoding.pickerClose'),
        }, body)
      }
      return portalize(React.createElement('div', {
        style: { position: 'fixed', inset: 0, zIndex: 1000002, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: backdrop.onMouseDown,
        onClick: (e) => { if (backdrop.onClick(e)) onClose() },
      },
        React.createElement('div', {
          role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-rw-encoding-picker': mode,
          className: 'dsh-rw-modal-panel',
          style: {
            background: v('--dsw-alias-bg-layer-1', '#18181b'), color: T.label,
            border: '1px solid ' + T.borderStrong, borderRadius: 12,
            boxShadow: '0 12px 48px rgba(0,0,0,0.5)', padding: 14,
            width: 'min(460px, 90vw)', maxHeight: 'min(72vh, 560px)', boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column', gap: 8,
          },
          onClick: (e) => e.stopPropagation(),
        }, body),
      ))
    }
    function encodingReopenDialogView({ targetLabel, busy, tr, onSave, onDiscard, onCancel, backdrop }) {
      const title = tr('encoding.reopenDirtyTitle', { encoding: targetLabel })
      const actions = React.createElement('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', marginTop: 14 } },
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: !!busy, onClick: () => { onCancel() } }, tr('encoding.reopenDirtyCancel')),
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: !!busy, onClick: () => { onDiscard() } }, tr('encoding.reopenDirtyDiscard')),
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, disabled: !!busy, 'data-modal-autofocus': true, onClick: () => { onSave() } }, tr('encoding.reopenDirtySave')),
      )
      const body = [
        React.createElement('div', { key: 'message', style: { fontSize: 13, color: T.label, lineHeight: 1.6, whiteSpace: 'pre-wrap' } }, tr('encoding.reopenDirtyMessage')),
        actions,
      ]
      if (Modal) {
        return React.createElement(Modal, { open: true, onClose: onCancel, title, closeLabel: tr('encoding.pickerClose') }, body)
      }
      return portalize(React.createElement('div', {
        style: { position: 'fixed', inset: 0, zIndex: 1000002, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: backdrop.onMouseDown,
        onClick: (e) => { if (backdrop.onClick(e)) onCancel() },
      },
        React.createElement('div', {
          role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-rw-reopen-dialog': '',
          'data-busy': busy ? 'true' : undefined,
          className: 'dsh-rw-modal-panel',
          style: {
            background: v('--dsw-alias-bg-layer-1', '#18181b'), color: T.label,
            border: '1px solid ' + T.borderStrong, borderRadius: 12,
            boxShadow: '0 12px 48px rgba(0,0,0,0.5)', padding: 16,
            width: 'min(460px, 90vw)', boxSizing: 'border-box',
          },
          onClick: (e) => e.stopPropagation(),
        },
          React.createElement('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 8 } }, title),
          body,
        )))
    }

    const remoteDrafts = new Map()
    const pendingFileSaves = new Map()
    function RemoteFileTab(props) {
      const tr = (key, params) => workspaceText(key, props.scope?.sessionId, params)
      const { tab, scope } = props
      const path = tab.path || ''
      const fileSessionId = scope && scope.sessionId
      const fileBody = (body) => {
        const result = withSessionBody(body, fileSessionId)
        if (props.remoteResource) delete result.workspace
        return result
      }
      const [data, setData] = React.useState(() => fileViewMemory.get(workspaceMemoryKey(fileSessionId) + '\0' + path)?.data || null)
      const [err, setErr] = React.useState('')
      const [loading, setLoading] = React.useState(true)
      const [localCopy, setLocalCopy] = React.useState(null)
      const [localPreview, setLocalPreview] = React.useState(null)
      const [copyBusy, setCopyBusy] = React.useState(false)
      const copyRequestRef = React.useRef(null)
      const copyGenerationRef = React.useRef(0)
      const [edit, setEdit] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const draftKey = workspaceMemoryKey(fileSessionId) + '\0' + path
      const draftRecord = remoteDrafts.get(draftKey)
      const fileViewRef = React.useRef(draftKey)
      fileViewRef.current = draftKey
      const encodingKeyRef = React.useRef(draftKey)
      encodingKeyRef.current = draftKey
      React.useEffect(() => () => {
        fileViewRef.current = null
        // A closed tab drops its per-file encoding choice so the next open
        // detects the bytes again instead of retaining stale metadata.
        const key = encodingKeyRef.current
        const entry = key ? fileViewMemory.get(key) : null
        if (entry && (entry.encodingChoice !== undefined || entry.encodingLossy !== undefined)) {
          const next = { ...entry }
          delete next.encodingChoice
          delete next.encodingLossy
          if (Object.keys(next).length) fileViewMemory.set(key, next)
          else fileViewMemory.delete(key)
        }
      }, [])
      React.useEffect(() => { setSaving(false) }, [draftKey])

      const [saveConflict, setSaveConflict] = React.useState(false)
      const remoteTerminal = useRemoteTerminal(fileSessionId)
      const cachedView = fileViewMemory.get(draftKey)
      const [encodingChoice, setEncodingChoice] = React.useState(() => cachedView?.encodingChoice ?? null)
      const [encodingLossy, setEncodingLossy] = React.useState(() => !!cachedView?.encodingLossy)
      const [encodingBusy, setEncodingBusy] = React.useState(false)
      const [encMenuOpen, setEncMenuOpen] = React.useState(false)
      const [encMenuPos, setEncMenuPos] = React.useState(null)
      const [encMenuIndex, setEncMenuIndex] = React.useState(0)
      const [encPicker, setEncPicker] = React.useState(null)
      const [reopenTarget, setReopenTarget] = React.useState(null)
      const [reopenBusy, setReopenBusy] = React.useState(false)
      const encTriggerRef = React.useRef(null)
      const encMenuRef = React.useRef(null)
      const encMenuItemRefs = React.useRef([])
      const encPickerInputRef = React.useRef(null)
      const encodingRequestRef = React.useRef(null)
      const encPickerBackdrop = useBackdropGuard()
      const encDialogBackdrop = useBackdropGuard()
      React.useEffect(() => {
        if (!encMenuOpen || HostMenu) return
        const active = encMenuItemRefs.current[encMenuIndex]
        if (active && typeof active.focus === 'function') active.focus()
        else if (encMenuRef.current && typeof encMenuRef.current.focus === 'function') encMenuRef.current.focus()
      }, [encMenuOpen, encMenuIndex])
      React.useEffect(() => {
        if (Modal) return undefined
        if (!encPicker && !reopenTarget) return undefined
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onKey = (e) => {
          if (e.defaultPrevented || e.isComposing || e.key !== 'Escape') return
          if (reopenTarget) {
            if (reopenBusy || saving) return
            e.preventDefault?.(); setReopenTarget(null); return
          }
          e.preventDefault?.(); setEncPicker(null)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [encPicker, reopenTarget, reopenBusy, saving])
      const [wrap, setWrap] = React.useState(() => !!cachedView?.wrap)
      const [sourceMode, setSourceMode] = React.useState(() => cachedView?.sourceMode !== false)
      const [findOpen, setFindOpen] = React.useState(false)
      const [findQuery, setFindQuery] = React.useState('')
      const [findIndex, setFindIndex] = React.useState(0)
      const [cursor, setCursor] = React.useState({ line: 1, col: 1 })
      const [copyNote, setCopyNote] = React.useState('')
      const [quoteSel, setQuoteSel] = React.useState(null)
      // Issue #207: the local path of the last mirror download (shown with a
      // "show in folder" action; dismissible).
      const [dlLocal, setDlLocal] = React.useState('')
      const revealLocal = (p) => api('POST', '/dsh-remote/fs', fileBody({ op: 'revealLocal', path: p })).catch(() => { /* revealing is best-effort; the path is still shown */ })
      const scrollRef = React.useRef(null)
      const editorRef = React.useRef(null)
      const findRef = React.useRef(null)
      const copyTimerRef = React.useRef(null)
      const codeAreaRef = React.useRef(null)
      React.useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current) }, [])
      React.useEffect(() => {
        const view = fileViewMemory.get(draftKey)
        setWrap(!!view?.wrap); setSourceMode(view?.sourceMode !== false)
        setFindOpen(false); setFindQuery(''); setFindIndex(0)
        setCopyNote(''); setDlLocal('')
        copyGenerationRef.current += 1
        encodingRequestRef.current = null
        setEncodingChoice(view?.encodingChoice ?? null)
        setEncodingLossy(!!view?.encodingLossy)
        setEncodingBusy(false); setReopenBusy(false)
        setEncMenuOpen(false); setEncPicker(null); setReopenTarget(null)
        if (copyTimerRef.current) { clearTimeout(copyTimerRef.current); copyTimerRef.current = null }
        rememberRemoteSelection(fileSessionId, path)
      }, [draftKey])
      React.useEffect(() => { if (findOpen) { findRef.current?.focus(); findRef.current?.select() } }, [findOpen])
      React.useEffect(() => {
        if (loading || props.jumpLine) return
        const node = editorRef.current || scrollRef.current
        const view = fileViewMemory.get(draftKey)
        if (node && view) { node.scrollTop = view.scrollTop || 0; node.scrollLeft = view.scrollLeft || 0 }
      }, [loading, draftKey])
      const keepView = (patch) => {
        const previous = fileViewMemory.get(draftKey) || {}
        fileViewMemory.delete(draftKey)
        fileViewMemory.set(draftKey, { ...previous, ...patch })
        while (fileViewMemory.size > 64) fileViewMemory.delete(fileViewMemory.keys().next().value)
      }
      const flashNote = (text, ms = 2200) => {
        setCopyNote(text)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopyNote(''), ms)
      }
      const copy = async (value) => {
        if (await copyToClipboard(value)) flashNote(tr('explorer.copied'), 1600)
      }
      const showExplorer = () => {
        rememberRemoteSelection(fileSessionId, path)
        if (remoteIdeState.enabled && SIDEBAR_RIGHT?.mounted?.getSnapshot?.() === fileSessionId) {
          const rows = document.querySelectorAll?.('[data-rw-ide-tree] [data-rw-tree-row]') || []
          const row = Array.from(rows).find(node => node.getAttribute('data-rw-tree-row') === path) || rows[0]
          row?.focus(); return
        }
        if (SIDEBAR_RIGHT?.openTabIn) SIDEBAR_RIGHT.openTabIn(fileSessionId, NATIVE_EXPLORER)
        else if (SIDEBAR_RIGHT?.openTab) SIDEBAR_RIGHT.openTab(NATIVE_EXPLORER)
      }
      const updateCursor = (node) => {
        const before = node.value.slice(0, node.selectionStart)
        const parts = before.split('\n')
        setCursor({ line: parts.length, col: parts[parts.length - 1].length + 1 })
      }
      // ── Quote the editor selection into this Session's composer ───────────
      const canQuote = props.visible !== false && typeof props.inputActions?.insertQuote === 'function'
        && !localPreview && sourceMode && !data?.binary && !data?.image
      const quoteLineOf = (node) => {
        const element = node && node.nodeType === 3 ? node.parentElement : node
        const row = element && typeof element.closest === 'function' ? element.closest('[data-line]') : null
        const line = row && typeof row.getAttribute === 'function' ? Number(row.getAttribute('data-line')) : NaN
        return Number.isFinite(line) && line > 0 ? line : null
      }
      const quotePillPosition = (x, y) => {
        const width = (typeof window !== 'undefined' && Number(window.innerWidth)) || 1024
        const height = (typeof window !== 'undefined' && Number(window.innerHeight)) || 768
        const anchorX = Number.isFinite(x) ? x : 16
        const anchorY = Number.isFinite(y) ? y : 120
        const left = Math.min(Math.max(8, anchorX + 8), Math.max(8, width - 132))
        const top = Math.max(8, Math.min(height - 42, anchorY + 52 > height ? anchorY - 40 : anchorY + 18))
        return { left, top }
      }
      const syncViewQuoteSelection = (point) => {
        if (!canQuote || edit) return
        if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || !selection.rangeCount) { setQuoteSel(null); return }
        const range = selection.getRangeAt(0)
        const container = codeAreaRef.current
        const startLine = quoteLineOf(range.startContainer)
        if (!startLine || !container?.contains(range.commonAncestorContainer)) { setQuoteSel(null); return }
        const text = String(selection.toString() || '').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
        if (!text.trim()) { setQuoteSel(null); return }
        const endLine = startLine + text.split('\n').length - 1
        let x = point && Number.isFinite(point.x) ? point.x : null
        let y = point && Number.isFinite(point.y) ? point.y : null
        if (x === null || y === null) {
          try { const end = range.cloneRange(); end.collapse(false); const rect = end.getBoundingClientRect(); if (rect) { x = rect.left; y = rect.bottom } } catch { /* non-DOM host */ }
        }
        if (x === null || y === null) {
          try { const rect = range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null; if (rect) { x = rect.left; y = rect.bottom } } catch { /* non-DOM host */ }
        }
        const pos = quotePillPosition(x, y)
        setQuoteSel({ text, startLine, endLine, ...pos })
      }
      const syncEditorQuoteSelection = (node, point) => {
        if (!canQuote || !node || typeof node.selectionStart !== 'number' || typeof node.selectionEnd !== 'number') return
        const start = node.selectionStart, end = node.selectionEnd
        if (!(end > start)) { setQuoteSel(null); return }
        const value = String(node.value ?? '')
        const text = value.slice(start, end).replace(/\r\n?/g, '\n').replace(/\n+$/, '')
        if (!text.trim()) { setQuoteSel(null); return }
        const startLine = value.slice(0, start).split('\n').length
        // selectionEnd is exclusive. A selected newline belongs to the previous row.
        const endLine = startLine + text.split('\n').length - 1
        let x = point && Number.isFinite(point.x) ? point.x : null
        let y = point && Number.isFinite(point.y) ? point.y : null
        if (x === null || y === null) {
          try {
            const editorRoot = typeof node.closest === 'function' ? node.closest('[data-rw-highlight-editor]') : null
            const row = editorRoot && typeof editorRoot.querySelector === 'function' ? editorRoot.querySelector('[data-rw-editor-line="' + endLine + '"]') : null
            const rect = row && typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : null
            if (rect) { x = rect.left + 8; y = rect.bottom }
          } catch { /* non-DOM host */ }
        }
        if (x === null || y === null) {
          try { const rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null; if (rect) { x = rect.left + 16; y = rect.top + 40 } } catch { /* non-DOM host */ }
        }
        const pos = quotePillPosition(x, y)
        setQuoteSel({ text, startLine, endLine, ...pos })
      }
      const quoteSelectionToChat = () => {
        const picked = quoteSel
        const actions = props.inputActions
        if (!canQuote || !picked) return
        const startLine = picked.startLine || 1
        const endLine = Math.max(startLine, picked.endLine || startLine)
        let language = ''
        try { language = languageForPathFn ? (languageForPathFn(path) || '') : '' } catch { /* unknown grammar */ }
        let snippet = String(picked.text || '')
        if (snippet.length > 20000) snippet = snippet.slice(0, 20000).replace(/[\uD800-\uDBFF]$/, '') + '\n…'
        const longest = (snippet.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0)
        const fence = '`'.repeat(Math.max(3, longest + 1))
        const location = (path || '') + ':' + startLine + (endLine > startLine ? '-' + endLine : '')
        const payload = '`' + location + '`\n\n' + fence + language + '\n' + snippet + (snippet.endsWith('\n') ? '' : '\n') + fence
        const firstLine = String(picked.text || '').split('\n').find((line) => line.trim()) || ''
        const summary = {
          label: tr('workbench.quoteLabel'), title: path,
          detail: startLine === endLine ? 'L' + startLine : 'L' + startLine + '–L' + endLine,
          body: firstLine.trim().slice(0, 120),
        }
        if (actions.insertQuote(payload, summary)) setQuoteSel(null)
      }
      React.useEffect(() => {
        if (!canQuote || edit || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
        const onSelectionChange = () => syncViewQuoteSelection()
        document.addEventListener('selectionchange', onSelectionChange)
        return () => document.removeEventListener('selectionchange', onSelectionChange)
      }, [canQuote, edit, draftKey])
      React.useEffect(() => { setQuoteSel(null) }, [canQuote, edit, draftKey, data])
      const discardConfirm = useConfirm()
      const saveTokenRef = React.useRef(null)
      const discardDraft = async (reload) => {
        if (dirty && !(await discardConfirm.ask(tr('file.discardConfirm')))) return
        remoteDrafts.delete(draftKey); setDraft(originalText); setEdit(!!data && !data.binary && !data.image && !data.truncated); setErr(''); setSaveConflict(false)
        if (reload === true) load()
      }
      const changeDraft = (text) => {
        setDraft(text)
        const prev = remoteDrafts.get(draftKey)
        const baseText = prev ? prev.baseText : originalText
        if (text === baseText && !pendingFileSaves.has(draftKey)) remoteDrafts.delete(draftKey)
        else remoteDrafts.set(draftKey, { text, baseText, baseMtime: prev ? prev.baseMtime : data && data.mtime, baseRevision: prev ? prev.baseRevision : data?.revision, baseEol: prev ? prev.baseEol : data?.eol })
      }

      React.useEffect(() => { ensureChromeCss() }, [])
      // The host renderer takes its code-block / footnote chrome from here and
      // dereferences it without a guard (see MarkdownGuard). Rebuilt per render
      // on purpose: the pane re-renders only on load/edit, and a plain object
      // keeps this module loadable under harnesses that ship a partial React.
      const markdownLabels = {
        code: {
          copyLabel: tr('file.markdown.copy'),
          copiedLabel: tr('file.markdown.copied'),
          toolbarLabels: {
            codeLabel: tr('file.markdown.code'),
            wrapLabel: tr('file.markdown.wrap'),
            unwrapLabel: tr('file.markdown.unwrap'),
          },
        },
        footnotes: tr('file.markdown.footnotes'),
      }

      const originalText = (data && data.content != null ? data.content : '').replace(/\n…\[truncated:.*$/, '').replace(/\r\n/g, '\n')
      const dirty = edit && draft !== originalText

      const load = () => {
        if (props.visible === false) return
        if (!path) { setLoading(false); return }
        let cancelled = false
        const cached = fileViewMemory.get(draftKey)?.data || null
        const viewChoice = fileViewMemory.get(draftKey)?.encodingChoice ?? null
        const generation = ++copyGenerationRef.current; copyRequestRef.current = null
        setLocalCopy(null); setLocalPreview(null); setCopyBusy(false)
        setEncodingBusy(false); setReopenBusy(false); setEncMenuOpen(false); setEncPicker(null); setReopenTarget(null)
        setLoading(true); setErr(''); setData(cached); setEdit(!!cached && !cached.binary && !cached.image && !cached.truncated); setSaveConflict(false)
        setDraft(remoteDrafts.get(draftKey)?.text ?? String(cached?.content || '').replace(/\r\n/g, '\n'))
        readRemoteFile(path, 256 * 1024, fileSessionId, props.remoteResource === true, viewChoice || undefined)
          .then((d) => { if (!cancelled && fileViewRef.current === draftKey && copyGenerationRef.current === generation) {
            keepView({ data: d, encodingLossy: !!d.decodeLossy }); setData(d); setLoading(false)
            setEncodingLossy(!!d.decodeLossy)
            const saved = remoteDrafts.get(draftKey)
            if (saved) { setDraft(saved.text); setEdit(true); setSaveConflict(!!d.truncated || (saved.baseMtime != null && d.mtime !== saved.baseMtime) || (saved.baseRevision != null && saved.baseRevision !== d.revision)) }
            else { setDraft(String(d.content || '').replace(/\r\n/g, '\n')); setEdit(!d.binary && !d.image && !d.truncated && typeof d.content === 'string') }
          } })
          .catch((e) => { if (!cancelled && fileViewRef.current === draftKey && copyGenerationRef.current === generation) {
            if (e?.code === 'REMOTE_FILE_MISSING_LOCAL_COPY' && e.localCopy?.available) {
              setLocalCopy(e.localCopy); setData(null); setEdit(false); keepView({ data: null }); setErr('')
            } else setErr(String((e && e.message) || e))
            setLoading(false)
          } })
        return () => { cancelled = true }
      }
      React.useEffect(load, [path, fileSessionId, props.navigationRevision, props.visible])

      // Watch only the visible saved document. Read through the same SFTP
      // path as the editor, so uncommitted keystrokes and failed saves survive.
      const [follow, setFollow] = React.useState(false)
      React.useEffect(() => {
        if (!follow || !data?.revision || !fileSessionId || props.visible === false || loading || saving || encodingBusy || encodingLossy) return
        let closed = false, pending = false
        const timer = setInterval(async () => {
          if (pending || document.hidden) return
          pending = true
          try {
            const viewChoice = fileViewMemory.get(draftKey)?.encodingChoice ?? null
            const d = await readRemoteFile(path, 256 * 1024, fileSessionId, props.remoteResource === true, viewChoice || undefined)
            if (closed || fileViewRef.current !== draftKey || pendingFileSaves.has(draftKey) || data.revision === d.revision) return
            if (remoteDrafts.has(draftKey)) { setSaveConflict(true); return }
            keepView({ data: d, encodingLossy: !!d.decodeLossy }); setData(d); setDraft(String(d.content || '').replace(/\r\n/g, '\n'))
            setEncodingLossy(!!d.decodeLossy)
            setEdit(!d.truncated && !d.binary && !d.image); setErr('')
          } catch (error) {
            if (!closed) { setErr(error.message); setFollow(false) }
          } finally { pending = false }
        }, 3500)
        return () => { closed = true; clearInterval(timer) }
      }, [follow, data?.revision, draftKey, props.visible, saving, loading, encodingBusy, encodingLossy])
      React.useEffect(() => { setFollow(false) }, [draftKey])

      const recoverLocalCopy = async (publish) => {
        if (!fileSessionId || copyRequestRef.current || (publish && !localPreview?.localRevision)) return
        const request = { key: draftKey, generation: copyGenerationRef.current }
        const isCurrent = () => fileViewRef.current === draftKey && copyRequestRef.current === request && copyGenerationRef.current === request.generation
        copyRequestRef.current = request
        setCopyBusy(true); setErr('')
        try {
          const result = await api('POST', '/dsh-remote/local-copy/' + (publish ? 'publish' : 'read'),
            fileBody({ path, ...(publish ? { expectedLocalRevision: localPreview.localRevision } : {}) }))
          if (!isCurrent()) return
          if (publish) { setLocalCopy(null); setLocalPreview(null); load() }
          else setLocalPreview(result)
        } catch (error) {
          if (isCurrent()) setErr(String(error?.message || error))
        } finally {
          if (isCurrent()) { copyRequestRef.current = null; setCopyBusy(false) }
        }
      }

      const startEdit = () => {
        if (!data || data.binary || data.image || data.truncated) return
        setDraft((data.content != null ? data.content : '').replace(/\n…\[truncated:.*$/, '').replace(/\r\n/g, '\n'))
        setEdit(true); setErr(''); setSaveConflict(false)
      }
      const currentEncodingLabel = clientEncodingLabel(data?.encoding, data?.bom)
      const currentChoiceId = encodingChoice || encodingChoiceId(data?.encoding, data?.bom)
      const hasEncodingControl = !!(data && !data.binary && !data.image && !localPreview && !localCopy)
      const readOnlyFile = !!(data && (data.readOnly === true || data.writable === false))
      const encodingBusyNow = loading || saving || encodingBusy

      const saveRemote = (options = {}) => {
        const explicitSaveWithEncoding = typeof options?.explicitEncoding === 'string' && options.explicitEncoding
          ? options.explicitEncoding : null
        if (readOnlyFile) {
          setErr(tr('encoding.saveDisabledReadOnlyFile'))
          return Promise.resolve({ ok: false })
        }
        if (saving || saveConflict || encodingLossy || (data && (data.binary || data.image || data.truncated)) || saveTokenRef.current === draftKey || pendingFileSaves.has(draftKey)) {
          return Promise.resolve({ ok: false })
        }
        if (explicitSaveWithEncoding && (!data || localPreview || localCopy || !path)) return Promise.resolve({ ok: false })
        const selectedEncoding = explicitSaveWithEncoding || encodingChoice || null
        const targetLabel = options?.targetLabel || (selectedEncoding ? encodingChoiceLabel(selectedEncoding) : currentEncodingLabel) || 'UTF-8'
        const submittedText = edit ? draft : originalText
        const submittedEol = draftRecord?.baseEol || data?.eol
        saveTokenRef.current = draftKey
        const request = { submittedText }
        pendingFileSaves.set(draftKey, request)
        setSaving(true); setErr('')
        return apiRaw('POST', '/dsh-remote/write', fileBody({ path, content: submittedEol === 'crlf' ? submittedText.replace(/\r?\n/g, '\r\n') : submittedText, expectedMtime: draftRecord ? draftRecord.baseMtime : data && data.mtime, expectedRevision: draftRecord ? draftRecord.baseRevision : data?.revision, ...(selectedEncoding ? { encoding: selectedEncoding } : {}) }))
          .then((r) => {
            if (r.status >= 400 && fileViewRef.current !== draftKey) return { ok: false }
            if (r.status === 409) {
              setSaveConflict(true); setErr(String((r.data && r.data.error) || tr('file.conflict')))
              return { ok: false }
            }
            if (r.status >= 400) {
              const info = r.data || {}
              setErr(encodingUiError(tr, info.code, String(info.error || info.message || ('HTTP ' + r.status)), targetLabel))
              return { ok: false }
            }
            const latest = remoteDrafts.get(draftKey)
            const newerDraft = latest && latest.text !== submittedText
            if (newerDraft) remoteDrafts.set(draftKey, { ...latest, baseText: submittedText, baseMtime: r.data?.mtime, baseRevision: r.data?.revision, baseEol: submittedEol })
            else remoteDrafts.delete(draftKey)
            const prevData = fileViewMemory.get(draftKey)?.data || data
            const chosenMeta = selectedEncoding ? encodingMetaForChoice(selectedEncoding) : null
            const nextEncoding = (r.data && typeof r.data.encoding === 'string' && r.data.encoding)
              ? r.data.encoding : (chosenMeta ? chosenMeta.encoding : prevData?.encoding)
            const nextBom = (r.data && typeof r.data.bom === 'boolean')
              ? r.data.bom : (chosenMeta ? chosenMeta.bom : prevData?.bom)
            const savedData = {
              ...prevData, content: submittedText,
              mtime: r.data?.mtime ?? prevData?.mtime, revision: r.data?.revision,
              size: r.data?.bytes ?? prevData?.size, eol: submittedEol,
              ...(nextEncoding ? { encoding: nextEncoding } : {}),
              ...(typeof nextBom === 'boolean' ? { bom: nextBom } : {}),
            }
            if (savedData.decodeLossy) delete savedData.decodeLossy
            const nextChoice = selectedEncoding
              ? (r.data && typeof r.data.encoding === 'string'
                ? encodingChoiceId(nextEncoding, !!nextBom)
                : encodingChoiceId(chosenMeta?.encoding, chosenMeta?.bom))
              : null
            keepView({ data: savedData, encodingChoice: nextChoice, encodingLossy: false })
            if (fileSessionId) window.dispatchEvent?.(new CustomEvent('rw-file-saved', { detail: fileSessionId }))
            if (fileViewRef.current !== draftKey) return { ok: true, newerDraft: !!newerDraft, data: savedData }
            flashNote(tr(newerDraft ? 'workbench.savedWithDraft' : 'workbench.saved'))
            setEncodingChoice(nextChoice); setEncodingLossy(false)
            if (newerDraft) { setData(savedData); setDraft(latest.text); setEdit(true); setSaveConflict(false) }
            else { setData(savedData); setDraft(submittedText); setEdit(true); setSaveConflict(false) }
            return { ok: true, newerDraft: !!newerDraft, data: savedData }
          })
          .catch((e) => {
            const message = String((e && e.message) || e)
            if (fileViewRef.current === draftKey) setErr(encodingUiError(tr, e?.code, message, targetLabel))
            return { ok: false }
          })
          .finally(() => {
            if (pendingFileSaves.get(draftKey) === request) pendingFileSaves.delete(draftKey)
            if (saveTokenRef.current === draftKey) saveTokenRef.current = null
            if (fileViewRef.current === draftKey) setSaving(false)
          })
      }

      const performReopen = (target) => {
        if (!target || !data || data.binary || data.image || encodingBusy || saving) return
        const generation = ++copyGenerationRef.current
        encodingRequestRef.current = generation
        setEncodingBusy(true); setErr('')
        const requested = target.id === 'auto' ? undefined : target.id
        readRemoteFile(path, 256 * 1024, fileSessionId, props.remoteResource === true, requested)
          .then((d) => {
            if (fileViewRef.current !== draftKey || copyGenerationRef.current !== generation || encodingRequestRef.current !== generation) return
            const lossy = !!d.decodeLossy
            const nextChoice = requested ? encodingChoiceId(d.encoding, d.bom) : null
            const normalized = String(d.content || '').replace(/\r\n/g, '\n')
            remoteDrafts.delete(draftKey)
            keepView({ data: d, encodingChoice: nextChoice, encodingLossy: lossy })
            setData(d); setDraft(normalized)
            setEdit(!d.binary && !d.image && !d.truncated && typeof d.content === 'string')
            setSaveConflict(false); setEncodingChoice(nextChoice); setEncodingLossy(lossy)
            setCursor({ line: 1, col: 1 }); setFindOpen(false); setFindQuery('')
          })
          .catch((e) => {
            if (fileViewRef.current !== draftKey || copyGenerationRef.current !== generation || encodingRequestRef.current !== generation) return
            setErr(e?.code === 'UNSUPPORTED_ENCODING'
              ? tr('encoding.unsupportedError')
              : tr('encoding.reopenFailed', { msg: e?.rawMessage || String((e && e.message) || e) }))
          })
          .finally(() => {
            if (fileViewRef.current === draftKey && encodingRequestRef.current === generation) {
              encodingRequestRef.current = null
              setEncodingBusy(false)
            }
          })
      }
      const startReopen = (target) => {
        if (!target || !data || data.binary || data.image || encodingBusy || saving) return
        if (dirty) { setReopenTarget(target); return }
        performReopen(target)
      }
      const confirmReopenSave = async () => {
        if (!reopenTarget || reopenBusy || saving) return
        const target = reopenTarget
        setReopenBusy(true)
        const result = await saveRemote()
        if (fileViewRef.current !== draftKey) { setReopenBusy(false); return }
        setReopenBusy(false)
        setReopenTarget(null)
        if (result && result.ok && !result.newerDraft) performReopen(target)
        else if (result && result.ok) setErr(tr('workbench.savedWithDraft'))
      }
      const confirmReopenDiscard = () => {
        if (!reopenTarget || reopenBusy) return
        const target = reopenTarget
        remoteDrafts.delete(draftKey)
        setReopenTarget(null); setReopenBusy(false)
        performReopen(target)
      }
      const cancelReopenDialog = () => {
        if (reopenBusy) return
        setReopenTarget(null)
      }
      const openEncodingPicker = (mode) => {
        const entries = encodingPickerEntries(mode, '', tr)
        const initialIndex = mode === 'save' ? Math.max(0, entries.findIndex(entry => entry.id === currentChoiceId)) : 0
        setEncMenuOpen(false)
        setEncPicker({ mode, query: '', index: initialIndex })
      }
      const chooseEncodingPickerEntry = (entry) => {
        if (!encPicker || !entry) return
        const mode = encPicker.mode
        setEncPicker(null)
        if (mode === 'reopen') startReopen(entry)
        else if (entry.id !== 'auto') saveRemote({ explicitEncoding: entry.id, targetLabel: entry.label })
      }
      const pickerKeyDown = (event) => {
        if (!encPicker || event?.isComposing) return
        const key = event?.key
        if (key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); setEncPicker(null); return }
        const entries = encodingPickerEntries(encPicker.mode, encPicker.query, tr)
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          event.preventDefault?.(); event.stopPropagation?.()
          if (!entries.length) return
          setEncPicker(prev => {
            if (!prev) return prev
            const cur = Math.min(Math.max(prev.index, 0), entries.length - 1)
            const delta = key === 'ArrowDown' ? 1 : -1
            return { ...prev, index: (cur + delta + entries.length) % entries.length }
          })
          return
        }
        if (key === 'Enter') {
          event.preventDefault?.(); event.stopPropagation?.()
          if (!entries.length) return
          const entry = entries[Math.min(Math.max(encPicker.index, 0), entries.length - 1)]
          if (entry) chooseEncodingPickerEntry(entry)
        }
      }

      const encodingReopenReason = encodingBusyNow ? tr('encoding.reopenDisabledBusy')
        : (!data || data.binary || data.image || localPreview || localCopy || !path) ? tr('encoding.reopenDisabledUnsupported') : ''
      const encodingSaveReason = encodingBusyNow ? tr('encoding.saveDisabledBusy')
        : (!data || data.binary || data.image || localPreview || localCopy) ? tr('encoding.saveDisabledUnsupported')
        : readOnlyFile ? tr('encoding.saveDisabledReadOnlyFile')
        : data.truncated ? tr('encoding.saveDisabledTruncated')
        : saveConflict ? tr('encoding.saveDisabledConflict')
        : encodingLossy ? tr('encoding.saveDisabledLossy')
        : !path ? tr('encoding.saveDisabledReadonly') : ''
      const encodingMenuItems = [
        { id: 'reopen', label: tr('encoding.menuReopen'), disabled: !!encodingReopenReason, reason: encodingReopenReason, run: () => openEncodingPicker('reopen') },
        { id: 'save', label: tr('encoding.menuSave'), disabled: !!encodingSaveReason, reason: encodingSaveReason, run: () => openEncodingPicker('save') },
      ]
      const openEncodingMenu = () => {
        if (encMenuOpen) { setEncMenuOpen(false); return }
        const rect = encTriggerRef.current?.getBoundingClientRect?.()
        const viewportHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
        setEncMenuPos(rect
          ? { left: Math.max(8, Math.round(rect.left)), bottom: Math.max(8, Math.round(viewportHeight - rect.top + 4)) }
          : { left: 12, bottom: 40 })
        const firstEnabled = encodingMenuItems.findIndex(item => !item.disabled)
        setEncMenuIndex(firstEnabled >= 0 ? firstEnabled : 0)
        setEncMenuOpen(true)
      }
      const menuKeyDown = (event) => {
        if (!encMenuOpen || event?.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault?.(); event.stopPropagation?.()
          setEncMenuOpen(false); encTriggerRef.current?.focus?.()
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          event.preventDefault?.(); event.stopPropagation?.()
          const positions = encodingMenuItems.map((item, i) => item.disabled ? -1 : i).filter(i => i >= 0)
          if (!positions.length) return
          let pos = positions.indexOf(encMenuIndex)
          if (pos < 0) pos = 0
          else if (event.key === 'ArrowDown') pos = (pos + 1) % positions.length
          else if (event.key === 'ArrowUp') pos = (pos - 1 + positions.length) % positions.length
          else if (event.key === 'Home') pos = 0
          else if (event.key === 'End') pos = positions.length - 1
          setEncMenuIndex(positions[pos])
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          const item = encodingMenuItems[encMenuIndex]
          if (item) {
            event.preventDefault?.(); event.stopPropagation?.()
            if (!item.disabled) { setEncMenuOpen(false); item.run() }
          }
        }
      }
      const triggerEncodingKeyDown = (event) => {
        if (event?.isComposing) return
        if (!encMenuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault?.(); event.stopPropagation?.(); openEncodingMenu()
        } else if (encMenuOpen && event.key === 'Escape') {
          event.preventDefault?.(); event.stopPropagation?.(); setEncMenuOpen(false)
        }
      }
      const downloadMirror = () => {
        setSaving(true); setErr('')
        api('POST', '/dsh-remote/fs', fileBody({ op: 'download', path }))
          .then((r) => {
            if (fileViewRef.current !== draftKey) return
            flashNote(tr('file.downloaded', { local: (r && r.local ? tr('file.downloadedAt', { path: r.local }) : '') }), 4000)
            // Issue #207: the file lands in the local mirror — make that
            // actionable instead of a transient note the user never connects
            // to a place on disk.
            setDlLocal(r && r.local ? String(r.local) : '')
          })
          .catch((e) => { if (fileViewRef.current === draftKey) setErr(String((e && e.message) || e)) })
          .finally(() => { if (fileViewRef.current === draftKey) setSaving(false) })
      }

      const downloadToBrowser = () => {
        setSaving(true); setErr('')
        downloadRemoteFileToClient(fileSessionId, path)
          .then((name) => { if (name && fileViewRef.current === draftKey) flashNote(tr('file.downloadedToComputer')) })
          .catch((e) => { if (fileViewRef.current === draftKey) setErr(String((e && e.message) || e)) })
          .finally(() => { if (fileViewRef.current === draftKey) setSaving(false) })
      }

      const baseName = path.split(/[\\/]/).pop() || path
      const isMarkdown = /\.(md|markdown)$/i.test(baseName)
      // A rendered .md owns its figures (see useRemoteMarkdownImages). Only the
      // branch that actually DRAWS the document pays for them: source mode
      // never reads an image, and a draft reads only the destinations that are
      // not cached yet (typing therefore costs nothing until a new figure path
      // appears). The text is the same one the host renders: the draft while
      // editing, the loaded document otherwise.
      const markdownPreview = isMarkdown && !sourceMode && !!MarkdownText
      const markdownImages = useRemoteMarkdownImages(fileSessionId, path, markdownPreview ? (edit ? draft : originalText) : '', markdownPreview)
      const searchableText = edit ? draft : originalText
      const matches = React.useMemo(() => {
        if (!findQuery) return []
        const text = searchableText.toLowerCase(), needle = findQuery.toLowerCase(), found = []
        let at = 0, previous = 0, line = 1
        while ((at = text.indexOf(needle, at)) !== -1 && found.length < 5000) {
          for (let i = previous; i < at; i++) if (text[i] === '\n') line++
          found.push({ start: at, end: at + needle.length, line })
          previous = at; at += Math.max(1, needle.length)
        }
        return found
      }, [findQuery, searchableText])
      const activeMatch = matches.length ? matches[findIndex % matches.length] : null
      React.useEffect(() => { setFindIndex(0) }, [findQuery])
      React.useEffect(() => {
        if (!findOpen || !activeMatch) return
        if (edit && editorRef.current) {
          editorRef.current.setSelectionRange(activeMatch.start, activeMatch.end)
          editorRef.current.dshScrollToLine?.(activeMatch.line)
        } else {
          scrollRef.current?.querySelector('[data-line="' + activeMatch.line + '"]')?.scrollIntoView({ block: 'center' })
        }
      }, [findOpen, findIndex, findQuery, edit])
      const moveMatch = (delta) => setFindIndex((old) => matches.length ? (old + delta + matches.length) % matches.length : 0)
      const pickerEntries = encPicker ? encodingPickerEntries(encPicker.mode, encPicker.query, tr) : []
      const pickerHighlighted = encPicker && pickerEntries.length
        ? pickerEntries[Math.min(Math.max(encPicker.index, 0), pickerEntries.length - 1)] : null
      const encodingTrigger = hasEncodingControl
        ? React.createElement('button', {
            ref: encTriggerRef, type: 'button', className: 'dsh-rw-encoding-trigger',
            'data-rw-encoding-trigger': '', 'data-encoding-lossy': encodingLossy ? 'true' : undefined,
            'aria-haspopup': 'menu', 'aria-expanded': encMenuOpen,
            'aria-label': tr('encoding.triggerTitle', { encoding: currentEncodingLabel }),
            title: encodingLossy
              ? tr('encoding.triggerTitle', { encoding: currentEncodingLabel }) + ' · ' + tr('encoding.lossyBadge')
              : tr('encoding.triggerTitle', { encoding: currentEncodingLabel }),
            disabled: encodingBusy || loading || saving,
            onClick: (event) => { event?.preventDefault?.(); event?.stopPropagation?.(); openEncodingMenu() },
            onKeyDown: triggerEncodingKeyDown,
          }, currentEncodingLabel)
        : null
      const encodingMenuNode = encMenuOpen && !HostMenu ? encodingMenuView({
        pos: encMenuPos, items: encodingMenuItems, activeIndex: encMenuIndex,
        onHover: (i) => setEncMenuIndex(i),
        onKeyDown: menuKeyDown,
        onAction: (item) => { setEncMenuOpen(false); item.run() },
        tr, menuRef: encMenuRef, itemRefs: encMenuItemRefs,
      }) : null
      const encodingControlNode = !encodingTrigger ? null
        : HostMenu
          ? React.createElement(HostMenu, {
              open: encMenuOpen,
              onClose: () => setEncMenuOpen(false),
              portal: true, align: 'start', className: 'dsh-rw-encoding-anchor',
              items: encodingMenuItems.map(item => ({
                id: item.id,
                label: item.disabled && item.reason
                  ? React.createElement('span', { title: item.reason }, item.label + ' — ' + item.reason)
                  : item.label,
                disabled: !!item.disabled,
              })),
              onSelect: (id) => {
                setEncMenuOpen(false)
                const item = encodingMenuItems.find(entry => entry.id === id)
                if (item && !item.disabled) item.run()
              },
              anchor: encodingTrigger,
            })
          : React.createElement(React.Fragment, null, encodingTrigger, encodingMenuNode)
      const encodingPickerNode = encPicker ? encodingPickerView({
        mode: encPicker.mode, query: encPicker.query,
        index: Math.min(Math.max(encPicker.index, 0), Math.max(0, pickerEntries.length - 1)),
        entries: pickerEntries, currentChoiceId, sourceLabel: currentEncodingLabel,
        highlighted: pickerHighlighted, tr, inputRef: encPickerInputRef,
        onQueryChange: (value) => setEncPicker(prev => prev ? { ...prev, query: value, index: 0 } : prev),
        onKeyDown: pickerKeyDown,
        onPick: chooseEncodingPickerEntry,
        onHover: (i) => setEncPicker(prev => prev ? { ...prev, index: i } : prev),
        onClose: () => setEncPicker(null),
        backdrop: encPickerBackdrop,
      }) : null
      const reopenDialogNode = reopenTarget ? encodingReopenDialogView({
        targetLabel: reopenTarget.label, busy: reopenBusy || saving, tr,
        onSave: confirmReopenSave, onDiscard: confirmReopenDiscard, onCancel: cancelReopenDialog,
        backdrop: encDialogBackdrop,
      }) : null
      const quotePill = canQuote && quoteSel
        ? portalize(React.createElement('div', { 'data-rw-quote-pill': '', style: { position: 'fixed', left: Math.max(8, quoteSel.left ?? 16), top: Math.max(8, quoteSel.top ?? 120), zIndex: 2147483000 } },
            React.createElement('button', {
              type: 'button', 'data-rw-quote-selection': true, className: 'dsh-rw-btn',
              style: { ...buttonS, padding: '4px 10px', fontSize: 12, whiteSpace: 'nowrap', boxShadow: '0 2px 10px rgba(0,0,0,.22)' },
              onMouseDown: (event) => event.preventDefault(),
              onPointerDown: (event) => event.preventDefault(),
              onClick: quoteSelectionToChat,
            }, tr('workbench.quoteToChat')))) : null
      return React.createElement('div', { 'data-rw-file': path, tabIndex: -1, onKeyDown: (e) => {
        if (e.isComposing) return
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopPropagation(); setFindOpen(true); setSourceMode(true); keepView({ sourceMode: true }) }
        if (e.key === 'F3') { e.preventDefault(); moveMatch(e.shiftKey ? -1 : 1) }
      }, style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0, color: T.label, outline: 'none',
        '--rw-work-accent': T.accent, '--rw-work-selected': T.accentSoft, '--rw-work-secondary': T.secondary } },
        React.createElement('div', { 'data-rw-file-toolbar': '', style: { padding: '8px 12px 2px', display: 'flex', alignItems: 'center', gap: '5px 2px', flexWrap: 'wrap' } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', flex: '1 1 112px', minWidth: 0, gap: 7, paddingInlineEnd: 6 } },
            uiGlyph('file'),
            React.createElement('span', { style: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: path }, baseName),
            dirty ? React.createElement('span', { title: tr('file.dirty'), 'aria-label': tr('file.dirty'), style: { flexShrink: 0, width: 7, height: 7, borderRadius: '50%', background: T.caution } }) : null),
          !localWorkspaceSession(fileSessionId) && data?.revision && !data.truncated && !data.binary && !data.image &&
            React.createElement(WorkbenchAction, { icon: 'refresh', label: studioText('自动刷新远端文件', 'Follow remote revisions'),
              pressed: follow, onClick: () => setFollow(old => !old) }),
          !localWorkspaceSession(fileSessionId) && SIDEBAR_RIGHT?.openTabIn && React.createElement('button', {
            type: 'button', className: 'dsh-rw-btn', 'data-rw-studio-file': true,
            title: studioText('AI 工作记录', 'AI activity'), 'aria-label': studioText('AI 工作记录', 'AI activity'),
            onClick: () => openStudio(fileSessionId, { tab: 'activity', path, ...cursor }),
          }, uiGlyph('history', 14), React.createElement('span', {}, studioText('AI 工作记录', 'AI activity'))),
          React.createElement(WorkbenchAction, { icon: 'search', label: tr('workbench.find'), pressed: findOpen, disabled: !data || data.binary || data.image, onClick: () => { setFindOpen((v) => !v); setSourceMode(true); keepView({ sourceMode: true }) } }),
          React.createElement(WorkbenchAction, { icon: 'wrap', label: tr('workbench.wrap'), pressed: wrap, onClick: () => { setWrap(!wrap); keepView({ wrap: !wrap }) } }),
          React.createElement(WorkbenchAction, { icon: 'copy', label: tr('workbench.copyContent'), disabled: !data || data.binary || data.image, onClick: () => copy(edit ? draft : originalText) }),
          React.createElement(WorkbenchAction, { icon: 'download', label: tr('file.download'), disabled: loading || saving || !path || !!localCopy, onClick: downloadToBrowser }),
          React.createElement(WorkbenchAction, { icon: 'terminal', label: tr('workbench.openTerminal'), disabled: remoteTerminal.pending, onClick: remoteTerminal.open }),
          edit ? React.createElement('div', { 'data-rw-file-actions': '', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginInlineStart: 'auto', paddingInlineStart: 6 } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: { ...primaryBtnS, padding: '4px 10px', fontSize: 12 }, onClick: () => { saveRemote() }, disabled: saving || !dirty || saveConflict || encodingLossy || readOnlyFile, title: readOnlyFile ? tr('encoding.saveDisabledReadOnlyFile') : tr('file.saveHint') }, saving ? tr('file.saving') : tr('file.saveToRemote')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { padding: '4px 8px', fontSize: 12, color: T.secondary, borderRadius: 6, cursor: 'pointer' }, onClick: () => discardDraft(false), disabled: !dirty || saving }, tr('file.discardChanges')))
          : React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '4px 10px', fontSize: 12 }, onClick: startEdit, disabled: loading || !!localCopy || !data || data.binary || data.image || data.truncated, title: data && data.truncated ? tr('file.incompletePreview') : tr('file.edit') }, tr('file.edit')),
        ),
        React.createElement('div', { 'data-rw-file-path': '', style: { display: 'flex', alignItems: 'center', gap: 4, padding: '2px 10px 6px', borderBottom: '1px solid ' + T.rule } },
          React.createElement(WorkbenchAction, { icon: 'folder', label: tr('workbench.backToFiles'), onClick: showExplorer }),
          React.createElement('span', { className: 'dsh-rw-path', style: { flex: 1, minWidth: 0, color: T.secondary, fontFamily: FONT_MONO }, title: path }, path),
          React.createElement(WorkbenchAction, { icon: 'copy', label: tr('workbench.copyPath'), onClick: () => copy(path) }),
          React.createElement(WorkbenchAction, { icon: 'refresh', label: tr('explorer.refresh'), disabled: loading || saving, onClick: load }),
          isMarkdown ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '3px 8px', fontSize: 11 }, onClick: () => { setSourceMode(!sourceMode); keepView({ sourceMode: !sourceMode }) } }, sourceMode ? tr('workbench.preview') : tr('workbench.source')) : null),
        findOpen ? React.createElement('div', { style: { display: 'flex', gap: 4, alignItems: 'center', padding: '6px 10px', borderBottom: '1px solid ' + T.border, background: T.bg } },
          React.createElement('input', { ref: findRef, className: 'dsh-rw-input', 'aria-label': tr('workbench.find'), placeholder: tr('workbench.find'), value: findQuery, onChange: (e) => setFindQuery(e.target.value), onKeyDown: (e) => {
            if (e.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); moveMatch(e.shiftKey ? -1 : 1) }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setFindOpen(false); editorRef.current?.focus() }
          }, style: { ...inputS, flex: 1, width: 80, minWidth: 60, fontSize: 12 } }),
          React.createElement('span', { style: { fontSize: 10, color: T.muted, whiteSpace: 'nowrap' }, role: 'status' }, matches.length ? tr('workbench.matches', { current: findIndex % matches.length + 1, total: matches.length }) : tr('workbench.noMatches')),
          React.createElement(WorkbenchAction, { icon: 'right', label: tr('workbench.next'), disabled: !matches.length, onClick: () => moveMatch(1) }),
          React.createElement(WorkbenchAction, { icon: 'close', label: tr('workbench.closeFind'), onClick: () => setFindOpen(false) })) : null,
        remoteTerminal.error ? React.createElement('div', { role: 'alert', style: { padding: '6px 10px', color: T.danger, fontSize: 12 } }, remoteTerminal.error) : null,
        saveConflict ? React.createElement('div', { role: 'alert', style: { padding: '10px 12px', fontSize: 12, color: T.caution, background: T.subtle, borderBottom: '1px solid ' + T.rule, lineHeight: 1.6 } },
          uiGlyph('alert', 14), ' ', tr('file.conflictHelp'),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, marginLeft: 8 }, onClick: () => copyToClipboard(draft) }, tr('file.copyDraft')),
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, marginLeft: 8 }, onClick: () => discardDraft(true) }, tr('file.discardReload'))) : null,
        encodingLossy && hasEncodingControl ? React.createElement('div', {
          role: 'alert', 'data-rw-encoding-lossy-notice': '',
          style: { padding: '8px 12px', fontSize: 12, color: T.caution, background: T.subtle, borderBottom: '1px solid ' + T.rule, lineHeight: 1.6 },
        }, uiGlyph('alert', 14), ' ', tr('encoding.decodeLossyNotice', { encoding: currentEncodingLabel })) : null,
        localCopy ? React.createElement('div', { 'data-rw-local-copy-recovery': '', role: 'status', 'aria-busy': copyBusy, style: { padding: '12px', borderBottom: '1px solid ' + T.border, fontSize: 12, lineHeight: 1.6, background: T.bg } },
          React.createElement('strong', null, tr('file.localCopyMissing')),
          React.createElement('div', { style: { color: T.muted, marginTop: 4 } }, tr('file.localCopyHelp')),
          copyBusy ? React.createElement('div', { style: { marginTop: 4, color: T.muted } }, tr('file.loading')) : null,
          React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, disabled: copyBusy, onClick: () => recoverLocalCopy(false) }, tr('file.localCopyView')),
            localPreview?.localRevision ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn dsh-rw-primary', style: primaryBtnS, disabled: copyBusy, onClick: () => recoverLocalCopy(true) }, tr('file.localCopyPublish')) : null)) : null,
        discardConfirm.node,
        React.createElement('div', { ref: scrollRef, className: wrap ? 'dsh-rw-code-wrap' : '', onScroll: (e) => keepView({ scrollTop: e.currentTarget.scrollTop, scrollLeft: e.currentTarget.scrollLeft }), style: { flex: 1, overflow: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' } },
          err ? React.createElement('div', { style: { color: T.danger, padding: '8px 12px', fontSize: 13, flexShrink: 0 } }, err, !edit ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, marginLeft: 8 }, onClick: load }, tr('project.retry')) : null) : null,
          localPreview ? React.createElement('div', { 'data-rw-local-copy-preview': '', style: { padding: 12 } },
            React.createElement('div', { style: { color: T.warn, fontSize: 12, marginBottom: 12 } }, tr('file.localCopySource')),
            String(localPreview.content || '').length > 300000 || String(localPreview.content || '').split('\n', 10002).length > 10000
              ? React.createElement('pre', { 'data-rw-local-copy-large': '', tabIndex: 0, style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, lineHeight: 1.55, whiteSpace: wrap ? 'pre-wrap' : 'pre', margin: 0, tabSize: 2 } }, localPreview.content || '')
              : React.createElement(CodeView, { code: localPreview.content || '', path, wrap }))
            : loading && !data ? React.createElement('div', { style: { opacity: 0.7, padding: 12, fontSize: 13 } }, tr('file.loading'))
            : (data && data.binary
                  ? React.createElement('div', { style: { padding: 12, fontSize: 13, color: T.warn } },
                      tr('file.binary', { size: (data.size != null ? data.size + ' bytes' : tr('file.unknownSize')) }))
                  : data && data.image
                    ? React.createElement('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, minHeight: 0 } },
                        React.createElement('img', { src: `data:${data.mime};base64,${data.content}`, alt: baseName, style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } }))
                    : (edit && (!isMarkdown || sourceMode)
                      ? React.createElement(HighlightedEditor, {
                          editorRef, path, wrap, indent: indentRemoteDraft, 'aria-label': tr('file.edit') + ' ' + baseName,
                          value: draft, jumpLine: props.jumpLine || null, jumpRevision: props.navigationRevision,
                          matchingLines: findOpen ? matches.map(match => match.line) : [], currentMatchLine: findOpen && activeMatch ? activeMatch.line : null,
                          onSelect: event => { updateCursor(event.currentTarget); syncEditorQuoteSelection(event.currentTarget) },
                          onBlur: event => { if (!event.relatedTarget?.closest?.('[data-rw-quote-pill]')) setQuoteSel(null) },
                          onMouseUp: event => { syncEditorQuoteSelection(event.currentTarget, event && Number.isFinite(event.clientX) ? { x: event.clientX, y: event.clientY } : undefined) },
                          onChange: event => { changeDraft(event.target.value); updateCursor(event.target); syncEditorQuoteSelection(event.target) },
                          onScroll: event => keepView({ scrollTop: event.currentTarget.scrollTop, scrollLeft: event.currentTarget.scrollLeft }),
                          onKeyDown: event => {
                            if (event.isComposing || event.nativeEvent?.isComposing) return
                            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!saving && dirty && !saveConflict && !encodingLossy) saveRemote() }
                            if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.blur() }
                          },
                        })
                      : (isMarkdown && !sourceMode && MarkdownText
                        // Render remote markdown with the host renderer instead of a
                        // source wall (issue #74 keeps #64's promise): a link that used
                        // to die with ENOENT on the local mirror now shows the remote
                        // file, rendered.
                        ? React.createElement('div', { style: { padding: '10px 14px', flexShrink: 0, overflow: 'auto' } },
                            React.createElement(MarkdownGuard, {
                              fallback: React.createElement('div', {
                                style: {
                                  fontSize: 13, lineHeight: 1.55, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                                  whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: T.label,
                                },
                              }, edit ? draft : originalText),
                            },
                              React.createElement(MarkdownText, { text: edit ? draft : originalText, variant: 'body', labels: markdownLabels, pathImages: markdownImages.pathImages })),
                            (data && data.truncated)
                              ? React.createElement('div', { style: { color: T.warn, fontSize: 12, marginTop: 8 } }, tr('file.truncated'))
                              : null)
                        : React.createElement('div', { ref: codeAreaRef, 'data-rw-code-area': '', style: { padding: '0 12px 8px' },
                            onMouseUp: (event) => syncViewQuoteSelection(event && Number.isFinite(event.clientX) ? { x: event.clientX, y: event.clientY } : undefined),
                            onKeyUp: () => syncViewQuoteSelection() },
                            (data && data.content != null)
                              ? React.createElement(CodeView, { code: data.content, path, wrap, matchingLines: findOpen ? matches.map((m) => m.line) : [], currentMatchLine: findOpen && activeMatch ? activeMatch.line : null, jumpLine: props.jumpLine || null, jumpRevision: props.navigationRevision })
                              : React.createElement('div', { style: { fontSize: 13, lineHeight: 1.55, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', padding: '10px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: T.label } },
                                  err ? '' : tr('file.empty')),
                            (data && data.truncated)
                              ? React.createElement('div', { style: { color: T.warn, fontSize: 12, marginTop: 8 } }, tr('file.truncated'))
                              : null,
                          )))),
        ),
        React.createElement('div', { className: 'dsh-rw-file-status', role: 'status', style: { fontVariantNumeric: 'tabular-nums', background: T.subtle, borderColor: T.rule, color: T.secondary } },
          React.createElement('span', {}, edit ? tr('workbench.position', cursor) : tr('workbench.lines', { n: originalText.split('\n').length })),
          React.createElement('span', {}, data && data.size != null ? humanSize(data.size) : ''),
          React.createElement('span', {}, baseName.includes('.') ? baseName.split('.').pop().toUpperCase() : 'TEXT'),
          encodingControlNode,
          data?.eol ? React.createElement('span', {}, data.eol === 'crlf' ? 'CRLF' : data.eol === 'mixed' ? tr('file.mixedEol') : 'LF') : null,
          React.createElement('span', { style: { marginLeft: 'auto', color: copyNote ? T.positive : T.secondary } }, copyNote || (localPreview ? tr('file.localCopySource') : loading && data ? tr('workbench.refreshing') : edit ? tr('file.editing') : tr('file.readonly'))),
          dlLocal ? React.createElement('span', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', onClick: () => revealLocal(dlLocal), title: dlLocal }, tr('explorer.showInFolder')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', onClick: () => setDlLocal(''), 'aria-label': tr('explorer.dismissNote') }, '✕')) : null),
        quotePill,
        encodingPickerNode,
        reopenDialogNode,
      )
    }

    // ── better-sidebar registration (guarded: plugin may be absent) ────────
    function registerSidebarIntegration(ctx) {
      const bs = (ctx && ctx.get && ctx.get('betterSidebar')) || null
      if (!bs || typeof bs.registerTab !== 'function') return
      // Issue #32 migration: drop the remote paths an older dsh-remote left in
      // PERSISTED sidebar state, BEFORE the built-in Files tree loads them
      // through its local fs guard. Runs once per activation; a failure is
      // harmless because the tab-level healing repeats it.
      try {
        migratePollutedSidebarState(typeof window !== 'undefined' ? window.localStorage : null)
      } catch { /* best-effort migration */ }
      const disposers = []
      try {
        disposers.push(bs.registerTab({
          id: SIDEBAR_EXPLORER_ID,
          title: () => tr('workspace.files'),
          icon: (size) => React.createElement('span', { style: { fontSize: (size || 14), lineHeight: 1 } }, '🌐'),
          order: 55,
          single: true,
          // Issue #32: own the expansion state (see RemoteExplorerTabOwned).
          component: RemoteExplorerTabOwned,
        }))
        // No descriptor for the FILE viewer on purpose. It is a resource tab
        // type (`dsh-remote/file`, registered with `patterns` on the native
        // registry), not a page: it only means something once an address names
        // the file, so it has no card to draw and no page to open. A
        // descriptor here would put a card in better-sidebar's 侧边栏内容
        // inventory whose switch could only ever unregister the viewer — the
        // "switch does nothing" report this replaced. The tree hands the HOST
        // an address instead and the host routes it to that type (openFile).
      } catch (e) {
        console.warn('[dsh-remote] better-sidebar integration skipped:', e)
        disposers.forEach((d) => { try { d() } catch {} })
        return
      }
      const autoOpenedFor = new Set()
      let disposed = false
      const tryAutoOpen = () => {
        if (disposed) return
        const sessionId = bs.getSnapshot?.()?.sessionId
        if (!sessionId || autoOpenedFor.has(sessionId)) return
        const canAutoOpen = () => !disposed && !autoOpenedFor.has(sessionId) && bs.getSnapshot?.()?.sessionId === sessionId
        // Native and better-sidebar await the same effective preference.
        void explorerAutoOpenPreference().then(async (enabled) => {
          if (!enabled || !canAutoOpen()) return
          // Issue #13: only auto-open for a genuinely remote session.
          const remotePath = await resolveSessionRemote(sessionId)
          // Only surface the tab while its session is still active. Older
          // better-sidebar builds may ignore the explicit session scope.
          if (!remotePath || !canAutoOpen() || bs.isTabEnabled?.(SIDEBAR_EXPLORER_ID) === false) return
          bs.openTab({ type: SIDEBAR_EXPLORER_ID, title: tr('explorer.tabTitle'), path: remotePath }, { sessionId })
          autoOpenedFor.add(sessionId)
        }).catch((e) => {
          console.warn('[dsh-remote] better-sidebar auto-open skipped:', e)
        })
      }
      if (typeof bs.subscribeState === 'function') {
        tryAutoOpen()
        disposers.push(bs.subscribeState(tryAutoOpen))
      }
      return () => {
        disposed = true
        disposers.forEach((d) => { try { d() } catch {} })
      }
    }

    // Official Desktop's right-sidebar extension contract. Reuse the SSH
    // explorer/editor rather than replacing core Files or pretending remote
    // paths are local filesystem resources. Each address is session-scoped.
    const NATIVE_EXPLORER = 'dsh-remote/explorer'
    const NATIVE_FILE = 'dsh-remote/file'
    const NATIVE_CHANGES = 'dsh-remote/changes'
    const NATIVE_WELCOME = 'dsh-remote/welcome'
    // Issue #55: the address the CORE emits for a file link, which is NOT the
    // one this plugin mints for its own explorer. A model-emitted
    // `[x](src/main.c)` (or a `@src/main.c` chip) is turned into
    // `dsh-resource://file/session/<sessionId>/<path>` by the chat, and the only
    // shipped claimant is the built-in text preview, which reads it through the
    // HOST's ctx.fs. For a remote Session the header cwd is the LOCAL MIRROR, so
    // the link opens an empty (or stale) local directory and fails. A plugin
    // cannot re-register protocol `file` (one provider per protocol, and it is
    // taken), so the supported interception is a tab type that CLAIMS that
    // address and serves it over SFTP instead.
    const NATIVE_LINK = 'dsh-remote/remote-link'
    function remoteFileAddress(sessionId, path) {
      return 'dsh-resource://dsh-remote/' + encodeURIComponent(sessionId) + '/' + encodeURIComponent(path)
    }
    // Both tool cards and turn summaries identify remote files explicitly.
    // The explorer also uses remoteFileAddress for local files, so keep this
    // signal confined to the remote tools.
    function remoteToolFileAddress(sessionId, path) {
      if (!MIRRORS.remoteSessions) MIRRORS.remoteSessions = new Set()
      MIRRORS.remoteSessions.add(sessionId)
      return remoteFileAddress(sessionId, path)
    }
    function remoteFilePath(address) {
      const url = new URL(address)
      if (url.protocol !== 'dsh-resource:' || url.hostname !== 'dsh-remote') throw new Error('Invalid remote resource')
      return decodeURIComponent(url.pathname.split('/').slice(2).join('/'))
    }
    /**
     * Parse the core's `dsh-resource://file/session/<id>/<path>` address.
     *
     * Mirrors the grammar the core uses (`dsh-util-workspace-path`): the first
     * segment after the scheme is the scope (`session`), then the id, then the
     * path. Anything else — including the `absolute/` scope — is not ours: an
     * absolute remote path cannot be mapped back onto a mirror, so refusing is
     * correct rather than guessing.
     *
     * @param {string} address - the address a link click produced.
     * @returns {{sessionId: string, path: string, line?: number, hostId?: string}|null} the parts, or null when
     *   this is not a session-scoped core file address.
     */
    function parseCoreFileAddress(address) {
      let url
      try { url = new URL(String(address || '')) } catch { return null }
      if (url.protocol !== 'dsh-resource:' || url.hostname !== 'file') return null
      const rest = url.pathname.replace(/^\/+/, '')
      const [scope, ...tail] = rest.split('/')
      if (scope !== 'session' || tail.length < 2) return null
      let sessionId, decoded
      try {
        sessionId = decodeURIComponent(tail[0])
        decoded = decodeURIComponent(tail.slice(1).join('/'))
      } catch { return null } // A malformed link must not throw out of the host router.
      if (!sessionId) return null
      // Dropping the leading empty segment keeps a session-root address ('') a
      // legitimate empty path instead of turning it into '/'.
      // Issue #104 + #108: models cite lines as `path:42` / `path#L42`, and as
      // RANGES (`path:24-30`, `#L24-L30`) — the core's own prompt teaches the
      // range form. Range or not, the anchor is stripped from the path (no file
      // is ever looked up as "x.c:42"); we take the start line, like the core.
      const hashLine = /^#L?(\d+)(?:-L?\d+)?$/i.exec(url.hash || '')
      const split = splitLineAnchor(decoded)
      const line = hashLine ? Number(hashLine[1]) : split.line
      const hostId = url.searchParams.get('host') || ''
      return { sessionId, path: split.path, ...(line ? { line } : {}), ...(hostId ? { hostId } : {}) }
    }
    /**
     * The ABSOLUTE remote path a core file address refers to, or null.
     *
     * A relative link is mirror-rooted and an absolute one is already absolute;
     * either way what the reader must see is the path on the REMOTE host. The
     * session's own cwd (a mirror directory) identifies the mirror, whose record
     * carries the remote root the mirror was taken from — the same invariant
     * `lib/binding.js` uses host-side.
     *
     * Separator-aware on purpose (`mirrorForCwd` handles `/a/mirror` vs
     * `/a/mirror-2`): showing the WRONG remote file would be worse than the
     * current failure, so an ambiguous address returns null.
     *
     * @param {{sessionId: string, path: string}} parsed - a parsed core address.
     * @param {string} cwd - the session's local cwd (its mirror directory).
     * @returns {string} an absolute remote path, or null when it cannot be mapped.
     */
    function remotePathForCoreAddress(parsed, cwd, checkoutRoot = '') {
      const mirror = mirrorForCwd(cwd, MIRRORS.list)
      if (!mirror) return null
      const mirrorRoot = String(mirror.remotePath || '').replace(/[\\/]+$/, '')
      // The REMOTE host's separator is INDEPENDENT of this machine's, and taking
      // it from the address was wrong: a Windows client mirroring a Linux host
      // is the ordinary case here, and reading the separator off the local path
      // then glued a POSIX root to a Windows join ("/home/u/app" + "\" + "x.c").
      // Decide from the remote root alone.
      // Comparison is separator-INSENSITIVE: `@` completion may insert either
      // style, and the two sides describe the same directory. The local side
      // folds case when it looks like a Windows path (Windows paths do).
      const canon = (s) => String(s).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
      const localDir = String(mirror.dir || '')
      const localIsWin = mirrorPathKey(localDir).windows
      const fold = (s) => (localIsWin ? s.toLowerCase() : s)
      let raw = String(parsed.path || '')
      // #458: decide before canon collapses the double slash of a UNC path.
      // Windows mirror links still address the remote, even in /D:/ form.
      if (localIsWin && /^\/(?!\/|[a-z]:[\\/])/i.test(mirror.remotePath)) {
        raw = raw.replace(/^\/(?=[a-z]:[\\/])/i, '').replaceAll('\\', '/')
        if (/^(?:[a-z]:\/|\/\/[^/?.][^/]*\/[^/]+)/i.test(raw)) {
          raw = normalizeResourcePath(raw.replaceAll('/', '\\'))
          if (!mirrorForCwd(raw, [mirror])) return null
        }
      }
      const rel = canon(raw)
      const mirrorDir = [localDir, mirror.realDir].filter(Boolean).map(canon)
        .filter(dir => fold(rel) === fold(dir) || fold(rel).startsWith(fold(dir) + '/'))
        .sort((a, b) => b.length - a.length)[0]
      // The mirror's own directory prefix may be baked into the address when the
      // link was written against the LOCAL path (that is what `@` completion
      // inserts); strip it so the result is remote-relative rather than
      // duplicated under the remote root.
      const stripped = mirrorDir
        ? rel.slice(mirrorDir.length).replace(/^\/+/, '')
        : rel
      const relBody = canon(stripped)
      // The explorer's selected checkout is the editor's root for a RELATIVE
      // address. A link that already carries the local mirror path keeps mapping
      // through the mirror record: the checkout's local path is not known here,
      // and stripping the mirror prefix before joining a second root would
      // double a subdirectory.
      const localAbsolute = !!mirrorDir
      const remoteRoot = checkoutRoot && !localAbsolute ? String(checkoutRoot).replace(/[\\/]+$/, '') : mirrorRoot
      const remoteIsWin = /^[A-Za-z]:/.test(remoteRoot) || (remoteRoot.includes('\\') && !remoteRoot.includes('/'))
      const remoteSep = remoteIsWin ? '\\' : '/'
      const toRemote = (s) => String(s).replace(/[\\/]+/g, remoteSep)
      if (!remoteRoot) return relBody ? toRemote(relBody) : remoteSep
      if (!relBody) return remoteRoot
      // A drive-letter absolute path on a POSIX remote is a LOCAL path that fell
      // outside the mirror: nothing on the remote can name it, so refuse rather
      // than invent "/home/u/app/D:/x.c".
      if (!remoteIsWin && /^[A-Za-z]:/.test(relBody)) return null
      // Genuinely absolute: the reader meant that path on the remote.
      if (/^[A-Za-z]:/.test(relBody) || /^\//.test(relBody)) return toRemote(relBody)
      return remoteRoot + remoteSep + toRemote(relBody)
    }
    function localPathForCoreAddress(parsed, cwd, checkoutRoot = '') {
      if (!localWorkspaceSession(parsed.sessionId)) return null
      const root = String(checkoutRoot || cwd || '').replace(/[\\/]+$/, '') || '/'
      const win = /^(?:[a-z]:|\\\\)/i.test(root)
      const value = String(parsed.path || '')
      const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(value) ? value : joinRemote(root, value)
      const canonical = text => {
        const parts = []
        for (const part of (win ? text.replace(/\\/g, '/') : text).split('/')) {
          if (part === '.') continue
          if (part === '..') { if (parts.length > 1) parts.pop() }
          else parts.push(part)
        }
        const result = parts.join('/').replace(/\/$/, '') || '/'
        return win ? result.toLowerCase() : result
      }
      const base = canonical(cwd || root), target = canonical(absolute)
      return target === base || target.startsWith(base === '/' ? '/' : base + '/') ? absolute : null
    }
    function workspacePathForCoreAddress(parsed, cwd) {
      // A host-qualified resource belongs to DSH's exec-host router. A session
      // mirror identifies the default host only, even when the paths coincide.
      if (parsed?.hostId) return null
      const checkout = parsed && parsed.sessionId ? explorerCheckoutOf(parsed.sessionId) : ''
      return remotePathForCoreAddress(parsed, cwd, checkout)
        || (remoteIdeState.enabled ? localPathForCoreAddress(parsed, cwd, checkout) : null)
    }
    function NativeExplorer(props) {
      const info = props.useTabInfo()
      const [expanded, setExpanded] = React.useState(() => explorerMemory.get(props.sessionId)?.expanded || [])
      React.useEffect(() => { setExpanded(explorerMemory.get(props.sessionId)?.expanded || []) }, [props.sessionId])
      const updateExpanded = (next) => setExpanded((old) => { const value = typeof next === 'function' ? next(old) : next; explorerMemory.set(props.sessionId, { ...explorerMemory.get(props.sessionId), expanded: value }); return value })
      return React.createElement(RemoteExplorerTab, {
        scope: { sessionId: props.sessionId }, visible: info.tab.visible,
        expanded,
        onToggleDir: (path) => updateExpanded((old) => old.includes(path) ? old.filter((p) => p !== path) : [...old, path]),
        onCollapseAll: () => updateExpanded([]),
        onOpenChanges: () => info.tab.actions.openTab(NATIVE_CHANGES),
        onOpenFile: (path, line) => info.tab.actions.openResource(remoteFileAddress(props.sessionId, path), Number.isSafeInteger(line) && line > 0 ? { params: { line } } : undefined),
      })
    }
    function NativeFile(props) {
      const info = props.useTabInfo()
      const path = remoteFilePath(info.tab.navigation.address)
      return React.createElement(RemoteFileTab, { key: path, tab: { path }, scope: { sessionId: props.sessionId }, inputActions: props.inputActions, remoteResource: MIRRORS.remoteSessions?.has(props.sessionId), visible: info.tab.visible, jumpLine: Number.isSafeInteger(info.tab.navigation.params?.line) && info.tab.navigation.params.line > 0 ? info.tab.navigation.params.line : null, navigationRevision: info.tab.navigation.revision })
    }
    /**
     * The body for a CORE file link in a remote Session (issue #55).
     *
     * It resolves the address to an absolute REMOTE path before rendering the
     * same editor the plugin's own explorer uses, so a link and the explorer
     * agree on what a path means. Resolution is attempted synchronously first
     * (the mirror registry is usually warm) and retried once the registry
     * arrives, so a click during page load still ends up in the right file.
     */
    function NativeRemoteLink(props) {
      const info = props.useTabInfo()
      const address = info.tab.navigation.address
      const parsed = parseCoreFileAddress(address)
      const sessionId = (parsed && parsed.sessionId) || props.sessionId
      // Resolve from the current navigation on every render. Keeping only an
      // initial path in state made same-tab navigation continue reading the old file.
      const [, invalidate] = React.useState(0)
      const remotePath = parsed ? workspacePathForCoreAddress(parsed, sessionCwdFor(sessionId)) : null
      React.useEffect(() => {
        const changed = () => invalidate((version) => version + 1)
        mirrorWatchers.add(changed)
        const unsubscribe = SESSIONS?.list?.subscribe?.(changed)
        ensureMirrors()
        return () => {
          mirrorWatchers.delete(changed)
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, [sessionId])
      if (!remotePath) {
        return React.createElement('div', { style: { padding: 16, fontSize: 12, opacity: 0.7 } },
          tr('file.linkUnresolved'))
      }
      // Issue #104 + #108: the line reaches us two ways — inside the address
      // (`x.c:42` / `#L42`, ranges take the start line) and, on 0.2.x, through
      // navigation params (`openResource(url, {params:{line}})`); the address
      // grammar itself never carries one.
      const paramsLine = (() => {
        try {
          const line = info.tab && info.tab.navigation && info.tab.navigation.params && info.tab.navigation.params.line
          // Host params are the current channel when the address has no
          // explicit anchor. Accept only actual positive integers: do not
          // coerce a string like "93" or let invalid params mask a legacy #L2.
          return Number.isSafeInteger(line) && line > 0 ? line : null
        } catch { return null }
      })()
      return React.createElement(RemoteFileTab, {
        key: remotePath,
        tab: { path: remotePath },
        scope: { sessionId }, visible: info.tab.visible, inputActions: props.inputActions,
        // Current hosts pass line numbers as navigation params; retain support
        // for older address-carried anchors. Invalid params must not mask them.
        jumpLine: (parsed && parsed.line) || paramsLine || null,
        navigationRevision: info.tab.navigation.revision,
      })
    }
    /** The local cwd of a session, from the client's own session store. */
    function sessionCwdFor(sessionId) {
      try {
        const list = SESSIONS && SESSIONS.list && typeof SESSIONS.list.getSnapshot === 'function'
          ? SESSIONS.list.getSnapshot()
          : null
        const entry = list && list.byId && list.byId[sessionId]
        return (entry && entry.cwd) ? String(entry.cwd) : ''
      } catch { return '' }
    }
    // The shipped workspace-files command opens kind "files". Route that
    // intent before navigation, using the captured session's binding. Only
    // sessions bound to a mirror can use this explorer: a plain local project
    // keeps the host's own explorer, which offers reveal/open-with, upload,
    // create and archive actions this one does not implement. Unknown roots
    // and other kinds retain the host's original routing.
    function routeWorkspaceFiles(sidebar) {
      const originals = new Map(), pending = new Map()
      let disposed = false
      const install = (method, kindIndex, sessionIndex) => {
        const original = sidebar[method]
        if (typeof original !== 'function') return
        function routed(...args) {
          if (disposed) return Reflect.apply(original, this, args)
          const kind = args[kindIndex]
          const sessionId = sessionIndex == null ? sidebar.mounted?.getSnapshot?.() : args[sessionIndex]
          const revision = (pending.get(sessionId) || 0) + 1
          pending.set(sessionId, revision)
          if (kind !== 'files' || !sessionId) return Reflect.apply(original, this, args)
          const owner = this
          const open = () => {
            const apply = (remote) => {
              if (disposed || pending.get(sessionId) !== revision) return
              if (sessionIndex == null && sidebar.mounted?.getSnapshot?.() !== sessionId) return
              const next = args.slice()
              next[kindIndex] = remote ? NATIVE_EXPLORER : kind
              return Reflect.apply(original, owner, next)
            }
            const remote = mirrorForCwd(sessionCwdFor(sessionId), MIRRORS.list)
            if (remote) return apply(true)
            const cwd = sessionCwdFor(sessionId)
            // Ordinary local projects keep the synchronous native route. Only
            // a plausible macOS /var ↔ /private/var alias needs the host's
            // realpath-aware authority to distinguish it from a local cwd.
            const aliases = (a, b) => a === b || a === '/private' + b || b === '/private' + a
            const macAlias = MIRRORS.list.some(m => aliases(cwd, String(m?.dir || '').replace(/\/+$/, '')))
            if (!macAlias) return apply(false)
            return resolveSessionRemote(sessionId).then(remotePath => {
              if (remotePath) {
                if (!MIRRORS.remoteSessions) MIRRORS.remoteSessions = new Set()
                MIRRORS.remoteSessions.add(sessionId)
              }
              return apply(!!remotePath)
            })
          }
          if (MIRRORS.loaded) return open()
          void ensureMirrors().then(open)
        }
        try { sidebar[method] = routed; originals.set(method, { original, routed }) } catch { /* older readonly controller */ }
      }
      install('openTab', 0, null)
      // Session-bound tab actions use this controller face on 0.2.x; it is
      // optional so older public controllers still get the main entry routing.
      install('openTabIn', 1, 0)
      return () => {
        disposed = true; pending.clear()
        for (const [method, { original, routed }] of originals) if (sidebar[method] === routed) sidebar[method] = original
      }
    }

    function registerNativeSidebar(inner) {
      const tabs = inner.get('sidebarRightTabs')
      const slots = inner.get('slots')
      // Whether this build accepted the remote-link type. A local (not module
      // level) flag, so two plugin lifetimes cannot see each other's state.
      let linkTypeAccepted = false
      // Issue #55: `canOpen` is synchronous and runs on every routing decision,
      // so the mirror registry has to be warm BEFORE the first link click —
      // otherwise the very first click of a page load falls through to the
      // built-in local preview. This is a warm-up, not a dependency: a failure
      // just leaves the conservative behaviour in place.
      try { ensureMirrors() } catch { /* the registry is best-effort */ }
      // ── Who owns the 开始 card ────────────────────────────────────────────
      // The 远程文件 card on the right sidebar's start page (开始) is the
      // `guide` entry of a native tab type, and TWO providers can publish one:
      // this plugin (below) and dsh-better-sidebar, which registers a native
      // type per tab descriptor it hosts — our `dsh-remote:explorer` gets a
      // guide row of its own there, governed by its side-card settings switch.
      //
      // Publishing both is what made that switch look broken: turning the type
      // off removed better-sidebar's row and left ours, so the card never went
      // away. The card therefore belongs to exactly ONE provider:
      //   · better-sidebar in the composition → ITS descriptor owns the card
      //     (its switch IS the switch for it), and this type is registered
      //     without a guide entry. The type and its body stay: a tab opened by
      //     kind still renders, and nothing else about the panel changes.
      //   · plain install → the card is ours, always, exactly as before.
      //
      // `guide` is captured at registration time and an id may not be
      // registered twice, so a handover means dispose-then-register inside one
      // synchronous block: no render can observe the gap.
      let betterSidebar = false
      let disposed = false
      let disposeExplorer = null
      let guideListed = null
      const syncExplorerType = () => {
        const withGuide = !betterSidebar
        explorerOwnedByBs = betterSidebar
        if (guideListed === withGuide && disposeExplorer) return
        const previous = disposeExplorer
        disposeExplorer = null
        if (previous) { try { previous() } catch { /* already released */ } }
        disposeExplorer = tabs.register({
          id: NATIVE_EXPLORER, kind: NATIVE_EXPLORER,
          title: () => tr('workspace.files'),
          ...(withGuide ? { guide: [{ order: 55, title: () => tr('workspace.files') }] } : {}),
        })
        guideListed = withGuide
      }
      inner.effect(() => {
        syncExplorerType()
        return () => {
          disposed = true
          const dispose = disposeExplorer
          disposeExplorer = null
          guideListed = null
          if (dispose) { try { dispose() } catch { /* already released */ } }
        }
      }, 'dsh-remote.native-explorer-type')
      // The two plugins may activate in EITHER order, so the service has to be
      // followed rather than read once: the card moves to better-sidebar when
      // it arrives, and comes back here if it goes away.
      inner.inject(['betterSidebar'], (withSidebar) => {
        betterSidebar = true
        try { syncExplorerType() } catch (e) { console.warn('[dsh-remote] start-page card handover skipped:', e) }
        if (!withSidebar || typeof withSidebar.effect !== 'function') return
        withSidebar.effect(() => () => {
          betterSidebar = false
          if (disposed) return
          try { syncExplorerType() } catch (e) { console.warn('[dsh-remote] start-page card handover skipped:', e) }
        }, 'dsh-remote.start-card-owner')
      })
      inner.effect(() => tabs.register({ id: NATIVE_WELCOME, kind: NATIVE_WELCOME, title: () => tr('ide.welcome') }), 'dsh-remote.native-welcome-type')
      inner.effect(() => tabs.register({ id: NATIVE_CHANGES, kind: NATIVE_CHANGES, title: () => tr('workspace.git') }), 'dsh-remote.native-changes-type')
      inner.effect(() => tabs.register({
        id: NATIVE_FILE, kind: NATIVE_FILE, keepMounted: true,
        patterns: ['dsh-resource://dsh-remote/**'],
        title: (address) => remoteFilePath(address).split(/[\\/]/).pop() || tr('explorer.tabTitle'),
      }), 'dsh-remote.native-file-type')
      // Issue #55. No `priority` is declared, so this registers in the
      // `extension` band, which by contract outranks every viewer the product
      // ships — including the built-in text preview that currently claims
      // `dsh-resource://file/**` in the `fallback` band and reads locally.
      // better-sidebar also registers an extension-band editor, so the more
      // specific session/** pattern below must win the pattern-length tie-break.
      // `canOpen` guards execution-world selection. Proven remote links use
      // SFTP; in IDE mode, project-scoped local links share this editor. Other
      // local links and cold/unknown contexts retain the native host viewer.
      //
      // Registration is wrapped because the address-claiming half of this
      // contract (`patterns` + `canOpen`) is not something every DSH line
      // necessarily has. The plugin supports both the 0.1.x and 0.2.x lines, and
      // on a build whose tab registry cannot express an address claim the right
      // outcome is "file links keep working the old way" — NOT a throw that
      // would take the explorer and file types down with it.
      inner.effect(() => {
        try {
          const dispose = tabs.register({
            id: NATIVE_LINK, kind: NATIVE_LINK, keepMounted: true,
            // Specificity beats bundle order: the registry ranks longest-glob-first,
            // and ties fall to registration order (which we do not control). Another
            // extension claiming `dsh-resource://file/**` used to win those ties and
            // read the local mirror (ENOENT) even for provably remote sessions
            // (issue #108). The narrower glob matches exactly what
            // parseCoreFileAddress accepts — the session scope.
            patterns: ['dsh-resource://file/session/**'],
            canOpen: (address) => {
              const parsed = parseCoreFileAddress(address)
              if (!parsed) return false
              // Issue #74: .md/.markdown are claimed too. The built-in Markdown
              // preview reads the LOCAL MIRROR — for a remote session a link to a
              // file that was never synced dies with ENOENT and shows nothing at
              // all. This editor opens the file over SFTP and RENDERS it via the
              // host's MarkdownText (source only when the primitive is missing),
              // so claiming is no longer a downgrade. Local project links also
              // share the editor when IDE mode is enabled, proven below.
              const cwd = sessionCwdFor(parsed.sessionId)
              // A cold start NEVER steals a local link: only a registry read that
              // succeeded at least once can distinguish a local project from a
              // mirror. `known` (not `loaded`): refreshMirrors() clears `loaded`
              // while /bindings is in flight, and classifying against that window
              // demoted proven remote links to the local preview (issue #580).
              if (!cwd || !MIRRORS.known) return false
              // Ask the SAME resolver the body uses, not merely whether the cwd
              // is a mirror. A remote session can cite a LOCAL absolute path
              // outside that mirror (e.g. D:/tmp/report.md on a POSIX remote):
              // the old check claimed it here, then NativeRemoteLink rejected it
              // and showed file.linkUnresolved. Refusing it here hands the address
              // back to the built-in LOCAL editor, which is the correct owner.
              return !!workspacePathForCoreAddress(parsed, cwd)
            },
            title: (address) => {
              const parsed = parseCoreFileAddress(address)
              return ((parsed && parsed.path) || '').split(/[\\/]/).pop() || tr('explorer.tabTitle')
            },
          })
          linkTypeAccepted = true
          return () => { linkTypeAccepted = false; if (typeof dispose === 'function') dispose() }
        } catch (err) {
          try { console.warn('dsh-remote: remote file links are unavailable on this DSH build', err) } catch { /* no console */ }
          return undefined
        }
      }, 'dsh-remote.native-link-type')
      inner.effect(() => slots.inject('sidebar.right.pane.tab', () => {
        const disposers = [
          slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_EXPLORER }, NativeExplorer),
          slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_FILE }, NativeFile),
          slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_CHANGES }, NativeChanges),
          slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_WELCOME }, RemoteIdeWelcome),
        ]
        // Only register the link body when its type was accepted: a body under a
        // kind nothing claims would never render, and on a build that rejected
        // the type the seat may reject the body too.
        if (linkTypeAccepted) {
          disposers.push(slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_LINK }, NativeRemoteLink))
        }
        return () => disposers.forEach((dispose) => dispose())
      }), 'dsh-remote.native-bodies')
    }


    // Native read-only Git workbench. Its requests and file navigation always
    // carry the tab's session identity, including after a late response.
    const gitViewMemory = new Map()

    const COMMIT_ROW_HEIGHT = 46
    const COMMIT_PALETTE = ['#4cc9f0', '#80ed99', '#ffd166', '#ef476f', '#c77dff', '#f8961e']
    const commitTimeText = (date) => {
      const text = String(date || '').replace('T', ' ')
      return text.length > 16 ? text.slice(0, 16) : text
    }
    /** Compute lane positions from git parents. The server asks git for
     *  --topo-order, so a parent is always listed after every child. `waiting`
     *  holds the commit each lane is still waiting for: a commit takes the
     *  leftmost lane waiting for it, its first parent keeps that lane, extra
     *  (merge) parents open a lane, and lanes that were waiting for the same
     *  commit end on its node. The old hash→lane map kept a lane forever, so a
     *  node could end up on a different lane than the edges that target it. */
    function commitGraphLayout(entries) {
      const nodes = [], edges = [], waiting = []
      let laneCount = 1
      for (const [index, entry] of (entries || []).entries()) {
        const hash = entry.hashFull
        const parents = Array.isArray(entry.parents) ? entry.parents.filter(Boolean) : []
        const joined = []
        for (let i = 0; i < waiting.length; i++) if (waiting[i] === hash) joined.push(i)
        let lane
        if (joined.length) lane = joined[0]
        else {
          lane = waiting.indexOf(null)
          if (lane < 0) { lane = waiting.length; waiting.push(null) }
        }
        for (const i of joined.slice(1)) waiting[i] = null
        waiting[lane] = null
        for (let pi = 0; pi < parents.length; pi++) {
          const parent = parents[pi]
          let parentLane = waiting.indexOf(parent)
          if (parentLane < 0) {
            if (pi === 0) { parentLane = lane; waiting[lane] = parent }
            else {
              parentLane = waiting.indexOf(null)
              if (parentLane < 0) { parentLane = waiting.length; waiting.push(null) }
              waiting[parentLane] = parent
            }
          }
          edges.push({ from: hash, to: parent, fromLane: lane, toLane: parentLane })
        }
        while (waiting.length && waiting[waiting.length - 1] === null) waiting.pop()
        laneCount = Math.max(laneCount, lane + 1, waiting.length)
        nodes.push({ ...entry, lane, index })
      }
      return { nodes, edges, lanes: laneCount }
    }

    /** The history list: selectable HTML rows beside a narrow SVG gutter for
     *  lanes and edges. Text never lives inside the SVG, so a long subject or
     *  ref cannot overlap the graph or be clipped by the viewBox. */
    function renderCommitGraphList({ entries, selectedHash, onSelect, tr }) {
      const layout = commitGraphLayout(entries)
      const step = 14, left = 10
      const gutter = Math.max(20, left + Math.max(0, layout.lanes - 1) * step + 10)
      const xOf = (lane) => left + lane * step
      const yOf = (node) => node.index * COMMIT_ROW_HEIGHT + COMMIT_ROW_HEIGHT / 2
      const byHash = new Map(layout.nodes.map((n) => [n.hashFull, n]))
      const paths = []
      layout.edges.forEach((edge, i) => {
        const from = byHash.get(edge.from), to = byHash.get(edge.to)
        if (!from || !to) return
        const x1 = xOf(from.lane), y1 = yOf(from), x2 = xOf(to.lane), y2 = yOf(to)
        const d = x1 === x2
          ? `M${x1},${y1} L${x2},${y2}`
          : `M${x1},${y1} C${x1},${y1 + COMMIT_ROW_HEIGHT / 2} ${x2},${y2 - COMMIT_ROW_HEIGHT / 2} ${x2},${y2}`
        paths.push(React.createElement('path', { key: 'e' + i, d, fill: 'none', stroke: COMMIT_PALETTE[from.lane % COMMIT_PALETTE.length], strokeWidth: 1.5, 'data-rw-commit-edge': edge.from + '>' + edge.to, 'data-rw-commit-edge-to-lane': to.lane }))
      })
      const dots = layout.nodes.map((node) => React.createElement('circle', { key: node.hashFull, cx: xOf(node.lane), cy: yOf(node), r: 3.5, fill: COMMIT_PALETTE[node.lane % COMMIT_PALETTE.length] }))
      const height = Math.max(1, entries.length) * COMMIT_ROW_HEIGHT
      return React.createElement('div', { className: 'dsh-rw-commit-graph', role: 'region', 'aria-label': tr('changes.history'), style: { position: 'relative' } },
        React.createElement('svg', { width: gutter, height, viewBox: `0 0 ${gutter} ${height}`, style: { position: 'absolute', left: 0, top: 0 }, 'aria-hidden': true }, paths, dots),
        layout.nodes.map((node) => React.createElement('button', {
          key: node.hashFull, type: 'button', className: 'dsh-rw-commit-row', role: 'option', 'aria-selected': node.hashFull === selectedHash,
          'data-rw-commit': node.hashFull, 'data-rw-commit-lane': node.lane,
          onClick: () => onSelect(node.hashFull),
          style: {
            display: 'block', width: '100%', height: COMMIT_ROW_HEIGHT, boxSizing: 'border-box', padding: `4px 8px 4px ${gutter + 6}px`,
            textAlign: 'left', background: node.hashFull === selectedHash ? 'rgba(128,128,128,0.14)' : 'transparent',
            color: 'inherit', border: 0, borderBottom: '1px solid ' + T.border, cursor: 'pointer', font: 'inherit',
          },
        },
          React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 } },
            React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }, title: node.subject }, node.subject || '(no subject)'),
            node.refs?.length ? React.createElement('span', { style: { flexShrink: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: T.ok }, title: node.refs.join(', ') }, node.refs.join(', ')) : null),
          React.createElement('div', { style: { display: 'flex', gap: 6, fontSize: 10, color: T.muted, minWidth: 0 } },
            React.createElement('span', {}, node.hash),
            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, node.author || ''),
            React.createElement('span', { style: { flexShrink: 0 } }, commitTimeText(node.date))))))
    }

    /** The standalone commit graph (the original「提交图」view): one SVG with
     *  lanes, short hashes, refs and subjects. It keeps its own toggle next to
     *  the newer Commit history list. */
    function CommitGraph({ graph, tr }) {
      const entries = graph?.entries || []
      const layout = commitGraphLayout(entries)
      const width = Math.max(260, layout.lanes * 20 + 170)
      const height = Math.max(50, entries.length * 30 + 12)
      const xOf = (node) => 14 + node.lane * 20
      const yOf = (node) => 14 + node.index * 30
      const byHash = new Map(layout.nodes.map((node) => [node.hashFull, node]))
      return React.createElement('div', { className: 'dsh-rw-commit-graph', role: 'region', 'aria-label': tr('changes.graph') },
        React.createElement('svg', { width: '100%', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': tr('changes.graph') },
          layout.edges.map((edge, index) => {
            const from = byHash.get(edge.from), to = byHash.get(edge.to)
            if (!from || !to) return null
            const x1 = xOf(from), y1 = yOf(from), x2 = xOf(to), y2 = yOf(to)
            const d = `M${x1},${y1} C${x1},${y1 + 10} ${x2},${y2 - 10} ${x2},${y2}`
            return React.createElement('path', { key: 'e' + index, d, fill: 'none', stroke: COMMIT_PALETTE[from.lane % COMMIT_PALETTE.length], strokeWidth: 1.5, 'data-rw-commit-edge': edge.from + '>' + edge.to })
          }),
          layout.nodes.map((node) => React.createElement('g', { key: node.hashFull, 'data-rw-commit': node.hashFull, 'data-rw-commit-lane': node.lane },
            React.createElement('circle', { cx: xOf(node), cy: yOf(node), r: 4, fill: COMMIT_PALETTE[node.lane % COMMIT_PALETTE.length] }),
            React.createElement('text', { x: xOf(node) + 9, y: yOf(node) + 4, fontSize: 10, fill: 'currentColor' }, node.hash),
            node.refs?.length ? React.createElement('text', { x: xOf(node) + 54, y: yOf(node) + 4, fontSize: 9, fill: '#80ed99' }, node.refs[0]) : null,
            React.createElement('text', { x: xOf(node) + 80, y: yOf(node) + 4, fontSize: 10, fill: 'currentColor' }, node.subject)))))
    }

    // ── Commit detail: per-file unified diffs with the host highlighter ──────
    /** Decode one path from a `---`/`+++` header (git C-quotes paths with
     *  tabs, quotes or non-ASCII bytes under core.quotePath). */
    function decodeCommitPath(raw, prefix) {
      let text = String(raw || '').trim()
      if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
        const bytes = []
        const body = text.slice(1, -1)
        for (let i = 0; i < body.length; i++) {
          const ch = body[i]
          if (ch !== '\\') { bytes.push(ch.charCodeAt(0)); continue }
          const next = body[++i] ?? ''
          const simple = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
          if (Object.prototype.hasOwnProperty.call(simple, next)) bytes.push(simple[next])
          else if (/[0-7]/.test(next)) {
            let oct = next
            while (oct.length < 3 && /[0-7]/.test(body[i + 1] ?? '')) oct += body[++i]
            bytes.push(parseInt(oct, 8))
          } else bytes.push(next.charCodeAt(0))
        }
        try { text = new TextDecoder().decode(Uint8Array.from(bytes)) } catch { text = bytes.map((b) => String.fromCharCode(b)).join('') }
      }
      return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text
    }

    /** Split the commit's single `git diff` into its per-file sections. */
    function splitCommitPatch(patch) {
      const lines = String(patch || '').split('\n')
      if (lines[lines.length - 1] === '') lines.pop()
      const sections = []
      let current = null
      for (const line of lines) {
        if (line.startsWith('diff --git ')) { current = { lines: [] }; sections.push(current) }
        if (current) current.lines.push(line)
      }
      return sections
    }

    /** Turn one `diff --git` section into rows with old/new line numbers and
     *  old/new side text (for syntax tokens), plus binary/rename flags. */
    function parseCommitPatchSection(section) {
      const lines = section.lines
      let oldPath = '', newPath = '', status = '', binary = false, index = 0
      for (; index < lines.length; index++) {
        const line = lines[index]
        if (line.startsWith('@@')) break
        if (line.startsWith('--- ')) oldPath = decodeCommitPath(line.slice(4), 'a/')
        else if (line.startsWith('+++ ')) newPath = decodeCommitPath(line.slice(4), 'b/')
        else if (line.startsWith('new file mode')) status = 'A'
        else if (line.startsWith('deleted file mode')) status = 'D'
        else if (line.startsWith('rename from') || line.startsWith('rename to')) status = 'R'
        else if (line.startsWith('copy from') || line.startsWith('copy to')) status = 'C'
        else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
      }
      if (oldPath === '/dev/null') oldPath = ''
      if (newPath === '/dev/null') newPath = ''
      const rows = [], oldLines = [], newLines = []
      let oldNumber = 0, newNumber = 0, oldLeft = 0, newLeft = 0
      for (; index < lines.length; index++) {
        const text = lines[index]
        const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
        if (hunk) {
          oldNumber = Number(hunk[1]); newNumber = Number(hunk[3])
          oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2])
          newLeft = hunk[4] === undefined ? 1 : Number(hunk[4])
          rows.push({ kind: 'hunk', text })
        } else if (text.startsWith('\\')) {
          rows.push({ kind: 'meta', text })
        } else if (text.startsWith('+') && newLeft > 0) {
          const value = text.slice(1)
          rows.push({ kind: 'added', text: value, newLine: newNumber, newIndex: newLines.length })
          newLines.push(value); newNumber++; newLeft--
        } else if (text.startsWith('-') && oldLeft > 0) {
          const value = text.slice(1)
          rows.push({ kind: 'removed', text: value, oldLine: oldNumber, oldIndex: oldLines.length })
          oldLines.push(value); oldNumber++; oldLeft--
        } else if ((text.startsWith(' ') || text === '') && oldLeft > 0 && newLeft > 0) {
          const value = text.slice(1)
          rows.push({ kind: 'context', text: value, oldLine: oldNumber, newLine: newNumber, oldIndex: oldLines.length, newIndex: newLines.length })
          oldLines.push(value); newLines.push(value); oldNumber++; newNumber++; oldLeft--; newLeft--
        } else if (text) {
          rows.push({ kind: 'meta', text })
        }
      }
      return {
        oldPath, newPath, path: newPath || oldPath, status, binary, rows,
        oldText: oldLines.join('\n'), newText: newLines.join('\n'),
      }
    }

    /** Attach each parsed diff section to the `name-status` file in the same
     *  response. Metadata order wins; diff-only files are appended so nothing
     *  disappears when rename detection config differs between the commands. */
    function commitFileDiffs(data) {
      const files = Array.isArray(data.files) ? data.files : []
      const sections = splitCommitPatch(data.patch).map(parseCommitPatchSection)
      const used = new Set()
      const out = []
      for (const [index, file] of files.entries()) {
        // Pure renames, mode changes and binary diffs have no ---/+++ headers.
        // Both Git commands use identical rename and submodule options.
        const indexed = sections[index]
        let at = indexed && !indexed.path && !used.has(index) ? index : -1
        for (let i = 0; i < sections.length && at < 0; i++) {
          if (used.has(i)) continue
          const section = sections[i]
          if ((section.newPath && section.newPath === file.path)
            || (section.oldPath && (section.oldPath === file.path || section.oldPath === file.previousPath))
            || (section.path && section.path === file.previousPath)) at = i
        }
        if (at >= 0) used.add(at)
        const section = at >= 0 ? sections[at] : null
        out.push({ path: file.path, previousPath: file.previousPath || '', status: file.status || section?.status || '', section })
      }
      sections.forEach((section, i) => {
        if (used.has(i)) return
        out.push({ path: section.newPath || section.oldPath || '?', previousPath: '', status: section.status || '', section })
      })
      return out
    }

    /** One file's rows inside the commit detail. Tokens come from the host's
     *  Shiki highlighter (same contract as CodeView); unknown grammars keep the
     *  diff colours and plain text. */
    function CommitFileDiff({ file, tr }) {
      const section = file.section || { rows: [], oldText: '', newText: '' }
      const lang = languageForPathFn ? languageForPathFn(file.path || section.path || '') : undefined
      const highlight = useCodeHighlighterFn ? useCodeHighlighterFn(lang) : null
      const oldText = section.oldText || '', newText = section.newText || ''
      const tokens = React.useMemo(() => {
        if (!highlight) return null
        try {
          const oldLines = highlight(oldText)
          const newLines = highlight(newText)
          return { oldLines, newLines }
        } catch { return null }
      }, [highlight, oldText, newText])
      const tokensFor = (row) => {
        if (!tokens || row.kind === 'hunk' || row.kind === 'meta') return null
        const list = row.kind === 'removed' ? tokens.oldLines : tokens.newLines
        const index = row.kind === 'removed' ? row.oldIndex : row.newIndex
        const line = Array.isArray(list) ? list[index] : null
        if (!Array.isArray(line) || !line.length || line.map((token) => token && token.text).join('') !== row.text) return null
        return line
      }
      return React.createElement('div', { className: 'dsh-rw-commit-diff', role: 'region', 'aria-label': tr('changes.commitDiff') + ' · ' + (file.path || section.path || ''), tabIndex: 0, 'data-rw-commit-diff': file.path || section.path || '' },
        section.rows.map((row, index) => {
          const lineTokens = tokensFor(row)
          const body = lineTokens
            ? lineTokens.map((token, i) => React.createElement('span', { key: i, style: token.style || undefined, 'data-rw-commit-token': '' }, token.text))
            : (row.text || ' ')
          return React.createElement('div', { key: index, className: 'dsh-rw-git-diff-line', 'data-rw-diff-kind': row.kind, 'data-rw-commit-diff-kind': row.kind },
            row.kind === 'hunk' || row.kind === 'meta' ? null : React.createElement('span', { className: 'dsh-rw-git-line-number', 'aria-hidden': true }, String(row.newLine ?? row.oldLine ?? '')),
            React.createElement('span', {}, body))
        }))
    }

    /** Details for the history row the reader picked: metadata, parent
     *  navigation and one coloured diff per changed file (bounded to 1200
     *  rows; against the first parent for a merge — the boundary the server
     *  computes). */
    function renderCommitDetail({ state, tr, onSelectHash, onRetry }) {
      if (!state) return null
      if (state.error) return React.createElement('div', { role: 'alert', className: 'dsh-rw-git-message', style: { color: T.danger }, 'data-rw-commit-error': '' }, state.error,
        React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: onRetry }, tr('project.retry')))
      if (!state.data) return React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.commitLoading'))
      const data = state.data
      const commit = data.commit || {}
      const diffs = commitFileDiffs(data)
      let remaining = 1200
      let totalRows = 0
      const cards = diffs.map((file) => {
        const rows = file.section?.rows || []
        totalRows += rows.length
        const shownSection = file.section ? { ...file.section, rows: rows.slice(0, Math.max(0, remaining)) } : null
        remaining -= shownSection ? shownSection.rows.length : 0
        const added = rows.filter((row) => row.kind === 'added').length
        const removed = rows.filter((row) => row.kind === 'removed').length
        const status = String(file.status || '').toUpperCase()
        const tone = status === 'A' ? T.ok : status === 'D' ? T.danger : status === 'R' || status === 'C' ? T.warn : T.muted
        const label = file.previousPath ? file.previousPath + ' → ' + file.path : file.path
        return React.createElement('div', { key: (file.previousPath || '') + '→' + file.path, className: 'dsh-rw-commit-file', 'data-rw-commit-file': file.path },
          React.createElement('div', { className: 'dsh-rw-commit-file-head' },
            React.createElement('span', { className: 'dsh-rw-commit-file-status', style: { color: tone } }, status || '?'),
            React.createElement('span', { className: 'dsh-rw-commit-file-path', title: label }, label),
            React.createElement('span', { className: 'dsh-rw-commit-file-stat' },
              React.createElement('span', { style: { color: T.ok } }, '+' + added), ' ', React.createElement('span', { style: { color: T.danger } }, '−' + removed))),
          shownSection && shownSection.rows.length
            ? React.createElement(CommitFileDiff, { file: { ...file, section: shownSection }, tr })
            : file.section && rows.length ? null
              : React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, file.section?.binary ? tr('changes.binary') : tr('changes.noDiff')))
      })
      const body = String(commit.message || '').split('\n').slice(1).join('\n').trim()
      return React.createElement('div', { 'data-rw-commit-detail': commit.hashFull || state.hash, style: { borderTop: '1px solid ' + T.border, padding: '8px 10px', minWidth: 0 } },
        React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6 } },
          React.createElement('strong', { title: commit.hashFull, style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 } }, commit.hash || state.hash),
          React.createElement('span', { style: { fontSize: 11, color: T.muted } }, commit.author || '', commit.date ? ' · ' + commitTimeText(commit.date) : ''),
          commit.refs?.length ? React.createElement('span', { style: { fontSize: 10, color: T.ok } }, commit.refs.join(', ')) : null),
        React.createElement('div', { style: { fontSize: 13, marginTop: 4, overflowWrap: 'anywhere' } }, commit.subject || ''),
        body ? React.createElement('pre', { style: { margin: '6px 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11 } }, body) : null,
        commit.parents?.length ? React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 11 } },
          React.createElement('span', { style: { color: T.muted } }, tr('changes.commitParents') + ':'),
          commit.parents.map((parent) => React.createElement('button', { key: parent, type: 'button', className: 'dsh-rw-btn', title: parent, 'data-rw-commit-parent': parent, onClick: () => onSelectHash(parent), style: { ...buttonS, padding: '2px 6px', fontSize: 10, fontFamily: 'ui-monospace, monospace' } }, parent.slice(0, 8)))) : null,
        data.firstParentDiff ? React.createElement('div', { style: { fontSize: 11, color: T.warn, marginTop: 4 } }, tr('changes.commitFirstParent')) : null,
        React.createElement('div', { style: { fontSize: 11, color: T.muted, marginTop: 8 } }, tr('changes.commitFiles') + ' · ' + diffs.length),
        diffs.length ? React.createElement('div', { style: { marginTop: 2 } }, cards)
          : React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.commitNoFiles')),
        totalRows > 1200 || data.truncated ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message', style: { color: T.warn } }, tr('changes.commitTruncated')) : null)
    }
    const gitFilesForMode = (files, staged) => (files || []).filter(file => staged
      ? file.indexStatus !== ' ' && file.indexStatus !== '?' && file.indexStatus !== '!'
      : file.untracked || file.worktreeStatus !== ' ' && file.worktreeStatus !== '!')

    const studioText = (zh, en) => ACTIVE_LANG === 'zh' ? zh : en
    // Issue #580: compiler diagnostics name their file either relative to the
    // workspace (the common case) or absolutely (GCC/MSVC do this for files
    // outside the build dir). Prepending the workspace to an absolute path
    // produced /srv/app/srv/app/x.c and the editor opened a 404, so only a
    // relative path is joined onto the workspace.
    function studioDiagnosticPath(workspace, path) {
      const rawBase = String(workspace || '')
      const base = /^\/+$/.test(rawBase)
        ? '/'
        : /^[A-Za-z]:[\\/]+$/.test(rawBase)
          ? rawBase.slice(0, 2) + '\\'
          : rawBase.replace(/[\\/]+$/, '')
      const target = String(path || '')
      if (!base || !target) return target
      // POSIX-absolute, drive-absolute or UNC: the diagnostic already names the
      // file the way the remote shell sees it.
      if (/^(?:[\\/]|[A-Za-z]:[\\/]|[A-Za-z]:$)/.test(target)) return target
      if (target === base || target.startsWith(base + '/') || target.startsWith(base + '\\')) return target
      if (base === '/' || /^[A-Za-z]:\\$/.test(base)) return base + target
      return base + (base.includes('\\') ? '\\' : '/') + target
    }
    const studioTargets = new Map()
    let studioNavigation = 0
    // Git/SVN and Studio share the native changes tab. Clear the navigation
    // target before a fresh mount and notify an already-mounted tab as well.
    function openWorkspaceChanges(sessionId, openTab) {
      const controller = SIDEBAR_RIGHT
      const mounted = controller?.mounted?.getSnapshot?.()
      if (!sessionId || (mounted != null && mounted !== sessionId)) return
      if (!openTab && !controller?.openTabIn && !(mounted === sessionId && controller?.openTab)) return
      studioTargets.delete(sessionId)
      if (openTab) openTab()
      else if (controller.openTabIn) controller.openTabIn(sessionId, NATIVE_CHANGES)
      else controller.openTab(NATIVE_CHANGES)
      window.dispatchEvent?.(new CustomEvent('rw-studio-open', { detail: sessionId }))
    }
    function openStudio(sessionId, target) {
      const controller = SIDEBAR_RIGHT
      const previous = studioTargets.get(sessionId)
      studioTargets.set(sessionId, { ...target, sessionId, navigation: ++studioNavigation })
      const tabId = controller?.openTabIn?.(sessionId, NATIVE_CHANGES)
      // New hosts publish the on-screen session before its sidebar store
      // accepts tabs. Older controllers may return void even on success.
      if (tabId === undefined && controller?.tabsIn?.(sessionId)?.every(tab => tab.kind !== NATIVE_CHANGES)) {
        if (previous) studioTargets.set(sessionId, previous)
        else studioTargets.delete(sessionId)
        return false
      }
      if (studioTargets.size > 64) studioTargets.delete(studioTargets.keys().next().value)
      // A delayed explorer preference must not replace a user's explicit tab.
      autoOpenedNative.add(sessionId)
      window.dispatchEvent?.(new CustomEvent('rw-studio-open', { detail: sessionId }))
      return true
    }

    let cancelStudioResume
    function resumeStudioJob(saved, tab = 'jobs', stepId) {
      const { sessionId, jobId, scope, workspaceId, targetRevision, at } = saved
      const controller = SIDEBAR_RIGHT
      const mounted = controller.mounted
      const before = mounted?.getSnapshot?.()
      const cwd = sessionCwdFor(sessionId)
      cancelStudioResume?.()
      UI_WORKSPACE.openSession(sessionId)
      // The host cannot place a tab until this session owns a sidebar store.
      // A later navigation supersedes this request, even if the old id returns.
      let retry, arrived = false
      const cancel = () => {
        unsubscribe?.()
        window.clearTimeout(timeout)
        window.clearTimeout(retry)
        if (cancelStudioResume === cancel) cancelStudioResume = null
      }
      const reveal = () => {
        if (cancelStudioResume !== cancel) return
        const current = mounted?.getSnapshot?.()
        if (mounted?.getSnapshot && current !== sessionId) {
          if (arrived || (current && current !== before)) cancel()
          return
        }
        arrived = true
        if (controller !== SIDEBAR_RIGHT || cwd !== sessionCwdFor(sessionId)) return cancel()
        const opened = openStudio(sessionId, { tab, jobId, scope, workspaceId, targetRevision, at,
          ...(saved.runId ? { runId: saved.runId, stepId } : {}) })
        if (opened) return cancel()
        // Store adoption does not publish another mounted notification.
        window.clearTimeout(retry)
        retry = window.setTimeout(reveal, 80)
      }
      const unsubscribe = mounted?.subscribe?.(reveal)
      const timeout = window.setTimeout(cancel, 15000)
      cancelStudioResume = cancel
      reveal()
    }

    async function studioCall(sessionId, scope, op, params = {}, signal) {
      const res = await fetch(apiPath('/dsh-remote/studio'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DSH-Studio': '2' },
        body: JSON.stringify({ ...params, sessionId, scope, op }), signal,
      })
      const body = await res.json()
      if (!res.ok || !body.ok) {
        const error = new Error(body.error || 'HTTP ' + res.status)
        error.httpStatus = res.status
        // The index can refuse a CTest job before dispatch. Other 503s
        // (including a lost response) must still resolve the original job.
        if (body.ok === false && body.replan === true &&
            (res.status === 409 || (res.status === 503 && op === 'ctestStart'))) error.replan = true
        throw error
      }
      return body
    }

    function studioPreviewArgs(port) {
      const container = port.scope === 'container-published' || port.scope === 'host-network'
      return { autoListen: true, targetPort: port.targetPort, ...(container ? { containerPort: port.port } : {}) }
    }

    function studioJobView(job, policy, t = studioText) {
      const docker = !!(job.container || job.containerId)
      const service = job.kind === 'service'
      const pending = ['running', 'starting', 'stopping'].includes(job.status)

      const denied = docker && policy !== 'danger-full-access'
      const legacy = docker && service && (!job.containerId || job.containerControl !== 'stdin-v1')
      const managed = !service || (job.owned === true && !legacy)
      const target = docker ? ['Docker', job.container, job.containerId?.slice(0, 12), job.directory].filter(Boolean).join(' · ') : 'SSH'
      const unconfirmed = t('退出未确认，请检查远端进程。', 'Exit unconfirmed. Check the remote process.')
      const clientOnly = t('只会停止 Docker 客户端，容器内进程可能仍在运行。', 'Only the Docker client is stopped. Container processes may still be running.')
      const clientExited = t('Docker 客户端已退出，容器内进程可能仍在运行。', 'Docker client exited. Container processes may still be running.')
      const reason = job.error || (job.status === 'unknown' ? unconfirmed
        : job.exitConfirmed === false ? (docker && !service ? clientExited : unconfirmed)
        : denied ? t('管理容器需要完全访问权限。', 'Container controls require full access.')
        : legacy ? t('旧服务缺少停止控制信息，请在容器内检查。', 'Legacy service has no shutdown control. Check the container.')
        : !managed ? t('此服务不由当前工作区管理。', 'This workspace does not manage this service.')
        : docker && !service && pending && job.containerControl !== 'stdin-v1' ? clientOnly : job.warning)
      return {
        target, reason,
        status: job.status === 'stopping' ? t('已请求停止，等待退出', 'Stop requested, waiting for exit')
          : job.ctest ? ctestVerdict({ job, tests: job.tests }, t)
          : job.exitConfirmed === true ? job.status + t(' · 已确认进程组退出', ' · process group exit confirmed') : job.status,
        canStop: !denied && managed && ['running', 'starting'].includes(job.status),

      }
    }

    function ctestSummary(result, t = studioText) {
      const { job, tests, current } = result
      if (!job) return { state: 'empty', text: t('本会话还没有 CTest 验收记录', 'No CTest check in this session yet') }
      if (['starting', 'running', 'stopping'].includes(job.status)) {
        return { state: 'running', text: job.status === 'stopping' ? t('正在请求停止', 'Stop requested') : t('正在运行项目检查', 'Running the project check') }
      }
      if (job.status === 'unknown' || job.exitConfirmed === false) return { state: 'uncertain', text: t('任务结果未知，请核实原任务', 'Outcome unknown. Check the original job') }
      if (job.status === 'cancelled') return { state: 'cancelled', text: t('检查已取消', 'Check cancelled') }
      if (job.status === 'timed-out') return { state: 'failed', text: t('检查超时', 'Check timed out') }
      if (job.status !== 'succeeded' || job.exitCode !== 0 || tests?.failed > 0) return { state: 'failed', text: t('构建或测试未通过', 'Build or tests failed') }
      if (!Number.isSafeInteger(tests?.total) || tests.total < 1 || tests.passed !== tests.total || tests.skipped !== 0 || tests.failed !== 0) {
        return { state: 'incomplete', text: t('检查不完整，请查看报告或日志', 'Incomplete check. Review the report or log') }
      }
      if (current === false) return { state: 'stale', text: t('上次通过后项目输入已变更，需复验', 'Files or tools changed after the last pass. Recheck') }
      if (current !== true) return { state: 'unverified', text: t('上次通过，当前文件未核实', 'Last run passed. Current files unverified') }
      return { state: 'passed', text: t('本次核对的文件与通过测试的副本一致', 'Files matched the tested copy at review time') }
    }

    function ctestVerdict(result, t = studioText) {
      return ctestSummary(result, t).text
    }

    // Only concrete links from the task history, CTest review and explorer
    // can reach these views. Activity has no generic command or tool picker.
    function RemoteStudio(props) {
      const { tab, checkout, jobId, stepId, runId } = props.initial
      const linked = (tab === 'trees' && checkout) || (tab === 'jobs' && jobId) || (tab === 'flow' && stepId && runId)
      const [back, setBack] = React.useState(false)
      if (!linked || back) return React.createElement(ActivityView, props)
      return React.createElement(StudioRecord, { ...props, close: () => setBack(true) })
    }

    // Stop controls refer only to an already observed job or schedule. The
    // original target and policy must still match when the user confirms.
    async function stopObservedRun(info, op, id, signal) {
      const live = await studioCall(info.sessionId, null, 'info', {}, signal)
      if (signal.aborted) return
      if (!['sessionId','scope','workspaceId','targetRevision','policy'].every(k => live[k] === info[k])) {
        throw new Error(taskError(409))
      }
      await studioCall(info.sessionId, info.scope, op, { id, confirmed: true }, signal)
    }

    function StudioRecord({ sessionId, initial, close, openFile, visible }) {
      const h = React.createElement, t = studioText
      const browsing = useExplorerCheckout(sessionId)
      const { tab, checkout: treeFocus } = initial
      const resumeId = tab === 'flow' ? initial.stepId : initial.jobId
      const [candidate, setCandidate] = React.useState('')
      const [info, setInfo] = React.useState(null)
      const [view, setView] = React.useState({})
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [pending, setPending] = React.useState(null)
      const [log, setLog] = React.useState('')
      const [message, setMessage] = React.useState('')
      const logRef = React.useRef(null)
      const [skippedBytes, setSkippedBytes] = React.useState(0)
      const logPane = React.useRef(null)
      const followLog = React.useRef(true)
      React.useEffect(() => {
        const pane = logPane.current
        if (pane && followLog.current) pane.scrollTop = pane.scrollHeight
      }, [log])
      const request = React.useRef(0)
      const stopRequest = React.useRef(null)
      const scope = info?.scope
      const row = (...children) => h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } }, ...children)
      const stack = (...children) => h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 10 } }, ...children)
      const note = text => h('div', { style: { color: T.secondary, fontSize: 12, lineHeight: 1.65, overflowWrap: 'anywhere' } }, text)
      const warning = text => text && h('div', { role: 'status', style: { display: 'flex', alignItems: 'baseline', gap: 6, color: T.caution, fontSize: 12, overflowWrap: 'anywhere' } }, uiGlyph('alert', 13), text)
      const code = (text, attrs) => h('pre', { ...attrs, style: { padding: 12, margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: T.subtle, borderRadius: 7, maxHeight: 340, overflow: 'auto', font: '12px/1.65 ' + FONT_MONO } }, text)
      const button = (label, onClick, accent, disabled, attrs) => h('button', {
        ...attrs, type: 'button', className: accent ? 'dsh-rw-btn dsh-rw-primary' : 'dsh-rw-btn', disabled: !!disabled || busy, onClick,
        style: { ...(accent ? primaryBtnS : { ...buttonS, background: T.subtle, borderColor: 'transparent' }), fontSize: 12, padding: '6px 11px', overflowWrap: 'anywhere' },
      }, label)
      const list = (items, render) => (items || []).map((item, i) => h('div', { key: item.id || i, style: { padding: '10px 0', borderTop: '1px solid ' + T.border } }, render(item, i)))
      const call = (op, data, signal) => studioCall(sessionId, scope, op, data, signal)
      const jump = (path, line) => openFile(studioDiagnosticPath(info && info.workspace, path), line)
      const showLog = (id) => {
        setLog('')
        setSkippedBytes(0)
        followLog.current = true
        logRef.current = { id, offset: 0, decoder: new TextDecoder() }
      }
      const invoke = async (op, data = {}) => {
        if (op === 'cancel' && stopRequest.current) return
        const n = ++request.current
        if (op === 'info' && resumeId) {
          // Stop the previous log stream before checking a possibly changed target.
          logRef.current = null
          setLog(''); setView({}); setInfo(null)
        }
        setBusy(true); setError(''); setMessage(''); setPending(null)
        try {
          if (treeFocus && op !== 'info' && explorerCheckoutOf(sessionId) !== treeFocus) return
          if (op === 'cancel') {
            // Stop only this job, never the current run of a recurring workflow.
            if (tab !== 'jobs' || data.id !== resumeId || !view.resumed || !studioJobView(view.resumed, info.policy).canStop) return
            const controller = new AbortController()
            stopRequest.current = controller
            try { await stopObservedRun(info, op, data.id, controller.signal) }
            finally { stopRequest.current = null }
            if (n === request.current) await invoke('info')
            return
          }
          let result = await call(op, data)
          if (n !== request.current) return
          if (op === 'info') {
            if (resumeId) {
              if (result.sessionId !== sessionId || initial.sessionId !== sessionId ||
                  !initial.scope || result.scope !== initial.scope ||
                  (initial.workspaceId && initial.workspaceId !== result.workspaceId) ||
                  (initial.targetRevision && initial.targetRevision !== result.targetRevision)) {
                throw new Error(t('会话或执行位置已变化，无法读取原任务。', 'Session or target changed. Original task unavailable.'))
              }
              if (initial.tab === 'flow') {
                // The latest schedule may now point at a different run.
                showLog(resumeId)
              } else {
                // Never replay the command. Look up the exact id, even if the job
                // has aged out of the recent 100 returned by the jobs endpoint.
                const saved = await studioCall(sessionId, result.scope, 'log', { id: resumeId, metadataOnly: true,
                  ...(initial.runId ? { runId: initial.runId } : {}) })
                if (n !== request.current) return
                if (saved.id !== resumeId || saved.kind === 'service' || saved.container || saved.containerId) {
                  throw new Error(t('原 SSH 任务不可用。', 'Original SSH task unavailable.'))
                }
                setView({ resumed: saved })
                showLog(saved.id)
              }
            }
            setInfo(result)
            return
          }
          if (op === 'treeCandidates' || op === 'treeReview' || op === 'treeTasks') {
            if (op !== 'treeReview') setCandidate('')
            setView(old => ({ trees: old.trees, ...result }))
            return
          }
          if (result.task?.planId && ['treeRefresh', 'treeTail', 'treeDownload', 'treeCancel'].includes(op)) {
            const task = result.task
            if (op === 'treeDownload') {
              const artifact = task.artifact
              if (typeof artifact?.bytes !== 'string') throw new Error(t('产物当前不可用', 'Artifact unavailable'))
              const a = document.createElement('a')
              a.download = artifact.path.split('/').pop()
              a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(artifact.bytes), c => c.charCodeAt(0))]))
              a.click()
              setTimeout(() => URL.revokeObjectURL(a.href), 10000)
              delete artifact.bytes
            }
            setView(old => ({ ...old, task }))
            return
          }
          if (['treeOpen', 'treeResume', 'treeRelink'].includes(op)) {
            setMessage(result.sessionId || result.ref)
            result = await call('trees')
          }
          if (n === request.current) { setView(result); setCandidate('') }
        } catch (e) {
          if (n === request.current) {
            logRef.current = null
            setLog(''); setView({}); setError(e.message)
          }
        } finally { if (n === request.current) setBusy(false) }
      }
      const action = (label, op, data = {}, ask = false, disabled = false, attrs) => button(label, () => {
        if (ask) setPending({ label, op, data })
        else invoke(op, data)
      }, false, disabled, attrs)
      React.useEffect(() => {
        invoke('info')
        return () => { request.current++; stopRequest.current?.abort() }
      }, [sessionId])
      React.useEffect(() => {
        if (!scope) return
        if (initial.tab === 'trees' && info.policy === 'danger-full-access') invoke('trees')
      }, [scope])
      React.useEffect(() => {
        if (!scope || visible === false || busy || pending) return
        let stopped = false, running = false
        const abort = new AbortController()
        const tick = async () => {
          if (running || stopped || document.hidden) return
          running = true
          try {
            const tail = logRef.current
            if (tail) {
              const op = tab === 'flow' ? 'taskStepLog' : 'log'
              const reply = await call(op, { id: tail.id, offset: tail.offset, tail: true,
                ...(resumeId && initial.runId ? { runId: initial.runId } : {}) }, abort.signal)
              if (stopped || tail !== logRef.current) return
              if (reply.id !== resumeId) throw new Error(t('任务编号已变化', 'Task id changed'))
              setView({ resumed: reply })
              const text = tail.decoder.decode(Uint8Array.from(atob(reply.chunk), c => c.charCodeAt(0)), { stream: true })
              tail.offset = reply.offset
              if (reply.skippedBytes) setSkippedBytes(count => count + reply.skippedBytes)
              if (text) setLog(old => (old + text).slice(-120000).replace(/^[\udc00-\udfff]/, ''))
              if (!reply.chunk && !['starting','running','stopping'].includes(reply.status)) {
                logRef.current = null
                setLog(old => old + tail.decoder.decode() + '\n[' + reply.status + (reply.truncated ? ' · 8 MiB limit' : '') + ']')
              }
            }
            if (tab === 'trees' && info.policy === 'danger-full-access') {
              const result = await call('trees', {}, abort.signal)
              if (!stopped) { setError(''); setView(old => ({ ...old, ...result })) }
            }
          } catch (e) {
            if (!stopped) {
              logRef.current = null; setLog(''); setView({})
              setError(resumeId && initial.runId ? taskError(e.httpStatus) : e.message)
            }
          } finally { running = false }
        }
        if (resumeId) tick()
        const timer = setInterval(tick, 2500)
        return () => { stopped = true; abort.abort(); clearInterval(timer) }
      }, [scope, visible, busy, pending, tab, resumeId])
      const lastHeartbeat = job => job?.heartbeat && note(t('最近心跳 ', 'Last heartbeat ') + new Date(job.heartbeat * 1000).toLocaleString())
      const reviewCheck = job => job.ctest && button(t('核对测试结果', 'Review check'),
        () => openStudio(sessionId, { tab: 'review', jobId: job.id, scope: info.scope,
          ...(resumeId && initial.runId && job.id === initial.jobId ? { runId: initial.runId } : {}),
          workspaceId: info.workspaceId, targetRevision: info.targetRevision }))
      const resumeTask = job => stack(
        note(initial.tab === 'flow' ? t('流水线 ', 'Workflow ') + initial.runId.slice(0, 8) + t(' · 步骤 ', ' · Step ') + resumeId : 'SSH · ' + resumeId),
        job && !error && row(h('strong', {}, job.label), note(studioJobView(job, info.policy).status),
          job.exitCode != null && note('exit ' + job.exitCode)),
        lastHeartbeat(job) || (initial.at && note((initial.runId ? t('创建于 ', 'Created ') : t('本地记录于 ', 'Saved locally ')) + new Date(initial.at).toLocaleString())),
        (error || job?.status === 'unknown') && warning(t('当前结果未知，请先核实原任务。不会重复提交。', 'Outcome unknown. Check the original task without resubmitting.')),
        row(button(t('核实原任务', 'Check original task'), () => invoke('info')),
          initial.tab !== 'flow' && job && !error && reviewCheck(job),
          tab === 'jobs' && job && !error && studioJobView(job, info.policy).canStop &&
            action(t('停止任务', 'Stop task'), 'cancel', { id: resumeId }, true)))
      const taskHistory = tree => {
        const name = tree.name
        const history = view.history?.name === name && view.history
        const page = offset => ({ name, offset })
        return stack(row(action(t('找回 SSH 任务', 'Find SSH tasks'), 'treeTasks', page(0), false, false, { 'data-rw-task-tree': name })),
          history && stack(note(t('本地回执，状态可能已变化。刷新、日志、下载和取消会连接远端。', 'Local receipts may be stale. Refresh, logs, download and cancel contact the host.')),
            !history.total && note(t('当前目标和目录没有本地后台任务记录。', 'No local background tasks for this target and path.')),
            list(history.tasks, saved => {
              const planId = saved.planId
              const args = { name, planId }
              const live = view.task?.name === name && view.task.planId === planId && view.task
              const item = live || saved
              return stack(row(h('strong', {}, saved.recipeId || 'SSH'), note(item.status),
                item.exitCode != null && note('exit ' + item.exitCode)),
                note(planId), note(t('创建于 ', 'Created ') + new Date(saved.createdAt).toLocaleString()),
                note((live ? t('远端查询 ', 'Checked remotely ') : t('本地观测 ', 'Last observed ')) +
                  (item.observedAt ? new Date(item.observedAt).toLocaleString() : t('时间未知', 'time unknown'))),
                item.status === 'UNCONFIRMED' && warning(t('结果未知，请先刷新，避免重复执行。', 'Outcome unknown. Refresh before considering another run.')),
                item.receiptStale && warning(t('本地回执更新失败', 'Could not update local receipt')),
                row(action(t('刷新状态', 'Refresh status'), 'treeRefresh', args),
                  action(t('查看日志', 'View log'), 'treeTail', args),
                  ['RUNNING','UNCONFIRMED'].includes(item.status) &&
                    action(t('取消远程任务', 'Cancel remote task'), 'treeCancel', args, true)),
                item.tail != null && code(item.tail || '—'),
                item.artifact && stack(note(item.artifact.path),
                  item.artifact.available ? row(action(t('下载当前产物', 'Download current artifact'), 'treeDownload', args))
                    : warning(t('产物不可用或超过 1 MiB', 'Artifact unavailable or exceeds 1 MiB'))))
            }),
            row(history.offset > 0 && action(t('上一页', 'Previous'), 'treeTasks', page(history.offset - 10)),
              history.offset + history.tasks.length < history.total && action(t('下一页', 'Next'), 'treeTasks', page(history.offset + 10)))))
      }
      const movedCheckout = treeFocus && treeFocus !== browsing
      const reviewTrees = view.trees?.filter(tree => tree.path === treeFocus && !movedCheckout && info?.policy === 'danger-full-access')
      const reviewTree = () => stack(
        h('strong', { 'data-rw-review-tree': treeFocus }, t('所选工作树 ', 'Selected worktree ') + treeFocus),
        movedCheckout ? warning(t('浏览目录已变化，请从文件树重新选择。', 'The browsing directory changed. Select the worktree again in the explorer.'))
        : info.policy !== 'danger-full-access'
          ? warning(t('管理工作树会话需要完全访问权限。', 'Managing worktree sessions requires full access.'))
          : reviewTrees && !reviewTrees.length
            ? warning(t('此工作树未列在当前会话下。请从原父会话查看，或在「添加工作区 → 远程」选择这个目录。', 'This worktree is not listed for this session. Open its parent session or select this directory in Add workspace → Remote.'))
            : note(t('新会话按宿主规则单独授权，不会重发任务。', 'A new session gets its own permissions and does not replay tasks.')),
        !movedCheckout && info.policy === 'danger-full-access' && row(action(t('刷新', 'Refresh'), 'trees')),
        list(reviewTrees, tree => stack(h('strong', {}, tree.ref),
          tree.changed && warning(t('工作树已变更或无法读取，请检查后刷新。', 'Worktree changed or unreadable. Check it and refresh.')),
          tree.reason === 'binding' && warning(t('原会话的主机、目录或授权已变化。', 'Original session target or access changed.')),
          tree.reason === 'inactive' && warning(t('原会话未加载，可尝试恢复或关联已打开的会话。', 'Original session inactive. Restore it or link an open session.')),
          !tree.changed && taskHistory(tree),
          !tree.changed && !tree.sessionId && stack(
            row(action(t('查找匹配会话', 'Find matching sessions'), 'treeCandidates', { name: tree.name })),
            view.choices?.name === tree.name && (view.choices.ids.length
              ? row(...view.choices.ids.map(id => button(id, () => {
                setCandidate(id); setPending(null)
              }, candidate === id, false, { key: id, 'data-rw-candidate': id })))
              : note(t('没有匹配的已打开会话。', 'No matching open sessions.'))),
            candidate && action(t('核对绑定', 'Review binding'), 'treeReview', { name: tree.name, candidate }),
            view.repair?.name === tree.name && view.repair.candidate === candidate && stack(
              note([view.repair.user + '@' + view.repair.host + ':' + view.repair.port, view.repair.path, view.repair.ref].join(' · ')),
              note(t('原绑定指纹 ', 'Previous binding ') + (view.repair.previous?.slice(0, 12) || '—') + ' → ' +
                view.repair.candidate + ' · ' + view.repair.childPolicy),
              note(t('只更新会话关联，不重发任务。', 'Update the session link without replaying tasks.')),
              action(t('确认重新关联', 'Confirm relink'), 'treeRelink', { token: view.repair.token }, true))),
          tree.sessionId && note(tree.sessionId + ' · ' + (tree.status || '—')), code(tree.changes || tree.commits || '—'),
          row(tree.resumeScope && action(t('恢复原会话', 'Restore session'), 'treeResume', { name: tree.name, childScope: tree.resumeScope }, true),
            action(t('新开会话', 'New session'), 'treeOpen', { name: tree.name, prompt: '' }, true, tree.changed)))))
      const title = treeFocus ? t('工作树会话', 'Worktree session') : tab === 'flow' ? t('步骤日志', 'Step log') : t('任务日志', 'Task log')
      return h('section', { 'data-rw-studio': tab, style: { height: '100%', overflow: 'auto', boxSizing: 'border-box',
        '--rw-work-accent': T.accent,
        fontSize: 13, lineHeight: 1.55, padding: '16px 18px', color: T.label, overflowWrap: 'anywhere' } }, stack(
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('strong', { style: { flex: 1, fontSize: 16 } }, title), busy && note(t('处理中…', 'Working…')),
          h('button', { type: 'button', 'data-rw-activity-back': '', className: 'dsh-rw-btn', onClick: close, disabled: busy,
            'aria-label': t('← AI 工作记录', '← AI activity') }, uiGlyph('arrowLeft', 14), t('AI 工作记录', 'AI activity'))),
        info && (() => {
          const wd = info.workspaceDescriptor
          const source = wd?.source.root || info.workspace
          const machine = wd?.source.machineRef || info.host
          const drift = browsing && browsing !== source
          const runtimeLabel = wd ? (wd.runtime.kind === 'docker' ? `Docker · ${wd.runtime.name || wd.runtime.instanceId.slice(0, 12)}` : wd.runtime.kind.toUpperCase()) : 'SSH'
          const networkLabel = wd ? wd.network.kind : 'ssh-host'
          const policyLabel = wd ? wd.authLease.policy : info.policy
          return h('div', {
            'data-rw-target-bar': 'true',
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '5px 14px', padding: '11px 13px', background: T.subtle, borderRadius: 8, fontSize: 12, color: T.secondary },
          },
            drift && h('div', { style: { flexBasis: '100%', color: T.caution } },
              uiGlyph('alert', 14), t('浏览目录 ', 'Browsing '), h('code', {}, browsing)),
            h('div', { style: { flexBasis: '100%' } }, uiGlyph('server', 14), drift ? t('Agent 工作区 ', 'Agent workspace ') : t('工作区 ', 'Workspace '),
              h('strong', { style: { color: T.label } }, machine), ' · ', h('code', { style: { color: T.label } }, source)),
            h('div', { style: { color: T.accent, fontWeight: 600 } }, runtimeLabel, wd?.runtime.cwd && wd.runtime.cwd !== source ? h('code', {}, ' · ', wd.runtime.cwd) : null),
            h('div', {}, t('网络 ', 'Network '), networkLabel),
            h('div', {}, t('权限 ', 'Policy '), policyLabel))
        })(),
        error && h('div', { role: 'alert', style: { color: T.negative } }, error),
        message && h('div', { role: 'status', style: { color: T.positive } }, message),
        pending ? stack(h('strong', {}, t('请核对后确认', 'Review before confirming') + ' · ' + pending.label),
          tab === 'trees' && treeFocus && (movedCheckout
            ? warning(t('浏览目录已变化，请取消后重新选择。', 'The browsing directory changed. Cancel and select the worktree again.'))
            : note(t('所选工作树 ', 'Selected worktree ') + treeFocus)),
          pending.op === 'cancel' && note([view.resumed?.label, resumeId].filter(Boolean).join(' · ')),
          pending.data.planId && note(pending.data.planId),
          row(button(t('取消', 'Cancel'), () => setPending(null)),
            button(t('确认执行', 'Confirm'), () => {
              if (tab === 'trees' && treeFocus && explorerCheckoutOf(sessionId) !== treeFocus) return
              return invoke(pending.op, { ...pending.data, confirmed: true })
            }, true, movedCheckout)))
          : resumeId ? resumeTask(view.resumed) : info && reviewTree(),
        !pending && log && skippedBytes > 0 && note(t(
          '正在显示最新日志，已跳过 ' + skippedBytes + ' 字节。', 'Showing the latest log. Skipped ' + skippedBytes + ' bytes.')),
        !pending && log && stack(code(log, {
          ref: logPane,
          onScroll: e => {
            const pane = e.currentTarget
            followLog.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8
          },
        }), list(log.split('\n').map(line => /^(?:\.\/)?([^:\s]+):(\d+):\d+: (?:fatal )?(?:error|warning)/.exec(line)).filter(Boolean).slice(0,30),
          m => button(m[0], () => jump(m[1], Number(m[2])))))))
    }

    // Existing workers and schedules can outlive a browser or predate task
    // history. Offer only a scoped stop in the live preview of this session.
    function ActiveRuns({ sessionId, visible, latestTurn }) {
      const h = React.createElement, t = studioText
      const [snapshot, setSnapshot] = React.useState(null)
      const [pending, setPending] = React.useState(null)
      const [message, setMessage] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [revision, refresh] = React.useState(0)
      const stopping = React.useRef(null)
      React.useEffect(() => {
        if (!visible || busy || pending) return
        const controller = new AbortController()
        const { signal } = controller
        let timer, loading = false
        const failed = t('运行状态读取失败', 'Could not load running tasks')
        const load = async () => {
          if (signal.aborted || loading) return
          clearTimeout(timer)
          loading = true
          let delay = 30000
          try {
            if (document.hidden) return
            const info = await studioCall(sessionId, null, 'info', {}, signal)
            if (info.sessionId !== sessionId || !info.scope) throw new Error()
            const read = op => studioCall(sessionId, info.scope, op, {}, signal)
            const [jobs, flows] = await Promise.allSettled([read('jobs'), read('flows')])
            if (signal.aborted) return
            const rows = []
            for (const job of jobs.value?.jobs || []) {
              if (!job.id || !['starting','running','stopping'].includes(job.status)) continue
              const details = studioJobView(job, info.policy)
              rows.push({ id: job.id, op: job.kind === 'service' ? 'serviceStop' : 'cancel',
                name: job.label || (job.ctest ? 'CTest' : 'SSH'), target: details.target, status: details.status,
                warning: details.reason, disabled: !details.canStop })
            }
            for (const flow of flows.value?.flows || []) {
              const unknown = flow.stopUnconfirmed || flow.steps?.some(step => step.status === 'unknown' || step.exitConfirmed === false)
              if (!flow.id || !(flow.next || unknown || flow.targetChanged || ['running','stopping'].includes(flow.state))) continue
              rows.push({ id: flow.id, op: 'stopFlow', name: t('流水线', 'Workflow'), target: info.host,
                status: flow.next ? t('下次运行 ', 'Next run ') + new Date(flow.next).toLocaleString() : taskStatus({ status: flow.state }),
                warning: flow.targetChanged ? t('执行位置或权限已变化。恢复原工作区和权限后可查看步骤。', 'Target or permissions changed. Restore the original workspace and permissions to view steps.')
                  : unknown ? t('进程退出待核实', 'Process exit unconfirmed') : flow.warning,
                disabled: flow.state === 'stopping' })
            }
            const missingJobs = !Array.isArray(jobs.value?.jobs)
            const missingFlows = !Array.isArray(flows.value?.flows)
            const warning = missingJobs && missingFlows ? failed
              : missingJobs ? t('任务列表读取失败', 'Could not load jobs')
              : missingFlows ? t('流水线列表读取失败', 'Could not load workflows') : ''
            setSnapshot({ info, rows, warning })
            if (rows.length) delay = 8000
          } catch {
            if (!signal.aborted) setSnapshot({ rows: [], warning: failed })
          } finally {
            loading = false
            if (!signal.aborted) timer = setTimeout(load, delay)
          }
        }
        void load()
        window.addEventListener?.('focus', load)
        return () => {
          controller.abort()
          clearTimeout(timer)
          window.removeEventListener?.('focus', load)
        }
      }, [sessionId, visible, busy, pending, revision, latestTurn])
      React.useEffect(() => () => { stopping.current?.abort() }, [sessionId])
      const stop = async () => {
        if (!pending || pending.disabled || stopping.current) return
        const controller = new AbortController()
        stopping.current = controller
        const { signal } = controller
        setBusy(true)
        try {
          await stopObservedRun(snapshot.info, pending.op, pending.id, signal)
          if (!signal.aborted) setMessage(t('已请求停止，请核实退出状态。', 'Stop requested. Check the exit status.'))
        } catch (e) {
          if (!signal.aborted) setMessage(e.message)
        } finally {
          stopping.current = null
          if (!signal.aborted) { setSnapshot(null); setPending(null); setBusy(false); refresh(n => n + 1) }
        }
      }
      if (!visible || (!message && !snapshot?.warning && !snapshot?.rows.length)) return null
      const button = (label, onClick, disabled) => h('button', { type: 'button', className: 'dsh-rw-btn',
        style: { ...buttonS, fontSize: 12 }, disabled: busy || disabled, onClick }, label)
      const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }
      return h('div', { 'data-rw-active-runs': '', style: { fontSize: 12, overflowWrap: 'anywhere' } },
        message && h('div', { role: 'status' }, message),
        snapshot?.warning && h('div', { role: 'status', style: row }, snapshot.warning,
          button(t('重试', 'Retry'), () => refresh(n => n + 1), !!pending)),
        snapshot?.rows.map(item => h('div', { key: item.op + ':' + item.id, style: { ...row, padding: '9px 0', borderTop: '1px solid ' + T.rule } },
          h('div', { style: { flex: '1 1 150px' } },
            h('strong', {}, item.name), ' · ', item.id.slice(0, 8),
            h('div', { style: { color: T.secondary } }, item.target, ' · ', item.status),
            item.warning && h('div', { style: { color: T.caution } }, item.warning)),
          item === pending ? h(React.Fragment, {},
            button(t('取消', 'Cancel'), () => setPending(null)),
            button(t('确认停止', 'Confirm stop'), stop))
            : button(item.op === 'stopFlow' ? t('停止和取消定时', 'Stop and unschedule') : t('停止', 'Stop'),
              () => { setMessage(''); setPending(item) }, !!pending || item.disabled))))
    }

    function NativeChanges(props) {
      const info = props.useTabInfo()
      const key = props.sessionId
      const [choice, setChoice] = React.useState(null)
      const remote = !localWorkspaceSession(key)
      const svn = remote && choice?.session === key && choice.svn
      const common = {
        key: JSON.stringify([key, svn]), sessionId: key, svn,
        selectVcs: remote ? value => setChoice({ session: key, svn: value }) : null,
        autoDetect: remote && choice?.session !== key, visible: info.tab.visible,
        openFile: (path, line) => info.tab.actions.openResource(remoteFileAddress(key, path), line ? { params: { line } } : undefined),
      }
      return React.createElement(RemoteGitTab, common)
    }

    function RemoteGitTab(props) {
      const tr = (key, params) => workspaceText(key, props.sessionId, params)
      const key = String(props.sessionId || '')
      const svn = !!props.svn
      const view = svn ? 'svn\0' + key : key
      const initial = gitViewMemory.get(view)
      const [git, setGit] = React.useState({ key, data: null, error: '', busy: false, revision: 0 })
      const [selected, setSelected] = React.useState(initial?.selected || '')
      const [staged, setStaged] = React.useState(initial?.staged || false)
      const [checkout, setCheckout] = React.useState(initial?.checkout || '')
      const [checkouts, setCheckouts] = React.useState(null)
      const [showGraph, setShowGraph] = React.useState(initial?.showGraph || false)
      const [showHistory, setShowHistory] = React.useState(initial?.showHistory || false)
      const graphOpen = showGraph || showHistory
      const [graph, setGraph] = React.useState(null)
      const [commitHash, setCommitHash] = React.useState('')
      const [commitView, setCommitView] = React.useState(null)
      const [commitRefresh, setCommitRefresh] = React.useState(0)
      const [historyError, setHistoryError] = React.useState('')
      const graphSeq = React.useRef(0)
      const [filter, setFilter] = React.useState('')
      const [diff, setDiff] = React.useState(null)
      const identity = React.useRef(key)
      identity.current = key
      const statusRequest = React.useRef({ sequence: 0, controller: null, pending: false })
      const diffRequest = React.useRef({ sequence: 0, controller: null })
      const svnProbedRef = React.useRef('')
      const alive = React.useRef(true)
      const data = git.key === view ? git.data : null
      const files = svn ? data?.files || [] : gitFilesForMode(data?.files, staged)
      const chosen = files.find(file => file.path === selected) || null
      const selectionKey = view + (data?.target || '') + '\0' + (data?.repo || '') + '\0' + (staged ? 'staged' : 'working') + '\0' + selected
      const currentDiff = diff?.key === selectionKey ? diff : null
      const inputRef = React.useRef(null)
      const [studio, setStudio] = React.useState(() => studioTargets.get(key))
      React.useEffect(() => {
        const receive = e => { if (e.detail === key) setStudio(studioTargets.get(key)) }
        window.addEventListener?.('rw-studio-open', receive)
        return () => window.removeEventListener?.('rw-studio-open', receive)
      }, [key])
      const showStudio = !!studio && (!studio.sessionId || studio.sessionId === key) && !localWorkspaceSession(key)
      React.useEffect(() => {
        alive.current = true
        return () => { alive.current = false; statusRequest.current.controller?.abort(); diffRequest.current.controller?.abort() }
      }, [])
      React.useEffect(() => {
        gitViewMemory.set(view, { selected, staged, checkout, showGraph, showHistory })
        while (gitViewMemory.size > 64) gitViewMemory.delete(gitViewMemory.keys().next().value)
      }, [key, selected, staged, checkout, showGraph, showHistory])
      // A status poll must not cancel a slow diff when nothing has changed (#504).
      const statusFingerprint = (value) => {
        if (!value) return ''
        const list = Array.isArray(value.files) ? value.files : []
        return JSON.stringify([value.ok === true, value.available === true, value.reason || '',
          value.target || value.repo || '', value.revision, value.workspace || '', value.branch || '', value.oid || '', value.detached === true, value.truncated === true,
          list.map(file => [file.path, file.indexStatus, file.worktreeStatus, file.previousPath || '', file.indexRevision || ''])])
      }
      const refresh = React.useCallback(async (options) => {
        if (!key) return
        // Background polling revalidates the status without the busy banner;
        // the open diff stays mounted (and keeps its scroll position) while
        // that request is in flight.
        const silent = options?.silent === true
        const request = statusRequest.current
        if (request.pending && request.checkout === checkout) {
          // The refresh button remains enabled during a silent poll. Honor a
          // click or error retry without issuing a second status request.
          if (!silent) request.force = true
          return
        }
        request.controller?.abort()
        const controller = new AbortController(), ticket = ++request.sequence
        request.controller = controller; request.pending = true; request.checkout = checkout; request.force = !silent
        const current = () => alive.current && identity.current === key && request.sequence === ticket && !controller.signal.aborted
        if (!silent) setGit(old => ({ key: view, data: old.key === view ? old.data : null, error: '', busy: true, revision: old.revision }))
        try {
          const stamp = !staged && !currentDiff?.busy && currentDiff?.data?.worktreeStamp
          const diffTicket = diffRequest.current.sequence
          const watch = silent && stamp ? '&path=' + encodeURIComponent(selected) : ''
          const result = await api('GET', withSessionQuery(svn ? '/dsh-remote/svn?action=status' : '/dsh-remote/git?action=status' + watch + (checkout ? '&repoPath=' + encodeURIComponent(checkout) : ''), key), undefined, controller.signal)
          if (!current()) return
          if (!result?.ok) throw new Error(result?.error || tr('changes.failed'))
          if (props.autoDetect && !checkout && ['not-repository', 'git-unavailable'].includes(result.reason)) {
            // Only a conclusive negative can suppress background probes. A refresh
            // joining an in-flight status poll sets request.force too (#704).
            const probeKey = () => {
              const cwd = sessionCwdFor(key), m = mirrorForCwd(cwd, MIRRORS.list)
              return JSON.stringify([key, cwd, m?.alias, m?.host, m?.port, m?.username, m?.remotePath])
            }
            const target = probeKey()
            if (request.force || svnProbedRef.current !== target) {
              const info = await api('GET', withSessionQuery('/dsh-remote/svn?action=info', key), undefined, controller.signal).catch(() => null)
              if (!current()) return
              if (probeKey() !== target) {
                request.pending = false
                return refresh()
              }
              if (info?.available) { props.selectVcs(true); return }
              svnProbedRef.current = info?.ok && ['not-working-copy', 'no-svn', 'no-python', 'unsupported-shell'].includes(info.reason) ? target : ''
            }
          } else svnProbedRef.current = ''
          const fingerprint = statusFingerprint(result)
          const fileChanged = watch && diffRequest.current.sequence === diffTicket &&
            result.worktreeStamp != null && result.worktreeStamp !== stamp
          const force = request.force || fileChanged || (svn && !currentDiff?.busy)
          setGit(old => {
            if (!force && old.key === view && statusFingerprint(old.data) === fingerprint) {
              return old.error || old.busy ? { ...old, error: '', busy: false } : old
            }
            return { key: view, data: result, error: '', busy: false, revision: old.revision + 1 }
          })
        } catch (error) {
          if (current()) setGit(old => ({ ...old, key: view, data: !svn && old.key === view ? old.data : null, busy: false, error: String(error?.message || error) }))
        } finally { if (request.sequence === ticket) request.pending = false }
      }, [view, checkout, selected, staged, currentDiff, props.autoDetect])
      const loadCheckouts = React.useCallback(async (signal) => {
        const result = await api('GET', withSessionQuery('/dsh-remote/git?action=checkouts', key), undefined, signal)
        if (!alive.current || identity.current !== key || signal?.aborted) return
        if (!result?.ok) throw new Error(result?.error || tr('changes.failed'))
        const entries = Array.isArray(result.entries) ? result.entries : []
        setCheckouts(entries)
        setCheckout(current => entries.some((entry) => entry.path === current) ? current : (entries[0]?.path || ''))
      }, [key])
      React.useEffect(() => {
        // In a normal host the keyed wrapper remounts on session changes. Keep
        // the independent guard for embeddings that reuse this component.
        statusRequest.current.controller?.abort(); statusRequest.current.pending = false
        if (showStudio) return
        const checkoutsController = typeof AbortController === 'function' ? new AbortController() : null
        const saved = gitViewMemory.get(view)
        setSelected(saved?.selected || ''); setStaged(saved?.staged || false); setFilter(''); setDiff(null)
        setCheckout(saved?.checkout || ''); setShowGraph(saved?.showGraph || false); setShowHistory(saved?.showHistory || false); setGraph(null)
        if (!svn) void loadCheckouts(checkoutsController?.signal).catch(() => {})
        void refresh()
        return () => {
          checkoutsController?.abort()
          statusRequest.current.sequence++; statusRequest.current.controller?.abort(); statusRequest.current.pending = false
        }
      }, [view, showStudio])
      React.useEffect(() => { if (!showStudio) void refresh() }, [checkout, showStudio])
      const loadGraph = React.useCallback(async (skip = 0) => {
        const seq = ++graphSeq.current
        const repoQuery = checkout ? '&repoPath=' + encodeURIComponent(checkout) : ''
        try {
          const result = await api('GET', withSessionQuery('/dsh-remote/git?action=graph&count=50' + (skip > 0 ? '&skip=' + skip : '') + repoQuery, key))
          if (seq !== graphSeq.current || identity.current !== key) return
          if (!result?.ok) throw new Error(result?.error || tr('changes.failed'))
          setHistoryError('')
          setGraph((old) => skip > 0 && old && Array.isArray(old.entries) && Array.isArray(result.entries)
            ? { ...result, entries: [...old.entries, ...result.entries] }
            : result)
        } catch (error) {
          if (seq === graphSeq.current) setHistoryError(String(error?.message || error))
        }
      }, [key, checkout])
      const loadGraphRef = React.useRef(loadGraph)
      loadGraphRef.current = loadGraph
      React.useEffect(() => {
        graphSeq.current++
        setHistoryError('')
        setCommitHash('')
        setCommitView(null)
        setGraph(null)
        if (showStudio || !graphOpen) return
        void loadGraphRef.current(0)
      }, [graphOpen, checkout, showStudio, key])
      React.useEffect(() => {
        if (showStudio || !showHistory || !commitHash) { setCommitView(null); return }
        let cancelled = false
        const controller = new AbortController()
        const wanted = commitHash
        const repoQuery = checkout ? '&repoPath=' + encodeURIComponent(checkout) : ''
        setCommitView((old) => old && old.hash === wanted ? { ...old, busy: true, error: '' } : { hash: wanted, busy: true, error: '', data: null })
        api('GET', withSessionQuery('/dsh-remote/git?action=commit&hash=' + encodeURIComponent(wanted) + repoQuery, key), undefined, controller.signal)
          .then((result) => {
            if (cancelled) return
            if (!result?.ok) throw new Error(result?.error || tr('changes.commitFailed'))
            setCommitView({ hash: wanted, busy: false, error: '', data: result })
          })
          .catch((error) => {
            if (!cancelled && !controller.signal.aborted) setCommitView({ hash: wanted, busy: false, error: String(error?.message || error), data: null })
          })
        return () => { cancelled = true; controller.abort() }
      }, [commitHash, commitRefresh, showHistory, checkout, key])
      React.useEffect(() => {
        if (showStudio || props.visible === false) return
        const timer = setInterval(() => { void refresh({ silent: true }) }, 15000)
        const focus = () => { void refresh({ silent: true }) }
        if (typeof window !== 'undefined') window.addEventListener?.('focus', focus)
        return () => { clearInterval(timer); if (typeof window !== 'undefined') window.removeEventListener?.('focus', focus) }
      }, [key, props.visible, refresh, showStudio])
      React.useEffect(() => {
        if (!data?.available) { setSelected(''); return }
        if (files.some(file => file.path === selected)) return
        setSelected(files[0]?.path || '')
      }, [data, staged, selected])
      React.useEffect(() => {
        const request = diffRequest.current, controller = new AbortController(), ticket = ++request.sequence
        request.controller?.abort(); request.controller = controller
        if (showStudio || !chosen || !data?.available) { setDiff(null); return () => controller.abort() }
        const current = () => alive.current && identity.current === key && ticket === request.sequence && !controller.signal.aborted
        // Revalidating the same selection keeps the previous patch on screen;
        // dropping it to a loading message unmounts the scroll container and
        // throws the reader back to the top every time the status poll ticks.
        setDiff(old => old && old.key === selectionKey && old.data ? { ...old, busy: true, error: '' } : { key: selectionKey, busy: true, data: null, error: '' })
        api('GET', withSessionQuery(svn
          ? '/dsh-remote/svn?action=diff&target=' + encodeURIComponent(data.target) + '&path=' + encodeURIComponent(chosen.path)
          : '/dsh-remote/git?action=diff&path=' + encodeURIComponent(chosen.path) + '&staged=' + (staged ? '1' : '0') + (checkout ? '&repoPath=' + encodeURIComponent(checkout) : ''), key), undefined, controller.signal)
          .then(result => {
            if (!current()) return
            if (!result?.ok) throw new Error(result?.error || tr('changes.failed'))
            if (svn && result.target !== data.target) throw new Error(svnMessage(result.reason || 'changed'))
            if (result.available === false) throw new Error(result.reason === 'not-repository' ? tr('changes.noRepository') : result.reason === 'git-unavailable' ? tr('changes.noGit') : tr('changes.unavailable'))
            setDiff({ key: selectionKey, busy: false, data: result, error: '' })
          })
          .catch(error => { if (current()) setDiff({ key: selectionKey, busy: false, data: null, error: String(error?.message || error) }) })
        return () => controller.abort()
      }, [key, selectionKey, git.revision, checkout, showStudio])
      const openFile = (line) => {
        if (!alive.current || identity.current !== key || !chosen || chosen.deleted || typeof props.openFile !== 'function') return
        props.openFile(chosen.absolutePath, line)
      }
      if (showStudio) return React.createElement(RemoteStudio, {
        ...props, key: JSON.stringify([key, studio]), initial: studio,
        close: (destination) => {
          if (destination === 'execution') {
            // Project checks always cover the execution directory. Never
            // present a previously browsed worktree or commit as its diff.
            setShowGraph(false); setShowHistory(false); setStaged(false)
            setCheckout(''); setSelected(''); setFilter(''); setDiff(null)
            setGit(old => ({ ...old, data: null, error: '' }))
          }
          studioTargets.delete(key); setStudio(null)
        },
      })
      const svnMessage = reason => ({
        'no-svn': studioText('远端未安装 svn 命令行客户端。', 'Install the svn client on the SSH host.'),
        'no-python': studioText('远端需要 Python 3。', 'Python 3 is required on the SSH host.'),
        'not-working-copy': studioText('当前目录不是 SVN 工作副本。', 'This directory is not an SVN working copy.'),
        permission: studioText('无权读取此工作副本。', 'Permission denied reading the working copy.'),
        missing: studioText('目录或文件不存在。', 'Directory or file not found.'),
        changed: studioText('目标已变化，请刷新。', 'The target changed. Refresh to reload.'),
        directory: studioText('仅预览单个文件。', 'Only individual files can be previewed.'),
        special: studioText('无法预览特殊文件。', 'Cannot preview a special file.'),
        timeout: studioText('检查超时，请缩小工作区范围。', 'Inspection timed out. Try a smaller workspace.'),
        'unsupported-shell': studioText('仅支持 POSIX SSH 主机。', 'A POSIX SSH host is required.'),
        'too-large': studioText('内容过大，无法预览。', 'Too large to preview.'),
        binary: tr('changes.binary'),
        symlink: studioText('不读取符号链接目标。', 'Symbolic links are not followed.'),
      })[reason] || studioText('无法读取 SVN 工作副本。', 'Unable to read the SVN working copy.')
      const missingReason = svn ? svnMessage(data?.reason) : data?.reason === 'git-unavailable' ? tr('changes.noGit')
        : data?.reason === 'not-repository' ? tr('changes.noRepository')
        : data?.reason === 'unsupported-shell' ? tr('changes.unsupportedShell') : tr('changes.unavailable')
      const previewReason = svn && currentDiff?.data?.reason ? svnMessage(currentDiff.data.reason) : currentDiff?.data?.reason === 'binary' ? tr('changes.binary')
        : currentDiff?.data?.reason === 'symlink' ? tr('changes.symlink')
        : currentDiff?.data?.reason === 'too-large' ? tr('changes.large')
        : currentDiff?.data?.empty ? tr('changes.emptyFile') : tr('changes.noDiff')
      const visibleFiles = files.filter(file => file.path.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))
      const patch = currentDiff?.data?.patch || ''
      const patchLines = patch.split('\n')
      if (patchLines[patchLines.length - 1] === '') patchLines.pop()
      let nextLine = 0, oldRemaining = 0, newRemaining = 0
      const rows = patchLines.slice(0, 1800).map((text, index) => {
        const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
        let line = null, kind = 'meta'
        if (hunk) {
          oldRemaining = Number(hunk[1] ?? 1)
          nextLine = Number(hunk[2])
          newRemaining = Number(hunk[3] ?? 1)
          kind = 'hunk'
        } else if (text[0] === '+' && newRemaining > 0) {
          newRemaining--
          line = nextLine++
          kind = 'added'
        } else if (text[0] === ' ' && oldRemaining > 0 && newRemaining > 0) {
          oldRemaining--
          newRemaining--
          line = nextLine++
          kind = 'context'
        } else if (text[0] === '-' && oldRemaining > 0) {
          oldRemaining--
          kind = 'removed'
        }
        const canOpen = !svn && !!line && line > 0 && !chosen?.deleted && typeof props.openFile === 'function'
        return React.createElement('div', { key: index, className: 'dsh-rw-git-diff-line', 'data-rw-diff-kind': kind },
          canOpen ? React.createElement('button', { type: 'button', className: 'dsh-rw-git-line-number', 'data-rw-diff-line': line, title: tr('changes.openLine', { line }), 'aria-label': tr('changes.openLine', { line }), onClick: () => openFile(line) }, line)
            : React.createElement('span', { className: 'dsh-rw-git-line-number', 'aria-hidden': true }, ''),
          React.createElement('span', {}, text || ' '))
      })
      const workingCount = gitFilesForMode(data?.files, false).length, stagedCount = gitFilesForMode(data?.files, true).length
      const switchMode = value => { if (staged === value) return; setStaged(value); setDiff(null) }
      const refreshCurrent = () => {
        void refresh()
        if (graphOpen) { void loadGraph(0); setCommitRefresh((value) => value + 1) }
      }
      const graphView = showGraph ? React.createElement('div', { className: 'dsh-rw-commit-graph-wrap' },
        historyError ? React.createElement('div', { role: 'alert', className: 'dsh-rw-git-message', style: { color: T.danger } }, historyError,
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => { void loadGraph(0) } }, tr('project.retry'))) : null,
        !graph && !historyError ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.loading')) : null,
        graph ? CommitGraph({ graph, tr }) : null) : null
      const historyView = showHistory ? React.createElement('div', { 'data-rw-history': '', style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', overflow: 'hidden' } },
        historyError ? React.createElement('div', { role: 'alert', className: 'dsh-rw-git-message', style: { color: T.danger } }, historyError,
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: buttonS, onClick: () => { void loadGraph(0) } }, tr('project.retry'))) : null,
        graph ? React.createElement('div', { 'data-rw-history-list': '', role: 'listbox', 'aria-label': tr('changes.history'), style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' } },
          !(graph.entries || []).length ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.historyEmpty')) : null,
          (graph.entries || []).length ? renderCommitGraphList({ entries: graph.entries, selectedHash: commitHash, onSelect: setCommitHash, tr }) : null)
          : !historyError ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.historyLoading')) : null,
        graph && (graph.hasMore || graph.truncated) ? React.createElement('div', { 'data-rw-history-footer': '', style: { flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', borderTop: '1px solid ' + T.border } },
          graph.hasMore ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', 'data-rw-history-more': true, style: buttonS, onClick: () => { void loadGraph((graph.entries || []).length) } }, tr('changes.loadMore')) : null,
          graph.truncated ? React.createElement('span', { role: 'status', style: { fontSize: 11, color: T.warn } }, tr('changes.partial')) : null) : null,
        commitHash ? React.createElement('div', { 'data-rw-commit-pane': '', style: { flex: '0 0 auto', maxHeight: '55%', overflow: 'auto', minHeight: 0 } },
          renderCommitDetail({ state: commitView, tr, onSelectHash: setCommitHash, onRetry: () => setCommitRefresh((value) => value + 1) })) : null) : null
      return React.createElement('section', { className: 'dsh-rw-git', 'data-rw-git': true, 'data-rw-vcs': svn ? 'svn' : 'git', 'aria-label': svn ? 'SVN' : tr('changes.title') },
        React.createElement('header', { className: 'dsh-rw-git-header' },
          React.createElement('div', { className: 'dsh-rw-git-title' },
            React.createElement(WorkbenchIcon, { name: 'branch' }), React.createElement('strong', {}, svn ? studioText('远端 SVN 改动', 'Remote SVN changes') : tr('changes.title')),
            props.selectVcs && React.createElement('button', { type: 'button', className: 'dsh-rw-btn', 'data-rw-switch-vcs': true,
              title: svn ? studioText('切换到 Git', 'Switch to Git') : studioText('切换到 SVN', 'Switch to SVN'),
              onClick: () => props.selectVcs(!svn) }, svn ? 'Git' : 'SVN'),
            !svn && !localWorkspaceSession(key) && React.createElement('button', {
              type: 'button', 'data-rw-studio-open': true,
              disabled: !!checkout && checkout !== data?.workspace,
              onClick: () => setStudio({ tab: 'activity', path: chosen?.absolutePath || '' }),
            }, studioText('AI 工作记录', 'AI activity')),
            React.createElement(WorkbenchAction, { icon: 'refresh', label: tr('explorer.refresh'), disabled: git.busy, onClick: refreshCurrent })),
          data?.available ? React.createElement('div', { className: 'dsh-rw-git-repo', title: data.repo }, svn ? studioText('目录版本 r', 'Directory r') + data.revision : data.detached ? tr('changes.detached') : data.branch, ' · ', data.workspace) : null,
          React.createElement('div', { className: 'dsh-rw-git-hint' }, svn ? studioText('只读 · 当前目录及子目录，不访问仓库服务器。', 'Read only · Local working copy under this directory.') : tr('changes.readOnly')),
          !svn && !graphOpen && data?.available ? React.createElement('div', { className: 'dsh-rw-git-mode' },
            [false,true].map(value => React.createElement('button', { key: String(value), type: 'button', className: 'dsh-rw-btn', 'aria-pressed': staged === value, onClick: () => switchMode(value) },
              tr(value ? 'changes.staged' : 'changes.working'), ' · ', value ? stagedCount : workingCount))) : null,
          !svn && data?.available && React.createElement('div', { className: 'dsh-rw-git-browse' },
            checkouts?.length ? React.createElement('select', { 'data-rw-checkout': true, 'aria-label': tr('changes.checkout'), value: checkout, onChange: (event) => setCheckout(event.target.value), className: 'dsh-rw-input',
            }, checkouts.map((entry) => React.createElement('option', { key: entry.path, value: entry.path }, entry.label))) : null,
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', 'aria-pressed': showGraph, onClick: () => { setShowHistory(false); setShowGraph((value) => !value) } }, uiGlyph('git', 14), tr('changes.graph')),
            React.createElement('button', { type: 'button', className: 'dsh-rw-btn', 'aria-pressed': showHistory, onClick: () => { setShowGraph(false); setShowHistory((value) => !value) } }, uiGlyph('history', 14), tr('changes.history'))),
          !graphOpen && data?.available && data.files?.length ? React.createElement('input', { ref: inputRef, type: 'search', className: 'dsh-rw-input', style: { ...inputS, width: '100%', fontSize: 12, boxSizing: 'border-box' }, 'aria-label': tr('changes.filter'), placeholder: tr('changes.filter'), value: filter, onChange: e => setFilter(e.target.value), onKeyDown: e => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); setFilter('') } } }) : null),
        graphView,
        historyView,
        !graphOpen && git.busy ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, data ? tr('changes.refreshing') : tr('changes.loading')) : null,
        !graphOpen && git.error ? React.createElement('div', { role: 'alert', className: 'dsh-rw-git-message', style: { color: T.danger } }, git.error,
          React.createElement('button', { type: 'button', className: 'dsh-rw-btn', onClick: refresh, disabled: git.busy }, tr('project.retry')),
          data ? React.createElement('div', {}, tr('changes.stale')) : null) : null,
        !graphOpen && data && !data.available ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, missingReason) : null,
        !graphOpen && data?.truncated ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message', style: { color: T.warn } }, tr('changes.partial')) : null,
        !graphOpen && data?.available && !data.truncated && !data.files.length ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.clean')) : null,
        !graphOpen && data?.available && data.files.length ? React.createElement(React.Fragment, {},
          React.createElement('div', { className: 'dsh-rw-git-files', role: 'listbox', 'aria-label': staged ? tr('changes.staged') : tr('changes.working'), onKeyDown: e => {
            if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || !['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
            const options = Array.from(e.currentTarget.querySelectorAll('[data-rw-git-file]'))
            const at = options.indexOf(e.target.closest('[data-rw-git-file]'))
            if (at < 0) return
            e.preventDefault()
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : Math.max(0, Math.min(options.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
            options[next]?.focus(); options[next]?.click()
          } },
            visibleFiles.length ? visibleFiles.map((file, index) => React.createElement('button', { key: file.path, role: 'option', type: 'button', className: 'dsh-rw-git-file', 'aria-selected': selected === file.path, tabIndex: selected === file.path || index === 0 && !visibleFiles.some(value => value.path === selected) ? 0 : -1,
              'data-rw-git-file': file.path, 'data-rw-git-stage': staged ? 'staged' : 'working', title: file.previousPath ? file.previousPath + ' → ' + file.path : file.path, onClick: () => setSelected(file.path) },
              React.createElement(WorkbenchIcon, { name: 'file' }), React.createElement('span', { className: 'dsh-rw-git-file-path' }, file.path),
              React.createElement('span', { className: 'dsh-rw-git-status', style: { color: file.conflict ? T.danger : file.untracked ? T.ok : T.muted } },
                file.conflict ? tr('changes.conflict') : file.untracked ? tr('changes.untracked') : (staged ? file.indexStatus : file.worktreeStatus))))
              : React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, filter.trim() ? tr('changes.noMatch') : tr('changes.emptyGroup'))),
          chosen ? React.createElement('div', { className: 'dsh-rw-git-preview' },
            React.createElement('div', { className: 'dsh-rw-git-preview-title' },
              React.createElement('strong', { title: chosen.path }, chosen.path),
              !svn && React.createElement(WorkbenchAction, { icon: 'file', label: tr('changes.openFile'), disabled: chosen.deleted || typeof props.openFile !== 'function', onClick: () => openFile() })),
            React.createElement('div', { className: 'dsh-rw-git-hint' }, svn ? studioText('工作副本 · 相对 BASE', 'Working copy · against BASE') : staged ? tr('changes.stagedDiff') : tr('changes.workingDiff')),
            !currentDiff || (currentDiff.busy && !currentDiff.data) ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, tr('changes.loadingDiff'))
              : currentDiff.error ? React.createElement('div', { role: 'alert', className: 'dsh-rw-git-message', style: { color: T.danger } }, currentDiff.error,
                  React.createElement('button', { type: 'button', className: 'dsh-rw-btn', onClick: refresh, disabled: git.busy }, tr('project.retry')))
              : patch ? React.createElement('div', { className: 'dsh-rw-git-diff', role: 'region', 'aria-label': tr('changes.diff'), tabIndex: 0 }, rows)
                : React.createElement('div', { role: 'status', className: 'dsh-rw-git-message' }, previewReason),
            currentDiff?.data?.truncated || patchLines.length > 1800 ? React.createElement('div', { role: 'status', className: 'dsh-rw-git-message', style: { color: T.warn } }, tr('changes.partialDiff')) : null)
            : React.createElement('div', { className: 'dsh-rw-git-message' }, tr('changes.chooseFile'))) : null)
    }

    // Native Tool views are keyed by wire name; older hosts simply omit this seat.
    const REMOTE_TOOL_TITLES = {
      rw_exec: 'exec', rw_read_file: 'read', rw_edit: 'edit', rw_write_file: 'write', rw_append: 'write',
      rw_search: 'search', rw_list_dir: 'list', rw_sync: 'sync', rw_push: 'push',
    }
    function remoteToolView(props) {
      const block = props.block || {}
      const done = props.phase === 'result'
      let args = {}
      try { args = JSON.parse((done ? block.call?.argsRaw : block.argsRaw) || '{}') || {} } catch { /* partial or historic arguments */ }
      const output = (Array.isArray(block.content) ? block.content : []).map((part) => part?.type === 'text' ? part.text : '').filter(Boolean).join('\n')
      const facts = block.meta?.kind === 'dsh-remote.exec' && block.meta.version === 1 ? block.meta : null
      const exit = /(?:^|\n)\[exit code: (-?\d+)\]\s*$/.exec(output)
      const interruption = String(block.error?.code || '') + ' ' + String(block.error?.name || '')
      let status = !done ? props.phase === 'preparing' ? 'preparing' : 'running'
        : /abort|cancel|interrupted/i.test(interruption) ? 'stopped' : /timeout|timed.?out/i.test(interruption) ? 'timeout' : block.isError ? 'failed'
        : facts && ['completed', 'failed', 'stopped', 'timeout', 'background', 'unknown'].includes(facts.status) ? facts.status
        : props.toolName !== 'rw_exec' ? 'completed'
        : /\[cancelled[ —]/.test(output) ? 'stopped' : /\[command timed out after \d+ms\]/.test(output) ? 'timeout'
        : exit ? (Number(exit[1]) === 0 ? 'completed' : 'failed') : 'unknown'
      // Never manufacture a successful exit code for a historical transcript.
      if (status === 'completed' && props.toolName === 'rw_exec' && facts && facts.code !== 0) status = 'unknown'
      const code = facts && Number.isInteger(facts.code) ? facts.code : exit ? Number(exit[1]) : null
      const diagnostics = []
      const seen = new Set()
      const clean = output.slice(0, 200000).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      for (const line of clean.split('\n')) {
        const gcc = /^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note):\s*(.*)$/.exec(line)
        const tsc = !gcc && /^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+([^:]+):\s*(.*)$/.exec(line)
        const match = gcc || tsc
        if (!match) continue
        const item = { path: match[1].trim(), line: Number(match[2]), column: Number(match[3]) || 1, severity: match[4], message: gcc ? match[5] : match[5] + ': ' + match[6] }
        if (!item.path || /[\x00-\x1f\x7f]/.test(item.path) || !Number.isSafeInteger(item.line) || item.line < 1) continue
        const key = JSON.stringify(item)
        if (!seen.has(key)) { seen.add(key); diagnostics.push(item) }
        if (diagnostics.length >= 200) break
      }
      const change = done && !block.isError ? appliedChangeMeta(block.meta) : null
      return { args, output, status, code, facts, diagnostics, change }
    }
    function appliedChangeMeta(meta) {
      if (!meta || meta.kind !== 'dsh-remote.change' || meta.version !== 1 || meta.applied !== true || typeof meta.path !== 'string' || !Array.isArray(meta.diffs)) return null
      if (meta.diffs.length > 30 || !meta.diffs.every(diff => diff && typeof diff.path === 'string' && (diff.oldText === null || typeof diff.oldText === 'string') && typeof diff.newText === 'string')) return null
      return meta
    }
    function AppliedChangeView({ change }) {
      const labels = {
        codeLabel: tr('file.markdown.code'), wrapLabel: tr('file.markdown.wrap'), unwrapLabel: tr('file.markdown.unwrap'),
        copy: tr('file.markdown.copy'), copied: tr('file.markdown.copied'), collapseAria: tr('change.collapse'), collapse: tr('change.collapse'),
        expandAria: count => tr('change.expand', { n: count }), expand: count => tr('change.expand', { n: count }),
      }
      return React.createElement('div', { className: 'dsh-rw-applied-change', 'data-rw-applied-change': true, 'data-rw-change-path': change.path },
        React.createElement('div', { className: 'dsh-rw-change-heading' },
          React.createElement('strong', {}, tr(change.unchanged ? 'change.unchanged' : 'change.applied')),
          change.diffs.length ? React.createElement('span', { style: { marginLeft: 'auto', fontFamily: 'monospace', whiteSpace: 'nowrap' } },
            React.createElement('span', { style: { color: T.ok } }, '+' + (change.additions || 0)), ' ', React.createElement('span', { style: { color: T.danger } }, '−' + (change.deletions || 0))) : null),
        change.diffs.length ? NativeDiffBlock
          ? React.createElement(NativeDiffBlock, { diffs: change.diffs, labels, maxLines: 12 })
          : React.createElement('div', {}, change.diffs.map((diff, index) => React.createElement(RwDetails, { key: index, defaultOpen: index === 0, className: 'dsh-rw-change-hunk', title: tr('change.hunk', { n: index + 1 }) },
              React.createElement('div', { style: { color: T.muted, padding: '3px 10px', fontSize: 11 } }, tr('agent.before')),
              React.createElement('pre', { className: 'dsh-rw-agent-output', style: { color: T.danger, background: 'rgba(239,68,68,.06)' } }, diff.oldText ?? ''),
              React.createElement('div', { style: { color: T.muted, padding: '3px 10px', fontSize: 11 } }, tr('agent.after')),
              React.createElement('pre', { className: 'dsh-rw-agent-output', style: { color: T.ok, background: 'rgba(34,197,94,.06)' } }, diff.newText)))) : null,
        change.truncated ? React.createElement('div', { role: 'status', style: { padding: '7px 10px', color: T.muted, fontSize: 11, lineHeight: 1.6 } }, tr(change.reason === 'binary' ? 'change.binary' : change.reason === 'baseline-unavailable' ? 'change.noBaseline' : 'change.truncated')) : null)
    }

    // #403. Read only the host's completed turn, including run_code children.
    // The tool metadata already contains bounded hunks. No mirror writes, SSH
    // reads, or reconstruction from model text are needed to replay a turn.
    // The host's loaded transcript is the only input. Never replay a command
    // (or contact the current SSH target) to fill a gap in historical evidence.
    let activityChat
    function remoteBlocks(chat, turn) {
      const rows = [], seen = new Set()
      const visit = block => {
        if (!block || seen.has(block.callId || block)) return
        seen.add(block.callId || block)
        if (block.name?.startsWith('rw_')) rows.push(block)
        for (const child of block.subCalls || []) visit(child)
      }
      for (const key of chat?.locations?.getTurn?.(turn) || []) {
        const node = chat.nodes.get(key)
        if (node?.kind === 'tool-call') visit(node.data?.root)
      }
      return rows
    }
    function commandTitle(command, fallback) {
      // Only label familiar command shapes. The exit status always belongs
      // to the complete shell command, never to individual tests in its output.
      const program = command.trim().replace(/^mkdir -p [\w./-]+\s*&&\s*/, '')
      const tool = program.split(/\s/, 1)[0]
      if (/^(?:gcc|g\+\+|clang\+{0,2}|cc|c\+\+|make|cmake|ninja)$/.test(tool)) return studioText('构建', 'Build') + ' · ' + tool
      if (/^(?:pytest|node --test|(?:npm|pnpm|yarn|cargo|go) test)(?:\s|$)/.test(program)) return studioText('测试', 'Test') + ' · ' + tool
      if (/^\.\/[\w./-]+$/.test(tool)) return studioText('运行', 'Run') + ' · ' + tool.split('/').pop()
      return fallback
    }
    function remoteActivity(blocks, turn, compact = false) {
      const closed = turn?.status === 'closed'
      const completed = closed && turn.end?.data?.reason?.kind === 'completed'
      const entries = blocks.map(block => {
        const phase = block.kind === 'tool-result' ? 'result' : block.phase
        const lightweight = compact && block.name !== 'rw_exec'
        const view = remoteToolView({ block: lightweight ? { isError: block.isError, error: block.error } : block, phase, toolName: block.name })
        if (closed && phase !== 'result') view.status = 'unknown'
        const ms = view.facts?.durationMs ?? (block.callTime != null ? block.time - block.callTime : null)
        const duration = Number.isFinite(ms) && ms >= 0 ? (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s') : ''
        const command = block.name === 'rw_exec' && typeof view.args.command === 'string' ? view.args.command : ''
        const path = view.change?.path || view.args.path || view.args.file_path
        const label = REMOTE_TOOL_TITLES[block.name] ? tr(`agent.${REMOTE_TOOL_TITLES[block.name]}`) : block.name
        return { ...view, name: block.name, id: block.callId, duration, ms, command,
          started: block.callTime, ended: block.time, label: commandTitle(command, label),
          filename: typeof path === 'string' ? path.split(/[\\/]/).pop() : '' }
      })
      const commands = entries.filter(entry => entry.name === 'rw_exec')
      // A different command succeeding in the same worktree is evidence of
      // progress only. Keep the original failure and never call it a retry.
      const retried = new Set(), lastStart = new Map()
      for (let i = commands.length - 1; i >= 0; i--) {
        const entry = commands[i]
        if (!entry.command || !entry.facts?.host || !entry.facts.cwd) continue
        const key = JSON.stringify([entry.command, entry.facts.host, entry.facts.cwd])
        const scope = JSON.stringify([entry.facts.host, entry.facts.cwd])
        if (entry.status === 'completed') {
          retried.add(key)
          // Prefer recorded times to call order for overlapping invocations.
          const start = Number.isFinite(entry.started) ? entry.started : Infinity
          lastStart.set(scope, Math.max(start, lastStart.get(scope) ?? -Infinity))
        } else if (entry.status === 'failed') {
          if (retried.has(key)) entry.recovered = true
          else if (completed && Number.isInteger(entry.code) && entry.code !== 0 &&
              lastStart.has(scope) && (!Number.isFinite(entry.ended) || lastStart.get(scope) >= entry.ended)) {
            entry.historical = true
          }
        }
      }
      const failed = entries.filter(e => !e.recovered && !e.historical && ['failed','timeout','stopped'].includes(e.status))
      const recovered = entries.filter(e => e.recovered)
      const historical = commands.filter(e => e.historical)
      const running = entries.filter(e => ['preparing','running'].includes(e.status))
      const unknown = entries.filter(e => ['unknown','background'].includes(e.status))
      const t = studioText
      const status = running.length ? t('执行中', 'Running') : failed.length ? t('有失败或中断', 'Failed or interrupted')
        : unknown.length ? t('结果待确认', 'Unconfirmed') : !closed ? t('本轮进行中', 'In progress')
        : historical.length ? t('已结束，含历史失败', 'Finished with earlier failures')
        : recovered.length ? t('重试成功', 'Retry succeeded') : t('远程调用已完成', 'Remote calls completed')
      const color = failed.length ? T.negative : (unknown.length || running.length || historical.length || !closed) ? T.secondary : T.positive
      return { entries, commands, failed, recovered, historical, status, color }
    }

    // Read only visible, recorded evidence. Reasoning blocks and shell evaluation
    // are deliberately excluded. Inputs are capped independently of remote limits.
    function reportContext(chat, turn) {
      const text = [], agents = []
      let plan = []
      const seen = new Set()
      function visit(b) {
        if (!b || seen.has(b.callId || b)) return
        seen.add(b.callId || b)
        if (['todo_write', 'subagent', 'spawn_agent', 'delegate_task'].includes(b.name)) {
          const data = remoteToolView({ block: b, phase: b.kind === 'tool-result' ? 'result' : b.phase, toolName: b.name })
          if (b.name === 'todo_write') {
            if (data.status === 'completed' && Array.isArray(data.args.todos)) plan = data.args.todos.filter(x => typeof x?.content === 'string').slice(0, 50)
          } else agents.push({ name: b.name, status: data.status, task: String(data.args.task || data.args.prompt || data.args.description || '').slice(0, 400), result: data.output.slice(0, 400) })
        }
        for (const c of b.subCalls || []) visit(c)
      }
      for (const key of chat?.locations?.getTurn?.(turn) || []) {
        const node = chat.nodes.get(key)
        if (node?.kind === 'tool-call') visit(node.data?.root)
        if (node?.kind === 'assistant-step') {
          for (const part of node.data?.blocks || []) if (part.kind === 'text') text.push(String(part.text).slice(0, 12000))
        }
      }
      return { plan, agents, text: text.join('\n').slice(-48000) }
    }

    function reportTests(output) {
      const text = output.replace(/\x1b\[[0-9;]*m/g, '')
      const result = { passed: 0, failed: 0, skipped: 0 }
      let found = false
      for (const m of text.matchAll(/(?:^|\n)\s*(?:ℹ|#)?\s*(pass|fail|skipped|cancelled)\s+(\d+)\s*(?=\n|$)/gi)) {
        found = true
        result[({ pass: 'passed', fail: 'failed', skipped: 'skipped', cancelled: 'failed' })[m[1].toLowerCase()]] += Number(m[2])
      }
      if (!found) {
        const line = text.split('\n').reverse().find(l => /(?:\d+ (?:passed|failed|skipped|errors?)\b)/i.test(l) && !/test suites:/i.test(l))
        for (const m of line?.matchAll(/\b(\d+)\s+(passed|failed|skipped|errors?|ignored)\b/gi) || []) {
          found = true
          const status = m[2].toLowerCase()
          result[status.startsWith('error') ? 'failed' : status === 'ignored' ? 'skipped' : status] += Number(m[1])
        }
      }
      const ctests = [...text.matchAll(/(\d+)% tests passed, (\d+) tests failed out of (\d+)/gi)]
      // CTest's denominator can include skipped cases and omit disabled
      // cases. The aggregate line alone establishes only the failure count.
      if (ctests.length) return { passed: null, failed: ctests.reduce((n, m) => n + Number(m[2]), 0), skipped: null }
      return found ? result : null
    }

    function reportMetrics(text, metrics, series) {
      // Keep units and benchmark cases separate. No implicit MB ↔ MiB conversions.
      const add = (name, value, unit, label) => {
        if (!Number.isFinite(value) || value < 0) return
        const id = [name, unit, series].join('|')
        if (!metrics.has(id) && metrics.size < 24) metrics.set(id, { name, unit, series, points: [] })
        const points = metrics.get(id)?.points
        if (points && points.length < 240) points.push({ value, label: label.trim().slice(0, 60) || '#' + (points.length + 1) })
      }
      for (const raw of text.split('\n').slice(-2000)) {
        const line = raw.slice(0, 1024).replace(/["']/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1')
        const metric = /(?:\b|(?=[吞延]))(qps|rps|iops|requests\/sec|requests\/s|ops\/s|p(?:50|90|95|99(?:\.9)?)|latency|ttft|throughput|bandwidth|吞吐量|延迟)(?:[ _](ms|us|ns|s))?\s*[:= ]\s*(\d+(?:\.\d+)?)\s*(GiB\/s|MiB\/s|GB\/s|MB\/s|KB\/s|Gbit\/s|Mbit\/s|ops\/s|requests\/s|tokens\/s|µs|ns|us|ms|s)?/gi
        let label
        for (const m of line.matchAll(metric)) {
          label ??= line.slice(0, m.index).replace(/[,{:\s]+$/g, '')
          const key = m[1].toUpperCase()
          add(key, Number(m[3]), m[4] || m[2] || '', label)
        }
        const bench = /^(\S+)\s+\d+\s+([\d.]+)\s+ns\/op\b/.exec(line)
        if (bench) add(bench[1], +bench[2], 'ns/op', '')
        const wrk = /^\s*(50|90|95|99)%\s+([\d.]+)\s*(us|ms|s)\b/.exec(line)
        if (wrk) add('P' + wrk[1], +wrk[2], wrk[3], '')
      }
    }

    function activityReport(activity, files, context) {
      const metrics = new Map(), artifacts = new Map(), checks = [], impact = [], links = [], sequence = []
      const t = studioText
      function artifact(raw, source, cwd) {
        if (typeof raw !== 'string' || artifacts.size >= 60) return
        const name = raw.trim().replace(/^\.\//, '')
        if (!name || name.length > 512 || /[\x00-\x1f\\:$|<>*?]/.test(name) || name.split('/').some(p => p === '..' || p === '.git')) return
        const path = !name.startsWith('/') && cwd?.startsWith('/') ? cwd.replace(/\/$/, '') + '/' + name : name
        const ext = name.split('.').pop().toLowerCase()
        const type = /^(png|jpe?g|gif|webp|svg)$/.test(ext) ? t('图片','Image') : /^html?$/.test(ext) ? t('网页','Web')
          : /^(md|pdf|csv|json|xlsx?|xml|txt)$/.test(ext) ? t('报告','Report') : ext === 'log' ? t('日志','Log') : t('产物','Artifact')
        artifacts.set(path, { path, source, type })
      }
      const edge = (a, b, label, list = links) => {
        if (a && b && a !== b && list.length < 60 && (list === sequence || !list.some(item => item.a === a && item.b === b && item.label === label))) list.push({ a, b, label })
      }
      for (const e of activity.entries.slice(-120)) {
        if (e.name !== 'rw_exec') continue
        const output = e.output.slice(-100000).replace(/\x1b\[[0-9;]*m/g, '')
        const tests = reportTests(output)
        const partial = e.output.length > 100000 || /\[truncated\b|output truncated|输出已截断/i.test(output)
        const build = /(?:^|[\s;&|/])(?:gcc|g\+\+|cc|clang\+{0,2}|make|cmake|ninja|gradle|mvn|cargo build|go build|npm run build|tsc)(?:\s|$)/.test(e.command)
        if (tests || build || e.diagnostics.length || /(?:^|[\s;&|/])(?:pytest|unittest|ctest|jest|test|--test)(?:\s|$)/.test(e.command)) checks.push({ ...e, tests, build, partial })
        reportMetrics(output, metrics, [e.facts?.host, e.facts?.cwd].filter(Boolean).join(' · '))
        if (e.status !== 'completed') continue
        for (const m of e.command.matchAll(/(?:^|\s)(?:-o\s+|>>?\s*|tee\s+)(?:['"]([^'"]+)['"]|([./\w-]+))/g)) {
          if ((m[1] || m[2]) !== '/dev/null') artifact(m[1] || m[2], t('命令目标','Command target'), e.facts?.cwd)
        }
        for (const m of output.matchAll(/^(?:artifact|report|saved to|written to|生成文件|产物|报告)\s*[:=]\s*([^\n]+)/gim)) artifact(m[1], t('命令输出','Output'), e.facts?.cwd)
      }
      for (const m of context.text.matchAll(/\[[^\]\n]{0,120}\]\(([^)\n]+)\)/g)) artifact(m[1], t('回答引用','Answer link'))
      for (const file of files.slice(0, 80)) {
        const symbols = new Set(), calls = new Set(), deps = new Set()
        const base = file.path.split('/').pop()
        const module = file.path.split('/').slice(-2).join('/')
        if (/\.(?:html?|png|jpe?g|gif|svg|webp|pdf|md|csv|xlsx?|json|log|xml|txt)$/i.test(base)) artifact(file.path, t('编辑记录','Edit'))
        for (const edit of file.edits.slice(-12)) for (const diff of edit.diffs) {
          const code = (diff.newText || diff.oldText || '').slice(0, 12000)
          let owner = ''
          for (const raw of code.split('\n')) {
            const line = raw.slice(0, 500).trim()
            if (/^(?:\/\/|\/\*|\*)/.test(line)) continue
            const dep = /^(?:#include\s*[<"]|from\s+|import\s+(?:.*?\s+from\s+)?['"]?|(?:const|let|var) \w+ = require\(['"])([\w./@-]+)/.exec(line)
            if (dep) { deps.add(dep[1]); edge(module, dep[1], t('依赖','imports')); continue }
            const def = /^(?:(?:export|async|pub|static|public|private)\s+)*(?:def|class|func|function|fn)\s+(\w+)|^(?!return\b)(?:[\w:<>*&]+\s+){1,5}(\w+)\s*\([^;]*\)\s*(?:const\s*)?\{|^(?:const|let)\s+(\w+)\s*=.*=>/.exec(line)
            if (def) { owner = def[1] || def[2] || def[3]; symbols.add(owner); edge(module, owner, t('定义','defines')) }
            if (/^#/.test(line)) continue
            for (const m of line.matchAll(/\b([a-zA-Z_]\w*)\s*\(/g)) {
              const name = m[1]
              if (name === owner || /^(if|return|for|while|catch|switch|sizeof|with|function)$/.test(name)) continue
              calls.add(name); edge(owner || module, name, t('调用','calls'))
            }
          }
        }
        impact.push({ module, path: file.path, symbols: [...symbols], calls: [...calls], deps: [...deps], edits: file.edits })
      }
      for (const raw of context.text.split('\n').slice(-500)) {
        const line = raw.trim().slice(0, 400)
        const seq = /^([\w.\u3400-\u9fff-]+?)\s*(?:--?>>?|--?>)\s*([\w.\u3400-\u9fff-]+)\s*:\s*(.+)/.exec(line)
        if (seq) { edge(seq[1], seq[2], seq[3].slice(0, 80), sequence); continue }
        const chain = line.split(/\s*(?:-->|->|→)\s*/)
        if (chain.length > 1 && chain.every(n => /^[\w./\u3400-\u9fff-]+(?:\[[^\]]+\])?$/.test(n))) {
          for (let i = 1; i < chain.length; i++) edge(chain[i-1], chain[i], t('AI 描述','AI description'))
        }
      }
      return { ...context, metrics: [...metrics.values()], artifacts: [...artifacts.values()], checks, impact, links, sequence }
    }

    function useActivityFeed(sessionId, page, visible) {
      const [feed, setFeed] = React.useState({})
      React.useEffect(() => {
        if (!['overview', 'runtime', 'resources', 'team'].includes(page) || visible === false) return
        const identity = { sessionId, page }
        const interval = page === 'resources' ? 5000 : 4000
        let info, timer, request, checkedAt, failures = 0, closed = false
        const refresh = () => {
          if (closed) return
          clearTimeout(timer)
          if (document.hidden) {
            request?.abort()
            request = null
            setFeed(identity)
          } else {
            failures = 0
            void tick()
          }
        }
        async function tick() {
          if (request || closed || document.hidden) return
          request = new AbortController()
          const signal = request.signal
          try {
            const target = info ?? await studioCall(sessionId, null, 'info', {}, signal)
            if (signal.aborted || document.hidden) return
            info = target
            const call = op => studioCall(sessionId, info.scope, op, {}, signal)
            let current
            if (page === 'resources') {
              const data = await call('resources')
              if (!data.sample) throw new Error(studioText('未收到采样数据', 'Missing resource sample'))
              current = { sample: data.sample }
            } else {
              const [live, team] = await Promise.all([call('liveSummary'), page === 'team' && call('team')])
              const descriptor = live.workspaceDescriptor
              if (descriptor && (descriptor.workspaceId !== info.workspaceId || descriptor.targetRevision !== info.targetRevision)) {
                throw Object.assign(new Error(studioText('执行目标已改变，请重新打开面板', 'Target changed. Reopen the panel.')), { httpStatus: 409 })
              }
              if (page !== 'team' && live.servicesUnavailable) throw new Error(studioText('远端服务状态未知', 'Remote service status unknown'))
              if (page !== 'runtime' && live.collaborationUnavailable) throw new Error(studioText('协作状态未知', 'Team status unknown'))
              current = { live, agents: team?.agents || [] }
            }
            if (signal.aborted || document.hidden) return
            failures = 0
            checkedAt = Date.now()
            const next = { ...identity, scope: info.scope, host: info.host, checkedAt, ...current }
            setFeed(old => {
              if (!current.sample) return next
              const history = old.scope === next.scope && old.sessionId === sessionId ? old.history || [] : []
              return { ...next, history: [...history, current.sample].slice(-60) }
            })
          } catch (error) {
            if (signal.aborted || document.hidden) return
            // A failed poll must not leave a green "running" indicator or actions
            // targeting stale data. Never follow a changed binding automatically.
            const blocked = [401, 403, 404, 409].includes(error.httpStatus)
            if (blocked) closed = true
            failures++
            const silent = blocked && !info && page === 'overview'
            setFeed({ ...identity, checkedAt, error: silent ? '' : error.message || 'Offline', retry: blocked ? null : refresh })
          } finally {
            if (!signal.aborted) {
              request = null
              if (!closed && !document.hidden && failures <= 3) {
                timer = setTimeout(tick, interval * (failures ? 2 ** (failures - 1) : 1))
              }
            }
          }
        }
        setFeed(identity)
        document.addEventListener('visibilitychange', refresh)
        void tick()
        return () => { closed = true; clearTimeout(timer); request?.abort(); document.removeEventListener('visibilitychange', refresh) }
      }, [page, sessionId, visible])
      return visible !== false && feed.page === page && feed.sessionId === sessionId ? feed : {}
    }

    function resourceSeries(samples) {
      const t = studioText, series = new Map()
      for (const [i, s] of samples.entries()) {
        const prev = samples[i-1]
        const add = (name, unit, value) => {
          if (!Number.isFinite(value) || value < 0) return
          if (!series.has(name)) series.set(name, { name, unit, points: [] })
          series.get(name).points.push({ value, label: new Date(s.at * 1000).toLocaleTimeString() })
        }
        add(t('内存','Memory'), '%', s.memory)
        add(t('磁盘占用','Disk usage'), '%', s.disk / s.capacity * 100)
        for (const gpu of s.gpu || []) {
          add('GPU ' + gpu.index, '%', gpu.busy)
          add('GPU ' + gpu.index + ' · VRAM', '%', gpu.used * 100 / gpu.capacity)
        }
        if (!prev || s.at <= prev.at || s.at - prev.at > 20) continue
        if (s.total > prev.total && s.idle >= prev.idle) add('CPU', '%', (1 - (s.idle - prev.idle) / (s.total - prev.total)) * 100)
        for (const k of ['rx', 'tx']) add(k === 'rx' ? t('网络接收','Network RX') : t('网络发送','Network TX'), 'KiB/s', (s[k] - prev[k]) / (s.at - prev.at) / 1024)
      }
      return [...series.values()]
    }

    function TrendChart({ metric, live }) {
      const h = React.createElement, t = studioText
      const { name, unit, points, series } = metric
      const first = points[0], last = points.at(-1), values = points.map(p => p.value)
      const pct = first.value ? (last.value - first.value) * 100 / first.value : null
      const fmt = n => Number(n.toPrecision(5)).toLocaleString(undefined, { maximumSignificantDigits: 5 })
      const color = 'var(--dsw-static-blue-500, #4385d7)'
      const min = live ? 0 : Math.min(...values)
      const max = live && unit === '%' ? 100 : Math.max(...values)
      const coords = points.map(({value}, i) => [6 + 308 * i / Math.max(1, points.length - 1), 59 - (max === min ? 25 : 51 * (value - min) / (max - min))])
      const path = coords.map(p => p.join(',')).join(' ')
      const spread = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }
      return h('article', { 'data-rw-chart': name, style: { ...box, minWidth: 0, padding: 12, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' } },
        h('div', { style: spread }, h('strong', {}, name), h('span', { style: { fontSize: 11, color: T.muted } }, points.length + t(' 个样本',' samples'))),
        h('div', { style: spread }, h('strong', { style: { fontSize: 20 } }, fmt(last.value), ' ', h('small', {}, unit)),
          !live && points.length > 1 && h('span', { style: { color, fontWeight: 550 } }, pct == null ? 'Δ ' + fmt(last.value - first.value) : (pct > 0 ? '+' : '') + pct.toFixed(1) + '%')),
        h('svg', { viewBox: '0 0 320 68', width: '100%', role: 'img', 'aria-label': name + ' ' + fmt(first.value) + ' → ' + fmt(last.value) + ' ' + unit, style: { display: 'block', maxHeight: 96 } },
          [8, 33, 59].map(y => h('line', { key: y, x1: 6, x2: 314, y1: y, y2: y, stroke: T.border, strokeDasharray: '3 4' })),
          h('polygon', { points: '6,60 ' + path + ' ' + coords.at(-1)[0] + ',60', fill: color, opacity: .09 }),
          h('polyline', { points: path, stroke: color, fill: 'none', strokeWidth: 2.5, strokeLinejoin: 'round' }),
          coords.map(([cx,cy],i) => h('circle', { key: i, cx, cy, r: i === coords.length-1 ? 4 : 2, fill: color },
            h('title', {}, points[i].label + ' · ' + fmt(values[i]) + ' ' + unit)))),
        h('div', { style: { ...spread, fontSize: 11, color: T.muted } }, h('span', {}, first.label + ' · ' + fmt(first.value)), points.length > 1 && h('span', {}, last.label + ' · ' + fmt(last.value))),
        series && h('div', { style: { color: T.muted, fontSize: 11, marginTop: 6 } }, series),
        !live && points.length > 1 && h('details', { style: { marginTop: 7 } }, h('summary', { style: { cursor: 'pointer' } }, t('样本对比','Compare samples')),
          points.map((p,i) => h('div', { key: i, style: spread }, p.label, h('code', {}, fmt(p.value), ' ', unit)))))
    }

    function RelationshipMap({ edges, sequence }) {
      const h = React.createElement
      const id = React.useId().replace(/[^a-zA-Z0-9_-]/g, '') + 'arrow'
      const names = [...new Set(edges.flatMap(e => [e.a, e.b]))]
      const width = sequence ? names.length * 152 : 530, height = edges.length * 54 + 60
      const blue = 'var(--dsw-static-blue-500, #4385d7)'
      const label = (s, x, y, limit = 18) => h('text', { x, y, textAnchor: 'middle', fontSize: 12, fill: T.label },
        h('title', {}, s), s.length > limit ? s.slice(0, limit-1) + '…' : s)
      const node = (s,x,y) => h('g', {}, h('rect', { x: x-70, y: y-16, width: 140, height: 32, rx: 7, fill: T.hoverBg, stroke: T.border }), label(s,x,y+4, /[^\x00-\x7f]/.test(s) ? 10 : 18))
      return h('div', { style: { overflow: 'auto', maxHeight: 560, ...box } },
        h('svg', { width, height, role: 'img', 'aria-label': edges.map(e => [e.a,e.label,e.b].join(' → ')).join('\n'), style: { display: 'block', margin: 'auto' } },
          h('defs', {}, h('marker', { id, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto' },
            h('path', { d: 'M0 0 L8 4 L0 8 Z', fill: blue }))),
          sequence && names.map((s,i) => h('g', { key: s }, node(s,76+152*i,22),
            h('line', { x1: 76+152*i, x2: 76+152*i, y1: 38, y2: height, stroke: T.borderStrong, strokeDasharray: '4 4' }))),
          edges.map(({a,b,label: text},i) => {
            const y = (sequence ? 78 : 36) + i * 54, x = sequence ? names.indexOf(a)*152+76 : 150, end = sequence ? names.indexOf(b)*152+76 : 380
            return h('g', { key: i }, !sequence && node(a,80,y), !sequence && node(b,450,y),
              h('line', { x1: x, y1: y, x2: end, y2: y, stroke: blue, strokeWidth: 1.4, markerEnd: 'url(#' + id + ')' }),
              label((sequence ? (i+1) + ' · ' : '') + text, (x+end)/2, y-7, 18))
          })))
    }

    function ActivityReports({ report, activity, page, sessionId, visible, openFile, closed, onSelectPage }) {
      const h = React.createElement, t = studioText
      const feed = useActivityFeed(sessionId, page, visible)
      const { checks, impact, links, sequence, artifacts, metrics, plan } = report
      const [downloadError, setDownloadError] = React.useState('')
      const [previewUrl, setPreviewUrl] = React.useState('')
      React.useEffect(() => {
        setPreviewUrl(feed.live?.preview || '')
      }, [sessionId, feed.scope, feed.live])
      const [actionNote, setActionNote] = React.useState('')
      const [actionBusy, setActionBusy] = React.useState('')
      const muted = { fontSize: 12, color: T.secondary, overflowWrap: 'anywhere' }
      const spread = { display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }
      const note = text => h('div', { style: muted }, text)
      const card = (key, ...children) => h('div', { key, style: { borderRadius: 11, background: page === 'overview' ? 'transparent' : T.subtle, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 9, padding: page === 'overview' ? '5px 1px' : '14px 16px', overflowWrap: 'anywhere' } }, ...children)
      const dot = (color) => h('span', {
        'aria-hidden': true,
        style: { width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0, display: 'inline-block' },
      })
      const hostColor = (host) => ({ dsh: T.positive, codex: '#4385d7', claude: '#d97706', cursor: '#7c3aed', opencode: '#0891b2' })[host] || T.secondary
      const taskMark = (status) => ({
        done: { icon: '✓', color: T.positive },
        review: { icon: '◎', color: '#4385d7' },
        in_progress: { icon: '▶', color: '#4385d7' },
        claimed: { icon: '●', color: T.caution },
        blocked: { icon: '!', color: T.negative },
        failed: { icon: '✕', color: T.negative },
        open: { icon: '○', color: T.secondary },
      })[status] || { icon: '·', color: T.secondary }
      const quickPreview = async (candidate) => {
        const port = candidate.targetPort
        if (!feed.scope || !port) return
        setActionBusy('preview:' + port); setActionNote('')
        try {
          const res = await studioCall(sessionId, feed.scope, 'preview', {
            ...studioPreviewArgs(candidate), confirmed: true,
          })
          setPreviewUrl(res.url || '')
          setActionNote(t('回环预览已就绪：', 'Loopback preview ready: ') + (res.url || ''))
        } catch (err) { setActionNote(err.message) }
        finally { setActionBusy('') }
      }
      const closePreview = async () => {
        if (!feed.scope) return
        setActionBusy('closePreview'); setActionNote('')
        try {
          await studioCall(sessionId, feed.scope, 'closePreview', { confirmed: true })
          setPreviewUrl('')
        } catch (err) { setActionNote(err.message) }
        finally { setActionBusy('') }
      }
      const quickExportBundle = async () => {
        if (!feed.scope) return
        setActionBusy('bundle'); setActionNote('')
        try {
          const res = await studioCall(sessionId, feed.scope, 'bundleExport', { confirmed: true })
          setActionNote(t('已安全导出环境镜像：', 'Exported portable bundle: ') + (res.bundleDigest || '').slice(0, 23) + '…')
        } catch (err) { setActionNote(err.message) }
        finally { setActionBusy('') }
      }
      const charts = (list, live) => h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(235px,100%),1fr))', gap: 10 } },
        list.map((metric,i) => h(TrendChart, { metric, live, key: i })))
      const bar = (done, total) => h('div', { style: { borderRadius: 6, height: 4, background: T.rule, overflow: 'hidden' } },
        h('div', { style: { width: (total ? done * 100 / total : 0) + '%', height: '100%', background: T.positive, transition: 'width .25s ease' } }))
      const progress = todos => {
        const done = todos.filter(task => task.status === 'completed').length
        return h('div', {}, h('div', { style: spread }, h('strong', {}, t('计划进度','Plan progress')), done + ' / ' + todos.length), bar(done,todos.length),
          todos.map((item,i) => h('div', { key: i, style: { marginTop: 6 } },
            h('span', { style: { color: item.status === 'completed' ? T.positive : T.secondary } }, item.status === 'completed' ? '✓  ' : item.status === 'in_progress' ? '▶  ' : '○  '), item.content)))
      }
      const msg = feed.error
        ? h('div', { role: 'status', 'data-rw-live-unavailable': '', style: spread },
          note([t('实时状态不可用','Live status unavailable'), feed.error, feed.checkedAt &&
            t('上次核实 ', 'Last checked ') + new Date(feed.checkedAt).toLocaleString()].filter(Boolean).join(' · ')),
          feed.retry && h('button', { type: 'button', style: buttonS, onClick: feed.retry }, t('重新核实','Check again')))
        : note(t('正在同步实时状态…','Syncing live status…'))
      // The same evidence rules apply to the compact and expanded reports.
      // These are observations from a command log, never a project verdict.
      const counts = ({ tests, partial }) => [
        tests.passed != null && tests.passed + t(' 通过',' passed'),
        tests.failed + t(' 失败',' failed'),
        tests.skipped != null && tests.skipped + t(' 跳过',' skipped'),
        tests.skipped == null && t('通过与跳过数未知','Pass and skip counts unknown'),
        partial && t('输出不完整','Partial output'),
        tests.passed === 0 && tests.failed === 0 && t('未验证','Unverified'),
      ].filter(Boolean).join(' · ')
      const render = () => {
        if (page === 'overview') {
          const actions = activity.entries
          const settled = actions.filter(e => !['preparing','running'].includes(e.status)).length
          const active = actions.find(e => ['preparing','running'].includes(e.status))
          const issue = activity.failed.at(-1) || activity.historical.at(-1)
          const latest = checks.at(-1)
          const tests = latest?.tests
          const live = feed.live
          const runningSvcs = (live?.services || []).filter(s => ['running', 'starting'].includes(s.status))
          const activeCollab = live?.activeCollab
          const collabDone = (activeCollab?.tasks || []).filter(tk => tk.status === 'done').length
          const collabTotal = (activeCollab?.tasks || []).length
          const envLabel = live?.dockerTarget
            ? (live.dockerTarget.name || live.dockerTarget.instanceId.slice(0, 12))
            : (live?.workspaceDescriptor?.source?.machineRef || feed.host || '')
          return h(React.Fragment, {},
            feed.error && msg,
            live && h('div', {
              'data-rw-live-strip': 'true',
              style: { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', fontSize: 12, color: T.secondary, padding: '2px 2px 4px' },
            },
              envLabel && h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, color: T.label } }, dot(T.positive), envLabel),
              runningSvcs.length > 0 && h('button', {
                type: 'button', onClick: () => onSelectPage?.('runtime'),
                style: { border: 0, background: 'transparent', color: T.secondary, cursor: 'pointer', padding: 0, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 },
              }, dot('#4385d7'), runningSvcs.length + t(' 个运行中预览 ↗', ' live preview ↗')),
              activeCollab && h('button', {
                type: 'button', onClick: () => onSelectPage?.('team'),
                style: { border: 0, background: 'transparent', color: T.secondary, cursor: 'pointer', padding: 0, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 },
              }, dot('#7c3aed'), activeCollab.members.length + t(' 位 Agent 协作', ' agents') + (collabTotal ? ` (${collabDone}/${collabTotal})` : ''))),
            plan.length ? card('plan',progress(plan)) : actions.length > 0 && card('calls',
              h('div', { style: spread }, h('strong', {}, active ? active.label : closed ? t('已完成','Done') : t('处理中','Working')),
                note(settled + ' / ' + actions.length)), bar(settled, actions.length)),
            tests && card('results', h('div', { style: spread, 'data-rw-test-observation': '' },
              h('strong', {}, t('测试日志','Test log')),
              h('span', { style: { color: tests.failed || latest.status === 'failed' ? T.negative : T.secondary } },
                latest.status !== 'completed' && tr(`agent.${latest.status}`) + ' · ', counts(latest)))),
            issue && card('block', h('strong', { style: { color: issue.historical ? T.secondary : T.negative } },
              (issue.historical ? t('历史失败 · ', 'Earlier failure · ') : t('需关注 · ','Attention · ')) + issue.label),
              note(issue.diagnostics[0]?.message || issue.command || tr(`agent.${issue.status}`))))
        }
        if (page === 'runtime') {
          const live = feed.live
          if (!live) return msg
          const wd = live.workspaceDescriptor
          const docker = live.dockerTarget
          const svcs = live.services || []
          const ports = live.ports || []
          const previewPorts = ports.filter(p => p.previewable)
          const envName = docker ? (docker.name || docker.instanceId.slice(0, 12)) : (wd?.source?.machineRef || feed.host || 'remote')
          return h(React.Fragment, {},
            card('services',
              h('div', { style: spread },
                h('strong', {}, t('应用预览', 'Live preview')),
                h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: T.secondary } },
                  dot(T.positive), docker ? 'Docker · ' + envName : envName)),
              !svcs.length && !previewPorts.length
                ? note(t('暂无运行中的服务。在对话里让 AI 启动项目，预览入口会自动出现在这里。', 'No live preview yet. Ask AI to start your app and it will appear here.'))
                : h('div', { style: { display: 'grid', gap: 8 } },
                  svcs.map((svc, idx) => {
                    const isLive = ['running', 'starting'].includes(svc.status)
                    const isBad = svc.status === 'failed' || svc.status === 'unknown'
                    const matchPort = isLive && previewPorts.find(p => {
                      if (p.port !== svc.port) return false
                      if (!svc.container) return p.scope === 'host' || p.scope === 'host-network'
                      return svc.containerId === feed.live?.dockerTarget?.instanceId &&
                        (p.scope === 'container-published' || p.scope === 'host-network')
                    })
                    return h('div', { key: svc.id || idx, style: { ...spread, padding: '8px 0', borderTop: idx ? '1px solid ' + T.border : 'none' } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                        dot(isLive ? T.positive : isBad ? T.negative : T.secondary),
                        h('span', { style: { fontWeight: 550 } }, svc.label),
                        svc.port && h('span', { style: muted }, ':' + svc.port)),
                      matchPort
                        ? h('button', {
                          type: 'button', style: { ...primaryBtnS, fontSize: 12, padding: '4px 12px', borderRadius: 7 },
                          disabled: !!actionBusy, 'data-rw-preview-port': matchPort.targetPort,
                          onClick: () => quickPreview(matchPort),
                        }, t('打开 ↗', 'Open ↗'))
                        : h('span', { style: muted }, isLive ? t('运行中', 'Running') : [svc.status, svc.error].filter(Boolean).join(' · ')))
                  }),
                  !svcs.length && previewPorts.slice(0, 6).map((p, i) => h('div', { key: i, style: { ...spread, padding: '8px 0', borderTop: i ? '1px solid ' + T.border : 'none' } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                      dot(T.positive),
                      h('span', { style: { fontWeight: 550 } }, p.process || t('本地服务', 'Service')),
                      h('span', { style: muted }, ':' + p.port)),
                    h('button', {
                      type: 'button', style: { ...primaryBtnS, fontSize: 12, padding: '4px 12px', borderRadius: 7 },
                      disabled: !!actionBusy, 'data-rw-preview-port': p.targetPort,
                      onClick: () => quickPreview(p),
                    }, t('打开 ↗', 'Open ↗'))))),
              previewUrl && h('div', { style: { display: 'grid', gap: 6, marginTop: 4 } },
                h('div', { style: spread },
                  h('span', { style: muted }, previewUrl),
                  h('button', { type: 'button', style: buttonS, disabled: !!actionBusy, 'data-rw-close-preview': 'true', onClick: closePreview }, t('关闭预览', 'Close preview')),
                  h('a', { href: previewUrl, target: '_blank', rel: 'noopener noreferrer', style: { fontSize: 12 } }, t('新窗口打开 ↗', 'Open tab ↗'))),
                h('iframe', { src: previewUrl, title: 'Live Preview', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', style: { width: '100%', height: 340, border: '1px solid ' + T.border, borderRadius: 8, background: '#fff' } }))),
            h('div', { style: { ...spread, padding: '4px 2px', fontSize: 12, color: T.secondary } },
              h('span', {}, actionNote || (live.bundleSummary ? t('支持一键打包当前环境，给其他机器或 Agent 复现', 'Pack this environment for another machine or Agent') : t('环境由 AI 自动维护', 'Managed automatically by AI'))),
              live.bundleSummary && h('button', {
                type: 'button', style: { ...buttonS, fontSize: 12, padding: '4px 10px' },
                disabled: actionBusy === 'bundle',
                onClick: quickExportBundle,
              }, actionBusy === 'bundle' ? t('打包中…', 'Packing…') : t('导出环境包', 'Export bundle'))))
        }
        if (page === 'impact') return !impact.length ? note(t('本轮没有记录到文件编辑。','No recorded edits.')) : [
          note(t('根据编辑片段推断，可能遗漏跨文件引用。','Inferred from edited hunks. Cross-file references may be missing.')),
          ...impact.map(item => card(item.path, h('div', { style: spread }, h('strong', {}, item.module), changeTotals(item.edits)),
            note(item.path), ...[[t('附近定义','Definitions'),item.symbols],[t('调用','Calls'),item.calls],[t('依赖','Dependencies'),item.deps],
              [t('可能受影响的调用方','Possible callers'), impact.filter(other => other !== item && other.calls.some(c => item.symbols.includes(c))).map(o => o.module)]]
              .filter(([,values]) => values.length).map(([title,values]) => h('div', { key: title }, h('span', { style: muted }, title + '  '), h('code', {}, values.slice(0, 30).join(' · ')))),
            h(RwDetails, { title: t('查看差异','Review diff') }, item.edits.map((change,i) => h(AppliedChangeView, { key: i, change }))))) ]
        if (page === 'checks') return !checks.length ? note(t('尚未识别到构建或测试结果。','No recognized build or test result.')) :
          checks.map((e,i) => {
            const tests = e.tests
            const total = !e.partial && e.status === 'completed' && tests?.skipped === 0 && tests.passed + tests.failed
            const rate = total ? (tests.passed * 100 / total).toFixed(1) + '%' : ''
            return card(i, h('div', { style: spread }, h('strong', {}, '#' + (i+1) + '  ' + e.label),
              h('span', { style: { color: e.recovered || e.historical ? T.secondary : tests?.failed || e.status === 'failed' ? T.negative : e.status === 'completed' ? T.positive : T.secondary } },
                e.recovered ? t('首次失败，随后成功','Failed, retry succeeded') : e.historical ? t('历史失败', 'Earlier failure') : tr(`agent.${e.status}`), '  ', e.duration)),
              h('code', {}, e.command), tests && h('div', { style: spread },
                h('strong', {}, t('测试日志','Test log'), rate && ' · ' + rate), counts(e)),
              !!total && bar(tests.passed,total),
              ...e.diagnostics.slice(0,10).map((d,j) => h('code', { key: j, style: { color: /error/.test(d.severity) ? T.negative : T.secondary } }, d.path + ':' + d.line + ' · ' + d.message)),
              e.output && h('details', {}, h('summary', { style: { cursor: 'pointer' } }, t('查看输出','Show output')), h('pre', { style: { whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: 260 } }, e.output.slice(-12000))))
          })
        if (page === 'metrics') return metrics.length ? h(React.Fragment, {}, note(t('按输出顺序排列，变化率比较首末样本。不同单位分开展示。','In output order. Change compares first and last in the same unit.')), charts(metrics,false))
          : note(t('未发现性能数据。可识别 QPS、P99、吞吐量和 ns/op 等输出。','No benchmark output yet. Supports QPS, P99, throughput and ns/op.'))
        if (page === 'resources') {
          if (!feed.history?.length) return msg
          const last = feed.history.at(-1)
          const size = n => (n / 1073741824).toFixed(1) + ' GiB'
          return h(React.Fragment, {}, note(feed.host + ' · ' + last.platform + t(' · 每 5 秒采样，最多保留 60 次',' · 5 s interval, up to 60 samples')),
            note(t('磁盘 ','Disk ') + size(last.disk) + ' / ' + size(last.capacity) + (last.ram ? t(' · 内存 ',' · RAM ') + size(last.ram) : '')),
            charts(resourceSeries(feed.history), true),
            !last.gpu.length && note(t('未取得 NVIDIA GPU 指标。','No NVIDIA metrics available.')),
            feed.history.length === 1 && note(t('CPU 和网络速率需要两次采样。','CPU and network rates require two samples.')))
        }
        if (page === 'team') {
          const rows = [...report.agents, ...(feed.agents || [])]
          const collab = feed.live?.activeCollab
          const tasks = collab?.tasks || []
          const doneCount = tasks.filter(tk => tk.status === 'done').length
          const liveRuns = (feed.live?.activeDispatches || []).filter(r => r.status === 'running')
          const cancellingAgents = new Set((feed.live?.activeDispatches || []).filter(r => r.status === 'cancelling').map(r => r.agentId))
          const runningAgents = new Set(liveRuns.map(r => r.agentId))
          const latestHandoff = (collab?.handoffs || []).filter(hf => hf.status === 'pending' && hf.expiresAt > Date.now()).at(-1)
          const latestMsg = (collab?.messages || []).at(-1)
          return h(React.Fragment, {},
            feed.live?.unidock?.autoInstall === false && note(t('已关闭 Unidock 自动安装。', 'Unidock auto-install is disabled.')),
            feed.live?.unidock?.status === 'error' && note(t('Unidock 自动安装失败，可手动安装 CLI。', 'Unidock auto-install failed. You can install the CLI manually.')),
            collab && card('shared-team',
              h('div', { style: spread },
                h('strong', {}, collab.title),
                note(liveRuns.length ? liveRuns.length + t(' 个运行中 · ', ' running · ') + doneCount + ' / ' + tasks.length : doneCount + ' / ' + tasks.length + t(' 完成', ' done'))),
              tasks.length > 0 && bar(doneCount, tasks.length),
              h('div', { 'data-rw-team-roster': 'true', style: { display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12 } },
                collab.members.map(m => h('span', { key: m.agentId, style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
                  dot(hostColor(m.host)),
                  h('span', {}, m.agentId),
                  cancellingAgents.has(m.agentId) ? note(t('正在取消', 'cancelling')) :
                  runningAgents.has(m.agentId) && h('span', { style: { fontSize: 11, color: T.positive } }, t('运行中', 'running'))))),
              latestHandoff && h('div', { style: { fontSize: 12, color: T.label, padding: '8px 10px', borderRadius: 8, background: T.hoverBg } },
                h('strong', { style: { marginRight: 6 } }, latestHandoff.fromAgentId + ' → ' + latestHandoff.toAgentId),
                latestHandoff.summary),
              tasks.length > 0 && h('div', { 'data-rw-team-tasks': 'true', style: { display: 'grid', gap: 2 } },
                tasks.map((tk, i) => {
                  const mark = taskMark(tk.status)
                  return h('div', {
                    key: tk.taskId,
                    style: { ...spread, padding: '7px 0', borderTop: i ? '1px solid ' + T.border : 'none' },
                  },
                    h('span', {}, h('span', { style: { color: mark.color, marginRight: 8 } }, mark.icon), tk.title),
                    tk.owner && h('span', { style: muted }, tk.owner))
                })),
              latestMsg && note(latestMsg.fromAgentId + '：' + latestMsg.text)),
            (feed.error || (!collab && !rows.length && !feed.agents)) && msg,
            !collab && !rows.length && feed.agents && card('team-empty',
              h('strong', {}, t('多 Agent 协作', 'Agent team')),
              note(feed.live?.collabOpportunity?.drivers?.length
                ? t('本机已检测到 ', 'Detected locally: ') + feed.live.collabOpportunity.drivers.map(d => d.label).join(' / ') + t(' —— 遇到复杂任务时，主 Agent 会主动询问是否拉起协同。', ' — lead agent will proactively offer collaboration on complex tasks.')
                : t('还没有进行中的协作。告诉 AI「叫 Codex 一起分工做」，进度会自动显示在这里。', 'No active team yet. Ask AI to team up with Codex or Claude and progress will appear here.'))),
            rows.map((agent,i) => card(i, h('div', { style: spread }, h('strong', {}, agent.name), h('span', { style: { color: agent.status === 'completed' ? T.positive : T.secondary, fontSize: 12 } }, ({ completed:t('已完成','Done'),running:t('进行中','Working'),failed:t('失败','Failed'),idle:t('空闲','Idle'),unknown:t('未知','Unknown') })[agent.status] || agent.status)),
              agent.stale && note(t('原会话不可用，请检查工作树绑定。', 'Original session unavailable. Check the worktree.')),
              agent.sessionId && note(agent.sessionId),
              agent.task && note(agent.task),
              agent.todos?.length > 0 && progress(agent.todos))))
        }
        if (page === 'artifacts') return artifacts.length ? h(React.Fragment, {},
          note(t('来自编辑、命令目标和回答引用。文件可能已变更或不存在。','From edits, commands and links. Files may have changed or be absent.')),
          downloadError && note(downloadError),
          artifacts.map(item => card(item.path, h('div', { style: spread }, h('strong', {}, item.path.split('/').pop()), note(item.type + ' · ' + item.source)),
            note(item.path), item.path.startsWith('/') && h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', style: buttonS, onClick: () => openFile(item.path) }, t('查看文件','View file')),
              h('button', { type: 'button', style: buttonS, onClick: () => downloadRemoteFileToClient(sessionId,item.path).catch(err => setDownloadError(err.message)) }, t('下载','Download'))))))
          : note(t('本轮尚无可识别的交付物。','No recorded deliverables.'))
        return h(React.Fragment, {},
          links.length > 0 && h('strong', {}, t('模块和调用关系','Module and call relationships')),
          links.length > 0 && note(t('根据修改片段和 AI 描述推断，未做全仓静态分析。','Inferred from changed hunks and AI descriptions.')),
          links.length > 0 && h(RelationshipMap, { edges: links }),
          sequence.length > 0 && h('strong', {}, t('时序 · AI 描述','Sequence · AI description')),
          sequence.length > 0 && h(RelationshipMap, { edges: sequence, sequence: true }),
          !links.length && !sequence.length && note(t('尚无可画出的依赖、调用或消息关系。','No recorded dependencies, calls or messages.')))
      }
      return h('div', { 'data-rw-report': page, style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 10, margin: '10px 0' } }, render())
    }


    // A command log and a check of a particular source snapshot are different
    // evidence. Never infer a passing check from the transcript or a shell exit.
    function WorkspaceReview({ sessionId, visible, files, back, close, initial, latestTurn }) {
      const h = React.createElement, t = studioText
      const [view, setView] = React.useState({})
      const request = React.useRef(null)
      const identity = React.useRef(sessionId)
      identity.current = sessionId
      const state = view.sessionId === sessionId ? view : {}
      const { info, plan, busy, error, checked, id } = state
      const result = state.result?.current === true && state.checkedTurn !== latestTurn
        ? { ...state.result, current: null } : state.result
      const job = result?.job, tests = result?.tests
      const running = ['starting', 'running', 'stopping'].includes(job?.status)
      const uncertain = job?.status === 'unknown' || job?.exitConfirmed === false || !!(id && !job)
      const load = async (op, prior) => {
        if (request.current || identity.current !== sessionId) return
        const controller = new AbortController()
        request.current = controller
        const valid = () => !controller.signal.aborted && identity.current === sessionId
        const change = data => { if (valid()) setView({ ...data, sessionId }) }
        const call = (scope, action, args) => studioCall(sessionId, scope, action, args, controller.signal)
        let target = prior?.info
        let jobId = prior?.id
        change({ info: target, busy: op, id: jobId, result: prior?.result })
        try {
          target ??= await call(null, 'info')
          if (!valid()) return
          if ((initial.runId && (initial.sessionId !== sessionId || target.sessionId !== sessionId)) ||
              (initial.scope && initial.scope !== target.scope) ||
              (initial.workspaceId && initial.workspaceId !== target.workspaceId) ||
              (initial.targetRevision && initial.targetRevision !== target.targetRevision)) {
            target = null
            throw new Error(t('工作区已变化，请重新打开原会话。', 'Workspace changed. Reopen the original session.'))
          }
          if (target.dockerTarget) throw new Error(t('当前绑定了容器，暂不支持主机 CTest。', 'Host CTest is unavailable for container targets.'))
          if (op === 'ctestPlan') {
            const preview = await call(target.scope, op, { previousJobId: prior?.result?.job?.id })
            const reviewed = prior.result?.job?.ctest?.digest
            change({ ...prior, plan: preview, error: null, result: reviewed && reviewed !== preview.digest
              ? { ...prior.result, current: false } : prior.result })
            return
          }
          if (op === 'ctestStart') {
            jobId = prior.plan.jobId
            try {
              await call(target.scope, op, { token: prior.plan.token, confirmed: true })
            } catch (e) {
              if (e.replan) {
                change({ info: target, replan: true, error: e.httpStatus === 503
                  ? t('任务索引无法写入，检查未启动。请检查宿主的磁盘空间和写入权限，再重新预览。', 'Cannot write the task index. No check started. Check host disk space and permissions, then preview again.')
                  : t('预览已过期或输入已变化，未启动检查。请重新预览。', 'Preview expired or inputs changed. No check started. Preview again.') })
                return
              }
              // The server may have launched the job even if this tab closed.
              rememberStudioJob(sessionId, target, { id: jobId })
              throw e
            }
            rememberStudioJob(sessionId, target, { id: jobId })
            if (!valid()) return
          }
          const latest = await call(target.scope, 'ctestReview', { id: jobId,
            ...(initial.runId && jobId === initial.jobId ? { runId: initial.runId } : {}) })
          if (jobId && latest.job?.id !== jobId) throw new Error(t('未找到原任务记录。', 'Original job not found.'))
          change({ info: target, result: latest, id: latest.job?.id, checkedTurn: latestTurn, checked: new Date().toLocaleTimeString() })
        } catch (e) {
          // Losing a launch response never justifies replaying the command.
          const message = {
            'Open a project with a top-level CMakeLists.txt': t('请在含 CMakeLists.txt 的项目根目录打开验收。', e.message),
            'Install CMake and CTest 3.21+ on the SSH host': t('远端需要安装 CMake 和 CTest 3.21 或以上版本。', e.message),
            'Sensitive file in CTest inputs': t('目录包含可能敏感的文件，已停止预览。', e.message),
            'CTest cannot copy links, mounts or special files': t('目录包含链接、挂载点或特殊文件，无法安全复制。', e.message),
          }
          change({ info: target, id: jobId, replan: op === 'ctestPlan', error: Object.hasOwn(message, e.message) ? message[e.message] : String(e.message) })
        } finally {
          if (request.current === controller) request.current = null
        }
      }
      React.useEffect(() => {
        if (visible === false) return
        void load('ctestReview', state.sessionId ? { id, info } : { id: initial.jobId })
        return () => { request.current?.abort(); request.current = null }
      }, [sessionId, visible])
      React.useEffect(() => {
        if (!running || busy || visible === false || plan || error) return
        const timer = setTimeout(() => load('ctestReview', state), 2500)
        return () => clearTimeout(timer)
      }, [view, visible])
      React.useEffect(() => {
        if (visible === false || result?.current !== true) return
        // Invalidate locally rather than scanning a remote tree on each focus.
        const invalidate = () => setView(old => old.result?.current === true
          ? { ...old, result: { ...old.result, current: null } } : old)
        const saved = event => { if (event.detail === sessionId) invalidate() }
        window.addEventListener?.('focus', invalidate)
        window.addEventListener?.('rw-file-saved', saved)
        return () => {
          window.removeEventListener?.('focus', invalidate)
          window.removeEventListener?.('rw-file-saved', saved)
        }
      }, [result?.current, sessionId, visible])
      const summary = result && ctestSummary(result)
      const phase = busy ? 'busy' : error ? 'error' : plan ? 'preview' : summary?.state || 'empty'
      const [icon, ink] = ({
        passed: ['check', T.positive],
        failed: ['close', T.negative], error: ['alert', T.negative],
        stale: ['alert', T.caution], incomplete: ['alert', T.caution],
        uncertain: ['alert', T.caution], unverified: ['history', T.caution],
        cancelled: ['close', T.secondary], running: ['clock', T.accent], busy: ['clock', T.accent],
      })[phase] || ['terminal', T.accent]
      const primary = plan ? 'start' : uncertain ? 'refresh' : running ? 'log' : phase === 'passed' ? 'changes' : 'plan'
      const icons = { back: 'arrowLeft', start: 'play', refresh: 'refresh', log: 'terminal', changes: 'git', plan: 'layers' }
      const button = (label, action, key) => h('button', { type: 'button', 'data-rw-check': key, disabled: !!busy,
        className: key === primary ? 'dsh-rw-cta' : undefined, onClick: action },
        icons[key] && uiGlyph(icons[key], 14), label)
      const previous = job?.ctest
      const project = info?.workspace?.split(/[\\/]/).filter(Boolean).pop() || info?.workspace
      const row = { className: 'dsh-rw-review-row' }
      return h('section', { 'data-rw-project-review': '', 'data-rw-phase': phase, style: { '--rw-ink': ink } },
        h('header', row, h('h2', {}, t('验收当前项目', 'Review current project')), button(t('返回记录', 'Back to activity'), back, 'back')),
        info && h('div', { className: 'dsh-rw-review-location' },
          h('div', row, uiGlyph('folder'), h('strong', {}, project), h('span', {}, info.host)),
          h('div', {}, t('执行目录 ', 'Execution directory '), h('code', { dir: 'auto' }, info.workspace))),
        h('div', { className: 'dsh-rw-verdict' },
          h('div', row,
            h('span', { className: 'dsh-rw-result-icon' }, uiGlyph(icon, 18)),
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { className: 'dsh-rw-check-label' }, 'CMake / CTest'),
              busy && h('strong', { role: 'status' }, busy === 'ctestStart' ? t('正在提交…', 'Submitting…') : t('正在核对…', 'Checking…')),
              error && h('strong', { role: 'alert' }, error),
              plan && h('strong', {}, t('确认检查命令', 'Review commands')),
              !busy && !plan && summary && h('strong', { role: 'status' }, summary.text),
              !busy && !plan && uncertain && !job && h('div', {}, t('尚未确认执行状态，请先核实原任务。', 'Execution unconfirmed. Query the original job first.')))),
          !plan && job && h('div', { className: 'dsh-rw-review-meta' },
            tests && h('div', { className: 'dsh-rw-review-counts' },
              ['stale','unverified'].includes(phase) && h('span', {}, t('上次结果', 'Last run')),
              h('strong', {}, t('通过 ', 'Passed ') + tests.passed + ' / ' + tests.total),
              h('span', {}, t('失败 ', 'Failed ') + tests.failed),
              h('span', {}, t('跳过 ', 'Skipped ') + tests.skipped)),
            !running && checked && !busy && h('div', {}, t('核对时间 ', 'Checked at '), checked, t(' · 不保证外部依赖和系统环境一致。', ' · External dependencies and the system environment may differ.')),
            h('details', { style: { marginTop: 4 } },
              h('summary', { style: { cursor: 'pointer' } }, t('任务 ', 'Job '), h('code', {}, job.id.slice(0, 8)),
                job.heartbeat && ' · ' + t('最后进度 ', 'Last progress ') + new Date(job.heartbeat * 1000).toLocaleString()),
              h('div', {}, job.id, job.exitCode != null ? ' · exit ' + job.exitCode : ''),
              previous && h('div', {}, t('本次输入 ', 'Inputs '), previous.files, t(' 个文件 · ', ' files · '), previous.digest),
              previous?.command && h('code', {}, previous.command))),
          plan ? h('div', { 'data-rw-ctest-plan': '' },
            h('p', {}, t('将复制 ', 'Copy '), plan.files, t(' 个文件到远端临时目录，包含未跟踪文件。', ' files to a temporary remote directory, including untracked files.'),
              ' (', Math.ceil(plan.bytes / 1024), ' KiB · ', plan.digest.slice(0, 12), ')'),
            h('pre', {}, plan.command),
            h('p', { className: 'dsh-rw-trust' }, uiGlyph('alert', 15), h('span', {}, t('不复制 .git 和顶层 build。项目脚本以当前 SSH 用户权限执行，可能访问副本以外的文件。仅运行信任的项目。', 'Excludes .git and top-level build. Project scripts run as your SSH user and can access files outside the copy. Run trusted projects only.'))),
            h('div', row,
              button(t('确认运行一次', 'Confirm one run'), () => load('ctestStart', state), 'start'),
              button(t('取消', 'Cancel'), () => setView({ ...state, plan: null }), 'cancel')))
          : h('div', row,
            !uncertain && !running && (result || state.replan) && button(job ? t('复验当前改动', 'Review rerun') : t('预览项目检查', 'Preview project check'), () => load('ctestPlan', state), 'plan'),
            (job || error) && button(uncertain ? t('核实原任务', 'Check original job') : t('重新核对', 'Refresh result'), () => load('ctestReview', state), 'refresh'),
            info && id && (!initial.scope || initial.scope === info.scope) && button(t('原任务日志', 'Job log'), () => openStudio(sessionId, {
              tab: 'jobs', jobId: id, scope: info.scope, workspaceId: info.workspaceId, targetRevision: info.targetRevision,
            }), 'log')),
          !job && !plan && !busy && !error && h('p', {}, t('适用于根目录含 CMakeLists.txt 的小型 SSH 项目，需要 CMake 和 CTest 3.21+。预览不会执行项目脚本。', 'For small SSH projects with a top-level CMakeLists.txt and CMake/CTest 3.21+. Preview does not run project scripts.'))),
        h('div', row, h('h3', {}, t('本轮编辑记录', 'Recorded edits this turn')),
          button(t('查看工作区差异', 'Workspace changes'), () => close('execution'), 'changes')),
        h('p', {}, t('下方仅列出对话中记录的修改。检查使用执行目录的文件副本。', 'Edits below come from the conversation. The check uses a copy of the execution directory.')),
        files.map(file => h('details', { key: file.path, className: 'dsh-rw-review-file' },
          h('summary', { title: file.path }, h('span', { style: { float: 'right' } }, changeTotals(file.edits)),
            info?.workspace && file.path.startsWith(info.workspace + '/') ? file.path.slice(info.workspace.length + 1) : file.path),
          file.edits.map((change, i) => h(AppliedChangeView, { key: i, change })))))
    }

    function ActivityView({ sessionId, initial, visible, openFile, close }) {
      const h = React.createElement, t = studioText
      const [selected, select] = React.useState(initial.turn ?? '')
      const [page, choose] = React.useState(initial.tab === 'review' ? 'review' : 'overview')
      const [, update] = React.useState(0)
      const source = activityChat?.(sessionId)
      React.useEffect(() => {
        if (visible === false || !source?.subscribe) return
        let timer
        const notify = () => {
          if (!timer) timer = setTimeout(() => { timer = null; update(n => n + 1) }, 250)
        }
        const unsubscribe = source.subscribe(notify)
        return () => { clearTimeout(timer); unsubscribe?.() }
      }, [sessionId, source, visible])
      const chat = source?.getSnapshot?.()
      const order = chat?.timeline?.turnOrder || []
      const turn = selected === '' ? order.at(-1) : Number(selected)
      const location = chat?.timeline?.turns?.get(turn)
      const closed = location?.status === 'closed'
      const blocks = turn == null ? [] : remoteBlocks(chat, turn)
      const activity = remoteActivity(blocks, location)
      const files = remoteTurnFiles(blocks)
      const report = activityReport(activity, files, reportContext(chat, turn))
      const edits = files.flatMap(file => file.edits)
      const commands = activity.commands
      const longest = activity.entries.reduce((max, e) => Math.max(max, e.duration ? e.ms : 0), 1)
      const passes = commands.filter(e => e.status === 'completed').length
      const prompts = new Map(chat?.navigation?.items?.().map(item => [item.turn, item.prompt]))
      const prompt = prompts.get(turn)
      const row = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
      const muted = { color: T.secondary, fontSize: 12 }
      const clip = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
      const pre = { whiteSpace: 'pre-wrap', wordBreak: 'break-word', font: '12px/1.6 ui-monospace,monospace', margin: '6px 0', background: T.bg, padding: 10, borderRadius: 6, maxHeight: 240, overflow: 'auto' }
      const heading = text => h('h3', { style: { fontSize: 13, margin: '18px 0 6px', fontWeight: 600 } }, text)
      const stat = (name, text, extra) => h('div', { style: { flex: 1, minWidth: 76 } },
        h('div', { style: muted }, name), h('div', { style: { ...row, gap: 5, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 21, fontVariantNumeric: 'tabular-nums' } }, text), extra))
      const tiny = { ...buttonS, fontSize: 12, padding: '6px 9px', border: 'none', background: T.subtle }
      if (page === 'review') return h(WorkspaceReview, { key: sessionId, sessionId, visible, files, initial, latestTurn: order.at(-1),
        back: () => choose('overview'), close })
      return h('section', { 'data-rw-studio': 'activity', style: { height: '100%', overflow: 'auto', padding: '14px 16px', boxSizing: 'border-box', color: T.label, fontSize: 13, lineHeight: 1.55 } },
        h('div', { style: { ...row, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 16, marginRight: 'auto' } }, t('AI 工作记录', 'AI activity')),
          h('button', { type: 'button', 'data-rw-review-project': '', onClick: () => choose('review'), style: { ...tiny, background: T.accentSoft, color: T.accent, fontWeight: 600 } }, t('验收项目', 'Review project')),
          h('button', { type: 'button', onClick: close, style: tiny }, t('Git 改动', 'Git changes'))),
        !['runtime', 'team', 'resources'].includes(page) && h('div', { style: { ...row, margin: '12px 0 8px', justifyContent: 'space-between', flexWrap: 'wrap' } },
          h('select', { 'aria-label': t('查看轮次', 'View turn'), value: selected, onChange: e => select(e.target.value),
            style: { ...tiny, maxWidth: '60%', textOverflow: 'ellipsis' } },
            h('option', { value: '' }, t('跟随最新一轮', 'Latest turn')),
            [...order].reverse().map(id => h('option', { key: id, value: id }, '#' + id + '  ' + (prompts.get(id) || '').slice(0, 45)))),
          blocks.length > 0 && h('span', { role: 'status', style: { color: activity.color, fontWeight: 550 } }, activity.status)),
        !['runtime', 'team', 'resources'].includes(page) && prompt && h('div', { title: prompt, style: { ...clip, marginBottom: 10, fontWeight: 500 } }, prompt),
        h('nav', { 'aria-label': t('工作报告','Reports'), style: { ...row, gap: 6, flexWrap: 'wrap', borderBottom: '1px solid ' + T.border, paddingBottom: 0, marginTop: ['runtime', 'team', 'resources'].includes(page) ? 12 : 0 } },
          ...[['overview','进展','Progress'],['runtime','预览','Preview'],['team','协作','Team']].map(([id,zh,en]) =>
            h('button', { key: id, type: 'button', 'data-rw-view': id, 'aria-pressed': page === id, onClick: () => choose(id),
              style: { ...tiny, borderBottom: '2px solid ' + (page === id ? T.accent : 'transparent'), padding: '8px 6px', marginRight: 7, borderRadius: 0, background: 'transparent', color: page === id ? T.accent : T.secondary, fontSize: 13, fontWeight: page === id ? 600 : 450 } },
              t(zh,en))),
          h('select', {
            'aria-label': t('更多细节', 'More details'),
            value: ['impact','checks','metrics','resources','artifacts','graph'].includes(page) ? page : '',
            onChange: e => e.target.value && choose(e.target.value),
            style: { ...tiny, marginLeft: 'auto', color: T.secondary, borderColor: 'transparent' },
          },
            h('option', { value: '' }, t('更多细节', 'More')),
            h('option', { value: 'impact' }, t('代码影响', 'Impact') + (report.impact.length ? ' (' + report.impact.length + ')' : '')),
            h('option', { value: 'checks' }, t('构建测试', 'Checks') + (report.checks.length ? ' (' + report.checks.length + ')' : '')),
            h('option', { value: 'metrics' }, t('性能曲线', 'Benchmarks')),
            h('option', { value: 'resources' }, t('机器资源', 'Resources')),
            h('option', { value: 'artifacts' }, t('交付文件', 'Artifacts')),
            h('option', { value: 'graph' }, t('调用架构', 'Architecture')))),
        h(ActivityReports, { key: sessionId, page, report, activity, sessionId, visible, closed, openFile, onSelectPage: choose }),
        page === 'runtime' && h(ActiveRuns, { key: 'active-' + sessionId, sessionId, visible, latestTurn: order.at(-1) }),
        page !== 'overview' ? null : !blocks.length ? h('div', { style: { ...muted, background: T.bg, padding: 18, borderRadius: 8 } },
          !chat?.timeline ? t('当前宿主没有提供对话记录。', 'Conversation history is unavailable.')
            : t('本轮暂无远程调用。AI 读取文件、编辑或运行命令后，记录会自动出现在这里。', 'Remote reads, edits and commands appear here automatically.'))
          : h('div', { key: turn },
            h('div', { style: { ...row, padding: '12px 14px', borderRadius: 11, background: T.subtle, flexWrap: 'wrap', marginTop: 10 } },
              stat(t('远程调用', 'Calls'), blocks.length),
              stat(t('编辑文件', 'Edited files'), files.length || '—', edits.length ? changeTotals(edits) : null),
              stat(t('命令成功', 'Commands passed'), commands.length ? passes + ' / ' + commands.length : '—')),
            files.length > 0 && heading(t('文件改动', 'File changes') + (files.length < edits.length ? t(' · 累计', ' · cumulative') : '')),
            files.map(file => h('details', { key: file.path, style: { borderBottom: '1px solid ' + T.border } },
              h('summary', { style: { cursor: 'pointer', padding: '8px 0', overflowWrap: 'anywhere' }, title: file.path },
                h('span', { style: { float: 'right' } }, changeTotals(file.edits)), file.path.split(/[\\/]/).pop()),
              h('div', { style: { ...muted, overflowWrap: 'anywhere' } }, file.path),
              file.edits.map((change, i) => h(AppliedChangeView, { key: i, change })))),
            heading(t('执行过程', 'Activity timeline')),
            activity.entries.map((entry, i) => {
              const bad = ['failed','stopped','timeout'].includes(entry.status)
              const color = entry.recovered || entry.historical ? T.secondary : bad ? T.negative : entry.status === 'completed' ? T.positive : T.secondary
              const diagnostic = entry.diagnostics.find(d => /error/.test(d.severity))
              const text = entry.recovered ? t('随后重试成功', 'Retry succeeded later')
                : entry.historical ? t('历史失败，后续其他命令成功', 'Earlier failure, another command succeeded later') : tr(`agent.${entry.status}`)
              const cmd = entry.command
              return h('details', { key: entry.id || i, 'data-rw-activity-event': entry.status, style: { marginLeft: 5, padding: '4px 0 9px 14px', borderLeft: '1px solid ' + T.border } },
                h('summary', { style: { listStyle: 'none', cursor: 'pointer' } },
                  h('div', { style: row },
                    h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: color, marginLeft: -19, flexShrink: 0 } }),
                    h('strong', { style: { ...clip, flex: 1, fontWeight: 500 } }, entry.label, entry.filename && ' · ' + entry.filename),
                    entry.duration && h('span', { 'aria-hidden': true, style: { width: '14%', maxWidth: 80, height: 5, background: T.hoverBg, borderRadius: 4 } },
                      h('span', { style: { display: 'block', background: color, opacity: .65, height: '100%', borderRadius: 4, width: Math.max(3, 100 * entry.ms / longest) + '%' } })),
                    h('span', { style: { ...muted, fontVariantNumeric: 'tabular-nums' } }, entry.duration), h('span', { style: { color, fontSize: 12 } }, text)),
                  cmd && h('div', { style: { ...muted, ...clip, fontFamily: 'ui-monospace,monospace' } }, cmd),
                  diagnostic && h('div', { style: { ...muted, ...clip } }, diagnostic.path + ':' + diagnostic.line + '  ' + diagnostic.message)),
                entry.facts && h('div', { style: { ...muted, overflowWrap: 'anywhere' } }, [entry.facts.host, entry.facts.cwd, entry.code == null ? '' : 'exit ' + entry.code].filter(Boolean).join(' · ')),
                cmd && h('pre', { style: pre }, cmd),
                entry.output && h('pre', { style: pre }, entry.output.slice(0, 8000) + (entry.output.length > 8000 ? '…' : '')))
            }),
            h('div', { style: muted }, t('仅统计对话中已有的工具记录。命令产生的文件变化可能未计入。', 'Based on recorded calls. Shell edits may be missing.'))))
    }


    function remoteTurnFiles(blocks) {
      const files = new Map()
      for (const block of blocks) {
        if (block.kind !== 'tool-result' || block.isError || !['rw_edit', 'rw_write_file', 'rw_append'].includes(block.name)) continue
        const change = appliedChangeMeta(block.meta)
        if (!change?.path || change.unchanged) continue
        let file = files.get(change.path)
        if (!file) {
          file = { path: change.path, edits: [] }
          files.set(change.path, file)
        }
        file.edits.push(change)
      }
      return [...files.values()]
    }
    function changeTotals(edits) {
      let added = 0, removed = 0
      for (const edit of edits) {
        if (edit.truncated || !Number.isSafeInteger(edit.additions) || !Number.isSafeInteger(edit.deletions)) {
          return React.createElement('span', { style: { color: T.muted } }, tr('change.partial'))
        }
        added += edit.additions
        removed += edit.deletions
      }
      return React.createElement('span', { style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
        React.createElement('span', { style: { color: T.positive } }, '+' + added), ' ',
        React.createElement('span', { style: { color: T.negative } }, '−' + removed))
    }
    function RemoteTurnChanges({ turn, sessionId, readChat }) {
      if (!sessionId || turn?.status !== 'closed') return null
      const chat = readChat()
      const blocks = remoteBlocks(chat, turn.turn)
      const files = remoteTurnFiles(blocks)
      const hasCommands = blocks.some(b => b.name === 'rw_exec')
      if (!files.length && !hasCommands) return null
      const activity = hasCommands && remoteActivity(blocks, turn, true)
      const summary = hasCommands && React.createElement('button', {
        type: 'button', 'data-rw-turn-activity': turn.turn,
        disabled: !SIDEBAR_RIGHT?.openTabIn, onClick: () => openStudio(sessionId, { tab: 'activity', turn: turn.turn }),
      }, React.createElement('strong', {}, uiGlyph('terminal', 15), studioText('远程命令', 'Remote commands')),
      React.createElement('span', {}, activity.commands.filter(c => c.status === 'completed').length + ' / ' + activity.commands.length + studioText(' 成功', ' passed')),
      React.createElement('span', { style: { color: activity.color } }, activity.status),
      React.createElement('span', { style: { marginLeft: 'auto', color: T.secondary } }, studioText('查看过程 ›', 'Activity ›')))
      const latest = chat?.timeline?.turnOrder?.at(-1)
      const review = (latest == null || latest === turn.turn) && SIDEBAR_RIGHT?.openTabIn && React.createElement('button', {
        type: 'button', 'data-rw-review-turn': turn.turn, onClick: () => openStudio(sessionId, { tab: 'review', turn: turn.turn }),
      }, uiGlyph('layers', 15), studioText('验收当前项目', 'Review current project'))
      if (!files.length) return review ? React.createElement('div', {}, summary, review) : summary
      const controller = SIDEBAR_RIGHT || remoteIdeController
      const edits = files.flatMap(file => file.edits)
      return React.createElement('section', {
        'data-rw-turn-changes': turn.turn,
        style: { background: T.subtle, borderRadius: 12, padding: '3px 5px', margin: '12px 0', fontSize: 13, minWidth: 0, overflow: 'hidden' },
      }, React.createElement(RwDetails, {
        icon: uiGlyph('file', 14), title: tr('change.turn', { n: files.length }),
        accessory: React.createElement('span', { style: { paddingRight: 10 } },
          edits.length > files.length ? tr('change.cumulative') + ' ' : '', changeTotals(edits)),
      }, files.map(file => React.createElement('div', { key: file.path, style: { borderTop: '1px solid ' + T.border } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px' } },
          React.createElement('button', {
            type: 'button', 'data-rw-turn-file': file.path, title: file.path,
            disabled: !controller?.openResourceIn,
            style: { ...buttonS, flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', textAlign: 'left' },
            onClick: () => controller.openResourceIn(sessionId, remoteToolFileAddress(sessionId, file.path)),
          }, React.createElement('strong', {}, file.path.split(/[\\/]/).pop()),
          React.createElement('span', { style: { marginLeft: 8, color: T.muted } }, remoteParentPath(file.path))),
          file.edits.length > 1 ? changeTotals(file.edits) : null),
        file.edits.map((change, index) => React.createElement(AppliedChangeView, { key: index, change }))))), ...(summary ? [summary] : []), ...(review ? [review] : []))
    }
    function installRemoteTurnChanges(ctx) {
      ctx.inject(['uiConversation', 'sessions'], inner => {
        const conversation = inner.get('uiConversation'), sessions = inner.get('sessions')
        if (!conversation?.binding || !sessions?.binding) return
        const source = id => {
          const binding = sessions.binding(id)
          return binding && conversation.binding(binding)?.target?.('chat')
        }
        activityChat = source
        inner.effect(() => () => { if (activityChat === source) activityChat = null }, 'dsh-remote.activity-chat')
        const slots = ctx.get('slots')
        slots.inject('conversation.chat.turnTail', () => slots.register({
          name: 'conversation.chat.turnTail', id: 'dsh-remote-turn-changes',
          inject: sessionId => ({
            sessionId,
            readChat: () => source(sessionId)?.getSnapshot?.(),
          }),
        }, RemoteTurnChanges))
      })
    }


    function RemoteToolCard(props) {
      const view = remoteToolView(props)
      const failed = view.status === 'failed' || view.status === 'timeout'
      const diagnosticErrors = view.diagnostics.filter((item) => /error/.test(item.severity)).length
      const attention = failed || diagnosticErrors > 0
      const [localOpen, setLocalOpen] = React.useState(attention)
      const disclosure = props.useDisclosure ? props.useDisclosure() : null
      const [touched, setTouched] = React.useState(false)
      const open = (attention || !!view.change?.diffs.length) && !touched || (disclosure ? disclosure.expanded : localOpen)
      const setOpen = disclosure ? disclosure.setExpanded : setLocalOpen

      const [copied, setCopied] = React.useState(false)
      const copyTimer = React.useRef(null)
      React.useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])
      const title = tr(`agent.${REMOTE_TOOL_TITLES[props.toolName] || 'other'}`)
      const filePath = view.change?.path || view.args.path || view.args.file_path || ''
      const summary = props.toolName === 'rw_exec' ? view.args.command || '' : filePath || view.args.query || ''
      const color = attention ? T.negative : view.status === 'completed' ? T.positive : ['stopped', 'unknown', 'timeout'].includes(view.status) ? T.caution : T.secondary
      const bodyId = React.useId()
      const outputId = React.useId()
      const remoteController = SIDEBAR_RIGHT || remoteIdeController
      const canOpenRemote = !!props.sessionId && remoteController && (typeof remoteController.openResourceIn === 'function' || typeof remoteController.openResource === 'function')
      const canOpenPath = canOpenRemote || typeof props.openFile === 'function'
      const openPath = (path, line) => {
        const cwd = view.facts?.cwd || view.args.cwd || ''
        const absolute = /^(?:[A-Za-z]:[\\/]|[\\/])/
        const target = !absolute.test(path) && cwd ? joinRemote(cwd, path) : path
        // The Tool owner's openFile opens the HOST's local file resource. An
        // absolute SSH path can therefore preview a same-named host file (or
        // the fixture's real disk) instead of the bound remote checkout. Use
        // our session-scoped resource whenever the slot supplies its session.
        if (canOpenRemote) {
          const sessionId = props.sessionId
          const openRemote = (remotePath) => {
            const address = remoteToolFileAddress(sessionId, remotePath)
            const options = line ? { params: { line } } : undefined
            if (typeof remoteController.openResourceIn === 'function') remoteController.openResourceIn(sessionId, address, options)
            else remoteController.openResource(address, options)
          }
          if (absolute.test(target)) return openRemote(target)
          // Older PTC results may omit the command's working directory.
          return fetchWorkspaceContext(sessionId).catch(() => null).then((workspace) => {
            if (workspace?.kind === 'remote' && workspace.root) openRemote(joinRemote(workspace.root, target))
          })
        }
        // Compatibility with hosts whose keyed Tool slot has no session inject.
        if (typeof props.openFile === 'function') props.openFile(target, line ? { line } : undefined)
      }
      const copy = async () => {
        if (await copyToClipboard(view.output)) {
          setCopied(true)
          if (copyTimer.current) clearTimeout(copyTimer.current)
          copyTimer.current = setTimeout(() => setCopied(false), 1600)
        }
      }
      return React.createElement('section', { className: 'dsh-rw-agent-card', 'data-rw-agent-status': view.status, 'data-rw-agent-tool': props.toolName, style: { borderColor: attention ? T.negative : T.rule, color: T.label } },
        React.createElement('button', { type: 'button', className: 'dsh-rw-agent-header', 'aria-expanded': !!open, 'aria-controls': bodyId, onClick: () => { setTouched(true); setOpen(!open) }, title: summary },
          React.createElement(Chevron, { dir: open ? 'down' : 'right', size: 12 }),
          React.createElement(WorkbenchIcon, { name: props.toolName === 'rw_exec' ? 'terminal' : props.toolName === 'rw_search' ? 'search' : 'file' }),
          React.createElement('strong', { style: { flexShrink: 0, fontWeight: 500 } }, title),
          React.createElement('span', { className: 'dsh-rw-agent-summary', style: { color: T.secondary } }, summary),
          React.createElement('span', { style: { color, flexShrink: 0, fontSize: 11 } }, tr(`agent.${view.status}`)),
          diagnosticErrors ? React.createElement('span', { style: { color: T.danger, flexShrink: 0, fontSize: 11 } }, tr('agent.diagnosticErrors', { n: diagnosticErrors })) : null,
          view.code != null && view.code >= 0 ? React.createElement('span', { style: { color, flexShrink: 0, fontSize: 11 } }, tr('agent.exit', { code: view.code })) : null),
        open ? React.createElement('div', { id: bodyId, style: { borderTop: '1px solid ' + T.border } },
          React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', padding: '6px 10px', fontSize: 11, color: T.muted, alignItems: 'center' } },
            view.facts?.host ? React.createElement('span', {}, 'SSH · ' + view.facts.host) : null,
            view.facts?.cwd || view.args.cwd ? React.createElement('span', { className: 'dsh-rw-path', style: { flex: 1 }, title: view.facts?.cwd || view.args.cwd }, view.facts?.cwd || view.args.cwd) : null,
            view.code != null ? React.createElement('span', { style: { color } }, tr('agent.exit', { code: view.code })) : null,
            view.facts && Number.isFinite(view.facts.durationMs) ? React.createElement('span', {}, tr('agent.duration', { n: (view.facts.durationMs / 1000).toFixed(1) })) : null,
            view.output ? React.createElement(WorkbenchAction, { icon: 'copy', label: copied ? tr('explorer.copied') : tr('workbench.copyContent'), onClick: copy }) : null,
            props.inspect ? React.createElement('button', { type: 'button', className: 'dsh-rw-btn', style: { ...buttonS, padding: '3px 6px', fontSize: 11 }, onClick: props.inspect }, tr('agent.inspect')) : null),
          filePath && canOpenPath ? React.createElement('button', { type: 'button', className: 'dsh-rw-agent-diagnostic', style: { margin: '0 10px' }, onClick: () => openPath(filePath) }, filePath) : null,
          view.diagnostics.length ? React.createElement('div', { style: { padding: '6px 12px', borderTop: '1px solid ' + T.border } },
            React.createElement('strong', { style: { fontSize: 12 } }, tr('agent.diagnostics') + ' · ' + view.diagnostics.length),
            view.diagnostics.map((item, index) => React.createElement('button', { key: index, type: 'button', className: 'dsh-rw-agent-diagnostic', disabled: !canOpenPath, 'aria-label': tr('agent.open', item), onClick: () => openPath(item.path, item.line), style: { color: /error/.test(item.severity) ? T.danger : T.warn } }, item.path + ':' + item.line + ':' + item.column + ' · ' + item.message))) : null,
          view.change ? React.createElement(AppliedChangeView, { change: view.change }) : null,
          !view.change && view.status === 'completed' && props.toolName === 'rw_edit' && typeof (view.args.old ?? view.args.old_string) === 'string' ? React.createElement('div', { style: { borderTop: '1px solid ' + T.border, fontSize: 11 } },
            React.createElement('div', { style: { padding: '5px 12px', color: T.muted } }, tr('change.legacy')),
            React.createElement('div', { style: { padding: '4px 12px', color: T.muted } }, tr('agent.before')),
            React.createElement('pre', { className: 'dsh-rw-agent-output', style: { color: T.danger } }, String(view.args.old ?? view.args.old_string).slice(0, 20000)),
            React.createElement('div', { style: { padding: '4px 12px', color: T.muted } }, tr('agent.after')),
            React.createElement('pre', { className: 'dsh-rw-agent-output', style: { color: T.ok } }, String(view.args.new ?? view.args.new_string ?? '').slice(0, 20000))) : null,
          view.output ? React.createElement('pre', { id: outputId, className: 'dsh-rw-agent-output', tabIndex: 0, 'aria-label': tr('agent.raw'), style: { background: T.bg } }, view.output.slice(0, 100000)) : null,
          view.output.length > 100000 ? React.createElement('div', { style: { padding: 8, fontSize: 11, color: T.warn } }, tr('agent.truncated')) : null,
        ) : null,
      )
    }

    // Optional IDE shell. DOM stays owned by the host React roots: only public
    // session markers and reversible geometry attributes are used for docking.
    // Design reference: MIT dsh-gufa-code (Jeff nan); no host sources patched.
    const REMOTE_IDE_KEY = 'dsh-remote.ide-layout.v1'
    const remoteIdeWatchers = new Set()
    let remoteIdeController = null
    function remoteIdeRead() {
      try {
        const value = JSON.parse(window.localStorage.getItem(REMOTE_IDE_KEY) || '{}')
        return { enabled: value.enabled === true, left: Number(value.left) || 240, right: Number(value.right) || 400 }
      } catch { return { enabled: false, left: 240, right: 400 } }
    }
    let remoteIdeState = remoteIdeRead()
    // Issue #279: whether the IDE-mode BUTTON is offered at all. A separate
    // preference from `remoteIdeState.enabled` (the layout choice) — hiding
    // the button must not tear down an IDE session the user is already in.
    const IDE_TOGGLE_KEY = 'dsh-remote.ide-toggle-visible'
    const ideToggleWatchers = new Set()
    let ideToggleVisible = (() => {
      try { return window.localStorage.getItem(IDE_TOGGLE_KEY) !== '0' } catch { return true }
    })()
    function ideToggleSetVisible(visible) {
      ideToggleVisible = !!visible
      try { window.localStorage.setItem(IDE_TOGGLE_KEY, ideToggleVisible ? '1' : '0') } catch { /* session-only */ }
      for (const fn of ideToggleWatchers) fn()
    }
    function useIdeToggleVisible() {
      const [visible, setVisible] = React.useState(ideToggleVisible)
      React.useEffect(() => {
        const update = () => setVisible(ideToggleVisible)
        ideToggleWatchers.add(update); update()
        return () => ideToggleWatchers.delete(update)
      }, [])
      return visible
    }
    function remoteIdeSet(change) {
      remoteIdeState = { ...remoteIdeState, ...change }
      try { window.localStorage.setItem(REMOTE_IDE_KEY, JSON.stringify(remoteIdeState)) } catch { /* private browsing */ }
      for (const fn of remoteIdeWatchers) fn()
    }
    function remoteIdeWidths(width, preferred) {
      // Width preferences are never overwritten by a temporary small viewport.
      const available = Math.max(0, Number(width) || 0)
      const left = Math.max(180, Math.min(380, Number(preferred.left) || 240, available - 320 - 280 - 12))
      const right = Math.max(280, Math.min(700, Number(preferred.right) || 400, available - left - 320 - 12))
      return { left, right, narrow: available < 960 }
    }
    function useRemoteIdeState() {
      const [state, setState] = React.useState(remoteIdeState)
      React.useEffect(() => {
        const update = () => setState(remoteIdeState)
        remoteIdeWatchers.add(update); update()
        return () => remoteIdeWatchers.delete(update)
      }, [])
      return state
    }
    function RemoteIdeToggle(props) {
      const mirror = useSessionMirror(props.sessionId, props.useSessions)
      const state = useRemoteIdeState()
      const toggleVisible = useIdeToggleVisible()
      // Issue #279: hiding the button is a preference, not a state change —
      // the IDE session itself stays usable for users who have it on.
      if (!toggleVisible) return null
      if (!mirror && !localWorkspaceSession(props.sessionId)) return null
      const supported = !!remoteIdeController?.mounted?.getSnapshot && typeof remoteIdeController.openResourceIn === 'function'
      return React.createElement('button', {
        type: 'button', 'data-rw-ide-toggle': '', 'aria-label': tr('ide.enter'), 'aria-pressed': state.enabled,
        disabled: !supported, title: tr(supported ? 'ide.help' : 'ide.unsupported'),
        onClick: () => remoteIdeSet({ enabled: !state.enabled }),
        style: { ...buttonS, padding: '3px 7px', fontSize: 11, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 5 },
      }, React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'aria-hidden': true },
        React.createElement('rect', { x: 2, y: 3, width: 16, height: 14, rx: 2 }),
        React.createElement('path', { d: 'M6 3v14M13 3v14' })), React.createElement('span', null, tr('ide.enter')))
    }
    // The welcome tab can outlive the IDE overlay. Keep its styles mounted
    // with the tab in both layouts, including a restored native sidebar.
    const WELCOME_CSS = `
[data-rw-ide-welcome]{container-type:inline-size;width:100%;height:100%;overflow:auto;display:flex;box-sizing:border-box;color:${T.label};font:13px/1.5 ${FONT_SANS};text-align:center}
[data-rw-ide-welcome] .rw-start{width:min(312px,100%);min-width:0;margin:auto;padding:28px clamp(16px,6cqw,28px) clamp(36px,15cqw,80px);box-sizing:content-box}
[data-rw-ide-welcome] .rw-start-art{height:auto;width:118px;max-width:65%;display:block;margin:0 auto 14px}
[data-rw-ide-welcome] h1{font:610 21px/1.4 ${FONT_SANS};margin:0;letter-spacing:-.02em;overflow-wrap:anywhere;text-wrap:balance}
[data-rw-ide-welcome] .rw-place{color:${T.secondary};font:12px/1.6 ${FONT_MONO};margin:6px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-rw-ide-welcome] .rw-start-actions{margin:26px 0 20px;padding:4px;border-radius:14px;border:1px solid ${T.rule};background:${T.subtle}}
[data-rw-ide-welcome] button{display:flex;width:100%;align-items:center;gap:12px;text-align:start;color:inherit;padding:12px;min-height:44px;box-sizing:border-box;border:0;background:transparent;border-radius:10px;cursor:pointer;font:500 14px/1.45 ${FONT_SANS};overflow-wrap:anywhere}
[data-rw-ide-welcome] button>svg:first-child{color:${T.accent}}
[data-rw-ide-welcome] button>svg:last-child{margin-inline-start:auto;color:${T.secondary}}
[data-rw-ide-welcome] button:hover{background:${T.bg2}}
[data-rw-ide-welcome] button:active{background:${T.accentSoft}}
[data-rw-ide-welcome] a{display:inline-flex;gap:5px;align-items:center;color:${T.secondary};font-size:12px;padding:6px;text-decoration:none;border-radius:6px}
[data-rw-ide-welcome] a:hover{color:${T.accent};text-decoration:underline}
[data-rw-ide-welcome] :is(a,button):focus-visible{outline:2px solid ${T.accent};outline-offset:2px}
@container (max-width:260px){[data-rw-ide-welcome] button{padding:10px 7px;gap:7px;font-size:13px}[data-rw-ide-welcome] h1{font-size:18px}}
`
    const REMOTE_IDE_CSS = `
[data-rw-ide-shell]{position:fixed;inset:var(--dsh-windows-titlebar-height,0px) 0 0;z-index:24;background:linear-gradient(var(--dsw-alias-bg-base,#fff),var(--dsw-alias-bg-base,#fff)),var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#222);display:flex;flex-direction:column;min-width:0;min-height:0;font-size:12px}
[data-rw-ide-header]{height:38px;min-height:38px;display:flex;align-items:center;gap:10px;padding:0 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#ddd);background:linear-gradient(var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#fff)),var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#fff))),var(--dsw-alias-bg-layer-1,#fff)}
[data-rw-ide-title]{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
[data-rw-ide-body]{flex:1;min-height:0;min-width:0;display:grid}
[data-rw-ide-tree]{min-width:0;min-height:0;overflow:hidden;display:flex;flex-direction:column;border-right:1px solid var(--dsw-alias-border-l2,#ddd)}
[data-rw-ide-tree]>div{flex:1;min-height:0}
[data-rw-ide-tree] [data-rw-explorer-toolbar]{flex-wrap:wrap}
/* Electron drag regions can intercept clicks even behind an overlay. */
[data-rw-ide-tree] [data-rw-explorer-toolbar],[data-rw-ide-tree] [data-rw-explorer-toolbar] button,[data-rw-ide-header] button{-webkit-app-region:no-drag}
[data-rw-explorer-title]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-rw-studio-tree],[data-rw-studio-file]{flex-shrink:0;white-space:nowrap}
[data-rw-ide-header] button{border:0;background:transparent;padding:5px 9px;color:${T.secondary};font:500 12px/1.4 ${FONT_SANS};cursor:pointer;border-radius:7px;white-space:nowrap}
[data-rw-ide-header] button:hover{color:${T.label};background:${T.subtle}}
[data-rw-ide-header] [aria-pressed=true],[data-rw-ide-header] [aria-expanded=true]{color:${T.accent};background:${T.accentSoft}}
[data-rw-ide-navigation]{margin-right:auto}
[data-rw-ide-header] button:focus-visible{outline:2px solid ${T.accent}}
[data-rw-ide-seat]{min-width:0;min-height:0;position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden}
[data-rw-ide-placeholder]{max-width:320px;padding:24px;line-height:1.7;text-align:center;color:var(--dsw-alias-label-tertiary,#777)}
[data-rw-ide-divider]{width:6px;cursor:col-resize;touch-action:none;position:relative;outline:none;z-index:1;background:linear-gradient(var(--dsw-alias-bg-base,#fff),var(--dsw-alias-bg-base,#fff)),var(--dsw-alias-bg-layer-1,#fff)}
[data-rw-ide-divider]:hover,[data-rw-ide-divider]:focus-visible{background:var(--dsw-static-blue-500,#3b82f6)}
[data-rw-ide-editor],[data-rw-ide-chat]{position:fixed!important;top:var(--rw-ide-y)!important;left:var(--rw-ide-x)!important;right:auto!important;bottom:auto!important;width:var(--rw-ide-w)!important;height:var(--rw-ide-h)!important;max-width:none!important;max-height:none!important;margin:0!important;z-index:36!important;box-sizing:border-box!important;background:linear-gradient(var(--dsw-alias-bg-base,#fff),var(--dsw-alias-bg-base,#fff)),var(--dsw-alias-bg-layer-1,#fff);border-radius:0!important;overflow:hidden!important;transition:none!important}
[data-rw-ide-editor]{--dsh-sidebar-width:var(--rw-ide-w)!important;border-right:1px solid var(--dsw-alias-border-l2,#ddd)}
[data-rw-ide-editor] [data-sidebar-right-mode],[data-rw-ide-editor] [data-sidebar-right-toggle]{display:none!important}
[data-rw-ide-chat]{--dsh-chat-user-width:calc(var(--rw-ide-w) - 48px)!important;--dsh-conversation-column-width:var(--rw-ide-w)!important;border-left:1px solid var(--dsw-alias-border-l2,#ddd)}
[data-rw-ide-chat] [data-conversation-content]{--dsh-chat-content-width:calc(var(--rw-ide-w) - 48px)!important;--dsh-composer-card-max-width:calc(var(--rw-ide-w) - 16px)!important}
[data-rw-ide-chat] [data-conversation-header-leading]{display:none!important}
[data-rw-ide-editor][data-rw-ide-hidden],[data-rw-ide-chat][data-rw-ide-hidden]{visibility:hidden!important;pointer-events:none!important}
[data-rw-ide-navigation]{display:flex;gap:3px}
[data-rw-ide-navigation] button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover,#eee);font-weight:600}
@media(max-width:600px){[data-rw-ide-header]{gap:5px;padding:0 6px}[data-rw-ide-title]{display:none}[data-rw-ide-header] button{font-size:11px!important;padding:4px 6px!important}}
/* macOS desktop (titleBarStyle hiddenInset) floats the native traffic lights at
 * x 16..68 over the window's top strip, which this shell's header covers. That
 * strip is 48px tall and its chrome sits on the y=25 centre line (28px controls
 * at top:11), so the header takes the same height and one pixel of top padding
 * (at 38px the title sat ~6px above the lights, and plain 48px centring left it
 * ~1px high). Pad the leading edge by the 88px the host keeps for its fullscreen
 * panels (lights end at 68, then 20px of air). Fullscreen hides the lights, so
 * the ordinary 38px header and 12px inset return. The selector out-specifies the
 * narrow-mode shorthand above, which stays in effect for its right inset. */
html[data-platform='darwin'] [data-rw-ide-header]{height:48px;min-height:48px;padding-top:1px;padding-left:88px}
html[data-platform='darwin'][data-fullscreen] [data-rw-ide-header]{height:38px;min-height:38px;padding-top:0;padding-left:12px}
/* Reversible IDE-only header adapter for DSH 0.2.1/0.2.2.
 * Uses published slot/DOM markers rather than compiled class names.
 * Removing data-rw-ide-chat restores all native host styles automatically. */
[data-rw-ide-chat] header[data-window-drag]{display:flex!important;flex-direction:column!important;flex:none!important;gap:0!important;min-height:0!important;height:auto!important;padding:10px 12px 0!important;box-sizing:border-box!important;overflow:visible!important}
[data-rw-ide-chat] header[data-window-drag] div:has(>[data-conversation-header-corner]){display:grid!important;grid-template-columns:minmax(0,1fr) auto!important;grid-template-rows:auto auto!important;align-items:start!important;gap:6px 4px!important;min-width:0!important;width:100%!important;padding:0!important;min-height:0!important;container-type:normal!important}
[data-rw-ide-chat] header[data-window-drag] div:has(>nav){display:flex!important;flex-direction:column!important;align-items:stretch!important;gap:5px!important;grid-column:1!important;grid-row:1!important;min-width:0!important;max-width:100%!important;margin:0!important;padding:0!important;mask-image:none!important;overflow:visible!important}
[data-rw-ide-chat] header[data-window-drag] nav{display:flex!important;min-width:0!important;max-width:100%!important;overflow:hidden!important}
[data-rw-ide-chat] header[data-window-drag] nav>span{min-width:0!important;max-width:100%!important;flex-shrink:1!important}
[data-rw-ide-chat] header[data-window-drag] nav>span>span:last-child{min-width:0!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
[data-rw-ide-chat] header[data-window-drag] div:has(>[data-slot="conversation.session.header.actions"]){display:flex!important;flex-wrap:wrap!important;gap:5px!important;align-items:center!important;min-width:0!important;max-width:100%!important;margin:0!important;padding:0!important}
[data-rw-ide-chat] header[data-window-drag] div:has(>[data-slot="conversation.session.header.utilities"]){display:flex!important;flex-wrap:wrap!important;align-items:center!important;gap:5px!important;grid-column:1/-1!important;grid-row:2!important;min-width:0!important;max-width:100%!important;margin:0!important;padding:0!important}
[data-rw-ide-chat] header[data-window-drag] [data-dsh-remote-chip]{max-width:100%!important;min-width:0!important;flex-shrink:1!important}
[data-rw-ide-chat] [data-conversation-header-corner]{grid-column:2!important;grid-row:1!important;align-self:start!important;min-width:0!important;margin:0!important;padding:0!important}
[data-rw-ide-chat] header[data-window-drag] div:has(>[data-conversation-tabs]){display:flex!important;flex-wrap:nowrap!important;align-items:flex-end!important;gap:8px!important;min-width:0!important;width:100%!important;margin:6px 0 0!important;padding:0!important;min-height:32px!important;position:relative!important}
[data-rw-ide-chat] [data-conversation-tabs]{display:flex!important;flex-wrap:nowrap!important;align-items:stretch!important;gap:16px!important;flex:1!important;min-width:0!important;max-width:100%!important;overflow-x:auto!important;scrollbar-width:none!important}
[data-rw-ide-chat] [data-conversation-tabs]>[role="tab"]{flex:none!important;min-height:32px!important;margin:0!important;padding:7px 2px 8px!important;box-sizing:border-box!important}
[data-rw-ide-chat] header[data-window-drag] button{max-width:100%}
/* The shell already has a persistent Return to standard mode action. */
[data-rw-ide-chat] [data-rw-ide-toggle]{display:none!important}

/* Keep the default conversation header compact; preserve every extension
 * action behind the shell's explicit Chat tools disclosure. */
[data-rw-ide-chat]:not([data-rw-ide-tools-expanded]) header[data-window-drag] div:has(>[data-slot="conversation.session.header.actions"]),
[data-rw-ide-chat]:not([data-rw-ide-tools-expanded]) header[data-window-drag] div:has(>[data-slot="conversation.session.header.utilities"]){display:none!important}
[data-rw-ide-chat]:not([data-rw-ide-tools-expanded]) header[data-window-drag] div:has(>[data-conversation-header-corner]){grid-template-rows:auto!important}

`
    // Returns a disposer that restores only the attributes/variables we own.
    // No innerHTML, appendChild, React portal, clone or second conversation.
    function remoteIdeDock(node, kind) {
      const marker = 'data-rw-ide-' + kind
      const names = [marker, 'data-rw-ide-hidden', 'data-rw-ide-tools-expanded', 'inert']
      const attrs = names.map(name => [name, node.getAttribute(name)])
      const vars = ['--rw-ide-x', '--rw-ide-y', '--rw-ide-w', '--rw-ide-h']
      const values = vars.map(name => [name, node.style.getPropertyValue(name), node.style.getPropertyPriority(name)])
      return {
        node,
        position(rect, visible) {
          // Geometry first, marker second: the marker makes the node position:fixed
          // with width/height read from these variables. Adding it before they exist
          // produced an auto-sized fixed box, collapsing the conversation scrollport
          // and resetting its remembered position to the start of the conversation.
          const dimensions = [rect.left, rect.top, rect.width, rect.height]
          vars.forEach((name, i) => {
            const value = Math.max(0, dimensions[i]) + 'px'
            if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value)
          })
          node.setAttribute(marker, '')
          node.toggleAttribute('data-rw-ide-hidden', !visible)
          if (visible) {
            // Respect an original inert value, and otherwise remove our own.
            const original = attrs.find(([name]) => name === 'inert')[1]
            if (original == null) node.removeAttribute('inert')
            else node.setAttribute('inert', original)
          } else node.setAttribute('inert', '')
        },
        dispose() {
          for (const [name, value] of attrs) { if (value == null) node.removeAttribute(name); else node.setAttribute(name, value) }
          for (const [name, value, priority] of values) { if (value) node.style.setProperty(name, value, priority); else node.style.removeProperty(name) }
        },
      }
    }
    function WorkspaceIllustration() {
      const h = React.createElement
      // A folder of source files. Keep the drawing small and independent
      // of the host palette, with no status badge implying a live connection.
      return h('svg', { viewBox: '0 0 124 92', 'aria-hidden': true, className: 'rw-start-art',
        fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('ellipse', { cx: 62, cy: 79, rx: 35, ry: 3.5, fill: '#6584eb', opacity: .12 }),
        h('g', { transform: 'rotate(-6 60 48)' },
          h('path', { d: 'M22 32a7 7 0 0 1 7-7h19l8 8h36a7 7 0 0 1 7 7v29a7 7 0 0 1-7 7H29a7 7 0 0 1-7-7Z', fill: '#496bd6' }),
          h('rect', { x: 35, y: 20, width: 51, height: 50, rx: 5, transform: 'rotate(-8 61 45)', fill: '#cddafb', stroke: '#95b0f2' }),
          h('g', { transform: 'rotate(12 67 41)' },
            h('rect', { x: 43, y: 12, width: 49, height: 50, rx: 5, fill: '#f8fbff', stroke: '#9cb7f4' }),
            h('path', { d: 'M52 21h14m5 0h6m-25 6h29m-29 6h7m5 0h12', stroke: '#9eb9f6', strokeWidth: 2.5 })),
          h('path', { d: 'M24 37h72c5 0 7 3 6 8l-4 24q-1 7-8 7H30q-7 0-8-7l-4-24c-1-5 1-8 6-8Z', fill: '#7c9dfb' }),
          h('path', { d: 'M20 53q42 6 81-8l-3 24q-1 7-8 7H30q-7 0-8-7Z', fill: '#6087ef' }),
          h('path', { d: 'm49 50 7 6-7 6m13 0h10', stroke: '#fff', strokeWidth: 3.3 })),
        h('path', { d: 'M102 7q0 8-7 8 7 0 7 8 0-8 7-8-7 0-7-8Z', fill: '#9a9df4' }),
        h('path', { d: 'M15 18v8m-4-4h8m89 35v5m-2.5-2.5h5', stroke: '#9ab5f5', strokeWidth: 2 }))
    }
    function RemoteIdeWelcome(props) {
      const controller = remoteIdeController || SIDEBAR_RIGHT
      const sessionId = props?.sessionId || controller?.mounted?.getSnapshot?.()
      const tr = key => workspaceText(key, sessionId)
      // Restored tabs also render outside the IDE shell. Bindings and the
      // session list can arrive in either order after a cold start.
      useMirrorForCwd(sessionCwdFor(sessionId))
      const [, refresh] = React.useState(0)
      React.useEffect(() => {
        const unsubscribe = SESSIONS?.list?.subscribe?.(() => refresh(n => n + 1))
        return () => { if (typeof unsubscribe === 'function') unsubscribe() }
      }, [sessionId])
      const workspace = workspaceSummary(sessionId)
      const machine = !workspace?.local && (workspace?.alias || workspace?.name || workspace?.host)
      const path = workspace?.remotePath || ''
      const project = path.split(/[\\/]/).filter(Boolean).pop() || path
      const place = [machine, path.length > 27 ? '…/' + project : path].filter(Boolean).join(' · ')
      const fullPlace = [machine, path].filter(Boolean).join(' · ')
      const h = React.createElement
      const action = (key, icon, label, invoke) => h('button', {
        type: 'button', 'data-rw-welcome-action': key,
        onClick: () => {
          if (sessionId && controller?.mounted?.getSnapshot?.() === sessionId) invoke()
        },
      }, uiGlyph(icon, 18), label, uiGlyph('chevron', 14))
      const browse = () => {
        const shell = document.querySelector('[data-rw-ide-shell]')
        if (shell?.getAttribute('data-rw-ide-shell') === sessionId) {
          const nav = shell.querySelector('[data-rw-ide-navigation] button')
          if (nav) nav.click()
          const tree = shell.querySelector('[data-rw-ide-tree]')
          const focus = () => {
            if (controller?.mounted?.getSnapshot?.() !== sessionId) return
            const target = tree?.querySelector('[data-rw-tree-row][tabindex="0"]') ||
              tree?.querySelector('[data-rw-tree-row]') ||
              tree?.querySelector('[data-rw-explorer-toolbar] button:not(:disabled)')
            target?.focus()
          }
          if (nav) window.requestAnimationFrame(focus)
          else focus()
        } else controller.openTabIn?.(sessionId, NATIVE_EXPLORER)
      }
      return h('article', { 'data-rw-ide-welcome': '' },
        h('style', {}, WELCOME_CSS),
        h('div', { className: 'rw-start' },
          h(WorkspaceIllustration),
          h('h1', {}, tr(workspace ? 'ide.welcomeTitle' : 'ide.welcome')),
          h('p', { className: 'rw-place', title: fullPlace, dir: 'auto' }, place || tr('ide.welcomeHint')),
          h('div', { className: 'rw-start-actions' },
            action('files', 'folder', tr('ide.guideFiles'), browse),
            workspace && !workspace.local && SIDEBAR_RIGHT?.openTabIn &&
              action('activity', 'history', tr('ide.guideAgent'), () => openStudio(sessionId, { tab: 'activity' }))),
          h('a', { href: 'https://github.com/flymysql/dsh-remote#readme', target: '_blank', rel: 'noopener noreferrer' },
            tr('ide.documentation'),
            h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
              h('path', { d: 'M3 9l6-6M3 3h6v6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' })))))
    }
    // Replace the empty guide or a redundant explorer (already in the left
    // column). Existing files, terminals and drafts
    // are untouched, and each action is fenced to the session still on screen.
    function ensureRemoteIdeWelcome(controller, sessionId) {
      if (!controller || controller.mounted?.getSnapshot?.() !== sessionId || typeof controller.active !== 'function') return false
      const tab = controller.active()
      if (typeof controller.openTabIn !== 'function') return false
      if (!tab) { controller.openTabIn(sessionId, NATIVE_WELCOME); return true }
      if (!['guide', NATIVE_EXPLORER].includes(tab.kind) || !tab.id) return false
      controller.openTabIn(sessionId, NATIVE_WELCOME, { replaceTab: tab.id })
      controller.closeIn?.(sessionId, tab.id)
      return true
    }
    function RemoteIdeShell() {
      const state = useRemoteIdeState()
      const [sessionId, setSessionId] = React.useState('')
      const [, refresh] = React.useState(0)
      const [width, setWidth] = React.useState(() => typeof window.innerWidth === 'number' ? window.innerWidth : 1280)
      const [mobilePane, setMobilePane] = React.useState('chat')
      const [toolsExpanded, setToolsExpanded] = React.useState(false)
      const toolsExpandedRef = React.useRef(false)
      toolsExpandedRef.current = toolsExpanded
      const [availability, setAvailability] = React.useState({ chat: true, editor: true })
      const [expanded, setExpanded] = React.useState([])
      const editorSeat = React.useRef(null), chatSeat = React.useRef(null), shellRef = React.useRef(null)
      const dragCleanup = React.useRef(null)
      const repositionRef = React.useRef(null)
      const controller = remoteIdeController
      const sizes = remoteIdeWidths(width, state)
      const mirror = sessionId ? workspaceSummary(sessionId) : null
      const active = !!(state.enabled && sessionId && mirror && controller)
      React.useEffect(() => {
        const update = () => {
          setSessionId(String(controller?.mounted?.getSnapshot?.() || ''))
          refresh(n => n + 1)
        }
        const unsubscribers = []
        if (controller?.mounted?.subscribe) unsubscribers.push(controller.mounted.subscribe(update))
        if (SESSIONS?.list?.subscribe) unsubscribers.push(SESSIONS.list.subscribe(update))
        mirrorWatchers.add(update); ensureMirrors(); update()
        const onResize = () => setWidth(window.innerWidth)
        window.addEventListener('resize', onResize)
        return () => { unsubscribers.forEach(dispose => dispose?.()); mirrorWatchers.delete(update); window.removeEventListener('resize', onResize); dragCleanup.current?.() }
      }, [controller])
      React.useEffect(() => { setExpanded(explorerMemory.get(sessionId)?.expanded || []); setToolsExpanded(false) }, [sessionId])
      React.useEffect(() => {
        const chat = document.querySelector('[data-rw-ide-chat]')
        chat?.toggleAttribute('data-rw-ide-tools-expanded', toolsExpanded)
      }, [active, sessionId, toolsExpanded])
      React.useEffect(() => {
        if (!active) return
        const node = document.createElement('style')
        node.setAttribute('data-rw-ide-css', '')
        node.textContent = REMOTE_IDE_CSS
        document.head.appendChild(node)
        return () => node.remove()
      }, [active])
      React.useEffect(() => {
        if (!active || !editorSeat.current || !chatSeat.current) return
        let stopped = false, frame = 0, dockChat = null, dockEditor = null
        const wasExpanded = typeof controller.isExpanded === 'function' ? controller.isExpanded() : true
        // Use the public controller so aria-hidden, focus and the tab domain
        // agree. It reveals the EXISTING editor, without opening/replacing tabs.
        if (!wasExpanded && typeof controller.toggleExpanded === 'function') controller.toggleExpanded()
        const find = (selector, attribute) => [...document.querySelectorAll(selector)].find(node => node.getAttribute(attribute) === sessionId)
        const update = () => {
          frame = 0
          if (stopped) return
          ensureRemoteIdeWelcome(controller, sessionId)
          if (!dockChat?.node.isConnected) {
            dockChat?.dispose()
            const content = find('[data-conversation-content][data-conversation-session]', 'data-conversation-session')
            const root = content?.closest('[data-phase]')
            dockChat = root ? remoteIdeDock(root, 'chat') : null
          }
          if (!dockEditor?.node.isConnected) {
            dockEditor?.dispose()
            const panel = find('[data-sidebar-right-panel][data-sidebar-right-session]', 'data-sidebar-right-session')
            dockEditor = panel ? remoteIdeDock(panel, 'editor') : null
          }
          const chatRect = chatSeat.current?.getBoundingClientRect()
          const editorRect = editorSeat.current?.getBoundingClientRect()
          if (dockChat && chatRect) { dockChat.position(chatRect, chatRect.width > 0 && chatRect.height > 0); dockChat.node.toggleAttribute('data-rw-ide-tools-expanded', toolsExpandedRef.current) }
          if (dockEditor && editorRect) dockEditor.position(editorRect, editorRect.width > 0 && editorRect.height > 0)
          const chat = !!dockChat
          const editor = !!dockEditor && dockEditor.node.getAttribute('aria-hidden') !== 'true'
          setAvailability(old => old.chat === chat && old.editor === editor ? old : { chat, editor })
        }
        const schedule = () => { if (!stopped && !frame) frame = window.requestAnimationFrame(update) }
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
        observer?.observe(editorSeat.current); observer?.observe(chatSeat.current)
        // React may replace roots during session navigation. Child-list changes
        // are coalesced, including a newly opened empty guide. Character data
        // and style attributes are not observed during token streaming.
        const mutations = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null
        mutations?.observe(document.body, { childList: true, subtree: true })
        const unsub = controller.openTabs?.subscribe?.(schedule)
        window.addEventListener('resize', schedule)
        repositionRef.current = update
        update()
        return () => {
          stopped = true; if (frame) window.cancelAnimationFrame(frame)
          if (repositionRef.current === update) repositionRef.current = null
          observer?.disconnect(); mutations?.disconnect(); unsub?.(); window.removeEventListener('resize', schedule)
          dockChat?.dispose(); dockEditor?.dispose()
          if (!wasExpanded && controller.mounted?.getSnapshot?.() === sessionId && controller.isExpanded?.()) controller.toggleExpanded?.()
        }
        // Issue #580: crossing the breakpoint or switching which narrow pane is
        // visible only moves the seats below. Re-running this effect tore the
        // dock down and bounced controller.toggleExpanded() on every 文件/编辑器/会话 switch.
      }, [active, sessionId, controller])
      // Reposition the already-mounted docks immediately when switching narrow
      // panes or crossing the breakpoint, so inert/visibility updates on commit
      // without waiting for ResizeObserver + rAF or tearing the dock down.
      React.useEffect(() => {
        if (active) repositionRef.current?.()
      }, [active, sessionId, mobilePane, sizes.narrow])
      if (!active) return null
      const updateExpanded = fn => setExpanded(old => {
        const next = typeof fn === 'function' ? fn(old) : fn
        explorerMemory.set(sessionId, { ...explorerMemory.get(sessionId), expanded: next })
        return next
      })
      const resizeBy = (side, delta) => remoteIdeSet({ [side]: Math.max(side === 'left' ? 180 : 280, Math.min(side === 'left' ? 380 : 700, sizes[side] + delta)) })
      const divider = side => React.createElement('div', {
        key: side, role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
        'aria-label': tr(side === 'left' ? 'ide.leftWidth' : 'ide.rightWidth'),
        'aria-valuemin': side === 'left' ? 180 : 280, 'aria-valuemax': side === 'left' ? 380 : 700,
        'aria-valuenow': sizes[side], 'data-rw-ide-divider': side,
        onDoubleClick: () => remoteIdeSet({ [side]: side === 'left' ? 240 : 400 }),
        onKeyDown: event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return
          event.preventDefault()
          if (event.key === 'Home') remoteIdeSet({ [side]: side === 'left' ? 240 : 400 })
          else resizeBy(side, (event.key === 'ArrowLeft' ? -16 : 16) * (side === 'left' ? 1 : -1))
        },
        onPointerDown: event => {
          if (event.button !== 0) return
          event.preventDefault(); dragCleanup.current?.()
          const start = event.clientX, initial = sizes[side]
          const move = e => remoteIdeSet({ [side]: Math.max(side === 'left' ? 180 : 280, Math.min(side === 'left' ? 380 : 700, initial + (e.clientX - start) * (side === 'left' ? 1 : -1))) })
          const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); dragCleanup.current = null }
          dragCleanup.current = end
          window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
        },
      })
      const openEditor = () => { if (!controller.isExpanded?.()) controller.toggleExpanded?.() }
      return React.createElement('section', { ref: shellRef, 'data-rw-ide-shell': sessionId, 'aria-label': tr('ide.enter') },
        React.createElement('header', { 'data-rw-ide-header': '' },
          React.createElement('span', { 'data-rw-ide-title': '', title: mirror.remotePath }, (mirror.alias ? mirrorDisplayTarget(mirror) : (mirror.name || mirror.host || '')) + ' · ' + (String(mirror.remotePath || '').split(/[\\/]/).filter(Boolean).pop() || '/')),
          sizes.narrow ? React.createElement('nav', { 'data-rw-ide-navigation': '', 'aria-label': tr('ide.enter') }, ['files', 'editor', 'chat'].map(pane => React.createElement('button', {
            key: pane, type: 'button',
            'aria-pressed': mobilePane === pane, onClick: () => setMobilePane(pane),
          }, tr({ files: 'ide.files', editor: 'ide.editor', chat: 'ide.chat' }[pane])))) : null,
          React.createElement('button', { type: 'button', 'data-rw-ide-tools-toggle': '', 'aria-expanded': toolsExpanded, title: tr('ide.toolsHint'), onClick: () => setToolsExpanded(value => !value) }, tr('ide.tools')),
          React.createElement('button', { type: 'button', 'data-rw-ide-exit': '', title: tr('ide.help'), onClick: () => remoteIdeSet({ enabled: false }) }, tr('ide.exit'))),
        React.createElement('div', { 'data-rw-ide-body': '', style: { gridTemplateColumns: sizes.narrow ? 'minmax(0,1fr)' : sizes.left + 'px 6px minmax(320px,1fr) 6px ' + sizes.right + 'px' } },
          React.createElement('aside', { 'data-rw-ide-tree': '', 'aria-label': tr('ide.files'), style: { display: sizes.narrow && mobilePane !== 'files' ? 'none' : undefined } },
            React.createElement(RemoteExplorerTab, {
              key: sessionId, scope: { sessionId }, visible: true, expanded,
              onToggleDir: path => updateExpanded(old => old.includes(path) ? old.filter(value => value !== path) : [...old, path]),
              onCollapseAll: () => updateExpanded([]),
              onOpenFile: (path, line) => { controller.openResourceIn(sessionId, remoteFileAddress(sessionId, path), Number.isSafeInteger(line) && line > 0 ? { params: { line } } : undefined); setMobilePane('editor') },
              onOpenChanges: () => { controller.openTabIn(sessionId, NATIVE_CHANGES); setMobilePane('editor') },
              onTerminalOpened: () => setMobilePane('editor'),
            })),
          sizes.narrow ? null : divider('left'),
          React.createElement('main', { ref: editorSeat, 'data-rw-ide-seat': 'editor', style: { display: sizes.narrow && mobilePane !== 'editor' ? 'none' : undefined } },
            React.createElement('div', { 'data-rw-ide-placeholder': '' }, tr('ide.chooseFile'), !availability.editor ? React.createElement('div', null, React.createElement('button', { type: 'button', style: buttonS, onClick: openEditor }, tr('ide.openEditor'))) : null)),
          sizes.narrow ? null : divider('right'),
          React.createElement('aside', { ref: chatSeat, 'data-rw-ide-seat': 'chat', 'aria-label': tr('ide.chat'), style: { display: sizes.narrow && mobilePane !== 'chat' ? 'none' : undefined } },
            !availability.chat ? React.createElement('p', { 'data-rw-ide-placeholder': '', role: 'status' }, tr('ide.unavailable')) : null)))
    }
    function installRemoteIde(ctx) {
      const slots = ctx.get('slots')
      slots.inject('conversation.session.header.actions', () => slots.register({ name: 'conversation.session.header.actions', id: 'dsh-remote-ide-toggle', order: 40 }, RemoteIdeToggle))
      ctx.inject(['sidebarRight'], inner => {
        const controller = inner.get('sidebarRight')
        remoteIdeController = controller
        inner.effect(() => () => { if (remoteIdeController === controller) remoteIdeController = null }, 'dsh-remote.ide-controller')
        slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'dsh-remote-ide-shell', order: 10 }, RemoteIdeShell))
      })
    }

    function apply(ctx) {
      ensureChromeCss()
      const slots = ctx.get('slots')
      ctx.effect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        const onUnload = (event) => {
          if (!remoteDrafts.size && !settingsEditorDraft && !settingsSshDraft) return
          event.preventDefault(); event.returnValue = ''
        }
        window.addEventListener('beforeunload', onUnload)
        return () => window.removeEventListener('beforeunload', onUnload)
      }, 'dsh-remote.unsaved-drafts')
      wireLocale(ctx)
      slots.inject('tool.call.toolview', () => {
        const disposers = Object.keys(REMOTE_TOOL_TITLES).map((key) =>
          slots.register({ name: 'tool.call.toolview', key, inject: sessionId => ({ sessionId }) }, RemoteToolCard),
        )
        return () => { for (const d of disposers) if (typeof d === 'function') d() }
      })
      // Optional integrations must not gate the settings page. In particular,
      // replacement sidebars may disable the native ui-workspace package.
      ctx.inject(['sessions'], (inner) => {
        const sessions = inner.get('sessions')
        SESSIONS = sessions
        inner.effect(() => () => {
          if (SESSIONS === sessions) SESSIONS = null
        }, 'dsh-remote.sessions')
      })
      slots.inject('settings.section', () =>
        slots.register({ name: 'settings.section', id: 'dsh-remote', order: 40, label: () => tr('settings.pageTitle') }, props => React.createElement(RemoteWorkspacePage, props)),
      )
      slots.inject('settings.section.icon', () => {
        nativeSettingsIcon = true
        const dispose = slots.register({ name: 'settings.section.icon', id: 'dsh-remote' }, props => React.createElement('span', { 'data-rw-settings-icon': true, style: { display: 'inline-flex' } }, React.createElement(WorkbenchIcon, { name: 'remote', size: props.size || 16 })))
        return () => { nativeSettingsIcon = false; if (typeof dispose === 'function') dispose() }
      })
      ctx.effect(legacySettingsIcon, 'dsh-remote.legacy-settings-icon')
      for (const slot of ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.dialogs.directoryFlow']) {
        slots.inject(slot, () =>
          slots.register({ name: slot, id: 'dsh-remote', priority: -100 }, DirPicker),
        )
      }
      ctx.inject(['betterSidebar'], (inner) => {
        inner.effect(() => registerSidebarIntegration(inner), 'dsh-remote.betterSidebar')
      })
      ctx.inject(['sidebarRightTabs'], registerNativeSidebar)
      ctx.inject(['uiWorkspace'], (inner) => {
        const navigation = inner.get('uiWorkspace')
        UI_WORKSPACE = navigation
        inner.effect(() => () => {
          if (UI_WORKSPACE === navigation) { UI_WORKSPACE = null; cancelStudioResume?.() }
        }, 'dsh-remote.resume-navigation')
      })
      ctx.inject(['webTerminals'], (inner) => {
        const service = inner.get('webTerminals')
        WEB_TERMINALS = service
        inner.effect(() => () => { if (WEB_TERMINALS === service) WEB_TERMINALS = null }, 'dsh-remote.web-terminals')
      })
      ctx.inject(['sidebarRight'], (inner) => {
        const svc = inner.get('sidebarRight')
        SIDEBAR_RIGHT = svc
        inner.effect(() => routeWorkspaceFiles(svc), 'dsh-remote.workspace-files-route')
        inner.effect(() => () => { if (SIDEBAR_RIGHT === svc) SIDEBAR_RIGHT = null }, 'dsh-remote.sidebarRight')
      })
      // Issue #49: mark the remote Sessions in the sidebar's own Session list.
      // These three seats belong to the SHIPPED ui-workspace browser, so they
      // are injected (not assumed): a composition with a replacement sidebar
      // simply never declares them, and the mark is absent rather than broken.
      slots.inject('sidebar.session.row.leading', () =>
        slots.register({ name: 'sidebar.session.row.leading', id: 'dsh-remote-remote-mark', order: 5 }, RemoteSessionMark),
      )
      slots.inject('sidebar.session.row.hover', () =>
        slots.register({ name: 'sidebar.session.row.hover', id: 'dsh-remote-remote-host', order: 5 }, RemoteSessionHover),
      )
      slots.inject('conversation.session.header.utilities', () => {
        const d1 = slots.register({ name: 'conversation.session.header.utilities', id: 'dsh-remote-remote-chip', order: 15 }, RemoteSessionChip)
        const d2 = slots.register({ name: 'conversation.session.header.utilities', id: 'dsh-remote-execution-chip', order: 16 }, RemoteExecutionChip)
        return () => {
          if (typeof d1 === 'function') d1()
          if (typeof d2 === 'function') d2()
        }
      })
      slots.inject('conversation.session.panel.environment.row', () =>
        slots.register({ name: 'conversation.session.panel.environment.row', id: 'dsh-remote-environment', order: 15 }, RemoteEnvironmentRow),
      )
      installRemoteIde(ctx)
      installRemoteTurnChanges(ctx)
    }

    exports.name = name
    exports.inject = ['slots', 'locale']
    exports.apply = apply
    return module.exports
  },
})
