"""How people look when I changed it: the choices, and the one file that keeps them."""

import json
import logging
import os
import tempfile
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

log = logging.getLogger(__name__)

LookColor = Literal["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan", "clay"]
LookHat = Literal["none", "cap", "helmet", "glasses", "graduation", "beanie",
                  "headphones", "crown", "chef", "bow"]
LookCut = Literal["long", "bun", "short"]
LookHair = Literal["brown", "black", "chestnut", "blond", "purple", "red"]
LookSkin = Literal["light", "tan", "brown", "dark"]

MAX_LOOKS = 200


class Look(BaseModel):
    model_config = ConfigDict(extra="forbid")

    color: LookColor
    hat: LookHat
    cut: LookCut
    hair: LookHair
    skin: LookSkin


class LookChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    machine: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=40)
    look: Look | None  # no default: null forgets the look, a missing key is an error


class _Entry(BaseModel):
    machine: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=40)
    look: Look


class Looks:
    """Looks by machine and name. With a path they are kept in a file, else only in memory."""

    def __init__(self, path: str | None = None):
        self._path = path or None
        # (machine, name) -> look as a dict. Oldest change first, so the cap drops the right one.
        self._items: dict[tuple[str, str], dict] = {}
        if self._path:
            self._load()

    def get(self, machine: str, name: str) -> dict | None:
        look = self._items.get((machine, name))
        return dict(look) if look else None

    def set(self, machine: str, name: str, look: Look | None) -> None:
        """Write first, then change memory: a failed write changes nothing. Raises OSError."""
        items = dict(self._items)
        items.pop((machine, name), None)  # a changed look goes to the end of the line
        if look is not None:
            items[(machine, name)] = look.model_dump()
            while len(items) > MAX_LOOKS:
                del items[next(iter(items))]
        if self._path:
            self._write(items)
        self._items = items

    def all(self) -> dict[str, dict[str, dict]]:
        out: dict[str, dict[str, dict]] = {}
        for (machine, name), look in self._items.items():
            out.setdefault(machine, {})[name] = dict(look)
        return out

    # -- the file ------------------------------------------------------

    def _write(self, items: dict[tuple[str, str], dict]) -> None:
        text = json.dumps({"version": 1, "looks": [
            {"machine": m, "name": n, "look": look} for (m, n), look in items.items()]})
        folder = os.path.dirname(os.path.abspath(self._path))
        fd, temp = tempfile.mkstemp(dir=folder, prefix=".looks-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temp, self._path)
        except BaseException:
            try:
                os.unlink(temp)
            except OSError:
                pass
            raise

    def _load(self) -> None:
        """Never raises: a broken file must not stop the office from starting."""
        try:
            with open(self._path, encoding="utf-8") as f:
                data = json.load(f)
            if not (isinstance(data, dict) and data.get("version") == 1
                    and isinstance(data.get("looks"), list)):
                raise ValueError("not a looks file")
        except FileNotFoundError:
            return
        except (ValueError, RecursionError):  # not JSON, not UTF-8, or not this shape
            self._set_aside()
            return
        except OSError as err:
            log.warning("looks file %s can't be read (%s): starting without looks", self._path, err)
            return
        for raw in data["looks"]:
            try:
                e = _Entry.model_validate(raw)
            except ValidationError:
                continue
            key = (e.machine, e.name)
            self._items.pop(key, None)
            self._items[key] = e.look.model_dump()
        while len(self._items) > MAX_LOOKS:
            del self._items[next(iter(self._items))]

    def _set_aside(self) -> None:
        bad = self._path + ".bad"
        try:
            os.replace(self._path, bad)
            log.warning("looks file %s is not a looks file: moved to %s", self._path, bad)
        except OSError as err:
            log.warning("looks file %s is not a looks file and can't be moved (%s)", self._path, err)
