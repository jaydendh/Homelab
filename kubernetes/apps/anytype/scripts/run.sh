#!/bin/sh
# Runs the Anytype server. Once a day it stops the server, copies its data and starts it again.
# It copies only after a clean stop, which the server reports with exit code 0.
set -u
umask 077
: "${SERVER:=/usr/local/bin/any-sync-bundle start-all-in-one}"
: "${DATA:=/data}" "${BACKUPS:=/backups}" "${BACKUP_HOUR_UTC:=09}" "${KEEP:=2}" "${POLL:=20}"
stopping=0 tried=''
trap 'stopping=1' TERM INT

say() { echo "run.sh: $*"; }

copy() {
  if tar -C "$DATA" --exclude=./mongo/diagnostic.data -czf "$BACKUPS/.partial" .; then
    mv "$BACKUPS/.partial" "$BACKUPS/anytype-$1.tgz"
    ls -1 "$BACKUPS"/anytype-*.tgz | head -n "-$KEEP" | while read -r old; do rm -f "$old"; done
    say "copied to anytype-$1.tgz"
  else
    rm -f "$BACKUPS/.partial"
    say "copy failed"
  fi
}

while [ "$stopping" = 0 ]; do
  $SERVER &
  pid=$! nightly=0
  while kill -0 "$pid" 2>/dev/null; do
    sleep "$POLL" & wait $!   # ends early when Kubernetes stops the pod
    [ "$stopping" = 1 ] && { kill -TERM "$pid" 2>/dev/null; break; }
    today=$(date -u +%F)
    if [ "$(date -u +%H)" = "$BACKUP_HOUR_UTC" ] && [ "$tried" != "$today" ] && [ ! -e "$BACKUPS/anytype-$today.tgz" ]; then
      tried=$today nightly=1
      say "stopping the server for the nightly copy"
      kill -TERM "$pid"
      break
    fi
  done
  while :; do   # a signal can interrupt wait, so ask until the server is gone
    wait "$pid"; code=$?
    kill -0 "$pid" 2>/dev/null || break
  done
  if [ "$stopping" = 1 ]; then say "pod is stopping (server exit $code)"; exit "$code"; fi
  if [ "$nightly" = 0 ]; then say "server stopped by itself (exit $code)"; exit 1; fi
  if [ "$code" = 0 ]; then copy "$today"; else say "not a clean stop (exit $code), no copy today"; fi
done
