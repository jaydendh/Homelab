# Anytype and Progress Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two new tabs on the homepage: one for the Anytype server, one with the progress of each roadmap area.

**Architecture:** The Anytype tab is only configuration in the homepage's ConfigMap, with numbers from Prometheus. The Progress tab is a `customapi` list that reads `progress.json` from a small Python program in the cluster, which counts the ticked tasks in the private roadmap through GitHub's API.

**Tech Stack:** Homepage v2.10.0, Prometheus, Python 3.15 (standard library only), Kustomize, Argo CD.

**Spec:** [2026-12-20-homepage-anytype-and-progress-tabs-design.md](../specs/2026-12-20-homepage-anytype-and-progress-tabs-design.md)

## Global Constraints

- This repository is public: no IP addresses, node names beyond those already there, tokens, or real names of roadmap areas, files or tasks. Examples use made-up areas (Cooking, Gardening).
- Commits carry only the owner's name. No mention of Claude or any assistant in commits or pull requests.
- Pods run as user 1000, with a read-only root, no capabilities, no privilege escalation and `RuntimeDefault` seccomp.
- Images are pinned to an exact version. Python: `python:3.15.3-alpine3.25`.
- Nothing is pushed without the owner's yes. The owner merges.

## Review Focus

1. A roadmap file with Windows line endings, nested tasks or `* [X]`: all count.
2. Tasks shown as an example inside a code block: they don't count.
3. GitHub is down for a few minutes, or for hours: old numbers for at most an hour, then an error.
4. The key expires: the card shows an error, and the program recovers by itself after the Secret is replaced.
5. A file whose name or content has unusual characters: the program keeps running.

---

### Task 1: The Anytype tab

**Files:**
- Modify: `kubernetes/apps/homepage/configmap.yaml` (`settings.yaml` and `services.yaml`)
- Modify: `kubernetes/apps/homepage/README.md`
- Test: `kubernetes/apps/homepage/test.sh`

**Interfaces:**
- Produces: the layout group `Anytype` on the tab `Anytype`, right after the Home groups. Task 3 adds its group directly below it.

- [x] **Step 1: Extend the test.** In `test.sh`, after the Dashboards checks: `/api/services` must contain `"href":"anytype:"` and `kube_statefulset_status_replicas_ready{namespace=\"anytype\"`, as that route returns them, and `settings.yaml` must contain `tab: Anytype`.
- [x] **Step 2: Run it.** `bash kubernetes/apps/homepage/test.sh`. Expected: `FAIL: /api/services lacks ...`.
- [x] **Step 3: Add the layout group** `Anytype` with `tab: Anytype`, `style: row`, `columns: 1`, between `Links` and `Grafana`.
- [x] **Step 4: Add the service group** `Anytype` with one card, `Anytype server`:
  - `href: "anytype:"` (without slashes: with them, the desktop app replaces an open note with an empty page), `target: _self`, a description that says a click opens the app
  - `namespace: anytype`, `app: anytype`, `podSelector: app=anytype`
  - an icon that exists in the icon set Homepage uses
  - a `prometheusmetric` widget with the same `url` as the other cards, `refreshInterval: 15000`, and these four metrics:

| Label | Query | Format |
|---|---|---|
| Answered, 24 h | `avg_over_time(max(kube_statefulset_status_replicas_ready{namespace="anytype",statefulset="anytype"})[24h:1m]) * 100` | percent, no decimals |
| Up for | `time() - max(kube_pod_start_time{namespace="anytype"})` | duration |
| Restarts | `sum(kube_pod_container_status_restarts_total{namespace="anytype"})` | number |
| Memory | `sum(container_memory_working_set_bytes{namespace="anytype",container!=""})` | bytes |

- [x] **Step 5: Run the test.** Expected: `all checks passed`.
- [x] **Step 6: Update the README:** the number of tabs, and a short section for the new one, with what the dot can and can't see.

### Task 2: The program that counts

**Files:**
- Create: `kubernetes/apps/roadmap-progress/progress.py`, `kustomization.yaml`, `deployment.yaml`, `service.yaml`, `README.md`
- Test: `kubernetes/apps/roadmap-progress/tests/test_progress.py`

**Interfaces:**
- Produces: `GET http://roadmap-progress.roadmap-progress.svc.cluster.local/progress.json`, which returns `{"areas": [{"name": "Cooking", "done": 3, "total": 10, "percent": 30, "label": "3 of 10 (30%)"}]}`, sorted by name, or status 503 with `{"error": "<one of the fixed texts>"}`.
- Functions in `progress.py`: `count_tasks(text: str) -> tuple[int, int]` (done, total), `area_name(filename: str) -> str`, `fetch_areas(api: str, repo: str, token: str) -> list[dict]`, and a class `Progress(api, secret_dir, clock)` with `refresh() -> float` (seconds until the next try) and `response() -> tuple[int, dict]`.

- [x] **Step 1: Write the tests** with `unittest` and a fake GitHub (`http.server` on a free local port). They cover:
  - `count_tasks`: `- [ ]`, `- [x]`, `* [X]`, `+ [ ]`, numbered lists, indented tasks and Windows line endings count; `[ ]` in running text, `- [link](x)` and anything inside a code block with ``` or ~~~ don't.
  - `area_name("work-notes.md") == "Work notes"`.
  - The five skipped files, folders, files that aren't `.md`, and files without tasks are left out. 199 of 200 is 99%.
  - Requests carry the key and go only to the API. A redirect is an error, and the other address receives nothing.
  - No Secret: 503 `no key yet`, then it works as soon as the files exist, without a restart.
  - Status 401 or 403: `GitHub refused the key`. 404: `the roadmap was not found`. Anything else, a timeout included: `GitHub can't be read`.
  - After a success: the old numbers for up to 3600 seconds of failures, then 503. After a failure the next try is in 60 seconds, after a success in 600.
  - One file that fails makes the whole round fail, so the list never misses an area quietly.
  - Neither the answers nor the log contain the key, the repository's name, or a task's text. The log has no area names either.
- [x] **Step 2: Run them.** `python -m unittest discover -s kubernetes/apps/roadmap-progress/tests`. Expected: errors, because `progress.py` doesn't exist.
- [x] **Step 3: Write `progress.py`.** Standard library only. The Secret's files are `repo` and `token` in `/secret`, read before every check. Each request times out after 10 seconds, a file may be at most 1 MB, and a round reads at most 50 files. It listens on port 8080 and answers only `GET` on the two paths. The refresh runs in a background thread that survives any error. `SIGTERM` ends it at once.
- [x] **Step 4: Run the tests.** Expected: `OK`.
- [x] **Step 5: Write the manifests.** The namespace is `roadmap-progress`, like the folder. `configMapGenerator` makes the ConfigMap from `progress.py`, with `disableNameSuffixHash: true` like Anytype's, because Argo CD doesn't prune here. After a change to the program, delete the pod once. One copy, no ServiceAccount token, the Secret `roadmap-progress` as an optional volume, requests 10m and 32Mi, limit 96Mi, and probes on `/healthz`. The Service maps port 80 to 8080.
- [x] **Step 6: Check them.** `kubectl kustomize kubernetes/apps/roadmap-progress | kubectl apply --dry-run=client -f -`. Expected: one line per object, no errors. Run the program in the real image with the pod's restrictions: `/healthz` answers `ok` and `/progress.json` answers 503 `no key yet`.
- [x] **Step 7: Write the README:** what it does, what it never shows, how to create the key and the Secret without the key ending up on the screen or in the command history, how to replace it, and the errors with their meaning.

### Task 3: The Progress tab

**Files:**
- Modify: `kubernetes/apps/homepage/configmap.yaml`, `kubernetes/apps/homepage/README.md`
- Test: `kubernetes/apps/homepage/test.sh`
- Modify: `README.md` in the top folder (the list of apps)

**Interfaces:**
- Consumes: Task 1's `Anytype` group and Task 2's `progress.json`.

- [x] **Step 1: Extend the test:** `/api/services` must contain `dynamic-list`, `services.yaml` must contain the program's whole address (Homepage leaves it out of `/api/services`), and `settings.yaml` must contain `tab: Progress`. Run it. Expected: `FAIL`.
- [x] **Step 2: Add the layout group** `Roadmap` with `tab: Progress`, `style: row`, `columns: 1`, below `Anytype`, and the service group with one card: `customapi`, the address from Task 2, `refreshInterval: 300000`, `display: dynamic-list`, and the mappings `items: areas`, `name: name`, `label: label`.
- [x] **Step 3: Run the test.** Expected: `all checks passed`.
- [x] **Step 4: See it work.** Run Homepage locally with the program beside it, fed by the fake GitHub with made-up areas, and look at both tabs in a browser.
- [x] **Step 5: Update both READMEs.**

### Task 4: Go live

- [x] **Step 1:** Check the whole branch for IP addresses, keys, email addresses and roadmap content, and the commits for names other than the owner's.
- [x] **Step 2:** Ask the owner, then commit, push, and give them the link to open the pull request. The owner merges.
- [ ] **Step 3:** Argo CD shows `homepage` and `roadmap-progress` as Synced and Healthy. The Anytype tab shows its four numbers, and the Progress card shows an error, because there is no key yet.
- [ ] **Step 4:** The owner creates the key and the Secret with the steps in the README.
- [ ] **Step 5:** Within two minutes the Progress tab shows the areas. Compare the numbers with a count of the roadmap.
