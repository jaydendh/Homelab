#!/bin/sh
# Installs gpu-metrics.sh on megatron: it runs every 15 seconds. Run it as root, next to that script.
# To remove it: systemctl disable --now homelab-gpu.timer, then delete the three files it names.
set -eu
[ "$(id -u)" = 0 ] || { echo "Run this as root."; exit 1; }
for x in nvidia-smi systemctl awk; do command -v "$x" >/dev/null || { echo "This needs $x."; exit 1; }; done
dir=${1:-/var/lib/prometheus/node-exporter}
case "$dir" in /*) ;; *) echo "The folder starts with /."; exit 1;; esac
case "$dir" in *[!A-Za-z0-9._/-]*) echo "That folder's name has signs I don't use."; exit 1;; esac
[ -d "$dir" ] || { echo "$dir is not there. Install node_exporter first: apt install prometheus-node-exporter"; exit 1; }
install -m 0755 "$(dirname "$0")/gpu-metrics.sh" /usr/local/sbin/homelab-gpu
cat > /etc/systemd/system/homelab-gpu.service <<UNIT
[Unit]
Description=Write the graphics card's numbers for Prometheus
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/homelab-gpu $dir
NoNewPrivileges=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$dir
UNIT
cat > /etc/systemd/system/homelab-gpu.timer <<'UNIT'
[Unit]
Description=Write the graphics card's numbers every 15 seconds
[Timer]
OnBootSec=30s
OnUnitActiveSec=15s
AccuracySec=1s
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now homelab-gpu.timer
systemctl start homelab-gpu.service && cat "$dir/homelab-gpu.prom"
