# Anytype with a daily list that follows my roadmap: design

Status: approved 2026-12-19. Items marked *my call* were filled in by Claude. A fresh reviewer has read the first draft, and its points are worked in.

## Intent

I want my notes and to-do lists on my own homelab, on my phone through the Anytype app. My roadmap already lives in a private GitHub repository (called "the roadmap" below). I want Anytype to show me what to do today, taken from that roadmap, and to update the roadmap when I tick something off.

## Goals

- Notes and to-do lists sync between my phone, my PC and a server in my cluster.
- A **Today** list is always there. When I finish tasks on it, it refills from a **This week** list.
- Both lists follow my priorities: the projects I am working on and what I am learning. When I change those, the lists change.
- Ticking a task on my phone ticks it in the roadmap and records what I did.
- Claude can read the lists and help me with the tasks (step 3).

## Non-goals

- Opening anything to the internet, or to the home Wi-Fi. The lab is a separate network, so my phone and PC sync over Tailscale, also at home. Without Tailscale the app still works and syncs later.
- Updating the roadmap's diagrams or its published web page.
- Repeating habits, such as daily practice. The lists hold tasks that get finished once.
- Choosing priorities for me. I set them, and the lists follow.

It would be a failure if the sync lost or rewrote something in the roadmap that I did not change, if it became the only copy of my notes without a backup, or if anything from the private roadmap ended up in this public repository.

## How the lists work

```
 Roadmap (every task)  ->  This week (10)  ->  Today (3 of those)
      priorities           filled on Monday     refilled as I tick
```

### Priorities

A new file in the roadmap, `focus.md`, holds the order. Each line links to a section of the roadmap that has tasks in it. A section includes its sub-headings.

```markdown
## Projects
1. [Project A](projects.md#project-a)
2. [Project B](projects.md#project-b)

## Learning
1. [Topic A](learning.md#topic-a)

## Next
1. [Project C](projects.md#project-c)
```

In Anytype the same lines are a **Focus** list. Each entry has a group (Projects, Learning or Next) and a number. I can change either on my phone or in GitHub, and the other follows. The first version is filled in from the focus table the roadmap has today, and I check it before the sync starts.

### This week

- Holds 10 open tasks, and Today's 3 are part of them (*my call*, a setting).
- 2 places are for Learning and 8 for Projects (*my call*, a setting). Sections take turns in their numbered order, each giving its next open task as written. If one group runs out, the other gets its places. Next is used only when both have run out.
- On Monday, unfinished tasks carry over first and the free places are filled. A carried-over task is never pushed out to reach the 2 and 8.
- During the week the list shrinks as I tick things off. When fewer than 3 open tasks are left, it fills up again without waiting for Monday, so Today never runs dry.

### Today

- Holds 3 open tasks (*my call*, a setting).
- When I tick one, the next task from This week takes its place at the next sync.
- One of the 3 is from Learning when there is one. The others come from the highest projects, from different sections when possible.
- Anything unfinished stays for tomorrow.
- A "Done today" view shows what I finished.

### When priorities change

Any change to Focus, also just a new order, picks both lists again at the next sync. Tasks that drop off go back to the roadmap pool. Pinned tasks stay.

### Changing it by hand

Every task has a **List** field: Today, This week, or Roadmap.

- **Set to Today or This week by me:** pinned. It stays there until I tick or move it, and takes one of the places. If I pin more than the list holds, they all stay, and the sync adds nothing.
- **Set to Roadmap by me, or deleted in Anytype:** "not now". It is skipped until the next Monday.
- **A new task I add** goes to This week, pinned, unless I choose a list myself.

## How the sync behaves

Runs every 5 minutes. Tasks are the `- [ ]` and `- [x]` lines in the Markdown files named in a settings file, `sync.yml`, in the roadmap. That file also holds the list sizes and my time zone, so they stay private and I can change them without a deployment. The README is not one of those files.

| I do this | This happens |
|---|---|
| Tick a task in Anytype | Its line becomes `- [x]`. A line goes into `log.md` under today's date, with my "What I did" text if I wrote any |
| Add or change "What I did" later | The same log line is updated |
| Untick it | Its line becomes `- [ ]`. The log line stays |
| Add a task in Anytype | It is added to the end of the section I chose, or to a new `inbox.md` if I chose none |
| Reword a task in Anytype | A plain line is reworded. If the line has a link, bold or code in it, the line stays as it is, and the task gets its old title back |
| Delete a task in Anytype | Nothing changes in the roadmap, and the task comes back as "not now" |
| Tick, add or reword on GitHub | The same happens in Anytype |
| Remove a line on GitHub | The task is archived in Anytype |

Rules:

- **It compares three versions:** the roadmap, Anytype, and how both looked after the last sync. That is how it knows which side changed. If both sides reworded the same task, GitHub wins.
- **It never deletes a task line from the roadmap,** and it only writes to task lines, `log.md`, `focus.md`, `inbox.md` and the README's "This week" section. Notes indented under a task are never touched.
- **The README's "This week" section is written by the sync,** between two marker comments, as a copy of the list.
- **Brake:** if one run would change more than 20 task lines, or archive more than 20 tasks, it stops and changes nothing. The README copy and `log.md` do not count.
- **I can see when it is stuck.** A **Sync status** page in Anytype shows the last good run and any problem. If the brake stopped it, the page says what would change and has an "Allow this" box, which counts for that exact change only. Every good run also reports to Uptime Kuma, so silence raises an alert.
- **Missing is not deleted.** A task counts as deleted in Anytype only when asking for that one task says it is in the Bin or gone. If GitHub or Anytype cannot be read, the run ends without changes.
- **It imports only when told to.** If its saved state is missing, it stops instead of importing everything a second time.
- **One commit per run,** straight to the roadmap's `main`, never a force-push, with me as author and committer and no mention of Claude or a bot. If I pushed at the same moment, it drops its commit and tries again on the next run.
- **Dry run first.** It has a mode that prints what it would change and changes nothing. The first runs use it.

### Before the first import

1. I tick what is already done in the roadmap. Some finished tasks are still open there, and they would fill the first lists.
2. The tasks in the README's "This week" section exist only there. The ones I still want move to the right section, because the sync takes that section over.

## Parts

### Step 1: the server

- [any-sync-bundle](https://github.com/grishy/any-sync-bundle), the all-in-one image, version `1.7.1-2026-12-11`, in its own `anytype` namespace, deployed by Argo CD like the other apps.
- Reached at `anytype.home.lan` on TCP 33010 and UDP 33020, through a `LoadBalancer` Service. The wildcard DNS record covers the name. No IP address goes in this repository.
- One pod with one volume. It gets 90 seconds to shut down, because the project asks for at least 70.
- The server makes its own keys on first start. They stay on the volume.
- I make a new Anytype account for this server, as Anytype recommends, and keep its recovery phrase somewhere safe outside the cluster. Claude never sees it.

**Backup**

- Every night the pod restarts. Before the server starts again, its data is copied on the same disk, at most once a day, and only if the last stop was clean.
- A separate job sends that copy to TrueNAS and keeps the last 7. If TrueNAS is off, Anytype still runs, the copy is late, and Uptime Kuma raises an alert.
- The cluster does not use TrueNAS yet. I first create an NFS share for this and a DNS record for TrueNAS.
- A restore is tested before I rely on it.

### Step 2: the roadmap sync

- One pod with two containers: [anytype-cli](https://github.com/anyproto/anytype-cli) `v0.5.4`, which is a bot member of my Anytype space, and the sync program. They talk inside the pod, so the Anytype API is not open to the rest of the cluster.
- The sync is a small Python program with tests, in its own repository and pinned here to one commit, like k3s-mcp. Its repository holds only made-up example tasks.
- The bot joins one space, **Roadmap**. My notes live in another space that it cannot see.
- It reaches the roadmap with a deploy key that works for that one repository. I create the deploy key and the Anytype API key and put them in a Kubernetes Secret myself. They never go in Git.
- The bot has its own account key, the only way to sign it in again. I keep it with my recovery phrase.

### Step 3: Claude

- The Claude Code pod gets Anytype's MCP server, limited to the Roadmap space, so I can ask "what should I do next?" or "help me with the second one".
- This opens the API to one more pod, so it gets its own short design when steps 1 and 2 work.

## Approaches considered

**Server**

| Approach | Trade-off |
|---|---|
| **any-sync-bundle (chosen, *my call*)** | One container. It is a community project by one maintainer, so updates depend on that person. |
| Official any-sync setup | Made by Anytype, but about nine containers and roughly 1 GB of memory, written for Docker Compose. |

**What fills the lists**

| Approach | Trade-off |
|---|---|
| **Fixed rules that follow Focus (chosen, *my call*)** | Predictable, free, and works within minutes. It cannot judge how big a task is. |
| Claude picks the tasks | Better judgement, but it uses my plan's limits and would have to run unattended. Step 3 gives me this when I ask for it. |

**Where priorities live**

| Approach | Trade-off |
|---|---|
| **A small `focus.md` (chosen, *my call*)** | Easy for me and a program to change. The README's focus table stays for explanations, and no longer decides the order. |
| Read the README's focus table | No new file, but its cells are full sentences, so a program cannot safely change it from my phone. |

## Known limits

- The server's data sits on one node. If that node is down, the phone keeps working with its own copy and syncs later.
- Only tasks written as checkboxes appear. Sections without them, such as school today, show nothing until I add some.
- Any device in the lab or on my tailnet can reach the server. Notes are encrypted, and each account has its own recovery phrase.
- If I reword a line and move it to another section in one edit on GitHub, it counts as a new task.

## Done when

1. With Tailscale on, a note written on my phone shows up on my PC, and a backup has been restored into a test copy.
2. I tick a task on Today, and within about 5 minutes the roadmap shows it ticked with my note in `log.md`, and a new task is on Today.
3. I change Focus on my phone, and both lists change at the next sync.
4. A change that is too big stops the sync, shows up on the status page, and goes through after I allow it.
5. The sync's commits show only my name.

## Left to the builder

Memory limits, volume size, names of fields and views in Anytype, how tasks are matched to lines, where the sync keeps its last-seen state, and the test layout.
