#!/bin/sh
# Writes the graphics card's numbers to a file that node_exporter adds to its own. It only reads the
# card. Without an answer the file goes away, so that no old number looks like a new one.
set -eu
out="${1:-/var/lib/prometheus/node-exporter}/homelab-gpu.prom"
new=$(mktemp "$out.XXXXXX"); trap 'rm -f "$new"' EXIT
if ! card=$(nvidia-smi --id=0 --query-gpu=utilization.gpu,utilization.encoder,memory.used,memory.total,temperature.gpu,power.draw,power.limit --format=csv,noheader,nounits); then
  rm -f "$out"; echo "nvidia-smi gave no answer" >&2; exit 1
fi
programs=$(nvidia-smi --id=0 --query-compute-apps=process_name,used_memory --format=csv,noheader,nounits || true)
{
  echo "$card" | awk -F', *' '
    function put(name, value, times) { if (value ~ /^[0-9.]+$/) printf "# TYPE homelab_gpu_%s gauge\nhomelab_gpu_%s %.0f\n", name, name, value * times }
    { put("busy_percent", $1, 1); put("encoder_percent", $2, 1); put("memory_used_bytes", $3, 1048576); put("memory_total_bytes", $4, 1048576)
      put("temperature_celsius", $5, 1); put("power_watts", $6, 1); put("power_limit_watts", $7, 1) }'
  echo "# TYPE homelab_gpu_program_memory_bytes gauge"
  echo "$programs" | awk -F', *' '
    $NF ~ /^[0-9]+$/ { who = /ollama/ ? "Language models" : /jellyfin|ffmpeg/ ? "Jellyfin" : "Other"; used[who] += $NF }
    END { for (who in used) printf "homelab_gpu_program_memory_bytes{program=\"%s\"} %.0f\n", who, used[who] * 1048576 }'
} > "$new"
chmod 0644 "$new"
mv "$new" "$out"
