# 📊 Roadmap progress dashboard on k3s

> A small program that counts the finished and open tasks in my private roadmap on GitHub and shows my progress as a dashboard. My homepage shows the totals and links to it.

This project is part of my [Homelab](../../../README.md). My roadmap is a private GitHub repository with one Markdown file per area. Each file has a task list under headings. This program counts the ticked and unticked tasks, also over the last 12 weeks, and serves a dashboard page with the numbers: how far I am, how it moved over time, and where. It is managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder.

---

## 📌 Overview

| | |
|---|---|
| **App** | [progress.py](progress.py), one Python file with only the standard library |
| **Page** | [index.html](index.html), [dashboard.css](dashboard.css) and [dashboard.js](dashboard.js), drawn in the browser with no libraries |
| **Image** | `python:3.15.3-alpine3.25`. The program and the page are mounted from a ConfigMap, so no image to build |
| **Deployed by** | Argo CD, automated sync from this folder on `main` |
| **Address** | `https://progress.lab.crimsonbadger.org`, for anyone on my lab network or tailnet |
| **Used by** | The [homepage](../homepage/README.md), which reads the totals and the weeks from `/dashboard.json` and links to this page |
| **Needs** | A Secret that is not in Git, with the roadmap's name and a read-only GitHub key |
| **Time zone** | The variable `TIMEZONE` in [deployment.yaml](deployment.yaml): `America/Chicago` |

The page asks the program for `GET /dashboard.json`. It always answers status 200, with `error` and `data`. `data` is `null` while there are no numbers. This is a made-up example:

```json
{"error": null, "read_at": 1797780316,
 "data": {"done": 45, "total": 104, "percent": 43,
  "sections_done": 4, "sections_total": 11,
  "nearly": {"name": "Track plan", "left": 2},
  "weeks": [{"start": "2026-12-07", "finished": 3, "done": 38}, {"start": "2026-12-14", "finished": 7, "done": 45}],
  "areas": [{"name": "Cooking", "done": 14, "total": 24, "week": 4,
             "sections": [{"name": "Soups", "done": 6, "total": 6}]}]}}
```

`GET /` and the two files `/dashboard.css` and `/dashboard.js` give the page. `GET /tasks.json` has the tasks themselves, by area and section: my homepage shows them when I click a building in its city. `GET /healthz` answers `ok`. Nothing else is answered, and no part of a request is ever used to open a file. Every answer carries `X-Content-Type-Options: nosniff`, and the page carries a policy that allows no inline script or style and no connection but to the program itself.

---

## 🙈 What it shows and what it never shows

It never returns or logs the key or the name of my roadmap repository. The text of my tasks is only in `/tasks.json`, never on the dashboard page and never in the log. The log only has lines such as "read the roadmap" or "failed: GitHub refused the key".

It does show the names of my areas (the files) and my sections (the headings), with their numbers. The homepage has no login. Anyone on my lab network or tailnet can open `https://progress.lab.crimsonbadger.org` and see them, and `/tasks.json` with every task. I chose that so that the city on my homepage can show them.

---

## 🧮 What it counts

- Every 10 minutes it lists the top folder of the roadmap and reads each `.md` file in it.
- A task is a list line that starts with `-`, `*`, `+` or a number, followed by `[ ]`, `[x]` or `[X]`. Indented tasks count. Windows line endings are fine.
- Tasks inside a code block do not count, because they are examples. A block starts at a line with three or more backticks or tildes. That line may start with a list marker, such as ```` - ```bash ````. It ends at a line with the same kind of fence and no list marker, or at the first line that is indented less than the text of its list item, because then the item has ended. A fence after a task's box (`- [ ] ```js`) does not start a block. A block that is never closed at the left edge hides the rest of the file.
- `README.md`, `roadmap.md`, `log.md`, `focus.md` and `inbox.md` are skipped. So are folders, files that are not `.md`, and files without tasks.
- The area's name is the file name: `work-notes.md` becomes "Work notes".
- **A section** is the nearest heading above a task, in the order of the file. Only headings with tasks show, without their Markdown marks and link addresses, cut after 80 characters. Tasks above the first heading are in "Without a heading". Two headings with the same text stay two sections.
- A section is finished when all its tasks are ticked. "Nearly done" is the started section with the fewest open tasks.
- The percentage is rounded down, so 100% always means that everything is done.
- A file may be at most 1 MB and a round reads at most 50 files. More than that is an error, so that an area never goes missing quietly.
- **A week** runs from Monday 00:00 to Sunday, in the time zone of `TIMEZONE`. If the variable is missing or unknown, the program uses UTC and logs one line.
- **Finished in a week** is the finished tasks at its end minus those at its start, never below 0. A task counts in the week I tick it. A week in which I remove finished tasks counts as 0.
- The page shows the last 12 weeks, or as many as the roadmap has. The last week ends now.
- **An area's "this week"** follows the same rule for its file. A file that was not there on this week's Monday says "New this week".

### How the history is read

For each of the last 12 Mondays the program asks GitHub for the last commit before it, and counts the files of that commit. It needs no more rights than the key already has: **Contents**, read-only. A version it has counted once is kept in memory, so a normal check is about 13 small requests. Nothing is stored in the cluster, so after a restart the first check reads the history again. The same limits (50 files, 1 MB) hold for old versions.

### When GitHub cannot be read

If a check fails, the last complete numbers stay. They are never mixed with a half-read round. The program tries again every minute. After 30 minutes without new numbers the page still shows them, with a yellow note that says since when and why. So numbers with their time next to them can't be mistaken for new ones.

---

## 🗺️ How it works

```mermaid
flowchart TD
    B["My browser"] -->|"https://progress.lab.crimsonbadger.org"| T["Traefik<br/>Ingress"]
    T --> S["Service roadmap-progress<br/>ClusterIP, port 80"]
    S --> P["Pod roadmap-progress<br/>runs progress.py"]
    P -->|"HTTPS, every 10 minutes, no redirects"| G["api.github.com<br/>my private roadmap"]
    C["ConfigMap roadmap-progress-code<br/>built by Kustomize"] -->|"mounted at /app"| P
    K["Secret roadmap-progress<br/>not in Git"] -->|"mounted at /secret"| P
```

My browser loads the page and its numbers straight from this program, through Traefik. The homepage asks for the numbers inside the cluster.

| Object | File | Question it answers |
|---|---|---|
| Deployment | [deployment.yaml](deployment.yaml) | What runs, and how is it locked down? |
| Service | [service.yaml](service.yaml) | How is the pod reached inside the cluster? |
| Ingress | [ingress.yaml](ingress.yaml) | Which address does the dashboard have? |
| Kustomization | [kustomization.yaml](kustomization.yaml) | Which files belong together, and how is the ConfigMap built from `progress.py` and the three page files? |

---

## 🧩 Design Decisions

- **The key only goes to GitHub.** The program builds every address itself and never follows a redirect. It also ignores proxy settings from the environment. An answer can never send the key to another host.
- **The Secret is read before every check.** A new key needs no restart. Without a Secret the pod runs and answers `no key yet`.
- **The Secret is mounted as a whole folder.** Kubernetes updates a mounted Secret only when it is not mounted with `subPath`. The files can be read by user 1000 and by nobody else (`fsGroup: 1000`, mode `0440`).
- **Locked down.** It runs as user 1000, with a read-only root, no capabilities, no privilege escalation, no Kubernetes token and the `RuntimeDefault` seccomp profile. It asks for 10m CPU and 32Mi, with a limit of 96Mi.
- **One failing request fails the round.** The page never shows an area missing without saying so, or numbers from two different rounds. The last complete numbers stay, with a note after 30 minutes.
- **Names are only text.** Names of areas and sections go on the page as plain text, never as HTML, and the page's policy forbids inline script and style. A heading that looks like HTML is shown as it is written.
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

To check it, I open `https://progress.lab.crimsonbadger.org` in a browser. It shows "Waiting for your GitHub key" until the pod has seen the Secret and read GitHub. That takes up to two minutes, and the page asks again every 30 seconds by itself.

### Replacing an expired key

A day before the expiry date, or when the page says `GitHub refused the key`, and the key is the cause (see the table below):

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

3. Within about two minutes the pod uses the new key. It needs no restart. The page fills itself again.
4. Delete the old token on GitHub, and clear the clipboard as above.

---

## 🚨 The error texts

The program's text is in the `error` field of the JSON. The page turns it into words. With no numbers, it shows a panel. With old numbers, it shows a yellow note above them.

| Text | What the page shows | What it means | What I do |
|---|---|---|---|
| `no key yet` | "Waiting for your GitHub key" | The Secret does not exist, or `repo` or `token` is empty. | Create the Secret. If it exists with an empty value, `create` fails, so I use the `replace` block instead. |
| `not read yet` | "Reading your roadmap…" | The program has just started and has not finished its first round. | Nothing. It goes away within a minute. |
| `GitHub refused the key` | "Your roadmap can't be read", or the note "GitHub has refused the key since …" | GitHub answered 401 or 403. The key expired, was deleted, lacks the permission, or is malformed. It can also be GitHub's rate limit. | If the key is fine and has not expired, wait an hour. Otherwise replace the key. |
| `the roadmap was not found` | "Your roadmap can't be read", or the note "The roadmap can't be found on GitHub since …" | GitHub answered 404, or the repository's name is not written as `<owner>/<repository>`. The key may not include this repository. | Check the name in the Secret and the key's repository. |
| `GitHub can't be read` | "Your roadmap can't be read", or the note "GitHub can't be read since …" | Anything else: GitHub is down, the network failed, no data came for 10 seconds, an answer was cut off, a file is over 1 MB, or there are more than 50 area files. A repository that was renamed also gives this, because GitHub answers with a redirect, which the program never follows. | Wait a few minutes. If it stays, check GitHub's status page. Then open the repository in a browser: if its name changed, replace the Secret with the new name. If the roadmap grew past the limits, make the files smaller or fewer. The pod's log does not help, because it has the same fixed text. |

If the program itself does not answer, the page keeps the numbers it has and says that the counting program does not answer. Without numbers, it shows a panel that says it. A request that takes more than 15 seconds counts as no answer. While there are no numbers, or no answer, the page asks every 30 seconds, otherwise every 5 minutes. When there are no tasks at all, it shows "No tasks yet".

With numbers, `error` stays empty until they are more than 30 minutes old. Then it has the last reason. It comes back to normal by itself when the cause is gone.

---

## 🧪 Tests

The tests run against a fake GitHub on a free local port, so they need no network, no key and no cluster. From the root of the repository:

```bash
python -B -m unittest discover -s kubernetes/apps/roadmap-progress/tests
```

They also check that a task's text is only in `/tasks.json`, and the page files: the script never writes HTML, the markup has nothing inline, and no file names a web address except the SVG namespace. To look at the page, I serve it from the program against a made-up roadmap and open it at desktop and phone width.

`-B` stops Python from leaving a `__pycache__` folder behind. They also run in the image, with the same Python version as the pod:

```bash
docker run --rm -e PYTHONDONTWRITEBYTECODE=1 -v "<this folder>:/app:ro" -w /app python:3.15.3-alpine3.25 python -m unittest discover -s tests
```

---

## 🛠️ Changing the program or the page

The pod reads `progress.py`, `index.html`, `dashboard.css` and `dashboard.js` only when it starts. With a change to one of them, I raise `roadmap-progress/program` in [deployment.yaml](deployment.yaml), so that Argo CD starts a new pod.

---

## ⚠️ Known Limitations

- **Some tasks count that should not.** A task inside an HTML comment counts, and so does one inside a block indented by 4 spaces. A task inside a quote (`> - [ ]`) does not count.
- **Only the top folder.** Files in sub-folders of the roadmap are not read, also not in old versions.
- **Numbers are up to 10 minutes old.** A tick on GitHub shows after the next check, so within about 15 minutes. That is only true while GitHub can be read. When it cannot, the page keeps the old numbers and, after 30 minutes, says so.
- **Some headings are not known.** Only lines that start with `#` are headings. A heading underlined with `===` or `---` does not start a section, so its tasks count under the heading above it.
- **Young roadmaps.** A roadmap younger than 12 weeks shows fewer weeks.
- **One roadmap.** The Secret holds one repository.
- **The key expires.** There is no alert yet. The page shows the error, and I replace the key by hand.
- **The tests do not talk to the real GitHub.** The first real round happens after the Secret exists.
