#!/usr/bin/env bash
# Puts Tilee Server into this Mac's applications and opens it, as with a click: its page is there in a window of its own.
# Opened a second time it is still the one that runs, and closed before anything was begun it ends. For a machine that is
# there for that (installer.yml).
#
#   e2e/installer/on-a-mac.sh <Tilee-Server-Mac.dmg> <folder for pictures of the screen>
set -euo pipefail

mkdir -p "$2"
hdiutil attach -quiet -nobrowse "$1"
cp -R '/Volumes/Tilee Server/Tilee Server.app' /Applications/
hdiutil detach -quiet '/Volumes/Tilee Server'
running() { pgrep -f '^/Applications/Tilee Server.app/Contents/MacOS/tilee-server' || true; }
# Asks the system about the windows of the program with this number.
windows() { /usr/bin/osascript -e "tell application \"System Events\" to tell (first process whose unix id is $1) to $2"; }
picture() { /usr/sbin/screencapture -x "$2/$1.png" || true; }
stop() { echo "$1"; ps ax | grep -i '[t]ilee' || true; picture failed "$pictures"; exit 1; }
pictures="$2"

open '/Applications/Tilee Server.app'
for _ in $(seq 60); do
  first="$(running)"
  if [[ "$first" =~ ^[0-9]+$ && "$(windows "$first" 'get name of windows')" == 'Tilee Server' ]]; then break; fi
  sleep 1
done
[[ "$first" =~ ^[0-9]+$ ]] || stop 'Opened, and not one of it runs:'
[[ "$(windows "$first" 'get name of windows')" == 'Tilee Server' ]] || stop "It runs, and its window is not there: $(windows "$first" 'get name of windows')"
# What the page says, as a screen reader is told it.
for _ in $(seq 30); do
  said="$(windows "$first" 'get entire contents of window 1' || true)"
  if [[ "$said" == *'Set up Tilee'* ]]; then break; fi
  sleep 1
done
picture opened "$pictures"
[[ "$said" == *'Set up Tilee'* ]] || stop "The window does not show the page: $said"

open '/Applications/Tilee Server.app'
sleep 5
[[ "$(running)" == "$first" ]] || stop "Opened again, and it is not the one from before, $first:"

windows "$first" 'click (first button of window 1 whose subrole is "AXCloseButton")'
for _ in $(seq 20); do
  if [[ -z "$(running)" ]]; then exit 0; fi
  sleep 1
done
stop 'Closed, and it still runs:'
