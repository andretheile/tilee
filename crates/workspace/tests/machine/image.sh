#!/bin/sh
# Makes, in a mount namespace of its own, what the image of a workspace has as far as its users go: this computer's
# own files, with the image's users, folders and programs over them. Then it holds that until its input ends.
#
# $1: tilee-workspace, $2: the tests' stand-in, $3: the folder docker/
set -eu
mount -t tmpfs -o mode=0755 machines /mnt
mkdir -p /mnt/image /mnt/work /mnt/root /mnt/volumes
mount -t overlay -o lowerdir=/,upperdir=/mnt/image,workdir=/mnt/work image /mnt/root
root=/mnt/root
for volume in home workspace files tmp; do
  mkdir -p "/mnt/volumes/$volume" "$root/$volume"
  mount --bind "/mnt/volumes/$volume" "$root/$volume"
done
chmod 1777 /mnt/volumes/tmp
mount --rbind /dev "$root/dev"

# Only the accounts that every Debian has, and no members of their groups: this computer's others may have the image's
# names and numbers.
awk -F: '$3 < 100 || $3 == 65534' /etc/passwd > "$root/etc/passwd.new"
awk -F: -v OFS=: '$3 < 100 || $3 == 65534 { $4 = ""; print }' /etc/group > "$root/etc/group.new"
for file in passwd group; do mv "$root/etc/$file.new" "$root/etc/$file"; done
rm -f "$root/etc/shadow" "$root/etc/gshadow"

mkdir -p "$root/opt/board/bin"
chmod 0755 "$root/opt" "$root/opt/board" "$root/opt/board/bin"
install -m 0755 "$1" "$root/opt/board/bin/tilee-workspace"
install -m 0755 "$2" "$root/opt/board/bin/stand-in"
# Codex's environment, as far as the bridge knows it.
rm -f "$root/usr/local/bin/codex"
printf '#!/bin/sh\necho "$(id -un) $*"\nread line\necho "heard $line"\n' > "$root/usr/local/bin/codex"
chmod 0755 "$root/usr/local/bin/codex"
install -d -m 0755 "$root/etc/board" "$root/etc/board/db"
install -m 0644 "$3"/postgres/* "$root/etc/board/db"
for script in programs users; do
  install -m 0755 "$3/workspace/$script.sh" "$root/opt/$script.sh"
  chroot "$root" "/opt/$script.sh"
done

install -d -m 2770 "$root/files/kept"
umount -l "$root"
echo made
exec cat
