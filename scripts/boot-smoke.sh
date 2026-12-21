#!/usr/bin/env bash
# 启动冒烟测试（Boot smoke test）—— dsh-remote 部署后必跑
#
# 背景：v0.6.1 曾因命令名 `remote.forget-key` 违反 dsh-commands 约束
# （/^[a-z][a-z0-9_-]*$/u）导致插件树加载失败、整个 DSH Desktop 无法启动。
# 从那以后，任何"宿主半"改动部署后都必须跑本脚本验证插件树能加载。
#
# 做法：在隔离的临时 DSH_HOME 里复制 web profile，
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

case "$PROFILE" in
  .|..|*/*) echo "无效的 profile 名称" >&2; exit 1 ;;
esac
TMP="$(mktemp -d)"
PID=''
cleanup() {
  if [ -n "$PID" ]; then
    if kill "$PID" 2>/dev/null; then
      sleep 1
      kill -9 "$PID" 2>/dev/null || true
    fi
    wait "$PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "⏱  准备隔离 profile…"
mkdir -p "$TMP/harness/profiles"
PROFILE_DIR="$TMP/harness/profiles/$PROFILE"
cp -a "$SRC_HOME/profiles/$PROFILE" "$PROFILE_DIR"
NODE_BIN="$APP/app/node_modules/node/bin/node"
DEST="$PROFILE_DIR/node_modules/dsh-remote"
# Refuse a linked install before replacing any file in the temporary tree.
for dir in "$PROFILE_DIR" "$PROFILE_DIR/node_modules" "$DEST"; do
  if [ -L "$dir" ]; then
    echo "❌ 无法隔离符号链接目录 $dir" >&2
    exit 1
  fi
done
if [ ! -f "$DEST/package.json" ]; then
  echo "❌ 隔离 profile 里没有 dsh-remote" >&2
  exit 1
fi
SUBJECT="已安装 profile 里的"
if [ "${SMOKE_FROM_REPO:-0}" = "1" ]; then
  rm -rf "$DEST/lib" "$DEST/package.json" "$DEST/cordis.patch.yml"
  cp -R "$HERE/../lib" "$DEST/lib"
  cp "$HERE/../package.json" "$DEST/package.json"
  cp "$HERE/../cordis.patch.yml" "$DEST/cordis.patch.yml"
  # A healthy web server alone does not imply that this entry was loaded.
  printf '\nconsole.log("[dsh-remote] smoke entry loaded")\n' >> "$DEST/lib/boot.js"
  SUBJECT="当前仓库构建"
fi
VERSION="$("$NODE_BIN" -p 'require(process.argv[1]).version' "$DEST/package.json")"
echo "⏱  被测构建：$SUBJECT dsh-remote@$VERSION"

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
  if [ "${SMOKE_FROM_REPO:-0}" = "1" ] && ! grep -Fq '[dsh-remote] smoke entry loaded' "$LOG"; then
    echo "❌ 未加载当前仓库的插件入口" >&2
    exit 1
  fi
  if [ "${SMOKE_FROM_REPO:-0}" = "1" ] && ! cmp -s "$HERE/../lib/main.js" "$DEST/lib/main.js"; then
    echo "❌ 隔离 profile 里的 dsh-remote 已不是当前仓库构建" >&2
    exit 1
  fi
  echo "✅ 启动冒烟通过：插件树加载成功，harness 已在 :$PORT 起服务"
  exit 0
fi

echo "❌ 启动冒烟失败（插件树加载出错）："
tail -25 "$LOG" || true
exit 1
