// A line-by-line port of Office.apply and its helpers in images/agent-office/app/office.py, so that the
// tests can show what the real office makes of roadmap-bot's events (python3 is not available here).
// It mirrors: apply (the tomb checks at lines ~185-192, SessionEnd and SubagentStop at ~194-201),
// _arrive (~263-275), _tomb (~287), _remove_session (~291) and _expire (~367-377). Not ported:
// Interrupt, Notification, Agent-call pairing and the people limit. Change office.py's ending or
// tomb logic and this file must follow.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const ENDING = new Set(["Stop", "StopFailure", "Interrupt", "SubagentStop", "SessionEnd"]);
const TYPING = new Set(["Edit", "Write", "NotebookEdit"]);
const READING = new Set(["Read", "Grep", "Glob", "WebFetch", "WebSearch"]);
const HELPER_QUIET = 30 * 60 * 1000, SESSION_QUIET = 2 * 3600 * 1000, MAX_TOMBS = 500;
const toolState = (t) => TYPING.has(t) ? "typing" : READING.has(t) ? "reading" : "working";
function stepText(e) {
  if (e.event === "SessionStart" || e.event === "SubagentStart") return "Arrived";
  if (e.event === "Stop") return "Finished";
  if (e.event !== "PreToolUse") return null;
  if (TYPING.has(e.tool)) return e.detail ? `Editing ${e.detail}` : "Editing a file";
  if (e.tool === "Read") return e.detail ? `Reading ${e.detail}` : "Reading a file";
  return "Working";
}
class Person {
  constructor(e, now) {
    this.id = e.session + (e.agent ? ":" + e.agent : ""); this.session = e.session; this.is_helper = !!e.agent;
    this.machine = e.machine; this.role = e.role; this.project = e.project; this.state = "thinking"; this.tool = ""; this.detail = ""; this.task = "";
    this.since = now; this.last = null; this.steps = []; this.event_at = e.at; this.seen = now; this.arrived_at = e.at; this.pre_at = -1; this.pairable = true; this.own_task = false;
  }
  step(t, now) { this.steps.unshift({ at: now, text: t }); this.steps.length = Math.min(this.steps.length, 8); }
  set_state(s, now) { if (s !== this.state) { this.state = s; this.since = now; } }
  as_dict() { return { id: this.id, machine: this.machine, role: this.role, project: this.project, state: this.state, tool: this.tool, detail: this.detail, task: this.task, parent: this.is_helper ? this.session : null, since: this.since, last: this.last, steps: this.steps }; }
}
export class Office {
  constructor(clock) { this.clock = clock; this.people_ = new Map(); this.ended = new Map(); this.teams_ = {}; this.dropped = []; }
  now() { return this.clock(); }
  apply(e) {
    const now = this.now(); this.expire(now);
    const sid = e.session, pid = sid + (e.agent ? ":" + e.agent : "");
    const gone = this.ended.get(sid);
    if (gone && e.at <= gone[0]) { this.dropped.push([e.event, "session tomb"]); return; }
    if (e.agent) {
      const bye = this.ended.get(pid);
      if (bye && (e.at <= bye[0] || (bye[1] && e.event !== "SubagentStart"))) { this.dropped.push([e.event, "helper tomb"]); return; }
    }
    if (e.event === "SessionEnd") { this.removeSession(sid); this.tomb(sid, e.at); return; }
    if (e.event === "SubagentStop") { if (e.agent) { this.people_.delete(pid); this.tomb(pid, e.at); } return; }
    if (ENDING.has(e.event) && !this.people_.has(pid) && !this.people_.has(sid)) return;
    if ((e.event === "Stop" || e.event === "StopFailure") && !this.people_.has(pid)) return;
    if (this.ended.has(pid)) this.ended.set(pid, [this.ended.get(pid)[0], false]);
    let person = this.people_.get(pid);
    if (!person) person = this.arrive(e, now);
    else if (e.event === "SessionStart") { person.seen = now; return; }
    person.seen = now;
    if (e.event === "PreToolUse" && e.at >= person.pre_at) { person.pre_at = e.at; person.last = { state: toolState(e.tool), at: now }; }
    const text = stepText(e);
    if (e.at < person.event_at) { if (text && e.event !== "SessionStart") person.step(text, now); return; }
    person.event_at = e.at;
    if (e.project) person.project = e.project;
    if (e.task) { person.task = e.task; person.own_task = true; }
    if (text && e.event !== "SessionStart" && e.event !== "SubagentStart") person.step(text, now);
    const ev = e.event;
    if (ev === "SessionStart") person.set_state("resting", now);
    else if (ev === "PreToolUse") person.set_state(toolState(e.tool), now);
    else if (ev === "Stop" || ev === "StopFailure") person.set_state("resting", now);
    else person.set_state("thinking", now);
    if (ev === "PreToolUse") { person.tool = e.tool; person.detail = e.detail; } else { person.tool = person.detail = ""; }
  }
  arrive(e, now) {
    if (e.agent && !this.people_.has(e.session)) {
      const parent = new Person({ ...e, agent: "", role: "claude" }, now); parent.step("Arrived", now); this.people_.set(parent.id, parent);
    }
    const p = new Person(e, now); if (e.event === "SessionStart") p.state = "resting"; p.step("Arrived", now); this.people_.set(p.id, p);
    if (p.is_helper) { p.pairable = !this.ended.has(p.id); if (!p.own_task) p.task = ""; }
    return p;
  }
  tomb(key, at) { const old = this.ended.get(key); this.ended.delete(key); this.ended.set(key, [Math.max(at, (old ?? [at])[0]), true]); }
  removeSession(sid) { for (const [k, p] of [...this.people_]) if (p.session === sid) this.people_.delete(k); }
  expire(now) {
    for (const [k, p] of [...this.people_]) if (p.is_helper && now - p.seen > HELPER_QUIET) this.people_.delete(k);
    const withH = new Set([...this.people_.values()].filter((p) => p.is_helper).map((p) => p.session));
    for (const [k, p] of [...this.people_]) if (!p.is_helper && !withH.has(p.id) && now - p.seen > SESSION_QUIET) this.people_.delete(k);
  }
  people() { this.expire(this.now()); return [...this.people_.values()].map((p) => p.as_dict()); }
  setTeam(t) { this.teams_[t.machine] = t.agents; }
}
