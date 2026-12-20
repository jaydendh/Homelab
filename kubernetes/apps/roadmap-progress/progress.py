"""Counts finished and open tasks in a private GitHub repository (the roadmap).

It serves only the totals per area as JSON. It never returns or logs the key,
the repository's name, an area's name or a task's text.

    GET /progress.json  ->  {"areas": [{"name", "done", "total", "percent", "label"}]}
                            or 503 {"error": "<fixed text>"}
    GET /healthz        ->  ok

The Secret's files "repo" and "token" are read from /secret before every check.
Standard library only.
"""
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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

API = "https://api.github.com"
SECRET_DIR = "/secret"
PORT = 8080

TIMEOUT = 10  # seconds, for each request
MAX_FILE_BYTES = 1024 * 1024
MAX_LISTING_BYTES = 4 * 1024 * 1024
MAX_FILES = 50
OK_RETRY = 600  # seconds until the next try after a success
FAIL_RETRY = 60  # seconds until the next try after a failure
STALE_AFTER = 3600  # seconds that old numbers are still served after the last success
RETRY_AFTER_CRASH = 60
SKIPPED = {"readme.md", "roadmap.md", "log.md", "focus.md", "inbox.md"}

NO_KEY = "no key yet"
REFUSED = "GitHub refused the key"
NOT_FOUND = "the roadmap was not found"
CANT_READ = "GitHub can't be read"

log = logging.getLogger("roadmap-progress")

_TASK = re.compile(r"[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\](?:[ \t]|$)")
# A code block may start after list markers ("- ```bash"). Groups of _FENCE: the markers and
# indent before the fence, the fence, the rest of the line.
_MARKERS = re.compile(r"(?:[ \t]*(?:[-*+]|\d+[.)])(?=[ \t]))*[ \t]*")
_FENCE = re.compile("(" + _MARKERS.pattern + r")(`{3,}|~{3,})(.*)$")
_REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
_TOKEN = re.compile(r"[\x21-\x7e]+")
_LINE_END = re.compile(r"\r\n|\r|\n")


class ApiError(Exception):
    """A failure with one of the fixed texts."""

    def __init__(self, text):
        super().__init__(text)
        self.text = text


def count_tasks(text):
    """Return (done, total) for the task lines outside code blocks."""
    done = total = 0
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
        if _TASK.match(line):
            total += 1
            if line[line.index("[") + 1] in "xX":
                done += 1
        if m and not (m.group(2)[0] == "`" and "`" in m.group(3)):
            fence = (m.group(2)[0], len(m.group(2)), item)
    return done, total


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


def fetch_areas(api, repo, token):
    """Read the roadmap and return its areas, sorted by name. Raises ApiError."""
    if not _REPO.fullmatch(repo) or any(part in (".", "..") for part in repo.split("/")):
        raise ApiError(NOT_FOUND)
    if not _TOKEN.fullmatch(token):
        raise ApiError(REFUSED)
    base = "%s/repos/%s/contents/" % (api, repo)
    opener = _opener()
    try:
        entries = json.loads(_get(opener, base, token, "application/vnd.github+json",
                                  MAX_LISTING_BYTES))
    except ValueError:
        raise ApiError(CANT_READ) from None
    if not isinstance(entries, list):
        raise ApiError(CANT_READ)
    names = []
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
        names.append(name)
    if len(names) > MAX_FILES:
        raise ApiError(CANT_READ)
    areas = []
    for name in names:
        data = _get(opener, base + quote(name, safe=""), token,
                    "application/vnd.github.raw+json", MAX_FILE_BYTES)
        done, total = count_tasks(data.decode("utf-8-sig", "replace"))
        if total == 0:
            continue
        percent = done * 100 // total
        areas.append({"name": area_name(name), "done": done, "total": total,
                      "percent": percent, "label": "%d of %d (%d%%)" % (done, total, percent)})
    areas.sort(key=lambda a: (a["name"].casefold(), a["name"]))
    return areas


class Progress:
    def __init__(self, api, secret_dir, clock):
        self.api = api
        self.secret_dir = secret_dir
        self.clock = clock
        self._lock = threading.Lock()
        self._areas = None
        self._last_ok = 0.0
        self._error = CANT_READ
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
                self._areas, self._error = None, NO_KEY
            self._note("waiting for the key")
            return FAIL_RETRY
        try:
            areas = fetch_areas(self.api, repo, token)
        except ApiError as e:
            error = e.text
        except Exception as e:
            error = CANT_READ
            log.info("unexpected error: %s", type(e).__name__)
        else:
            with self._lock:
                self._areas, self._last_ok, self._error = areas, self.clock(), None
            self._note("read the roadmap")
            return OK_RETRY
        with self._lock:
            self._error = error
        self._note("failed: " + error)
        return FAIL_RETRY

    def response(self):
        """Return (status, body) for /progress.json."""
        with self._lock:
            if self._areas is not None and self.clock() - self._last_ok <= STALE_AFTER:
                return 200, {"areas": [dict(a) for a in self._areas]}
            return 503, {"error": self._error or CANT_READ}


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


def make_server(progress, host, port):
    class Handler(BaseHTTPRequestHandler):
        timeout = 10  # a stuck client must not hold a thread

        def log_message(self, *args):
            pass  # it would log the client's address

        def send(self, status, body, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/healthz":
                self.send(200, b"ok", "text/plain; charset=utf-8")
            elif path == "/progress.json":
                status, body = progress.response()
                self.send(status, json.dumps(body).encode(), "application/json")
            else:
                self.send(404, b"not found", "text/plain; charset=utf-8")

    return _Server((host, port), Handler)


def main():
    logging.basicConfig(level=logging.INFO, stream=sys.stderr,
                        format="%(asctime)s %(message)s")
    progress = Progress(API, SECRET_DIR, time.monotonic)
    threading.Thread(target=refresh_loop, args=(progress, threading.Event()),
                     daemon=True).start()
    server = make_server(progress, "0.0.0.0", PORT)
    # As process 1 the program ignores SIGTERM unless it handles it. Leave at once.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    log.info("listening on port %d", PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
