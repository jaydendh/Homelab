"""The checks that need no AI: known holes in software, settings of the cluster and of the machines,
open doors and certificates. They only ever read. Each gives back findings with the same fields."""

import io
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import tarfile
import tempfile
import time
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from store import SEVERITIES, worst

API = "https://kubernetes.default.svc"
ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount"
KEV = "https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json"
SYSTEM = {"kube-system", "kube-public", "kube-node-lease"}
SHOWN = 80    # holes listed for one image or machine


def finding(kind, source, target, title, severity, why, fix, evidence=(), **more):
    return {"kind": kind, "source": source, "target": target, "title": title, "severity": severity, "why": why, "fix": fix, "evidence": list(evidence), **more}


def many(n, one, more=None):
    return f"{n} {one if n == 1 else more or one + 's'}"


# ---------- the cluster ----------

KINDS = {
    "pods": "/api/v1/pods", "services": "/api/v1/services", "namespaces": "/api/v1/namespaces", "nodes": "/api/v1/nodes",
    "ingresses": "/apis/networking.k8s.io/v1/ingresses", "policies": "/apis/networking.k8s.io/v1/networkpolicies",
    "roles": "/apis/rbac.authorization.k8s.io/v1/roles", "clusterroles": "/apis/rbac.authorization.k8s.io/v1/clusterroles",
    "bindings": "/apis/rbac.authorization.k8s.io/v1/rolebindings", "clusterbindings": "/apis/rbac.authorization.k8s.io/v1/clusterrolebindings",
}


class Cluster:
    """Reads the Kubernetes API with the pod's own account, which can't read Secrets or ConfigMaps."""

    def __init__(self, base=API, account=ACCOUNT):
        self.base, self.account = base, Path(account)

    def read(self):
        context = ssl.create_default_context(cafile=str(self.account / "ca.crt")) if self.base.startswith("https") else None
        head = {"Authorization": "Bearer " + (self.account / "token").read_text().strip()}
        out = {}
        for name, path in KINDS.items():
            items, more = [], ""
            while True:
                url = f"{self.base}{path}?limit=500" + (f"&continue={more}" if more else "")
                with urllib.request.urlopen(urllib.request.Request(url, headers=head), timeout=20, context=context) as answer:
                    page = json.load(answer)
                items += page.get("items") or []
                more = (page.get("metadata") or {}).get("continue")
                if not more:
                    break
            out[name] = items
        return out


def owner(pod):
    """What a pod belongs to, by a name that stays the same when the pod is replaced."""
    meta = pod["metadata"]
    name = meta.get("generateName", meta["name"]).rstrip("-")
    if any(o["kind"] == "ReplicaSet" for o in meta.get("ownerReferences", [])):
        name = re.sub(r"-[a-z0-9]{5,10}$", "", name)
    if any(o["kind"] == "Job" for o in meta.get("ownerReferences", [])):
        name = re.sub(r"-\d{6,}$", "", name)
    return f'{meta["namespace"]}/{name}'


def containers(pod):
    spec = pod["spec"]
    return [*spec.get("initContainers", []), *spec.get("containers", [])]


def powers(pod):
    """The settings of a pod that would let it out of its box: [(kind, severity, sentence)]."""
    spec, out = pod["spec"], []
    for flag, what in (("hostNetwork", "uses the machine's own network"), ("hostPID", "sees every process of the machine"), ("hostIPC", "shares memory with the machine")):
        if spec.get(flag):
            out.append((flag, "medium", what))
    for v in spec.get("volumes", []):
        path = (v.get("hostPath") or {}).get("path")
        if path is None:
            continue
        deep = path.rstrip("/") in ("", "/etc", "/root", "/var", "/var/run", "/run", "/var/lib", "/var/lib/rancher", "/home") or path.endswith((".sock", "/kubelet"))
        out.append((f"hostPath {path}", "high" if deep else "low", f"has the machine's folder {path}"))
    for c in containers(pod):
        s = c.get("securityContext") or {}
        if s.get("privileged"):
            out.append((f'privileged {c["name"]}', "high", f'runs {c["name"]} with full power over the machine (privileged)'))
        for cap in (s.get("capabilities") or {}).get("add", []):
            if cap in ("ALL", "SYS_ADMIN", "SYS_PTRACE", "SYS_MODULE", "NET_ADMIN", "DAC_READ_SEARCH"):
                out.append((f'capability {cap} {c["name"]}', "high" if cap != "NET_ADMIN" else "medium", f'gives {c["name"]} the power {cap}'))
    return out


def may_be_root(pod):
    top = pod["spec"].get("securityContext") or {}
    out = []
    for c in containers(pod):
        s = {**top, **(c.get("securityContext") or {})}
        if not s.get("runAsNonRoot") and not s.get("runAsUser"):
            out.append(c["name"])
    return out


def allows(rules):
    """What makes a role as strong as an administrator."""
    out = []
    for r in rules or []:
        verbs, kinds = set(r.get("verbs", [])), set(r.get("resources", []))
        if "*" in verbs and "*" in kinds:
            out.append("can do everything")
        elif kinds & {"secrets", "*"} and verbs & {"get", "list", "watch", "*"} and not r.get("resourceNames"):
            out.append("can read every Secret")
        elif kinds & {"pods/exec"} and verbs & {"create", "get", "*"}:
            out.append("can run commands in pods")
        elif kinds & {"clusterroles", "clusterrolebindings", "roles", "rolebindings"} and verbs & {"escalate", "bind", "*"}:
            out.append("can give itself more rights")
    return sorted(set(out))


def cluster_findings(k):
    out, by_owner, roots, loose = [], {}, [], []
    for p in k["pods"]:
        by_owner.setdefault(owner(p), p)
    for name, pod in sorted(by_owner.items()):
        system = name.split("/")[0] in SYSTEM
        strong = powers(pod)
        if strong:
            level = worst(s for _, s, _ in strong)
            out.append(finding(f"powers {name}", "cluster", name, f"{name} can reach outside its container", "low" if system else level,
                               "If somebody breaks into this app, these settings help them take over the machine it runs on." + (" It is part of the cluster itself, which often needs this." if system else ""),
                               "Take away each setting that the app does not need. If it needs them, accept the risk here.", [t for _, _, t in strong]))
        if system:
            continue
        roots += [f"{name}: {c}" for c in may_be_root(pod)]
        loose += [f'{name}: {c["image"]}' for c in containers(pod) if "@sha256:" not in c["image"] and (":" not in c["image"].split("/")[-1] or re.search(r":(latest|main|master|stable|\d+)$", c["image"]))]
    if roots:
        out.append(finding("root", "cluster", "cluster", f"{many(len(roots), 'container')} may run as root", "low", "A break-in there starts with more rights than it should.",
                           "Set runAsNonRoot and runAsUser in the manifests of the images that support it.", roots))
    if loose:
        out.append(finding("loose tags", "cluster", "cluster", f"{many(len(loose), 'image')} can change by themselves" if len(loose) > 1 else "1 image can change by itself", "low",
                           "A tag such as latest moves to other versions, so what runs can change without a pull request.", "Use an exact version, best with its sha256 digest.", loose))
    covered = {p["metadata"]["namespace"] for p in k["policies"]}
    open_spaces = sorted({n.split("/")[0] for n in by_owner} - covered - SYSTEM)
    if open_spaces:
        out.append(finding("no network rules", "cluster", "cluster", f"{many(len(open_spaces), 'namespace')} without network rules", "medium",
                           "Every pod in the cluster can connect to the apps there. One broken app can then attack all the others.",
                           "Add a NetworkPolicy to each namespace that only lets in what the app needs, starting with the ones that hold keys.", open_spaces))
    for s in k["services"]:
        name = f'{s["metadata"]["namespace"]}/{s["metadata"]["name"]}'
        if s["spec"].get("type") in ("NodePort", "LoadBalancer") and s["metadata"]["namespace"] not in SYSTEM:
            ports = [str(p.get("nodePort") or p["port"]) for p in s["spec"].get("ports", [])]
            out.append(finding(f"service {name}", "cluster", name, f"{name} is open on the machines themselves", "low",
                               "It skips Traefik, so anybody on the lab network can reach it directly.", "Use an Ingress, unless the app needs its own port.", ports))
    plain = sorted({r.get("host", "") for i in k["ingresses"] if not i["spec"].get("tls") for r in i["spec"].get("rules", []) if r.get("host")})
    if plain:
        out.append(finding("no tls", "cluster", "cluster", f"{many(len(plain), 'address', 'addresses')} without HTTPS", "medium",
                           "Passwords typed there travel over the lab network unencrypted.", "Finish the move to the https names under lab.crimsonbadger.org.", plain))
    rules = {("ClusterRole", "", r["metadata"]["name"]): r.get("rules") for r in k["clusterroles"]}
    rules |= {("Role", r["metadata"]["namespace"], r["metadata"]["name"]): r.get("rules") for r in k["roles"]}
    for who, role, power in strong_accounts(k, rules):
        space = who.split("/")[0]
        if space in SYSTEM or who.startswith("system:"):
            continue
        out.append(finding(f"rights {who} {role}", "cluster", who, f"{who} {power[0]}", "high" if "can do everything" in power else "medium",
                           "Whoever breaks into the app with this account gets these rights over the cluster.",
                           "Give the account only what the app uses. Tools that manage the cluster, such as Argo CD, need a lot: accept those.", [f"{role}: {p}" for p in power]))
    return out


def strong_accounts(k, rules=None):
    if rules is None:
        rules = {("ClusterRole", "", r["metadata"]["name"]): r.get("rules") for r in k["clusterroles"]}
        rules |= {("Role", r["metadata"]["namespace"], r["metadata"]["name"]): r.get("rules") for r in k["roles"]}
    out = []
    for b in [*k["clusterbindings"], *k["bindings"]]:
        ref, space = b["roleRef"], b["metadata"].get("namespace", "")
        power = allows(rules.get((ref["kind"], space if ref["kind"] == "Role" else "", ref["name"])))
        if power:
            for s in b.get("subjects") or []:
                who = f'{s.get("namespace") or space}/{s["name"]}' if s["kind"] == "ServiceAccount" else s["name"]
                out.append((who, ref["name"], power))
    return sorted(set((a, b, tuple(c)) for a, b, c in out))


def cluster_facts(k):
    """The state of the cluster as lines of text: what the agents read, and what the SOC compares."""
    pods = {}
    for p in k["pods"]:
        pods.setdefault(owner(p), (p, []))[1].append(p["spec"].get("nodeName", "?"))
    lines = {
        "cluster/pods": [f'{n} images={",".join(c["image"] for c in containers(p))} account={p["spec"].get("serviceAccountName", "default")} on={",".join(sorted(set(on)))}'
                         f' root={"maybe" if may_be_root(p) else "no"} powers={"; ".join(t for _, _, t in powers(p)) or "none"}' for n, (p, on) in pods.items()],
        "cluster/services": [f'{s["metadata"]["namespace"]}/{s["metadata"]["name"]} type={s["spec"].get("type")} ports={",".join(str(p["port"]) for p in s["spec"].get("ports", []))}' for s in k["services"]],
        "cluster/addresses": [f'{r.get("host", "*")} -> {i["metadata"]["namespace"]}/{i["metadata"]["name"]} https={"yes" if i["spec"].get("tls") else "no"}' for i in k["ingresses"] for r in i["spec"].get("rules", [])],
        "cluster/network-rules": [f'{p["metadata"]["namespace"]}/{p["metadata"]["name"]} {",".join(p["spec"].get("policyTypes", []))}' for p in k["policies"]],
        "cluster/strong-accounts": [f'{who} through {role}: {", ".join(power)}' for who, role, power in strong_accounts(k)],
        "cluster/machines": [f'{n["metadata"]["name"]} {n["status"]["nodeInfo"]["osImage"]} kernel={n["status"]["nodeInfo"]["kernelVersion"]} kubelet={n["status"]["nodeInfo"]["kubeletVersion"]}' for n in k["nodes"]],
    }
    return {t: "\n".join(sorted(v)) for t, v in lines.items()}


def images(k):
    """What runs: image -> (address to scan, who runs it). The digest that really runs is scanned, not the tag."""
    out = {}
    for p in k["pods"]:
        status = {s["name"]: s for key in ("containerStatuses", "initContainerStatuses") for s in (p.get("status") or {}).get(key, [])}
        for c in containers(p):
            running = (status.get(c["name"]) or {}).get("imageID", "")
            exact = running.removeprefix("docker-pullable://")
            place = out.setdefault(c["image"], [exact if re.fullmatch(r"[\w./:-]+@sha256:[0-9a-f]{64}", exact) else c["image"], set()])
            place[1].add(owner(p))
    return {image: (exact, sorted(who)) for image, (exact, who) in out.items()}


# ---------- known holes in software ----------

class Trivy:
    """Trivy compares what is installed with the public lists of known holes. The image is read straight
    from its registry; nothing of it runs."""

    def __init__(self, program="trivy", cache="/data/trivy", scratch=None):
        self.program, self.cache, self.scratch, self.exploited = program, cache, scratch, set()

    def call(self, *args, timeout=900):
        env = {"PATH": os.environ.get("PATH", ""), "HOME": self.scratch or tempfile.gettempdir(), "TMPDIR": self.scratch or tempfile.gettempdir()}
        env |= {"TRIVY_DISABLE_TELEMETRY": "true", "TRIVY_SKIP_VERSION_CHECK": "true"}
        env |= {k: v for k, v in os.environ.items() if k.lower() in ("https_proxy", "no_proxy", "ssl_cert_file")}
        done = subprocess.run([self.program, *args, "--cache-dir", self.cache, "--quiet"], capture_output=True, timeout=timeout, env=env)
        if done.returncode:
            last = (done.stderr.decode(errors="replace").strip().splitlines() or ["failed"])[-1]
            raise OSError("trivy: " + re.sub(r"https?://\S+", "[address]", last)[-200:])  # an address can hold a key
        return done.stdout

    def update(self):
        self.call("image", "--download-db-only")

    def load_exploited(self, url=KEV):
        """The list of holes that are used in real attacks, from the US agency CISA."""
        with urllib.request.urlopen(url, timeout=60) as answer:
            self.exploited = {v["cveID"] for v in json.load(answer)["vulnerabilities"]}

    def holes(self, *args):
        result = json.loads(self.call(*args, "--format", "json", "--scanners", "vuln", "--timeout", "14m"))
        out = {}
        for part in result.get("Results") or []:
            for v in part.get("Vulnerabilities") or []:
                if v["PkgName"].startswith(("linux-libc-dev", "linux-headers")):
                    continue  # only text files about the kernel; the kernel itself is counted on its own
                out[(v["VulnerabilityID"], v["PkgName"])] = {
                    "id": v["VulnerabilityID"], "package": v["PkgName"], "have": v.get("InstalledVersion", ""), "fixed": v.get("FixedVersion", ""),
                    "severity": v["Severity"].lower() if v["Severity"].lower() in SEVERITIES else "low", "title": (v.get("Title") or "")[:160],
                    "exploited": v["VulnerabilityID"] in self.exploited}
        return sorted(out.values(), key=lambda v: (not v["exploited"], SEVERITIES.index(v["severity"]), not v["fixed"], v["package"], v["id"]))

    def image(self, address):
        return self.holes("image", "--image-src", "remote", address)

    def machine(self, release, packages):
        """The holes of a machine, from its list of installed packages. Nothing runs on the machine."""
        folder = Path(tempfile.mkdtemp(dir=self.scratch))
        try:
            (folder / "etc").mkdir()
            (folder / "var/lib/dpkg").mkdir(parents=True)
            (folder / "etc/os-release").write_bytes(release)
            (folder / "var/lib/dpkg/status").write_bytes(packages)
            return self.holes("rootfs", "--pkg-types", "os", str(folder))
        finally:
            shutil.rmtree(folder, ignore_errors=True)


def step_down(severity):
    return SEVERITIES[min(SEVERITIES.index(severity) + 1, 3)]


def holes_finding(holes, kind, source, target, what, fix, waiting):
    """One finding for all holes of one image or machine, because one update fixes them together."""
    bad = [h for h in holes if h["severity"] in ("critical", "high") or h["exploited"]]
    if not bad:
        return []
    fixed, exploited = [h for h in bad if h["fixed"]], [h for h in bad if h["exploited"]]
    level = "critical" if exploited else worst(h["severity"] for h in fixed) if fixed else step_down(worst(h["severity"] for h in bad))
    n = Counter(h["severity"] for h in bad)
    parts = [f"{n[s]} {s}" for s in ("critical", "high") if n[s]] or [str(len(bad))]
    why = f"{len(fixed)} of {len(bad)} have a fix." + (f" {len(exploited)} are used in real attacks right now, according to CISA." if exploited else "")
    return [finding(kind, source, target, f"{what} has {' and '.join(parts)} known {'hole' if len(bad) == 1 else 'holes'}", level, why, fix if fixed else waiting, bad[:SHOWN], count=len(bad), exploited=bool(exploited))]


def image_findings(image, holes, who):
    short = image.split("@")[0]
    return holes_finding(holes, "holes", "image", ", ".join(who), short.removeprefix("docker.io/"),
                         f"Move {short} to a newer version in the manifest and open a pull request. The list shows the first fixed versions.",
                         "No fix is out yet for these. Wait for a newer image, and keep the app off the internet.")


# ---------- machines: the report of the collector ----------

PARTS = {"os-release": 64 << 10, "packages": 48 << 20, "ports": 1 << 20, "sshd": 1 << 20, "logins": 4 << 20, "users": 1 << 20,
         "firewall": 1 << 20, "updates": 4 << 20, "docker": 1 << 20, "system": 64 << 10}


def unpack(body):
    """The parts of a report. Only known names and sizes are read, and nothing is written to disk."""
    out = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as tar:
            for _ in range(40):
                member = tar.next()
                if member is None:
                    break
                name = member.name.removeprefix("./")
                if member.isfile() and name in PARTS and member.size <= PARTS[name]:
                    out[name] = tar.extractfile(member).read(PARTS[name])
    except (tarfile.TarError, EOFError, OSError) as err:
        raise ValueError("not a report") from err
    if "os-release" not in out or "ports" not in out:
        raise ValueError("a part is missing")
    return out


def lines(parts, name):
    return [x.strip() for x in parts.get(name, b"").decode(errors="replace").splitlines() if x.strip()]


LOCAL = re.compile(r"^(127\.|\[::1\]|::1|localhost)")
LOGIN = re.compile(r"Accepted (\w+(?:-\w+)*) for (\S+) from (\S+)")
FAILED = re.compile(r"(?:Failed \w+(?:-\w+)*|Invalid user|Connection closed by (?:authenticating|invalid) user)\b.*?(?:from )?((?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]*:[0-9a-f:]+)\b")


def machine(parts):
    """What matters of a report, in a form that can be compared with the one before."""
    ports = set()
    for x in lines(parts, "ports"):  # "tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:((sshd..."
        f = x.split()
        where = next((p for p in f if re.search(r":\d+$", p)), None)
        if where and not LOCAL.match(where):
            program = re.search(r'\(\("([^"]+)"', x)
            number = int(where.rsplit(":", 1)[1])
            if f[0] == "tcp" or number < 32768:  # a high udp port is only somebody asking
                ports.add(f'{f[0]} {number} {program[1] if program else "?"}')
    sshd = dict(x.lower().split(None, 1) for x in lines(parts, "sshd") if len(x.split(None, 1)) == 2)
    logins, failed = [], Counter()
    for x in lines(parts, "logins"):
        if hit := LOGIN.search(x):
            logins.append(f"{hit[2]} from {hit[3]} with {hit[1]}")
        elif hit := FAILED.search(x):
            failed[hit[1]] += 1
    users = [x for x in lines(parts, "users")]
    return {"ports": sorted(ports), "sshd": sshd, "logins": sorted(set(logins)), "failed": dict(failed.most_common(50)),
            "users": sorted(x.removeprefix("user ") for x in users if x.startswith("user ")), "admins": sorted(x.removeprefix("admin ") for x in users if x.startswith("admin ")),
            "firewall": lines(parts, "firewall")[:200], "updates": lines(parts, "updates"), "docker": lines(parts, "docker"), "system": lines(parts, "system")}


def machine_findings(name, m, public=False):
    out, sshd = [], m["sshd"]
    has_ssh = any(p.split()[2] in ("sshd", "systemd") and p.split()[1] == "22" or p.endswith(" sshd") for p in m["ports"])
    if has_ssh and sshd.get("passwordauthentication") == "yes":
        out.append(finding("ssh passwords", "host", name, f"{name} lets people sign in over SSH with a password", "high" if public else "medium", "Passwords can be guessed. Keys can't.",
                           "Check that a key works, then set PasswordAuthentication no and reload sshd."))
    if has_ssh and sshd.get("permitrootlogin") == "yes":
        out.append(finding("ssh root", "host", name, f"{name} lets root sign in over SSH with a password", "high" if public else "medium", "Root is the first name attackers try, and it needs no second step.",
                           "Set PermitRootLogin to prohibit-password or no, and reload sshd."))
    if "reboot-required" in m["system"]:
        out.append(finding("reboot", "host", name, f"{name} needs a restart to finish its updates", "medium", "The old version keeps running until then, holes included.", "Restart it when nothing important runs on it."))
    if public and "active" not in [x.lower() for x in m["firewall"][:1]]:
        out.append(finding("firewall", "host", name, f"{name} is on the internet without a firewall that I can see", "high", "Every program that listens there can be reached by anybody.",
                           "Turn on ufw or Netcup's firewall, and only let in ports 80 and 443. If Netcup's firewall is on, accept this.", m["firewall"][:3]))
    if len(m["updates"]) and any("-security" in x for x in m["updates"]):
        waiting = [x for x in m["updates"] if "-security" in x]
        out.append(finding("updates", "host", name, f"{name} has {many(len(waiting), 'security update')} waiting", "medium", "The fixes are out, but not installed.", "Run apt update and apt upgrade, or turn on unattended-upgrades.", waiting[:SHOWN], count=len(waiting)))
    risky = [p for p in m["ports"] if int(p.split()[1]) in RISKY and p.startswith("tcp")]
    if risky:
        out.append(finding("risky ports", "host", name, f"{name} has a port open that is often attacked", "high" if public else "medium", "These services are made for trusted networks only.",
                           "Let the service listen on 127.0.0.1 only, or block the port.", [f"{p}: {RISKY[int(p.split()[1])]}" for p in risky]))
    return out


def machine_facts(name, m):
    return {
        f"host/{name}/ports": "\n".join(m["ports"]), f"host/{name}/ssh": "\n".join(f"{k} {v}" for k, v in sorted(m["sshd"].items())),
        f"host/{name}/logins": "\n".join([*(f"signed in: {x}" for x in m["logins"]), *(f"{n} failed tries from {a}" for a, n in m["failed"].items())]),
        f"host/{name}/users": "\n".join([*(f"user {u}" for u in m["users"]), *(f"admin {u}" for u in m["admins"])]),
        f"host/{name}/firewall": "\n".join(m["firewall"]), f"host/{name}/updates": "\n".join(m["updates"]),
        f"host/{name}/docker": "\n".join(m["docker"]), f"host/{name}/system": "\n".join(m["system"]),
    }


# ---------- doors: what answers on the network ----------

RISKY = {21: "FTP, sends passwords in the open", 23: "Telnet, sends passwords in the open", 111: "rpcbind", 445: "Windows shares", 873: "rsync", 1433: "SQL Server", 2375: "Docker without a password",
         2379: "etcd, holds all cluster secrets", 3306: "MySQL", 3389: "remote desktop", 5432: "PostgreSQL", 5900: "VNC, remote screen", 6379: "Redis", 9200: "Elasticsearch",
         10255: "kubelet without a password", 11211: "memcached", 11434: "Ollama without a password", 27017: "MongoDB"}
PORTS = sorted({*RISKY, 22, 25, 53, 80, 443, 2049, 3000, 3128, 5000, 5201, 6443, 8000, 8006, 8080, 8096, 8123, 8443, 9000, 9090, 9100, 9443, 10250, 32400})
EXPECTED = {(111, "nas"), (445, "nas")}


def read_targets(text):
    """Lines of `name address [public] [nas]`. Only what is listed there is ever looked at."""
    out = []
    for x in text.splitlines():
        f = x.split("#")[0].split()
        if len(f) >= 2 and re.fullmatch(r"[\w.-]{1,40}", f[0]) and re.fullmatch(r"[\w.:-]{1,253}", f[1]):
            out.append({"name": f[0], "address": f[1], "marks": set(f[2:])})
    return out


def is_open(address, port, timeout=1.5):
    try:
        with socket.create_connection((address, port), timeout=timeout):
            return True
    except OSError:
        return False


def knock(targets, ports=PORTS):
    """Which of the usual ports answer. A few at a time, one short connection each."""
    out = {}
    with ThreadPoolExecutor(8) as pool:
        for t in targets:
            out[t["name"]] = [p for p, ok in zip(ports, pool.map(lambda p, a=t["address"]: is_open(a, p), ports)) if ok]
    return out


def door_findings(targets, found):
    out = []
    for t in targets:
        public = "public" in t["marks"]
        for p in found[t["name"]]:
            if p in RISKY and not any((p, m) in EXPECTED for m in t["marks"]):
                out.append(finding(f'door {t["name"]} {p}', "network", t["name"], f'{t["name"]} answers on port {p}', "critical" if public else "medium",
                                   f"{RISKY[p]}. {'Anybody on the internet can try it.' if public else 'Anybody on the lab network can try it.'}", "Close the port, or let only the machines in that need it.", [f"tcp {p} open"]))
        if public and 22 in found[t["name"]]:
            out.append(finding(f'door {t["name"]} 22', "network", t["name"], f'{t["name"]} has SSH open to the internet', "medium", "Bots try to get in all day.", "Allow SSH only through Tailscale, and close port 22 in the firewall.", ["tcp 22 open"]))
    return out


def certificate(host, port=443, now=None, context=None):
    """(days left, problem) of the certificate of a site."""
    try:
        with socket.create_connection((host, port), timeout=6) as raw, (context or ssl.create_default_context()).wrap_socket(raw, server_hostname=host) as s:
            end = ssl.cert_time_to_seconds(s.getpeercert()["notAfter"])
        return int((end - (now or time.time())) // 86400), ""
    except ssl.SSLCertVerificationError as err:
        return None, err.verify_message
    except OSError:
        return None, None  # no answer: Uptime Kuma's job, not a hole


def certificate_findings(sites, look=certificate):
    out = []
    for host in sites:
        days, problem = look(host)
        if problem:
            out.append(finding(f"certificate {host}", "network", host, f"The certificate of {host} is not trusted", "medium", "Browsers can't tell the real site from a fake one.", "Look at the Certificate in the cluster, or at who made this one.", [problem]))
        elif days is not None and days < 14:
            out.append(finding(f"certificate {host}", "network", host, f"The certificate of {host} ends in {days} days", "high" if days < 4 else "medium", "It should have renewed itself by now.", "Check cert-manager or the site's own renewal."))
    return out

