# 🏠 Homepage on k3s

> One page for the whole lab: the cluster, storage, AI and apps, with live numbers from each. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's plain manifests, so the [ApplicationSet](../../argocd/applicationset.yaml) picks the folder up by itself.

---

## 📌 Overview

| | |
|---|---|
| **App** | [Homepage](https://gethomepage.dev/) `v2.10.0` |
| **Namespace** | `homepage` |
| **URL** | `http://home.home.lan` (lab network and tailnet only) |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Configuration** | One ConfigMap, mounted as a folder |
| **Secrets** | Two, made by hand and not in Git: [addresses and API keys](#-widget-api-keys) |

The page has five tabs: `Home`, `Anytype`, `Progress`, `Dashboards` and `Office`.

---

## 🎨 The look

One theme everywhere, set in `settings.yaml`, with nobody able to switch it:

| Setting | Value | Effect |
|---|---|---|
| `theme`, `color` | `dark`, `slate` | Dark blue-grey background and text |
| `cardStyle` | `hairline` | A thin border around each card instead of a shadow |
| `blockStyle` | `refined` | The numbers inside a card are bolder and easier to read |
| `headerStyle` | `boxedWidgets` | The clock and cluster numbers at the top sit in boxes |
| `iconStyle` | `theme` | `mdi-` icons are flat in the theme's colour, not gradients |
| `useEqualHeights` | `true` | Cards in one row are the same height |
| Group icons | in `layout` | Each group on the Home tab has an icon in front of its name |

`custom.css` adds a soft blue and violet glow behind the page. It's a CSS gradient, not an image, so nothing is loaded from outside the lab.

**Colours on numbers.** A number turns amber when it's worth a look and red when something needs fixing (for example a degraded Argo CD app, a monitor that's down, or a disk over 90%). These are `highlight` rules on each widget. Nothing turns green on purpose, so a problem is the only thing that stands out.

---

## 🧭 The Home tab

At the top: `Homelab`, the cluster's CPU and memory with each node's, and the date and time.

```
┌───────────────────────────── Cluster ─────────────────────────────┐
│ Argo CD        │ Prometheus     │ Grafana        │ Uptime Kuma    │
│ Cluster health │ jayden1        │ jayden2        │ jayden3        │
└───────────────────────────────────────────────────────────────────┘
┌───── Storage ──────┐ ┌──────── AI ─────────┐ ┌─────── Apps ───────┐
│ megatron           │ │ AI chat             │ │ Headlamp           │
│ TrueNAS            │ │ Claude homelab      │ │ Jellyfin           │
│                    │ │ k3s MCP             │ │ OPNsense           │
│                    │ │ Agent office        │ │                    │
└────────────────────┘ └─────────────────────┘ └────────────────────┘
┌────────────────────────────── Links ──────────────────────────────┐
│ GitHub · Homelab · k3s-mcp · Claude · Tailscale · Cloudflare      │
└───────────────────────────────────────────────────────────────────┘
```

| Group | Card | Shows | Needs |
|---|---|---|---|
| Cluster | Argo CD | Apps, synced, out of sync, degraded | Token `HOMEPAGE_VAR_ARGOCD_TOKEN` |
| | Prometheus | Scrape targets up, down and in total | Nothing |
| | Grafana | Dashboards, data sources, Grafana alerts firing, from Grafana's own metrics in Prometheus | Nothing |
| | Uptime Kuma | Monitors up and down, uptime, incident | A status page with the slug `homelab` |
| | Cluster health | Nodes ready, pods with a problem, alerts firing, fullest disk | Nothing |
| | jayden1, 2, 3 | CPU, memory and disk of each node | Nothing |
| Storage | megatron | Proxmox: VMs and containers running, CPU, memory | Address and API token |
| | TrueNAS | Load, uptime, alerts, and each pool's health | Address and API key |
| AI | AI chat | Open WebUI on megatron's GPU, `ai.home.lan` | Nothing |
| | Claude homelab | The Claude Code pod | Nothing |
| | k3s MCP | The MCP server that lets Claude read the cluster | Nothing |
| | Agent office | The 3D office | Nothing |
| Apps | Headlamp | Kubernetes web UI | Nothing |
| | Jellyfin | Media server | Address |
| | OPNsense | Firewall and router | Address |

Each card's **dot** comes from `siteMonitor`, which asks the app at its address inside the cluster (or, for megatron, TrueNAS, Jellyfin and OPNsense, at the address from the Secret). Homepage's own Kubernetes status would only say that a pod is running, not that it answers. The Claude card is the exception: its dot only says that the pod runs, because it can't see an expired login.

**Why not Homepage's `grafana` widget?** It reads `/api/admin/stats`, which needs a Grafana *server admin* login. Grafana's own metrics give the same numbers from Prometheus with no login at all, so this page never holds a Grafana password.

---

## 🗂️ Files

| File | Job |
|---|---|
| [configmap.yaml](configmap.yaml) | The whole configuration: nine files that Homepage reads from `/app/config` |
| [serviceaccount.yaml](serviceaccount.yaml) | The account the pod runs as |
| [clusterrole.yaml](clusterrole.yaml) | What that account may read |
| [clusterrolebinding.yaml](clusterrolebinding.yaml) | Gives the account that role |
| [deployment.yaml](deployment.yaml) | One locked-down pod, with the two Secrets as optional environment variables |
| [service.yaml](service.yaml) | Port 80 inside the cluster, to the container's port 3000 |
| [ingress.yaml](ingress.yaml) | Traefik sends `home.home.lan` to the Service |
| [test.sh](test.sh) | A check that runs the real image the way the pod will |

Homepage stops if any of its nine files is missing, and the folder is read-only, so all nine are in the ConfigMap, even the ones that hold only a comment.

The Argo CD widget also needs the read-only `homepage` account in [Argo CD's values.yaml](../../argocd/values.yaml).

---

## ✏️ How to change the page

Edit `services.yaml`, `bookmarks.yaml`, `widgets.yaml`, `settings.yaml` or `custom.css` inside [configmap.yaml](configmap.yaml), and push. Argo CD updates the ConfigMap. Because the folder is mounted as a whole (not file by file), the pod sees the change within a couple of minutes, with no restart.

Before pushing, run the check (it needs Docker, Node, `kubectl`, and a cluster that `kubectl` can reach, and takes about a minute):

```bash
bash kubernetes/apps/homepage/test.sh
```

It expects `all checks passed`. Besides starting the image, it checks that:

- **A value like `{{HOMEPAGE_VAR_OPNSENSE_URL}}` is in quotes.** Without quotes the page still loads, but the link is broken, because YAML reads the braces as an object.
- **Every `key`, `password`, `username` or `token` is a `{{HOMEPAGE_VAR_...}}` reference**, so no key can be committed by mistake.
- **Each variable the config uses is filled in.** The test starts the image with a made-up value for every variable in [the table below](#-widget-api-keys). A new variable must be added to that table and to `test.sh`, or the test fails.
- **No API key reaches the browser.** The made-up keys must not appear in the page or in `/api/services`. Homepage calls the widgets' APIs from the pod, and the browser only ever gets the numbers.

---

## 🔐 Widget API keys

This repository is public, so no address or key is in it. They live in two Secrets, which I create by hand and which aren't in Git. The Deployment passes every key in them to the pod as an environment variable, and Homepage puts each `HOMEPAGE_VAR_...` variable in place of `{{HOMEPAGE_VAR_...}}` in its config.

| Secret | Variable | What it is |
|---|---|---|
| `homepage-addresses` | `HOMEPAGE_VAR_OPNSENSE_URL` | OPNsense's address, with `http://` or `https://` |
| | `HOMEPAGE_VAR_PROXMOX_URL` | Proxmox, with `https://` and port `8006` |
| | `HOMEPAGE_VAR_TRUENAS_URL` | TrueNAS, with `https://` (see step 3) |
| | `HOMEPAGE_VAR_JELLYFIN_URL` | Jellyfin, with `http://` and port `8096` |
| `homepage-widget-keys` | `HOMEPAGE_VAR_ARGOCD_TOKEN` | API token of Argo CD's `homepage` account |
| | `HOMEPAGE_VAR_PROXMOX_TOKEN_ID` | Proxmox token ID, like `homepage@pve!homepage` |
| | `HOMEPAGE_VAR_PROXMOX_TOKEN_SECRET` | Proxmox token secret |
| | `HOMEPAGE_VAR_TRUENAS_KEY` | TrueNAS API key |

Both Secrets are optional. Without them the page still loads: a card without its address shows as down, and a widget without its key shows an error. Proxmox and TrueNAS use their own self-signed certificates, and Homepage accepts them.

Each account below can only read. None of them can change anything in Argo CD, Proxmox or TrueNAS.

### 1. Argo CD token

1. Apply the `homepage` account in [Argo CD's values.yaml](../../argocd/values.yaml) with `helm upgrade`, as in [the Argo CD README](../../argocd/README.md#6-a-read-only-account-for-the-homepage). Argo CD doesn't manage itself, so merging this pull request alone doesn't make the account.
2. In Argo CD, open **Settings > Accounts > homepage**, and under **Tokens** click **Generate New**. Copy the token. (With the CLI: `argocd account generate-token --account homepage`.)

### 2. Proxmox token

On megatron's shell, make a user that can only read (role `PVEAuditor`) and a token for it:

```bash
pveum user add homepage@pve --comment "Homepage dashboard, read-only"
pveum acl modify / --users homepage@pve --roles PVEAuditor
pveum user token add homepage@pve homepage --privsep 0
```

The last command prints `full-tokenid` (`homepage@pve!homepage`) and `value`, the secret. Proxmox shows the secret only once. `--privsep 0` means the token has exactly the user's rights, which are read-only.

### 3. TrueNAS key

In TrueNAS, make a local user `homepage` with the read-only administrator role and no password login, then an API key for that user ([TrueNAS's guide to API keys](https://www.truenas.com/docs/scale/scaletutorials/toptoolbar/managingapikeys/)). Copy the key: TrueNAS shows it only once.

- **Use `https://` in `HOMEPAGE_VAR_TRUENAS_URL`.** TrueNAS revokes an API key that is ever sent over plain HTTP.
- **The widget is set to `version: 2`**, the websocket API of TrueNAS 25.04 and later. On an older TrueNAS, change it to `version: 1` in `services.yaml`.

### 4. Uptime Kuma status page

Uptime Kuma's widget needs no key. It reads a status page instead. In Uptime Kuma, open **Status Pages > New Status Page**, call it `Homelab` with the slug `homelab`, add the monitors to show, and save. A status page can be read without a login, by anyone who can reach Uptime Kuma (the lab network and the tailnet).

### 5. Make the Secrets

On my PC, with my kubeconfig. `read -rs` keeps each value off the screen and out of the shell's history, and the Secret goes to `kubectl` on its standard input, so no value is on a command line. It works in Git Bash too.

**The addresses.** `homepage-addresses` already has OPNsense's address. Add the other three (`create` would fail, because the Secret exists), then check that it lists all four keys:

```bash
read -rp 'Proxmox address (https://...:8006): ' PROXMOX_URL
read -rp 'TrueNAS address (https://...): '      TRUENAS_URL
read -rp 'Jellyfin address (http://...:8096): ' JELLYFIN_URL
kubectl -n homepage patch secret homepage-addresses --type merge -p \
  "{\"stringData\":{\"HOMEPAGE_VAR_PROXMOX_URL\":\"$PROXMOX_URL\",\"HOMEPAGE_VAR_TRUENAS_URL\":\"$TRUENAS_URL\",\"HOMEPAGE_VAR_JELLYFIN_URL\":\"$JELLYFIN_URL\"}}"
unset PROXMOX_URL TRUENAS_URL JELLYFIN_URL
kubectl -n homepage describe secret homepage-addresses
```

`describe` shows each key's name and length, never its value. If the Secret doesn't exist yet, make it whole instead: `kubectl -n homepage create secret generic homepage-addresses --from-literal=HOMEPAGE_VAR_OPNSENSE_URL=...` and the same for the other three.

**The keys:**

```bash
read -rsp 'Argo CD token: '        ARGOCD_TOKEN;   echo
read -rp  'Proxmox token ID: '     PROXMOX_ID
read -rsp 'Proxmox token secret: ' PROXMOX_SECRET; echo
read -rsp 'TrueNAS API key: '      TRUENAS_KEY;    echo
kubectl create -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: homepage-widget-keys
  namespace: homepage
type: Opaque
stringData:
  HOMEPAGE_VAR_ARGOCD_TOKEN: "$ARGOCD_TOKEN"
  HOMEPAGE_VAR_PROXMOX_TOKEN_ID: "$PROXMOX_ID"
  HOMEPAGE_VAR_PROXMOX_TOKEN_SECRET: "$PROXMOX_SECRET"
  HOMEPAGE_VAR_TRUENAS_KEY: "$TRUENAS_KEY"
EOF
unset ARGOCD_TOKEN PROXMOX_ID PROXMOX_SECRET TRUENAS_KEY
```

To change a key later, run the same lines with `kubectl replace -f -` in place of `kubectl create -f -`. Not `kubectl apply`: it would keep a second copy of every value in the Secret's `last-applied-configuration` annotation.

**Then restart the pod once**, because it reads the Secrets only when it starts:

```bash
kubectl -n homepage rollout restart deploy/homepage
```

(The Claude pod in the cluster can't do this, on purpose. I run it from my PC.)

### If a widget shows an error

| Widget | Check |
|---|---|
| Argo CD | The account exists (`helm upgrade` done), and the token wasn't revoked in **Settings > Accounts** |
| megatron | The token ID has the `!`, the address has `https://` and `:8006`, and the user has `PVEAuditor` on `/` |
| TrueNAS | The address is `https://`, the key wasn't revoked, and `version` fits the TrueNAS version |
| Uptime Kuma | A status page with the slug `homelab` exists |

`kubectl -n homepage logs deploy/homepage` shows the error each widget got.

### If a key leaks

Revoke it where it was made (Argo CD's account tokens, `pveum user token remove homepage@pve homepage`, TrueNAS's API keys), make a new one, put it in with `kubectl replace` as above, and restart the pod. Each key can only read, so a stolen one shows what the page shows, and changes nothing.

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

The tab is the `Agents` group, with one `iframe` widget, the service `Office` with `id: office`. `custom.css` makes its frame 80% of the window's height. The browser loads `http://office.home.lan` directly, so Homepage never proxies it. The office only allows `http://home.home.lan` as the parent of its frame (its `frame-ancestors`), so the tab works from that address and nowhere else. There is also an `Agent office` card in the AI group, with a dot from the office's `/healthz`.

---

## 🛠️ One leftover from megatron's downtime

While megatron was out of service, one dimmed card stood in for Proxmox, TrueNAS and Jellyfin. Megatron is back (it runs the [ai container](../../../proxmox/ai/README.md)), so the three have their own cards again.

One part stays until a step by hand is done: the `Alerts firing` query in `Cluster health` still skips the `TargetDown` alert of the scrape job `scrapeConfig/monitoring/proxmox-node`. That job is a `ScrapeConfig` called `proxmox-node` in the `monitoring` namespace, made by hand and not in Git (see the [monitoring README](../../monitoring/README.md)). It looked for megatron on the old home network. Once it has megatron's new address:

1. `kubectl -n monitoring edit scrapeconfig proxmox-node`, and put in the new address.
2. Check in Prometheus that the target is up, and that the `TargetDown` alert for that job is gone.
3. In the `Alerts firing` query, delete the `unless ...` part.

Until then the Prometheus card may count one target as down, in amber.

---

## 🔒 Permissions

The pod's account may `get` and `list` pods and nodes, and read their metrics. Nothing else: no Secrets and no Ingresses. Discovery of Ingresses is off, because anyone who can edit an Ingress could then change the page. The two Secrets reach the pod as environment variables, so the account doesn't need to read Secrets.

The pod runs as user 1000 with a read-only root, no Linux capabilities and no privilege escalation. It can write only to `/tmp` and `/app/.next/cache`, which are throwaway folders.

The API keys stay in the pod: Homepage calls Argo CD, Proxmox and TrueNAS itself and sends the browser only the numbers. Each key belongs to an account that can only read.

---

## ⚠️ Known Limitations

- **HTTP only.** There's no TLS certificate on `home.home.lan` yet.
- **No login.** Anyone on the lab network or tailnet can open the page, and see the numbers on every card, the Grafana dashboards, the agent office and the names and numbers of my roadmap's areas and sections. They can't see the keys.
- **Icons come from the internet.** Homepage's named icons (`argo-cd`, `proxmox`, `mdi-...`) are loaded by the browser from a public CDN. Without internet the cards show no icons, and everything else works.
- **The Dashboards tab needs Grafana.** If Grafana is down, the two frames are empty.
- **The Office tab needs the agent office.** If it is down, the frame is empty.
- **The Progress tab needs the roadmap-progress program.** If it is down, the frame is empty or shows an error page.
- **Homepage refuses hosts it doesn't know.** The page works as `home.home.lan`, not as `localhost` through a port-forward, unless that name is added to `HOMEPAGE_ALLOWED_HOSTS` in the Deployment.
- **One copy.** If the pod restarts, the page is away for a few seconds.
