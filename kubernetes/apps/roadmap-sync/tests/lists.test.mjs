import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLists, cardJson, makeListServer, makeSnapshotStore, STALE_MS } from "../app/lists.mjs";

const ZONE = "America/Chicago";
// Monday 2026-12-21 00:00 Chicago is 06:00 UTC.
const WED = new Date("2026-12-23T18:00:00Z");

const task = (over = {}) => ({ done: false, archived: false, rmId: "x", name: "Task", list: null, doneOn: null, file: "a.md", place: 1, ...over });
const mapOf = (...ts) => new Map(ts.map((t, i) => [`o${i}`, t]));

test("buildLists takes Today and This week, not archived, sorted by file then place", () => {
  const tasks = mapOf(
    task({ name: "B2", list: "Today", file: "b.md", place: 2 }),
    task({ name: "A9", list: "Today", file: "a.md", place: 9 }),
    task({ name: "B1", list: "Today", file: "b.md", place: 1, done: true }),
    task({ name: "Gone", list: "Today", archived: true }),
    task({ name: "W1", list: "This week", file: "a.md", place: 5 }),
    task({ name: "W0", list: "This week", file: "a.md", place: 2 }),
    task({ name: "Later", list: "Roadmap" }),
    task({ name: "None", list: null }),
  );
  const s = buildLists(tasks, WED, ZONE);
  assert.deepEqual(s.today, [{ title: "A9", done: false }, { title: "B1", done: true }, { title: "B2", done: false }]);
  // The week card also shows tasks still marked with the old value Today.
  assert.deepEqual(s.week.map((r) => r.title), ["W0", "W1", "A9", "B1", "B2"]);
  assert.equal(s.at, WED.getTime());
});

test("titles are cut at 80 characters with an ellipsis", () => {
  const long = "x".repeat(81);
  const exact = "y".repeat(80);
  const s = buildLists(mapOf(task({ name: long, list: "Today", place: 1 }), task({ name: exact, list: "Today", place: 2 })), WED, ZONE);
  assert.equal(s.today[0].title, `${"x".repeat(79)}…`);
  assert.equal(Array.from(s.today[0].title).length, 80);
  assert.equal(s.today[1].title, exact);
});

test("doneThisWeek respects Monday 00:00 in Chicago, and before-import tasks never count", () => {
  const tasks = mapOf(
    task({ done: true, doneOn: "2026-12-20" }), // Sunday before: not this week
    task({ done: true, doneOn: "2026-12-21" }), // Monday: counts
    task({ done: true, doneOn: "2026-12-23" }),
    task({ done: true, doneOn: null }), // before the import: no Done on
    task({ done: true, doneOn: "2026-12-22", archived: true }), // archived tasks still count
  );
  assert.equal(buildLists(tasks, WED, ZONE).doneThisWeek, 3);
  // Late Sunday evening in Chicago is already Monday in UTC: still the old week.
  const sunNight = new Date("2026-12-28T04:30:00Z"); // Sunday 22:30 Chicago
  assert.equal(buildLists(tasks, sunNight, ZONE).doneThisWeek, 3);
  // Monday 00:30 Chicago: the new week has nothing yet.
  const monday = new Date("2026-12-28T06:30:00Z");
  assert.equal(buildLists(tasks, monday, ZONE).doneThisWeek, 0);
});

test("doneThisWeek counts only real dates: the before-import marker and other text never count", () => {
  const tasks = mapOf(
    task({ done: true, doneOn: "before-import" }), // as text it sorts after any date
    task({ done: true, doneOn: "zzz" }),
    task({ done: true, doneOn: "2026-12-23T10:00:00Z" }),
    task({ done: true, doneOn: "2026-12-23" }),
  );
  assert.equal(buildLists(tasks, WED, ZONE).doneThisWeek, 1);
});

test("cardJson keeps the summary row on a long list", () => {
  const long = Array.from({ length: 40 }, (_, i) => ({ title: `T${i}`, done: false }));
  const items = cardJson(snap({ today: long }), "today", WED).items;
  assert.equal(items.length, 30);
  assert.equal(items[27].name, "☐ T27");
  assert.deepEqual(items[28], { name: "… and 12 more", label: "" });
  assert.deepEqual(items[29], { name: "0 of 40 done", label: "synced 4 min ago" });
  const exact = cardJson(snap({ week: long.slice(0, 28) }), "week", WED).items;
  assert.equal(exact.length, 29); // no "more" row when everything fits
  assert.match(exact[28].name, /^Done this week/);
});

const snap = (over = {}) => ({ at: WED.getTime() - 4 * 60_000, today: [], week: [], doneThisWeek: 0, ...over });

test("cardJson: Today rows, ticks, summary and age", () => {
  const s = snap({ today: [{ title: "One", done: true }, { title: "Two", done: false }] });
  assert.deepEqual(cardJson(s, "today", WED), { items: [
    { name: "☑ One", label: "done" },
    { name: "☐ Two", label: "" },
    { name: "1 of 2 done", label: "synced 4 min ago" },
  ] });
});

test("cardJson: This week rows and the done count", () => {
  const s = snap({ week: [{ title: "W", done: false }], doneThisWeek: 7 });
  assert.deepEqual(cardJson(s, "week", WED).items, [
    { name: "☐ W", label: "" },
    { name: "Done this week: 7", label: "synced 4 min ago" },
  ]);
});

test("cardJson: an empty list says so, before the last row", () => {
  assert.deepEqual(cardJson(snap(), "today", WED).items, [
    { name: "Nothing on Today yet", label: "" },
    { name: "0 of 0 done", label: "synced 4 min ago" },
  ]);
  assert.equal(cardJson(snap(), "week", WED).items[0].name, "Nothing on This week yet");
});

test("cardJson: no snapshot, and a snapshot older than 15 minutes", () => {
  assert.deepEqual(cardJson(null, "today", WED), { items: [{ name: "The sync hasn't run yet", label: "" }] });
  const fresh = snap({ at: WED.getTime() - STALE_MS });
  assert.equal(cardJson(fresh, "today", WED).items.length, 2); // exactly 15 minutes is still fine
  const old = snap({ at: WED.getTime() - 20 * 60_000 - 5_000, today: [{ title: "Hidden", done: false }] });
  assert.deepEqual(cardJson(old, "today", WED), { items: [{ name: "The sync hasn't run for 20 minutes", label: "" }] });
  assert.deepEqual(cardJson(old, "week", WED).items.length, 1);
});

async function serve(t, store) {
  const server = makeListServer(store, () => WED);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test("the server answers both cards, healthz, 404 and 405", async (t) => {
  const store = makeSnapshotStore();
  const base = await serve(t, store);
  let r = await fetch(`${base}/today.json`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await r.json(), { items: [{ name: "The sync hasn't run yet", label: "" }] });

  store.set(snap({ today: [{ title: "One", done: false }], week: [{ title: "Two", done: true }], doneThisWeek: 1 }));
  assert.equal((await (await fetch(`${base}/today.json`)).json()).items[0].name, "☐ One");
  assert.equal((await (await fetch(`${base}/week.json?x=1`)).json()).items[0].name, "☑ Two");

  r = await fetch(`${base}/healthz`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^application\/json/);
  assert.equal((await fetch(`${base}/`)).status, 404);
  assert.equal((await fetch(`${base}/other.json`)).status, 404);
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    r = await fetch(`${base}/today.json`, { method });
    assert.equal(r.status, 405, method);
  }
});
