# Progress Dashboard Implementation Plan

> **For agentic workers:** each task goes to the `builder` agent, then to `reviewer`, then the main session checks it. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The homepage's Progress tab shows a dashboard of finished roadmap tasks: overall, over 12 weeks, and by area and section.

**Architecture:** `progress.py` also counts per heading and reads the roadmap's state at the last 12 Mondays from GitHub. It serves `/dashboard.json` and three static files that draw it. The homepage shows `http://progress.home.lan` in a frame, like the Agent office.

**Tech Stack:** Python 3.15 standard library, plain HTML, CSS and JavaScript (SVG charts, no libraries), Kustomize, Homepage v2.10.0.

**Spec:** [2026-12-20-progress-dashboard-design.md](../specs/2026-12-20-progress-dashboard-design.md)

## Global Constraints

- The repository is public. No real area, heading, task, number or repository name of the roadmap, no IP address, no key. Examples use Cooking, Gardening, Bird watching, Model trains.
- Python: standard library only, works on 3.12 (this PC) and 3.15 (the image). No build step and no external file for the page.
- The key only goes to the API address. No redirects, no proxy. Nothing private in the log: no name, number, commit id or address.
- The four error texts stay as they are: `no key yet`, `GitHub refused the key`, `the roadmap was not found`, `GitHub can't be read`. New: `not read yet`.
- READMEs are in the owner's voice ("I"), in plain, short sentences, with the sections and emoji the file already has.
- Nobody commits or pushes except the main session, after the owner's yes.

## Review Focus

- A roadmap younger than 12 weeks, or than this Monday: no empty weeks, no division by zero, one point in a chart.
- A heading that holds HTML, a link or 300 characters: shown as plain text, without the address, and it doesn't break the layout.
- Monday 00:00 across a change to or from summer time.
- GitHub fails halfway through the history: the last complete numbers stay, never a mix.
- A week in which the finished count drops.

---

### Task 1: Count sections and history

**Files:** modify `kubernetes/apps/roadmap-progress/progress.py`, `kubernetes/apps/roadmap-progress/tests/test_progress.py`.

**Interfaces produced:**

- `count_sections(text) -> list[(name, done, total)]`: in file order, only headings with tasks. `count_tasks(text)` stays and returns the sums of it.
- `heading_text(raw) -> str`
- `mondays(now, zone, count=12) -> list[datetime]`: aware UTC datetimes, oldest first; the last one is the Monday of the week that holds `now` (epoch seconds).
- `Progress(api, secret_dir, clock, zone)`: `clock` is now `time.time`. `refresh()` as before. `dashboard() -> dict`.
- `GET /dashboard.json`, always status 200. `/progress.json` is removed.

```json
{"error": null, "read_at": 1797780316,
 "data": {"done": 45, "total": 104, "percent": 43,
  "sections_done": 4, "sections_total": 11,
  "nearly": {"name": "Track plan", "left": 2},
  "weeks": [{"start": "2026-12-07", "finished": 3, "done": 38}, {"start": "2026-12-14", "finished": 7, "done": 45}],
  "areas": [{"name": "Cooking", "done": 14, "total": 24, "week": 4,
             "sections": [{"name": "Soups", "done": 6, "total": 6}]}]}}
```

`data` is `null` while there are no numbers, and `error` then has the reason. With numbers, `error` is `null` until they are more than 30 minutes old (`OLD_AFTER = 1800`), then it has the last reason. `read_at` is the time of the last good round, or `null`. `nearly` and an area's `week` can be `null`.

**Rules the tests must pin:**

- Heading: `^ {0,3}#{1,6}` followed by a space or the end, outside code blocks. `heading_text` drops closing `#`s, `*`, backticks and `~~`, turns `[text](address)` and `![text](address)` into `text`, joins white space, and cuts after 80 characters with `…`. An empty result, or no heading yet, is `Without a heading`. Two headings with the same text stay two sections.
- Files are read as `git/blobs/<sha>` with the `sha` from the listing (40 to 64 hex digits, otherwise `GitHub can't be read`). The same `sha` is not read twice, also not in later rounds. The caches only keep what the last good round used.
- Past state: `commits?until=<UTC time, 2026-12-14T06:00:00Z>&per_page=1`, then `contents/?ref=<commit sha>`. An empty list means that the roadmap didn't exist yet. A commit that was already counted is not listed again.
- All limits of the current listing (50 files, 1 MB, skipped names, only `.md` files in the top folder) also hold for past versions.
- `weeks` starts with the first week that has a commit by its end. The last entry ends now and uses the current numbers. `finished = max(0, done at the end - done at the start)`, with 0 at the start if there was no commit.
- `week` of an area: the same rule by file name, `null` if the file wasn't there on this week's Monday. A file without tasks counts as there with 0.
- `nearly`: `0 < done < total`, fewest open, first one on a tie.
- `percent` is rounded down, and 0 without tasks.
- Any error in a round leaves the last complete numbers. A missing Secret drops them, as today.

- [x] Step 1: extend the fake GitHub (commits with a time and their own files, blobs by SHA-1), write failing tests for every rule above and every Review Focus line that concerns the program
- [x] Step 2: `python -B -m unittest discover -s kubernetes/apps/roadmap-progress/tests`: the new tests fail for the right reason
- [x] Step 3: implement. `main()` reads the zone from the variable `TIMEZONE` with `zoneinfo`, and uses UTC with one log line if it is missing or unknown
- [x] Step 4: the same command passes, with no test of an unchanged rule removed

### Task 2: Draw the page and give it an address

**Files:** create `index.html`, `dashboard.css`, `dashboard.js`, `ingress.yaml` in `kubernetes/apps/roadmap-progress/`. Modify `progress.py`, `tests/test_progress.py`, `kustomization.yaml`, `deployment.yaml`, `README.md` there.

**Consumes:** `/dashboard.json` from Task 1. The look and behavior come from the approved preview.

- The program reads the three files from its own folder at the start and serves them at `/`, `/dashboard.css`, `/dashboard.js`, with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'` and `X-Content-Type-Options: nosniff`.
- `dashboard.js` puts every name on the page with `textContent`, never with `innerHTML`. Sizes are set through `element.style`, because the policy forbids style attributes.
- It asks for the numbers every 5 minutes and when the page becomes visible again. Without numbers or an answer it asks every 30 seconds, and a request over 15 seconds counts as no answer. It redraws only if something it shows changed, and keeps opened areas open.
- If the program itself doesn't answer, the drawn numbers stay with a note. Without numbers, a panel says so.
- `ingress.yaml` like `agent-office`'s, host `progress.home.lan`. `deployment.yaml` gets `TIMEZONE`, which also makes a new pod start with the new program.

- [x] Step 1: failing tests: the three files with type and headers, `/progress.json` is 404, no `innerHTML`, `insertAdjacentHTML` or `document.write` in `dashboard.js`, no `http` address in the three files except the SVG namespace
- [x] Step 2: build the page, then run the program against a made-up roadmap and look at it at 1280 and 375 pixels: fine, old numbers, no key, not read yet, one week only, long and hostile headings
- [x] Step 3: `kubectl kustomize kubernetes/apps/roadmap-progress` builds, and the ConfigMap has the four files
- [x] Step 4: README: what it shows and to whom, the page's address, the rules for sections and weeks, the new error behavior, the new name of the JSON address, the time zone

### Task 3: Put it in the tab

**Files:** modify `kubernetes/apps/homepage/configmap.yaml`, `test.sh`, `README.md` there.

- The card `Progress by area` becomes the service `Progress` with `id: progress` and an `iframe` widget, `src: http://progress.home.lan`. `custom.css` gives its frame 80% of the window's height.
- [x] Step 1: `test.sh` checks the frame like the Office one and no longer looks for `customapi`, `dynamic-list` or `progress.json`
- [x] Step 2: change `configmap.yaml` and the README (the tab, who can see it, what happens when it is down)
- [x] Step 3: `bash kubernetes/apps/homepage/test.sh` prints `all checks passed` (needs Docker)

### After the merge

- [ ] Argo CD shows both apps Synced and Healthy, and the new pod runs
- [ ] The owner creates the key and the Secret with the README's block, if not done yet
- [ ] The numbers equal a count of the roadmap, and the dashboard looks right in the real tab
