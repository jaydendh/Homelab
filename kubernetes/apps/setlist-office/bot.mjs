// setlist-bot in the agent office: shows how Setlist's sync with my roadmap is going.
// Standard library only. Setlist runs on my own server, which can't connect into the homelab, so this
// program asks Setlist once a minute and passes the answer on to the office.
//
// It handles numbers only: Setlist's answer holds no task text and no repository name. Nothing it reads
// or sends is logged.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
export const NAME = "setlist-bot";
export const TEAM = [{ name: NAME, about: "Keeps Setlist and my roadmap on GitHub the same", color: "cyan", hat: "headphones" }];
const SESSION = hash(NAME), AGENT = hash(`${NAME}:sync`);
const MINUTE = 60_000;
export const VISIT_EVERY = 5 * MINUTE; // it checks every minute, but only walks in this often when nothing changed
export const STALE = 5 * MINUTE; // Setlist reads the roadmap every minute, so this is five missed ones
export const MISSES = 3; // one failed call is not worth a raised hand

/** What the bot does after an answer from Setlist (null when there was none). */
export function decide(status, memory, now) {
  const missed = status ? 0 : memory.missed + 1;
  const late = status && (status.readAt === null || now - status.readAt > STALE);
  const trouble = !status ? (missed >= MISSES ? "Setlist doesn't answer" : null)
    : !status.ok || late ? "Setlist can't reach GitHub" : null;
  // A first answer has nothing to compare with. A lower count means a new database.
  const saved = status && memory.saved !== null ? Math.max(0, status.saved - memory.saved) : 0;
  const next = { missed, saved: status ? status.saved : memory.saved, visited: memory.visited, trouble };
  if (trouble) return { act: "ask", detail: trouble, next };
  if (!status) return { act: memory.trouble ? "ask" : "none", detail: memory.trouble ?? "", next: { ...next, trouble: memory.trouble } };
  if (saved || memory.trouble || now - memory.visited >= VISIT_EVERY) return { act: "visit", saved, next: { ...next, visited: now } };
  return { act: "none", next };
}
export const fresh = () => ({ missed: 0, saved: null, visited: -Infinity, trouble: null });

/** Only a well-formed answer counts, so a sign-in page or an error is the same as no answer. */
export function readStatus(data) {
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  if (!data || typeof data.ok !== "boolean" || !count(data.saved) || !(data.readAt === null || count(data.readAt))) return null;
  return { ok: data.ok, saved: data.saved, readAt: data.readAt };
}

/** Read again every time, so a new or changed Secret needs no restart. */
function secret(dir, name) {
  try {
    return fs.readFileSync(path.join(dir, name), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export async function askSetlist(dir) {
  const url = secret(dir, "url"), id = secret(dir, "client-id"), key = secret(dir, "client-secret");
  if (!url || !id || !key) return undefined; // not set up yet
  try {
    const { protocol, origin, hostname } = new URL(url);
    if (protocol !== "https:" && hostname !== "127.0.0.1") return null; // the key never travels in the open
    const r = await fetch(`${origin}/api/sync`, {
      headers: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": key },
      signal: AbortSignal.timeout(10_000), redirect: "error", // a redirect is Cloudflare's sign-in page
    });
    return r.ok ? readStatus(await r.json()) : null;
  } catch {
    return null;
  }
}

export function makeOffice({ url, tokenDir, now = Date.now }) {
  let last = 0;
  async function send(method, where, body) {
    const token = secret(tokenDir, "OFFICE_TOKEN");
    if (!url || !token) return;
    try {
      const r = await fetch(url + where, {
        method, body: JSON.stringify(body), signal: AbortSignal.timeout(2000), redirect: "error",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
      await r.arrayBuffer();
    } catch {
      // The office is a courtesy: when it's down, nothing else is wrong.
    }
  }
  // The bot is a helper of a fixed session, because the office only draws helpers as members of a team.
  const event = (name, tool = "", detail = "", agent = AGENT) => {
    last = Math.max(now(), last + 1); // the office drops an event that isn't newer than a goodbye
    return send("POST", "/api/events", {
      machine: "setlist", session: SESSION, agent, role: NAME, project: "", event: name, tool, helper: "", detail, task: "syncing Setlist", at: last,
    });
  };
  return {
    // Every time, because the office keeps its teams in memory only.
    team: () => send("PUT", "/api/team", { machine: "setlist", agents: TEAM }),
    arrive: () => event("SubagentStart"),
    read: () => event("PreToolUse", "Read", "the roadmap"),
    type: (n) => event("PreToolUse", "Edit", `${n} ${n === 1 ? "change" : "changes"}`),
    raiseHand: (why) => event("PermissionRequest", "", why),
    async leave() {
      await event("SubagentStop");
      await event("SessionEnd", "", "", "");
    },
  };
}

/** One minute's work. Gives back what to remember for the next one. */
export async function tick({ dir, office, memory, now = Date.now(), pause }) {
  const status = await askSetlist(dir);
  await office.team();
  if (status === undefined) return memory; // on a break until it's set up
  const { act, saved, detail, next } = decide(status, memory, now);
  if (act === "ask") {
    if (memory.trouble !== detail) await office.arrive();
    await office.raiseHand(detail); // again every minute, or the office sends a quiet helper home
  } else if (act === "visit") {
    await office.arrive();
    await office.read();
    await pause(8000);
    if (saved) {
      await office.type(saved);
      await pause(8000);
    }
    await office.leave();
  }
  return next;
}

async function main() {
  const office = makeOffice({ url: process.env.OFFICE_URL, tokenDir: process.env.OFFICE_TOKEN_DIR ?? "/office" });
  const dir = process.env.SECRET_DIR ?? "/secret";
  const stop = new AbortController();
  const pause = (ms) => new Promise((done) => {
    if (stop.signal.aborted) return done();
    const timer = setTimeout(done, ms);
    stop.signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
  });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stop.abort());
  console.log("setlist-bot is up");
  let memory = fresh();
  while (!stop.signal.aborted) {
    memory = await tick({ dir, office, memory, pause });
    await pause(MINUTE);
  }
  await office.leave();
}

// Not a comparison of paths: Kubernetes mounts this file through a link, so they would differ.
if (import.meta.main) await main();
