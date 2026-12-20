# The agent office in 3D

The look of the [agent office](2026-12-19-homepage-and-agent-office-design.md): a cozy 3D building on the homepage in which every one of my agents has their own office, walks around and works, like in a corporate office.

Where this page and Part 2 of that design differ, this page wins. The server, the reporting script and what they send don't change.

## Intent

I saw a sample made in Blender next to the pixel look and picked the 3D one. Then I asked for all agents on the homepage, each with their own office, walking around and working like in a corporate office, in the 3D Blender look, and cozy. The preview shows all of it with a made-up day.

## Only my homelab

On December 20, 2026 I decided that the office shows the agents of my homelab only, not the ones on my PC. Where the texts below or the earlier design speak of my PC, this wins:

- Only the Claude in my homelab (the `claude-code` pod) reports to the office. My PC gets no hook, no changed settings and no token.
- The building is one house with one elevator. The homelab has all the rooms: offices, file room, meeting room, coffee corner, my desk, server room, lounge, and the empty office for a new agent.
- Its agents are `scout`, `builder`, `reviewer` and `tutor`, next to Claude itself. A new agent is made in the homelab chat, and then gets an office here.
- The code still knows more than one machine, each with its own floors. Nothing shows as long as only one reports, and I can connect another one later.

## What I get

- **Every agent is always there.** Nobody vanishes when there is no work. An agent without work is on a break: they read, drink tea or nap in their own office, and stroll to the coffee corner, the lounge, the file room or a colleague.
- **Work looks like work.** When Claude calls an agent, that same person gets up from their break, gets a visit from the session that asked, goes to their desk, the file room or the whiteboard, and hands in a report afterwards.
- **A warm house.** Wood, lamps, fairy lights, rugs, curtains, plants, a fireplace, a cat, snow outside in winter, and a tree in December.
- **Real 3D.** I can turn the building, zoom in, and click a person or an office to go there. The camera walks along with them.
- **Every agent I add fits in at once:** any shirt color and any hat, without Blender.

## Nobody looks busy who isn't

The office exists to show what is really happening, so a break must never look like work:

- The name sign has a grey dot for a break, and green, yellow or red only for what the server reports.
- The card says "On a break", and the page counts "5 at work, 9 on a break" in two separate lists.
- On a break, the screen shows a campfire, never code.
- Only the two things a person on a break has in common with work are walking and standing at the file room's shelf.

## What changes from Part 2

| Before | Now |
|---|---|
| An office with nobody in it is dark | Only an office for a session that isn't running is dark |
| A helper that is done hands in the report and leaves by the elevator | They hand in the report and go on a break. Only an extra helper (`builder 2`) leaves |
| A helper comes in by the elevator | An agent of my team is already in the building. Extra helpers and agents I just added come by the elevator |
| The card of an agent without work shows the job | It also shows their last task, as long as the page stays open |
| Nothing from others is used | One library from others: [three.js](https://threejs.org) (MIT license), as a file in this repository |

Still true: nothing is loaded from the internet, and all rooms and people are made by scripts in this repository.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **Real 3D, with the light of the rooms made in Blender (chosen)** | Soft lamp light like the sample, people who really walk, and I can turn the building. Needs a 3D library and about 7 MB the first time |
| Finished pictures, put together by the browser | Works without a graphics chip, but people have only a few fixed poses and nothing can turn. It was the plan before this one |
| Everything calculated in the browser, also the light | No Blender needed, but the soft light of the sample is too slow on a phone |

## How it works

**Rooms.** Scripts in `images/agent-office/art/` build 18 room pieces in Blender and calculate how much light falls on every spot. The result is one file with the shapes and one small picture per room. I only run this to change a room; it takes a minute and a half. The server's image holds the finished files, not Blender. Wall and rug take the agent's color in the browser.

**The building.** Every row of rooms lies lower and further to the front than the one behind it, like terraces on a hill, so no room hides another. Stairs join the rows, and there is an elevator. (A second machine would get its own floors below.) How many rooms are in a row follows from the window, so that everything fits.

**People** are made of simple round shapes by the page itself, and moved by code: walking, typing, reading, thinking, raising a hand, sitting in an armchair with a mug.

**Walking** stays the code that was already built and tested. It gets breaks, and a small layer that turns its flat floor plan into places in the building.

**Breaks.** Between two strolls someone stays at their desk for 14 to 34 seconds, and a stop lasts 12 to 26 seconds. At most half of the people on a break (rounded up) are away at once, and one place in the coffee corner and the file room always stays free for work.

**On a phone** the office starts as wide as the screen. One finger moves over it like over a map, two fingers zoom, and the card opens at the bottom.

## When something is missing

- Until the rooms are loaded, the page shows how far it is. The lists, the card and the form work from the start.
- Without 3D in the browser (WebGL), or if the files don't load, the page says so, and the lists still work.
- With "reduce motion" turned on, nobody walks or strolls: everyone is simply where they belong.

## Limits I accept

- The first visit loads about 7 MB. After that the browser asks only whether something is new.
- Breaks are made up by the page. Two browsers show different strolls, but the same work.
- A PC or phone without a graphics chip may be slow. Measured: 240 pictures a second on my PC, and 83 at phone size with the processor slowed down four times. A real phone hasn't been tried.

## Order

The pixel version was never online, so the office goes online in 3D right away, as version 0.1.0.
