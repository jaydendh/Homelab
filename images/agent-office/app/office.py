"""Who is doing what in the office: events in, people out. Only looks are kept on disk (see looks.py)."""

import time
from typing import Callable, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.looks import Look, Looks

EventName = Literal[
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
    "PermissionRequest", "Notification", "Stop", "StopFailure", "Interrupt",
    "SubagentStart", "SubagentStop", "SessionEnd",
]
Color = Literal["", "red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"]
Hat = Literal["", "none", "cap", "helmet", "glasses", "graduation", "beanie",
              "headphones", "crown", "chef", "bow"]


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine: str = Field(min_length=1, max_length=32)
    session: str = Field(pattern=r"^[0-9a-f]{16}$")
    agent: str = Field(pattern=r"^([0-9a-f]{16})?$")
    role: str = Field(min_length=1, max_length=40)
    project: str = Field(default="", max_length=60)
    event: EventName
    tool: str = Field(default="", max_length=80)
    helper: str = Field(default="", max_length=40)
    detail: str = Field(default="", max_length=120)
    task: str = Field(default="", max_length=120)
    at: int


class TeamAgent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=40)
    about: str = Field(default="", max_length=120)
    color: Color = ""
    hat: Hat = ""


class Team(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine: str = Field(min_length=1, max_length=32)
    agents: list[TeamAgent] = Field(max_length=40)


ENDING = {"Stop", "StopFailure", "Interrupt", "SubagentStop", "SessionEnd"}
TYPING = {"Edit", "Write", "NotebookEdit"}
READING = {"Read", "Grep", "Glob", "WebFetch", "WebSearch"}
ASKING = {"AskUserQuestion", "ExitPlanMode"}

MAX_PEOPLE = 60
MAX_STEPS = 8
HELPER_QUIET = 30 * 60 * 1000
SESSION_QUIET = 2 * 3600 * 1000
WAITING_QUIET = 12 * 3600 * 1000
PAIR_WINDOW = 10_000
MAX_TOMBS = 500
MAX_CALLS = 200


class _Person:
    def __init__(self, event: Event, now: float):
        self.id = event.session + (":" + event.agent if event.agent else "")
        self.session = event.session
        self.is_helper = bool(event.agent)
        self.machine = event.machine
        self.role = event.role
        self.project = event.project
        self.state = "thinking"
        self.tool = ""
        self.detail = ""
        self.task = ""
        self.since = now
        self.last = None
        self.steps: list[dict] = []
        self.event_at = event.at  # the newest client time applied
        self.seen = now  # server time of the last event
        self.arrived_at = event.at
        self.pre_at = -1  # client time of the newest PreToolUse seen
        self.pairable = True  # its task may still come from an Agent call
        self.own_task = False  # it has a task of its own: pairing must not touch it

    def step(self, text: str, now: float) -> None:
        self.steps.insert(0, {"at": now, "text": text})
        del self.steps[MAX_STEPS:]

    def set_state(self, state: str, now: float) -> None:
        if state != self.state:
            self.state = state
            self.since = now

    def as_dict(self) -> dict:
        return {
            "id": self.id, "machine": self.machine, "role": self.role,
            "project": self.project, "state": self.state, "tool": self.tool,
            "detail": self.detail, "task": self.task,
            "parent": self.session if self.is_helper else None,
            "since": self.since,
            "last": dict(self.last) if self.last else None,
            "steps": [dict(s) for s in self.steps],
        }


def _step_text(e: Event) -> str | None:
    """The line shown in a person's steps, or None when the event adds none."""
    ev, tool, detail = e.event, e.tool, e.detail
    if ev in ("SessionStart", "SubagentStart"):
        return "Arrived"
    if ev == "UserPromptSubmit":
        return "Got a new request"
    if ev in ("PermissionRequest", "Notification"):
        return "Waiting for you"
    if ev == "PostToolUseFailure":
        return "That didn't work"
    if ev == "Stop":
        return "Finished"
    if ev == "StopFailure":
        return "Stopped by an error"
    if ev == "Interrupt":
        return "Stopped by you"
    if ev != "PreToolUse":
        return None
    if tool in ASKING:
        return "Waiting for you"
    if tool in TYPING:
        return f"Editing {detail}" if detail else "Editing a file"
    if tool == "Read":
        return f"Reading {detail}" if detail else "Reading a file"
    if tool in ("Grep", "Glob"):
        return "Searching the files"
    if tool in ("WebFetch", "WebSearch"):
        return "Looking something up online"
    if tool in ("Bash", "PowerShell"):
        return detail or "Running a command"
    if tool == "Agent":
        who = e.helper or "a helper"
        return f"Asked {who}: {detail}" if detail else f"Asked {who}"
    if tool == "Skill":
        return f"Using the skill {detail}" if detail else "Using a skill"
    if tool.startswith("mcp__"):
        name = tool.split("__", 2)[-1].replace("_", " ")
        return f"Using {name}"
    return f"Using {tool}" if tool else "Working"


def _tool_state(tool: str) -> str:
    if tool in ASKING:
        return "waiting"
    if tool in TYPING:
        return "typing"
    if tool in READING:
        return "reading"
    return "working"


class Office:
    def __init__(self, clock: Callable[[], float] = time.time, looks: Looks | None = None):
        self._clock = clock
        self._looks = looks if looks is not None else Looks()
        self._people: dict[str, _Person] = {}
        # id -> (client time of its goodbye, whether it is still gone)
        self._ended: dict[str, tuple[int, bool]] = {}
        self._calls: list[dict] = []  # Agent calls whose helper hasn't come yet
        self._teams: dict[str, list[dict]] = {}

    # -- time ----------------------------------------------------------

    def now(self) -> float:
        return self._clock() * 1000

    # -- events --------------------------------------------------------

    def apply(self, e: Event) -> None:
        now = self.now()
        self._expire(now)
        sid = e.session
        pid = sid + (":" + e.agent if e.agent else "")

        gone = self._ended.get(sid)
        if gone is not None and e.at <= gone[0]:
            return
        if e.agent:
            bye = self._ended.get(pid)
            if bye is not None and (e.at <= bye[0] or (
                    bye[1] and e.event != "SubagentStart")):
                return

        if e.event == "SessionEnd":
            self._remove_session(sid)
            self._tomb(sid, e.at)
            return
        if e.event == "SubagentStop":
            if e.agent:
                self._people.pop(pid, None)
                self._tomb(pid, e.at)
            return
        if e.event in ENDING and pid not in self._people and sid not in self._people:
            return
        if e.event in ("Stop", "StopFailure") and pid not in self._people:
            return

        if e.event == "Interrupt":
            self._interrupt(e, now)
            return
        if e.event == "Notification":
            self._notification(e, now)
            return

        if pid in self._ended:  # back again: keep the goodbye's time, not its ban
            self._ended[pid] = (self._ended[pid][0], False)
        person = self._people.get(pid)
        if person is None:
            person = self._arrive(e, now)
        elif e.event == "SessionStart":
            person.seen = now
            return

        if e.event == "PreToolUse" and e.tool == "Agent":
            self._agent_call(e)

        person.seen = now
        if e.event == "PreToolUse" and e.at >= person.pre_at:  # even if overtaken
            person.pre_at = e.at
            person.last = {"state": _tool_state(e.tool), "at": now}
        text = _step_text(e)
        if e.at < person.event_at:  # an older event overtaken on the way
            if text and e.event != "SessionStart":
                person.step(text, now)
            return
        person.event_at = e.at
        if e.project:
            person.project = e.project
        if e.task:
            person.task = e.task
            person.own_task = True
        if text and e.event not in ("SessionStart", "SubagentStart"):
            person.step(text, now)
        self._set_from_event(person, e, now)

    def _set_from_event(self, p: _Person, e: Event, now: float) -> None:
        ev = e.event
        if ev == "SessionStart":
            p.set_state("resting", now)
        elif ev == "PreToolUse":
            state = _tool_state(e.tool)
            p.set_state(state, now)
        elif ev == "PermissionRequest":
            p.set_state("waiting", now)
        elif ev in ("Stop", "StopFailure"):
            p.set_state("resting", now)
        else:  # SubagentStart, UserPromptSubmit, PostToolUse, PostToolUseFailure
            p.set_state("thinking", now)
        if ev in ("PreToolUse", "PermissionRequest"):
            p.tool, p.detail = e.tool, e.detail
        else:
            p.tool = p.detail = ""

    def _arrive(self, e: Event, now: float) -> _Person:
        if e.agent and e.session not in self._people:
            parent = _Person(e.model_copy(update={"agent": "", "role": "claude"}), now)
            parent.step("Arrived", now)
            self._people[parent.id] = parent
        p = _Person(e, now)
        if e.event == "SessionStart":
            p.state = "resting"
        p.step("Arrived", now)
        self._people[p.id] = p
        if p.is_helper:
            p.pairable = p.id not in self._ended  # back again: it had its call
            self._pair(p.session, p.role)
        self._evict(p.id, now)
        return p

    def _evict(self, newest: str, now: float) -> None:
        while len(self._people) > MAX_PEOPLE:
            has_helpers = {q.session for q in self._people.values() if q.is_helper}
            pool = [q for q in self._people.values()
                    if q.id != newest and not (not q.is_helper and q.id in has_helpers)]
            if not pool:
                break
            victim = min(pool, key=lambda q: q.seen)
            del self._people[victim.id]

    def _tomb(self, key: str, at: int) -> None:
        self._ended[key] = (max(at, self._ended.pop(key, (at, True))[0]), True)
        while len(self._ended) > MAX_TOMBS:
            del self._ended[next(iter(self._ended))]

    def _remove_session(self, sid: str) -> None:
        for pid in [k for k, p in self._people.items() if p.session == sid]:
            del self._people[pid]
        self._calls = [c for c in self._calls if c["session"] != sid]

    def _interrupt(self, e: Event, now: float) -> None:
        p = self._people.get(e.session)
        if p is None:
            return
        p.seen = now
        # Helpers first, so that an overtaken Interrupt still takes hands down
        # and a hand raised before it, but arriving after, stays down.
        for q in self._people.values():
            if q.is_helper and q.session == e.session:
                if q.state == "waiting" and q.event_at <= e.at:
                    q.set_state("thinking", now)
                    q.tool = q.detail = ""
                q.event_at = max(q.event_at, e.at)
        p.step("Stopped by you", now)
        if e.at < p.event_at:
            return
        p.event_at = e.at
        p.set_state("resting", now)
        p.tool = p.detail = ""

    def _notification(self, e: Event, now: float) -> None:
        if any(q.session == e.session and q.state == "waiting" for q in self._people.values()):
            return
        p = self._people.get(e.session)
        if p is None:
            p = self._arrive(e.model_copy(update={"agent": ""}), now)
        p.seen = now
        if e.at < p.event_at:
            p.step("Waiting for you", now)
            return
        p.event_at = e.at
        p.step("Waiting for you", now)
        p.set_state("waiting", now)
        p.tool = p.detail = ""

    # -- pairing helpers with their Agent calls ------------------------

    def _agent_call(self, e: Event) -> None:
        self._calls.append({"session": e.session, "type": e.helper, "desc": e.detail,
                            "at": e.at, "by": None})
        for c in self._calls[:-MAX_CALLS]:  # the dropped ones: their helpers keep their text
            if c["by"] in self._people:
                self._people[c["by"]].pairable = False
        del self._calls[:-MAX_CALLS]
        self._pair(e.session, e.helper)

    def _pair(self, sid: str, kind: str) -> None:
        """Match calls and helpers of one type by their own times, not by arrival.

        Calls already given to a helper that has left or has its own task stay
        given. The rest are matched again, earliest call to earliest helper,
        so events that overtake each other end up in the right pairs.
        """
        helpers = sorted((h for h in self._people.values()
                          if h.is_helper and h.session == sid and h.role == kind and h.pairable),
                         key=lambda h: h.arrived_at)
        live = {h.id for h in helpers}
        free = sorted((c for c in self._calls if c["session"] == sid and c["type"] == kind
                       and (c["by"] is None or c["by"] in live)), key=lambda c: c["at"])
        for c in free:
            c["by"] = None
        for h in helpers:
            match = next((c for c in free if c["by"] is None
                          and abs(h.arrived_at - c["at"]) <= PAIR_WINDOW), None)
            if match:
                match["by"] = h.id
            if not h.own_task:
                h.task = match["desc"] if match else ""

    # -- leaving by themselves -----------------------------------------

    def _expire(self, now: float) -> None:
        def limit(p: _Person, quiet: int) -> bool:
            if p.state == "waiting":
                return now - p.seen > WAITING_QUIET
            return now - p.seen > quiet

        for pid in [k for k, p in self._people.items() if p.is_helper and limit(p, HELPER_QUIET)]:
            del self._people[pid]
        with_helpers = {p.session for p in self._people.values() if p.is_helper}
        for pid in [k for k, p in self._people.items()
                    if not p.is_helper and p.id not in with_helpers and limit(p, SESSION_QUIET)]:
            del self._people[pid]
            self._calls = [c for c in self._calls if c["session"] != pid]

    # -- reading -------------------------------------------------------

    def people(self) -> list[dict]:
        self._expire(self.now())
        return [p.as_dict() for p in self._people.values()]

    def set_team(self, team: Team) -> None:
        seen: set[str] = set()
        agents = []
        for a in team.agents:
            if a.name not in seen:
                seen.add(a.name)
                agents.append(a.model_dump())
        if agents:
            self._teams[team.machine] = agents
        else:
            self._teams.pop(team.machine, None)

    def teams(self) -> dict[str, list[dict]]:
        return {m: [dict(a) for a in agents] for m, agents in self._teams.items()}

    def _knows(self, machine: str, name: str) -> bool:
        if self._looks.get(machine, name) is not None:
            return True
        if any(a["name"] == name for a in self._teams.get(machine, [])):
            return True
        here = [p for p in self._people.values() if p.machine == machine]
        if any(p.role == name for p in here):
            return True
        return name == "claude" and bool(here or machine in self._teams)

    def set_look(self, machine: str, name: str, look: Look | None) -> bool:
        """Keep a look (or forget it with None). False when nobody of that name is known.

        Raises OSError when the look can't be written: nothing has changed then.
        """
        self._expire(self.now())
        if not self._knows(machine, name):
            return False
        self._looks.set(machine, name, look)
        return True

    def snapshot(self) -> dict:
        """What the page needs, without the time."""
        return {"people": self.people(), "teams": self.teams(), "looks": self._looks.all()}
