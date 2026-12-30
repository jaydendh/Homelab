# 🏠 My homepage on k3s

> One page for the whole lab: how it is doing, links to every service, and a 3D office where my agents work. I wrote it myself. Argo CD deploys it from this folder.

This project is part of my [Homelab](../../../README.md). The design is in [2026-12-30-custom-homepage-design.md](../../../docs/superpowers/specs/2026-12-30-custom-homepage-design.md).

---

## 📌 Overview

| | |
|---|---|
| **App** | [homepage.py](homepage.py), one Python file with only the standard library |
| **Page** | [page/](page), plain HTML, CSS and JavaScript. The office is drawn with [three.js](vendor/LICENSES.txt) |
| **Image** | `python:3.15.3-alpine3.25`. Everything else is mounted from ConfigMaps, so no image to build |
| **Address** | `http://home.home.lan`, and `https://home.lab.crimsonbadger.org` once the lab certificate and DNS work (lab network and tailnet only) |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |

| Tab | Shows |
|---|---|
| Overview | What needs a look, the firewall, the cluster, the VPS and Proxmox, the office, media, my roadmap, the latest changes, and below that all services by what they do |
| Dashboard | Every pod as a cell on a map, with its containers' memory, processor and network. Memory and processor by namespace. For each machine: every core, kinds of work, memory, network, disk speed and space, temperature, load, and the time programs had to wait. From 15 minutes to a week. Pointing at a moment in one graph marks it in all of them |
| Security | The [security hub](../security/README.md), behind its own password: weak spots to review, alerts, and a chat with the agents that look for them |
| Setlist | This week's tasks from my task app, and how the week is going. To change one, it leads to Setlist |
| Agent office | A building with an office for each agent. A click shows what an agent does and has done, and lets me change its look and name. A click on its laptop shows the commands it runs |

---

## 🗺️ How it works

`homepage.py` asks each part of the lab in its own thread and keeps the last answer in memory. The browser only talks to `homepage.py`. A part that fails is shown as unknown, and the others go on.

| Part | Asked from | Every |
|---|---|---|
| Machines, cluster | Prometheus | 15 seconds |
| Graphs | Prometheus, only while somebody has the Dashboard open. Everybody who looks shares one answer | 15 seconds up to an hour back, 1 minute for more |
| Up or down | Each service's address inside the cluster. Down means two missed answers in a row | 30 seconds |
| Agents | The [agent office](../agent-office/README.md), `/api/people` | 3 seconds |
| Roadmap | [roadmap-progress](../roadmap-progress/README.md) | 1 minute |
| Latest changes | GitHub's public list of commits, without a key | 15 minutes |
| This week's tasks | Setlist's `/api/week`, when it has a key | 1 minute |
| Security | The [security hub](../security/README.md), only while somebody has the tab open. This program passes the questions on and keeps nothing | 10 seconds |
| Media | Sonarr, Radarr and Jellyfin, when they have a key | 1 minute |

---

## ✏️ How to change it

- **A service, a machine or an agent's title:** [site.json](site.json). A service has a `host` (the first part of its name in the lab) or a `url`, and a `check` when it can be asked.
- **Where the links go:** the variable `LINKS` in [deployment.yaml](deployment.yaml). It is `http://{}.home.lan` now, and becomes `https://{}.lab.crimsonbadger.org`. Services marked `lab_only` have no old name, so they have no link until then.
- **The page:** the files in [page/](page). The pod sees a change within a couple of minutes, without a restart.
- **After a change to `homepage.py` or `site.json`**, delete the pod once: `kubectl -n homepage delete pod -l app=homepage`

---

## 🏢 The agent office

**A new agent needs no change here.** As soon as it reports to the agent office, it gets an office. Every four agents add a floor, up to 40 agents. Somebody who only came to help, such as a subagent, keeps the office for a day.

What an agent does and has done is always the agent office's own text. Where it stands is for show:

| The agent | In the building |
|---|---|
| Works alone | Is at the laptop on its own desk, the whole time |
| Waits for me | Sits at the desk with a hand up |
| Works with the agent that called it | Both take their laptops to the meeting room and work side by side until the work together ends. Six fit at the table, the others work at their desks |
| Has nothing to do | Takes a break: coffee, the sofa, the roof terrace |

The agents in `site.json` are always there, also when the agent office has just restarted or is offline. The page says so then.

**Laptops.** A click on a laptop, or on "Look at the laptop" in an agent's profile, shows each command, file and search as it happens, with how long it took and whether it failed. The hook in [images/agent-office](../../../images/agent-office/README.md#-the-laptops) sends these lines straight to `POST /api/screen`, and hides passwords and keys first. The output of a command is never sent. A laptop keeps the last 60 lines for a day, in memory. Today only the Claude in the `claude-code` pod and its agents send them; for the others the laptop shows the steps that the office knows.

**Looks and names** are kept in the program's memory, and each browser has a copy. After a restart the browser gives them back. When two are different, the newest one wins. They are not the looks of the older office at `office.home.lan`.

---

## 🔌 What still needs me

The page works without these. Until then it says "Not measured", or leaves the part out.

**Addresses.** This repository is public, so they are in a Secret, `homepage-addresses`. It may already exist with OPNsense's address. To add the other two (Git Bash), then delete the pod once:

```bash
kubectl -n homepage patch secret homepage-addresses --type merge -p \
  '{"stringData":{"HOMEPAGE_VAR_PROXMOX_URL":"<address of Proxmox, with https://>","HOMEPAGE_VAR_TRUENAS_URL":"<address of TrueNAS, with https://>"}}'
```

**Media keys.** Sonarr and Radarr show theirs under Settings, General. Jellyfin makes one under Dashboard, API Keys. In Windows PowerShell, so that the keys don't end up in the history. A key I leave empty is skipped:

```powershell
& {
  $data = @{}
  foreach ($app in "sonarr", "radarr", "jellyfin") {
    $key = [Net.NetworkCredential]::new("", (Read-Host "Key of $app" -AsSecureString)).Password.Trim()
    if ($key) { $data[$app] = $key }
  }
  @{ apiVersion = "v1"; kind = "Secret"; metadata = @{ name = "homepage-media"; namespace = "homepage" }; stringData = $data } |
    ConvertTo-Json -Depth 4 | kubectl create -f -
}
```

The pod reads the keys again each minute, so no restart is needed.

**Setlist's week.** In Cloudflare, make a service token `setlist-homepage` and let it in, as `deploy/README.md` in the Setlist repository says. Put its Client ID in Setlist's `deploy/.env` as well. Then in PowerShell:

```powershell
& {
  $data = @{ url = Read-Host "Address of Setlist (https://...)"; "client-id" = Read-Host "Client ID" }
  $data["client-secret"] = [Net.NetworkCredential]::new("", (Read-Host "Client secret" -AsSecureString)).Password.Trim()
  @{ apiVersion = "v1"; kind = "Secret"; metadata = @{ name = "homepage-setlist"; namespace = "homepage" }; stringData = $data } |
    ConvertTo-Json -Depth 4 | kubectl create -f -
}
```

**The Security tab** needs a password and a few keys: see [its README](../security/README.md#-set-it-up).

**Proxmox.** Prometheus has a job for megatron, made by hand, with an old address: `kubectl -n monitoring edit scrapeconfig proxmox-node`. When it works, delete the `unless` part of `ALERTS` in `homepage.py`, which skips that job's alert.

**VPS.** It needs [node_exporter](https://github.com/prometheus/node_exporter), listening only on an address that the cluster can reach and the internet can't, and a `ScrapeConfig` called `vps-node` in the `monitoring` namespace, made like `proxmox-node`. Its address stays out of Git too.

---

## 🔒 Security

- **No login, except for the Security tab.** Anyone on the lab network or tailnet can see the rest. It shows names of pods, alerts, agents, their steps and **the commands they run**, what Jellyfin is playing, my roadmap's totals, and **this week's tasks** once Setlist has its key.
- **It only reads the lab.** What goes to the security hub is passed on, and the hub decides who may. Apart from that it takes two things. A look: from fixed lists, at most 1 KB, and only as JSON, so another website can't send one from my browser. And a line for a laptop, only with the agents' token. The page has no copy of that token: it asks the agent office whether the token is right.
- **Hiding is not perfect.** The hook hides what looks like a password or a key: names such as `PASSWORD=` or `--token`, sign-in headers, passwords in addresses, private keys, and long runs of letters and digits. A short secret without any such sign next to it would be shown.
- Keys stay in the pod. Each one is only sent to its own service, and a redirect is never followed.
- Text from outside is always shown as text. The page's policy allows no script except its own files, and no connection except to the program.
- User 1000, read-only root, no capabilities, no Kubernetes token.

---

## 🧪 Tests

They need no network, no cluster and no keys. From the root of the repository:

```bash
python -B -m unittest discover -s kubernetes/apps/homepage/tests
node --test "kubernetes/apps/homepage/tests/*.test.mjs"
```

The first tests the program against made-up services. The second lets up to 40 agents walk through the building for up to 20 minutes of office time, and checks that nobody gets stuck or walks through the air.

---

## 🧩 Design decisions

- **Three ConfigMaps with server-side apply.** three.js is bigger than the 256 KB that the normal way can handle. A ConfigMap may hold 1 MiB.
- **No volume.** A volume would tie the page to one node, and the page should be there when a node is not.
- **Files of others are unchanged**, except that three addons import three.js by its address here. Versions and licenses are in [LICENSES.txt](vendor/LICENSES.txt). The surfaces and the smooth motion come from [Blood](https://github.com/anomalyco/blood)'s recipes, ported to JavaScript.

---

## 🧹 Left over from the old page

Until December 2026 this was [gethomepage.dev](https://gethomepage.dev/). Argo CD does not prune here, so four objects of it stay. They do nothing and can go:

```bash
kubectl -n homepage delete configmap/homepage serviceaccount/homepage
kubectl delete clusterrole/homepage clusterrolebinding/homepage
```

---

## ⚠️ Known limitations

- **Memory only.** After a restart the steps of agents who left are gone, and looks are back once a browser that knows them opens the page.
- **A big office is heavy.** With 40 agents it draws about 1.5 million triangles. The page lowers its sharpness when the computer is too slow. Without WebGL the list and the profiles still work.
- **Setlist has no check.** It asks for a sign-in, so a check from here would only reach Cloudflare.
- **One copy.** If the pod restarts, the page is away for a few seconds.
