# 🏠 My homepage on k3s

> One page for the whole lab: how it is doing, links to every service, and a 3D office where my agents work. I wrote it myself. Argo CD deploys it from this folder.

This project is part of my [Homelab](../../../README.md). The design is in [2026-12-30-custom-homepage-design.md](../../../docs/superpowers/specs/2026-12-30-custom-homepage-design.md).

---

## 📌 Overview

| | |
|---|---|
| **App** | [homepage.py](homepage.py) and [tabs.py](tabs.py), with only Python's standard library |
| **Page** | [page/](page), plain HTML, CSS and JavaScript. The office is drawn with [three.js](vendor/LICENSES.txt) |
| **Image** | `python:3.15.3-alpine3.25`. Everything else is mounted from ConfigMaps, so no image to build |
| **Address** | `https://home.lab.crimsonbadger.org` (lab network and tailnet only). The old `http://home.home.lan` still answers |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |

| Tab | Shows |
|---|---|
| Overview | What needs a look, the firewall, the cluster, the VPS and Proxmox, the office, media, my roadmap, the latest changes, and below that all services by what they do |
| Dashboard | Every pod as a cell on a map, with its containers' memory, processor and network. Memory and processor by namespace. For each machine: every core, kinds of work, memory, network, disk speed and space, temperature, load, and the time programs had to wait. From 15 minutes to a week. Pointing at a moment in one graph marks it in all of them |
| Media | What plays now, what is new in the library, downloads and which one is stuck, what comes out in the next three weeks, what is still missing, and how much space is left. Below that, a link to each app with whether it is up, and where to look when it is down |
| Updates | Every app with the version that runs, the newest one, and the release notes in between. A button copies a request, which I paste in the homelab chat: Claude makes the pull request, and I merge it |
| AI | How busy, full, hot and hungry the RTX 3090 is, which models are there and on the card, how fast they answer, and how much each security agent used them |
| Security | The [security hub](../security/README.md), behind its own password: weak spots to review, alerts, and a chat with the agents that look for them |
| Setlist | A small [Setlist](https://github.com/jaydendh/setlist): this week's tasks to tick and untick, what to take on next, and how the week is going |
| Agent office | A floating stage with platforms, and an office for each agent. A click shows what an agent does and has done, and lets me change its look and name. A click on its laptop shows the commands it runs |
| Trading bot, YouTube Shorts | "Coming soon", until they exist |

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
| This week's tasks | Setlist's `/api/week`, when it has a key. A click on a task goes to `/api/week/change`. A building's tasks come from `/api/building`, when I click it | 1 minute |
| Security | The [security hub](../security/README.md), only while somebody has the tab open. This program passes the questions on and keeps nothing | 10 seconds |
| What plays, on the Overview | Jellyfin, when it has a key | 1 minute |
| Media tab | Jellyfin, Sonarr, Radarr and Prowlarr, each when it has a key. Only while somebody has the tab open | A few seconds |
| Versions that run | Prometheus, or the app itself | 5 minutes |
| Newest versions | Docker Hub and GitHub's releases, without a key | 12 hours |
| AI tab | Prometheus for the card, the [security hub](../security/README.md) for models and agents. Only while somebody has the tab open | A few seconds |

---

## ✏️ How to change it

- **A service, a machine or an agent's title:** [site.json](site.json). A service has a `host` (the first part of its name in the lab) or a `url`, and a `check` when it can be asked.
- **An app on the Updates tab:** the list `updates` in [site.json](site.json): the image as Kubernetes knows it, where the newest version is (`hub` for Docker Hub, `notes` for GitHub), and the `file` that holds the version, or a `tip` when I update it by hand.
- **Where the links go:** the variable `LINKS` in [deployment.yaml](deployment.yaml). It is `https://{}.lab.crimsonbadger.org`. To go back for a while, make it `http://{}.home.lan`: those names still answer. Services marked `lab_only` have no old name, so they lose their link then.
- **The pictures behind the tabs:** [scenes/](scenes). I drew them with small programs of my own, in [scenes/source/](scenes/source), so nothing in them belongs to somebody else. Which tab has which one is the list `SCENES` in [home.js](page/home.js). The Setlist tab is different, see below. What moves in each one is in [sky.js](page/sky.js), which starts from the still picture and a hidden map of it (`*-map.webp`: how near things are, where the water is, where the light goes).
- **The city behind the Setlist tab:** the same 3D city as in Setlist, with a building for each part of my roadmap. It is made in the Setlist repository: run `npm run build:homepage` there and copy `apps/web/dist-homepage/` into [city/](city). Don't edit `city.js` by hand. [town.js](page/town.js) starts it. A click on it opens the full screen with the tasks beside it, or below it on a phone ([city.js](page/city.js), address `#city`); the X, Escape or Back closes it. There I can move over the city (drag, or the arrow keys and WASD), turn it (right-drag), zoom, and click a building: its tasks then take the place of the week's, to tick and untick. They come from Setlist. When it is away, they come from [roadmap-progress](../roadmap-progress/README.md), are up to 10 minutes old and can only be read. The full screen always tries the real city, also where the tab itself keeps the still picture. The two still pictures (`still-*.webp`) show until it runs; their signs have invented names, because this repository is public.
- **The page:** the files in [page/](page). The pod sees a change within a couple of minutes, without a restart.
- **After a change to `homepage.py`, `tabs.py` or `site.json`**, make the number `homepage/program` in [deployment.yaml](deployment.yaml) one higher in the same change. Argo CD then starts a new pod. By hand: `kubectl -n homepage delete pod -l app=homepage`

---

## 🏢 The agent office

**A new agent needs no change here.** As soon as it reports to the agent office, it gets an office. Every four agents add a floor, up to 40 agents. Somebody who only came to help, such as a subagent, keeps the office for a day.

What an agent does and has done is always the agent office's own text. Where it stands is for show:

| The agent | On the stage |
|---|---|
| Works alone | Is at the laptop on its own desk, the whole time |
| Waits for me | Sits at the desk with a hand up |
| Works with the agent that called it | Both take their laptops to the meeting room and work side by side until the work together ends. Six fit at the table, the others work at their desks |
| Has nothing to do | Takes a break: coffee, the sofa, the terrace, the training bag, the trophies |

**The stage** ([plan.js](page/plan.js), [scene.js](page/scene.js)) looks like the arena of a platform fighting game: a rock that floats above the town, a tower with the elevator and the stairs, and platforms left and right of it. On even floors they touch the tower. On odd floors they hang further out, behind a bridge. Every office has a player's number and colour, and the agent's name tag shows the same. The number is the office, not a score. The big screen on the tower shows the real time. At night two beams light the sky. On a phone the name tags show only the numbers until I zoom in.

**The world around it** ([world.js](page/world.js)) is a small town in the style of a cosy life game: shops, two cliffs with a river, a ferris wheel, a train, and a city behind. It is all drawn by the program from simple shapes, with no pictures or characters from a real game. It follows my clock: morning, day, evening and night, with lamps and lit windows in the dark. It also follows the month: snow from December to February, blossom from March, green from June, orange leaves from September. The season is chosen when the page opens.

The agents in `site.json` are always there, also when the agent office has just restarted or is offline. The page says so then.

**Laptops.** A click on a laptop, or on "Look at the laptop" in an agent's profile, shows each command, file and search as it happens, with how long it took and whether it failed. The hook in [images/agent-office](../../../images/agent-office/README.md#-the-laptops) sends these lines straight to `POST /api/screen`, and hides passwords and keys first. The output of a command is never sent. A laptop keeps the last 60 lines for a day, in memory. Today only the Claude in the `claude-code` pod and its agents send them; for the others the laptop shows the steps that the office knows.

**Looks and names** are kept in the program's memory, and each browser has a copy. After a restart the browser gives them back. When two are different, the newest one wins. They are not the looks of the older office at `office.home.lan`.

---

## 🔌 What still needs me

The page works without these. Until then it says "Not measured", or leaves the part out.

**Addresses.** This repository is public, so they are in a Secret, `homepage-addresses`. It may already exist with OPNsense's address. To use their names instead of their addresses, follow [the admin pages](../consoles/README.md). To add the other two by address (Git Bash), then delete the pod once:

```bash
kubectl -n homepage patch secret homepage-addresses --type merge -p \
  '{"stringData":{"HOMEPAGE_VAR_PROXMOX_URL":"<address of Proxmox, with https://>","HOMEPAGE_VAR_TRUENAS_URL":"<address of TrueNAS, with https://>"}}'
```

**Media keys.** Sonarr, Radarr and Prowlarr show theirs under Settings, General. Jellyfin makes one under Dashboard, API Keys. In Windows PowerShell, so that the keys don't end up in the history. A key I leave empty is skipped:

```powershell
& {
  $data = @{}
  foreach ($app in "sonarr", "radarr", "prowlarr", "jellyfin") {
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

**The graphics card.** Once Prometheus reaches megatron, install the [small script](../../../proxmox/gpu/README.md) there. The models and the agents on the AI tab come from the security hub, with the AI key of [its README](../security/README.md#-set-it-up).

**VPS.** It needs [node_exporter](https://github.com/prometheus/node_exporter), listening only on an address that the cluster can reach and the internet can't, and a `ScrapeConfig` called `vps-node` in the `monitoring` namespace, made like `proxmox-node`. Its address stays out of Git too.

---

## 🔒 Security

- **No login, except for the Security tab.** Anyone on the lab network or tailnet can see the rest. It shows names of pods, alerts, agents, their steps and **the commands they run**, **what Jellyfin is playing and what is being downloaded**, which versions run, my roadmap's totals **and the names of its parts** (on the city's signs), and **this week's tasks** once Setlist has its key, and **every task of my roadmap**, by clicking the city's buildings.
- **The Setlist tab can change my tasks, without a login.** Anyone on the lab network or tailnet can tick or untick every task of my roadmap, take on one of the five ideas, and undo that. Setlist refuses everything else from this key, and I can undo each change in Setlist too.
- **Otherwise it only reads the lab.** What goes to the security hub is passed on, and the hub decides who may. Apart from my tasks and that, it takes two things. A look: from fixed lists, at most 1 KB, and only as JSON, so another website can't send one from my browser. And a line for a laptop, only with the agents' token. The page has no copy of that token: it asks the agent office whether the token is right.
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

The first tests the program against made-up services. The second lets up to 40 agents walk over the platforms for up to 20 minutes of office time, and checks that nobody gets stuck or walks through the air.

---

## 🧩 Design decisions

- **Eight ConfigMaps with server-side apply.** three.js is bigger than the 256 KB that the normal way can handle. A ConfigMap may hold 1 MiB, so the city is spread over four, which the pod sees as one folder.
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

- **The Updates tab changes nothing.** It only tells me. A tag that moves, such as Uptime Kuma's `2`, can't be compared.
- **GitHub allows 60 questions an hour** without a key, for the whole house. When they are used up, the page waits an hour and keeps the versions it knows.
- **Only the security agents are counted** on the AI tab. My own chats are not, but the graphs of the card include them.
- **Memory only.** After a restart the steps of agents who left are gone, and looks are back once a browser that knows them opens the page.
- **A big office is heavy.** With 40 agents it draws about 1.5 million triangles, plus the town around it. The page lowers its sharpness when the computer is too slow. Without WebGL the list and the profiles still work.
- **The pictures only move with a real graphics card.** Otherwise, or when the computer asks for less motion, or is too slow for it, the still picture stays. Nothing is drawn while the tab is hidden or scrolled far down.
- **The city is the heaviest picture.** It loads about 2 MB, only when I open the Setlist tab, and it stops when I leave it. A slow computer gets a simpler city, and in the end the still picture.
- **Setlist has no check.** It asks for a sign-in, so a check from here would only reach Cloudflare.
- **One copy.** If the pod restarts, the page is away for a few seconds.
