# Talk to My Homelab from the Claude App: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Do not use a builder agent: the owner writes the files and runs the commands, one small piece at a time, with Claude explaining and checking. Each task still goes through the `reviewer` agent. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Claude Code pod appears in the Claude app as **homelab** by itself, and can restart apps after I approve it.

**Architecture:** The existing Deployment runs `claude remote-control` in a loop instead of sleeping. A second ClusterRole allows deleting pods and nothing else. A ConfigMap adds a managed settings file that makes every `kubectl delete` ask first. Argo CD deploys it all from `main`.

**Tech Stack:** Kubernetes (k3s), Argo CD, Claude Code 2.1.332.

**Spec:** [2026-12-19-claude-code-remote-control-design.md](../specs/2026-12-19-claude-code-remote-control-design.md)

## Global Constraints

- Public repository: no IP addresses, tokens, private keys or node names in any file.
- The image stays `ghcr.io/jaydendh/claude-code-pod:0.1.0`. This change builds no image.
- New permission: `delete` on `pods`, nothing more. Never `secrets`, never `*`, never `patch` or `create`.
- `clusterrole.yaml` and `clusterrolebinding.yaml` (`claude-code-readonly`) do not change.
- Every new object has the label `app: claude-code`.
- Work is on branch `claude-code-remote-control`. The `opnsense-access` branch is not touched.
- Commits carry no AI attribution lines. Every commit, push, merge and cluster change needs the owner's yes.
- The owner performs every login and handles every credential.

## Review Focus

1. The pod is restarted mid-chat: **homelab** comes back without a terminal (Task 5, step 6).
2. The login has expired or is missing: the pod stays up and keeps retrying, so I can connect and sign in (Task 3, step 3).
3. A command Claude runs hangs: it can be stopped (Task 1, step 6).
4. Claude writes the delete as `kubectl -n <namespace> delete pod ...`: it still asks (Task 5, step 4).
5. Claude tries `rollout restart`, `scale` or `apply`: the cluster refuses (Task 5, step 3).

---

### Task 1: Upgrade k3s to v1.36.8

Fixes the bug that stops processes in a pod from stopping each other. No files in this repository change. Expect a few minutes of downtime per node, and no `kubectl` while the control-plane node restarts.

**Interfaces:**
- Produces: three nodes on `v1.36.8+k3s1`, where `kill` works inside pods.

- [ ] **Step 1: See the problem.** From the PC:

  ```powershell
  kubectl -n claude-code exec deploy/claude-code -- sh -c 'sleep 30 & kill $! && echo signals work'
  ```

  Expected now: `Permission denied`.

- [ ] **Step 2: Back up the cluster's database.** On the control-plane node. The archive holds cluster secrets, so it stays there, readable only by root:

  ```bash
  sudo systemctl stop k3s
  sudo sh -c 'umask 077; tar -C /var/lib/rancher/k3s/server -czf /root/k3s-v1.36.2-backup.tgz db token'
  sudo systemctl start k3s
  sudo ls -l /root/k3s-v1.36.2-backup.tgz
  ```

  Expected: a file of more than 0 bytes with mode `-rw-------`.

- [ ] **Step 3: Upgrade the control-plane node.** On that node. This swaps only the program, so the original install options stay as they are. Stop if the checksum line does not say `OK`:

  ```bash
  curl -fLo /tmp/k3s 'https://github.com/k3s-io/k3s/releases/download/v1.36.8%2Bk3s1/k3s'
  echo '6f549a6b19f92a3626de9490ac63ae5286504e42de05aca58de85a7d95ac0ae8  /tmp/k3s' | sha256sum --check
  sudo cp /usr/local/bin/k3s /usr/local/bin/k3s-v1.36.2
  sudo install -m 0755 /tmp/k3s /usr/local/bin/k3s
  sudo reboot
  ```

  The reboot is required: the old security profile stays loaded until then.

- [ ] **Step 4: Check it before going on.** `kubectl get nodes` shows that node `Ready` on `v1.36.8+k3s1`, and `kubectl get pods -A` shows everything `Running` or `Completed`.

- [ ] **Step 5: Upgrade each worker node.** Repeat steps 3 and 4 on one worker, then on the other.

- [ ] **Step 6: See it fixed.** Run step 1 again. Expected: `signals work`.

**If it goes wrong:** copy `/usr/local/bin/k3s-v1.36.2` back over `/usr/local/bin/k3s` and reboot. For the control-plane node, also restore the archive from step 2 while k3s is stopped.

---

### Task 2: Permission to restart, and the rule that asks first

**Files:**
- Create: `kubernetes/apps/claude-code/clusterrole-restart.yaml`
- Create: `kubernetes/apps/claude-code/clusterrolebinding-restart.yaml`
- Create: `kubernetes/apps/claude-code/configmap-settings.yaml`
- Modify: `kubernetes/apps/claude-code/deployment.yaml`

**Interfaces:**
- Consumes: ServiceAccount `claude-code` in namespace `claude-code`.
- Produces: ClusterRole and ClusterRoleBinding `claude-code-restart`; ConfigMap `claude-code-settings` with key `50-restart.json`, mounted read-only at `/etc/claude-code/managed-settings.d`.

- [ ] **Step 1: See that it is refused today.**

  ```powershell
  kubectl auth can-i delete pods -A --as=system:serviceaccount:claude-code:claude-code
  ```

  Expected: `no`.

- [ ] **Step 2: Write `clusterrole-restart.yaml`.** One rule: API group `""`, resource `pods`, verb `delete`. A comment says that deleting a pod is how Claude restarts an app, and why it is not `patch` on Deployments.

- [ ] **Step 3: Write `clusterrolebinding-restart.yaml`.** Same shape as `clusterrolebinding.yaml`, pointing at `claude-code-restart`.

- [ ] **Step 4: Write `configmap-settings.yaml`.** Key `50-restart.json` holds exactly:

  ```json
  {
    "permissions": {
      "ask": ["Bash(kubectl delete *)", "Bash(kubectl * delete *)"]
    }
  }
  ```

- [ ] **Step 5: Mount it in `deployment.yaml`.** A volume `settings` from the ConfigMap, mounted in the `claude-code` container at `/etc/claude-code/managed-settings.d` with `readOnly: true`.

- [ ] **Step 6: Dry run.** `kubectl apply --dry-run=server -f kubernetes/apps/claude-code/`. Expected: every line ends in `(server dry run)`, with no errors.

- [ ] **Step 7: Prove that Claude reads a file mounted this way.** Use a throwaway ConfigMap and Pod, both named `settings-test`, in namespace `claude-code`, and not committed. The Pod uses the same image and security settings, an `emptyDir` for `/home/node` and `/tmp`, no ServiceAccount token, and mounts the ConfigMap at the path from step 5.
  - With `50-restart.json` containing only `{`, `claude -p hi` must refuse to start and name that file.
  - With the real content, `claude -p hi` must complain only about not being logged in.
  - If the broken file is ignored, mount the single file with `subPath` instead, in both the test and `deployment.yaml`, and run this step again.

  Keep the Pod for Task 3, step 3.

- [ ] **Step 8: Review, then commit** the four files: `Let Claude restart apps by deleting pods, after asking`.

---

### Task 3: Start Remote Control with the pod

**Files:**
- Modify: `kubernetes/apps/claude-code/deployment.yaml`

**Interfaces:**
- Consumes: the Deployment from Task 2; `~/Homelab` in the pod, already trusted by Claude Code.
- Produces: a Remote Control server named `homelab`, with its output in `kubectl logs`.

- [ ] **Step 1: Add `args` to the `claude-code` container.** Use `args`, not `command`, so the image's `tini` still runs first:

  ```yaml
  args:
    - sh
    - -c
    - |
      while true; do
        cd /home/node/Homelab && claude remote-control --name homelab --spawn same-dir --permission-mode default
        echo "Remote Control stopped. Trying again in 30 seconds."
        sleep 30
      done
  ```

  `--permission-mode default` makes new sessions start in the mode that asks before changing things.

- [ ] **Step 2: Correct the comment at the top of the file.** It calls this "an idle container". Keep the `kubectl exec` command.

- [ ] **Step 3: Prove that the pod survives a missing login.** Run the same `args` in the `settings-test` Pod, after creating an empty `/home/node/Homelab` in it. After 60 seconds its logs show `Trying again in 30 seconds` at least once, and the Pod is `Running` with 0 restarts. Then delete the `settings-test` Pod and ConfigMap.

- [ ] **Step 4: Dry run** as in Task 2, step 6. Then review and commit: `Start Remote Control with the Claude Code pod`.

---

### Task 4: Instructions and documentation

**Files:**
- Create: `CLAUDE.md`
- Modify: `kubernetes/apps/claude-code/README.md`
- Modify: `docs/superpowers/specs/2026-12-13-claude-code-pod-design.md`

- [ ] **Step 1: Write `CLAUDE.md`** with exactly this text:

  ```markdown
  # Homelab

  This repository is public. Never commit IP addresses, tokens, passwords or private keys.

  ## Inside the claude-code pod (the "homelab" session in the Claude app)

  - To restart an app or clear a stuck pod, delete its pod: `kubectl delete pod <name> -n <namespace>`. Do one at a time, then check that the new pod is Ready.
  - That is the only direct change allowed. `rollout restart`, `scale`, `edit` and `apply` are refused on purpose. Do not look for a way around it.
  - Before deleting the `claude-code` pod, say that this chat will drop.
  - For any other change: run `git fetch`, make a branch from `origin/main`, commit, push, and give me this link: `https://github.com/jaydendh/Homelab/compare/main...<branch>?expand=1`. I open and merge the pull request, and Argo CD deploys it.
  ```

- [ ] **Step 2: Update the app's README.** It must no longer say that Claude cannot change the cluster. Cover:
  - the file table and the can/cannot table: deleting pods is allowed, everything else is not
  - "Using It": open **homelab** in the Claude app, with `kubectl exec` as the way to sign in again
  - Network access: outbound only, through Remote Control
  - Known Limitations: those in the spec, plus k3s v1.36.8 or newer on Ubuntu 26.04
  - "Removing It": the ClusterRole and ClusterRoleBinding `claude-code-restart`

- [ ] **Step 3: Update the first spec.** Under its non-goal "Cluster-admin, or any direct write access to the cluster", add that deleting pods became the one exception on 2026-12-19, with a link to the new spec.

- [ ] **Step 4: Check** that every relative link opens and that no file in the change contains an IP address. Then review and commit: `Document using the homelab from the Claude app`.

---

### Task 5: Ship it and prove it

- [ ] **Step 1: Review the whole branch** with the `reviewer` agent.

- [ ] **Step 2: Ship.** With the owner's yes, push the branch. The owner opens and merges the pull request. Wait for `kubectl -n argocd get application claude-code` to show `Synced` and `Healthy`, then update the pod's copy of the repository:

  ```powershell
  kubectl -n claude-code exec deploy/claude-code -- git -C /home/node/Homelab pull --ff-only
  ```

- [ ] **Step 3: Check the permissions** with `kubectl auth can-i ... -A --as=system:serviceaccount:claude-code:claude-code`:

  | Question | Expected |
  |---|---|
  | `delete pods` | yes |
  | `create pods`, `patch deployments`, `patch deployments --subresource=scale`, `get secrets` | no |

- [ ] **Step 4: Restart an app from the phone.** **homelab** is in the Claude app without anything being started by hand. Ask it to restart Uptime Kuma. It asks first. Answer no once, and the pod is untouched. Ask again and answer yes, and a new pod becomes Ready. Then ask it to use `kubectl -n uptime-kuma delete pod ...` for the next one, and check that it still asks.

- [ ] **Step 5: Make a small change from the phone.** Ask for a one-line README edit. The link opens GitHub, the pull request merges, and Argo CD shows the new commit.

- [ ] **Step 6: Restart the pod itself.** `kubectl -n claude-code delete pod -l app=claude-code`. Within two minutes **homelab** is usable again in the app.

- [ ] **Step 7: Turn on "Require trusted devices"** in the Claude account settings, if wanted. The owner does this.

## Afterwards

The `opnsense-access` branch changes the same `deployment.yaml` and README. Merge `main` into it before continuing that work, and keep both sets of changes.
