# 🔒 cert-manager on k3s

> Gets and renews TLS certificates for the lab, so every page can open with a lock. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's the first step towards HTTPS: this folder only installs cert-manager. The certificate itself comes next.

---

## 📌 Overview

| | |
|---|---|
| **App** | [cert-manager](https://cert-manager.io/) `v1.21.4` |
| **Chart** | wrapper chart `0.1.0`, which pulls in `cert-manager` `v1.21.4` from `https://charts.jetstack.io` |
| **Namespace** | `cert-manager` |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |

### What it will do

```mermaid
flowchart LR
    CM["cert-manager<br/>(this folder)"] -->|"puts a DNS-01 TXT record"| CF["Cloudflare DNS"]
    LE["Let's Encrypt"] -->|"reads the record"| CF
    LE -->|"wildcard certificate"| CM
    CM -->|"saved as a Secret"| T["Traefik"]
```

cert-manager proves to Let's Encrypt that I own the domain by writing a TXT record at Cloudflare. No port is opened on the router. Let's Encrypt then hands over a wildcard certificate, cert-manager keeps it as a Secret and renews it, and Traefik serves it.

**There is no certificate yet.** The issuer, the certificate and the `TLSStore` come next, in `kubernetes/apps/https`.

---

## 🗂️ Files

| File | Job |
|---|---|
| [Chart.yaml](Chart.yaml) | A small wrapper chart that pulls in the upstream cert-manager chart as a dependency |
| [values.yaml](values.yaml) | Settings for the upstream chart, under the `cert-manager:` key |

It's a wrapper chart for the same reason as [Headlamp](../headlamp/README.md): the [ApplicationSet](../../argocd/applicationset.yaml) renders a `Chart.yaml` with Helm and fetches the dependency itself.

---

## 🔐 Access

cert-manager can **read and write Secrets in every namespace**. That's by design: it stores each certificate and its private key as a Secret, in whatever namespace a Certificate asks for. The cainjector (one of the three pods) also reads Secret and CRD metadata across the cluster, to keep the CA data in webhooks and CRDs up to date.

Treat anything that can change cert-manager's settings like a cluster-wide Secret reader.

---

## ⚙️ Settings

Only values that differ from the chart's defaults are in [values.yaml](values.yaml):

- **`crds.keep: true`.** The CRDs stay if the chart is ever removed. Deleting them would delete every Certificate with them.
- **Leader election in `cert-manager`.** The default is `kube-system`. I keep it in the app's own namespace.
- **No startupapicheck Job.** It runs once, and Argo CD would run it again at every sync.
- **Cloudflare's public DNS over HTTPS, not OPNsense.** OPNsense answers every name under the lab's domain itself, which would hide the TXT record. It's given by name, so no IP address is in Git.
- **Memory limits, no CPU limits.** Like the other apps. The cainjector gets the most, because it reads every Secret and CRD.

---

## ✅ Checking that it works

```bash
kubectl -n cert-manager get pods
kubectl get crd | grep cert-manager
```

- Three pods (`cert-manager`, `cainjector`, `webhook`) are `Ready` and `Running`.
- Six CRDs are listed, including `certificates.cert-manager.io`.
- The `cert-manager` Application in [Argo CD](../../argocd/README.md) is `Synced` and `Healthy`.

Nothing visible changes in the lab yet.

---

## 🔄 Upgrading

Change `version` under `dependencies` in [Chart.yaml](Chart.yaml), commit and push. Argo CD picks it up on its next poll.

- **Never skip a minor version.** Go `1.21` to `1.22` to `1.23`, one step at a time.
- **Read the upstream release notes first.**

---

## 🗑️ Removing it

Deleting this folder removes nothing from the cluster. The [ApplicationSet](../../argocd/applicationset.yaml) then deletes the `cert-manager` Application in Argo CD, but `preserveResourcesOnDeletion: true` leaves everything it deployed where it is, the CRDs and Certificates included. Argo CD just stops managing cert-manager. Removing it is a manual job.

---

## ⚠️ Known Limitations

- **No certificate yet.** This folder only makes cert-manager run.
- **It doesn't work alone.** It needs a Cloudflare API token, kept as a Secret in the cluster and never in Git, before it can prove the domain.
