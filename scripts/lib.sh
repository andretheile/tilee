# Shared by add-workspace, ws, remove-workspace and connect-hub. Not meant to be run on its own.
#
# Names, per workspace handle:
#   container  board-ws-<handle>          network  board-ws-<handle>
#   volumes    board-ws-<handle>-repo (/workspace), board-ws-<handle>-home (/home: one home per user),
#              board-ws-<handle>-db (/var/lib/board/db: the database's),
#              board-ws-<handle>-files (/files: the file space)
#   preparing  board-prep-<handle>        the short-lived container that prepares the volumes; a name
#                                         no workspace's container can have
#
# Settings (environment):
#   BOARD_HUB_CONTAINER    the hub container           (default board-hub, see compose.yaml)
#   BOARD_PROVISIONER_CONTAINER  the provisioner       (default board-provisioner)
#   BOARD_WORKSPACE_IMAGE  the workspace image          (default board-workspace:latest)
#   BOARD_HUB_URL          the hub as workspaces see it (default http://hub:4400)
#   BOARD_WS_SUBNETS       the range a new workspace network takes its subnet from (default
#                          10.84.0.0/16)
#   BOARD_WS_SUBNET_SIZE   the size of each network's subnet, as a prefix length (default 28: 14
#                          addresses, of which a workspace's network uses three; 4,096 in the range)
#   BOARD_WS_ROUTES_CHECKED  only from the provisioner: the range scripts/start-provisioner checked
#                          against the host's routes at its start, or left-out (check_range_routes)

HUB_CONTAINER="${BOARD_HUB_CONTAINER:-board-hub}"
PROVISIONER_CONTAINER="${BOARD_PROVISIONER_CONTAINER:-board-provisioner}"
WORKSPACE_IMAGE="${BOARD_WORKSPACE_IMAGE:-board-workspace:latest}"
HUB_URL="${BOARD_HUB_URL:-http://hub:4400}"
WS_SUBNETS="${BOARD_WS_SUBNETS:-10.84.0.0/16}"
WS_SUBNET_SIZE="${BOARD_WS_SUBNET_SIZE:-28}"
# The settings' names in messages (scripts/start-provisioner reads them as PROVISION_SUBNETS and
# PROVISION_SUBNET_SIZE).
WS_SUBNETS_NAME=BOARD_WS_SUBNETS
WS_SUBNET_SIZE_NAME=BOARD_WS_SUBNET_SIZE
# The arithmetic of those subnets, a unit of its own.
# shellcheck source=subnets.sh
source "$(dirname "${BASH_SOURCE[0]}")/subnets.sh"
WORKSPACE_LABEL="board.workspace"
# What the provisioner makes carries board.provisioned=<machine> (scripts/add-workspace
# --managed), and its docker run never pulls an image (PULL, set by --managed; empty otherwise).
PROVISIONED_LABEL="board.provisioned"
# What scripts/join-hub makes on a machine whose hub is on another one: a container of the hub's name,
# which carries every connection there, with its volumes and its network.
LINK_LABEL="board.role=link-machine"
PULL=()

die() {
  printf '%s: %s\n' "$(basename "$0")" "$*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || die "docker is not installed or not on PATH"

# The rules for a handle, as the hub has them.
check_handle() {
  local handle="${1:-}"
  [[ -n "$handle" ]] || die "missing handle"
  [[ "$handle" =~ ^[a-z0-9][a-z0-9_-]{0,39}$ ]] || die "\"$handle\" is not a valid handle: lowercase letters, digits, - and _, at most 40 characters, starting with a letter or digit"
  [[ "$handle" != "local" ]] || die "\"local\" is reserved"
}

set_names() {
  CONTAINER="board-ws-$1"
  NETWORK="board-ws-$1"
  REPO_VOLUME="board-ws-$1-repo"
  HOME_VOLUME="board-ws-$1-home"
  DB_VOLUME="board-ws-$1-db"
  FILES_VOLUME="board-ws-$1-files"
  PREP_CONTAINER="board-prep-$1"
}

# `docker` itself, or, while a script puts things back (PUTTING_BACK=1), out of
# a Ctrl-C's reach (steady), so that what it looks at is not answered "not there" by an interruption.
PUTTING_BACK=0
docker_() {
  if [[ "$PUTTING_BACK" == 1 ]]; then steady docker "$@"; else docker "$@"; fi
}

container_exists() { docker_ container inspect "$1" >/dev/null 2>&1; }

# Stops the workspace's container and waits for it, so that its database shuts down cleanly (the
# runner stops it on SIGTERM). docker stop gives the container its own --stop-timeout (30 seconds, as
# scripts/add-workspace starts it; Docker's default of 10 for a container without one) and kills it
# only after that. Fails, with a line that says so, when the stop failed or ran out of
# time (exit 137). Needs set_names first.
stop_container() {
  container_running "$CONTAINER" || return 0
  local seconds code=""
  seconds="$(docker container inspect -f '{{if .Config.StopTimeout}}{{.Config.StopTimeout}}{{else}}10{{end}}' "$CONTAINER" 2>/dev/null || echo 10)"
  echo "Stopping $CONTAINER, so that its database shuts down cleanly (up to $seconds s)"
  if docker stop "$CONTAINER" >/dev/null 2>&1; then
    code="$(docker container inspect -f '{{.State.ExitCode}}' "$CONTAINER" 2>/dev/null || true)"
    [[ "$code" == 137 ]] || return 0
  fi
  echo "Warning: $CONTAINER did not stop in time or could not be stopped, so its database was not shut down cleanly; it recovers at its next start." >&2
  return 1
}

# Removes the workspace's container: stopped first (stop_container), and removed all the same when
# that failed. Needs set_names first.
remove_container() {
  stop_container || true
  docker rm --force "$CONTAINER" >/dev/null
}

# Prepares the volumes for the workspace image (its board-prep). With a token as $1 it also
# writes it into the runner's file; the token goes in on standard input. The database's volume and
# the file space are prepared too, when they exist (scripts/add-workspace makes them). Needs
# set_names first.
prepare_volumes() {
  local token="${1:-}"
  local args=(forward)
  if [[ -n "$token" ]]; then args+=(--token-stdin); fi
  local extra=()
  if volume_exists "$DB_VOLUME"; then extra+=(--volume "$DB_VOLUME:/var/lib/board/db"); fi
  if volume_exists "$FILES_VOLUME"; then extra+=(--volume "$FILES_VOLUME:/files"); fi
  docker rm --force "$PREP_CONTAINER" >/dev/null 2>&1 || true
  printf '%s\n' "$token" | docker run --rm --interactive ${PULL[@]+"${PULL[@]}"} \
    --name "$PREP_CONTAINER" \
    --label "$WORKSPACE_LABEL=$handle" \
    --network none \
    --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID \
    --security-opt no-new-privileges:true \
    --user 0 \
    --entrypoint /opt/board/runner/exec/board-prep \
    --volume "$REPO_VOLUME:/workspace" \
    --volume "$HOME_VOLUME:/home" \
    ${extra[@]+"${extra[@]}"} \
    "$WORKSPACE_IMAGE" "${args[@]}"
}

# A dump of a workspace's database, through its own server, to standard output, in
# pg_dump's custom format, which scripts/restore-database puts back. Taken as
# backup, a role that acts as the workspace's own board_rw and that only the Unix user db may log in
# as, never as db (the server's own role); and only what the workspace made: the schema public, the
# projects' schemas (each schema under a project's name, which board-db names) and the large objects, without the
# schema board, its guard and the extensions, which the workspace's own set-up makes. It does not wait
# for what the workspace keeps locked: a table a minute, and the whole no longer than $1 seconds, when
# given (a lock on a sequence or a view is waited for without an end otherwise). Needs the container
# running and set_names first.
dump_database() {
  local names name schemas=(--schema=public) limit=()
  if [[ -n "${1:-}" ]]; then limit=(timeout -k 10 "$1"); fi
  names="$(docker exec --user db "$CONTAINER" ${limit[@]+"${limit[@]}"} /opt/board/runner/exec/board-db schemas)" || return 1
  while IFS= read -r name; do
    if [[ -n "$name" ]]; then schemas+=("--schema=$name"); fi
  done <<<"$names"
  docker exec --user db "$CONTAINER" ${limit[@]+"${limit[@]}"} pg_dump --username=backup --dbname=board "${schemas[@]}" --large-objects --format=custom --compress=6 --lock-wait-timeout=60s
}

# ---------------------------------------------------------------- a workspace as one archive

# One value of a small JSON file, by a path of keys (a.b.c): text as it is, true/false, a list or an
# object as JSON, empty when it is absent. Python with -I: the current folder is never on its path.
json_value() {
  python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1], encoding="utf-8"))
for k in sys.argv[2].split("."):
    v = v.get(k) if isinstance(v, dict) else None
print("" if v is None else "true" if v is True else "false" if v is False else json.dumps(v) if isinstance(v, (dict, list)) else v)' "$1" "$2"
}

# The lines of a JSON list of text in a small JSON file, each on its own line, indented by $3. What a
# terminal could act on (C0 and C1 controls, the marks and overrides of direction) is shown as "?".
json_lines() {
  python3 -I -c 'import json, re, sys
v = json.load(open(sys.argv[1], encoding="utf-8"))
for k in sys.argv[2].split("."):
    v = v.get(k) if isinstance(v, dict) else None
bad = re.compile("[\\x00-\\x1f\\x7f-\\x9f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]")
for line in v or []:
    print(sys.argv[3] + bad.sub("?", str(line)))' "$1" "$2" "${3:-}"
}

# A line the administrator gives: typed on the terminal (without echo with "secret"), or the next line
# of standard input when that is no terminal (for scripts and tests). Never an argument, never the
# environment. Prints the line.
read_given() {
  local prompt="$1" how="${2:-}" line=""
  # Taken as typed: IFS= keeps blanks at its start and end (a passphrase is its every character).
  if [[ -t 0 ]]; then
    if [[ "$how" == secret ]]; then
      IFS= read -r -s -p "$prompt" line || true
      echo >&2
    else
      IFS= read -r -p "$prompt" line || true
    fi
  else
    IFS= read -r line || true
  fi
  printf '%s' "$line"
}

# A folder of the administrator's alone for an archive's parts, under
# BOARD_ARCHIVE_STAGING (default ~/.board-archive), which must be the administrator's, mode 700 and no
# link, so that nobody else can rename what was checked away or put something in its place. Prints
# the new folder; the script removes it however it ends. The folder names its run (.owner:
# the process and when it started), so that the folder of a run that was killed is known as such and
# swept (stage_leftovers).
STAGING_BASE="${BOARD_ARCHIVE_STAGING:-$HOME/.board-archive}"
private_stage() {
  local base="$STAGING_BASE" kind="$1" dir
  if [[ ! -e "$base" && ! -L "$base" ]]; then
    mkdir -m 700 "$base" || die "cannot make $base for the archive's parts"
  fi
  [[ -d "$base" && ! -L "$base" ]] || die "$base must be a folder, not a link (BOARD_ARCHIVE_STAGING)"
  [[ "$(stat -c '%u %a' "$base" 2>/dev/null || stat -f '%u %Lp' "$base")" == "$(id -u) 700" ]] \
    || die "$base must be yours alone (mode 700) before an archive's parts go there (BOARD_ARCHIVE_STAGING); nothing was changed"
  dir="$(mktemp -d "$base/$kind-XXXXXXXX")" || die "cannot make a folder in $base"
  printf '%s\n%s\n' "$$" "$(process_started "$$")" >"$dir/.owner"
  printf '%s\n' "$dir"
}

# When the process $1 started, as ps says it; empty when there is no such process.
process_started() {
  ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//' || true
}

# What a run has done so far, in its staging folder $1 (one line, $2), for whoever finds the folder
# after the run was killed (stage_leftovers).
stage_note() {
  [[ -n "$1" && -d "$1" ]] || return 0
  printf '%s\n' "$2" >"$1/.note.tmp" && mv -f "$1/.note.tmp" "$1/.note"
}

# The staging folders under STAGING_BASE of runs that are gone (killed, or the
# machine stopped meanwhile) hold an archive's parts in the clear, an encrypted archive's homes and
# logins among them. With "list" (scripts/import-workspace --aside) each is shown with what its run had
# done, and the folders of runs still going too; with "sweep" (every export and import, at its start)
# those of runs that are gone are removed, with what the run had begun to write beside the archive's
# place (.partial), and each is said. A folder whose run never wrote its .owner counts as gone after
# ten minutes.
stage_leftovers() {
  local mode="$1" base="$STAGING_BASE" dir pid started note partial found=0
  [[ -d "$base" && ! -L "$base" ]] || return 0
  for dir in "$base"/import-* "$base"/export-*; do
    [[ -d "$dir" && ! -L "$dir" ]] || continue
    pid=""; started=""
    if [[ -f "$dir/.owner" ]]; then { IFS= read -r pid; IFS= read -r started; } <"$dir/.owner" || true; fi
    if [[ "$pid" =~ ^[0-9]+$ && -n "$started" && "$(process_started "$pid")" == "$started" ]]; then
      if [[ "$mode" == list ]]; then echo "$dir  (in use by a run that is still going, process $pid)"; found=1; fi
      continue
    fi
    if [[ ! "$pid" =~ ^[0-9]+$ && -z "$(find "$dir" -maxdepth 0 -mmin +10 2>/dev/null)" ]]; then continue; fi
    note=""
    if [[ -f "$dir/.note" ]]; then note="$(head -c 600 "$dir/.note" | terminal_safe | tr '\n' ' ' | sed 's/ *$//')"; fi
    found=1
    if [[ "$mode" == list ]]; then
      echo "$dir  (left by a run that is gone${note:+; $note})"
      continue
    fi
    partial=""
    if [[ -f "$dir/.partial" ]]; then partial="$(head -n 1 "$dir/.partial")"; fi
    if [[ -n "$partial" && "$(basename "$partial")" =~ ^\..+\.partial-[0-9]+$ && -f "$partial" && ! -L "$partial" ]]; then rm -f -- "$partial"; fi
    rm -rf -- "$dir"
    echo "Removed $dir, the staging folder of a run that is gone${partial:+ (and what it had begun to write, $partial)}${note:+; $note}" >&2
  done
  if [[ "$mode" == list && "$found" == 0 ]]; then echo "No staging folder is left in $base."; fi
  return 0
}

# Text from elsewhere (a program's message, the hub's answer)
# before it reaches the terminal: C0 and C1 controls (but the line's end) and the marks and overrides
# of direction become "?", as json_lines shows listed lines.
terminal_safe() {
  python3 -I -c 'import re, sys
t = sys.stdin.buffer.read().decode("utf-8", "replace")
sys.stdout.write(re.sub("[\\x00-\\x09\\x0b-\\x1f\\x7f-\\x9f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "?", t))'
}

# Runs a program in a session of its own and waits for it however often this
# script is interrupted meanwhile. A Ctrl-C at the terminal goes to the terminal's process group, which
# the program has left; an interrupted wait is waited again. For putting a workspace back, which must
# not stop half-way. Standard input is passed on.
steady() {
  python3 -I -c 'import os, sys
os.setsid()
os.execvp(sys.argv[1], sys.argv[1:])' "$@" <&0 &
  local p=$! s
  while :; do
    s=0
    wait "$p" || s=$?
    if (( s > 128 )) && kill -0 "$p" 2>/dev/null; then continue; fi
    return "$s"
  done
}

# The hold of this script on the workspace of $1, for $2 (export or import):
# taken now for 10 minutes and renewed every minute while the script works; hold_end releases it.
# The renewer looks every 5 seconds whether this script still lives and ends when it does not (a
# renewer left behind by a script killed with SIGKILL would hold the workspace for ever), so that the
# hold of a script that died ends by itself within 10 minutes. It renews only the hold this script has
# (--renew): one released by hand stays released. Child scripts get BOARD_ARCHIVE_HOLD, so that
# their own hold_check lets the holder through.
HOLD_OWNER=""
HOLD_KEEPER=""
hold_begin() {
  local handle="$1" why="$2" out
  HOLD_OWNER="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  out="$(hub_admin hold "$handle" --owner "$HOLD_OWNER" --minutes 10 --why "$why" 2>&1)" \
    || { HOLD_OWNER=""; die "the workspace of $handle could not be held: $(tail -n 1 <<<"$out" | terminal_safe); nothing was changed"; }
  export BOARD_ARCHIVE_HOLD="$HOLD_OWNER"
  local parent=$$
  ( pause=""
    ticks=0
    trap 'if [[ -n "$pause" ]]; then kill "$pause" 2>/dev/null; fi; exit 0' TERM
    while kill -0 "$parent" 2>/dev/null; do
      sleep 5 & pause=$!
      wait "$pause" || true
      kill -0 "$parent" 2>/dev/null || exit 0
      ticks=$((ticks + 1))
      if (( ticks % 12 == 0 )); then
        renewed=0
        hub_admin hold "$handle" --renew --owner "$HOLD_OWNER" --minutes 10 --why "$why" >/dev/null 2>&1 || renewed=$?
        [[ "$renewed" != 3 ]] || exit 0
      fi
    done ) </dev/null >/dev/null 2>&1 &
  HOLD_KEEPER=$!
}
hold_end() {
  local handle="$1"
  if [[ -n "$HOLD_KEEPER" ]]; then kill "$HOLD_KEEPER" 2>/dev/null || true; wait "$HOLD_KEEPER" 2>/dev/null || true; HOLD_KEEPER=""; fi
  if [[ -n "$HOLD_OWNER" ]]; then
    hub_admin hold "$handle" --release --owner "$HOLD_OWNER" >/dev/null 2>&1 \
      || echo "Warning: the hold on $handle could not be released; it ends by itself within 10 minutes" >&2
    HOLD_OWNER=""
  fi
}

# The volumes an import keeps a replaced workspace in until the new one runs,
# board-aside-<handle>-<kind>; the ones of $1 that exist, one per line.
aside_volumes() {
  local kind
  for kind in repo home db files; do
    if volume_exists "board-aside-$1-$kind"; then printf '%s\n' "board-aside-$1-$kind"; fi
  done
}

# Whether the workspace of $1 may be started, stopped, recreated, updated or
# removed now: not while an archive of it is written or read, unless this script is run by the holder
# (BOARD_ARCHIVE_HOLD). Dies with the reason. Without a running hub there is nobody to ask and no hold.
hold_check() {
  local handle="$1" out code=0
  container_running "$HUB_CONTAINER" || return 0
  out="$(hub_admin hold "$handle" --check ${BOARD_ARCHIVE_HOLD:+--owner "$BOARD_ARCHIVE_HOLD"} 2>&1)" || code=$?
  if [[ "$code" == 3 ]]; then die "$(tail -n 1 <<<"$out" | terminal_safe); nothing was changed"; fi
}

# Archive-tool.py in a short-lived container of the workspace image, with a memory and a
# time limit and without network, never on the host: $1 the memory, $2 the
# seconds, then docker run options up to --, then the tool's arguments.
archive_tool_box() {
  local memory="$1" seconds="$2"
  shift 2
  local opts=()
  while [[ $# -gt 0 && "$1" != -- ]]; do opts+=("$1"); shift; done
  shift
  docker run --rm --network none --memory "$memory" --memory-swap "$memory" --pids-limit 64 \
    --security-opt no-new-privileges:true \
    --mount "type=bind,source=$here/archive-tool.py,target=/opt/board-archive/archive-tool.py,readonly" \
    ${opts[@]+"${opts[@]}"} \
    --entrypoint /usr/bin/timeout "$WORKSPACE_IMAGE" -s KILL "$seconds" /usr/bin/python3 -I /opt/board-archive/archive-tool.py "$@"
}

# The bytes free where Docker keeps its volumes, measured in a volume of its own (removed at once).
docker_free_bytes() {
  docker run --rm --network none --mount type=volume,target=/probe --entrypoint df "$WORKSPACE_IMAGE" -P -B1 /probe 2>/dev/null \
    | awk 'NR == 2 { print $4 }'
}

# The bytes free in the folder $1 on this machine.
folder_free_bytes() {
  df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print $4 * 1024 }'
}

# A size in bytes for people: 1.2 GB, 340 MB, 12 KB.
human_bytes() {
  awk -v b="${1:-0}" 'BEGIN { if (b >= 1073741824) printf "%.1f GB", b / 1073741824; else if (b >= 1048576) printf "%.0f MB", b / 1048576; else if (b >= 1024) printf "%.0f KB", b / 1024; else printf "%d bytes", b }'
}

# The hub's admin CLI, its output on standard output; while a script puts things back
# (PUTTING_BACK=1), out of reach of a Ctrl-C (steady). On a machine whose hub is on another one it goes
# through the provisioner, and the hub answers only what is about the workspaces it had made here
# (crates/workspaces/src/commands).
hub_admin() {
  local cli=(docker exec "$HUB_CONTAINER" tilee-hub admin)
  if hub_is_elsewhere; then cli=(docker exec "$PROVISIONER_CONTAINER" board-provisioner hub-admin); fi
  if [[ "$PUTTING_BACK" == 1 ]]; then steady "${cli[@]}" "$@" </dev/null; else "${cli[@]}" "$@"; fi
}

# The command a person types here for what hub_admin does with these words.
hub_admin_by_hand() {
  if hub_is_elsewhere; then echo "docker exec $PROVISIONER_CONTAINER board-provisioner hub-admin $*"; else echo "docker exec $HUB_CONTAINER tilee-hub admin $*"; fi
}

# Whether a workspace's database volume holds a database.
# Prints "absent" only on a positive finding: the volume was looked at, as it is mounted for the
# workspace, and holds nothing at all (no database was ever made in it); "present" when it holds
# anything. When it cannot be looked at (the container's exec fails, the volume is not mounted
# there, the image is missing), it prints nothing and fails. Callers act on exactly "absent"; every
# other outcome counts as a database, so that nothing is deleted or skipped because a look failed.
# While the workspace runs it looks through the container as db, else through <image> with the
# volume mounted read-only. Needs set_names first.
#
#   database_presence <volume> <image>
database_presence() {
  local volume="$1" image="$2"
  # The word board-db-presence names this look (and lets the tests' stand-in for docker find it).
  local look='d=/var/lib/board/db
grep -qs " $d " /proc/self/mountinfo || exit 3
[ -d "$d" ] || exit 3
entries="$(ls -A "$d")" || exit 3
if [ -z "$entries" ]; then echo absent; else echo present; fi'
  if container_running "$CONTAINER"; then
    docker exec --user db "$CONTAINER" sh -c "$look" board-db-presence 2>/dev/null
  else
    docker run --rm --network none --user 0 --entrypoint sh \
      --mount "type=volume,source=$volume,target=/var/lib/board/db,readonly" \
      "$image" -c "$look" board-db-presence 2>/dev/null
  fi
}

# The allowance for the file space and the database in bytes, from a size such as 8g, 500m or 1073741824.
allowance_bytes() {
  local value number unit
  value="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  [[ "$value" =~ ^([0-9]+)([kmgt]?)b?$ ]] || return 1
  number="${BASH_REMATCH[1]}"
  unit="${BASH_REMATCH[2]}"
  case "$unit" in
    k) echo $((number * 1024)) ;;
    m) echo $((number * 1024 * 1024)) ;;
    g) echo $((number * 1024 * 1024 * 1024)) ;;
    t) echo $((number * 1024 * 1024 * 1024 * 1024)) ;;
    *) echo "$number" ;;
  esac
}
# The administrator's mark, in the hub's database, that the workspace
# of $1 runs with separate users (on) or no longer does (off). Secrets, Connect and Check are offered
# only with the mark and the runner's report together; the report alone counts for nothing.
mark_separate_users() {
  hub_admin separate-users "$1" "$2"
}

container_running() { [[ "$(docker_ container inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" == "true" ]]; }
# Whether its program ended and Docker is about to start it again. Such a container counts as running too, but
# Docker neither pauses it nor starts a command in it.
container_restarting() { [[ "$(docker_ container inspect -f '{{.State.Restarting}}' "$1" 2>/dev/null)" == "true" ]]; }

# Stops the script, before anything changes, where Docker cannot limit a container's memory: with
# the kernel's memory controller off (Raspberry Pi OS's kernels, for one, until cgroup_enable=memory)
# Docker starts a container without its --memory and only warns ("Limitation discarded"; `docker info`:
# "No memory limit support"). $1 says what would run without its limit, and what to do instead.
need_memory_limit() {
  local answer
  answer="$(docker info --format '{{.MemoryLimit}}' 2>/dev/null)" \
    || die "Docker did not say whether it can limit a container's memory (docker info); nothing was changed"
  case "$answer" in
    true) ;;
    false) die "Docker on this machine cannot limit a container's memory (docker info: \"No memory limit support\"; the kernel's memory controller is off): $1; nothing was changed" ;;
    *) die "Docker did not say whether it can limit a container's memory (docker info gave \"$answer\"); nothing was changed" ;;
  esac
}
# $1, a number of processors, or as many as the computer has where that is fewer: Docker refuses a container more than that.
at_most_processors() {
  local has
  has="$(docker info --format '{{.NCPU}}' 2>/dev/null || true)"
  awk -v wants="$1" -v has="$has" 'BEGIN { print (has ~ /^[1-9][0-9]*$/ && wants + 0 > has + 0) ? has : wants }'
}
network_exists() { docker_ network inspect "$1" >/dev/null 2>&1; }
volume_exists() { docker_ volume inspect "$1" >/dev/null 2>&1; }

# The value of label $2 on a container, network or volume $1 (empty when it has none), for section
# 70's checks: they look at the object itself at the moment the script acts on it.
container_label() { docker container inspect -f "{{index .Config.Labels \"$2\"}}" "$1" 2>/dev/null; }
network_label() { docker network inspect -f "{{index .Labels \"$2\"}}" "$1" 2>/dev/null; }
volume_label() { docker volume inspect -f "{{index .Labels \"$2\"}}" "$1" 2>/dev/null; }

# Whether what runs here under the hub's name stands in for a hub on another machine (LINK_LABEL).
hub_is_elsewhere() { [[ "$(container_label "$HUB_CONTAINER" "${LINK_LABEL%=*}")" == "${LINK_LABEL#*=}" ]]; }

# The image whose programs read the data for a backup and encrypt a copy of it: the hub's, which every server has. On a
# machine whose hub is on another one there is only the workspaces'.
backup_image() { if hub_is_elsewhere; then echo "${BOARD_BACKUP_IMAGE:-$WORKSPACE_IMAGE}"; else echo "${BOARD_BACKUP_IMAGE:-board-hub:latest}"; fi; }

# The value of setting $1 as Docker Compose reads it for compose.yaml: from the
# environment when it is set there, else from the last line NAME=value of .env next to compose.yaml
# (BOARD_ENV_FILE names another file), with quotes taken off and a comment after an unquoted value
# left out. Empty when it is set nowhere. .env is read, never run.
env_setting() {
  local name="$1" file="${BOARD_ENV_FILE:-$here/../.env}" line value="" found=""
  if printenv "$name" >/dev/null 2>&1; then
    printenv "$name"
    return 0
  fi
  [[ -f "$file" ]] || return 0
  local assignment='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  local double='^"(.*)"[[:space:]]*(#.*)?$' single="^'(.*)'[[:space:]]*(#.*)?\$"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ $assignment ]] || continue
    [[ "${BASH_REMATCH[2]}" == "$name" ]] || continue
    value="${BASH_REMATCH[3]}"
    found=1
  done <"$file"
  [[ -n "$found" ]] || return 0
  if [[ "$value" =~ $double ]]; then
    value="${BASH_REMATCH[1]}"
  elif [[ "$value" =~ $single ]]; then
    value="${BASH_REMATCH[1]}"
  else
    value="${value%%[[:space:]]#*}"
    value="${value%"${value##*[![:space:]]}"}"
  fi
  printf '%s\n' "$value"
}

# Until 0.7.1 the optional compose files lay beside compose.yaml: compose/proxy.yaml was compose.proxy.yaml. An
# .env from then still names them so. This has Compose read them where they are, and says how the line in .env
# should be. It never writes .env. Needs the repository's root as the current folder.
find_compose_files() {
  local before files=() file name now=""
  before="$(env_setting COMPOSE_FILE)"
  IFS=: read -ra files <<<"$before"
  for file in ${files[@]+"${files[@]}"}; do
    name="${file##*/}"
    if [[ "$name" == compose.*.yaml && ! -e "$file" && -e "${file%"$name"}compose/${name#compose.}" ]]; then
      file="${file%"$name"}compose/${name#compose.}"
    fi
    now+="${now:+:}$file"
  done
  [[ "$now" != "$before" ]] || return 0
  export COMPOSE_FILE="$now"
  printf '%s\n' "The optional compose files are in the folder compose/ now, and were read there. Change the line in .env, so that docker compose finds them without this script too:" "  COMPOSE_FILE=$now" >&2
}

# True when the hub container is attached to the network.
hub_attached() {
  # Read whole before it is compared: a reader that stops at its match would cut Docker off (SIGPIPE,
  # which a pipe under pipefail turns into "no").
  local networks
  networks="$(docker_ container inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$HUB_CONTAINER" 2>/dev/null)" || return 1
  grep -qx -- "$1" <<<"$networks"
}

# Attaches the hub to a workspace network, reachable there as `hub`.
connect_hub() {
  if hub_attached "$1"; then return 0; fi
  docker network connect --alias hub "$1" "$HUB_CONTAINER" >/dev/null
}

# ---------------------------------------------------------------- a subnet of its own

# Stops the script, before anything changes, when BOARD_WS_SUBNETS or BOARD_WS_SUBNET_SIZE is not one.
check_subnet_settings() {
  local why
  why="$({ choose_block "$WS_SUBNETS" "$WS_SUBNET_SIZE" </dev/null >/dev/null; } 2>&1)" \
    || die "$WS_SUBNETS_NAME=\"$WS_SUBNETS\" with $WS_SUBNET_SIZE_NAME=\"$WS_SUBNET_SIZE\": $why"
}

# The subnets of every Docker network on this machine, one per line (IPv6 ones too: choose_block
# leaves out what is not IPv4). A network removed between the two calls is simply not there.
docker_subnets() {
  local ids=() id
  while IFS= read -r id; do
    if [[ -n "$id" ]]; then ids+=("$id"); fi
  done < <(docker network ls --quiet --no-trunc)
  [[ ${#ids[@]} -gt 0 ]] || return 0
  docker network inspect -f '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' "${ids[@]}" 2>/dev/null || true
}

# Where this script can read the routes of the machine whose Docker it talks to, without
# starting anything. Prints one word:
#   ip         on that machine itself (Linux, Docker by its local socket, not inside a container),
#              which has `ip`: `ip -4 route`
#   missing    on that machine itself, a Linux without `ip`
#   desktop    not Linux, Docker by its local socket, not inside a container: Docker Desktop, whose
#              networks live in a virtual machine of its own, out of reach without starting something
#   elsewhere  inside a container (the provisioner's has no network, so its routes are not the
#              host's), or with a Docker elsewhere
# A container on the machine's own network sees its routes: that of the ready server is one, and says so
# with BOARD_HOST_NETWORK=1 (crates/ready/src/first.rs).
# Nothing is ever started on the host's network to read them.
route_reach() {
  if [[ -n "${DOCKER_HOST:-}" && "${DOCKER_HOST}" != unix://* ]] || [[ -z "${BOARD_HOST_NETWORK:-}" && (-e /.dockerenv || -e /run/.containerenv) ]]; then
    echo elsewhere
  elif [[ "$(uname -s)" != Linux ]]; then
    echo desktop
  elif command -v ip >/dev/null 2>&1; then
    echo ip
  else
    echo missing
  fi
}

# The routes of this machine, as "<subnet> <device>" lines without the default route: only
# where route_reach says ip.
host_routes() {
  ip -4 route show | parse_ip_route
}

# The routes of the host that overlap the range and are not Docker's own, one per line. Docker's
# networks are read before and after the routes, so that a network made or removed meanwhile (whose
# bridge's route comes and goes with it) counts as Docker's in either case.
range_route_conflicts() {
  local routes subnet subnets=()
  while IFS= read -r subnet; do
    if [[ -n "$subnet" ]]; then subnets+=("$subnet"); fi
  done < <(docker_subnets)
  routes="$(host_routes)" || return 1
  while IFS= read -r subnet; do
    if [[ -n "$subnet" ]]; then subnets+=("$subnet"); fi
  done < <(docker_subnets)
  route_conflicts "$WS_SUBNETS" ${subnets[@]+"${subnets[@]}"} <<<"$routes"
}

# Where route_reach says ip: the range must overlap no route of this machine that is not
# Docker's own, so that a workspace's network never shadows the server's own network or a VPN. Exit
# code 2, naming the routes, when it does: when they are still there a second later, so that a
# network of Docker's made or removed in the very moment is not taken for one of the host's.
refuse_overlapping_routes() {
  local conflicts
  conflicts="$(range_route_conflicts)" || die "could not read this machine's routes (ip -4 route), so the range $WS_SUBNETS was not checked against them; nothing was changed"
  if [[ -n "$conflicts" ]]; then
    sleep 1
    conflicts="$(range_route_conflicts)" || die "could not read this machine's routes (ip -4 route), so the range $WS_SUBNETS was not checked against them; nothing was changed"
  fi
  if [[ -n "$conflicts" ]]; then
    printf '%s: %s\n' "$(basename "$0")" "the range $WS_SUBNETS ($WS_SUBNETS_NAME) overlaps these routes of this machine, which are not Docker's own, so nothing was changed; choose a range that overlaps none:" >&2
    printf '  %s\n' "$conflicts" >&2
    exit 2
  fi
}

# The same check for scripts/add-workspace, before it uses the range. A create of the provisioner's carries
# BOARD_WS_ROUTES_CHECKED from scripts/start-provisioner, which read the routes on the host at the
# provisioner's start: the range it checked, or left-out (Docker Desktop); such a create looks no
# further. Otherwise the routes are read where route_reach says ip; on Docker Desktop the check is
# left out, saying so; anywhere else the script refuses (exit code 1) rather than leave it out.
check_range_routes() {
  local checked="${BOARD_WS_ROUTES_CHECKED:-}"
  if [[ -n "$checked" && "$checked" == "$WS_SUBNETS" ]]; then
    echo "The range $WS_SUBNETS was checked against the host's routes when the provisioner started"
    return 0
  fi
  if [[ "$checked" == left-out ]]; then
    echo "The range $WS_SUBNETS was not checked against routes: the provisioner was started on a machine without ip (Docker Desktop)"
    return 0
  fi
  [[ -z "$checked" ]] \
    || die "the provisioner was started with the range $checked checked against the host's routes, and this create is for $WS_SUBNETS: start it again with scripts/start-provisioner; nothing was changed"
  case "$(route_reach)" in
    ip) refuse_overlapping_routes ;;
    desktop) echo "This machine has no ip of the machine Docker runs on (Docker Desktop), so the range $WS_SUBNETS was not checked against routes" ;;
    missing) die "this machine has no ip (iproute2), so the range $WS_SUBNETS cannot be checked against its routes: install it; nothing was changed" ;;
    *) die "the routes of the machine Docker runs on cannot be read from here (inside a container, or with a Docker elsewhere), so the range $WS_SUBNETS was not checked; the provisioner's creates are checked by scripts/start-provisioner, which reads them on the host at the provisioner's start: start the provisioner with it; nothing was changed" ;;
  esac
}

# Docker's own words for a subnet that overlaps another network's; every other failure of
# `docker network create` ends the script.
POOL_OVERLAPS="Pool overlaps with other one on this address space"

# After Docker refused a block, the next one is chosen by chance among this many of the
# first free blocks, so that makers that collided do not go on choosing the same one.
SPREAD_AFTER_REFUSAL=16

# Makes the network $1 with a free block of the range (BOARD_WS_SUBNETS,
# BOARD_WS_SUBNET_SIZE) and prints that block; the further arguments (labels) go to `docker network
# create`. The first try takes the first free block, so that one maker alone fills the range from its
# start. When Docker refuses a block as overlapping (another create took it in the meantime), the
# networks are looked at anew, and the next block is one of the first SPREAD_AFTER_REFUSAL free ones,
# chosen by chance, so that two makers that met do not meet again on the next block: 20 times more at
# most. A refused block counts as taken also when no network shows it. A range with no free block
# left is full, which ends it at once, also between tries.
make_workspace_network() {
  local name="$1" listing block output tries=0 refused=() free=() line
  shift
  while :; do
    listing="$({ docker_subnets; printf '%s\n' ${refused[@]+"${refused[@]}"}; } | free_blocks "$WS_SUBNETS" "$WS_SUBNET_SIZE" "$((tries == 0 ? 1 : SPREAD_AFTER_REFUSAL))")" \
      || die "no network was made for $name: the range $WS_SUBNETS is full (see above)"
    free=()
    while IFS= read -r line; do
      if [[ -n "$line" ]]; then free+=("$line"); fi
    done <<<"$listing"
    block="${free[$((RANDOM % ${#free[@]}))]}"
    if output="$({ docker network create --driver bridge --subnet "$block" "$@" "$name" >/dev/null; } 2>&1)"; then
      echo "$block"
      return 0
    fi
    if [[ "$output" == *"$POOL_OVERLAPS"* && "$tries" -lt 20 ]]; then
      refused+=("$block")
      tries=$((tries + 1))
      continue
    fi
    if [[ "$output" == *"$POOL_OVERLAPS"* ]]; then
      die "no network was made for $name: Docker refused 21 blocks of $WS_SUBNETS one after another as taken"
    fi
    die "no network was made for $name: docker network create said: $(head -n 3 <<<"$output")"
  done
}

# Where the official builds come from (scripts/official-build): the repository whose release workflow
# signs them, and the published name of an image. Another repository, such as a fork with releases of
# its own, through OFFICIAL_BUILD_REPOSITORY.
OFFICIAL_REPOSITORY="${OFFICIAL_BUILD_REPOSITORY:-andretheile/tilee}"
official_name() { printf 'ghcr.io/%s/tilee-%s' "$(tr '[:upper:]' '[:lower:]' <<<"${OFFICIAL_REPOSITORY%%/*}")" "$1"; }

# The published name and checksum (<name>@sha256:…) that the image $1 (a name or an id) was fetched
# under as the part $2 (hub, workspace); empty for an image built here. Docker keeps this from the pull.
fetched_as() {
  local name digest
  name="$(official_name "$2")"
  while IFS= read -r digest; do
    if [[ "$digest" =~ ^"$name"@sha256:[0-9a-f]{64}$ ]]; then
      printf '%s\n' "$digest"
      return 0
    fi
  done < <(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$1" 2>/dev/null)
}
