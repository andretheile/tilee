#!/bin/sh
# Starts a workspace's container as Docker does, from what image.sh made: with processes, a network and files of
# its own, and as root with three rights. It is the container's first process and becomes its start program.
#
# $1: what the test does to the container before it starts. $2: the rights. The rest: the start program's arguments.
# BOOT_VOLUMES: an empty folder for its volumes, which the next container goes on with. Without it they go with this one.
# A folder `database` in it is the database's. BOOT_MOUNTS: which of them it has, when that is not all of them.
set -eu
mount -t tmpfs -o mode=0755 machine /mnt/root
volumes=${BOOT_VOLUMES:-/mnt/root/volumes}
mkdir -p /mnt/root/changes /mnt/root/work "$volumes" /mnt/root/root
mount -t overlay -o lowerdir=/mnt/image:/,upperdir=/mnt/root/changes,workdir=/mnt/root/work machine /mnt/root/root
[ -e "$volumes/home" ] || cp -a /mnt/volumes/. "$volumes/"
root=/mnt/root/root
for volume in ${BOOT_MOUNTS:-home workspace files files/kept tmp}; do mount --bind "$volumes/$volume" "$root/$volume"; done
[ ! -e "$volumes/database" ] || mount --bind "$volumes/database" "$root/var/lib/board/db"
mount --rbind /dev "$root/dev"
mount -t tmpfs -o mode=1777 shm "$root/dev/shm"
mount -t proc proc "$root/proc"
ip link set lo up
before=$1 rights=$2
shift 2
chroot "$root" /bin/sh -euc "$before"
exec chroot "$root" /usr/bin/env -i PATH=/opt/board/shim:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 $BOOT_ENV \
  /usr/bin/setpriv $BOOT_PRIVS --bounding-set "-all$rights" --inh-caps -all \
  /opt/board/runner/exec/board-start "$@"
