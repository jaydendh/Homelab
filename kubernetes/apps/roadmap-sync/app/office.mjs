// roadmap-bot in the agent office: shows the sync as one person on the machine "roadmap".
// Standard library only. It never throws, never logs and never waits more than 2 seconds for a call.
// With no token file (the Secret "agent-office-token" is optional) every call does nothing.
//
// What it sends is fixed words and a count: no key, no repository name, no task text.
import { createHash } from "node:crypto";
import fs from "node:fs";

const NAME = "roadmap-bot";
const SESSION = createHash("sha256").update(NAME).digest("hex").slice(0, 16);
const TEAM = [{ name: NAME, about: "Copies my roadmap from GitHub into Anytype every 5 minutes", color: "orange", hat: "helmet" }];
const TASK = "syncing the roadmap";
const READING = "GitHub and Anytype"; // the office prints "Reading <detail>" and "Editing <detail>"
const AGENT = createHash("sha256").update("roadmap-bot:sync").digest("hex").slice(0, 16);
const GIVE_UP_MS = 2000;
const MAX_QUEUE = 12; // an office that hangs must not pile up calls

export function makeOffice({ url, tokenFile, machine = "roadmap", now = () => Date.now() }) {
  const base = typeof url === "string" ? url.replace(/\/+$/, "") : "";
  let queue = Promise.resolve();
  let waiting = 0;

  function token() {
    if (!tokenFile) return null;
    try {
      return fs.readFileSync(tokenFile, "utf8").trim() || null; // read on every call: the Secret may change
    } catch {
      return null;
    }
  }

  async function send(method, path, body) {
    try {
      const key = token();
      if (!base || !key) return;
      const r = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(GIVE_UP_MS),
        redirect: "error", // an answer must not send the token on to another address
      });
      await r.arrayBuffer();
    } catch {
      // never throws, never logs
    }
  }

  // One call after the other, so the events arrive in order. Each gives up after 2 s.
  function enqueue(method, path, body) {
    if (waiting >= MAX_QUEUE) return queue;
    waiting++;
    queue = queue.then(() => send(method, path, body)).finally(() => { waiting--; });
    return queue;
  }

  // roadmap-bot is a helper (agent) of a fixed session, because the office draws a session as a plain
  // "claude" and only a helper with the name of a team member as that member. So each run is: the helper
  // arrives (and, with it, its parent session), reads, types, and the helper and the session leave.
  // `at` only goes up, because the office ignores an event that is not newer than a goodbye.
  let last = 0;
  let over = false; // after end() nothing is sent, so a run cut by SIGTERM cannot bring the bot back
  const event = (name, tool = "", detail = "", agent = AGENT) => {
    if (over) return queue;
    last = Math.max(Math.trunc(Number(now())), last + 1);
    return enqueue("POST", "/api/events", {
      machine, session: SESSION, agent, role: NAME, project: "",
      event: name, tool, helper: "", detail, task: TASK, at: last,
    });
  };
  const team = () => (over ? queue : enqueue("PUT", "/api/team", { machine, agents: TEAM }));
  const leave = () => {
    event("SubagentStop");
    return event("SessionEnd", "", "", ""); // the session's own goodbye: no agent, or the office drops it as the helper's second one
  };

  return {
    start: () => team(),
    reading() {
      team(); // the office keeps teams in memory only: it may have lost this one
      event("SubagentStart");
      return event("PreToolUse", "Read", READING);
    },
    typing(n) {
      const count = Number.isFinite(Number(n)) ? Math.max(0, Math.trunc(Number(n))) : 0;
      return event("PreToolUse", "Edit", `${count} changes`);
    },
    rest: () => leave(),
    end() {
      const done = leave();
      over = true;
      return done;
    },
  };
}
