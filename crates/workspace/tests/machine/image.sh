#!/bin/sh
# Makes, in a mount namespace of its own, what the image of a workspace has as far as its users go: this computer's
# own files, with the image's users, folders and programs over them. Then it holds that until its input ends.
#
# $1: tilee-workspace, $2: the tests' stand-in, $3: docker/workspace/users.sh, $4: docker/postgres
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

mkdir -p "$root/opt/board/bin" "$root/opt/board/shim" "$root/opt/board/runner/exec"
chmod 0755 "$root/opt" "$root/opt/board" "$root/opt/board/bin" "$root/opt/board/runner" "$root/opt/board/runner/exec"
install -m 0755 "$1" "$root/opt/board/bin/tilee-workspace"
install -m 0755 "$2" "$root/opt/board/bin/stand-in"
for name in bash sh zsh; do ln -sf /opt/board/bin/tilee-workspace "$root/opt/board/shim/$name"; done
for name in agy-home agy-login agy-refuse agy-share codex-env codex-home command copilot-home copilot-login db git grok-home intake mail open opencode opencode-home pipe prep project repo start \
  terminal upload webfetch; do
  ln -sf /opt/board/bin/tilee-workspace "$root/opt/board/runner/exec/board-$name"
done
ln -sf /opt/board/bin/tilee-workspace "$root/opt/board/shim/git"
# Codex's environment, as far as the bridge knows it.
rm -f "$root/usr/local/bin/codex"
printf '#!/bin/sh\necho "$(id -un) $*"\nread line\necho "heard $line"\n' > "$root/usr/local/bin/codex"
chmod 0755 "$root/usr/local/bin/codex"
install -d -m 0755 "$root/etc/board" "$root/etc/board/db"
install -m 0644 "$4"/* "$root/etc/board/db"
install -m 0755 "$3" "$root/opt/users.sh"
chroot "$root" /opt/users.sh

install -d -m 2770 "$root/files/kept"
umount -l "$root"
echo made
exec cat
