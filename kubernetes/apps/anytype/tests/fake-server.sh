#!/bin/sh
# Stand-in for the Anytype server, used only by test.sh.
# It logs "start" and "stop" to $LOG. On TERM it exits with $STOP_CODE (default 0).
# If DIE_AFTER is set, it stops by itself after that many rounds (about 0.2 s each).
echo start >> "$LOG"
trap 'echo stop >> "$LOG"; exit "${STOP_CODE:-0}"' TERM
n=0
while :; do
  sleep 0.2 &
  wait $!
  n=$((n + 1))
  if [ -n "${DIE_AFTER:-}" ] && [ "$n" -ge "$DIE_AFTER" ]; then exit 3; fi
done
