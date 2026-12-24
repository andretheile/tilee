#!/bin/sh
# Starts a workspace's container as Docker does, from what image.sh made: with processes, a network and files of
# its own, and as root with three rights. It is the container's first process and becomes its start program.
#
# $1: what the test does to the container before it starts. $2: the rights. The rest: the start program's arguments.
set -eu
mount -t tmpfs -o mode=0755 machine /mnt/root
mkdir -p /mnt/root/changes /mnt/root/work /mnt/root/volumes /mnt/root/root
mount -t overlay -o lowerdir=/mnt/image:/,upperdir=/mnt/root/changes,workdir=/mnt/root/work machine /mnt/root/root
cp -a /mnt/volumes/. /mnt/root/volumes/
root=/mnt/root/root
for volume in home workspace files files/kept tmp; do mount --bind "/mnt/root/volumes/$volume" "$root/$volume"; done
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
