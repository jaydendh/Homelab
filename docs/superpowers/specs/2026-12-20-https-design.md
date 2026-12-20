# HTTPS for every page of the lab: design

**Date:** 2026-12-20 · **Status:** approved 2026-12-20 · **Domain:** `crimsonbadger.org` (at Cloudflare, no records yet)

## What I want

No browser says "not secure" on any page of the lab, on any of my devices, without installing something on each of them. Nothing becomes reachable from the internet.

## How it works

```mermaid
flowchart LR
    LE["Let's Encrypt"] -->|"1. prove the domain is yours"| CM["cert-manager<br/>in the cluster"]
    CM -->|"2. puts a TXT record"| CF["Cloudflare DNS"]
    LE -->|"3. reads the record"| CF
    LE -->|"4. certificate for *.lab.crimsonbadger.org"| CM
    CM -->|"5. saved as a Secret"| T["Traefik<br/>port 443"]
    B["Browser<br/>home.lab.crimsonbadger.org"] -->|"asks OPNsense, gets the lab address"| T
```

- **One wildcard certificate** for `*.lab.crimsonbadger.org`. A new app needs no certificate of its own.
- **The proof goes through DNS** (DNS-01), so no port is opened on the router.
- **Traefik uses it for everything.** Its port 443 already answers for every Ingress, today with a certificate it made itself. A `TLSStore` named `default` replaces that one. The Ingresses need a new host name, nothing more.
- **cert-manager renews it** long before it ends. Let's Encrypt shortens its certificates step by step from 90 to 45 days until 2028, so nobody should do this by hand.

## Approaches

| | For | Against |
|---|---|---|
| **Real domain, Let's Encrypt (chosen)** | Trusted everywhere, nothing to install | About $10 a year, new addresses |
| Own certificate authority for `home.lan` | Free, same addresses | Install it on every phone and PC; whoever gets its key can fake any website for my devices |
| Tailscale's own certificates | Free | Every device needs Tailscale on, also at home; its own address scheme |

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Names | `home.lab.crimsonbadger.org`, `office.lab.crimsonbadger.org`, ... | `crimsonbadger.org` itself stays free for a website |
| DNS provider | Cloudflare | cert-manager supports it directly; the free plan is enough |
| Public DNS | No records for the lab, only the short-lived proof | Lab addresses stay private |
| cert-manager | 1.21.4, its own folder `kubernetes/apps/cert-manager`, a wrapper chart like Headlamp | Supports Kubernetes 1.33 to 1.36 (mine is 1.36) and has had four rounds of fixes; 1.22.0 is three days old. Argo CD installs it |
| Issuer, Certificate and TLSStore | A second folder, `kubernetes/apps/https` | They need cert-manager to be running first; the token's Secret lives in this namespace only |
| Test server | Not used | cert-manager checks the proof itself before it asks Let's Encrypt, and one certificate is far below the limits |
| Own check of the proof | cert-manager asks Cloudflare's public DNS over HTTPS, by name (so no IP address in Git), not OPNsense | OPNsense answers every name under `lab.crimsonbadger.org` itself, so it would hide the proof |
| Contact e-mail | None | It is optional, and this repository is public |
| Old addresses | Keep working over `http` until everything has moved | Nothing breaks on the way |

## What changes in each app

| App | Change |
|---|---|
| Office | New host; the page may be framed by the new homepage address (a setting, so the domain is not in the code): new image |
| Grafana | New host and `root_url`, with the Helm upgrade that is still waiting |
| Homepage | New host, allowed host, links and the two framed pages. **After** the office and Grafana: a browser blocks `http` pages inside an `https` page |
| Headlamp, Uptime Kuma | New host |
| Argo CD | New host and URL in `values.yaml`, then a Helm upgrade |
| k3s MCP | New host and allowed host in its own repository: new image. Claude then connects over `https`, so its token is no longer sent in the clear |
| Anytype | Nothing: it is no web page and has its own encryption |
| OPNsense, Prometheus | Not in this project. OPNsense has its own page and needs its own certificate; Prometheus has no host name yet |

## Order

1. **cert-manager** runs. Nothing visible changes.
2. **The certificate** exists, and Traefik shows it.
3. **The apps** get their new names next to the old ones: office and Grafana first, then the homepage, then the rest.
4. **Clean-up**, when I have used the new names for a while: `http` sends people to `https`, the old names go.

Each step is one pull request that I merge.

## What only I can do

- Keep the domain: it runs until March 2027. Check in Cloudflare that it renews by itself.
- Make a Cloudflare API token that can change the DNS of this one domain only (*Zone, DNS, Edit* and *Zone, Zone, Read*), and put it into the cluster as a Secret. It never goes into Git or into a chat.
- OPNsense: a wildcard override for `*.lab.crimsonbadger.org`, pointing where `*.home.lan` points.
- Tailscale: OPNsense as the nameserver for `lab.crimsonbadger.org` too.

## Good to know

- **The domain name becomes public** through this repository, and the certificate is listed in public logs as `*.lab.crimsonbadger.org`. Single app names are not in those logs.
- **If the token is stolen**, somebody could change the DNS of this domain, but not enter the lab. Deleting the token in Cloudflare stops that.
- **If renewing fails**, the pages keep working until the certificate ends. Uptime Kuma can warn weeks before.

## How I know it works

- Every page opens with a lock on the PC and on the phone, at home and through Tailscale.
- The office and the dashboards show inside the homepage.
- `kubectl get certificate -A` says `READY True`, and the issuer is Let's Encrypt, not "TRAEFIK DEFAULT CERT".
- From outside the tailnet, the names lead nowhere.

## Checked on 2026-12-20

- The domain has no records yet, so nothing existing can break, and no rule that keeps Let's Encrypt out.
- From a pod in the cluster, Let's Encrypt, Cloudflare's API and its public DNS all answer.
- Traefik runs with `--entryPoints.websecure.http.tls=true`, and no `TLSStore` exists yet.
