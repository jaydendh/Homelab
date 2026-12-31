# 🖧 Proxmox

> The lab's hypervisor: one host running Proxmox VE, with the storage server, the media server, the AI server and the coding workspace as guests.

This section is part of my [Homelab](../README.md). The machine itself is described under [hardware](../hardware/README.md#-hypervisor), and how it is reached under [network](../network/README.md).

---

## 📌 Overview

| | |
|---|---|
| **Host** | `megatron` |
| **Platform** | Proxmox VE, managed through its web interface on port `8006` |
| **Hardware** | Self-built PC, AMD Ryzen 5 5500F (6 cores, 12 threads), 32 GB of memory, 1 TB SATA SSD, 512 GB NVMe SSD, 8 TB USB disk |
| **GPU** | NVIDIA GeForce RTX 3090, 24 GB. A [small script](gpu/README.md) sends its numbers to Prometheus |

Proxmox runs the workloads that do not fit the Kubernetes nodes: the ones that need a GPU, a lot of disk, or a full operating system of their own. The k3s cluster runs on separate bare-metal machines, so a problem on the hypervisor does not take the cluster down, and the other way round.

---

## 🧩 Guests

| Guest | Type | Purpose | Details |
|---|---|---|---|
| **TrueNAS** (VM 100) | Virtual machine | ZFS storage, shared over NFS and SMB | [truenas/](truenas/README.md) |
| **Jellyfin** (101) | LXC container | Media server with GPU video encoding | [jellyfin/](jellyfin/README.md) |
| **ai** (103) | LXC container | Chat page and local language models on the GPU | [ai/](ai/README.md) |
| **code** (104) | LXC container | VS Code in the browser and a coding agent that uses the local model | [code/](code/README.md) |

```mermaid
flowchart TD
    H["megatron<br/>Proxmox VE"] --> T["TrueNAS VM<br/>ZFS pool"]
    H --> J["Jellyfin container"]
    H --> A["ai container"]
    H --> C["code container"]
    GPU["RTX 3090"] -.->|"video encoding"| J
    GPU -.->|"language models"| A
    C -->|"model requests"| A
    T -->|"media share"| J
    T -.->|"NFS, planned"| K["k3s cluster"]
```

---

## 🤔 VM or Container

Proxmox can run a guest either way, and the guests here show when each fits.

| | Virtual machine | LXC container |
|---|---|---|
| **What it is** | A full computer with its own kernel | An isolated environment sharing the host's kernel |
| **Overhead** | Higher: memory is reserved for the guest | Lower: close to running on the host |
| **Used here for** | TrueNAS, which is its own operating system and needs direct control of its disks | Jellyfin and `ai`, which are Linux applications that share the host's GPU, and `code`, a full Linux system with a hard memory limit |

---

## 🔗 How It Connects to the Rest of the Lab

- **Network.** The host and its guests sit on the lab subnet behind OPNsense, alongside the cluster nodes.
- **Storage.** TrueNAS is the lab's network storage. Its NFS service is what will let pods on different cluster nodes share the same files; the cluster is not using it yet.
- **Remote access.** The Proxmox, TrueNAS and Jellyfin interfaces are reachable over Tailscale, with no ports opened to the internet.

---

## 🔭 Next Steps

- [ ] Record each guest's allocated cores, memory and disk
- [ ] Back up guest configurations and schedule VM backups
- [ ] Hostnames and certificates for the Proxmox and TrueNAS interfaces (Jellyfin has one: `jellyfin.lab.crimsonbadger.org`)
