# Homelab

# 🏠 Home Lab Infrastructure

> An on-premises, self-hosted infrastructure platform built on bare metal — segmented behind an OPNsense firewall, running a Proxmox virtualization environment and a k3s Kubernetes cluster deployed through GitOps with Argo CD, with full observability and zero-trust remote access.

This repository is the **hub** for my home lab. It documents the underlying platform — hardware, networking, virtualization, and orchestration — that everything else runs on. Kubernetes workloads are documented here under [kubernetes/](kubernetes), alongside the manifests Argo CD deploys them from. Larger projects live in their own repositories and link back here (see [Projects](#-projects-running-on-this-lab)).

---

## 📌 Overview

This lab is a hands-on environment for practicing **infrastructure, networking, virtualization, container orchestration, observability, and DevSecOps** — the same disciplines I work in professionally. It is designed to mirror production patterns at a small scale: network segmentation, least-privilege access, monitoring, and infrastructure-as-code.

**Key capabilities:**
- 🔥 **Network segmentation** — the lab is isolated behind an OPNsense edge firewall with its own subnet, NAT, DHCP, and DNS
- 🖥️ **Virtualization** — a Proxmox VE hypervisor hosting VMs and LXC containers
- ☸️ **Container orchestration** — an on-prem k3s Kubernetes cluster with dynamic NFS-backed storage
- 🐙 **GitOps** — Argo CD deploys workloads from this repository; a `git push` is what changes the cluster
- 🚦 **Ingress and DNS** — Traefik routes by hostname, with a wildcard DNS record so new services need no DNS change
- 📊 **Observability** — Prometheus + Grafana for metrics, dashboards, and cluster health, plus Uptime Kuma for uptime checks
- 🔐 **Zero-trust remote access** — Tailscale (WireGuard mesh) for secure access from anywhere, no ports exposed to the internet
- ☁️ **Off-site server** — a Netcup VPS runs what has to stay up when the lab is off
- 💾 **Network storage** — TrueNAS serving ZFS-backed NFS shares to the cluster and media services

---

## 🗂️ Repository Layout

| Folder | Contents |
|---|---|
| [hardware/](hardware/README.md) | The physical machines and what each one is used for |
| [network/](network/README.md) | Subnets, OPNsense, DNS and Tailscale remote access |
| [proxmox/](proxmox/README.md) | The hypervisor and its guests: [TrueNAS](proxmox/truenas/README.md), [Jellyfin](proxmox/jellyfin/README.md), [ai](proxmox/ai/README.md) and [code](proxmox/code/README.md) |
| [kubernetes/apps/](kubernetes/apps) | One folder per app deployed on the cluster, with its manifests. Argo CD deploys from here |
| [kubernetes/argocd/](kubernetes/argocd/README.md) | The Argo CD install and how it manages the apps |
| [kubernetes/monitoring/](kubernetes/monitoring/README.md) | The Prometheus and Grafana stack: Helm values, components and what is scraped |
| [images/](images) | Container images I build myself, one folder each |

---

## 🗺️ Architecture

```mermaid
flowchart TD
    NET["Internet"] --> HOME["Home network"]
    HOME -->|"WAN"| OPN["OPNsense firewall<br/>Dell OptiPlex 3020<br/>NAT, DHCP, DNS, Tailscale subnet router"]
    TS["My devices<br/>over Tailscale"] -.->|"encrypted, no open ports"| OPN
    OPN -->|"lab subnet 192.168.10.0/24"| PVE["megatron: Proxmox VE<br/>Self-built PC, Ryzen 5, RTX 3090"]
    OPN --> K3S
    PVE --> TN["TrueNAS<br/>ZFS storage"]
    PVE --> JF["Jellyfin<br/>GPU transcoding"]
    PVE --> AI["ai<br/>chat page, local models"]
    TR -.->|"ai.lab.crimsonbadger.org"| AI
    subgraph K3S["k3s cluster: 3 x Dell OptiPlex 7040"]
        TR["Traefik<br/>ingress"]
        ARGO["Argo CD<br/>GitOps"]
        MON["Prometheus + Grafana"]
        KUMA["Uptime Kuma"]
        CC["Claude Code<br/>reads, restarts pods"]
        HP["Homepage<br/>one page for the lab"]
    end
    NET --> VPS["Netcup VPS<br/>outside the house<br/>Setlist, my task app"]
    TS -.->|"managed over Tailscale"| VPS
    GH["GitHub<br/>this repository"] -.->|"pulled by"| ARGO
    ARGO -->|"deploys"| KUMA
    ARGO -->|"deploys"| CC
    ARGO -->|"deploys"| HP
```

---

## 🖥️ Hardware

| Host | Role | Model | CPU | RAM | Storage |
|---|---|---|---|---|---|
| `jayden1` | k3s control plane | Dell OptiPlex 7040 | Intel Core i5-6500T | 8 GB | 256 GB SSD |
| `jayden2` | k3s worker | Dell OptiPlex 7040 | Intel Core i5-6500T | 8 GB | 256 GB SSD |
| `jayden3` | k3s worker | Dell OptiPlex 7040 | Intel Core i5-6500T | 8 GB | 256 GB SSD |
| `megatron` | Proxmox VE hypervisor | Self-built PC | AMD Ryzen 5 5500F | 32 GB | 1 TB SSD, 512 GB NVMe, 8 TB USB disk |
| OPNsense | Firewall and router | Dell OptiPlex 3020 | Intel Core i3 | 8 GB | 256 GB |

One more server sits outside the house: a rented **Netcup VPS** that runs Setlist, my task app, so it stays up when the lab is off.

Full details are in [hardware/](hardware/README.md).

---

## 🧰 Tech Stack

| Layer | Technology |
|---|---|
| **Firewall / Routing** | OPNsense (BSD-based) |
| **Virtualization** | Proxmox VE |
| **Network Storage** | TrueNAS (ZFS) over NFS |
| **Orchestration** | k3s (lightweight Kubernetes) |
| **Package Management** | Helm |
| **GitOps / Continuous Delivery** | Argo CD |
| **Ingress** | Traefik |
| **DNS** | Unbound on OPNsense (wildcard for lab services), CoreDNS inside the cluster |
| **Persistent Storage** | nfs-subdir-external-provisioner (dynamic NFS PVCs) |
| **Monitoring** | Prometheus, Grafana, Uptime Kuma |
| **Remote Access** | Tailscale (WireGuard mesh VPN) |
| **Media Server** | Jellyfin |
| **Local AI** | Ollama and Open WebUI in an LXC container, on the RTX 3090 |

---

## 🌐 Network Design

The lab sits **behind** the primary/family network on a dedicated segment, enforcing isolation between lab infrastructure and the rest of the home.

- **WAN:** OPNsense uplinks to the upstream network (double-NAT by design)
- **LAN:** `192.168.10.0/24` — the isolated lab subnet
- **Gateway / DNS:** OPNsense
- **Addressing:** static assignments / DHCP reservations for infrastructure hosts
- **Remote access:** Tailscale advertises the lab subnet, allowing secure access to any host from anywhere without exposing ports to the internet

**Firewall approach:** default-deny inbound from WAN, with explicit rules governing what the lab can reach — practicing least-privilege segmentation.

---

## 🐙 GitOps

Workloads on the cluster are deployed by [Argo CD](kubernetes/argocd/README.md), not by hand.

- Each app has a folder of Kubernetes manifests under [kubernetes/apps/](kubernetes/apps).
- Argo CD runs inside the cluster, watches this repository, and applies any change pushed to `main`.
- It pulls from GitHub, so nothing outside the lab needs credentials for the cluster or a route into it.
- Manual changes to managed objects are reverted to match Git, which keeps this repository an accurate record of what is running.

Argo CD itself is installed with Helm and reached through Traefik at a hostname under `lab.crimsonbadger.org`.

---

## 💾 Storage

- **TrueNAS** manages a ZFS pool and exports it over **NFS**.
- **Jellyfin** and the k3s cluster consume media/storage from the same NFS export, ensuring consistent paths (important for hardlink-based media workflows).
- **k3s** uses the `nfs-subdir-external-provisioner` to dynamically provision `ReadWriteMany` PersistentVolumes backed by NFS.

---

## 📊 Observability

- **Prometheus** scrapes cluster and node metrics.
- **Grafana** provides dashboards for cluster health, resource utilization, and workload monitoring.
- **[Uptime Kuma](kubernetes/apps/uptime-kuma/README.md)** checks that services respond and keeps their uptime history.

---

## 🔐 Remote Access

- **Tailscale** runs on OPNsense as a subnet router, advertising `192.168.10.0/24`.
- Provides encrypted (WireGuard) access to the entire lab from any device on my tailnet — **no inbound ports opened** on the network.
- Route approval and interface firewall rules scope what the tailnet can reach.

---

## 🔗 Projects Running on This Lab

Each project below is deployed on this infrastructure. Some are documented in this repository and others live in their own:

| Project | Description | Location |
|---|---|---|
| **Argo CD** | GitOps controller installed with Helm; deploys the apps in this repository automatically | [kubernetes/argocd](kubernetes/argocd/README.md) |
| **Uptime Kuma** | Uptime monitoring deployed from hand-written manifests: Deployment, PVC, Service and Ingress | [kubernetes/apps/uptime-kuma](kubernetes/apps/uptime-kuma/README.md) |
| **Anytype** (retired) | Self-hosted sync server for my notes and to-do lists, deployed by Argo CD with a StatefulSet, a LoadBalancer Service and a nightly copy of its data | [kubernetes/apps/anytype](kubernetes/apps/anytype/README.md) |
| **Claude Code** | Claude Code in a pod that I use from the Claude app; reads the cluster, restarts apps after asking, and proposes changes through pull requests | [kubernetes/apps/claude-code](kubernetes/apps/claude-code/README.md) |
| **Homepage** | My own page for the lab: what needs a look, every service, load of the machines, and a 3D office where my agents work, a security hub, and this week's tasks | [kubernetes/apps/homepage](kubernetes/apps/homepage/README.md) |
| **Security hub** | Two teams of local AI agents that look for weak spots in the whole lab, watch for trouble, and tell me on Discord | [kubernetes/apps/security](kubernetes/apps/security/README.md) |
| **Code** | VS Code in the browser with the OpenCode agent, which writes small tools with my local AI model. It runs in an LXC container on megatron, set up by a script; the cluster only holds its address (a Service and an Ingress) | [proxmox/code](proxmox/code/README.md), [kubernetes/apps/code](kubernetes/apps/code/README.md) |
| **Agent office** | A cozy 3D office building that shows my homelab's Claude agents as people, fed by Claude Code hooks | [kubernetes/apps/agent-office](kubernetes/apps/agent-office/README.md) |
| **Roadmap progress** | A small Python program that counts the finished tasks in my private roadmap on GitHub and shows my progress as a dashboard, with the totals on the homepage | [kubernetes/apps/roadmap-progress](kubernetes/apps/roadmap-progress/README.md) |
| **Roadmap sync** (retired) | A small Node.js program next to a headless Anytype client that copies my private roadmap from GitHub into a Roadmap space on my Anytype server, deployed by Argo CD with a StatefulSet and a NetworkPolicy | [kubernetes/apps/roadmap-sync](kubernetes/apps/roadmap-sync/README.md) |
| **Setlist's bot** | A small Node.js program that asks my task app, on a server outside the lab, how its sync is going and shows it in the agent office | [kubernetes/apps/setlist-office](kubernetes/apps/setlist-office/README.md) |
| **Headlamp** | Kubernetes web UI, installed by Argo CD from the upstream Helm chart through a small wrapper chart | [kubernetes/apps/headlamp](kubernetes/apps/headlamp/README.md) |
| **cert-manager** | Gets and renews TLS certificates from Let's Encrypt for the lab, installed by Argo CD from the upstream Helm chart through a small wrapper chart | [kubernetes/apps/cert-manager](kubernetes/apps/cert-manager/README.md) |
| **https** | The wildcard certificate for `*.lab.crimsonbadger.org` and the Traefik setting that serves it, deployed by Argo CD from plain manifests | [kubernetes/apps/https](kubernetes/apps/https/README.md) |
| **AI chat page** | Open WebUI and Ollama in a container on megatron, reached at `ai.lab.crimsonbadger.org` through a Service with no selector and a hand-made EndpointSlice | [kubernetes/apps/ai](kubernetes/apps/ai/README.md), [proxmox/ai](proxmox/ai/README.md) |
| **Media stack** | Prowlarr, Sonarr, Radarr and qBittorrent on k3s, downloading through a VPN into the TrueNAS share that Jellyfin plays from | [kubernetes/apps/media](kubernetes/apps/media/README.md) |
| **Jellyfin address** | An `https` name for Jellyfin, which runs in its container on megatron, through a Service with no selector and a hand-made EndpointSlice | [kubernetes/apps/jellyfin](kubernetes/apps/jellyfin/README.md) |
| **Admin pages** | `https` names for OPNsense, Proxmox and TrueNAS, through Services with no selector and hand-made EndpointSlices | [kubernetes/apps/consoles](kubernetes/apps/consoles/README.md) |
| **Monitoring Stack** | Prometheus + Grafana deployment, dashboards, and alert rules | [kubernetes/monitoring](kubernetes/monitoring/README.md) |
| _more coming_ | | |

> Each spoke repo links back here for full infrastructure context.

---

## 📚 What I Learned / Demonstrated

- Bare-metal firewall deployment and network segmentation with OPNsense
- Diagnosing and resolving low-level networking issues (NIC/driver, routing, NAT, ARP)
- Migrating an entire cluster to a new subnet and recovering NFS storage mounts
- Kubernetes storage provisioning and Helm-based application deployment on k3s
- Building a monitoring/observability stack from scratch
- Writing Kubernetes manifests by hand: Deployments, PersistentVolumeClaims, Services and Ingresses
- GitOps with Argo CD: adopting a running workload, automated sync and self-healing
- Hostname-based ingress with Traefik and wildcard DNS
- Implementing zero-trust remote access with WireGuard/Tailscale
- Virtualization management with Proxmox (VMs, LXC, storage passthrough)

---

## 📄 License

Personal project — documentation shared for reference and portfolio purposes.
