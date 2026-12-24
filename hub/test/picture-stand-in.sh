#!/bin/sh
# A stand-in for the program that draws a picture (crates/pictures) in the lane's tests: started as that
# one is, with the kind, the two paths and the limits, it does what the file it is given says:
#
#   sleep <seconds>  waits, then says that it drew a picture
#   spin             computes until it is ended
#   env              says with a refusal's number how many names its environment has
#   fail             ends without an answer
read -r what how < "$2"
case $what in
  sleep) /bin/sleep "$how" ;;
  spin) while :; do :; done ;;
  # A shell sets these three by itself.
  env) echo "{\"refusal\":\"size\",\"found\":$(/usr/bin/env | /bin/grep -cvE '^(PWD|SHLVL|_)=')}"; exit ;;
  fail) exit 3 ;;
esac
echo drawn > "$3"
echo '{"width":1,"height":1,"frames":1,"size":6}'
