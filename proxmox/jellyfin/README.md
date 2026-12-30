# 🎬 Jellyfin

> A self-hosted media server running in an LXC container on Proxmox, with video encoding handled by the host's GPU.

This is a guest on the [Proxmox host](../README.md), part of my [Homelab](../../README.md).

---

## 📌 Overview

| | |
|---|---|
| **Runs as** | LXC container on `megatron` |
| **Version** | Jellyfin `10.11.11` |
| **Web interface** | `https://jellyfin.lab.crimsonbadger.org`, set up in [kubernetes/apps/jellyfin](../../kubernetes/apps/jellyfin/README.md), or port `8096` |
| **Video encoding** | NVIDIA GeForce RTX 3090, using NVENC |
| **Media library** | A share on [TrueNAS](../truenas/README.md) |

---

## 🎯 What It Does

Jellyfin organises a media library and streams it to browsers, phones and TVs. It is fully self-hosted, with no account or licence tied to an outside service.

---

## ⚡ Hardware Encoding

When a device cannot play a file as it is, because of its format, resolution or bitrate, Jellyfin converts it on the fly. That conversion is called transcoding.

| | CPU transcoding | GPU transcoding (NVENC) |
|---|---|---|
| **Load** | Can use every core for a single stream | Handled by the graphics card's dedicated encoder |
| **Effect on other guests** | Slows everything else on the host | Leaves the CPU free |
| **Streams at once** | Few | Several |

The RTX 3090 in `megatron` does this job, and it is shared with the [AI container](../ai/README.md). It is the reason Jellyfin runs on the Proxmox host instead of on the Kubernetes nodes, which have no GPU.

---

## 🧩 Why a Container

Jellyfin is a single Linux application, so it does not need a full virtual machine. An LXC container shares the host's kernel, which keeps overhead low and lets the container use the host's GPU through the host's own driver, without dedicating the card to one VM.

---

## 🔗 How It Fits In

```mermaid
flowchart LR
    T["TrueNAS<br/>media share"] -->|"NFS"| J["Jellyfin container"]
    G["RTX 3090"] -.->|"NVENC"| J
    J -->|"stream"| C["Browsers, phones, TVs"]
```

---

## 🔭 Next Steps

- [ ] Record the container's allocated cores, memory and disk
- [x] A hostname in place of the port
- [ ] An uptime check in Uptime Kuma
