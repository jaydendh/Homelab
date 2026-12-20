import json
import os

import pytest
from pydantic import ValidationError

from app.looks import MAX_LOOKS, Look, LookChange, Looks
from app.office import Office, Team
from tests.test_office import Clock, ev

LOOK = dict(color="blue", hat="crown", cut="bun", hair="blond", skin="tan")
OTHER = dict(color="clay", hat="none", cut="short", hair="red", skin="dark")


@pytest.fixture
def clock():
    return Clock()


def look(**kw):
    return Look(**{**LOOK, **kw})


# ---- the models ------------------------------------------------------------

def test_a_look_needs_all_five_keys_and_no_more():
    for key in LOOK:
        with pytest.raises(ValidationError):
            Look(**{k: v for k, v in LOOK.items() if k != key})
    with pytest.raises(ValidationError):
        Look(**LOOK, extra="x")


@pytest.mark.parametrize("key,value", [("color", "black"), ("hat", ""), ("cut", "bald"), ("hair", "blue"),
                                       ("skin", "green"), ("color", 3), ("hat", None), ("cut", ["bun"])])
def test_a_look_refuses_words_and_numbers_not_in_the_lists(key, value):
    with pytest.raises(ValidationError):
        Look(**{**LOOK, key: value})


def test_the_clay_color_is_only_for_looks():
    assert Look(**{**LOOK, "color": "clay"}).color == "clay"


def test_a_change_needs_its_look_key_even_when_it_is_null():
    LookChange(machine="pc", name="scout", look=None)
    with pytest.raises(ValidationError):
        LookChange.model_validate({"machine": "pc", "name": "scout"})


@pytest.mark.parametrize("machine,name", [("", "a"), ("a", ""), ("m" * 33, "a"), ("a", "n" * 41)])
def test_a_change_refuses_empty_and_long_names(machine, name):
    with pytest.raises(ValidationError):
        LookChange(machine=machine, name=name, look=None)


# ---- in memory -------------------------------------------------------------

def test_without_a_path_looks_live_in_memory():
    looks = Looks()
    looks.set("pc", "scout", look())
    assert looks.get("pc", "scout") == LOOK
    assert looks.all() == {"pc": {"scout": LOOK}}
    looks.set("pc", "scout", None)
    assert looks.get("pc", "scout") is None and looks.all() == {}


def test_empty_path_means_memory_too():
    Looks("").set("pc", "a", look())


def test_only_the_newest_200_stay():
    looks = Looks()
    for i in range(MAX_LOOKS):
        looks.set("pc", f"n{i}", look())
    looks.set("pc", "n0", look(color="red"))  # n0 is now the newest change
    looks.set("pc", "extra", look())
    names = set(looks.all()["pc"])
    assert len(names) == MAX_LOOKS
    assert "n0" in names and "extra" in names and "n1" not in names


# ---- the file --------------------------------------------------------------

def test_a_saved_look_survives_a_new_object(tmp_path):
    path = str(tmp_path / "looks.json")
    Looks(path).set("pc", "scout", look())
    assert Looks(path).get("pc", "scout") == LOOK
    data = json.loads((tmp_path / "looks.json").read_text())
    assert data == {"version": 1, "looks": [{"machine": "pc", "name": "scout", "look": LOOK}]}
    assert os.listdir(tmp_path) == ["looks.json"]  # no temporary file left


def test_forgetting_is_kept_too(tmp_path):
    path = str(tmp_path / "looks.json")
    looks = Looks(path)
    looks.set("pc", "scout", look())
    looks.set("pc", "scout", None)
    assert Looks(path).all() == {}


def test_a_missing_file_is_fine(tmp_path):
    assert Looks(str(tmp_path / "none.json")).all() == {}


def test_an_empty_file_is_set_aside(tmp_path):
    p = tmp_path / "looks.json"
    p.write_text("")
    looks = Looks(str(p))
    assert looks.all() == {}
    assert (tmp_path / "looks.json.bad").exists() and not p.exists()


@pytest.mark.parametrize("text", ["not json", "[]", '{"version": 2, "looks": []}', '{"version": 1}',
                                  '{"version": 1, "looks": {}}', "null", "[" * 100000])
def test_a_broken_file_is_set_aside_and_the_next_save_keeps_it(tmp_path, text):
    p = tmp_path / "looks.json"
    p.write_text(text)
    looks = Looks(str(p))
    assert looks.all() == {}
    looks.set("pc", "scout", look())
    assert (tmp_path / "looks.json.bad").read_text() == text
    assert Looks(str(p)).get("pc", "scout") == LOOK


def test_a_file_that_is_not_text_is_set_aside(tmp_path):
    p = tmp_path / "looks.json"
    p.write_bytes(b"\xff\xfe\x00\x80")
    assert Looks(str(p)).all() == {}
    assert (tmp_path / "looks.json.bad").exists()


def test_bad_entries_are_skipped_and_the_others_stay(tmp_path):
    p = tmp_path / "looks.json"
    p.write_text(json.dumps({"version": 1, "looks": [
        {"machine": "pc", "name": "a", "look": LOOK},
        {"machine": "pc", "name": "b", "look": {**LOOK, "hat": "tophat"}},
        {"machine": "pc", "name": "c", "look": {**LOOK, "x": 1}},
        {"machine": "", "name": "d", "look": LOOK},
        {"machine": "pc", "name": "e"},
        "text", 5, None,
        {"machine": "pc", "name": "f", "look": OTHER},
    ]}))
    looks = Looks(str(p))
    assert looks.all() == {"pc": {"a": LOOK, "f": OTHER}}
    assert not (tmp_path / "looks.json.bad").exists()


def test_a_file_with_too_many_entries_keeps_the_last_200(tmp_path):
    p = tmp_path / "looks.json"
    p.write_text(json.dumps({"version": 1, "looks": [
        {"machine": "pc", "name": f"n{i}", "look": LOOK} for i in range(MAX_LOOKS + 5)]}))
    names = set(Looks(str(p)).all()["pc"])
    assert len(names) == MAX_LOOKS and "n204" in names and "n0" not in names


def test_a_folder_that_does_not_exist_fails_to_save_and_changes_nothing(tmp_path):
    looks = Looks(str(tmp_path / "gone" / "looks.json"))
    with pytest.raises(OSError):
        looks.set("pc", "scout", look())
    assert looks.all() == {}


def test_a_failed_write_changes_neither_memory_nor_file_and_leaves_no_temporary_file(tmp_path, monkeypatch):
    path = str(tmp_path / "looks.json")
    looks = Looks(path)
    looks.set("pc", "scout", look())
    before = (tmp_path / "looks.json").read_text()

    def boom(*a, **k):
        raise OSError("disk full")
    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError):
        looks.set("pc", "scout", look(color="red"))
    with pytest.raises(OSError):
        looks.set("pc", "other", look())
    assert looks.get("pc", "scout") == LOOK and looks.get("pc", "other") is None
    assert (tmp_path / "looks.json").read_text() == before
    assert os.listdir(tmp_path) == ["looks.json"]


def test_a_folder_in_place_of_the_file_does_not_stop_the_start(tmp_path):
    (tmp_path / "looks.json").mkdir()
    looks = Looks(str(tmp_path / "looks.json"))
    assert looks.all() == {}
    with pytest.raises(OSError):
        looks.set("pc", "a", look())


def test_get_and_all_give_copies():
    looks = Looks()
    looks.set("pc", "a", look())
    looks.get("pc", "a")["color"] = "red"
    looks.all()["pc"]["a"]["color"] = "red"
    assert looks.get("pc", "a") == LOOK


# ---- who the office knows --------------------------------------------------

def test_nobody_known_gives_false_and_changes_nothing(clock):
    office = Office(clock=clock)
    assert office.set_look("pc", "scout", look()) is False
    assert office.snapshot()["looks"] == {}


def test_somebody_present_with_that_role_is_known(clock):
    office = Office(clock=clock)
    office.apply(ev("SubagentStart", agent="1" * 16, role="builder"))
    assert office.set_look("pc", "builder", look()) is True
    assert office.set_look("other", "builder", look()) is False  # another machine
    assert office.set_look("pc", "scout", look()) is False


def test_a_team_agent_is_known_on_its_own_machine_only(clock):
    office = Office(clock=clock)
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
    assert office.set_look("pc", "scout", look()) is True
    assert office.set_look("mac", "scout", look()) is False


def test_claude_is_known_where_there_is_a_team_or_somebody(clock):
    office = Office(clock=clock)
    assert office.set_look("pc", "claude", look()) is False
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
    assert office.set_look("pc", "claude", look()) is True
    office.apply(ev("SessionStart", machine="mac"))
    assert office.set_look("mac", "claude", look()) is True


def test_a_name_with_a_saved_look_stays_known_so_it_can_be_forgotten(clock):
    office = Office(clock=clock)
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
    office.set_look("pc", "scout", look())
    office.set_team(Team(machine="pc", agents=[]))  # scout left the team
    assert office.set_look("pc", "scout", None) is True
    assert office.snapshot()["looks"] == {}


def test_the_snapshot_has_the_looks(clock):
    office = Office(clock=clock)
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
    office.set_look("pc", "scout", look())
    assert office.snapshot()["looks"] == {"pc": {"scout": LOOK}}


def test_a_write_error_reaches_the_caller_and_changes_nothing(clock, tmp_path):
    office = Office(clock=clock, looks=Looks(str(tmp_path / "gone" / "looks.json")))
    office.set_team(Team(machine="pc", agents=[{"name": "scout"}]))
    with pytest.raises(OSError):
        office.set_look("pc", "scout", look())
    assert office.snapshot()["looks"] == {}


@pytest.mark.parametrize("name", ["__proto__", "constructor", "../x", "toString", "n" * 40, "😀", "a b"])
def test_strange_names_are_just_names(clock, name):
    office = Office(clock=clock)
    office.set_team(Team(machine="pc", agents=[{"name": name}]))
    assert office.set_look("pc", name, look()) is True
    assert office.snapshot()["looks"]["pc"][name] == LOOK
    assert json.loads(json.dumps(office.snapshot()))["looks"]["pc"][name] == LOOK
