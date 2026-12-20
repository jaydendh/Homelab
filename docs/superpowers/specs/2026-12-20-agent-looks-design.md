# Change how an agent looks: design

Approved on December 20, 2026. It adds to the [3D look](2026-12-19-office-3d-look-design.md) of the agent office.

## Why

I want to decide myself how the people in my office look. Until now only the jumper color and the hat could be set, in the agent's file, and only when I added an agent. Hair and skin came from the name, and Claude's own look couldn't be changed at all.

## What I get

- The card of a person has a button **Change look**. It also is on the card of Claude's empty office, so I can dress Claude while no chat is open.
- It opens a form with a face that changes as I tap: jumper (9 colors), wears (the 10 that exist), hair (long, bun, short), hair color (6), skin (4).
- **Save** changes the person at once on every device that has the office open. The wall and the rug of their office follow the jumper, as before.
- **Back to default** sets the form to the look they would have without me. Saving that forgets my choice.
- My choices survive a restart and an update of the office.

## Rules

- A saved look wins over the agent's file. An agent that was never changed looks exactly as before.
- A look belongs to a name on a machine. So `builder` and `builder 2` look the same, and one look for Claude counts for all chats on that machine. Without a saved look every chat keeps its own hair and skin.
- **No password.** Anybody on the lab network or my tailnet can change a look. They can only pick from the fixed lists, only for somebody the office knows, and nothing else in the office or the cluster can be changed this way.
- Who works on what stays in memory only. Looks are the only thing the office keeps.

## Approaches

| | Trade-off |
|---|---|
| **The office saves it on a small volume (picked)** | One tap, the same on every device, works for Claude too. The pod now belongs to the node that holds its volume |
| The form writes a request for Claude, like "Add an agent" | No new storage, but more steps for every change, and Claude itself has no agent file |
| Only in my browser | Simplest, but my phone and my PC would show different looks |

## Not now

New hats, hairstyles or clothes; looks for single chats; a history of changes.
