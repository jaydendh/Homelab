# Custom Homepage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the gethomepage.dev page by my own three-tab page with live data and a 3D office that grows.

**Architecture:** `homepage.py` (Python standard library) polls the lab and serves JSON and the page's files. The page is plain ES modules. Two ConfigMaps built by Kustomize carry everything.

**Tech Stack:** Python 3.15.3, plain JavaScript, three.js 0.170.0, Kustomize, Argo CD.

**Spec:** `docs/superpowers/specs/2026-12-30-custom-homepage-design.md`

## Global Constraints

- No IP address, token, password or key in the repository.
- Each ConfigMap stays under 1 MiB. Over 256 KB it needs `argocd.argoproj.io/sync-options: ServerSideApply=true`.
- All text from outside goes through `esc()` or `textContent`.
- Same Deployment, Service and Ingress names as now, so that Argo CD replaces them in place.

## Review Focus

- A service that hangs: the others still update, and the page still answers.
- Text with HTML in an agent's step or a commit title: shown as text.
- The agent office is offline: listed agents are there, and the page says so.
- An agent leaves or 40 arrive at once: nobody is stuck or outside the building.
- Prometheus answers `NaN` or nothing: "Not measured", never 0%.

## Files

All in `kubernetes/apps/homepage/`.

| File | Job |
|---|---|
| `homepage.py` | Collectors, `/api/status`, `/api/load?hours=1\|24\|168`, `/api/agents`, `PUT /api/look`, the page's files, `/healthz` |
| `site.json` | Services by group, machines, known agents |
| `page/index.html`, `home.css`, `home.js` | Page, tabs, Overview, Dashboard |
| `page/plan.js` | Floors, offices and ways through the building (no browser needed) |
| `page/crowd.js` | Who is where: walking, stairs, elevator, meetings (no browser needed) |
| `page/looks.js` | The choices of a look, and a default look for any name |
| `page/office.js` | The office tab: labels, profile, look editor |
| `page/scene.js`, `people.js`, `blood.js` | The 3D drawing |
| `vendor/` | three.js, three of its addons, the font, the licenses |

### Task 1: The program

- [ ] Tests in `tests/test_homepage.py`, with fake services: parsing, one failing part, a hanging service, status rules (2xx, 3xx, 401 and 403 are up), agents merged per name, steps remembered, known agents, `with` for a helper, look checks (unknown choice, too large, wrong type, older than the saved one), fixed file list, headers.
- [ ] `homepage.py` and `site.json` until they pass. Commit.

### Task 2: The office without a browser

**Produces:** `plan.js` `makePlan(n)`; `crowd.js` `class Crowd { sync(agents), step(dt), people, lift, plan }`.

- [ ] Tests in `tests/office.test.mjs`: every office can be reached for 0 to 40 agents; growing, shrinking and 34 arriving at once leave nobody stuck or outside; a waiting agent stays at the desk; a helper and its caller meet and say the real task; idle agents take breaks.
- [ ] `plan.js`, `crowd.js`, `looks.js` until they pass. Commit.

### Task 3: The page

- [ ] Port the mock-up to `index.html`, `home.css`, `home.js`, `office.js`, with live data and honest empty states. Commit.
- [ ] Check in a browser against fake services, at 1360 and 390 pixels: no error, no sideways scroll, HTML in names shown as text, looks kept after a reload, no WebGL, reduced motion.

### Task 4: The cluster

- [ ] Kustomization, Deployment, Service, Ingress; remove the old ConfigMap, ClusterRole, binding, account and `test.sh`.
- [ ] `kubectl kustomize` renders, sizes under 1 MiB, start in `python:3.15.3-alpine3.25` with a read-only root, user 1000 and the memory limit.
- [ ] README. Commit, push, pull request.
