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
| Apps | Argo CD, Headlamp, Grafana, Uptime Kuma, Prometheus, k3s MCP, the agent office, the media stack and the Claude pod, each with a dot that says whether it answers |
| Machines | The three nodes with CPU, memory and disk, OPNsense, and a dimmed card for megatron |
| Cluster | Nodes ready, pods with a problem, alerts firing, and the fullest disk |
| Links | GitHub, the Homelab and k3s-mcp repositories, Claude, the Tailscale admin page, and the Cloudflare dashboard |

The second tab, `Anytype`, has two cards: the Anytype server and This week. The third tab, `Progress`, shows a [dashboard](../roadmap-progress/README.md) of the finished tasks in my roadmap. The fourth tab, `Dashboards`, shows two [Grafana](../../monitoring/README.md) dashboards inside the page, *Compute Resources / Cluster* and *Node Exporter / Nodes*. The fifth tab, `Office`, shows the [agent office](../agent-office/README.md), a 3D office where the Claude in my homelab and its helpers are people, and agents with nothing to do are on a break.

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

- **Each app's dot** comes from `siteMonitor`, which asks the app at its address inside the cluster. Homepage's own Kubernetes status would only say that a pod is running, not that it answers. Two cards are the exception, and their dot only shows whether the pod runs. The Claude card, because the dot can't see an expired login. The Anytype card, because its port doesn't speak HTTP, so `siteMonitor` can't ask it.
- **Cluster numbers** are Prometheus queries in the `Cluster health` card.
- **A value like `{{HOMEPAGE_VAR_OPNSENSE_URL}}` must be in quotes.** Without quotes the page still loads, but until the Secret exists the link is broken, because YAML reads the braces as an object. `test.sh` fails if a quote is missing.

---

## 🗒️ The Anytype tab

The tab is the `Anytype` group, with two cards in two columns. The first is `Anytype server`; the other is described at the end of this section. A click on `Anytype server` opens the Anytype app on the PC or the phone (the link is `anytype:`, and it opens in the same window). Anytype has no web page, so the card can't show any notes. The link has no two slashes on purpose: with `anytype://` the desktop app treats it as a page and replaces an open note with an empty one, and without them it only comes to the front.

The card shows four numbers from Prometheus, refreshed every 15 seconds:

| Number | Means |
|---|---|
| Answered, 24 h | How much of the last 24 hours the server's port answered, as a percent. A server that is gone counts as not answering. In the first day after installing, it covers only the time since then |
| Up for | How long since the pod started |
| Restarts | How many times the current pod's container restarted. It starts at 0 again when the pod is replaced |
| Memory | What the pod uses now |

The dot only says that the pod runs. It can't say whether the server answers, so `Answered, 24 h` is the number to read for that. The pod counts as ready while its port answers a check every 10 seconds, so a stop of a few seconds may not show.

### This week

The card `This week` lists my picks from Anytype: `☐ <title>` for a task to do, `☑ <title>` (label `done`) for a ticked one, and a last row with the count (`Done this week: 7`) and `synced <m> min ago`. It is a `customapi` widget with `display: dynamic-list`, refreshed every 60 seconds, and read `http://roadmap-lists.roadmap-sync.svc.cluster.local/week.json` from the [roadmap sync](../roadmap-sync/README.md#-today-and-this-week-on-the-homepage). The mappings are `items: items`, `name: name` (the row's text) and `label: label` (the right-hand text), as in the v2.10.0 `customapi` docs, with `limit: 30`. The JSON itself keeps within 30 rows: at most 28 tasks, then `… and N more` if there are more, and always the last summary row.

- **The homepage has no login, so anyone who can open it sees the task titles.** I chose this on 2026-12-24. The sync's Service accepts only the homepage's pods, by a NetworkPolicy.
- **Stale rule.** If the sync's last good read is more than 15 minutes old, the card shows only `The sync hasn't run for <m> minutes`. If the sync is down or the Service can't be reached, the card shows homepage's own error.
- **A ticked task stays on This week** until the week's first pick clears it.
- **`test.sh` checks the card** in the page's services and in `services.yaml`, and that the Anytype group has two columns.

---

## 📊 The Progress tab

The tab is the `Roadmap` group, with one `iframe` widget, the service `Progress` with `id: progress`. `custom.css` makes its frame 80% of the window's height. The browser loads `https://progress.lab.crimsonbadger.org` directly, so Homepage never proxies it.

The page comes from the [roadmap-progress](../roadmap-progress/README.md) program in the cluster. It shows how much of my private roadmap is done: overall, over the last 12 weeks, and for each area with its sections. The names and numbers come from the page, not from this repository.

The homepage has no login, so anyone on the lab network or the tailnet can see the names of the areas and sections and their numbers. The text of a task is never shown.

If the program is down, the frame is empty or shows an error page of the ingress. If the key is missing or GitHub can't be reached, the page says so itself. The [program's README](../roadmap-progress/README.md) lists the errors and what to do.

---

## 📈 The Dashboards tab

The tab is the `Grafana` group, with two `iframe` widgets. The browser loads them straight from `https://grafana.lab.crimsonbadger.org`, so Homepage never proxies them, and Grafana has to allow it: `allow_embedding` and anonymous viewing are switched on in [values.yaml](../../monitoring/values.yaml). Each address ends in `?kiosk&theme=dark&refresh=30s`, which hides Grafana's menus, uses the dark theme and reloads every 30 seconds.

Each widget's service has an `id` (`dash-cluster`, `dash-nodes`), and `custom.css` uses it to make both frames 70% of the window's height. To show another dashboard, copy its address from Grafana, keep the end, and add a service with its own `id`.

---

## 🏢 The Office tab

The tab is the `Agents` group, with one `iframe` widget, the service `Office` with `id: office`. `custom.css` makes its frame 80% of the window's height. The browser loads `https://office.lab.crimsonbadger.org` directly, so Homepage never proxies it. The office only allows the addresses in its `FRAMED_BY` as the parent of its frame (its `frame-ancestors`): `https://home.lab.crimsonbadger.org` and the old `http://home.home.lan`. There is also an `Agent office` card in the Apps group, with a dot from the office's `/healthz`.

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

- **No login.** Anyone on the lab network or tailnet can open the page, and see the Grafana dashboards, the agent office and the names and numbers of my roadmap's areas and sections.
- **The Dashboards tab needs Grafana.** If Grafana is down, the two frames are empty.
- **The Office tab needs the agent office.** If it is down, the frame is empty.
- **The Progress tab needs the roadmap-progress program.** If it is down, the frame is empty or shows an error page.
- **Homepage refuses hosts it doesn't know.** The page works as `home.lab.crimsonbadger.org` and the old `home.home.lan`, not as `localhost` through a port-forward, unless that name is added to `HOMEPAGE_ALLOWED_HOSTS` in the Deployment.
- **One copy.** If the pod restarts, the page is away for a few seconds.
