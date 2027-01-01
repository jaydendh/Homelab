# 🏢 Agent office on k3s

> A cozy 3D office building that shows my homelab's Claude agents as people: typing, reading, thinking, or with a hand up when they need me. Agents with nothing to do are on a break. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's plain manifests, so the [ApplicationSet](../../argocd/applicationset.yaml) picks the folder up by itself. The code, how to build it and what the hook sends are in [images/agent-office](../../../images/agent-office/README.md).

---

## 📌 Overview

| | |
|---|---|
| **App** | The agent office, `ghcr.io/jaydendh/agent-office:0.2.1` (public image) |
| **Namespace** | `agent-office` |
| **URL** | `https://office.lab.crimsonbadger.org` (lab network and tailnet only) |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Needs** | The Secret `agent-office-token`, made by hand and not in Git |

The pod keeps who is in the office in memory. The only thing it keeps on disk is how I chose people to look (see [Change how someone looks](#-change-how-someone-looks)). The Claude in my homelab (the `claude-code` pod, machine `homelab`) reports to it, with its agents from the pod's `~/.claude/agents/` (`scout`, `builder`, `reviewer` and `tutor` today). The roadmap sync and its morning pick report too, as machine `roadmap` (see [below](#-the-roadmap-machine)). [Setlist's bot](../setlist-office/README.md) reports as machine `setlist`. The coding agents in the `code` container on megatron (OpenCode's `builder` and `reviewer`) report as machine `code`, through a small gate in that container that holds the token (see [below](#-the-code-machine)). My PC does not report. Events come from Claude Code hooks in that pod (and, for the roadmap sync and the code container, posted directly by a program), and the page streams the result.

---

## 🗂️ Files

| File | Job |
|---|---|
| [deployment.yaml](deployment.yaml) | One locked-down pod. `Recreate`, so two offices never run at once. No ServiceAccount token. The token comes from the Secret. `fsGroup: 1000` makes the volume writable for the app |
| [pvc.yaml](pvc.yaml) | A 100 MB volume, mounted at `/data`. It holds `looks.json`, the looks I chose. See below |
| [service.yaml](service.yaml) | Port 80 inside the cluster, to the container's port 8000 |
| [ingress.yaml](ingress.yaml) | Traefik sends `office.lab.crimsonbadger.org` (and the old `office.home.lan`) to the Service |

---

## 🔑 The Secret

The Secret `agent-office-token` (key `OFFICE_TOKEN`) is not in Git. It is made by [new-token.ps1](../../../images/agent-office/hook/new-token.ps1) on my PC. It never shows the token. It prints the name of the kubectl context it uses, makes a random token, and creates the Secret in `agent-office` and in `claude-code` (the pod's copy). It writes no file: no token stays on the PC. A token file from an earlier run is not touched, but the script says that it is no longer valid. With `-KeepOnThisPc` the token is kept in `~/.claude/agent-office/token`, for [another machine](#-connect-another-machine):

```powershell
powershell -ExecutionPolicy Bypass -File images/agent-office/hook/new-token.ps1
```

It creates the namespace `agent-office` if it is missing. Without the Secret, the pod stays in `CreateContainerConfigError`. After a new token, delete the `agent-office` pod so it reads it (it gets the token as an environment variable). The Claude pod needs no restart: its script reads the mounted file on every event, and the file updates by itself within a couple of minutes. Deleting that pod would only end the open homelab chat.

The token only allows sending events and the list of agents. Looking at the office needs no token, and neither does changing how someone looks.

---

## 🎨 Change how someone looks

The card of a person, and the card of Claude's empty office, has a button **Change look**. The form shows the face while I choose the jumper (9 colors), what they wear, the hair (long, bun or short), the hair color and the skin. **Save** changes the person at once on every device that has the office open. **Back to default** sets the form to the look they would have without me, and saving that forgets my choice. The wall and the rug of their office follow the jumper.

- A saved look wins over the agent's file. Somebody who was never changed looks as before.
- A look belongs to a name on a machine: `builder` and `builder 2` look the same, and one look for Claude counts for every chat on that machine.
- **Who may change it:** anybody on the lab network or my tailnet, with no token. They can only pick from the fixed lists, only for somebody the office knows, and nothing else in the office or the cluster can be changed this way.
- **Where it is kept:** in `/data/looks.json` on the volume of [pvc.yaml](pvc.yaml) (at most 200 looks). It survives a restart, a deleted pod and an update. If the file is broken, the office starts without looks and keeps the broken file as `looks.json.bad`. The route and the file are described in the [code's README](../../../images/agent-office/README.md#-looks).
- **The pod stays with its volume.** The volume is made on the node where the pod first starts, and a `ReadWriteOnce` volume of the default storage class stays on that node. If that node is down, the office stays down until it is back.
- **Back to default without the form:** send `"look": null` for that person (the command is in the code's README).

## 🧑‍💼 Add an agent

The page has a form for it (a different form from the one that changes a look, and it has no `clay` jumper). It sends nothing itself: it writes a request that I paste into the homelab chat in the Claude app. Claude there makes the agent file in the pod's `~/.claude/agents/`, and the agent gets an office with my next message. Its top part needs `name` and `description`, and can have a look (both optional; without them the office picks a shirt and hat from the name):

```markdown
---
name: log-detective
description: Reads logs and explains what went wrong
color: cyan
hat: chef
---
(instructions)
```

| Field | Values |
|---|---|
| `color` (the shirt) | `red` `blue` `green` `yellow` `purple` `orange` `pink` `cyan` |
| `hat` | `none` `cap` `helmet` `glasses` `graduation` `beanie` `headphones` `crown` `chef` `bow` |

`hat` is my own extra field. Claude Code ignores fields it doesn't know. Only `name`, `about` (the first sentence of `description`), `color` and `hat` are sent. The instructions below the top part never are. Up to 40 agents.

## 🔌 Connect another machine

Today the homelab, the roadmap sync, Setlist's bot and the code container report. To let another machine report too (it then gets its own floor):

1. Copy `office-hook.mjs` from `images/agent-office/hook/` to the machine (Node 24 or newer, no packages), and check that Claude Code is 2.1.335 or newer (`claude --version`). Older versions don't know the `Interrupt` event, so someone I interrupt stays busy until the next message.
2. On my PC run `new-token.ps1 -KeepOnThisPc`. It makes a new token, sets both Secrets and keeps the file `~/.claude/agent-office/token`. Then delete the `agent-office` pod, so it reads the new token (the Claude pod picks it up by itself). Copy the file to the same place on every machine that reports, and delete it on my PC if my PC doesn't report. Do the same again after every new token. Don't run the script on a second machine: it makes yet another token and locks out the first one.
3. Add the `hooks` block from [settings-example.json](../../../images/agent-office/hook/settings-example.json) to its Claude settings, with a new `--machine` name, such as `mac`, and the right paths.

On Windows, a hanging name lookup can keep the hook alive for longer than its 2 seconds.

---

## 🏗️ The roadmap machine

**Retired on 2026-12-29**, together with Anytype. Setlist replaces it, and `setlist-bot` keeps the roadmap in step. Nothing reports as `roadmap` any more, and the homepage hides roadmap-bot (`hidden_agents` in its `site.json`). This is how it was:

The `roadmap-sync` app reported as the machine `roadmap`, which got its own floor. Two people lived there:

- **roadmap-bot** (orange, helmet) is the sync program. It walks in during each run (every 5 minutes), reads GitHub and Anytype (reading), writes changes (typing), and goes back on a break when the run ends. It only shows fixed words and a count. It reports as a helper of a fixed session, so a plain "claude" figure (that parent session) is also on the floor for the few seconds a run lasts. A cleaner way would be a change to the office (another app and image), which is not done.
- **The morning pick's Claude** appears at 06:00 for a few minutes, through the same hook as the homelab.

Both use a copy of the token, the Secret `agent-office-token` in the namespace `roadmap-sync`, which I copy there by hand (see the [roadmap-sync README](../roadmap-sync/README.md#owner-step-the-office-token)). The pick's pod is allowed to reach the office on port 8000. After a new token with `new-token.ps1`, I copy it there again. Without it, the roadmap people stay out of the office, and nothing else fails.

The pick's team list is a file of its own with roadmap-bot in it, so the pick's hook does not remove him: the office replaces a machine's whole team at each team update.

---

## 💻 The code machine

The coding agents in the container `code` on megatron ([proxmox/code](../../../proxmox/code/README.md)) report as the machine `code`: the OpenCode plugin `office.js` sends the same kind of events as the hook (agent names, tool names and base names of files, never a prompt or a command). It does not hold the token. It talks to a gate in the container, which holds the token in a file the agents can't read, adds it, and forces `machine` to `code`.

The container needs a copy of the token. I copy it by hand, so that it is never printed. On my PC, this puts it on the clipboard (PowerShell):

```powershell
$b = kubectl -n agent-office get secret agent-office-token -o jsonpath='{.data.OFFICE_TOKEN}'
[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) | Set-Clipboard
Remove-Variable b
```

Then in megatron's shell run `setup.sh set-office-token` (from the folder `proxmox/code`), paste at the hidden prompt, and press Enter. After that, empty the clipboard (`Set-Clipboard -Value " "`). The gate reads the file at each request, so nothing restarts. After a new token with `new-token.ps1`, copy it there again. Without it, the code agents stay out of the office, and nothing else fails.

---

## 🧹 Remove everything

Deleting this folder from Git does not stop the pod, because pruning is off and the ApplicationSet keeps an app's objects. Delete the namespace too early, and Argo CD brings the objects back.

Keep this page open (copy it, or open the previous version), because step 2 deletes this README.

1. If I connected another machine, remove the hooks from its Claude settings and delete its `~/.claude/agent-office/`. The homelab itself is cleaned up by steps 2 to 4.
2. Remove what belongs to the office in other folders, in the same pull request as this folder:
   - in [kubernetes/apps/claude-code](../claude-code/README.md): the file `configmap-office-hook.yaml`, `70-office.json` in `configmap-settings.yaml`, and the two mounts and volumes (`office-hook`, `office-token`) in `deployment.yaml`;
   - in [kubernetes/apps/homepage](../homepage/README.md): the `Agent office` service, `agents` and `hidden_agents` in `site.json`, and the parts of `homepage.py` and `page/` that show the office;
   - the office's lines in the top [README.md](../../../README.md), in [network/README.md](../../../network/README.md) and in the READMEs of [claude-code](../claude-code/README.md) and [homepage](../homepage/README.md);
   - in [kubernetes/apps/roadmap-sync](../roadmap-sync/README.md): `app/office.mjs` and its calls in `sync.mjs`, the folder `pick/office/`, the ConfigMap `roadmap-pick-office` in `kustomization.yaml`, the office mounts, volumes and env in `statefulset.yaml` and `cronjob.yaml`, the rule for `app: agent-office` in `networkpolicy-pick.yaml`, and `tests/office*.test.mjs`;
   - the folder [kubernetes/apps/setlist-office](../setlist-office/README.md), which does nothing else. Its namespace goes the same way as this one, in steps 3 and 4;
   - the code container ([proxmox/code](../../../proxmox/code/README.md)): the plugin `files/office.js` and its route in `files/gate.mjs`, the file `/etc/code-gate/office-token` in the container (`pct exec 104 -- rm /etc/code-gate/office-token`), the `code` entry, its two agents and `code/claude` in [kubernetes/apps/homepage/site.json](../homepage/site.json), and the lines about the office in its README;
   - the folder `images/agent-office`. Its `hook/copies.test.mjs` fails once the copies in the `claude-code` folder are gone.

   Merging this restarts the Claude pod (its Deployment changes), which ends the chat in it. Do it when that is fine.
3. Merge it, then wait until Argo CD has let go of the app. Repeat this until it says NotFound:

   ```bash
   kubectl get application agent-office -n argocd
   ```

4. Delete the namespace (the Secret and the volume claim `agent-office` in it go with it, and with the default storage class the looks go with the volume. Afterwards `kubectl get pv` should show no volume of `agent-office`: delete a leftover one). Also delete the image package `agent-office` on GitHub's registry (it is public), once nothing uses it. Also delete the Secret copy in the Claude pod's namespace, and the ConfigMap `claude-code-office-hook`. Pruning is off, so that ConfigMap stays in the cluster until someone deletes it, and deleting it while the Deployment still mounts it would stop the Claude pod from starting. First check the Deployment. This prints the names of the pod's volumes:

   ```bash
   kubectl -n claude-code get deployment claude-code -o jsonpath='{.spec.template.spec.volumes[*].name}'
   ```

   Safe: `home tmp settings`. If `office-hook` is in the list, Argo CD hasn't updated the Deployment yet: wait and run it again. If it prints an error or nothing, stop. When it is safe:

   ```bash
   kubectl delete namespace agent-office
   kubectl -n claude-code delete secret agent-office-token
   kubectl -n claude-code delete configmap claude-code-office-hook
   ```

---

## ⚠️ Known limits

- **People are only in memory.** A restart empties the office until the next event, and the team is back with my next message. Only the looks I chose are kept (on the volume).
- **Anyone on the network can look.** There is no login, like my other apps. The page shows project names, file names, short descriptions and my agents' names and jobs.
- **One copy.** A second pod would have its own, different office, so the Deployment stays at one replica. The volume is `ReadWriteOnce` too, and `Recreate` stops the old pod before the new one starts.
- **HTTP only.** No certificate on the Ingress, like the other apps.
