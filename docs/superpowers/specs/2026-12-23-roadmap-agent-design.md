# My roadmap in Anytype, with Claude picking my tasks: design

Status: draft 2026-12-23. Items marked *my call* were filled in by Claude. A fresh reviewer has read the first draft, and its two points are worked in.

This replaces step 2 and step 3 of the [Anytype design](2026-12-19-anytype-design.md). Step 1 there, the server, is built and running. Where this document is silent, the 19 Dec design still holds.

## Intent

My roadmap lives in a private GitHub repository ("the roadmap" below). I want to see its tasks in Anytype on my phone, and I want an agent to pick what I should do this week and today. I want to ask it why it picked something, and tell it when my priorities change, in plain words in the Claude app. At the end of each week I want a report that counts everything I did and sums up what I could work on next.

## What changes from the 19 Dec design

| 19 Dec design | Now |
|---|---|
| The sync goes both ways from the start | **Stage 1, this design:** GitHub to Anytype only. **Stage 2, later:** both ways, as designed on 19 Dec |
| Fixed rules fill Today and This week | Claude picks them and writes down why |
| Priorities live in `focus.md` in the roadmap | Priorities live on a **Focus** page in Anytype, so stage 1 never writes to the roadmap |
| Claude comes last, as step 3 | Claude is part of stage 1, in the homelab session of the Claude app |
| The sync program has its own repository | It lives in this repository, like the progress dashboard (*my call*, see Approaches) |

## Goals

- Every task in the roadmap shows up in a **Roadmap** space in Anytype, grouped by file and heading, and follows GitHub within about 5 minutes.
- Every Monday, **This week** gets 10 tasks. Every morning, **Today** gets 3 of them. Each picked task says why it was picked.
- In the homelab session I can ask "why this one?", "why not that one?" or "what should I do next?", and get an answer that matches what it wrote down.
- When I tell it my priorities changed, it updates Focus, picks again, and tells me what changed.
- Every Monday morning a **Weekly report** counts what I finished the week before and suggests what I could work on.

## Non-goals

- Writing anything to the roadmap. That is stage 2.
- Talking to the agent inside Anytype, or on my AI chat page. I chose the Claude app.
- Opening anything to the internet or to the home Wi-Fi.
- Repeating habits. As on 19 Dec, the lists hold tasks that get finished once.
- Choosing my priorities for me. It suggests and explains, and I decide.

It would be a failure if:
- anything from the private roadmap ended up in this public repository,
- the sync changed the roadmap at all,
- a bad read of GitHub archived my tasks in Anytype,
- the morning run could do anything besides reading and writing the Roadmap space, or
- I couldn't tell why a task was picked.

## How I use it

**On my phone, in Anytype:** I open the Roadmap space. Today shows 3 tasks, each with a short **Why**. This week shows the 10. Every other task is there too, under its file and heading.

**In the Claude app, in the homelab session:**

| I say | What happens |
|---|---|
| "Why is the router task on Today?" | It answers from the task's Why, my Focus page and the day's pick notes |
| "Why not the backup task?" | It explains what it weighed, using the same notes |
| "School comes first this month" | It changes Focus, picks This week and Today again, and lists what came in and what went out |
| "I'm done with those, give me more" | It refills Today from This week and says why |
| "Help me with the second one" | It reads the task and its notes and helps, like any homelab chat |
| "I also fixed the printer today" | It adds that to this week's **Done outside the roadmap** list, so the report counts it |
| "Go over my week with me" | It walks me through the latest weekly report and answers questions about it |

**When I finish a task:** I tick it on GitHub, as now. Anytype follows within about 5 minutes. If I tick it in Anytype instead, it stays ticked there, and shows up in a **Not ticked in GitHub yet** view, so I can tick it on GitHub later. The sync never undoes my tick (*my call*). Stage 2 will tick GitHub for me.

## How the picking works

### Who picks, and when

- **Every Monday at 06:00** my time (America/Chicago), Claude fills This week with 10 tasks and then Today with 3 of them.
- **Every other morning at 06:00** it looks again. It keeps unfinished tasks, fills free places in Today from This week, and refills This week only if fewer than 3 open tasks are left.
- **Whenever I ask** in the homelab session.
- The times and list sizes are settings (*my call*: 06:00, 10 and 3, as on 19 Dec).
- Between runs, Today does not refill by itself (*my call*). If I finish all 3 early, I ask for more. This keeps Claude as the only thing that picks, so two pickers never fight over my lists.

### What it follows

Firm rules, which Claude must keep:

- A task I put on Today or This week myself is **pinned**. It stays until I tick or move it, and it takes one of the places.
- A task I move to Roadmap myself is **not now**. It is skipped until next Monday.
- Unfinished tasks carry over before new ones come in.
- It picks only open tasks that exist in the roadmap.
- It never changes a task's title, its file, its heading or its tick. Those belong to the sync.

Judgement, guided by Focus (*my call*):

- Focus has three groups, **Projects**, **Learning** and **Next**, each a numbered list of roadmap sections. Higher sections come first.
- About 2 of the 10 are from Learning and 8 from Projects, and one of Today's 3 is from Learning when there is one. These are the 19 Dec numbers, used as a guide.
- Next is used only when Projects and Learning have nothing open.
- Within a section, the next open task as written usually comes first. Claude may skip ahead when a task clearly depends on another, or is too big for a day. When it does, the Why says so.

### What it writes down

- **Why** on each picked task: one or two plain lines, such as "Project A is your #1 focus, and this is its next open task."
- **A pick note** for each run, on a page in the Roadmap space: what it picked, what it left out and why, and what changed since the last run. This is what lets it answer "why not that one?" a week later. Notes older than 8 weeks are archived (*my call*).
- **Focus** itself, when I tell it to change. The note for that run says what the old order was.

### When a priority change has an end

A change stays until I change it again (*my call*). If I give it an end, such as "this month", Claude writes the end date next to that line on Focus. On that date, the morning pick note says the change has ended and asks whether I want the old order back. It keeps the current order until I answer, because only I change my priorities.

### The first Focus

Claude drafts it with me in the homelab session from the sections in the Roadmap space, and I correct it before the first pick. The roadmap's README has a focus table today. I can paste it in, because the sync does not copy the README.

## The weekly report

Every Monday at 06:00 the morning pick writes the report first, then picks the new week, so the suggestions feed straight into This week. A week runs Monday to Sunday in my time zone, the same as on the progress dashboard.

It is a page in the Roadmap space, one per week, inside a **Weekly reports** collection. I read it on my phone in Anytype. There is no separate web page for it (chosen by me, after seeing mockups of both). Anytype takes a page from a program as Markdown, so the page uses only what Markdown gives. Top to bottom (made-up example):

1. **Icon and title:** a chart emoji, "Week of 14 to 20 December", and under it when it was written.
2. **The headline:** "**9 done** · 3 more than last week", in bold.
3. **The split:** a small code block with one bar per group, drawn with characters, so the lengths line up:

   ```
   Projects  ▰▰▰▰▰▰▰▱▱▱  7
   Learning  ▰▰▱▱▱▱▱▱▱▱  2
   Outside   ▰▱▱▱▱▱▱▱▱▱  1
   ```

4. **This week's picks:** a two-column table with done (6 of 10), carried over, and not ticked in GitHub yet.
5. **Done:** a heading per section, with the finished tasks under it as ticked checkboxes that link to the task objects, so I can tap straight into one. Outside work comes last, under its own heading.
6. **Stuck:** a quote block for each task that kept getting carried over, with how many days.
7. **What you could work on:** a numbered list, at most 5, each starting with a short bold line ("**Finish Networking.**") and one sentence after it.
8. **A last line:** "Ask about this report in the homelab chat: go over my week with me."

Sections with nothing in them are left out. If a Markdown feature turns out not to work through the API (a table, say), the builder uses the closest one that does, and says so.

What counts (*my call* for each):

- **A finished task** is one that was ticked during the week, on GitHub or in Anytype. The sync records the day it first sees the tick in a **Done on** field, and clears it if the task is unticked. A task that is ticked and then removed from the roadmap still counts for that week.
- **Done outside the roadmap** is what I tell Claude in the homelab session. It lives only in Anytype, on that week's list.
- Tasks that were already ticked when the sync first imported the roadmap have no Done on date, so they never count. The first report only covers what I finish after the sync starts.
- The count of tasks ticked on GitHub should match the progress dashboard's "finished this week". Anytype-only ticks and outside work are counted on their own lines, so the difference is visible.

What it suggests:

- At most 5 suggestions, each one or two lines, based on the numbers above, Focus, and the pick notes: sections that are nearly finished, focus areas that didn't move, tasks that keep getting carried over, and whether the Learning and Projects split fits how the week went.
- It suggests and never acts on its own. A suggested Focus change only happens when I say so in the chat.
- Reports older than a year are archived (*my call*).

## How the sync behaves (stage 1)

- Runs every 5 minutes. It reads the roadmap through the GitHub API with a read-only key, like the progress dashboard.
- A task is a checkbox line, under the **same rules as the progress dashboard**: the same files are skipped, tasks in code blocks don't count, and a section is the nearest heading above the task.
- Each task becomes an object in the Roadmap space with its title, its file, its heading, its place in the file and whether it is ticked. Lines indented under a task go into the task's text, read-only (*my call*).

| On GitHub I | In Anytype |
|---|---|
| Add a task | A new task appears, on no list |
| Tick or untick a task | The task follows |
| Reword a task | The title follows. List, Why and pins stay |
| Move a task to another heading | It moves with its List, Why and pins |
| Remove a task | The task is archived (it goes to the Bin, from where it can be restored) |

Rules, carried over from 19 Dec:

- **It compares with how things looked after the last run,** to know what changed on GitHub. An Anytype tick that GitHub doesn't have is left alone.
- **It only writes the fields it owns:** title, file, heading, place, tick, text and Done on. List, Why, the pick notes, the weekly reports, Done outside the roadmap and Focus belong to me and Claude.
- **Brake:** if one run would archive more than 20 tasks, or change more than 50, it stops and changes nothing (*my call*: 20 as on 19 Dec, 50 because the first days may bring many rewordings). The Sync status page says what it would do, with an "Allow this" box that counts for that exact change only.
- **Missing is not deleted.** If GitHub can't be read, or a file can't be read, the run ends without changes.
- **It imports only when told to.** If its saved state is missing, it stops instead of importing everything a second time.
- **Dry run first.** The first runs only print what they would do.
- **I can see when it is stuck.** A Sync status page in Anytype shows the last good run and any problem. Every good run reports to Uptime Kuma, and so does every morning pick, so silence from either raises an alert.

## Parts

### The sync pod

- A new app, `roadmap-sync`, in its own namespace, deployed by Argo CD like the others.
- One pod with two containers:
  - **anytype-cli `v0.5.4`**, the headless Anytype client. It runs a bot account that has joined only the Roadmap space. My notes live in another space it cannot see.
  - **The sync program**, one Python file with only the standard library and its tests, mounted from a ConfigMap like `progress.py`. No image to build.
- One volume for the bot's data and the sync's saved state.
- anytype-cli serves the Anytype API inside the cluster, so the morning pick and the homelab pod can reach it too. A NetworkPolicy lets in only the sync container, the morning pick and the homelab pod. Everything else is refused, and this is tested from another namespace.

### The morning pick (chosen by me: walled off by Kubernetes, not only by Claude)

- A Kubernetes **CronJob** in the `roadmap-sync` namespace, at 06:00 in America/Chicago. It starts Claude without a chat (`claude -p`) with the picking instructions and Anytype's MCP server, and stops when the pick is done.
- **Nothing else is attached:** no Kubernetes token, no volume from the homelab pod, no SSH or GitHub key. It gets only its Claude login token, its Anytype key and the picking instructions.
- **A NetworkPolicy limits where it can connect:** DNS, the Anytype API in the sync pod, and the internet for Claude. Nothing else in the cluster or the lab. A NetworkPolicy can't name hosts, so "the internet" means every address outside the cluster and lab ranges.
- Inside Claude, it can use the Anytype tools and nothing else: no shell, no files. This is the second wall, not the only one.
- It uses my Claude subscription through a long-lived login token from `claude setup-token`, and a smaller model (*my call*, a setting), because one short run a day doesn't need the largest.
- If a run is missed, for example because the cluster was down, it is not made up later (*my call*). Uptime Kuma says so.
- **A run counts as done only when that day's pick note exists in Anytype** (added after the reviews). Claude can finish "successfully" even when every Anytype call failed, so the job checks for the note, with a few short retries, before it reports to Uptime Kuma. No note means no report, and Uptime Kuma raises the alert.

### The homelab pod

- **Anytype's MCP server** (`@anyproto/anytype-mcp`, an exact version) is added to Claude Code's settings in the pod, so every homelab session can use the Roadmap space.
- **The picking instructions** are one file in this repository, used by both the morning pick and the homelab pod, and mounted read-only in each, so a session cannot change them. They hold the rules above and no roadmap content.
- Changing the pod's Deployment restarts the pod once, so the open homelab chat drops when this is deployed.

### The homepage's Anytype tab (added 2026-12-24)

I want to see what is on my plate when I open the homepage. The Anytype tab keeps its server card and gets two more:

- **Today:** its tasks, each with a ticked or open box and its title, and "N of M done".
- **This week:** its tasks the same way, and "Done this week: N" (tasks whose Done on falls in this week, Monday to Sunday in my time zone).
- The small label on the right of a row says only "done" for a ticked task. Never notes, the Why, file names or headings.
- **Where it comes from:** the sync program keeps the two lists in memory after each run that read Anytype, and serves them as a small read-only JSON page inside the cluster. The homepage draws it with its own list widget. No new key, and no extra work for Anytype per page view.
- **Stale is never shown as current:** if the lists are more than 15 minutes old, each card shows one line, "The sync hasn't run for N minutes", in place of the tasks (*my call*: 15 minutes is three missed rounds).
- **Who can read it:** a NetworkPolicy lets only the homepage pod reach that page. The homepage itself has no login, so anyone on my lab network or tailnet can see these task titles. **I chose this** on 2026-12-24, which reverses the 20 Dec design's line "it would be a failure if the homepage showed a task's text". Only titles of tasks on Today and This week are shown, never the whole roadmap.
- Titles are cut at 80 characters (*my call*). The lists hold whatever List says, so until the morning pick runs they show only tasks I put there myself.

### The agent office (added 2026-12-24)

I want to see the roadmap's helpers in the [agent office](../../../kubernetes/apps/agent-office/README.md), like the homelab's Claude.

- They appear on their own machine, **roadmap**.
- **roadmap-bot** is the sync. On each run it walks in: reading while it reads GitHub and Anytype, typing while it writes changes. Then it goes on a break until the next run. Its card says "Copies my roadmap from GitHub into Anytype every 5 minutes" (*my call*: an orange jumper and a helmet).
- **Claude**, the morning pick, shows up at 06:00 while it picks and leaves when it is done. It reports with the same hook script as the homelab pod.
- **What is sent:** only what the office already accepts, with fixed words such as "syncing the roadmap" and "picking today's tasks". Never a task's text, a file name, a key or the repository's name.
- **The token:** the office's token, copied by me into a Secret in the `roadmap-sync` namespace. Without it nothing is sent, and the sync and the pick work as before.
- The morning pick's network rule also allows the agent office, and nothing more.
- The two reporters share the machine's team list, so neither may wipe the other's entry.

### Keys, which I make and Claude never sees

- A GitHub fine-grained key with **Contents read-only** for the roadmap only. It is a new one, separate from the progress dashboard's, so each can be revoked alone.
- Three Anytype API keys, all limited to the Roadmap space: one for the sync, one for the morning pick, one for the homelab pod. Each can be revoked alone.
- A Claude login token for the morning pick, from `claude setup-token` on my PC. This is a deliberate exception to the 13 Dec rule that the Claude login never goes in a Secret: it buys a wall that Kubernetes enforces. The homelab pod still has no API key and keeps its own login. If the token leaks, I revoke it in my Claude account settings.
- The bot's account key, the only way to sign the bot in again. I keep it with my recovery phrase.
- Each goes into a Kubernetes Secret that I create. None goes into Git.

### Before the first run

1. Connect my phone and PC to the Anytype server (step 1 of the 19 Dec plan, not done yet).
2. Create the Roadmap space and make an invite link for the bot.
3. Make the keys and Secrets above.
4. Tick what is already done in the roadmap, so finished tasks don't fill the first lists.

## Approaches considered

**Where I talk to the agent**

| Approach | Trade-off |
|---|---|
| **The Claude app, homelab session (chosen by me)** | Best at explaining and re-planning, and already on my phone. Uses a little of my plan's limits every day |
| My AI chat page | Free and private, but weaker judgement, and only works while megatron is on |
| A chat inside Anytype | Talk where the tasks are, but the most work, and Anytype's chat API is a preview |

**Which way the sync goes first**

| Approach | Trade-off |
|---|---|
| **One way, then both ways (chosen by me)** | Can't damage the roadmap, and needs only a read-only key. Ticking still happens on GitHub until stage 2 |
| Both ways now | Ticking on my phone works from day one, but needs a write key, the three-way compare and more safety parts before anything works |

**How the morning pick runs**

| Approach | Trade-off |
|---|---|
| **A CronJob in `roadmap-sync` with its own login token (chosen by me)** | Kubernetes walls it off: no cluster rights, no homelab files, limited network. Costs one more key, a Claude login token in a Secret |
| A second container in the homelab pod | No new key, but it shares the pod's network and its home folder with my SSH key, GitHub key and chats. The limit to Anytype would come only from Claude Code |
| A scheduled task from the Claude app | Nothing to deploy, but it runs in the cloud and can't reach the lab |

**Where the sync program lives (*my call*)**

| Approach | Trade-off |
|---|---|
| **In this repository, mounted from a ConfigMap** | Same pattern as the progress dashboard, with no image to build and no second repository. The code has no roadmap content, so it can be public |
| Its own repository, pinned to a commit (19 Dec plan) | Separate history, but one more repository to look after, for one Python file |

**How the weekly report looks**

| Approach | Trade-off |
|---|---|
| **A page in Anytype (chosen by me)** | Next to my tasks, and I can tap into one. Nothing new to build or open up. Text, tables and character bars only, no real charts |
| A page in Anytype plus a Weekly tab with charts on the Progress dashboard | Real charts, but the homepage has no login, so it would need care about what it shows, plus a read-only Anytype key for the dashboard and more to build |

## Known limits

- Anytype's data still has no copy off its node. For stage 1 that is acceptable: the tasks can be rebuilt from GitHub, and only List, Why, the pick notes and Focus would be lost.
- If the cluster is down at 06:00, that morning's pick is skipped. Uptime Kuma says so, and I can ask in the chat later.
- The morning pick can reach any address on the internet, because a NetworkPolicy can't limit by host name. What it can do there is limited by Claude Code's tool settings, and it holds no key except its Claude token and its Anytype key.
- The Claude login token expires after about a year. Uptime Kuma's alert for a missed pick is how I find out.
- The Anytype API v2 is a preview and may change. anytype-cli and the MCP server are pinned, so nothing changes until I upgrade them.
- Claude's judgement can be wrong. The Why and the pick notes make that visible, and pins let me override it.
- If I reword a line and move it to another heading in one edit, it counts as a new task, as on 19 Dec.

## Done when

1. The Roadmap space has every task of the roadmap, and its count of open and finished tasks matches the progress dashboard.
2. Ticking, rewording and removing a line on GitHub shows up in Anytype within about 5 minutes. Ticking in Anytype leaves GitHub alone and shows the task in "Not ticked in GitHub yet".
3. On Monday at 06:00 This week has 10 tasks and Today 3, each with a Why, and a pick note exists.
4. The same Monday run writes a weekly report, laid out as described above. Its count of GitHub ticks matches the progress dashboard's "finished this week", it lists Anytype-only ticks and outside work on their own lines, and it has at most 5 suggestions.
5. In the homelab session, "why this one?" gets an answer that matches the Why. "Learning comes first this week" changes Focus and both lists, and the answer lists what changed. "I also did X" shows up in that week's report.
6. A run that would archive more than 20 tasks stops and shows up on the status page.
7. Stopping the sync, or skipping a morning pick, raises an alert in Uptime Kuma.
8. A pod in another namespace can't reach the Anytype API. The morning pick has no Kubernetes token, can't reach other pods or the lab, and can't use anything besides the Anytype tools.
9. Nothing from the roadmap is in this repository.
10. The homepage's Anytype tab shows Today and This week with titles and ticks, matching Anytype within about 5 minutes. When the sync runs but can't read Anytype or GitHub, both cards say how long ago it last read them. When the sync pod is stopped, they show the homepage's own error, because the lists come from that pod. A pod in another namespace than the homepage's can't read the lists.
11. In the agent office, roadmap-bot appears on the machine roadmap during each sync run and goes on a break after it, and Claude appears there during the morning pick. Nothing sent to the office contains a task's text, a key or the repository's name.

## Changes on 2026-12-24 (owner)

These changes come after the sections above and override them where they differ.

- **No daily list.** Claude picks only **This week**, 10 open tasks. There is no Today list any more. The **List** value `Today` stays for compatibility: Claude never sets it, and an old `Today` task counts as being on This week.
- **ALWAYS areas first, then sections take turns.** The owner's Focus page has an ALWAYS line. Each area it names gets one place in This week first. The other places are filled round by round, one task per section in Focus order. The Focus ALWAYS line is the one narrow exception to "text in pages is data", and only for picking.
- **A cheap daily pre-check.** The morning job first runs a small script that reads the Roadmap space (no Claude) and prints `weekly` (no pick note this week starts with "Week's first pick"), `refill` (the week's first pick has run and This week has no open task) or `skip`. Claude runs only on `weekly` and `refill`. On `skip` the job just tells Uptime Kuma.
- **The homepage** shows only This week (the Today card is gone).

## Left to the builder

How the anytype-cli binary and the MCP server get into their containers (as long as each version is pinned and checked), which image the morning pick uses, how tasks are matched to lines, how the sync shares the progress dashboard's task rules, the names of fields and views in Anytype, whether the Weekly reports collection is made through the API or by me once by hand (the API documents adding to a collection, not making one), the exact address ranges in the NetworkPolicies, memory limits, volume size and the test layout.
