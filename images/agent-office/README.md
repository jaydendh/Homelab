# 🏢 Agent office (the code)

> A small web app that shows my homelab's Claude agents as people in a cozy 3D office building. Claude Code hooks send it a few safe fields, and the page draws who is doing what; an agent with nothing to do is on a break. Only the Claude in my homelab reports, with the agents in the pod's `~/.claude/agents/` (`scout`, `builder`, `reviewer` and `tutor` today). My PC does not.

This is the code. How it runs in the lab (manifests, the Secret, adding agents, connecting another machine) is in [kubernetes/apps/agent-office](../../kubernetes/apps/agent-office/README.md).

---

## 🗂️ What is here

| Path | Job |
|---|---|
| `app/main.py` | The FastAPI server: routes, the token check, the live stream |
| `app/office.py` | Who is in the office, what they do, and when they leave (in memory) |
| `app/looks.py` | The looks I chose with the form "Change look", and the one JSON file that keeps them |
| `app/static/` | The page: HTML, CSS and plain JavaScript modules, drawn with three.js. Nothing is loaded from the internet |
| `app/static/world.js`, `people.js`, `scene.js` | The 3D building, the people in it, and who is where and doing what |
| `app/static/looks.js` | What the page knows about looks: the same lists as `app/looks.py`, and how somebody looks without a saved look |
| `app/static/staff.js`, `space.js`, `stagebits.js` | `staff.js` adds the agents who have nothing to do (an agent keeps one id, at work or not); `space.js` turns the floor plan (`plan()` in `scene.js`) into places in the 3D building; `stagebits.js` holds small decisions of the stage, such as who gets the wheel and a finger's drag, and how full the loading bar is |
| `app/static/look/` | The rooms, made in Blender: `rooms.json` holds their shapes and colors, the `.webp` pictures how the light falls. At most 7 MB |
| `app/static/vendor/` | three.js and its license |
| `art/` | The Blender scripts that make `look/`. Not in the image. See its [README](art/README.md) |
| `hook/office-hook.mjs` | The Node script that Claude Code runs on each event |
| `hook/new-token.ps1` | Makes a new token and sets it as the two Secrets. Keeps no file on the PC unless `-KeepOnThisPc` (Windows PowerShell) |
| `hook/settings-example.json` | The `hooks` block for another machine's `~/.claude/settings.json` |
| `tests/`, `hook/*.test.mjs` | The tests. They are not in the image |
| `tests/demo.mjs` | A made-up working day of the homelab, to look at the page without Claude (`DEMO_PC=1` also plays the PC) |
| `Dockerfile`, `.dockerignore` | The image: only `app/` and `requirements.txt` go in |
| `test.sh` | A check that runs the real image the way the pod will |

**Third-party code:** [three.js](https://threejs.org) 0.170.0 (MIT license), `build/three.module.min.js` of the npm package `three`, unchanged, as `app/static/vendor/three.js`, with its license next to it as `app/static/vendor/three-LICENSE.txt`. SHA-256: `08fd7545d13d2c7fb65ab691530a802dafefd638596501854f267d0fb13c39e7`. It is the only code from others, and nothing is loaded from the internet. The file has no carriage returns, so its checksum stays the same after a checkout (`.gitattributes` gives `app/` LF endings).

## 🌐 Routes

| Route | Who | What |
|---|---|---|
| `POST /api/events` | Agents, with a bearer token | One event. Unknown fields, long texts and bodies over 4 KB are refused |
| `PUT /api/team` | Agents, with a bearer token | Replaces the list of agents of one machine. At most 16 KB |
| `PUT /api/look` | Anyone on the network, no token | Saves how one person looks, or forgets it with `"look": null`. At most 1 KB. See [Looks](#-looks) |
| `GET /api/people` | Anyone on the network | Everyone in the office now, the team of each machine, and the looks I chose |
| `GET /api/stream` | Anyone on the network | The same again after every change (server-sent events) |
| `GET /healthz` | Kubernetes | `{"status":"ok"}` |
| `GET /` | Browser | The page. Files it needs are under `/static`. Both say `Cache-Control: no-cache`, so after an update the browser never mixes old and new files |

The server needs the environment variable `OFFICE_TOKEN` and stops at start-up without it. The environment variable `LOOKS_FILE` is the path of the file that keeps the looks; without it (or empty) looks are only in memory. The environment variable `FRAMED_BY` lists the pages that may show the office in a frame, with spaces between them; each one is `http://` or `https://` and a host name, and the server stops at start-up if one is not. Without it no other page may.

## 🎨 Looks

Every person has a look by default (from the agent's file, or from the name). The card of a person, and the card of Claude's empty office, has a button **Change look**. It opens a form with the face, the jumper, what they wear, the hair, the hair color and the skin. **Save** sends `PUT /api/look`, and every open page shows the new look at once. **Back to default** puts the form back to the look they would have without me, and saving that forgets my choice.

```json
{"machine": "homelab", "name": "scout", "look": {"color": "blue", "hat": "crown", "cut": "bun", "hair": "blond", "skin": "tan"}}
```

- `name` is the role (`scout`), and Claude's own sessions are `claude`. A look belongs to a name on a machine, so `builder` and `builder 2` look the same, and one look for `claude` counts for every chat on that machine. Without a saved look, every chat keeps its own hair and skin.
- All five keys are needed. Allowed words: `color` is `red` `blue` `green` `yellow` `purple` `orange` `pink` `cyan` or `clay`; `hat` is `none` `cap` `helmet` `glasses` `graduation` `beanie` `headphones` `crown` `chef` or `bow`; `cut` is `long` `bun` or `short`; `hair` is `brown` `black` `chestnut` `blond` `purple` or `red`; `skin` is `light` `tan` `brown` or `dark`.
- Answers: 204 saved, 404 nobody of that name is in the office on that machine (a team agent, somebody there now, `claude` on a machine that has a team or somebody, or a name that already has a saved look), 413 body over 1 KB, 422 not a valid look, 503 it could not be written to the disk (nothing changed).
- **No token.** Anybody who can reach the office can change a look, but only from these lists and only for somebody the office knows. Another website can't do it from my browser: a `PUT` with a JSON body from another origin needs a permission that this server never gives.
- **The file.** `LOOKS_FILE` holds `{"version": 1, "looks": [...]}`. A save writes a temporary file next to it and then replaces it, so a crash can't leave half a file. At most 200 looks are kept: the one that was changed longest ago goes. A missing file is fine. Entries that aren't valid are skipped. A file that isn't a looks file is renamed to `looks.json.bad` (with a line in the log), the office starts without looks, and the next save doesn't destroy it. If the file can't be written, the office still works and a save answers 503.
- **Back to default without the form:** send `"look": null`, for example in Git Bash `curl -X PUT -H 'Content-Type: application/json' -d '{"machine":"homelab","name":"scout","look":null}' https://office.lab.crimsonbadger.org/api/look`.
- The server runs one worker, and the route is `async`, so it runs in the event loop and nothing else changes the looks meanwhile. The short file write inside it is on purpose.

---

## ▶️ Run it

From `images/agent-office/`, with Python 3.12.

On Windows, in Windows PowerShell 5.1 (the venv can't be activated there, so the venv's `python.exe` is called directly):

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
$env:OFFICE_TOKEN = "any-made-up-text"
.venv\Scripts\python.exe -m uvicorn app.main:app --port 8000
```

On Mac or Linux:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
OFFICE_TOKEN=any-made-up-text .venv/bin/python -m uvicorn app.main:app --port 8000
```

Then open `http://127.0.0.1:8000`.

## 🧪 Test it

In PowerShell (use `.venv/bin/python` on Mac or Linux):

```powershell
.venv\Scripts\python.exe -m pytest -q   # the server
node --test hook/                        # the hook script
node --test tests/                       # the page's scripts
```

The tests of the page also check the rooms in `look/`, the breaks and the places. `tests/day.test.mjs` plays a random day with a seed: it prints the seed when it fails, and `$env:DAY_SEED = 1234; node --test tests/day.test.mjs` repeats that day (in bash: `DAY_SEED=1234 node --test tests/day.test.mjs`).

The image check is a bash script. On Windows, run it in **Git Bash**: `bash` in an ordinary PowerShell window is the one from WSL, which can't see Docker Desktop the same way.

```bash
bash test.sh ghcr.io/jaydendh/agent-office:0.2.2
```

`test.sh` needs Docker and `curl`. It runs the image with user 1000, a read-only root (only `/tmp` and a mounted folder for `/data` can be written), no capabilities and 128 MB, and checks that:

- an event with the token is accepted, and one without it is refused;
- a look is saved without a token, shows in `/api/people`, a wrong look is refused (422) and so is a look for somebody unknown (404);
- the look is still there after the container was stopped and a new one started with the same folder;
- with a looks file in a place that can't be written, the office is healthy and a save answers 503;
- the page and every file in `app/static/` are served (it looks at the folder when it runs), with the right type (`.js`, `.json`, `.webp`, `.css`) and `Cache-Control: no-cache`, and the three.js license is there;
- the image holds no tests, no `hook/`, no `art/`, no `.env`, no token-like text and no environment variable named like a secret;
- a container without `OFFICE_TOKEN` stops by itself;
- the stream sends data and stays open, and `docker stop` with it open takes under 5 seconds.

It ends with `all checks passed`.

## 📦 Build it

```bash
docker build --platform linux/amd64 -t ghcr.io/jaydendh/agent-office:0.2.2 .
```

The image runs one uvicorn worker, because who is in the office is in memory (and a second worker would write the looks file too), and `--timeout-graceful-shutdown 2`, because an open stream never ends by itself. Pushing the image is a separate step, done by me.

---

## 🔒 What the hook sends, and what it never sends

The hook reads Claude Code's event and sends only these fields:

| Field | Comes from |
|---|---|
| `machine` | The hook's `--machine` setting |
| `session`, `agent` | The start of a SHA-256 hash of Claude's IDs (`agent` is empty for the main session) |
| `role` | The helper's type, or `claude` |
| `project` | The name of the folder the session started in |
| `event`, `tool`, `at` | The hook event's name, the tool's name, the time in milliseconds |
| `helper` | The type of helper that an `Agent` call asks for |
| `detail`, `task` | A short description Claude wrote, a file's name without its folder, a skill's name, or the session's title or task list. Cleaned first |

On `SessionStart` and `UserPromptSubmit` it also sends the team: `name`, `about` (the first sentence of the description), `color` and `hat` of each file in `~/.claude/agents/`.

**Never sent to the office:** my prompts, commands, file contents, web addresses, searches, or the instructions in an agent's file. Free texts are cleaned (web addresses, IP addresses, email addresses, full paths and key-like strings are replaced or shortened), cut at 120 characters and put on one line.

### 💻 The laptops

With `--screen-url`, the script also sends one line for each tool to my [homepage](../../kubernetes/apps/homepage/README.md) (`POST /api/screen`), which shows it on the agent's laptop: the command, the file's path, the search or the web address without what follows `?`, plus when it began, when it ended and whether it failed. Commands keep their line breaks and are cut at 1,500 characters. Without `--screen-url` no command leaves the machine.

`mask` hides passwords and keys first: values after names such as `PASSWORD=`, `--token` or `X-Api-Key:`, `Bearer` and `Basic`, `user:password@` in an address, `curl -u`, `--from-literal`, private keys, well-known kinds of keys, and runs of 28 or more letters and digits. It can't recognise a short secret that stands alone. Still never sent, also not to the homepage: prompts, file contents, the output of a command, or an agent's instructions.

The script prints nothing, always ends with exit code 0, and gives up after 2 seconds. It runs in the background (`async`), except for `SessionEnd` and `Interrupt`.

In the homelab the token is a mounted Secret. The script's own tests are in `hook/office-hook.test.mjs`.

## 🔌 Connect another machine

Only the homelab reports today. For another machine: copy `hook/office-hook.mjs` (Node 24 or newer), on my PC run `new-token.ps1 -KeepOnThisPc` (a new token in both Secrets, plus the file `~/.claude/agent-office/token`), delete the `agent-office` pod so it reads it, copy the file to the same place on that machine (and on every other one that reports; delete it on my PC if my PC doesn't report), repeat after every new token, add the `hooks` block of `hook/settings-example.json` to its Claude settings with a new `--machine` name, and use Claude Code 2.1.335 or newer (older versions don't know `Interrupt`). Details are in the [lab README](../../kubernetes/apps/agent-office/README.md#-connect-another-machine). On Windows a hanging name lookup can keep the hook alive for longer than its 2 seconds.

Earlier versions of `new-token.ps1` used client-side apply, which left a copy of the token in the annotation `kubectl.kubernetes.io/last-applied-configuration` (`kubectl describe secret` and Headlamp show it). This version uses server-side apply and removes that annotation. Run it once: it makes a new token and removes the old copy. Then delete the `agent-office` pod so it reads the new token. To check, list only the annotation names (never the values), in both namespaces; `kubectl.kubernetes.io/last-applied-configuration` must not be listed:

```
kubectl get secret agent-office-token -n agent-office -o go-template='{{range $k, $v := .metadata.annotations}}{{println $k}}{{end}}'
kubectl get secret agent-office-token -n claude-code -o go-template='{{range $k, $v := .metadata.annotations}}{{println $k}}{{end}}'
```

## ⚠️ Known limits

- A browser without WebGL shows the lists, the cards and the form to add an agent, but not the building.
- People are only in memory. A restart empties the office until the next event. Only the looks I chose are kept, in the file `LOOKS_FILE` points to.
- Anyone on the network can look at the page and the stream. Only the fields above and the looks are in it. Anyone on the network can also change how a person looks (no token), within the fixed lists.
