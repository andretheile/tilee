#!/usr/bin/env bash
# Puts the installer into this Mac's applications and opens it, as with a click, and a second time as after its page
# was closed: each has to run then. For a machine that is there for that (installer.yml).
#
#   e2e/installer/on-a-mac.sh <Tilee-Server-Mac.dmg>
set -euo pipefail

hdiutil attach -quiet -nobrowse "$1"
cp -R '/Volumes/Tilee Server/Tilee Server.app' /Applications/
hdiutil detach -quiet '/Volumes/Tilee Server'
running() { pgrep -f -- 'tilee-installer-.* --stay' | wc -l; }
for times in 1 2; do
  open '/Applications/Tilee Server.app'
  for _ in $(seq 30); do
    if [[ "$(running)" -eq "$times" ]]; then break; fi
    sleep 1
  done
  [[ "$(running)" -eq "$times" ]] || { echo "Opened $times time(s), and $(running) of it run:"; ps ax | grep -i tilee; exit 1; }
done
pkill -f -- 'tilee-installer-.* --stay'
