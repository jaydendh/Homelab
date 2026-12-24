# Local AI server: design

**Date:** 2026-12-23 · **Status:** approved 2026-12-23 (option A)

## What I want

A private chat page, like ChatGPT, for models that I download and run on my own GPU. For me, on my own devices, at home and through Tailscale. Nothing is reachable from the internet.

## Approaches

| | For | Against |
|---|---|---|
| **A. Ollama and the chat page in one container on megatron (chosen)** | Simplest; Ollama stays private; works when k3s is down | The chat page isn't managed by Argo CD |
| B. Chat page on k3s, Ollama on megatron | Chat page in GitOps | Ollama has no login and would have to listen on the network; needs both machines |
| C. megatron as a k3s GPU node | Kubernetes runs GPU jobs | Most work; a VM would take the GPU away from Jellyfin |

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Where | Unprivileged LXC container `ai` on megatron, Ubuntu 24.04, 6 cores, 12 GB memory, 300 GB on `nvme-vm` | A container shares the GPU with Jellyfin; models need space |
| GPU | The same optional device mounts and driver version as Jellyfin's container | Works there already; a missing GPU can't stop the container from starting |
| Models | Ollama, listening on `127.0.0.1` only | It has no login |
| Chat page | Open WebUI on port 8080, no Docker | Login, history, downloads models by name; one layer less to look after |
| Accounts | I make the first account, which becomes the admin; sign-up is closed after that | Nobody else can join |
| First model | `gemma4:26b` (16 GB) | Fits the 24 GB card and leaves some room for Jellyfin |
| Address | `http://ai.home.lan`: a Service without a selector and an Ingress in Git, the EndpointSlice by hand | This repository is public, so the address can't be in it. Traefik doesn't allow ExternalName Services here |
| Start order | TrueNAS, Jellyfin, then `ai`; all start at boot | |

## Limits

- A very large model can fill the GPU, and Jellyfin might then fail to convert a video. Ollama frees the memory after 5 minutes without use.
- The driver version in the container must match the host's. After a driver update, update both containers too.
- The container's address must stay the same: it gets a DHCP reservation in OPNsense, which I make.

## How I know it works

- A prompt is answered with the model fully on the GPU (`ollama ps` says `100% GPU`).
- Port 11434 doesn't answer from the network; port 8080 does.
- After a reboot of megatron, TrueNAS, Jellyfin and the chat page all come back without help.
- `http://ai.home.lan` opens the chat page.
