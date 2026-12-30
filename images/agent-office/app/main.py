"""The agent office server: takes events from Claude Code hooks, shows who does what."""

import asyncio
import json
import mimetypes
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError

from app.looks import LookChange, Looks
from app.office import Event, Office, Team

STATIC = Path(__file__).parent / "static"
CSP = "default-src 'self'; frame-ancestors 'self'"
PARENT = re.compile(r"https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?")
EVENT_LIMIT = 4096
TEAM_LIMIT = 16384
LOOK_LIMIT = 1024

# The same file types on every system: the slim Linux image has no list, and some
# Windows registries have a wrong one (a wrong type for .js and no module loads).
TYPES = {".js": "text/javascript", ".json": "application/json", ".webp": "image/webp",
         ".css": "text/css", ".html": "text/html", ".txt": "text/plain", ".svg": "image/svg+xml"}
for ending, kind in TYPES.items():
    mimetypes.add_type(kind, ending)


def no_cache(app):
    """On / and /static/ (also 304 and 404): ask each time, so old and new files never mix."""
    async def wrapped(scope, receive, send):
        path = scope.get("path", "")
        if scope["type"] != "http" or not (path == "/" or path.startswith("/static/")):
            return await app(scope, receive, send)

        async def send_with(message):
            if message["type"] == "http.response.start":
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() not in (b"cache-control", b"x-content-type-options")]
                headers += [(b"cache-control", b"no-cache"), (b"x-content-type-options", b"nosniff")]
                message = {**message, "headers": headers}
            await send(message)
        await app(scope, receive, send_with)
    return wrapped


def payload(office: Office, snapshot: dict | None = None) -> str:
    """The JSON that /api/people and the stream both send."""
    snap = snapshot if snapshot is not None else office.snapshot()
    return json.dumps({"now": office.now(), **snap}, separators=(",", ":"))


async def updates(office: Office, keepalive: float = 15.0, interval: float = 0.25,
                  mono=time.monotonic, sleep=asyncio.sleep):
    """Server-sent events: the whole picture at once, then again after each change.

    A new `now` alone is not a change. We look at most 4 times a second, so a
    viewer gets at most 4 updates a second, and people who are due to leave
    leave here too, without a new event.
    """
    snap = office.snapshot()
    last = json.dumps(snap, sort_keys=True)
    yield f"data: {payload(office, snap)}\n\n"
    quiet_since = mono()
    while True:
        await sleep(interval)
        snap = office.snapshot()
        text = json.dumps(snap, sort_keys=True)
        if text != last:
            last = text
            quiet_since = mono()
            yield f"data: {payload(office, snap)}\n\n"
        elif mono() - quiet_since >= keepalive:
            quiet_since = mono()
            yield ": still here\n\n"


async def read_body(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            too_big = int(declared) > limit
        except ValueError:
            raise HTTPException(status_code=400, detail="Bad Content-Length")
        if too_big:
            raise HTTPException(status_code=413, detail="Body too large")
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            raise HTTPException(status_code=413, detail="Body too large")
    return body


def parse(model: type[BaseModel], body: bytes):
    try:
        return model.model_validate_json(body)
    except ValidationError as err:
        detail = err.errors(include_url=False, include_input=False, include_context=False)
        raise HTTPException(status_code=422, detail=detail)


def policy(framed_by: str) -> str:
    """The page's policy. framed_by lists the pages that may show it in a frame, with spaces."""
    parents = framed_by.split()
    for parent in parents:
        # Only a plain address: anything else could widen the policy or add rules to it.
        if not PARENT.fullmatch(parent):
            raise RuntimeError(f"FRAMED_BY: not http:// or https:// and a host name: {parent!r}")
    return " ".join([CSP, *parents])


def create_app(office: Office | None = None) -> FastAPI:
    office = office or Office(looks=Looks(os.environ.get("LOOKS_FILE", "")))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        token = os.environ.get("OFFICE_TOKEN", "")
        if not token:
            raise RuntimeError("OFFICE_TOKEN is missing or empty")
        app.state.token = token.encode()
        app.state.policy = policy(os.environ.get("FRAMED_BY", ""))
        yield

    app = FastAPI(title="Agent office", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)  # docs load scripts from the internet

    def require_token(request: Request) -> None:
        header = request.headers.get("authorization", "")
        scheme, _, given = header.partition(" ")
        ok = (scheme.lower() == "bearer" and given != ""
              and secrets.compare_digest(given.encode(), request.app.state.token))
        if not ok:
            raise HTTPException(status_code=401, detail="Unauthorized",
                                headers={"WWW-Authenticate": "Bearer"})

    @app.post("/api/events", status_code=204)
    async def post_event(request: Request) -> Response:
        require_token(request)
        event = parse(Event, await read_body(request, EVENT_LIMIT))
        office.apply(event)
        return Response(status_code=204)

    @app.put("/api/team", status_code=204)
    async def put_team(request: Request) -> Response:
        require_token(request)
        team = parse(Team, await read_body(request, TEAM_LIMIT))
        office.set_team(team)
        return Response(status_code=204)

    # No token here, on purpose: looks are a toy, and anybody who can reach the office may
    # change one (only from fixed lists, only for somebody it knows). Another website can't
    # do it from a visitor's browser: a PUT with a JSON body from another origin needs a
    # permission check first, and this server never gives that permission.
    @app.put("/api/look", status_code=204)
    async def put_look(request: Request) -> Response:
        change = parse(LookChange, await read_body(request, LOOK_LIMIT))
        # A short synchronous write is fine: there is one worker, and this runs in the event
        # loop, so nothing else changes the looks while it runs.
        try:
            known = office.set_look(change.machine, change.name, change.look)
        except OSError:
            raise HTTPException(status_code=503, detail="The look could not be saved")
        if not known:
            raise HTTPException(status_code=404, detail="Nobody of that name is in the office")
        return Response(status_code=204)

    @app.get("/api/people")
    async def get_people() -> Response:  # in the event loop: no race with apply()
        return Response(payload(office), media_type="application/json")

    @app.get("/api/stream")
    async def stream() -> StreamingResponse:
        return StreamingResponse(
            updates(office), media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok"}

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC / "index.html", headers={"Content-Security-Policy": app.state.policy})

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    app.add_middleware(no_cache)
    return app


app = create_app()
