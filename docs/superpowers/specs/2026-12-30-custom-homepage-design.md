# My own homepage, with a 3D office that grows: design

Status: approved 2026-12-30 ("Build it"), from a clickable mock-up. Items marked *my call* are details the mock-up did not settle.

It replaces the gethomepage.dev page in `kubernetes/apps/homepage/`, at the same address.

## Intent

One modern page for the lab that shows how it is doing, leads to every service, and shows my agents at work. More agents are coming, so the office has to grow by itself.

## Goals

- **Overview:** what needs a look, the three places things run (k3s, VPS, Proxmox), the office, media, the roadmap and the latest changes. Further down, links to all services, grouped by what they do.
- **Dashboard:** fine graphs, down to each processor core, disk, pod and container, from 15 minutes to a week (*asked for after the first version*).
- **Agent office:** a 3D building seen from the front. Each agent has an office and walks around. An agent that works alone is at the laptop on its desk. Agents that work together take their laptops to the meeting room. A click on a laptop shows the commands as they run. A click on an agent shows what an agent does and has done. Looks and names can be changed.
- **Growth:** an agent that reports to the agent office gets an office here without a change to this repository. Four offices a floor, up to 40 agents.
- **Only real numbers.** What is not measured says so.

## Non-goals

- A login. Like my other apps, it is only reachable from the lab network and the tailnet.
- Changing anything in the lab. The page only reads.
- Replacing Grafana. The Dashboard links to it.

It would be a failure if a sample number stayed on the page, if an address or a key ended up in this public repository or in the page's files, if the whole repository were copied to a node, or if one service being down broke the page.

## Constraints

- The Homelab repository is never saved on a node's disk. Only this page's files reach the cluster, as ConfigMaps.
- Argo CD deploys it from `main`, without pruning.
- Links use `http://<app>.home.lan` until the lab certificate and DNS work, then `https://<app>.lab.crimsonbadger.org`: one setting.

## Approaches considered

| How | Trade-off |
|---|---|
| **A small Python program and plain page files, in ConfigMaps (chosen)** | Same pattern as the [roadmap dashboard](2026-12-20-progress-dashboard-design.md). No image to build and push. The files must fit in ConfigMaps. |
| My own container image | No size limit, but I must build and push it for every change. |
| Restyle gethomepage.dev (pull request 26) | Least code, but it can't do the canvas, the charts or the office. |

## How it works

`homepage.py` asks the lab in the background and keeps the last answers in memory. The browser only talks to `homepage.py`.

| Part | Asked from | Every |
|---|---|---|
| Machines, cluster health | Prometheus | 15 s |
| Graphs | Prometheus, only while somebody looks | 15 s or 60 s, one shared answer |
| Laptops | The agents' hook sends each line to the page | At once |
| Up or down | Each service's address inside the cluster | 30 s |
| Agents | The agent office, `/api/people` | 3 s |
| Roadmap | The roadmap program, `/dashboard.json` | 60 s |
| Latest changes | GitHub's public list of commits, no key | 15 min |
| Media | Sonarr, Radarr and Jellyfin, with keys from an optional Secret | 60 s |

Every part stands alone: one that fails is `null` with a reason, and the others stay.

### Agents

- One office per agent name on a machine. Several chats of one agent share an office; it shows the busiest one.
- Offices come from what the agent office reports, plus the agents listed in `site.json`, so the building is not empty when the agent office has just restarted or is offline (*my call*). A listed agent that never reported says "No news yet".
- What an agent "is doing" and "has done" is always the agent office's own text. Where it stands is for show: at the desk when it works, hand up when it waits for me, on a break when it has nothing to do.
- A helper and the agent that called it work side by side in the meeting room as long as both work. The first words are the real task.
- The laptops' lines go straight to the homepage, not through the agent office, so the office's image does not change. Passwords and keys are hidden by the hook, before anything is sent (*my call*).
- Steps are remembered by the program after an agent leaves, until the pod restarts.
- Looks and names are kept in the program's memory and in each browser. A browser gives them back after a restart, and the newest change wins. So there is no volume that would tie the page to one node (*my call*).

### The look

Dark and cinematic, after four studio websites I like: a full picture behind each tab, one very large title, small text, and thin lines instead of boxes. The picture goes almost black once the numbers scroll over it, so they stay easy to read. The pictures are drawn by our own programs, not taken from those websites, and the pages still work without them. On a computer with a real graphics card each picture moves slowly: rings, clouds, water, the disc of the black hole. It stays still when somebody prefers less motion.

### Media, Updates and AI

I asked for these three tabs later on the same day.

- **Media** asks Jellyfin, Sonarr, Radarr and Prowlarr only while the tab is open. One silent app doesn't hide the others. A poster is only fetched when it is on the tab.
- **Updates** compares and explains, and changes nothing. The page has no login, so it must not be able to start a pull request. The button copies a request for the homelab chat instead, and I merge (*my call*).
- **AI** takes the card's numbers from a script on megatron, and the models and agents from the security hub, which already has the key. The hub gives this page names and numbers, never words of a chat (*my call*).

### Not measured yet

- **VPS:** no metrics reach Prometheus. The page reads the job `scrapeConfig/monitoring/vps-node` once it exists.
- **Proxmox:** the job `scrapeConfig/monitoring/proxmox-node` needs megatron's present address.
- **Media:** the four keys.
- **Graphics card:** the script in `proxmox/gpu`, after megatron's address is right.

## Security

- The page has no login, so nothing secret is in its answers. Keys are read from a mounted Secret and only sent to the service they belong to.
- All text from outside is escaped. The policy allows no inline script and no connection but to the program.
- It takes a look (checked against fixed choices, at most 1 KB, JSON only, so another website can't send one) and a laptop's line (only with the agents' token, which the agent office checks).
- User 1000, read-only root, no capabilities, no Kubernetes token.

## Testing

Unit tests for the program against fake services, tests of the office's people and floors without a browser, a browser check at desktop and phone width, and a real start in a container with the manifests' limits.
