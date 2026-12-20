# 🤖 Claude Code on k3s

> A container with [Claude Code](https://claude.com/claude-code) in it, running inside my k3s cluster. I talk to it from the Claude app on my phone, my desktop or a browser. It can read the state of the cluster, restart an app after asking me, and propose changes to this repository. It cannot change what is deployed by itself.

This project is part of my [Homelab](../../../README.md). I built the image and the manifests step by step to learn Dockerfiles, RBAC and pod security. The designs are in the specs for [the pod](../../../docs/superpowers/specs/2026-12-13-claude-code-pod-design.md) and for [using it from the Claude app](../../../docs/superpowers/specs/2026-12-19-claude-code-remote-control-design.md).

---

## 📌 Overview

| | |
|---|---|
| **Image** | `ghcr.io/jaydendh/claude-code-pod`, built from [images/claude-code](../../../images/claude-code) |
| **Tools inside** | Claude Code, `kubectl`, `git`, `ssh`, `tmux`, `jq`, `ripgrep` |
| **Runs on** | A worker node, never the control plane |
| **Storage** | 10Gi `local-path` volume, mounted as the home folder |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Reached from** | The Claude app, as the session **homelab**, or a terminal with `kubectl exec` |
| **Network access** | Outbound only, through Claude Code's Remote Control, and to the [agent office](../agent-office/README.md) inside the cluster. No Service, no Ingress, no open ports |
| **Paid for by** | My Claude subscription. There is no API key in the pod |
| **Needs** | k3s `v1.36.8` or newer on Ubuntu 26.04. See [Known Limitations](#️-known-limitations) |

---

## 🗺️ Architecture

```mermaid
flowchart LR
    APP["Claude app<br/>phone, desktop, browser"] <-->|"Remote Control"| AN["Anthropic"]
    P["Pod claude-code"] -->|"outbound connection"| AN
    ME["My PC"] -->|"kubectl exec"| P
    P -->|"reads, and deletes pods"| API["Kubernetes API"]
    P -->|"pushes a branch"| GH["GitHub"]
    ME -->|"merges the pull request"| GH
    GH -->|"main is pulled by"| A["Argo CD"]
    A -->|"deploys"| API
    P -.->|"SSH, one machine at a time"| M["Lab machines"]
```

| File | Question it answers |
|---|---|
| [serviceaccount.yaml](serviceaccount.yaml) | Who is this pod? |
| [clusterrole.yaml](clusterrole.yaml) | What can be read? |
| [clusterrolebinding.yaml](clusterrolebinding.yaml) | Who gets that permission? |
| [clusterrole-restart.yaml](clusterrole-restart.yaml) | What can be changed directly? |
| [clusterrolebinding-restart.yaml](clusterrolebinding-restart.yaml) | Who gets that permission? |
| [configmap-settings.yaml](configmap-settings.yaml) | What must it ask me about first, whose name goes on commits, and which hooks report to the agent office? |
| [configmap-office-hook.yaml](configmap-office-hook.yaml) | The script that reports to the agent office |
| [pvc.yaml](pvc.yaml) | Where do its files live? |
| [deployment.yaml](deployment.yaml) | How does it run? |

---

## 🔐 What It Can and Cannot Do

| Can | Cannot |
|---|---|
| Read workloads, logs, events, ConfigMaps, metrics and Argo CD status | Read Secrets |
| Restart an app by deleting its pod, after asking me | Create, edit or scale anything, or run `kubectl rollout restart` |
| Push a branch to this repository | Push to `main` or merge a pull request |
| Log in to machines I have added, as an unprivileged user | Use `sudo` there, or reach machines I have not added over SSH |
| Use the tools in its container | Use the connectors on my Claude account, such as email |
| Write to its home folder and `/tmp` | Change anything else in its container, or run as root |

The limits on the cluster, GitHub and other machines are enforced outside Claude: by RBAC, by GitHub rulesets and by the Linux user. The connectors are turned off in Claude's [managed settings](../../../images/claude-code/managed-settings.json), which a session cannot edit. [configmap-settings.yaml](configmap-settings.yaml) adds three more: every `kubectl delete` asks me first, commits carry only my name, and hooks report to the [agent office](#-the-agent-office). Claude's own permission prompts are a reminder for me, not a security boundary.

---

## 🏢 The Agent Office

This pod is the one place that reports to the [agent office](../agent-office/README.md): my PC does not. Claude and its agents here (`scout`, `builder`, `reviewer` and `tutor` today, from `~/.claude/agents/` in the pod) show up as people in the building, at `http://office.home.lan` and in the Office tab of the [homepage](../homepage/README.md).

- **How:** [70-office.json](configmap-settings.yaml) in the managed settings runs a small Node script on each Claude Code hook event. The script is in [configmap-office-hook.yaml](configmap-office-hook.yaml), mounted read-only at `/etc/agent-office/hook/`. It runs in the background, prints nothing and gives up after two seconds, so Claude does not wait for it. The one exception is the goodbye when a session closes, which runs in the foreground and may take one second at most.
- **What is sent:** the machine name `homelab`; a hash of the session ID and, for a helper, a hash of its own ID; the helper's type (`claude` for the main session); the project folder's name; the event's name and the time; the tool's name and, for an `Agent` call, the type of helper asked for; a short cleaned description (the description Claude writes for a command or a helper, a file's name without its folder, or a skill's name); and a task text (the session's title or the title in Claude's task list). Never a prompt, a command, file content, a web address or a search. It goes to `http://agent-office.agent-office.svc.cluster.local`, inside the cluster. It also sends, for each file in `~/.claude/agents/`, the agent's name, the first sentence of its description, and its `color` and `hat`, and nothing from its instructions.
- **The token** comes from the Secret `agent-office-token`, mounted read-only at `/etc/agent-office/token/`. It is made by [new-token.ps1](../../../images/agent-office/hook/new-token.ps1) on my PC (which keeps no copy) and is not in Git. The Secret is optional: without it, or when the office is down, the pod works exactly as before and the script does nothing. A new token, or one made after the pod started, is picked up by itself within a couple of minutes: Kubernetes refreshes a mounted Secret, and the script reads the file on every event. The pod needs no restart (deleting it would end the open homelab chat).
- **A new agent** is made in the homelab chat: the form on the office page writes the request, and I paste it there.
- **Permissions:** unchanged. The hooks only send; they allow or block nothing, and the pod gets no new rights.
- **Changing the script:** edit [office-hook.mjs](../../../images/agent-office/hook/office-hook.mjs), then renew the copy with `node images/agent-office/hook/copies.test.mjs --renew`. `node --test images/agent-office/hook/` fails when the copy or the settings differ from their originals.

---

## 🚀 Using It

### From my phone, desktop or a browser

1. Open the Claude app, or [claude.ai/code](https://claude.ai/code), signed in to the same Claude account as the pod.
2. Open the session called **homelab**.
3. Ask in plain words:

| I say | What happens |
|---|---|
| "Is anything unhealthy in the cluster?" | It looks and answers. Nothing changes. |
| "Restart Uptime Kuma" | It asks me first, then deletes the pod. Kubernetes starts a new one. |
| "Give Uptime Kuma more memory" | It pushes a branch and gives me a link. I open and merge the pull request, and Argo CD deploys it. |

This works from any network, because the pod connects out to Anthropic and nothing connects in. The session starts with the pod and comes back by itself after a restart.

### If homelab is missing from the app

Look at what Remote Control says:

```bash
kubectl logs -n claude-code deploy/claude-code --tail=20
```

If it says that I am not signed in, I connect from a terminal and follow [First login](#first-login). It tries again every 30 seconds, so nothing needs a restart.

### From a terminal

```bash
kubectl exec -it -n claude-code deploy/claude-code -- tmux new -A -s main
```

`tmux` keeps the session running if the connection drops. The same command reconnects to it. To leave it running on purpose, press `Ctrl+B`, then `D`.

### First login

Connect from a terminal, run `claude`, and follow the link it prints to sign in. The login is saved on the volume, so it survives a restart.

On a new, empty volume, two more things are needed once. Clone this repository to `~/Homelab`, then run `claude remote-control` in that folder and answer its questions about trusting the folder and turning on Remote Control. After that, stop it with `Ctrl+C` and the pod takes over.

I never set `ANTHROPIC_API_KEY` in this pod. Claude Code would use it instead of my subscription, and I would be billed for API usage.

### Changing the cluster

1. Claude commits to a branch and pushes it with a deploy key that only works for this repository.
2. I open the pull request, read the diff and merge it.
3. Argo CD deploys the change.

### Adding a machine

On the machine, using the **public** key from the pod (`~/.ssh/homelab_hosts.pub`):

```bash
sudo useradd --create-home --shell /bin/bash claude
sudo install -d -m 700 -o claude -g claude /home/claude/.ssh
echo 'restrict,pty <public-key>' | sudo tee /home/claude/.ssh/authorized_keys
sudo chown claude:claude /home/claude/.ssh/authorized_keys
sudo chmod 600 /home/claude/.ssh/authorized_keys
```

The user has no password and is not in the `sudo` or `docker` groups. `restrict,pty` allows a terminal but blocks port forwarding.

To remove access again, delete the key first, then end any open session, then delete the user:

```bash
sudo rm /home/claude/.ssh/authorized_keys
sudo pkill -KILL -u claude
sudo userdel --remove claude
```

### Upgrading

1. Change the version in the [Dockerfile](../../../images/claude-code/Dockerfile) and in [test.sh](../../../images/claude-code/test.sh).
2. Build the image, run the test, and push it under a **new** tag.
3. Change `image:` in [deployment.yaml](deployment.yaml) and merge it through a pull request.

---

## 🧩 Design Decisions

- **Changes go through Git.** Anything merged to `main` deploys automatically, so the approval has to happen before the merge. That is why the pod can only push branches, and why Argo CD follows `refs/heads/main` by its full name: a tag called `main` could otherwise be deployed in its place.
- **Nobody pushes straight to `main`, including me.** I first let repository admins skip the rules, and the pod's deploy key turned out to be covered by that exception: GitHub accepted a test push to `main`. Now an admin can only skip them when merging a pull request, and nobody can create tags.
- **Restarting means deleting a pod.** `kubectl rollout restart` needs permission to edit Deployments, and Kubernetes cannot limit that to restarts. With it, Claude could rewrite any app and use it to read Secrets. Deleting a pod only makes Kubernetes start the same one again.
- **The approval rule is a ConfigMap, not part of the image.** I can change it through Git without building a new image, and the pod mounts it read-only.
- **A loop, not a probe.** If Remote Control stops, the pod stays up and tries again, so I can still connect and sign in.
- **A read-only root filesystem.** A session cannot alter its own tools, and upgrades always come from a new image.
- **`fsGroupChangePolicy: OnRootMismatch`.** By default, Kubernetes resets the group permissions on every file each time a pod starts. That would make the SSH keys readable by the group, and SSH refuses to use keys like that.
- **Off the control plane.** A required node affinity rule keeps a heavy session from slowing down the API server.
- **A memory limit but no CPU limit.** Too much memory use could harm the node. Too much CPU use is only throttled.

---

## ⚠️ Known Limitations

- **Whoever can use my Claude account can use this.** The account needs a strong sign-in. Claude's "Require trusted devices" setting adds another check.
- **The approval prompt can be bypassed.** A Claude that avoided `kubectl` could delete pods without asking. Deleting pods is still the most it can do in the cluster.
- **Deleting pods can cause short outages,** including for DNS, Traefik or Argo CD.
- **It can end its own chat** by deleting its own pod. The session comes back, but that conversation may not.
- **It needs k3s `v1.36.8` or newer on Ubuntu 26.04.** Older versions stop the processes in a pod from signalling each other ([k3s issue 15079](https://github.com/k3s-io/k3s/issues/15079)), so Claude could not stop a command that hangs.
- **It goes down with the cluster.** It cannot help to repair a cluster that is not running.
- **Data is tied to one node, with no backup.** If that node's disk is lost, I sign in again and create new keys.
- **No `Interrupt` in the office.** Claude Code 2.1.332 in this pod does not know that hook event (it needs 2.1.335), so after Esc a person here stays busy, or keeps a raised hand, until the next message or until they leave by themself.
- **Anyone on my network can see the office.** That includes short, cleaned sentences about what this pod's sessions are doing.
- **Logs and ConfigMaps are readable.** A password that an app puts in either would be visible to Claude.
- **No NetworkPolicy.** The pod can reach every other pod and the whole lab subnet.
- **Root on its node can read the credentials.** They are ordinary files on that node's disk.

---

## 🧹 Removing It

Deleting this folder from Git does not stop the pod, because pruning is off and the ApplicationSet keeps an app's objects. After deleting the folder and pushing, wait until Argo CD has let go of the app. Before that, it would recreate whatever I delete:

```bash
kubectl get application claude-code -n argocd   # repeat until it says NotFound
```

Then delete the objects:

```bash
kubectl delete namespace claude-code   # also deletes the volume and everything on it
kubectl delete clusterrolebinding claude-code-readonly claude-code-restart
kubectl delete clusterrole claude-code-readonly claude-code-restart
```

Finally, delete the deploy key and the image package on GitHub, sign the session out in my Claude account settings, and remove the `claude` user from each machine. Deleting the volume does not cancel the login or the keys by itself.

---

## 📚 What I Learned

- Writing a Dockerfile: layers, caching, build arguments and checksums
- Why a container needs an init process such as `tini`
- How a ServiceAccount, a ClusterRole and a ClusterRoleBinding fit together
- What each setting in a security context protects against
- Why a guardrail needs a real test: GitHub showed my first rules as active, but they did not stop the pod's key
- How node affinity and a `local-path` volume decide where a pod can run
