# Claude Code pod: design

Status: approach approved 2026-12-13. Items marked **(new)** were added after reading this repository and need a look.

## Intent

Run Claude Code in a container on the k3s cluster, so it can work on the homelab from inside the lab network. It starts read-only and gains access one deliberate step at a time.

## Goals

- A shell with Claude Code that survives restarts, reached with `kubectl exec`.
- Claude can inspect the cluster: workloads, logs, events, metrics, Argo CD status.
- Claude can propose changes to this repository. I approve them, and Argo CD deploys them.
- Claude can reach individual machines over SSH, added one at a time.

## Non-goals

- Cluster-admin, or any direct write access to the cluster. *(2026-12-19: deleting pods became the one exception, see [the Remote Control design](2026-12-19-claude-code-remote-control-design.md).)*
- Access to Kubernetes Secrets.
- A web interface, an Ingress, or anything reachable from the internet.
- Scheduled or unattended runs.
- Logins for Grafana, Argo CD, Proxmox or OPNsense. Each can be added later.

It would be a failure if Claude could change the cluster without my approval.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **Pod in k3s (chosen)** | Managed by Argo CD like my other apps, with permissions set by RBAC. If the cluster is down, so is Claude. |
| VM or LXC on Proxmox | Still works when k3s is broken, but is one more machine to patch and sits outside GitOps. |
| Extend `k3s-mcp` | Smallest change, but only gives Claude the queries I write. No shell, Git or SSH. |

## Design

**Image.** `ghcr.io/jaydendh/claude-code-pod`, built from `images/claude-code/` in this repository. Debian (`node:24-bookworm-slim`) with Claude Code, `git`, `kubectl`, `ssh` and `tmux`. Runs as UID 1000. Versions are pinned and auto-update is off, because the root filesystem is read-only. The image is public and contains no credentials.

**Workload.** A one-replica Deployment in namespace `claude-code`, from `kubernetes/apps/claude-code/`. No Service and no Ingress. It drops all Linux capabilities and has no `sudo`. It is kept off the control-plane node **(new)**, so a heavy session cannot starve the Kubernetes API.

**Storage.** A 10Gi `local-path` volume at `/home/node` holds the Claude login, SSH keys and cloned repositories. `local-path` is the only StorageClass on the cluster, so the pod is tied to whichever node it first lands on, and the volume has no backup.

**Cluster access.** A dedicated ServiceAccount with its own ClusterRole, listing each readable resource. It has only `get`, `list` and `watch`, and no `secrets`. ConfigMaps and pod logs are readable, so a password that an app stores or prints there would be visible to Claude.

**Proposing changes (new).** Anything pushed to `main` under `kubernetes/apps/` deploys automatically, so "I approve" has to be enforced by GitHub:

- The pod gets a **deploy key** for this repository only. A deploy key can push branches but cannot open or merge pull requests.
- A ruleset on `main` blocks updates from anyone not on its bypass list, and requires a pull request. The only entry is the repository admin role, limited to merging pull requests, so nobody can push straight to `main`, including me. An unrestricted entry is not safe: GitHub also applies it to deploy keys, and a test push from the pod reached `main` that way.
- Argo CD follows `refs/heads/main` by its full name, and a second ruleset, with no bypass list, stops anyone from creating tags. Otherwise a tag named `main` could be deployed in place of the branch.
- GitHub Actions is turned off for this repository. It has no workflows, and a workflow pushed on a branch could otherwise give itself permission to merge.

I open and merge each pull request myself.

**Machine access.** An SSH key generated in the pod. On each machine I choose, a separate `claude` user with no `sudo`. Machines are added one at a time.

**Claude's own settings (new).** A managed settings file in the image turns off the mode that skips permission prompts, and makes `ssh`, `scp` and `git push` ask first. It also turns off my claude.ai connectors, which would otherwise load when I sign in and could act as me. The prompts are a reminder for me, not a security boundary. The boundaries are RBAC, the ruleset and the Linux user.

**Credentials.** The Claude login and both private keys exist only on the volume. Nothing goes in Git, the image or a Kubernetes Secret.

## Known limits

- The pod can reach every other pod and the whole lab subnet. That is the purpose, but an unprotected service in the lab is open to it.
- Anyone with root on the node holding the volume can read the credentials.

## Left to the builder

Exact layout of the Dockerfile and wording of the README.
