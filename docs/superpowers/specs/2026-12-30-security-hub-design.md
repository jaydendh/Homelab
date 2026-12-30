# Security hub, SOC team and Setlist tab: design

Status: asked for on 2026-12-30, built in the same pull request as the homepage. Items marked *my call* were not settled in the request.

## Intent

One place where I review the weak spots of all my systems, found by local AI agents that I can talk to, and a second team that tells me on Discord when something happens. Next to it, a tab with this week's tasks from Setlist.

## Goals

- **Security tab:** findings for apps, machines, cluster and network. I mark each one: to review, working on it, accepted with a note. Fixed ones close by themselves.
- **Security team** (Patch, Warden, Gatekeeper) and **SOC team** (Watch, Hunter, Herald), on the local AI. *Names and roles are my call.*
- **Chat** with one agent or with everyone.
- **Discord:** alerts, critical findings, a daily report, and my other agents when they wait for me.
- **Setlist tab:** this week's tasks, read-only.

## Rules

- Never a model with its refusals taken out. Only the standard `gemma4:26b`.
- Report only. Nobody in either team can change the lab.
- Never text from strangers and strong tools in the same agent.
- The phone only for high and critical.
- The live Convergence servers stay out until the others agree.
- No address, key or task text in this public repository.

## Approaches considered

| How | Trade-off |
|---|---|
| **Scanners and rules find, the AI explains (chosen)** | Complete and repeatable, and it still works when the AI is off. The AI only adds judgement. |
| The AI looks for everything itself, with a shell | More flexible, but it misses things, makes things up, and one line in a log could give it orders. |
| Wazuh or another ready-made SIEM | Much more complete, and much heavier: several GB of memory and weeks of tuning. It can come later and feed the same hub. |

| Discord by | Trade-off |
|---|---|
| **Webhooks (chosen)** | Can only post. Nothing to host, and nothing on Discord reaches into the lab. |
| A bot | I could answer from Discord, but then my Discord account would be a way in. |

## Parts

- **`kubernetes/apps/security`:** the hub. Its clock plans the scans, stores the results and runs the agents. Only the homepage can connect to it.
- **`collector/`:** a shell script on each machine that sends a report every 15 minutes. The hub never signs in to a machine.
- **Homepage:** two new tabs. It passes `/api/security/` on to the hub, which has its own password.
- **Setlist:** a new address `/api/week`, with a key that can read this week's tasks and nothing else.
