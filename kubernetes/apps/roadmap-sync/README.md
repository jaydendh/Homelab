# 🗂️ Roadmap sync to Anytype on k3s

> A small Node.js program that copies the tasks of my private roadmap on GitHub into a Roadmap space in Anytype every 5 minutes, next to a headless Anytype client signed in as a bot. Stage 2 sends the ticks I make in Anytype back to GitHub.

> **Retired on 2026-12-29.** [Setlist](https://setlist.crimsonbadger.org) replaces Anytype. The sync is stopped (`replicas: 0`) and the morning pick is suspended.
> The volume is kept, so setting it back in Git brings everything back. Deleting it comes later.

This project is part of my [Homelab](../../../README.md). My roadmap is a private GitHub repository with one Markdown file per area (see the [progress dashboard](../roadmap-progress/README.md)). This app copies its tasks into a **Roadmap** space on my own [Anytype server](../anytype/README.md), so that I can see them on my phone. Later steps let Claude pick my tasks for the week in that space. It is managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder. The design is in [the roadmap agent design](../../../docs/superpowers/specs/2026-12-23-roadmap-agent-design.md).

**Stage 1 never writes to the roadmap.** Its GitHub key can only read.

**Stage 2 (write-back) ticks or unticks a line in the roadmap when I tick or untick it in Anytype,** and adds a line to today's entry in `log.md`. It has its own setting, `WRITE_BACK_DRY_RUN`, which starts as a dry run that only lists the lines it would tick on the Sync status page, and its own key, which can write only to the roadmap repository. See [Stage 2: ticks go back to GitHub](#-stage-2-ticks-go-back-to-github).

---

## 📌 Overview

| | |
|---|---|
| **App** | The program in [app/](app): `sync.mjs` and eight modules (one of them, `writer.mjs`, is the one writer for check-offs), Node.js with only its standard library |
| **Anytype client** | [anytype-cli](https://github.com/anyproto/anytype-cli) `v0.5.4`, installed on the volume by an init container and checked by SHA-256 |
| **Image** | `node:24.24.0-alpine3.25`, pinned by digest, for all three containers. The program is mounted from a ConfigMap, so no image to build. It needs Node.js 24.2 or newer |
| **Deployed by** | Argo CD, automated sync from this folder on `main` |
| **Address** | No web address. The Anytype API is the Service `anytype-api` (ClusterIP, port 31012), reachable only from the homelab session and the morning pick. The Service `roadmap-lists` (port 80, inside the cluster only) serves the homepage card |
| **Needs** | A Secret `roadmap-sync` that is not in Git, a bot account, and an invite to the Roadmap space (the owner steps below) |
| **Storage** | One 5Gi `local-path` volume: the bot's account (`anytype`), the program (`bin`) and the sync's state (`sync`) |
| **Starts as** | A dry run. It changes nothing until I set `DRY_RUN` to `"0"`. Stage 2 has its own dry run: it writes nothing to GitHub until I also set `WRITE_BACK_DRY_RUN` to `"0"` |
| **Time zone** | The variable `TIMEZONE` in [statefulset.yaml](statefulset.yaml): `America/Chicago` |

---

## 🗺️ How it works

```mermaid
flowchart TD
    G["api.github.com<br/>my private roadmap"] -->|"HTTPS, every 5 minutes, read-only key"| Y["Container sync<br/>node /app/sync.mjs"]
    Y -.->|"stage 2: ticks made in Anytype, one commit on main,<br/>write key (only when WRITE_BACK_DRY_RUN is 0)"| G
    Y -->|"HTTP, 127.0.0.1:31012, Anytype API key"| A["Container anytype<br/>anytype-cli serve, signed in as the bot"]
    A -->|"my Anytype server, network file from the Secret"| S["Anytype server<br/>the Roadmap space"]
    V["Volume roadmap-sync<br/>5Gi, local-path"] --- A
    V --- Y
    I["Init container<br/>installs the pinned anytype-cli"] --> V
    C["ConfigMap roadmap-sync-code<br/>built by Kustomize"] -->|"mounted at /app"| Y
    K["Secret roadmap-sync<br/>not in Git"] -->|"mounted at /secret"| Y
    K -->|"client-config.yml"| A
    H["Homelab session"] -->|"Service anytype-api:31012<br/>allowed by the NetworkPolicy"| A
    P["CronJob roadmap-pick, 06:00<br/>Claude with Anytype's MCP tools"] -->|"Service anytype-api:31012<br/>networkpolicy-pick.yaml"| A
    W["Homepage pod"] -->|"Service roadmap-lists:80<br/>networkpolicy-lists.yaml"| Y
    Y -.->|"push after each run"| U["Uptime Kuma<br/>Push monitor"]
```

| Object | File | Question it answers |
|---|---|---|
| StatefulSet | [statefulset.yaml](statefulset.yaml) | What runs, how is it locked down, and which settings does it start with? |
| PersistentVolumeClaim | [pvc.yaml](pvc.yaml) | Where do the bot's account and the sync's state live? |
| Service | [service.yaml](service.yaml) | How do the picks reach the Anytype API? |
| NetworkPolicy | [networkpolicy-api.yaml](networkpolicy-api.yaml) | Who may reach it? |
| Service | [service-lists.yaml](service-lists.yaml) | How does the homepage reach the two lists? |
| NetworkPolicy | [networkpolicy-lists.yaml](networkpolicy-lists.yaml) | Who may read the lists (only the homepage)? |
| CronJob | [cronjob.yaml](cronjob.yaml) | What runs the morning pick, and when? |
| NetworkPolicy | [networkpolicy-pick.yaml](networkpolicy-pick.yaml) | Where may the pick's pod connect? |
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
| `WRITE_BACK_DRY_RUN` | `"1"` | Stage 2 writes ticks to GitHub only when this is exactly `"0"` and `DRY_RUN` is `"0"`. Any other value is a dry run: the Sync status page lists the lines it would tick, and nothing is written. `"0"` also needs `github-write-token` in the Secret, or the program does not start |
| `TIMEZONE` | `America/Chicago` | Weeks start on Monday 00:00 in this zone |
| `SPACE_NAME` | not set, so `Roadmap` | The space to sync into |
| `MAX_ARCHIVES`, `MAX_CHANGES` | not set, so `20` and `50` | The brake: a run that would archive more, or change more, stops until I tick **Allow this** |

The secret files it reads from `/secret`: `github-token` (read-only, for every read), `roadmap-repo`, `anytype-key`, `kuma-push-url` (optional), and `github-write-token` (only when `WRITE_BACK_DRY_RUN` is `"0"`, used only for the write-back's commit).

### Who owns which field

| Field | Owner | Notes |
|---|---|---|
| Title, body, **Roadmap ID**, **File**, **Heading**, **Place**, **Ticked in GitHub**, **Done on** | The sync | Rewritten from GitHub when they change there |
| **Done** (the checkbox) | The sync on a tick or untick in GitHub, and me | A tick I make in Anytype stays. It shows in the view "Not ticked in GitHub yet" until stage 2 writes it to GitHub, which then sets **Ticked in GitHub** too |
| **List** (`Today`, `This week`, `Roadmap`), **Why** | Claude and me | The sync never writes them |
| The page **Sync status**, with its checkbox **Allow this** | The sync writes the page. I tick **Allow this** | Shows counts, the outcome of the last run and the first changes it plans |

The names are in [app/schema.mjs](app/schema.mjs) and nowhere else in the code.

---

## 🏠 Today and This week on the homepage

The sync keeps the lists in memory after each run that read Anytype's tasks (also a dry run, a braked run or a run with no state yet) and serves them as small read-only JSON on port 8080 of the `sync` container. The [homepage](../homepage/README.md) draws This week as one card on its Anytype tab.

| Address | Gives |
|---|---|
| `GET /today.json` | The tasks whose **List** is **Today**, then a last row `<done> of <total> done`. No card reads it any more (there is no Today list). |
| `GET /week.json` | The tasks whose **List** is **This week** (or the old value **Today**, so no open task is hidden), then a last row `Done this week: <n>` (ticks since Monday 00:00 in `TIMEZONE`) |
| `GET /healthz` | `{"ok":true}` |

- **Rows.** Each task is `☐ <title>` or `☑ <title>` (a tick also gets the label `done`), sorted by file and then place, with titles cut at 80 characters. Archived tasks are left out. A list longer than 28 tasks shows 28, then `… and N more`, then the summary row.
- **Stale rule.** The last row says `synced <m> min ago`. If the last good read is more than 15 minutes old (three missed runs), or the sync has not run yet since it started, the card shows only `The sync hasn't run for <m> minutes` (or `The sync hasn't run yet`). A failed run leaves the old lists in place until then.
- **Who can see them.** The Service `roadmap-lists` (port 80 to 8080) is reachable only from the pods `app: homepage` in the namespace `homepage`, by [networkpolicy-lists.yaml](networkpolicy-lists.yaml). The policy sits next to `anytype-api`, which is unchanged. The homepage itself has no login, so anyone who can open it sees the task titles. I chose this on 2026-12-24.
- **When the stale line appears.** When the pod runs but its reads keep failing (Anytype or GitHub down), the lists turn stale after 15 minutes. A stopped pod shows the homepage's own error instead, and a restarted pod shows `The sync hasn't run yet` until its first good read.
- **Done this week** counts every task whose **Done on** falls on or after this Monday, archived or not. If the real API turns out not to list archived objects (an open first-run check below), the number can miss tasks archived this week.
- **Owner check: only the homepage can read the lists.** From the homelab pod, `curl -s --max-time 5 http://roadmap-lists.roadmap-sync/today.json` must time out or be refused, with no HTTP answer. The same address from the homepage's pod answers with JSON.
- **Not logged.** The logs carry counts only, never a title.
- Everything else is 404, and any method but GET is 405. The server starts only when the program runs for real, not in the tests.

---

## 🔁 Stage 2: ticks go back to GitHub

When I tick or untick a task in the Roadmap space, the next run (within 5 minutes) turns its line in the roadmap into `- [x]`, or back into `- [ ]`, and adds a line to today's entry in `log.md`. So the roadmap stays the one place that is always right. The rules are the table "Runs every 5 minutes" and its rules in [the Anytype design](../../../docs/superpowers/specs/2026-12-19-anytype-design.md), and stage 2 in [the roadmap agent design](../../../docs/superpowers/specs/2026-12-23-roadmap-agent-design.md). Only ticks go back; adding or rewording tasks in Anytype is not part of it.

### How it decides

It compares three versions: GitHub now, Anytype now, and how both looked after the last run (the tick the state file holds for each task, which is GitHub's at that run). A tick has only two values, so:

| On GitHub since the last run | In Anytype since the last run | What happens |
|---|---|---|
| Unchanged | Ticked or unticked | **Written to GitHub** (the write-back) |
| Ticked or unticked | Unchanged | Copied to Anytype (stage 1, as before) |
| Ticked | Ticked (or both unticked) | They agree. Nothing is written, and no log line |
| The line was reworded, or moved to another file | Ticked or unticked | **Changed on both sides, GitHub wins.** The new wording goes to Anytype, and my tick there is set back to GitHub's. Nothing is written, then or later: the match between the old line and the new one is a guess. If I still mean it, I tick it again |
| The line is in its file more than once, and the file's task lines changed (one added, removed, reworded or moved) | Ticked or unticked | **GitHub wins,** as above. Which copy is which is a guess then, and a guess could tick the wrong copy |
| The line was removed | Ticked or unticked | **GitHub wins.** The task is archived (stage 1) and nothing is written |

The Sync status page lists each task GitHub won, with why. A task held this way stays held, in the state file's `unsure` list, until a run sees both sides agree, so a run that stops partway, or the dry run, can never turn the guess into a write. A line that is in its file twice is written only while that file's task lines are exactly as they were (other text may change).

The ticks I made in Anytype during stage 1 (the view "Not ticked in GitHub yet") count as "ticked in Anytype", so the first real run writes them all. An untick works the same way: a task ticked on GitHub that I unticked in Anytype is unticked on GitHub. A task moved to another heading in the same file is the same line, so its tick goes through at once.

### What it writes, and nothing else

[app/writer.mjs](app/writer.mjs) is the one writer:

- **Only the box of each task line,** `[ ]` to `[x]`, or `[x]`/`[X]` to `[ ]`. Every other character and every other line stays as it was, the notes indented under a task too. It never adds, moves or deletes a task line. Before it sends anything, it compares the old and new text line by line and refuses if anything else would change.
- **One line per tick in today's entry of `log.md`** (`## YYYY-MM-DD`, today in `TIMEZONE`): `- Did: <title> (ticked in Anytype)` or `- Reopened: <title> (unticked in Anytype)`. If today has no entry yet, it makes one above the newest entry. It only adds lines: an untick leaves the earlier `Did` line where it is.
- **Never the files the sync does not read as tasks** (the README, `roadmap.md`, `focus.md`, `inbox.md`), nothing in a folder, and never a file that is not UTF-8 text. A byte order mark stays at the very start of the file, even when the new `log.md` entry goes first, and Windows line ends are kept.

### How it commits

- **One commit per run,** straight to `main`, with all of that run's ticks and their `log.md` lines, such as `Tick 2 tasks and untick 1 from Anytype`.
- **No author or committer is sent,** so GitHub puts the owner of the write key, me, as both. No Claude, no bot, no `Co-authored-by`.
- **Never a force-push.** It builds the commit on the commit it read and moves `main` with `force: false`. If I pushed in between, GitHub answers "not a fast forward", the commit is dropped, and the next run tries again from the new state. If a file changed between the sync's read and the writer's, that is the same conflict, found before anything is sent. A conflict is normal, so that run still reports to Uptime Kuma.
- **The commit comes first,** then the Anytype updates, worked out from GitHub as it is after the commit. So the task gets **Ticked in GitHub** and **Done on** in the same run and leaves "Not ticked in GitHub yet". If the commit does not land, stage 1 goes ahead with GitHub as it was read, and my tick waits in Anytype for the next run.
- **A commit that lands is saved at once.** Before Anytype is told, the state file records the new tick, and marks the task (`written`) so that the next run sets **Ticked in GitHub** if this run stops partway. Without that, an untick I then made on GitHub would look like a tick still to write, and it would be written twice.
- **A lost answer is checked.** If GitHub's answer to moving `main` does not arrive, the writer reads `main` again: if it is the new commit, the tick counts as written. If that read fails too, the page says the write failed; the commit may still be there, and the next run sees it on GitHub.

### Safety

- **The brake counts the write-backs with the other changes.** A run that would change more than 50 tasks (`MAX_CHANGES`) stops, writes nothing to GitHub or Anytype, and lists the ticks on the Sync status page with the rest. **Allow this** then lets exactly those through, the write-backs included. A task counts once, even when Anytype also gets its Done on stamp in the same run. During the dry run the write-backs are left out of the brake and its fingerprint, so stage 1 brakes exactly as before, and a pending **Allow this** stays good.
- **Missing is not unticked.** A task counts only if Anytype listed it with its own **Roadmap ID**, so an answer without properties can never look like an untick.
- **A failed write is loud.** If GitHub refuses the write key, cannot be reached, or refuses the push to `main` (a protected branch), stage 1 still applies, the Sync status page says why, and the run does **not** report to Uptime Kuma, so the monitor goes down.
- **Two keys.** Every read still uses the read-only `github-token`. The write key, `github-write-token`, is read only when `WRITE_BACK_DRY_RUN` is `"0"`, and only the writer uses it. The `anytype` container never sees either.
- **The pod log** says only counts and a fixed reason, such as `write-back dry run: 3 to tick, 1 to untick, 0 held`, never a title. The private Sync status page shows the titles.

### The dry run

While `WRITE_BACK_DRY_RUN` is not `"0"`, every run writes nothing to GitHub, and the Sync status page lists, under **Would tick in GitHub**, each line it would change (`- tick: <title> (<file>)` or `- untick: ...`), and each task that changed on both sides, with what a real run does (GitHub wins, and the tick in Anytype is set back). In the dry run, that tick stays in Anytype, and the task stays listed as changed on both sides until it agrees with GitHub. That list should match the view **Not ticked in GitHub yet**, plus any unticks.

### The one writer, for the next callers

The Team workspace sync agent and later the notes app send their ticks through `writeCheckOffs` in [app/writer.mjs](app/writer.mjs), so every tick follows the same rules, and two writers that race on `main` end in a conflict, never an overwrite. A call gives:

| Field | Meaning |
|---|---|
| `changes` | `[{ file, line, nth, done, title, blob }]`: the top-level file, the task's text after its box (as `tasks.mjs` reads it, `task.raw`), which of the lines with that text (`0` for the first), tick or untick, the title for `log.md`, and optionally the file's blob sha as the caller read it (if the file changed since, the whole call is a conflict) |
| `date`, `source` | Today's date for `log.md`, and where the tick came from, for the log line and the commit message ("the Team workspace") |
| `max` | At most this many changes in one call, 50 by default. A caller raises it only after its own brake |

It returns what it applied, and what it skipped and why (already in that state, or the line is not there), or throws a conflict (try again later) or an error with a fixed reason. The caller brings its own key and its own brake.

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

If this one times out, the policy is too strict and the homelab session cannot use the API. The morning pick's path is tested in the "Morning pick" section.

### 9. Stage 2: the dry run, the write key, then live

The dry run needs no key and no step: once this folder is deployed with `WRITE_BACK_DRY_RUN` at `"1"` (and the pod deleted once, so it loads `writer.mjs`), every run lists what it would tick.

1. **Read the dry run for a few days.** On the page **Sync status**, the section **Would tick in GitHub** lists each line, with its file. It must match the view **Not ticked in GitHub yet**, plus any task I unticked in Anytype. The page also lists the tasks that changed on both sides. Nothing is written to GitHub. If the stage 1 brake is holding (more than 50 changes), the page says so as before; the dry run does not change what **Allow this** lets through.
2. **Make the write key.** On GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**. Name it `homelab roadmap write-back`, give it an expiry date, **Resource owner** me, **Repository access: Only select repositories** with the roadmap repository and nothing else. Under **Repository permissions**, set **Contents** to **Read and write** (**Metadata: Read-only** comes with it). No other permission. It is a new key, so the read-only `github-token` stays, and each can be revoked alone.
3. **Add it to the Secret** as `github-write-token`, with the "adding a key" block in step 1 (`$name = "github-write-token"` in PowerShell, `NAME=github-write-token` in Bash), then delete the pod once. While `WRITE_BACK_DRY_RUN` is `"1"`, the program does not even read it.
4. **Go live** with a pull request that sets `WRITE_BACK_DRY_RUN` to `"0"` in [statefulset.yaml](statefulset.yaml). Merge it; Argo CD restarts the pod. **The key must be in the Secret first:** without it the program stops with `sync could not start: /secret/github-write-token is missing`, and stage 1 stops with it.
5. **Check the first commit** on GitHub: one commit, `Tick N tasks from Anytype`, with me as author and committer and nothing about a bot. Only boxes changed in the task files, and `log.md` got one line per tick under today. In Anytype, **Not ticked in GitHub yet** is empty. If that first run would write more than 50, it brakes and lists them, and **Allow this** lets exactly those through.
6. **To stop it,** set `WRITE_BACK_DRY_RUN` back to `"1"`. To cut it off at once, revoke the key on GitHub: each run then says `GitHub refused the write key` on the page and skips Uptime Kuma, and stage 1 goes on.

---

## 🌅 Morning pick

Every day at 06:00 America/Chicago the CronJob `roadmap-pick` starts one pod. It first runs a cheap check, [pick/precheck.mjs](pick/precheck.mjs), which reads the Roadmap space (no Claude) and prints one word: `weekly` (no pick note dated this Monday or later starts with the line "Week's first pick", so this is the week's first pick), `refill` (the week's first pick has run and **This week** has no open task, so I finished everything and want the next 10) or `skip` (anything else). On `skip` the pod pushes to Uptime Kuma, says "nothing to pick" and stops without starting Claude. On `weekly` or `refill` it runs Claude without a chat. If the check cannot ask Anytype it prints `error` and the run counts as failed. Claude gets only Anytype's MCP tools (no shell, no files, no web) and reads its instructions from [coach/SKILL.md](coach/SKILL.md). It picks the 10 tasks for **This week** (the whole week's picks on `weekly`, the next 10 on `refill`) and writes the pick note. When Claude ends well **and the pick note for today exists in the Roadmap space**, [pick/pick.sh](pick/pick.sh) calls the Uptime Kuma push URL.

| File | What it does |
|---|---|
| [cronjob.yaml](cronjob.yaml) | The schedule, the pinned image, the Secret as environment variables, a read-only root filesystem with `HOME` and `/tmp` on throwaway volumes. `backoffLimit: 0`: a failed pick is not retried, the next morning is the next try. `startingDeadlineSeconds: 900`: a missed morning is skipped. |
| [pick/pick.sh](pick/pick.sh) | Runs `claude -p` with `--tools ""` (no built-in tools), `--strict-mcp-config` and only [pick/mcp.json](pick/mcp.json), `--allowedTools mcp__anytype`, and the instructions through `--append-system-prompt-file`. Claude exits 0 even when every Anytype call failed, so after exit code 0 the script runs [pick/check.mjs](pick/check.mjs), which asks the Anytype API for a page named `Pick note <today's date>` (a suffix such as `(2)` is fine) in the Roadmap space. It pushes to Uptime Kuma only when the note is found. The log shows only three safe fields of Claude's answer (`subtype`, `is_error`, `num_turns`), never its text, so no task text reaches the pod log. |
| [pick/precheck.mjs](pick/precheck.mjs) | The cheap check before Claude: looks for a pick note this week whose first line is exactly "Week's first pick", and counts the open tasks on **This week** (the old value `Today` counts too). Prints `weekly`, `refill` or `skip`, or `error` with exit 1. Never prints a key or task text. If the roadmap or Focus has nothing left to pick, `refill` starts Claude every morning and a pick note is written each time (harmless). |
| [pick/check.mjs](pick/check.mjs) | The note check above. It prints one short fixed reason and exits 1 when the note is missing or Anytype cannot be asked. |
| [pick/mcp.json](pick/mcp.json) | One MCP server, `@anyproto/anytype-mcp@2.0.3`, pointed at the Service `anytype-api`. The key comes from the environment. It is started through `env -u CLAUDE_CODE_OAUTH_TOKEN -u KUMA_PUSH_URL`, and `npm_config_ignore_scripts` is `true`, so the package's install scripts do not run. The wrapper keeps the Claude token and the push URL out of the server's own environment, but **it is not a wall**: code running as the same user in the pod can still read them through `/proc` (the `claude` process and `sh pick.sh` hold them). The real fix is to bake the package into the image, with no run-time fetch, as the [claude-code README](../claude-code/README.md) says. |
| [networkpolicy-pick.yaml](networkpolicy-pick.yaml) | The pod may reach only DNS, the sync pod on 31012, Uptime Kuma on 3001, the agent office on 8000 (see [In the agent office](#-in-the-agent-office)), and the internet outside the private ranges. |

The image is `ghcr.io/jaydendh/claude-code-pod:0.1.0`, pinned by digest too. After a new release of that image, I change the tag and the digest together.

> **The Claude token is the one exception to "the Claude login never goes in a Secret".** A job with no chat cannot sign in by hand, so it uses a long-lived token made with `claude setup-token`. To revoke it, I remove the token in my Claude account's settings; that is what stops it working. Then I delete the Secret key. A new token is a separate step: `claude setup-token` again, and a new Secret. The token only lets Claude run on my plan; it holds no access to Anytype or the cluster.

### Owner steps

1. **The token.** On the PC, run `claude setup-token`, and sign in when asked. It prints a token once. I keep it in my password manager and do not paste it anywhere else.
2. **The Anytype key.** The `pick` API key from step 3 above (all spaces, on the bot, as the other two keys).
3. **A second Push monitor in Uptime Kuma.** Type **Push**, name `roadmap-pick`, **Heartbeat Interval** `93600` seconds (26 hours: one morning plus a margin; the job pushes every morning, also when it has nothing to pick), save, and copy the push URL. Use the in-cluster form of it, because the pod may not reach private addresses and a name such as `uptime.home.lan` resolves to one:
   `http://uptime-kuma.uptime-kuma.svc.cluster.local:3001/api/push/<token>` (keep the path and query that Uptime Kuma shows after `/api/push/`).
4. **The Secret.** The values never go on a command line. The Kuma URL must be the in-cluster form from step 3.

   PowerShell (right-click to paste, press Enter if nothing happens):

   ```powershell
   & {
     $plain = {
       param($s)
       $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
       $v = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
       [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
       $v
     }
     $b64 = { param($t) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t.Trim())) }
     $ct = & $plain (Read-Host "Claude token" -AsSecureString)
     $ak = & $plain (Read-Host "Anytype key (pick)" -AsSecureString)
     $ku = & $plain (Read-Host "Kuma push URL (in-cluster form)" -AsSecureString)
     @{
       apiVersion = "v1"; kind = "Secret"
       metadata = @{ name = "roadmap-pick"; namespace = "roadmap-sync" }
       data = @{ "claude-token" = (& $b64 $ct); "anytype-key" = (& $b64 $ak); "kuma-push-url" = (& $b64 $ku) }
     } | ConvertTo-Json -Depth 5 | kubectl create -f -
   }
   ```

   Bash (needs `jq`; the values go into jq through environment variables, so no process list shows them):

   ```bash
   read -rsp 'Claude token: ' CT; echo
   read -rsp 'Anytype key (pick): ' AK; echo
   read -rsp 'Kuma push URL (in-cluster form): ' KU; echo
   export CT64="$(printf %s "$CT" | base64 -w0)" AK64="$(printf %s "$AK" | base64 -w0)" KU64="$(printf %s "$KU" | base64 -w0)"
   jq -n '{apiVersion: "v1", kind: "Secret", metadata: {name: "roadmap-pick", namespace: "roadmap-sync"},
          data: {"claude-token": env.CT64, "anytype-key": env.AK64, "kuma-push-url": env.KU64}}' \
     | kubectl create -f -
   unset CT AK KU CT64 AK64 KU64
   ```

5. **Merge, then the first Focus.** Merge the pull request (the homelab chat drops once). Then, in the homelab chat, ask it to draft the Focus from the Roadmap space, correct the draft, and tell it that it is right. A run before that only writes a "Focus is missing" pick note and leaves the lists alone. The first run after it (the test job or 06:00) counts as the week's first pick, and writes an almost empty report for last week, because nothing had a **Done on** date before the import.
6. **A test run**, after Argo CD has deployed the merge and the Focus is right:

   ```bash
   kubectl -n roadmap-sync create job --from=cronjob/roadmap-pick pick-test
   kubectl -n roadmap-sync logs -f job/pick-test
   ```

   The log shows a line `claude: subtype=... is_error=... num_turns=...`, then must end with `pick done` and `pushed to Uptime Kuma`. If it says `pick failed: the note check failed`, nothing was pushed, and the line `check failed: <reason>` just above it says why (no note found after 4 tries 5 seconds apart, Anytype not reachable, or a refused key). Then I open the pick note in the Roadmap space and read it: **This week** holds at most 10 open tasks, each with a **Why**. If the job fails, I check two things first: that Anytype accepts the request's `Host` header (`anytype-api.roadmap-sync.svc.cluster.local:31012`, with the port; the API allows that name, and if it refuses the form with the port, I tell Claude and we fix it), and that the model name `sonnet` is accepted. A test run in the middle of the week may print `nothing to pick` and push: the pre-check found nothing due, and Claude did not run. That is correct. When done, `kubectl -n roadmap-sync delete job pick-test`.
7. **The NetworkPolicy test.** From a throwaway pod with the label `app=roadmap-pick` (so the same policy applies), the sync API must answer, a lab address or another pod must not, and the internet must. The test looks for an HTTP answer, because `wget` also exits with an error on a 401 or 404, which would look like "blocked". The target of the second request must be something the policy does **not** allow (so not the Uptime Kuma pod on 3001, and not the sync pod on 31012):

   ```bash
   kubectl -n roadmap-sync run pick-np-test --rm -it --restart=Never --labels=app=roadmap-pick \
     --image=busybox:1.37 -- sh -c '
     wget -T 5 -S -O /dev/null http://anytype-api.roadmap-sync:31012/v1/spaces 2>&1 | grep -q "HTTP/" && echo "sync API: reachable (expected)" || echo "BAD: sync API NOT reachable";
     wget -T 5 -S -O /dev/null http://<a lab address or another pod>:<port>/ 2>&1 | grep -q "HTTP/" && echo "BAD: reached" || echo "blocked (expected)";
     wget -T 5 -S -O /dev/null https://example.com/ 2>&1 | grep -q "HTTP/" && echo "internet: reachable (expected)" || echo "BAD: internet NOT reachable"'
   ```

   Any line starting with `BAD` means I stop and look: a reached lab address means the egress policy is not enforced, and an unreachable sync API or internet means it is too strict.

---

## 🏢 In the agent office

The sync and the morning pick show up in the [agent office](../agent-office/README.md) as people on their own floor, the machine `roadmap`:

| Who | How it reports | What it shows |
|---|---|---|
| **roadmap-bot** (orange, helmet) | [app/office.mjs](app/office.mjs), called from `sync.mjs`. It reports as a helper of a fixed session, because the office draws a session as a plain "claude" and only a helper with a team member's name as that member. In each run: the team is sent again (the office keeps teams only in memory), the helper arrives, reads, types while it applies changes, and the helper and the session leave, even after a failed run. On SIGTERM it says goodbye once, and nothing after it | The fixed words "syncing the roadmap", "Reading GitHub and Anytype" and "Editing N changes". Never a key, the repository's name or task text |
| **The morning pick's Claude** | The same office hook as the homelab pod ([pick/office/office-hook.mjs](pick/office/office-hook.mjs), a copy under a test), with the settings block [pick/office/70-office.json](pick/office/70-office.json) in `/etc/claude-code/managed-settings.d` (read-only) and `--machine roadmap` | The hook's usual cleaned fields (tool names, short descriptions). The pick has no built-in tools, so it mostly shows Anytype's MCP tools as busy |

- **A plain "claude" figure shows up too.** The office makes the helper's parent session by itself, so a plain "claude" figure is on the floor for the few seconds each run lasts, next to roadmap-bot. A cleaner way would be a change to the office (another app and image), which is not done.
- **Every call is optional.** Both read the token from the optional Secret `agent-office-token` (key `OFFICE_TOKEN`) in this namespace. Without it nothing is sent and nothing fails. Every call gives up after 2 seconds, never throws, never logs, and a run never waits for it.
- **The team list.** The office replaces a machine's whole team at each `PUT /api/team`, and the hook sends one at every session start, read from `~/.claude/agents`, which is empty in the pick's pod. So the pick would remove roadmap-bot every morning. The settings therefore pass `--agents-dir /etc/agent-office/agents`, a folder from [pick/office/roadmap-bot.md](pick/office/roadmap-bot.md) with the same fields `office.mjs` sends. I chose this over "send no team", because the hook has no such switch and the copy of the script stays identical to the original. A test checks that the file and `office.mjs` describe the same person.
- **Egress.** [networkpolicy-pick.yaml](networkpolicy-pick.yaml) allows TCP 8000 (the office's container port) to pods `app: agent-office` in the namespace `agent-office`, and nothing more. The sync pod has no egress policy.
- **Copies.** After a change to `images/agent-office/hook/office-hook.mjs` or `settings-example.json`, `node kubernetes/apps/roadmap-sync/tests/office-copies.test.mjs --renew` renews the script's copy (the settings are edited by hand, and the test says what differs). After a change to `pick/office/`, the next pick uses it. After a change to `app/office.mjs`, I delete the sync pod once.

### Owner step: the office token

The office's token already exists as the Secret `agent-office-token` in `claude-code`. I copy it into `roadmap-sync` through a pipe, so the value is never printed, stored in a file or typed. After a new token (`new-token.ps1`), I do this again with `kubectl delete secret agent-office-token -n roadmap-sync` first. No pod needs a restart: both read the mounted file on every call, and the file updates by itself within a couple of minutes.

PowerShell:

```powershell
$t = kubectl -n claude-code get secret agent-office-token -o jsonpath='{.data.OFFICE_TOKEN}'
@{ apiVersion = 'v1'; kind = 'Secret'; metadata = @{ name = 'agent-office-token'; namespace = 'roadmap-sync' }; data = @{ OFFICE_TOKEN = $t } } |
  ConvertTo-Json -Depth 4 | kubectl create -f -
Remove-Variable t
```

Bash (Git Bash):

```bash
kubectl -n claude-code get secret agent-office-token -o json \
  | jq '{apiVersion: "v1", kind: "Secret", metadata: {name: "agent-office-token", namespace: "roadmap-sync"}, data: {OFFICE_TOKEN: .data.OFFICE_TOKEN}}' \
  | kubectl create -f -
```

The Secret's value stays base64 all the way. Neither command prints it, and `kubectl create` answers only `secret/agent-office-token created`. To check: `kubectl -n roadmap-sync get secret agent-office-token` lists it. In the office, roadmap-bot appears with the next sync run (within 5 minutes, once the mounted file has appeared).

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
- [ ] Does **List** come back as an option object with a name (the sync reads `select.name`)? Does **Done on**'s day part match the date the sync wrote?
- [ ] Do the two homepage cards show the right rows, and does the stale line appear (the pod runs but its reads keep failing)?
- [ ] How much memory does the `anytype` container use? The limit of 1Gi is a guess.
- [ ] Stage 2: does the first real commit show me as author and committer, and nothing else? (No author is sent, so GitHub uses the key's owner.)
- [ ] Stage 2: does the fine-grained key with **Contents: Read and write** let the writer read the ref, make the tree and the commit, and move `main`? A `403` on any of them means a missing permission.
- [ ] Stage 2: if I push at the same moment, does the page say `GitHub changed during the run`, and does the next run write the tick? Is `main` free of a rule that refuses direct pushes (the page would say `GitHub refused the push to main`)?

---

## 🧪 Tests

The tests run against a fake GitHub and a fake Anytype on free local ports, so they need no network, no key and no cluster. They need Node.js 24.2 or newer. From the root of the repository:

```bash
node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
node --test 'images/agent-office/hook/*.test.mjs'   # the hook, whose copy the morning pick uses
```

The tests of stage 2 are [tests/writer.test.mjs](tests/writer.test.mjs) (the writer on its own) and [tests/write-back.test.mjs](tests/write-back.test.mjs) (the sync: a tick, an untick, the dry run, a task changed on both sides, a line that is in its file twice, the brake, a push at the same moment, a commit followed by an Anytype failure, a refused key). The fake GitHub serves the Git data API on one branch, so a commit made in one run is what the next run reads.

On macOS, the tests of `pick.sh` fail, because it uses `date -d`, which GNU and busybox have and macOS does not. The Docker command below runs them in the pod's own image.

The quotes matter: a bare folder name fails on Node.js 24. To run them in the same Node.js version family, mount the root of the repository and run the same glob from there:

```bash
docker run --rm -v "<root of the repository>:/repo:ro" -w /repo node:24.24.0-alpine3.25 node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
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
- **Until `WRITE_BACK_DRY_RUN` is `"0"`, ticking in Anytype does not tick GitHub.** It shows in "Not ticked in GitHub yet", and on the Sync status page under **Would tick in GitHub**.
- **Only ticks go back to GitHub.** A task I add, reword or delete in Anytype stays an Anytype matter, as in stage 1. The 19 Dec design's "What I did" text in the log line, and adding tasks from Anytype, are not built.
- **A tick on a line I change on GitHub in the same 5 minutes is not written.** Reworded, moved to another file, removed, or, for a line that is in its file more than once, any change to that file's task lines: GitHub wins, the tick in Anytype is set back, and the Sync status page lists it. I tick it again if I still mean it.
- **One narrow case can write a tick twice.** GitHub takes the commit but its answer is lost, the writer's check of `main` fails too, and I untick that line on GitHub before the next run. That run then sees my Anytype tick as new and writes it again, with a second `Did` line.
- **The log line holds the task's title,** links shown as their text and cut at 300 characters, and the source. An untick adds a `Reopened` line; it does not take the `Did` line away.
- **The write-back's commits are not signed.** They carry my name because the key is mine.
- **The Anytype API v2 is a preview and may change.** anytype-cli is pinned, so nothing changes until I upgrade it.
- **The first run checks above are not done yet.** Until they are, the program has only been tested against a fake.
- **If the cluster is down at 06:00,** that morning's pick is skipped. Uptime Kuma says so.
- **The brake can stop a big change.** A run that would archive more than 20 tasks, or create or change more than 50, stops and says so on the Sync status page until I tick **Allow this**. A task that only moved (a new line above it, or a new heading) does not count toward the 50.
- **If the state file is lost, there is no copy.** The program then refuses to import again while synced tasks exist, and says so on the Sync status page. The way out is to empty the Roadmap space of its synced tasks (the Bin too) and import again with `IMPORT` at `"1"`. That loses **List** and **Why** on those tasks.
- **Data is tied to one node.** With `local-path`, the pod can only run on the node holding its volume.
- **A change to the program or the Secret needs one pod deletion.**
- **The GitHub key expires.** The status page and the Uptime Kuma monitor show the error, and I replace the key by hand.
- **The Claude login token expires after about a year.** Uptime Kuma's missed-pick alert is how I find out. Then I make a new one, as in the owner steps.
- **The pick can reach any public internet address.** Claude Code's tool settings (no built-in tools, only Anytype's) are what limit it, not the network.
- **Claude's judgement can be wrong.** The **Why** lines and the pick notes make it visible, and a pin overrides it.
- **The memory limits are guesses.** The `anytype` container has 1Gi, and I measure it after the import.
