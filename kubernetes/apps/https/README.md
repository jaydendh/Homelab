# 📜 HTTPS certificate for the lab

> One wildcard certificate from Let's Encrypt for `*.lab.crimsonbadger.org`, and Traefik serving it for every Ingress. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's the second step towards HTTPS: [cert-manager](../cert-manager/README.md) is already running, this folder asks it for the certificate. The apps answer to `<app>.lab.crimsonbadger.org`, and to their old `home.lan` names until those go.

---

## 📌 Overview

| | |
|---|---|
| **Namespace** | `https` |
| **Domain** | `*.lab.crimsonbadger.org`, at Cloudflare |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |
| **Needs** | [cert-manager](../cert-manager/README.md), and a Cloudflare token in a Secret that is **not** in Git |

```mermaid
flowchart LR
    I["Issuer<br/>letsencrypt"] -->|"asks, proves the domain with a TXT record"| CF["Cloudflare DNS"]
    C["Certificate<br/>lab"] -->|"uses"| I
    C -->|"saved as Secret lab-tls"| S["Secret<br/>lab-tls"]
    TS["TLSStore<br/>default"] -->|"points at"| S
    T["Traefik<br/>port 443"] -->|"uses for every Ingress"| TS
```

---

## 🗂️ Files

| File | Job |
|---|---|
| [issuer.yaml](issuer.yaml) | `Issuer` `letsencrypt`: how to talk to Let's Encrypt, and how to prove the domain through Cloudflare. It only works in this namespace, and only for `crimsonbadger.org` |
| [certificate.yaml](certificate.yaml) | `Certificate` `lab`: the wildcard certificate, kept as the Secret `lab-tls`. ECDSA key, a new key at every renewal. No fixed renewal time: cert-manager renews after two thirds of the lifetime, which Let's Encrypt is shortening step by step |
| [tlsstore.yaml](tlsstore.yaml) | Traefik `TLSStore` `default`: makes Traefik use `lab-tls` instead of the certificate it made itself |
| [new-token.ps1](new-token.ps1) | Puts the Cloudflare token into the cluster as a Secret. Run it by hand |

The `TLSStore` **must be called `default`**: Traefik reads no other name. There can be only **one** in the cluster, so don't add a second one anywhere else.

The Secrets `cloudflare-api-token` and `letsencrypt-account` aren't in Git. The first is made by the script, the second by cert-manager.

---

## 🛠️ Before merging: the Cloudflare token

Only I can do this. The token never goes into Git or into a chat.

1. Check that cert-manager is ready: the `cert-manager` app in Argo CD is `Synced` and `Healthy`, and `kubectl get crd certificates.cert-manager.io issuers.cert-manager.io` lists both. Argo CD can't apply an Issuer or a Certificate before cert-manager's CRDs exist, so a merge too early leaves the `https` app failing.
2. In Cloudflare, make an API token for **this one zone** (`crimsonbadger.org`) with only two rights: **Zone / DNS / Edit** and **Zone / Zone / Read**.
3. On my PC, with my kubeconfig, run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File new-token.ps1
   ```

4. Paste the token when asked. It isn't shown.

The script first checks with Cloudflare that the token is active and sees exactly one zone, `crimsonbadger.org`. A token that sees more zones is refused: make a new one for this zone only. Only then does it make the namespace `https` and the Secret `cloudflare-api-token`. It keeps no file and puts the token on no command line. It stops with a clear message if anything is wrong.

I couldn't run the script where it was written (no PowerShell there), so the first real run is also its first test. To try it without the real cluster and Cloudflare, it has `-ApiBase`, `-Kubectl` and `-Token` for a made-up Cloudflare and a stand-in `kubectl`.

---

## ✅ Checking that it works

```bash
kubectl get certificate -n https
```

- `lab` is `READY True`. The first one can take a few minutes.
- Open `https://home.lab.crimsonbadger.org` once DNS points there: the issuer is **Let's Encrypt**, not "TRAEFIK DEFAULT CERT".

If it isn't ready:

```bash
kubectl describe certificate lab -n https
kubectl get challenges -A
```

`describe` and the events say which step is stuck, and `challenges` shows the proof at Cloudflare.

---

## 🔐 If the token is wrong, revoked or stolen

- **Wrong, missing or revoked:** no new certificate comes. The old one stays in use until it ends, and `kubectl describe certificate lab -n https` says why. Make a new token and run the script again.
- **Stolen:** somebody could change the DNS of this domain, but can't enter the lab. Delete the token in Cloudflare, then make a new one.
- **Rotating it:** run [new-token.ps1](new-token.ps1) again. It replaces the Secret. No pod needs a restart.

---

## 🗑️ Removing it

Deleting this folder removes nothing from the cluster. The [ApplicationSet](../../argocd/applicationset.yaml) then deletes the `https` Application in Argo CD, but `preserveResourcesOnDeletion: true` leaves everything it deployed where it is. Argo CD just stops managing it. Removing it is a manual job.

---

## ⚠️ Known Limitations

- **`http` still works.** The old `home.lan` names answer without a certificate that fits them, and `http` does not send people on to `https` yet.
- **Not covered:** the direct addresses of OPNsense, Proxmox and TrueNAS, which keep their own certificates (their [names](../consoles/README.md) are covered), and the k3s MCP server, whose name is in its own repository.
- **It needs a manual first step.** Without the Secret, the certificate stays unready.
- **The certificate is listed in public logs** as `*.lab.crimsonbadger.org`. Single app names are not.
