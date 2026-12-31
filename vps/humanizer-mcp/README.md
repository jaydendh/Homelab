# ✍️ Document rewriter for Claude

> A connector that lets Claude rewrite compliance documents through humanizeai.pro, and refuses rewrites that change a requirement.

Runs on my [Netcup VPS](../../hardware/README.md), next to Setlist. Part of my [Homelab](../../README.md).

---

## 📌 Overview

| | |
|---|---|
| **Runs as** | Two containers in Docker: the connector and a Cloudflare tunnel. No open port |
| **Used from** | Claude on the web, the desktop app and the phone |
| **Sign-in** | Its own OAuth for Claude. The approval page is behind Cloudflare Access, for me only |
| **Tools** | `preview` sends nothing, `rewrite` sends the text and checks the answer |

```mermaid
flowchart LR
    C["Claude<br/>reads and builds the Word file"] -->|"paragraphs"| T["Cloudflare tunnel"]
    T --> H["Connector<br/>locks and checks"]
    H -->|"locked text"| S["humanizeai.pro"]
```

---

## 🔒 What It Protects

- **Never sent:** headings, tables, quotes, code, text under eight words, and paragraphs with a line break or a tab inside.
- **Locked:** numbers and periods (30 days, each week), dates, IDs such as AC-2, capitals such as NIST, links, and the names in `terms.txt`. humanizeai.pro sees `[[1]]` instead.
- **Checked:** the locked values must come back once and in order. Rule words such as shall, must, may, not, never and required must stay the same and in order. Limits and conditions such as at least, before, except, or and every must stay the same. No new numbers, no large moves in the sentence, and about the same length.
- **If a check fails:** the original paragraph stays, with the reason.

This finds many changes, but not all: "encrypt" can still become "protect", and in a short sentence two duties can still swap places. Claude compares them as well, but **I read every changed paragraph before a document is used.** It also doesn't replace telling somebody that AI was used, where a customer, an auditor or a policy asks for it.

The text passes through Claude, Cloudflare, this server and humanizeai.pro. The connector saves and logs none of it. The log only counts paragraphs.

---

## 🛠️ Set It Up

First read humanizeai.pro's [terms](https://www.humanizeai.pro/tos) and [privacy policy](https://www.humanizeai.pro/privacy), and check that they allow this for my documents. Compare its API documentation with [humanize.js](src/humanize.js): I wrote that part without seeing the documentation.

### 1. Cloudflare: the lock

Menu names can change a little.

1. In **Zero Trust > Access controls > Applications**, create a **Self-hosted** application for an address such as `documents.example.com`, with the path `authorize`. The rest of the address stays open on purpose: Claude has to reach it, and the connector asks for its own token there.
2. Give it one policy: **Allow**, include **Emails**, my address and nothing else. Turn on 2FA, as for Setlist.
3. Leave **Managed OAuth** off. Copy the **AUD tag**.
4. In **Networking > Tunnels**, create a tunnel called `humanizer` and choose Docker. Copy only the long token.

### 2. The VPS

```bash
git clone https://github.com/jaydendh/Homelab.git ~/homelab
cd ~/homelab/vps/humanizer-mcp
./setup.sh
nano terms.txt   # names that humanizeai.pro must never see, one per line
docker compose build
```

`setup.sh` asks for the address, the token from humanizeai.pro and the values from Cloudflare. At the end it shows what Claude needs. Keep that window open.

### 3. Try one sentence

```bash
docker compose run --rm --no-deps humanizer src/try.js
```

It sends one harmless sentence. `Result: rewritten` is good. If it says that humanizeai.pro refused this server, stop here and ask its support. If a locked value was lost, look at `Answer`: the site changed the `[[1]]`.

### 4. Start it

```bash
docker compose up -d --wait
```

Then in Cloudflare, open the tunnel, choose **Routes > Add route > Published application**, pick the address from step 1 and enter `http://humanizer:8080` as the **Service URL**.

**Check the lock:** in a private window, `/authorize` must show Cloudflare's sign-in, and `/mcp` must say `invalid_token`.

### 5. Claude

In Claude, open **Customize > Connectors > Add custom connector**. Enter the address with `/mcp` at the end. Choose to use my own OAuth client, and enter the client ID and the secret from `setup.sh`. Click **Connect**, sign in to Cloudflare and choose **Approve**.

Then attach a Word file in a chat and write: *Rewrite this with the document rewriter. Show me the preview first.*

---

## 🔄 Look After It

| | |
|---|---|
| **Update** | `cd ~/homelab && git pull && cd vps/humanizer-mcp && docker compose up -d --build --wait` |
| **New private name** | Add it to `terms.txt`, then `docker compose restart humanizer` |
| **Sign Claude out** | `docker compose down -v`, then start it again |
| **New token or address** | `./setup.sh`, then `docker compose up -d`. Claude has to be connected again with the new secret |
| **Logs** | `docker compose logs --tail 50` |
| **Tests** | `npm ci && npm test`, with Node.js 24. They send nothing to humanizeai.pro |

---

## ⚠️ Limits

- It rather keeps an original than lets a doubtful rewrite through, so some good rewrites are refused too.
- 20 paragraphs of up to 6,000 characters per call, and 90 seconds. Cloudflare cuts longer calls off. Claude sends a long document in several calls.
- Claude doesn't send files to connectors that I add myself, so it reads and builds the Word file. Compare the layout with the original.
- If Claude can't connect, look in Cloudflare under **Security > Events**: Bot Fight Mode can block Claude's servers.
