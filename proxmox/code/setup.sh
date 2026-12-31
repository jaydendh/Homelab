#!/usr/bin/env bash
# shellcheck disable=SC2034  # the pinned versions are used in ct_script through indirection
# Makes the LXC container `code` on the Proxmox host: code-server (VS Code in the browser) and the
# OpenCode agent, with a gate that holds the keys and a firewall by user. Run once, as root, on the host.
# What it does and why: proxmox/code/README.md and docs/superpowers/specs/2026-12-30-code-workspace-design.md.
#
#   setup.sh                    make the container (asks first)
#   setup.sh set-password       new password for the editor
#   setup.sh set-ai-key         new Open WebUI key for the model
#   setup.sh set-office-token   new token for the agent office
#   setup.sh check              check an existing container
#   setup.sh set-addresses --ai-url URL --office-url URL   where the gate finds the chat page and the office
#   setup.sh update-files       put the files of this folder in an existing container again (no secrets asked)
#
# Settings (environment or flag): CTID --ctid, NAME --name, CORES --cores, MEMORY --memory (MB),
# SWAP --swap (MB), DISK --disk (GB), STORAGE --storage, BRIDGE --bridge, ONBOOT --onboot,
# STARTUP_ORDER --order, TEMPLATE_STORAGE --template-storage.
#
# Secrets (the password, the key, the token) are asked for with hidden input and go into the container
# through standard input. They are never in an argument, never printed and never in a file on the host.
{ set +x; } 2>/dev/null   # a trace (bash -x) would print the secrets as they are handled
set -euo pipefail
export LC_ALL=C           # character ranges like [!-~] mean the same everywhere (in en_US.UTF-8 they do not)

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
FILES=$HERE/files

CTID=${CTID:-104}
NAME=${NAME:-code}
CORES=${CORES:-4}
MEMORY=${MEMORY:-8192}
SWAP=${SWAP:-1024}
DISK=${DISK:-60}
STORAGE=${STORAGE:-nvme-vm}
BRIDGE=${BRIDGE:-vmbr0}
ONBOOT=${ONBOOT:-1}
STARTUP_ORDER=${STARTUP_ORDER:-4}
TEMPLATE_STORAGE=${TEMPLATE_STORAGE:-local}

# Pinned versions. Each download is checked against its hash before it is used.
NODE_VERSION=24.24.0
NODE_SHA256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
CODE_SERVER_VERSION=4.151.0
CODE_SERVER_SHA256=e1b6f213383e0c5021ee5652a68769b99879fbdcc01cc0eac01a16967143be01
OPENCODE_VERSION=1.19.6
OPENCODE_SHA512=494412d36deee3afb6fb03147a3d429bc5521691d477673a70ee26dabeecb9168282b7488d1d625ebede6e5df5c5bfe01f36984bae719e3d5fc51a87a73854d4
UV_VERSION=0.14.0
UV_SHA256=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9

WARM_LIMIT=900                # seconds for the first start of OpenCode (see warm_up_opencode)
DEFAULT_AI_URL=https://ai.lab.crimsonbadger.org          # the same defaults as in files/gate.mjs
DEFAULT_OFFICE_URL=https://office.lab.crimsonbadger.org
ENV_FILE=/etc/code-gate.env   # in the container: the gate's addresses (not secret), read by code-gate.service
AI_URL="" OFFICE_URL=""
MIN_PASSWORD=12
EXTRA_MEMORY_MB=2048          # what the host must have free on top of the container's memory
MARKER=/etc/code-workspace    # a file inside the container: this script made it
# Only for the tests: other places for what is normally /etc/pve and /proc/meminfo
PVE_DIR=${PVE_DIR:-/etc/pve}
MEMINFO=${MEMINFO:-/proc/meminfo}

STEP="starting"
CREATED=0
CREATE_FAILED=0
PW="" KEY="" TOKEN=""

say() { printf '%s\n' "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
step() { STEP=$1; printf '\n==> %s\n' "$1"; }

on_exit() {
  local rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ] && [ "$CREATE_FAILED" = 1 ]; then
    {
      printf '\n"pct create" failed, so it is not known what, if anything, was made for ID %s.\n' "$CTID"
      printf 'Look at it with:  pct config %s\n' "$CTID"
      printf 'This script prints no command to remove it, because it can not tell. Nothing was removed.\n'
    } >&2
  elif [ "$rc" -ne 0 ] && [ "$CREATED" = 1 ]; then
    {
      printf '\nIt failed at this step: %s\n' "$STEP"
      printf 'The container %s is half made. It is NOT removed by this script. To remove it, run:\n\n' "$CTID"
      printf '    pct stop %s; pct destroy %s --purge\n\n' "$CTID" "$CTID"
      printf 'Fix the cause and run setup.sh again.\n'
    } >&2
  elif [ "$rc" -ne 0 ] && [ "$STEP" != "starting" ]; then
    printf '\nIt failed at this step: %s\n' "$STEP" >&2
  fi
  exit "$rc"
}
trap on_exit EXIT

usage() { sed -n '3,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# ---------- helpers ----------

# Runs a command in the container. It gets no standard input, so it can not eat what the person types.
ct() { pct exec "$CTID" -- "$@" </dev/null; }

# Runs a script in the container. The script is the text of the argument (not standard input, so that
# no command in it can eat the rest of the script). The versions and hashes are put in front.
# Nothing secret goes through here.
# "pct exec" starts with a short PATH (no /usr/local/bin, where node, opencode and uv are), so a full one is set.
# LC_ALL=C.UTF-8 exists in every Ubuntu and keeps apt and perl from warning about a missing locale.
ct_script() {
  local script v
  script=$'set -euo pipefail\n'
  script+=$'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\nexport LC_ALL=C.UTF-8\n'
  for v in WARM_LIMIT NODE_VERSION NODE_SHA256 CODE_SERVER_VERSION CODE_SERVER_SHA256 OPENCODE_VERSION OPENCODE_SHA512 UV_VERSION UV_SHA256; do
    script+=$(printf '%s=%q' "$v" "${!v}")$'\n'
  done
  script+=$(cat)
  pct exec "$CTID" -- bash -c "$script" </dev/null
}

# Puts one of our files in the container
push() { pct push "$CTID" "$FILES/$1" "$2" --perms "${3:-0644}" --user 0 --group 0; }

# Hidden input from the person at the keyboard. Prints nothing of what was typed.
ask_hidden() { # <prompt> <variable name>
  local value
  printf '%s' "$1" >&2
  IFS= read -rs value || { printf '\n' >&2; die "no more input (stdin is closed), so the question can not be answered. Nothing was changed."; }
  printf '\n' >&2
  printf -v "$2" '%s' "$value"
}

# What a password may contain: it goes into a systemd EnvironmentFile, where quotes, backslashes and # have a meaning
PW_OK='^[A-Za-z0-9._,:+=@%^!~/-]+$'

ask_password() {
  local again
  while true; do
    ask_hidden "Password for the editor (at least $MIN_PASSWORD characters): " PW
    ask_hidden "Again: " again
    if [ "$PW" != "$again" ]; then say "The two do not match. Try again." >&2
    elif [ "${#PW}" -lt "$MIN_PASSWORD" ]; then say "Too short: at least $MIN_PASSWORD characters." >&2
    elif ! [[ $PW =~ $PW_OK ]]; then say "Use only letters, digits and . _ , : + = @ % ^ ! ~ / -" >&2
    else break; fi
  done
}

# A key or token: one line of plain characters, no spaces
valid_secret() { [[ $1 =~ ^[\!-~]{1,512}$ ]]; }

# Writes a secret into a file in the container, through standard input (not through an argument)
put_secret() { # <path> <owner> <variable name>
  local value=${!3}
  printf '%s\n' "$value" | pct exec "$CTID" -- sh -c "umask 077; cat > '$1.new' && chown '$2' '$1.new' && mv '$1.new' '$1'"
}

put_password() { printf 'PASSWORD=%s\n' "$PW" | pct exec "$CTID" -- sh -c "umask 077; cat > /etc/code-server/env.new && chown root:root /etc/code-server/env.new && mv /etc/code-server/env.new /etc/code-server/env"; }
put_key() { put_secret /etc/code-gate/openwebui-key gate:gate KEY; }
put_token() { put_secret /etc/code-gate/office-token gate:gate TOKEN; }

need_root_and_pve() {
  [ "$(id -u)" -eq 0 ] || die "run this as root, on the Proxmox host."
  local c
  for c in pct pvesm pveam pvesh; do command -v "$c" >/dev/null 2>&1 || die "'$c' not found: this is not a Proxmox VE host."; done
  [ -d "$PVE_DIR" ] || die "$PVE_DIR is missing: this is not a Proxmox VE host."
}

need_numbers() {
  local n
  for n in CTID CORES MEMORY SWAP DISK ONBOOT STARTUP_ORDER; do
    [[ ${!n} =~ ^(0|[1-9][0-9]*)$ ]] || die "$n must be a whole number without leading zeros (it is '${!n}')."
  done
  [ "$CTID" -ge 100 ] || die "CTID must be 100 or more."
  [[ $NAME =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || die "NAME must be a plain host name (lower case letters, digits, dashes)."
  [[ $STORAGE =~ ^[A-Za-z0-9._-]+$ && $BRIDGE =~ ^[A-Za-z0-9._-]+$ && $TEMPLATE_STORAGE =~ ^[A-Za-z0-9._-]+$ ]] || die "STORAGE, BRIDGE and TEMPLATE_STORAGE may only have letters, digits and . _ -"
}

# An existing container of ours: running, with our marker. For the set-* commands and check.
need_our_container() {
  pct status "$CTID" >/dev/null 2>&1 || die "there is no container $CTID."
  [[ $(pct status "$CTID") == *running* ]] || die "container $CTID is not running. Start it with: pct start $CTID"
  ct test -f "$MARKER" || die "container $CTID does not have the marker $MARKER, so it was not made by this script. Nothing was changed."
}

# ---------- checks before anything changes ----------

need_files() {
  local f
  for f in office.js gate.mjs opencode.json code-server.service code-gate.service nftables.conf profile-code.sh; do
    [ -f "$FILES/$f" ] || die "the file $FILES/$f is missing. setup.sh needs the whole folder proxmox/code (see the README)."
  done
}

TEMPLATE=""          # local:vztmpl/... when it is already on the host
TEMPLATE_MISSING=0

precheck() {
  need_root_and_pve
  need_numbers
  need_files

  # Guests that exist, on all nodes (an ID can also be a virtual machine)
  local guests
  guests=$(pvesh get /cluster/resources --type vm --output-format json 2>/dev/null) || die "could not list the guests (pvesh get /cluster/resources failed). Nothing was changed."
  if pct status "$CTID" >/dev/null 2>&1 || grep -Eq "\"vmid\" *: *${CTID}[^0-9]" <<<"$guests"; then
    die "ID $CTID is already used by a guest. This script never touches an existing guest. Choose another ID with CTID=<number> or --ctid."
  fi
  if grep -Eq "\"name\" *: *\"$NAME\"" <<<"$guests"; then
    die "a guest named '$NAME' exists already. This script never touches an existing guest. Choose another name with NAME=<name> or --name."
  fi

  # Storage: it must exist, be active, take containers and have room
  local row status avail_kb need_kb rootdir_storages
  row=$(pvesm status --storage "$STORAGE" 2>/dev/null | awk 'NR==2') || true
  [ -n "$row" ] || die "the storage '$STORAGE' does not exist. Choose one with STORAGE=<name> (see: pvesm status)."
  rootdir_storages=$(pvesm status --content rootdir 2>/dev/null | awk 'NR>1 {print $1}') || true
  grep -qx "$STORAGE" <<<"$rootdir_storages" || die "the storage '$STORAGE' can not hold containers (or is not active)."
  status=$(awk '{print $3}' <<<"$row")
  [ "$status" = active ] || die "the storage '$STORAGE' is not active (it says '$status')."
  avail_kb=$(awk '{print $6}' <<<"$row")
  need_kb=$((DISK * 1024 * 1024))
  [[ $avail_kb =~ ^[0-9]+$ ]] || die "could not read the free space of '$STORAGE'."
  [ "$avail_kb" -ge "$need_kb" ] || die "not enough room on '$STORAGE': $((avail_kb / 1024 / 1024)) GB free, $DISK GB wanted. Use DISK=<GB> for less, or another STORAGE."

  # Memory of the host: the container's memory plus a margin must be free (the model and the other guests keep theirs)
  local free_kb need_mem_kb
  free_kb=$(awk '/^MemAvailable:/ {print $2}' "$MEMINFO")
  [[ $free_kb =~ ^[0-9]+$ ]] || die "could not read MemAvailable."
  need_mem_kb=$(((MEMORY + EXTRA_MEMORY_MB) * 1024))
  [ "$free_kb" -ge "$need_mem_kb" ] || die "not enough free memory on the host: $((free_kb / 1024)) MB available, but $MEMORY MB for the container plus $EXTRA_MEMORY_MB MB margin = $((need_mem_kb / 1024)) MB are needed. Use MEMORY=<MB> for less, or stop something first."

  # The template
  TEMPLATE=$(pveam list "$TEMPLATE_STORAGE" 2>/dev/null | awk '$1 ~ /vztmpl\/ubuntu-24\.04-standard_.*\.tar\.(zst|gz|xz)$/ {print $1}' | sort -V | tail -n 1) || true
  [ -n "$TEMPLATE" ] || TEMPLATE_MISSING=1
}

print_plan() {
  cat <<EOF

This will make a new LXC container on this host:

  ID / name        $CTID / $NAME   (an existing guest is never touched)
  System           Ubuntu 24.04, unprivileged, nesting on
  Resources        $CORES cores, $MEMORY MB memory, $SWAP MB swap, $DISK GB on $STORAGE
  Network          $BRIDGE, address by DHCP
  Starts at boot   $([ "$ONBOOT" = 1 ] && echo yes || echo no), order $STARTUP_ORDER
  Template         $([ "$TEMPLATE_MISSING" = 1 ] && echo "not on this host: it will be downloaded with pveam from $TEMPLATE_STORAGE" || echo "$TEMPLATE")
  Installs         code-server $CODE_SERVER_VERSION, OpenCode $OPENCODE_VERSION, Node.js $NODE_VERSION, uv $UV_VERSION, git, a compiler
  Users            coder (editor and agents, no sudo), gate (holds the keys)
  Firewall         by user, loaded before the network services
  Checks           host memory (free: $(($(awk '/^MemAvailable:/ {print $2}' "$MEMINFO") / 1024)) MB), storage room, names and IDs: all passed

Next it asks for the editor password, the Open WebUI key and the office token (hidden input).
The key and the token may be left empty and added later.

EOF
}

# ---------- making the container ----------

get_template() {
  [ "$TEMPLATE_MISSING" = 1 ] || return 0
  step "Downloading the Ubuntu 24.04 template"
  pveam update
  local name
  name=$(pveam available --section system | awk '$2 ~ /^ubuntu-24\.04-standard_/ {print $2}' | sort -V | tail -n 1)
  [ -n "$name" ] || die "pveam does not list an Ubuntu 24.04 template. Nothing was made."
  pveam download "$TEMPLATE_STORAGE" "$name"
  TEMPLATE="$TEMPLATE_STORAGE:vztmpl/$name"
}

create_container() {
  step "Making the container $CTID"
  # The removal hint is only for a container that "pct create" really made
  CREATE_FAILED=1
  pct create "$CTID" "$TEMPLATE" \
    --hostname "$NAME" --ostype ubuntu --unprivileged 1 --features nesting=1 \
    --cores "$CORES" --memory "$MEMORY" --swap "$SWAP" \
    --rootfs "$STORAGE:$DISK" \
    --net0 "name=eth0,bridge=$BRIDGE,ip=dhcp" \
    --onboot "$ONBOOT" --startup "order=$STARTUP_ORDER" --timezone host
  CREATE_FAILED=0
  CREATED=1
  step "Starting it"
  pct start "$CTID"
  step "Waiting for the network"
  for _ in $(seq 1 60); do
    if ct sh -c 'ip -4 -o addr show dev eth0 | grep -q inet && getent hosts archive.ubuntu.com >/dev/null'; then return 0; fi
    sleep 2
  done
  return 1
}

# Name lookups go through the local resolver (127.0.0.53): the firewall lets coder ask only that one.
# Proxmox rewrites /etc/resolv.conf every time the container starts, unless this file exists.
resolver_step() {
  step "Pointing name lookups at the local resolver"
  ct_script <<'EOS'
touch /etc/.pve-ignore.resolv.conf
systemctl enable --now systemd-resolved
ln -sf /run/systemd/resolve/stub-resolv.conf /etc/resolv.conf
ok=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if getent hosts archive.ubuntu.com >/dev/null; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ]
EOS
}

install_system() {
  step "Installing packages"
  ct_script <<'EOS'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl xz-utils git openssh-client build-essential python3 python3-venv ripgrep unzip nftables systemd-resolved procps iproute2 less nano
# No SSH server in this container
apt-get purge -y -qq openssh-server 2>/dev/null || true
systemctl disable --now ssh.socket ssh.service 2>/dev/null || true
EOS

  resolver_step

  step "Making the users coder and gate"
  ct_script <<'EOS'
id coder >/dev/null 2>&1 || useradd --create-home --shell /bin/bash coder
id gate >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin gate
passwd --lock coder >/dev/null
install -d -o coder -g coder -m 0755 /home/coder/projects
install -d -o root -g root -m 0755 /etc/opencode /etc/code-server /usr/local/lib/code-gate
install -d -o gate -g gate -m 0700 /etc/code-gate
EOS

  step "Downloading and checking the programs"
  ct_script <<'EOS'
work=/var/tmp/code-setup
rm -rf "$work"; install -d -m 0755 "$work"; cd "$work"
fetch() { curl -fsSL --retry 5 --retry-delay 3 --connect-timeout 20 --speed-limit 1000 --speed-time 60 -o "$2" "$1"; }

# Node.js: the hash is checked before the archive is unpacked
fetch "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" node.tar.xz
echo "$NODE_SHA256  node.tar.xz" | sha256sum -c -
rm -rf "/opt/node-v$NODE_VERSION-linux-x64"
tar -xJf node.tar.xz -C /opt --no-same-owner
for b in node npm npx; do ln -sf "/opt/node-v$NODE_VERSION-linux-x64/bin/$b" "/usr/local/bin/$b"; done

# code-server
fetch "https://github.com/coder/code-server/releases/download/v$CODE_SERVER_VERSION/code-server_${CODE_SERVER_VERSION}_amd64.deb" code-server.deb
echo "$CODE_SERVER_SHA256  code-server.deb" | sha256sum -c -
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$work/code-server.deb"
# The package's own unit (code-server@.service) is not used: ours is code-server.service
systemctl disable --now code-server@coder 2>/dev/null || true

# OpenCode (the hash is the one npm lists, as hex)
fetch "https://registry.npmjs.org/opencode-linux-x64/-/opencode-linux-x64-$OPENCODE_VERSION.tgz" opencode.tgz
echo "$OPENCODE_SHA512  opencode.tgz" | sha512sum -c -
mkdir opencode; tar -xzf opencode.tgz -C opencode package/bin/opencode
install -m 0755 -o root -g root opencode/package/bin/opencode /usr/local/bin/opencode

# uv (and uvx), for Python
fetch "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-x86_64-unknown-linux-gnu.tar.gz" uv.tar.gz
echo "$UV_SHA256  uv.tar.gz" | sha256sum -c -
mkdir uv; tar -xzf uv.tar.gz -C uv --strip-components=1
install -m 0755 -o root -g root uv/uv uv/uvx /usr/local/bin/

cd /; rm -rf "$work"
EOS
}

push_files() {
  step "Putting our files in place"
  push opencode.json /etc/opencode/opencode.json
  push office.js /etc/opencode/office.js
  push gate.mjs /usr/local/lib/code-gate/gate.mjs
  push code-gate.service /etc/systemd/system/code-gate.service
  push code-server.service /etc/systemd/system/code-server.service
  # Under another name first: apply_and_restart checks it with nft before it replaces the rules in use
  push nftables.conf /etc/nftables.conf.new
  push profile-code.sh /etc/profile.d/code-workspace.sh
}

install_files() {
  push_files
  step "Putting the secrets in place (through standard input)"
  put_password
  [ -z "$KEY" ] || put_key
  [ -z "$TOKEN" ] || put_token
}

# Sets the rights, checks the firewall file, and (re)starts the firewall and the three services.
apply_and_restart() {
  step "Starting the firewall and the services"
  ct_script <<'EOS'
chown -R root:root /etc/opencode /usr/local/lib/code-gate
chmod 0755 /etc/opencode /usr/local/lib/code-gate
chmod 0644 /etc/opencode/* /usr/local/lib/code-gate/gate.mjs /etc/nftables.conf.new /etc/systemd/system/code-gate.service /etc/systemd/system/code-server.service
chmod 0700 /etc/code-gate; chown gate:gate /etc/code-gate
chmod 0600 /etc/code-server/env
nft -c -f /etc/nftables.conf.new
mv /etc/nftables.conf.new /etc/nftables.conf
systemctl daemon-reload
systemctl enable nftables.service code-gate.service code-server.service
systemctl restart nftables.service
systemctl restart code-gate.service
systemctl restart code-server.service
echo "made by proxmox/code/setup.sh" > /etc/code-workspace
EOS
}

start_services() {
  apply_and_restart
  pct set "$CTID" --description "The coding workspace (code-server and OpenCode). Made by proxmox/code/setup.sh. Notes: proxmox/code/README.md in the Homelab repository." >/dev/null
}

# OpenCode installs its plugin kit and the model connector from npm the first time it runs, as the user who runs it.
# On a slow link that takes minutes and looks like a hang. So it is done here, once, as coder, with a time limit,
# through the firewall and the gate (so it also tests them). With a key the question goes to the model and ends by
# itself. Without a key the gate answers 503 and OpenCode retries until the limit, so the limit is shorter and the
# result is judged by what was installed. If it fails, setup goes on (the first real use does the install), but the
# last lines of what OpenCode said are shown, so a real problem is not hidden.
warm_up_opencode() {
  if [ -n "$KEY" ]; then WARM_LIMIT=900; else WARM_LIMIT=300; fi
  step "Warming up OpenCode as coder (it installs its model connector from npm: a few minutes on a slow link, at most $((WARM_LIMIT / 60)))"
  if ! ct_script <<'EOS'
cd /home/coder/projects
out=$(mktemp)
timeout -s KILL "$WARM_LIMIT" runuser -u coder -- env HOME=/home/coder PATH="$PATH" OFFICE_URL=http://127.0.0.1:7070/office OFFICE_VIA_GATE=1 opencode run "Reply with the single word ok." </dev/null >"$out" 2>&1 || true
# Did the install happen? The plugin kit in the config folder is the sign.
if ! test -d /home/coder/.config/opencode/node_modules; then
  echo "OpenCode said (last lines):"
  tail -n 8 "$out" | cut -c1-200
  rm -f "$out"
  exit 1
fi
rm -f "$out"
EOS
  then
    say "  WARNING: the warm-up did not finish. Setup goes on. The first use of opencode will do the install, and then looks stuck for a few minutes."
  fi
}

# ---------- the checks ----------

PASSED=0
FAILED=0
result() { # <pass|fail> <text>
  if [ "$1" = pass ]; then PASSED=$((PASSED + 1)); printf '  PASS  %s\n' "$2"; else FAILED=$((FAILED + 1)); printf '  FAIL  %s\n' "$2"; fi
}
# <text> <command...>: PASS when the command, run in the container, succeeds
expect_ok() { local t=$1; shift; if ct "$@" >/dev/null 2>&1; then result pass "$t"; else result fail "$t"; fi; }
as_coder() { ct runuser -u coder -- "$@"; }

run_checks() {
  step "Checks"
  local unit
  for unit in nftables code-gate code-server; do expect_ok "service $unit is active" systemctl is-active --quiet "$unit"; done
  expect_ok "the editor answers on /healthz" curl -fsS -m 10 -o /dev/null http://127.0.0.1:8080/healthz
  expect_ok "/etc/resolv.conf points at the local resolver (127.0.0.53)" grep -qx 'nameserver 127.0.0.53' /etc/resolv.conf
  expect_ok "Proxmox leaves /etc/resolv.conf alone (/etc/.pve-ignore.resolv.conf)" test -e /etc/.pve-ignore.resolv.conf
  expect_ok "coder finds opencode, node and uv, as in the editor's terminal" runuser -l coder -c 'opencode --version && node --version && uv --version'
  expect_ok "coder can look up a name" runuser -u coder -- getent hosts github.com
  expect_ok "no SSH server is listening (port 22)" sh -c '! ss -ltn | grep -qE ":22[[:space:]]"'
  expect_ok "coder has no sudo (refused)" sh -c '! runuser -u coder -- sudo -n true'
  expect_ok "coder is in no group but its own" sh -c '[ "$(id -Gn coder)" = coder ]'
  local f
  for f in /etc/code-server/env /etc/code-gate/openwebui-key /etc/code-gate/office-token; do
    if ct test -e "$f"; then
      expect_ok "coder cannot read $f" sh -c "! runuser -u coder -- cat '$f' >/dev/null 2>&1"
    elif [ "$f" = /etc/code-server/env ]; then
      result fail "$f is missing"
    else
      printf '  skip  %s is not set yet (add it with setup.sh set-ai-key or set-office-token)\n' "$f"
    fi
  done
  expect_ok "coder cannot list /etc/code-gate" sh -c '! runuser -u coder -- ls /etc/code-gate >/dev/null 2>&1'
  # curl exit code 7 = refused at once. A time-out (28) would mean the firewall is not doing it.
  local rc
  rc=0; as_coder curl -sS -m 8 -o /dev/null http://10.255.255.254:443/ >/dev/null 2>&1 || rc=$?
  if [ "$rc" = 7 ]; then result pass "coder is refused at a private IPv4 address"; else result fail "coder is refused at a private IPv4 address (curl exit $rc, wanted 7)"; fi
  rc=0; as_coder curl -sS -m 8 -o /dev/null "http://[fd00::1]:443/" >/dev/null 2>&1 || rc=$?
  if [ "$rc" = 7 ]; then result pass "coder is refused at a private IPv6 address"; else result fail "coder is refused at a private IPv6 address (curl exit $rc, wanted 7)"; fi
  rc=0; as_coder curl -sS -m 8 -o /dev/null "http://[2606:4700:4700::1111]:443/" >/dev/null 2>&1 || rc=$?
  if [ "$rc" = 7 ]; then result pass "coder is refused at a public IPv6 address (no IPv6 for coder)"; else result fail "coder is refused at a public IPv6 address (curl exit $rc, wanted 7)"; fi
  expect_ok "coder reaches the internet on port 443" runuser -u coder -- curl -fsS -m 20 -o /dev/null https://github.com
  # The gate's own way to the chat page and the office (no key is needed for these two pages)
  local reach ai_code office_code
  reach=$(ct bash -c "
ai=$DEFAULT_AI_URL; office=$DEFAULT_OFFICE_URL
if [ -r $ENV_FILE ]; then set -a; . $ENV_FILE; set +a; ai=\${GATE_AI_URL:-\$ai}; office=\${GATE_OFFICE_URL:-\$office}; fi
echo AI:\$(runuser -u gate -- curl -s -m 10 -o /dev/null -w '%{http_code}' \"\$ai/health\" || true)
echo OFFICE:\$(runuser -u gate -- curl -s -m 10 -o /dev/null -w '%{http_code}' \"\$office/healthz\" || true)
" 2>/dev/null || true)
  ai_code=$(sed -n 's/^AI:\(.*\)$/\1/p' <<<"$reach")
  office_code=$(sed -n 's/^OFFICE:\(.*\)$/\1/p' <<<"$reach")
  if [ "$ai_code" = 200 ]; then result pass "the gate reaches the chat page (/health is 200)"; else result fail "the gate reaches the chat page (got '$ai_code', 000 = no connection or certificate: if the lab names do not work yet, run setup.sh set-addresses)"; fi
  if [ "$office_code" = 200 ]; then result pass "the gate reaches the agent office (/healthz is 200)"; else result fail "the gate reaches the agent office (got '$office_code', 000 = no connection or certificate: if the lab names do not work yet, run setup.sh set-addresses)"; fi
  local code
  code=$(as_coder curl -s -m 15 -o /dev/null -w '%{http_code}' http://127.0.0.1:7070/ollama/v1/models 2>/dev/null || true)
  case $code in
    200) result pass "the gate answers, and the model list comes back (200)" ;;
    503) result pass "the gate answers (503: no Open WebUI key yet, add it with setup.sh set-ai-key)" ;;
    *) result fail "the gate answers (got '$code': 401 or 403 means the key is wrong, 502 means the chat page is not reachable, 000 means the gate is down)" ;;
  esac
  code=$(as_coder curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:7070/anything-else 2>/dev/null || true)
  if [ "$code" = 404 ]; then result pass "the gate says 404 to everything it does not know"; else result fail "the gate says 404 to everything it does not know (got '$code')"; fi
  printf '\n  %s passed, %s failed\n' "$PASSED" "$FAILED"
  [ "$FAILED" -eq 0 ]
}

show_next_steps() {
  local addr
  addr=$(ct sh -c "ip -4 -o addr show dev eth0 | awk '{print \$4}' | cut -d/ -f1 | head -n 1" 2>/dev/null || true)
  cat <<EOF

The container $CTID '$NAME' is ready. Its address (this is on the screen only, not in any file): ${addr:-unknown}

Next steps:
  1. OPNsense: give the container a DHCP reservation, so its address never changes.
  2. From a PC with kubectl: make the EndpointSlice code-megatron with this address
     (commands in kubernetes/apps/code/README.md).
  3. Open https://code.lab.crimsonbadger.org (or http://code.home.lan while the lab names do not work)
     and sign in with the password.
  4. If you left the Open WebUI key or the office token empty: setup.sh set-ai-key, setup.sh set-office-token.
  5. Context size: Ollama gives gemma4:26b 32768 on the 24 GB card by default, and that works. Raising it
     (OLLAMA_CONTEXT_LENGTH in the ai container) is optional: see proxmox/code/README.md.
  6. Check it again any time with: setup.sh check
EOF
}

# ---------- the commands ----------

cmd_create() {
  precheck
  print_plan
  local answer
  printf 'Go ahead? Type yes to make it, anything else stops here: '
  IFS= read -r answer || answer=""
  case $answer in
    yes | y | YES | Yes) ;;
    *) say "Nothing was changed."; exit 0 ;;
  esac
  ask_password
  ask_hidden "Open WebUI key (empty: add it later): " KEY
  if [ -n "$KEY" ] && ! valid_secret "$KEY"; then die "that key has spaces or odd characters. Nothing was changed. Run again."; fi
  ask_hidden "Office token (empty: add it later): " TOKEN
  if [ -n "$TOKEN" ] && ! valid_secret "$TOKEN"; then die "that token has spaces or odd characters. Nothing was changed. Run again."; fi
  get_template
  create_container
  install_system
  install_files
  start_services
  warm_up_opencode
  PW="" KEY="" TOKEN=""
  run_checks || { say; say "Some checks failed. The container is kept. Look at the lines marked FAIL (see Troubleshooting in the README)."; exit 1; }
  show_next_steps
}

cmd_set_password() {
  need_root_and_pve; need_numbers; need_our_container
  ask_password
  step "Setting the password"
  put_password
  PW=""
  ct systemctl restart code-server.service
  say "Done. The editor uses the new password now."
}

cmd_set_secret() { # <ai key|office token> <variable> <put function>
  need_root_and_pve; need_numbers; need_our_container
  ask_hidden "New $1: " "$2"
  [ -n "${!2}" ] || die "nothing was typed. Nothing was changed."
  valid_secret "${!2}" || die "that has spaces or odd characters. Nothing was changed."
  "$3"
  printf -v "$2" ''
  say "Done. The gate reads it at the next request: no restart is needed."
}

# For a container made by an earlier version of this folder: the files again, no secrets.
cmd_update_files() {
  need_root_and_pve; need_numbers; need_our_container; need_files
  push_files
  resolver_step
  apply_and_restart
  run_checks
}

# http(s)://host[:port], nothing else: no path, no user part, no odd characters, and a port of 80, 443 or 8080
valid_url() {
  [[ $1 =~ ^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:([0-9]{1,5}))?$ ]] || return 1
  # The firewall lets the gate use these ports only
  [ -z "${BASH_REMATCH[3]}" ] || [[ ${BASH_REMATCH[3]} =~ ^(80|443|8080)$ ]]
}

# Where the gate finds the chat page and the office, until the lab names and their certificate work.
# Not secret, so they are arguments. An option that is left out keeps its present value.
cmd_set_addresses() {
  need_root_and_pve; need_numbers
  [ -n "$AI_URL" ] || [ -n "$OFFICE_URL" ] || die "give at least one of --ai-url and --office-url (http://host or https://host, with an optional :port, no path)."
  local u
  for u in "$AI_URL" "$OFFICE_URL"; do
    [ -z "$u" ] || valid_url "$u" || die "'$u' is not an address I accept. Use http://host or https://host, with an optional port (80, 443 or 8080 only, which are the ones the gate's firewall allows), and nothing after it."
  done
  need_our_container
  local current line ai="" office=""
  current=$(ct sh -c "cat $ENV_FILE 2>/dev/null || true")
  while IFS= read -r line; do
    case $line in
      GATE_AI_URL=*) valid_url "${line#GATE_AI_URL=}" && ai=${line#GATE_AI_URL=} ;;
      GATE_OFFICE_URL=*) valid_url "${line#GATE_OFFICE_URL=}" && office=${line#GATE_OFFICE_URL=} ;;
    esac
  done <<<"$current"
  [ -z "$AI_URL" ] || ai=$AI_URL
  [ -z "$OFFICE_URL" ] || office=$OFFICE_URL
  step "Writing $ENV_FILE and restarting the gate"
  {
    [ -z "$ai" ] || printf 'GATE_AI_URL=%s\n' "$ai"
    [ -z "$office" ] || printf 'GATE_OFFICE_URL=%s\n' "$office"
  } | pct exec "$CTID" -- sh -c "umask 022; cat > $ENV_FILE.new && chown root:root $ENV_FILE.new && chmod 0644 $ENV_FILE.new && mv $ENV_FILE.new $ENV_FILE"
  ct systemctl restart code-gate.service
  run_checks
}

cmd_check() {
  need_root_and_pve; need_numbers; need_our_container
  run_checks
}

# ---------- start ----------

COMMAND=create
if [ $# -gt 0 ] && [[ $1 != -* ]]; then COMMAND=$1; shift; fi
while [ $# -gt 0 ]; do
  case $1 in
    --ctid) CTID=${2:?--ctid needs a value}; shift 2 ;;
    --name) NAME=${2:?--name needs a value}; shift 2 ;;
    --cores) CORES=${2:?--cores needs a value}; shift 2 ;;
    --memory) MEMORY=${2:?--memory needs a value}; shift 2 ;;
    --swap) SWAP=${2:?--swap needs a value}; shift 2 ;;
    --disk) DISK=${2:?--disk needs a value}; shift 2 ;;
    --storage) STORAGE=${2:?--storage needs a value}; shift 2 ;;
    --bridge) BRIDGE=${2:?--bridge needs a value}; shift 2 ;;
    --onboot) ONBOOT=${2:?--onboot needs a value}; shift 2 ;;
    --order) STARTUP_ORDER=${2:?--order needs a value}; shift 2 ;;
    --template-storage) TEMPLATE_STORAGE=${2:?--template-storage needs a value}; shift 2 ;;
    --ai-url) AI_URL=${2:?--ai-url needs a value}; shift 2 ;;
    --office-url) OFFICE_URL=${2:?--office-url needs a value}; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option '$1'. See: setup.sh --help" ;;
  esac
done

case $COMMAND in
  create) cmd_create ;;
  set-password) cmd_set_password ;;
  set-ai-key) cmd_set_secret "Open WebUI key" KEY put_key ;;
  set-office-token) cmd_set_secret "office token" TOKEN put_token ;;
  check) cmd_check ;;
  update-files) cmd_update_files ;;
  set-addresses) cmd_set_addresses ;;
  help) usage ;;
  *) die "unknown command '$COMMAND'. See: setup.sh --help" ;;
esac
