// OpenCode plugin: shows the coding agents of the container `code` in the agent office, on the floor "code".
// One plain ES module, built-in functions only (no packages). It is loaded by OpenCode 1.19.6 from
// /etc/opencode/opencode.json (the "plugin" setting), see proxmox/code/README.md.
//
// It talks to the gate on 127.0.0.1 (OFFICE_URL=http://127.0.0.1:7070/office and OFFICE_VIA_GATE=1). The gate
// holds the office's token and adds it, so the agents never see it. Without OFFICE_VIA_GATE the plugin
// sends a token from a file itself (OFFICE_TOKEN_FILE): that is how the tests with a fake office work.
//
// PRIVACY: this file only READS the few fields named below. It never sends a prompt, a command, the
// content of a file, a web address, the description of a task or what an agent's instructions say.
// "detail" is only the base name of a file (the folders are cut off) or fixed words, and "project" is
// only the base name of the folder. The team lists the name of an agent and the first sentence of its
// description. Nothing is printed or logged.
//
// It must never slow down or break OpenCode: every call to the office has a 2 second limit, every
// error is swallowed, the hooks do not wait for the office, and the events still go out in order.
// There is one export only, because OpenCode runs every export of a plugin file as a plugin.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MACHINE = "code";
const TOKEN_FILE = "/etc/agent-office/token/OFFICE_TOKEN"; // only used without the gate
const TIMEOUT = 2000; // for one call to the office
const MUTE = 10_000; // after a failed call, nothing is sent for this long, so a dead office costs nothing
const MAX_QUEUE = 200; // events waiting to be sent; more than this are dropped
const TEAM_EVERY = 30_000; // the office keeps teams in memory only, so the team goes again at requests after this long
const MAX_AGENTS = 40;

// What OpenCode calls its tools -> what the office calls them (and so which way the person looks busy)
const TOOLS = {
  read: "Read", grep: "Grep", glob: "Glob", list: "Glob", edit: "Edit", write: "Write", patch: "Edit",
  apply_patch: "Edit", bash: "Bash", webfetch: "WebFetch", websearch: "WebSearch", task: "Agent",
  skill: "Skill", todowrite: "TodoWrite", todoread: "TodoWrite",
};
// What the hand raised says. Fixed words, never the command or the file.
const WHY = {
  bash: "Wants to run a command", edit: "Wants to change a file", webfetch: "Wants to open a web page",
  external_directory: "Wants to reach a folder outside the project", task: "Wants to start a helper",
};
const TEAM = [
  { name: "builder", about: "Writes small tools with tests, runs the tests and reports honestly", color: "green", hat: "helmet" },
  { name: "reviewer", about: "Reads code and tests and reports problems, but changes nothing", color: "purple", hat: "glasses" },
];

const hash = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");
const oneLine = (v) => str(v).slice(0, 2000).replace(/[\u0000-\u001f\u007f\u2028\u2029\s]+/g, " ").trim().toWellFormed();
function cut(text, limit) {
  if (text.length <= limit) return text;
  const s = text.slice(0, limit);
  const last = s.charCodeAt(s.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? s.slice(0, -1) : s).trimEnd();
}
const label = (v, limit) => cut(oneLine(v), limit); // a name: one line and a length limit
const baseName = (p) => str(p).split(/[\\/]/).filter(Boolean).pop() ?? "";
const keyLike = (t) => /^[A-Za-z0-9_-]{24,}$/.test(t) && /[A-Za-z]/.test(t) && /\d/.test(t);

/** A file's base name. Something that looks like an address or a key is not shown. */
function fileName(p) {
  const name = oneLine(baseName(p));
  if (!name || /:\/\/|@/.test(name) || keyLike(name)) return "";
  return cut(name, 80);
}

/** The first sentence of a description. A word with a folder, an address or a key in it is hidden. */
function aboutOf(description) {
  const first = oneLine(str(description).slice(0, 400)).split(/(?<=[.!?])\s/)[0] ?? "";
  const words = first.split(" ").map((w) => (/[\\/@]|:\/\//.test(w) || keyLike(w.replace(/[.,;:!?)\]}'"]+$/, "")) ? "[hidden]" : w));
  const text = words.join(" ").trim();
  return cut(text ? text[0].toUpperCase() + text.slice(1) : "", 120);
}

/** The top part of an agent file: only the description is read, as one line. */
function descriptionOf(source) {
  const lines = str(source).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trimEnd() !== "---") return "";
  const end = lines.indexOf("---", 1);
  const top = end < 0 ? lines.slice(1) : lines.slice(1, end);
  const at = top.findIndex((l) => /^description\s*:/.test(l));
  if (at < 0) return "";
  let value = top[at].replace(/^description\s*:\s*/, "").trim();
  if (/^[>|][+-]?$/.test(value)) {
    value = "";
    for (let i = at + 1; i < top.length && (top[i].trim() === "" || /^\s/.test(top[i])); i++) value += " " + top[i].trim();
  } else {
    for (let i = at + 1; i < top.length && /^\s+\S/.test(top[i]); i++) value += " " + top[i].trim();
  }
  return value.replace(/^(["'])(.*)\1$/, "$2").trim();
}

/** The agents in the agent folders: the file name is the name. At most 40 in all. */
function readTeam(dirs, seen) {
  const team = TEAM.map((a) => ({ ...a }));
  const names = new Set(team.map((a) => a.name));
  const add = (name, about) => {
    const n = label(name, 40);
    if (n && !names.has(n) && team.length < MAX_AGENTS) { names.add(n); team.push({ name: n, about }); }
  };
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir, { recursive: true }).filter((f) => typeof f === "string" && /\.md$/i.test(f)).sort().slice(0, 200); } catch { /* no such folder */ }
    for (const f of files) {
      try {
        const fd = fs.openSync(path.join(dir, f), "r");
        const buf = Buffer.alloc(8192);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        add(baseName(f).replace(/\.md$/i, ""), aboutOf(descriptionOf(buf.toString("utf8", 0, n))));
      } catch { /* an unreadable file is skipped */ }
    }
  }
  for (const name of seen) add(name, ""); // an agent that worked, even if its file is somewhere else
  return team;
}

export const OfficePlugin = async (input) => {
  const url = str(process.env.OFFICE_URL).replace(/\/+$/, "");
  const tokenFile = process.env.OFFICE_TOKEN_FILE || TOKEN_FILE;
  const viaGate = process.env.OFFICE_VIA_GATE === "1"; // the gate adds the token, so none is read here
  const project = label(baseName(input?.directory), 60);
  const home = process.env.HOME || os.homedir();
  const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  const agentDirs = () => [path.join(config, "opencode", "agents"), input?.directory ? path.join(input.directory, ".opencode", "agents") : ""].filter(Boolean);

  // ---- sending: one line, in order, never waited for in a tool's path ----
  let chain = Promise.resolve();
  let waiting = 0, mutedUntil = 0, last = 0, teamAt = 0;
  async function send(method, where, body) {
    try {
      if (Date.now() < mutedUntil) return;
      const headers = { "content-type": "application/json" };
      if (!viaGate) {
        let token = "";
        try { token = fs.readFileSync(tokenFile, "utf8").trim(); } catch { /* no token: nothing happens */ }
        if (!token) return;
        headers.authorization = `Bearer ${token}`;
      }
      const r = await fetch(url + where, {
        method, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT), redirect: "error",
        headers,
      });
      await r.arrayBuffer();
    } catch {
      mutedUntil = Date.now() + MUTE; // the office is a courtesy: when it is down, nothing else is wrong
    }
  }
  function later(job) {
    if (!/^https?:\/\//.test(url) || waiting >= MAX_QUEUE) return;
    waiting++;
    chain = chain.then(job).catch(() => {}).finally(() => { waiting--; });
  }
  async function drain(ms) {
    let timer;
    try {
      await Promise.race([chain, new Promise((done) => { timer = setTimeout(done, ms); })]);
    } catch { /* nothing */ } finally { clearTimeout(timer); }
  }
  const seenAgents = new Set();
  function team() {
    teamAt = Date.now();
    let agents;
    try { agents = readTeam(agentDirs(), seenAgents); } catch { agents = TEAM; }
    later(() => send("PUT", "/api/team", { machine: MACHINE, agents }));
  }
  function emit(root, agent, name, extra = {}) {
    const at = (last = Math.max(Date.now(), last + 1)); // the office drops an event that is not newer than a goodbye
    const body = {
      machine: MACHINE, session: hash(root), agent: agent ? hash(root + agent) : "", role: label(agent || "claude", 40) || "claude",
      project, event: name, tool: "", helper: "", detail: "", task: "", ...extra, at,
    };
    later(() => send("POST", "/api/events", body));
  }

  // ---- who is who ----
  const sessions = new Map(); // session id -> { root, agent }
  const people = new Map(); // root + agent -> { root, agent, working: Set of session ids }
  const roots = new Map(); // root -> Set of the people at work
  const failed = new Set(); // calls whose failure was sent already
  const rootOf = (id) => sessions.get(id)?.root ?? id;
  const personOf = (id) => {
    const s = sessions.get(id);
    return s?.agent ? { root: s.root, agent: s.agent, key: s.root + "\u0000" + s.agent } : null;
  };
  function start(id) {
    const p = personOf(id);
    if (!p) return null;
    let at = people.get(p.key);
    if (!at) people.set(p.key, (at = { root: p.root, agent: p.agent, working: new Set() }));
    if (at.working.size === 0) {
      emit(p.root, p.agent, "SubagentStart");
      if (!roots.has(p.root)) roots.set(p.root, new Set());
      roots.get(p.root).add(p.key);
    }
    at.working.add(id);
    return p;
  }
  function stop(id, agent) {
    const s = sessions.get(id);
    const a = agent ?? s?.agent;
    if (!s || !a) return;
    const key = s.root + "\u0000" + a;
    const at = people.get(key);
    if (!at || !at.working.delete(id) || at.working.size > 0) return;
    people.delete(key);
    const group = roots.get(s.root);
    group?.delete(key);
    if (group && group.size === 0) {
      // The last one out: the goodbye of the whole session takes everybody with it. It is one request
      // only, because `opencode run` can end right after the last event and a second one would be lost.
      roots.delete(s.root);
      emit(s.root, "", "SessionEnd");
    } else {
      emit(s.root, a, "SubagentStop");
    }
  }
  const act = (id, name, extra) => { // an event of whoever is at work in this session
    const p = start(id);
    if (p) emit(p.root, p.agent, name, extra);
  };

  // ---- the hooks of OpenCode 1.19.6 ----
  // Nothing may throw, not even a promise that fails
  const safe = (fn) => (...args) => {
    try {
      const out = fn(...args);
      return out && typeof out.then === "function" ? out.then(undefined, () => {}) : out;
    } catch { /* it must never break OpenCode */ }
  };
  try { team(); } catch { /* nothing */ }
  const timer = setInterval(safe(team), 5 * 60_000);
  timer.unref?.();

  return {
    "chat.message": safe(async (i, o) => {
      const id = str(i?.sessionID || o?.message?.sessionID);
      const agent = label(o?.message?.agent || i?.agent, 40);
      if (!id || !agent) return;
      const known = sessions.get(id);
      const before = known?.agent && known.agent !== agent ? known.agent : ""; // the person chose another agent
      sessions.set(id, { root: known?.root ?? id, agent });
      if (!seenAgents.has(agent) && seenAgents.size < MAX_AGENTS) { seenAgents.add(agent); teamAt = 0; }
      if (Date.now() - teamAt > TEAM_EVERY) team();
      const p = start(id);
      if (before) stop(id, before); // after the new one has come, so the session does not end in between
      if (p) emit(p.root, p.agent, "UserPromptSubmit");
    }),

    "tool.execute.before": safe(async (i, o) => {
      const id = str(i?.sessionID);
      const name = TOOLS[i?.tool] ?? label(i?.tool, 80);
      if (!name) return;
      const args = isObject(o?.args) ? o.args : {};
      const extra = { tool: name };
      if (name === "Read" || name === "Edit" || name === "Write") extra.detail = fileName(args.filePath ?? args.path);
      if (name === "Agent") extra.helper = label(args.subagent_type, 40);
      act(id, "PreToolUse", extra);
    }),

    "tool.execute.after": safe(async (i) => {
      const id = str(i?.sessionID), call = str(i?.callID);
      if (failed.delete(id + call)) return;
      act(id, "PostToolUse");
    }),

    event: safe(async (input) => {
      const event = input?.event;
      const p = isObject(event?.properties) ? event.properties : {};
      switch (event?.type) {
        case "session.created": {
          const info = isObject(p.info) ? p.info : {};
          const id = str(info.id || p.sessionID);
          if (id && !sessions.has(id)) sessions.set(id, { root: info.parentID ? rootOf(str(info.parentID)) : id, agent: "" });
          break;
        }
        case "message.part.updated": {
          const part = isObject(p.part) ? p.part : {};
          if (part.type === "tool" && part.state?.status === "error" && !failed.has(str(p.sessionID) + str(part.callID))) {
            failed.add(str(p.sessionID) + str(part.callID));
            if (failed.size > 500) failed.clear();
            act(str(p.sessionID), "PostToolUseFailure", { tool: TOOLS[part.tool] ?? label(part.tool, 80) });
          }
          break;
        }
        case "permission.asked":
        case "permission.updated":
          act(str(p.sessionID), "PermissionRequest", { detail: WHY[str(p.permission ?? p.type)] ?? "Needs your answer" });
          break;
        case "permission.replied":
          act(str(p.sessionID), "PostToolUse"); // back to work, whatever the answer was
          break;
        case "session.idle":
        case "session.error":
        case "session.deleted": {
          const id = str(p.sessionID || p.info?.id);
          if (!id) break;
          stop(id);
          if (event.type !== "session.idle" || rootOf(id) === id) await drain(TIMEOUT); // so the last events get out before `opencode run` ends
          break;
        }
        default:
      }
    }),
  };
};
