"""Tests of the homepage's program, against made-up services on free local ports."""

import http.client
import json
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
import homepage as h  # noqa: E402

SITE = json.loads((HERE / "site.json").read_text(encoding="utf-8"))
LOOK = {"name": "Robin", "size": "Slim", "top": "Hoodie", "cut": "Bun", "face": "Plain", "hat": "None", "tool": "Mug",
        "coat": "#112233", "legs": "#112233", "skin": "#112233", "hair": "#112233", "hatc": "#112233"}


class Fake:
    """A small service: `routes` maps the start of a path to (status, body) or a function."""

    def __init__(self, routes):
        self.routes, self.seen = routes, []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                fake.seen.append((self.path, dict(self.headers)))
                for start, answer in fake.routes.items():
                    if self.path.startswith(start):
                        status, body = answer(self.path) if callable(answer) else answer
                        break
                else:
                    status, body = 404, {}
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                if status in (301, 302):
                    self.send_header("Location", "http://127.0.0.1:1/")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"


class Case(unittest.TestCase):
    def fake(self, routes):
        f = Fake(routes)
        self.addCleanup(f.server.server_close)
        self.addCleanup(f.server.shutdown)
        return f


def person(role, state="working", machine="homelab", pid=None, parent=None, steps=(), task="", since=1):
    return {"id": pid or role, "machine": machine, "role": role, "project": "", "state": state, "tool": "", "detail": "",
            "task": task, "parent": parent, "since": since, "last": None, "steps": [{"at": a, "text": t} for a, t in steps]}


class Numbers(unittest.TestCase):
    def test_what_is_not_a_number_is_none(self):
        for text in ("NaN", "+Inf", "-Inf", None, "x"):
            self.assertIsNone(h.number(text), text)
        self.assertEqual(h.percent("104.2"), 100)
        self.assertEqual(h.percent("17.349"), 17.3)


class Parts(unittest.TestCase):
    def test_keeps_the_last_answer_for_a_while(self):
        clock, answers = [1000.0], [5, OSError(), OSError()]

        def read():
            value = answers.pop(0)
            if isinstance(value, Exception):
                raise value
            return value
        p = h.Part("x", read, 1, 60, lambda: clock[0])
        self.assertIsNone(p.now())
        p.refresh()
        self.assertEqual(p.now(), 5)
        clock[0] += 50
        with self.assertLogs("homepage", "WARNING"):
            p.refresh()
        self.assertEqual((p.now(), p.error), (5, "OSError"))
        clock[0] += 50
        self.assertIsNone(p.now())


class PrometheusTest(Case):
    def test_load_by_node_and_by_job(self):
        def answer(path):
            by = "job" if "avg+by+%28job%29" in path else "node"
            rows = [{"metric": {"node": "jayden1"}, "value": [0, "23.44"]}, {"metric": {"node": "other"}, "value": [0, "9"]}] if by == "node" \
                else [{"metric": {"job": "scrapeConfig/monitoring/vps-node"}, "value": [0, "NaN"]}]
            return 200, {"data": {"result": rows}}
        load = h.Prometheus(self.fake({"/api/v1/query": answer}).url, SITE["machines"]).load()
        self.assertEqual(load["jayden1"], {"cpu": 23.4, "memory": 23.4, "disk": 23.4})
        self.assertEqual(load["vps"], {"cpu": None, "memory": None, "disk": None})
        self.assertEqual(load["megatron"], {})

    def test_history_puts_values_in_their_places(self):
        rows = [{"metric": {"node": "jayden2"}, "values": [[6400, "1"], [10000, "50"]]}]
        fake = self.fake({"/api/v1/query_range": lambda p: (200, {"data": {"result": rows if "by+%28node" in p else []}})})
        line = h.Prometheus(fake.url, SITE["machines"]).history(1, now=10000)["jayden2"]
        self.assertEqual((len(line), line[0], line[1], line[60]), (61, 1, None, 50))

    def test_cluster(self):
        def answer(path):
            q = h.urllib.parse.parse_qs(path.partition("?")[2])["query"][0]
            rows = [{"metric": {}, "value": [0, "3"]}]
            if "ALERTS" in q:
                rows = [{"metric": {"alertname": "KubePodCrashLooping"}, "value": [0, "2"]}]
            elif "waiting_reason" in q:
                rows = [{"metric": {"namespace": "media", "pod": "prowlarr-1"}, "value": [0, "1"]}]
            elif "container_" in q:
                rows = [{"metric": {"namespace": "media"}, "value": [0, "7"]}, {"metric": {"namespace": "argocd"}, "value": [0, "9"]}]
            return 200, {"data": {"result": rows}}
        c = h.Prometheus(self.fake({"/": answer}).url, SITE["machines"]).cluster()
        self.assertEqual(c["trouble"], ["media/prowlarr-1"])
        self.assertEqual(c["alerts"], [{"name": "KubePodCrashLooping", "count": 2}])
        self.assertEqual([a["name"] for a in c["apps"]], ["argocd", "media"])
        self.assertEqual((c["nodes_ready"], c["pods"]), (3, 3))


class ServicesTest(Case):
    def test_what_counts_as_an_answer(self):
        f = self.fake({f"/{s}": (s, {}) for s in (200, 302, 401, 403, 404, 500, 503)})
        self.assertEqual([s for s in (200, 302, 401, 403, 404, 500, 503) if h.answers(f"{f.url}/{s}")], [200, 302, 401, 403])
        self.assertFalse(h.answers("http://127.0.0.1:1/"))

    def test_down_after_two_misses_and_up_at_once(self):
        status = [200]
        f = self.fake({"/": lambda p: (status[0], {})})
        clock = [100.0]
        s = h.Services([{"services": [{"id": "a", "check": f.url}, {"id": "b", "address": "MISSING"}, {"id": "c"}]}], {}, lambda: clock[0])
        self.assertEqual(s.read(), {"a": {"up": True, "since": 100}})
        status[0], clock[0] = 500, 130.0
        self.assertTrue(s.read()["a"]["up"])
        clock[0] = 160.0
        self.assertEqual(s.read()["a"], {"up": False, "since": 160})
        status[0], clock[0] = 200, 190.0
        self.assertEqual(s.read()["a"], {"up": True, "since": 190})


class Others(Case):
    def test_roadmap(self):
        data = {"percent": 43, "done": 45, "total": 104, "weeks": [{"start": "2026-12-14", "finished": 7, "done": 45}], "areas": ["private"]}
        r = h.read_roadmap(self.fake({"/dashboard.json": (200, {"read_at": 5, "data": data})}).url)
        self.assertEqual(r, {"percent": 43, "done": 45, "total": 104, "read_at": 5, "weeks": [{"start": "2026-12-14", "finished": 7}]})
        with self.assertRaises(ValueError):
            h.read_roadmap(self.fake({"/": (200, {"error": "no key yet", "data": None})}).url)

    def commit(self, message, day):
        return {"sha": "abc", "commit": {"message": message, "committer": {"date": f"2026-12-{day}T00:00:00Z"}}}

    def test_changes_are_the_merged_pull_requests(self):
        merges = [self.commit(f"Merge pull request #{n} from a/b\n\nTitle {n}", n) for n in (32, 31, 30)]
        found = h.read_changes(self.fake({"/commits": (200, [self.commit("A commit", 29), *merges])}).url)
        self.assertEqual([c["title"] for c in found], ["Title 32", "Title 31", "Title 30"])
        self.assertTrue(found[0]["url"].endswith("/pull/32"))
        found = h.read_changes(self.fake({"/commits": (200, [merges[0], self.commit("A commit\n\nmore", 29)])}).url)
        self.assertEqual([c["title"] for c in found], ["Title 32", "A commit"])

    def test_media_with_one_key_and_one_failure(self):
        ticks = 6e8
        jelly = self.fake({"/Sessions": (200, [{}, {"NowPlayingItem": {"Name": "Pilot", "SeriesName": "Show", "ParentIndexNumber": 2, "IndexNumber": 4,
                                                                      "RunTimeTicks": 40 * ticks}, "PlayState": {"PositionTicks": 30 * ticks}}])})
        sonarr = self.fake({"/": (401, {})})
        with tempfile.TemporaryDirectory() as folder:
            m = h.Media(folder, sonarr.url, "http://127.0.0.1:1", jelly.url)
            self.assertEqual(m.read()["keys"], [])
            Path(folder, "jellyfin").write_text("key-j\n")
            Path(folder, "sonarr").write_text("key-s")
            with self.assertLogs("homepage", "WARNING") as logs:
                out = m.read()
        self.assertEqual(out["playing"], [{"title": "Show, S2 E4", "percent": 75, "minutes_left": 10}])
        self.assertEqual((out["keys"], out["failed"]), (["jellyfin", "sonarr"], ["sonarr"]))
        self.assertNotIn("key-", " ".join(logs.output))
        self.assertIn("key-j", jelly.seen[0][1]["Authorization"])

    def test_media_soon_and_loading(self):
        future, past = "2999-01-02T00:00:00Z", "2001-01-01T00:00:00Z"
        radarr = self.fake({"/api/v3/calendar": (200, [{"title": "Film", "inCinemas": past, "digitalRelease": future}, {"title": "Old", "inCinemas": past}]),
                            "/api/v3/queue": (200, {"records": [{"size": 100, "sizeleft": 25, "movie": {"title": "Film 2"}}, {"size": 0, "sizeleft": 0, "title": "x"}]})})
        sonarr = self.fake({"/api/v3/calendar": (200, [{"seasonNumber": 1, "episodeNumber": 2, "airDateUtc": "2998-01-01T00:00:00Z", "series": {"title": "Show"}}]),
                            "/api/v3/queue": (200, {"records": []})})
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "radarr").write_text("r")
            Path(folder, "sonarr").write_text("s")
            out = h.Media(folder, sonarr.url, radarr.url).read()
        self.assertEqual([s["title"] for s in out["soon"]], ["Show, S1 E2", "Film"])
        self.assertEqual(out["loading"], [{"title": "Film 2", "percent": 75}, {"title": "x", "percent": 0}])


class AgentsTest(Case):
    def setUp(self):
        self.answer = {"people": [], "teams": {}}
        self.clock = [1000.0]
        self.agents = h.Agents(self.fake({"/api/people": lambda p: (200, self.answer)}).url, SITE, lambda: self.clock[0])

    def one(self, key):
        return next(a for a in self.agents.now()["agents"] if a["key"] == key)

    def test_known_agents_are_there_before_the_office_answers(self):
        now = self.agents.now()
        self.assertFalse(now["online"])
        self.assertEqual([a["title"] for a in now["agents"]], ["Homelab", "Scout", "Builder", "Reviewer", "Tutor", "setlist-bot"])
        self.assertEqual({a["state"] for a in now["agents"]}, {"quiet"})

    def test_new_agents_get_an_office_at_the_end(self):
        self.answer["teams"] = {"homelab": [{"name": "scout", "about": "Finds things."}, {"name": "gardener", "about": "Updates apps."}]}
        self.agents.read()
        self.assertEqual(self.agents.order[-1], "homelab/gardener")
        self.assertEqual((self.one("homelab/gardener")["state"], self.one("homelab/gardener")["about"]), ("break", "Updates apps."))
        self.assertEqual(self.one("homelab/scout")["about"], "Finds things.")
        self.assertEqual(self.one("homelab/tutor")["state"], "quiet")
        self.answer["teams"] = {}
        self.agents.read()
        self.assertNotIn("homelab/gardener", self.agents.order)

    def test_the_busiest_chat_counts(self):
        self.answer["people"] = [person("claude", "resting", pid="a", since=9), person("claude", "typing", pid="b", since=5, steps=[(7, "Editing x")], task="Fix")]
        self.agents.read()
        a = self.one("homelab/claude")
        self.assertEqual((a["state"], a["doing"], a["task"], a["chats"]), ("working", "Editing x", "Fix", 2))
        self.answer["people"][0]["state"] = "waiting"
        self.agents.read()
        self.assertEqual(self.one("homelab/claude")["state"], "waiting")

    def test_a_helper_is_with_the_one_who_called_it(self):
        self.answer["people"] = [person("claude", pid="s"), person("scout", pid="s:1", parent="s"),
                                 person("claude", machine="setlist", pid="t"), person("setlist-bot", machine="setlist", pid="t:1", parent="t")]
        self.agents.read()
        self.assertEqual(self.one("homelab/scout")["with"], "homelab/claude")
        self.assertIsNone(self.one("setlist/setlist-bot")["with"])      # its "claude" is only a placeholder
        self.assertNotIn("setlist/claude", self.agents.order)

    def test_steps_stay_after_somebody_left_and_the_office_after_a_day_goes(self):
        self.answer["people"] = [person("Explore", steps=[(2, "b"), (1, "a")])]
        self.agents.read()
        self.answer["people"] = [person("Explore", steps=[(3, "c"), (2, "b")])]
        self.agents.read()
        self.answer["people"] = []
        self.agents.read()
        self.assertEqual([s["text"] for s in self.one("homelab/Explore")["steps"]], ["c", "b", "a"])
        self.assertEqual(self.one("homelab/Explore")["state"], "break")
        self.clock[0] += h.AGENT_MEMORY + 1
        self.agents.read()
        self.assertNotIn("homelab/Explore", self.agents.order)
        self.assertNotIn("homelab/Explore", self.agents.steps)

    def test_offline_shows_no_old_work(self):
        self.answer["people"] = [person("scout", steps=[(1, "Reading x")])]
        self.agents.read()
        self.clock[0] += h.OFFICE_QUIET + 1
        a = self.one("homelab/scout")
        self.assertEqual((a["state"], a["doing"], len(a["steps"])), ("quiet", "", 1))

    def test_at_most_forty(self):
        self.answer["teams"] = {"mac": [{"name": f"a{n}", "about": ""} for n in range(60)]}
        self.agents.read()
        self.assertEqual(len(self.agents.order), 40)
        self.assertEqual(self.agents.order[0], "homelab/claude")


class LooksTest(unittest.TestCase):
    def test_the_newest_change_wins(self):
        looks = h.Looks(lambda: 1000.0)
        looks.put({"key": "homelab/scout", "look": LOOK, "at": 500})
        looks.put({"key": "homelab/scout", "look": None, "at": 400})
        self.assertEqual(looks.all()["homelab/scout"]["look"]["name"], "Robin")
        looks.put({"key": "homelab/scout", "look": None, "at": 10**15})
        self.assertEqual(looks.all()["homelab/scout"], {"look": None, "at": 1_060_000})

    def test_only_valid_looks(self):
        looks = h.Looks()
        good = {"key": "homelab/scout", "look": LOOK, "at": 1}
        bad = [[], {**good, "more": 1}, {**good, "key": "scout"}, {**good, "key": 5}, {**good, "at": "1"}, {**good, "at": True}, {**good, "at": -1},
               {**good, "look": {**LOOK, "hat": "Crown"}}, {**good, "look": {**LOOK, "hat": ["None"]}}, {**good, "look": {**LOOK, "coat": "red"}},
               {**good, "look": {**LOOK, "coat": "#112233\n"}}, {**good, "look": {**LOOK, "name": " "}}, {**good, "look": {**LOOK, "name": "a\nb"}},
               {**good, "look": {**LOOK, "name": "x" * 19}}, {**good, "look": {k: v for k, v in LOOK.items() if k != "hat"}}]
        for change in bad:
            with self.assertRaises(ValueError, msg=change):
                looks.put(change)
        self.assertEqual(looks.all(), {})


class Web(Case):
    def setUp(self):
        self.hang = threading.Event()
        self.addCleanup(self.hang.set)
        slow = self.fake({"/": lambda p: (self.hang.wait(20) and 200 or 200, {})})
        office = self.fake({"/api/people": (200, {"people": [person("scout", steps=[(1, "<b>x</b>")])], "teams": {}})})
        env = {k: "http://127.0.0.1:1" for k in ("ROADMAP_URL", "GITHUB_URL", "SONARR_URL", "RADARR_URL", "JELLYFIN_URL")}
        env |= {"PROMETHEUS_URL": slow.url, "OFFICE_URL": office.url, "MEDIA_KEYS": "/nowhere", "HOMEPAGE_VAR_OPNSENSE_URL": "http://127.0.0.1:1"}
        site = {**SITE, "groups": [{**g, "services": [{**s, "check": "http://127.0.0.1:1"} if "check" in s else s for s in g["services"]]} for g in SITE["groups"]]}
        self.lab = h.Lab(site, env)
        self.server = h.Server(("127.0.0.1", 0), h.handler(self.lab, h.Files({"page": HERE / "page", "vendor": HERE / "vendor"})))
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(c.close)
        c.request(method, path, body, headers or {})
        answer = c.getresponse()
        return answer, answer.read()

    def test_one_hanging_service_does_not_hold_up_the_page(self):
        stop = threading.Event()
        self.addCleanup(stop.set)
        h.log.setLevel("CRITICAL")
        self.addCleanup(h.log.setLevel, "NOTSET")
        self.lab.start(stop)
        for _ in range(100):
            agents = json.loads(self.call("GET", "/api/agents")[1])
            if agents["online"]:
                break
            time.sleep(0.02)
        self.assertTrue(agents["online"])
        status = json.loads(self.call("GET", "/api/status")[1])
        self.assertIsNone(status["cluster"])
        self.assertIsNone(status["machines"][0]["load"])

    def test_links(self):
        links = lambda lab: {s["id"]: s["url"] for g in lab.status()["groups"] for s in g["services"]}
        now = links(self.lab)
        self.assertEqual((now["sonarr"], now["prometheus"], now["proxmox"]), ("http://sonarr.home.lan", "", ""))
        later = links(h.Lab(SITE, {"LINKS": "https://{}.lab.crimsonbadger.org", "HOMEPAGE_VAR_PROXMOX_URL": "javascript:alert(1)"}))
        self.assertEqual((later["prometheus"], later["proxmox"]), ("https://prometheus.lab.crimsonbadger.org", ""))

    def test_files(self):
        for path, (_, name, kind) in h.FILES.items():
            answer, body = self.call("GET", path)
            self.assertEqual((answer.status, answer.headers["Content-Type"]), (200, kind), name)
            self.assertTrue(body, name)
            self.assertEqual(answer.headers["X-Content-Type-Options"], "nosniff")
            self.assertNotIn("unsafe-inline", answer.headers["Content-Security-Policy"].split("style-src")[0])
        small, _ = self.call("GET", "/vendor/three.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(small.headers["Content-Encoding"], "gzip")
        self.assertEqual(self.call("GET", "/", headers={"If-None-Match": self.call("GET", "/")[0].headers["ETag"]})[0].status, 304)

    def test_nothing_else_is_served(self):
        for path in ("/homepage.py", "/site.json", "/page/../homepage.py", "/page/%2e%2e/site.json", "/page/", "//etc/passwd"):
            self.assertEqual(self.call("GET", path)[0].status, 404, path)
        self.assertEqual(self.call("GET", "/api/load?hours=2")[0].status, 400)
        self.assertEqual(self.call("GET", "/healthz")[1], b"ok")

    def test_saving_a_look(self):
        kind = {"Content-Type": "application/json"}
        body = json.dumps({"key": "homelab/scout", "look": LOOK, "at": 5})
        self.assertEqual(self.call("PUT", "/api/look", body, kind)[0].status, 204)
        self.assertEqual(json.loads(self.call("GET", "/api/agents")[1])["looks"]["homelab/scout"]["look"], LOOK)
        self.assertEqual(self.call("PUT", "/api/look", body, {"Content-Type": "text/plain"})[0].status, 415)
        self.assertEqual(self.call("PUT", "/api/look", "x" * 1025, kind)[0].status, 413)
        self.assertEqual(self.call("PUT", "/api/look", "[" * 1000, kind)[0].status, 422)
        self.assertEqual(self.call("PUT", "/api/look", b"\xff", kind)[0].status, 422)
        self.assertEqual(self.call("PUT", "/api/status", "{}", kind)[0].status, 404)


class PageFiles(unittest.TestCase):
    def test_choices_are_the_same_on_the_page(self):
        text = (HERE / "page" / "looks.js").read_text(encoding="utf-8")
        for key, options in h.CHOICES.items():
            self.assertIn(f"{key}: {json.dumps(list(options))}", text)

    def test_no_private_address_and_nothing_from_the_internet(self):
        for path in [HERE / "homepage.py", HERE / "site.json", *(HERE / "page").iterdir()]:
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"\b(10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+", path.name)
            if path.parent.name == "page":
                self.assertNotIn("https://", text, path.name)


if __name__ == "__main__":
    unittest.main()
