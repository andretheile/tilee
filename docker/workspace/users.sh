#!/bin/sh
# The users of a workspace's image, their groups, and the folders that belong to them. Run once, as root, while
# the image is built, and by the tests of crates/workspace, which make a machine like it.
#
# Every number stays what it is: volumes hold files by them. No user may have a number from 1301 to 1304, 1321 to
# 1328 and 1341 to 1348: those keep a service from the signals of its own user (crates/workspace/src/start/services.rs).
# The user 1004 and the group 1112 are nobody's.
set -eu

group() { groupadd --gid "$1" "$2"; }
# A user with a group of its own of the same number: number, name, shell, home, other groups.
user() { useradd --uid "$1" --user-group --no-create-home --home-dir "$4" --shell "$3" ${5:+--groups "$5"} "$2"; }
join() { usermod --append --groups "$2" "$1"; }
folder() { install -d -m "$1" -o "$2" -g "$3" "$4"; }
# A user whose service the runner may ask, and which others may by being in its group.
asked() { group "$1" "ask-$2" && folder 2750 root "ask-$2" "/run/board/$2"; }

folder 0755 root root /run/board
folder 0755 root root /var/lib/board

group 1100 repo           # who may write the workspace's repository
group 1101 memory         # who may enter memory/, where the assistants' notes are
group 1102 tmp-builder    # a builder run's temporary folder, of its CLI and its commands
group 1103 tmp-assistant  # the same for an assistant's
group 1104 shell          # who may run a real shell
group 1105 files          # who may write the file space
group 1106 posix-sh       # who may run /bin/sh
asked 1110 claude
asked 1111 codex
asked 1113 agy
asked 1114 script
asked 1115 work
asked 1116 quiet
asked 1117 runner
asked 1118 job
group 1119 ask-db
asked 1120 copilot
asked 1121 opencode
asked 1122 grok
asked 1123 imap
asked 1124 intake
asked 1125 browser

nologin=/usr/sbin/nologin
# The runner and the agents' CLIs, whose shell hands every command over.
user 1001 runner $nologin /home/runner repo,memory,files,shell,posix-sh,ask-claude,ask-codex,ask-grok,ask-agy,ask-copilot,ask-opencode,ask-script,ask-work,ask-quiet,ask-job,ask-db,ask-imap,ask-intake,ask-browser
cli=repo,memory,tmp-builder,tmp-assistant,ask-work,ask-quiet,ask-runner
user 1002 claude /opt/board/shim/bash /home/claude $cli
user 1003 codex /opt/board/shim/bash /home/codex $cli
user 1005 agy /opt/board/shim/bash /home/agy $cli
user 1011 copilot /opt/board/shim/bash /home/copilot $cli
user 1012 opencode /opt/board/shim/bash /home/opencode $cli
# It starts its own background service through /bin/sh (seen with 2.0.15).
user 1013 grok /opt/board/shim/bash /home/grok $cli,posix-sh
# Who runs what an agent writes: a builder's commands, an assistant's, the tiles' scripts and their jobs.
user 1006 work /bin/bash /home/work repo,tmp-builder,ask-runner,ask-db,files,shell,posix-sh
user 1007 quiet /bin/bash /home/quiet memory,tmp-assistant,ask-runner,ask-db,shell,posix-sh
user 1008 script $nologin /home/script ask-runner,ask-db,files,shell,posix-sh
user 1010 job $nologin /home/job ask-runner,ask-db,files,shell,posix-sh
# The database's server; the mail helper; a tile's own reader of a file; the browser in which a builder sees a tile.
user 1009 db $nologin /var/lib/board/db ask-db,shell,posix-sh
user 1014 imap $nologin /nonexistent
user 1015 intake $nologin /var/lib/board/intake-run
user 1016 browser $nologin /var/lib/board/browser-run

chmod 0755 /home
for who in runner claude codex grok agy copilot opencode work quiet script job; do folder 0700 "$who" "$who" "/home/$who"; done
# A new volume takes these homes over from the image, and this says that they are as this image has them.
printf '{"layout": "users", "phase": "done", "manifest": {}}\n' > /home/.board-homes
chmod 0600 /home/.board-homes
folder 2750 db ask-db /run/board/db
ln -s /run/board/db /run/postgresql
folder 0700 db db /var/lib/board/db
folder 0700 intake intake /var/lib/board/intake-run
folder 0700 browser browser /var/lib/board/browser-run
folder 2775 work repo /workspace
folder 2775 root files /files
# Where a script or a job writes the secrets that it hands back: it can reach its own file there and list none.
folder 2710 runner script /run/board/script-out
folder 2710 runner job /run/board/job-out
folder 0711 root root /run/board/home-out
folder 0755 root root /tmp/board
folder 3770 root tmp-builder /tmp/board/builder
folder 3770 root tmp-assistant /tmp/board/assistant

folder 0755 root root /var/lib/board/projects
folder 0755 root root /var/lib/board/project-runs
folder 0755 runner runner /var/lib/board/project-commands
folder 0755 root root /var/lib/board/homes
folder 0755 root root /var/lib/board/action-run
for n in 1 2; do
  # An action of a tile, which reaches the runner's proxy and neither the runner's socket nor the database.
  asked "$((1125 + n))" "action$n"
  user "$((1016 + n))" "action$n" $nologin "/var/lib/board/action-run/action$n" shell,posix-sh
  folder 0700 "action$n" "action$n" "/var/lib/board/action-run/action$n"
  folder 2710 runner "action$n" "/run/board/action$n-out"
  join runner "ask-action$n"
done
for n in 1 2 3 4; do
  # A project, with a folder that the agents' commands may read, and the user of its commands, which reads that
  # folder and no other project's.
  asked "$((1210 + n))" "project$n"
  group "$((1240 + n))" "project-read$n"
  user "$((1200 + n))" "project$n" $nologin "/var/lib/board/projects/project$n/home" ask-runner,ask-db,files,shell,posix-sh
  folder 0750 "project$n" "project-read$n" "/var/lib/board/projects/project$n"
  folder 2710 runner "project$n" "/run/board/project$n-out"
  asked "$((1230 + n))" "projcmd$n"
  user "$((1220 + n))" "projcmd$n" $nologin "/var/lib/board/project-runs/projcmd$n" "ask-db,project-read$n"
  folder 0700 "projcmd$n" "projcmd$n" "/var/lib/board/project-runs/projcmd$n"
  join work "project-read$n"
  join quiet "project-read$n"
  # A tile of a connector. The runner gives it its files through its group.
  asked "$((1410 + n))" "home$n"
  user "$((1400 + n))" "home$n" $nologin "/var/lib/board/homes/home$n" ask-runner,shell,posix-sh
  folder 0700 "home$n" "home$n" "/var/lib/board/homes/home$n"
  folder 2710 runner "home$n" "/run/board/home-out/home$n"
  join runner "ask-project$n,ask-projcmd$n,ask-home$n,home$n"
done

# The real shells are closed to the CLIs, so that one which starts a shell by its path fails instead of running a
# command as its own user.
mkdir -p -m 0755 /opt/board/shim
bash --version | head -n 1 > /opt/board/shim/VERSION
for shell in $(grep '^/' /etc/shells | xargs -n1 readlink -f | sort -u); do
  if [ "$shell" = "$(readlink -f /bin/sh)" ]; then chgrp posix-sh "$shell"; else chgrp shell "$shell"; fi
  chmod 0750 "$shell"
done

# Whatever a shell is called here, those who may start none cannot, and Grok Build only the one that it needs.
may() { setpriv --reuid="$1" --regid="$1" --init-groups test -x "$2"; }
for shell in $(grep '^/' /etc/shells); do
  for who in claude codex agy copilot opencode imap intake browser projcmd1 projcmd2 projcmd3 projcmd4; do
    if may "$who" "$shell"; then echo "$who can start $shell" >&2; exit 1; fi
  done
  if may grok "$shell" && [ "$(readlink -f "$shell")" != "$(readlink -f /bin/sh)" ]; then echo "grok can start $shell" >&2; exit 1; fi
  may work "$shell"
done
may grok /bin/sh

# A shared folder takes the number of its group; nobody else may have become somebody they are not.
test "$(id -G imap)" = 1014
test "$(id -G intake)" = 1015
test "$(id -G browser)" = 1016
for n in 1 2 3 4; do
  test "$(getent group "project-read$n" | cut -d: -f4)" = "projcmd$n,work,quiet"
  test "$(getent group "home$n" | cut -d: -f4)" = runner
done
for id in 1301 1302 1303 1304 1321 1322 1323 1324 1325 1326 1327 1328 1341 1342 1343 1344 1345 1346 1347 1348; do
  if getent passwd "$id"; then echo "the user of number $id would reach a service" >&2; exit 1; fi
done
