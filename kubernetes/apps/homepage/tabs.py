"""What the Media, Updates and AI tabs show. It is only asked while somebody looks, except for the
newest versions: those are looked up twice a day. `ask` comes from homepage.py and follows no redirect."""

import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

log = logging.getLogger("homepage")

ID = re.compile(r"[0-9a-f]{32}")
POSTER_LIMIT, POSTERS = 1024 * 1024, 120
DAYS = 21                    # how far ahead the calendar looks
HALF_DAY, HOUR = 12 * 3600, 3600
NOTES, NOTE = 6, 2400        # versions with notes for one app, and characters for one


# ---------- media ----------

class MediaTab:
    """`media` holds the keys and addresses. Each app may be missing or silent without hiding the others."""

    def __init__(self, media, ask, fetch, prowlarr, clock=time.time):
        self.media, self.ask, self.fetch, self.prowlarr, self.clock = media, ask, fetch, prowlarr, clock
        self.known, self.posters = set(), {}

    def read(self):
        out = {"keys": [], "failed": [], "playing": [], "new": [], "counts": None, "loading": [], "soon": [], "missing": {}, "disks": [], "health": []}
        for name, read in (("jellyfin", self._jellyfin), ("sonarr", self._shows), ("radarr", self._movies), ("prowlarr", self._indexers)):
            key = self.media.key(name)
            if not key:
                continue
            out["keys"].append(name)
            try:
                read(key, out)
            except Exception as err:  # one app must not hide the others
                log.warning("media tab, %s: %s", name, type(err).__name__)
                out["failed"].append(name)
        out["soon"].sort(key=lambda s: s["at"])
        out["loading"].sort(key=lambda d: (d["state"] != "stuck", -(d["percent"] or 0)))
        out["loading"], out["soon"] = out["loading"][:40], out["soon"][:40]
        disks = {(d["free"], d["total"]): d for d in out["disks"]}  # both apps see the same share
        out["disks"] = list(disks.values())
        self.known = {p["poster"] for p in out["playing"] + out["new"] if p["poster"]}
        return out

    # -- Jellyfin --

    @staticmethod
    def _poster(item):
        """An episode shows the poster of its show."""
        if item.get("SeriesId"):
            found = item["SeriesId"] if item.get("SeriesPrimaryImageTag") else None
        else:
            found = item.get("Id") if (item.get("ImageTags") or {}).get("Primary") else None
        return found if found and ID.fullmatch(str(found)) else None

    def _jellyfin(self, key, out):
        base, head = self.media.jellyfin, {"Authorization": f'MediaBrowser Token="{key}"'}
        for s in self.ask(f"{base}/Sessions", head):
            item = s.get("NowPlayingItem")
            if not item:
                continue
            play = s.get("PlayState") or {}
            total, at = item.get("RunTimeTicks") or 0, play.get("PositionTicks") or 0
            show = item.get("SeriesName")
            out["playing"].append({"title": str(show or item.get("Name", "?"))[:120], "about": episode(item) if show else year(item), "poster": self._poster(item),
                                   "percent": round(at / total * 100) if total else None, "minutes_left": round((total - at) / 6e8) if total else None,
                                   "paused": play.get("IsPaused") is True, "converted": play.get("PlayMethod") == "Transcode"})
        counts = self.ask(f"{base}/Items/Counts", head)
        out["counts"] = {k: int(counts.get(name) or 0) for k, name in (("movies", "MovieCount"), ("shows", "SeriesCount"), ("episodes", "EpisodeCount"))}
        query = urllib.parse.urlencode({"Recursive": "true", "IncludeItemTypes": "Movie,Episode", "SortBy": "DateCreated", "SortOrder": "Descending", "Limit": 60, "Fields": "DateCreated"})
        groups = {}
        for item in self.ask(f"{base}/Items?{query}", head)["Items"]:
            groups.setdefault(item.get("SeriesId") or item.get("Id"), []).append(item)
        for items in list(groups.values())[:14]:
            first, show = items[0], items[0].get("SeriesName")
            out["new"].append({"title": str(show or first.get("Name", "?"))[:120], "poster": self._poster(first), "at": first.get("DateCreated"),
                               "about": (f"{len(items)} episodes" if len(items) > 1 else episode(first)) if show else year(first)})

    def poster(self, key):
        """(kind, picture) of something that is on the tab now, or None. Nothing else is asked for."""
        if key in self.posters:
            return self.posters[key]
        if key not in self.known:
            return None
        kind, body = self.fetch(f"{self.media.jellyfin}/Items/{key}/Images/Primary?fillHeight=420&quality=85", POSTER_LIMIT)
        if kind not in ("image/jpeg", "image/png", "image/webp"):
            return None
        while len(self.posters) >= POSTERS:
            self.posters.pop(next(iter(self.posters)), None)
        self.posters[key] = (kind, body)
        return kind, body

    # -- Sonarr, Radarr, Prowlarr --

    def _span(self):
        now = datetime.fromtimestamp(self.clock(), timezone.utc)
        return urllib.parse.urlencode({"start": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "end": (now + timedelta(days=DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")})

    def _app(self, name, base, head, out):
        """What Sonarr and Radarr have in common."""
        out["missing"][name] = int(self.ask(f"{base}/api/v3/wanted/missing?pageSize=1&monitored=true", head).get("totalRecords") or 0)
        spaces = self.ask(f"{base}/api/v3/diskspace", head)
        for folder in self.ask(f"{base}/api/v3/rootfolder", head):
            path = str(folder.get("path", ""))
            inside = [d for d in spaces if d.get("totalSpace") and path.startswith(str(d.get("path", "?")))]
            if inside:
                d = max(inside, key=lambda d: len(d["path"]))
                out["disks"].append({"path": d["path"], "free": d["freeSpace"], "total": d["totalSpace"]})
        self._health(name, self.ask(f"{base}/api/v3/health", head), out)

    @staticmethod
    def _health(name, answer, out):
        out["health"] += [{"app": name.capitalize(), "bad": h.get("type") == "error", "text": str(h.get("message", ""))[:300]} for h in answer if h.get("type") in ("warning", "error")][:10]

    def _shows(self, key, out):
        base, head = self.media.sonarr, {"X-Api-Key": key}
        for e in self.ask(f"{base}/api/v3/calendar?includeSeries=true&{self._span()}", head):
            if e.get("airDateUtc"):
                out["soon"].append({"title": str((e.get("series") or {}).get("title", "?"))[:120], "about": f'S{e.get("seasonNumber", "?")} E{e.get("episodeNumber", "?")}', "at": e["airDateUtc"], "kind": "show", "have": e.get("hasFile") is True})
        packs = {}
        for q in self.ask(f"{base}/api/v3/queue?pageSize=200&includeSeries=true&includeEpisode=true", head)["records"]:
            packs.setdefault(q.get("downloadId") or q.get("id"), []).append(q)
        for records in packs.values():  # a whole season is one download with a record for each episode
            q, e = records[0], records[0].get("episode") or {}
            about = f'S{e.get("seasonNumber", "?")}, {len(records)} episodes' if len(records) > 1 else f'S{e.get("seasonNumber", "?")} E{e.get("episodeNumber", "?")}' if e else ""
            out["loading"].append(download(q, (q.get("series") or q).get("title", "?"), about))
        self._app("sonarr", base, head, out)

    def _movies(self, key, out):
        base, head = self.media.radarr, {"X-Api-Key": key}
        now = datetime.fromtimestamp(self.clock(), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        for m in self.ask(f"{base}/api/v3/calendar?{self._span()}", head):
            dates = sorted((m[k], words) for k, words in (("digitalRelease", "To stream"), ("physicalRelease", "On disc"), ("inCinemas", "In cinemas")) if m.get(k) and m[k] >= now)
            if dates:
                out["soon"].append({"title": str(m.get("title", "?"))[:120], "about": dates[0][1], "at": dates[0][0], "kind": "movie", "have": m.get("hasFile") is True})
        for q in self.ask(f"{base}/api/v3/queue?pageSize=100&includeMovie=true", head)["records"]:
            movie = q.get("movie") or q
            out["loading"].append(download(q, movie.get("title", "?"), str(movie.get("year") or "")))
        self._app("radarr", base, head, out)

    def _indexers(self, key, out):
        self._health("prowlarr", self.ask(f"{self.prowlarr}/api/v1/health", {"X-Api-Key": key}), out)


def episode(item):
    return f'S{item.get("ParentIndexNumber", "?")} E{item.get("IndexNumber", "?")}'


def year(item):
    return str(item.get("ProductionYear") or "")


def download(q, title, about):
    size, left, status = q.get("size") or 0, q.get("sizeleft") or 0, q.get("status")
    stuck = q.get("trackedDownloadStatus") in ("warning", "error") or status in ("warning", "failed", "downloadClientUnavailable")
    state = "stuck" if stuck else {"paused": "paused", "queued": "queued", "delay": "queued", "completed": "filing"}.get(status, "loading")
    why = next((str(m) for s in q.get("statusMessages") or [] for m in s.get("messages") or []), "") or str(q.get("errorMessage") or "")
    at = re.fullmatch(r"(?:(\d+)\.)?(\d+):(\d+):(\d+)(?:\.\d+)?", str(q.get("timeleft") or ""))
    days, hours, minutes, seconds = (int(x or 0) for x in at.groups()) if at else (0, 0, 0, 0)
    return {"title": str(title)[:120], "about": about, "state": state, "why": why[:240] if stuck else "", "size": size, "percent": round((1 - left / size) * 100) if size else 0,
            "seconds": days * 86400 + hours * 3600 + minutes * 60 + seconds if at and state == "loading" else None,
            "quality": str(((q.get("quality") or {}).get("quality") or {}).get("name") or "")}


# ---------- updates ----------

VERSION = r"v?\d+(?:\.\d+){1,3}"
RUNNING = 'group by (image_spec, image) ({__name__=~"kube_pod_container_info|kube_pod_init_container_info"})'


def numbers(text):
    return tuple(int(n) for n in re.findall(r"\d+", text))


def split(image):
    """("linuxserver/sonarr", "4.0.20") from any way to write an image."""
    name, _, _ = image.partition("@")
    head, colon, tag = name.rpartition(":")
    if not colon or "/" in tag:
        head, tag = name, "latest"
    return re.sub(r"^(docker\.io/)?(library/)?", "", head), tag


def step(have, newest):
    """How far it is: "big", "medium" or "small" for the first, second or a later number."""
    a, b = numbers(have), numbers(newest)
    return next((("big", "medium")[i] if i < 2 else "small" for i, (x, y) in enumerate(zip(a, b)) if x != y), "small")


def plain(markdown):
    """Release notes as plain lines."""
    text = re.sub(r"<!--.*?-->|<details>.*?</details>", "", markdown.replace("\r", ""), flags=re.S)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)|<[^>\n]{1,300}>", "", text)
    text = re.sub(r"\[([^\]\n]*)\]\([^)\n]*\)", r"\1", text)
    text = re.sub(r"^\s*#+\s*", "", text, flags=re.M)
    text = re.sub(r"^(\s*)[*+-] ", r"\1• ", text, flags=re.M)
    text = re.sub(r"\*\*|__|`", "", text)
    text = re.sub(r"\n\s*\n+", "\n", text).strip()
    return text if len(text) <= NOTE else text[:NOTE].rsplit("\n", 1)[0] + "\n…"


class Updates:
    """Which version of each app in site.json runs, and which is the newest. The running ones come
    from Prometheus or from the app itself. It only looks: a new version still needs my pull request."""

    GITHUB, HUB = "https://api.github.com", "https://hub.docker.com"

    def __init__(self, apps, ask, query, asked, github=None, hub=None, clock=time.time):
        self.apps, self.ask, self.query, self.asked, self.clock = apps, ask, query, asked, clock
        self.github, self.hub = github or self.GITHUB, hub or self.HUB
        self.found, self.tried, self.quiet = {}, {}, 0

    # -- what runs --

    def running(self):
        have, seen = {}, None
        try:
            seen = {}
            for row in self.query(RUNNING):
                name, tag = split(row["metric"].get("image_spec") or row["metric"].get("image") or "")
                seen.setdefault(name, set()).add(tag)
            nodes = {row["metric"].get("kubelet_version", "") for row in self.query("group by (kubelet_version) (kube_node_info)")}
        except Exception as err:  # Prometheus is away: the other half still shows
            log.warning("updates, running: %s", type(err).__name__)
            nodes = set()
        for app in self.apps:
            try:
                if "image" in app:
                    have[app["id"]] = sorted((seen or {}).get(app["image"], ()), key=numbers)
                elif app.get("from") == "nodes":
                    have[app["id"]] = sorted(nodes - {""}, key=numbers)
                else:
                    version = self.asked[app["from"]]()
                    have[app["id"]] = [str(version)] if version else []
            except Exception as err:
                log.warning("updates, %s: %s", app["id"], type(err).__name__)
                have[app["id"]] = []
        return have

    # -- what there is --

    def releases(self, repo):
        if self.clock() < self.quiet:
            raise OSError("GitHub asked for a break")
        try:
            answer = self.ask(f"{self.github}/repos/{repo}/releases?per_page=40", {"Accept": "application/vnd.github+json"})
        except urllib.error.HTTPError as err:
            if err.code in (403, 429):  # 60 questions an hour without a key, for the whole house
                self.quiet = self.clock() + HOUR
            raise
        return [{"tag": str(r["tag_name"]), "at": r.get("published_at"), "text": r.get("body") or "", "url": f"https://github.com/{repo}/releases"} for r in answer if not r.get("draft") and not r.get("prerelease")]

    def tags(self, app):
        query = urllib.parse.urlencode({"page_size": 100, "ordering": "last_updated", **({"name": app["find"]} if "find" in app else {})})
        path = app["image"] if "/" in app["image"] else f'library/{app["image"]}'
        return [{"tag": str(t["name"]), "at": t.get("last_updated")} for t in self.ask(f"{self.hub}/v2/repositories/{path}/tags?{query}")["results"]]

    def look(self, app):
        """The newest version, and the release notes from the last ones."""
        try:
            notes = self.releases(app["notes"]) if "notes" in app else []
        except Exception as err:
            if not app.get("hub"):
                raise
            log.warning("updates, notes of %s: %s", app["id"], type(err).__name__)  # the version itself is still known
            notes = []
        choice = self.tags(app) if app.get("hub") else notes
        shape = re.compile(app.get("tag") or VERSION)
        fits = [c for c in choice if shape.fullmatch(c["tag"])]
        if not fits:
            raise ValueError("no version found")
        best = max(fits, key=lambda c: numbers(c["tag"]))
        return {"tag": best["tag"], "at": best["at"], "seen": self.clock(), "notes": [n for n in notes if re.match(VERSION, n["tag"])]}

    def refresh(self):
        for app in self.apps:
            old = self.found.get(app["id"])
            if (old and self.clock() - old["seen"] < HALF_DAY) or self.clock() - self.tried.get(app["id"], -HOUR) < HOUR:
                continue
            self.tried[app["id"]] = self.clock()
            try:
                self.found[app["id"]] = self.look(app)
            except Exception as err:
                log.warning("updates, newest %s: %s", app["id"], type(err).__name__)

    # -- both together --

    def read(self):
        self.refresh()
        have = self.running()
        return {"apps": [self.one(app, have.get(app["id"], []), self.found.get(app["id"])) for app in self.apps]}

    def one(self, app, have, found):
        out = {"id": app["id"], "name": app["name"], "about": app.get("about", ""), "tip": app.get("tip", ""), "file": app.get("file", ""), "have": have, "newest": None, "at": None, "state": "unknown", "step": "", "notes": [], "careful": False,
               "link": app.get("link") or (f'https://github.com/{app["notes"]}/releases' if "notes" in app else "")}
        if not found:
            return out
        out.update(newest=found["tag"], at=found["at"])
        if not have:
            return out
        oldest = have[0]
        now, best = numbers(oldest), numbers(found["tag"])
        if len(now) < 2:  # "2" or "latest" follows along by itself
            out["state"] = "follows"
            return out
        out["state"] = "new" if best > now else "current"
        if out["state"] == "new":
            out["step"] = step(oldest, found["tag"])
            size = min(3, len(now))
            later = [n for n in found["notes"] if now[:size] < numbers(n["tag"])[:size] <= best[:size]]
            later.sort(key=lambda n: numbers(n["tag"]), reverse=True)
            out["behind"] = len(later)
            out["careful"] = any(re.search(r"\bbreaking\b", n["text"], re.I) and not re.search(r"\bno breaking\b", n["text"], re.I) for n in later)
            out["notes"] = [{"version": n["tag"], "at": n["at"], "text": plain(n["text"])} for n in later[:NOTES]]
        return out


# ---------- the graphics card ----------

GPU = {"busy": "busy_percent", "used": "memory_used_bytes", "total": "memory_total_bytes", "temperature": "temperature_celsius", "power": "power_watts", "limit": "power_limit_watts", "encoder": "encoder_percent"}
WHO = "sum by (program) (homelab_gpu_program_memory_bytes)"


def gpu(deep):
    """The card now, or None when megatron doesn't send its numbers."""
    got = deep.many({**{k: f"max(homelab_gpu_{name})" for k, name in GPU.items()}, "who": WHO})
    if not got["total"]:
        return None
    return {**{k: got[k][0][1] if got[k] else None for k in GPU}, "who": [{"name": labels.get("program", "?"), "used": v} for labels, v in sorted(got["who"], key=lambda r: -(r[1] or 0)) if v]}


def gpu_graphs(deep, name, times):
    def work():
        got = deep.many({**{k: f"max(homelab_gpu_{GPU[k]})" for k in ("busy", "encoder", "temperature", "power", "used")}, "who": WHO}, span)
        first = lambda k: got[k][0][1] if got[k] else None
        return {**times(span), **{k: first(k) for k in ("busy", "encoder", "temperature", "power", "used")}, "who": [{"name": labels.get("program", "?"), "values": line} for labels, line in sorted(got["who"], key=lambda r: r[0].get("program", ""))]}
    span, _, seconds = deep.span(name)
    return deep.shared(("gpu", name), seconds, work)
