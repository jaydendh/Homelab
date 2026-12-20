"""Tests for progress.py, against a fake GitHub on a free local port.

Run from the root of the repository:
    python -B -m unittest discover -s kubernetes/apps/roadmap-progress/tests
"""
import contextlib
import io
import json
import logging
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
from urllib.parse import quote, unquote

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import progress  # noqa: E402

REPO = "someone/private-roadmap"
TOKEN = "tok-SECRET-123"
TASK_SECRET = "buy the SECRETTASK"
LISTING = "/repos/%s/contents/" % REPO


class FakeGitHub:
    """A tiny stand-in for the GitHub contents API."""

    def __init__(self):
        self.files = {}  # name -> bytes
        self.entries = None  # listing override (list of dicts)
        self.status = None  # if set, every request answers this status
        self.file_status = {}  # name -> status
        self.redirect_to = None  # if set, every request answers 302 to this
        self.delay = 0
        self.cut = set()  # "listing" or a file name: send less than Content-Length says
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
                if self.path == LISTING:
                    entries = fake.entries
                    if entries is None:
                        entries = [
                            {"name": n, "type": "file", "size": len(b)}
                            for n, b in fake.files.items()
                        ]
                    return self.reply(200, json.dumps(entries).encode(),
                                      cut="listing" in fake.cut)
                prefix = LISTING
                if self.path.startswith(prefix):
                    name = unquote(self.path[len(prefix):])
                    if name in fake.file_status:
                        return self.reply(fake.file_status[name], b"{}")
                    if name in fake.files:
                        return self.reply(200, fake.files[name], cut=name in fake.cut)
                self.reply(404, b"{}")

            def reply(self, status, body, cut=False):
                self.send_response(status)
                if cut:
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body[: len(body) // 2])
                    self.close_connection = True
                    return
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        class Quiet(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                pass  # the client may hang up on purpose

        self.server = Quiet(("127.0.0.1", 0), Handler)
        self.api = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class FakeClock:
    def __init__(self):
        self.now = 1000.0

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
        return progress.Progress(self.fake.api, self.secret_dir, self.clock)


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


class AreaName(unittest.TestCase):
    def test_names(self):
        self.assertEqual(progress.area_name("work-notes.md"), "Work notes")
        self.assertEqual(progress.area_name("cooking.md"), "Cooking")
        self.assertEqual(progress.area_name("home_garden.MD"), "Home garden")

    def test_never_empty(self):
        self.assertTrue(progress.area_name(".md"))
        self.assertTrue(progress.area_name("---.md"))


class FetchAreas(Base):
    def fetch(self, token=TOKEN, repo=REPO):
        return progress.fetch_areas(self.fake.api, repo, token)

    def error_of(self, **kwargs):
        with self.assertRaises(progress.ApiError) as ctx:
            self.fetch(**kwargs)
        return ctx.exception.text

    def test_areas_sorted_with_numbers(self):
        self.fake.files = {
            "gardening.md": b"- [x] a\n" + b"- [ ] b\n" * 3,
            "cooking.md": b"- [x] a\n- [x] b\n- [ ] c\n",
        }
        self.assertEqual(
            self.fetch(),
            [
                {"name": "Cooking", "done": 2, "total": 3, "percent": 66, "label": "2 of 3 (66%)"},
                {"name": "Gardening", "done": 1, "total": 4, "percent": 25, "label": "1 of 4 (25%)"},
            ],
        )

    def test_199_of_200_is_99_percent(self):
        self.fake.files = {"a.md": b"- [x] t\n" * 199 + b"- [ ] t\n"}
        (area,) = self.fetch()
        self.assertEqual((area["percent"], area["label"]), (99, "199 of 200 (99%)"))

    def test_everything_done_is_100(self):
        self.fake.files = {"a.md": b"- [x] t\n" * 7}
        self.assertEqual(self.fetch()[0]["percent"], 100)

    def test_skipped_and_ignored_entries(self):
        task = b"- [ ] t\n"
        self.fake.files = {
            "README.md": task, "roadmap.md": task, "log.md": task,
            "focus.md": task, "inbox.md": task, "Readme.MD": task,
            "notes.txt": task, "empty.md": b"just words\n", "cooking.md": task,
        }
        self.fake.entries = [
            {"name": n, "type": "file", "size": len(b)} for n, b in self.fake.files.items()
        ] + [{"name": "folder.md", "type": "dir", "size": 0},
             {"name": "link.md", "type": "symlink", "size": 0},
             {"type": "file"}, {"name": 5, "type": "file"}, "junk"]
        self.assertEqual([a["name"] for a in self.fetch()], ["Cooking"])

    def test_request_shape_and_only_the_api_is_contacted(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        self.fetch()
        self.assertEqual([p for p, _ in self.fake.requests],
                         [LISTING, LISTING + "cooking.md"])
        for path, headers in self.fake.requests:
            self.assertEqual(headers["Authorization"], "Bearer " + TOKEN)
            self.assertEqual(headers["X-GitHub-Api-Version"], "2022-11-28")
            self.assertEqual(headers["User-Agent"], "roadmap-progress")
        self.assertEqual(self.fake.requests[1][1]["Accept"], "application/vnd.github.raw+json")

    def test_file_names_are_quoted(self):
        name = "caf\u00e9 & more #1?.md"
        self.fake.files = {name: b"- [x] t\n"}
        self.assertEqual(self.fetch()[0]["total"], 1)
        self.assertEqual(self.fake.requests[1][0], LISTING + quote(name, safe=""))

    def test_unusual_names_and_content_keep_it_running(self):
        self.fake.files = {
            "a\nb.md": b"- [x] t\n",
            "\u202e\U0001f600.md": b"\xff\xfe\x00\n- [ ] t\n\xff",
            "../x.md": b"- [ ] t\n",
        }
        areas = self.fetch()
        self.assertEqual(len(areas), 3)
        for path, _ in self.fake.requests[1:]:
            self.assertNotIn("/../", path)
            self.assertEqual(path.count("/"), LISTING.count("/"))

    def test_redirect_on_listing_is_an_error_and_nothing_follows(self):
        other = FakeGitHub()
        self.addCleanup(other.close)
        self.fake.redirect_to = other.api + "/stolen"
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def test_redirect_on_a_file_is_an_error_and_nothing_follows(self):
        other = FakeGitHub()
        self.addCleanup(other.close)
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        original = self.fake.server.RequestHandlerClass.do_GET

        def do_get(handler):
            if handler.path != LISTING:
                self.fake.redirect_to = other.api + "/stolen"
            original(handler)

        with mock.patch.object(self.fake.server.RequestHandlerClass, "do_GET", do_get):
            self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(other.requests, [])

    def test_proxy_settings_are_ignored(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        env = {"http_proxy": "http://127.0.0.1:9", "HTTP_PROXY": "http://127.0.0.1:9",
               "https_proxy": "http://127.0.0.1:9", "no_proxy": ""}
        with mock.patch.dict(os.environ, env):
            self.assertEqual(len(self.fetch()), 1)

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

    def test_status_of_a_file_counts_too(self):
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        self.fake.file_status = {"cooking.md": 403}
        self.assertEqual(self.error_of(), "GitHub refused the key")

    def test_timeout(self):
        self.fake.delay = 1
        with mock.patch.object(progress, "TIMEOUT", 0.2):
            self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_nothing_listening(self):
        with self.assertRaises(progress.ApiError) as ctx:
            progress.fetch_areas("http://127.0.0.1:1", REPO, TOKEN)
        self.assertEqual(ctx.exception.text, "GitHub can't be read")

    def test_bad_answers(self):
        for body in (b"not json", b'{"a": 1}', b"null"):
            with self.subTest(body=body):
                with mock.patch.object(self.fake, "entries", None):
                    self.fake.files = {}
                    handler = self.fake.server.RequestHandlerClass
                    original = handler.reply

                    def reply(h, status, _b, original=original, body=body):
                        original(h, status, body)

                    with mock.patch.object(handler, "reply", reply):
                        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_one_failing_file_fails_the_round(self):
        self.fake.files = {"a.md": b"- [ ] t\n", "b.md": b"- [ ] t\n", "c.md": b"- [ ] t\n"}
        self.fake.file_status = {"b.md": 500}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_file_too_big_by_listing(self):
        self.fake.files = {"a.md": b"- [ ] t\n"}
        self.fake.entries = [{"name": "a.md", "type": "file", "size": 1024 * 1024 + 1}]
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(len(self.fake.requests), 1)

    def test_file_too_big_in_fact(self):
        self.fake.files = {"a.md": b"- [ ] t\n" * (1024 * 1024 // 8) + b"x"}
        self.fake.entries = [{"name": "a.md", "type": "file", "size": 10}]
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_cut_off_file_fails_the_round(self):
        self.fake.files = {"a.md": b"- [x] t\n" * 50, "b.md": b"- [ ] t\n"}
        self.fake.cut = {"a.md"}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_cut_off_listing_fails_the_round(self):
        self.fake.files = {"a.md": b"- [x] t\n"}
        self.fake.cut = {"listing"}
        self.assertEqual(self.error_of(), "GitHub can't be read")

    def test_byte_order_mark_at_the_start_of_a_file(self):
        self.fake.files = {"a.md": b"\xef\xbb\xbf- [x] first\n- [ ] second\n"}
        self.assertEqual(self.fetch()[0]["label"], "1 of 2 (50%)")

    def test_file_of_exactly_one_megabyte_is_fine(self):
        self.fake.files = {"a.md": b"- [ ] t\n" * (1024 * 1024 // 8)}
        self.assertEqual(self.fetch()[0]["total"], 1024 * 1024 // 8)

    def test_at_most_50_files(self):
        self.fake.files = {"f%02d.md" % i: b"- [ ] t\n" for i in range(50)}
        self.assertEqual(len(self.fetch()), 50)
        self.fake.files["f50.md"] = b"- [ ] t\n"
        self.fake.requests.clear()
        self.assertEqual(self.error_of(), "GitHub can't be read")
        self.assertEqual(len(self.fake.requests), 1)

    def test_skipped_files_do_not_count_toward_the_50(self):
        self.fake.files = {"f%02d.md" % i: b"- [ ] t\n" for i in range(50)}
        self.fake.files["README.md"] = b"- [ ] t\n"
        self.fake.files["notes.txt"] = b"x"
        self.assertEqual(len(self.fetch()), 50)

    def test_bad_repo_or_token_never_leaves_the_program(self):
        for repo in ("", "norepo", "a/b/c", "a/..", "../b", "a b/c", "a/b\n/c", "a/b?x=1"):
            with self.subTest(repo=repo):
                self.assertEqual(self.error_of(repo=repo), "the roadmap was not found")
        for token in ("", "a b", "a\r\nX-Evil: 1", "t\u00f6ken"):
            with self.subTest(token=token):
                self.assertEqual(self.error_of(token=token), "GitHub refused the key")
        self.assertEqual(self.fake.requests, [])


class ProgressClass(Base):
    def test_no_secret_then_works_without_restart(self):
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.response(), (503, {"error": "no key yet"}))
        self.assertEqual(self.fake.requests, [])
        self.write_secret()
        self.assertEqual(p.refresh(), 600)
        status, body = p.response()
        self.assertEqual(status, 200)
        self.assertEqual(body["areas"][0]["label"], "1 of 1 (100%)")

    def test_missing_directory_and_half_a_secret(self):
        gone = os.path.join(self.secret_dir, "nope")
        p = progress.Progress(self.fake.api, gone, self.clock)
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.response(), (503, {"error": "no key yet"}))
        self.write_secret(token=None)
        q = self.make()
        q.refresh()
        self.assertEqual(q.response(), (503, {"error": "no key yet"}))
        self.write_secret(token="  \n")
        q.refresh()
        self.assertEqual(q.response(), (503, {"error": "no key yet"}))

    def test_values_are_trimmed(self):
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        self.write_secret(repo=REPO + "\r\n", token="\ufeff" + TOKEN + "\n")
        p = self.make()
        p.refresh()
        self.assertEqual(p.response()[0], 200)

    def test_before_the_first_round(self):
        self.assertEqual(self.make().response()[0], 503)

    def test_error_texts(self):
        self.write_secret()
        for status, text in [(401, "GitHub refused the key"),
                             (403, "GitHub refused the key"),
                             (404, "the roadmap was not found"),
                             (500, "GitHub can't be read")]:
            with self.subTest(status=status):
                self.fake.status = status
                p = self.make()
                self.assertEqual(p.refresh(), 60)
                self.assertEqual(p.response(), (503, {"error": text}))

    def test_timeout_is_a_generic_error(self):
        self.write_secret()
        self.fake.delay = 1
        p = self.make()
        with mock.patch.object(progress, "TIMEOUT", 0.2):
            p.refresh()
        self.assertEqual(p.response(), (503, {"error": "GitHub can't be read"}))

    def test_old_numbers_for_an_hour_then_an_error(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n- [ ] u\n"}
        p = self.make()
        self.assertEqual(p.refresh(), 600)
        good = p.response()
        self.assertEqual(good[0], 200)
        self.fake.status = 500
        for elapsed in (1, 60, 600, 3599, 3600):
            self.clock.now = 1000.0 + elapsed
            self.assertEqual(p.refresh(), 60)
            self.assertEqual(p.response(), good, elapsed)
        self.clock.now = 1000.0 + 3601
        p.refresh()
        self.assertEqual(p.response(), (503, {"error": "GitHub can't be read"}))
        self.clock.now = 1000.0 + 90000
        self.assertEqual(p.response(), (503, {"error": "GitHub can't be read"}))

    def test_key_expires_and_recovers_after_the_secret_is_replaced(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.status = 401
        self.clock.now += 4000
        p.refresh()
        self.assertEqual(p.response(), (503, {"error": "GitHub refused the key"}))
        self.fake.status = None
        self.write_secret(token="tok-NEW-456")
        self.clock.now += 60
        self.assertEqual(p.refresh(), 600)
        self.assertEqual(p.response()[0], 200)
        self.assertEqual(self.fake.requests[-1][1]["Authorization"], "Bearer tok-NEW-456")

    def test_a_new_success_resets_the_hour(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.status = 500
        self.clock.now += 3000
        p.refresh()
        self.fake.status = None
        self.clock.now += 100
        p.refresh()
        self.fake.status = 500
        self.clock.now += 3500
        p.refresh()
        self.assertEqual(p.response()[0], 200)

    def test_numbers_come_from_the_newest_good_round(self):
        self.write_secret()
        self.fake.files = {"cooking.md": b"- [ ] t\n"}
        p = self.make()
        p.refresh()
        self.fake.files = {"cooking.md": b"- [x] t\n", "gardening.md": b"- [ ] t\n"}
        p.refresh()
        names = [a["name"] for a in p.response()[1]["areas"]]
        self.assertEqual(names, ["Cooking", "Gardening"])

    def test_one_bad_file_means_old_numbers_not_a_short_list(self):
        self.write_secret()
        self.fake.files = {"a.md": b"- [x] t\n", "b.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        self.fake.file_status = {"b.md": 500}
        p.refresh()
        status, body = p.response()
        self.assertEqual((status, len(body["areas"])), (200, 2))
        self.clock.now += 3601
        self.assertEqual(p.response()[0], 503)

    def test_secret_removed_drops_the_numbers(self):
        self.write_secret()
        self.fake.files = {"a.md": b"- [x] t\n"}
        p = self.make()
        p.refresh()
        os.remove(os.path.join(self.secret_dir, "token"))
        self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.response(), (503, {"error": "no key yet"}))

    def test_an_unexpected_error_inside_refresh_is_an_ordinary_failure(self):
        self.write_secret()
        p = self.make()
        with mock.patch.object(progress, "fetch_areas", side_effect=RuntimeError("boom " + TOKEN)):
            self.assertEqual(p.refresh(), 60)
        self.assertEqual(p.response(), (503, {"error": "GitHub can't be read"}))
        self.assertFalse(any(TOKEN in line for line in self.logs.lines))

    def test_nothing_private_in_answers_or_log(self):
        self.write_secret()
        self.fake.files = {
            "cooking.md": ("- [x] %s\n- [ ] more\n" % TASK_SECRET).encode(),
            "broken-area.md": b"- [ ] t\n",
        }
        p = self.make()
        p.refresh()
        answers = [json.dumps(p.response())]
        self.fake.file_status = {"broken-area.md": 500}
        p.refresh()
        answers.append(json.dumps(p.response()))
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
        answers.append(json.dumps(p.response()))
        log = "\n".join(self.logs.lines).lower()
        self.assertTrue(self.logs.lines)
        for secret in (TOKEN, "private-roadmap", "someone", TASK_SECRET, "secrettask"):
            self.assertNotIn(secret.lower(), log)
            self.assertNotIn(secret.lower(), "\n".join(answers).lower())
        for word in ("cooking", "broken"):
            self.assertNotIn(word, log)
        self.assertNotIn("127.0.0.1", log)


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

    def test_progress_json_before_and_after(self):
        status, body, headers = self.get("/progress.json")
        self.assertEqual(status, 503)
        self.p.refresh()
        status, body, headers = self.get("/progress.json")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(json.loads(body), {"areas": [
            {"name": "Cooking", "done": 1, "total": 2, "percent": 50, "label": "1 of 2 (50%)"}]})

    def test_error_answer(self):
        os.remove(os.path.join(self.secret_dir, "token"))
        self.p.refresh()
        status, body, _ = self.get("/progress.json")
        self.assertEqual((status, json.loads(body)), (503, {"error": "no key yet"}))

    def test_other_paths_and_methods(self):
        for path in ("/", "/progress", "/progress.json/x", "/../healthz", "/metrics"):
            self.assertEqual(self.get(path)[0], 404, path)
        for method in ("POST", "PUT", "DELETE", "HEAD"):
            self.assertNotEqual(self.get("/healthz", method)[0], 200, method)

    def test_serving_prints_nothing(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
            self.get("/healthz")
            self.get("/nope")
        self.assertEqual(err.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
