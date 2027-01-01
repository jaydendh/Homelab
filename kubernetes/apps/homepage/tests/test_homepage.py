"""Tests of the homepage's program, against made-up services on free local ports."""

import http.client
import json
import re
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
import tabs  # noqa: E402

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


class DeepTest(Case):
    """The Dashboard's graphs. `rows` maps a piece of the question to the lines of the answer."""

    def deep(self, rows, now=10000.0):
        self.questions, self.clock = [], [now]

        def answer(path):
            asked = dict(h.urllib.parse.parse_qsl(path.partition("?")[2]))
            self.questions.append(asked)
            found = next((r for piece, r in rows.items() if piece in asked["query"]), [])
            many = "step" in asked
            return 200, {"data": {"result": [{"metric": m, "values": [[a, str(v)] for a, v in line]} if many else {"metric": m, "value": [0, str(line)]}
                                             for m, line in found if isinstance(line, list) == many]}}
        return h.Deep(self.fake({"/api/v1/": answer}).url, SITE["machines"], lambda: self.clock[0])

    def test_values_are_at_their_moment_and_gaps_stay(self):
        d = self.deep({"by (cpu)": [({"cpu": "10"}, [(9090, 5)]), ({"cpu": "2"}, [(9090, 12.34567), (9150, "NaN"), (9990, 50)])]})
        got = d.machine("jayden2", "15m")
        self.assertEqual((got["start"], got["end"], got["step"]), (9090, 9990, 30))
        self.assertEqual([c["name"] for c in got["cores"]], ["2", "10"])
        line = got["cores"][0]["values"]
        self.assertEqual((len(line), line[0], line[1], line[2], line[30]), (31, 12.35, None, None, 50))
        self.assertIsNone(got["temperature"])
        self.assertEqual(got["cpu"], [])
        self.assertTrue(all('node="jayden2"' in q["query"] for q in self.questions))

    def test_kinds_of_work_and_memory_add_up(self):
        at = lambda v: [(9090, v)]
        d = self.deep({"by (mode)": [({"mode": "user"}, at(5)), ({"mode": "nice"}, at(1)), ({"mode": "system"}, at(2)), ({"mode": "steal"}, at(0))],
                       "MemTotal": [({}, at(100))], "MemFree": [({}, at(10))], "MemAvailable": [({}, at(60))],
                       "filesystem_size": [({"mountpoint": "/"}, 100), ({"mountpoint": "/x"}, 50)], "filesystem_avail": [({"mountpoint": "/"}, 25)]})
        got = d.machine("megatron", "15m")
        self.assertEqual([(k["name"], k["values"][0]) for k in got["cpu"]], [("apps", 6), ("system", 2)])
        self.assertEqual([got["memory"][k][0] for k in ("used", "cache", "free")], [40, 50, 10])
        self.assertEqual(got["files"], [{"name": "/", "size": 100, "used": 75}])
        self.assertTrue(all('job="scrapeConfig/monitoring/proxmox-node"' in q["query"] for q in self.questions))

    def test_the_same_namespaces_in_both_graphs(self):
        lines = lambda f: [({"namespace": f"n{i}"}, [(6400, f(i))]) for i in range(10)]
        got = self.deep({"container_cpu": lines(lambda i: i), "container_memory": lines(lambda i: 100 * i)}).cluster("1h")
        names = [s["name"] for s in got["cpu"]]
        self.assertEqual(names, ["n9", "n8", "n7", "n6", "n5", "n4", "n3", "Other"])
        self.assertEqual([s["name"] for s in got["memory"]], names)
        self.assertEqual(got["cpu"][-1]["values"][0], 3)

    def test_pods_and_one_pod(self):
        spot = lambda p: {"namespace": "media", "pod": p}
        d = self.deep({"kube_pod_info": [({**spot("a"), "node": "jayden1"}, 1), ({**spot("job"), "node": "jayden1"}, 1)],
                       "status_phase": [({**spot("a"), "phase": "Running"}, 1), ({**spot("job"), "phase": "Succeeded"}, 1)],
                       "restarts_total": [(spot("a"), 3)], "by (container)": [({"container": "app"}, [(9090, 1)])]})
        self.assertEqual(d.pods(), [{"namespace": "media", "pod": "a", "node": "jayden1", "phase": "Running", "ready": False, "restarts": 3, "cpu": None, "memory": None, "limit": None}])
        self.assertEqual(d.pod("media", "a", "15m")["cpu"][0]["name"], "app")
        asked = len(self.questions)
        for bad in ("job", 'a"}) or vector(1) #', ""):
            self.assertIsNone(d.pod("media", bad, "15m"))
        self.assertEqual(len(self.questions), asked, "an unknown name never gets into a question")

    def test_an_answer_is_shared_for_a_while_and_a_failure_is_not_kept(self):
        d, asked = self.deep({}), []
        work = lambda: asked.append(1) or len(asked)
        self.assertEqual([d.shared("k", 15, work), d.shared("k", 15, work)], [1, 1])
        self.clock[0] += 15
        self.assertEqual(d.shared("k", 15, work), 2)

        def broken():
            raise OSError
        self.clock[0] += 15
        with self.assertRaises(OSError):
            d.shared("k", 15, broken)
        self.assertEqual(d.shared("k", 15, work), 3)
        for i in range(200):
            self.clock[0] += 1
            d.shared(i, 15, work)
        self.assertLessEqual(len(d.cache), 61)


class ScreensTest(Case):
    def event(self, phase="start", id="1", at=1000, **more):
        return {"machine": "homelab", "role": "scout", "chat": "c", "id": id, "phase": phase, "tool": "Bash", "note": "", "line": "ls", "at": at, **more}

    def setUp(self):
        self.clock = [10.0]
        self.screens = h.Screens(lambda: self.clock[0])

    def states(self):
        return [(x["line"], x["state"], x["start"], x["end"]) for x in self.screens.of("homelab/scout")]

    def test_a_command_starts_and_ends_also_the_wrong_way_round(self):
        self.screens.put(self.event())
        self.assertEqual(self.states(), [("ls", "running", 1000, None)])
        self.screens.put(self.event("done", "2", 3000, line="pwd"))
        self.screens.put(self.event("failed", "1", 2000))
        self.screens.put(self.event("start", "2", 1500, line="pwd"))
        self.assertEqual(self.states(), [("ls", "failed", 1000, 2000), ("pwd", "done", 1500, 3000)])
        self.screens.put(self.event("start", "1", 4000))  # the same again, without an id of its own
        self.assertEqual(self.states()[-1], ("ls", "running", 4000, None))
        self.clock[0] += 3700
        self.assertEqual(self.states()[-1][1], "lost")
        self.assertEqual(self.screens.of("homelab/other"), [])

    def test_limits(self):
        for i in range(100):
            self.screens.put(self.event(id=str(i), at=i + 1))
        self.assertEqual((len(self.states()), self.states()[-1][2]), (h.MAX_LINES, 100))
        for i in range(60):
            self.screens.put(self.event(role=f"r{i}"))
        self.assertEqual(len(self.screens.lines), h.MAX_AGENTS)
        for bad in ([], {}, self.event(extra=1), self.event(line=5), self.event(line="x" * 1501), self.event(phase="x"), self.event(at=True),
                    self.event(at=-1), self.event(machine="a/b"), self.event(role=""), self.event(tool="")):
            with self.assertRaises(ValueError):
                self.screens.put(bad)

    def test_only_the_agents_token_is_taken(self):
        asked = []

        class Office(h.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                asked.append(self.rfile.read(int(self.headers["Content-Length"])))
                self.send_response(422 if self.headers["Authorization"] == "Bearer right" else 401)
                self.send_header("Content-Length", "0")
                self.end_headers()
        server = ThreadingHTTPServer(("127.0.0.1", 0), Office)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        door = h.Pass(f"http://127.0.0.1:{server.server_address[1]}", lambda: self.clock[0])
        self.assertEqual([door.good(x) for x in ("Bearer right", "Bearer right", "Bearer wrong", "Bearer wrong", None, "", "Basic x", "Bearer a\nb")], [True, True] + [False] * 6)
        self.assertEqual(asked, [b"{}", b"{}"], "an answer is remembered, and nothing but {} is sent")
        self.clock[0] += 601
        self.assertTrue(door.good("Bearer right"))
        self.assertEqual(len(asked), 3)
        server.shutdown()
        server.server_close()
        self.clock[0] += 601
        with self.assertRaises(OSError):
            door.good("Bearer right")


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
        data = {"percent": 43, "done": 45, "total": 104, "weeks": [{"start": "2026-12-14", "finished": 7, "done": 45}],
                "areas": [{"name": "Projects", "week": 1, "sections": [{"name": "Homelab", "done": 4, "total": 9}]}]}
        r = h.read_roadmap(self.fake({"/dashboard.json": (200, {"read_at": 5, "data": data})}).url)
        self.assertEqual(r, {"percent": 43, "done": 45, "total": 104, "read_at": 5, "weeks": [{"start": "2026-12-14", "finished": 7}],
                             "buildings": [["Projects", "Homelab", 4, 9]]})
        with self.assertRaises(ValueError):
            h.read_roadmap(self.fake({"/": (200, {"error": "no key yet", "data": None})}).url)

    def test_tasks_of_a_building(self):
        part = lambda *tasks: {"name": "Homelab", "tasks": [[done, text] for done, text in tasks]}
        good = self.fake({"/tasks.json": (200, {"areas": [{"name": "Projects", "sections": [part((True, "a"), (False, "<b>")), part((False, "c"))]}]})}).url
        lab = h.Lab({"machines": [], "groups": []}, {"ROADMAP_URL": good})
        ask = lambda **q: lab.building({"area": "Projects", "name": "Homelab", **q})
        self.assertEqual(ask(), {"tasks": [[True, "a"], [False, "<b>"]]})
        self.assertEqual(ask(n="1"), {"tasks": [[False, "c"]]})
        for wrong in ({"n": "2"}, {"n": "-1"}, {"n": "x"}, {"n": ""}, {"area": "Other"}, {"name": ""}):
            self.assertIsNone(ask(**wrong))
        with self.assertRaises(ValueError):
            h.Lab({"machines": [], "groups": []}, {"ROADMAP_URL": self.fake({"/": (200, {"areas": None})}).url}).building({})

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
        self.assertEqual([a["title"] for a in now["agents"]], ["Homelab", "Scout", "Builder", "Reviewer", "Tutor", "Local builder", "Local reviewer", "setlist-bot", "Patch", "Warden", "Gatekeeper", "Watch", "Hunter", "Herald"])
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
        self.server = h.Server(("127.0.0.1", 0), h.handler(self.lab, h.Files({"page": HERE / "page", "vendor": HERE / "vendor", "scenes": HERE / "scenes", "city": HERE / "city"})))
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
        self.assertEqual((now["sonarr"], now["prometheus"], now["proxmox"]),
                         ("https://sonarr.lab.crimsonbadger.org", "https://prometheus.lab.crimsonbadger.org", ""))
        old = links(h.Lab(SITE, {"LINKS": "http://{}.home.lan", "HOMEPAGE_VAR_PROXMOX_URL": "javascript:alert(1)"}))
        self.assertEqual((old["sonarr"], old["prometheus"], old["proxmox"]), ("http://sonarr.home.lan", "", ""))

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
        self.assertEqual(self.call("GET", "/api/graphs/cluster?range=2")[0].status, 404)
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


    def test_a_laptop_line_from_an_agent(self):
        kind = {"Content-Type": "application/json", "Authorization": "Bearer t"}
        body = json.dumps({"machine": "homelab", "role": "scout", "chat": "c", "id": "1", "phase": "start", "tool": "Bash", "note": "", "line": "ls <b>", "at": int(time.time() * 1000)})
        self.assertEqual(self.call("POST", "/api/screen", body, {"Content-Type": "application/json"})[0].status, 401)
        self.lab.door.good = lambda header: header == "Bearer t"
        self.assertEqual(self.call("POST", "/api/screen", body, kind)[0].status, 204)
        self.assertEqual(self.call("POST", "/api/screen", "{}", kind)[0].status, 422)
        self.assertEqual(self.call("POST", "/api/screen", "x" * 16385, kind)[0].status, 413)
        self.assertEqual(self.call("POST", "/api/look", body, kind)[0].status, 404)
        lines = json.loads(self.call("GET", "/api/screen?key=homelab%2Fscout")[1])["lines"]
        self.assertEqual([x["line"] for x in lines], ["ls <b>"])

        def silent(header):
            raise OSError
        self.lab.door.good = silent
        self.assertEqual(self.call("POST", "/api/screen", body, kind)[0].status, 503)


class SetlistTest(Case):
    WEEK = {"today": "2026-12-30", "monday": "2026-12-28", "due": 3, "readAt": "x", "room": 4, "ideas": [
        {"id": "i1", "title": "Next", "area": "Music", "why": "Due soon", "secret": "y"}], "tasks": [
        {"id": "t1", "title": "<b>x</b>", "area": "Music", "done": False, "status": "started", "pinned": True, "due": None, "secret": "y"}]}

    def keys(self, **more):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for name, text in more.items():
            (Path(folder.name) / name.replace("_", "-")).write_text(text)
        return folder.name

    def test_not_set_up_yet(self):
        s = h.Setlist(self.keys(url="https://x.example"))
        self.assertEqual((s.ready(), s.read()), (False, None))

    def test_the_week(self):
        fake = self.fake({"/api/week": (200, self.WEEK)})
        week = h.Setlist(self.keys(url=fake.url + "/somewhere", client_id="id", client_secret="word")).read()
        self.assertEqual(week["tasks"], [{"id": "t1", "title": "<b>x</b>", "area": "Music", "done": False, "status": "started", "pinned": True, "due": None}])
        self.assertEqual((week["due"], week["link"]), (3, fake.url + "/#week"))
        path, headers = fake.seen[0]
        self.assertEqual((path, headers["Cf-Access-Client-Id"], headers["Cf-Access-Client-Secret"]), ("/api/week", "id", "word"))
        self.assertEqual((week["room"], week["ideas"]), (4, [{"id": "i1", "title": "Next", "area": "Music", "why": "Due soon"}]))

    def test_an_older_setlist_without_ids_still_shows(self):
        old = {**self.WEEK, "tasks": [{k: v for k, v in self.WEEK["tasks"][0].items() if k != "id"}]}
        del old["room"], old["ideas"]
        week = h.Setlist(self.keys(url=self.fake({"/api/week": (200, old)}).url, client_id="id", client_secret="word")).read()
        self.assertEqual((week["tasks"][0]["id"], week["ideas"], week["room"]), ("", [], 0))

    def test_a_building_comes_from_setlist_and_else_from_the_roadmap(self):
        old = self.fake({"/tasks.json": (200, {"areas": [{"name": "A & b", "sections": [{"name": "S", "tasks": [[True, "old"]]}]}]})}).url
        lab = h.Lab({"machines": [], "groups": []}, {"ROADMAP_URL": old})
        where = {"area": "A & b", "name": "S"}
        good = self.fake({"/": (200, {"tasks": [{"id": "t1", "title": "<b>", "done": False, "secret": "y"}]})})
        lab.setlist = h.Setlist(self.keys(url=good.url, client_id="id", client_secret="word"))
        self.assertEqual(lab.building(where), {"tasks": [[False, "<b>", "t1"]]})
        self.assertEqual(good.seen[0][0], "/api/building?area=A+%26+b&name=S&n=0")
        lab.setlist = h.Setlist(self.keys(url=self.fake({"/": (403, {"error": "an older Setlist"})}).url, client_id="id", client_secret="word"))
        self.assertEqual(lab.building(where), {"tasks": [[True, "old"]]})
        self.assertIsNone(lab.building({**where, "n": "x"}))

    def test_the_key_only_goes_to_setlist_over_https(self):
        with self.assertRaises(ValueError):
            h.Setlist(self.keys(url="http://setlist.example", client_id="id", client_secret="word")).read()
        moved = self.fake({"/api/week": (302, {})})  # Cloudflare's sign-in page, when the key is wrong
        with self.assertRaises(OSError):
            h.Setlist(self.keys(url=moved.url, client_id="id", client_secret="word")).read()


class SetlistClicks(Case):
    call = Web.call

    def setUp(self):
        Web.setUp(self)
        self.seen, self.status = [], 200
        test = self

        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                test.seen.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"]))), self.headers["CF-Access-Client-Id"]))
                body = json.dumps({**SetlistTest.WEEK, "change": 7} if test.status == 200 else {"error": "x"}).encode()
                self.send_response(test.status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        server = h.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.lab.setlist = h.Setlist(SetlistTest.keys(self, url=f"http://127.0.0.1:{server.server_address[1]}", client_id="id", client_secret="word"))

    def click(self, body, **headers):
        answer, text = self.call("POST", "/api/week", json.dumps(body), {"Content-Type": "application/json", **headers})
        return answer.status, text

    def test_a_click_changes_the_task_and_the_page_knows(self):
        status, text = self.click({"do": "finish", "id": "t1", "extra": "z"})
        self.assertEqual((status, json.loads(text)["change"]), (200, 7))
        self.assertEqual(self.seen, [("/api/week/change", {"do": "finish", "id": "t1"}, "id")])
        now = json.loads(self.call("GET", "/api/status")[1])["week"]
        self.assertEqual((now["tasks"][0]["id"], now["change"]), ("t1", None))

    def test_only_this_page_and_only_known_changes(self):
        self.assertEqual(self.click({"do": "finish", "id": "t1"}, Host="evil.example")[0], 403)
        self.assertEqual(self.click({"do": "finish", "id": "t1"}, **{"Content-Type": "text/plain"})[0], 415)
        for bad in ({"do": "remove", "id": "t1"}, [], "x", {}):
            self.assertEqual(self.click(bad)[0], 422)
        self.assertEqual(self.click({"do": "finish", "id": "x" * 5000})[0], 413)
        self.assertEqual(self.seen, [])
        self.assertEqual(self.click({"do": "finish", "id": "t1"}, Host="home.home.lan")[0], 200)

    def test_what_setlist_refuses(self):
        for says, want in ((409, 409), (403, 502), (302, 502)):
            self.status = says
            self.assertEqual(self.click({"do": "finish", "id": "t1"})[0], want)
        self.lab.setlist = h.Setlist("/nowhere")
        self.assertEqual(self.click({"do": "finish", "id": "t1"})[0], 503)


class SecurityTab(Case):
    call = Web.call

    def setUp(self):
        Web.setUp(self)
        self.seen = seen = []

        class Hub(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                seen.append((self.command, self.path, self.rfile.read(int(self.headers.get("Content-Length") or 0)), dict(self.headers)))
                known = self.headers.get("Cookie") == "security=1" or self.command == "POST"
                self.send_response(200 if known else 401)
                if self.path == "/login":
                    self.send_header("Set-Cookie", "security=1; HttpOnly; SameSite=Strict")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")
            do_POST = do_GET

        hub = ThreadingHTTPServer(("127.0.0.1", 0), Hub)
        threading.Thread(target=hub.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(hub.server_close)
        self.addCleanup(hub.shutdown)
        self.lab.security.base = f"http://127.0.0.1:{hub.server_address[1]}"

    def test_the_hub_decides_who_is_signed_in(self):
        self.assertEqual(self.call("GET", "/api/security/state")[0].status, 401)
        answer, _ = self.call("POST", "/api/security/login", '{"password":"x"}', {"Content-Type": "application/json"})
        self.assertEqual((answer.status, answer.headers["Set-Cookie"]), (200, "security=1; HttpOnly; SameSite=Strict"))
        self.assertEqual(self.call("GET", "/api/security/finding?id=1", headers={"Cookie": "security=1", "X-Other": "1"})[0].status, 200)
        method, path, _, headers = self.seen[-1]
        self.assertEqual((method, path, "X-Other" in headers), ("GET", "/finding?id=1", False))

    def test_a_report_of_a_machine(self):
        self.assertEqual(self.call("POST", "/api/security/report", b"\x1f\x8b" + b"x" * 100000, {"Authorization": "Bearer t"})[0].status, 200)
        self.assertEqual((len(self.seen[-1][2]), self.seen[-1][3]["Authorization"]), (100002, "Bearer t"))

    def test_nothing_else_goes_through(self):
        for method, what in (("GET", "healthz"), ("GET", "../state"), ("GET", "report"), ("POST", "state"), ("POST", "")):
            self.assertEqual(self.call(method, f"/api/security/{what}", "{}" if method == "POST" else None)[0].status, 404, what)
        self.assertEqual(self.call("POST", "/api/security/chat", "x" * (h.SCREEN_LIMIT + 1))[0].status, 413)
        self.assertEqual(self.seen, [])

    def test_the_hub_is_away(self):
        self.lab.security.base = "http://127.0.0.1:1"
        self.assertEqual(self.call("GET", "/api/security/state")[0].status, 503)


class MediaTabTest(Case):
    ID = "a" * 32

    def shelf(self, routes, *names):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for n in names:
            (Path(folder.name) / n).write_text("key")
        f = self.fake(routes)
        return tabs.MediaTab(h.Media(folder.name, f.url, f.url, f.url), h.ask, h.picture, f.url), f

    def test_without_keys_nothing_is_asked(self):
        shelf, fake = self.shelf({})
        self.assertEqual((shelf.read()["keys"], fake.seen), ([], []))

    def test_one_silent_app_does_not_hide_the_others(self):
        h.log.setLevel("CRITICAL")
        self.addCleanup(h.log.setLevel, "NOTSET")
        shelf, _ = self.shelf({"/api/v1/health": (200, [{"type": "error", "message": "x"}, {"type": "ok"}])}, "jellyfin", "prowlarr")
        out = shelf.read()
        self.assertEqual((out["failed"], out["health"]), (["jellyfin"], [{"app": "Prowlarr", "bad": True, "text": "x"}]))

    def test_new_episodes_of_a_show_are_one_poster(self):
        e = lambda n: {"Id": "b" * 32, "SeriesId": self.ID, "SeriesPrimaryImageTag": "t", "SeriesName": "Show", "ParentIndexNumber": 1, "IndexNumber": n}
        shelf, fake = self.shelf({"/Sessions": (200, []), "/Items/Counts": (200, {"MovieCount": 2}), "/Items?": (200, {"Items": [e(2), e(1), {"Id": "../x", "Name": "Film", "ProductionYear": 2020, "ImageTags": {"Primary": "t"}}]})}, "jellyfin")
        new = shelf.read()["new"]
        self.assertEqual([(n["title"], n["about"], n["poster"]) for n in new], [("Show", "2 episodes", self.ID), ("Film", "2020", None)])
        asked = len(fake.seen)
        self.assertIsNone(shelf.poster("c" * 32))
        self.assertEqual(len(fake.seen), asked, "only a poster that is on the tab is asked for")

    def test_a_poster_has_to_be_a_picture(self):
        shelf, _ = self.shelf({"/Items": (200, b"<html>")})
        shelf.known = {self.ID}
        self.assertIsNone(shelf.poster(self.ID))

    def test_a_download(self):
        q = {"size": 100, "sizeleft": 25, "status": "downloading", "trackedDownloadStatus": "ok", "timeleft": "1.02:00:30", "quality": {"quality": {"name": "HD"}}}
        d = tabs.download(q, "T", "S1 E1")
        self.assertEqual((d["percent"], d["seconds"], d["state"], d["quality"]), (75, 93630, "loading", "HD"))
        d = tabs.download({"status": "completed", "trackedDownloadStatus": "warning", "statusMessages": [{"messages": ["No files"]}]}, "T", "")
        self.assertEqual((d["state"], d["why"], d["percent"]), ("stuck", "No files", 0))


class UpdatesTest(Case):
    def updates(self, app, running, releases=(), hub=()):
        fake = self.fake({"/repos/": (200, [{"tag_name": t, "published_at": "2026-12-01T00:00:00Z", "body": b} for t, b in releases]), "/v2/": (200, {"results": [{"name": t, "last_updated": "2026-12-01"} for t in hub]})})
        query = lambda q: [{"metric": {"image_spec": i}} for i in running] if "container_info" in q else [{"metric": {"kubelet_version": "v1.34.3+k3s1"}}]
        return tabs.Updates([{"id": "x", "name": "X", **app}], h.ask, query, {}, fake.url, fake.url), fake

    def test_ways_to_write_an_image(self):
        for text, want in (("docker.io/library/python:3.15.3-alpine3.25", ("python", "3.15.3-alpine3.25")), ("linuxserver/sonarr:4.0.20@sha256:ab", ("linuxserver/sonarr", "4.0.20")),
                           ("host:5000/x", ("host:5000/x", "latest")), ("ghcr.io/a/b:v1", ("ghcr.io/a/b", "v1"))):
            self.assertEqual(tabs.split(text), want)

    def test_a_new_version_with_the_notes_in_between(self):
        u, _ = self.updates({"image": "a/b", "notes": "a/b"}, ["a/b:v3.4.1"], [("v3.10.0", "## New\n- **Breaking** change"), ("v3.4.2", "Fix"), ("v3.4.1", "Old"), ("v4.0.0-rc1", "Soon")])
        one = u.read()["apps"][0]
        self.assertEqual((one["state"], one["newest"], one["step"], one["behind"], one["careful"]), ("new", "v3.10.0", "medium", 2, True))
        self.assertEqual([(n["version"], n["text"]) for n in one["notes"]], [("v3.10.0", "New\n• Breaking change"), ("v3.4.2", "Fix")])

    def test_only_tags_of_the_same_kind_count(self):
        u, _ = self.updates({"image": "python", "hub": True, "tag": r"\d+\.\d+\.\d+-alpine3\.\d+"}, ["python:3.15.3-alpine3.25"], hub=["3.16.0", "3.16.0a1-alpine3.25", "3.15.3-alpine3.25"])
        self.assertEqual(u.read()["apps"][0]["state"], "current")

    def test_a_version_shows_without_its_notes(self):
        h.log.setLevel("CRITICAL")
        self.addCleanup(h.log.setLevel, "NOTSET")
        u, fake = self.updates({"image": "a/b", "hub": True, "notes": "a/b"}, ["a/b:1.0.0"], hub=["1.0.2"])
        fake.routes["/repos/"] = (404, {})
        one = u.read()["apps"][0]
        self.assertEqual((one["state"], one["newest"], one["notes"]), ("new", "1.0.2", []))

    def test_a_tag_that_moves_is_not_compared(self):
        u, _ = self.updates({"image": "a/b", "hub": True}, ["a/b:2"], hub=["2.5.14"])
        self.assertEqual(u.read()["apps"][0]["state"], "follows")

    def test_newest_is_looked_up_twice_a_day_and_kept_when_it_fails(self):
        h.log.setLevel("CRITICAL")
        self.addCleanup(h.log.setLevel, "NOTSET")
        u, fake = self.updates({"image": "a/b", "notes": "a/b"}, ["a/b:v1.0.0"], [("v1.0.1", "")])
        now = [1000.0]
        u.clock = lambda: now[0]
        u.read(), u.read()
        self.assertEqual(len(fake.seen), 1)
        fake.routes["/repos/"] = (403, {})
        now[0] += tabs.HALF_DAY
        self.assertEqual(u.read()["apps"][0]["newest"], "v1.0.1")
        self.assertGreater(u.quiet, now[0])

    def test_every_app_in_the_list_is_complete(self):
        for app in SITE["updates"]:
            self.assertTrue({"id", "name", "about"} <= set(app) and ("image" in app or app.get("from") in ("nodes", "jellyfin", "ollama", "open-webui")) and (app.get("hub") or "notes" in app) and ("file" in app or "tip" in app), app["id"])
            if "file" in app:
                self.assertTrue((HERE.parents[2] / app["file"]).is_file(), app["file"])
            if "image" in app and "file" in app and not app["file"].endswith("Chart.yaml"):
                self.assertIn(app["image"] + ":", (HERE.parents[2] / app["file"]).read_text())


class GpuTest(Case):
    def test_no_card_and_a_card(self):
        numbers = {}
        fake = self.fake({"/api/v1/query": lambda p: (200, {"data": {"result": next(([{"metric": {}, "value": [0, v]}] for k, v in numbers.items() if k in p), [])}})})
        deep = h.Deep(fake.url, [])
        self.assertIsNone(tabs.gpu(deep))
        numbers |= {"memory_total": "24", "busy": "5"}
        card = tabs.gpu(deep)
        self.assertEqual((card["total"], card["busy"], card["power"], card["who"]), (24, 5, None, []))


class PageFiles(unittest.TestCase):
    def test_every_tab_has_a_picture_that_fits_in_the_cluster(self):
        names = set(re.findall(r'\["(\w+)", \d+\]', re.search(r"const SCENES = .*", (HERE / "page/home.js").read_text())[0]))
        served = {r[8:-5] for r in h.FILES if r.startswith("/scenes/")}
        maps = {f"{n}-map" for n in re.findall(r'"(\w+)"', re.search(r"const MAPS = .*", (HERE / "page/sky.js").read_text())[0])}
        self.assertEqual(names - {"city"} | maps, served)  # the city has its own folder
        files = [HERE / "scenes" / f"{n}.webp" for n in served]
        self.assertLess(sum(f.stat().st_size for f in files), 900_000, "a ConfigMap holds 1 MiB")
        listed = (HERE / "kustomization.yaml").read_text()
        for f in files:
            self.assertEqual(f.read_bytes()[8:12], b"WEBP")
            self.assertIn(f"scenes/{f.name}", listed)

    def test_every_page_file_is_deployed(self):
        listed = (HERE / "kustomization.yaml").read_text(encoding="utf-8")
        for folder, name, _ in h.FILES.values():
            self.assertIn(f"- {folder}/{name}\n", listed)
        for path in (HERE / "page").iterdir():
            self.assertIn(("page", path.name), [f[:2] for f in h.FILES.values()])

    def test_every_id_is_used_once(self):
        ids = re.findall(r'\bid="([\w-]+)"', (HERE / "page/index.html").read_text())
        self.assertEqual(sorted(ids), sorted(set(ids)))

    def test_choices_are_the_same_on_the_page(self):
        text = (HERE / "page" / "looks.js").read_text(encoding="utf-8")
        for key, options in h.CHOICES.items():
            self.assertIn(f"{key}: {json.dumps(list(options))}", text)

    def test_the_city_is_whole(self):
        for f in (HERE / "city").glob("*.webp"):  # Git must not change line endings in a picture
            self.assertEqual(int.from_bytes(f.read_bytes()[4:8], "little") + 8, f.stat().st_size, f.name)

    def test_every_configmap_fits(self):
        for part in (HERE / "kustomization.yaml").read_text(encoding="utf-8").split("  - name: ")[1:]:
            files = re.findall(r"^      - (\S+)$", part, re.M)
            self.assertLess(sum((HERE / f).stat().st_size for f in files), 1024 * 1024, part.split()[0])

    def test_no_private_address_and_nothing_from_the_internet(self):
        for path in [HERE / "homepage.py", HERE / "site.json", *(HERE / "page").iterdir()]:
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"\b(10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+", path.name)
            if path.parent.name == "page":
                self.assertNotIn("https://", text, path.name)


class DeploymentTest(unittest.TestCase):
    def test_one_program_number(self):
        # Two of them, easily left by a merge, stop Argo CD from deploying the page at all
        text = (HERE / "deployment.yaml").read_text(encoding="utf-8")
        self.assertEqual(len(re.findall(r"^ *homepage/program:", text, re.M)), 1)


if __name__ == "__main__":
    unittest.main()
