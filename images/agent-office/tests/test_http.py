import asyncio
import json
import mimetypes
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.looks import Look
from app.main import create_app, updates
from app.office import Event, Office, Team

TOKEN = "test-token-not-secret"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
EVENT = dict(machine="pc", session="a" * 16, agent="", role="claude", project="Homelab",
             event="PreToolUse", tool="Edit", detail="main.py", at=1000)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    with TestClient(create_app()) as c:
        yield c


def post(client, body, headers=AUTH):
    return client.post("/api/events", content=json.dumps(body), headers={**headers, "Content-Type": "application/json"})


# ---- startup and plain routes ------------------------------------------

@pytest.mark.parametrize("value", [None, ""])
def test_missing_or_empty_token_stops_startup(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("OFFICE_TOKEN", raising=False)
    else:
        monkeypatch.setenv("OFFICE_TOKEN", value)
    with pytest.raises(Exception):
        with TestClient(create_app()):
            pass


def test_healthz(client):
    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


@pytest.mark.parametrize("value, parents", [
    (None, ""),
    ("", ""),
    ("https://home.example.org", " https://home.example.org"),
    (" https://home.example.org  http://home.example.lan ", " https://home.example.org http://home.example.lan"),
])
def test_index_csp_names_the_pages_that_may_frame_it(monkeypatch, value, parents):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    if value is None:
        monkeypatch.delenv("FRAMED_BY", raising=False)
    else:
        monkeypatch.setenv("FRAMED_BY", value)
    with TestClient(create_app()) as c:
        r = c.get("/")
    assert r.status_code == 200
    assert r.headers["content-security-policy"] == "default-src 'self'; frame-ancestors 'self'" + parents


@pytest.mark.parametrize("value", [
    "home.example.org", "*", "https://*", "https://", "https://a.example/path", "ftp://a.example",
    "https://a.example; script-src *", "https://a.example,https://b.example", "https://ok.example home",
])
def test_a_broken_framed_by_stops_startup(monkeypatch, value):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    monkeypatch.setenv("FRAMED_BY", value)
    with pytest.raises(RuntimeError, match="FRAMED_BY"):
        with TestClient(create_app()):
            pass


def test_people_needs_no_token(client):
    r = client.get("/api/people")
    assert r.status_code == 200
    body = r.json()
    assert body["people"] == [] and body["teams"] == {}
    assert isinstance(body["now"], (int, float))


# ---- auth ----------------------------------------------------------------

@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": "Bearer "},
                                     {"Authorization": ""}, {"Authorization": TOKEN}])
def test_events_refuse_bad_tokens(client, headers):
    assert post(client, EVENT, headers).status_code == 401


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": "Bearer "}])
def test_team_refuses_bad_tokens(client, headers):
    r = client.put("/api/team", json={"machine": "pc", "agents": []}, headers=headers)
    assert r.status_code == 401


def test_event_accepted_and_shown(client):
    assert post(client, EVENT).status_code == 204
    people = client.get("/api/people").json()["people"]
    assert [p["state"] for p in people] == ["typing"]


# ---- validation ------------------------------------------------------------

def test_unknown_field_422(client):
    assert post(client, {**EVENT, "prompt": "hi"}).status_code == 422


def test_long_text_422(client):
    assert post(client, {**EVENT, "detail": "x" * 121}).status_code == 422


def test_unknown_event_422(client):
    assert post(client, {**EVENT, "event": "Bogus"}).status_code == 422


def test_not_json_422(client):
    r = client.post("/api/events", content=b"nope", headers=AUTH)
    assert r.status_code == 422


def test_event_too_large_413(client):
    r = client.post("/api/events", content=b"x" * 4097, headers=AUTH)
    assert r.status_code == 413


def test_event_content_length_over_4096_413(client):
    r = client.post("/api/events", content=b"{}", headers={**AUTH, "Content-Length": "4097"})
    assert r.status_code == 413


def test_team_too_large_413(client):
    r = client.put("/api/team", content=b"x" * 16385, headers=AUTH)
    assert r.status_code == 413


def test_team_between_4k_and_16k_is_fine(client):
    agents = [{"name": f"agent-{i}", "about": "y" * 100, "color": "blue", "hat": "cap"} for i in range(40)]
    r = client.put("/api/team", json={"machine": "pc", "agents": agents}, headers=AUTH)
    assert r.status_code == 204


def test_team_bad_color_hat_and_count_422(client):
    base = {"machine": "pc", "agents": [{"name": "a"}]}
    for agent in ({"name": "a", "color": "black"}, {"name": "a", "hat": "top"}):
        r = client.put("/api/team", json={**base, "agents": [agent]}, headers=AUTH)
        assert r.status_code == 422
    r = client.put("/api/team", json={"machine": "pc", "agents": [{"name": "a"}] * 41}, headers=AUTH)
    assert r.status_code == 422


def test_team_shows_in_people(client):
    r = client.put("/api/team", json={"machine": "pc", "agents": [{"name": "scout", "about": "Looks", "color": "blue", "hat": "cap"}]},
                   headers=AUTH)
    assert r.status_code == 204
    teams = client.get("/api/people").json()["teams"]
    assert teams == {"pc": [{"name": "scout", "about": "Looks", "color": "blue", "hat": "cap"}]}


# ---- the stream ------------------------------------------------------------

class FakeTime:
    def __init__(self):
        self.t = 0.0

    def mono(self):
        return self.t

    async def sleep(self, seconds):
        self.t += seconds


def run(coro):
    return asyncio.run(coro)


def event(**kw):
    return Event(**{**EVENT, **kw})


def test_stream_first_message_at_once_then_change_then_keepalive():
    ft = FakeTime()
    clock = [1000.0]
    office = Office(clock=lambda: clock[0])

    async def go():
        gen = updates(office, mono=ft.mono, sleep=ft.sleep)
        first = await gen.__anext__()
        assert ft.t == 0
        assert first.startswith("data: ") and first.endswith("\n\n")
        assert json.loads(first[6:])["people"] == []

        office.apply(event())
        second = await gen.__anext__()
        data = json.loads(second[6:])
        assert [p["state"] for p in data["people"]] == ["typing"]
        assert ft.t <= 0.25 + 1e-9

        # time passing alone is not a change
        clock[0] += 1
        start = ft.t
        third = await gen.__anext__()
        assert third == ": still here\n\n"
        assert ft.t - start >= 15
        await gen.aclose()

    run(go())


def test_stream_shows_new_team_and_departures():
    ft = FakeTime()
    clock = [1000.0]
    office = Office(clock=lambda: clock[0])
    office.apply(event(agent="1" * 16, role="builder", event="SubagentStart"))

    async def go():
        gen = updates(office, mono=ft.mono, sleep=ft.sleep)
        first = json.loads((await gen.__anext__())[6:])
        assert len(first["people"]) == 2
        office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
        msg = json.loads((await gen.__anext__())[6:])
        assert msg["teams"]["pc"][0]["name"] == "scout"
        clock[0] += 31 * 60  # the helper is due to leave: no new event
        msg = json.loads((await gen.__anext__())[6:])
        assert len(msg["people"]) == 1
        await gen.aclose()

    run(go())


def test_stream_sends_at_most_four_updates_a_second():
    ft = FakeTime()
    office = Office(clock=lambda: 1000.0)

    async def go():
        gen = updates(office, mono=ft.mono, sleep=ft.sleep)
        await gen.__anext__()
        times = []
        for i in range(5):
            office.apply(event(at=1000 + i, tool="Bash", detail=f"d{i}"))
            await gen.__anext__()
            times.append(ft.t)
        await gen.aclose()
        return times

    times = run(go())
    assert all(b - a >= 0.25 - 1e-9 for a, b in zip(times, times[1:]))


def test_stream_route_exists(client):
    assert any(getattr(r, "path", "") == "/api/stream" for r in client.app.routes)


# ---- fix round ---------------------------------------------------------

def test_people_endpoint_runs_in_the_event_loop(client):
    import inspect
    route = next(r for r in client.app.routes if getattr(r, "path", "") == "/api/people")
    assert inspect.iscoroutinefunction(route.endpoint)


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_docs_are_off(client, path):
    assert client.get(path).status_code == 404


def test_event_without_content_length_over_limit_413(client):
    r = client.post("/api/events", content=iter([b"x" * 3000, b"x" * 3000]), headers=AUTH)
    assert r.status_code == 413


def test_team_without_content_length_over_limit_413(client):
    r = client.put("/api/team", content=iter([b"x" * 9000, b"x" * 9000]), headers=AUTH)
    assert r.status_code == 413


def test_token_that_is_only_the_start_gives_401(client):
    assert post(client, EVENT, {"Authorization": f"Bearer {TOKEN[:-1]}"}).status_code == 401
    assert post(client, EVENT, {"Authorization": f"Bearer {TOKEN}x"}).status_code == 401


# ---- file types and caching -------------------------------------------------

STATIC_DIR = Path(__file__).parent.parent / "app" / "static"
FILES = sorted(p.relative_to(STATIC_DIR).as_posix() for p in STATIC_DIR.rglob("*") if p.is_file())
TYPES = {".js": "text/javascript", ".json": "application/json", ".webp": "image/webp",
         ".css": "text/css", ".html": "text/html", ".txt": "text/plain", ".svg": "image/svg+xml"}


def test_there_are_files_to_check():
    assert any(f.endswith(".webp") for f in FILES) and any(f.endswith(".js") for f in FILES)


@pytest.mark.parametrize("rel", FILES)
def test_every_static_file_has_type_and_header(client, rel):
    r = client.get(f"/static/{rel}")
    assert r.status_code == 200
    assert r.headers["content-type"].split(";")[0] == TYPES[Path(rel).suffix]
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.content == (STATIC_DIR / rel).read_bytes()


@pytest.mark.parametrize("ending", sorted(TYPES))
def test_types_do_not_depend_on_the_system(monkeypatch, ending):
    # a wrong registry (or an empty list, as in the slim image): the app must still say the right type
    import importlib
    mimetypes.init()
    import app.main
    monkeypatch.setitem(mimetypes._db.types_map[True], ending, "application/x-wrong")
    assert mimetypes.guess_type("x" + ending)[0] == "application/x-wrong"
    try:
        importlib.reload(app.main)  # runs the add_type lines again, on the wrong list
        assert mimetypes.guess_type("x" + ending)[0] == TYPES[ending]
    finally:
        monkeypatch.undo()
        importlib.reload(app.main)


def test_index_is_not_cached_and_keeps_csp(client):
    r = client.get("/")
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in r.headers


def test_unchanged_static_file_is_304_with_header_and_no_body(client):
    first = client.get("/static/world.js")
    assert first.headers["etag"]
    r = client.get("/static/world.js", headers={"If-None-Match": first.headers["etag"]})
    assert r.status_code == 304
    assert r.content == b""
    assert r.headers["cache-control"] == "no-cache"


def test_missing_static_file_404_is_not_cached(client):
    r = client.get("/static/nothing.js")
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-cache"


def test_api_answers_are_untouched(client):
    assert "x-content-type-options" not in client.get("/api/people").headers


# ---- looks ---------------------------------------------------------------------

LOOK = dict(color="blue", hat="crown", cut="bun", hair="blond", skin="tan")


def put_look(client, body, headers=None):
    raw = body if isinstance(body, (str, bytes)) else json.dumps(body)
    return client.put("/api/look", content=raw, headers={"Content-Type": "application/json", **(headers or {})})


def with_team(client, machine="pc", names=("scout",)):
    r = client.put("/api/team", json={"machine": machine, "agents": [{"name": n} for n in names]}, headers=AUTH)
    assert r.status_code == 204


def test_a_look_needs_no_token_and_shows_in_people(client):
    with_team(client)
    r = put_look(client, {"machine": "pc", "name": "scout", "look": LOOK})
    assert r.status_code == 204 and r.content == b""
    assert client.get("/api/people").json()["looks"] == {"pc": {"scout": LOOK}}


def test_people_has_empty_looks_at_first(client):
    assert client.get("/api/people").json()["looks"] == {}


def test_null_forgets_a_look(client):
    with_team(client)
    put_look(client, {"machine": "pc", "name": "scout", "look": LOOK})
    assert put_look(client, {"machine": "pc", "name": "scout", "look": None}).status_code == 204
    assert client.get("/api/people").json()["looks"] == {}


def test_a_look_for_somebody_unknown_is_404(client):
    assert put_look(client, {"machine": "pc", "name": "scout", "look": LOOK}).status_code == 404
    with_team(client)
    assert put_look(client, {"machine": "mac", "name": "scout", "look": LOOK}).status_code == 404
    assert put_look(client, {"machine": "pc", "name": "scout", "look": None}).status_code == 204
    assert client.get("/api/people").json()["looks"] == {}


def test_a_session_of_claude_counts_for_the_machine(client):
    assert post(client, EVENT).status_code == 204
    assert put_look(client, {"machine": "pc", "name": "claude", "look": LOOK}).status_code == 204


@pytest.mark.parametrize("body", [
    {"machine": "pc", "name": "scout", "look": {**LOOK, "hat": "tophat"}},
    {"machine": "pc", "name": "scout", "look": {**LOOK, "color": 3}},
    {"machine": "pc", "name": "scout", "look": {**LOOK, "extra": "x"}},
    {"machine": "pc", "name": "scout", "look": {k: v for k, v in LOOK.items() if k != "skin"}},
    {"machine": "pc", "name": "scout", "look": {}},
    {"machine": "pc", "name": "scout", "look": "blue"},
    {"machine": "pc", "name": "scout"},
    {"machine": "pc", "name": "", "look": LOOK},
    {"machine": "", "name": "scout", "look": LOOK},
    {"machine": "m" * 33, "name": "scout", "look": LOOK},
    {"machine": "pc", "name": "n" * 41, "look": LOOK},
    {"machine": "pc", "name": 5, "look": LOOK},
    {"machine": "pc", "name": "scout", "look": LOOK, "extra": 1},
    [], "text", None,
])
def test_a_bad_look_is_422_and_changes_nothing(client, body):
    with_team(client)
    assert put_look(client, body).status_code == 422
    assert client.get("/api/people").json()["looks"] == {}


def test_a_look_that_is_not_json_is_422(client):
    assert put_look(client, "{nope").status_code == 422
    assert put_look(client, b"").status_code == 422


def test_a_look_body_over_1_kb_is_413(client):
    big = {"machine": "pc", "name": "scout", "look": LOOK, "pad": "x" * 1100}
    assert put_look(client, big).status_code == 413


def test_a_look_body_without_content_length_over_1_kb_is_413(client):
    def chunks():
        yield b'{"machine":"pc","name":"scout","look":null,"pad":"'
        yield b"x" * 2000
        yield b'"}'
    r = client.put("/api/look", content=chunks(), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_a_body_of_exactly_1024_bytes_is_not_413(client):
    with_team(client)
    body = '{"machine":"pc","name":"scout","look":null}'
    body = body[:-1] + " " * (1024 - len(body)) + "}"
    assert len(body) == 1024
    assert put_look(client, body).status_code == 204


@pytest.mark.parametrize("name", ["__proto__", "constructor", "../x", "n" * 40, "\U0001F600"])
def test_strange_names_are_harmless(client, name):
    with_team(client, names=(name,))
    assert put_look(client, {"machine": "pc", "name": name, "look": LOOK}).status_code == 204
    assert client.get("/api/people").json()["looks"]["pc"][name] == LOOK


def test_events_and_team_still_need_the_token(client):
    assert client.post("/api/events", json=EVENT).status_code == 401
    assert client.put("/api/team", json={"machine": "pc", "agents": []}).status_code == 401
    assert put_look(client, {"machine": "pc", "name": "scout", "look": None}).status_code == 404  # not 401


def test_a_look_does_not_answer_get_or_post(client):
    assert client.get("/api/look").status_code == 405
    assert client.post("/api/look", json={}).status_code == 405


def test_a_saved_look_survives_a_new_app(monkeypatch, tmp_path):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    monkeypatch.setenv("LOOKS_FILE", str(tmp_path / "looks.json"))
    with TestClient(create_app()) as c:
        with_team(c)
        assert put_look(c, {"machine": "pc", "name": "scout", "look": LOOK}).status_code == 204
    with TestClient(create_app()) as c:
        assert c.get("/api/people").json()["looks"] == {"pc": {"scout": LOOK}}
        with_team(c)  # the team is not kept, the look is
        assert put_look(c, {"machine": "pc", "name": "scout", "look": None}).status_code == 204
    with TestClient(create_app()) as c:
        assert c.get("/api/people").json()["looks"] == {}


def test_without_looks_file_the_office_keeps_looks_in_memory(client, tmp_path):
    with_team(client)
    assert put_look(client, {"machine": "pc", "name": "scout", "look": LOOK}).status_code == 204
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("content", ["", "garbage", "[]", '{"version":1,"looks":[{"machine":"pc"}]}'])
def test_a_broken_looks_file_does_not_stop_the_office(monkeypatch, tmp_path, content):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    path = tmp_path / "looks.json"
    path.write_text(content)
    monkeypatch.setenv("LOOKS_FILE", str(path))
    with TestClient(create_app()) as c:
        assert c.get("/healthz").status_code == 200
        assert c.get("/api/people").json()["looks"] == {}
        with_team(c)
        assert put_look(c, {"machine": "pc", "name": "scout", "look": LOOK}).status_code == 204


def test_a_save_that_cannot_be_written_is_503_and_changes_nothing(monkeypatch, tmp_path):
    monkeypatch.setenv("OFFICE_TOKEN", TOKEN)
    monkeypatch.setenv("LOOKS_FILE", str(tmp_path / "gone" / "looks.json"))
    with TestClient(create_app()) as c:
        assert c.get("/healthz").status_code == 200
        with_team(c)
        assert put_look(c, {"machine": "pc", "name": "scout", "look": LOOK}).status_code == 503
        assert c.get("/api/people").json()["looks"] == {}


def test_a_saved_look_reaches_an_open_stream(monkeypatch):
    ft = FakeTime()
    office = Office(clock=lambda: 1000.0)
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))

    async def go():
        gen = updates(office, mono=ft.mono, sleep=ft.sleep)
        first = json.loads((await gen.__anext__())[6:])
        assert first["looks"] == {}
        office.set_look("pc", "scout", Look(**LOOK))
        second = json.loads((await gen.__anext__())[6:])
        assert second["looks"] == {"pc": {"scout": LOOK}}
        office.set_look("pc", "scout", None)
        third = json.loads((await gen.__anext__())[6:])
        assert third["looks"] == {}
        await gen.aclose()

    run(go())
