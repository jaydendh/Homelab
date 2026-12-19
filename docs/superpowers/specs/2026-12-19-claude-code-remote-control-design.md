# Talk to my homelab from the Claude app: design

Status: approved 2026-12-19. Access level chosen in conversation: day-to-day control, not full admin. Items marked *my call* were filled in by Claude and approved with the design.

## Intent

I want to open the Claude app on my phone or claude.ai/code in a browser, talk to Claude, and have it look after my homelab. It should use my Claude subscription, not paid API usage.

This builds on the [Claude Code pod](2026-12-13-claude-code-pod-design.md), which already runs in k3s and is signed in with my subscription.

## Goals

- The pod shows up in the Claude app by itself, and comes back after a restart without me touching a terminal.
- Claude can restart an app or clear a stuck pod directly, after I approve it in the app.
- For anything bigger, Claude pushes a branch and gives me a link. I open and merge the pull request, and Argo CD deploys it.

## Non-goals

- Cluster-admin, reading Secrets, or editing workloads directly.
- Scaling apps directly. Argo CD would set the number back for the apps it manages, so that goes through Git.
- Using a regular Claude chat instead of a Claude Code session. That would mean exposing a server to the internet.
- The OPNsense helper, SSH to more machines, and scheduled or unattended runs. Those are separate work.

It would be a failure if Claude could change what is deployed without me merging it, or if it could read a Secret.

This replaces one line of the first design, which ruled out "any direct write access to the cluster". Deleting pods becomes the one exception.

## Approaches considered

**How much access**

| Approach | Trade-off |
|---|---|
| **Day-to-day control (chosen)** | Claude restarts things directly. Lasting changes go through a pull request, with history and an easy undo. |
| Full admin | Claude can do anything at once, but it can read every Secret, including Headlamp's admin token. Anything else running in the pod would have the same power. |

**How Claude restarts an app**

| Approach | Trade-off |
|---|---|
| **Delete the pod (chosen, *my call*)** | Kubernetes starts a fresh one. The permission is a single rule and cannot change what is deployed. |
| `kubectl rollout restart` | The usual command, but it needs permission to edit Deployments. Kubernetes cannot limit that to restarts, so Claude could rewrite an app and use it to read Secrets. |

**Where the new approval rule lives**

| Approach | Trade-off |
|---|---|
| **A ConfigMap mounted into the pod (chosen, *my call*)** | In Git, read-only to Claude, and needs no new image. |
| In the image's settings file | Needs an image build, and the next image is tied up with the unfinished OPNsense work. |

## Design

**Starting by itself.** The container now sleeps until I connect. Instead, it runs `claude remote-control --name homelab` in `~/Homelab`. If that stops, for example after a long internet outage, it starts again after 30 seconds. If the login has expired, the pod keeps running so I can connect and sign in again. Connecting with `kubectl exec` and `tmux` still works.

**Restarting things.** A second ClusterRole, `claude-code-restart`, has one rule: `delete` on `pods`, in every namespace. The read-only role stays as it is. Every pod in the cluster today belongs to something that replaces it, except two finished install jobs, so a deleted pod comes back. Data on volumes is not touched.

**Asking first.** A ConfigMap adds a managed settings file that makes every `kubectl delete` ask me. The question appears in the Claude app. Claude cannot edit the file.

**Bigger changes.** Nothing new is needed. The pod's deploy key can push branches but not `main`. Claude gives me the GitHub link that opens the pull request.

**Telling Claude how this works** *(my call)*. A short `CLAUDE.md` at the top of this repository says: restart by deleting the pod, never edit workloads directly, and send everything else as a branch with a link.

**Network.** No Service, no Ingress and no open ports. Remote Control only makes outbound connections.

## Known limits

- **The approval prompt is a reminder, not a wall.** A Claude that avoided `kubectl` could still delete pods without asking. The wall is the permission itself: deleting pods is the most it can do.
- **Deleting pods can cause short outages**, including for DNS, Traefik or Argo CD, until they restart.
- **Whoever can use my Claude account can use this.** It needs a strong sign-in. Claude's "Require trusted devices" setting adds another check, and is worth turning on.
- **Claude can end its own chat** by deleting its own pod. It comes back, but that conversation may not.
- If the cluster or my internet is down, so is this.

## How I'll know it works

1. After a deploy, **homelab** appears in the Claude app without me starting anything.
2. I ask it to restart Uptime Kuma. It asks me first, and a new pod starts after I approve.
3. The pod's account can delete pods, but cannot edit Deployments, create pods or read Secrets.
4. I ask for a small change, get a link, merge it on my phone, and Argo CD deploys it.
5. I delete the Claude Code pod, and **homelab** comes back by itself.

## Found while testing (2026-12-19)

- **Remote Control runs without a terminal.** It started in the pod and held its connections open. I have not yet looked for it in the app.
- **Processes in my pods cannot stop each other.** Ubuntu 26.04 and the containerd inside k3s v1.36.2 disagree about a security label ([k3s issue 15079](https://github.com/k3s-io/k3s/issues/15079)), so `kill` is refused even for a process's own child. Claude could not stop a command that hangs. k3s v1.36.8 has the fix, so upgrading comes first. Turning AppArmor off for the pod would also work, but it removes a protection.
- **Still to prove before merging:** that the mounted settings file is picked up next to the one in the image.

## Undoing it

Revert the pull request. Pruning is off in Argo CD, so I also delete the `claude-code-restart` ClusterRole and ClusterRoleBinding and the ConfigMap by hand.
