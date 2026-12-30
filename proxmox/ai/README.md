# 🤖 AI

> A private chat page for local language models, running in an LXC container on Proxmox and using the host's GPU.

This is a guest on the [Proxmox host](../README.md), part of my [Homelab](../../README.md).

---

## 📌 Overview

| | |
|---|---|
| **Runs as** | LXC container `ai` (ID `103`) on `megatron` |
| **System** | Ubuntu 24.04 |
| **Resources** | 6 cores, 12 GB of memory, 300 GB on the NVMe storage `nvme-vm` |
| **Models** | Ollama `0.40.25`, on `127.0.0.1:11434` only |
| **Chat page** | Open WebUI `0.14.3`, port `8080` |
| **GPU** | NVIDIA GeForce RTX 3090, 24 GB, shared with [Jellyfin](../jellyfin/README.md) |
| **First model** | `gemma4:26b` |
| **Address** | `https://ai.lab.crimsonbadger.org`, set up in [kubernetes/apps/ai](../../kubernetes/apps/ai/README.md) |

---

## 🎯 What It Does

Ollama runs the models on the GPU. Open WebUI is the chat page in front of it. Ollama has no login, so it listens on `127.0.0.1` only and nothing outside the container can reach it. Open WebUI is the only way in.

---

## 🧱 How It Is Installed

| | |
|---|---|
| **Services** | systemd units `ollama` and `open-webui` |
| **Open WebUI data** | `/var/lib/open-webui` |
| **Open WebUI program** | A Python virtual environment in `/opt/open-webui` |

---

## 👤 First Use

Open the page and make the first account. That account becomes the admin, and sign-up closes after it.

---

## ➕ Add a Model

Either way works:

- In Open WebUI's model selector, type a model name from [ollama.com](https://ollama.com/library) and choose to pull it.
- From the Proxmox host: `pct exec 103 -- env HOME=/root /usr/local/bin/ollama pull <name>`

Models from Hugging Face work too, named `hf.co/<user>/<repository>:<quantization>`.

Models up to about 20 GB fit the 24 GB card. Only one model of about 17 GB fits on the GPU at a time, so switching between two big models reloads the model.

---

## 🔄 Update It

Nothing updates Ollama or Open WebUI by itself. On `megatron`, enter the container with `pct enter 103`. Everything below is done as root inside it.

**Ollama** is installed from the release archive `ollama-linux-amd64.tar.zst` on GitHub, unpacked to `/usr/local` (this gives `/usr/local/bin/ollama` and `/usr/local/lib/ollama`).

1. Download the new archive and the release's `sha256sum.txt`.
2. Check the archive's SHA-256 against `sha256sum.txt`.
3. `systemctl stop ollama`
4. `rm -r /usr/local/lib/ollama`
5. Unpack the archive into `/usr/local`.
6. `systemctl start ollama`

The models live in the home of the `ollama` user, `/usr/share/ollama`, and stay.

**Open WebUI**

1. `systemctl stop open-webui`
2. Copy `/var/lib/open-webui` to a backup folder, keeping permissions (for example `cp -a`). It holds the accounts, the chats and the secret key, so keep the backup private.
3. `/usr/local/bin/uv pip install --python /opt/open-webui/bin/python --torch-backend=cpu open-webui==<new version>`
4. `systemctl start open-webui`

The first start after an update can take several minutes.

Afterwards, change the version numbers in the table at the top of this page.

---

## ⚡ The GPU Is Shared

Jellyfin uses the same RTX 3090 for video encoding. A big model can fill the card's memory and leave Jellyfin without room. Ollama frees the model from the GPU after 5 minutes without use.

The NVIDIA libraries inside the container must be the same version as the driver on `megatron` (`595.112.13`). After a driver update on the host, both the `ai` and the Jellyfin container need the matching version.

The GPU mounts in the container's config are optional, so a missing card does not stop the container from starting.

---

## 🔗 How It Fits In

```mermaid
flowchart LR
    B["Browser<br/>ai.lab.crimsonbadger.org"] --> T["Traefik<br/>in the cluster"]
    T -->|"port 8080"| W["Open WebUI"]
    W -->|"127.0.0.1:11434"| O["Ollama"]
    G["RTX 3090"] -.->|"runs the model"| O
```
