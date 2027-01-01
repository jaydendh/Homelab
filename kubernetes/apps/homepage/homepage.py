"""My homepage: asks the lab how it is doing, and serves the page with the answers.

Only the standard library. Each part of the lab is asked by its own thread, so a service that
hangs or fails never holds up the others. The browser only ever talks to this program.
"""

import gzip
import hashlib
import http.client
import json
import logging
import os
import re
import signal
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from tabs import MediaTab, Updates, gpu, gpu_graphs

log = logging.getLogger("homepage")

PROMETHEUS = "http://monitoring-kube-prometheus-prometheus.monitoring.svc.cluster.local:9090"
OFFICE = "http://agent-office.agent-office.svc.cluster.local"
ROADMAP = "http://roadmap-progress.roadmap-progress.svc.cluster.local"
SECURITY = "http://security.security.svc.cluster.local"
GITHUB = "https://api.github.com/repos/jaydendh/Homelab"
SONARR = "http://sonarr.media.svc.cluster.local:8989"
RADARR = "http://radarr.media.svc.cluster.local:7878"
PROWLARR = "http://prowlarr.media.svc.cluster.local:9696"
AI = "http://ai.ai.svc.cluster.local"
JELLYFIN = "http://jellyfin.jellyfin.svc.cluster.local"

ANSWER_LIMIT = 8 * 1024 * 1024
LOOK_LIMIT = 1024
SCREEN_LIMIT = 16 * 1024      # one line of a laptop, as JSON
REPORT_LIMIT = 6 * 1024 * 1024   # what a machine's collector sends to the security hub
MAX_LINES = 60                # lines that a laptop keeps
LINE_LOST = 3600 * 1000       # milliseconds after which a command without an end is not called running
MAX_LOOKS = 200
MAX_AGENTS = 40
MAX_STEPS = 12
AGENT_MEMORY = 24 * 3600      # how long somebody who left keeps the office
OFFICE_QUIET = 30             # seconds without an answer before the office counts as offline
# What the Dashboard can show: name -> (seconds back, seconds between two points).
# Prometheus gets new numbers every 30 seconds, so nothing finer than that is asked.
RANGES = {"15m": (900, 30), "1h": (3600, 30), "6h": (21600, 120), "24h": (86400, 480), "7d": (604800, 3360)}
TOP = 7                       # namespaces with a colour of their own; the rest is "Other"

# The page's files. Nothing else is ever opened, and no part of a request is used as a path.
FILES = {
    "/": ("page", "index.html", "text/html; charset=utf-8"),
    **{f"/page/{n}": ("page", n, "text/css; charset=utf-8" if n.endswith(".css") else "text/javascript; charset=utf-8")
       for n in ("home.css", "home.js", "dom.js", "dashboard.js", "media.js", "updates.js", "ai.js", "security.js", "setlist.js", "charts.js", "cells.js", "office.js", "laptop.js", "crowd.js", "plan.js", "looks.js", "scene.js", "world.js", "people.js", "blood.js", "sky.js", "town.js", "city.js")},
    **{f"/vendor/{n}": ("vendor", n, "text/javascript; charset=utf-8")
       for n in ("three.js", "BufferGeometryUtils.js", "RoundedBoxGeometry.js", "RoomEnvironment.js")},
    "/vendor/archivo.woff2": ("vendor", "archivo.woff2", "font/woff2"),
    **{f"/scenes/{n}.webp": ("scenes", f"{n}.webp", "image/webp") for n in ("saturn", "hull", "eclipse", "orbit", "hole", "comet", "dawn",
                                                                                    "hull-map", "eclipse-map", "hole-map", "comet-map", "dawn-map")},
    "/city/city.js": ("city", "city.js", "text/javascript; charset=utf-8"),
    "/city/geist.woff2": ("city", "geist.woff2", "font/woff2"),
    **{f"/city/{n}.webp": ("city", f"{n}.webp", "image/webp") for n in ("day", "night", "mask", "glow", "signs", "street", "trees", "clouds", "rooms-day", "rooms-night",
                                                                                "still-day", "still-night")},
    "/vendor/LICENSES.txt": ("vendor", "LICENSES.txt", "text/plain; charset=utf-8"),
}
OWN_NAMES = (".home.lan", ".lab.crimsonbadger.org", "127.0.0.1", "localhost")
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    # Styles may be set on elements (widths of bars); scripts only come from files.
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; font-src 'self'; "
                               "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                               "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}


# ---------- asking ----------

class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect could send a key to another host, so none is followed."""

    def redirect_request(self, *args, **kwargs):
        return None


def _opener(verify=True):
    context = ssl.create_default_context()
    if not verify:  # only for "does it answer" checks of machines with their own certificate
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect,
                                       urllib.request.HTTPSHandler(context=context))


OPEN = _opener()
OPEN_ANY = _opener(verify=False)


def ask(url, headers=None, timeout=8, body=None):
    """The JSON behind an address. With a body it is sent there. Raises OSError or ValueError."""
    more = {} if body is None else {"Content-Type": "application/json"}
    request = urllib.request.Request(url, None if body is None else json.dumps(body).encode(),
                                     {"User-Agent": "homepage", "Accept": "application/json", **more, **(headers or {})})
    with OPEN.open(request, timeout=timeout) as answer:
        body = answer.read(ANSWER_LIMIT + 1)
    if len(body) > ANSWER_LIMIT:
        raise ValueError("answer too large")
    return json.loads(body)


def picture(url, limit):
    """(kind, bytes) of a small file. Raises OSError or ValueError."""
    with OPEN.open(urllib.request.Request(url, headers={"User-Agent": "homepage"}), timeout=8) as answer:
        body = answer.read(limit + 1)
        if len(body) > limit:
            raise ValueError("too large")
        return answer.headers.get("Content-Type", "").partition(";")[0].strip().lower(), body


def answers(url, private=False, timeout=5):
    """Whether something useful answers there. A sign-in page (401, 403) or a redirect counts."""
    try:
        with (OPEN_ANY if private else OPEN).open(urllib.request.Request(url, headers={"User-Agent": "homepage"}), timeout=timeout) as a:
            return a.status < 400
    except urllib.error.HTTPError as err:
        err.close()
        return err.code < 400 or err.code in (401, 403)
    except (OSError, ValueError):
        return False
    except Exception:  # http.client's own errors: something answered, but not HTTP
        return False


# ---------- one part of the lab ----------

class Part:
    """The last answer of one part. An answer older than `keep` seconds is not shown any more."""

    def __init__(self, name, read, every, keep, clock=time.time):
        self.name, self.read, self.every, self.keep, self.clock = name, read, every, keep, clock
        self.value, self.at, self.error = None, 0.0, "not read yet"

    def refresh(self):
        try:
            value = self.read()
        except Exception as err:  # any failure of one part must stay in that part
            if self.error != type(err).__name__:
                log.warning("%s: %s", self.name, type(err).__name__)  # never the address or the text
            self.error = type(err).__name__
            return
        if self.error and self.at:
            log.info("%s: answers again", self.name)
        self.put(value)

    def put(self, value):
        self.value, self.at, self.error = value, self.clock(), None

    def now(self):
        return self.value if self.at and self.clock() - self.at <= self.keep else None

    def run(self, stop):
        while True:
            self.refresh()
            if stop.wait(self.every):
                return


# ---------- Prometheus ----------

CPU = '(1 - avg by ({by}) (rate(node_cpu_seconds_total{{mode="idle"{job}}}[{window}]){join})) * 100'
MEMORY = 'avg by ({by}) ((1 - node_memory_MemAvailable_bytes{{{job}}} / node_memory_MemTotal_bytes{{{job}}}){join}) * 100'
DISK = 'avg by ({by}) ((1 - node_filesystem_avail_bytes{{mountpoint="/"{job}}} / node_filesystem_size_bytes{{mountpoint="/"{job}}}){join}) * 100'
JOIN = " * on(namespace, pod) group_left(node) kube_pod_info"

# megatron's own TargetDown alert is left out until its scrape address is right again.
ALERTS = ('count by (alertname) (ALERTS{alertstate="firing",severity=~"warning|critical"} '
          'unless ALERTS{alertname="TargetDown",job="scrapeConfig/monitoring/proxmox-node"})')
TROUBLE = ('group by (namespace, pod) (kube_pod_status_phase{phase=~"Pending|Failed|Unknown"} > 0 '
           'or kube_pod_container_status_waiting_reason > 0)')


def number(text):
    """A finite number, or None: Prometheus writes NaN and +Inf for what it can't work out."""
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if value == value and abs(value) != float("inf") else None


def percent(text):
    value = number(text)
    return None if value is None else round(max(0.0, min(100.0, value)), 1)


class Prometheus:
    def __init__(self, base, machines):
        self.base, self.machines = base, machines
        self.jobs = [m["job"] for m in machines if m.get("job")]

    def query(self, q):
        data = ask(f"{self.base}/api/v1/query?{urllib.parse.urlencode({'query': q})}")
        return data["data"]["result"]

    def one(self, q):
        result = self.query(q)
        return number(result[0]["value"][1]) if result else None

    def both(self, template, window="5m"):
        """The same measure for the cluster's nodes and for the machines outside it."""
        jobs = "|".join(re.escape(j).replace("\\", "\\\\") for j in self.jobs)
        comma = "," if "mode=" in template or "mountpoint=" in template else ""
        yield "node", template.format(by="node", job="", join=JOIN, window=window)
        if jobs:
            yield "job", template.format(by="job", job=f'{comma}job=~"{jobs}"', join="", window=window)

    def machine_of(self, label, metric):
        for m in self.machines:
            if m.get(label) and m[label] == metric.get(label):
                return m["id"]
        return None

    def load(self):
        out = {m["id"]: {} for m in self.machines}
        for name, template in (("cpu", CPU), ("memory", MEMORY), ("disk", DISK)):
            for label, q in self.both(template):
                for row in self.query(q):
                    machine = self.machine_of(label, row["metric"])
                    if machine:
                        out[machine][name] = percent(row["value"][1])
        return out

    def cluster(self):
        usage = {}
        for name, q in (("memory", 'topk(6, sum by (namespace) (container_memory_working_set_bytes{container!="",image!=""}))'),
                        ("cpu", 'sum by (namespace) (rate(container_cpu_usage_seconds_total{container!="",image!=""}[5m]))')):
            for row in self.query(q):
                usage.setdefault(row["metric"].get("namespace", "?"), {})[name] = number(row["value"][1])
        apps = sorted(({"name": n, **u} for n, u in usage.items() if u.get("memory")), key=lambda a: -a["memory"])
        return {
            "nodes_ready": self.one('sum(kube_node_status_condition{condition="Ready",status="true"})'),
            "nodes": self.one("count(kube_node_info)"),
            "pods": self.one('sum(kube_pod_status_phase{phase="Running"})'),
            "trouble": sorted({f'{r["metric"].get("namespace")}/{r["metric"].get("pod")}' for r in self.query(TROUBLE)}),
            "alerts": sorted(({"name": r["metric"].get("alertname", "?"), "count": int(number(r["value"][1]) or 0)}
                              for r in self.query(ALERTS)), key=lambda a: a["name"]),
            "apps": apps[:6],
            "claude": self.one('max(kube_pod_status_ready{namespace="claude-code",condition="true"})'),
        }


class Deep:
    """The Dashboard's fine numbers: every core, disk, pod and container over time. They are only
    asked while somebody looks, and an answer is shared for a while, so ten open pages cost no
    more than one."""

    NET = 'device!~"lo|veth.*|cni.*|flannel.*|cali.*|docker.*|br.*|vmbr.*|tap.*|fw.*|tailscale.*|wg.*"'
    DISK = 'device!~"dm-.*|loop.*|ram.*|zd.*|sr.*|md.*"'
    FILES = 'fstype!~"tmpfs|ramfs|overlay|squashfs|fuse.*|nsfs|iso9660|efivarfs"'
    IDLE, BUSY = 'mode="idle"', 'mode!="idle"'
    BOX = 'container!="",image!=""'

    def __init__(self, base, machines, clock=time.time):
        self.base, self.clock = base, clock
        self.machines = {m["id"]: m for m in machines}
        self.cache, self.lock = {}, threading.Lock()

    # -- asking --

    def shared(self, key, seconds, work):
        """One answer for everybody who asks within `seconds`; one question at a time for each key."""
        with self.lock:
            hit = self.cache.setdefault(key, {"at": 0.0, "value": None, "busy": threading.Lock()})
        with hit["busy"]:
            if hit["value"] is None or self.clock() - hit["at"] >= seconds:
                hit["value"], hit["at"] = work(), self.clock()
        with self.lock:
            for old in sorted(self.cache, key=lambda k: self.cache[k]["at"])[:-60]:
                if not self.cache[old]["busy"].locked():
                    del self.cache[old]
        return hit["value"]

    def many(self, asks, span=None):
        """Several questions at once: name -> [(labels, value or list of values)]."""
        def one(q):
            if span is None:
                data = ask(f"{self.base}/api/v1/query?{urllib.parse.urlencode({'query': q})}")
                return [(r["metric"], number(r["value"][1])) for r in data["data"]["result"]]
            start, end, step = span
            query = urllib.parse.urlencode({"query": q, "start": start, "end": end, "step": step})
            out = []
            for r in ask(f"{self.base}/api/v1/query_range?{query}", timeout=20)["data"]["result"]:
                line = [None] * ((end - start) // step + 1)
                for at, value in r["values"]:
                    k = round((at - start) / step)
                    if 0 <= k < len(line):
                        line[k] = short(number(value))
                out.append((r["metric"], line))
            return out
        with ThreadPoolExecutor(max_workers=6) as pool:
            return dict(zip(asks, pool.map(one, asks.values())))

    def span(self, name):
        back, step = RANGES[name]
        end = int(self.clock()) // step * step  # the same points for everybody, so they don't jitter
        return (end - back, end, step), f"{max(120, step)}s", 15 if step <= 30 else 60

    # -- one machine --

    @staticmethod
    def on(machine):
        """Two functions that pick a metric of one machine: now, and per second over a window."""
        if machine.get("job"):
            pick = lambda metric, more="": f'{metric}{{job="{machine["job"]}"{"," if more else ""}{more}}}'
            return pick, lambda metric, window, more="": f"rate({pick(metric, more)}[{window}])"
        join = f' * on(namespace, pod) group_left() max by (namespace, pod) (kube_pod_info{{node="{machine["node"]}"}})'
        return (lambda metric, more="": f"({metric}{{{more}}}{join})",
                lambda metric, window, more="": f"(rate({metric}{{{more}}}[{window}]){join})")

    def machine(self, key, name):
        span, w, seconds = self.span(name)
        return self.shared(("machine", key, name), seconds, lambda: self._machine(self.machines[key], span, w))

    def _machine(self, machine, span, w):
        now, rate = self.on(machine)
        cores = f'scalar(count({now("node_cpu_seconds_total", self.IDLE)}))'
        got = self.many({
            "modes": f"sum by (mode) ({rate('node_cpu_seconds_total', w, self.BUSY)}) / {cores} * 100",
            "cores": f"clamp_min(1 - avg by (cpu) ({rate('node_cpu_seconds_total', w, self.IDLE)}), 0) * 100",
            "total": f"sum({now('node_memory_MemTotal_bytes')})",
            "free": f"sum({now('node_memory_MemFree_bytes')})",
            "available": f"sum({now('node_memory_MemAvailable_bytes')})",
            "in": f"sum({rate('node_network_receive_bytes_total', w, self.NET)})",
            "out": f"sum({rate('node_network_transmit_bytes_total', w, self.NET)})",
            "read": f"sum({rate('node_disk_read_bytes_total', w, self.DISK)})",
            "write": f"sum({rate('node_disk_written_bytes_total', w, self.DISK)})",
            "busy": f"max({rate('node_disk_io_time_seconds_total', w, self.DISK)}) * 100",
            "temperature": f"max({now('node_hwmon_temp_celsius')})",
            "load1": f"max({now('node_load1')})",
            "load15": f"max({now('node_load15')})",
            **{f"stall_{k}": f"max({rate(f'node_pressure_{k}_waiting_seconds_total', w)}) * 100" for k in ("cpu", "memory", "io")},
        }, span)
        facts = self.many({
            "size": f"max by (mountpoint) ({now('node_filesystem_size_bytes', self.FILES)})",
            "left": f"max by (mountpoint) ({now('node_filesystem_avail_bytes', self.FILES)})",
            "up": f"max({now('node_time_seconds')}) - max({now('node_boot_time_seconds')})",
        })
        first = lambda name: got[name][0][1] if got[name] else None
        kinds = {"user": "apps", "nice": "apps", "system": "system", "irq": "system", "softirq": "system", "iowait": "waiting for disk", "steal": "stolen"}
        modes = {}
        for labels, line in got["modes"]:
            kind = kinds.get(labels.get("mode"))
            if kind:
                modes[kind] = add(modes.get(kind), line)
        total, free, available = first("total"), first("free"), first("available")
        left = {labels.get("mountpoint"): v for labels, v in facts["left"]}
        files = [{"name": labels.get("mountpoint", "?"), "size": size, "used": size - left[labels.get("mountpoint")]}
                 for labels, size in facts["size"] if size and left.get(labels.get("mountpoint")) is not None]
        return {
            "id": machine["id"], **times(span),
            "cpu": [{"name": k, "values": modes[k]} for k in ("apps", "system", "waiting for disk", "stolen") if any(modes.get(k) or [])],
            "cores": [{"name": labels.get("cpu", "?"), "values": line} for labels, line in sorted(got["cores"], key=lambda c: natural(c[0].get("cpu", "")))],
            "memory": {"total": last(total), "used": less(total, available), "cache": less(available, free), "free": free},
            **{k: first(k) for k in ("in", "out", "read", "write", "busy", "temperature", "load1", "load15", "stall_cpu", "stall_memory", "stall_io")},
            "files": sorted(files, key=lambda f: -f["used"] / f["size"])[:8],
            "uptime": facts["up"][0][1] if facts["up"] else None,
        }

    # -- the cluster --

    def cluster(self, name):
        span, w, seconds = self.span(name)
        return self.shared(("cluster", name), seconds, lambda: self._cluster(span, w))

    def _cluster(self, span, w):
        jobs = [m["job"] for m in self.machines.values() if m.get("job")]
        asks = {
            "cpu": f"sum by (namespace) (rate(container_cpu_usage_seconds_total{{{self.BOX}}}[{w}]))",
            "memory": f"sum by (namespace) (container_memory_working_set_bytes{{{self.BOX}}})",
            "nodes": f'(1 - avg by (node) (rate(node_cpu_seconds_total{{mode="idle"}}[{w}]) * on(namespace, pod) group_left(node) max by (namespace, pod, node) (kube_pod_info))) * 100',
        }
        for i, job in enumerate(jobs):
            asks[f"job{i}"] = f'(1 - avg by (job) (rate(node_cpu_seconds_total{{mode="idle",job="{job}"}}[{w}]))) * 100'
        got = self.many(asks, span)
        lines = {}
        for m in self.machines.values():
            rows = got["nodes"] if m.get("node") else got[f'job{jobs.index(m["job"])}']
            line = next((v for labels, v in rows if m.get("job") or labels.get("node") == m["node"]), None)
            if line:
                lines[m["id"]] = line
        return {**times(span), "machines": lines, **biggest({"cpu": got["cpu"], "memory": got["memory"]})}

    def pods(self):
        """Every pod that runs now, with what it uses. For the map."""
        return self.shared("pods", 15, self._pods)

    def _pods(self):
        got = self.many({
            "info": "max by (namespace, pod, node) (kube_pod_info)",
            "phase": "max by (namespace, pod, phase) (kube_pod_status_phase) > 0",
            "ready": 'max by (namespace, pod) (kube_pod_status_ready{condition="true"})',
            "restarts": "sum by (namespace, pod) (kube_pod_container_status_restarts_total)",
            "cpu": f"sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{{{self.BOX}}}[2m]))",
            "memory": f"sum by (namespace, pod) (container_memory_working_set_bytes{{{self.BOX}}})",
            "limit": 'sum by (namespace, pod) (kube_pod_container_resource_limits{resource="memory"})',
        })
        spot = lambda labels: (labels.get("namespace"), labels.get("pod"))
        by = {k: {spot(labels): v for labels, v in got[k]} for k in ("ready", "restarts", "cpu", "memory", "limit")}
        phase = {spot(labels): labels.get("phase") for labels, _ in got["phase"]}
        out = []
        for labels, _ in got["info"]:
            key = spot(labels)
            if phase.get(key) == "Succeeded":  # a finished job is not a pod that runs
                continue
            out.append({"namespace": key[0], "pod": key[1], "node": labels.get("node", ""), "phase": phase.get(key, "Unknown"),
                        "ready": bool(by["ready"].get(key)), "restarts": int(by["restarts"].get(key) or 0),
                        "cpu": short(by["cpu"].get(key)), "memory": by["memory"].get(key), "limit": by["limit"].get(key)})
        return sorted(out, key=lambda p: (p["node"], p["namespace"], p["pod"]))

    def pod(self, namespace, pod, name):
        """One pod's containers over time. None when there is no such pod: only names that
        Prometheus itself gave ever get into a question."""
        if not any(p["namespace"] == namespace and p["pod"] == pod for p in self.pods()):
            return None
        span, w, seconds = self.span(name)
        return self.shared(("pod", namespace, pod, name), seconds, lambda: self._pod(namespace, pod, span, w))

    def _pod(self, namespace, pod, span, w):
        me = f"namespace={json.dumps(namespace)},pod={json.dumps(pod)}"
        got = self.many({
            "cpu": f"sum by (container) (rate(container_cpu_usage_seconds_total{{{me},{self.BOX}}}[{w}]))",
            "memory": f"sum by (container) (container_memory_working_set_bytes{{{me},{self.BOX}}})",
            "in": f"sum(rate(container_network_receive_bytes_total{{{me}}}[{w}]))",
            "out": f"sum(rate(container_network_transmit_bytes_total{{{me}}}[{w}]))",
        }, span)
        group = lambda rows: [{"name": labels.get("container", "?"), "values": line} for labels, line in sorted(rows, key=lambda r: -sum(v or 0 for v in r[1]))]
        first = lambda rows: rows[0][1] if rows else None
        return {"namespace": namespace, "pod": pod, **times(span), "cpu": group(got["cpu"]), "memory": group(got["memory"]),
                "in": first(got["in"]), "out": first(got["out"])}


def times(span):
    return {"start": span[0], "end": span[1], "step": span[2]}


def short(value):
    """Four digits are enough for a graph."""
    return None if value is None else float(f"{value:.4g}")


def last(line):
    return next((v for v in reversed(line or []) if v is not None), None)


def add(a, b):
    return b if a is None else [y if x is None else x if y is None else x + y for x, y in zip(a, b)]


def less(a, b):
    return None if a is None or b is None else [None if x is None or y is None else max(0, x - y) for x, y in zip(a, b)]


def natural(text):
    return (0, int(text), "") if text.isdecimal() else (1, 0, text)


def biggest(measures):
    """For each measure the lines of the same TOP namespaces, and all the others together. The
    same ones, so that a namespace has one colour in both graphs."""
    weight = {}
    for rows in measures.values():
        sums = {labels.get("namespace", "?"): sum(v or 0 for v in line) for labels, line in rows}
        for name, value in sums.items():
            weight[name] = weight.get(name, 0) + value / (sum(sums.values()) or 1)
    top = sorted(weight, key=lambda n: (-weight[n], n))[:TOP]
    out = {}
    for measure, rows in measures.items():
        lines, rest = {labels.get("namespace", "?"): line for labels, line in rows}, None
        for name, line in lines.items():
            if name not in top:
                rest = add(rest, line)
        out[measure] = [{"name": n, "values": lines[n]} for n in top if n in lines] + ([{"name": "Other", "values": rest}] if rest else [])
    return out


# ---------- services ----------

class Services:
    """Up or down for each service. One missed answer is not down yet: two in a row are."""

    def __init__(self, groups, env, clock=time.time):
        self.clock, self.state, self.places = clock, {}, []
        for service in (s for g in groups for s in g["services"]):
            private = env.get(service["address"], "") if "address" in service else ""
            url = service.get("check") or private
            if url:
                self.places.append((service["id"], url, bool(private)))

    def read(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda p: answers(p[1], p[2]), self.places))
        new = {}
        for (key, _, _), up in zip(self.places, results):
            old = self.state.get(key, {"up": None, "missed": 0, "since": None})
            missed = 0 if up else old["missed"] + 1
            shown = True if up else False if missed >= 2 else old["up"]
            new[key] = {"up": shown, "missed": missed, "since": old["since"] if shown == old["up"] else self.clock()}
        self.state = new
        return {k: {"up": v["up"], "since": v["since"]} for k, v in new.items()}


# ---------- roadmap, changes, media ----------

def read_roadmap(base):
    answer = ask(f"{base}/dashboard.json")
    data = answer.get("data")
    if not data:
        raise ValueError("no numbers yet")
    return {"percent": int(data["percent"]), "done": int(data["done"]), "total": int(data["total"]),
            "read_at": answer.get("read_at"),
            "weeks": [{"start": str(w["start"]), "finished": int(w["finished"])} for w in data["weeks"]][-12:],
            # for the city behind the Setlist tab: one building for each part of the roadmap
            "buildings": [[str(a["name"]), str(s["name"]), int(s["done"]), int(s["total"])] for a in data.get("areas", []) for s in a["sections"]][:400]}


def read_tasks(base):
    """The tasks of each part of the roadmap: (area, name) -> [[finished, text], ...] for each part with these names."""
    found = {}
    for a in ask(f"{base}/tasks.json").get("areas") or []:
        for s in a["sections"]:
            found.setdefault((str(a["name"]), str(s["name"])), []).append([[done is True, str(text)] for done, text in s["tasks"]])
    if not found:
        raise ValueError("no tasks yet")
    return found


class Setlist:
    """Tasks from Setlist, my task app. It is behind Cloudflare, and this key can only see them, tick them and take on more for this week."""

    def __init__(self, folder):
        self.folder = Path(folder)

    def key(self, name):
        try:
            return (self.folder / name).read_text(encoding="utf-8").strip()
        except OSError:
            return ""

    def ready(self):
        return all(self.key(k) for k in ("url", "client-id", "client-secret"))

    def raw(self, path, timeout, body=None):
        url = urllib.parse.urlsplit(self.key("url"))
        if url.scheme != "https" and url.hostname != "127.0.0.1":
            raise ValueError("the key never travels in the open")
        base = f"{url.scheme}://{url.netloc}"
        return base, ask(base + path, {"CF-Access-Client-Id": self.key("client-id"), "CF-Access-Client-Secret": self.key("client-secret")}, timeout, body)

    def building(self, area, name, n):
        """[[finished, text, id], ...] of one part of the roadmap, as it is now."""
        _, found = self.raw("/api/building?" + urllib.parse.urlencode({"area": area, "name": name, "n": n}), 6)
        return [[t["done"] is True, str(t["title"]), str(t["id"])] for t in found["tasks"]]

    def ask(self, path, body=None):
        base, w = self.raw(path, 10 if body is None else 25, body)
        return {"today": str(w["today"]), "monday": str(w["monday"]), "due": int(w["due"]), "link": f"{base}/#week",
                "change": w.get("change"), "room": int(w.get("room") or 0),
                "ideas": [{k: str(i[k]) for k in ("id", "title", "area", "why")} for i in w.get("ideas", [])[:10]],
                "tasks": [{"id": str(t.get("id") or ""), "title": str(t["title"]), "area": str(t["area"]), "done": t["done"] is True, "status": str(t["status"]), "pinned": t["pinned"] is True, "due": t["due"] and str(t["due"])} for t in w["tasks"][:100]]}

    def read(self):
        return self.ask("/api/week") if self.ready() else None

    def change(self, wish):
        """Finish, reopen or take on a task, or undo that. Setlist decides what is allowed. The new week, or ValueError."""
        if not isinstance(wish, dict) or wish.get("do") not in ("finish", "reopen", "take", "undo"):
            raise ValueError("not a change")
        if not self.ready():
            raise ConnectionError("Setlist is not connected")
        return self.ask("/api/week/change", {k: wish[k] for k in ("do", "id", "change") if k in wish})


class Security:
    """The Security tab. The hub has its own password, so this program only passes things on."""

    GET, POST = ("state", "chat", "finding"), ("login", "logout", "review", "alert", "chat", "scan", "discord-test", "report")

    def __init__(self, base):
        self.base = base
        self.few = threading.BoundedSemaphore(4)  # at once, so that large reports can't fill the memory

    def pass_on(self, method, what, query, body, headers):
        """(status, body, the cookie to set). OSError when the hub does not answer."""
        send = {k: headers[k] for k in ("Cookie", "Content-Type", "Authorization") if headers.get(k)}
        request = urllib.request.Request(f"{self.base}/{what}" + (f"?{query}" if query else ""), body, send, method=method)
        try:
            answer = OPEN.open(request, timeout=60 if what == "report" else 10)
        except urllib.error.HTTPError as err:
            answer = err
        with answer:
            return answer.status, answer.read(ANSWER_LIMIT), answer.headers.get("Set-Cookie")


def read_changes(base):
    """The last merged pull requests, by title; other commits only fill up when there are few."""
    merged, other = [], []
    for c in ask(f"{base}/commits?per_page=40"):
        lines = [x.strip() for x in c["commit"]["message"].splitlines() if x.strip()]
        pull = re.match(r"Merge pull request #(\d+) ", lines[0]) if lines else None
        at = c["commit"]["committer"]["date"]
        if pull:
            merged.append({"title": (lines[1] if len(lines) > 1 else f"Pull request {pull[1]}")[:120], "at": at,
                           "url": f"https://github.com/jaydendh/Homelab/pull/{pull[1]}"})
        elif lines and not lines[0].startswith("Merge "):
            other.append({"title": lines[0][:120], "at": at, "url": f"https://github.com/jaydendh/Homelab/commit/{c['sha']}"})
    picked = merged[:4] if len(merged) >= 3 else merged + other[:4 - len(merged)]
    return sorted(picked, key=lambda c: c["at"], reverse=True)


def soonest(movie, now):
    dates = sorted(d for d in (movie.get(k) for k in ("digitalRelease", "physicalRelease", "inCinemas")) if d and d >= now)
    return dates[0] if dates else None


class Media:
    """What is playing, on its way and coming soon. Each of the three keys is optional."""

    def __init__(self, folder, sonarr=SONARR, radarr=RADARR, jellyfin=JELLYFIN):
        self.folder, self.sonarr, self.radarr, self.jellyfin = Path(folder), sonarr, radarr, jellyfin

    def key(self, name):
        try:
            return (self.folder / name).read_text(encoding="utf-8").strip()
        except OSError:
            return ""

    def read(self):
        out = {"keys": [], "failed": [], "playing": [], "loading": [], "soon": []}
        for name, read in (("jellyfin", self._playing), ("sonarr", self._shows), ("radarr", self._movies)):
            key = self.key(name)
            if not key:
                continue
            out["keys"].append(name)
            try:
                read(key, out)
            except Exception as err:  # one of the three must not hide the others
                log.warning("media, %s: %s", name, type(err).__name__)
                out["failed"].append(name)
        out["soon"] = sorted(out["soon"], key=lambda s: s["at"])[:4]
        out["loading"], out["playing"] = out["loading"][:3], out["playing"][:2]
        return out

    def _playing(self, key, out):
        for s in ask(f"{self.jellyfin}/Sessions", {"Authorization": f'MediaBrowser Token="{key}"'}):
            item = s.get("NowPlayingItem")
            if not item:
                continue
            total, at = item.get("RunTimeTicks") or 0, (s.get("PlayState") or {}).get("PositionTicks") or 0
            title = str(item.get("Name", ""))
            if item.get("SeriesName"):
                title = f'{item["SeriesName"]}, S{item.get("ParentIndexNumber", "?")} E{item.get("IndexNumber", "?")}'
            out["playing"].append({"title": title[:120], "percent": round(at / total * 100) if total else None,
                                   "minutes_left": round((total - at) / 6e8) if total else None})

    @staticmethod
    def _loading(record, title):
        size, left = record.get("size") or 0, record.get("sizeleft") or 0
        return {"title": title[:120], "percent": round((1 - left / size) * 100) if size else 0}

    def _span(self):
        now = datetime.now(timezone.utc)
        return urllib.parse.urlencode({"start": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                       "end": (now + timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%SZ")})

    def _shows(self, key, out):
        head = {"X-Api-Key": key}
        name = lambda e, series: f'{(series or {}).get("title", "?")}, S{e.get("seasonNumber", "?")} E{e.get("episodeNumber", "?")}'
        for e in ask(f"{self.sonarr}/api/v3/calendar?includeSeries=true&{self._span()}", head):
            if e.get("airDateUtc"):
                out["soon"].append({"title": name(e, e.get("series"))[:120], "at": e["airDateUtc"]})
        for q in ask(f"{self.sonarr}/api/v3/queue?pageSize=10&includeSeries=true&includeEpisode=true", head)["records"]:
            out["loading"].append(self._loading(q, name(q["episode"], q.get("series")) if q.get("episode") else str(q.get("title", "?"))))

    def _movies(self, key, out):
        head, now = {"X-Api-Key": key}, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        for m in ask(f"{self.radarr}/api/v3/calendar?{self._span()}", head):
            at = soonest(m, now)
            if at:
                out["soon"].append({"title": str(m.get("title", "?"))[:120], "at": at})
        for q in ask(f"{self.radarr}/api/v3/queue?pageSize=10&includeMovie=true", head)["records"]:
            out["loading"].append(self._loading(q, str((q.get("movie") or q).get("title", "?"))))


# ---------- agents ----------

WORDS = {"typing": "Editing a file", "reading": "Reading", "thinking": "Thinking", "working": "Working"}


class Agents:
    """Everybody who has an office: the agents in site.json, every agent a machine reports, and
    everybody who was at work in the last day. It remembers what they did after they leave."""

    def __init__(self, base, site, clock=time.time):
        self.base, self.clock, self.lock = base, clock, threading.Lock()
        self.known = {f'{a["machine"]}/{a["name"]}': a for a in site.get("agents", [])}
        self.hidden = set(site.get("hidden_agents", []))
        self.seen = {}      # key -> when they were last at work
        self.order = list(self.known)
        self.steps = {}     # key -> newest first
        self.last = None    # the last answer of the agent office
        self.at = 0.0

    def read(self):
        answer = ask(f"{self.base}/api/people", timeout=5)
        people, teams = answer["people"], answer["teams"]
        with self.lock:
            now = self.clock()
            for p in people:
                key = f'{p["machine"]}/{p["role"]}'
                if key in self.hidden:
                    continue
                self.seen[key] = now
                mine = {(s["at"], s["text"]): s for s in self.steps.get(key, [])}
                mine.update({(s["at"], s["text"]): {"at": s["at"], "text": s["text"]} for s in p["steps"]})
                self.steps[key] = sorted(mine.values(), key=lambda s: -s["at"])[:MAX_STEPS]
            self.seen = {k: t for k, t in self.seen.items() if now - t < AGENT_MEMORY}
            self.last, self.at = {"people": people, "teams": teams}, now
            here = [*self.known, *(f'{m}/{a["name"]}' for m, team in teams.items() for a in team), *self.seen]
            here = [k for k in dict.fromkeys(here) if k not in self.hidden][:MAX_AGENTS]
            # An office stays where it is: newcomers go to the end.
            self.order = [k for k in self.order if k in here] + [k for k in here if k not in self.order]
            self.steps = {k: s for k, s in self.steps.items() if k in here}
        return True

    def now(self):
        with self.lock:
            online = self.last is not None and self.clock() - self.at <= OFFICE_QUIET
            people = self.last["people"] if online else []
            teams = self.last["teams"] if self.last else {}
            return {"online": online, "at": self.at or None, "agents": [self._one(k, people, teams, online) for k in self.order]}

    def _one(self, key, people, teams, online):
        machine, name = key.split("/", 1)
        site = self.known.get(key, {})
        team = next((a for a in teams.get(machine, []) if a["name"] == name), {})
        mine = [p for p in people if p["machine"] == machine and p["role"] == name]
        kind = lambda p: "waiting" if p["state"] == "waiting" else "break" if p["state"] == "resting" else "working"
        rank = {"waiting": 2, "working": 1, "break": 0}
        person = max(mine, key=lambda p: (rank[kind(p)], p["since"]), default=None)
        steps = self.steps.get(key, [])
        reported = bool(team or steps or person)
        out = {"key": key, "title": site.get("title") or (f"Claude ({machine})" if name == "claude" else name),
               "job": site.get("job") or f"On {machine}", "about": team.get("about") or site.get("about") or "",
               "state": "break" if online and reported else "quiet", "doing": "", "task": "", "since": None, "with": None,
               "chats": len(mine), "steps": steps}
        if person:
            out.update(state=kind(person), since=person["since"], task=person["task"])
            if out["state"] != "break":
                out["doing"] = person["steps"][0]["text"] if person["steps"] else WORDS.get(person["state"], "Working")
            if person["parent"] and out["state"] != "break":
                boss = next((p for p in people if p["id"] == person["parent"]), None)
                boss_key = f'{boss["machine"]}/{boss["role"]}' if boss else None
                out["with"] = boss_key if boss_key in self.order and boss_key != key else None
        return out


# ---------- laptops ----------

class Screens:
    """What is on the agents' laptops: one line for each tool they used, newest last. The hook in
    images/agent-office sends them, and hides passwords and keys before it does. Only in memory."""

    FIELDS = {"machine": 32, "role": 40, "chat": 16, "id": 16, "phase": 6, "tool": 80, "note": 120, "line": 1500}

    def __init__(self, clock=time.time):
        self.clock, self.lines, self.lock = clock, {}, threading.Lock()

    def put(self, event):
        """Keeps one event. ValueError when it is not a valid one."""
        if not isinstance(event, dict) or set(event) != {*self.FIELDS, "at"}:
            raise ValueError("fields")
        if any(not isinstance(event[k], str) or len(event[k].encode("utf-16-le", "surrogatepass")) > 2 * n for k, n in self.FIELDS.items()):
            raise ValueError("a text")
        if event["phase"] not in ("start", "done", "failed") or not all(event[k] for k in ("machine", "role", "id", "tool")) or "/" in event["machine"]:
            raise ValueError("a value")
        if isinstance(event["at"], bool) or not isinstance(event["at"], int) or not 0 <= event["at"] < 10 ** 14:
            raise ValueError("at")
        key, over = f'{event["machine"]}/{event["role"]}', event["phase"] != "start"
        with self.lock:
            mine = self.lines.pop(key, [])
            self.lines[key] = mine  # the newest agent is last
            line = next((x for x in reversed(mine) if x["id"] == event["id"] and x["chat"] == event["chat"]), None)
            if line is None or (not over and line["start"] is not None and line["state"] != "running"):  # new, or the same again
                line = {"id": event["id"], "chat": event["chat"], "start": None, "end": None, "state": "running"}
                mine.append(line)
            line.update({k: event[k] for k in ("tool", "note", "line")})
            line["end" if over else "start"] = event["at"]
            if over:
                line["state"] = event["phase"]
            mine.sort(key=lambda x: x["start"] if x["start"] is not None else x["end"])
            del mine[:-MAX_LINES]
            while len(self.lines) > MAX_AGENTS:
                del self.lines[next(iter(self.lines))]

    def of(self, key):
        """The lines of one agent. One that never ended is not shown as running for ever."""
        now = self.clock() * 1000
        with self.lock:
            return [{k: v for k, v in x.items() if k not in ("id", "chat")} | ({"state": "lost"} if x["state"] == "running" and now - x["start"] > LINE_LOST else {})
                    for x in self.lines.get(key, []) if now - (x["end"] or x["start"]) < AGENT_MEMORY * 1000]


class Pass:
    """Is this the agents' token? This program has no copy of it, so it asks the agent office, which
    refuses a wrong token (401) before it looks at what was sent (nothing: 422)."""

    def __init__(self, base, clock=time.time):
        self.base, self.clock, self.known, self.lock = base, clock, {}, threading.Lock()

    def good(self, header):
        if not re.fullmatch(r"Bearer [\x21-\x7e]{1,300}", header or ""):
            return False
        mark, now = hashlib.sha256(header.encode()).digest(), self.clock()
        with self.lock:
            self.known = {k: v for k, v in self.known.items() if v[1] > now}
            if mark in self.known:
                return self.known[mark][0]
        request = urllib.request.Request(f"{self.base}/api/events", b"{}", {"Authorization": header, "Content-Type": "application/json"}, method="POST")
        try:
            with OPEN.open(request, timeout=3) as answer:
                status = answer.status
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
        if status not in (401, 422):
            raise OSError("the office does not say")
        with self.lock:
            if len(self.known) < 100:
                self.known[mark] = (status == 422, now + (600 if status == 422 else 30))
        return status == 422


# ---------- looks ----------

CHOICES = {
    "size": ("Slim", "Regular", "Broad"),
    "top": ("Sweater", "Shirt and tie", "Blazer", "Hoodie"),
    "cut": ("Short", "Long", "Bun", "Curly", "Bald"),
    "face": ("Plain", "Glasses", "Beard", "Freckles"),
    "hat": ("None", "Cap", "Beanie", "Headphones", "Bow"),
    "tool": ("Nothing", "Mug", "Folder", "Tablet", "Backpack"),
}
COLORS = ("coat", "legs", "skin", "hair", "hatc")


class Looks:
    """How I dressed and named somebody. Only in memory: each browser keeps a copy and gives it
    back after a restart, and the newest change wins. None means back to the default look."""

    def __init__(self, clock=time.time):
        self.clock, self.items, self.lock = clock, {}, threading.Lock()

    def put(self, change):
        """Keeps one change. ValueError when it is not a valid one."""
        if not isinstance(change, dict) or set(change) != {"key", "look", "at"}:
            raise ValueError("needs key, look and at")
        key, look, at = change["key"], change["look"], change["at"]
        if not isinstance(key, str) or not re.fullmatch(r"[^/\x00-\x1f]{1,32}/[^\x00-\x1f]{1,40}", key):
            raise ValueError("key")
        if isinstance(at, bool) or not isinstance(at, int) or at < 0:
            raise ValueError("at")
        if look is not None:
            if not isinstance(look, dict) or set(look) != {"name", *CHOICES, *COLORS}:
                raise ValueError("look")
            name = look["name"]
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 18 or not name.isprintable():
                raise ValueError("name")
            if any(look[k] not in options for k, options in CHOICES.items()):
                raise ValueError("choice")
            if any(not isinstance(look[k], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", look[k]) for k in COLORS):
                raise ValueError("color")
        at = min(at, int(self.clock() * 1000) + 60_000)  # a wrong clock can't win for ever
        with self.lock:
            old = self.items.get(key)
            if old and old["at"] >= at:
                return
            self.items.pop(key, None)
            self.items[key] = {"look": look, "at": at}
            while len(self.items) > MAX_LOOKS:
                del self.items[next(iter(self.items))]

    def all(self):
        with self.lock:
            return dict(self.items)


# ---------- all of it ----------

class Lab:
    def __init__(self, site, env=os.environ, clock=time.time):
        self.site, self.env, self.clock = site, env, clock
        self.links = env.get("LINKS") or "https://{}.lab.crimsonbadger.org"
        self.prometheus = Prometheus(env.get("PROMETHEUS_URL") or PROMETHEUS, site["machines"])
        self.deep = Deep(self.prometheus.base, site["machines"], clock)
        self.services = Services(site["groups"], env, clock)
        self.media = Media(env.get("MEDIA_KEYS") or "/secret/media", env.get("SONARR_URL") or SONARR,
                           env.get("RADARR_URL") or RADARR, env.get("JELLYFIN_URL") or JELLYFIN)
        self.agents = Agents(env.get("OFFICE_URL") or OFFICE, site, clock)
        self.looks, self.screens = Looks(clock), Screens(clock)
        self.door = Pass(self.agents.base, clock)
        self.setlist = Setlist(env.get("SETLIST_KEYS") or "/secret/setlist")
        self.security = Security(env.get("SECURITY_URL") or SECURITY)
        self.shelf = MediaTab(self.media, ask, picture, env.get("PROWLARR_URL") or PROWLARR, clock)
        ai = env.get("AI_URL") or AI
        self.updates = Updates(site.get("updates", []), ask, self.prometheus.query, {
            "open-webui": lambda: ask(f"{ai}/api/version", timeout=4)["version"],
            "jellyfin": lambda: ask(f"{self.media.jellyfin}/System/Info/Public", timeout=4)["Version"],
            "ollama": lambda: (self.local_ai() or {}).get("version"),
        }, env.get("GITHUB_API"), env.get("HUB_API"), clock)
        part = lambda name, read, every, keep: Part(name, read, every, keep, clock)
        self.parts = {p.name: p for p in (
            part("load", self.prometheus.load, 15, 120),
            part("cluster", self.prometheus.cluster, 15, 120),
            part("services", self.services.read, 30, 180),
            part("roadmap", lambda: read_roadmap(env.get("ROADMAP_URL") or ROADMAP), 60, 1800),
            part("week", self.setlist.read, 60, 1800),
            part("changes", lambda: read_changes(env.get("GITHUB_URL") or GITHUB), 900, 24 * 3600),
            part("media", self.media.read, 60, 300),
            part("updates", self.updates.read, 300, 3600),
            part("agents", self.agents.read, 3, 30),
        )}

    def start(self, stop):
        for p in self.parts.values():
            threading.Thread(target=p.run, args=(stop,), daemon=True, name=p.name).start()

    def link(self, service):
        if "url" in service:
            return service["url"]
        if "address" in service:
            url = self.env.get(service["address"], "")
            return url if re.match(r"https?://", url) else ""
        if "host" in service and not (service.get("lab_only") and ".lab." not in self.links):
            return self.links.replace("{}", service["host"])
        return ""

    def status(self):
        get = lambda name: self.parts[name].now()
        up, cluster, load = get("services") or {}, get("cluster"), get("load") or {}
        claude = cluster.get("claude") if cluster else None

        def state(s):
            if s.get("pod"):  # the Claude pod serves no page: ready is all that can be seen
                return {"up": None if claude is None else claude > 0, "since": None}
            return up.get(s["id"], {"up": None, "since": None})
        return {
            "now": self.clock(),
            "machines": [{k: m[k] for k in ("id", "place", "name", "role")} | {"load": load.get(m["id"]) or None} for m in self.site["machines"]],
            "cluster": cluster,
            "groups": [{"name": g["name"], "services": [
                {"id": s["id"], "name": s["name"], "about": s["about"], "url": self.link(s),
                 "checked": bool(s.get("pod") or s.get("check") or self.env.get(s.get("address", ""), "")), **state(s)}
                for s in g["services"]]} for g in self.site["groups"]],
            "roadmap": get("roadmap"), "changes": get("changes"), "media": get("media"),
            "week": get("week"), "week_ready": self.setlist.ready(),
        }

    def local_ai(self):
        """What the security hub knows about the local AI: it has the key. None when it is away."""
        def work():
            try:
                return ask(f"{self.security.base}/ai", timeout=12)
            except (OSError, ValueError, http.client.HTTPException):
                return {}
        return self.deep.shared("ai", 10, work) or None

    def tab(self, what):
        """The Media, Updates and AI tabs. None when nobody knows what is asked."""
        if what == "media":
            return self.deep.shared("media", 20, self.shelf.read)
        if what == "updates":
            return self.parts["updates"].now() or {"apps": None}
        if what == "ai":
            def card():
                try:
                    return gpu(self.deep) or {}
                except (OSError, ValueError, KeyError, http.client.HTTPException):
                    return {}
            return {"now": self.clock(), "local": self.local_ai(), "gpu": self.deep.shared("gpu now", 10, card) or None}
        return None

    def building(self, query):
        """The tasks behind one building of the city, or None when there is no such part (any more)."""
        area, name, n = query.get("area", ""), query.get("name", ""), query.get("n", "0")
        if not re.fullmatch(r"[0-9]{1,3}", n):
            return None
        if self.setlist.ready():
            try:
                return {"tasks": self.setlist.building(area, name, int(n))}
            except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
                pass  # away, or older than this: then the list is only to look at, up to 10 minutes old and without ids
        same = self.deep.shared("tasks", 30, lambda: read_tasks(self.env.get("ROADMAP_URL") or ROADMAP)).get((area, name), [])
        return {"tasks": same[int(n)]} if int(n) < len(same) else None

    def graphs(self, what, query):
        """An answer for the Dashboard, or None when nobody knows what is asked."""
        name = query.get("range", "1h")
        if name not in RANGES:
            return None
        if what == "cluster":
            return self.deep.cluster(name)
        if what == "pods":
            return self.deep.pods()
        if what == "gpu":
            return gpu_graphs(self.deep, name, times)
        if what == "machine" and query.get("id") in self.deep.machines:
            return self.deep.machine(query["id"], name)
        if what == "pod":
            return self.deep.pod(query.get("namespace", ""), query.get("pod", ""), name)
        return None

    def office(self):
        return {**self.agents.now(), "looks": self.looks.all(), "now": self.clock() * 1000}


class Files:
    """The page's files, read again when they change, with a compressed copy."""

    def __init__(self, folders):
        self.folders, self.cache, self.lock = folders, {}, threading.Lock()

    def get(self, route):
        folder, name, kind = FILES[route]
        path = Path(self.folders[folder]) / name
        info = path.stat()
        stamp = (info.st_mtime_ns, info.st_size, info.st_ino)
        with self.lock:
            hit = self.cache.get(route)
            if not hit or hit[0] != stamp:
                body = path.read_bytes()
                small = None if name.endswith((".woff2", ".webp")) else gzip.compress(body, 6, mtime=0)
                hit = self.cache[route] = (stamp, body, small, '"' + hashlib.sha256(body).hexdigest()[:20] + '"', kind)
            return hit[1:]


def handler(lab, files):
    class Handler(BaseHTTPRequestHandler):
        server_version, sys_version, protocol_version, timeout = "homepage", "", "HTTP/1.1", 30

        def log_message(self, *args):
            pass

        def send(self, status, body=b"", kind="text/plain; charset=utf-8", **more):
            self.send_response(status)
            for k, v in HEADERS.items():
                self.send_header(k, v)
            for k, v in more.items():
                self.send_header(k.replace("_", "-"), v)
            if status not in (204, 304):
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD" and status not in (204, 304):
                self.wfile.write(body)

        def json(self, value):
            body = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
            more = {"Cache_Control": "no-store", "Vary": "Accept-Encoding"}
            if len(body) > 1000 and "gzip" in self.headers.get("Accept-Encoding", ""):
                body, more["Content_Encoding"] = gzip.compress(body, 5), "gzip"
            self.send(200, body, "application/json", **more)

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/healthz":
                return self.send(200, b"ok")
            if path == "/api/status":
                return self.json(lab.status())
            if path == "/api/agents":
                return self.json(lab.office())
            if path == "/api/screen":
                key = dict(urllib.parse.parse_qsl(query)).get("key", "")
                return self.json({"now": lab.clock() * 1000, "lines": lab.screens.of(key)})
            if path.startswith("/api/security/"):
                return self.security("GET", query)
            if path.startswith("/api/tabs/"):
                found = lab.tab(path.removeprefix("/api/tabs/"))
                return self.send(404, b"not found") if found is None else self.json(found)
            if path.startswith("/api/poster/"):
                try:
                    found = lab.shelf.poster(path.removeprefix("/api/poster/"))
                except (OSError, ValueError, http.client.HTTPException):
                    found = None
                return self.send(404, b"not found") if found is None else self.send(200, found[1], found[0], Cache_Control="private, max-age=86400")
            if path == "/api/building":
                try:
                    found = lab.building(dict(urllib.parse.parse_qsl(query)))
                except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
                    return self.send(503, b"the roadmap can't be read")
                return self.send(404, b"not found") if found is None else self.json(found)
            if path.startswith("/api/graphs/"):
                try:
                    found = lab.graphs(path.removeprefix("/api/graphs/"), dict(urllib.parse.parse_qsl(query)))
                except (OSError, ValueError, KeyError, http.client.HTTPException):
                    return self.send(503, b"Prometheus does not answer")
                return self.send(404, b"not found") if found is None else self.json(found)
            if path not in FILES:
                return self.send(404, b"not found")
            try:
                body, small, tag, kind = files.get(path)
            except OSError:
                return self.send(503, b"the file is missing")
            more = {"ETag": tag, "Cache_Control": "no-cache", "Vary": "Accept-Encoding"}
            if self.headers.get("If-None-Match") == tag:
                return self.send(304, **more)
            if small and "gzip" in self.headers.get("Accept-Encoding", ""):
                body, more["Content_Encoding"] = small, "gzip"
            self.send(200, body, kind, **more)

        do_HEAD = do_GET

        def security(self, method, query="", body=None):
            what = self.path.partition("?")[0].removeprefix("/api/security/")
            if what not in getattr(lab.security, method):
                return self.send(404, b"not found", Connection="close")
            try:
                status, answer, cookie = lab.security.pass_on(method, what, query, body, self.headers)
            except (OSError, ValueError, http.client.HTTPException):
                return self.send(503, b"the security hub does not answer", Connection="close")
            self.send(status, answer, "application/json", Cache_Control="no-store", Connection="close", **({"Set_Cookie": cookie} if cookie else {}))

        def week(self):
            """A click in the small Setlist. The page has no login, so Setlist's key is what limits it."""
            if not (self.headers.get("Host") or "").partition(":")[0].endswith(OWN_NAMES):
                return self.send(403, b"not this page", Connection="close")  # another website with this address behind its name
            if self.headers.get("Content-Type", "").partition(";")[0].strip().lower() != "application/json":
                return self.send(415, b"JSON only", Connection="close")
            size = self.headers.get("Content-Length", "")
            if not size.isdecimal() or int(size) > LOOK_LIMIT:
                return self.send(413, b"too large", Connection="close")
            try:
                week = lab.setlist.change(json.loads(self.rfile.read(int(size))))
            except urllib.error.HTTPError as err:
                err.close()
                return self.send(409 if err.code == 409 else 502, b"Setlist did not do it", Connection="close")
            except (ValueError, RecursionError, KeyError, TypeError):
                return self.send(422, b"not a change", Connection="close")
            except (OSError, http.client.HTTPException):
                return self.send(503, b"Setlist does not answer", Connection="close")
            lab.parts["week"].put({**week, "change": None})
            self.json(week)

        def take(self, limit, keep, word):
            """Reads a JSON body and gives it to `keep`, which refuses it with a ValueError."""
            # Another website can't send this type without a permission this server never gives.
            if self.headers.get("Content-Type", "").partition(";")[0].strip().lower() != "application/json":
                return self.send(415, b"JSON only", Connection="close")
            size = self.headers.get("Content-Length", "")
            if not size.isdecimal():
                return self.send(411, b"needs a length", Connection="close")
            if int(size) > limit:
                return self.send(413, b"too large", Connection="close")
            try:
                keep(json.loads(self.rfile.read(int(size))))
            except (ValueError, RecursionError):
                return self.send(422, word, Connection="close")
            self.send(204, Connection="close")

        def do_PUT(self):
            self.close_connection = True  # an unread body must not be taken for the next request
            if self.path != "/api/look":
                return self.send(404, b"not found", Connection="close")
            self.take(LOOK_LIMIT, lab.looks.put, b"not a look")

        def do_POST(self):
            self.close_connection = True
            if self.path.startswith("/api/security/"):
                size, report = self.headers.get("Content-Length", ""), self.path == "/api/security/report"
                if not size.isdecimal() or int(size) > (REPORT_LIMIT if report else SCREEN_LIMIT):
                    return self.send(413, b"too large", Connection="close")
                with lab.security.few:
                    return self.security("POST", body=self.rfile.read(int(size)))
            if self.path == "/api/week":
                return self.week()
            if self.path != "/api/screen":
                return self.send(404, b"not found", Connection="close")
            try:
                good = lab.door.good(self.headers.get("Authorization"))
            except (OSError, http.client.HTTPException):
                return self.send(503, b"the agent office does not answer", Connection="close")
            if not good:
                return self.send(401, b"wrong token", Connection="close")
            self.take(SCREEN_LIMIT, lab.screens.put, b"not a line")

    return Handler


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), (ConnectionError, TimeoutError)):
            log.warning("a request failed: %s", type(sys.exception()).__name__)


def main():
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stdout)
    here = Path(__file__).resolve().parent
    lab = Lab(json.loads(Path(os.environ.get("SITE_FILE") or here / "site.json").read_text(encoding="utf-8")))
    files = Files({"page": os.environ.get("PAGE_DIR") or here / "page", "vendor": os.environ.get("VENDOR_DIR") or here / "vendor", "scenes": os.environ.get("SCENES_DIR") or here / "scenes", "city": os.environ.get("CITY_DIR") or here / "city"})
    server = Server(("", int(os.environ.get("PORT") or 8080)), handler(lab, files))
    stop = threading.Event()

    def end(*_):  # process 1 ignores the signal unless it handles it
        stop.set()
        threading.Thread(target=server.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)
    lab.start(stop)
    log.info("ready on port %s", server.server_address[1])
    server.serve_forever(poll_interval=0.2)


if __name__ == "__main__":
    main()
