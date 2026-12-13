# Claude Code Pod Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task, with the `builder` and `reviewer` agents. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run Claude Code in a read-only-by-default pod on k3s that can propose changes to this repository through pull requests.

**Architecture:** A private container image holds the tools and no credentials. Argo CD deploys it from `kubernetes/apps/claude-code/`. Limits are enforced outside Claude: RBAC in the cluster, a ruleset and deploy key on GitHub, and an unprivileged Linux user on each machine.

**Tech Stack:** Docker, Kubernetes (k3s v1.36.2), Argo CD, GHCR, GitHub rulesets.

**Spec:** [2026-12-13-claude-code-pod-design.md](../specs/2026-12-13-claude-code-pod-design.md)

## Global Constraints

- Public repository: no IP addresses, usernames of real accounts, tokens or private keys in any file.
- Image: `ghcr.io/jaydendh/claude-code-pod:0.1.0`, linux/amd64. Never reuse a tag.
- Pins: `node:24-bookworm-slim`, `@anthropic-ai/claude-code@2.1.332`, kubectl `v1.36.2` with its SHA-256 checked.
- Namespace, Deployment, PVC and ServiceAccount are all named `claude-code`. The ClusterRole and binding are named `claude-code-readonly`. The label is `app: claude-code`.
- UID and GID 1000, home `/home/node`, read-only root filesystem, all capabilities dropped.
- RBAC verbs are only `get`, `list`, `watch`. Never `secrets`, never `*`.
- Nothing under `kubernetes/apps/` reaches `main` before Task 4 is done, the image is published (private) and the `ghcr-pull` Secret exists.
- Commits carry no AI attribution lines. Local commits are on branch `claude-code-pod`. Every push, merge and GitHub setting needs the user's yes.
- The user performs every login and handles every credential.

## Review Focus

1. The pod restarts or is replaced: the login, keys and clones are still there (Task 5, step 5).
2. The terminal disconnects mid-session: the session is still running on reconnect (Task 5, step 6).
3. Claude tries to push straight to `main`: GitHub rejects it (Task 6, step 4).
4. Claude tries to read a Secret or change the cluster: the API refuses (Task 5, step 4).
5. Something writes outside home or `/tmp` on the read-only filesystem: `claude`, `git`, `ssh` and `tmux` still work (Task 1, step 1).

---

### Task 1: Container image

**Files:**
- Create: `images/claude-code/Dockerfile`, `images/claude-code/managed-settings.json`
- Test: `images/claude-code/test.sh`

**Interfaces:**
- Produces: local image `claude-code-pod:dev`; default command keeps the container running; user `node` (UID 1000), home `/home/node`.

- [ ] **Step 1: Write the test.** `test.sh <image>` (Bash, `set -euo pipefail`) runs the image with `--rm --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --tmpfs /home/node:uid=1000,gid=1000` and fails unless:
  - `id -u` is `1000`
  - `claude --version` contains `2.1.332`
  - `kubectl version --client` contains `v1.36.2`
  - `git --version` and `ssh -V` succeed
  - `tmux new -d -s t` then `tmux has-session -t t` succeeds
  - `command -v sudo` fails
  - `node -e` parses `/etc/claude-code/managed-settings.json` as JSON
  - a container started with the default command is still running after 3 seconds, and `docker stop` ends it in under 5 seconds
- [ ] **Step 2: Run it.** `bash images/claude-code/test.sh claude-code-pod:dev`. Expected: FAIL, image not found.
- [ ] **Step 3: Write `managed-settings.json`.**

```json
{
  "disableClaudeAiConnectors": true,
  "permissions": {
    "disableBypassPermissionsMode": "disable",
    "ask": ["Bash(ssh *)", "Bash(scp *)", "Bash(git push *)"]
  }
}
```

- [ ] **Step 4: Write the Dockerfile** to the pins above. Apt packages: `ca-certificates curl git jq less openssh-client ripgrep tini tmux`. Install Claude Code with `npm install -g`. Copy the settings to `/etc/claude-code/managed-settings.json`. Set `DISABLE_AUTOUPDATER=1` and `LANG=C.UTF-8`. Use the base image's existing `node` user, entrypoint `tini --`, command `sleep infinity`.
- [ ] **Step 5: Build and test.** `docker build --platform linux/amd64 -t claude-code-pod:dev images/claude-code`, then step 2 again. Expected: PASS.
- [ ] **Step 6: Commit.** `Add Claude Code container image`

### Task 2: Kubernetes manifests

**Files:**
- Create in `kubernetes/apps/claude-code/`: `serviceaccount.yaml`, `clusterrole.yaml`, `clusterrolebinding.yaml`, `pvc.yaml`, `deployment.yaml`

**Interfaces:**
- Consumes: image `ghcr.io/jaydendh/claude-code-pod:0.1.0`, behaving as in Task 1.
- Produces: Deployment `claude-code` in namespace `claude-code`.

- [ ] **Step 1: ClusterRole** `claude-code-readonly`:

| API group | Resources | Verbs |
|---|---|---|
| core | nodes, namespaces, pods, services, endpoints, events, configmaps, persistentvolumes, persistentvolumeclaims | get, list, watch |
| core | pods/log | get |
| apps | deployments, statefulsets, daemonsets, replicasets | get, list, watch |
| batch | jobs, cronjobs | get, list, watch |
| networking.k8s.io | ingresses, ingressclasses, networkpolicies | get, list, watch |
| discovery.k8s.io | endpointslices | get, list, watch |
| events.k8s.io | events | get, list, watch |
| storage.k8s.io | storageclasses | get, list, watch |
| metrics.k8s.io | nodes, pods | get, list |
| argoproj.io | applications, applicationsets | get, list, watch |

- [ ] **Step 2: ServiceAccount and ClusterRoleBinding** joining it to that role.
- [ ] **Step 3: PVC.** 10Gi, `ReadWriteOnce`, default StorageClass.
- [ ] **Step 4: Deployment.** One replica, strategy `Recreate`, the ServiceAccount above. Security context as in Global Constraints, plus `runAsNonRoot`, `fsGroup: 1000`, seccomp `RuntimeDefault` and `allowPrivilegeEscalation: false`. Required node affinity: `node-role.kubernetes.io/control-plane` `DoesNotExist`. Requests 100m CPU and 512Mi memory; limit 4Gi memory. PVC at `/home/node`, `emptyDir` at `/tmp`. No ports and no probes.
- [ ] **Step 5: Validate without changing the cluster.** The namespace does not exist yet, so check against `default`:

```bash
for f in kubernetes/apps/claude-code/*.yaml; do
  sed 's/namespace: claude-code$/namespace: default/' "$f" | kubectl apply --dry-run=server -f -
done
```

Expected: five lines ending `created (server dry run)`. Then `grep -rnE 'secrets|"\*"|create|update|patch|delete' kubernetes/apps/claude-code/clusterrole.yaml` finds no rule entries.
- [ ] **Step 6: Commit.** `Add Claude Code manifests`

### Task 3: Documentation

**Files:**
- Create: `kubernetes/apps/claude-code/README.md`
- Modify: `README.md` (add a row to "Projects Running on This Lab", a row for `images/` in the folder table, and a node in the architecture diagram)

- [ ] **Step 1: Write the app README** in the first-person style of `kubernetes/apps/uptime-kuma/README.md`. Cover: what it is; what it can and cannot access; connecting (`kubectl exec -it -n claude-code deploy/claude-code -- tmux new -A -s main`); first login; the pull request flow; adding and removing a machine (Task 7); upgrading with a new tag; the known limits from the spec; and full removal. Removal must say that deleting the folder from Git leaves the objects running, because prune is off and the ApplicationSet preserves resources.
- [ ] **Step 2: Check.** Every relative link resolves, and `git diff main | grep -E '192\.168\.[0-9]+\.[1-9]'` prints nothing.
- [ ] **Step 3: Commit.** `Document the Claude Code pod`

### Task 4: GitHub guardrails (needs the user's yes)

- [ ] **Step 1: Turn off GitHub Actions** for `jaydendh/Homelab`. Verify that `gh api repos/jaydendh/Homelab/actions/permissions` shows `"enabled":false`.
- [ ] **Step 2: Create two active rulesets.** Bypass list on both: the Repository admin role only, always.
  - `protect-main`, on the default branch: restrict updates, require a pull request, block force pushes, block deletion. With updates restricted, only a bypass actor can change `main`, even when a pull request is open.
  - `protect-tags`, on all tags: restrict creation and updates.
- [ ] **Step 3: Verify** with `gh api repos/jaydendh/Homelab/rulesets` and by reading the ruleset's `bypass_actors`. Expected: one entry in each ruleset, of type `RepositoryRole`.
- [ ] **Step 4: Make Argo CD follow the branch by its full name.** `kubectl apply -f kubernetes/argocd/applicationset.yaml`, then confirm that the live `uptime-kuma` Application shows `refs/heads/main`, Synced and Healthy. Do this before Task 6 adds the deploy key.

### Task 5: Publish and deploy (needs the user's yes)

- [ ] **Step 1: Push the image** as `ghcr.io/jaydendh/claude-code-pod:0.1.0`. The user signs in to GHCR if Docker asks, and confirms that the package is marked private.
- [ ] **Step 2: Confirm it is private, then create the pull Secret.** `DOCKER_CONFIG=$(mktemp -d) docker manifest inspect ghcr.io/jaydendh/claude-code-pod:0.1.0` is refused. The user creates a classic token with only `read:packages`, creates the `claude-code` namespace, and creates the Secret `ghcr-pull` of type `docker-registry` in it, entering the token at a hidden prompt in their own terminal.
- [ ] **Step 3: Push the branch, then merge it into `main`.** Within about 3 minutes, Argo CD shows `claude-code` as Synced and Healthy, and the pod is on `jayden2` or `jayden3`.
- [ ] **Step 4: Check permissions** with `kubectl auth can-i`, using `--as=system:serviceaccount:claude-code:claude-code`:

| Check | Expected |
|---|---|
| `list pods -A`, `get pods --subresource=log -A`, `list applications.argoproj.io -A` | yes |
| `get secrets -A`, `list secrets -A`, `create pods -A`, `create pods --subresource=exec -A`, `delete deployments.apps -A` | no |

Then, inside the pod, `kubectl get nodes` lists three nodes and `kubectl get secrets -A` is Forbidden.
- [ ] **Step 5: Check persistence.** Create `~/persist-test`, run `kubectl rollout restart deploy/claude-code -n claude-code`, confirm the file is still there, then remove it. Also create a throwaway SSH key before the restart and confirm that it is still mode 0600 and loads afterwards.
- [ ] **Step 6: Check reconnecting.** Start a `tmux` session running `sleep 600`, close the terminal, reconnect, and confirm it is still running.

### Task 6: Login and the pull request flow (hands-on, the user drives)

- [ ] **Step 1:** The user runs `claude` in the pod and signs in through their own browser. `/mcp` then lists no claude.ai connectors.
- [ ] **Step 2:** The user generates a key in the pod (`ssh-keygen -t ed25519 -f ~/.ssh/homelab_deploy`) and adds the **public** half to the Homelab repository as a deploy key with write access.
- [ ] **Step 3:** Point `github.com` at that key in `~/.ssh/config`, compare the host fingerprint with the one GitHub publishes, clone the repository, and set a Git name and email chosen by the user.
- [ ] **Step 4: Prove the guardrail.** On `main` in the pod, run `git commit --allow-empty -m test` and `git push`. Expected: rejected by the ruleset. Then `git push origin HEAD:refs/tags/main`. Expected: also rejected. **If either succeeds, stop and delete the deploy key.** Then run `git reset --hard origin/main`.
- [ ] **Step 5: Prove the normal path.** Claude makes a one-line README change on a branch and pushes it. The user opens the pull request. **Before merging**, push that same commit straight to `main` from the pod (`git push origin HEAD:main`). Expected: rejected; if not, stop and delete the deploy key. The user then checks the diff and merges it.

### Task 7: First machine over SSH (hands-on, the user drives)

- [ ] **Step 1:** The user picks one machine and generates a second key in the pod, `~/.ssh/homelab_hosts`.
- [ ] **Step 2:** On that machine, the user creates a `claude` user with a locked password and no `sudo` or `docker` group, and installs the public key with the `restrict,pty` options.
- [ ] **Step 3: Verify from the pod.** `ssh claude@<host> id` works, and `ssh claude@<host> sudo -n true` fails.
- [ ] **Step 4:** Correct the README's add and remove steps if they differed in practice.
