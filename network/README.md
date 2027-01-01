# 🌐 Network

> How the homelab is segmented, addressed and reached: an isolated subnet behind OPNsense, wildcard DNS for cluster services, and remote access over Tailscale with no open ports.

This section is part of the [Homelab](../README.md). The machines themselves are listed under [hardware](../hardware/README.md).

---

## 🗺️ Topology

```mermaid
flowchart TD
    I["Internet"] --> H["Home network<br/>192.168.1.0/24"]
    H -->|"WAN"| O["OPNsense<br/>firewall, NAT, DHCP, DNS"]
    O -->|"LAN 192.168.10.0/24"| P["megatron<br/>Proxmox VE"]
    O --> N1["jayden1<br/>k3s control plane"]
    O --> N2["jayden2<br/>k3s worker"]
    O --> N3["jayden3<br/>k3s worker"]
    T["Tailscale devices<br/>anywhere"] -.->|"subnet route to 192.168.10.0/24"| O
```

The lab sits behind the home network on its own subnet. OPNsense is the only path in or out, so the lab is double-NATed by design and isolated from the rest of the house.

---

## 📍 Addressing

| Network | Range | Gateway and DNS |
|---|---|---|
| Home | `192.168.1.0/24` | Home router |
| Lab | `192.168.10.0/24` | OPNsense |

| Host | Role |
|---|---|
| OPNsense | Firewall, router, DHCP, DNS, Tailscale subnet router |
| `megatron` | Proxmox VE hypervisor |
| `jayden1` | k3s control plane |
| `jayden2` | k3s worker |
| `jayden3` | k3s worker |

Infrastructure hosts use fixed addresses on the lab subnet. Individual addresses are left out of this public repository.

---

## 🔤 DNS

OPNsense runs Unbound as the resolver for the lab. Two kinds of names matter.

| Names | Resolved by | Points at |
|---|---|---|
| `*.lab.crimsonbadger.org`, and the old `*.home.lan` | Unbound wildcard host override | The control-plane node, where Traefik listens |
| Cluster-internal names, such as `monitoring-grafana.monitoring.svc.cluster.local` | CoreDNS inside the cluster | The Service's cluster IP |

The wildcard means a new service needs no DNS change. Any hostname under `lab.crimsonbadger.org` already reaches Traefik, and the Ingress for that hostname decides which app gets the request. Anytype is the exception: its name points at the same node, but its own LoadBalancer Service answers there on TCP 33010 and UDP 33020.

### Services by hostname

Every web page below opens over `https` with the [lab certificate](../kubernetes/apps/https/README.md). The old names ending in `.home.lan` still work over `http` for the apps that had one.

| Hostname | Service |
|---|---|
| `kuma.lab.crimsonbadger.org` | [Uptime Kuma](../kubernetes/apps/uptime-kuma/README.md) |
| `anytype.home.lan` | [Anytype sync server](../kubernetes/apps/anytype/README.md), TCP 33010 and UDP 33020 |
| `argocd.lab.crimsonbadger.org` | [Argo CD](../kubernetes/argocd/README.md) |
| `home.lab.crimsonbadger.org` | [Homepage](../kubernetes/apps/homepage/README.md) |
| `office.lab.crimsonbadger.org` | [Agent office](../kubernetes/apps/agent-office/README.md) |
| `progress.lab.crimsonbadger.org` | [Roadmap progress dashboard](../kubernetes/apps/roadmap-progress/README.md) |
| `grafana.lab.crimsonbadger.org` | [Grafana](../kubernetes/monitoring/README.md) |
| `headlamp.lab.crimsonbadger.org` | [Headlamp](../kubernetes/apps/headlamp/README.md) |
| `prometheus.lab.crimsonbadger.org` | [Prometheus](../kubernetes/monitoring/README.md) |
| `ai.lab.crimsonbadger.org` | [AI chat page](../kubernetes/apps/ai/README.md) |
| `code.lab.crimsonbadger.org` | [Code editor page](../kubernetes/apps/code/README.md), the container in [proxmox/code](../proxmox/code/README.md) |
| `jellyfin.lab.crimsonbadger.org` | [Jellyfin](../kubernetes/apps/jellyfin/README.md) |
| `opnsense`, `proxmox` and `truenas`, each `.lab.crimsonbadger.org` | The [admin pages](../kubernetes/apps/consoles/README.md) outside the cluster, over `https` only |
| `mcp.lab.crimsonbadger.org` | The k3s MCP server, from its [own repository](https://github.com/jaydendh/k3s-mcp) |
| `prowlarr`, `sonarr`, `radarr` and `qbittorrent`, each `.lab.crimsonbadger.org` | [Media stack](../kubernetes/apps/media/README.md) |
| `truenas.storage.lan` | TrueNAS itself, not Traefik: its own host override, used by the cluster to mount the media share |

---

## 🔐 Remote Access

Tailscale gives encrypted access to the lab from any of my devices, with no ports forwarded on either router.

| Setting | Where | Effect |
|---|---|---|
| Subnet router advertising `192.168.10.0/24` | OPNsense | Tailnet devices can reach every lab address |
| Split DNS: OPNsense as the nameserver, restricted to `lab.crimsonbadger.org` and `home.lan` | Tailscale admin console | Tailnet devices send lookups for both to OPNsense and everything else to their normal resolver |

On Windows, `nslookup` ignores the per-domain rule Tailscale installs and reports these names as missing. `ping` and browsers use the system resolver and work.

---

## ☸️ Cluster Networking

| | |
|---|---|
| **CNI** | Flannel (k3s default) |
| **Pod network** | `10.42.0.0/16`, one `/24` per node |
| **Service network** | `10.43.0.0/16` |
| **Cluster DNS** | CoreDNS at `10.43.0.10` |
| **Ingress controller** | Traefik, exposed on ports 80 and 443 of every node by the k3s service load balancer |

### How a request reaches an app

```mermaid
flowchart LR
    B["Browser<br/>kuma.lab.crimsonbadger.org"] -->|"1. DNS lookup"| U["Unbound<br/>on OPNsense"]
    U -->|"node address"| B
    B -->|"2. HTTPS request"| T["Traefik"]
    T -->|"3. match Host header<br/>to an Ingress"| S["Service"]
    S -->|"4. forward to a pod IP"| P["Pod"]
```

Traefik picks the app from the hostname in the request, not from a port, which is why every web service can share ports 80 and 443.

### Still on a node port

Prometheus and Grafana were installed before the Ingress setup. Both have a hostname now and keep their port too.

| Service | Port |
|---|---|
| Prometheus (also has a hostname) | `31939` |
| Grafana (also has a hostname) | `32537` |

---

## 📝 History

The cluster first ran on the home network and was later moved behind OPNsense onto `192.168.10.0/24`. After the move, both workers stayed `NotReady` because each k3s agent still had the control plane's old address saved. The diagnosis and fix are written up in the [Uptime Kuma project](../kubernetes/apps/uptime-kuma/README.md#-troubleshooting-along-the-way).

---

## ⚠️ Known Limitations

- **The wildcard record points at one node.** Traefik listens on all three, but if `jayden1` is down the hostnames stop resolving to a working address.
- **`http` still works** next to `https`: nothing sends people on to `https` yet.
- **No network policies.** Every pod can reach every other pod.

---

## 🔭 Next Steps

- [ ] A floating virtual IP for Traefik (kube-vip or MetalLB), so the wildcard record does not depend on one node
- [x] Move Grafana and Prometheus behind Ingress hostnames
- [ ] NetworkPolicies to restrict traffic between namespaces
- [x] TLS for the web services
- [ ] Send `http` on to `https`, and drop the old `.home.lan` web names
