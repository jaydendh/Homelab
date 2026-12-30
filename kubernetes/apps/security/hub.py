"""The security hub: runs the checks on a schedule, lets the agents look at the results, tells me on
Discord, and answers the Security tab of my homepage.

Only the standard library, plus the program Trivy. It reads the lab and never changes it."""

import hashlib
import hmac
import json
import logging
import os
import queue
import re
import secrets
import signal
import sys
import threading
import time
import urllib.request
from collections import deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import checks
import soc
from store import SEVERITIES, STATES, Store
from team import AGENTS, Away, Model, Office, Team

log = logging.getLogger("security")

DAY = 86400
SIGNED_IN = 30 * DAY
REPORT_LIMIT = 6 << 20
BODY_LIMIT = 8 << 10
QUESTION_LIMIT = 2000
OFFICE = "http://agent-office.agent-office.svc.cluster.local"
HOMEPAGE = "http://homepage.homepage.svc.cluster.local"
AI = "http://ai.ai.svc.cluster.local"


def secret(folder, name):
    """Read again every time, so a new or changed Secret needs no restart."""
    try:
        return (folder / name).read_text().strip()
    except OSError:
        return ""


class Hub:
    def __init__(self, env=os.environ, clock=time.time, store=None, trivy=None, cluster=None, model=None, office=None, send=None):
        self.clock, self.secrets = clock, Path(env.get("SECRETS") or "/secret")
        self.store = store or Store(env.get("DATABASE") or "/data/security.db", clock)
        self.trivy = trivy or checks.Trivy(env.get("TRIVY") or "trivy", env.get("TRIVY_CACHE") or "/data/trivy", env.get("SCRATCH") or "/tmp")
        self.cluster = cluster or checks.Cluster()
        self.office_url = env.get("OFFICE_URL") or OFFICE
        self.model = model or Model(env.get("AI_URL") or AI, self.secrets / "keys/ai-key", env.get("AI_MODEL") or "gemma4:26b")
        self.team = Team(self.store, self.model, office or Office(self.office_url, env.get("HOMEPAGE_URL") or HOMEPAGE, self.secrets / "office/OFFICE_TOKEN"))
        self.model.noted = self.store.asked
        self.about = {"at": 0, "value": {}}
        self.discord = soc.Discord(self.secrets / "discord", self.store, env.get("PAGE") or "", send)
        self.sites = [s for s in (env.get("SITES") or "").split(",") if s]
        self.hosts = [h.split(":")[0] for h in (env.get("HOSTS") or "").split(",") if h]
        self.public = {h.split(":")[0] for h in (env.get("HOSTS") or "").split(",") if h.endswith(":public")}
        self.report_at = env.get("REPORT_AT") or "08:00"
        self.jobs, self.queued, self.running = queue.PriorityQueue(), set(), {}
        self.lock, self.n, self.tries = threading.Lock(), 0, deque()
        self.few = threading.Lock()
        self.waiting = {}   # agents of other teams that wait for me -> since when, or None when told
        self.key = self.store.get("key") or secrets.token_hex(32)
        self.store.set("key", self.key)

    # ---- jobs: one heavy scan at a time, one question to the AI at a time ----

    def plan(self, name, work, rank=5):
        with self.lock:
            if name in self.queued:
                return False
            self.queued.add(name)
            self.n += 1
            self.jobs.put((rank, self.n, name, work))
            return True

    def worker(self, stop):
        while not stop.is_set():
            try:
                _, _, name, work = self.jobs.get(timeout=1)
            except queue.Empty:
                continue
            with self.lock:
                self.queued.discard(name)
            self.running["scan"] = name
            self.attempt(name, work)
            self.running.pop("scan", None)

    def attempt(self, name, work):
        """A check that fails says so in the hub. It never looks like "nothing found"."""
        try:
            work()
            self.store.set(f"ran {name}", {"at": self.clock(), "ok": True, "error": ""})
        except Exception as err:
            log.warning("%s: %s", name, type(err).__name__)
            before = self.store.get(f"ran {name}", {})
            self.store.set(f"ran {name}", {"at": before.get("at"), "ok": False, "tried": self.clock(), "error": str(err)[:200] if isinstance(err, Away) or str(err).startswith("trivy: ") else type(err).__name__})

    def due(self, name, every, retry=900):
        ran = self.store.get(f"ran {name}", {})
        last = ran.get("at") or 0
        return self.clock() - last >= every and self.clock() - (ran.get("tried") or 0) >= retry

    # ---- the checks ----

    def raise_alarms(self, alarms, quiet=6 * 3600):
        for a in alarms:
            key = self.store.alert(a["key"], a["severity"], a["target"], a["title"], a["text"], a["evidence"], quiet)
            if key and a["severity"] in ("critical", "high"):  # my rule: the phone only for high and critical
                if self.discord.tell("alerts", "Watch", f'{a["severity"].capitalize()}: {a["title"]}', a["text"], a["severity"]):
                    self.store.run("UPDATE alerts SET told = 1 WHERE id = ?", key)

    def tell_findings(self, fresh):
        """New findings that can't wait for the daily report: critical ones."""
        for key in fresh:
            f = self.store.finding(key)
            if f and f["severity"] == "critical" and f["state"] == "open":
                self.discord.tell("findings", AGENTS["patch"]["name"], f["title"], f'{f["why"]} {f["fix"]}', "critical")

    def check_cluster(self):
        k = self.cluster.read()
        now = checks.cluster_facts(k)
        for topic, body in now.items():
            self.store.learn(topic, body)
        self.raise_alarms(soc.in_cluster(self.store.get("cluster"), now))
        self.store.set("cluster", now)
        self.tell_findings(self.store.found("cluster", checks.cluster_findings(k)))
        found = checks.images(k)
        self.store.drop_scopes("image ", {f"image {i}" for i in found})
        self.store.set("images", {i: [exact, who] for i, (exact, who) in found.items()})
        done = self.store.get("scanned", {})
        for i, (exact, _) in found.items():
            if done.get(i, {}).get("exact") != exact:  # new here: do not wait for the night
                self.plan(f"image {i}", lambda i=i: self.check_image(i), 4)
        self.team.recheck()

    def check_image(self, image):
        place = self.store.get("images", {}).get(image)
        if not place:
            return
        exact, who = place
        done = self.store.get("scanned", {})
        try:
            holes = self.trivy.image(exact)
        except Exception as err:
            self.store.set("scanned", done | {image: {"exact": exact, "at": self.clock(), "ok": False, "error": str(err)[:200]}})
            raise
        self.tell_findings(self.store.found(f"image {image}", checks.image_findings(image, holes, who)))
        done = {i: d for i, d in self.store.get("scanned", {}).items() if i in self.store.get("images", {})}
        self.store.set("scanned", done | {image: {"exact": exact, "at": self.clock(), "ok": True, "holes": len(holes)}})

    def check_doors(self):
        targets = checks.read_targets(secret(self.secrets / "keys", "targets"))
        found = checks.knock(targets)
        self.store.learn("network/open-ports", "\n".join(f'{n}: {", ".join(map(str, p)) or "nothing open"}' for n, p in found.items()) or "No addresses are set up to look at.")
        self.raise_alarms(soc.on_network(self.store.get("doors"), found))
        self.store.set("doors", found)
        self.tell_findings(self.store.found("network", checks.door_findings(targets, found) + checks.certificate_findings(self.sites)))

    def renew_lists(self):
        self.trivy.update()
        try:
            self.trivy.load_exploited()
        except (OSError, ValueError, KeyError):
            log.warning("the list of exploited holes did not load")

    def take_report(self, name, body):
        """A report of a machine's collector. Its token only lets it speak for itself."""
        parts = checks.unpack(body)
        now, before = checks.machine(parts), self.store.get(f"host {name}")
        known = self.store.get(f"logins {name}", [])
        self.store.forget(f"host/{name}/")
        for topic, text in checks.machine_facts(name, now).items():
            self.store.learn(topic, text)
        public = name in self.public
        self.raise_alarms(soc.on_machine(name, before, now, known, public))
        self.store.set(f"host {name}", now)
        self.store.set(f"logins {name}", [*known, *(x for x in now["logins"] if x not in known)][-500:])
        self.store.set(f"heard {name}", self.clock())
        self.tell_findings(self.store.found(f"host {name}", checks.machine_findings(name, now, public)))
        if "packages" in parts:
            mark = hashlib.sha256(parts["os-release"] + parts["packages"]).hexdigest()
            if self.store.get(f"packages {name}") != mark or self.due(f"machine {name}", DAY):
                self.plan(f"machine {name}", lambda: self.check_machine(name, parts["os-release"], parts["packages"], mark), 3)

    def check_machine(self, name, release, packages, mark):
        holes = self.trivy.machine(release, packages)
        self.tell_findings(self.store.found(f"software {name}", checks.holes_finding(
            holes, "holes", "host", name, name, "Run apt update and apt upgrade on it. The list shows the first fixed versions.", "No fix is out yet for these. They come with the normal updates.")))
        self.store.set(f"packages {name}", mark)

    def check_silence(self):
        for name in self.hosts:
            heard = self.store.get(f"heard {name}")
            if heard and self.clock() - heard > soc.SILENT:
                self.raise_alarms([soc.alarm(f"silent {name}", "medium", name, f"{name} stopped sending reports", "It may be off, or somebody turned the collector off.")], DAY)

    def check_agents(self):
        """My other agents: tells me when one waits for me for two minutes."""
        with urllib.request.urlopen(f"{self.office_url}/api/people", timeout=5) as answer:
            people = json.loads(answer.read(4 << 20))["people"]
        now = {f'{p["machine"]}/{p["role"]}': p for p in people if p["state"] == "waiting" and p["machine"] != "security"}
        for key in [k for k in self.waiting if k not in now]:
            del self.waiting[key]
        for key, p in now.items():
            since = self.waiting.setdefault(key, self.clock())
            if since is not None and self.clock() - since >= 120:
                self.waiting[key] = None
                machine, role = key.split("/", 1)
                self.discord.tell("agents", f"Claude ({machine})" if role == "claude" else role, "I am waiting for you", p.get("task") or "I need an answer before I can go on.")

    # ---- the agents ----

    def numbers(self):
        found = self.store.findings()
        n = {s: sum(f["severity"] == s and f["state"] != "accepted" for f in found) for s in SEVERITIES}
        day = [a for a in self.store.alerts(500) if a["last"] > self.clock() - DAY]
        return {"open findings": n, "new findings since yesterday": sum(f["first"] > self.clock() - DAY for f in found), "alerts since yesterday": len(day), "of those high or critical": sum(a["severity"] in ("critical", "high") for a in day)}

    def look_at_alerts(self):
        looked = self.team.triage()
        for a in self.store.alerts():
            if a["id"] in looked and a["told"]:
                word = {"real": "I think this is real", "harmless": "I think this is harmless", "unsure": "I am not sure about this"}[a["verdict"]]
                self.discord.tell("alerts", "Watch", f'{word}: {a["title"]}', a["opinion"], a["severity"] if a["verdict"] == "real" else "low")

    def send_daily(self):
        n = self.numbers()
        try:
            text = self.team.daily(json.dumps(n))
        except Away as err:
            text = f"The local AI could not write today's report. {err}"
        self.store.set("daily", {"at": self.clock(), "text": text})
        self.store.set("said herald", {"at": self.clock(), "text": text[:900], "steps": 0})
        urgent = [f["title"] for f in self.store.findings() if f["severity"] in ("critical", "high") and f["state"] == "open"][:5]
        count = n["open findings"]
        self.discord.tell("daily", "Herald", "Daily security report", text, "", [
            ("Open findings", ", ".join(f"{count[s]} {s}" for s in SEVERITIES if count[s]) or "None"),
            ("Alerts since yesterday", str(n["alerts since yesterday"])), *([("Look at these first", "\n".join(urgent))] if urgent else [])])

    def thinker(self, stop):
        """The agents' own loop, apart from the scans, because both can take minutes."""
        while not stop.wait(60 if self.model.problem else 5):  # no hurry while the AI is away
            if secret(self.secrets / "keys", "ai-key"):
                self.attempt("triage", self.look_at_alerts)
                for a in ("patch", "warden", "gatekeeper", "hunter") if not self.model.problem else ():
                    if self.store.topics() and (self.due(f"hunt {a}", DAY, 3600) and (self.night() or not self.store.get(f"ran hunt {a}", {}).get("at")) or self.store.get(f"asked {a}")):
                        self.store.set(f"asked {a}", False)
                        self.attempt(f"hunt {a}", lambda a=a: self.team.hunt(a))
            today = time.strftime("%Y-%m-%d", time.localtime(self.clock()))
            if self.store.fact("cluster/pods") is not None and time.strftime("%H:%M", time.localtime(self.clock())) >= self.report_at and self.store.get("reported") != today:
                self.store.set("reported", today)
                self.attempt("daily report", self.send_daily)

    def night(self):
        return 2 <= time.localtime(self.clock()).tm_hour < 7  # nobody watches a film then: the graphics card is free

    # ---- the clockwork ----

    def tick(self):
        """Once every few seconds: plans what is due. Nothing here takes long."""
        if self.due("lists", DAY):
            self.plan("lists", self.renew_lists, 1)
        if self.due("cluster", 120, 120):
            self.plan("cluster", self.check_cluster, 2)
        if self.due("network", 6 * 3600):
            self.plan("network", self.check_doors, 3)
        for i, d in self.store.get("scanned", {}).items():
            if self.clock() - d["at"] > (DAY if d["ok"] else 4 * 3600):
                self.plan(f"image {i}", lambda i=i: self.check_image(i), 6)

    def start(self, stop):
        def every(seconds, *works):
            while not stop.wait(seconds):
                for name, work in works:
                    self.attempt(name, work)
        for work in (lambda: self.worker(stop), lambda: self.thinker(stop), lambda: every(3, ("clock", self.tick), ("discord", self.discord.deliver)),
                     lambda: every(30, ("silence", self.check_silence), ("office", self.check_agents)), lambda: every(300, ("team", self.team.office.team))):
            threading.Thread(target=work, daemon=True).start()

    # ---- signing in ----

    def ticket(self):
        end = str(int(self.clock()) + SIGNED_IN)
        return f"{end}.{self.sign(end)}"

    def sign(self, text):
        # The password is part of it, so a new password signs everybody out.
        return hmac.new(self.key.encode(), f'{text}\n{secret(self.secrets / "keys", "password")}'.encode(), "sha256").hexdigest()

    def signed_in(self, cookie):
        try:
            value = SimpleCookie(cookie or "")["security"].value
        except (KeyError, CookieError):
            return False
        end, _, mark = value.partition(".")
        return bool(secret(self.secrets / "keys", "password")) and end.isdecimal() and hmac.compare_digest(mark.encode(), self.sign(end).encode()) and int(end) > self.clock()

    def sign_in(self, word):
        """"ok", "wrong", "wait" after ten wrong tries in 15 minutes, or "unset"."""
        real = secret(self.secrets / "keys", "password")
        if len(real) < 10:
            return "unset"
        with self.lock:
            while self.tries and self.clock() - self.tries[0] > 900:
                self.tries.popleft()
            if len(self.tries) >= 10:
                return "wait"
            if hmac.compare_digest(hashlib.sha256(str(word).encode()).digest(), hashlib.sha256(real.encode()).digest()):
                return "ok"
            self.tries.append(self.clock())
            return "wrong"

    def host_of(self, header):
        """Whose token is this? Each machine has its own, in the Secret `security-hosts`."""
        token = (header or "").removeprefix("Bearer ").encode()
        for name in self.hosts:
            real = secret(self.secrets / "hosts", name).encode()
            if len(real) >= 24 and hmac.compare_digest(real, token):
                return name
        return None

    # ---- what the page shows ----

    def state(self):
        ran = lambda name: self.store.get(f"ran {name}", {})
        scanned, images = self.store.get("scanned", {}), self.store.get("images", {})
        cover = [{"name": "k3s cluster", "kind": "Settings and rights", "at": ran("cluster").get("at"), "ok": ran("cluster").get("ok"), "error": ran("cluster").get("error", "")},
                 {"name": "Container images", "kind": f"{sum(d['ok'] for d in scanned.values())} of {len(images)} checked", "at": max((d["at"] for d in scanned.values() if d["ok"]), default=None),
                  "ok": all(d["ok"] for d in scanned.values()) if scanned else None, "error": next((f"{i}: {d['error']}" for i, d in scanned.items() if not d["ok"]), "")},
                 {"name": "Open ports and certificates", "kind": "" if secret(self.secrets / "keys", "targets") else "No machines listed yet, only certificates", "at": ran("network").get("at"), "ok": ran("network").get("ok"), "error": ran("network").get("error", "")}]
        for name in self.hosts:
            heard = self.store.get(f"heard {name}")
            holes = ran(f"machine {name}")
            cover.append({"name": name, "kind": "Software, sign-ins, ports" if heard else "The collector is not installed yet", "at": heard, "ok": None if not heard else self.clock() - heard < soc.SILENT and holes.get("ok") is not False, "error": holes.get("error", "")})
        findings = [{k: f[k] for k in ("id", "source", "target", "title", "severity", "why", "fix", "count", "exploited", "first", "last", "state", "note", "opinion", "by")} for f in self.store.findings(gone=True)]
        return {
            "now": self.clock(), "findings": findings, "alerts": self.store.alerts(), "cover": cover,
            "agents": [{"id": k, "team": a["team"], "name": a["name"], "job": a["job"], "doing": self.team.busy.get(k, ""), "said": self.store.get(f"said {k}")} for k, a in AGENTS.items()],
            "scanning": self.running.get("scan", ""), "queue": len(self.queued),
            "ai": {"model": self.model.name, "ready": bool(secret(self.secrets / "keys", "ai-key")) and not self.model.problem, "problem": self.model.problem or ("" if secret(self.secrets / "keys", "ai-key") else "The key for the local AI is not set up yet.")},
            "discord": self.discord.ready(), "daily": self.store.get("daily"),
        }

    def ai(self):
        """For the homepage's AI tab, which has no password: names and numbers, nothing the agents read or wrote."""
        with self.few:
            if self.clock() - self.about["at"] >= 10:
                self.about = {"at": self.clock(), "value": self.model.about()}
        agents, hours = self.store.usage()
        names = {k: a["name"] for k, a in AGENTS.items()}
        has_key = bool(secret(self.secrets / "keys", "ai-key"))
        return {**self.about["value"], "model": self.model.name, "key": has_key, "problem": self.model.problem if has_key else "", "busy": [names[k] for k in list(self.team.busy) if self.team.busy.get(k) and k in names],
                "agents": [a | {"who": names.get(a["who"], a["who"] or "Other")} for a in agents], "hours": hours}

    def talk(self):
        return {"messages": self.store.said(), "busy": sorted(self.thinking)}

    thinking = frozenset()

    def question(self, room, text):
        if room not in ("team", *AGENTS) or not isinstance(text, str) or not 1 <= len(text.strip()) <= QUESTION_LIMIT:
            raise ValueError("question")
        with self.lock:
            if room in self.thinking or len(self.thinking) >= 3:
                return False
            self.thinking = self.thinking | {room}
        self.store.say(room, "me", text.strip())

        def answer():
            try:
                self.team.chat(room, text.strip())
            finally:
                with self.lock:
                    self.thinking = self.thinking - {room}
        threading.Thread(target=answer, daemon=True).start()
        return True

    def act(self, what, body):
        """What I can do from the page. ValueError when it makes no sense."""
        if what == "review":
            state, note = body.get("state"), body.get("note", "")
            if state not in STATES or not isinstance(note, str) or len(note) > 500:
                raise ValueError("review")
            return self.store.review(str(body.get("id")), state, note.strip())
        if what == "alert":
            if body.get("state") not in ("new", "closed") or not isinstance(body.get("id"), int):
                raise ValueError("alert")
            return self.store.close(body["id"], body["state"])
        if what == "chat":
            return self.question(body.get("to"), body.get("text"))
        if what == "scan":
            for name, work, rank in (("lists", self.renew_lists, 1), ("cluster", self.check_cluster, 2), ("network", self.check_doors, 3)):
                self.plan(name, work, rank)
            for i in self.store.get("images", {}):
                self.plan(f"image {i}", lambda i=i: self.check_image(i), 6)
            for a in ("patch", "warden", "gatekeeper", "hunter"):
                self.store.set(f"asked {a}", True)
            return True
        if what == "discord-test":
            return self.discord.tell("alerts", "Herald", "Hello from the security hub", "This is a test. Alerts will show up here.")
        raise ValueError("what")


def handler(hub):
    class Handler(BaseHTTPRequestHandler):
        server_version, sys_version, protocol_version, timeout = "security", "", "HTTP/1.1", 30

        def log_message(self, *args):
            pass

        def send(self, status, value=None, **more):
            body = b"" if value is None else json.dumps(value).encode()
            self.send_response(status)
            for k, v in {"Content-Type": "application/json", "Content-Length": str(len(body)), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", **{k.replace("_", "-"): v for k, v in more.items()}}.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/healthz":
                return self.send(200, {"ok": True})
            if path == "/ai":
                return self.send(200, hub.ai())
            if not hub.signed_in(self.headers.get("Cookie")):
                return self.send(401, {"error": "Sign in first.", "ready": len(secret(hub.secrets / "keys", "password")) >= 10})
            if path == "/state":
                return self.send(200, hub.state())
            if path == "/chat":
                return self.send(200, hub.talk())
            if path == "/finding" and re.fullmatch(r"id=[0-9a-f]{12}", query):
                found = hub.store.finding(query[3:])
                return self.send(200, found) if found else self.send(404, {"error": "It is gone."})
            self.send(404, {"error": "Not found."})

        def body(self, limit):
            size = self.headers.get("Content-Length", "")
            if not size.isdecimal() or int(size) > limit:
                self.send(413 if size.isdecimal() else 411, {"error": "Too large."}, Connection="close")
                return None
            return self.rfile.read(int(size))

        def do_POST(self):
            self.close_connection = True
            if self.path == "/report":
                name = hub.host_of(self.headers.get("Authorization"))
                if not name:
                    return self.send(401, {"error": "Wrong token."}, Connection="close")
                body = self.body(REPORT_LIMIT)
                if body is None:
                    return
                try:
                    hub.take_report(name, body)
                except ValueError:
                    return self.send(422, {"error": "That is not a report."}, Connection="close")
                return self.send(200, {"ok": True}, Connection="close")
            # Another website can't send this type without a permission this server never gives.
            if self.headers.get("Content-Type", "").partition(";")[0].strip().lower() != "application/json":
                return self.send(415, {"error": "JSON only."}, Connection="close")
            body = self.body(BODY_LIMIT)
            if body is None:
                return
            try:
                value = json.loads(body)
                if not isinstance(value, dict):
                    raise ValueError("not an object")
                if self.path == "/login":
                    result = hub.sign_in(value.get("password", ""))
                    if result == "ok":
                        return self.send(200, {"ok": True}, Connection="close", Set_Cookie=f"security={hub.ticket()}; Path=/api/security; Max-Age={SIGNED_IN}; HttpOnly; SameSite=Strict")
                    status, text = {"wrong": (401, "Wrong password."), "wait": (429, "Too many tries. Wait 15 minutes."), "unset": (503, "No password is set up yet.")}[result]
                    return self.send(status, {"error": text}, Connection="close")
                if not hub.signed_in(self.headers.get("Cookie")):
                    return self.send(401, {"error": "Sign in first."}, Connection="close")
                if self.path == "/logout":
                    return self.send(200, {"ok": True}, Connection="close", Set_Cookie="security=; Path=/api/security; Max-Age=0; HttpOnly; SameSite=Strict")
                done = hub.act(self.path[1:], value)
            except (ValueError, RecursionError):
                return self.send(422, {"error": "That does not make sense."}, Connection="close")
            self.send(200 if done else 409, {"ok": bool(done)}, Connection="close")

    return Handler


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), (ConnectionError, TimeoutError)):
            log.warning("a request failed: %s", type(sys.exception()).__name__)


def main():
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stdout)
    hub, stop = Hub(), threading.Event()
    server = Server(("", int(os.environ.get("PORT") or 8080)), handler(hub))

    def end(*_):
        stop.set()
        threading.Thread(target=server.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)
    hub.start(stop)
    log.info("ready on port %s", server.server_address[1])
    server.serve_forever(poll_interval=0.2)


if __name__ == "__main__":
    main()
