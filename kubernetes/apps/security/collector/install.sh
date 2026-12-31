#!/bin/sh
# Installs the collector on one machine: it reports every 15 minutes. Run it as root, next to collect.sh.
# To remove it: systemctl disable --now homelab-security.timer, then delete the four files it names.
set -eu
[ "$(id -u)" = 0 ] || { echo "Run this as root."; exit 1; }
for x in curl ss tar systemctl; do command -v "$x" >/dev/null || { echo "This needs $x."; exit 1; }; done
printf 'Address of the homepage, for example https://home.lab.crimsonbadger.org: '; read -r hub
case "$hub" in http://*|https://*) ;; *) echo "It starts with http:// or https://."; exit 1;; esac
case "$hub" in *[!A-Za-z0-9.:/-]*) echo "That is not an address."; exit 1;; esac
printf 'The token of this machine (it stays hidden): '; stty -echo; read -r token; stty echo; echo
[ "${#token}" -ge 24 ] || { echo "The token is too short."; exit 1; }

install -m 0755 "$(dirname "$0")/collect.sh" /usr/local/sbin/homelab-security
umask 077
printf "HUB='%s'\n" "${hub%/}" > /etc/homelab-security.conf
printf 'Authorization: Bearer %s\n' "$token" > /etc/homelab-security.token
umask 022
cat > /etc/systemd/system/homelab-security.service <<'UNIT'
[Unit]
Description=Report to the homelab's security hub
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/homelab-security
# It reads everything and writes nothing but its temporary folder.
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true
Nice=10
UNIT
cat > /etc/systemd/system/homelab-security.timer <<'UNIT'
[Unit]
Description=Report to the homelab's security hub every 15 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=15min
RandomizedDelaySec=60
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now homelab-security.timer
systemctl start homelab-security.service && echo "The first report was sent." || { echo "It could not send. See: journalctl -u homelab-security -n 20"; exit 1; }
