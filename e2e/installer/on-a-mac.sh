#!/usr/bin/env bash
# Puts Tilee Server into this Mac's applications and opens it, as with a click, and a second time as after its page was
# closed: it is still the one that runs, whose page opens again. For a machine that is there for that (installer.yml).
#
#   e2e/installer/on-a-mac.sh <Tilee-Server-Mac.dmg>
set -euo pipefail

hdiutil attach -quiet -nobrowse "$1"
cp -R '/Volumes/Tilee Server/Tilee Server.app' /Applications/
hdiutil detach -quiet '/Volumes/Tilee Server'
running() { pgrep -f -- 'tilee-server-.* --stay' || true; }
open '/Applications/Tilee Server.app'
for _ in $(seq 30); do
  if [[ -n "$(running)" ]]; then break; fi
  sleep 1
done
first="$(running)"
[[ "$first" =~ ^[0-9]+$ ]] || { echo "Opened, and not one of it runs:"; ps ax | grep -i tilee; exit 1; }
open '/Applications/Tilee Server.app'
sleep 5
[[ "$(running)" == "$first" ]] || { echo "Opened again, and it is not the one from before, $first:"; ps ax | grep -i tilee; exit 1; }
kill "$first"
