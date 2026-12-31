# 🌡️ Numbers of the graphics card

> A small script on [megatron](../README.md) that tells Prometheus how busy, full, hot and hungry the RTX 3090 is, and how much of its memory the language models and Jellyfin hold. The AI tab of [my homepage](../../kubernetes/apps/homepage/README.md) shows it.

[gpu-metrics.sh](gpu-metrics.sh) asks `nvidia-smi` every 15 seconds and writes the answer into the folder where node_exporter looks for extra numbers. So there is no new program on the network, and no new port.

## Install it

Prometheus has to reach megatron first: the [homepage's README](../../kubernetes/apps/homepage/README.md#-what-still-needs-me), "Proxmox". Then on megatron, as root:

```bash
apt install prometheus-node-exporter   # skip this when it is there
cd "$(mktemp -d)"
for f in gpu-metrics.sh install.sh; do curl -fsSLO "https://raw.githubusercontent.com/jaydendh/Homelab/main/proxmox/gpu/$f"; done
less gpu-metrics.sh install.sh   # read what will run as root
sh install.sh
```

It ends with the numbers. The folder is the one of Debian's package. When node_exporter was installed another way, give it the folder as `sh install.sh <folder>`, and start node_exporter with `--collector.textfile.directory=<folder>`.

## Good to know

- The script knows programs by their name: `ollama` counts as language models, `jellyfin` and `ffmpeg` as Jellyfin, all else as other.
- When the card does not answer, the file is deleted, and the AI tab says that it has no numbers.
