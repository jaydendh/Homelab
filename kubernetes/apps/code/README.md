# 💻 Code editor page

> The address `code.lab.crimsonbadger.org` in the cluster: a Service and an Ingress that pass the page on to the code container on megatron.

This is part of my [Homelab](../../../README.md). The app itself does not run in the cluster. It runs in an LXC container on the Proxmox host, described in [proxmox/code](../../../proxmox/code/README.md). [Argo CD](../../argocd/README.md) deploys this folder by itself, into a namespace named after the folder (see [applicationset.yaml](../../argocd/applicationset.yaml)).

---

## 📌 Overview

| | |
|---|---|
| **Page** | `https://code.lab.crimsonbadger.org` (lab network and tailnet only), and the old name `http://code.home.lan`, which is the one that resolves until the lab names are finished |
| **Path** | Browser, Traefik, Service `code` (port 80), the container (port 8080) |
| **Files** | [service.yaml](service.yaml), [ingress.yaml](ingress.yaml) |

The Service has no selector, so Kubernetes does not know where to send the traffic. An EndpointSlice tells it. The container's address is private, so that object is made by hand and is not kept in Git.

---

## 🔧 Make the EndpointSlice

Do this once, after the container exists and Argo CD has synced this app. Replace `<address of the code container>` with the container's address.

Bash:

```bash
kubectl apply -f - <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: code-megatron
  namespace: code
  labels:
    kubernetes.io/service-name: code
addressType: IPv4
ports:
  - name: http
    port: 8080
    protocol: TCP
endpoints:
  - addresses:
      - "<address of the code container>"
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
  name: code-megatron
  namespace: code
  labels:
    kubernetes.io/service-name: code
addressType: IPv4
ports:
  - name: http
    port: 8080
    protocol: TCP
endpoints:
  - addresses:
      - "<address of the code container>"
    conditions:
      ready: true
"@ | kubectl apply -f -
```

---

## ✅ Check it

```bash
kubectl -n code get endpointslices
```

The `code-megatron` row should show port `8080` and the container's address. Then open `https://code.lab.crimsonbadger.org`.

Until the EndpointSlice exists, the page shows a `503` error from Traefik. That is expected, and Argo CD still shows the app as healthy. A `404` means the Ingress is not deployed yet.

---

## ⚠️ Keep the address fixed

The EndpointSlice holds the container's address. If the container gets a new one, the page breaks. Give the container a DHCP reservation in OPNsense so its address never changes.
