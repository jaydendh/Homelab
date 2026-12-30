# 🏠 Homepage on k3s

> One page for the whole lab: my apps, machines, cluster numbers and links. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's plain manifests, so the [ApplicationSet](../../argocd/applicationset.yaml) picks the folder up by itself.

---

## 📌 Overview

| | |
|---|---|
| **App** | [Homepage](https://gethomepage.dev/) `v2.10.0` |
| **Namespace** | `homepage` |
| **URL** | `https://home.lab.crimsonbadger.org` (lab network and tailnet only) |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Configuration** | One ConfigMap, mounted as a folder |

The page has five tabs. `Home` has four groups:

| Group | Shows |
|---|---|
| Apps | [Setlist](https://setlist.crimsonbadger.org) (my tasks, on another server, so without a dot), Argo CD, Headlamp, Grafana, Uptime Kuma, Prometheus, k3s MCP, the agent office, the media stack and the Claude pod, each with a dot that says whether it answers |
| Machines | The three nodes with CPU, memory and disk, OPNsense, and a dimmed card for megatron |
| Cluster | Nodes ready, pods with a problem, alerts firing, and the fullest disk |
| Links | GitHub, the Homelab and k3s-mcp repositories, Claude, the Tailscale admin page, and the Cloudflare dashboard |

The second tab, `Progress`, shows a [dashboard](../roadmap-progress/README.md) of the finished tasks in my roadmap. The third tab, `Dashboards`, shows two [Grafana](../../monitoring/README.md) dashboards inside the page, *Compute Resources / Cluster* and *Node Exporter / Nodes*. The fourth tab, `Office`, shows the [agent office](../agent-office/README.md), a 3D office where the Claude in my homelab and its helpers are people, and agents with nothing to do are on a break.

---

## 🗂️ Files

| File | Job |
|---|---|
| [configmap.yaml](configmap.yaml) | The whole configuration: nine files that Homepage reads from `/app/config` |
| [serviceaccount.yaml](serviceaccount.yaml) | The account the pod runs as |
| [clusterrole.yaml](clusterrole.yaml) | What that account may read |
| [clusterrolebinding.yaml](clusterrolebinding.yaml) | Gives the account that role |
| [deployment.yaml](deployment.yaml) | One locked-down pod |
| [service.yaml](service.yaml) | Port 80 inside the cluster, to the container's port 3000 |
| [ingress.yaml](ingress.yaml) | Traefik sends `home.lab.crimsonbadger.org` (and the old `home.home.lan`) to the Service |
| [test.sh](test.sh) | A check that runs the real image the way the pod will |

Homepage stops if any of its nine files is missing, and the folder is read-only, so all nine are in the ConfigMap, even the ones that hold only a comment.

---

## ✏️ How to change the page

Edit `services.yaml`, `bookmarks.yaml`, `widgets.yaml` or `settings.yaml` inside [configmap.yaml](configmap.yaml), and push. Argo CD updates the ConfigMap. Because the folder is mounted as a whole (not file by file), the pod sees the change within a couple of minutes, with no restart.

Before pushing, run the check (it needs Docker, Node, `kubectl`, and a cluster that `kubectl` can reach, and takes about a minute):

```bash
bash kubernetes/apps/homepage/test.sh
```

It expects `all checks passed`.

- **Each app's dot** comes from `siteMonitor`, which asks the app at its address inside the cluster. Homepage's own Kubernetes status would only say that a pod is running, not that it answers. The Claude card is the exception: its dot only shows whether the pod runs, because it can't see an expired login.
- **Cluster numbers** are Prometheus queries in the `Cluster health` card.
- **A value like `{{HOMEPAGE_VAR_OPNSENSE_URL}}` must be in quotes.** Without quotes the page still loads, but until the Secret exists the link is broken, because YAML reads the braces as an object. `test.sh` fails if a quote is missing.

---

## 📊 The Progress tab

The tab is the `Roadmap` group, with one `iframe` widget, the service `Progress` with `id: progress`. `custom.css` makes its frame 80% of the window's height. The browser loads `http://progress.home.lan` directly, so Homepage never proxies it.

The page comes from the [roadmap-progress](../roadmap-progress/README.md) program in the cluster. It shows how much of my private roadmap is done: overall, over the last 12 weeks, and for each area with its sections. The names and numbers come from the page, not from this repository.

The homepage has no login, so anyone on the lab network or the tailnet can see the names of the areas and sections and their numbers. The text of a task is never shown.

If the program is down, the frame is empty or shows an error page of the ingress. If the key is missing or GitHub can't be reached, the page says so itself. The [program's README](../roadmap-progress/README.md) lists the errors and what to do.

---

## 📈 The Dashboards tab

The tab is the `Grafana` group, with two `iframe` widgets. The browser loads them straight from `http://grafana.home.lan`, so Homepage never proxies them, and Grafana has to allow it: `allow_embedding` and anonymous viewing are switched on in [values.yaml](../../monitoring/values.yaml). Each address ends in `?kiosk&theme=dark&refresh=30s`, which hides Grafana's menus, uses the dark theme and reloads every 30 seconds.

Each widget's service has an `id` (`dash-cluster`, `dash-nodes`), and `custom.css` uses it to make both frames 70% of the window's height. To show another dashboard, copy its address from Grafana, keep the end, and add a service with its own `id`.

---

## 🏢 The Office tab

The tab is the `Agents` group, with one `iframe` widget, the service `Office` with `id: office`. `custom.css` makes its frame 80% of the window's height. The browser loads `http://office.home.lan` directly, so Homepage never proxies it. The office only allows the addresses in its `FRAMED_BY` as the parent of its frame (its `frame-ancestors`): `https://home.lab.crimsonbadger.org` and the old `http://home.home.lan`. There is also an `Agent office` card in the Apps group, with a dot from the office's `/healthz`.

---

## 🔐 The addresses Secret

This repository is public, so OPNsense's address isn't in it. It lives in a Secret called `homepage-addresses`, which I create by hand and which isn't in Git:

```bash
kubectl -n homepage create secret generic homepage-addresses \
  --from-literal=HOMEPAGE_VAR_OPNSENSE_URL=<address of OPNsense, with http://>
kubectl -n homepage rollout restart deploy/homepage
```

The pod reads the Secret only when it starts, so it needs one restart. The Secret is optional: without it the page still loads, and OPNsense is shown as down.

---

## 🛠️ When megatron is back

Megatron runs Proxmox, TrueNAS and Jellyfin, and it's out of service. Three red dots that I already know about would hide a new problem, so one dimmed card stands in, without a link or a check. When it's back:

1. Add the three addresses to the existing Secret (`create` would fail, because it exists), then restart the pod:

   ```bash
   kubectl -n homepage patch secret homepage-addresses --type merge -p \
     '{"stringData":{"HOMEPAGE_VAR_PROXMOX_URL":"<address of Proxmox, with http:// or https://>","HOMEPAGE_VAR_TRUENAS_URL":"<address of TrueNAS, with http:// or https://>","HOMEPAGE_VAR_JELLYFIN_URL":"<address of Jellyfin, with http:// or https://>"}}'
   kubectl -n homepage rollout restart deploy/homepage
   ```
2. Give Prometheus megatron's new address. Its scrape job is `scrapeConfig/monitoring/proxmox-node`, a `ScrapeConfig` object called `proxmox-node` in the `monitoring` namespace (it isn't in Git; see the [monitoring README](../../monitoring/README.md)): `kubectl -n monitoring edit scrapeconfig proxmox-node`. Do this before step 5, or the `TargetDown` alert starts counting once the `unless` part is gone.
3. In `services.yaml`, delete the megatron card and un-comment the three entries below it.
4. In `custom.css`, delete the `#megatron` line.
5. In the `Alerts firing` query, delete the `unless ...` part.

---

## 🔒 Permissions

The pod's account may `get` and `list` pods and nodes, and read their metrics. Nothing else: no Secrets and no Ingresses. Discovery of Ingresses is off, because anyone who can edit an Ingress could then change the page.

The pod runs as user 1000 with a read-only root, no Linux capabilities and no privilege escalation. It can write only to `/tmp` and `/app/.next/cache`, which are throwaway folders.

---

## ⚠️ Known Limitations

- **The links and frames still use the old `http` names.** They move to `https://<app>.lab.crimsonbadger.org` once the certificate is ready and DNS knows those names.
- **No login.** Anyone on the lab network or tailnet can open the page, and see the Grafana dashboards, the agent office and the names and numbers of my roadmap's areas and sections.
- **The Dashboards tab needs Grafana.** If Grafana is down, the two frames are empty.
- **The Office tab needs the agent office.** If it is down, the frame is empty.
- **The Progress tab needs the roadmap-progress program.** If it is down, the frame is empty or shows an error page.
- **Homepage refuses hosts it doesn't know.** The page works as `home.lab.crimsonbadger.org` and the old `home.home.lan`, not as `localhost` through a port-forward, unless that name is added to `HOMEPAGE_ALLOWED_HOSTS` in the Deployment.
- **One copy.** If the pod restarts, the page is away for a few seconds.
