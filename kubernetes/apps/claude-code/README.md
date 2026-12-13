# 🤖 Claude Code on k3s

> A container with [Claude Code](https://claude.com/claude-code) in it, running inside my k3s cluster. It can read the state of the cluster and propose changes to this repository, but it cannot change the cluster itself.

This project is part of my [Homelab](../../../README.md). I built the image and the manifests step by step to learn Dockerfiles, RBAC and pod security.

---

## 📌 Overview

| | |
|---|---|
| **Image** | `ghcr.io/jaydendh/claude-code-pod`, built from [images/claude-code](../../../images/claude-code) |
| **Tools inside** | Claude Code, `kubectl`, `git`, `ssh`, `tmux`, `jq`, `ripgrep` |
| **Runs on** | A worker node, never the control plane |
| **Storage** | 10Gi `local-path` volume, mounted as the home folder |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Network access** | `kubectl exec` only. No Service, no Ingress, no open ports |

---

## 🗺️ Architecture

```mermaid
flowchart LR
    ME["My PC"] -->|"kubectl exec"| P["Pod claude-code"]
    P -->|"read only"| API["Kubernetes API"]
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
| [pvc.yaml](pvc.yaml) | Where do its files live? |
| [deployment.yaml](deployment.yaml) | How does it run? |

---

## 🔐 What It Can and Cannot Do

| Can | Cannot |
|---|---|
| Read workloads, logs, events, ConfigMaps, metrics and Argo CD status | Read Secrets |
| Push a branch to this repository | Push to `main` or merge a pull request |
| Log in to machines I have added, as an unprivileged user | Use `sudo` there, or reach machines I have not added over SSH |
| Use the tools in its container | Use the connectors on my Claude account, such as email |
| Write to its home folder and `/tmp` | Change anything else in its container, or run as root |

The limits on the cluster, GitHub and other machines are enforced outside Claude: by RBAC, by GitHub rulesets and by the Linux user. The connectors are turned off in Claude's [managed settings](../../../images/claude-code/managed-settings.json), which a session cannot edit. Claude's own permission prompts are a reminder for me, not a security boundary.

---

## 🚀 Using It

### Connect

```bash
kubectl exec -it -n claude-code deploy/claude-code -- tmux new -A -s main
```

`tmux` keeps the session running if the connection drops. The same command reconnects to it. To leave it running on purpose, press `Ctrl+B`, then `D`.

### First login

Run `claude` and follow the link it prints to sign in. The login is saved on the volume, so it survives a restart.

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
- **A read-only root filesystem.** A session cannot alter its own tools, and upgrades always come from a new image.
- **`fsGroupChangePolicy: OnRootMismatch`.** By default, Kubernetes resets the group permissions on every file each time a pod starts. That would make the SSH keys readable by the group, and SSH refuses to use keys like that.
- **Off the control plane.** A required node affinity rule keeps a heavy session from slowing down the API server.
- **A memory limit but no CPU limit.** Too much memory use could harm the node. Too much CPU use is only throttled.

---

## ⚠️ Known Limitations

- **It goes down with the cluster.** It cannot help to repair a cluster that is not running.
- **Data is tied to one node, with no backup.** If that node's disk is lost, I sign in again and create new keys.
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
kubectl delete clusterrolebinding claude-code-readonly
kubectl delete clusterrole claude-code-readonly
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
