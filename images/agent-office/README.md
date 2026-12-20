# 🏢 Agent office (the code)

> A small web app that shows my homelab's Claude agents as people in a cozy 3D office building. Claude Code hooks send it a few safe fields, and the page draws who is doing what; an agent with nothing to do is on a break. Only the Claude in my homelab reports, with the agents in the pod's `~/.claude/agents/` (`scout`, `builder`, `reviewer` and `tutor` today). My PC does not.

This is the code. How it runs in the lab (manifests, the Secret, adding agents, connecting another machine) is in [kubernetes/apps/agent-office](../../kubernetes/apps/agent-office/README.md).

---

## 🗂️ What is here

| Path | Job |
|---|---|
| `app/main.py` | The FastAPI server: routes, the token check, the live stream |
| `app/office.py` | Who is in the office, what they do, and when they leave (all in memory) |
| `app/static/` | The page: HTML, CSS and plain JavaScript modules, drawn with three.js. Nothing is loaded from the internet |
| `app/static/world.js`, `people.js`, `scene.js` | The 3D building, the people in it, and who is where and doing what |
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
| `GET /api/people` | Anyone on the network | Everyone in the office now, and the team of each machine |
| `GET /api/stream` | Anyone on the network | The same again after every change (server-sent events) |
| `GET /healthz` | Kubernetes | `{"status":"ok"}` |
| `GET /` | Browser | The page. Files it needs are under `/static`. Both say `Cache-Control: no-cache`, so after an update the browser never mixes old and new files |

The server needs the environment variable `OFFICE_TOKEN` and stops at start-up without it.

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
bash test.sh ghcr.io/jaydendh/agent-office:0.1.0
```

`test.sh` needs Docker and `curl`. It runs the image with user 1000, a read-only root, no capabilities and 128 MB, and checks that:

- an event with the token is accepted, and one without it is refused;
- the page and every file in `app/static/` are served (it looks at the folder when it runs), with the right type (`.js`, `.json`, `.webp`, `.css`) and `Cache-Control: no-cache`, and the three.js license is there;
- the image holds no tests, no `hook/`, no `art/`, no `.env`, no token-like text and no environment variable named like a secret;
- a container without `OFFICE_TOKEN` stops by itself;
- the stream sends data and stays open, and `docker stop` with it open takes under 5 seconds.

It ends with `all checks passed`.

## 📦 Build it

```bash
docker build --platform linux/amd64 -t ghcr.io/jaydendh/agent-office:0.1.0 .
```

The image runs one uvicorn worker, because everything is in memory, and `--timeout-graceful-shutdown 2`, because an open stream never ends by itself. Pushing the image is a separate step, done by me.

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

**Never sent:** my prompts, commands, file contents, web addresses, searches, or the instructions in an agent's file. Free texts are cleaned (web addresses, IP addresses, email addresses, full paths and key-like strings are replaced or shortened), cut at 120 characters and put on one line.

The script prints nothing, always ends with exit code 0, and gives up after 2 seconds. It runs in the background (`async`), except for `SessionEnd` and `Interrupt`.

In the homelab the token is a mounted Secret. The script's own tests are in `hook/office-hook.test.mjs`.

## 🔌 Connect another machine

Only the homelab reports today. For another machine: copy `hook/office-hook.mjs` (Node 24 or newer), on my PC run `new-token.ps1 -KeepOnThisPc` (a new token in both Secrets, plus the file `~/.claude/agent-office/token`), delete the `agent-office` pod so it reads it, copy the file to the same place on that machine (and on every other one that reports; delete it on my PC if my PC doesn't report), repeat after every new token, add the `hooks` block of `hook/settings-example.json` to its Claude settings with a new `--machine` name, and use Claude Code 2.1.335 or newer (older versions don't know `Interrupt`). Details are in the [lab README](../../kubernetes/apps/agent-office/README.md#-connect-another-machine). On Windows a hanging name lookup can keep the hook alive for longer than its 2 seconds.

## ⚠️ Known limits

- A browser without WebGL shows the lists, the cards and the form to add an agent, but not the building.
- People are only in memory. A restart empties the office until the next event.
- Anyone on the network can look at the page and the stream. Only the fields above are in it.
