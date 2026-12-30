#!/usr/bin/env bash
# Smoke test for the homepage app. Usage: test.sh (no arguments)
# Checks the ConfigMap's files, then runs the image the way the pod will:
# user 1000, read-only root, no capabilities, config folder read-only,
# writable only in /tmp and /app/.next/cache.
set -euo pipefail

# Git Bash on Windows rewrites paths like /tmp into C:/... before docker sees
# them. This turns that off.
export MSYS_NO_PATHCONV=1

# Plain Windows programs (kubectl, node, docker) need C:/... paths, so use
# cygpath when it exists (Git Bash) and the ordinary path otherwise.
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(winpath "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)")"
image="ghcr.io/gethomepage/homepage:v2.10.0"
name="homepage-test-$$"
work="$(winpath "$(mktemp -d)")"

fail() { echo "FAIL: $1"; exit 1; }

# Remove only the container this script starts, and the temporary folder.
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

# 1. Write the ConfigMap's data to a temporary folder.
[ -f "$here/configmap.yaml" ] || fail "configmap.yaml does not exist"
mkdir "$work/config"
kubectl create --dry-run=client -o json -f "$here/configmap.yaml" > "$work/cm.json" \
  || fail "configmap.yaml is not valid"
node -e '
  const fs = require("fs");
  const cm = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  for (const [file, text] of Object.entries(cm.data || {}))
    fs.writeFileSync(process.argv[2] + "/" + file, text);
' "$work/cm.json" "$work/config"

# 2. Exactly these nine files, no more, no fewer.
expected="bookmarks.yaml custom.css custom.js docker.yaml kubernetes.yaml proxmox.yaml services.yaml settings.yaml widgets.yaml"
actual="$(ls "$work/config" | sort | tr '\n' ' ' | sed 's/ $//')"
[ "$actual" = "$expected" ] || fail "config files are: $actual"

# 2b. Every {{HOMEPAGE_VAR_...}} value must be in quotes (commented lines count
# too), or YAML reads the braces as an object and the link breaks.
# Quoted text is removed first, so what is left must not contain a variable.
if sed 's/"[^"]*"//g' "$work"/config/*.yaml | grep '{{HOMEPAGE_VAR_'; then
  fail "a {{HOMEPAGE_VAR_...}} value is not in quotes"
fi

# 3. No IPv4 address in any manifest (the repository is public).
if grep -nE '(^|[^0-9.])[0-9]{1,3}(\.[0-9]{1,3}){3}($|[^0-9])' "$here"/*.yaml; then
  fail "a manifest contains something that looks like an IPv4 address"
fi

# 4. Start the image with the pod's restrictions and a free local port.
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image" >/dev/null || fail "image not found: $image"
port="$(node -e 'const s=require("net").createServer().listen(0,()=>{console.log(s.address().port);s.close()})')"
docker run -d --name "$name" --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m \
  --tmpfs /tmp:uid=1000,gid=1000 --tmpfs /app/.next/cache:uid=1000,gid=1000 \
  -v "$work/config:/app/config:ro" \
  -e HOMEPAGE_ALLOWED_HOSTS="pod.example:3000,home.lab.crimsonbadger.org,home.home.lan" -e LOG_TARGETS=stdout \
  -p "127.0.0.1:$port:3000" "$image" >/dev/null

# 5. Wait for the health check (up to 2 minutes), then check the pages.
# Homepage refuses hosts it doesn't know, the health check included.
get() { curl -s -o "$2" -w '%{http_code}' -H "Host: $1" "http://127.0.0.1:$port$3" || true; }
ok=""
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { docker logs "$name" 2>&1 | tail -20; fail "container exited"; }
  [ "$(get home.lab.crimsonbadger.org "$work/h" /api/healthcheck)" = 200 ] && { ok=1; break; }
  sleep 2
done
[ -n "$ok" ] || { docker logs "$name" 2>&1 | tail -20; fail "health check never answered"; }

[ "$(get home.lab.crimsonbadger.org "$work/root" /)" = 200 ] || fail "/ is not 200"
[ "$(get home.lab.crimsonbadger.org "$work/validate" /api/validate)" = 200 ] || fail "/api/validate is not 200"
[ "$(tr -d '[:space:]' < "$work/validate")" = "[]" ] || { cat "$work/validate"; fail "/api/validate is not []"; }
[ "$(get home.lab.crimsonbadger.org "$work/services" /api/services)" = 200 ] || fail "/api/services is not 200"
for n in "Argo CD" "megatron" "jayden1" "Nodes ready"; do
  grep -q "$n" "$work/services" || fail "/api/services lacks: $n"
done
# The Dashboards tab: the two Grafana frames must be in the page's services.
for n in "dash-cluster" "dash-nodes" "https://grafana.lab.crimsonbadger.org/d/"; do
  grep -q "$n" "$work/services" || fail "/api/services lacks the dashboard: $n"
done
grep -q "tab: Dashboards" "$work/config/settings.yaml" || fail "settings.yaml has no Dashboards tab"
# The Office tab: its group, the frame, and the Agent office card.
grep -q "tab: Office" "$work/config/settings.yaml" || fail "settings.yaml has no Office tab"
for n in "Agent office" "\"id\":\"office\"" "\"src\":\"https://office.lab.crimsonbadger.org\"" "\"href\":\"https://office.lab.crimsonbadger.org\""; do
  grep -q -F "$n" "$work/services" || fail "/api/services lacks the office: $n"
done
# The Anytype tab: the link (the closing quote makes a link with slashes fail),
# and a query that names the anytype namespace.
# /api/services is JSON, so the quotes inside a query come back escaped.
for n in '"href":"anytype:"' 'kube_statefulset_status_replicas_ready{namespace=\"anytype\"'; do
  grep -qF -- "$n" "$work/services" || fail "/api/services lacks the Anytype card: $n"
done
grep -q "tab: Anytype" "$work/config/settings.yaml" || fail "settings.yaml has no Anytype tab"
# The This week card: a customapi dynamic list that reads the roadmap sync's JSON.
# The page's services must name the card; the widget settings (URL, mappings) are
# checked in the config file itself, because the page may not pass them on.
for n in '"name":"This week"' '"type":"customapi"'; do
  grep -qF -- "$n" "$work/services" || fail "/api/services lacks the Anytype list card: $n"
done
for n in 'roadmap-lists.roadmap-sync.svc.cluster.local/week.json' 'display: dynamic-list' 'items: items' 'label: label'; do
  grep -qF -- "$n" "$work/config/services.yaml" || fail "services.yaml lacks the Anytype list card: $n"
done
# The two columns belong to the Anytype group: look only at the lines right after it.
grep -A4 '^  Anytype:' "$work/config/settings.yaml" | grep -q "columns: 2" || fail "settings.yaml: the Anytype group does not have 2 columns"
# The Progress tab: its group and the frame, like the Office tab.
grep -q "tab: Progress" "$work/config/settings.yaml" || fail "settings.yaml has no Progress tab"
for n in "\"id\":\"progress\"" "\"src\":\"https://progress.lab.crimsonbadger.org\""; do
  grep -q -F "$n" "$work/services" || fail "/api/services lacks the progress frame: $n"
done
[ "$(get home.home.lan "$work/old" /)" = 200 ] || fail "the old name home.home.lan is not 200"
[ "$(get wrong.example "$work/wrong" /api/services)" != 200 ] || fail "a wrong host got 200"

# 6. The log must show no write failures.
if docker logs "$name" 2>&1 | grep -E 'EROFS|EACCES|Failed to initialize'; then
  fail "the log shows a write or start-up error"
fi

echo "all checks passed"
