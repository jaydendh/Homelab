# 📝 Anytype sync server on k3s

> A self-hosted sync server for my Anytype notes and to-do lists, deployed to my k3s cluster by Argo CD.

> **Retired on 2026-12-29.** [Setlist](https://setlist.crimsonbadger.org) replaces Anytype. The server is stopped (`replicas: 0`).
> The volume is kept, so setting it back in Git brings everything back. Deleting it comes later.

This project is part of my [Homelab](../../../README.md). Anytype apps keep notes on the device and sync them through a server. This runs that server in the lab, so that my notes can sync between my devices without Anytype's own servers. It is managed by [Argo CD](../../argocd/README.md), which deploys any change pushed to this folder.

---

## 📌 Overview

[any-sync-bundle](https://github.com/grishy/any-sync-bundle) packs the parts of the Anytype sync backend into one container.

| | |
|---|---|
| **App** | any-sync-bundle `1.7.1-2026-12-11`, pinned by image digest |
| **Deployed by** | Argo CD, automated sync from this folder on `main` |
| **Address** | `anytype.home.lan`, TCP 33010 and UDP 33020 (lab network and tailnet only) |
| **Used by** | The Anytype app. It is not a website, so a browser has nothing to open |
| **Storage** | One 20Gi `local-path` volume, with a `data` folder and a `backups` folder |

In a trial run in a test namespace, the server was ready about 6 seconds after its database started and used about 133Mi of memory while idle.

---

## 🗺️ How it works

```mermaid
flowchart TD
    A["Anytype app<br/>anytype.home.lan"] -->|"DNS: OPNsense Unbound wildcard *.home.lan"| S["Service anytype<br/>LoadBalancer, TCP 33010 and UDP 33020"]
    S -->|"selector app=anytype"| P["Pod anytype-0<br/>StatefulSet, 1 replica, runs run.sh"]
    P -->|"subPath data, backups"| V["PVC anytype<br/>20Gi, ReadWriteOnce, local-path"]
    C["ConfigMap anytype-scripts<br/>built by Kustomize"] -->|"mounted at /scripts"| P
```

| Object | File | Question it answers |
|---|---|---|
| StatefulSet | [statefulset.yaml](statefulset.yaml) | What runs, and how many copies? |
| PersistentVolumeClaim | [pvc.yaml](pvc.yaml) | Where does its data live? |
| Service | [service.yaml](service.yaml) | How do the Anytype apps reach it? |
| Kustomization | [kustomization.yaml](kustomization.yaml) | Which files belong together, and how is the ConfigMap built from the scripts? |

**LoadBalancer instead of Ingress.** The Anytype apps do not send web requests, they speak their own protocol on TCP 33010 and UDP 33020. Traefik's Ingress only routes HTTP, so the Service itself is exposed on those two ports.

**The start script.** The container does not start the server directly. [`scripts/run.sh`](scripts/run.sh) starts it and watches it. Once a day, at 09:00 UTC, it stops the server, copies the data folder into the `backups` folder and starts the server again. It keeps the newest 2 copies. If the server stops by itself, the script exits, so Kubernetes restarts the container.

**The ConfigMap.** Kustomize builds the ConfigMap `anytype-scripts` from the files in [`scripts/`](scripts), so the scripts are reviewed in Git like everything else. [`scripts/send.sh`](scripts/send.sh) is in it too. It is for the later step that sends the copy to TrueNAS and is not used yet. In a trial run, the nightly stop and copy took about 3 seconds, with no notes stored yet.

---

## 🧩 Design Decisions

- **A StatefulSet, not a Deployment.** When a Deployment's pod was deleted, Kubernetes started the new pod before the old one had stopped, even with the `Recreate` strategy. For a moment two servers shared the data folder, and MongoDB refused to start. A StatefulSet creates the new pod only after the old one is gone. The volume is still a separate PVC, because there is only ever one copy.
- **Copy only after a clean stop.** The server exits with code 0 when it stopped cleanly. The script copies the data only then, so a half-stopped server never produces a copy that looks fine. If the copy fails, for example because the disk is full, the server still starts again.
- **Runs as user 1000, with no extra privileges.** The container is not root, drops all capabilities and gets no Kubernetes token.
- **The image is pinned by digest.** A tag can be moved to different contents later. The digest cannot, so a pod restart never pulls an unreviewed image.
- **No liveness probe.** It could restart the pod during the nightly copy. The start script notices a server that has stopped, but not one that hangs.
- **90 seconds to shut down.** The project asks for at least 70.
- **A 10 GiB limit per space.** The default is 1 TiB, which could fill a node's disk.

---

## 🔌 Connecting a device

This needs a new Anytype account, as Anytype recommends for a self-hosted server. Its recovery phrase must be kept outside the cluster, because it is the only way back into the account.

1. Save the connection file from the pod. It holds addresses and public ids, not keys. `Set-Content` matters: a plain `>` can save it in a form Anytype cannot read.

   ```powershell
   kubectl -n anytype exec anytype-0 -- cat /data/client-config.yml | Set-Content -Encoding ascii "$HOME\Downloads\anytype-client-config.yml"
   ```

2. In the Anytype app, log out, open the gear on the first screen and choose **Self-hosted**. Pick the file and save.
3. Create a new account, or log in with the recovery phrase on a second device.

The lab is a separate network from the home Wi-Fi, so a phone or PC needs Tailscale on to sync, also at home. Without it the app still works and syncs later.

---

## 🛠️ When something goes wrong

- **A bad update.** Revert it in Git, then delete the pod with `kubectl -n anytype delete pod anytype-0`. The revert alone is not enough, because the StatefulSet keeps waiting for the broken pod. In the trial run I tested this with an image that does not exist: a minute after the revert the pod was still stuck, and after the deletion it came back with the same data.
- **Never use `--force` to delete the pod** unless its node is really off. It can leave two servers on the same data.
- **Restoring a copy.** Set `replicas: 0` in Git first, because Argo CD undoes a manual scale-down, then set it back to 1 afterwards. The full restore steps follow once a restore has been tested.

---

## 🧪 Tests

The two scripts have tests that run against a fake server, so nothing needs a cluster. In Git Bash, from the root of the repository:

```bash
dash kubernetes/apps/anytype/tests/test.sh dash
bash kubernetes/apps/anytype/tests/test.sh bash
```

Each case prints `PASS` or `FAIL`.

---

## ⚠️ Known Limitations

- **Not in daily use yet.** So far it has only had a trial run in a test namespace. No phone or PC is connected, and UDP 33020 has not been tested.
- **Data is tied to one node.** With `local-path`, the pod can only run on the node holding its volume.
- **There is no copy on another machine yet.** The nightly copy sits on the same disk, so losing that disk loses both. Until that is fixed and a restore is tested, this must not be the only place for important notes.
- **The 10 GiB limit is per space.** It is read only on the first start. Several full spaces, plus the local copies, could still fill a node's disk.
- **A community project with one maintainer.** It is not made by Anytype, so updates and fixes depend on one person.
- **A script change needs one pod deletion.** The ConfigMap name has no hash suffix, because Argo CD does not prune here and each change would leave an old ConfigMap behind. The pod only reads the scripts at start, so after a script change I delete the pod once.
- **The address is saved on first start.** Changing it later means editing `/data/bundle-config.yml`.
- **The name points at one node.** If that node is down, devices cannot find the server, even if it runs on another node.

---

## 🔭 Next Steps

- [ ] Connect my phone and PC
- [ ] Send the nightly copy to TrueNAS, with an alert in Uptime Kuma if it does not arrive
- [ ] Restore from a copy once, to prove it works
- [ ] Copy my roadmap into a Roadmap space on this server: see [roadmap-sync](../roadmap-sync/README.md)
