# Agent Office Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pixel office at `http://office.home.lan`, and in the homepage's Office tab, where every Claude session and helper is a person with their own office, who walks around while working and whom I can click.

**Architecture:** Claude Code hooks run a small Node script that sends a few safe fields to a FastAPI server in the cluster. The server keeps who is doing what in memory and streams it to a page that draws the office on a canvas.

**Tech Stack:** Python 3.12, FastAPI 0.167.0, uvicorn 0.56.0, pytest 9.2.0; Node 24 or newer with no packages; plain JavaScript and canvas.

**Spec:** `docs/superpowers/specs/2026-12-19-homepage-and-agent-office-design.md`, Part 2

## Global Constraints

- This repository is public: no IP addresses, tokens, passwords or keys.
- Only the homelab's Claude reports, not my PC: see "Only my homelab" in [the 3D look design](../specs/2026-12-19-office-3d-look-design.md). Where this plan speaks of my PC, that wins.
- Commits carry only the user's name. No attribution lines.
- Builders don't commit, push, change the cluster, or touch `~/.claude`.
- A prompt, a command, file content, a web address or a search never leaves the machine it was typed on.
- The free texts (`detail`, `task`, `about`) are cleaned before they are sent: no web address, IP address, email address, full path or key-like string.
- The hook never makes Claude wait or fail: no output, exit code 0, at most 2 seconds. It runs with `async: true`, except for `SessionEnd` and `Interrupt`.
- Texts are at most 120 characters, on one line. An event is at most 4 KB, a team 16 KB.
- No third-party art, fonts, scripts or styles, and nothing loaded from the internet. Later change: three.js (MIT, in `app/static/vendor/`) is allowed, see [the 3D look plan](2026-12-19-office-3d-look.md).
- Tests first. READMEs in the style of the other apps.
- The look is the approved preview, one HTML file that the router hands to the builder of Tasks 3 and 4. Its drawing code may be reused; its made-up working day may not.

## The event (shared by Tasks 1 and 2)

`POST /api/events`, header `Authorization: Bearer <token>`, JSON:

| Field | Type | Rule |
|---|---|---|
| `machine` | text | required, 1 to 32 characters |
| `session` | text | required, 16 hex characters: the start of SHA-256 of `session_id` |
| `agent` | text | 16 hex characters from `agent_id`, or `""` for the main session |
| `role` | text | required, 1 to 40: `agent_type`, or `claude` |
| `project` | text | at most 60 |
| `event` | text | one of `SessionStart UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure PermissionRequest Notification Stop StopFailure Interrupt SubagentStart SubagentStop SessionEnd` |
| `tool` | text | at most 80, default `""` |
| `helper` | text | at most 40, default `""`: only for an `Agent` call |
| `detail`, `task` | text | at most 120, default `""` |
| `at` | whole number | required, milliseconds since 1970 |

## The team (shared by Tasks 1 and 2)

`PUT /api/team`, the same header, JSON `{"machine", "agents": [{"name", "about", "color", "hat"}]}`, at most 40 agents and 16 KB:

| Field | Rule |
|---|---|
| `machine` | as in the event |
| `name` | required, 1 to 40 characters, cut the same way as `role` |
| `about` | at most 120, default `""` |
| `color` | `red blue green yellow purple orange pink cyan`, or `""` |
| `hat` | `none cap helmet glasses graduation beanie headphones crown chef bow`, or `""` |

## Review Focus

- An event that arrives after its helper has left must not bring the helper back. (Task 1)
- The office is down, slow or gives an error: the hook still ends in time with code 0 and no output. (Task 2)
- I press Esc at a permission prompt: nobody keeps a raised hand. (Task 1)
- A hook starts about 60 to 150 ms after its event, so events overtake each other: a helper must never show another helper's task. (Task 1)
- A text such as `<img src=x onerror=...>` must show up as text. (Task 4)
- A tool that takes milliseconds must still be visible as typing or reading. (Tasks 1 and 3)
- Events come much faster than people can walk: nobody may get stuck, run back and forth, or walk through the old plan after the floor changed. (Task 3)
- Two people must never stand on the same spot, and 40 agents must fit on a phone. (Task 3)
- The connection drops and comes back: the page must not show old news as current. (Task 4)
- Copying the request must work on `http://`, where browsers don't offer `navigator.clipboard`. (Task 4)
- The instructions in an agent's file must never leave the PC. (Task 2)

---

### Task 1: The server

**Files:**
- Create in `images/agent-office/`: `app/__init__.py`, `app/office.py`, `app/main.py`, `app/static/index.html` (a placeholder; Task 4 replaces it), `requirements.txt`, `requirements-dev.txt`, `.gitignore` (`.venv/`, `__pycache__/`, `.pytest_cache/`), `tests/test_office.py`, `tests/test_http.py`

**Interfaces:**
- Produces, in `app/office.py`:
  - `class Event(BaseModel)`: the table above, unknown fields refused
  - `class Office`: `__init__(self, clock: Callable[[], float] = time.time)`, `apply(self, event: Event) -> None`, `people(self) -> list[dict]`
  - `class Team(BaseModel)`: the team above, unknown fields refused; `Office.set_team(self, team: Team) -> None`, `Office.teams(self) -> dict[str, list[dict]]`
- Produces over HTTP: `GET /api/people` → `{"now", "people": [person], "teams": {machine: [agent]}}`. `now` is the server's time, and a new `now` alone is not a change. `people` is in order of arrival. The stream sends the same JSON as `data:` lines.
- A person: `{"id", "machine", "role", "project", "state", "tool", "detail", "task", "parent", "since", "last", "steps"}`. `id` is `session` or `session:agent`. `parent` is the session's `id` for a helper, else `null`. `state` is one of `thinking typing reading working waiting resting`. `since` is when the state began. `last` is `{"state", "at"}` of the newest `PreToolUse`, or `null`: it stays the same when a `PostToolUse` changes the state to `thinking`. `steps` is `[{"at", "text"}]`, newest first. Times are the server's, in milliseconds.

- [ ] **Step 1: Write the failing tests for `Office`**, with a fake clock. One test per line:
  - each row of the spec's "From events to people" table gives that state, or removes the person
  - an event from an unknown session or helper adds that person; `Stop`, `StopFailure`, `Interrupt`, `SubagentStop` and `SessionEnd` from someone unknown do nothing
  - `SessionStart` from someone new gives `resting` and the step `Arrived`; from someone already there it changes nothing and adds no step. `SubagentStart` gives `thinking`
  - `Interrupt` gives the session `resting`, and turns `waiting` into `thinking` for its helpers, but not for another session's
  - a helper's first event also adds its session if that is missing, with role `claude` and state `thinking`
  - `SessionEnd` removes the session and its helpers, and nobody from another session
  - an event with an older `at` than the person's last one adds a step but keeps the state
  - after `SubagentStop` with `at=100`, an event from that helper with `at=90` does nothing, and neither does a `PostToolUse` with `at=110`, but a `SubagentStart` with `at=110` brings it back. After `SessionEnd` with `at=100`, nothing with `at=90` from the session or its helpers does anything, and an event with `at=110` from the session brings it back, unless it is one of the five above. A helper that left after 30 quiet minutes comes back with any event except those five
  - two `Agent` calls, `("builder", "Build the page")` and `("reviewer", "Review the page")`, then helpers of type reviewer and builder: each gets its own description as `task`; two calls of the same type are handed out in order; a helper that arrives before its `Agent` call gets the description when the call comes; a call whose helper never came is not given to a helper that starts more than 10 seconds later (by `at`)
  - a new `task` replaces the old one, and an empty one keeps it, also with `UserPromptSubmit`
  - a `Notification` raises the session's hand, but not when someone in that session is already `waiting`
  - a helper is gone after 30 minutes without events, a session after 2 hours, and anyone who is `waiting` after 12 hours; a session stays as long as one of its helpers is there
  - the 61st person makes the one who was quiet longest leave
  - the 9th step pushes out the 1st
  - a `PreToolUse` with `Edit` followed at once by its `PostToolUse` gives the state `thinking` and a `last` of `typing` with the time of the first
  - people are listed in order of arrival
  - a team replaces the earlier one of the same machine, in the given order, and leaves other machines alone; an empty list clears it; two agents with the same name become one
- [ ] **Step 2: Run them**: `python -m pytest -q` in `images/agent-office`. Expected: failures, no `app.office`.
- [ ] **Step 3: Write `office.py`.** Step texts, with `detail` where there is one:

  | Event | Text |
  |---|---|
  | `SessionStart`, `SubagentStart` | `Arrived` |
  | `UserPromptSubmit` | `Got a new request` |
  | Edit, Write, NotebookEdit | `Editing main.py` |
  | Read | `Reading README.md` |
  | Grep, Glob | `Searching the files` |
  | WebFetch, WebSearch | `Looking something up online` |
  | Bash, PowerShell | the description, or `Running a command` |
  | Agent | `Asked builder: Build the page` |
  | Skill | `Using the skill <detail>` |
  | `mcp__<server>__<tool>` | `Using <tool>` with `_` as spaces |
  | any other tool | `Using <tool>` |
  | waiting | `Waiting for you` |
  | `PostToolUseFailure` | `That didn't work` |
  | `Stop` | `Finished` |
  | `StopFailure` | `Stopped by an error` |
  | `Interrupt` | `Stopped by you` |

  `PostToolUse` adds no step.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Write the failing HTTP tests**: no token, a wrong token and an empty token give 401; the right one gives 204; an unknown field, a text of 121 characters and an unknown `event` give 422; a body with a `Content-Length` over 4096 gives 413, and over 16384 for `PUT /api/team`; an unknown color or hat and 41 agents give 422; a new team shows up in `/api/people` and in the stream; `/healthz` gives `{"status": "ok"}`; `/api/people` needs no token; `/` has a `Content-Security-Policy` header of `default-src 'self'; frame-ancestors 'self' http://home.home.lan`; a missing or empty `OFFICE_TOKEN` stops the app at startup. Test the stream by calling its generator `updates(office)` directly, because a test client waits forever for a stream's end: the first message comes at once, the next one after a change, and a comment line `: still here` after 15 quiet seconds (make the time a parameter).
- [ ] **Step 6: Write `main.py`.** Compare tokens with `secrets.compare_digest`. Send at most 4 updates a second per viewer. People who are due to leave must leave in the stream too, without a new event. uvicorn waits for open streams before it shuts down, without a limit, so the image starts it with `--timeout-graceful-shutdown 2` (Task 5).
- [ ] **Step 7: Run all tests.** Expected: pass. Then start it with a throwaway token, send one event with `curl`, and see it arrive on `/api/stream`.

### Task 2: The hook script

**Files:**
- Create in `images/agent-office/hook/`: `office-hook.mjs`, `office-hook.test.mjs`, `settings-example.json`, `new-token.ps1`

**Interfaces:**
- Produces: `export function clean(text) → string`, `export function toEvent(input, { machine, now, home, projectDir }) → object | null`, `export function readAgent(text) → { name, about, color, hat } | null`, `export function readTeam(directory) → agent[]`, and as a program: `node office-hook.mjs --url <url> --machine <name> --token-file <path>`, with the hook's JSON on standard input.

- [ ] **Step 1: Write the failing tests** with `node --test`. For `toEvent`:
  - the fields of the table above, for a main session and for a helper
  - `project` from a `projectDir` of `C:\Users\me\code\my-app` and of `/home/node/Homelab`, also when `cwd` is somewhere else; from `cwd` when there is no `projectDir` or its name starts with `scratch-`; `home` when the folder is the user's own home folder. The program takes `projectDir` from the environment variable `CLAUDE_PROJECT_DIR`
  - `detail` for Bash, PowerShell, Read, Edit, Write, NotebookEdit, Agent and Skill; `""` for Grep, WebSearch, WebFetch, AskUserQuestion and an MCP tool
  - `task` from `session_title`, from `mcp__ccd_turn__update_plan`'s `intro`, from `TaskCreate`'s `subject`, and from the `in_progress` entry of `TodoWrite`
  - `helper` is `general-purpose` for an `Agent` call without `subagent_type`
  - `clean`: a web address becomes `[link]`, an IP address `[address]`, an email address `[email]`, a run of 24 or more letters, digits, `_` and `-` that has both letters and digits `[hidden]`; a full Windows or Unix path becomes its last part; ordinary text stays as it is. Both `detail` and `task` go through it, except that a `detail` that is a file's name skips the `[hidden]` rule: `2026-12-19-homepage-and-agent-office-design.md` stays as it is
  - line breaks become spaces; every text field is cut at its limit in the table, tested with one that is too long for each
  - `null` for an unknown event, for a notification other than `permission_prompt`, and for everything with the `agent_type` `web-fetch`
  - **nothing leaks:** build one input per event and per tool with every field the hooks documentation lists, and put the marker `SECRET-MARKER` in every text in it, at any depth, except the ones that may be sent: the last part of `file_path` and `notebook_path`, `description` of Bash, PowerShell and Agent only, `subagent_type`, a skill's name, `tool_name`, `agent_type`, `session_title`, `intro`, `subject` and the `TodoWrite` entry in progress. No result may contain the marker. The test names what is allowed, not what is forbidden, so a new field is covered by itself

  For `readAgent` and `readTeam`:
  - the four fields from a file's top part, with and without quotes; `about` is the first sentence of `description`, cleaned and cut at 120, also when `description` is in double quotes and runs over several lines, or is a block (`>` or `|`)
  - `about` loses a leading `Use this agent when the user` and starts with a capital letter; a text that was cut ends with `…` and is still at most 120 characters
  - an unknown `color` or `hat` becomes `""`; `null` without a `name`, a `description` or a top part; Windows line endings make no difference
  - **nothing leaks:** with `SECRET-MARKER` in the instructions below the top part, in every other field, and in `description` after its first sentence, no result contains it
  - files in order of creation, so a new agent comes last, and by name when that is equal; only `*.md`, including subfolders, at most 40, and of each file only the first 16 KB are read; a missing folder gives an empty list, and an unreadable file is skipped

  As a program, against a small local server: one POST with the right header, and for `SessionStart` and `UserPromptSubmit` also one PUT to `/api/team`, both at the same time and within the same 2 seconds; exit code 0, no output, in under 3 seconds when the server is missing, never answers, or gives 500; when the token file is missing; and when standard input isn't JSON.
- [ ] **Step 2: Run them**: `node --test images/agent-office/hook/`. Expected: failures.
- [ ] **Step 3: Write `office-hook.mjs`.** No packages. It reads `at` as its first action.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Write `settings-example.json`**: the `hooks` block for the PC, with exec form (`"command": "node"` and `args`), `async: true` for every event except `SessionEnd` (`timeout: 1`) and `Interrupt` (`timeout: 3`), and the matcher `permission_prompt` for `Notification`. Exec form has no shell, so `~` doesn't work: the paths are full ones with a placeholder, `C:/Users/YOU/.claude/agent-office/...`.
- [ ] **Step 6: Write `new-token.ps1`** for Windows PowerShell 5.1. It makes 32 random bytes as hex, writes them without a line break to `~/.claude/agent-office/token`, readable only by the user, creates the namespace `agent-office` if it is missing, and creates or replaces the Secret `agent-office-token` (key `OFFICE_TOKEN`) in `agent-office` and `claude-code` from that file. It never shows the token, also not in an error.

### Task 3: The floor plan and walking

**Files:**
- Create: `images/agent-office/app/static/scene.js`, `images/agent-office/tests/scene.test.mjs`

**Interfaces:**
- Consumes: the JSON of `GET /api/people`, as Task 1 describes it.
- Produces, in `scene.js`, without touching the page or the canvas. Distances are in the small pixels of the preview, times in milliseconds. `now` is always the browser's `Date.now()`; `Crew` counts every duration from when it first sees a change, never from the server's times.
  - `plan({ people, teams }, width, before = null) → { width, height, floors, rooms }`. Whoever has an office in `before` keeps it.
    - A floor: `{ machine, title, y, height, lift: spot }`
    - A room: `{ id, kind, machine, x, y, width, height, sign, role, occupant, spots: [spot] }`. `id` is stable. `kind` is one of `office files meeting coffee you servers vacant lounge`. For an office, `sign` is the text on the door (`builder 2`, or `claude: Homelab` for a session and `claude` for a session office that is free), `role` is the agent's name without a number, or `claude`, and `occupant` is a person's `id` or `null`
    - A spot: `{ x, y, facing }`, with `facing` one of `up down left right`
  - `class Crew`: `constructor({ width, still = false })`, `update({ people, teams }, now)`, `resize(width)`, `step(now)`, `floor() → the plan in use`, including the offices of people who are still walking out, `figures() → [figure]`, `lit(roomId) → boolean`. The page draws only `floor()` and `figures()`.
    - A figure: `{ id, person, x, y, facing, moving, seated, place, host, carrying, doing, leaving }`. `place` is a room's `kind`, `visit`, `door` or `lift`. `host` is the sign of the office being visited, or `null`. `carrying` is `folder`, `paper`, `mug` or `null`. `doing` is the state to draw: during the first 5 seconds of `thinking` it is `last.state`
  - `look(person or agent, agent = null) → { color, hat, hair, skin }`. `color` is one of the eight colors or `clay`, `hair` is 0 to 5, `skin` is 0 to 3
  - `describe(figure) → string`, for example `builder is reading: Reading main.py. Walking to the file room.` or `builder is working: Finished. In claude: Homelab's office.`
  - `ago(at, now) → string`, for example `2 min ago`

- [ ] **Step 1: Write the failing tests for `plan`**, at widths of 200, 228, 420 and 640:
  - with 1, 5 and 20 people and teams of 0, 10 and 40 agents: no two rooms overlap, every room and spot is inside the width, and no two spots are the same
  - a floor for every machine with people or a team that isn't empty; `pc` first, then alphabetical; titles `My PC` for `pc`, `Homelab pod` for `homelab`, else the machine's name
  - at least two session offices on `pc` and one elsewhere, then one office per agent in the order of the team, then those of visitors: a further session, another type, or a second helper of the same type (`builder 2`)
  - with `before`: when the first of two builders leaves, the second keeps its office and its sign; when the first session leaves, the second keeps its office; a third session, a visitor who comes or goes, and a new agent at the end of the team move no other office of an agent and no shared room on that floor
  - the spec's shared rooms per floor: `pc`, `homelab` and any other; `vacant` only on `pc`
- [ ] **Step 2: Write the failing tests for `Crew`**, with a made-up clock and steps of 50 milliseconds:
  - everyone in the first `update` is already in place; whoever comes later starts at the elevator and walks to their office
  - each row of the spec's "Goes to" table, including `place`, `host` and what is carried
  - an `update` with the state `thinking` and a new `last` of `reading` starts a trip to the file room, and `doing` is `reading` for 5 seconds
  - a session walks to a helper's office when a helper with its `id` as `parent` appears for the first time, but not for those in the first `update`; when several appear at once, it visits the first
  - a raised hand starts towards my desk within one second, also from the middle of another trip
  - 200 random changes in 60 seconds: nobody starts more than one trip per 20 seconds, not counting arriving, going home, and to and from my desk. Two minutes after the last change, everyone is where their last state says; for `reading` that is their own desk
  - two people who stand still are never on the same spot, except at the elevator; the fourth person at the whiteboard stays at their own desk; a raised hand without a free spot stands in the own doorway (`door`)
  - a helper who is no longer in `people` hands in the report and walks out, and their office is then dark; when the session is gone or already has a visitor, they go straight out; whoever isn't out 40 seconds after leaving `people` is removed at once. One who comes back in the meantime finishes leaving and then arrives again
  - `resize` puts everyone in place at once; a new floor plan in the middle of a walk leaves everyone inside the floor
  - a gap of 10 minutes between two `step` calls (a hidden tab) puts everyone in place at once
  - with `still`, nobody is ever `moving`
  - `look`: the defaults from the spec, the agent's own color and hat win, the same name always gives the same result, and two sessions with different `id`s can differ in hair and skin
- [ ] **Step 3: Run them**: `node --test images/agent-office/tests/`. Expected: failures.
- [ ] **Step 4: Write `scene.js`.** Routes as in the preview: out of the door, along the corridor, through the hall by the elevator to another row, and in again. 60 small pixels per second.
- [ ] **Step 5: Run the tests.** Expected: pass.

### Task 4: The page

**Files:**
- Create in `images/agent-office/app/static/`: `index.html`, `style.css`, `office.js`, `sprites.js`, `request.js`
- Create: `images/agent-office/tests/request.test.mjs`, `images/agent-office/tests/demo.mjs`

**Interfaces:**
- Consumes: `/api/people` and `/api/stream` from Task 1. From Task 3: `Crew` for everything that is drawn, and `look`, `describe` and `ago`.
- Produces, in `request.js`: `tidyName(text) → string`, `check({ name, job }, taken) → { name?, job? }` with a message per wrong field, `request({ name, job, edits, model, color, hat }) → string`

- [ ] **Step 1: Write the failing tests for `request.js`**: `Log Detective!` becomes `log-detective`; at most 40 characters; no dash at the start or end; an empty name, a taken name, an empty job, and the names `claude`, `web-fetch` and `general-purpose` each give a message; the request has the file's path and all six values; line breaks in the job become spaces.
- [ ] **Step 2: Run them, write `request.js`, run them again.** Expected: failures, then pass.
- [ ] **Step 3: Write `sprites.js`** from the preview's drawing code: people from the front, the back and the side, standing, walking, sitting, using a shelf or board, and with a raised hand; what they carry; the ten hats; bubbles; desks; every kind of room; the elevator; the dark office.
- [ ] **Step 4: Write the page**: canvas, card, the two lists of buttons, the form, the empty office and the reconnecting notice, all as the spec describes. Only `textContent` for texts from the server. One `EventSource`; the browser reconnects by itself. Nothing is drawn while the tab is hidden. Keyboard focus survives an update. The page is served over plain `http`, where `navigator.clipboard` doesn't exist: copy with a selection and `document.execCommand('copy')`, and if that fails leave the text selected and say so. The text to select must be inside the open dialog, because nothing outside it can be selected. Times such as `2 min ago` use the server's `now`, not the browser's clock. Readable in a frame 340 pixels wide.
- [ ] **Step 5: Write `demo.mjs`**: sends a team of 10 agents and a made-up working day (2 machines, 3 sessions, 6 helpers, all six states, one text with HTML in it) to a local server, for looking at the page without Claude.
- [ ] **Step 6: Run it with `demo.mjs` and describe what you see.** The router takes the screenshots and compares them with the preview.

### Task 5: Image and manifests

**Files:**
- Create: `images/agent-office/Dockerfile`, `images/agent-office/.dockerignore`, `images/agent-office/test.sh`, `images/agent-office/README.md`
- Create in `kubernetes/apps/agent-office/`: `deployment.yaml`, `service.yaml`, `ingress.yaml`, `README.md`
- Modify: `README.md`, `network/README.md`

**Interfaces:**
- Consumes: everything in `app/`.
- Produces: `ghcr.io/jaydendh/agent-office:0.1.0`; Service `agent-office` in namespace `agent-office`, port 80 to 8000.

- [ ] **Step 1: Write `test.sh <image>`** like `images/claude-code/test.sh`: user 1000, read-only root, no capabilities, 128 MB; the app starts, accepts an event with the token, refuses one without, and serves the page and every file in `app/static/`; the image holds no tests, no `hook/` and no token; a container without `OFFICE_TOKEN` stops; `docker stop` with an open stream takes under 5 seconds.
- [ ] **Step 2: Write the Dockerfile** like k3s-mcp's, with exactly one worker, because everything is in memory, and `--timeout-graceful-shutdown 2`. Build it and run the test. Expected: `all checks passed`.
- [ ] **Step 3: Write the manifests**, like k3s-mcp's Deployment, with one copy, `Recreate`, `automountServiceAccountToken: false`, `OFFICE_TOKEN` from the Secret `agent-office-token`, requests 25m CPU and 64Mi, limit 128Mi memory. Ingress host `office.home.lan`.
- [ ] **Step 4: Server dry run** of a copy in namespace `default`. Expected: every object `created (server dry run)`.
- [ ] **Step 5: Write both READMEs**: what it shows, what is sent and what isn't, how to add an agent and choose its shirt and hat, how to add a machine, how to remove it again.

### Task 6: The homelab pod and the Office tab

**Files:**
- Create: `kubernetes/apps/claude-code/configmap-office-hook.yaml`
- Modify: `kubernetes/apps/claude-code/configmap-settings.yaml`, `kubernetes/apps/claude-code/deployment.yaml`, `kubernetes/apps/claude-code/README.md`, `kubernetes/apps/homepage/configmap.yaml`
- Create: `images/agent-office/hook/copies.test.mjs`

**Interfaces:**
- Consumes: the hook script and `settings-example.json` from Task 2, the Service from Task 5, the layout from the homepage plan.

- [ ] **Step 1: Write the failing test `copies.test.mjs`**: the script in `configmap-office-hook.yaml` is the same text as `office-hook.mjs`, and `70-office.json` in `configmap-settings.yaml` is valid JSON with the same events as `settings-example.json`, except `Interrupt`, which the pod's Claude Code 2.1.332 doesn't know (it needs 2.1.335).
- [ ] **Step 2: Write the two ConfigMap changes and the Deployment change.** Machine name `homelab`, address `http://agent-office.agent-office.svc.cluster.local`. The script goes to `/etc/agent-office/hook/`, the token to `/etc/agent-office/token/`, both read-only. The Secret is `optional: true`, so the pod also starts without it.
- [ ] **Step 3: Run the test and a server dry run** of the changed files in their real namespace. Expected: pass, and `configured (server dry run)` or `created (server dry run)`.
- [ ] **Step 4: Add the Office tab** to the homepage: group `Agents` (tab `Office`, row, 1 column), service `Office`, `id: office`, `iframe` of `http://office.home.lan`, 80% of the window's height in `custom.css`. Also add `Agent office` to the group `Apps`: `href` `http://office.home.lan`, `siteMonitor` `http://agent-office.agent-office.svc.cluster.local/healthz`. Run the homepage's `test.sh`.
- [ ] **Step 5: Update the pod's README**, including that its sessions now show up in the office and what is sent.

Tasks 1, 2 and 3 touch different files and can run at the same time. Task 4 needs Tasks 1 and 3.

### Release (the router, each step with the user's yes)

1. Build the image after the last change and tag it `0.1.0`. Run `test.sh` on that tag, and only then push it. After a wrong push the next tag is `0.1.1`, and `image:` in `kubernetes/apps/agent-office/deployment.yaml` becomes `0.1.1` too: never re-use a tag. The user makes the package public on GitHub. Before the pull request is merged, check that the image can be pulled without a login (ask `ghcr.io/token` for a token without logging in and fetch the tag's manifest with it: `200` means public; `docker pull` proves nothing here, because it may use the login saved in Windows).
2. The user runs `new-token.ps1`. It sets the two Secrets and leaves no token file on the PC.
3. Run `hook/copies.test.mjs`, then open **one** pull request with everything: the office (Tasks 1 to 5), the hooks in the homelab pod and the Office tab. The user merges it at a moment when the homelab chat may end. Check the rollout and `http://office.home.lan`, and that a stream through Traefik stays open for more than 2 minutes.
4. After a first message in the homelab chat, check that Claude and `scout`, `builder`, `reviewer` and `tutor` each have an office. Look at the Office tab on the PC and on a real phone.
5. The user adds one agent through the form and the homelab chat: it gets an office after the next message, with the right shirt and hat.

Nothing is installed on the PC: no `claude` update, no hook, no change to `~/.claude/settings.json` (see "Only my homelab" in the design of the 3D look).
