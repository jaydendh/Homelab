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

# 2c. No API key in Git: every key, password, username or token in the config is
# a {{HOMEPAGE_VAR_...}} reference, which the pod fills in from a Secret.
if grep -nE '^[[:space:]]*(key|password|username|token|apiKey|secret):' "$work"/config/*.yaml \
    | grep -vE ':[[:space:]]*"\{\{HOMEPAGE_VAR_[A-Z0-9_]+\}\}"[[:space:]]*$'; then
  fail "a key, password, username or token is not a {{HOMEPAGE_VAR_...}} reference"
fi

# 2d. Both Secrets stay optional, so the page starts without them.
for s in homepage-addresses homepage-widget-keys; do
  grep -A1 "name: $s" "$here/deployment.yaml" | grep -q "optional: true" \
    || fail "deployment.yaml: the Secret $s is not an optional envFrom"
done

# 3. No IPv4 address in any manifest (the repository is public).
if grep -nE '(^|[^0-9.])[0-9]{1,3}(\.[0-9]{1,3}){3}($|[^0-9])' "$here"/*.yaml; then
  fail "a manifest contains something that looks like an IPv4 address"
fi

# 4. Start the image with the pod's restrictions and a free local port.
# Made-up values for every variable the config uses, as the two Secrets give them
# (the README lists the same names). The addresses must show up in the page; the
# keys must never reach the browser. ".invalid" names never resolve.
fake_addresses=(
  HOMEPAGE_VAR_OPNSENSE_URL=http://opnsense.invalid
  HOMEPAGE_VAR_PROXMOX_URL=https://proxmox.invalid:8006
  HOMEPAGE_VAR_TRUENAS_URL=https://truenas.invalid
  HOMEPAGE_VAR_JELLYFIN_URL=http://jellyfin.invalid:8096
)
fake_keys=(
  HOMEPAGE_VAR_ARGOCD_TOKEN=fake-secret-argocd-token
  HOMEPAGE_VAR_PROXMOX_TOKEN_ID=fake-secret-proxmox-token-id
  HOMEPAGE_VAR_PROXMOX_TOKEN_SECRET=fake-secret-proxmox-token-secret
  HOMEPAGE_VAR_TRUENAS_KEY=fake-secret-truenas-key
)
envs=()
for v in "${fake_addresses[@]}" "${fake_keys[@]}"; do envs+=(-e "$v"); done
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image" >/dev/null || fail "image not found: $image"
port="$(node -e 'const s=require("net").createServer().listen(0,()=>{console.log(s.address().port);s.close()})')"
docker run -d --name "$name" --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m \
  --tmpfs /tmp:uid=1000,gid=1000 --tmpfs /app/.next/cache:uid=1000,gid=1000 \
  -v "$work/config:/app/config:ro" \
  -e HOMEPAGE_ALLOWED_HOSTS="pod.example:3000,home.home.lan" -e LOG_TARGETS=stdout \
  "${envs[@]}" \
  -p "127.0.0.1:$port:3000" "$image" >/dev/null

# 5. Wait for the health check (up to 2 minutes), then check the pages.
# Homepage refuses hosts it doesn't know, the health check included.
get() { curl -s -o "$2" -w '%{http_code}' -H "Host: $1" "http://127.0.0.1:$port$3" || true; }
ok=""
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { docker logs "$name" 2>&1 | tail -20; fail "container exited"; }
  [ "$(get home.home.lan "$work/h" /api/healthcheck)" = 200 ] && { ok=1; break; }
  sleep 2
done
[ -n "$ok" ] || { docker logs "$name" 2>&1 | tail -20; fail "health check never answered"; }

[ "$(get home.home.lan "$work/root" /)" = 200 ] || fail "/ is not 200"
[ "$(get home.home.lan "$work/validate" /api/validate)" = 200 ] || fail "/api/validate is not 200"
[ "$(tr -d '[:space:]' < "$work/validate")" = "[]" ] || { cat "$work/validate"; fail "/api/validate is not []"; }
[ "$(get home.home.lan "$work/services" /api/services)" = 200 ] || fail "/api/services is not 200"
for n in "Argo CD" "megatron" "TrueNAS" "jayden1" "Nodes ready" "AI chat"; do
  grep -q "$n" "$work/services" || fail "/api/services lacks: $n"
done
# The Home tab: its four groups, and the live widgets in them.
for g in Cluster Storage AI Apps; do
  grep -A1 "^  $g:" "$work/config/settings.yaml" | grep -q "tab: Home" \
    || fail "settings.yaml: the $g group is not on the Home tab"
done
for n in '"type":"argocd"' '"type":"prometheus"' '"type":"uptimekuma"' '"type":"proxmox"' '"type":"truenas"'; do
  grep -qF -- "$n" "$work/services" || fail "/api/services lacks the widget: $n"
done
# The Secrets: every variable was filled in (so the config uses only the names
# above), the addresses reach the page, and no API key reaches the browser.
if grep -o '{{HOMEPAGE_VAR_[A-Z0-9_]*}}' "$work/root" "$work/services"; then
  fail "a {{HOMEPAGE_VAR_...}} variable was not filled in: add it to the README and to this test"
fi
grep -qF '"href":"http://opnsense.invalid"' "$work/services" || fail "the OPNsense address was not filled in"
for kv in "${fake_keys[@]}"; do
  if grep -qF -- "${kv#*=}" "$work/root" "$work/services"; then
    fail "an API key reaches the browser: ${kv%%=*}"
  fi
done
# The Dashboards tab: the two Grafana frames must be in the page's services.
for n in "dash-cluster" "dash-nodes" "grafana.home.lan/d/"; do
  grep -q "$n" "$work/services" || fail "/api/services lacks the dashboard: $n"
done
grep -q "tab: Dashboards" "$work/config/settings.yaml" || fail "settings.yaml has no Dashboards tab"
# The Office tab: its group, the frame, and the Agent office card.
grep -q "tab: Office" "$work/config/settings.yaml" || fail "settings.yaml has no Office tab"
for n in "Agent office" "\"id\":\"office\"" "\"src\":\"http://office.home.lan\"" "\"href\":\"http://office.home.lan\""; do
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
for n in "\"id\":\"progress\"" "\"src\":\"http://progress.home.lan\""; do
  grep -q -F "$n" "$work/services" || fail "/api/services lacks the progress frame: $n"
done
[ "$(get wrong.example "$work/wrong" /api/services)" != 200 ] || fail "a wrong host got 200"

# 6. The log must show no write failures.
if docker logs "$name" 2>&1 | grep -E 'EROFS|EACCES|Failed to initialize'; then
  fail "the log shows a write or start-up error"
fi

echo "all checks passed"
