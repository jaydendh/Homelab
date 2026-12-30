"""What the security hub remembers: findings, alerts, the chat, the latest facts. One SQLite file."""

import hashlib
import json
import sqlite3
import threading
import time

SEVERITIES = ("critical", "high", "medium", "low")
STATES = ("open", "working", "accepted")   # what I can choose; "gone" is set by a scan that no longer sees it
KEEP_GONE = 30 * 86400
KEEP_ALERTS = 90 * 86400
MAX_CHAT = 200

TABLES = """
CREATE TABLE IF NOT EXISTS findings (id TEXT PRIMARY KEY, scope TEXT, source TEXT, target TEXT, title TEXT, severity TEXT,
  why TEXT, fix TEXT, evidence TEXT, count INTEGER, exploited INTEGER, first REAL, last REAL, state TEXT, note TEXT, opinion TEXT, by TEXT);
CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY, key TEXT, at REAL, last REAL, count INTEGER, severity TEXT, target TEXT,
  title TEXT, text TEXT, evidence TEXT, state TEXT, verdict TEXT, opinion TEXT, told INTEGER);
CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY, at REAL, room TEXT, who TEXT, text TEXT, steps TEXT);
CREATE TABLE IF NOT EXISTS facts (topic TEXT PRIMARY KEY, at REAL, body TEXT);
CREATE TABLE IF NOT EXISTS memory (name TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS asks (at REAL, who TEXT, model TEXT, read INTEGER, wrote INTEGER, writing REAL, seconds REAL);
CREATE TABLE IF NOT EXISTS mail (id INTEGER PRIMARY KEY, at REAL, channel TEXT, who TEXT, body TEXT, tries INTEGER, after REAL);
"""


def make_id(*parts):
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()[:12]


def worst(severities):
    return min(severities, key=SEVERITIES.index, default="low")


class Store:
    def __init__(self, path=":memory:", clock=time.time):
        self.clock, self.lock = clock, threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        with self.lock, self.db:
            self.db.executescript(TABLES)

    def rows(self, sql, *args):
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args)]

    def run(self, sql, *args):
        with self.lock, self.db:
            return self.db.execute(sql, args)

    # ---- how the local AI is used: numbers only, never what was asked ----

    def asked(self, who, model, read, wrote, writing, seconds):
        self.run("INSERT INTO asks VALUES (?,?,?,?,?,?,?)", self.clock(), who, model, read, wrote, writing, seconds)
        self.run("DELETE FROM asks WHERE at < ?", self.clock() - KEEP_GONE)

    def usage(self, seconds=86400):
        since = self.clock() - seconds
        return (self.rows("SELECT who, count(*) AS asks, sum(read) AS read, sum(wrote) AS wrote, sum(writing) AS writing, sum(seconds) AS seconds, max(at) AS last FROM asks WHERE at > ? GROUP BY who ORDER BY seconds DESC", since),
                self.rows("SELECT CAST((at - ?) / 3600 AS INTEGER) AS hour, count(*) AS asks, sum(wrote) AS wrote, sum(writing) AS writing, sum(seconds) AS seconds FROM asks WHERE at > ? GROUP BY hour", since, since))

    # ---- small things ----

    def get(self, name, other=None):
        found = self.rows("SELECT value FROM memory WHERE name = ?", name)
        return json.loads(found[0]["value"]) if found else other

    def set(self, name, value):
        self.run("INSERT OR REPLACE INTO memory VALUES (?, ?)", name, json.dumps(value))

    def learn(self, topic, body):
        self.run("INSERT OR REPLACE INTO facts VALUES (?, ?, ?)", topic, self.clock(), body)

    def fact(self, topic):
        found = self.rows("SELECT body FROM facts WHERE topic = ?", topic)
        return found[0]["body"] if found else None

    def topics(self):
        return self.rows("SELECT topic, at, length(body) AS size FROM facts ORDER BY topic")

    def forget(self, prefix):
        self.run("DELETE FROM facts WHERE substr(topic, 1, ?) = ?", len(prefix), prefix)

    # ---- findings ----

    def found(self, scope, findings, whole=True):
        """The result of one finished scan. What the scan no longer sees is gone (fixed); a failed scan
        must not call this. A choice of mine stays, unless the finding got worse. Gives back the ids of
        the findings that are new or worse."""
        now, fresh = self.clock(), []
        with self.lock, self.db:
            old = {r["id"]: r for r in self.db.execute("SELECT * FROM findings WHERE scope = ?", (scope,))}
            seen = set()
            for f in findings:
                key = make_id(scope, f["kind"])
                if key in seen:
                    continue
                seen.add(key)
                before = old.get(key)
                worse = before and SEVERITIES.index(f["severity"]) < SEVERITIES.index(before["severity"]) or before and f.get("exploited") and not before["exploited"]
                back = before and before["state"] == "gone"
                if not before or worse or back:
                    fresh.append(key)
                changed = before and (before["title"], before["severity"]) != (f["title"], f["severity"])
                keep = before and not back
                self.db.execute(
                    "INSERT OR REPLACE INTO findings VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (key, scope, f["source"], f["target"], f["title"], f["severity"], f["why"], f["fix"], json.dumps(f.get("evidence", [])),
                     f.get("count", 1), int(bool(f.get("exploited"))), before["first"] if before else now, now,
                     "open" if not keep or worse else before["state"], before["note"] if before else "",
                     before["opinion"] if keep and not changed else "", before["by"] if keep and not changed else f.get("by", "")))
            if whole:
                for key, r in old.items():
                    if key not in seen and r["state"] != "gone":
                        self.db.execute("UPDATE findings SET state = 'gone', last = ? WHERE id = ?", (now, key))
            self.db.execute("DELETE FROM findings WHERE state = 'gone' AND last < ?", (now - KEEP_GONE,))
        return fresh

    def drop_scopes(self, prefix, keep):
        """Scopes that no longer exist, such as an image nobody runs any more."""
        with self.lock, self.db:
            for r in self.db.execute("SELECT DISTINCT scope FROM findings WHERE substr(scope, 1, ?) = ? AND state != 'gone'", (len(prefix), prefix)).fetchall():
                if r["scope"] not in keep:
                    self.db.execute("UPDATE findings SET state = 'gone', last = ? WHERE scope = ? AND state != 'gone'", (self.clock(), r["scope"]))

    def findings(self, gone=False):
        order = "CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END"
        return self.rows(f"SELECT * FROM findings {'' if gone else 'WHERE state != ' + chr(39) + 'gone' + chr(39)} ORDER BY {order}, exploited DESC, count DESC, target, title")

    def finding(self, key):
        found = self.rows("SELECT * FROM findings WHERE id = ?", key)
        return found[0] | {"evidence": json.loads(found[0]["evidence"])} if found else None

    def review(self, key, state, note):
        return self.run("UPDATE findings SET state = ?, note = ? WHERE id = ? AND state != 'gone'", state, note, key).rowcount > 0

    def advise(self, key, text, by):
        return self.run("UPDATE findings SET opinion = ?, by = ? WHERE id = ? AND state != 'gone'", text, by, key).rowcount > 0

    # ---- alerts ----

    def alert(self, key, severity, target, title, text, evidence=(), quiet=6 * 3600):
        """Something happened. The same thing again within `quiet` seconds only counts up.
        Gives back the id of a new alert, or None."""
        now = self.clock()
        with self.lock, self.db:
            same = self.db.execute("SELECT id FROM alerts WHERE key = ? AND last > ? ORDER BY id DESC LIMIT 1", (key, now - quiet)).fetchone()
            if same:
                self.db.execute("UPDATE alerts SET last = ?, count = count + 1 WHERE id = ?", (now, same["id"]))
                return None
            self.db.execute("DELETE FROM alerts WHERE last < ?", (now - KEEP_ALERTS,))
            return self.db.execute("INSERT INTO alerts VALUES (NULL,?,?,?,1,?,?,?,?,?,'new','','',0)",
                                   (key, now, now, severity, target, title, text, json.dumps(list(evidence)[:40]))).lastrowid

    def alerts(self, limit=100):
        return [r | {"evidence": json.loads(r["evidence"])} for r in self.rows("SELECT * FROM alerts ORDER BY last DESC LIMIT ?", limit)]

    def judge(self, key, verdict, text):
        return self.run("UPDATE alerts SET verdict = ?, opinion = ? WHERE id = ?", verdict, text, key).rowcount > 0

    def close(self, key, state):
        return self.run("UPDATE alerts SET state = ? WHERE id = ?", state, key).rowcount > 0

    # ---- the chat ----

    def say(self, room, who, text, steps=()):
        with self.lock, self.db:
            self.db.execute("INSERT INTO chat VALUES (NULL,?,?,?,?,?)", (self.clock(), room, who, text, json.dumps(list(steps))))
            self.db.execute("DELETE FROM chat WHERE id <= (SELECT max(id) FROM chat) - ?", (MAX_CHAT,))

    def said(self, room=None, limit=60):
        found = self.rows("SELECT * FROM chat WHERE ? IS NULL OR room = ? ORDER BY id DESC LIMIT ?", room, room, limit)
        return [r | {"steps": json.loads(r["steps"])} for r in reversed(found)]
