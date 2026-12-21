#!/usr/bin/env bash
# Locate a DSH Desktop install's Resources directory.
#
# Sourced by scripts/boot-smoke.sh and scripts/dev-run.sh. Both used to hardcode
# an absolute path into the maintainer's own download folder, which meant they
# only ever worked on one machine — and in CI that turned the boot smoke test
# into a permanent no-op, so the v0.6.1 class of "the plugin tree fails to load
# and the whole app dies" stopped being covered anywhere.
#
# Resolution order:
#   1. $DSH_APP_RESOURCES                (explicit; how CI or a custom install points at one)
#   2. /Applications/DSH Desktop.app     (normal install)
#   3. ~/Applications/DSH Desktop.app
#   4. ~/Downloads/dsh-desktop/dist/*/   (a local dev build)
#
# Prints the path and returns 0; prints nothing and returns 1 when nothing usable
# is installed.

find_desktop_harness() {
  local candidates=()
  local candidate

  if [ -n "${DSH_APP_RESOURCES:-}" ]; then
    candidates+=("$DSH_APP_RESOURCES")
  fi
  candidates+=("/Applications/DSH Desktop.app/Contents/Resources")
  candidates+=("$HOME/Applications/DSH Desktop.app/Contents/Resources")
  if [ -d "$HOME/Downloads/dsh-desktop/dist" ]; then
    for candidate in "$HOME"/Downloads/dsh-desktop/dist/*/"DSH Desktop.app/Contents/Resources"; do
      if [ -d "$candidate" ]; then
        candidates+=("$candidate")
      fi
    done
  fi

  for candidate in "${candidates[@]}"; do
    if [ -f "$candidate/app/node_modules/@deepseek-ai/dsh/lib/bin.js" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}
