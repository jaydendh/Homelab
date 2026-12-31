# 💻 Code

> VS Code in the browser and a coding agent that writes small tools with my local AI model, in an LXC container on Proxmox. The container has a hard memory limit of its own, so a hungry build can't hurt the other guests.

This is a guest on the [Proxmox host](../README.md), part of my [Homelab](../../README.md). The design is in [the spec](../../docs/superpowers/specs/2026-12-30-code-workspace-design.md).

---

## 📌 Overview

| | |
|---|---|
| **Runs as** | LXC container `code` (ID `104`) on `megatron`, unprivileged, nesting on |
| **System** | Ubuntu 24.04 |
| **Resources** | 4 cores, 8 GB of memory, 1 GB of swap, 60 GB on the NVMe storage `nvme-vm`, starts at boot after `ai` (order 4). No GPU |
| **Editor** | code-server `4.151.0`, port `8080`, with a password |
| **Agent** | OpenCode `1.19.6`, with the agents `builder` (writes) and `reviewer` (only reads) |
| **Tools** | Node.js `24.24.0`, uv `0.14.0` (for Python), git, a compiler, ripgrep |
| **Model** | `gemma4:26b` through the chat page's `/ollama/v1` (see [ai](../ai/README.md)) |
| **Address** | `https://code.lab.crimsonbadger.org`, set up in [kubernetes/apps/code](../../kubernetes/apps/code/README.md) |
| **Set up by** | [setup.sh](setup.sh), which I run once on `megatron`. Nothing here is deployed by Argo CD |

| File | Job |
|---|---|
| [setup.sh](setup.sh) | Makes the container and installs everything. Also `set-password`, `set-ai-key`, `set-office-token` and `check` |
| [files/gate.mjs](files/gate.mjs) | The gate: holds the keys and passes on only model requests and office events |
| [files/opencode.json](files/opencode.json) | OpenCode's settings: the model and the two agents. Goes to `/etc/opencode`, owned by root |
| [files/office.js](files/office.js) | OpenCode plugin that shows the agents in the [agent office](../../kubernetes/apps/agent-office/README.md) |
| [files/code-server.service](files/code-server.service), [files/code-gate.service](files/code-gate.service) | The two systemd units |
| [files/nftables.conf](files/nftables.conf) | The firewall, by user |
| [tests/](tests) | Tests for the gate, the plugin and `setup.sh` (with fake Proxmox commands). Not copied into the container |

---

## 🧱 How It Works

```mermaid
flowchart LR
    ME["My browser"] -->|"password"| T["Traefik"]
    T -->|"port 8080"| C["code-server<br/>user coder"]
    C --- A["OpenCode<br/>user coder"]
    A -->|"127.0.0.1:7070"| G["Gate<br/>user gate"]
    G -->|"adds the key"| W["Chat page<br/>Open WebUI"]
    W --> O["Ollama<br/>gemma4:26b"]
    G -->|"adds the token"| OF["Agent office"]
    A -->|"downloads, git"| NET["Internet<br/>ports 443 and 22"]
```

Two users make the walls. **`coder`** runs the editor, its terminal and the agents. It has no sudo and no password. **`gate`** runs the gate, a small Node.js program on `127.0.0.1:7070`. The gate holds the Open WebUI key and the office token in `/etc/code-gate`, which only `gate` can read. The agents use the model and the office through the gate, and never see either secret.

The gate knows four routes and nothing else (everything else is a `404`): `POST /ollama/v1/chat/completions` and `GET /ollama/v1/models` to the chat page, and `POST /office/api/events` and `PUT /office/api/team` to the office. Paths must match exactly. It drops the client's own login and cookies, only passes on a few headers, does not follow redirects, never logs more than the method, the route and the status, and reads its keys from the files at each request, so a new key needs no restart. Model answers stream through it with no total time limit (a long answer is fine) but a long idle limit of 15 minutes. Office calls have a 2 second limit, and the gate forces the machine name `code`. More routes (for private GitHub repositories, see [the design](../../docs/superpowers/specs/2026-12-30-private-repos-design.md)) come later.

### What it can and can't reach

| User | Can reach | Can't reach |
|---|---|---|
| **`coder`** (editor, terminal, agents) | The gate on `127.0.0.1:7070`. Name lookups, through the local resolver only. The internet on TCP 443 and 22, **public IPv4 addresses only**. Its own servers on loopback (ports 1024 and up) | Every private, shared (`100.64.0.0/10`), link-local and multicast IPv4 address, and **all IPv6** except loopback: not Proxmox, not OPNsense, not the cluster, not the chat page directly, no DNS server of its own choice. The key files |
| **`gate`** | Name lookups and TCP 80, 443 and 8080 (the chat page and the office are in the lab, behind Traefik, or at a plain http address, see `set-addresses`) | Everything else |
| **root, `_apt`, the resolver** | What updates need: names, TCP 80 and 443 | Everything else |
| **Anybody, from outside** | TCP 8080 (the editor), ping, and DHCP answers | Everything else. There is no SSH server |

The rules are in [files/nftables.conf](files/nftables.conf) (IPv4 and IPv6), by user with `meta skuid`. IPv6 is refused for `coder` altogether, so no IPv6 range, tunnel or mapped address can get round the IPv4 list. They load at boot **before** the network services and before the editor and the gate start (both units need `nftables.service`). Blocked connections are rejected, so a tool fails at once instead of hanging.

How I decided what `coder` may reach on loopback: nothing listens there except the gate (port 7070), the resolver (port 53) and the servers `coder` starts itself (the editor on 8080, a dev server). A firewall rule can't see who owns the *listening* side, so the rule is by port: 7070 and the resolver are named, and ports 1024 and up are `coder`'s own space. A new system service that listens on loopback must use a port below 1024 or get its own line in the file.

---

## 🔧 Set It Up

Do this once. The first time, `setup.sh` checks everything before it changes anything, shows its plan and asks.

### 1. A key for the local model

OpenCode talks to the model through the chat page ([Open WebUI](../ai/README.md) 0.14.3), which needs an API key. (Ollama itself has no login and stays on `127.0.0.1`.)

1. As the admin: *Admin Panel > Settings > Authentication*, turn **API Keys** on.
2. Use a **normal, non-admin account**, not the admin's. The key should only be worth as much as a normal account.
3. That account must be allowed to use the model: as admin, make the model public or share it with that account (or its group). The account also needs the permission to use API keys: in *Admin Panel > Users > Groups* (the default permissions), the **API Keys** switch for normal users is **off by default**, and it only shows after the global switch in step 1 is on. Without that permission, step 4 shows no API keys section.
4. Signed in as that account: *Settings > Account > API keys*, make a key and keep it in your clipboard.

You can also leave the key for later: the script accepts an empty key and `setup.sh set-ai-key` adds it afterwards.

### 2. The context size, in the `ai` container

Nothing has to be done here. On the 24 GB card Ollama gives `gemma4:26b` a context of **32768** tokens by default, and `ollama ps` shows `100% GPU` with about 19.7 GB used in total. [files/opencode.json](files/opencode.json) tells OpenCode 32000, a little less, and that works.

Raising it is optional. Ollama suggests 64,000 for coding agents, but a bigger context needs more of the card's memory, and the card is shared with Jellyfin. To try it, in the `ai` container on megatron:

```bash
pct enter 103
systemctl edit ollama
```

Put this in the override, save, and then restart:

```ini
[Service]
Environment="OLLAMA_CONTEXT_LENGTH=64000"
```

```bash
systemctl restart ollama
```

While the agent is working, run `ollama ps`. It must still say `100% GPU` and the new `CONTEXT`. Only then raise `limit.context` in [files/opencode.json](files/opencode.json) to the same number (a little less is fine) and run `bash setup.sh update-files`. If part of the model moves to the CPU, go back: a model on the CPU is far too slow for an agent.

### 3. Get the folder onto megatron

`setup.sh` finds the folder `files/` next to itself, so it needs the whole folder `proxmox/code`. The repository is public. After the pull request is merged, in megatron's shell (use `main`; before the merge, use the branch name from the pull request, and the folder it unpacks into is named after the branch):

```bash
mkdir -p /root/code-setup && cd /root/code-setup
curl -fsSL https://github.com/jaydendh/Homelab/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 Homelab-main/proxmox/code
```

Or with git: `git clone --depth 1 https://github.com/jaydendh/Homelab.git /root/Homelab`, and use `/root/Homelab/proxmox/code`.

The script runs as root on the host, so read it first (`less proxmox/code/setup.sh`). Every download it makes inside the container is checked against a hash that is written in the script.

### 4. Copy the office token

The gate needs the agent office's token, and the token is never shown on a screen. Follow [the code machine in the office README](../../kubernetes/apps/agent-office/README.md#-the-code-machine): on my PC, one command puts it in the clipboard. Skipping this is fine for now: the agents just stay out of the office until `setup.sh set-office-token` is run.

### 5. Run it

```bash
cd /root/code-setup/proxmox/code
bash setup.sh
```

Settings have defaults (ID `104`, name `code`, 4 cores, 8192 MB, 1024 MB swap, 60 GB, storage `nvme-vm`, bridge `vmbr0` with DHCP, start at boot, order 4) and can be changed with the environment or flags, for example `MEMORY=6144 bash setup.sh` or `bash setup.sh --ctid 110 --disk 40`. `bash setup.sh --help` lists them.

What it does, in order:

1. **Checks, before anything changes:** this is a Proxmox host; the ID and the name are not used by any guest (it **never touches an existing guest**); the storage exists and has room; `MemAvailable` on the host is at least the container's memory plus 2 GB (otherwise it stops and says what is free); the Ubuntu template is there (if not, it downloads it with `pveam`, but only after your yes).
2. **Shows the plan and asks yes or no.** Anything but `yes` stops with nothing changed.
3. **Asks, with hidden input:** the editor password (twice, at least 12 characters), the Open WebUI key (may be empty) and the office token (may be empty). They go into the container through standard input. They are never in an argument, never printed and never in a file on the host.
4. Makes and starts the container, then installs the packages, makes the users, downloads and **checks** Node.js, code-server, OpenCode and uv, puts the files in place, loads the firewall and starts the services.
5. **Warms up OpenCode as `coder`.** OpenCode installs its plugin kit and the model connector from npm the first time it runs, which takes **several minutes on a slow link** and looks like a hang. The script does it once, through the firewall and the gate. With a key set the question goes to the model and ends by itself (limit 15 minutes). Without a key the gate answers `503` and OpenCode keeps retrying, so the limit is 5 minutes and the result is judged by what was installed. If it does not finish, the script shows OpenCode's last lines, says so and goes on: the first use will do it.
6. **Runs the checks** and prints each as PASS or FAIL: the three services are active, `/healthz` answers, there is no SSH server, `coder` has no sudo, `coder` can't read the secrets, `coder` finds `opencode`, `node` and `uv` as in the editor's terminal, `/etc/resolv.conf` points at the local resolver and `coder` can look up a name, a private IPv4 address and any IPv6 address is refused at once, the internet on 443 works, the gate answers (and says `404` to what it doesn't know).
7. Prints the next steps, with the container's address on the screen only.

**If a step fails**, it says which one, and that the half-made container is not removed. It prints the command to remove it (`pct stop 104; pct destroy 104 --purge`), but never runs it. Remove it, fix the cause and run again.

### 6. The address and the reservation

1. In OPNsense, give the container a **DHCP reservation**, so its address never changes (the EndpointSlice holds it).
2. Make the EndpointSlice `code-megatron` with that address: [kubernetes/apps/code](../../kubernetes/apps/code/README.md).
3. Open `https://code.lab.crimsonbadger.org` (or `http://code.home.lan`, which is the name that resolves while the lab names are not finished) and sign in with the password. Over plain `http` the password crosses the lab network unencrypted, and some editor features, such as the clipboard, may not work.

**The lab's `https` names must work first.** `*.lab.crimsonbadger.org` needs a record in the lab's DNS and a certificate from Traefik that browsers and the container trust. Until both are there, the page opens by `code.home.lan` only, and the gate can't reach the chat page and the office by their `https` names: the two checks about that fail until you run `set-addresses` (see below). On a container made by an earlier version of this folder, run `bash setup.sh update-files` **before** `set-addresses`: it brings the firewall rules and the unit that `set-addresses` needs.

After `pct reboot 104`, the container and the page should come back by themselves. Try it once.

---

## 🚀 Use It

1. Open the page and sign in with the password. The editor opens the folder `/home/coder/projects`. Make a folder for each project in it.
2. Open the terminal (*Terminal > New Terminal*), go to the project folder and run `opencode`. It starts as `builder` on `lab/gemma4:26b`. It **asks before it runs a command** or fetches a web page. The setup already did the first-start install of the model connector (see step 5 of the script above). If it said it did not finish, the first start does it now, and **looks stuck for a few minutes**: that is the install, not a hang.
3. `builder` can ask `reviewer` to look at the work (`Use the reviewer subagent to review my changes`).
4. Node.js (`node`, `npm`, `npx`) and Python (`uv`, `uvx`) are in the `PATH`. For Python: `uv run script.py`, or `uv init` and `uv add`.
5. The agents show up in the [agent office](../../kubernetes/apps/agent-office/README.md) on the floor `code`.

**`opencode run` has a limit for now.** `opencode run "..."` has nobody to answer questions, so everything set to `ask` (running commands, fetching pages, editing OpenCode's own settings or agent files) is refused. It can only read and edit project files, it can't run tests, and it still exits with code 0 when something was refused, so **exit code 0 does not mean success**: read what it says. An unattended agent with a short list of allowed commands, for running on a schedule, is a later step.

### Add an agent

An agent is one Markdown file. Put it in `~/.config/opencode/agents/<name>.md` (for all projects) or `.opencode/agents/<name>.md` (one project). The top part has a `description` and a `mode` (`primary` or `subagent`), and the text below it is the agent's instructions. The AI can write these files itself: ask `builder` to make an agent for a job and show you the file first. They live in the home folder, not in Git. The two agents in [files/opencode.json](files/opencode.json) are the ones that are always there. The format of these files differs between OpenCode versions, so check the [OpenCode docs](https://opencode.ai/docs/agents/) and try an agent before you rely on it. Agents added this way show up in the office too, with their name and the first sentence of their description.

### Put new files in an existing container

When this folder changes (a new gate, a new firewall file, a new unit), or after an earlier version of `setup.sh` made the container:

```bash
bash setup.sh update-files
```

It works on a container with the script's marker, and asks for no secret and leaves all three alone. It pushes the files again, repeats the resolver step, checks the firewall file with `nft -c` **before** it loads it, reloads the units, restarts the firewall, the gate and the editor (the open editor page reconnects), and runs the checks. It leaves the secrets and `/etc/code-gate.env` alone. It does not install programs or run the warm-up: for a new version, see Update It.

### Where the gate finds the chat page and the office

By default the gate uses `https://ai.lab.crimsonbadger.org` and `https://office.lab.crimsonbadger.org`. That needs the lab's DNS to know those names and Traefik to serve a certificate the container trusts. Until both work, point the gate at other addresses. They are not secret, so they are arguments:

```bash
bash setup.sh set-addresses --ai-url http://<address of the ai container>:8080 --office-url http://office.home.lan
```

It accepts only `http://` or `https://`, a host name or address and an optional port, with no path and no user part. An option you leave out keeps its present value. It writes `/etc/code-gate.env` (root, mode 0644) in one step, restarts the gate and runs the checks. `update-files` and `check` never touch that file.

- **The chat page.** `http://<address of the ai container>:8080` is fine: both containers are on the same bridge on `megatron`, so the key goes over the bridge and does not leave the host.
- **The office.** `http://office.home.lan` works, but the token then crosses the lab network **unencrypted**. It only allows sending events and the team list (see the [office README](../../kubernetes/apps/agent-office/README.md)), so that is the whole damage if someone reads it.
- **Going back.** When DNS and the certificate work, run `set-addresses` again with the `https://` names, or delete `/etc/code-gate.env` in the container and restart `code-gate`. The built-in defaults then apply.

The address must use port 80, 443 or 8080 (or none): those are the ports the gate's firewall allows, and `set-addresses` refuses any other. On a container made by an earlier version of this folder, run `bash setup.sh update-files` first. `coder` gets no new port. The checks have two lines that tell you when the gate can't reach either page (they need no key), with a hint to run `set-addresses`.

### Change a secret

From the folder with `setup.sh`, on megatron, each with a hidden prompt:

```bash
bash setup.sh set-password        # the editor restarts, and the open page asks again
bash setup.sh set-ai-key          # the gate reads it at the next request
bash setup.sh set-office-token
bash setup.sh check               # the PASS/FAIL list again
```

They work on an existing container that carries the script's marker (`/etc/code-workspace`) and refuse any other. To remove a key, delete its file: `pct exec 104 -- rm /etc/code-gate/openwebui-key`. Without it, the gate answers `503` with a clear message.

---

## 🔐 Limits and Honest Notes

- **`coder` can read the editor's password.** Its own programs run under the editor, so the password is in their environment. Use a password you use nowhere else.
- **OpenCode's asking is a convenience, not a wall.** It asks before commands, web pages and edits of its own settings. A command I approve can still change files, and a new agent file can set its own permissions. The settings are in `/etc/opencode`, owned by root (OpenCode's managed settings folder), so a project's own file can't turn the questions off. **The walls are the users, the firewall and the container.** `reviewer` is offered only read tools.
- **The gate holds the secrets, but the agents can use them.** An agent can send model requests and office events, as `coder`, through the gate. That is the point. What it can't do is take the key away.
- **No sudo, no cluster login, no GitHub login.** Private repositories come through the gate later.
- **The model's coding quality is only lightly tested.** Two small tasks went well (below), and I found one gap in the first by reading the code. Its `reviewer` mostly described the code, so read what the agents write. If `gemma4:26b` is too weak, try another model that fits the card.
- **No backup of the container yet.** The projects are in `/home/coder/projects`. Push what matters somewhere safe.
- **What is proven, and what is not.** The script has run for real on `megatron` (Proxmox VE 9.2.2): the container was made, and the checks passed (14 of 14 at the first run). Then `update-files` and a reboot (`pct reboot 104`) each ran with 19 of 19 checks passing, `set-addresses` with 21 of 21, and `update-files` with the firewall file checked under a temporary name with 22 of 22. That proves `pct create`, `pct push` and the stdin secrets, the packages and downloads, the users, the firewall with `meta skuid` in an unprivileged container, both units with their hardening, the gate and the editor answering, and that the container, the firewall before the services and `/etc/resolv.conf` survive a restart. **The real model works through the gate:** `gemma4:26b` wrote a duplicate-file finder with passing tests in 73 seconds, then fixed a problem it was told about and called the `reviewer` subagent. **Not proven yet:** the agents showing up in the real agent office; the warm-up as corrected in this version (the first real run could not find `opencode` because `pct exec` has a short PATH); and the lab names `*.lab.crimsonbadger.org` themselves (they did not resolve in the lab's DNS and Traefik served a self-signed certificate when this was tried, so the gate can't use the defaults yet). The rest was tested only against fake commands and fake servers on another machine.
- **The hardening options of the units can still differ between hosts.** If a unit fails with status `226/NAMESPACE` or `218/CAPABILITIES`, see Troubleshooting.
- **The Open WebUI key sits in a file on the container's disk**, so a backup of the container holds it.

### OpenCode's settings

[files/opencode.json](files/opencode.json) is in the form that works with OpenCode 1.19.6 (`provider` and `npm`). The newer form in the online docs (`providers`, `agents` with a list of permissions) fails with this version. The plugin is loaded through `plugin`, not from a folder named `plugin`, because OpenCode would try to install packages into that folder. `builder` has its own copy of the permissions, because an agent file in a project would otherwise replace them. The `apiKey` in the file is only a placeholder: the gate adds the real key.

---

## 🔄 Update It

Nothing updates itself (`autoupdate` is off in OpenCode, and the editor's update check is off). The versions and their hashes are at the top of [setup.sh](setup.sh). `setup.sh update-files` puts changed files of this folder in the container, but it does not install programs. To update a program, change the version and the hash in the script, then in the container (`pct enter 104`, as root) repeat that download step by hand: download the file, **check the hash first**, then install it.

- **OpenCode:** `npm view opencode-linux-x64@<version> dist.integrity` prints `sha512-<base64>`. Turn the base64 part into hex for `sha512sum -c`: `echo '<base64>' | base64 -d | od -An -v -tx1 | tr -d ' \n'`.
- **uv:** the `.sha256` file next to the download on the [uv releases page](https://github.com/astral-sh/uv/releases).
- **Node.js:** `SHASUMS256.txt` next to the download on nodejs.org.
- **code-server:** GitHub shows a SHA-256 for each file of a release. Do `sha256sum` on your download too, and compare.

After an OpenCode update, check that [files/opencode.json](files/opencode.json) still works (see above) before you merge: run it against a fake model in a scratch folder, and look at `opencode agent list`. The gate, the plugin, the units and the firewall file change through a pull request, and then `bash setup.sh update-files`.

---

## 🩺 Troubleshooting

Start with `bash setup.sh check`.

| What you see | What it means and what to do |
|---|---|
| The page doesn't open, `503` from Traefik | The EndpointSlice `code-megatron` is missing or has the wrong address (see [kubernetes/apps/code](../../kubernetes/apps/code/README.md)) |
| The page doesn't open, `502` or a time-out | The container is down (`pct status 104`), or the editor is: `pct exec 104 -- journalctl -u code-server -n 50` |
| The password doesn't work | `bash setup.sh set-password` |
| OpenCode says `503` from the gate | The gate has no key yet: `bash setup.sh set-ai-key` |
| The checks say the gate can't reach the chat page or the office (`000`) | The lab names don't resolve or the certificate isn't trusted: use `bash setup.sh set-addresses` (see above) |
| OpenCode: `401` or `403` | The key is wrong, API keys are off in Open WebUI, the account has no API Keys permission, or the model isn't shared with the account (step 1) |
| OpenCode: `502` from the gate | The gate can't reach the chat page: check `ai`, its EndpointSlice, and `journalctl -u code-gate` |
| The agent is very slow, or forgets what it did | `ollama ps` shows less than `100% GPU`, or a context smaller than `limit.context` in `opencode.json` (step 2) |
| The agents are not in the office | `bash setup.sh set-office-token`. The office must be up too |
| A name lookup fails for `coder` | `coder` may only ask the local resolver at `127.0.0.53`. `cat /etc/resolv.conf` in the container must say `nameserver 127.0.0.53` (the script makes it so and creates `/etc/.pve-ignore.resolv.conf`, which tells Proxmox not to rewrite the file at each start. If it is wrong anyway, run `bash setup.sh update-files`) |
| A tool can't reach a lab address | By design. Private addresses are refused for `coder` |
| `code-gate` fails with `226/NAMESPACE` | The container doesn't allow a mount option. In `/etc/systemd/system/code-gate.service` remove `ProtectSystem`, `PrivateTmp`, `PrivateDevices` and `ProtectHome`, one at a time, `systemctl daemon-reload`, restart, and tell me which one it was, so the file is fixed |
| `code-gate` fails with `218/CAPABILITIES` | Remove `CapabilityBoundingSet=` and `AmbientCapabilities=` from the unit, then as above |
| A unit fails with `203/EXEC` | The program is not where the unit says (`/usr/local/bin/node`, `/usr/bin/code-server`). Check the install step's output |
| `opencode`, `node` or `uv`: not found | A shell started by `pct exec` has a short PATH without `/usr/local/bin`. Use the editor's terminal, or `runuser -l coder`, or set `PATH` |
| `nftables` fails to start | `nft -c -f /etc/nftables.conf` shows the line. `meta skuid` needs the users `coder`, `gate`, `systemd-network`, `systemd-resolve` and `_apt` to exist |
| Everything is refused after a rules change | In the container: **first `systemctl stop code-server`** (without the firewall the agents have the whole network, so nothing of theirs may run), then `nft delete table inet code`, fix the file, `systemctl restart nftables` and `systemctl start code-server`. Better: fix the file in Git and run `bash setup.sh update-files`, which checks the syntax before it loads |

---

## 🧹 Remove It

On `megatron`. Check first that nothing there is worth keeping (`/home/coder/projects`):

```bash
pct stop 104
pct destroy 104 --purge
```

Then in Git, in one pull request: delete the folder `proxmox/code`, the folder `kubernetes/apps/code`, the `code` entry, the two `code` agents and `code/claude` in [kubernetes/apps/homepage/site.json](../../kubernetes/apps/homepage/site.json), and the lines about it in the READMEs of [proxmox](../README.md), [network](../../network/README.md), [hardware](../../hardware/README.md), the [top README](../../README.md), the [agent office](../../kubernetes/apps/agent-office/README.md) and the homepage. After merging, delete the namespace `code` (`kubectl delete namespace code`, which takes the EndpointSlice with it). In Open WebUI, delete the API key of the account. Delete the DHCP reservation in OPNsense.
