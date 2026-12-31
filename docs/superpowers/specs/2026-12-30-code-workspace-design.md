# Coding workspace for the local AI: design

**Date:** 2026-12-30 · **Status:** the workspace approved 2026-12-30; moved from k3s to a container on megatron by me the same day

## What I want

My local AI runs agents that write code: tools I can use, and things for the home lab. I watch and steer them from VS Code in the browser, and see them in the agent office. If they use too much memory, nothing else suffers.

## Approaches

| | For | Against |
|---|---|---|
| **A. An LXC container on megatron with code-server and OpenCode (chosen)** | 32 GB machine, a hard memory limit of its own, a full Linux system to build in, next to the model | Set up by a script and by hand, not by Argo CD |
| B. The same as a pod on k3s | Argo CD deploys it | The nodes have 8 GB; tools have to be put into a read-only image |
| C. Inside the `ai` container | No new container | Agents would run beside Ollama and the chat data |

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Container | `code`, ID 104 (the script refuses an ID that exists), unprivileged, Ubuntu 24.04, 4 cores, 8 GB of memory, 1 GB of swap, 60 GB on `nvme-vm`, starts at boot after `ai`, no GPU | Like `ai`; the limit keeps a hungry build inside |
| Setup | `proxmox/code/setup.sh`, which I run once in megatron's shell. It checks memory, space and names first, shows its plan and asks before it creates anything | Claude can't reach Proxmox |
| Editor | code-server `4.151.0`, port 8080, a password | |
| Agent | OpenCode `1.19.6`; agents `builder` (writes) and `reviewer` (only reads); its settings in `/etc/opencode`, owned by root | Settings there win over a project's own |
| Tools | Node.js 24, `uv` for Python, git, a compiler | |
| Downloads | Pinned versions, checked against a hash in the script | |
| Users | `coder` runs the editor and the agents, with no sudo. `gate` runs the gate | An agent can't read what `gate` holds |
| The gate | A small Node.js program on `127.0.0.1` that holds the Open WebUI key and the office's token. It passes on model requests and office events, and nothing else | The agents use both without being able to read either |
| Model | `gemma4:26b` through `https://ai.lab.crimsonbadger.org/ollama/v1` | Ollama stays private; this path hands tool calls through unchanged |
| Office | An OpenCode plugin reports the agents as the machine `code`: names, tool names and base names of files, never a prompt, a command or content | |
| Address | `code.lab.crimsonbadger.org`: a Service without a selector and an Ingress in Git, the EndpointSlice by hand | Like `ai` and `jellyfin` |

## Limits on the agents

- A firewall inside the container, by user. `coder` reaches the gate, name lookups, and ports 443 and 22 on the internet, but **no** address in the lab: not Proxmox, not OPNsense, not the cluster. `gate` also reaches the chat page and the office on ports 80, 443 and 8080 (Traefik, or a plain http address while the lab names are not finished).
- No sudo, no cluster login, no GitHub login. Private repos come through the gate later ([design](2026-12-30-private-repos-design.md)).
- OpenCode asks before it runs a command. That is a convenience, not a wall: the walls are the users, the firewall and the container.
- `coder` can read the editor's password, so it is used nowhere else.
- I decide what is deployed.

## Risks

- How well this model codes: the first real try worked. `gemma4:26b` wrote a duplicate-file finder with passing tests in 73 seconds, fixed a problem it found and called the reviewer. One try is not a measure, so keep watching.
- Ollama suggests at least 64,000 tokens of context for coding agents. It really gives `gemma4:26b` 32768 on the 24 GB card, with `100% GPU` and 19.7 GB used in total (`ollama ps`), and that works, so OpenCode is told 32000. Raising it is optional, only while `ollama ps` still says `100% GPU`.
- I don't know how much of megatron's memory is free. The script checks and stops if there isn't enough (it did not stop on the first real run).
- No backup of the container yet.

## How I know it works

- The page asks for the password; the container and the page come back after `pct reboot 104`.
- As `coder`: the model answers through the gate; Proxmox, OPNsense and the cluster do not answer; the gate's secrets can't be read; `sudo` is refused.
- The local agent writes a small tool with tests, the tests pass when run by hand, and it shows up in the office while it works.
