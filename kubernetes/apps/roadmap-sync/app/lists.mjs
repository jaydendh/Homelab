// Today and This week, for the homepage's Anytype tab. Standard library only.
// The sync keeps one snapshot in memory after each run that read Anytype, and serves it as
// small read-only JSON. Nothing here is logged: titles may be private, so no line carries one.
import http from "node:http";
import { localDate } from "./plan.mjs";
import { CLAUDE_PROPS } from "./schema.mjs";

const [LIST] = CLAUDE_PROPS;
const [TODAY, WEEK] = LIST.options; // "Today", "This week"
const TITLE_MAX = 80;
export const STALE_MS = 15 * 60_000;
export const MAX_TASK_ROWS = 28; // the widget shows 30 rows: 28 tasks, "and N more", and the summary

function cut(title) {
  const chars = Array.from(title);
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}…` : title;
}

// The Monday on or before the given YYYY-MM-DD date. Pure calendar arithmetic, no time zone.
function mondayOf(date, weekdayMon0) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - weekdayMon0);
  return d.toISOString().slice(0, 10);
}

function weekStart(now, zone) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" }).format(now);
  const offset = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(day);
  return mondayOf(localDate(now, zone), offset);
}

const order = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.place ?? Infinity) - (b.place ?? Infinity) || 0);

export function buildLists(tasks, now, zone) {
  // The week card also shows the old value Today, so no open task is hidden.
  const rows = (...names) => [...tasks.values()]
    .filter((t) => !t.archived && names.includes(t.list))
    .sort(order)
    .map((t) => ({ title: cut(t.name), done: t.done }));
  const monday = weekStart(now, zone);
  let doneThisWeek = 0;
  // Archived tasks count too (the sync sets Done on before it archives). Only a real date counts:
  // "before-import" would sort after any date as text.
  for (const t of tasks.values()) if (/^\d{4}-\d{2}-\d{2}$/.test(t.doneOn ?? "") && t.doneOn >= monday) doneThisWeek++;
  return { at: now.getTime(), today: rows(TODAY), week: rows(WEEK, TODAY), doneThisWeek };
}

export function cardJson(snapshot, which, now) {
  const age = snapshot ? now.getTime() - snapshot.at : null;
  if (!snapshot) return { items: [{ name: "The sync hasn't run yet", label: "" }] };
  if (age > STALE_MS) {
    return { items: [{ name: `The sync hasn't run for ${Math.floor(age / 60_000)} minutes`, label: "" }] };
  }
  const today = which === "today";
  const list = today ? snapshot.today : snapshot.week;
  const shown = list.slice(0, MAX_TASK_ROWS);
  const items = shown.map((r) => ({ name: `${r.done ? "☑" : "☐"} ${r.title}`, label: r.done ? "done" : "" }));
  if (list.length > shown.length) items.push({ name: `… and ${list.length - shown.length} more`, label: "" });
  if (items.length === 0) items.push({ name: `Nothing on ${today ? TODAY : WEEK} yet`, label: "" });
  const summary = today ? `${list.filter((r) => r.done).length} of ${list.length} done` : `Done this week: ${snapshot.doneThisWeek}`;
  items.push({ name: summary, label: `synced ${Math.max(0, Math.floor(age / 60_000))} min ago` });
  return { items };
}

// Holds the latest snapshot. A failed run simply does not call set, so the old one stays.
export function makeSnapshotStore() {
  let snapshot = null;
  return { get: () => snapshot, set: (s) => { snapshot = s; } };
}

// GET /today.json, /week.json, /healthz. Anything else is 404; other methods are 405.
export function makeListServer(store, clock = () => new Date()) {
  return http.createServer((req, res) => {
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { "Content-Type": type, ...extra });
      res.end(body);
    };
    const json = (code, obj, extra) => send(code, "application/json", JSON.stringify(obj), extra);
    if (req.method !== "GET") return json(405, { error: "method not allowed" }, { Allow: "GET" });
    const path = (req.url ?? "").split("?")[0];
    if (path === "/healthz") return json(200, { ok: true });
    if (path === "/today.json") return json(200, cardJson(store.get(), "today", clock()));
    if (path === "/week.json") return json(200, cardJson(store.get(), "week", clock()));
    return json(404, { error: "not found" });
  });
}
