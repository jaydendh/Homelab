import pytest
from pydantic import ValidationError

from app.office import Event, Office, Team

S = "a" * 16
S2 = "b" * 16
H1 = "1" * 16
H2 = "2" * 16


class Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


def ev(event, at=1000, session=S, agent="", role=None, **kw):
    if role is None:
        role = "builder" if agent else "claude"
    data = dict(machine="pc", session=session, agent=agent, role=role,
                project="Homelab", event=event, at=at)
    data.update(kw)
    return Event(**data)


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def office(clock):
    return Office(clock=clock)


def one(office, pid=S):
    found = [p for p in office.people() if p["id"] == pid]
    assert len(found) == 1, office.people()
    return found[0]


def ids(office):
    return [p["id"] for p in office.people()]


# ---- the model -------------------------------------------------------

def test_event_refuses_unknown_fields():
    with pytest.raises(ValidationError):
        ev("Stop", extra="x")


def test_event_refuses_long_text_and_unknown_event():
    with pytest.raises(ValidationError):
        ev("Stop", detail="x" * 121)
    with pytest.raises(ValidationError):
        ev("Bogus")


# ---- from events to people -------------------------------------------

@pytest.mark.parametrize("event,state", [
    ("UserPromptSubmit", "thinking"),
    ("PostToolUse", "thinking"),
    ("PostToolUseFailure", "thinking"),
    ("PermissionRequest", "waiting"),
    ("Notification", "waiting"),
])
def test_new_person_events_give_state(office, event, state):
    office.apply(ev(event))
    assert one(office)["state"] == state


@pytest.mark.parametrize("tool,state", [
    ("Edit", "typing"), ("Write", "typing"), ("NotebookEdit", "typing"),
    ("Read", "reading"), ("Grep", "reading"), ("Glob", "reading"),
    ("WebFetch", "reading"), ("WebSearch", "reading"),
    ("Bash", "working"), ("Agent", "working"), ("mcp__k3s__list_pods", "working"),
    ("AskUserQuestion", "waiting"), ("ExitPlanMode", "waiting"),
])
def test_pretooluse_states(office, tool, state):
    office.apply(ev("PreToolUse", tool=tool))
    p = one(office)
    assert p["state"] == state
    assert p["tool"] == tool


@pytest.mark.parametrize("event", ["Stop", "StopFailure"])
def test_stop_rests(office, event):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    office.apply(ev(event, at=2))
    assert one(office)["state"] == "resting"


def test_interrupt_rests(office):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    office.apply(ev("Interrupt", at=2))
    assert one(office)["state"] == "resting"


def test_subagent_stop_removes_helper(office):
    office.apply(ev("SubagentStart", at=1, agent=H1))
    office.apply(ev("SubagentStop", at=2, agent=H1))
    assert ids(office) == [S]


def test_session_end_removes_person(office):
    office.apply(ev("UserPromptSubmit", at=1))
    office.apply(ev("SessionEnd", at=2))
    assert ids(office) == []


# ---- new and unknown people ------------------------------------------

def test_unknown_session_event_adds_person(office):
    office.apply(ev("PreToolUse", tool="Read", detail="README.md"))
    assert ids(office) == [S]


def test_unknown_helper_event_adds_helper(office):
    office.apply(ev("PostToolUse", agent=H1, role="reviewer"))
    p = one(office, f"{S}:{H1}")
    assert p["role"] == "reviewer"
    assert p["parent"] == S


@pytest.mark.parametrize("event", ["Stop", "StopFailure", "Interrupt", "SubagentStop", "SessionEnd"])
def test_ending_events_from_unknown_do_nothing(office, event):
    office.apply(ev(event, agent=H1 if event == "SubagentStop" else ""))
    assert office.people() == []


@pytest.mark.parametrize("event", ["Stop", "StopFailure", "Interrupt", "SubagentStop"])
def test_ending_events_from_unknown_helper_do_nothing(office, event):
    office.apply(ev(event, agent=H1))
    assert office.people() == []


def test_session_start_new_rests_with_arrived_step(office):
    office.apply(ev("SessionStart"))
    p = one(office)
    assert p["state"] == "resting"
    assert [s["text"] for s in p["steps"]] == ["Arrived"]


def test_session_start_for_existing_changes_nothing(office):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    before = one(office)
    office.apply(ev("SessionStart", at=2))
    assert one(office) == before


def test_subagent_start_thinks(office):
    office.apply(ev("SubagentStart", agent=H1))
    p = one(office, f"{S}:{H1}")
    assert p["state"] == "thinking"
    assert p["steps"][0]["text"] == "Arrived"


def test_interrupt_wakes_own_helpers_not_others(office):
    office.apply(ev("PermissionRequest", at=1))
    office.apply(ev("PermissionRequest", at=1, agent=H1))
    office.apply(ev("PermissionRequest", at=1, session=S2))
    office.apply(ev("PermissionRequest", at=1, session=S2, agent=H2))
    office.apply(ev("Interrupt", at=2))
    assert one(office)["state"] == "resting"
    assert one(office, f"{S}:{H1}")["state"] == "thinking"
    assert one(office, S2)["state"] == "waiting"
    assert one(office, f"{S2}:{H2}")["state"] == "waiting"


def test_helper_first_event_adds_missing_session(office):
    office.apply(ev("PostToolUse", agent=H1, role="scout", project="Lab"))
    assert ids(office) == [S, f"{S}:{H1}"]
    s = one(office)
    assert s["role"] == "claude"
    assert s["state"] == "thinking"
    assert s["parent"] is None


def test_session_end_removes_session_and_helpers_only(office):
    office.apply(ev("UserPromptSubmit", at=1))
    office.apply(ev("SubagentStart", at=1, agent=H1))
    office.apply(ev("UserPromptSubmit", at=1, session=S2))
    office.apply(ev("SubagentStart", at=1, session=S2, agent=H2))
    office.apply(ev("SessionEnd", at=2))
    assert ids(office) == [S2, f"{S2}:{H2}"]


def test_older_event_adds_step_keeps_state(office):
    office.apply(ev("PreToolUse", at=200, tool="Edit", detail="a.py"))
    office.apply(ev("PreToolUse", at=100, tool="Read", detail="b.py"))
    p = one(office)
    assert p["state"] == "typing"
    assert p["steps"][0]["text"] == "Reading b.py"
    assert p["tool"] == "Edit"


# ---- people who left stay gone ---------------------------------------

def test_late_events_after_subagent_stop(office):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("SubagentStop", at=100, agent=H1))
    office.apply(ev("PostToolUse", at=90, agent=H1))
    assert ids(office) == [S]
    office.apply(ev("PostToolUse", at=110, agent=H1))
    assert ids(office) == [S]
    office.apply(ev("SubagentStart", at=110, agent=H1))
    assert ids(office) == [S, f"{S}:{H1}"]


def test_late_events_after_session_end(office):
    office.apply(ev("UserPromptSubmit", at=50))
    office.apply(ev("SessionEnd", at=100))
    office.apply(ev("PostToolUse", at=90))
    office.apply(ev("PostToolUse", at=90, agent=H1))
    assert office.people() == []
    office.apply(ev("Stop", at=110))
    office.apply(ev("Interrupt", at=110))
    office.apply(ev("SubagentStop", at=110, agent=H1))
    assert office.people() == []
    office.apply(ev("PostToolUse", at=110))
    assert ids(office) == [S]


def test_helper_event_after_session_end_is_ignored_when_old(office):
    office.apply(ev("SessionStart", at=50))
    office.apply(ev("SessionEnd", at=100))
    office.apply(ev("SubagentStart", at=90, agent=H1))
    assert office.people() == []


def test_idle_helper_comes_back_with_any_event(office, clock):
    office.apply(ev("SubagentStart", at=1, agent=H1))
    clock.advance(31 * 60)
    office.apply(ev("UserPromptSubmit", at=2, session=S2))
    assert f"{S}:{H1}" not in ids(office)
    office.apply(ev("PostToolUse", at=3, agent=H1))
    assert f"{S}:{H1}" in ids(office)


# ---- tasks -----------------------------------------------------------

def test_agent_calls_hand_out_own_descriptions(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="Build the page"))
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="reviewer", detail="Review the page"))
    office.apply(ev("SubagentStart", at=1100, agent=H1, role="reviewer"))
    office.apply(ev("SubagentStart", at=1100, agent=H2, role="builder"))
    assert one(office, f"{S}:{H1}")["task"] == "Review the page"
    assert one(office, f"{S}:{H2}")["task"] == "Build the page"


def test_same_type_calls_handed_out_in_order(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("PreToolUse", at=1001, tool="Agent", helper="builder", detail="Second"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("SubagentStart", at=1101, agent=H2))
    assert one(office, f"{S}:{H1}")["task"] == "First"
    assert one(office, f"{S}:{H2}")["task"] == "Second"


def test_helper_before_its_call_gets_description_later(office):
    office.apply(ev("SubagentStart", at=1000, agent=H1))
    assert one(office, f"{S}:{H1}")["task"] == ""
    office.apply(ev("PreToolUse", at=990, tool="Agent", helper="builder", detail="Build it"))
    assert one(office, f"{S}:{H1}")["task"] == "Build it"


def test_call_is_not_given_to_a_helper_arriving_much_later(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="Build it"))
    office.apply(ev("SubagentStart", at=1000 + 10001, agent=H1))
    assert one(office, f"{S}:{H1}")["task"] == ""


def test_late_helper_not_given_to_a_late_call_either(office):
    office.apply(ev("SubagentStart", at=1000, agent=H1))
    office.apply(ev("PreToolUse", at=1000 + 10001, tool="Agent", helper="builder", detail="Late"))
    assert one(office, f"{S}:{H1}")["task"] == ""


def test_calls_do_not_cross_sessions(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="Mine"))
    office.apply(ev("SubagentStart", at=1000, session=S2, agent=H1))
    assert one(office, f"{S2}:{H1}")["task"] == ""


def test_new_task_replaces_empty_keeps(office):
    office.apply(ev("PostToolUse", at=1, task="Fix login"))
    assert one(office)["task"] == "Fix login"
    office.apply(ev("PostToolUse", at=2, task=""))
    assert one(office)["task"] == "Fix login"
    office.apply(ev("UserPromptSubmit", at=3, task=""))
    assert one(office)["task"] == "Fix login"
    office.apply(ev("UserPromptSubmit", at=4, task="Fix logout"))
    assert one(office)["task"] == "Fix logout"


# ---- raised hands ----------------------------------------------------

def test_notification_raises_session_hand(office):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    office.apply(ev("Notification", at=2))
    assert one(office)["state"] == "waiting"


def test_notification_ignored_when_someone_in_session_waits(office):
    office.apply(ev("PermissionRequest", at=1, agent=H1))
    office.apply(ev("PostToolUse", at=1))
    office.apply(ev("Notification", at=2))
    assert one(office)["state"] == "thinking"
    assert one(office, f"{S}:{H1}")["state"] == "waiting"


def test_notification_in_other_session_still_counts(office):
    office.apply(ev("PermissionRequest", at=1, session=S2))
    office.apply(ev("PostToolUse", at=1))
    office.apply(ev("Notification", at=2))
    assert one(office)["state"] == "waiting"


# ---- leaving by themselves ------------------------------------------

def test_helper_leaves_after_30_minutes(office, clock):
    office.apply(ev("SubagentStart", at=1, agent=H1))
    clock.advance(29 * 60)
    assert f"{S}:{H1}" in ids(office)
    clock.advance(2 * 60)
    assert f"{S}:{H1}" not in ids(office)


def test_session_leaves_after_2_hours(office, clock):
    office.apply(ev("UserPromptSubmit", at=1))
    clock.advance(119 * 60)
    assert ids(office) == [S]
    clock.advance(2 * 60)
    assert ids(office) == []


def test_waiting_stays_12_hours(office, clock):
    office.apply(ev("PermissionRequest", at=1))
    clock.advance(11 * 3600)
    assert ids(office) == [S]
    clock.advance(2 * 3600)
    assert ids(office) == []


def test_session_stays_while_a_helper_is_there(office, clock):
    office.apply(ev("UserPromptSubmit", at=1))
    clock.advance(100 * 60)
    office.apply(ev("PostToolUse", at=2, agent=H1))
    clock.advance(25 * 60)
    assert ids(office) == [S, f"{S}:{H1}"]


def test_61st_person_pushes_out_quietest(office, clock):
    for i in range(60):
        office.apply(ev("UserPromptSubmit", at=i, session=f"{i:016x}"))
        clock.advance(1)
    office.apply(ev("PostToolUse", at=99, session=f"{0:016x}"))  # refresh the first one
    clock.advance(1)
    office.apply(ev("UserPromptSubmit", at=100, session=f"{60:016x}"))
    got = ids(office)
    assert len(got) == 60
    assert f"{1:016x}" not in got
    assert f"{0:016x}" in got and f"{60:016x}" in got


def test_9th_step_pushes_out_1st(office):
    for i in range(9):
        office.apply(ev("PreToolUse", at=i, tool="Bash", detail=f"step {i}"))
    steps = one(office)["steps"]
    assert len(steps) == 8
    assert steps[0]["text"] == "step 8"
    assert steps[-1]["text"] == "step 1"


# ---- last tool and times --------------------------------------------

def test_fast_tool_is_still_seen_in_last(office, clock):
    office.apply(ev("PreToolUse", at=1, tool="Edit", detail="a.py"))
    t = clock() * 1000
    clock.advance(0.05)
    office.apply(ev("PostToolUse", at=2, tool="Edit"))
    p = one(office)
    assert p["state"] == "thinking"
    assert p["last"] == {"state": "typing", "at": t}
    assert p["since"] == clock() * 1000


def test_last_is_none_without_a_tool(office):
    office.apply(ev("UserPromptSubmit"))
    assert one(office)["last"] is None


def test_people_in_order_of_arrival(office):
    office.apply(ev("UserPromptSubmit", session=S2, at=1))
    office.apply(ev("UserPromptSubmit", session=S, at=1))
    office.apply(ev("PostToolUse", session=S2, at=2))
    assert ids(office) == [S2, S]


def test_person_has_all_fields(office):
    office.apply(ev("PostToolUse"))
    assert set(one(office)) == {"id", "machine", "role", "project", "state", "tool",
                                "detail", "task", "parent", "since", "last", "steps"}


# ---- step texts -------------------------------------------------------

@pytest.mark.parametrize("kw,text", [
    (dict(event="PreToolUse", tool="Edit", detail="main.py"), "Editing main.py"),
    (dict(event="PreToolUse", tool="Write", detail="main.py"), "Editing main.py"),
    (dict(event="PreToolUse", tool="Read", detail="README.md"), "Reading README.md"),
    (dict(event="PreToolUse", tool="Grep"), "Searching the files"),
    (dict(event="PreToolUse", tool="Glob"), "Searching the files"),
    (dict(event="PreToolUse", tool="WebFetch"), "Looking something up online"),
    (dict(event="PreToolUse", tool="WebSearch"), "Looking something up online"),
    (dict(event="PreToolUse", tool="Bash", detail="Run the tests"), "Run the tests"),
    (dict(event="PreToolUse", tool="Bash"), "Running a command"),
    (dict(event="PreToolUse", tool="PowerShell"), "Running a command"),
    (dict(event="PreToolUse", tool="Agent", helper="builder", detail="Build the page"),
     "Asked builder: Build the page"),
    (dict(event="PreToolUse", tool="Skill", detail="brainstorming"), "Using the skill brainstorming"),
    (dict(event="PreToolUse", tool="mcp__k3s__list_pods"), "Using list pods"),
    (dict(event="PreToolUse", tool="TodoWrite"), "Using TodoWrite"),
    (dict(event="PermissionRequest", tool="Bash"), "Waiting for you"),
    (dict(event="PreToolUse", tool="AskUserQuestion"), "Waiting for you"),
    (dict(event="PostToolUseFailure"), "That didn't work"),
    (dict(event="Stop"), "Finished"),
    (dict(event="StopFailure"), "Stopped by an error"),
    (dict(event="Interrupt"), "Stopped by you"),
    (dict(event="UserPromptSubmit"), "Got a new request"),
])
def test_step_texts(office, kw, text):
    office.apply(ev("UserPromptSubmit", at=1))  # the person is already there
    office.apply(ev(at=2, **kw))
    assert one(office)["steps"][0]["text"] == text


def test_post_tool_use_adds_no_step(office):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    n = len(one(office)["steps"])
    office.apply(ev("PostToolUse", at=2))
    assert len(one(office)["steps"]) == n


# ---- the team ---------------------------------------------------------

def team(machine, *names):
    return Team(machine=machine, agents=[{"name": n, "about": f"{n} job", "color": "blue", "hat": "cap"}
                                         for n in names])


def test_team_replaces_same_machine_only(office):
    office.set_team(team("pc", "a", "b"))
    office.set_team(team("homelab", "x"))
    office.set_team(team("pc", "c", "a"))
    t = office.teams()
    assert [a["name"] for a in t["pc"]] == ["c", "a"]
    assert [a["name"] for a in t["homelab"]] == ["x"]


def test_empty_team_clears(office):
    office.set_team(team("pc", "a"))
    office.set_team(team("pc"))
    assert office.teams() == {}


def test_same_name_becomes_one(office):
    office.set_team(team("pc", "a", "b", "a"))
    assert [a["name"] for a in office.teams()["pc"]] == ["a", "b"]


def test_agent_fields(office):
    office.set_team(Team(machine="pc", agents=[{"name": "a"}]))
    assert office.teams()["pc"] == [{"name": "a", "about": "", "color": "", "hat": ""}]


def test_team_refuses_unknown_fields_and_values():
    with pytest.raises(ValidationError):
        Team(machine="pc", agents=[], extra=1)
    with pytest.raises(ValidationError):
        Team(machine="pc", agents=[{"name": "a", "x": 1}])
    with pytest.raises(ValidationError):
        Team(machine="pc", agents=[{"name": "a", "color": "black"}])
    with pytest.raises(ValidationError):
        Team(machine="pc", agents=[{"name": "a", "hat": "top"}])
    with pytest.raises(ValidationError):
        Team(machine="pc", agents=[{"name": "a"}] * 41)


# ---- fix round ---------------------------------------------------------

def test_overtaken_pretooluse_still_reaches_last(office, clock):
    office.apply(ev("PostToolUse", at=101, tool="Read"))
    clock.advance(1)
    office.apply(ev("PreToolUse", at=100, tool="Read", detail="a.md"))
    p = one(office)
    assert p["state"] == "thinking"
    assert p["last"] == {"state": "reading", "at": clock() * 1000}
    assert p["tool"] == ""


def test_older_pretooluse_does_not_replace_newer_last(office):
    office.apply(ev("PreToolUse", at=200, tool="Edit"))
    office.apply(ev("PreToolUse", at=100, tool="Read"))
    assert one(office)["last"]["state"] == "typing"


def test_interrupt_takes_down_helper_hand_older_than_it(office):
    office.apply(ev("PermissionRequest", at=90, agent=H1))
    office.apply(ev("PostToolUseFailure", at=101))
    office.apply(ev("Interrupt", at=100))
    h = one(office, f"{S}:{H1}")
    assert h["state"] == "thinking"
    assert h["tool"] == "" and h["detail"] == ""


def test_late_permission_request_after_interrupt_raises_no_hand(office):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("Interrupt", at=100))
    office.apply(ev("PermissionRequest", at=90, agent=H1, tool="Bash", detail="x"))
    assert one(office, f"{S}:{H1}")["state"] == "thinking"


def test_newer_permission_request_after_interrupt_raises_hand(office):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("Interrupt", at=100))
    office.apply(ev("PermissionRequest", at=110, agent=H1))
    assert one(office, f"{S}:{H1}")["state"] == "waiting"


def test_interrupt_does_not_touch_other_sessions_helpers_event_time(office):
    office.apply(ev("SubagentStart", at=50, session=S2, agent=H2))
    office.apply(ev("UserPromptSubmit", at=50))
    office.apply(ev("Interrupt", at=100))
    office.apply(ev("PermissionRequest", at=90, session=S2, agent=H2))
    assert one(office, f"{S2}:{H2}")["state"] == "waiting"


def test_calls_are_handed_out_by_time_not_arrival(office):
    office.apply(ev("PreToolUse", at=1001, tool="Agent", helper="builder", detail="Second"))
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("SubagentStart", at=1200, agent=H2))
    assert one(office, f"{S}:{H1}")["task"] == "First"
    assert one(office, f"{S}:{H2}")["task"] == "Second"


def test_helpers_overtaking_each_other_get_their_own_call(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("PreToolUse", at=1001, tool="Agent", helper="builder", detail="Second"))
    office.apply(ev("SubagentStart", at=1200, agent=H2))  # started later, arrives first
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    assert one(office, f"{S}:{H1}")["task"] == "First"
    assert one(office, f"{S}:{H2}")["task"] == "Second"


def test_helpers_before_calls_out_of_order(office):
    office.apply(ev("SubagentStart", at=1200, agent=H2))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("PreToolUse", at=1001, tool="Agent", helper="builder", detail="Second"))
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    assert one(office, f"{S}:{H1}")["task"] == "First"
    assert one(office, f"{S}:{H2}")["task"] == "Second"


def test_finished_helpers_call_is_not_given_again(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("SubagentStop", at=1500, agent=H1))
    office.apply(ev("SubagentStart", at=1600, agent=H2))
    assert one(office, f"{S}:{H2}")["task"] == ""
    office.apply(ev("PreToolUse", at=1700, tool="Agent", helper="builder", detail="Next"))
    assert one(office, f"{S}:{H2}")["task"] == "Next"


def test_goodbye_of_session_is_remembered_after_it_comes_back(office):
    office.apply(ev("SessionStart", at=50))
    office.apply(ev("SessionEnd", at=100))
    office.apply(ev("SessionStart", at=110))
    office.apply(ev("PostToolUse", at=90, agent=H1))
    assert ids(office) == [S]


def test_goodbye_of_helper_is_remembered_after_it_comes_back(office):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("SubagentStop", at=100, agent=H1))
    office.apply(ev("SubagentStart", at=110, agent=H1))
    office.apply(ev("PostToolUse", at=90, agent=H1))
    assert one(office, f"{S}:{H1}")["state"] == "thinking"
    office.apply(ev("PreToolUse", at=120, agent=H1, tool="Bash"))
    assert one(office, f"{S}:{H1}")["state"] == "working"


def test_helper_gone_for_quiet_after_a_goodbye_comes_back_with_any_event(office, clock):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("SubagentStop", at=100, agent=H1))
    office.apply(ev("SubagentStart", at=110, agent=H1))
    clock.advance(31 * 60)
    assert f"{S}:{H1}" not in ids(office)
    office.apply(ev("PostToolUse", at=120, agent=H1))
    assert f"{S}:{H1}" in ids(office)


def test_only_500_goodbyes_are_remembered(office):
    for i in range(600):
        office.apply(ev("SessionEnd", at=5, session=f"{i:016x}"))
    assert len(office._ended) <= 500


def test_goodbye_of_unknown_helper_blocks_older_start(office):
    office.apply(ev("SubagentStop", at=100, agent=H1))
    office.apply(ev("SubagentStart", at=90, agent=H1))
    assert office.people() == []


def test_goodbye_of_unknown_session_blocks_older_events(office):
    office.apply(ev("SessionEnd", at=100))
    office.apply(ev("PostToolUse", at=90))
    assert office.people() == []


def test_older_interrupt_adds_step_keeps_state(office):
    office.apply(ev("PreToolUse", at=200, tool="Bash"))
    office.apply(ev("Interrupt", at=100))
    p = one(office)
    assert p["state"] == "working"
    assert p["steps"][0]["text"] == "Stopped by you"


def test_older_notification_adds_step_keeps_state(office):
    office.apply(ev("PreToolUse", at=200, tool="Bash"))
    office.apply(ev("Notification", at=100))
    p = one(office)
    assert p["state"] == "working"
    assert p["steps"][0]["text"] == "Waiting for you"


def test_since_stays_when_state_does_not_change(office, clock):
    office.apply(ev("PreToolUse", at=1, tool="Bash"))
    since = one(office)["since"]
    clock.advance(5)
    office.apply(ev("PreToolUse", at=2, tool="Bash"))
    assert one(office)["since"] == since
    office.apply(ev("PreToolUse", at=3, tool="Edit"))
    assert one(office)["since"] == clock() * 1000


def test_waiting_helper_stays_12_hours(office, clock):
    office.apply(ev("PermissionRequest", at=1, agent=H1))
    clock.advance(11 * 3600)
    assert f"{S}:{H1}" in ids(office)
    clock.advance(2 * 3600)
    assert f"{S}:{H1}" not in ids(office)


def test_61st_person_never_pushes_out_a_session_with_a_helper(office, clock):
    office.apply(ev("UserPromptSubmit", at=1, session=S))  # the quietest session
    for i in range(58):
        clock.advance(1)
        office.apply(ev("UserPromptSubmit", at=i, session=f"{i + 100:016x}"))
    clock.advance(1)
    office.apply(ev("PostToolUse", at=1, session=S, agent=H1))  # its helper is recent
    assert len(office.people()) == 60
    clock.advance(1)
    office.apply(ev("UserPromptSubmit", at=1, session=f"{999:016x}"))
    got = ids(office)
    assert len(got) == 60
    assert S in got and f"{S}:{H1}" in got
    assert f"{100:016x}" not in got


# ---- fix round 2 -------------------------------------------------------

def test_restarted_helper_does_not_take_another_helpers_text(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("PreToolUse", at=1001, tool="Agent", helper="builder", detail="Second"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("SubagentStart", at=1200, agent=H2))
    office.apply(ev("SubagentStop", at=1500, agent=H1))
    office.apply(ev("SubagentStart", at=1600, agent=H1))
    assert one(office, f"{S}:{H2}")["task"] == "Second"
    assert one(office, f"{S}:{H1}")["task"] == ""


def test_ended_helper_is_not_paired_again(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("SubagentStop", at=1500, agent=H1))
    office.apply(ev("SubagentStart", at=1600, agent=H1))
    assert one(office, f"{S}:{H1}")["task"] == ""


def test_helper_keeps_own_task_when_more_calls_come(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    office.apply(ev("PostToolUse", at=1101, agent=H1, task="Mine"))
    office.apply(ev("PreToolUse", at=1200, tool="Agent", helper="builder", detail="Other"))
    office.apply(ev("SubagentStart", at=1300, agent=H2))
    assert one(office, f"{S}:{H1}")["task"] == "Mine"
    assert one(office, f"{S}:{H2}")["task"] == "Other"


def test_helper_with_own_task_keeps_it_and_the_next_helper_gets_no_borrowed_text(office):
    # The call is the earliest one, so it counts as the first helper's. The
    # second helper shows nothing rather than the first one's text.
    office.apply(ev("SubagentStart", at=1100, agent=H1, task="Mine"))
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1200, agent=H2))
    assert one(office, f"{S}:{H1}")["task"] == "Mine"
    assert one(office, f"{S}:{H2}")["task"] == ""


def test_helper_keeps_its_text_when_its_call_is_dropped(office):
    office.apply(ev("PreToolUse", at=1000, tool="Agent", helper="builder", detail="First"))
    office.apply(ev("SubagentStart", at=1100, agent=H1))
    assert one(office, f"{S}:{H1}")["task"] == "First"
    for i in range(200):
        office.apply(ev("PreToolUse", at=50_000 + i, tool="Agent", helper="builder", detail=f"c{i}"))
    assert one(office, f"{S}:{H1}")["task"] == "First"


def test_two_pretooluse_at_the_same_time_both_reach_last(office, clock):
    office.apply(ev("PreToolUse", at=100, tool="Read"))
    clock.advance(1)
    office.apply(ev("PreToolUse", at=100, tool="Edit"))
    assert one(office)["last"] == {"state": "typing", "at": clock() * 1000}


def test_goodbyes_that_are_renewed_move_to_the_end(office):
    office.apply(ev("SessionEnd", at=5, session=f"{0:016x}"))
    for i in range(1, 500):
        office.apply(ev("SessionEnd", at=5, session=f"{i:016x}"))
    office.apply(ev("SessionEnd", at=6, session=f"{0:016x}"))  # renewed: now the newest
    office.apply(ev("SessionEnd", at=5, session=f"{500:016x}"))  # pushes out the oldest
    assert f"{0:016x}" in office._ended
    assert f"{1:016x}" not in office._ended


def test_late_interrupt_does_not_take_down_a_newer_hand(office):
    office.apply(ev("SubagentStart", at=50, agent=H1))
    office.apply(ev("PermissionRequest", at=110, agent=H1))
    office.apply(ev("Interrupt", at=100))
    assert one(office, f"{S}:{H1}")["state"] == "waiting"
