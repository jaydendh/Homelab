# 🎛️ OPNsense, Proxmox and TrueNAS by name

> Names with a valid certificate for the three admin pages that run outside the cluster: Traefik passes them on.

This project is part of my [Homelab](../../../README.md).

---

## 📌 Overview

| Page | Name | Port behind it |
|---|---|---|
| OPNsense | `https://opnsense.lab.crimsonbadger.org` | 443 |
| Proxmox | `https://proxmox.lab.crimsonbadger.org` | 8006 |
| TrueNAS | `https://truenas.lab.crimsonbadger.org` | 443 |

They answer on the lab network and tailnet only, and each keeps its own login. If a page uses another port, change `targetPort` in [service.yaml](service.yaml) and the port in the script below.

**Keep the direct addresses somewhere safe.** These names need the cluster, and OPNsense's own DNS. When either is down, the direct address is the way in.

---

## 🔧 Set it up

Do this once, after Argo CD has synced this app.

### 1. Allow the name in OPNsense

OPNsense refuses names it doesn't know. Under **System > Settings > Administration**, add `opnsense.lab.crimsonbadger.org` to **Alternate Hostnames** and save. Do this at its direct address.

### 2. Tell the cluster where they are

The addresses are private, so they are not in Git. In Windows PowerShell. An address I leave empty is skipped:

```powershell
foreach ($app in @(@("opnsense", 443), @("proxmox", 8006), @("truenas", 443))) {
  $ip = (Read-Host "Address of $($app[0]), only the numbers").Trim()
  if (-not $ip) { continue }
  @{
    apiVersion = "discovery.k8s.io/v1"; kind = "EndpointSlice"
    metadata = @{ name = "$($app[0])-lab"; namespace = "consoles"; labels = @{ "kubernetes.io/service-name" = $app[0] } }
    addressType = "IPv4"
    ports = @(@{ name = "https"; port = $app[1]; protocol = "TCP" })
    endpoints = @(@{ addresses = @($ip); conditions = @{ ready = $true } })
  } | ConvertTo-Json -Depth 6 | kubectl apply -f -
}
```

Give each machine a fixed address: a new one breaks its page.

### 3. Point the homepage at the names

Once all three open:

```powershell
@{ stringData = @{
  HOMEPAGE_VAR_OPNSENSE_URL = "https://opnsense.lab.crimsonbadger.org"
  HOMEPAGE_VAR_PROXMOX_URL  = "https://proxmox.lab.crimsonbadger.org"
  HOMEPAGE_VAR_TRUENAS_URL  = "https://truenas.lab.crimsonbadger.org"
} } | ConvertTo-Json | Set-Content -Encoding ascii "$env:TEMP\addresses.json"
kubectl -n homepage patch secret homepage-addresses --type merge --patch-file "$env:TEMP\addresses.json"
kubectl -n homepage delete pod -l app=homepage
```

---

## ✅ Check it

- A `404` means the Ingress isn't deployed yet, a `503` that the EndpointSlice is missing.
- OPNsense says "A potential DNS Rebind attack has been detected": step 1 is missing.

---

## ⚠️ Known limitations

- **Traefik doesn't verify the certificates behind it**, because these three made their own. Between Traefik and the machine the traffic is encrypted, but a machine in the lab that took over an address wouldn't be noticed. The same is true for a browser that clicks through the warning.
- **Each page sees Traefik's address** in its login log, not mine.
