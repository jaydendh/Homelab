# 🗂️ Roadmap sync to Anytype on k3s

> A small Node.js program that copies the tasks of my private roadmap on GitHub into a Roadmap space in Anytype every 5 minutes, next to a headless Anytype client signed in as a bot.

This project is part of my [Homelab](../../../README.md). My roadmap is a private GitHub repository with one Markdown file per area (see the [progress dashboard](../roadmap-progress/README.md)). This app copies its tasks into a **Roadmap** space on my own [Anytype server](../anytype/README.md), so that I can see them on my phone. Later steps let Claude pick my tasks for the week and for today in that space. It is managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder. The design is in [the roadmap agent design](../../../docs/superpowers/specs/2026-12-23-roadmap-agent-design.md).

**Stage 1 never writes to the roadmap.** The GitHub key can only read.

---

## 📌 Overview

| | |
|---|---|
| **App** | The program in [app/](app): `sync.mjs` and five modules, Node.js with only its standard library |
| **Anytype client** | [anytype-cli](https://github.com/anyproto/anytype-cli) `v0.5.4`, installed on the volume by an init container and checked by SHA-256 |
| **Image** | `node:24.24.0-alpine3.25`, pinned by digest, for all three containers. The program is mounted from a ConfigMap, so no image to build. It needs Node.js 24.2 or newer |
| **Deployed by** | Argo CD, automated sync from this folder on `main` |
| **Address** | No web address. The Anytype API is the Service `anytype-api` (ClusterIP, port 31012), reachable only from the homelab session and the morning pick |
| **Needs** | A Secret `roadmap-sync` that is not in Git, a bot account, and an invite to the Roadmap space (the owner steps below) |
| **Storage** | One 5Gi `local-path` volume: the bot's account (`anytype`), the program (`bin`) and the sync's state (`sync`) |
| **Starts as** | A dry run. It changes nothing until I set `DRY_RUN` to `"0"` |
| **Time zone** | The variable `TIMEZONE` in [statefulset.yaml](statefulset.yaml): `America/Chicago` |

---

## 🗺️ How it works

```mermaid
flowchart TD
    G["api.github.com<br/>my private roadmap"] -->|"HTTPS, every 5 minutes, read-only key"| Y["Container sync<br/>node /app/sync.mjs"]
    Y -->|"HTTP, 127.0.0.1:31012, Anytype API key"| A["Container anytype<br/>anytype-cli serve, signed in as the bot"]
    A -->|"my Anytype server, network file from the Secret"| S["Anytype server<br/>the Roadmap space"]
    V["Volume roadmap-sync<br/>5Gi, local-path"] --- A
    V --- Y
    I["Init container<br/>installs the pinned anytype-cli"] --> V
    C["ConfigMap roadmap-sync-code<br/>built by Kustomize"] -->|"mounted at /app"| Y
    K["Secret roadmap-sync<br/>not in Git"] -->|"mounted at /secret"| Y
    K -->|"client-config.yml"| A
    H["Homelab session, morning pick"] -->|"Service anytype-api:31012<br/>allowed by the NetworkPolicy"| A
    Y -.->|"push after each run"| U["Uptime Kuma<br/>Push monitor"]
```

| Object | File | Question it answers |
|---|---|---|
| StatefulSet | [statefulset.yaml](statefulset.yaml) | What runs, how is it locked down, and which settings does it start with? |
| PersistentVolumeClaim | [pvc.yaml](pvc.yaml) | Where do the bot's account and the sync's state live? |
| Service | [service.yaml](service.yaml) | How do the picks reach the Anytype API? |
| NetworkPolicy | [networkpolicy-api.yaml](networkpolicy-api.yaml) | Who may reach it? |
| Kustomization | [kustomization.yaml](kustomization.yaml) | Which files belong together, and how is the ConfigMap built from `app/*.mjs`? |

### What was read from anytype-cli v0.5.4

I read these from the release page and the project's files at the tag `v0.5.4`, and checked the archive myself.

| Fact | Value | Where I read it |
|---|---|---|
| Linux amd64 asset | `anytype-cli-v0.5.4-linux-amd64.tar.gz`, with one file, `anytype` | The release's asset list |
| SHA-256 of the archive | `511b89f04a71c71ca0721d14eb6eabf96d389f101f1da69365201aa030580458` | The release's asset list, and `sha256sum` of my download |
| SHA-256 of the binary | `90458daa57b1b91c201e7ca98dc11f69072c4b1ad6068858f804c03e51a61f29` | `sha256sum` of the extracted file |
| glibc | Not needed. It is a fully static binary: it has no interpreter and no dynamic section, and the project's Makefile builds it with musl and `-static` | The ELF headers of the file, and the `Makefile` |
| Self-hosted network | `anytype auth create <name> --network-config <file>`. The path is saved in `~/.anytype/config.json` and used later | `SELF-HOSTED.md` and `cmd/auth/create/create.go` |
| Where the account lives | `HOME` decides: `~/.anytype` for the config and secrets, `~/.config/anytype` for the data. With `ANYTYPE_CLI_CREDENTIAL_BACKEND=private_file` the keys are private files under `~/.anytype/automation`, never an OS keyring. Without a keyring, it falls back to a private file by itself | `core/credentials/store.go` and `core/config/constants.go` |
| Start | `anytype serve --listen-address 0.0.0.0:31012`. It logs in to the saved account at start. The API starts once an account is logged in. `auth create` and `auth apikey create` talk to the running server | `README.md`, `cmd/serve/serve.go`, `core/serviceprogram/serviceprogram.go` |
| Other hostnames | `ANYTYPE_API_ALLOWED_HOSTS` must hold the names the API is reached by | `README.md` |

The environment variable `ANYTYPE_CLI_CREDENTIAL_BACKEND` is read from the source, not documented in the README. If a later version drops it, the fallback to a private file still holds in a pod with no keyring.

### The program's settings

Set in [statefulset.yaml](statefulset.yaml), under the container `sync`:

| Variable | Value | Meaning |
|---|---|---|
| `DRY_RUN` | `"1"` | A real run only when it is exactly `"0"`. Any other value is a dry run |
| `IMPORT` | `"0"` | The first import only when it is exactly `"1"` |
| `TIMEZONE` | `America/Chicago` | Weeks start on Monday 00:00 in this zone |
| `SPACE_NAME` | not set, so `Roadmap` | The space to sync into |
| `MAX_ARCHIVES`, `MAX_CHANGES` | not set, so `20` and `50` | The brake: a run that would archive more, or change more, stops until I tick **Allow this** |

The secret files it reads from `/secret`: `github-token`, `roadmap-repo`, `anytype-key`, and `kuma-push-url` (optional).

### Who owns which field

| Field | Owner | Notes |
|---|---|---|
| Title, body, **Roadmap ID**, **File**, **Heading**, **Place**, **Ticked in GitHub**, **Done on** | The sync | Rewritten from GitHub when they change there |
| **Done** (the checkbox) | The sync on a tick or untick in GitHub, and me | A tick I make in Anytype stays. It shows in the view "Not ticked in GitHub yet" |
| **List** (`Today`, `This week`, `Roadmap`), **Why** | Claude and me | The sync never writes them |
| The page **Sync status**, with its checkbox **Allow this** | The sync writes the page. I tick **Allow this** | Shows counts, the outcome of the last run and the first changes it plans |

The names are in [app/schema.mjs](app/schema.mjs) and nowhere else in the code.

---

## 🧩 Design Decisions

- **A StatefulSet, not a Deployment,** so that two copies never share the bot's data. The volume is still a separate PVC.
- **The bot never joins another space.** The three API keys are "all spaces" keys, because anytype-cli's README says a key limited to some spaces works only with the preview v2 API, which has a different body format. The bot "only has access to spaces it explicitly joins", so an all-spaces key on the bot still reaches only the Roadmap space. The limit sits on the bot, not on the key. **If the bot ever joins another space, every key can reach it.**
- **One image for three containers.** The Node.js Alpine image has a shell, `wget` and `tar` for the installer, and the static anytype-cli binary runs on it. One tag and digest to update.
- **The binary is checked twice.** The init container checks the archive's SHA-256, then the binary's. It skips the download when the installed file already matches, so a restart needs no network.
- **No probes.** The Anytype API only starts once the bot exists, so a probe would fail on a new install. A TCP probe could also be stopped by the NetworkPolicy. A container that dies is restarted by Kubernetes, and the sync tells Uptime Kuma after each run.
- **Locked down.** All three containers run as user 1000 with a read-only root, no capabilities, no privilege escalation, no Kubernetes token and the `RuntimeDefault` seccomp profile. `/tmp` is a scratch folder on the node's disk (at most 1Gi), so the root can stay read-only.
- **Each container gets only what it needs.** `anytype` (the third-party client that serves the network) sees only `client-config.yml` from the Secret, not the GitHub key. `sync` sees the whole Secret but only the volume's `sync` folder, not the bot's account. The pod-level `fsGroupChangePolicy: OnRootMismatch` stops kubelet from loosening the file permissions at each start, which would make anytype-cli refuse its credential files.
- **The Secret is optional and mounted as a folder.** The pod starts without it. The sync then ends with `sync could not start` and Kubernetes tries again, until the Secret has its keys. It reads the Secret only at start, so after changing it I delete the pod once.
- **A ConfigMap without a hash suffix.** Argo CD does not prune here, so each change would leave an old ConfigMap behind. After a change to `app/*.mjs`, I delete the pod once.
- **The NetworkPolicy lists who may come in.** Only pods labelled `app: claude-code` in the namespace `claude-code`, and pods labelled `app: roadmap-pick` in this namespace, may reach TCP 31012. The label `roadmap-pick` is for the morning pick, which comes later. Nothing else in the cluster or the lab can reach the API. Traffic inside the pod uses `127.0.0.1` and is not affected.
- **Never a proxy variable.** The program builds every address itself, never follows a redirect and ignores proxy settings from the environment, so no answer can send the GitHub key to another host.
- **What it never logs.** No key, no repository name and no task text. The log has counts and short reasons. The private Sync status page in Anytype may show task titles.

---

## 🧑‍💻 Owner steps

The homelab pod can only read the cluster and delete pods, so I run these on my PC. Each has PowerShell (Windows PowerShell 5.1) and Bash (Git Bash) commands. Angle brackets like `<invite link>` are placeholders. **I never paste a real value into a chat, a file in Git or a pull request.**

### 0. Before anything

1. Connect the phone and the PC to the Anytype server, as in the [Anytype README](../anytype/README.md#-connecting-a-device).
2. In the Anytype app, create a space called **Roadmap**.
3. On GitHub, tick the tasks in the roadmap that are already done, so the first import shows them as done.
4. Wait until Argo CD has synced this folder, so that the namespace `roadmap-sync` and the pod exist. The pod's `sync` container ends with an error until step 3 is done. That is expected.

### 1. The GitHub key and the Secret

Make a GitHub key like in the [progress dashboard's README](../roadmap-progress/README.md#-creating-the-key): fine-grained, **Contents: read-only**, only the roadmap repository, with an expiry date. It can be a new key with a new name, such as `homelab roadmap sync`.

The Secret `roadmap-sync` gets `github-token`, `roadmap-repo` and `client-config.yml` now. It gets `anytype-key` and `kuma-push-url` in steps 3 and 4. The file `client-config.yml` is the server's connection file, saved as in the Anytype README. It is not in Git because it holds addresses.

PowerShell (right-click to paste, press Enter if nothing happens):

```powershell
& {
  $repo = Read-Host "Repository (owner/repository)"
  $key = Read-Host "Token" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $b64 = { param($t) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t.Trim())) }
  $cfg = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\anytype-client-config.yml"))
  @{
    apiVersion = "v1"; kind = "Secret"
    metadata = @{ name = "roadmap-sync"; namespace = "roadmap-sync" }
    data = @{ "roadmap-repo" = (& $b64 $repo); "github-token" = (& $b64 $token); "client-config.yml" = $cfg }
  } | ConvertTo-Json -Depth 5 | kubectl create -f -
}
```

Bash. Git Bash cannot hand a process substitution (`<(...)`) to `kubectl.exe`, so this command only reads the real file. The repository and the token are added right after, with the "adding a key" block below, once with `NAME=roadmap-repo` and once with `NAME=github-token`:

```bash
kubectl -n roadmap-sync create secret generic roadmap-sync \
  --from-file=client-config.yml="$HOME/Downloads/anytype-client-config.yml"
```

It is `create`, not `apply`, because `apply` copies the whole Secret into an annotation. After it has all three keys (in Bash, after adding the two with the block below), delete the pod once so that the containers see it, and look at the new one:

```bash
kubectl -n roadmap-sync delete pod roadmap-sync-0
kubectl -n roadmap-sync get pod roadmap-sync-0
```

**It is not ready yet, and that is expected.** The container `anytype` runs without an account, and the container `sync` ends with an error and restarts until it has the key from step 3, so `READY` shows `1/2` and `sync` goes through `CrashLoopBackOff`. It becomes `2/2` after the pod is deleted at the end of step 3.

**Adding a key to the Secret later** (used in steps 3 and 4). It reads the Secret, adds one key and writes it back, so no value is an argument of a command. Set the name to `roadmap-repo`, `github-token` (Bash only, from step 1), `anytype-key` or `kuma-push-url`.

PowerShell:

```powershell
& {
  $name = "anytype-key"
  $key = Read-Host "Value for $name" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
  $val = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $s = kubectl -n roadmap-sync get secret roadmap-sync -o json | ConvertFrom-Json
  $s.data | Add-Member -NotePropertyName $name -NotePropertyValue ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($val.Trim()))) -Force
  $s | ConvertTo-Json -Depth 10 | kubectl replace -f -
}
```

Bash (needs `jq`):

```bash
NAME=anytype-key
read -rsp "Value for $NAME: " VAL; echo
# The value goes into jq through an environment variable, not an argument, so no process list shows it.
export V64="$(printf %s "$VAL" | base64 -w0)"
kubectl -n roadmap-sync get secret roadmap-sync -o json \
  | jq --arg n "$NAME" '.data[$n] = env.V64' \
  | kubectl replace -f -
unset V64 VAL
```

### 2. The bot

The bot is a separate Anytype account made by anytype-cli. **Its account key is the only way back into the account, and it is shown once.** I save it in my password manager, outside the cluster, and never in Git or a chat.

```bash
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype auth create roadmap-bot --network-config /secret/client-config.yml
```

The same command works in PowerShell and Bash. Then, in the Anytype app on my phone or PC, open the Roadmap space, choose **Invite** and copy an invite link. Join with it:

```bash
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype space join "<invite link>"
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype space list
```

The list must show only the Roadmap space. In the app, I approve the join request if it asks. **The bot never joins another space.** If I ever need it in another one, I make a second bot instead.

In PowerShell, the quotes around the link are needed, because the link has `&` in it.

### 3. The three API keys

Make three keys, one for the sync, one for the morning pick and one for the homelab session, so that each can be revoked alone. Each command prints its key once.

```bash
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype auth apikey create sync --all-spaces --read-write
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype auth apikey create pick --all-spaces --read-write
kubectl -n roadmap-sync exec -it roadmap-sync-0 -c anytype -- /data/bin/anytype auth apikey create homelab --all-spaces --read-write
```

**Why all spaces:** a key limited to some spaces works only with the preview v2 API, which has a different body format than the one this program speaks. Because the bot has joined only the Roadmap space, an all-spaces key still reaches only that space. The limit is the bot, not the key.

Add the `sync` key to the Secret as `anytype-key`, with the "adding a key" block above. The other two keys go in the Secrets of the later steps, so I keep them in my password manager for now. Then delete the pod once:

```bash
kubectl -n roadmap-sync delete pod roadmap-sync-0
kubectl -n roadmap-sync get pod roadmap-sync-0
kubectl -n roadmap-sync logs roadmap-sync-0 -c anytype
```

Wait about a minute before reading that log: the auto-login takes a few seconds, and it is retried. The log of `anytype` must then show the line `Successfully logged in using stored account key` (from anytype-cli's `serve`). Two other outcomes are stop signals: `No stored account key found, skipping auto-login` (the bot's files were not read at start) and `Failed to auto-login with account key after 3 attempts`. If I see either one, I stop and look before going on. Then `get pod` shows `2/2` within a minute or two, and `kubectl -n roadmap-sync logs roadmap-sync-0 -c sync` shows lines with counts only.

### 4. The Uptime Kuma Push monitor

1. In Uptime Kuma, choose **Add New Monitor**, type **Push**. Name it `roadmap-sync`. Set the **Heartbeat Interval** to `600` seconds (two rounds), and save.
2. Copy the push URL it shows. It holds a secret token.
3. Add it to the Secret as `kuma-push-url`, with the "adding a key" block, then delete the pod once.

The program pushes after each run. If it stops, or if a run fails, the monitor goes down. The key is optional: without it the program runs and pushes nothing.

### 5. Read the dry run

While `DRY_RUN` is `"1"`, the program reads GitHub and the Roadmap space and writes only the page **Sync status**. In the first round it also makes the type **Roadmap task** and its properties if they are not there. It makes no tasks. Within 5 minutes, I open the page **Sync status** in the Roadmap space and read it:

- the counts of tasks to create, update and archive, matching my roadmap and the [progress dashboard](../roadmap-progress/README.md) (done and total),
- the first changes it plans, which should be all creates,
- the outcome `dry-run` and no problem.

If it says a problem, I fix its cause first. Nothing is changed in any case.

### 6. Import, then go live

Both are pull requests, because the homelab pod cannot edit the cluster. In [statefulset.yaml](statefulset.yaml), under the container `sync`:

1. **The import:** set `DRY_RUN` to `"0"` and `IMPORT` to `"1"`. Merge. Argo CD restarts the pod. The program creates every task in the empty space, and saves its state before the first one, so a run that fails halfway carries on at the next round and makes no duplicates. Anytype limits how fast it takes writes (status 429). The program waits and tries again, up to 10 times for each request; if Anytype still says no, the run fails with "Anytype asked to slow down" and the next round continues. A big import can therefore take several rounds.
2. **Check the space:** the count of tasks matches the dry run. Tasks that were already ticked on GitHub are ticked (**Done**) but have **no Done on** date, on purpose: they were finished before the sync began, so they never count in a weekly report. Only what I tick after the import gets a **Done on** date.
3. **Back to normal:** set `IMPORT` back to `"0"`. Keep `DRY_RUN` at `"0"`. Merge.

> **Never set `IMPORT` to `"1"` again after the first import, unless the space is empty.** The program refuses when it sees synced tasks and no state file, but this warning belongs here too: a second import into a space that holds tasks would make every one of them twice.

The program reads `DRY_RUN` and `IMPORT` only at start, and a change to the StatefulSet restarts the pod by itself.

### 7. The views

In the Anytype app, in the Roadmap space, make these views over the type **Roadmap task**. The sync cannot make views.

| View | How |
|---|---|
| **Today** | **List** is `Today`, and **Done** is off |
| **This week** | **List** is `This week`, and **Done** is off |
| **Not ticked in GitHub yet** | **Done** is on, and **Ticked in GitHub** is off |
| **Roadmap** | Grouped by **File**, then **Heading**, ordered by **Place** |
| **Weekly reports** | A collection, empty for now. The weekly report goes in it |

### 8. Test the NetworkPolicy

A pod in another namespace must not reach the API. From a throwaway pod in `default`, this request must fail:

```bash
kubectl -n default run np-test --rm -it --restart=Never --image=busybox:1.37 -- wget -T 5 -O- http://anytype-api.roadmap-sync:31012/
```

The policy controller in k3s may drop the packets or reject them, so both a timeout (`wget: download timed out`) and `Connection refused` count as a pass. Only an HTTP answer, even an error page, means the NetworkPolicy is not enforced, and I stop and look. The `--rm` deletes the pod when it ends.

Then the positive check, from the homelab pod (it has `curl`, and cannot create pods). It is allowed to reach the API, so it must get an HTTP answer from the same address, such as `401` (no key sent):

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 http://anytype-api.roadmap-sync:31012/v1/spaces
```

If this one times out, the policy is too strict and the homelab session cannot use the API. The morning pick's path is tested with its own task.

---

## ✅ First run checks

The tests use a fake Anytype, so these things about the real Anytype API are not proven yet. I check them during steps 5 and 6, and if one is different I fix the fake and the code together, then deploy again:

- [ ] Does `GET /objects?type=` filter by type, and do archived objects appear in it? (The sync lists its tasks that way.)
- [ ] Does setting **Done on** to `null` clear the date?
- [ ] Can **Allow this** be set on the **Sync status** page through the API?
- [ ] Does `GET /types/{id}` include the properties, and does `PATCH` accept the links it already has?
- [ ] Does the first import hit the write rate limit (status 429)? How long does the import take? (anytype-cli has a rate limiter; I do not switch it off with `ANYTYPE_API_DISABLE_RATE_LIMIT`. The program waits and retries.)
- [ ] Does the object list include each object's properties (**Done**, **Roadmap ID**)? If it does not, the second round would see every task as missing.
- [ ] I delete one task in Anytype. Does the page then say "Deleted in Anytype: 1", and is the task not made again?
- [ ] Does the log of the `anytype` container show no API key? (The homelab session can read pod logs: `kubectl -n roadmap-sync logs roadmap-sync-0 -c anytype`.)
- [ ] The page says "In GitHub: N tasks in F files, D ticked". Does it match the progress dashboard?
- [ ] Is the **Sync status** page found right after it is created, so that the next round updates it and does not make a second page?
- [ ] How much memory does the `anytype` container use? The limit of 1Gi is a guess.

---

## 🧪 Tests

The tests run against a fake GitHub and a fake Anytype on free local ports, so they need no network, no key and no cluster. They need Node.js 24.2 or newer. From the root of the repository:

```bash
node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
```

The quotes matter: a bare folder name fails on Node.js 24. The pod's image has the same version family:

```bash
docker run --rm -v "<this folder>:/app:ro" -w /app node:24.24.0-alpine3.25 node --test 'tests/*.test.mjs'
```

---

## 🛠️ Changing the program

The pod reads `app/*.mjs` only when it starts. After a change is merged, I delete the pod once and check that the new one is Ready:

```bash
kubectl -n roadmap-sync delete pod roadmap-sync-0
kubectl -n roadmap-sync get pod roadmap-sync-0
```

A change to the settings in [statefulset.yaml](statefulset.yaml) restarts the pod by itself.

To update anytype-cli, I read the new release's page, change the URL and both SHA-256 values in the init container, and re-read the notes above. The pod then installs the new binary at its next start. The init container replaces `/data/bin/anytype` with the new file, so the old binary is gone.

---

## ⚠️ Known Limitations

- **Anytype's data still has no copy off its node.** The tasks can be rebuilt from GitHub, but **List**, **Why**, the pick notes and Focus would be lost. The bot's account key, saved outside the cluster, is how a new pod gets its account back.
- **A task I delete in Anytype stays deleted** until I restore it from the Bin. The sync does not make it again, and counts it on the Sync status page. When I restore it, the next run rewrites its fields from GitHub.
- **If I reword a line and move it to another heading in one edit,** it counts as a new task. The old one is archived and the new one has no **List** or **Why**.
- **Ticking in Anytype does not tick GitHub.** It shows in "Not ticked in GitHub yet", and I tick it on GitHub later. Stage 2 will do it.
- **The Anytype API v2 is a preview and may change.** anytype-cli is pinned, so nothing changes until I upgrade it.
- **The first run checks above are not done yet.** Until they are, the program has only been tested against a fake.
- **If the cluster is down at 06:00,** that morning's pick is skipped. Uptime Kuma says so.
- **The brake can stop a big change.** A run that would archive more than 20 tasks, or create or change more than 50, stops and says so on the Sync status page until I tick **Allow this**. A task that only moved (a new line above it, or a new heading) does not count toward the 50.
- **If the state file is lost, there is no copy.** The program then refuses to import again while synced tasks exist, and says so on the Sync status page. The way out is to empty the Roadmap space of its synced tasks (the Bin too) and import again with `IMPORT` at `"1"`. That loses **List** and **Why** on those tasks.
- **Data is tied to one node.** With `local-path`, the pod can only run on the node holding its volume.
- **A change to the program or the Secret needs one pod deletion.**
- **The GitHub key expires.** The status page and the Uptime Kuma monitor show the error, and I replace the key by hand.
- **The memory limits are guesses.** The `anytype` container has 1Gi, and I measure it after the import.
