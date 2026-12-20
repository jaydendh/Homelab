#!/bin/sh
# Tests for run.sh and send.sh. Usage: sh test.sh <shell>, for example: dash test.sh dash
# The shell given is the one that runs the scripts under test.
SH=${1:-sh}
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPTS=$HERE/../scripts
now=$(date -u +%H)
other=$([ "$now" = 00 ] && echo 01 || echo 00)
day=$(date -u +%F)
bad=0
dirs=''
r=''

# Remove the temporary folders and stop anything still running.
cleanup() {
  [ -n "$r" ] && kill -KILL "$r" 2>/dev/null
  pkill -f "$HERE/fake-server.sh" 2>/dev/null
  # shellcheck disable=SC2086
  [ -n "$dirs" ] && rm -rf $dirs
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# A fresh temporary folder with fake data, and the settings run.sh reads.
setup() {
  T=$(mktemp -d)
  dirs="$dirs $T"
  mkdir -p "$T/data/mongo/diagnostic.data" "$T/b" "$T/nas" "$T/bin"
  echo note > "$T/data/a"
  echo x > "$T/data/mongo/diagnostic.data/d"
  export LOG=$T/log DATA=$T/data BACKUPS=$T/b POLL=1
  export SERVER="$SH $HERE/fake-server.sh"
  unset STOP_CODE DIE_AFTER
  BACKUP_HOUR_UTC=$other
  export BACKUP_HOUR_UTC
}

# Run run.sh for $1 seconds, then stop it like Kubernetes would. Exit code goes to $c.
run_for() {
  $SH "$SCRIPTS/run.sh" > "$T/out" 2>&1 &
  r=$!
  sleep "$1"
  kill -TERM "$r" 2>/dev/null
  wait "$r"
  c=$?
  r=''
}

# Run send.sh with a fake wget in front, so no network is used. Exit code goes to $c.
send() {
  PATH=$T/bin:$PATH NAS=$T/nas PUSH_URL=http://example.invalid/push \
    $SH "$SCRIPTS/send.sh" > "$T/out" 2>&1
  c=$?
}

fake_wget() {
  printf '#!/bin/sh\necho "$@" > %s/pinged\n' "$T" > "$T/bin/wget"
  chmod +x "$T/bin/wget"
}

check() {
  if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; bad=1; fi
}

# Case 1: clean stop in the backup hour gives one archive and a second start.
setup
BACKUP_HOUR_UTC=$now
touch "$T/b/anytype-2020-01-01.tgz" "$T/b/anytype-2020-01-02.tgz"
run_for 5
check "clean stop in the backup hour: one archive, two starts" \
  '[ -s $T/b/anytype-$day.tgz ] && [ $(grep -c start $T/log) = 2 ]'

# Case 2: the archive holds the data but not the diagnostics folder.
check "archive holds the data, not diagnostic.data" \
  'tar -tzf $T/b/anytype-$day.tgz | grep -q "^./a$" &&
   ! tar -tzf $T/b/anytype-$day.tgz | grep -q "diagnostic.data/d"'

# Case 3: with two older archives, only the newest 2 are left.
check "two older archives: only the newest 2 are left" \
  '[ $(ls $T/b | wc -l) = 2 ] && [ ! -e $T/b/anytype-2020-01-01.tgz ]'

# Case 4: when the pod is stopped, the server gets the signal and the exit code is 0.
check "pod is stopped: server gets the signal, exit code 0" \
  '[ $(grep -c stop $T/log) = 2 ] && [ $c = 0 ]'

# Case 5: the server stops with code 1, so no archive, but it starts again.
setup
BACKUP_HOUR_UTC=$now
STOP_CODE=1
export STOP_CODE
run_for 5
check "server stops with code 1: no archive, started again" \
  '[ -z "$(ls $T/b)" ] && [ $(grep -c start $T/log) = 2 ]'

# Case 6: in any other hour there is no archive and the server starts once.
setup
run_for 3
check "any other hour: no archive, started once" \
  '[ -z "$(ls $T/b)" ] && [ $(grep -c start $T/log) = 1 ] && [ $c = 0 ]'

# Case 7: the server dies by itself, so the script exits 1 and Kubernetes restarts it.
setup
DIE_AFTER=3
export DIE_AFTER
$SH "$SCRIPTS/run.sh" > "$T/out" 2>&1
c=$?
check "server dies by itself: script exits 1" \
  '[ $c = 1 ] && [ -z "$(ls $T/b)" ]'

# Case 8: BACKUPS cannot be written, yet the server starts again.
setup
BACKUP_HOUR_UTC=$now
BACKUPS=$T/missing
export BACKUPS
run_for 5
check "BACKUPS cannot be written: started again, copy failed" \
  '[ $(grep -c start $T/log) = 2 ] && grep -q "copy failed" $T/out'

# Case 9: send.sh with 7 older archives on the NAS sends the new one and reports.
setup
fake_wget
for i in 1 2 3 4 5 6 7; do touch "$T/nas/anytype-2020-01-0$i.tgz"; done
echo data > "$T/b/anytype-$day.tgz"
send
check "send.sh: identical copy arrives, 7 are left, reported" \
  '[ $c = 0 ] && cmp -s $T/b/anytype-$day.tgz $T/nas/anytype-$day.tgz &&
   [ $(ls $T/nas | wc -l) = 7 ] && [ -e $T/pinged ]'

# Case 10: the newest archive is 24 hours old (tonight's copy is missing), so send.sh fails.
rm -f "$T/pinged"
touch -d "24 hours ago" "$T/b/anytype-$day.tgz"
send
check "send.sh: only a 24 hour old archive fails, no report" \
  '[ $c = 1 ] && grep -q "no copy" $T/out && [ ! -e $T/pinged ]'

# Case 11: only a half-written .partial exists, so send.sh fails and sends nothing.
setup
fake_wget
echo half > "$T/b/.partial"
send
check "send.sh: only a .partial fails, nothing sent" \
  '[ $c = 1 ] && grep -q "no copy" $T/out && [ -z "$(ls -A $T/nas)" ]'

exit $bad
