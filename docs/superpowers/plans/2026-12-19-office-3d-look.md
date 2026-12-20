# Office in 3D Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent office as a cozy 3D building in which every agent of my team is always there, walks around and works, like the approved preview.

**Architecture:** Blender scripts write the rooms with their light (`look/`). `scene.js` still decides who walks where, and gets breaks. `staff.js` adds the agents without work to what the server reports. `space.js` turns the flat plan into places in the building. `world.js` and `people.js` show it with three.js. The server and the hook don't change.

**Tech Stack:** three.js 0.170.0 as a file in the repository, plain JavaScript modules, Blender 5.3.1 (Cycles) for the rooms, Node 24 or newer for tests, Python 3.12 for the server.

**Spec:** `docs/superpowers/specs/2026-12-19-office-3d-look-design.md`

**Starting point:** the approved preview. The router gives the builder its folder. Its code is the base for Tasks 2 to 4 and gets tests here. `demo.js` and the jsdelivr address stay out.

**Changed on December 20, 2026:** the office shows my homelab only (design, "Only my homelab"). That touches Tasks 3, 4 and 5, and is the reason for Task 6.

## Global Constraints

- This repository is public: no IP addresses, tokens, passwords, keys or local paths, and no names of my own agents. `scout`, `builder`, `reviewer` and `tutor` may be used.
- Commits carry only the user's name. Builders don't commit, push or touch `~/.claude`.
- three.js is the only third-party code, and nothing is loaded from the internet. The page works with the server's present `Content-Security-Policy`; that header doesn't change.
- `request.js`, `app/office.py` and `hook/` don't change. `app/main.py` changes only as Task 5 says (type of pictures, caching). The 49 tests in `scene.test.mjs` stay as they are, except for the made-up names of Task 1.
- Text from agents reaches the page only through `textContent`.
- A person in state `idle` never shows a green, yellow or red dot, a work screen, or a step as if it were happening now.
- `look/` is at most 7 MB.

## Review Focus

- A helper starts, stops and starts again quickly, or two helpers of the same type overlap: the agent is there exactly once, and `builder 2` stays `builder 2` until they leave. (Task 3)
- The plan changes under somebody who is walking or sitting in a lounge: nobody stands in a wall, in the wrong kind of room, or outside the building. (Task 3)
- An agent is removed from the team, renamed or gets another color while their card is open. (Tasks 3 and 4)
- The rooms load slowly, partly or not at all, or the browser has no WebGL: lists, card and form still work. (Task 4)
- The page inside the homepage's Office tab, where it is lower and the wheel also scrolls the page around it. (Task 4)

---

### Task 1: The fixes from the last review

**Files:** Modify `images/agent-office/tests/demo.mjs`, `images/agent-office/tests/scene.test.mjs`, `docs/superpowers/plans/2026-12-19-agent-office.md`, `kubernetes/apps/agent-office/README.md`

- [ ] **Step 1:** Replace the six names of real agents in `demo.mjs` and `scene.test.mjs` by made-up ones (`log-detective`, `backup-keeper`, `photo-sorter`, `recipe-writer`, `garden-planner`, `travel-agent`), and their jobs too. `node --test tests/`: all pass. A search for the six old names in the repository finds nothing.
- [ ] **Step 2:** In the Release section of the office plan: step 1 builds the image after the last change, tags it `0.1.0`, runs `test.sh` on that tag and only then pushes it; after a wrong push the next tag is `0.1.1`. Step 3 says that the homepage pull request is merged first, and that `hook/copies.test.mjs` belongs to the pull request with Task 6. Step 5 first copies `office-hook.mjs` to `~/.claude/agent-office/` and runs it once, and only then changes the settings. Step 7 runs `copies.test.mjs` before the pull request.
- [ ] **Step 3:** In "Remove everything" of the README, step 4 also deletes the ConfigMap `claude-code-office-hook` in the namespace `claude-code`, after a check that the deployment there no longer mentions `office-hook`.

### Task 2: The rooms

**Files:**
- Create: `images/agent-office/art/{shapes.py,rooms.py,go.py,go.ps1,README.md}`
- Create: `images/agent-office/app/static/look/rooms.json`, `look/<room>.webp`, `look/office{0..3}-off.webp`
- Modify: `.gitattributes`: `images/agent-office/app/**/*.webp binary`, **after** the line `images/agent-office/app/** text eol=lf`, because the last match wins and that line would damage the pictures. (`.dockerignore` already keeps `art/` out.)
- Test: `images/agent-office/tests/look.test.mjs`

**Interfaces, produces:** `rooms.json`, a list of

```json
{ "name": "office0", "width": 3.6, "index": 2, "corners": "<base64>", "faces": "<base64>",
  "halos": [[x, y, z, size, isFire]], "screen": [x, y, z, w, h, degrees], "windows": [[x, y, z, w, h]],
  "glass": [x, y, z, w, h], "flames": [[x, y, z]], "lift": [x, y, z, w, h] }
```

- `x` goes right, `y` from the front (0) to the back wall (3), `z` up, in metres. `index` is the number of bytes of one entry of `faces`.
- One corner is 16 bytes, little endian: three `int16` in millimetres, two empty bytes, two `uint16` for the place in the picture, then red, green, blue and a code: 0 plain, 40 wall, 80 rug, 120 lamp, 160 server light, 200 always bright.
- The light in a picture is `value ^ 2.4 * 6`.
- Names: `office0..3 files meeting1 meeting2 coffee you servers1 servers2 vacant lounge0..2 corridor lift stairs`. `lounge0` has a sofa, `lounge1` the December tree, `lounge2` beanbags.

- [ ] **Step 1: Write `look.test.mjs`.** It fails without the files, and checks: all 18 names are there once; every `faces` entry points to an existing corner; every corner lies inside `-0.2..width + 0.2`, `-2.2..3.2`, `-0.5..3.3`; every code is one of the six; every picture exists and starts as a WebP file; only offices have `screen`, `glass` and an `-off` picture; the folder is at most 7 MB; no file contains `Users`, `C:\` or a user name; `git check-attr text` says `unset` for a picture.
- [ ] **Step 2: Move the scripts in,** run `go.ps1 rooms.py all 160`, look at each room in the page, run the test: pass.
- [ ] **Step 3: Write `art/README.md`:** what it is for, how to run it, that it takes about 90 seconds, how to add a room or change furniture, and that the Store version of Blender starts only through `blender-launcher.exe` and shows no output, which is why `go.py` writes a log.

### Task 3: Breaks and places

**Files:**
- Modify: `images/agent-office/app/static/scene.js`
- Create: `images/agent-office/app/static/staff.js`, `images/agent-office/app/static/space.js`
- Test: `images/agent-office/tests/breaks.test.mjs`, `staff.test.mjs`, `space.test.mjs`, `day.test.mjs`

**Interfaces, produces:**
- `staff.js`: `class Staff { everyone({ people, teams }): Person[] }`. An agent of a team has the id `agent:<machine>:<name>`, at work or not. Without work: `state: 'idle'`, `parent: 'break'`, `before: { task, steps } | null`.
- `scene.js`: `STATE_TEXT` is exported and has `idle: 'On a break'`; lounges have two spots per 66 small pixels; `Crew` as before, plus breaks for people in state `idle`.
- `space.js`: `U`, `DEEP`, `STRIP`, `DROP`, `columns(plan)`, `rowsOf(floor)`, `terrace(plan, floor, row)`, `terraces(plan)`, `corner(plan, room)`, `place(plan, x, y): { x, y, z }`, `heading(plan, figure): radians`, `sits(plan, figure): number | null`, `loungeStyles(plan, month)`, `bestColumns(width, height, rowsFor)`.

- [ ] **Step 1: `staff.test.mjs`:** an agent has the same id before, during and after a job; the second helper with that name keeps their own id, also after the first has finished; `before` holds the last task and steps; an agent who leaves the team is gone; people of a machine without a team come through unchanged; a role called `__proto__` breaks nothing.
- [ ] **Step 2: `breaks.test.mjs`:** someone idle strolls, stays 12 to 26 seconds and comes home; at most half of the idle people are away; one spot of `coffee` and `files` stays free; called in the middle of a stroll, they go to their desk at once, and the session visits them; after a job they visit the session with a paper and come back; with `still` nobody strolls; `describe()` says "On a break"; a person whose lounge moves or whose row disappears is placed where they belong.
- [ ] **Step 3: `space.test.mjs`:** each kind of spot lies inside its own room; the way from the corridor to the chair goes around the desk; stairs start and end at the height of the corridors; the second machine starts below the first; `loungeStyles` gives the tree only in December and only on my PC's floor; `bestColumns` gives 2 to 9.
- [ ] **Step 4: `day.test.mjs`:** 45 minutes of random news with 2, 3, 5 and 7 columns: every agent is always there, no place is outside the building, nobody moves more than 0.9 m in 50 ms while walking, no two people stand on one spot. At most 20 seconds in all.
- [ ] **Step 5: The main floor.** One floor of the building has all the shared rooms: the one of `pc` if it is there, else the first in the order of the floors. So a building with only `homelab` has the first block of offices first, then `files meeting coffee you servers vacant lounge`, then the rest, and the December tree. The other floors stay as they are. `plan()` also says which one it is: `main: <machine>` (`null` without floors). Tests in `breaks.test.mjs` or `space.test.mjs`: homelab alone has each of these rooms once, at 2 to 9 columns; reading goes to the file room there, thinking to the meeting room, waiting to my desk, working to the server room; no shared room moves when a person or an agent comes or goes. `day.test.mjs` also plays a day with only `homelab` and its four agents.
- [ ] **Step 6: Bring in the code, run all tests:** pass, also the 49 old ones.

### Task 4: The page

**Files:**
- Create: `images/agent-office/app/static/world.js`, `people.js`, `vendor/three.js`, `vendor/three-LICENSE.txt`
- Modify: `index.html`, `office.js`, `style.css`
- Delete: `images/agent-office/app/static/sprites.js`
- Test: `images/agent-office/tests/people.test.mjs`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces, in `world.js`: `class World { constructor(stage, { onPick, still }); load(progress): Promise<void>; build(plan, tintOf); render(figures, view, seconds); visit({ person } | { room }); whole(); turn(dx, dy); zoom(factor) }`. In `people.js`: `COLORS`, `HATS`, `class Person { pose(name, options) }`, `portrait(canvas, style)`.

- [ ] **Step 1:** `vendor/three.js` is `build/three.module.min.js` of the npm package `three` 0.170.0, unchanged, with its license next to it. Write its SHA-256 into the README.
- [ ] **Step 2: `people.test.mjs`:** `COLORS` and `HATS` have a value for everything the server accepts; every pose can be drawn for every hat without an error; an unknown color gives clay and an unknown hat nothing. (three.js shapes work in Node, only drawing doesn't.)
- [ ] **Step 3: Bring in the page.** The text about the preview goes; the form's text says again that the agent shows up after my next message. `World` gets `dispose()` or an equal way to free the shapes of a building it replaces. The size for the loading bar comes from `rooms.json` and the pictures, not from a fixed number. Paths to `look/` start from the module (`import.meta.url`), because the page lives at `/` and its files at `/static/`.
- [ ] **Step 4: Inside another page** (`window.top !== window`, like the homepage's Office tab) the wheel and swipes belong to the page around the office until I step in: with a button "Look around the office" at the bottom of the stage, or by clicking a person or an office. Until then nothing calls `preventDefault` on the wheel, and the canvas has `touch-action: pan-y`. "Done looking around" and Escape (with no card or form open) give the wheel back. The lists and the form work the whole time. Opened by itself, the office has neither button.
- [ ] **Step 5: One machine.** While only one machine reports, no text names it (lists, card, signs). Names that are taken in the form come from the team of the main floor (`plan().main`). The result page of the form says where the text goes: into the homelab chat in the Claude app. `demo.mjs` plays only `homelab` with `scout`, `builder`, `reviewer` and `tutor`; with `DEMO_PC=1` also the PC, as before.
- [ ] **Step 6: Try it with the real server** and `tests/demo.mjs`, with one machine and with two, in a real browser, with the server's own security header: no message in the console; a person, an office, the plus, the keyboard, Escape; a text with HTML shows as text; stopping and starting the server; 1400, 1024, 820, 390 and 360 pixels wide, nothing wider than the screen; reduced motion; no WebGL; a missing picture; inside a frame of 1100 x 640 pixels; 40 people. After 10 minutes with many changes, the number of shapes in memory (`renderer.info.memory`) no longer grows.

### Task 5: The image and the texts

**Files:** Modify `images/agent-office/app/main.py`, `images/agent-office/tests/test_http.py`, `images/agent-office/test.sh`, `images/agent-office/README.md`, `kubernetes/apps/agent-office/README.md`, `kubernetes/apps/claude-code/README.md`, `kubernetes/apps/homepage/configmap.yaml`, `README.md`, `docs/superpowers/specs/2026-12-19-homepage-and-agent-office-design.md` (one line that points to the new design), the constraints of `docs/superpowers/plans/2026-12-19-agent-office.md` (three.js)

- [ ] **Step 1:** In `main.py`: `.webp` files are sent as `image/webp` (the slim Linux image doesn't know that ending), and `/` and everything under `/static/` carry `Cache-Control: no-cache`, so after an update a browser never mixes old and new files; an unchanged file still costs only a `304`. Tests first, in `test_http.py`.
- [ ] **Step 2:** `test.sh` also checks the content types of `.js`, `.json` and `.webp`, the `Cache-Control` header, that the license is there, and that the image holds no `art/`.
- [ ] **Step 3:** Build `0.1.0` and run `test.sh`: `all checks passed`, with the 128 MB limit unchanged.
- [ ] **Step 4:** Every text that says "pixel" says what is true now. The homepage's card: "3D office with all my Claude agents". `kubernetes/apps/homepage/test.sh`: passes.

### Task 6: Only the homelab reports

**Files:** Modify `images/agent-office/hook/new-token.ps1`, `images/agent-office/hook/office-hook.test.mjs` (its tests of that script), `kubernetes/apps/agent-office/README.md`, `kubernetes/apps/claude-code/README.md`, `images/agent-office/README.md`, `docs/superpowers/plans/2026-12-19-agent-office.md` (Release)

- [ ] **Step 1:** `new-token.ps1` sets the two Secrets and leaves no token on the PC: it writes no file at all, so nothing can stay behind, also not after Ctrl+C. With `-KeepOnThisPc` it keeps the file as before, for the day I connect the PC too. Tests first.
- [ ] **Step 2:** The READMEs say that the homelab's Claude reports and the PC doesn't. How to connect a PC (or another machine) becomes one short section, "Connect another machine", with what is there today.
- [ ] **Step 3:** The Release section becomes: (1) build, test, push the image, make the package public; (2) the user runs `new-token.ps1`; (3) `copies.test.mjs`, then **one** pull request with everything: the office, the hooks in the homelab pod, the Office tab. The user merges it at a moment when the homelab chat may end; (4) check the rollout, a stream of more than 2 minutes, that after a first message in the homelab chat Claude and the four agents have their offices, and the tab on the PC and on a real phone; (5) the user adds one agent through the form and the homelab chat. Updating the PC's `claude` and changing its settings are gone.

## Release

As in the Release section of the office plan (Task 6 changed it), each step with the user's yes: build, test and push the image (a new tag after a wrong push, never re-use one); the user runs `new-token.ps1`; **one** pull request with everything, merged by the user when the homelab chat may end. Before anything is published, the user looks at the finished page. After the rollout: look at `http://office.home.lan` and the Office tab on the PC and on a real phone, and check that Claude and the four agents of the homelab have their offices. The PC gets nothing installed.
