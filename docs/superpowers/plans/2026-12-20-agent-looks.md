# Change how an agent looks: implementation plan

**Goal:** a "Change look" form in the agent office whose choices are kept by the office and shown on every device.

**Architecture:** the server gets one new route, `PUT /api/look`, and keeps looks in one JSON file on a volume. Looks travel to every page in the same live stream as people and teams. The page asks for a saved look first and falls back to today's rules.

**Tech stack:** FastAPI and Pydantic as installed, plain JavaScript modules, three.js 0.170.0, Kubernetes manifests deployed by Argo CD. No new dependency.

**Spec:** [2026-12-20-agent-looks-design.md](../specs/2026-12-20-agent-looks-design.md)

## Global Constraints

- Public repository: no IP addresses, local paths, user names, tokens, and no agent names other than `scout`, `builder`, `reviewer` and `tutor`.
- The content security policy stays `default-src 'self'; frame-ancestors 'self' http://home.home.lan`: no inline styles in HTML, nothing from the internet.
- The pod stays user 1000, read-only root, no capabilities, 128 MB, no Kubernetes API.
- `POST /api/events` and `PUT /api/team` keep needing the token. `PUT /api/look` needs none.
- Somebody without a saved look is drawn exactly as in version 0.1.0.
- Text files use LF. Short comments that say why, plain short English.
- The new image version is `0.2.0`. Never re-use a tag.

## The names both tasks use

A look has exactly these five keys, all required, all from these lists (this order):

| Key | Values |
|---|---|
| `color` | `red` `blue` `green` `yellow` `purple` `orange` `pink` `cyan` `clay` |
| `hat` | `none` `cap` `helmet` `glasses` `graduation` `beanie` `headphones` `crown` `chef` `bow` |
| `cut` | `long` `bun` `short` |
| `hair` | `brown` `black` `chestnut` `blond` `purple` `red` |
| `skin` | `light` `tan` `brown` `dark` |

In `app/looks.py` they are called `LookColor`, `LookHat`, `LookCut`, `LookHair` and `LookSkin`, each written as `Name = Literal["...", ...]`.

**Route:** `PUT /api/look` with `{"machine": "homelab", "name": "scout", "look": {...}}`, or `"look": null` to forget it. `name` is the role; a Claude session has the role `claude`.

| Answer | When |
|---|---|
| 204 | Saved (or forgotten) |
| 404 | The office knows nobody of that name on that machine |
| 413 / 422 | Body over 1 KB / not a valid look |
| 503 | It could not be written to the disk. Nothing changed |

**Stream and `GET /api/people`** get a third part next to `people` and `teams`: `"looks": {"homelab": {"scout": {...}}}`, `{}` when there are none.

## Review Focus

1. A broken, empty, missing or read-only looks file: the office starts and works. A failed save answers 503 and neither memory nor file changes.
2. Strange names (`__proto__`, `constructor`, `../x`, 41 characters, emoji), extra keys, numbers instead of words, a look for somebody unknown: refused or harmless, on the server and on the page.
3. Claude: one look for all sessions of a machine; after "Back to default" each session has its own hair and skin again.
4. News that arrives while the form is open doesn't reset the choices, and somebody who leaves meanwhile gives a clear message, not a dead button.
5. Nobody who was never changed looks different from 0.1.0.

## Task 1: the server keeps looks

**Files:** create `images/agent-office/app/looks.py`, `images/agent-office/tests/test_looks.py`, `kubernetes/apps/agent-office/pvc.yaml`; change `app/office.py`, `app/main.py`, `tests/test_http.py`, `tests/test_office.py`, `test.sh`, `images/agent-office/README.md`, `kubernetes/apps/agent-office/{deployment.yaml,README.md}`.

**Produces:** the route and the `looks` part above.

- [ ] `looks.py`: `class Look(BaseModel)` (the five keys, `extra="forbid"`), `class LookChange(BaseModel)` (`machine` 1 to 32 characters, `name` 1 to 40, `look: Look | None` without a default), and `class Looks` with `__init__(self, path: str | None = None)`, `get(machine, name)`, `set(machine, name, look: Look | None) -> None`, `all() -> dict[str, dict[str, dict]]`.
  - File: `{"version": 1, "looks": [{"machine": ..., "name": ..., "look": {...}}]}`. No path: only in memory.
  - `set` writes first and changes memory afterwards. Write to a temporary file in the same folder, flush and fsync, then `os.replace`. A failure removes the temporary file and raises `OSError`.
  - Loading: no file is fine. An entry that isn't valid is skipped, the others stay. A file that isn't JSON of this shape is renamed to `<name>.bad`, so the next save doesn't destroy it, with one line in the log. Nothing in here may stop the office from starting.
  - At most 200 looks: the one changed longest ago goes.
- [ ] `office.py`: `Office(clock=..., looks: Looks | None = None)`, `set_look(machine, name, look) -> bool` (`False` when nobody of that name is known), and `"looks"` in `snapshot()`. Known is: an agent in that machine's team; somebody present on that machine with that role; `claude` on a machine that has a team or somebody present; a name that already has a saved look.
- [ ] `main.py`: the route, `LOOK_LIMIT = 1024`, the same `read_body` and `parse` as the others. `create_app()` reads the environment variable `LOOKS_FILE` (missing or empty: in memory). A comment says why no token is needed and why another website can't use it (a `PUT` from another origin needs a permission this server never gives).
- [ ] Tests: every answer in the table; the five points of Review Focus that concern the server; a look survives a new `create_app()` with the same file; a saved look reaches an open stream; an event and a team still need the token.
- [ ] `pvc.yaml`: `agent-office`, `ReadWriteOnce`, `100Mi`, default storage class. `deployment.yaml`: image `0.2.0`, `LOOKS_FILE=/data/looks.json`, the volume at `/data`, `fsGroup: 1000`, and comments that are still true.
- [ ] `test.sh`: run the office with a folder mounted at `/data` and `LOOKS_FILE`; save a look without a token (204), find it in `/api/people`, refuse a wrong one (422) and an unknown person (404); after `docker stop` and a new container with the same folder it is still there. Also a container with `LOOKS_FILE` in a place it can't write: healthy, and a save answers 503.
- [ ] Both READMEs: the route, the file, the volume (and that the pod now stays on the node that holds it), who may change looks, how to go back to the default, what "Remove everything" has to add. Correct every sentence that says everything is in memory or that sending anything needs the token.

## Task 2: the form

**Files:** create `images/agent-office/app/static/looks.js`, `images/agent-office/tests/looks.test.mjs`; change `app/static/{scene.js,people.js,office.js,index.html,style.css}`, `tests/{scene,people}.test.mjs`.

**Consumes:** the route and the `looks` part above.

- [ ] `looks.js` is the one place for names: `COLORS`, `HATS`, `CUTS`, `HAIR`, `SKIN` (name to color or label), `colorOf`, and `look(who, agent = null, saved = null)`, which returns `{ color, hat, cut, hair, skin }` as words. No three.js and no document in it. `people.js` and `scene.js` import from it and go on exporting what others import from them today, so there is one list of each kind.
  - Without `saved`: the same person as in 0.1.0. The old hair number 0 to 5 gave both the color and the cut (`number % 3`: 0 long, 1 bun, 2 short) and the side of the fringe; keep all three.
  - A `saved` look wins as a whole. A word we don't know (a newer server) falls back to that person's default for that key.
- [ ] `people.js`: `Person` takes the new style. Any cut works with any hair color and any hat.
- [ ] `office.js`: reads `news.looks` (missing: nobody has one), looks names up with `Object.hasOwn`, uses the saved look everywhere a person is drawn (figure, card, list, form) and for the wall and rug.
- [ ] The card of a person and of Claude's empty office has the button **Change look**; the card of somebody who has left has none. It opens a dialog "Change look: scout" with the face, five groups of choices and **Back to default**, **Cancel**, **Save**. The face stays in sight while the choices scroll. The groups share their building code with the form "Add an agent", which keeps its own choices (no clay).
  - Save sends the look, or `null` when the choices equal the default of the person whose card it is. While it is sending, a second tap does nothing. On success the dialog closes and the keyboard is back on the button.
  - A failure keeps the form open with its choices and says in plain words, in sight, what happened: not saved, try again (503 or no connection); no longer in the office (404).
  - News that arrives while it is open changes nothing in it. Escape closes the dialog, not the card behind it.
- [ ] Tests: the lists equal the ones in `app/looks.py`; `look()` without a saved look gives the same colors, cut and fringe as 0.1.0 for 200 names and 50 sessions (compare with the old formula written into the test); every cut with every hair color and hat builds; strange names and unknown words are harmless.
- [ ] Try it in Chrome at 1400x900 and at 390x844, and inside a frame of 334x675, with mouse, finger and keyboard.

## Release

Each step needs my yes: push the image `0.2.0` (after `test.sh` on exactly that image), then one pull request. After the merge: the volume is bound, the office is Ready, a look saved on the PC shows on the phone, and it is still there after the pod was deleted once.
