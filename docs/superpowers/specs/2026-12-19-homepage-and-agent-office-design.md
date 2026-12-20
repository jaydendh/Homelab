# A homepage for the lab, with a pixel office for my agents: design

Status: approach and outline approved 2026-12-19. The office has since become a 3D building: see [the 3D look design](2026-12-19-office-3d-look-design.md). This page is the history. Items marked *my call* were filled in by Claude.

## Intent

I want one page to open first: my services and whether they work, my machines, my dashboards and the links I use often. It should also show my Claude agents as pixel people in an office, and clicking one should show what it is doing.

## Goals

- `http://home.home.lan` has three tabs: **Home**, **Dashboards** and **Office**.
- **Home** shows every app with a live check, the three nodes with CPU, memory and disk, OPNsense as up or down, megatron as out of service, a few cluster numbers, and my links.
- **Dashboards** shows Grafana dashboards in the page, without logging in.
- **Office** shows one person per Claude Code session and one per helper, such as scout, builder, reviewer and tutor, from my PC and from the homelab pod. They type, read, think, rest, or raise a hand when they need me.
- It looks like a corporate office: everyone has their own office and walks around while working, to the file room, the meeting room, the coffee corner or a colleague.
- An agent that I add gets an office by itself, without a change to the office app. An agent that isn't working still has an office, with the lights off.
- Clicking a person shows their project, machine, current task and last steps.
- Everything is deployed by Argo CD from this repository.

## Non-goals

- Starting, stopping, talking to or creating agents from the office. It only shows them. For a new agent it writes the request, and I give that to Claude.
- History. The office shows now, and starts empty after a restart.
- Detailed numbers from Proxmox, TrueNAS, Jellyfin, OPNsense, Argo CD or Tailscale. Each needs a key that I create, so they come later, one at a time.
- Cloud sessions on claude.ai. They can't reach the lab. The Mac can be added later with the same steps as the PC.
- A login for the homepage. Like my other apps, it is only reachable from the lab network and the tailnet.

It would be a failure if the office slowed Claude down or stopped it from working, if a prompt, command or file content left the machine it was typed on, or if an address or key ended up in this public repository.

## Approaches considered

**The office**

| Approach | Trade-off |
|---|---|
| **Our own small app in the cluster (chosen)** | Shows agents from every machine and is always on. More to build and look after. |
| [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) on my PC | Ready-made and prettier, but it only receives events from the computer it runs on. No homelab agent, and gone when the PC is off. |
| Changing Pixel Agents to accept other machines | It also reads each session's files from the local disk, so it is a large change to a large project, repeated for every update. |

**How agents report (*my call*)**

| Approach | Trade-off |
|---|---|
| **A small Node script, run by Claude Code hooks in the background (chosen)** | Picks out a few safe fields before anything is sent, and never makes Claude wait. Node is already on the PC and in the pod. |
| Claude Code's built-in HTTP hooks | No script, but they send the whole event: full commands, file contents and prompts. They also make Claude wait for an answer. |

**How a new agent gets an office (*my call*)**

| Approach | Trade-off |
|---|---|
| **From the agent's own file on my PC (chosen)** | Claude Code already has one file per agent, with a name, a description and a color. The hook sends those few fields, so there is nothing to keep up to date twice. |
| A list in this repository | Every new agent would also need a pull request here. |
| A form in the office that creates the agent | The office would have to write files on my PC. Anyone on my network could then give Claude new instructions. |

**How the office is drawn (*my call*)**

| Approach | Trade-off |
|---|---|
| **Plain JavaScript on a canvas, with our own pixel art (chosen)** | No build step, no licences to track, small enough to read. |
| A game engine and a ready-made art pack | Nicer animation, but a build step, a large dependency and someone else's licence. |

## Part 1: the homepage

[Homepage](https://gethomepage.dev) `v2.10.0` in `kubernetes/apps/homepage/`, as plain manifests. The ApplicationSet picks the folder up by itself.

**Configuration.** One ConfigMap, mounted as a folder at `/app/config`. Homepage stops if any of its nine files is missing and the folder is read-only, so all nine are there, even the empty ones: `settings.yaml`, `services.yaml`, `bookmarks.yaml`, `widgets.yaml`, `kubernetes.yaml`, `docker.yaml`, `proxmox.yaml`, `custom.css` and `custom.js`. Mounting the folder instead of single files means a merged change appears by itself within a couple of minutes, without a restart. Logs go to the pod's output (`LOG_TARGETS=stdout`).

**Permissions.** Its own ServiceAccount may `get` and `list` pods and nodes, and read their metrics. Nothing else: no Secrets, no Ingresses. Automatic discovery is off, because anyone who can edit an Ingress could then change the homepage.

**Health checks.** Each app uses `siteMonitor` with its address inside the cluster. Homepage's own Kubernetes status only says that a pod is running, not that it answers.

**Megatron is out of service.** Megatron is the Proxmox host, and TrueNAS and Jellyfin run on it, so all three are down for now. They share one dimmed card, "Out of service: Proxmox, TrueNAS, Jellyfin", without a link or a check. Three red dots that I already know about would only hide a new problem (*my call*). When megatron is back, three normal entries replace the card. They are ready as comments in `services.yaml`.

**Addresses.** This repository is public, so OPNsense's address is not in it, and later neither are those of Proxmox, TrueNAS and Jellyfin. They go in a Secret called `homepage-addresses`, created by hand, and are filled in as `{{HOMEPAGE_VAR_OPNSENSE_URL}}` and so on. The Secret is optional, so the page still works before it exists. DNS names under `home.lan` are not an option: OPNsense turns the `*.home.lan` wildcard into a zone that rejects any other name inside it.

**Cluster numbers**, from Prometheus: nodes ready, pods with a problem, alerts firing, and the fullest disk.

**Links**, to start with: GitHub, the Homelab and k3s-mcp repositories, Claude, and the Tailscale admin page.

### Grafana

Grafana currently refuses to be shown inside another page and needs a login. Three changes in `kubernetes/monitoring/values.yaml`, applied with `helm upgrade`, because Argo CD doesn't manage this release:

1. An Ingress at `http://grafana.home.lan`.
2. `allow_embedding: true`.
3. Anonymous access as Viewer. Anyone on the lab network or tailnet can then see dashboards without a login, but can't change them. Prometheus, where the numbers come from, is already open on a node port without a login.

Two dashboards to start with: *Compute Resources / Cluster* and *Node Exporter / Nodes*.

**Alerts that never stop (*my call*).** Three alerts are always firing: `KubeSchedulerDown`, `KubeControllerManagerDown` and `KubeProxyDown`. k3s runs those parts inside its own process, and the chart looks for separate pods that don't exist here. The same upgrade turns those three checks off, along with their empty dashboards, or the homepage would never show zero alerts.

A fourth, `TargetDown`, is megatron. While it is out of service, the homepage's count skips exactly this one alert (job `scrapeConfig/monitoring/proxmox-node`), so the page can show zero. Prometheus keeps it, and any other `TargetDown` still counts. When megatron is back, the exception goes away again, and Prometheus needs its new address: it still looks on the old home network.

## Part 2: the agent office

```mermaid
flowchart LR
    PC["Claude Code on my PC"] -->|"hook script<br/>a few safe fields"| T["Traefik<br/>office.home.lan"]
    POD["Claude Code in the homelab pod"] -->|"hook script"| S["Service agent-office"]
    T --> S
    S --> A["Pod agent-office<br/>FastAPI, one copy"]
    A -->|"live updates"| B["Browser<br/>Office tab or office.home.lan"]
```

| Piece | Where |
|---|---|
| Server, page and tests | `images/agent-office/` |
| Hook script | `images/agent-office/hook/office-hook.mjs` |
| Manifests | `kubernetes/apps/agent-office/` |
| Image | `ghcr.io/jaydendh/agent-office:0.1.0`, public like the others |

### What an agent sends

The script reads Claude Code's event and sends only this:

| Field | Example | Comes from |
|---|---|---|
| `machine` | `pc`, `homelab` | The hook's own setting |
| `session`, `agent` | `3f9a…` | A hash of Claude's IDs. `agent` is empty for the main session |
| `role` | `builder` | The helper's type, or `claude` for the main session |
| `project` | `Homelab` | The name of the folder the session started in. For the desktop app's own `scratch-` folders, the folder it works in now |
| `event` | `PreToolUse` | The hook event's name |
| `tool` | `Bash` | The tool's name |
| `helper` | `reviewer` | The type of helper that an `Agent` call asks for |
| `detail` | `Run the tests` | See below |
| `task` | `Fix the login bug` | See below |
| `at` | `1797724800000` | The time, in milliseconds |

- **`detail`** is the short description Claude writes for a command, or a file's name without its folder, or a helper's description, or a skill's name. For any other tool it is empty. A command, file content, web address or search is never sent.
- **`task`** is the session's title if I gave it one, the opening sentence of Claude's task list, or a task's title. My prompts are never sent, so a session without any of these shows no task.
- Claude writes these texts itself, so the script cleans them first: web addresses, IP addresses, email addresses and long key-like strings are replaced, and of a full path only the last part stays. The name of a file Claude reads or edits is kept whole, because long names with a date look like a key. What remains is a short sentence in Claude's words. It can still hint at what I asked for, which is the point of the office, and anyone on my network can read it.
- Each text is cut at 120 characters, on one line. The other fields are cut at their limits too.
- The built-in web-fetch helper sends nothing. Claude Code doesn't announce when it starts or stops, so it would never leave. The person who asked for it already shows as reading.

**The team.** When a session starts and when I send a message, the script also sends the list of my agents: the files in `~/.claude/agents/` and its subfolders, oldest first, at most 40. Of each file it sends four fields from the top part, and nothing from the instructions below it:

| Field | Example | Comes from |
|---|---|---|
| `name` | `log-detective` | `name` |
| `about` | `Reads logs and explains what went wrong` | The first sentence of `description`, without a leading "Use this agent when the user", cleaned and cut at 120 characters |
| `color` | `cyan` | `color`: one of Claude Code's eight colors. The shirt |
| `hat` | `chef` | `hat`: my own extra field. Claude Code ignores fields it doesn't know |

The script always ends with success, prints nothing and gives up after two seconds. It runs with `async: true`, so Claude doesn't wait for it, even if the office is down. Two events can't run in the background: the goodbye when a session closes, because Claude would be gone before it was sent, and an interruption, because Claude Code doesn't offer it there. The goodbye may take one second at most, and I can already type while the other one runs.

### The server

Python 3.12 and FastAPI, like k3s-mcp. One copy, with everything in memory.

| Route | Who | What |
|---|---|---|
| `POST /api/events` | Agents, with a bearer token | Takes one event. Unknown fields, long texts and bodies over 4 KB are refused |
| `PUT /api/team` | Agents, with a bearer token | Replaces the list of agents of one machine. At most 16 KB |
| `GET /api/people` | Anyone on the network | Everyone in the office now, and the team of each machine |
| `GET /api/stream` | Anyone on the network | The same list again after every change (server-sent events) |
| `GET /healthz` | Kubernetes | `ok` |
| `GET /` | Browser | The office page |

**From events to people**

| Event | The person |
|---|---|
| Any event from someone new, except the ones that end something (`Stop`, `StopFailure`, `Interrupt`, `SubagentStop`, `SessionEnd`) | Walks in and sits down, then does what the event says |
| `SessionStart` | Rests, if new. Nothing changes for someone already there, because it also comes after Claude shortens a long conversation |
| `SubagentStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure` | Thinks |
| `PreToolUse` with Edit, Write or NotebookEdit | Types |
| `PreToolUse` with Read, Grep, Glob, WebFetch or WebSearch | Reads |
| `PreToolUse` with any other tool | Works at the screen |
| `PreToolUse` with AskUserQuestion or ExitPlanMode, `PermissionRequest`, or a `permission_prompt` notification | Raises a hand |
| `Stop`, `StopFailure` (an error ended the turn) | Rests |
| `Interrupt` (I pressed Esc) | Rests. Helpers of that session who raised a hand take it down |
| `SubagentStop`, `SessionEnd` | Walks out. A session that ends takes its helpers along |

- Background hooks can arrive out of order. An event older than the last one from that person is kept in their steps but doesn't change what they are doing.
- Someone who has left stays gone: a late event from before they left is ignored. A helper that finished only comes back when Claude starts it again. Someone who left because they were quiet for too long comes back with their next event.
- A helper's own events don't say what it was asked to do. The server pairs each `Agent` call's description with a helper of that type in the same session, whichever of the two arrives first, if they are at most 10 seconds apart. Otherwise the helper shows no task, which is better than the wrong one.
- A task stays until a new one replaces it.
- A `permission_prompt` notification doesn't say who it is about, so it is ignored when someone in that session already has a hand up.
- A person with no events leaves by themself: a helper after 30 minutes, a session after 2 hours. Claude can be closed without saying goodbye. Someone with a raised hand stays for 12 hours, because I may be away.
- At most 60 people. The one who was quiet longest leaves first.
- Each person keeps their last 8 steps.
- The team stays until that machine sends a new list. After a restart it is back with my next message.

**The token** is random and shared by my machines. It only allows sending events and the list of agents. I create it with a command that never shows it. The server reads it from a Secret, the pod from a copy of that Secret, and the PC from a file in my user folder.

### The page

The look is the preview I approved: a floor per machine, with an elevator, corridors, and offices with a name sign, a desk and a window, shelf or picture.

**Offices.** My PC's floor always has two offices for sessions, and the other floors have one. Then comes one office for every agent in the team, in the order of the list. A further session, a helper of another type, and a second helper of the same type at the same time (`builder 2`) get an office at the end while they are there. Nobody changes offices while they are in. An office with nobody in it is dark. Clicking it shows the agent's job and how to call them in.

**Shared rooms.** On my PC's floor: a file room, a meeting room, a coffee corner, and my own desk. On the homelab floor: a server room and a coffee corner. On any other machine's floor: a coffee corner.

| The person | Goes to |
|---|---|
| Types, works | Their own desk. On the homelab floor, work is done in the server room |
| Reads | The file room, and back to their desk with a folder |
| Thinks for more than 5 seconds | The whiteboard in the meeting room |
| Raises a hand | My desk, at once |
| Rests | The coffee corner. Only sessions do this, because a helper that is done goes home |
| Asked a helper for something, and the helper has come in | The helper's office, with a paper, and back |
| A helper that is done | The office of the session that asked, with the report, and then home by the elevator. The lights go off |

- The card, the color on the name sign and the buttons show the real state at once. The walking follows behind it.
- Most tools take only milliseconds. So that I can see them, the person keeps doing for 5 seconds what they did last, unless something new happens.
- A trip is the way there, the stay and the way back. A person starts at most one every 20 seconds, so that nobody runs back and forth, and stays at least 4 seconds. Arriving, going home and raising a hand don't wait for that. Someone with a raised hand goes to my desk at once, also in the middle of another walk.
- If the session is gone or its office already has a visitor, the helper goes straight home. Whoever isn't out after 40 seconds is gone at once.
- When a room is full or the floor doesn't have it, the person stays at their desk. With a raised hand and no room for it, they stand in their own doorway.

**Looks.** The shirt is the agent's `color`, and the `hat` is one of: none, cap, helmet, glasses, graduation, beanie, headphones, crown, chef, bow. Without them, scout is blue with a cap, builder orange with a helmet, reviewer purple with dark glasses, tutor green with a graduation hat, the main session is terracotta, and anyone else gets a color and a hat that follow from the name. Hair and skin follow from the name too, so the same agent always looks the same. For sessions they follow from the session, so two sessions look different.

**Adding an agent.** There is an empty office with a plus, and a button. They open a form: name, job, whether the agent may only look or also change things, model, shirt and hat. The form writes a request that I copy and give to Claude, which creates the file. The new agent has an office after my next message. The form sends nothing anywhere.

Clicking a person opens a card with their job, project, machine, what they are doing and where, the task, and the last steps with times. Under the office, everyone is listed as a button, so it also works with a keyboard and on a phone, where the card opens at the bottom of the screen. An empty office says so. If the connection drops, the page says it is reconnecting instead of showing old news as current. With "reduce motion" turned on, people are simply in the right room, without walking.

Texts from agents are only ever placed on the page as plain text, never as HTML.

### Changes to Claude's settings

- **PC:** a `hooks` block in `~/.claude/settings.json`, next to the settings already there, and the script in `~/.claude/agent-office/`. It applies to every project. The `claude` in my terminal is version 2.1.42, which doesn't know this kind of hook and would fail on every event, so it is updated first.
- **Homelab pod:** one more file in the `claude-code-settings` ConfigMap, the script in a second ConfigMap, and the token as a read-only file. The pod restarts once, which ends the open homelab chat.

## Security

| Risk | What limits it |
|---|---|
| Anyone on the lab network can see the office and the homepage | Same as my other apps. Only project names, file names, short descriptions, and the names and one-sentence jobs of my agents are sent |
| A fake agent in the office | Needs the token, and could only draw a person |
| A harmful text from an agent | Shown as plain text, cut at 120 characters |
| The office pod is taken over | Runs as a normal user with a read-only filesystem, no Kubernetes permissions and no ServiceAccount token |

## Known limits

- After I approve something, the hand stays up until that tool finishes. Claude Code has no event for the approval itself.
- The built-in web-fetch helper has no person of its own.
- The homelab pod has Claude Code 2.1.332, and `Interrupt` needs 2.1.335. Until its image is updated, someone I interrupt there stays busy until the next message, or until they leave by themself. After Esc at a permission prompt, that is a raised hand for up to 12 hours.
- Two helpers of the same type started at the same moment could swap descriptions.
- Agents work faster than people walk. The card is always right; the walking shows roughly what happened.
- Agents that belong to one project (`.claude/agents/` in that project) and the built-in ones have an office only while they work.

## Order of work

1. The homepage with the Home tab, then Grafana and the Dashboards tab. Useful on its own.
2. The office app, then the PC, then the homelab pod, and last the Office tab.
