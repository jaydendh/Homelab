# 🔦 Headlamp on k3s

> A web UI for the cluster: browse workloads, read logs, open a shell in a pod and edit objects from the browser. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). It's the first app here that Argo CD installs from a Helm chart instead of plain manifests.

---

## 📌 Overview

| | |
|---|---|
| **App** | [Headlamp](https://headlamp.dev/) `v0.46.0` |
| **Chart** | `headlamp` `0.46.0` from `https://kubernetes-sigs.github.io/headlamp/` |
| **Namespace** | `headlamp` |
| **URL** | `https://headlamp.lab.crimsonbadger.org` (lab network and tailnet only) |
| **Deployed by** | [Argo CD](../../argocd/README.md), from this folder on `main` |

---

## 🗂️ Files

| File | Job |
|---|---|
| [Chart.yaml](Chart.yaml) | A small wrapper chart that pulls in the upstream Headlamp chart as a dependency |
| [values.yaml](values.yaml) | Settings for the upstream chart, under the `headlamp:` key |
| [templates/login-serviceaccount.yaml](templates/login-serviceaccount.yaml) | The `headlamp-login` account I log in as |
| [templates/login-clusterrolebinding.yaml](templates/login-clusterrolebinding.yaml) | Gives that account `cluster-admin` |
| [templates/login-token.yaml](templates/login-token.yaml) | A long-lived token for it, filled in by the cluster |

### Why a wrapper chart

The [ApplicationSet](../../argocd/applicationset.yaml) turns every folder under `kubernetes/apps/` into an Application whose source is that folder. When Argo CD finds a `Chart.yaml` in the folder, it renders it with Helm and fetches the dependency itself. So the chart version and values live in Git like everything else, and the ApplicationSet didn't need to change.

---

## 🔐 Access

Headlamp doesn't have users of its own. It sends each request to the Kubernetes API with the token you log in with, so what you can do in Headlamp is exactly what that token is allowed to do.

- **The pod itself has no permissions.** The chart binds `cluster-admin` to Headlamp's own ServiceAccount by default. I turned that off with `clusterRoleBinding.create: false`, because nothing needs it.
- **The login account is a full admin.** Treat its token like a root password.

Get the token:

```bash
kubectl -n headlamp get secret headlamp-login-token -o jsonpath='{.data.token}' | base64 -d; echo
```

Then open `https://headlamp.lab.crimsonbadger.org` and paste it into the login screen.

If the hostname doesn't resolve yet:

```bash
kubectl -n headlamp port-forward svc/headlamp 8080:80
```

and open `http://localhost:8080`.

---

## 🔄 Upgrading

Change `version` under `dependencies` in [Chart.yaml](Chart.yaml), commit and push. Argo CD picks it up on its next poll. Check the chart's release notes first: older versions of this chart named things differently, and a rename can clash with existing objects.

---

## ⚠️ Known Limitations

- **HTTP only.** There's no TLS certificate on the Ingress yet. The session cookie is only marked `Secure` over HTTPS, so plain HTTP works, but the token crosses the network unencrypted.
- **One shared admin login.** Anyone with the token is cluster-admin. Per-user logins would need OIDC.
- **The token never expires.** To revoke it, delete the `headlamp-login-token` Secret. Argo CD recreates it with a new token.
