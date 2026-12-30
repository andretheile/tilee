#!/bin/sh
# The programs of a workspace's image. Each is a link to tilee-workspace, which does what the name says that it is
# called by (crates/workspace/src/program.rs). Run once, as root, while the image is built, and by the tests of
# crates/workspace, which make a machine like it.
set -eu

program=/opt/board/bin/tilee-workspace
install -d -m 0755 /opt/board/shim /opt/board/runner /opt/board/runner/exec

# What stands first on the search path of an agent's program: its commands are handed over, and its own git never runs.
for name in bash sh zsh git; do ln -s "$program" "/opt/board/shim/$name"; done

# What a container is started and prepared with, its database, and the way to a service.
for name in start prep db pipe; do ln -s "$program" "/opt/board/runner/exec/board-$name"; done
# What a service starts as its user, for the runner.
for name in open terminal repo upload tidy project command intake see mail; do ln -s "$program" "/opt/board/runner/exec/board-$name"; done
# What stands around an agent's program: its home before a run, its login, the tools that it is told to use.
for name in agy-home agy-login agy-refuse agy-share codex-env codex-home copilot-home copilot-login grok-home opencode-home opencode-login webfetch; do
  ln -s "$program" "/opt/board/runner/exec/board-$name"
done

# Copies of bin/board in people's repositories that somebody changed are never updated, and they start this by Python.
cat > /opt/board/runner/exec/board_exec.py <<'END'
import os, sys
os.execv('/opt/board/runner/exec/board-pipe', ['board-pipe', *sys.argv[2:]])
END

for name in /opt/board/runner/exec/board-* /opt/board/shim/git; do
  test "$(readlink -f "$name")" = "$program"
done
