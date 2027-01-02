#!/bin/sh
{of}
# The small Linux in which Tilee has its Docker. It only holds what stays: this script, and Docker's volumes with everybody's
# data in /tilee/volumes. Docker runs in a whole Linux of its own beside them, in /tilee/a or /tilee/b. Which one of them it is
# stands in /tilee/one. So that one is renewed as a whole: the other is made while it runs, and then takes over the volumes.
# What does not work in the new one works in the old one again.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mkdir -p /tilee /run/tilee

named() { # <one or other>
  if [ "$(cat /tilee/one 2>/dev/null)" = b ]; then one=b other=a; else one=a other=b; fi
  case "$1" in one) echo $one ;; other) echo $other ;; esac
}
says() { # <a file> <what it says>: whole, also when the power goes meanwhile.
  echo "$2" >"$1.new" && sync && mv "$1.new" "$1" && sync
}
# A system goes only by its name, as everybody's data lies beside it, and only when nothing is mounted in it: what is in a drive of
# Windows' would go too.
deletes() { # <system>
  root=/tilee/${1:?}
  grep -q " $root[ /]" /proc/mounts
  [ $? -eq 1 ] || { echo "something is mounted in $root" >&2; return 1; }
  rm -rf "$root" "$root.log" "$root.log.1"
}
# The number out here of a system's first program, which is 1 in there. As long as that runs, the system does.
first() {
  first=$(cat "/run/tilee/$1") && grep -q "^NSpid:.*[[:space:]]1$" "/proc/$first/status" && echo "$first"
} 2>/dev/null

# All Linuxes of WSL share one network, and of two Dockers in there, each takes away the rules by which the other's containers
# reach each other. So each has a network of its own. pasta leads out of it, and to what is open in it. What is open for this
# computer alone stays so, and nothing in it reaches what is open for the computer alone outside.
leads() { # <system> <which of its ports are open>
  first=$(first "$1") || return 1
  ! pgrep -f "pasta .*/run/$1[.]pasta" >/dev/null || return 0
  nsenter -t "$first" -m -p \
    pasta --netns /run/network --config-net --runas 0 --host-lo-to-ns-lo --no-map-gw -t "$2" -u "$2" -T none -U none --pid "/run/$1.pasta" --quiet 9>&-
}

# Runs until its Docker ends. It runs once: a second try only sees to the way in.
runs() { # <system> <which of its ports are open> <with or without the volumes>
  exec 9>"/run/tilee/$1.lock"
  # One that has just ended may have it for a moment more.
  flock -n 9 || { sleep 1; flock -n 9; } || { leads "$1" "$2"; return; }
  log=/tilee/$1.log
  if [ "$(wc -c 2>/dev/null <"$log" || echo 0)" -gt 5000000 ]; then mv "$log" "$log.1"; fi
  exec >>"$log" 2>&1
  echo "$(date -u +%FT%TZ) begins"
  # Before anything runs in it, and without a connection on another day.
  [ "$3" = without ] || timeout 300 apk upgrade --root "/tilee/$1" --no-cache --available || echo "not brought up to date"
  # Meanwhile the other may have become the one.
  [ "$3" = without ] || [ "$(named one)" = "$1" ] || return 0
  echo "$(date -u +%FT%TZ) starts Docker"
  # Namespaces of its own: with its first program all goes that it started, mounted and opened.
  rm -f "/run/tilee/$1"
  unshare --mount --net --pid --fork "$0" first "$1" "$3" &
  for _ in $(seq 100); do pgrep -P $! >"/run/tilee/$1" && break; sleep 0.1; done
  for _ in $(seq 100); do leads "$1" "$2" && break; sleep 0.1; done 2>/dev/null
  wait
}
runs_the_one() {
  while :; do
    now=$(named one)
    if [ -e /tilee/trial ]; then "$0" gives_up </dev/null >/dev/null 2>&1 & fi
    (runs "$now" auto with)
    [ "$(named one)" != "$now" ] || return 0
  done
}

# As a computer is switched off, and then by force: when the other gets the volumes, nothing else writes into them any more.
ends() { # <system>
  first=$(first "$1") || return 0
  kill "$first"
  for _ in $(seq 600); do [ -d "/proc/$first" ] || return 0; sleep 0.1; done
  kill -9 "$first"
  for _ in $(seq 100); do [ -d "/proc/$first" ] || return 0; sleep 0.1; done
  return 1
}

# A change is on trial until somebody says that it worked: which system was the one before, since when, and since which start of
# the computer.
changes_alone() { exec 8>/run/tilee/changes.lock; flock "$@" 8; }
since() { cut -d. -f1 /proc/uptime; }
start() { cat /proc/sys/kernel/random/boot_id; }
is_given_up() {
  read -r _ since start </tilee/trial || return 1
  [ "$start" != "$(start)" ] || [ $(($(since) - since)) -ge 1800 ]
} 2>/dev/null
goes_back() {
  read -r before _ 2>/dev/null </tilee/trial || return 0
  now=$(named one)
  if [ "$now" != "$before" ]; then says /tilee/one "$before" && ends "$now"; fi
  rm -f /tilee/trial; sync
}

# With Tilee Server 0.7 Docker ran in this Linux itself. Its folder goes into the first system as it is, with every image and
# container, and the volumes go beside that. Each is moved at once, and whatever breaks it off, the next start goes on with it.
takes_over() {
  before=/var/lib/tilee-docker/used
  [ -e $before ] || return 0
  changes_alone -n && ! pgrep dockerd >/dev/null || return 1
  if [ -d /var/lib/docker ]; then
    if [ -d /var/lib/docker/volumes ]; then [ ! -e /tilee/volumes ] && mv /var/lib/docker/volumes /tilee/volumes || return 1; fi
    "$0" makes one || return 1
    docker=/tilee/$(named one)/var/lib/docker; mkdir -p "$docker"
    rmdir "$docker" && mv /var/lib/docker "$docker" || return 1
  fi
  touch /tilee/used && sync && rm $before
}

case "${1:-task}" in
  # Windows starts this with the computer, and every few minutes: then it ends at once. The computer may have gone off in the
  # middle of a change.
  task)
    (takes_over) || exit 1
    [ -e /tilee/used ] || exit 0
    (changes_alone -n && if is_given_up; then goes_back; fi)
    runs_the_one
    ;;
  now) (takes_over) || exit 1; runs_the_one ;;
  # From now on Windows starts it.
  used) touch /tilee/used ;;
  log) tail -n 12 "/tilee/$(named one).log" ;;
  in) # <one or other> <a program in there, and what it is given>
    first=$(first "$(named "$2")") || { echo "no Docker runs in there" >&2; exit 1; }
    shift 2
    exec nsenter -t "$first" -m -n -p "$@"
    ;;

  # A new system from Alpine's packages, with their signatures: the first one, or the other one beside the one that runs.
  makes) # <one or other>
    it=$(named "$2"); root=/tilee/${it:?}
    ends "$it" && deletes "$it" || exit 1
    mkdir -p /tilee/volumes "$root/etc/apk"; cp -r /etc/apk/keys "$root/etc/apk/"
    for part in main community; do echo "https://cdn.alpinelinux.org/{branch}/$part"; done | tee /etc/apk/repositories >"$root/etc/apk/repositories"
    apk upgrade --no-cache --available && apk add --root "$root" --initdb --no-cache alpine-base docker docker-cli-compose passt
    ;;
  # The other one runs without the volumes, to be given its images.
  tries) runs "$(named other)" none without ;;
  # The other one becomes the one, and runs as soon as the one before has ended. If that does not end, nothing changes.
  changes)
    changes_alone
    before=$(named one); it=$(named other)
    ends "$it" && says /tilee/trial "$before $(since) $(start)" && says /tilee/one "$it" && ends "$before" && exit 0
    says /tilee/one "$before"; rm -f /tilee/trial
    exit 1
    ;;
  # The one before is the one again, if a change is on trial.
  back) changes_alone; goes_back ;;
  # Nobody said anything for half an hour: whoever made the change is gone.
  gives_up) sleep 1800; changes_alone; if is_given_up; then goes_back; fi ;;
  # The one stays, and the other goes.
  stays) rm -f /tilee/trial; it=$(named other); ends "$it" && deletes "$it" ;;

  first) # <system> <with or without the volumes>: the first program in its namespaces.
    root=/tilee/$2
    # What is mounted in here stays in here.
    mount --make-rprivate / && mount --bind "$root" "$root" || exit 1
    mount -t proc proc "$root/proc"; mount --rbind /sys "$root/sys"; mount --rbind /dev "$root/dev"
    mount -t tmpfs run "$root/run"; mount -t tmpfs tmp "$root/tmp"
    touch "$root/run/network"; mount --bind /proc/self/ns/net "$root/run/network"
    # Windows' drives, the kernel's modules and who knows the internet's names are those of the Linux around it.
    for folder in /mnt /lib/modules; do
      if [ -d $folder ]; then mkdir -p "$root$folder"; mount --rbind $folder "$root$folder"; fi
    done
    rm -f "$root/etc/resolv.conf"; cat /etc/resolv.conf >"$root/etc/resolv.conf"
    # Docker mounts its folder onto itself unless that is done, and would hide what is mounted in it.
    docker=$root/var/lib/docker; mkdir -p "$docker/volumes"; mount --bind "$docker" "$docker"
    if [ "$3" = with ]; then mount --bind /tilee/volumes "$docker/volumes" || exit 1; fi
    # What is around it is out of reach from in there, and from every container of its Docker: with `chroot` alone, whoever is
    # root in a container could climb out to everybody's data.
    cd "$root" && mkdir -p around && pivot_root . around || exit 1
    exec chroot . /bin/sh -c '
      umount -l /around && rmdir /around || exit 1
      # `leads` can find its way in from now on.
      ip link set lo up
      for _ in $(seq 100); do ip route | grep -q default && break; sleep 0.1; done
      exec docker-init -- dockerd --log-level warn'
    ;;
  *) exit 64 ;;
esac
