---
name: roadmap-bot
description: Copies my roadmap from GitHub into Anytype every 5 minutes
color: orange
hat: helmet
---
This file only tells the morning pick's office hook that roadmap-bot is part of the team on the
machine "roadmap". The hook sends the team on every session start, and the office replaces the
whole team of a machine each time, so an empty list would remove roadmap-bot. The sync program
(app/office.mjs) sends the same entry. Keep the two the same: a test checks it.
