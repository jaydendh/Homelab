# 🎬 Jellyfin address

> The address `jellyfin.lab.crimsonbadger.org` in the cluster: a Service and an Ingress that pass the page on to the Jellyfin container on megatron.

This is part of my [Homelab](../../../README.md). The app itself does not run in the cluster. It runs in an LXC container on the Proxmox host, described in [proxmox/jellyfin](../../../proxmox/jellyfin/README.md). [Argo CD](../../argocd/README.md) deploys this folder by itself, into a namespace named after the folder (see [applicationset.yaml](../../argocd/applicationset.yaml)).

---

## 📌 Overview

| | |
|---|---|
| **Page** | `https://jellyfin.lab.crimsonbadger.org` (lab network and tailnet only) |
| **Path** | Browser, Traefik, Service `jellyfin` (port 80), the container (port 8096) |
| **Files** | [service.yaml](service.yaml), [ingress.yaml](ingress.yaml) |

The Service has no selector, so Kubernetes does not know where to send the traffic. An EndpointSlice tells it. The container's address is private, so that object is made by hand and is not kept in Git.

---

## 🔧 Make the EndpointSlice

Do this once, after the container exists and Argo CD has synced this app. Replace `<address of the jellyfin container>` with the container's address.

Bash:

```bash
kubectl apply -f - <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: jellyfin-megatron
  namespace: jellyfin
  labels:
    kubernetes.io/service-name: jellyfin
addressType: IPv4
ports:
  - name: http
    port: 8096
    protocol: TCP
endpoints:
  - addresses:
      - "<address of the jellyfin container>"
    conditions:
      ready: true
EOF
```

PowerShell:

```powershell
@"
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: jellyfin-megatron
  namespace: jellyfin
  labels:
    kubernetes.io/service-name: jellyfin
addressType: IPv4
ports:
  - name: http
    port: 8096
    protocol: TCP
endpoints:
  - addresses:
      - "<address of the jellyfin container>"
    conditions:
      ready: true
"@ | kubectl apply -f -
```

---

## ✅ Check it

```bash
kubectl -n jellyfin get endpointslices
```

The `jellyfin-megatron` row should show port `8096` and the container's address. Then open `https://jellyfin.lab.crimsonbadger.org`.

Until the EndpointSlice exists, the page shows a `503` error from Traefik. That is expected, and Argo CD still shows the app as healthy. A `404` means the Ingress is not deployed yet.

---

## ⚠️ Keep the address fixed

The EndpointSlice holds the container's address. If the container gets a new one, the page breaks. Give the container a DHCP reservation in OPNsense so its address never changes.

---

## 🔗 What does not change

- **Port `8096` keeps working.** Phones, TVs and apps that use the address and port need no change.
- **Sonarr and Radarr** tell Jellyfin to rescan at its address and port, not through this name, so that link stays as it is.
- **For Jellyfin to see who is watching** instead of Traefik's address, add the cluster nodes' addresses under Dashboard > Networking > Known proxies, then restart Jellyfin.
