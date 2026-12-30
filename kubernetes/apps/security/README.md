# 🛡️ Security hub on k3s

> Two small teams of local AI agents that look for weak spots in my lab and watch for trouble. I review what they find in the Security tab of [my homepage](../homepage/README.md), I can talk to them there, and they tell me about the urgent things on Discord.

This project is part of my [Homelab](../../../README.md). The design is in [2026-12-30-security-hub-design.md](../../../docs/superpowers/specs/2026-12-30-security-hub-design.md).

---

## 📌 Overview

| | |
|---|---|
| **App** | [hub.py](hub.py) and four files next to it, only Python's standard library |
| **Scanner** | [Trivy](https://github.com/aquasecurity/trivy), pinned by digest, and [CISA's list](https://github.com/cisagov/kev-data) of holes that are used in real attacks |
| **AI** | The standard `gemma4:26b` on megatron, through [Open WebUI](../ai/README.md). Nothing goes to an AI outside the lab |
| **Address** | None of its own. It is the Security tab of the homepage, behind its own password |
| **Data** | One SQLite file and Trivy's list, on a 5 GB volume |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |

---

## 👥 The two teams

| Team | Agent | Does |
|---|---|---|
| Security | **Patch** | Known holes in images and machines: what to update first, and why |
| Security | **Warden** | How the cluster is set up: rights, containers, network rules |
| Security | **Gatekeeper** | Open ports, SSH, accounts, firewalls, certificates |
| SOC | **Watch** | Looks at every new alert first: real, harmless, or not sure |
| SOC | **Hunter** | Looks for patterns that no rule catches |
| SOC | **Herald** | Writes the daily report at 8:00 |

Each has an office in the [agent office](../agent-office/README.md), and a laptop that shows what it reads.

**Programs find, agents explain.** Scanners and fixed rules make the findings and the alerts, so nothing is missed because the AI had a bad day. The agents then say what matters, what to do first, and add things no rule looks for. What an agent adds has to quote a line that really exists, and is marked "please check it".

---

## 🔍 What is checked

| What | How | Every |
|---|---|---|
| Container images | Trivy, at once for a new image | Day |
| Cluster settings | Privileged containers, strong accounts, root, loose tags, missing network rules and HTTPS | 2 minutes |
| Machines | The [collector](collector/collect.sh): packages, updates, ports, SSH settings, accounts, sign-ins, firewall | 15 minutes, holes once a day |
| Open ports | A short connection to about 40 usual ports, only on machines I list | 6 hours |
| Certificates | Those of my public sites | 6 hours |
| My other agents | Tells me when one has waited for me for two minutes | 30 seconds |

**Alerts** come from what changed: a sign-in from a new address, many wrong passwords, a new account, a new open port, a new image from an unknown place, new strong rights, a machine that went silent.

**Not covered:** OPNsense and TrueNAS from the inside (only their open ports), and the Convergence servers. Those are live and shared, so they stay out until the others agree.

---

## 🔑 Set it up

The hub runs without any of this and shows what is missing. All of it is in Secrets, so no key or address is in Git. In Windows PowerShell, after Argo CD has made the namespace. New values are read within a couple of minutes, without a restart.

### 1. The password and the AI key

The AI key is from the AI chat page. Turn on **Settings > Authentication > API Keys** as the administrator, then make one under **Settings > Profile > API keys**. A separate account for the agents is best: it needs the **API Keys** permission and access to `gemma4:26b`. An account has one key, and a new key replaces it.

The AI tab of the homepage uses the same key to show the models. Which model is on the card right now is only told to an administrator. Without that right, the tab leaves it out. I prefer that to giving the agents an administrator's key.

For the open ports, list the machines, one on each line: `name address`, then `public` if the internet can reach it, or `nas` if it shares files on purpose. Press Enter on an empty line to end. Only my own machines.

```powershell
& {
  $hidden = { param($ask) [Net.NetworkCredential]::new("", (Read-Host $ask -AsSecureString)).Password.Trim() }
  $data = @{ password = & $hidden "A new password for the Security tab (10 or more)"; "ai-key" = & $hidden "API key of the AI chat page" }
  $lines = while ($line = Read-Host "Machine, such as: megatron <address>") { $line }
  $data.targets = $lines -join "`n"
  @{ apiVersion = "v1"; kind = "Secret"; metadata = @{ name = "security-keys"; namespace = "security" }; stringData = $data } |
    ConvertTo-Json -Depth 4 | kubectl create -f -
}
```

### 2. Discord

1. Make a private category **Homelab** with four text channels: `alerts`, `findings`, `daily`, `agents`. One is enough to start: whatever has no channel of its own goes to `alerts`.
2. For each channel: **Edit Channel > Integrations > Webhooks > New Webhook > Copy Webhook URL**.
3. Run this. An address I leave empty is skipped:

```powershell
& {
  $data = @{}
  foreach ($channel in "alerts", "findings", "daily", "agents") {
    $url = [Net.NetworkCredential]::new("", (Read-Host "Webhook of $channel" -AsSecureString)).Password.Trim()
    if ($url) { $data[$channel] = $url }
  }
  @{ apiVersion = "v1"; kind = "Secret"; metadata = @{ name = "security-discord"; namespace = "security" }; stringData = $data } |
    ConvertTo-Json -Depth 4 | kubectl create -f -
}
```

Then press **Send a test** in the Security tab. Each channel with a webhook of its own gets one message that says what belongs there.

| Channel | Gets |
|---|---|
| `alerts` | High and critical alerts, and what Watch thinks of them |
| `findings` | New critical findings. The rest waits for the daily report |
| `daily` | Herald's report |
| `agents` | "I am waiting for you", from my other agents |

To hear only the urgent ones on my phone: set the server to **Only @mentions**, and `alerts` and `agents` to **All Messages**.

### 3. The collectors

One token for each machine, so that a machine can only speak for itself:

```powershell
& {
  $data = @{}
  foreach ($name in "jayden1", "jayden2", "jayden3", "megatron", "ai", "jellyfin", "vps") {
    $bytes = New-Object byte[] 24; $random = [Security.Cryptography.RandomNumberGenerator]::Create(); $random.GetBytes($bytes)
    $data[$name] = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  }
  @{ apiVersion = "v1"; kind = "Secret"; metadata = @{ name = "security-hosts"; namespace = "security" }; stringData = $data } |
    ConvertTo-Json -Depth 4 | kubectl create -f -
}
```

Put a machine's token on the clipboard, here for `vps`:

```powershell
$t = kubectl -n security get secret security-hosts -o jsonpath='{.data.vps}'
[Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($t)) | Set-Clipboard
```

Then on that machine, as root. It asks for the homepage's address and the token. Only these two small files are downloaded, not the repository:

```bash
cd "$(mktemp -d)"
for f in collect.sh install.sh; do curl -fsSLO "https://raw.githubusercontent.com/jaydendh/Homelab/main/kubernetes/apps/security/collector/$f"; done
less collect.sh install.sh   # read what will run as root
sh install.sh
```

The VPS has to reach the homepage through Tailscale. Don't open the homepage to the internet for it.

### 4. The agents' offices

A copy of the office's token. Without it the agents work, but nobody sees them in the building:

```powershell
$t = kubectl -n claude-code get secret agent-office-token -o jsonpath='{.data.OFFICE_TOKEN}'
@{ apiVersion = 'v1'; kind = 'Secret'; metadata = @{ name = 'agent-office-token'; namespace = 'security' }; data = @{ OFFICE_TOKEN = $t } } |
  ConvertTo-Json -Depth 4 | kubectl create -f -
Remove-Variable t
```

To change a Secret later, delete it and make it again: `kubectl -n security delete secret security-discord`.

---

## 🔒 Security

This program knows every weak spot of the lab, so it gets as little as possible itself.

- **It can't change anything.** Its account may read pods, services, network rules and rights. It may not read Secrets, ConfigMaps or logs. No agent has a tool that runs a command, opens an address or changes a setting.
- **Text from outside is never an instruction.** A log line can hold words that try to give the AI orders. The agents know that, and more important, the worst they can do is write a wrong sentence in the hub.
- **Only the standard model.** [team.py](team.py) refuses every model except `gemma4:26b`, and also a copy under that name that had its refusals taken out. Those follow hidden orders more easily.
- **A password.** The rest of the homepage has none, but this tab does: ten wrong tries lock it for 15 minutes, and a new password signs everybody out.
- **Discord gets little.** Titles and advice go out, but IP addresses are removed. A webhook can only post, so nobody on Discord can reach the lab. At most 20 messages an hour.
- **The AI tab gets numbers and names only.** It has no password, so the homepage gets the models, how many questions each agent asked and how fast the answers were, and no words of them.
- **Collectors only send.** The hub can't connect to a machine or run anything there.
- **`http` in the lab network.** Until the lab certificate works, the password and the tokens travel unencrypted from the browser to the cluster, except over Tailscale.

---

## 🧪 Tests

They need no network, no cluster, no model and no Discord. From the root of the repository:

```bash
python -B -m unittest discover -s kubernetes/apps/security/tests
```

---

## ⚠️ Known limitations

- **Not a real SIEM.** It keeps facts and alerts, not all logs. That is a later step on my roadmap.
- **A "known hole" is not always a problem.** Trivy compares versions. It does not know if my setup uses the weak part. That is what "Accepted" with a note is for.
- **The AI can be wrong.** Its opinions are marked as such, and never close or hide anything by themselves.
- **It shares the graphics card.** The long rounds run at night, between 2:00 and 7:00.
- **One node.** The volume ties it to a node. When that node is down, nobody watches, and Discord stays silent.
