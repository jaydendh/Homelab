# Anytype and Progress tabs on the homepage: design

Status: approach approved 2026-12-20 ("Both tabs"). Items marked *my call* were filled in by Claude.

## Intent

The homepage is the page I open first. I want Anytype to have its own tab there, and a tab that shows how far I am with everything on my roadmap.

## Goals

- An **Anytype** tab shows whether my Anytype server works, and one click opens the app.
- A **Progress** tab shows one line per area of my roadmap: how many tasks are done, out of how many, and the percentage.
- Ticking a task in the roadmap changes the numbers by itself, within about 15 minutes.

## Non-goals

- Showing notes or tasks. Anytype has no web page, and the homepage has no login.
- The Today and This week lists. They come with the roadmap sync, and can be added to the Anytype tab then.
- Changing the roadmap. This only reads it.

It would be a failure if a task, an area's name or the key ended up in this public repository, if the homepage showed a task's text, or if it kept showing old numbers as if they were new.

## Approaches considered

| Progress numbers from | Trade-off |
|---|---|
| **A small program in the cluster that counts the ticked tasks (chosen)** | Works before the sync exists. The counting moves into the sync later. Needs a read-only key. |
| The roadmap sync | One program less, but there is nothing to see until the whole sync is built. |
| A GitHub Action that writes the numbers to a file | The homepage would still need a key to read that file. |

## The Anytype tab

One card, right after the Home tab:

| On the card | Meaning |
|---|---|
| Dot | The server's pod runs |
| Answered, 24 h | How much of the last 24 hours the server's port answered. A server that is gone counts as not answering. The dot alone can't see a server that runs but doesn't answer (*my call*) |
| Up for | Time since the pod started |
| Restarts | Restarts of the current pod |
| Memory | What the server uses now |

Clicking the card opens `anytype:`, which Windows and iOS hand to the Anytype app. Without the two slashes, the app only comes to the front. With them, the desktop app would treat the link as a page and replace an open note with an empty one. It opens in the same tab (`target: _self`), so no empty browser tab stays behind.

The numbers come from Prometheus, like those on the other cards. The card doesn't show disk use: for this kind of volume, Prometheus reports the whole disk of the node.

## The Progress tab

```
Roadmap
  Cooking       3 of 10 (30%)
  Gardening     12 of 48 (25%)
```

(Made-up areas. The real names are never in this repository.)

**Where the names come from.** Homepage's `customapi` widget has a `dynamic-list` display, which draws whatever list it receives. The program sends the names along with the numbers, so a new file in the roadmap becomes a new line without a change here.

**The program**, `kubernetes/apps/roadmap-progress/`: one Python file that uses only the standard library, mounted from a ConfigMap into the official Python image. No image to build and no new repository (*my call*).

- Every 10 minutes it asks GitHub's API for the Markdown files in the top folder of the roadmap, and counts the `- [ ]` and `- [x]` lines. Lines inside code blocks don't count.
- `README.md`, `roadmap.md`, `log.md`, `focus.md` and `inbox.md` are skipped, because they aren't areas. A file without tasks is left out.
- An area's name is its file name: `work-notes.md` becomes "Work notes".
- The percentage is rounded down, so 100% always means that everything is done.
- `GET /progress.json` returns only names and numbers. `GET /healthz` returns `ok`.
- If GitHub can't be read, it keeps the last numbers for one hour and tries again every minute. After that it answers with an error, and the card shows the error instead of old numbers.
- It never follows a redirect, so the key only ever goes to `api.github.com`. It never logs the key, the repository's name, an area or a task.

**The key.** A fine-grained GitHub token for that one repository, with read-only access to its contents. I create it and put it in a Secret myself. The repository's name is in the same Secret. The program reads the Secret as files before every check, so it needs no restart, and it waits quietly while there is no Secret.

**Who can see it.** The homepage has no login, so anyone on the lab network or the tailnet can see the names of the areas and the numbers.

## Testing

- The program: unit tests against a fake GitHub on the same computer, for counting, names, skipped files, errors, the one-hour limit, redirects, and that nothing private is logged or returned.
- The homepage: its existing `test.sh`, extended with both tabs.
- After merging: both tabs in the real page, with the numbers compared to a count of the roadmap.
