"""Tests for progress.py, against a fake GitHub on a free local port.

Run from the root of the repository:
    python -B -m unittest discover -s kubernetes/apps/roadmap-progress/tests
"""
import contextlib
import hashlib
import io
import json
import logging
import os
import re
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone, tzinfo
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
from urllib.parse import parse_qs
import time

PROGRAM_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, PROGRAM_DIR)
import progress  # noqa: E402

try:
    from zoneinfo import ZoneInfo
    PARIS = ZoneInfo("Europe/Paris")
except Exception:  # this PC has no time zone data; the pod's image has
    PARIS = None

REPO = "someone/private-roadmap"
TOKEN = "tok-SECRET-123"
TASK_SECRET = "buy the SECRETTASK"
BASE = "/repos/%s" % REPO
LISTING = BASE + "/contents/"
COMMITS = BASE + "/commits"
BLOBS = BASE + "/git/blobs/"
UTC = timezone.utc


def ts(month, day, hour=12, year=2026):
    """Epoch seconds of a UTC time."""
    return int(datetime(year, month, day, hour, tzinfo=UTC).timestamp())


NOW = ts(12, 16)  # a Wednesday; its Monday is 2026-12-14


def blob_sha(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def tasks(done, total):
    return b"- [x] t\n" * done + b"- [ ] t\n" * (total - done)


class FakeGitHub:
    """A tiny stand-in for the parts of the GitHub API that the program uses."""

    def __init__(self):
        self.files = {}  # name -> bytes, the current version
        self.history = []  # (epoch seconds, {name: bytes}), oldest first: the commits
        self.entries = None  # listing override for the current version (list of dicts)
        self.ref_entries = {}  # commit sha -> listing override
        self.commits_body = None  # if set, bytes to answer the commits query with
        self.status = None  # if set, every request answers this status
        self.blob_status = {}  # blob sha -> status
        self.redirect_to = None  # if set, every request answers 302 to this
        self.poison = None  # if set, answers carry this address in their url fields
        self.delay = 0
        self.cut = set()  # "listing" or a blob sha: send less than Content-Length says
        self.extra_blobs = {}  # blob sha -> bytes, for blobs that no file has
        self.requests = []  # (path, headers)
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                fake.requests.append((self.path, self.headers))
                if fake.delay:
                    time.sleep(fake.delay)
                if fake.redirect_to:
                    self.send_response(302)
                    self.send_header("Location", fake.redirect_to)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if fake.status:
                    return self.reply(fake.status, b"{}")
                path, _, query = self.path.partition("?")
                if path == LISTING:
                    entries = fake.entries if not query else fake.listing_of(query)
                    if entries is None:
                        return self.reply(404, b"{}")
                    return self.reply(200, json.dumps(entries).encode(),
                                      cut="listing" in fake.cut)
                if path == COMMITS:
                    return self.reply(200, fake.commits_answer(query))
                if path.startswith(BLOBS):
                    sha = path[len(BLOBS):]
                    if sha in fake.blob_status:
                        return self.reply(fake.blob_status[sha], b"{}")
                    data = fake.blobs().get(sha)
                    if data is not None:
                        return self.reply(200, data, cut=sha in fake.cut)
                self.reply(404, b"{}")

            def reply(self, status, body, cut=False):
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body[: len(body) // 2] if cut else body)
                if cut:
                    self.close_connection = True

        class Quiet(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                pass  # the client may hang up on purpose

        self.server = Quiet(("127.0.0.1", 0), Handler)
        self.api = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def commit_sha(self, index):
        """Like GitHub's: it depends on what the commit holds."""
        when, files = self.history[index]
        held = sorted((name, blob_sha(data)) for name, data in files.items())
        return hashlib.sha1(repr((when, held)).encode()).hexdigest()

    def entries_of(self, files):
        entries = []
        for name, data in files.items():
            entry = {"name": name, "type": "file", "size": len(data), "sha": blob_sha(data)}
            if self.poison:
                entry.update(url=self.poison, download_url=self.poison, git_url=self.poison)
            entries.append(entry)
        return entries

    def listing_of(self, query):
        """The answer for contents/?ref=<sha>, or None."""
        sha = query[len("ref="):]
        if sha in self.ref_entries:
            return self.ref_entries[sha]
        for i, (_, files) in enumerate(self.history):
            if self.commit_sha(i) == sha:
                return self.entries_of(files)
        return None

    def commits_answer(self, query):
        if self.commits_body is not None:
            return self.commits_body
        until = parse_qs(query)["until"][0]
        limit = datetime.strptime(until, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC).timestamp()
        found = [i for i, (t, _) in enumerate(self.history) if t <= limit]
        if not found:
            return b"[]"
        commit = {"sha": self.commit_sha(found[-1])}
        if self.poison:
            commit.update(url=self.poison, html_url=self.poison)
        return json.dumps([commit]).encode()

    def blobs(self):
        everything = [self.files] + [files for _, files in self.history]
        found = {blob_sha(data): data for files in everything for data in files.values()}
        found.update(self.extra_blobs)
        return found

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    @property  # the current files are listed unless a test sets its own entries
    def entries(self):
        if self._entries is not None:
            return self._entries
        return self.entries_of(self.files)

    @entries.setter
    def entries(self, value):
        self._entries = value

    def paths(self, prefix):
        """The requested paths that start with `prefix`."""
        return [p for p, _ in self.requests if p.startswith(prefix)]


class FakeClock:
    def __init__(self):
        self.now = float(NOW)

    def __call__(self):
        return self.now


class LogCapture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


class Base(unittest.TestCase):
    def setUp(self):
        self.fake = FakeGitHub()
        self.addCleanup(self.fake.close)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.secret_dir = self.tmp.name
        self.clock = FakeClock()
        self.logs = LogCapture()
        logger = logging.getLogger("roadmap-progress")
        old_level = logger.level
        logger.setLevel(logging.DEBUG)
        logger.addHandler(self.logs)
        self.addCleanup(logger.setLevel, old_level)
        self.addCleanup(logger.removeHandler, self.logs)

    def write_secret(self, repo=REPO, token=TOKEN):
        for name, value in (("repo", repo), ("token", token)):
            if value is not None:
                with open(os.path.join(self.secret_dir, name), "w", newline="", encoding="utf-8") as f:
                    f.write(value)

    def make(self):
        return progress.Progress(self.fake.api, self.secret_dir, self.clock, UTC)


class CountTasks(unittest.TestCase):
    def test_markers_and_states(self):
        text = "- [ ] a\n- [x] b\n* [X] c\n+ [ ] d\n"
        self.assertEqual(progress.count_tasks(text), (2, 4))

    def test_numbered_lists(self):
        self.assertEqual(progress.count_tasks("1. [ ] a\n2. [x] b\n3) [X] c\n"), (2, 3))

    def test_indented_and_nested(self):
        text = "- [ ] a\n  - [x] b\n\t- [ ] c\n      * [x] d\n"
        self.assertEqual(progress.count_tasks(text), (2, 4))

    def test_windows_line_endings(self):
        self.assertEqual(progress.count_tasks("- [ ] a\r\n- [x] b\r\n- [X]\r\n"), (2, 3))

    def test_old_mac_line_endings(self):
        self.assertEqual(progress.count_tasks("- [ ] a\r- [x] b\r"), (1, 2))

    def test_not_tasks(self):
        text = (
            "Remember to tick the [ ] box.\n"
            "- [link](http://x)\n"
            "- [x]no space\n"
            "-[ ] no space before\n"
            "- [] empty\n"
            "- [y] other\n"
            "> - [ ] quote\n"
        )
        self.assertEqual(progress.count_tasks(text), (0, 0))

    def test_backtick_code_block(self):
        text = "- [ ] a\n```\n- [x] example\n- [ ] example\n```\n- [x] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))

    def test_tilde_code_block_and_language(self):
        text = "~~~md\n- [x] example\n~~~\n- [ ] a\n```markdown\n- [ ] example\n```\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_other_fence_does_not_close(self):
        text = "```\n~~~\n- [x] example\n```\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_longer_fence_needs_longer_close(self):
        text = "````\n```\n- [x] example\n```\n````\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_unclosed_fence_hides_the_rest(self):
        self.assertEqual(progress.count_tasks("- [ ] a\n```\n- [x] b\n"), (0, 1))

    def test_fence_inside_a_list(self):
        text = "- [ ] a\n  ```\n  - [x] example\n  ```\n- [x] b\r\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))

    def test_block_started_on_a_bullet(self):
        text = "- ```bash\n  - [x] example\n  ```\n- [x] a\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))
        text = "- ```bash\n  echo\n  ```\n- [x] a\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))

    def test_block_started_on_a_number(self):
        text = "1. ```bash\n   echo\n   ```\n- [x] a\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))

    def test_example_task_inside_a_block_on_a_bullet(self):
        text = "- ```md\n  - [x] example\n  ```\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))
        text = "1. ```md\n   - [x] example\n   ```\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_unclosed_block_ends_with_its_list_item(self):
        text = "- [x] a\n  ```\n  code\n- [ ] b\n- [ ] c\n"
        self.assertEqual(progress.count_tasks(text), (1, 3))

    def test_fence_after_a_task_box_is_not_the_start_of_a_block(self):
        # On GitHub, "- [ ] ```js" is a task with text, not a code block.
        text = "- [ ] ```js\n  code\n  ```\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (0, 2))

    def test_a_tab_in_a_block_is_not_one_column(self):
        text = "- [x] a\n  ```\n\tcode\n  ```\n  - [ ] s1\n  - [ ] s2\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 4))

    def test_block_indent_is_measured_from_the_text_of_the_list_item(self):
        text = "- text\n    ```\n  - [x] example\n    ```\n- [ ] a\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (0, 2))

    def test_block_after_an_indent_closes_at_its_own_indent(self):
        text = "  ```\n- [x] example\n  ```\n\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_blank_lines_do_not_end_a_block(self):
        text = "- [x] a\n  ```\n  one\n\n  - [ ] example\n  ```\n- [ ] b\n"
        self.assertEqual(progress.count_tasks(text), (1, 2))

    def test_closing_fence_cannot_have_a_list_marker(self):
        text = "```\n- ```\n- [x] example\n```\n- [ ] a\n"
        self.assertEqual(progress.count_tasks(text), (0, 1))

    def test_unclosed_block_at_the_left_edge_hides_the_rest(self):
        self.assertEqual(progress.count_tasks("```\n- [x] a\n- [ ] b\n"), (0, 0))

    def test_empty_and_odd_text(self):
        self.assertEqual(progress.count_tasks(""), (0, 0))
        self.assertEqual(progress.count_tasks("\x00\ufffd\u2028\n- [x] a\n"), (1, 1))


class CountSections(unittest.TestCase):
    def test_sections_in_file_order_with_their_numbers(self):
        text = "# Soups\n- [x] a\n- [ ] b\n## Bread\n- [ ] c\n# Cakes\n- [x] d\n"
        self.assertEqual(progress.count_sections(text),
                         [("Soups", 1, 2), ("Bread", 0, 1), ("Cakes", 1, 1)])

    def test_count_tasks_is_the_sum(self):
        text = "- [x] a\n# Soups\n- [x] b\n- [ ] c\n# Cakes\n- [ ] d\n"
        self.assertEqual(progress.count_tasks(text), (2, 4))

    def test_headings_without_tasks_are_left_out(self):
        text = "# Empty\ntext\n# Soups\n- [ ] a\n# Also empty\n"
        self.assertEqual(progress.count_sections(text), [("Soups", 0, 1)])

    def test_tasks_before_the_first_heading(self):
        text = "- [x] a\n- [ ] b\n# Soups\n- [ ] c\n"
        self.assertEqual(progress.count_sections(text),
                         [("Without a heading", 1, 2), ("Soups", 0, 1)])

    def test_no_heading_at_all(self):
        self.assertEqual(progress.count_sections("- [x] a\n"), [("Without a heading", 1, 1)])
        self.assertEqual(progress.count_sections(""), [])

    def test_two_headings_with_the_same_text_stay_two_sections(self):
        text = "# Soups\n- [x] a\n# Cakes\n- [ ] b\n# Soups\n- [ ] c\n"
        self.assertEqual(progress.count_sections(text),
                         [("Soups", 1, 1), ("Cakes", 0, 1), ("Soups", 0, 1)])

    def test_heading_marks(self):
        for line, name in [("#", "Without a heading"), ("# ", "Without a heading"),
                           ("#    Soups", "Soups"), ("   ## Soups", "Soups"),
                           ("###### Soups", "Soups"), ("# Soups ##", "Soups"),
                           ("# **Soups**", "Soups"), ("\t# Soups", "Without a heading")]:
            with self.subTest(line=line):  # the last one is a tab: indented code, no heading
                sections = progress.count_sections(line + "\n- [ ] a\n")
                self.assertEqual(sections[0][0], name)

    def test_not_headings(self):
        for line in ("#hashtag", "####### seven", "    # indented four", "\\# escaped"):
            with self.subTest(line=line):
                self.assertEqual(progress.count_sections(line + "\n- [ ] a\n"),
                                 [("Without a heading", 0, 1)])

    def test_a_heading_line_is_not_a_task(self):
        self.assertEqual(progress.count_sections("# [ ] a\n- [ ] b\n"), [("[ ] a", 0, 1)])

    def test_headings_inside_code_blocks_are_not_headings(self):
        text = "# Soups\n```\n# Cakes\n- [x] example\n```\n- [ ] a\n~~~\n# Pies\n~~~\n"
        self.assertEqual(progress.count_sections(text), [("Soups", 0, 1)])

    def test_a_heading_after_a_block_in_a_list_item_counts(self):
        text = "- [x] a\n  ```\n  # Not one\n  ```\n# Soups\n- [ ] b\n"
        self.assertEqual(progress.count_sections(text),
                         [("Without a heading", 1, 1), ("Soups", 0, 1)])

    def test_windows_line_endings(self):
        self.assertEqual(progress.count_sections("# Soups\r\n- [x] a\r\n"), [("Soups", 1, 1)])


class HeadingText(unittest.TestCase):
    def test_marks_are_dropped(self):
        self.assertEqual(progress.heading_text(" **Soups** and `bread` and ~~old~~ "),
                         "Soups and bread and old")

    def test_closing_hashes(self):
        self.assertEqual(progress.heading_text("Soups ##"), "Soups")
        self.assertEqual(progress.heading_text("Soups #"), "Soups")
        self.assertEqual(progress.heading_text("C#"), "C#")

    def test_links_and_images_keep_their_text(self):
        self.assertEqual(progress.heading_text("[Soups](http://example.invalid/x?y=1)"), "Soups")
        self.assertEqual(progress.heading_text("![Soup bowl](a.png) and [more](b)"),
                         "Soup bowl and more")
        self.assertEqual(progress.heading_text("[](http://example.invalid)"), "Without a heading")

    def test_white_space_is_joined(self):
        self.assertEqual(progress.heading_text("  Bird \t  watching\u00a0\u00a0log "),
                         "Bird watching log")

    def test_empty_means_without_a_heading(self):
        for raw in ("", "   ", "**", "``", "##", "~~"):
            with self.subTest(raw=raw):
                self.assertEqual(progress.heading_text(raw), "Without a heading")

    def test_long_headings_are_cut_after_80_characters(self):
        self.assertEqual(progress.heading_text("a" * 80), "a" * 80)
        self.assertEqual(progress.heading_text("a" * 81), "a" * 80 + "\u2026")
        self.assertEqual(progress.heading_text("word " * 100), ("word " * 16).strip() + "\u2026")

    def test_html_stays_plain_text(self):
        self.assertEqual(progress.heading_text("<script>x()</script> <b>Soups</b>"),
                         "<script>x()</script> <b>Soups</b>")

    def test_a_link_of_300_characters_is_just_its_text(self):
        raw = "[Soups](http://example.invalid/%s)" % ("p" * 300)
        self.assertEqual(progress.heading_text(raw), "Soups")


class HeadingLinks(unittest.TestCase):
    def test_no_address_is_ever_shown(self):
        for raw, shown in (
            ("[a [b] c](https://secret.example/x)", "a [b] c"),
            ("[![badge](https://img.example/b.png)](https://secret.example/x)", "badge"),
            ("[t](https://secret.example/a_(b)/c)", "t"),
            ("[t](<https://secret.example/a b>)", "t"),
            ("[t](<https://secret.example/a)b>)", "t"),
            ("[ ] Buy x", "[ ] Buy x"),
            ("[[wiki]]", "[[wiki]]"),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(progress.heading_text(raw), shown)

    def test_hostile_lines_stay_fast_and_show_no_address(self):
        n = 100000
        lines = ["[" * n, "(" * n, "[](" * (n // 3), "[a](" * (n // 4), "[a](x) " * (n // 6),
                 "[" * 20000 + "x" + "](https://secret.example/x)" * 20000,
                 "[t](a(b(c" * (n // 9), " " * n + "x", "[a" + "[b]" * (n // 3),
                 "[t](https://secret.example/" + "p" * 5000,
                 "Soups " + "[t](https://secret.example/" + "p" * 5000]
        started = time.time()
        for raw in lines:
            self.assertNotIn("secret.example", progress.heading_text(raw))
        self.assertLess(time.time() - started, 5)

    def test_a_cut_never_shows_a_piece_of_an_address(self):
        raw = "x" * 1990 + "[t](https://secret.example/" + "p" * 100 + ")"
        self.assertNotIn("](", progress.heading_text(raw))
        self.assertNotIn("secret", progress.heading_text("[" + "t" * 1900 + "](https://secret.example/" + "p" * 300))


class Mondays(unittest.TestCase):
    def test_twelve_utc_mondays_oldest_first(self):
        result = progress.mondays(NOW, UTC)
        self.assertEqual(len(result), 12)
        self.assertEqual(result[-1], datetime(2026, 12, 14, tzinfo=UTC))
        self.assertEqual(result[0], datetime(2026, 9, 28, tzinfo=UTC))
        for earlier, later in zip(result, result[1:]):
            self.assertEqual(later - earlier, timedelta(days=7))
        for m in result:
            self.assertEqual(m.utcoffset(), timedelta(0))

    def test_count(self):
        self.assertEqual(len(progress.mondays(NOW, UTC, count=3)), 3)
        self.assertEqual(progress.mondays(NOW, UTC, count=1), [datetime(2026, 12, 14, tzinfo=UTC)])

    def test_the_week_holds_now_from_monday_to_sunday(self):
        monday = datetime(2026, 12, 14, tzinfo=UTC)
        for moment, expected in [(ts(12, 14, 0), monday), (ts(12, 20, 23), monday),
                                 (ts(12, 21, 0), monday + timedelta(days=7)),
                                 (ts(12, 13, 23), monday - timedelta(days=7))]:
            self.assertEqual(progress.mondays(moment, UTC)[-1], expected)

    def test_the_zone_decides_where_monday_starts(self):
        zone = timezone(timedelta(hours=2))
        # Sunday 23:00 UTC is already Monday 01:00 there
        self.assertEqual(progress.mondays(ts(12, 13, 23), zone)[-1],
                         datetime(2026, 12, 13, 22, tzinfo=UTC))
        # Monday 00:30 UTC is Monday 02:30 there: the same Monday began at 22:00 UTC on Sunday
        self.assertEqual(progress.mondays(ts(12, 14, 0) + 1800, zone)[-1],
                         datetime(2026, 12, 13, 22, tzinfo=UTC))
        west = timezone(timedelta(hours=-5))
        # Monday 02:00 UTC is still Sunday evening there
        self.assertEqual(progress.mondays(ts(12, 14, 2), west)[-1],
                         datetime(2026, 12, 7, 5, tzinfo=UTC))

    def check_local_midnights(self, result, zone):
        for m in result:
            local = m.astimezone(zone)
            self.assertEqual((local.weekday(), local.hour, local.minute), (0, 0, 0), m)

    def test_summer_time_change_with_a_zone_written_for_the_test(self):
        class Autumn(tzinfo):
            """+1 hour, plus 1 hour of summer time until 2026-10-25 03:00 local time."""
            switch = datetime(2026, 10, 25, 3)

            def dst(self, dt):
                return timedelta(hours=1 if dt.replace(tzinfo=None) < self.switch else 0)

            def utcoffset(self, dt):
                return timedelta(hours=1) + self.dst(dt)

        zone = Autumn()
        result = progress.mondays(ts(10, 28), zone)
        self.check_local_midnights(result, zone)
        # the Monday after the change is 23:00 UTC on Sunday, the one before it 22:00 UTC
        self.assertEqual(result[-1], datetime(2026, 10, 25, 23, tzinfo=UTC))
        self.assertEqual(result[-2], datetime(2026, 10, 18, 22, tzinfo=UTC))
        self.assertEqual(result[-1] - result[-2], timedelta(days=7, hours=1))

    def test_summer_time_change_in_spring_with_a_zone_written_for_the_test(self):
        class Spring(tzinfo):
            switch = datetime(2026, 3, 29, 2)

            def dst(self, dt):
                return timedelta(seconds=0 if dt.replace(tzinfo=None) < self.switch else 3600)

            def utcoffset(self, dt):
                return timedelta(hours=1) + self.dst(dt)

        zone = Spring()
        result = progress.mondays(ts(4, 8), zone)
        self.check_local_midnights(result, zone)
        self.assertEqual(result[-1] - result[-2], timedelta(days=7))
        self.assertEqual(result[-3] - result[-4], timedelta(days=7))
        self.assertEqual(datetime(2026, 3, 30, tzinfo=zone).astimezone(UTC),
                         datetime(2026, 3, 29, 22, tzinfo=UTC))
        self.assertIn(datetime(2026, 3, 29, 22, tzinfo=UTC), result)
        self.assertIn(datetime(2026, 3, 22, 23, tzinfo=UTC), result)

    @unittest.skipIf(PARIS is None, "no time zone data on this computer")
    def test_summer_time_change_in_paris(self):
        result = progress.mondays(ts(10, 28), PARIS)
        self.check_local_midnights(result, PARIS)
        self.assertEqual(result[-1], datetime(2026, 10, 25, 23, tzinfo=UTC))
        self.assertEqual(result[-2], datetime(2026, 10, 18, 22, tzinfo=UTC))
        spring = progress.mondays(ts(4, 8), PARIS)
        self.check_local_midnights(spring, PARIS)
        self.assertIn(datetime(2026, 3, 29, 22, tzinfo=UTC), spring)  # Monday 30 March
        self.assertIn(datetime(2026, 3, 22, 23, tzinfo=UTC), spring)


class ReadZone(Base):
    def test_missing_and_unknown_mean_utc_with_one_log_line(self):
        for name in (None, "", "Nowhere/Nothing", "../../etc/passwd"):
            with self.subTest(name=name):
                self.logs.lines.clear()
                self.assertIs(progress.read_zone(name), UTC)
                self.assertEqual(len(self.logs.lines), 1)
                self.assertNotIn("Nowhere", self.logs.lines[0])

    @unittest.skipIf(PARIS is None, "no time zone data on this computer")
    def test_a_known_zone(self):
        self.assertEqual(str(progress.read_zone("Europe/Paris")), "Europe/Paris")
        self.assertEqual(self.logs.lines, [])


class AreaName(unittest.TestCase):
    def test_names(self):
        self.assertEqual(progress.area_name("work-notes.md"), "Work notes")
        self.assertEqual(progress.area_name("cooking.md"), "Cooking")
        self.assertEqual(progress.area_name("home_garden.MD"), "Home garden")

    def test_never_empty(self):
        self.assertTrue(progress.area_name(".md"))
        self.assertTrue(progress.area_name("---.md"))


class FetchHelpers(Base):
    def fetch_full(self, token=TOKEN, repo=REPO, now=NOW, zone=UTC, commits=None, blobs=None):
        return progress.fetch_data(self.fake.api, repo, token, now, zone, commits or {}, blobs or {})

    def fetch(self, **kwargs):
        return self.fetch_full(**kwargs)[0]

    def error_of(self, **kwargs):
        with self.assertRaises(progress.ApiError) as ctx:
            self.fetch(**kwargs)
        return ctx.exception.text


class FetchData(FetchHelpers):
    def test_areas_sections_and_totals(self):
        self.fake.files = {
            "gardening.md": b"# Beds\n- [x] a\n- [ ] b\n- [ ] c\n# Tools\n- [ ] d\n",
            "cooking.md": b"- [x] a\n- [x] b\n# Soups\n- [ ] c\n",
        }
        data = self.fetch()
        self.assertEqual(data["areas"], [
            {"name": "Cooking", "done": 2, "total": 3, "week": None, "sections": [
                {"name": "Without a heading", "done": 2, "total": 2},
                {"name": "Soups", "done": 0, "total": 1}]},
            {"name": "Gardening", "done": 1, "total": 4, "week": None, "sections": [
                {"name": "Beds", "done": 1, "total": 3},
                {"name": "Tools", "done": 0, "total": 1}]},
        ])
        self.assertEqual((data["done"], data["total"], data["percent"]), (3, 7, 42))
        self.assertEqual((data["sections_done"], data["sections_total"]), (1, 4))
        self.assertEqual(data["nearly"], {"name": "Beds", "left": 2})

    def test_percent_is_rounded_down(self):
        self.fake.files = {"a.md": tasks(199, 200)}
        self.assertEqual(self.fetch()["percent"], 99)

    def test_everything_done_is_100(self):
        self.fake.files = {"a.md": tasks(7, 7)}
        self.assertEqual(self.fetch()["percent"], 100)

    def test_no_tasks_is_0_percent_without_dividing(self):
        self.fake.files = {"a.md": b"just words\n"}
        data = self.fetch()
        self.assertEqual((data["done"], data["total"], data["percent"], data["areas"]),
                         (0, 0, 0, []))
        self.assertEqual((data["sections_done"], data["sections_total"], data["nearly"]),
                         (0, 0, None))
        self.assertEqual(data["weeks"], [{"start": "2026-12-14", "finished": 0, "done": 0}])

    def test_no_files_at_all(self):
        data = self.fetch()
        self.assertEqual((data["total"], data["areas"]), (0, []))

    def test_nearly_is_the_started_section_with_the_fewest_open_tasks(self):
        self.fake.files = {
            "cooking.md": b"# Soups\n" + tasks(1, 5) + b"# Bread\n" + tasks(2, 4)
                          + b"# Cakes\n" + tasks(0, 1) + b"# Pies\n" + tasks(2, 2),
            "gardening.md": b"# Beds\n" + tasks(3, 5),
        }
        self.assertEqual(self.fetch()["nearly"], {"name": "Bread", "left": 2})

    def test_nearly_takes_the_first_on_a_tie_and_ignores_unstarted_and_finished(self):
        self.fake.files = {
            "cooking.md": b"# Soups\n" + tasks(0, 2) + b"# Bread\n" + tasks(1, 3)
                          + b"# Cakes\n" + tasks(2, 4) + b"# Pies\n" + tasks(2, 2),
        }
        self.assertEqual(self.fetch()["nearly"], {"name": "Bread", "left": 2})
        self.fake.files = {"cooking.md": b"# Soups\n" + tasks(0, 2) + b"# Pies\n" + tasks(2, 2)}
        self.assertIsNone(self.fetch()["nearly"])

    def test_hostile_headings_are_plain_and_short(self):
        link = "[Soups](http://example.invalid/%s)" % ("p" * 300)
        self.fake.files = {"cooking.md": (
            "# <img src=x onerror=alert(1)>\n- [ ] a\n# %s\n- [ ] b\n# %s\n- [ ] c\n" %
            (link, "x" * 300)).encode()}
        names = [s["name"] for s in self.fetch()["areas"][0]["sections"]]
        self.assertEqual(names[0], "<img src=x onerror=alert(1)>")
        self.assertEqual(names[1], "Soups")
        self.assertEqual(len(names[2]), 81)
        self.assertTrue(names[2].endswith("\u2026"))
        self.assertNotIn("example.invalid", "".join(names))

    def test_skipped_and_ignored_entries(self):
        task = b"- [ ] t\n"
        self.fake.files = {
            "README.md": task, "roadmap.md": task, "log.md": task,
            "focus.md": task, "inbox.md": task, "Readme.MD": task,
            "notes.txt": task, "empty.md": b"just words\n", "cooking.md": task,
        }
        self.fake.entries = self.fake.entries_of(self.fake.files) + [
            {"name": "folder.md", "type": "dir", "size": 0},
            {"name": "link.md", "type": "symlink", "size": 0},
            {"type": "file"}, {"name": 5, "type": "file"}, "junk"]
        self.assertEqual([a["name"] for a in self.fetch()["areas"]], ["Cooking"])
        # only the files that count are read
        self.assertEqual(len(self.fake.paths(BLOBS)), 2)  # cooking.md and empty.md

    def test_request_shape_and_only_the_api_is_contacted(self):
        old, new = tasks(1, 3), tasks(2, 3)
        self.fake.files = {"cooking.md": new}
        self.fake.history = [(ts(12, 10), {"cooking.md": old})]
        self.fetch()
        self.assertEqual([p for p, _ in self.fake.requests], [
            LISTING,
            BLOBS + blob_sha(new),
            COMMITS + "?until=2026-12-14T00:00:00Z&per_page=1",
            LISTING + "?ref=" + self.fake.commit_sha(0),
            BLOBS + blob_sha(old),
            COMMITS + "?until=2026-12-07T00:00:00Z&per_page=1",
        ])
        for path, headers in self.fake.requests:
            self.assertEqual(headers["Authorization"], "Bearer " + TOKEN)
            self.assertEqual(headers["X-GitHub-Api-Version"], "2022-11-28")
            self.assertEqual(headers["User-Agent"], "roadmap-progress")
        accepts = {p.partition("?")[0].rsplit("/", 1)[0]: h["Accept"] for p, h in self.fake.requests}
        self.assertEqual(accepts[BLOBS.rstrip("/")], "application/vnd.github.raw+json")

    def test_names_never_go_into_an_address(self):
        self.fake.files = {
            "a\nb.md": b"- [x] t\n",
            "caf\u00e9 & more #1?.md": b"- [x] u\n",
            "\u202e\U0001f600.md": b"\xff\xfe\x00\n- [ ] t\n\xff",
            "../x.md": b"- [ ] v\n",
        }
        self.assertEqual(len(self.fetch()["areas"]), 4)
        for path, _ in self.fake.requests:
            self.assertRegex(path, r"^(%s(\?ref=[0-9a-f]{40})?|%s[0-9a-f]{40}|%s\?until=[0-9TZ:-]+&per_page=1)$" % (
                re.escape(LISTING), re.escape(BLOBS), re.escape(COMMITS)))

    def test_commit_time_format_is_utc_with_a_z(self):
        self.fetch()
        self.assertEqual(self.fake.requests[1][0],
                         COMMITS + "?until=2026-12-14T00:00:00Z&per_page=1")

    def test_redirect_on_listing_is_an_error_and_nothing_follows(self):
        other = FakeGitHub()
        self.addCleanup(other.close)
        self.fake.redirect_to = other.api + "/stolen"
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def redirect_from(self, prefix):
        """Answer 302 to another server for the requests that start with `prefix`."""
        other = FakeGitHub()
        self.addCleanup(other.close)
        original = self.fake.server.RequestHandlerClass.do_GET

        def do_get(handler):
            if handler.path.startswith(prefix):
                self.fake.redirect_to = other.api + "/stolen"
            original(handler)

        return other, mock.patch.object(self.fake.server.RequestHandlerClass, "do_GET", do_get)

    def test_redirect_on_a_blob_is_an_error_and_nothing_follows(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        other, patch = self.redirect_from(BLOBS)
        with patch:
            self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def test_redirect_on_a_commit_query_is_an_error_and_nothing_follows(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        other, patch = self.redirect_from(COMMITS)
        with patch:
            self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def test_redirect_on_a_past_listing_is_an_error_and_nothing_follows(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        self.fake.history = [(ts(12, 10), {"cooking.md": b"- [ ] u\n"})]
        other, patch = self.redirect_from(LISTING + "?ref=")
        with patch:
            self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def test_no_address_from_an_answer_is_followed(self):
        other = FakeGitHub()
        self.addCleanup(other.close)
        self.fake.poison = other.api + "/stolen"
        self.fake.files = {"cooking.md": tasks(1, 2)}
        self.fake.history = [(ts(12, 10), {"cooking.md": tasks(0, 2)})]
        self.fetch()
        self.assertEqual(other.requests, [])

    def test_proxy_settings_are_ignored(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        env = {"http_proxy": "http://127.0.0.1:9", "HTTP_PROXY": "http://127.0.0.1:9",
               "https_proxy": "http://127.0.0.1:9", "no_proxy": ""}
        with mock.patch.dict(os.environ, env):
            self.assertEqual(len(self.fetch()["areas"]), 1)

    def test_status_codes(self):
        for status, text in [
            (401, "GitHub refused the key"),
            (403, "GitHub refused the key"),
            (404, "the roadmap was not found"),
            (500, "GitHub can't be read"),
            (429, "GitHub can't be read"),
            (302, "GitHub can't be read"),
            (418, "GitHub can't be read"),
        ]:
            with self.subTest(status=status):
                self.fake.status = status
                self.assertEqual(self.error_of(), text)

    def test_status_of_a_blob_counts_too(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        self.fake.blob_status = {blob_sha(b"- [ ] t\n"): 403}
        self.assertEqual(self.error_of(), "GitHub refused the key")

    def test_timeout(self):
        self.fake.delay = 1
        with mock.patch.object(progress, "TIMEOUT", 0.2):
            self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_nothing_listening(self):
        with self.assertRaises(progress.ApiError) as ctx:
            progress.fetch_data("http://127.0.0.1:1", REPO, TOKEN, NOW, UTC, {}, {})
        self.assertEqual(ctx.exception.text, "GitHub can't be read")

    def test_bad_answers(self):
        for body in (b"not json", b'{"a": 1}', b"null"):
            with self.subTest(body=body):
                handler = self.fake.server.RequestHandlerClass
                original = handler.reply

                def reply(h, status, _b, original=original, body=body):
                    original(h, status, body)

                with mock.patch.object(handler, "reply", reply):
                    self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_one_failing_file_fails_the_round(self):
        self.fake.files = {"a.md": b"- [ ] 1\n", "b.md": b"- [ ] 2\n", "c.md": b"- [ ] 3\n"}
        self.fake.blob_status = {blob_sha(b"- [ ] 2\n"): 500}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_file_too_big_by_listing(self):
        self.fake.files = {"a.md": b"- [ ] t\n"}
        self.fake.entries = [{"name": "a.md", "type": "file", "size": 1024 * 1024 + 1,
                              "sha": blob_sha(b"- [ ] t\n")}]
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(len(self.fake.requests), 1)

    def test_file_too_big_in_fact(self):
        data = b"- [ ] t\n" * (1024 * 1024 // 8) + b"x"
        self.fake.files = {"a.md": data}
        self.fake.entries = [{"name": "a.md", "type": "file", "size": 10, "sha": blob_sha(data)}]
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_cut_off_file_fails_the_round(self):
        self.fake.files = {"a.md": b"- [x] t\n" * 50, "b.md": b"- [ ] t\n"}
        self.fake.cut = {blob_sha(b"- [x] t\n" * 50)}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_cut_off_listing_fails_the_round(self):
        self.fake.files = {"a.md": b"- [x] t\n"}
        self.fake.cut = {"listing"}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_byte_order_mark_at_the_start_of_a_file(self):
        self.fake.files = {"a.md": b"\xef\xbb\xbf- [x] first\n- [ ] second\n"}
        (area,) = self.fetch()["areas"]
        self.assertEqual((area["done"], area["total"]), (1, 2))
        self.assertEqual(area["sections"][0]["name"], "Without a heading")

    def test_file_of_exactly_one_megabyte_is_fine(self):
        self.fake.files = {"a.md": b"- [ ] t\n" * (1024 * 1024 // 8)}
        self.assertEqual(self.fetch()["total"], 1024 * 1024 // 8)

    def test_at_most_50_files(self):
        self.fake.files = {"f%02d.md" % i: b"- [ ] t%d\n" % i for i in range(50)}
        self.assertEqual(len(self.fetch()["areas"]), 50)
        self.fake.files["f50.md"] = b"- [ ] t\n"
        self.fake.requests.clear()
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(len(self.fake.requests), 1)

    def test_skipped_files_do_not_count_toward_the_50(self):
        self.fake.files = {"f%02d.md" % i: b"- [ ] t%d\n" % i for i in range(50)}
        self.fake.files["README.md"] = b"- [ ] t\n"
        self.fake.files["notes.txt"] = b"x"
        self.assertEqual(len(self.fetch()["areas"]), 50)

    def test_bad_sha_in_the_listing(self):
        for sha in (None, 5, "", "abc", "g" * 40, "a" * 39, "a" * 65, "../" + "a" * 40,
                    "a" * 40 + "/x", "a" * 40 + "\n"):
            with self.subTest(sha=sha):
                self.fake.files = {"a.md": b"- [ ] t\n"}
                self.fake.entries = [{"name": "a.md", "type": "file", "size": 8, "sha": sha}]
                self.fake.requests.clear()
                self.assertEqual(self.error_of(), "GitHub can't be read")
                self.assertEqual(len(self.fake.requests), 1)

    def test_sha_of_40_to_64_hex_digits_is_fine(self):
        for sha in ("a" * 40, "0123456789abcdefABCDEF" + "1" * 18, "f" * 64):
            with self.subTest(sha=sha):
                self.fake.requests.clear()
                self.fake.extra_blobs = {sha.lower(): b"- [x] t\n"}
                self.fake.entries = [{"name": "a.md", "type": "file", "size": 8, "sha": sha}]
                self.assertEqual(self.fetch()["done"], 1)
                self.assertEqual(self.fake.paths(BLOBS), [BLOBS + sha.lower()])

    def test_bad_repo_or_token_never_leaves_the_program(self):
        for repo in ("", "norepo", "a/b/c", "a/..", "../b", "a b/c", "a/b\n/c", "a/b?x=1"):
            with self.subTest(repo=repo):
                self.assertEqual(self.error_of(repo=repo), "the roadmap was not found")
        for token in ("", "a b", "a\r\nX-Evil: 1", "t\u00f6ken"):
            with self.subTest(token=token):
                self.assertEqual(self.error_of(token=token), "GitHub refused the key")
        self.assertEqual(self.fake.requests, [])


class History(FetchHelpers):
    """The weeks and the areas' weeks, read from commits."""

    def commit(self, month, day, files, hour=12):
        self.fake.history.append((ts(month, day, hour), files))

    def test_weeks_start_with_the_first_commit_and_end_now(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 3)})
        self.commit(12, 9, {"cooking.md": tasks(2, 3)})
        self.commit(12, 10, {"cooking.md": tasks(4, 6)})
        self.fake.files = {"cooking.md": tasks(5, 6)}
        data = self.fetch()
        self.assertEqual(data["weeks"], [
            {"start": "2026-11-30", "finished": 1, "done": 1},
            {"start": "2026-12-07", "finished": 3, "done": 4},
            {"start": "2026-12-14", "finished": 1, "done": 5},
        ])
        self.assertEqual(data["done"], 5)

    def test_it_asks_back_from_the_newest_monday_and_stops_at_the_first_empty_answer(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 3)})
        self.fake.files = {"cooking.md": tasks(1, 3)}
        self.fetch()
        asked = [p.split("until=")[1][:10] for p in self.fake.paths(COMMITS)]
        self.assertEqual(asked, ["2026-12-14", "2026-12-07", "2026-11-30"])

    def test_twelve_weeks_at_most(self):
        self.commit(1, 5, {"cooking.md": tasks(1, 30)})
        for week in range(20):
            day = datetime(2026, 1, 6, 12) + timedelta(weeks=week)
            self.commit(day.month, day.day, {"cooking.md": tasks(2 + week, 30)})
        self.fake.files = {"cooking.md": tasks(25, 30)}
        weeks = self.fetch()["weeks"]
        self.assertEqual(len(weeks), 12)
        self.assertEqual((weeks[0]["start"], weeks[-1]["start"]), ("2026-09-28", "2026-12-14"))
        self.assertEqual(len(self.fake.paths(COMMITS)), 12)

    def test_a_roadmap_younger_than_this_monday_is_one_week(self):
        self.commit(12, 15, {"cooking.md": tasks(1, 3)})
        self.fake.files = {"cooking.md": tasks(2, 3)}
        data = self.fetch()
        self.assertEqual(data["weeks"], [{"start": "2026-12-14", "finished": 2, "done": 2}])
        self.assertEqual(len(self.fake.paths(COMMITS)), 1)

    def test_a_roadmap_without_any_commit_is_one_week(self):
        self.fake.files = {"cooking.md": tasks(2, 3)}
        self.assertEqual(self.fetch()["weeks"],
                         [{"start": "2026-12-14", "finished": 2, "done": 2}])

    def test_a_commit_at_exactly_monday_midnight_ends_the_week_before(self):
        self.commit(12, 14, {"cooking.md": tasks(1, 3)}, hour=0)
        self.fake.files = {"cooking.md": tasks(3, 3)}
        self.assertEqual(self.fetch()["weeks"], [
            {"start": "2026-12-07", "finished": 1, "done": 1},
            {"start": "2026-12-14", "finished": 2, "done": 3}])

    def test_the_zone_moves_the_mondays(self):
        zone = timezone(timedelta(hours=2))  # Monday 14th begins on the 13th at 22:00 UTC
        self.commit(12, 13, {"cooking.md": tasks(1, 4)}, hour=21)  # still the week before
        self.commit(12, 13, {"cooking.md": tasks(2, 4)}, hour=23)  # already Monday there
        self.fake.files = {"cooking.md": tasks(3, 4)}
        data = self.fetch(zone=zone)
        self.assertEqual(data["weeks"][-1], {"start": "2026-12-14", "finished": 2, "done": 3})
        self.assertEqual(self.fetch()["weeks"][-1]["finished"], 1)  # in UTC it is different
        self.assertIn(COMMITS + "?until=2026-12-13T22:00:00Z&per_page=1",
                      [p for p, _ in self.fake.requests])

    def test_a_week_in_which_the_finished_count_drops(self):
        self.commit(12, 5, {"cooking.md": tasks(5, 6)})
        self.commit(12, 10, {"cooking.md": tasks(3, 6)})  # two ticks were taken back
        self.fake.files = {"cooking.md": tasks(4, 6)}
        weeks = self.fetch()["weeks"]
        self.assertEqual([(w["start"], w["finished"], w["done"]) for w in weeks],
                         [("2026-11-30", 5, 5), ("2026-12-07", 0, 3), ("2026-12-14", 1, 4)])

    def test_files_that_changed_name_or_went_away_count_as_they_were(self):
        self.commit(12, 1, {"old.md": tasks(3, 3)})
        self.commit(12, 9, {"new.md": tasks(1, 3)})
        self.fake.files = {"new.md": tasks(2, 3)}
        self.assertEqual([(w["finished"], w["done"]) for w in self.fetch()["weeks"]],
                         [(3, 3), (0, 1), (1, 2)])

    def test_area_week_by_file_name(self):
        self.commit(12, 10, {"cooking.md": tasks(1, 4), "gardening.md": tasks(3, 5),
                             "models.md": b"just words\n", "birds.md": tasks(4, 4)})
        self.fake.files = {"cooking.md": tasks(3, 4), "gardening.md": tasks(2, 5),
                           "models.md": tasks(2, 3), "birds.md": tasks(4, 4),
                           "trains.md": tasks(1, 2)}
        weeks = {a["name"]: a["week"] for a in self.fetch()["areas"]}
        self.assertEqual(weeks, {
            "Cooking": 2,  # 3 now, 1 on Monday
            "Gardening": 0,  # fewer than on Monday: never below 0
            "Models": 2,  # a file without tasks was there, with 0
            "Birds": 0,
            "Trains": None,  # not there on Monday
        })

    def test_area_week_is_none_without_a_commit_on_monday(self):
        self.commit(12, 15, {"cooking.md": tasks(1, 4)})
        self.fake.files = {"cooking.md": tasks(3, 4)}
        self.assertIsNone(self.fetch()["areas"][0]["week"])

    def test_the_same_commit_for_two_mondays_is_listed_once(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 4)})
        self.fake.files = {"cooking.md": tasks(1, 4)}
        self.fetch()
        # the 7th and the 14th both end at that commit
        self.assertEqual(len(self.fake.paths(LISTING + "?ref=")), 1)

    def test_the_same_blob_is_read_once(self):
        same = tasks(1, 4)
        self.commit(12, 1, {"a.md": same, "b.md": same})
        self.commit(12, 9, {"a.md": same, "b.md": tasks(2, 4)})
        self.fake.files = {"a.md": same, "b.md": same}
        self.fetch()
        paths = self.fake.paths(BLOBS)
        self.assertEqual(len(paths), len(set(paths)))
        self.assertEqual(len(paths), 2)

    def test_what_is_read_is_not_read_again_in_the_next_round(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 4)})
        self.commit(12, 9, {"cooking.md": tasks(2, 4)})
        self.fake.files = {"cooking.md": tasks(3, 4)}
        data, commits, blobs = self.fetch_full()
        self.fake.requests.clear()
        again = self.fetch_full(commits=commits, blobs=blobs)
        self.assertEqual(again[0], data)
        self.assertEqual(self.fake.paths(BLOBS), [])
        self.assertEqual(self.fake.paths(LISTING + "?ref="), [])
        self.assertEqual(len(self.fake.paths(COMMITS)), 3)  # still asked: new commits may exist

    def test_a_new_commit_is_listed_and_only_its_new_blobs_are_read(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 4), "gardening.md": tasks(1, 2)})
        self.fake.files = {"cooking.md": tasks(1, 4), "gardening.md": tasks(1, 2)}
        _, commits, blobs = self.fetch_full()
        self.commit(12, 10, {"cooking.md": tasks(2, 4), "gardening.md": tasks(1, 2)})
        self.fake.files = {"cooking.md": tasks(2, 4), "gardening.md": tasks(1, 2)}
        self.fake.requests.clear()
        self.fetch_full(commits=commits, blobs=blobs)
        self.assertEqual(self.fake.paths(BLOBS), [BLOBS + blob_sha(tasks(2, 4))])
        self.assertEqual(self.fake.paths(LISTING + "?ref="),
                         [LISTING + "?ref=" + self.fake.commit_sha(1)])

    def test_the_caches_keep_only_what_the_last_round_used(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 4)})
        self.fake.files = {"cooking.md": tasks(1, 4)}
        _, commits, blobs = self.fetch_full()
        self.assertEqual(set(blobs), {blob_sha(tasks(1, 4))})
        # the history is rewritten: the old commit and blob are not used any more
        self.fake.history = [(ts(12, 2), {"cooking.md": tasks(2, 4)})]
        self.fake.files = {"cooking.md": tasks(3, 4)}
        _, commits2, blobs2 = self.fetch_full(commits=commits, blobs=blobs)
        self.assertEqual(set(blobs2), {blob_sha(tasks(2, 4)), blob_sha(tasks(3, 4))})
        self.assertEqual(set(commits2), {self.fake.commit_sha(0)})

    def test_a_failed_round_leaves_the_caches_alone(self):
        self.commit(12, 1, {"cooking.md": tasks(1, 4)})
        self.fake.files = {"cooking.md": tasks(1, 4)}
        _, commits, blobs = self.fetch_full()
        before = (dict(commits), dict(blobs))
        self.fake.status = 500
        with self.assertRaises(progress.ApiError):
            self.fetch_full(commits=commits, blobs=blobs)
        self.assertEqual((commits, blobs), before)

    def test_limits_of_the_current_listing_hold_for_past_versions(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        self.commit(12, 10, {"cooking.md": b"- [ ] then\n"})
        sha = self.fake.commit_sha(0)
        good = self.fake.entries_of({"cooking.md": b"- [ ] then\n"})
        big = [dict(good[0], size=1024 * 1024 + 1)]
        many = self.fake.entries_of({"f%02d.md" % i: b"- [ ] %d\n" % i for i in range(51)})
        for label, entries in (("one megabyte", big), ("50 files", many),
                               ("sha", [dict(good[0], sha="nope")])):
            with self.subTest(label):
                self.fake.ref_entries = {sha: entries}
                self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_past_versions_skip_names_and_kinds_like_the_current_one(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        self.commit(12, 10, {"cooking.md": tasks(1, 2)})
        task = b"- [ ] other\n"
        extra = self.fake.entries_of({"README.md": task, "Log.md": task, "notes.txt": task})
        sha = self.fake.commit_sha(0)
        self.fake.ref_entries = {sha: self.fake.entries_of({"cooking.md": tasks(1, 2)}) + extra + [
            {"name": "folder.md", "type": "dir", "size": 0, "sha": "a" * 40}, "junk"]}
        data = self.fetch()
        self.assertEqual(data["weeks"][0]["done"], 1)
        self.assertNotIn(BLOBS + blob_sha(task), [p for p, _ in self.fake.requests])

    def test_a_past_version_that_cannot_be_read_fails_the_round(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        self.commit(12, 10, {"cooking.md": b"- [ ] then\n"})
        self.fake.blob_status = {blob_sha(b"- [ ] then\n"): 500}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_bad_commit_answers(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        for body in (b"not json", b"{}", b"null", b'["x"]', b'[{"sha": 5}]', b'[{}]',
                     b'[{"sha": "zz"}]', b'[{"sha": "../%s"}]' % (b"a" * 40),
                     b'[{"sha": "%s"}, {"sha": "%s"}]' % (b"a" * 40, b"b" * 40)):
            with self.subTest(body=body):
                self.fake.commits_body = body
                self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_the_commit_answer_has_its_own_limit(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        self.fake.commits_body = b"[" + b" " * (progress.MAX_COMMIT_BYTES + 1) + b"]"
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertLess(progress.MAX_COMMIT_BYTES, progress.MAX_LISTING_BYTES)
        self.fake.commits_body = None
        self.assertEqual(len(self.fetch()["areas"]), 1)

    def test_an_answer_for_a_commit_that_is_not_in_the_history_is_an_error(self):
        self.fake.files = {"cooking.md": b"- [ ] now\n"}
        self.fake.commits_body = b'[{"sha": "%s"}]' % (b"a" * 40)  # the fake has no such commit
        self.assertEqual(self.error_of(), "the roadmap was not found")


class ProgressClass(Base):
    def test_no_secret_then_works_without_restart(self):
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.dashboard(), {"error": "no key yet", "read_at": None, "data": None})
        self.assertEqual(self.fake.requests, [])
        self.write_secret()
        self.assertEqual(p.refresh(), 600)
        body = p.dashboard()
        self.assertIsNone(body["error"])
        self.assertEqual(body["data"]["areas"][0]["done"], 1)

    def test_the_whole_answer(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"# Soups\n- [x] a\n- [ ] b\n"}
        p = self.make()
        p.refresh()
        self.assertEqual(p.dashboard(), {
            "error": None, "read_at": NOW,
            "data": {"done": 1, "total": 2, "percent": 50, "sections_done": 0,
                     "sections_total": 1, "nearly": {"name": "Soups", "left": 1},
                     "weeks": [{"start": "2026-12-14", "finished": 1, "done": 1}],
                     "areas": [{"name": "Cooking", "done": 1, "total": 2, "week": None,
                                "sections": [{"name": "Soups", "done": 1, "total": 2}]}]}})

    def test_read_at_is_a_whole_number_of_seconds_of_the_last_good_round(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.clock.now = NOW + 100.7
        self.fake.status = 500
        p.refresh()
        body = p.dashboard()
        self.assertEqual(body["read_at"], NOW)
        self.assertIsInstance(body["read_at"], int)

    def test_the_clock_is_the_weeks_clock_too(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        self.clock.now = float(ts(12, 21, 1))  # the next Monday
        p = self.make()
        p.refresh()
        self.assertEqual(p.dashboard()["data"]["weeks"][-1]["start"], "2026-12-21")

    def test_missing_directory_and_half_a_secret(self):
        gone = os.path.join(self.secret_dir, "nope")
        no_key = {"error": "no key yet", "read_at": None, "data": None}
        p = progress.Progress(self.fake.api, gone, self.clock, UTC)
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.dashboard(), no_key)
        self.write_secret(token=None)
        q = self.make()
        q.refresh()
        self.assertEqual(q.dashboard(), no_key)
        self.write_secret(token="  \n")
        q.refresh()
        self.assertEqual(q.dashboard(), no_key)

    def test_values_are_trimmed(self):
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        self.write_secret(repo=REPO + "\r\n", token="\ufeff" + TOKEN + "\n")
        p = self.make()
        p.refresh()
        self.assertIsNotNone(p.dashboard()["data"])

    def test_before_the_first_round(self):
        self.assertEqual(self.make().dashboard(),
                         {"error": "not read yet", "read_at": None, "data": None})

    def test_error_texts_without_numbers(self):
        self.write_secret()
        for status, text in [(401, "GitHub refused the key"),
                             (403, "GitHub refused the key"),
                             (404, "the roadmap was not found"),
                             (500, "GitHub can't be read")]:
            with self.subTest(status=status):
                self.fake.status = status
                p = self.make()
                self.assertEqual(p.refresh(), 60)
                self.assertEqual(p.dashboard(), {"error": text, "read_at": None, "data": None})

    def test_timeout_is_a_generic_error(self):
        self.write_secret()
        self.fake.delay = 1
        p = self.make()
        with mock.patch.object(progress, "TIMEOUT", 0.2):
            p.refresh()
        self.assertEqual(p.dashboard()["error"], "GitHub can't be read")

    def test_old_numbers_stay_and_come_with_the_reason_after_30_minutes(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n- [ ] u\n"}
        p = self.make()
        self.assertEqual(p.refresh(), 600)
        good = p.dashboard()
        self.assertIsNone(good["error"])
        self.fake.status = 500
        for elapsed in (1, 60, 600, 1799, 1800):
            self.clock.now = NOW + elapsed
            self.assertEqual(p.refresh(), 60)
            self.assertEqual(p.dashboard(), good, elapsed)
        self.assertEqual(progress.OLD_AFTER, 1800)
        for elapsed in (1801, 3601, 90000):
            self.clock.now = NOW + elapsed
            p.refresh()
            body = p.dashboard()
            self.assertEqual(body["error"], "GitHub can't be read", elapsed)
            self.assertEqual((body["read_at"], body["data"]), (good["read_at"], good["data"]))

    def test_the_reason_is_the_last_one(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.status = 401
        self.clock.now = NOW + 4000
        p.refresh()
        self.assertEqual(p.dashboard()["error"], "GitHub refused the key")
        self.fake.status = 404
        p.refresh()
        self.assertEqual(p.dashboard()["error"], "the roadmap was not found")

    def test_old_numbers_with_no_failure_since_still_say_something(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.clock.now = NOW + 1801  # nobody has refreshed (the loop is stuck)
        body = p.dashboard()
        self.assertEqual(body["error"], "GitHub can't be read")
        self.assertIsNotNone(body["data"])

    def test_key_expires_and_recovers_after_the_secret_is_replaced(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.status = 401
        self.clock.now += 4000
        p.refresh()
        self.assertEqual(p.dashboard()["error"], "GitHub refused the key")
        self.fake.status = None
        self.write_secret(token="tok-NEW-456")
        self.clock.now += 60
        self.assertEqual(p.refresh(), 600)
        self.assertIsNone(p.dashboard()["error"])
        self.assertEqual(self.fake.requests[-1][1]["Authorization"], "Bearer tok-NEW-456")

    def test_a_new_success_resets_the_note(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.status = 500
        self.clock.now += 3000
        p.refresh()
        self.assertIsNotNone(p.dashboard()["error"])
        self.fake.status = None
        self.clock.now += 100
        p.refresh()
        self.assertIsNone(p.dashboard()["error"])
        self.fake.status = 500
        self.clock.now += 1700
        p.refresh()
        self.assertIsNone(p.dashboard()["error"])

    def test_numbers_come_from_the_newest_good_round(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        p = self.make()
        p.refresh()
        self.fake.files = {"cooking.md": b"- [x] t\n", "gardening.md": b"- [ ] t\n"}
        p.refresh()
        names = [a["name"] for a in p.dashboard()["data"]["areas"]]
        self.assertEqual(names, ["Cooking", "Gardening"])

    def test_one_bad_file_means_old_numbers_not_a_short_list(self):
        self.write_secret()
        self.fake.files = {"a.md": b"- [x] 1\n", "b.md": b"- [x] 2\n"}
        p = self.make()
        p.refresh()
        old = p.dashboard()
        self.fake.files["c.md"] = b"- [x] 3\n"
        self.fake.blob_status = {blob_sha(b"- [x] 3\n"): 500}
        p.refresh()
        self.assertEqual(p.dashboard(), old)
        self.assertEqual(len(old["data"]["areas"]), 2)

    def test_the_history_failing_halfway_keeps_the_last_complete_numbers(self):
        self.write_secret()
        self.fake.history = [(ts(12, 1), {"cooking.md": tasks(1, 4)}),
                             (ts(12, 9), {"cooking.md": tasks(2, 4)})]
        self.fake.files = {"cooking.md": tasks(3, 4)}
        p = self.make()
        p.refresh()
        old = p.dashboard()
        self.assertEqual(len(old["data"]["weeks"]), 3)
        # more work, and the oldest commit can't be read: nothing of the new round shows
        self.fake.files = {"cooking.md": tasks(4, 4)}
        self.fake.blob_status = {blob_sha(b"- [ ] x\n"): 500}
        self.fake.history[0] = (ts(12, 1), {"cooking.md": tasks(1, 4), "x.md": b"- [ ] x\n"})
        self.clock.now += 60
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.dashboard(), old)

    def test_a_request_during_a_round_sees_the_old_numbers_then_the_new_ones(self):
        self.write_secret()
        self.fake.files = {"cooking.md": tasks(1, 4)}
        p = self.make()
        p.refresh()
        old = p.dashboard()
        self.fake.files = {"cooking.md": tasks(2, 4)}
        seen = []
        real = progress.fetch_data

        def slow(*args):
            seen.append(p.dashboard())  # in the middle of the round
            return real(*args)

        with mock.patch.object(progress, "fetch_data", slow):
            p.refresh()
        self.assertEqual(seen, [old])
        self.assertEqual(p.dashboard()["data"]["done"], 2)

    def test_the_caches_are_only_replaced_by_a_good_round(self):
        self.write_secret()
        self.fake.files = {"cooking.md": tasks(1, 4)}
        p = self.make()
        p.refresh()
        blobs, commits = dict(p._blobs), dict(p._commits)
        self.fake.files = {"cooking.md": tasks(2, 4)}
        self.fake.status = 500
        p.refresh()
        self.assertEqual((p._blobs, p._commits), (blobs, commits))
        self.fake.status = None
        p.refresh()
        self.assertEqual(set(p._blobs), {blob_sha(tasks(2, 4))})

    def test_a_second_round_reads_no_blob_again(self):
        self.write_secret()
        self.fake.history = [(ts(12, 1), {"cooking.md": tasks(1, 4)})]
        self.fake.files = {"cooking.md": tasks(3, 4)}
        p = self.make()
        p.refresh()
        self.fake.requests.clear()
        p.refresh()
        self.assertEqual(self.fake.paths(BLOBS), [])
        self.assertEqual(self.fake.paths(LISTING + "?ref="), [])

    def test_secret_removed_drops_the_numbers(self):
        self.write_secret()
        self.fake.files = {"a.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        os.remove(os.path.join(self.secret_dir, "token"))
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.dashboard(), {"error": "no key yet", "read_at": None, "data": None})
        self.assertEqual((p._blobs, p._commits), ({}, {}))

    def test_the_answer_can_be_changed_without_changing_the_numbers(self):
        self.write_secret()
        self.fake.files = {"a.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        p.dashboard()["data"]["areas"].clear()
        self.assertEqual(len(p.dashboard()["data"]["areas"]), 1)

    def test_an_unexpected_error_inside_refresh_is_an_ordinary_failure(self):
        self.write_secret()
        p = self.make()
        with mock.patch.object(progress, "fetch_data", side_effect=RuntimeError("boom " + TOKEN)):
            self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.dashboard(), {"error": "GitHub can't be read", "read_at": None,
                                         "data": None})
        self.assertFalse(any(TOKEN in line for line in self.logs.lines))

    def test_nothing_private_in_answers_or_log(self):
        self.write_secret()
        self.fake.files = {
            "cooking.md": ("# Soups\n- [x] %s\n- [ ] more\n" % TASK_SECRET).encode(),
            "broken-area.md": b"# Pies\n- [ ] t\n",
        }
        self.fake.history = [(ts(12, 1), {"cooking.md": b"# Soups\n- [x] %s\n" % TASK_SECRET.encode()})]
        p = self.make()
        p.refresh()
        answers = [json.dumps(p.dashboard())]
        self.fake.blob_status = {blob_sha(b"# Pies\n- [ ] t\n"): 500}
        p.refresh()
        self.fake.blob_status = {}
        self.fake.status = 401
        p.refresh()
        self.fake.status = 404
        p.refresh()
        self.fake.status = None
        self.fake.files["cooking.md"] = b"x" * (1024 * 1024 + 1)
        p.refresh()
        self.fake.status = 500
        self.clock.now += 4000
        p.refresh()
        answers.append(json.dumps(p.dashboard()))
        log = "\n".join(self.logs.lines).lower()
        self.assertTrue(self.logs.lines)
        for secret in (TOKEN, "private-roadmap", "someone", TASK_SECRET, "secrettask"):
            self.assertNotIn(secret.lower(), log)
            self.assertNotIn(secret.lower(), "\n".join(answers).lower())
        for word in ("cooking", "broken", "soups", "pies", "127.0.0.1"):
            self.assertNotIn(word, log)
        for sha in (blob_sha(b"# Pies\n- [ ] t\n"), self.fake.commit_sha(0)):
            self.assertNotIn(sha, log)
        self.assertNotIn("2026-12", log)


class RefreshLoop(unittest.TestCase):
    def test_survives_any_error(self):
        calls = []
        stop = threading.Event()

        class Fake:
            def refresh(self):
                calls.append(1)
                if len(calls) == 1:
                    raise RuntimeError("boom")
                if len(calls) == 2:
                    raise KeyError("boom")
                if len(calls) >= 4:
                    stop.set()
                return 0

        with mock.patch.object(progress, "RETRY_AFTER_CRASH", 0):
            progress.refresh_loop(Fake(), stop)
        self.assertEqual(len(calls), 4)


class Server(Base):
    def setUp(self):
        super().setUp()
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n- [ ] u\n"}
        self.p = self.make()
        self.server = progress.make_server(self.p, "127.0.0.1", 0)
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def get(self, path, method="GET"):
        req = urllib.request.Request(self.base + path, method=method)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(req, timeout=5) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read(), e.headers

    def test_healthz(self):
        status, body, _ = self.get("/healthz")
        self.assertEqual((status, body), (200, b"ok"))

    def test_dashboard_json_before_and_after(self):
        status, body, headers = self.get("/dashboard.json")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"error": "not read yet", "read_at": None, "data": None})
        self.p.refresh()
        status, body, headers = self.get("/dashboard.json")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(headers["Cache-Control"], "no-store")
        answer = json.loads(body)
        self.assertEqual((answer["error"], answer["read_at"]), (None, NOW))
        self.assertEqual(answer["data"]["areas"][0]["name"], "Cooking")
        self.assertEqual(answer, self.p.dashboard())

    def test_tasks_json(self):
        self.assertEqual(json.loads(self.get("/tasks.json")[1]),
                         {"error": "not read yet", "read_at": None, "areas": None})
        self.fake.files = {"b.md": b"# Two\n- [ ] open\n", "a.md": (
            b"- [x] first\n# Soups\n- [X] **Leek** [soup](https://secret.example/x)\n"
            b"  - [ ] `snake_case` _now_ <b>\n```\n- [ ] an example\n```\n# Soups\n- [ ] again\n# None\n")}
        self.p.refresh()
        status, body, headers = self.get("/tasks.json")
        self.assertEqual((status, headers["Cache-Control"]), (200, "no-store"))
        answer = json.loads(body)
        self.assertEqual((answer["error"], answer["read_at"]), (None, NOW))
        self.assertEqual(answer["areas"], [
            {"name": "A", "sections": [
                {"name": "Without a heading", "tasks": [[True, "first"]]},
                {"name": "Soups", "tasks": [[True, "Leek soup"], [False, "snake_case now <b>"]]},
                {"name": "Soups", "tasks": [[False, "again"]]}]},
            {"name": "B", "sections": [{"name": "Two", "tasks": [[False, "open"]]}]}])
        # the same parts in the same order as on the dashboard, which has no task's text
        dashboard = self.get("/dashboard.json")[1]
        self.assertEqual([(a["name"], s["name"], len(s["tasks"])) for a in answer["areas"] for s in a["sections"]],
                         [(a["name"], s["name"], s["total"]) for a in json.loads(dashboard)["data"]["areas"] for s in a["sections"]])
        self.assertNotIn(b"Leek", dashboard)
        os.remove(os.path.join(self.secret_dir, "token"))
        self.p.refresh()
        self.assertEqual(json.loads(self.get("/tasks.json")[1]), {"error": "no key yet", "read_at": None, "areas": None})

    def test_a_long_task_is_cut(self):
        [(_, _, _, [(_, text)])] = progress.read_sections("- [ ] " + "w" * 1500)
        self.assertEqual((len(text), text[-1]), (601, "\u2026"))

    def test_dashboard_json_is_200_for_every_error(self):
        os.remove(os.path.join(self.secret_dir, "token"))
        self.p.refresh()
        status, body, _ = self.get("/dashboard.json")
        self.assertEqual((status, json.loads(body)),
                         (200, {"error": "no key yet", "read_at": None, "data": None}))
        self.write_secret()
        self.fake.status = 500
        self.p.refresh()
        status, body, _ = self.get("/dashboard.json?x=1")
        self.assertEqual((status, json.loads(body)["error"]), (200, "GitHub can't be read"))

    def test_progress_json_is_gone(self):
        self.p.refresh()
        self.assertEqual(self.get("/progress.json")[0], 404)

    def test_other_paths_and_methods(self):
        for path in ("/progress", "/progress.json", "/dashboard", "/dashboard.json/x",
                     "/../healthz", "/metrics"):
            self.assertEqual(self.get(path)[0], 404, path)
        for method in ("POST", "PUT", "DELETE", "HEAD"):
            self.assertNotEqual(self.get("/healthz", method)[0], 200, method)

    def test_the_three_page_files(self):
        csp = ("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
               "base-uri 'none'; form-action 'none'")
        for path, name, kind in (("/", "index.html", "text/html"),
                                 ("/dashboard.css", "dashboard.css", "text/css"),
                                 ("/dashboard.js", "dashboard.js", "text/javascript")):
            status, body, headers = self.get(path)
            self.assertEqual(status, 200, path)
            self.assertEqual(headers["Content-Type"], kind + "; charset=utf-8", path)
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff", path)
            self.assertEqual(headers["Cache-Control"], "no-store", path)
            self.assertEqual(headers["Content-Security-Policy"], csp, path)
            with open(os.path.join(PROGRAM_DIR, name), "rb") as f:
                self.assertEqual(body, f.read(), path)

    def test_nosniff_on_every_answer(self):
        self.p.refresh()
        for path in ("/healthz", "/dashboard.json", "/tasks.json", "/nope", "/favicon.ico", "/progress.json"):
            self.assertEqual(self.get(path)[2]["X-Content-Type-Options"], "nosniff", path)

    def test_no_path_opens_a_file(self):
        for path in ("/../progress.py", "/%2e%2e/progress.py", "/progress.py", "/index.html",
                     "/tests/test_progress.py", "/README.md", "/favicon.ico",
                     "/dashboard.js/", "/%2e%2e%2fprogress.py", "/..%5cprogress.py"):
            self.assertEqual(self.get(path)[0], 404, path)

    def test_pages_come_from_the_given_folder_at_the_start(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("index.html", "dashboard.css", "dashboard.js"):
                with open(os.path.join(folder, name), "wb") as f:
                    f.write(name.encode())
            pages = progress.load_pages(folder)
            for name in ("index.html", "dashboard.css", "dashboard.js"):
                os.remove(os.path.join(folder, name))  # the answers do not read the disk again
            server = progress.make_server(self.p, "127.0.0.1", 0, pages)
            self.addCleanup(server.server_close)
            threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
            self.addCleanup(server.shutdown)
            self.base = "http://127.0.0.1:%d" % server.server_address[1]
            self.assertEqual(self.get("/dashboard.css")[1], b"dashboard.css")

    def test_serving_prints_nothing(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
            self.get("/healthz")
            self.get("/nope")
        self.assertEqual(err.getvalue(), "")


class Pages(unittest.TestCase):
    def test_a_missing_file_stops_the_start(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("index.html", "dashboard.css"):  # dashboard.js is missing
                with open(os.path.join(folder, name), "wb") as f:
                    f.write(b"x")
            with self.assertRaises(OSError):
                progress.load_pages(folder)
            with mock.patch.object(progress, "PAGE_DIR", folder), \
                    mock.patch.object(progress, "Progress"), \
                    mock.patch.object(progress.threading, "Thread"):
                with self.assertRaises(SystemExit) as stop:
                    progress.main()
            self.assertNotEqual(stop.exception.code, 0)

    def read(self, name):
        with open(os.path.join(PROGRAM_DIR, name), encoding="utf-8") as f:
            return f.read()

    def test_the_script_never_writes_html(self):
        script = self.read("dashboard.js")
        for word in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write"):
            self.assertNotIn(word, script)

    def test_the_page_has_nothing_inline(self):
        page = self.read("index.html")
        self.assertNotRegex(page, r"(?i)<style")
        self.assertNotRegex(page, r"(?i)\sstyle\s*=")
        self.assertNotRegex(page, r"(?i)\son[a-z]+\s*=")
        for script in re.findall(r"(?is)<script\b([^>]*)>(.*?)</script>", page):
            self.assertIn("src=", script[0])
            self.assertEqual(script[1].strip(), "")

    def test_no_web_address_but_the_svg_namespace(self):
        for name in ("index.html", "dashboard.css", "dashboard.js"):
            text = self.read(name).replace("http://www.w3.org/2000/svg", "")
            self.assertNotRegex(text, r"(?i)https?:|//[a-z0-9.-]+\.[a-z]{2,}", name)


if __name__ == "__main__":
    unittest.main()
