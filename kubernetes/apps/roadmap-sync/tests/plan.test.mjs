import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { localDate, matchTasks, planChanges, isBraked } from "../app/plan.mjs";

// rows: [file, heading, title, { done }]
const mk = (rows) => {
  const places = new Map();
  return rows.map(([file, heading, title, o = {}]) => {
    const place = places.get(file) ?? 0;
    places.set(file, place + 1);
    return { file, heading, raw: title, title, done: !!o.done, place, notes: o.notes ?? "" };
  });
};
const stateOf = (rows) => ({
  version: 1,
  gone: [],
  allowed: null,
  tasks: mk(rows).map((t, i) => ({ ...t, id: randomUUID(), objectId: `obj-${i}`, doneOn: t.done ? "2026-12-14" : null })),
});
const filesOf = (rows) => {
  const byFile = new Map();
  for (const { file, ...t } of mk(rows)) {
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(t);
  }
  return [...byFile].map(([name, tasks]) => ({ name, tasks }));
};
const liveAll = (state) =>
  new Map(state.tasks.map((t) => [t.objectId, { done: t.done, archived: false }]));
const run = (state, files, extra = {}) =>
  planChanges({ state, files, live: liveAll(state), today: "2026-12-20", importing: false, ...extra });

test("a renamed file keeps its tasks (Review Focus 2)", () => {
  const state = stateOf([["projects.md", "A", "Fix the router"]]);
  const plan = planChanges({ state, files: filesOf([["work.md", "A", "Fix the router"]]), live: liveAll(state), today: "2026-12-20", importing: false });
  assert.equal(plan.archives.length, 0);
  assert.equal(plan.creates.length, 0);
  assert.equal(plan.updates[0].fields.File, "work.md");
});
test("two tasks with the same text: ticking the second ticks only the second (Review Focus 3)", () => {
  const state = stateOf([["a.md", "A", "Write tests"], ["a.md", "A", "Write tests"]]);
  const files = filesOf([["a.md", "A", "Write tests"], ["a.md", "A", "Write tests", { done: true }]]);
  const plan = planChanges({ state, files, live: liveAll(state), today: "2026-12-20", importing: false });
  assert.deepEqual(plan.updates.map((u) => [u.id, u.fields.Done]), [[state.tasks[1].id, true]]);
});
test("Done on is the local date (Review Focus 5)", () => {
  assert.equal(localDate(new Date("2026-12-21T05:30:00Z"), "America/Chicago"), "2026-12-20");
});
test("a tick made only in Anytype is never undone", () => {
  const state = stateOf([["a.md", "A", "Do it"]]);
  const live = new Map([[state.tasks[0].objectId, { done: true, archived: false }]]);
  const plan = planChanges({ state, files: filesOf([["a.md", "A", "Do it"]]), live, today: "2026-12-20", importing: false });
  assert.equal(plan.updates[0].fields.Done, undefined);
  assert.equal(plan.updates[0].fields["Done on"], "2026-12-20");
});
test("a reword keeps the id and the update carries the new title", () => {
  const state = stateOf([["a.md", "A", "Old words"]]);
  const plan = run(state, filesOf([["a.md", "A", "New words"]]));
  assert.equal(plan.creates.length + plan.archives.length, 0);
  assert.equal(plan.updates[0].id, state.tasks[0].id);
  assert.equal(plan.updates[0].fields.name, "New words");
  assert.equal(plan.nextState.tasks[0].id, state.tasks[0].id);
});
test("a move to another heading changes Heading only", () => {
  const state = stateOf([["a.md", "A", "Same"]]);
  const plan = run(state, filesOf([["a.md", "B", "Same"]]));
  assert.deepEqual(plan.updates.map((u) => u.fields), [{ Heading: "B" }]);
});
test("a removed line gives an archive", () => {
  const state = stateOf([["a.md", "A", "One"], ["a.md", "A", "Two"]]);
  const plan = run(state, filesOf([["a.md", "A", "One"]]));
  assert.deepEqual(plan.archives, [{ id: state.tasks[1].id, objectId: state.tasks[1].objectId }]);
  assert.equal(plan.nextState.tasks.length, 1);
});
test("reworded and moved in one edit gives one create and one archive", () => {
  const state = stateOf([["a.md", "A", "Old words"]]);
  const plan = run(state, filesOf([["a.md", "B", "New words"]]));
  assert.equal(plan.creates.length, 1);
  assert.equal(plan.archives.length, 1);
  assert.equal(plan.updates.length, 0);
  const c = plan.creates[0];
  assert.equal(c.fields["Roadmap ID"], c.id);
  assert.equal(c.fields.name, "New words");
  assert.equal(c.fields.File, "a.md");
  assert.equal(c.fields.Heading, "B");
  assert.ok("body" in c.fields && "Place" in c.fields && "Ticked in GitHub" in c.fields);
  assert.equal(plan.nextState.tasks[0].id, c.id);
});
test("unticking on GitHub clears Done on when Anytype is unticked too", () => {
  const state = stateOf([["a.md", "A", "Do it", { done: true }]]);
  state.tasks[0].doneOn = "2026-12-14";
  const live = new Map([[state.tasks[0].objectId, { done: false, archived: false }]]);
  const plan = planChanges({ state, files: filesOf([["a.md", "A", "Do it"]]), live, today: "2026-12-20", importing: false });
  assert.equal(plan.updates[0].fields["Done on"], null);
  assert.equal(plan.updates[0].fields["Ticked in GitHub"], false);
  assert.equal(plan.nextState.tasks[0].doneOn, null);
});
test("ticking on GitHub sets Done, Ticked in GitHub and Done on", () => {
  const state = stateOf([["a.md", "A", "Do it"]]);
  const plan = run(state, filesOf([["a.md", "A", "Do it", { done: true }]]));
  assert.deepEqual(plan.updates[0].fields, { Done: true, "Ticked in GitHub": true, "Done on": "2026-12-20" });
});
test("a task in state.gone gets no update and is never recreated", () => {
  const state = stateOf([["a.md", "A", "Gone"]]);
  state.gone = [state.tasks[0].id];
  const plan = planChanges({ state, files: filesOf([["a.md", "B", "Gone", { done: true }]]), live: liveAll(state), today: "2026-12-20", importing: false });
  assert.equal(plan.creates.length + plan.updates.length + plan.archives.length, 0);
  assert.deepEqual(plan.nextState.gone, state.gone);
});
test("nothing changed gives an empty plan", () => {
  const state = stateOf([["a.md", "A", "One"], ["b.md", "B", "Two", { done: true }]]);
  const plan = run(state, filesOf([["a.md", "A", "One"], ["b.md", "B", "Two", { done: true }]]));
  assert.deepEqual([plan.creates, plan.updates, plan.archives], [[], [], []]);
});
test("the same input gives the same hash, a different one a different hash", () => {
  const state = stateOf([["a.md", "A", "One"]]);
  const files = filesOf([["a.md", "B", "One"]]);
  assert.equal(run(state, files).hash, run(state, files).hash);
  assert.notEqual(run(state, files).hash, run(state, filesOf([["a.md", "C", "One"]])).hash);
});
test("the brake: 21 archives brake, 20 do not", () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ["a.md", "A", `Task ${i}`]);
  const brakes = (n) => isBraked(run(stateOf(rows(n)), []), { importing: false });
  assert.equal(brakes(21), true);
  assert.equal(brakes(20), false);
});
test("the brake: 51 creates brake unless importing; 50 do not", () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ["a.md", "A", `Task ${i}`]);
  const plan = (n) => run(stateOf([]), filesOf(rows(n)));
  assert.equal(isBraked(plan(51), { importing: false }), true);
  assert.equal(isBraked(plan(51), { importing: true }), false);
  assert.equal(isBraked(plan(50), { importing: false }), false);
});
test("matchTasks pairs by place within the same raw", () => {
  const state = stateOf([["a.md", "A", "X"], ["a.md", "A", "X"]]);
  const { pairs, added, removed } = matchTasks(state.tasks, filesOf([["a.md", "A", "X"], ["a.md", "A", "X"]]));
  assert.deepEqual(pairs.map(([s]) => s.id), state.tasks.map((t) => t.id));
  assert.equal(added.length + removed.length, 0);
  assert.equal(pairs[0][1].file, "a.md");
});
test("the hash is stable when the plan has creates, and changes with the added line", () => {
  const state = stateOf([["a.md", "A", "One"]]);
  const files = filesOf([["a.md", "A", "One"], ["a.md", "A", "New one"]]);
  const a = run(state, files);
  const b = run(state, files);
  assert.equal(a.creates.length, 1);
  assert.notEqual(a.creates[0].id, b.creates[0].id);
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, run(state, filesOf([["a.md", "A", "One"], ["a.md", "A", "Other"]])).hash);
});
test("a task ticked in Anytype and then removed gets Done on before it is archived", () => {
  const state = stateOf([["a.md", "A", "One"]]);
  const live = new Map([[state.tasks[0].objectId, { done: true, archived: false }]]);
  const plan = planChanges({ state, files: [], live, today: "2026-12-20", importing: false });
  assert.deepEqual(plan.updates, [{ id: state.tasks[0].id, objectId: state.tasks[0].objectId, fields: { "Done on": "2026-12-20" } }]);
  assert.equal(plan.archives.length, 1);
});

test("I2: pure moves (Place, File, Heading only) do not count toward the brake but stay in the plan", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ["a.md", "A", `Task ${i}`]);
  const state = stateOf(rows);
  const plan = run(state, filesOf([["a.md", "A", "New first line"], ...rows]));
  assert.equal(plan.creates.length, 1);
  assert.equal(plan.updates.length, 60);
  assert.equal(isBraked(plan, { importing: false }), false);
  const reworded = run(state, filesOf(rows.map(([f, h, t], i) => (i < 51 ? [f, h, t + " v2"] : [f, h, t]))));
  assert.equal(isBraked(reworded, { importing: false }), true);
  const moved = run(state, filesOf(rows.map(([f, h, t], i) => (i < 30 ? [f, "B", t] : [f, h, t]))));
  assert.ok(moved.updates.length >= 30);
  assert.equal(isBraked(moved, { importing: false }), false);
});

test("C1: tasks ticked at import are marked, not dated; the marker is never replaced by a date", () => {
  const files = filesOf([["a.md", "A", "Finished long ago", { done: true }], ["a.md", "A", "Open"]]);
  const first = planChanges({ state: stateOf([]), files, live: new Map(), today: "2026-12-20", importing: true });
  assert.equal(first.creates.find((c) => c.fields.name === "Finished long ago").fields["Done on"], null);
  const done = first.nextState.tasks.find((x) => x.title === "Finished long ago");
  assert.equal(done.doneOn, "before-import");
  // next runs: nothing changes
  const state = { ...first.nextState, tasks: first.nextState.tasks.map((x, i) => ({ ...x, objectId: `obj-${i}` })) };
  const live = new Map(state.tasks.map((x) => [x.objectId, { done: x.done, archived: false }]));
  const again = planChanges({ state, files, live, today: "2026-12-21", importing: false });
  assert.deepEqual(again.updates, []);
  assert.equal(again.nextState.tasks.find((x) => x.title === "Finished long ago").doneOn, "before-import");
  // unticked on both sides: marker cleared; re-tick then gets that day
  const unticked = filesOf([["a.md", "A", "Finished long ago"], ["a.md", "A", "Open"]]);
  const liveOff = new Map(state.tasks.map((x) => [x.objectId, { done: false, archived: false }]));
  const off = planChanges({ state, files: unticked, live: liveOff, today: "2026-12-22", importing: false });
  assert.equal(off.nextState.tasks.find((x) => x.title === "Finished long ago").doneOn, null);
  assert.deepEqual(off.updates.map((u) => Object.keys(u.fields)), [["Ticked in GitHub"]]);
});
