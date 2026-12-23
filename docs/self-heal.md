# Self-update recovery / 自更新修复

Stop DSH before repairing an installed package so its auto-updater and HMR do not race the repair.

```sh
node <profile>/node_modules/dsh-remote/lib/self-heal.js
```

The command reads the installed `package.json` version, re-applies the complete package tree and reports the changed file count. Restart DSH afterwards. It does not require a `node_modules/.bin` shim and does not import the broken plugin entry.

For an explicit version or an offline tarball:

```sh
node <profile>/node_modules/dsh-remote/lib/self-heal.js --version 1.2.1 --tarball /path/to/dsh-remote-1.2.1.tgz
```

`--dir <package dir>` selects another installed package root. If `self-heal.js` or `update.js` itself is missing or damaged, reinstall with the package manager instead:

```sh
dsh plugin --profile <profile> add dsh-remote@latest
```

When an update reports `update requires manual recovery`, `.dsh-remote-recovery` records a failed rollback. While this marker exists, self-heal and automatic updates fail closed: they refuse to create another backup or retry the update. The marker JSON records `backupRoot` and a `files` mapping with each file's `dest`, `backup`, `existed`, and `action`; these paths are relative to the installed package root. For `action: "restore"`, copy the named `backup` to `dest`. For `action: "delete"`, delete `dest` instead: that file did not exist before the update (`existed: false`) and has no backup.

Stop DSH, then either restore and delete files according to this persisted mapping and verify the installation, or perform a complete reinstall through the host-managed package path and verify that installation. Only after completing and verifying one of these recovery paths may you remove `.dsh-remote-recovery` and re-enable automatic updates. Do not remove the marker first merely to bypass the block; recovery must come first.

For the #512 rollout, **2.1.2 is the intermediate release**. It keeps the 2.1.1 runtime dependencies and ranges unchanged and does not include an ssh2 2.x upgrade.

For a two-stage update caused by a bundled dependency change, keeping the intermediate release on npm `latest` for at least one automatic update-check cycle does **not** mean all users have migrated. Offline installations, installations with automatic updates disabled, and installations whose update failed can all skip it. Updaters in **2.1.0 and earlier lack the #474 dependency-drift guard**; if they skip the intermediate release and directly auto-apply a dependency-changing `latest`, they can leave a mixed dependency tree. Two stages reduce this risk but do not guarantee that a direct jump is safe.

Users who missed the intermediate release must complete manual migration **before starting DSH or enabling automatic updates**. Stop DSH and keep automatic updates disabled, explicitly install the intermediate version named in the release record, then explicitly upgrade to `latest` through the host-managed install path. Only then restart DSH and re-enable automatic updates:

```sh
dsh plugin --profile <profile> add dsh-remote@<intermediate-version>
dsh plugin --profile <profile> add dsh-remote@latest
```

This migration is a required mitigation, not a technical guarantee that skipping releases is safe.

---

先停止 DSH，再修复已安装的包，避免自动更新器或 HMR 与修复并发写入。

```sh
node <profile>/node_modules/dsh-remote/lib/self-heal.js
```

命令读取已安装 `package.json` 的版本，重新应用完整文件树并报告变更文件数。完成后重启 DSH。它不依赖 `node_modules/.bin` shim，也不需要先导入已经损坏的插件入口。

显式指定版本或使用离线 tarball：

```sh
node <profile>/node_modules/dsh-remote/lib/self-heal.js --version 1.2.1 --tarball /path/to/dsh-remote-1.2.1.tgz
```

`--dir <package dir>` 可指定另一个安装根目录。如果 `self-heal.js` 或 `update.js` 本身也已缺失或损坏，请改用包管理器重装：

```sh
dsh plugin --profile <profile> add dsh-remote@latest
```

当更新报告 `update requires manual recovery` 时，`.dsh-remote-recovery` 表示回滚失败。marker 存在期间，self-heal 和自动更新都会 fail-closed（拒绝继续）：不会创建另一份备份，也不会重试更新。marker JSON 记录了 `backupRoot` 和 `files` 映射，每个文件条目包含 `dest`、`backup`、`existed` 和 `action`，路径均相对于已安装包根目录。对于 `action: "restore"`，将指定的 `backup` 复制回 `dest`；对于 `action: "delete"`，则应删除 `dest`，因为该文件在更新前不存在（`existed: false`），也没有备份，不能按恢复旧文件处理。

先停止 DSH，然后按照这份持久化映射恢复、删除文件并验证安装；或者通过宿主管理的包安装路径完整重装并验证。只有完成其中一种恢复方式并验证安装后，才能删除 `.dsh-remote-recovery` 并重新启用自动更新。不要为了绕过阻断而在恢复前先删除 marker；必须先完成恢复。

在 #512 的发布流程中，**2.1.2 是中间版**。它的运行依赖及其版本范围与 2.1.1 相同，不包含 ssh2 2.x 升级。

如果 bundled dependency 变化采用两阶段更新，中间版在 npm `latest` 上至少保留一个完整的自动更新检查周期，也**不代表**所有用户都已迁移。离线、关闭自动更新或更新失败的安装都可能跳过中间版。**2.1.0 及更早版本的更新器没有 #474 dependency drift guard**；如果这些安装跳过中间版，直接自动应用依赖发生变化的 `latest`，可能留下混合依赖树。两阶段发布只能降低风险，不能保证直接跳版安全。

错过中间版的用户必须在**启动 DSH 或启用自动更新之前**完成手动迁移。先停止 DSH 并保持自动更新关闭，显式安装发布记录中指定的中间版本，再通过宿主管理的安装路径显式升级到 `latest`；之后才能重启 DSH 并重新启用自动更新：

```sh
dsh plugin --profile <profile> add dsh-remote@<intermediate-version>
dsh plugin --profile <profile> add dsh-remote@latest
```

这项迁移是必要的风险缓解措施，不是跳版安全的技术保障。
