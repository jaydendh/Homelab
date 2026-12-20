#!/usr/bin/env bash
# Smoke test for the agent office image. Usage: test.sh <image>
# Runs the image the way the pod will: user 1000, read-only root, no
# capabilities, no privilege escalation, 128 MB, writable only in /tmp and /data.
set -euo pipefail

# Git Bash on Windows rewrites paths like /tmp into C:/... before docker sees
# them. This turns that off.
export MSYS_NO_PATHCONV=1

# Plain Windows programs need C:/... paths, so use cygpath when it exists.
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
static="$here/app/static"
image="${1:?usage: test.sh <image>}"
name="agent-office-test-$$"
name2="agent-office-test-notoken-$$"
name3="agent-office-test-again-$$"
name4="agent-office-test-nodisk-$$"
token="test-token-not-a-real-secret"
work="$(winpath "$(mktemp -d)")"
# The folder that stands for the pod's volume at /data. User 1000 in the container must be
# able to write in it, also on Linux, where mktemp makes a folder only I can use.
mkdir "$work/data"
chmod 777 "$work/data"

fail() { echo "FAIL: $1"; exit 1; }

# Remove only the containers this script starts, and the temporary folder.
cleanup() {
  [ -z "${curl_pid:-}" ] || kill "$curl_pid" >/dev/null 2>&1 || true
  docker rm -f "$name" "$name2" "$name3" "$name4" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# 1. The image must exist locally.
docker image inspect "$image" >/dev/null 2>&1 || fail "image not found: $image"

# (grep -v drops GPG_KEY, which the Python base image sets and which is not ours.)
# 2. The image is set up to run as user 1000, and has no token baked in.
[ "$(docker image inspect -f '{{.Config.User}}' "$image")" = appuser ] || fail "the image does not run as appuser"
# No environment name may look like a secret. A secret belongs to the run, not the image.
if docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$image" | grep -v '^GPG_KEY=' | grep -iqE '^[^=]*(TOKEN|SECRET|PASSWORD|KEY)[^=]*='; then
  fail "a token or key is set inside the image"
fi

# 3. A container without OFFICE_TOKEN must stop by itself, with an error.
docker run -d --name "$name2" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --tmpfs /tmp "$image" >/dev/null
stopped=""
for _ in $(seq 1 20); do
  [ "$(docker inspect -f '{{.State.Running}}' "$name2")" = false ] && { stopped=1; break; }
  sleep 0.5
done
[ -n "$stopped" ] || fail "a container without OFFICE_TOKEN kept running"
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name2")" != 0 ] || fail "a container without OFFICE_TOKEN stopped with exit code 0"
docker rm -f "$name2" >/dev/null

# 4. Start it the way the pod does, on a free local port.
docker run -d --name "$name" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --tmpfs /tmp -e OFFICE_TOKEN="$token" \
  -v "$work/data:/data" -e LOOKS_FILE=/data/looks.json \
  -p 127.0.0.1::8000 "$image" >/dev/null
# Docker can answer with nothing right after the start, so ask again for 10 seconds.
port=""
for _ in $(seq 1 20); do   # right after the start, Docker Desktop can still answer with nothing
  port="$(docker port "$name" 8000/tcp 2>/dev/null | head -n 1 | sed 's/.*://' | tr -d '\r' || true)"
  [ -n "$port" ] && break
  sleep 0.5
done
[ -n "$port" ] || fail "no host port for the container"
base="http://127.0.0.1:$port"

ok=""
for _ in $(seq 1 30); do
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { docker logs "$name" 2>&1 | tail -20; fail "container exited"; }
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$base/healthz" || true)" = 200 ] && { ok=1; break; }
  sleep 1
done
[ -n "$ok" ] || { docker logs "$name" 2>&1 | tail -20; fail "/healthz never answered"; }

# 5. Restrictions: user 1000, no capabilities, read-only root, 128 MB.
[ "$(docker exec "$name" id -u)" = 1000 ] || fail "uid is not 1000"
docker exec "$name" grep -q '^CapEff:[[:space:]]*0*$' /proc/1/status || fail "the process has capabilities"
if docker exec "$name" touch /app/x 2>/dev/null; then fail "the root filesystem is writable"; fi
[ "$(docker inspect -f '{{.HostConfig.Memory}}' "$name")" = 134217728 ] || fail "memory limit is not 128 MB"

# 6. The image holds the app and requirements.txt, and nothing else:
# no tests, no hook, no token.
[ "$(docker exec "$name" ls -A /app | sort | tr '\n' ' ')" = "app requirements.txt " ] || fail "/app holds more than app and requirements.txt"
# Look for tests, the hook, .env and token files anywhere in the image, except
# folders that are not ours. `|| true`: find exits with an error on unreadable
# folders, and with pipefail that would hide a match.
if { docker exec "$name" find / -xdev \( -path /proc -o -path /sys -o -path /usr -o -path /root -o -path /etc/ssl/private \) -prune -o \( -name 'tests' -o -name 'test_*' -o -name '*.test.*' -o -name 'hook' \
     -o -name '*.mjs' -o -name '.env' -o -name 'token*' \) -print 2>/dev/null || true; } | grep .; then
  fail "the image holds tests, the hook or a token file"
fi
# The real token is 64 hex characters. None may be in the app or a home folder.
if docker exec "$name" grep -rIlE '(^|[^0-9a-f])[0-9a-f]{64}([^0-9a-f]|$)' /app /home 2>/dev/null | grep .; then
  fail "something that looks like a token is in the image"
fi

# 7. The API: an event with the token is accepted, one without is refused.
event='{"machine":"test","session":"0123456789abcdef","agent":"","role":"claude","project":"check","event":"PreToolUse","tool":"Bash","at":1797724800000}'
post() { curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' "$@" -d "$event" "$base/api/events" || true; }
[ "$(post -H "Authorization: Bearer $token")" = 204 ] || fail "an event with the token was not accepted"
[ "$(post)" = 401 ] || fail "an event without a token was not refused"
[ "$(post -H "Authorization: Bearer wrong")" = 401 ] || fail "an event with a wrong token was not refused"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -d '{"machine":"test","agents":[]}' "$base/api/team" || true)" = 401 ] || fail "a team without a token was not refused"
curl -s "$base/api/people" | grep -q '"machine":"test"\|"test"' || fail "the event does not show in /api/people"

# 7b. Looks: no token needed, only from the lists, only for somebody the office knows.
[ "$(curl -s -o "$work/out" -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -H "Authorization: Bearer $token" -d '{"machine":"test","agents":[{"name":"scout"}]}' "$base/api/team" || true)" = 204 ] || fail "a team with the token was not accepted"
look='{"color":"clay","hat":"crown","cut":"bun","hair":"blond","skin":"tan"}'
putlook() { curl -s -o "$work/out" -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -d "$1" "$base/api/look" || true; }
[ "$(putlook "{\"machine\":\"test\",\"name\":\"scout\",\"look\":$look}")" = 204 ] || fail "a look without a token was not saved"
curl -s "$base/api/people" | grep -q '"looks":{"test":{"scout":{"color":"clay","hat":"crown","cut":"bun","hair":"blond","skin":"tan"}}}' || fail "the look does not show in /api/people"
[ "$(putlook '{"machine":"test","name":"scout","look":{"color":"black","hat":"crown","cut":"bun","hair":"blond","skin":"tan"}}')" = 422 ] || fail "a wrong look was not refused with 422"
[ "$(putlook "{\"machine\":\"test\",\"name\":\"nobody\",\"look\":$look}")" = 404 ] || fail "a look for an unknown person was not refused with 404"
[ -s "$work/data/looks.json" ] || fail "the look was not written to /data/looks.json"

# 8. The page, and every file that is in app/static/ right now.
[ "$(curl -s -o "$work/index" -w '%{http_code}' "$base/" || true)" = 200 ] || fail "/ is not 200"
grep -qi '<html' "$work/index" || fail "/ is not a page"
# The browser must ask each time whether a file changed, so old and new files never mix.
head="$(curl -s -D - -o "$work/index" "$base/" | tr -d '\r')"
grep -qix 'cache-control: no-cache' <<<"$head" || fail "/ has no Cache-Control: no-cache"
count=0
while IFS= read -r -d '' file; do
  rel="${file#"$static"/}"
  [ "$(curl -s -o "$work/file" -w '%{http_code}' "$base/static/$rel" || true)" = 200 ] || fail "/static/$rel is not 200"
  cmp -s "$work/file" "$file" || fail "/static/$rel differs from app/static/$rel"
  # The slim image has no list of file types: the server must know these itself.
  case "$rel" in
    *.js) want="text/javascript" ;;
    *.json) want="application/json" ;;
    *.webp) want="image/webp" ;;
    *.css) want="text/css" ;;
    *.svg) want="image/svg+xml" ;;
    *) want="" ;;
  esac
  head="$(curl -s -D - -o "$work/file" "$base/static/$rel" | tr -d '\r')"
  if [ -n "$want" ]; then
    grep -iE '^content-type:' <<<"$head" | grep -qi "^content-type: $want" || fail "/static/$rel is not $want"
  fi
  grep -qix 'cache-control: no-cache' <<<"$head" || fail "/static/$rel has no Cache-Control: no-cache"
  count=$((count + 1))
done < <(find "$static" -type f -print0)
[ "$count" -gt 0 ] || fail "app/static/ holds no files"
[ "$(docker exec "$name" find /app/app/static -type f | wc -l)" -eq "$count" ] || fail "the image holds static files that are not in app/static/"
echo "served $count files from app/static/"
# three.js's license must travel with it, and the Blender scripts (art/) must not be in the image.
[ -f "$static/vendor/three-LICENSE.txt" ] || fail "vendor/three-LICENSE.txt is not in app/static/"
[ "$(curl -s -o "$work/file" -w '%{http_code}' "$base/static/vendor/three-LICENSE.txt" || true)" = 200 ] || fail "the three.js license is not served"
# `|| true` inside the braces: find exits with an error on unreadable folders, and with pipefail that
# would hide a match.
if { docker exec "$name" find /app \( -name art -o -name '*.py' \) -print 2>/dev/null || true; } | grep -v '^/app/app/[a-z_]*\.py$' | grep .; then
  fail "the image holds an art folder or a .py file that is not the app's"
fi

# 9. A docker stop with an open stream takes less than 5 seconds.
# Open the stream and keep what it sends in a file. It must send a `data: ` line,
# stay open, and leave the container running.
curl -s -N "$base/api/stream" > "$work/stream" &
curl_pid=$!
for _ in $(seq 1 20); do grep -q '^data: ' "$work/stream" && break; sleep 0.25; done
grep -q '^data: ' "$work/stream" || fail "/api/stream sends nothing"
sleep 1
kill -0 "$curl_pid" 2>/dev/null || fail "/api/stream did not stay open"
[ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail "the container stopped by itself"
start=$SECONDS
docker stop "$name" >/dev/null
[ $((SECONDS - start)) -lt 5 ] || fail "docker stop took 5s or more"

# 10. The look is still there after a new container with the same folder.
# Waits until a container answers on /healthz and sets $base to its address.
start_again() {
  local cname="$1" p=""
  for _ in $(seq 1 20); do
    p="$(docker port "$cname" 8000/tcp 2>/dev/null | head -n 1 | sed 's/.*://' | tr -d '\r' || true)"
    [ -n "$p" ] && break
    sleep 0.5
  done
  [ -n "$p" ] || fail "no host port for the container $cname"
  base="http://127.0.0.1:$p"
  for _ in $(seq 1 30); do
    [ "$(docker inspect -f '{{.State.Running}}' "$cname")" = true ] || { docker logs "$cname" 2>&1 | tail -20; fail "container $cname exited"; }
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$base/healthz" || true)" = 200 ] && return 0
    sleep 1
  done
  docker logs "$cname" 2>&1 | tail -20
  fail "$cname: /healthz never answered"
}
docker run -d --name "$name3" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --tmpfs /tmp -e OFFICE_TOKEN="$token" \
  -v "$work/data:/data" -e LOOKS_FILE=/data/looks.json \
  -p 127.0.0.1::8000 "$image" >/dev/null
start_again "$name3"
curl -s "$base/api/people" | grep -q '"looks":{"test":{"scout":{"color":"clay","hat":"crown","cut":"bun","hair":"blond","skin":"tan"}}}' || fail "the look is gone after a new container with the same folder"
docker rm -f "$name3" >/dev/null

# 11. A looks file in a place that can't be written: the office is healthy, and a save says 503.
docker run -d --name "$name4" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --tmpfs /tmp -e OFFICE_TOKEN="$token" -e LOOKS_FILE=/nowhere/looks.json \
  -p 127.0.0.1::8000 "$image" >/dev/null
start_again "$name4"
[ "$(curl -s -o "$work/out" -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -H "Authorization: Bearer $token" -d '{"machine":"test","agents":[{"name":"scout"}]}' "$base/api/team" || true)" = 204 ] || fail "a team was not accepted in the container without a disk"
[ "$(putlook "{\"machine\":\"test\",\"name\":\"scout\",\"look\":$look}")" = 503 ] || fail "a save without a disk did not answer 503"
curl -s "$base/api/people" | grep -q '"looks":{}' || fail "a failed save changed the looks"
docker rm -f "$name4" >/dev/null

echo "all checks passed"
