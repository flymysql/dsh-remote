#!/usr/bin/env bash
# 启动冒烟测试（Boot smoke test）—— dsh-remote 部署后必跑
#
# 背景：v0.6.1 曾因命令名 `remote.forget-key` 违反 dsh-commands 约束
# （/^[a-z][a-z0-9_-]*$/u）导致插件树加载失败、整个 DSH Desktop 无法启动。
# 从那以后，任何"宿主半"改动部署后都必须跑本脚本验证插件树能加载。
#
# 做法：在隔离的临时 DSH_HOME 里硬链接拷贝 web profile（快、不占额外空间），
# 用桌面自带 harness 起一个临时端口的实例，等它打出 "dsh web:"（健康）或
# "DSH entry failed"（失败），然后杀掉并清理。
#
# 用法：
#   scripts/boot-smoke.sh            # 测桌面版 web profile（默认）
#   PROFILE=xxx scripts/boot-smoke.sh
#   SMOKE_FROM_REPO=1 scripts/boot-smoke.sh   # 把当前仓库构建覆盖进隔离 profile 再测
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/desktop-harness.sh
. "$HERE/lib/desktop-harness.sh"

SRC_HOME="${DSH_HOME:-$HOME/Library/Application Support/dsh-desktop/harness}"
PROFILE="${PROFILE:-web}"
PORT="${SMOKE_PORT:-53199}"

# "Not installed here" is a SKIP, not a failure: the smoke test needs a desktop
# build and most machines — CI included — do not have one. It used to point at
# one absolute path under the maintainer's Downloads folder, so it failed (or was
# swallowed by CI's `|| echo skipped`) everywhere else and stopped covering the
# v0.6.1 "plugin tree fails to load, DSH will not start" class entirely.
# REQUIRE_SMOKE=1 makes "not installed" a failure, for a job that ought to have one.
APP="$(find_desktop_harness || true)"
if [ -z "$APP" ]; then
  echo "⏭  未找到 DSH Desktop 安装，跳过启动冒烟（用 DSH_APP_RESOURCES 指定安装位置；REQUIRE_SMOKE=1 可视为失败）" >&2
  if [ "${REQUIRE_SMOKE:-0}" = "1" ]; then
    exit 1
  fi
  exit 0
fi

TMP="$(mktemp -d)"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

echo "⏱  准备隔离 profile（硬链接拷贝，免复制大体积 node_modules）…"
mkdir -p "$TMP/harness/profiles"
if ! cp -al "$SRC_HOME/profiles/$PROFILE" "$TMP/harness/profiles/$PROFILE" 2>/dev/null; then
  cp -a "$SRC_HOME/profiles/$PROFILE" "$TMP/harness/profiles/$PROFILE"
fi

NODE_BIN="$APP/app/node_modules/node/bin/node"
DEST="$TMP/harness/profiles/$PROFILE/node_modules/dsh-remote"
# 被测对象要写明白：默认测的是已安装 profile 里的 dsh-remote（安装态）。
# SMOKE_FROM_REPO=1 时把当前仓库的构建覆盖进隔离 profile 的 dsh-remote，用来证明
# "当前这棵树"能启动。覆盖前必须先删目标文件：profile 是硬链接拷贝，就地覆盖会
# 顺着同一个 inode 改到真正的安装目录。
if [ "${SMOKE_FROM_REPO:-0}" = "1" ]; then
  if [ ! -d "$DEST" ]; then
    echo "❌ 隔离 profile 里没有 dsh-remote：$DEST" >&2
    exit 1
  fi
  rm -rf "$DEST/lib" "$DEST/package.json" "$DEST/cordis.patch.yml"
  cp -R "$HERE/../lib" "$DEST/lib"
  cp "$HERE/../package.json" "$DEST/package.json"
  cp "$HERE/../cordis.patch.yml" "$DEST/cordis.patch.yml"
  echo "⏱  被测构建：当前仓库构建 dsh-remote@$("$NODE_BIN" -p "require('$DEST/package.json').version" 2>/dev/null || echo '?')"
else
  echo "⏱  被测构建：已安装 profile 里的 dsh-remote@$("$NODE_BIN" -p "require('$DEST/package.json').version" 2>/dev/null || echo '?')"
fi

LOG="$TMP/boot.log"
echo "⏱  启动隔离 harness（port ${PORT}）…"
DSH_HOME="$TMP/harness" "$APP/app/node_modules/node/bin/node" --expose-internals \
  "$APP/app/node_modules/@deepseek-ai/dsh/lib/bin.js" web \
  --patch "$APP/dsh-desktop.patch.yml" --host 127.0.0.1 --port "$PORT" \
  >"$LOG" 2>&1 &
PID=$!

ok=0
for _ in $(seq 1 40); do
  if grep -q "DSH entry failed" "$LOG"; then break; fi
  if grep -q "dsh web: http" "$LOG"; then ok=1; break; fi
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 1
done

if [ "$ok" = 1 ]; then
  if [ "${SMOKE_FROM_REPO:-0}" = "1" ] && ! cmp -s "$HERE/../lib/main.js" "$DEST/lib/main.js"; then
    echo "❌ 隔离 profile 里的 dsh-remote 已不是当前仓库构建" >&2
    exit 1
  fi
  echo "✅ 启动冒烟通过：插件树加载成功，harness 已在 :$PORT 起服务"
  kill "$PID" 2>/dev/null || true
  sleep 1
  kill -9 "$PID" 2>/dev/null || true
  exit 0
fi

echo "❌ 启动冒烟失败（插件树加载出错）："
tail -25 "$LOG" || true
exit 1
