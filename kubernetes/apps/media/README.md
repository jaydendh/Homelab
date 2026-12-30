# 🎞️ Media stack

> Prowlarr, Sonarr, Radarr and qBittorrent on k3s, downloading through a VPN and filing into the TrueNAS share that Jellyfin plays from. Deployed by Argo CD from this folder.

This project is part of my [Homelab](../../../README.md). [Jellyfin](../../../proxmox/jellyfin/README.md) stays in its container on Proxmox, next to the GPU. The two sides meet at the files: the apps write to the share, Jellyfin reads it.

```mermaid
flowchart LR
    P["Prowlarr<br/>indexers"] --> S["Sonarr<br/>TV"]
    P --> R["Radarr<br/>movies"]
    S --> Q["qBittorrent<br/>behind Gluetun"]
    R --> Q
    Q -->|"VPN only"| I["Internet"]
    Q -->|"downloads"| T["TrueNAS share"]
    S -->|"library/tv"| T
    R -->|"library/movies"| T
    T --> J["Jellyfin<br/>on Proxmox"]
    S -.->|"rescan"| J
    R -.->|"rescan"| J
```

| App | Address | Port |
|---|---|---|
| Prowlarr | `https://prowlarr.lab.crimsonbadger.org` | 9696 |
| Sonarr | `https://sonarr.lab.crimsonbadger.org` | 8989 |
| Radarr | `https://radarr.lab.crimsonbadger.org` | 7878 |
| qBittorrent | `https://qbittorrent.lab.crimsonbadger.org` | 8080 |

## 🗂️ Files

| File | Job |
|---|---|
| [storage.yaml](storage.yaml) | Connects the cluster to the NFS share |
| [storage-check.yaml](storage-check.yaml) | Runs once: makes the folders and proves hardlinks work |
| `prowlarr.yaml`, `sonarr.yaml`, `radarr.yaml` | One app each: Deployment, settings volume, Service, Ingress |
| [qbittorrent.yaml](qbittorrent.yaml) | The same, plus Gluetun, the VPN client |
| [new-vpn-key.ps1](new-vpn-key.ps1) | Puts the NordVPN key into the cluster as a Secret. Run it by hand |

The share, seen from the apps:

```
/data
├── downloads      qBittorrent saves here
└── library
    ├── tv         Sonarr
    └── movies     Radarr
```

Everything is under **one** mount. With two mounts, or two TrueNAS datasets, a hardlink is impossible and every import becomes a full copy.

## 🛠️ Before merging

1. **Share.** In TrueNAS, use one dataset for the whole tree above, shared over NFS to the lab subnet. Set **Mapall User** and **Mapall Group** on the share to the dataset's owner, so every file gets the same owner. If Jellyfin uses this same share, check that its media still plays afterwards.
2. **Path.** The share's path is in [storage.yaml](storage.yaml). `showmount -e truenas.storage.lan` on a node lists it. It must be right before merging: a PersistentVolume's path can't be changed later, only deleted and made again.
3. **Name.** In OPNsense, under Unbound DNS > Overrides, add host `truenas`, domain `storage.lan`, with the TrueNAS address. It can't be under `home.lan`: OPNsense turns the `*.home.lan` wildcard into a zone where every name gives the control-plane node.
4. **Nodes.** On all three: `sudo apt install nfs-common`, then check that `getent hosts truenas.storage.lan` gives the TrueNAS address.
5. **VPN.** NordVPN has no WireGuard file to download. Its key comes from an access token, and [new-vpn-key.ps1](new-vpn-key.ps1) does the exchange:

   1. In [Nord Account](https://my.nordaccount.com), open **NordVPN**, then **Advanced settings** > **Get access token**, and generate a temporary one. The script needs it only once.
   2. On my PC, with my kubeconfig, run:

      ```powershell
      powershell -ExecutionPolicy Bypass -File new-vpn-key.ps1
      ```

   3. Paste the token when asked. It isn't shown.

   It saves the key as the Secret `vpn` in the namespace `media` and keeps nothing on the PC. To replace the key, run it again and delete the qBittorrent pod. The country is `SERVER_COUNTRIES` in [qbittorrent.yaml](qbittorrent.yaml).

   This can also wait until after the merge: only qBittorrent needs it, and it stays stopped until the Secret is there.

## ✅ After merging

```
kubectl logs -n media job/storage-check
kubectl get pods -n media
```

The check must say `OK` for `tv` and `movies`. If its pod is stuck in `ContainerCreating`, `kubectl describe pod` shows why the mount fails: usually the path, the name or `nfs-common`. The other pods should be `Running`.

Check the VPN. This must show the VPN's address, not mine:

```
kubectl exec -n media deploy/qbittorrent -c qbittorrent -- curl -s https://ipinfo.io/ip
```

Then connect the apps, once, in their web pages. They talk to each other by their names inside the cluster (`qbittorrent`, `sonarr`, `radarr`, `prowlarr`), over `http` and never through Traefik, so the `https` addresses above are for browsers only. Changing those breaks no link between the apps:

1. **qBittorrent:** the first password is in `kubectl logs -n media deploy/qbittorrent -c qbittorrent`. Log in as `admin` and set my own. It changes at every restart until I do.
2. **Sonarr and Radarr:** set a login. Under Settings > Media Management, add the root folder `/data/library/tv` or `/data/library/movies`, and check that **Use Hardlinks instead of Copy** is on. Under Settings > Download Clients, add qBittorrent: host `qbittorrent`, port `8080`, category `tv` or `movies`. Keep **Remove Completed** on and leave Post-Import Category empty.
3. **Prowlarr:** set a login, add indexers, then under Settings > Apps add Sonarr (`http://sonarr:8989`) and Radarr (`http://radarr:7878`), with `http://prowlarr:9696` as the Prowlarr server. The API keys are in each app under Settings > General.
4. **Jellyfin:** add `library/tv` and `library/movies` as libraries, from wherever its container mounts the share. Make an API key in the Dashboard.
5. **Sonarr and Radarr again:** under Settings > Connect, add Emby / Jellyfin with that key. If Jellyfin sees the library at another path than `/data/library`, fill in the path mapping.

## 🧹 Cleaning up downloads

1. A download finishes, and Sonarr or Radarr imports it into `library` as a hardlink.
2. qBittorrent keeps sharing it until it has uploaded as much as it downloaded (ratio 1) or 7 days of seeding have passed, whichever comes first. Then it stops the torrent.
3. Sonarr or Radarr removes the stopped torrent and deletes its files from `downloads`.

The copy in `library` stays, so Jellyfin still plays it. Until step 3 the two are the same file on disk, so waiting costs no extra space.

The limits are in qBittorrent under Options > BitTorrent. The action there must stay **Stop torrent**: if qBittorrent removes torrents itself, Sonarr and Radarr can lose track of them. Private trackers often ask for longer seeding; set that per indexer. Torrents I add to qBittorrent by hand are only stopped, never deleted.

Nothing deletes from `library`. That stays a manual choice, in Sonarr or Radarr.

## 🔐 How the VPN lock works

- qBittorrent and Gluetun share one network, and Gluetun's firewall lets nothing out except through the tunnel. If the VPN drops, downloads stop.
- qBittorrent starts only after Gluetun says the tunnel works, and without the Secret the pod doesn't start at all.
- qBittorrent is also tied to the tunnel's interface, `tun0`, in its own settings.

Only qBittorrent uses the VPN. Prowlarr's searches go out over the normal connection.

## ⚠️ Known limitations

- **No backup.** The library is on one USB disk, and each app's settings are on one node's disk.
- **An app stays on its node.** Its settings volume is `local-path`, so if that node is down, the app is too.
- **No incoming port.** NordVPN has no port forwarding, so there are fewer peers and seeding is slower.
