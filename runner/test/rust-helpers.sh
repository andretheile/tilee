#!/bin/sh
# Stands in for Python in the runner's tests, so that they run against the workspace's programs in Rust
# (crates/workspace) without a change to them:
#
#   cargo build --package tilee-workspace
#   BOARD_PYTHON=$PWD/runner/test/rust-helpers.sh pnpm --filter @tilee/runner exec vitest run test/uploads.test.ts
#
# `python3 -I -B <folder>/exec/board-repo ...` becomes `tilee-workspace board-repo ...` for the names below;
# everything else is Python's still. It goes with this folder, when the runner in Rust takes its place.
target="$(cd "$(dirname "$0")/../.." && pwd)/target/debug/tilee-workspace"
for arg in "$@"; do
  case "$arg" in
    -I|-B|-IB) ;;
    */exec/board-agy-home|*/exec/board-codex-home|*/exec/board-copilot-home|*/exec/board-grok-home|*/exec/board-opencode-home|\
    */exec/board-agy-login|*/exec/board-copilot-login|*/exec/board-agy-refuse|*/exec/board-agy-share|*/exec/board-git|\
    */exec/board-mail|*/exec/board-opencode|*/exec/board-repo|*/exec/board-upload|*/exec/board-webfetch)
      while [ "$1" != "$arg" ]; do shift; done
      shift
      exec "$target" "${arg##*/}" "$@" ;;
    *) break ;;
  esac
done
exec python3 "$@"
