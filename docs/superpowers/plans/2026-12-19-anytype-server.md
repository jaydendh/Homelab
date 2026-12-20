# Anytype Server: Implementation Plan

> **For agentic workers:** work through this plan task by task. The owner decides who writes the files. Every file goes through a reviewer before it counts as done. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** My notes and to-do lists sync between my phone and PC through a server in my cluster, with a nightly backup on TrueNAS that I have restored once.

**Architecture:** One pod runs any-sync-bundle through a small start script. Once a day the script stops the server, copies its data and starts it again. A separate nightly job sends the copy to TrueNAS and reports to Uptime Kuma.

**Tech Stack:** Kubernetes (k3s), Argo CD, Kustomize, POSIX shell, NFS.

**Spec:** [2026-12-19-anytype-design.md](../specs/2026-12-19-anytype-design.md), step 1. The roadmap sync and Claude get their own plans.

## Global Constraints

- Public repository: no IP addresses, tokens, private keys, node names or private roadmap content in any file.
- Image: `ghcr.io/grishy/any-sync-bundle:1.7.1-2026-12-11@sha256:6fa97114dac9ee86af38a11ae7bb89d5ef3df76cc933dcd144aff76e2707b616`.
- Address: `anytype.home.lan`, TCP 33010 and UDP 33020. Nothing is opened on either router.
- Namespace `anytype`. Every object has the label `app: anytype`, the backup job `app: anytype-backup`.
- Containers run as user 1000, without extra privileges and without a Kubernetes token.
- Work is on branch `anytype`, from `origin/main`. Commits carry only the owner's name.
- Every commit, push, merge and cluster change needs the owner's yes. The owner makes the account, keeps the recovery phrase, and types every secret and `sudo` password.

## What the source code showed

- **The server only starts inside a container.** It checks for a file that Docker or Podman creates. The image already contains one (`/.dockerenv`), so k3s needs nothing extra. The trial run in Task 2 confirms it.
- **Exit code 0 means a clean stop.** Any failure while stopping gives 1. The start script uses this to decide whether a copy is safe.
- **The address and the storage limit are saved on first start.** Changing them later means editing `/data/bundle-config.yml`. The default limit is 1 TiB per space, far more than a node has, so the StatefulSet sets 10 GiB.
- **Two pods must never share the data.** In the trial run, a Deployment started the new pod about a second before it began stopping the old one, also with `Recreate`, which only covers updates and not a deleted pod. MongoDB refused to start and the pod restarted once. A StatefulSet waits until the old pod is gone, and passed the same test three times. After a failed update it also keeps waiting for the broken pod, so reverting in Git is not enough: the pod has to be deleted too (tested).

One small change from the spec: at night the server restarts inside its pod, instead of the pod restarting. The result is the same, and nothing needs permission to delete pods.

## Review Focus

1. The disk is full, so the copy fails: the server still starts again (Task 1).
2. The pod is stopped halfway through a copy: the half copy is never sent as a backup (Task 1).
3. TrueNAS is off at night: notes keep syncing, and Uptime Kuma shows the backup as down (Task 4).
4. The phone is on mobile data or on the home Wi-Fi, not in the lab: it syncs over Tailscale (Task 3).
5. The server crashes: it comes back with the same notes and the same network (Task 2).

---

### Task 1: The two scripts and their tests

**Files:**
- Create: `kubernetes/apps/anytype/scripts/run.sh`, `kubernetes/apps/anytype/scripts/send.sh`
- Create: `kubernetes/apps/anytype/tests/test.sh`, `kubernetes/apps/anytype/tests/fake-server.sh`
- `.gitattributes` already has the line `*.sh text eol=lf`, so Git keeps these scripts in the form a container needs. Nothing to change there.

**Interfaces:**
- `run.sh` settings, all environment variables with these defaults: `SERVER=/usr/local/bin/any-sync-bundle start-all-in-one`, `DATA=/data`, `BACKUPS=/backups`, `BACKUP_HOUR_UTC=09`, `KEEP=2`, `POLL=20` (seconds). Produces `$BACKUPS/anytype-YYYY-MM-DD.tgz`.
- `send.sh` settings: `BACKUPS=/backups`, `NAS=/nas`, `KEEP=7`, and `PUSH_URL` (required). Copies the newest archive to `$NAS`.

- [ ] **Step 1: Write the tests.** `fake-server.sh` logs `start` and `stop`, exits with `STOP_CODE` on TERM, and stops by itself after `DIE_AFTER` rounds. `test.sh <shell>` runs these cases with `POLL=1` and prints PASS or FAIL for each:

  | Case | Must be true |
  |---|---|
  | Clean stop in the backup hour | One archive for today, server started twice |
  | What is in the archive | The data is there, `mongo/diagnostic.data` is not |
  | Two older archives exist | Only the newest 2 are left |
  | Pod is stopped | The server gets the signal, exit code 0 |
  | Server stops with code 1 | No archive, server started again |
  | Any other hour | No archive, server started once |
  | Server dies by itself | Script exits 1, so Kubernetes restarts it |
  | `BACKUPS` cannot be written | Server started again, output says `copy failed` |
  | `send.sh` with 7 older archives | New one arrives identical, 7 are left, `PUSH_URL` is called |
  | `send.sh`, tonight's copy is missing and the newest archive is 24 hours old | Fails, `PUSH_URL` is not called |
  | `send.sh`, only a half-written `.partial` | Fails, nothing is sent |

- [ ] **Step 2: See them fail.** Run `dash kubernetes/apps/anytype/tests/test.sh dash` in Git Bash. Expected: every case FAILs, because the scripts do not exist.

- [ ] **Step 3: Write `run.sh`.** Its signal handling is easy to get wrong, so here it is in full. A draft of it passed all the cases above:

  ```sh
  #!/bin/sh
  # Runs the Anytype server. Once a day it stops the server, copies its data and starts it again.
  # It copies only after a clean stop, which the server reports with exit code 0.
  set -u
  umask 077
  : "${SERVER:=/usr/local/bin/any-sync-bundle start-all-in-one}"
  : "${DATA:=/data}" "${BACKUPS:=/backups}" "${BACKUP_HOUR_UTC:=09}" "${KEEP:=2}" "${POLL:=20}"
  stopping=0 tried=''
  trap 'stopping=1' TERM INT

  say() { echo "run.sh: $*"; }

  copy() {
    if tar -C "$DATA" --exclude=./mongo/diagnostic.data -czf "$BACKUPS/.partial" .; then
      mv "$BACKUPS/.partial" "$BACKUPS/anytype-$1.tgz"
      ls -1 "$BACKUPS"/anytype-*.tgz | head -n "-$KEEP" | while read -r old; do rm -f "$old"; done
      say "copied to anytype-$1.tgz"
    else
      rm -f "$BACKUPS/.partial"
      say "copy failed"
    fi
  }

  while [ "$stopping" = 0 ]; do
    $SERVER &
    pid=$! nightly=0
    while kill -0 "$pid" 2>/dev/null; do
      sleep "$POLL" & wait $!   # ends early when Kubernetes stops the pod
      [ "$stopping" = 1 ] && { kill -TERM "$pid" 2>/dev/null; break; }
      today=$(date -u +%F)
      if [ "$(date -u +%H)" = "$BACKUP_HOUR_UTC" ] && [ "$tried" != "$today" ] && [ ! -e "$BACKUPS/anytype-$today.tgz" ]; then
        tried=$today nightly=1
        say "stopping the server for the nightly copy"
        kill -TERM "$pid"
        break
      fi
    done
    while :; do   # a signal can interrupt wait, so ask until the server is gone
      wait "$pid"; code=$?
      kill -0 "$pid" 2>/dev/null || break
    done
    if [ "$stopping" = 1 ]; then say "pod is stopping (server exit $code)"; exit "$code"; fi
    if [ "$nightly" = 0 ]; then say "server stopped by itself (exit $code)"; exit 1; fi
    if [ "$code" = 0 ]; then copy "$today"; else say "not a clean stop (exit $code), no copy today"; fi
  done
  ```

- [ ] **Step 4: Write `send.sh`.** In this order, stopping at the first error (`set -eu`): find the newest `anytype-*.tgz` from the last 20 hours (`find -mmin -1200`) or exit 1, so that yesterday's archive is never sent as tonight's; copy it to `$NAS/.partial`; compare the two with `cmp`; rename it; remove all but the newest `KEEP`; call `PUSH_URL` with `wget -q -O /dev/null`.

- [ ] **Step 5: See them pass.** Run the tests with `dash` and with `bash`. Expected: 11 PASS lines, exit 0, both times. Then change `"$code" = 0` to `true` in the copy line and run again. Expected: only the "stops with code 1" case FAILs. Put it back.

- [ ] **Step 6: Commit** these files, the spec and this plan: `Add the Anytype design, plan and start script`.

### Task 2: The server's manifests and a trial run

**Files:**
- Create in `kubernetes/apps/anytype/`: `kustomization.yaml`, `pvc.yaml`, `service.yaml`, `statefulset.yaml`

**Interfaces:**
- Consumes: both scripts from Task 1.
- Produces: PVC `anytype` with folders `data` and `backups`; ConfigMap `anytype-scripts` with keys `run.sh` and `send.sh`; Service and StatefulSet `anytype`, with the pod `anytype-0`.

The cluster has already accepted drafts of these files in a check that creates nothing.

- [ ] **Step 1: `kustomization.yaml`.** Lists the other files and builds the ConfigMap `anytype-scripts` in namespace `anytype` from the two scripts. Set `disableNameSuffixHash: true`: Argo CD does not prune here, so each script change would leave an old ConfigMap behind. The price is that a script change needs the pod deleted once.

- [ ] **Step 2: `pvc.yaml` and `service.yaml`.** Same shape as Uptime Kuma's. The PVC asks for 20Gi. The Service has `type: LoadBalancer` and two ports: `sync-tcp` (33010, TCP) and `sync-udp` (33020, UDP).

- [ ] **Step 3: `statefulset.yaml`.** One replica, `serviceName: anytype`, and a pod shaped like Uptime Kuma's, with these differences:

  ```yaml
      spec:
        automountServiceAccountToken: false
        enableServiceLinks: false
        terminationGracePeriodSeconds: 90   # the server asks for at least 70
        securityContext:
          runAsNonRoot: true
          runAsUser: 1000
          runAsGroup: 1000
          fsGroup: 1000
          seccompProfile: { type: RuntimeDefault }
        containers:
          - name: anytype
            image: # from Global Constraints
            command: [sh, /scripts/run.sh]
            env:
              - { name: ANY_SYNC_BUNDLE_INIT_EXTERNAL_ADDRS, value: anytype.home.lan }
              - { name: ANY_SYNC_BUNDLE_INIT_FILENODE_DEFAULT_LIMIT, value: "10737418240" }   # 10 GiB
              - { name: BACKUP_HOUR_UTC, value: "09" }
            securityContext:
              allowPrivilegeEscalation: false
              capabilities: { drop: [ALL] }
            startupProbe: { tcpSocket: { port: 33010 }, periodSeconds: 5, failureThreshold: 60 }
            readinessProbe: { tcpSocket: { port: 33010 }, periodSeconds: 10 }
            resources:
              requests: { cpu: 100m, memory: 256Mi }
              limits: { memory: 1536Mi }
            volumeMounts:
              - { name: data, mountPath: /data, subPath: data }
              - { name: data, mountPath: /backups, subPath: backups }
              - { name: scripts, mountPath: /scripts }
  ```

  There is no liveness probe on purpose: it would restart the pod during the nightly copy. If the server dies, the script exits and Kubernetes restarts it.

- [ ] **Step 4: Trial run in its own namespace.** With the owner's yes, build the files, change the namespace to `anytype-test` and `BACKUP_HOUR_UTC` to the current UTC hour, and apply. Argo CD does not watch that namespace. Expected:
  - the pod is Ready with 0 restarts, and the log has `bundle_ready`
  - `/.dockerenv` exists in the pod
  - after about 20 seconds the log has `bundle_shutdown_complete`, then `copied to anytype-`, then a second `bundle_ready`
  - `id -u` in the pod prints `1000`
  - `/data/client-config.yml` contains `anytype.home.lan:33010`
  - from the PC, `Test-NetConnection anytype.home.lan -Port 33010` says `TcpTestSucceeded : True`

  If it cannot run as user 1000, stop and bring the owner the error and the options.

- [ ] **Step 5: Crash and restart test.** Note the `networkId` in `/data/client-config.yml`. Kill the `any-sync-bundle` process in the pod. Expected: one restart, Ready again, same `networkId`. Then delete the pod. Expected: never two pods at once, 0 restarts in the new one, same `networkId`.

- [ ] **Step 6: Measure memory** with `kubectl top pod`. Set the request to about what it uses, and keep the limit at least twice that.

- [ ] **Step 7: Delete the `anytype-test` namespace** (its data goes with it) and check that nothing named `anytype` is left.

- [ ] **Step 8: Commit:** `Add the Anytype server`.

### Task 3: Go live and connect the phone

**Files:**
- Create: `kubernetes/apps/anytype/README.md` (same sections as Uptime Kuma's: what it is, how to reach it, how it works, decisions, known limits)
- Modify: the services lists in `README.md` and `network/README.md`

- [ ] **Step 1: Write the docs.** Say plainly that there is no off-node backup yet.
- [ ] **Step 2: Review, push, pull request.** The owner opens and merges it. Expected: Argo CD shows `anytype` Synced and Healthy, and the pod is Ready.
- [ ] **Step 3: Save the connection file on the PC.** It holds addresses and public ids, not keys. `Set-Content` matters: a plain `>` can save it in a form Anytype cannot read.

  ```powershell
  kubectl -n anytype exec anytype-0 -- cat /data/client-config.yml | Set-Content -Encoding ascii "$HOME\Downloads\anytype-client-config.yml"
  ```

- [ ] **Step 4: PC.** If there are notes in Anytype already, export them first. Then log out, open the gear on the first screen, choose **Self-hosted**, pick the file, save, and create a new account. The owner writes down the recovery phrase and keeps it outside the cluster.
- [ ] **Step 5: Phone.** Tailscale on, same steps, but log in with the recovery phrase instead of creating an account.
- [ ] **Step 6: Prove it.** With the phone on mobile data, write a note on it. Expected: it shows up on the PC. Then edit it on the PC, and the change shows up on the phone. Afterwards, remove "Not in daily use yet" from the README and tick "Connect my phone and PC".

Until Task 5 is done, important notes also stay somewhere else.

### Task 4: Backups on TrueNAS

**Files:**
- Create: `kubernetes/apps/anytype/cronjob.yaml`
- Modify: `kubernetes/apps/anytype/kustomization.yaml`

**Interfaces:**
- Consumes: the `backups` folder on PVC `anytype`, and `send.sh`.
- Produces: the 7 newest archives on TrueNAS.

- [ ] **Step 1: Let the nodes mount NFS.** None of them can today. The owner runs on each node: `sudo apt-get install -y nfs-common`. Check with `command -v mount.nfs`.
- [ ] **Step 2: Make the share.** In TrueNAS: a dataset `k3s-backups` with a folder `anytype`, shared over NFS, limited to the lab's network, with all access mapped to the dataset's owner.
- [ ] **Step 3: Name it.** In OPNsense, Unbound DNS gets a host override `truenas.home.lan`. Check from a node that it has its own address, and that `kuma.home.lan` still works. If the wildcard record gets in the way, use a name outside `home.lan`.
- [ ] **Step 4: Make the alert.** In Uptime Kuma, the owner adds a **Push** monitor named "Anytype backup" with a heartbeat of 90000 seconds (25 hours), then puts its URL in a Secret `anytype-backup` with the key `push-url`. Claude does not see the URL.
- [ ] **Step 5: Write `cronjob.yaml`.** CronJob `anytype-backup`, at `30 9 * * *` with `timeZone: Etc/UTC`, half an hour after the copy. `concurrencyPolicy: Forbid`, `backoffLimit: 2`, `activeDeadlineSeconds: 3600`. Image `alpine:3.23`, command `sh /scripts/send.sh`, user 1000, read-only root filesystem. Mounts: PVC folder `backups` at `/backups` (read-only), the NFS share at `/nas`, and the scripts. `PUSH_URL` comes from the Secret.
- [ ] **Step 6: Review, pull request, merge.** Wait for the first nightly copy, then start the job once by hand, within 20 hours of it, with `kubectl -n anytype create job --from=cronjob/anytype-backup backup-now`. Expected: it ends with `sent anytype-`, the file is on TrueNAS, and the monitor is green.
- [ ] **Step 7: Prove the alert.** The owner stops the NFS share and lowers the heartbeat to 60 seconds. Start the job again. Expected: the job does not finish, the monitor goes red, and the Anytype pod stays Ready. Put both back.

### Task 5: Restore once, then rely on it

**Files:**
- Modify: `kubernetes/apps/anytype/README.md` (restore steps as they really worked, and the limits)

- [ ] **Step 1: Restore into a test copy.** In namespace `anytype-test`, with the StatefulSet at 0 replicas, unpack the newest archive from TrueNAS into the test volume's `data` folder. Give the test Service port 43010 in front of 33010, then scale to 1. Expected: `bundle_ready`, and the same `networkId` as the real server.
- [ ] **Step 2: Read the notes from it.** In a copy of the connection file, keep only the TCP address and change its port to 43010. On the PC, check that everything is synced, log out, and log in with that file. Expected: the notes are there, read from the restored copy.
- [ ] **Step 3: Go back.** Log out, log in with the normal file, check the notes, and delete `anytype-test`.
- [ ] **Step 4: Write the restore steps in the README.** For the real server they start with `replicas: 0` through Git, because Argo CD undoes a manual scale-down within seconds, and end with `replicas: 1`. Then review, pull request, merge. From here the notes can live only in Anytype.

## Not covered

- A copy outside the house. TrueNAS is in the same building, so fire or theft would take both.
- Uptime Kuma sends no messages yet, so a failed backup shows there but does not reach my phone.
