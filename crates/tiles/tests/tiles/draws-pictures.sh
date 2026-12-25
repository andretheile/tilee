#!/bin/sh
# Stands in for the program that draws a picture (crates/pictures) where it matters only how that is started and what it
# says. It gets the same: the kind, the file, where to draw to and the limits. It does what the file says, after the
# beginning of a GIF if it has one:
#
#   sleep <seconds>  waits, then says that it drew one
#   spin             reckons until it is ended
#   say <line>       says that and nothing else
#   env              refuses with the number of names in its environment
#   end <signal>     ends itself
#
# Any other file is drawn: what comes out is the word "drawn", of one pixel.
read -r what how < "$2"
case ${what#GIF89a} in
  sleep) /bin/sleep "$how" ;;
  spin) while :; do :; done ;;
  say) echo "$how"; exit ;;
  # A shell sets these three by itself.
  env) echo "{\"refusal\":\"frames\",\"found\":$(/usr/bin/env | /bin/grep -cvE '^(PWD|SHLVL|_)=')}"; exit ;;
  end) kill -s "$how" $$ ;;
esac
echo drawn > "$3"
echo '{"width":1,"height":1,"frames":1,"size":6}'
