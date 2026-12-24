#!/bin/sh
# Runs one container (boot.sh, which gets the arguments after the first) until it ends or this script's input does,
# as when the tests are interrupted. The container's processes change their users, so nothing else would end them.
#
# $1: the process that holds the image
set -eu
image=$1
shift
exec 3<&0
nsenter --mount="/proc/$image/ns/mnt" unshare --mount --net --pid --fork sh "$(dirname "$0")/boot.sh" "$@" < /dev/null 3<&- &
container=$!
# The container's first process ends every other one with it.
(cat <&3; pkill -KILL -P "$container") > /dev/null 2>&1 &
exec 3<&-
wait "$container"
