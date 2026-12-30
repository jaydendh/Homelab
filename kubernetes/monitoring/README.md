# 📊 Monitoring: Prometheus and Grafana

> Metrics, dashboards and alert rules for the k3s cluster, installed as one Helm release of the kube-prometheus-stack chart.

This project is part of my [Homelab](../../README.md). It was the first thing I installed on the cluster with Helm, before [Argo CD](../argocd/README.md) and [Uptime Kuma](../apps/uptime-kuma/README.md).

---

## 📌 Overview

| | |
|---|---|
| **Chart** | `prometheus-community/kube-prometheus-stack` `88.1.5` |
| **Release** | `monitoring`, in the `monitoring` namespace |
| **Installed with** | Helm, running since August 2026; changed since with `helm upgrade` (see Upgrading below) |
| **Managed by Argo CD** | Not yet; this release is installed directly |

One chart installs the whole stack and wires the pieces together, so Prometheus already scrapes the cluster and Grafana already has dashboards on first start.

---

## 🧱 Components

| Component | Runs as | Version | Job |
|---|---|---|---|
| **Prometheus Operator** | Deployment | `v0.93.0` | Turns `Prometheus`, `ServiceMonitor` and `PrometheusRule` objects into a running, configured Prometheus |
| **Prometheus** | StatefulSet | `v3.13.2` | Scrapes metrics and stores them as time series |
| **Alertmanager** | StatefulSet | `v0.33.1` | Receives alerts fired by Prometheus rules and routes them |
| **Grafana** | Deployment | `13.1.2` | Dashboards on top of the Prometheus data |
| **node-exporter** | DaemonSet, one pod per node | `v1.12.1` | Hardware and operating system metrics for each node |
| **kube-state-metrics** | Deployment | `v2.19.1` | Metrics about Kubernetes objects, such as Deployment replicas and pod status |

```mermaid
flowchart LR
    NE["node-exporter<br/>on every node"] --> P["Prometheus"]
    KSM["kube-state-metrics"] --> P
    K["kubelet, API server,<br/>CoreDNS"] --> P
    P -->|"queries"| G["Grafana<br/>dashboards"]
    P -->|"firing alerts"| A["Alertmanager"]
    OP["Prometheus Operator"] -.->|"configures"| P
    OP -.->|"configures"| A
```

---

## 🚀 Installation

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

helm install monitoring prometheus-community/kube-prometheus-stack \
  --version 88.1.5 \
  --namespace monitoring --create-namespace \
  -f values.yaml \
  --set grafana.adminPassword=<password>
```

The Grafana admin password is passed on the command line and is deliberately not in [values.yaml](values.yaml), so it never reaches this repository.

### Values

| Setting | Value | Why |
|---|---|---|
| `grafana.persistence` | Enabled, 2Gi on `local-path` | Dashboards and settings made in the interface survive a pod restart |
| `prometheus.prometheusSpec.retention` | `15d` | Keeps two weeks of metrics, which bounds disk use |
| `prometheus.prometheusSpec.storageSpec` | 20Gi on `local-path`, `ReadWriteOnce` | Metrics are kept on a volume instead of inside the pod |
| `grafana.ingress` | Traefik, hosts `grafana.lab.crimsonbadger.org` and the old `grafana.home.lan` | A hostname besides a node port, which the [homepage](../apps/homepage/README.md) links to |
| `grafana.grafana.ini` | `root_url`, `allow_embedding: true`, anonymous access as `Viewer` | Grafana may be shown inside another page, and dashboards can be viewed without a login |
| `prometheus.ingress`, `prometheusSpec.externalUrl` | Traefik, host `prometheus.lab.crimsonbadger.org` | The same page by name and over `https`; links in alerts use it |
| `grafana.service`, `prometheus.service` | `NodePort`, `32537` and `31939` | Set by hand on the live Services before they were in this file. Without these lines an upgrade turns both node ports off, and Uptime Kuma checks Grafana through its port |
| `kubeScheduler`, `kubeControllerManager`, `kubeProxy` | `enabled: false` | k3s runs these inside its own process, so Prometheus can't find them as separate pods. Their three "Down" alerts fired all the time |

Everything else is the chart's default.

---

## ⬆️ Upgrading

The values file changed after the first install, so the release has more than one revision. I apply a change by hand:

```bash
helm upgrade monitoring prometheus-community/kube-prometheus-stack \
  --version 88.1.5 -n monitoring --reuse-values -f values.yaml
```

`--reuse-values` keeps everything I set at install time, including the Grafana admin password, which is not in this repository. A dry run (`--dry-run`) prints the rendered Secret, so it needs `--hide-secret`. Anything changed by hand on an object of this release is lost at the next upgrade, so it belongs in [values.yaml](values.yaml).

To see what a change would do before applying it, render the chart with the old and the new values (`helm template`, with `--set grafana.adminPassword=dummy`) and compare the objects.

---

## 🎯 What Is Scraped

Prometheus finds its targets through `ServiceMonitor` objects. The chart creates 10 of them.

| Job | Targets | What it reports |
|---|---|---|
| `node-exporter` | 3 | CPU, memory, disk and network for each node |
| `kubelet` | 9 | Container and pod resource usage, three endpoints per node |
| `apiserver` | 1 | Kubernetes API request rates and latency |
| `coredns` | 1 | Cluster DNS queries |
| `kube-state-metrics` | 1 | State of Deployments, pods, PVCs and other objects |
| Prometheus, Alertmanager, Grafana, the operator | 6 | The monitoring stack watching itself |

One more job is not from the chart: `scrapeConfig/monitoring/proxmox-node`. It is a `ScrapeConfig` called `proxmox-node` in the `monitoring` namespace, made by hand, so it is not in Git. It watches megatron (the Proxmox host), which is out of service, so its `TargetDown` alert fires. The [homepage](../apps/homepage/README.md) skips that one alert in its count.

The chart also ships 31 `PrometheusRule` objects with alert and recording rules, and 26 Grafana dashboards covering nodes, pods, namespaces and the control plane.

The machine details in [hardware/](../../hardware/README.md) came from this data: node-exporter reports each node's model, memory and disks.

---

## 🌐 Access

| Interface | How |
|---|---|
| Grafana | `https://grafana.lab.crimsonbadger.org` through Traefik, or the `NodePort` `32537` on any cluster node |
| Prometheus | `https://prometheus.lab.crimsonbadger.org` through Traefik, or the `NodePort` `31939` on any cluster node |

Both are reachable from the lab network or the tailnet.

**Anyone on the network can view Grafana's dashboards without a login.** Anonymous access is on, as `Viewer`, so they can't change anything. The admin login still works for editing. Prometheus has never needed a login either.

Grafana's `/api/health` endpoint is checked every minute by [Uptime Kuma](../apps/uptime-kuma/README.md).

---

## 💾 Storage and Resource Use

| Volume | Size | Used by |
|---|---|---|
| Prometheus data | 20Gi | Time series, 15 days of retention |
| Grafana data | 2Gi | Dashboards, users and settings |

Both are `local-path` volumes, so each is tied to the node it was created on.

| Pod | Memory in use |
|---|---|
| Prometheus | about 660 MB |
| Grafana | about 560 MB |
| Operator, Alertmanager and kube-state-metrics | about 200 MB together |
| node-exporter | about 25 MB per node |

The stack uses roughly 1.5 GB of the cluster's 24 GB of memory.

---

## ⚠️ Known Limitations

- **Open to the whole network.** Anonymous viewing, and `allow_embedding`, let any website opened in a browser on this network show the dashboards in a frame, without being able to read them. A visitor without a login can also send their own queries to Prometheus through Grafana, which is no new exposure, since Prometheus has no login either.
- **No scheduler, controller manager or kube-proxy metrics.** Those checks are off because k3s runs them inside its own process, so their dashboards and alerts are gone too.
- **Data is tied to one node.** With `local-path`, losing that node's disk loses the metrics history and the Grafana settings.
- **Not in GitOps.** Upgrades are run by hand with `helm upgrade`.

---

## 🔭 Next Steps

- [x] An Ingress hostname for Grafana (`grafana.home.lan`)
- [x] An Ingress hostname for Prometheus (`prometheus.lab.crimsonbadger.org`), next to its node port
- [ ] A `ServiceMonitor` for Uptime Kuma's `/metrics` endpoint, with a Grafana dashboard for it
- [ ] Alertmanager notifications to Discord
- [ ] Move the release under Argo CD

---

## 📚 What I Learned

- How the Prometheus Operator works: describing monitoring with `ServiceMonitor` and `PrometheusRule` objects instead of editing a Prometheus config file
- The difference between node-exporter (the machine) and kube-state-metrics (the Kubernetes objects)
- Sizing retention and storage together so Prometheus does not fill its volume
- Keeping a secret out of a values file by passing it at install time
