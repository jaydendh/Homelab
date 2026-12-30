# 🎧 Setlist's bot in the agent office

> A small Node.js program that shows how Setlist, my task app, is syncing with my roadmap, as a person in the agent office.

This project is part of my [Homelab](../../../README.md). It's managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder.

Setlist runs on a server outside the homelab, and that server can't connect into the lab. So this program asks Setlist, once a minute, and tells the [agent office](../agent-office/README.md).

---

## 📌 Overview

| | |
|---|---|
| **App** | [bot.mjs](bot.mjs), Node.js with only its standard library |
| **Namespace** | `setlist-office` |
| **Address** | None. Nothing can connect to it, and it can only reach DNS, the office and HTTPS on the internet ([networkpolicy.yaml](networkpolicy.yaml)) |
| **Needs** | Two Secrets that are not in Git (below). Without them the pod runs, and does nothing |

## 👀 What it shows

**setlist-bot** (cyan, headphones) lives on the floor `setlist`.

| In the office | Means |
|---|---|
| On a break | Nothing to do |
| Reading, for a few seconds every 5 minutes | Setlist reads the roadmap as it should |
| Typing | Changes were just saved to the roadmap, with how many |
| Hand up | Setlist can't reach GitHub, or gave no answer three times in a row |

A plain "claude" figure is there with it, as for roadmap-bot: the office only draws a named agent as the helper of a session.

**It never sees a task.** Setlist's answer holds only whether the sync works, when it last read the roadmap, and how many changes are saved and waiting. The key can't read or do anything else.

## 🔑 The two Secrets

Setlist is behind Cloudflare Access. The bot gets in with its own service token, `setlist-office`, which I make in Cloudflare (see `deploy/README.md` in the Setlist repository). In PowerShell, on my PC, after Argo CD has made the namespace. It asks for the values, so they don't end up in the history:

```powershell
$url = Read-Host 'Address of Setlist (https://...)'
$id = Read-Host 'Client ID'
$key = [Net.NetworkCredential]::new('', (Read-Host 'Client secret' -AsSecureString)).Password
@{ apiVersion = 'v1'; kind = 'Secret'; metadata = @{ name = 'setlist-office'; namespace = 'setlist-office' }; stringData = @{ url = $url; 'client-id' = $id; 'client-secret' = $key } } |
  ConvertTo-Json -Depth 4 | kubectl create -f -
Remove-Variable url, id, key
```

Then a copy of the office's token. Nothing is printed:

```powershell
$t = kubectl -n claude-code get secret agent-office-token -o jsonpath='{.data.OFFICE_TOKEN}'
@{ apiVersion = 'v1'; kind = 'Secret'; metadata = @{ name = 'agent-office-token'; namespace = 'setlist-office' }; data = @{ OFFICE_TOKEN = $t } } |
  ConvertTo-Json -Depth 4 | kubectl create -f -
Remove-Variable t
```

Both answer only `created`. The bot walks in within a few minutes, without a restart. After a new office token (`new-token.ps1`), delete this copy and make it again.

## 🧪 Test it

With Node.js 24.2 or newer:

```bash
node --test 'kubernetes/apps/setlist-office/tests/*.test.mjs'
```

After a change to `bot.mjs`, delete the pod once so that it loads the new one.
