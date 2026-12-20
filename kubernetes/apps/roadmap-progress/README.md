# 📊 Roadmap progress counter on k3s

> A small program that counts the finished and open tasks in my private roadmap on GitHub and serves only the totals, for the Progress tab on my homepage.

This project is part of my [Homelab](../../../README.md). My roadmap is a private GitHub repository with one Markdown file per area. Each file has a task list. This program counts the ticked and unticked tasks and hands the homepage one line per area, such as "Cooking 3 of 10 (30%)". It is managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder.

---

## 📌 Overview

| | |
|---|---|
| **App** | [progress.py](progress.py), one Python file with only the standard library |
| **Image** | `python:3.15.3-alpine3.25`. The program is mounted from a ConfigMap, so no image to build |
| **Deployed by** | Argo CD, automated sync from this folder on `main` |
| **Address** | `http://roadmap-progress.roadmap-progress.svc.cluster.local/progress.json`, inside the cluster only |
| **Used by** | The Progress tab of the [homepage](../homepage/README.md) |
| **Needs** | A Secret that is not in Git, with the roadmap's name and a read-only GitHub key |

`GET /progress.json` answers with the areas, sorted by name:

```json
{"areas": [{"name": "Cooking", "done": 3, "total": 10, "percent": 30, "label": "3 of 10 (30%)"}]}
```

If something is wrong it answers status 503 and one of the [error texts](#-the-error-texts) instead. `GET /healthz` answers `ok`. Nothing else is answered.

---

## 🙈 What it never shows

It never returns or logs the key, the name of my roadmap repository, the text of a task, or the name of an area. The log only has lines such as "read the roadmap" or "failed: GitHub refused the key". The only thing it shares is the names of the areas and the totals, in the answer to the homepage.

The homepage has no login. Anyone on my lab network or tailnet can see those names and totals.

---

## 🧮 What it counts

- Every 10 minutes it lists the top folder of the roadmap and reads each `.md` file in it.
- A task is a list line that starts with `-`, `*`, `+` or a number, followed by `[ ]`, `[x]` or `[X]`. Indented tasks count. Windows line endings are fine.
- Tasks inside a code block do not count, because they are examples. A block starts at a line with three or more backticks or tildes. That line may start with a list marker, such as ```` - ```bash ````. It ends at a line with the same kind of fence and no list marker, or at the first line that is indented less than the text of its list item, because then the item has ended. A fence after a task's box (`- [ ] ```js`) does not start a block. A block that is never closed at the left edge hides the rest of the file.
- `README.md`, `roadmap.md`, `log.md`, `focus.md` and `inbox.md` are skipped. So are folders, files that are not `.md`, and files without tasks.
- The area's name is the file name: `work-notes.md` becomes "Work notes".
- The percentage is rounded down, so 100% always means that everything is done.
- A file may be at most 1 MB and a round reads at most 50 files. More than that is an error, so that an area never goes missing quietly.

If GitHub cannot be read, it keeps the old numbers for one hour and tries again every minute. After that it answers with the error.

---

## 🗺️ How it works

```mermaid
flowchart TD
    H["Homepage<br/>Progress tab"] -->|"GET /progress.json"| S["Service roadmap-progress<br/>ClusterIP, port 80"]
    S --> P["Pod roadmap-progress<br/>runs progress.py"]
    P -->|"HTTPS, every 10 minutes, no redirects"| G["api.github.com<br/>my private roadmap"]
    C["ConfigMap roadmap-progress-code<br/>built by Kustomize"] -->|"mounted at /app"| P
    K["Secret roadmap-progress<br/>not in Git"] -->|"mounted at /secret"| P
```

| Object | File | Question it answers |
|---|---|---|
| Deployment | [deployment.yaml](deployment.yaml) | What runs, and how is it locked down? |
| Service | [service.yaml](service.yaml) | How does the homepage reach it? |
| Kustomization | [kustomization.yaml](kustomization.yaml) | Which files belong together, and how is the ConfigMap built from `progress.py`? |

---

## 🧩 Design Decisions

- **The key only goes to GitHub.** The program builds every address itself and never follows a redirect. It also ignores proxy settings from the environment. An answer can never send the key to another host.
- **The Secret is read before every check.** A new key needs no restart. Without a Secret the pod runs and answers `no key yet`.
- **The Secret is mounted as a whole folder.** Kubernetes updates a mounted Secret only when it is not mounted with `subPath`. The files can be read by user 1000 and by nobody else (`fsGroup: 1000`, mode `0440`).
- **Locked down.** It runs as user 1000, with a read-only root, no capabilities, no privilege escalation, no Kubernetes token and the `RuntimeDefault` seccomp profile. It asks for 10m CPU and 32Mi, with a limit of 96Mi.
- **One failing file fails the round.** The list never shows an area missing without saying so. The old numbers stay for up to an hour, then the error shows.
- **It ends at once on a stop signal.** As process 1 it would ignore the signal, so it handles it. Stopping takes under a second.
- **No hash in the ConfigMap's name.** Argo CD does not prune here, so each change would leave an old ConfigMap behind.

---

## 🔑 Creating the key

The program needs a GitHub token that can read only this one repository. I make it once.

1. On GitHub, open **Settings**, **Developer settings**, **Personal access tokens**, **Fine-grained tokens**, then **Generate new token**.
2. Give it a name such as `homelab roadmap progress`.
3. Set an **expiration date**. A short life limits the harm if it ever leaks. I put the date in my calendar.
4. Under **Repository access**, choose **Only select repositories** and pick my roadmap repository.
5. Under **Repository permissions**, set **Contents** to **Read-only**. GitHub adds Metadata read-only by itself. Nothing else.
6. Click **Generate token** and copy it. GitHub shows it only once.

## 🔐 Creating the Secret

The Secret is called `roadmap-progress` and has two keys: `repo` and `token`. Create it once the namespace `roadmap-progress` exists, which is after Argo CD has synced this folder.

Open **Windows PowerShell 5.1**, copy the block below and paste it with a right-click. If nothing happens, press Enter. It first asks `Repository (owner/repository):`. I answer with `<owner>/<repository>`. Then it asks `Token:`. I paste the token only when that prompt shows, and press Enter.

```powershell
& {
  $repo = Read-Host "Repository (owner/repository)"
  $key = Read-Host "Token" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $b64 = { param($t) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t.Trim())) }
  @{
    apiVersion = "v1"; kind = "Secret"
    metadata = @{ name = "roadmap-progress"; namespace = "roadmap-progress" }
    data = @{ repo = (& $b64 $repo); token = (& $b64 $token) }
  } | ConvertTo-Json -Depth 5 | kubectl create -f -
}
```

The whole block is wrapped in `& { ... }` because the console runs a pasted block line by line, and the first `Read-Host` would take the next pasted line as its answer. A block in braces is read as one piece before it runs.

Why it is written like this:

- `Read-Host -AsSecureString` shows only asterisks while I paste the token, so it never shows on the screen. PowerShell saves the commands I run in the history, not what I answer to a question.
- `kubectl create -f -` reads the Secret from the pipe. There is no file to delete afterwards, and the token is not an argument of any command.
- It is `create`, not `apply`, because `apply` copies the whole Secret into an annotation on the object.
- `Trim()` removes a line break or a space that came with the paste. The text is encoded as UTF-8 without a byte order mark, so the file in the pod holds exactly the value.
- The variables only exist inside the braces, so nothing stays behind in the session.

**The clipboard.** The token stays in the clipboard after I copy it, and also in the Win+V clipboard history if that is on. After pasting it, I copy some other text, for example by running `Set-Clipboard -Value "cleared"`. To empty the history, I open Win+V and choose **Clear all**, or use **Settings**, **System**, **Clipboard**, **Clear**.

To check it without showing anything private, I forward the port and read the answer, which has only names and totals:

```powershell
kubectl -n roadmap-progress port-forward svc/roadmap-progress 8080:80
# in a second window:
Invoke-RestMethod http://localhost:8080/progress.json
```

It can take up to two minutes for the pod to see a new Secret and check GitHub. An open homepage asks every 5 minutes, so the card can take about 7 minutes to show numbers. Reloading the page is faster.

### Replacing an expired key

A day before the expiry date, or when the card shows an error and the text `GitHub refused the key` appears after I click it, and the key is the cause (see the table below):

1. Create a new token like above, with a new expiry date.
2. Paste this block in Windows PowerShell 5.1, the same way as above. It is the same as the first one, with `replace` in place of `create`, and it overwrites the Secret.

```powershell
& {
  $repo = Read-Host "Repository (owner/repository)"
  $key = Read-Host "Token" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $b64 = { param($t) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t.Trim())) }
  @{
    apiVersion = "v1"; kind = "Secret"
    metadata = @{ name = "roadmap-progress"; namespace = "roadmap-progress" }
    data = @{ repo = (& $b64 $repo); token = (& $b64 $token) }
  } | ConvertTo-Json -Depth 5 | kubectl replace -f -
}
```

3. Within about two minutes the pod uses the new key. It needs no restart. Reload the homepage to see it.
4. Delete the old token on GitHub, and clear the clipboard as above.

---

## 🚨 The error texts

The card on the homepage shows only `API Error Information`. The program's text, such as `GitHub refused the key`, appears after I click it.

| Text | What it means | What I do |
|---|---|---|
| `no key yet` | The Secret does not exist, or `repo` or `token` is empty. | Create the Secret. If it exists with an empty value, `create` fails, so I use the `replace` block instead. |
| `GitHub refused the key` | GitHub answered 401 or 403. The key expired, was deleted, lacks the permission, or is malformed. It can also be GitHub's rate limit. | If the key is fine and has not expired, wait an hour. Otherwise replace the key. |
| `the roadmap was not found` | GitHub answered 404, or the repository's name is not written as `<owner>/<repository>`. The key may not include this repository. | Check the name in the Secret and the key's repository. |
| `GitHub can't be read` | Anything else: GitHub is down, the network failed, no data came for 10 seconds, an answer was cut off, a file is over 1 MB, or there are more than 50 area files. A repository that was renamed also gives this, because GitHub answers with a redirect, which the program never follows. | Wait a few minutes. If it stays, check GitHub's status page. Then open the repository in a browser: if its name changed, replace the Secret with the new name. If the roadmap grew past the limits, make the files smaller or fewer. The pod's log does not help, because it has the same fixed text. |

The first error that shows after an hour of failures is the last one the program saw. It comes back by itself when the cause is gone.

---

## 🧪 Tests

The tests run against a fake GitHub on a free local port, so they need no network, no key and no cluster. From the root of the repository:

```bash
python -B -m unittest discover -s kubernetes/apps/roadmap-progress/tests
```

`-B` stops Python from leaving a `__pycache__` folder behind. They also run in the image, with the same Python version as the pod:

```bash
docker run --rm -e PYTHONDONTWRITEBYTECODE=1 -v "<this folder>:/app:ro" -w /app python:3.15.3-alpine3.25 python -m unittest discover -s tests
```

---

## 🛠️ Changing the program

The pod reads `progress.py` only when it starts. After a change is merged, I delete the pod once and check that the new one is Ready:

```bash
kubectl -n roadmap-progress delete pod -l app=roadmap-progress
```

---

## ⚠️ Known Limitations

- **Some tasks count that should not.** A task inside an HTML comment counts, and so does one inside a block indented by 4 spaces. A task inside a quote (`> - [ ]`) does not count.
- **Only the top folder.** Files in sub-folders of the roadmap are not read.
- **Numbers are up to 10 minutes old.** A tick on GitHub shows after the next check. That is only true while GitHub can be read. When it cannot, the program keeps the old numbers for up to an hour and then answers with an error.
- **One roadmap.** The Secret holds one repository.
- **The key expires.** There is no alert yet. The card shows the error, and I replace the key by hand.
- **The tests do not talk to the real GitHub.** The first real round happens after the Secret exists.
