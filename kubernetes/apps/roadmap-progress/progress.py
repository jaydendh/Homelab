"""Counts finished and open tasks in a private GitHub repository (the roadmap).

The dashboard has only numbers and the names of areas (files) and sections (headings). The text of
the tasks is in /tasks.json alone, for my homepage's city. It never returns or logs the key or the
repository's name, and never logs a task's text.

    GET /dashboard.json  ->  {"error": <fixed text or null>, "read_at": <epoch seconds or null>,
                              "data": null or {"done", "total", "percent", "sections_done",
                              "sections_total", "nearly", "weeks", "areas"}}
                             always status 200
    GET /tasks.json      ->  {"error", "read_at", "areas": null or [{"name", "sections": [{"name",
                              "tasks": [[<finished>, <text>], ...]}]}]}, in the dashboard's order
    GET /healthz         ->  ok
    GET /  /dashboard.css  /dashboard.js
                         ->  the dashboard page: three files that sit next to this one, read once
                             at the start (a missing file stops the program). Only these exact
                             paths exist, and no part of a request is ever used to open a file.

Every answer carries X-Content-Type-Options: nosniff. The page also carries a policy that allows
no inline script or style and no connection but to this server.

The weeks come from the roadmap's Git history: for each of the last 12 Mondays the program
reads the version of that day through GitHub's API. The Secret's files "repo" and "token"
are read from /secret before every check. Standard library only.
"""
import copy
import json
import logging
import os
import re
import signal
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo

API = "https://api.github.com"
SECRET_DIR = "/secret"
PORT = 8080

TIMEOUT = 10  # seconds, for each request
MAX_FILE_BYTES = 1024 * 1024
MAX_LISTING_BYTES = 4 * 1024 * 1024
MAX_FILES = 50
OK_RETRY = 600  # seconds until the next try after a success
FAIL_RETRY = 60  # seconds until the next try after a failure
OLD_AFTER = 1800  # seconds after which numbers come with the reason for the failures since
WEEKS = 12
MAX_COMMIT_BYTES = 256 * 1024  # a commit answer holds one commit, so it is small
HEADING_MAX = 80
TASK_MAX = 600
PAGE_DIR = os.path.dirname(os.path.abspath(__file__))
PAGE_FILES = {  # request path -> (file name, content type)
    "/": ("index.html", "text/html; charset=utf-8"),
    "/dashboard.css": ("dashboard.css", "text/css; charset=utf-8"),
    "/dashboard.js": ("dashboard.js", "text/javascript; charset=utf-8"),
}
PAGE_POLICY = ("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
               "base-uri 'none'; form-action 'none'")
RETRY_AFTER_CRASH = 60
SKIPPED = {"readme.md", "roadmap.md", "log.md", "focus.md", "inbox.md"}

NO_KEY = "no key yet"
REFUSED = "GitHub refused the key"
NOT_FOUND = "the roadmap was not found"
CANT_READ = "GitHub can't be read"
NOT_READ = "not read yet"
NO_HEADING = "Without a heading"

log = logging.getLogger("roadmap-progress")

_TASK = re.compile(r"[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\](?:[ \t]|$)")
# A code block may start after list markers ("- ```bash"). Groups of _FENCE: the markers and
# indent before the fence, the fence, the rest of the line.
_MARKERS = re.compile(r"(?:[ \t]*(?:[-*+]|\d+[.)])(?=[ \t]))*[ \t]*")
_FENCE = re.compile("(" + _MARKERS.pattern + r")(`{3,}|~{3,})(.*)$")
_HEADING = re.compile(r" {0,3}#{1,6}(?: |$)")
_CLOSING_HASHES = re.compile(r"(?:^|[ \t]+)#+[ \t]*$")
# A link or image: text that may hold one level of [brackets], then an address that may hold
# (parentheses) or be written <like this>. Nested links need more than one pass.
_LINK = re.compile(r"!?\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\((?:\s*<[^<>]*>[^()]*|(?:[^()]|\([^()]*\))*)\)")
# _so_, but not an underscore inside a word, as in snake_case
_ITALICS = re.compile(r"(^|[\s(])_(?=\S)([^_]*[^_\s])_(?=$|[\s).,:;!?])")
HEADING_RAW_MAX = 2000  # a longer raw heading is cut first, so hostile lines stay fast
_SHA = re.compile(r"[0-9a-fA-F]{40,64}")
_REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
_TOKEN = re.compile(r"[\x21-\x7e]+")
_LINE_END = re.compile(r"\r\n|\r|\n")


class ApiError(Exception):
    """A failure with one of the fixed texts."""

    def __init__(self, text):
        super().__init__(text)
        self.text = text


def heading_text(raw):
    """The text after a heading's opening #s, as plain text, at most 80 characters."""
    text = raw.strip()
    return _plain(_CLOSING_HASHES.sub("", text[:HEADING_RAW_MAX]), len(text) > HEADING_RAW_MAX,
                  HEADING_MAX) or NO_HEADING


def task_text(raw):
    """The text after a task's box, as plain text, at most 600 characters."""
    text = raw.strip()
    text = _plain(text[:HEADING_RAW_MAX], len(text) > HEADING_RAW_MAX, TASK_MAX)
    return _ITALICS.sub(r"\1\2", text)


def _plain(text, cut, most):
    """Markdown as plain text on one line. cut: whether the end of `text` is missing."""
    while True:  # the address of a link is not shown; nested links go one level per pass
        plain = _LINK.sub(r"\1", text)
        if plain == text:
            break
        text = plain
    if cut and "](" in text:  # the cut may have opened a link's address: drop it from there
        text = text[:text.rindex("](")]
    for mark in ("*", "`", "~~"):
        text = text.replace(mark, "")
    text = " ".join(text.split())
    if len(text) > most:
        text = text[:most].rstrip() + "\u2026"
    return text


def count_sections(text):
    """Return [(heading, done, total)] in file order, for headings with tasks outside code blocks."""
    return [s[:3] for s in read_sections(text)]


def read_sections(text):
    """The same as count_sections, with the tasks as a fourth part: [(finished, text), ...]."""
    sections = []
    name = NO_HEADING
    current = None  # the section that takes the next task; None until there is one
    fence = None  # (character, length, column) while inside a code block
    item = 0  # the column where the text of the current list item starts
    for line in _LINE_END.split(text):
        line = line.expandtabs(4)
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip())
        m = _FENCE.match(line)
        if fence:
            char, length, column = fence
            if indent >= column:
                if m and not m.group(1).strip() and m.group(2)[0] == char \
                        and len(m.group(2)) >= length and not m.group(3).strip():
                    fence = None
                continue
            fence = None  # the list item ended, and its code block with it
        markers = _MARKERS.match(line).group()
        item = len(markers) if markers.strip() else min(item, indent)
        heading = _HEADING.match(line)
        if heading:
            name, current = heading_text(line[heading.end():]), None
            continue
        task = _TASK.match(line)
        if task:
            if current is None:
                current = [name, 0, 0, []]
                sections.append(current)
            current[2] += 1
            ticked = line[line.index("[") + 1] in "xX"
            current[1] += ticked
            current[3].append((ticked, task_text(line[task.end():])))
        if m and not (m.group(2)[0] == "`" and "`" in m.group(3)):
            fence = (m.group(2)[0], len(m.group(2)), item)
    return [tuple(s) for s in sections]


def count_tasks(text):
    """Return (done, total) for the task lines outside code blocks."""
    sections = count_sections(text)
    return sum(s[1] for s in sections), sum(s[2] for s in sections)


def mondays(now, zone, count=WEEKS):
    """The last `count` Mondays at 00:00 in `zone` as UTC times, oldest first.

    The last one is the Monday of the week that holds `now` (epoch seconds). It counts
    calendar days, not 7 * 24 hours, so that a change of summer time doesn't move them.
    """
    local = datetime.fromtimestamp(now, zone)
    monday = local.date() - timedelta(days=local.weekday())
    result = []
    for weeks_back in range(count - 1, -1, -1):
        day = monday - timedelta(weeks=weeks_back)
        midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
        result.append(midnight.astimezone(timezone.utc))
    return result


def area_name(filename):
    """work-notes.md -> Work notes"""
    stem = filename[:-3] if filename.lower().endswith(".md") else filename
    name = stem.replace("-", " ").replace("_", " ").strip()
    if not name:
        return filename
    return name[0].upper() + name[1:]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # the answer then counts as an error


def _opener():
    # No proxy from the environment, no redirects: the key only goes to the API address.
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def _get(opener, url, token, accept, limit):
    request = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + token,
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "roadmap-progress",
    })
    try:
        with opener.open(request, timeout=TIMEOUT) as answer:
            if answer.status != 200:
                raise ApiError(CANT_READ)
            data = answer.read(limit + 1)
            if answer.length:  # the connection dropped before Content-Length was reached
                raise ApiError(CANT_READ)
    except urllib.error.HTTPError as e:
        e.close()
        if e.code in (401, 403):
            raise ApiError(REFUSED) from None
        if e.code == 404:
            raise ApiError(NOT_FOUND) from None
        raise ApiError(CANT_READ) from None
    except ApiError:
        raise
    except Exception:
        raise ApiError(CANT_READ) from None
    if len(data) > limit:
        raise ApiError(CANT_READ)
    return data


def _eligible(entries):
    """The roadmap's files in a listing as {name: blob sha}. Raises ApiError."""
    if not isinstance(entries, list):
        raise ApiError(CANT_READ)
    files = {}
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("type") != "file":
            continue
        name = entry.get("name")
        if not isinstance(name, str) or not name.lower().endswith(".md"):
            continue
        if name.lower() in SKIPPED:
            continue
        size = entry.get("size")
        if not isinstance(size, int) or isinstance(size, bool) or size > MAX_FILE_BYTES:
            raise ApiError(CANT_READ)
        sha = entry.get("sha")
        if not isinstance(sha, str) or not _SHA.fullmatch(sha):
            raise ApiError(CANT_READ)  # the sha goes into an address, so it must be plain hex
        files[name] = sha.lower()
    if len(files) > MAX_FILES:
        raise ApiError(CANT_READ)
    return files


def _file_done(sections):
    return sum(s[1] for s in sections)


def _state_done(state):
    return sum(_file_done(sections) for sections in state.values())


class _Reader:
    """Reads versions of the roadmap in one round. Every address is built here.

    The old caches are only read. What this round used goes to self.commits and
    self.blobs, which then replace the old ones, so they never hold more than that.
    """

    def __init__(self, api, repo, token, old_commits, old_blobs):
        self.base = "%s/repos/%s" % (api, repo)
        self.token = token
        self.opener = _opener()
        self.old_commits, self.old_blobs = old_commits, old_blobs
        self.commits = {}  # commit sha -> {file name: blob sha}
        self.blobs = {}  # blob sha -> read_sections of the file

    def _json(self, url, limit):
        try:
            return json.loads(_get(self.opener, url, self.token,
                                   "application/vnd.github+json", limit))
        except ValueError:
            raise ApiError(CANT_READ) from None

    def _sections(self, files):
        """{file name: sections}, reading each blob once, now or in an earlier round."""
        result = {}
        for name, sha in files.items():
            if sha not in self.blobs:
                if sha in self.old_blobs:
                    self.blobs[sha] = self.old_blobs[sha]
                else:
                    data = _get(self.opener, "%s/git/blobs/%s" % (self.base, sha), self.token,
                                "application/vnd.github.raw+json", MAX_FILE_BYTES)
                    self.blobs[sha] = read_sections(data.decode("utf-8-sig", "replace"))
            result[name] = self.blobs[sha]
        return result

    def current(self):
        files = _eligible(self._json(self.base + "/contents/", MAX_LISTING_BYTES))
        return self._sections(files)

    def at(self, when):
        """The files of the last commit until `when` (UTC), or None if there was none."""
        stamp = when.strftime("%Y-%m-%dT%H:%M:%SZ")
        commits = self._json("%s/commits?until=%s&per_page=1" % (self.base, stamp),
                             MAX_COMMIT_BYTES)
        if not isinstance(commits, list) or len(commits) > 1:
            raise ApiError(CANT_READ)
        if not commits:
            return None  # the roadmap didn't exist yet
        sha = commits[0].get("sha") if isinstance(commits[0], dict) else None
        if not isinstance(sha, str) or not _SHA.fullmatch(sha):
            raise ApiError(CANT_READ)
        sha = sha.lower()
        if sha not in self.commits:
            if sha in self.old_commits:
                self.commits[sha] = self.old_commits[sha]
            else:
                url = "%s/contents/?ref=%s" % (self.base, sha)
                self.commits[sha] = _eligible(self._json(url, MAX_LISTING_BYTES))
        return self._sections(self.commits[sha])


def _weeks(starts, states):
    """One entry per week from the first that has a commit by its end.

    states[i] is the roadmap on starts[i] (None if there was no commit), and the last
    state is the current one, which ends the last week.
    """
    weeks = []
    for i, start in enumerate(starts):
        end, begin = states[i + 1], states[i]
        if end is None:
            continue
        done = _state_done(end)
        before = _state_done(begin) if begin is not None else 0
        weeks.append({"start": start.isoformat(), "finished": max(0, done - before),
                      "done": done})
    return weeks


def _areas(current, monday_state):
    """The areas with tasks, sorted by name. monday_state: this week's Monday or None."""
    areas = []
    for name, sections in current.items():
        total = sum(s[2] for s in sections)
        if total == 0:
            continue
        done = _file_done(sections)
        week = None  # the file wasn't there on Monday
        if monday_state is not None and name in monday_state:
            week = max(0, done - _file_done(monday_state[name]))
        areas.append({"name": area_name(name), "done": done, "total": total, "week": week,
                      "sections": [{"name": n, "done": d, "total": t} for n, d, t, _ in sections]})
    areas.sort(key=lambda a: (a["name"].casefold(), a["name"]))
    return areas


def _lists(current):
    """The tasks themselves, in the order of _areas."""
    lists = [{"name": area_name(name), "sections": [{"name": s[0], "tasks": s[3]} for s in sections]}
             for name, sections in current.items() if sections]
    lists.sort(key=lambda a: (a["name"].casefold(), a["name"]))
    return lists


def _nearly(areas):
    """The started section with the fewest open tasks (the first on a tie), or None."""
    best = None
    for area in areas:
        for s in area["sections"]:
            left = s["total"] - s["done"]
            if 0 < s["done"] < s["total"] and (best is None or left < best["left"]):
                best = {"name": s["name"], "left": left}
    return best


def fetch_data(api, repo, token, now, zone, old_commits, old_blobs):
    """Read the roadmap and its history. Returns (data, commits, blobs). Raises ApiError.

    data["lists"] holds the tasks' text: it is for /tasks.json and not for the dashboard.

    commits and blobs are the caches for the next round.
    """
    if not _REPO.fullmatch(repo) or any(part in (".", "..") for part in repo.split("/")):
        raise ApiError(NOT_FOUND)
    if not _TOKEN.fullmatch(token):
        raise ApiError(REFUSED)
    reader = _Reader(api, repo, token, old_commits, old_blobs)
    current = reader.current()
    times = mondays(now, zone)
    states = [None] * len(times)
    for i in reversed(range(len(times))):
        states[i] = reader.at(times[i])
        if states[i] is None:
            break  # nothing was there before either, so no need to ask
    states.append(current)
    starts = [t.astimezone(zone).date() for t in times]
    areas = _areas(current, states[-2])
    done = sum(a["done"] for a in areas)
    total = sum(a["total"] for a in areas)
    sections = [s for a in areas for s in a["sections"]]
    data = {"done": done, "total": total, "percent": done * 100 // total if total else 0,
            "sections_done": sum(1 for s in sections if s["done"] == s["total"]),
            "sections_total": len(sections), "nearly": _nearly(areas),
            "weeks": _weeks(starts, states), "areas": areas, "lists": _lists(current)}
    return data, reader.commits, reader.blobs


class Progress:
    def __init__(self, api, secret_dir, clock, zone):
        self.api = api
        self.secret_dir = secret_dir
        self.clock = clock  # epoch seconds: for read_at, the 30 minutes and the weeks
        self.zone = zone
        self._lock = threading.Lock()
        self._data = None
        self._lists = None  # the tasks' text, never in _data
        self._read_at = None
        self._error = NOT_READ
        self._commits = {}
        self._blobs = {}
        self._logged = None

    def _read(self, name):
        try:
            with open(os.path.join(self.secret_dir, name), "rb") as f:
                return f.read(4096).decode("utf-8-sig", "replace").strip()
        except OSError:
            return ""

    def _note(self, message):
        if message != self._logged:  # one line per change, not one per try
            self._logged = message
            log.info("%s", message)

    def refresh(self):
        """Check the roadmap once. Returns the seconds until the next try."""
        repo, token = self._read("repo"), self._read("token")
        if not repo or not token:
            with self._lock:
                self._data, self._lists, self._read_at, self._error = None, None, None, NO_KEY
                self._commits, self._blobs = {}, {}
            self._note("waiting for the key")
            return FAIL_RETRY
        now = self.clock()
        try:
            data, commits, blobs = fetch_data(self.api, repo, token, now, self.zone,
                                              self._commits, self._blobs)
        except ApiError as e:
            error = e.text
        except Exception as e:
            error = CANT_READ
            log.info("unexpected error: %s", type(e).__name__)
        else:
            lists = data.pop("lists")
            with self._lock:  # one step, so that a request never sees old and new mixed
                self._data, self._lists, self._read_at, self._error = data, lists, int(now), None
                self._commits, self._blobs = commits, blobs
            self._note("read the roadmap")
            return OK_RETRY
        with self._lock:
            self._error = error
        self._note("failed: " + error)
        return FAIL_RETRY

    def dashboard(self):
        """The body of /dashboard.json."""
        with self._lock:
            data, read_at, error = self._data, self._read_at, self._error
        if data is None:
            return {"error": error or NOT_READ, "read_at": None, "data": None}
        if self.clock() - read_at <= OLD_AFTER:
            error = None  # fresh numbers come without a note
        elif error is None:
            error = CANT_READ  # old, and nobody has said why
        return {"error": error, "read_at": read_at, "data": copy.deepcopy(data)}

    def tasks(self):
        """The body of /tasks.json."""
        head = self.dashboard()
        with self._lock:
            return {"error": head["error"], "read_at": self._read_at, "areas": self._lists}


def refresh_loop(progress, stop):
    """Run refresh() until stop is set. Survives any error."""
    while not stop.is_set():
        try:
            delay = progress.refresh()
        except Exception:
            delay = RETRY_AFTER_CRASH
        stop.wait(delay)


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        log.info("a request failed")  # the default prints the client's address


def load_pages(folder):
    """Read the page files once. Raises OSError if one is missing: no half-working page."""
    pages = {}
    for path, (name, content_type) in PAGE_FILES.items():
        with open(os.path.join(folder, name), "rb") as f:
            pages[path] = (f.read(), content_type)
    return pages


def make_server(progress, host, port, pages=None):
    if pages is None:
        pages = load_pages(PAGE_DIR)

    class Handler(BaseHTTPRequestHandler):
        timeout = 10  # a stuck client must not hold a thread

        def log_message(self, *args):
            pass  # it would log the client's address

        def send(self, status, body, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if content_type in (page[1] for page in pages.values()):
                self.send_header("Content-Security-Policy", PAGE_POLICY)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/healthz":
                self.send(200, b"ok", "text/plain; charset=utf-8")
            elif path == "/dashboard.json":
                body = json.dumps(progress.dashboard()).encode()
                self.send(200, body, "application/json")
            elif path == "/tasks.json":
                self.send(200, json.dumps(progress.tasks()).encode(), "application/json")
            elif path in pages:  # a fixed table: the request never names a file
                self.send(200, *pages[path])
            else:
                self.send(404, b"not found", "text/plain; charset=utf-8")

    return _Server((host, port), Handler)


def read_zone(name):
    """The time zone called `name`, or UTC (with one log line) if it is missing or unknown."""
    try:
        return ZoneInfo(name)
    except Exception:
        log.info("TIMEZONE is missing or unknown, using UTC")
        return timezone.utc


def main():
    logging.basicConfig(level=logging.INFO, stream=sys.stderr,
                        format="%(asctime)s %(message)s")
    try:
        pages = load_pages(PAGE_DIR)
    except OSError:
        log.error("a page file is missing next to progress.py, stopping")
        sys.exit(1)
    progress = Progress(API, SECRET_DIR, time.time, read_zone(os.environ.get("TIMEZONE")))
    threading.Thread(target=refresh_loop, args=(progress, threading.Event()),
                     daemon=True).start()
    server = make_server(progress, "0.0.0.0", PORT, pages)
    # As process 1 the program ignores SIGTERM unless it handles it. Leave at once.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    log.info("listening on port %d", PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
