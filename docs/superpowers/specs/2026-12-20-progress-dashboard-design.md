# Progress dashboard on the homepage: design

Status: approved 2026-12-20 ("Build it"), from a clickable preview. Items marked *my call* are details the preview did not settle.

This replaces the Progress tab of [the tabs design](2026-12-20-homepage-anytype-and-progress-tabs-design.md). The Anytype tab stays as it is.

## Intent

The Progress tab should be a dashboard of my progression, not a list: how far I am, how it has moved over time, and where.

## Goals

- **Overall:** finished tasks, the total, the percentage, this week next to last week, finished sections, and the section closest to done.
- **Over time:** finished tasks over the last 12 weeks, as a running total and per week.
- **By area:** one bar per area. Opening it shows a bar for each of its sections.
- Filled from the first day, from the roadmap's history on GitHub. Nothing is stored in the cluster.
- A tick on GitHub shows within about 15 minutes.

## Non-goals

- Showing the text of a task. The homepage has no login.
- Changing the roadmap. This only reads it.
- Choosing other time ranges, goals or forecasts.

It would be a failure if a task's text, the key or the repository's name left the program, if an area, a heading or a number from my real roadmap ended up in this public repository, or if old numbers looked new.

## Approaches considered

| Dashboard from | Trade-off |
|---|---|
| **The counting program serves its own page, shown in the tab like the Agent office (chosen)** | Charts can use the roadmap's Git history. Looks like the homepage. The page is mine to maintain. |
| Grafana panels from Prometheus metrics | Less code, but the charts start empty, and area names become metric labels. |
| More cards on the homepage | No charts. |

## The page

As in the preview: one panel with the overall number, one with the line chart and its table, one with the areas, one with the columns per week. On a phone they stack. Dark slate colors like the homepage, one blue (`#5aa0f0`, checked for contrast on the panel color). It uses the system's font, because the homepage's font can't be loaded from another address (*my call*).

| Situation | What the tab shows |
|---|---|
| Fine | The dashboard |
| No numbers for over 30 minutes (*my call*) | The last numbers, with a note saying since when and why |
| No key yet | "Waiting for your GitHub key" |
| Nothing read yet, or GitHub fails right after a start | The reason, without numbers |

The note replaces the old rule "an error after one hour". Numbers with their time next to them can't be mistaken for new ones.

## The numbers

- **Section:** the nearest heading above a task, in the order of the file. Only headings that have tasks are shown, without their Markdown marks and link addresses. Tasks above the first heading are listed as "Without a heading".
- **Week:** Monday 00:00 to Sunday, in my time zone, which the Deployment names.
- **Finished in a week:** the finished tasks at its end minus those at its start, never below 0. So a task counts in the week I tick it, and a week in which I remove finished tasks counts as 0 (*my call*).
- **Weeks shown:** the last 12, or as many as the roadmap has.
- **An area's "this week":** the same rule for its file. A file that wasn't there on Monday says "New this week".
- **Nearly done:** the started section with the fewest open tasks.

## How the history is read

For each of the last 12 Mondays the program asks GitHub for the last commit before it, and counts the files of that commit. Versions it has already counted are kept in memory, so a normal check is about 13 small requests every 10 minutes. The read-only key for the repository's contents is enough for this.

## Who can see it

The page gets its own address in the lab, `progress.home.lan`. Anyone on the lab network or the tailnet can see the names of areas and sections and their numbers. The names of sections are new: the list showed only areas.

## Testing

- The program: unit tests against a fake GitHub, now with commits and older versions.
- The page: served by the real program from a made-up roadmap and looked at in a browser, at desktop and phone width, in each of the four situations.
- The homepage: its `test.sh`.
- After merging: the real tab, with the numbers compared to a count of the roadmap.
