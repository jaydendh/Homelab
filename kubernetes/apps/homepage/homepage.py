"""My homepage: asks the lab how it is doing, and serves the page with the answers.

Only the standard library. Each part of the lab is asked by its own thread, so a service that
hangs or fails never holds up the others. The browser only ever talks to this program.
"""

import gzip
import hashlib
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

log = logging.getLogger("homepage")

PROMETHEUS = "http://monitoring-kube-prometheus-prometheus.monitoring.svc.cluster.local:9090"
OFFICE = "http://agent-office.agent-office.svc.cluster.local"
ROADMAP = "http://roadmap-progress.roadmap-progress.svc.cluster.local"
GITHUB = "https://api.github.com/repos/jaydendh/Homelab"
SONARR = "http://sonarr.media.svc.cluster.local:8989"
RADARR = "http://radarr.media.svc.cluster.local:7878"
JELLYFIN = "http://jellyfin.jellyfin.svc.cluster.local"

ANSWER_LIMIT = 8 * 1024 * 1024
LOOK_LIMIT = 1024
MAX_LOOKS = 200
MAX_AGENTS = 40
MAX_STEPS = 12
AGENT_MEMORY = 24 * 3600      # how long somebody who left keeps the office
OFFICE_QUIET = 30             # seconds without an answer before the office counts as offline
RANGES = (1, 24, 168)
POINTS = 60

# The page's files. Nothing else is ever opened, and no part of a request is used as a path.
FILES = {
    "/": ("page", "index.html", "text/html; charset=utf-8"),
    **{f"/page/{n}": ("page", n, "text/css; charset=utf-8" if n.endswith(".css") else "text/javascript; charset=utf-8")
       for n in ("home.css", "home.js", "dom.js", "office.js", "crowd.js", "plan.js", "looks.js", "scene.js", "people.js", "blood.js")},
    **{f"/vendor/{n}": ("vendor", n, "text/javascript; charset=utf-8")
       for n in ("three.js", "BufferGeometryUtils.js", "RoundedBoxGeometry.js", "RoomEnvironment.js")},
    "/vendor/urbanist.woff2": ("vendor", "urbanist.woff2", "font/woff2"),
    "/vendor/LICENSES.txt": ("vendor", "LICENSES.txt", "text/plain; charset=utf-8"),
}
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


def ask(url, headers=None, timeout=8):
    """The JSON behind an address. Raises OSError or ValueError."""
    request = urllib.request.Request(url, headers={"User-Agent": "homepage", "Accept": "application/json", **(headers or {})})
    with OPEN.open(request, timeout=timeout) as answer:
        body = answer.read(ANSWER_LIMIT + 1)
    if len(body) > ANSWER_LIMIT:
        raise ValueError("answer too large")
    return json.loads(body)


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

    def history(self, hours, now=None):
        """The processor's load over the last hours, as POINTS + 1 values for each machine."""
        end, step = int(now or time.time()), hours * 3600 // POINTS
        out = {}
        for label, q in self.both(CPU, window=f"{max(300, step)}s"):
            ends = {"query": q, "start": end - hours * 3600, "end": end, "step": step}
            for row in ask(f"{self.base}/api/v1/query_range?{urllib.parse.urlencode(ends)}", timeout=20)["data"]["result"]:
                machine = self.machine_of(label, row["metric"])
                if machine:
                    line = [None] * (POINTS + 1)
                    for at, value in row["values"]:
                        k = round((at - (end - hours * 3600)) / step)
                        if 0 <= k <= POINTS:
                            line[k] = percent(value)
                    out[machine] = line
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
            "weeks": [{"start": str(w["start"]), "finished": int(w["finished"])} for w in data["weeks"]][-12:]}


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
        self.links = env.get("LINKS") or "http://{}.home.lan"
        self.prometheus = Prometheus(env.get("PROMETHEUS_URL") or PROMETHEUS, site["machines"])
        self.services = Services(site["groups"], env, clock)
        self.media = Media(env.get("MEDIA_KEYS") or "/secret/media", env.get("SONARR_URL") or SONARR,
                           env.get("RADARR_URL") or RADARR, env.get("JELLYFIN_URL") or JELLYFIN)
        self.agents = Agents(env.get("OFFICE_URL") or OFFICE, site, clock)
        self.looks = Looks(clock)
        part = lambda name, read, every, keep: Part(name, read, every, keep, clock)
        self.parts = {p.name: p for p in (
            part("load", self.prometheus.load, 15, 120),
            part("cluster", self.prometheus.cluster, 15, 120),
            part("services", self.services.read, 30, 180),
            part("roadmap", lambda: read_roadmap(env.get("ROADMAP_URL") or ROADMAP), 60, 1800),
            part("changes", lambda: read_changes(env.get("GITHUB_URL") or GITHUB), 900, 24 * 3600),
            part("media", self.media.read, 60, 300),
            part("agents", self.agents.read, 3, 30),
            *(part(f"history {h}", lambda h=h: self.prometheus.history(h), 60 if h == 1 else 300, 1800) for h in RANGES),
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
        }

    def load(self, hours):
        part = self.parts[f"history {hours}"]
        return {"hours": hours, "at": part.at or None, "machines": part.now()}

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
                small = None if name.endswith(".woff2") else gzip.compress(body, 6, mtime=0)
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
            if path == "/api/load":
                hours = urllib.parse.parse_qs(query).get("hours", ["24"])[0]
                if hours not in map(str, RANGES):
                    return self.send(400, b"hours: 1, 24 or 168")
                return self.json(lab.load(int(hours)))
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

        def do_PUT(self):
            self.close_connection = True  # an unread body must not be taken for the next request
            if self.path != "/api/look":
                return self.send(404, b"not found", Connection="close")
            # Another website can't send this type without a permission this server never gives.
            if self.headers.get("Content-Type", "").partition(";")[0].strip().lower() != "application/json":
                return self.send(415, b"JSON only", Connection="close")
            size = self.headers.get("Content-Length", "")
            if not size.isdecimal():
                return self.send(411, b"needs a length", Connection="close")
            if int(size) > LOOK_LIMIT:
                return self.send(413, b"too large", Connection="close")
            try:
                lab.looks.put(json.loads(self.rfile.read(int(size))))
            except (ValueError, RecursionError):
                return self.send(422, b"not a look", Connection="close")
            self.send(204, Connection="close")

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
    files = Files({"page": os.environ.get("PAGE_DIR") or here / "page", "vendor": os.environ.get("VENDOR_DIR") or here / "vendor"})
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
