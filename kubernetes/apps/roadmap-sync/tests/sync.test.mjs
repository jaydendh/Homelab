import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runOnce, readSettings, runUntilReachable, SettingsError } from "../app/sync.mjs";
import { CANT_REACH, RATE_LIMITED } from "../app/anytype.mjs";
import { readRoadmap } from "../app/github.mjs";
import { makeClient } from "../app/anytype.mjs";
import { startFakeGitHub, REPO } from "./fake-github.mjs";
import { startFakeAnytype, FAKE_KEY } from "./fake-anytype.mjs";
import { makeSnapshotStore, cardJson } from "../app/lists.mjs";

const TOKEN = "ghp-test-token-123";
const NOW = new Date("2026-12-21T18:00:00Z");
const SETTINGS = { spaceName: "Roadmap", timezone: "America/Chicago", dryRun: false, importing: true, maxArchives: 20, maxChanges: 50 };

const titles = (prefix, n, from = 1) => Array.from({ length: n }, (_, i) => `${prefix} ${from + i}`);
const file = (heading, list) => `## ${heading}\n` + list.map((x) => `- [ ] ${x}\n`).join("");

async function setup(t, settings = {}, anyOpts = {}) {
  const fake = await startFakeAnytype(anyOpts);
  t.after(() => fake.close());
  // A wait that is instant and opens a new rate-limit window in the fake.
  const anytype = makeClient({ base: fake.url, key: FAKE_KEY, sleep: async () => fake.resetWindow() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, "state.json");
  const logs = [];
  const world = {
    fake, anytype, statePath, logs, pushes: 0, settings: { ...SETTINGS, ...settings },
    async github(files, opts) {
      const gh = await startFakeGitHub(files, opts);
      t.after(() => gh.close());
      return { fake: gh, read: () => readRoadmap({ api: gh.url, repo: REPO, token: TOKEN }) };
    },
    async run(github, over = {}) {
      const before = logs.length;
      const result = await runOnce({
        settings: world.settings, now: NOW, github, anytype, statePath,
        log: (line) => logs.push(line), push: async () => { world.pushes++; }, ...over,
      });
      for (const line of logs.slice(before)) {
        for (const secret of [TOKEN, FAKE_KEY, REPO, "Alpha", "Beta", "Gamma"]) {
          assert.equal(String(line).includes(secret), false, `log leaks ${secret}`);
        }
      }
      return result;
    },
    tasks: () => [...fake.objects.values()].filter((o) => o.type_key !== "page"),
    pages: () => [...fake.objects.values()].filter((o) => o.type_key === "page"),
    state: () => JSON.parse(fs.readFileSync(statePath, "utf8")),
    snapshot: () => JSON.stringify(world.tasks()),
    space: () => anytype.findSpace("Roadmap"),
  };
  return world;
}

test("an import of 3 files creates every task", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)), "b.md": file("B", titles("Beta", 2)), "c.md": file("C", titles("Gamma", 4)) });
  const r = await w.run(gh);
  assert.equal(r.outcome, "applied");
  assert.equal(r.counts.creates, 9);
  assert.equal(w.tasks().length, 9);
  const state = w.state();
  assert.equal(state.tasks.length, 9);
  assert.ok(state.tasks.every((x) => x.objectId && w.fake.objects.has(x.objectId)));
  assert.equal(w.pushes, 1);
  assert.equal(w.pages().length, 1);
  assert.match(w.pages()[0].markdown, /2026-12-21T18:00:00/);
});

test("a second run with nothing changed changes nothing", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  await w.run(gh);
  const snap = w.snapshot();
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const before = w.fake.requests.length;
  const r = await w.run(gh);
  assert.equal(r.outcome, "applied");
  assert.deepEqual([r.counts.creates, r.counts.updates, r.counts.archives], [0, 0, 0]);
  assert.equal(w.snapshot(), snap);
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
  const taskWrites = w.fake.requests.slice(before).filter((q) => q.method !== "GET" && q.method !== "POST" || (q.method === "POST" && q.path.endsWith("/objects")));
  assert.equal(taskWrites.filter((q) => q.method === "POST").length, 0);
  assert.equal(w.pages().length, 1);
});

test("a change on GitHub is copied: a tick, a new task and a removed task", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n- [ ] Alpha 3\n" }));
  const r = await w.run(await w.github({ "a.md": "## A\n- [x] Alpha 1\n- [ ] Alpha 2\n## B\n- [ ] Alpha 4\n" }));
  assert.equal(r.outcome, "applied");
  assert.equal(w.tasks().length, 4);
  const tickedObj = w.tasks().find((o) => o.name === "Alpha 1");
  assert.equal(tickedObj.properties.find((p) => p.key === "done").checkbox, true);
  assert.equal(tickedObj.properties.find((p) => p.key === "done_on").date, "2026-12-21");
  assert.equal(w.tasks().filter((o) => o.archived).length, 1);
});

test("Review Focus 1: an import that fails halfway carries on, with no duplicates", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 30)), "b.md": file("B", titles("Beta", 20)) });
  w.fake.failCreateAfter(30);
  const first = await w.run(gh);
  assert.equal(first.outcome, "failed");
  assert.equal(w.tasks().length, 30);
  assert.equal(w.state().tasks.filter((x) => x.objectId).length, 30);
  assert.equal(w.pushes, 0);
  w.fake.failCreateAfter(Infinity);
  const before = w.tasks().length;
  const second = await w.run(gh);
  assert.equal(second.outcome, "applied");
  assert.equal(second.counts.creates, 20);
  assert.equal(w.tasks().length, before + 20);
  assert.equal(new Set(w.tasks().map((o) => o.name)).size, 50);
  assert.equal(w.state().tasks.filter((x) => x.objectId).length, 50);
});

test("the rest of an import is not held back by the brake", async (t) => {
  const w = await setup(t, { maxChanges: 10 });
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 40)) });
  w.fake.failCreateAfter(5);
  assert.equal((await w.run(gh)).outcome, "failed");
  w.fake.failCreateAfter(Infinity);
  const r = await w.run(gh);
  assert.equal(r.outcome, "applied");
  assert.equal(w.tasks().length, 40);
});

test("a create that Anytype saved but answered with an error is adopted, not repeated", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 4)) });
  w.fake.saveThenFail(1);
  assert.equal((await w.run(gh)).outcome, "failed");
  assert.equal(w.tasks().length, 1);
  assert.equal(w.state().tasks.filter((x) => x.objectId).length, 0);
  const second = await w.run(gh);
  assert.equal(second.outcome, "applied");
  assert.equal(second.counts.creates, 3);
  assert.equal(w.tasks().length, 4);
  assert.equal(new Set(w.tasks().map((o) => o.name)).size, 4);
  assert.ok(w.state().tasks.every((x) => x.objectId));
});

test("Review Focus 4: a task deleted in Anytype stays deleted and is counted", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  await w.run(gh);
  const victim = w.state().tasks[1];
  w.fake.objects.delete(victim.objectId);
  for (let i = 0; i < 3; i++) {
    const r = await w.run(gh);
    assert.equal(r.outcome, "applied");
    assert.equal(r.counts.creates, 0);
    assert.equal(w.tasks().length, 2);
    assert.deepEqual(w.state().gone, [victim.id]);
    assert.match(w.pages()[0].markdown, /Deleted in Anytype: 1/);
  }
});

test("a task in the Bin (archived) counts as gone, and restoring it rewrites its fields", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 2)) });
  await w.run(gh);
  const victim = w.state().tasks[0];
  const obj = w.fake.objects.get(victim.objectId);
  obj.archived = true;
  await w.run(gh);
  assert.deepEqual(w.state().gone, [victim.id]);
  obj.archived = false;
  obj.name = "Edited by hand";
  obj.markdown = "stale";
  const r = await w.run(gh);
  assert.equal(r.outcome, "applied");
  assert.deepEqual(w.state().gone, []);
  assert.equal(obj.name, victim.title);
  assert.equal(w.tasks().length, 2);
});

test("a task whose getTask answers 500 fails the run and changes nothing", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 2)) });
  await w.run(gh);
  const victim = w.state().tasks[0];
  w.fake.objects.delete(victim.objectId);
  w.fake.failGets(500);
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const r = await w.run(gh);
  assert.equal(r.outcome, "failed");
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
});

test("no state file without IMPORT gives no-state and no task objects", async (t) => {
  const w = await setup(t, { importing: false });
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  const r = await w.run(gh);
  assert.equal(r.outcome, "no-state");
  assert.equal(w.tasks().length, 0);
  assert.equal(fs.existsSync(w.statePath), false);
  assert.equal(w.pushes, 0);
  assert.match(w.pages()[0].markdown, /IMPORT=1/);
});

test("GitHub failing gives failed with no object changed, no state change and no push", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) }));
  const snap = w.snapshot();
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const objects = w.fake.objects.size;
  const pushes = w.pushes;
  const r = await w.run(await w.github({}, { status: 500 }));
  assert.equal(r.outcome, "failed");
  assert.ok(r.reason);
  assert.equal(w.snapshot(), snap);
  assert.equal(w.fake.objects.size, objects);
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
  assert.equal(w.pushes, pushes);
});

test("Anytype failing gives failed with no change and no push", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  const bad = makeClient({ base: w.fake.url, key: "wrong" });
  const r = await w.run(gh, { anytype: bad });
  assert.equal(r.outcome, "failed");
  assert.equal(w.pushes, 0);
  assert.equal(w.fake.objects.size, 0);
  assert.equal(fs.existsSync(w.statePath), false);
});

test("21 removed lines brake; Allow this lets exactly that change through; a different change brakes again", async (t) => {
  const w = await setup(t);
  const space = await w.space();
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  const archivedCount = () => w.tasks().filter((o) => o.archived).length;
  const pushes = w.pushes;

  // 21 lines removed
  const gh21 = await w.github({ "a.md": file("A", titles("Alpha", 39)) });
  let r = await w.run(gh21);
  assert.equal(r.outcome, "braked");
  assert.equal(r.counts.archives, 21);
  assert.equal(archivedCount(), 0);
  assert.equal(w.pushes, pushes);
  const hash21 = w.state().allowed;
  assert.ok(hash21);
  assert.match(w.pages()[0].markdown, /same day/);
  assert.match(w.pages()[0].markdown, /Alpha 59/);
  r = await w.run(gh21);
  assert.equal(r.outcome, "braked");
  assert.equal(w.state().allowed, hash21);

  // Allow this is ticked, but the change is now a different one: cleared, still braked.
  const statusId = w.state().statusId;
  assert.ok(statusId);
  await w.anytype.writeStatus(space, "ticked", true, statusId);
  const gh22 = await w.github({ "a.md": file("A", titles("Alpha", 38)) });
  r = await w.run(gh22);
  assert.equal(r.outcome, "braked");
  assert.equal(archivedCount(), 0);
  assert.equal((await w.anytype.readStatus(space)).allow, false);
  assert.notEqual(w.state().allowed, hash21);

  // Ticked for the change it showed: applied, and Allow this is cleared.
  await w.anytype.writeStatus(space, "ticked", true, statusId);
  r = await w.run(gh22);
  assert.equal(r.outcome, "applied");
  assert.equal(archivedCount(), 22);
  assert.equal((await w.anytype.readStatus(space)).allow, false);
  assert.equal(w.pushes, pushes + 1);

  // A different change after that brakes again, even with no new tick.
  r = await w.run(await w.github({ "a.md": file("A", titles("Alpha", 10)) }));
  assert.equal(r.outcome, "braked");
  assert.equal(archivedCount(), 22);
});

test("an import with IMPORT=1 is exempt from the brake", async (t) => {
  const w = await setup(t, { maxChanges: 5 });
  const r = await w.run(await w.github({ "a.md": file("A", titles("Alpha", 30)) }));
  assert.equal(r.outcome, "applied");
  assert.equal(w.tasks().length, 30);
});

test("DRY_RUN=1 changes no task object and no state, and says what would change", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) }));
  w.settings = { ...w.settings, dryRun: true };
  const snap = w.snapshot();
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const pushes = w.pushes;
  const r = await w.run(await w.github({ "a.md": file("A", titles("Alpha", 2)) + file("B", ["Alpha 9"]) }));
  assert.equal(r.outcome, "dry-run");
  assert.equal(w.snapshot(), snap);
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
  assert.equal(w.pushes, pushes + 1);
  assert.match(w.pages()[0].markdown, /Alpha 9/);
});

test("DRY_RUN=1 with no state shows the import and writes nothing else", async (t) => {
  const w = await setup(t, { dryRun: true, importing: false });
  const r = await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  assert.equal(r.outcome, "dry-run");
  assert.equal(r.counts.creates, 60);
  assert.equal(w.tasks().length, 0);
  assert.equal(fs.existsSync(w.statePath), false);
  assert.equal(w.pushes, 1);
  assert.match(w.pages()[0].markdown, /Alpha 1/);
  assert.match(w.pages()[0].markdown, /60/);
});

test("the Sync status page is kept by its id, so a lagging search makes no second page", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 2)) });
  await w.run(gh);
  const id = w.state().statusId;
  assert.equal(w.pages()[0].id, id);
  // search no longer finds the page
  const space = await w.space();
  const lagging = { ...w.anytype, readStatus: async () => ({ objectId: null, allow: false }) };
  await w.run(gh, { anytype: lagging });
  assert.equal(w.pages().length, 1);
  assert.equal(w.state().statusId, id);
  assert.ok(space);
});

test("logs carry counts and short reasons only", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) })); // run() checks every line
  await w.run(await w.github({}, { status: 401 }));
  assert.ok(w.logs.length >= 2);
  assert.ok(w.logs.every((l) => typeof l === "string"));
});

test("readSettings reads the environment and the secret files", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-secret-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "github-token"), "tok\n");
  fs.writeFileSync(path.join(dir, "roadmap-repo"), "a/b\n");
  fs.writeFileSync(path.join(dir, "anytype-key"), "k\n");
  let s = readSettings({}, dir);
  assert.equal(s.dryRun, true);
  assert.equal(s.importing, false);
  assert.equal(s.stateDir, "/data/sync");
  assert.equal(s.spaceName, "Roadmap");
  assert.equal(s.timezone, "America/Chicago");
  assert.equal(s.maxArchives, 20);
  assert.equal(s.maxChanges, 50);
  assert.equal(s.githubToken, "tok");
  assert.equal(s.repo, "a/b");
  assert.equal(s.anytypeKey, "k");
  assert.equal(s.kumaUrl, null);
  fs.writeFileSync(path.join(dir, "kuma-push-url"), "http://kuma.invalid/push/x\n");
  s = readSettings({ DRY_RUN: "0", IMPORT: "1", MAX_ARCHIVES: "7", MAX_CHANGES: "9", STATE_DIR: "/x", SPACE_NAME: "S", TIMEZONE: "UTC", ANYTYPE_URL: "http://h:1" }, dir);
  assert.equal(s.dryRun, false);
  assert.equal(s.importing, true);
  assert.equal(s.maxArchives, 7);
  assert.equal(s.maxChanges, 9);
  assert.equal(s.stateDir, "/x");
  assert.equal(s.kumaUrl, "http://kuma.invalid/push/x");
  assert.equal(s.anytypeUrl, "http://h:1");
});

const prop = (obj, key) => obj.properties.find((p) => p.key === key);

test("fix 1: a restore during a braked run is still rewritten when the change is allowed", async (t) => {
  const w = await setup(t);
  const space = await w.space();
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  const victim = w.state().tasks[0];
  const obj = w.fake.objects.get(victim.objectId);
  obj.archived = true; // into the Bin
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  assert.deepEqual(w.state().gone, [victim.id]);
  // while binned the line is reworded; then it is restored, with stale values, in a run that brakes
  const reworded = ["Alpha 1 reworded", ...titles("Alpha", 38, 2)];
  const gh = await w.github({ "a.md": file("A", reworded) });
  obj.archived = false;
  obj.name = "Edited by hand";
  obj.markdown = "stale";
  prop(obj, "file").text = "stale.md";
  prop(obj, "heading").text = "Stale";
  prop(obj, "place").number = 99;
  const r = await w.run(gh);
  assert.equal(r.outcome, "braked");
  assert.deepEqual(w.state().gone, [victim.id]);
  assert.equal(obj.name, "Edited by hand");
  await w.anytype.writeStatus(space, "ticked", true, w.state().statusId);
  const r2 = await w.run(gh);
  assert.equal(r2.outcome, "applied");
  assert.equal(obj.name, "Alpha 1 reworded");
  assert.equal(obj.markdown, "");
  assert.equal(prop(obj, "file").text, "a.md");
  assert.equal(prop(obj, "heading").text, "A");
  assert.equal(prop(obj, "place").number, 0);
  assert.equal(prop(obj, "ticked_in_github").checkbox, false);
  assert.deepEqual(w.state().gone, []);
});

test("fix 5: a restore between a braked run and the tick brakes again", async (t) => {
  const w = await setup(t);
  const space = await w.space();
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 39)) });
  const victim = w.state().tasks[0];
  const obj = w.fake.objects.get(victim.objectId);
  obj.archived = true;
  assert.equal((await w.run(gh)).outcome, "braked"); // Alpha 1 is gone, 21 would be archived
  obj.archived = false; // restored
  await w.anytype.writeStatus(space, "ticked", true, w.state().statusId);
  const r = await w.run(gh);
  assert.equal(r.outcome, "braked");
  assert.equal(w.tasks().filter((o) => o.archived).length, 0);
  assert.equal((await w.anytype.readStatus(space)).allow, false);
  // ticked for what the page now shows: applied
  await w.anytype.writeStatus(space, "ticked", true, w.state().statusId);
  assert.equal((await w.run(gh)).outcome, "applied");
});

test("fix 3: a failed run says so on the status page, and changes nothing else", async (t) => {
  const w = await setup(t);
  const space = await w.space();
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) }));
  await w.anytype.writeStatus(space, "x", true, w.state().statusId); // a tick must survive
  const snap = w.snapshot();
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const pushes = w.pushes;
  const r = await w.run(await w.github({}, { status: 500 }));
  assert.equal(r.outcome, "failed");
  const page = w.pages()[0].markdown;
  assert.match(page, /failed/);
  assert.ok(page.includes(r.reason));
  assert.match(page, /Last good run: 2026-12-21/);
  assert.equal((await w.anytype.readStatus(space)).allow, true);
  assert.equal(w.snapshot(), snap);
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
  assert.equal(w.pushes, pushes);
});

test("fix 4: settings fail closed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-secret-"));
  for (const n of ["github-token", "roadmap-repo", "anytype-key"]) fs.writeFileSync(path.join(dir, n), "x");
  try {
    for (const v of [undefined, "", "true", "yes", "01", "1", " 0"]) {
      assert.equal(readSettings(v === undefined ? {} : { DRY_RUN: v }, dir).dryRun, true, `DRY_RUN=${v}`);
    }
    assert.equal(readSettings({ DRY_RUN: "0" }, dir).dryRun, false);
    for (const v of [undefined, "", "0", "true", "2"]) {
      assert.equal(readSettings(v === undefined ? {} : { IMPORT: v }, dir).importing, false, `IMPORT=${v}`);
    }
    assert.equal(readSettings({ IMPORT: "1" }, dir).importing, true);
    for (const name of ["MAX_ARCHIVES", "MAX_CHANGES"]) {
      for (const v of ["abc", "", "-1", "1.5", "NaN", "1e3", " 5"]) {
        assert.throws(() => readSettings({ [name]: v }, dir), /whole number/, `${name}=${v}`);
      }
      assert.equal(readSettings({ [name]: "0" }, dir)[name === "MAX_ARCHIVES" ? "maxArchives" : "maxChanges"], 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fix 4: a bad number stops the process with a short line and a non-zero exit", () => {
  const app = fileURLToPath(new URL("../app/sync.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [app], { env: { MAX_ARCHIVES: "abc", PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /MAX_ARCHIVES must be a whole number/);
});

test("fix 2: main runs when the file is started through a ConfigMap-style symlink", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-cm-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appDir = fileURLToPath(new URL("../app/", import.meta.url));
  const stamp = path.join(dir, "..2026_12_21");
  fs.mkdirSync(stamp);
  for (const f of fs.readdirSync(appDir)) fs.copyFileSync(path.join(appDir, f), path.join(stamp, f));
  fs.symlinkSync("..2026_12_21", path.join(dir, "..data"));
  for (const f of fs.readdirSync(appDir)) fs.symlinkSync(path.join("..data", f), path.join(dir, f));
  const r = spawnSync(process.execPath, [path.join(dir, "sync.mjs")], { env: { MAX_ARCHIVES: "abc", PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 1, "main did not run");
  assert.match(r.stdout, /sync could not start/);
});

test("fix 6: IMPORT=1 with the state file lost does not import a second time", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  await w.run(gh);
  fs.rmSync(w.statePath);
  const before = w.tasks().length;
  const r = await w.run(gh);
  assert.equal(r.outcome, "no-state");
  assert.equal(w.tasks().length, before);
  assert.equal(fs.existsSync(w.statePath), false);
  assert.match(w.pages()[0].markdown, /state file is missing/);
  assert.equal(w.pushes, 1);
});

const DAY2 = new Date("2026-12-22T18:00:00Z");
const DAY3 = new Date("2026-12-23T18:00:00Z");
const doneOnOf = (o) => o.properties.find((x) => x.key === "done_on");
const doneOf = (o) => o.properties.find((x) => x.key === "done")?.checkbox;

test("C1: a task ticked at import is Done but has no Done on, and later runs change nothing", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": "## A\n- [x] Finished long ago\n- [ ] Open one\n" }));
  const done = () => w.tasks().find((o) => o.name === "Finished long ago");
  assert.equal(doneOf(done()), true);
  assert.equal(doneOnOf(done()), undefined);
  const gh = await w.github({ "a.md": "## A\n- [x] Finished long ago\n- [ ] Open one\n" });
  const snap = w.snapshot();
  const tasksOf = () => JSON.stringify(w.state().tasks);
  const stateTasks = tasksOf();
  for (const now of [DAY2, DAY3]) {
    const r = await w.run(gh, { now });
    assert.deepEqual([r.counts.creates, r.counts.updates, r.counts.archives], [0, 0, 0]);
  }
  assert.equal(w.snapshot(), snap);
  assert.equal(tasksOf(), stateTasks);
});

test("C1: untick then re-tick gives Done on that day; a ticked line added later gets today", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": "## A\n- [x] Finished long ago\n- [ ] Open one\n" }));
  const done = () => w.tasks().find((o) => o.name === "Finished long ago");
  await w.run(await w.github({ "a.md": "## A\n- [ ] Finished long ago\n- [ ] Open one\n" }), { now: DAY2 });
  assert.equal(doneOf(done()), false);
  assert.equal(doneOnOf(done()), undefined);
  assert.equal(w.state().tasks.find((x) => x.title === "Finished long ago").doneOn, null);
  await w.run(await w.github({ "a.md": "## A\n- [x] Finished long ago\n- [ ] Open one\n- [x] Added later\n" }), { now: DAY3 });
  assert.equal(doneOnOf(done()).date, "2026-12-23");
  assert.equal(doneOnOf(w.tasks().find((o) => o.name === "Added later")).date, "2026-12-23");
});

test("C1: a failed-then-resumed import also gives no Done on", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 10)) + "## B\n- [x] Finished long ago\n" });
  w.fake.failCreateAfter(3);
  assert.equal((await w.run(gh)).outcome, "failed");
  w.fake.failCreateAfter(Infinity);
  assert.equal((await w.run(gh, { now: DAY2 })).outcome, "applied");
  const done = w.tasks().find((o) => o.name === "Finished long ago");
  assert.equal(doneOf(done), true);
  assert.equal(doneOnOf(done), undefined);
  assert.equal((await w.run(gh, { now: DAY3 })).counts.updates, 0);
});

test("C1: a restored task that was ticked at import is rewritten without a Done on", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": "## A\n- [x] Finished long ago\n- [ ] Open one\n" });
  await w.run(gh);
  const victim = w.state().tasks.find((x) => x.title === "Finished long ago");
  const obj = w.fake.objects.get(victim.objectId);
  obj.archived = true;
  await w.run(gh);
  obj.archived = false;
  assert.equal((await w.run(gh)).outcome, "applied");
  assert.equal(doneOnOf(obj)?.date, undefined);
});

test("I1: 70 updates against a limit of 60 writes complete", async (t) => {
  const w = await setup(t);
  const space = await w.space();
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 70)) }));
  w.fake.limitWrites(60);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 70).map((x) => x + " v2")) });
  assert.equal((await w.run(gh)).outcome, "braked");
  await w.anytype.writeStatus(space, "ticked", true, w.state().statusId);
  const r = await w.run(gh);
  assert.equal(r.outcome, "applied");
  assert.equal(r.counts.updates, 70);
  assert.ok(w.tasks().every((o) => o.name.endsWith(" v2")));
});

test("I1: a persistent 429 fails the run with RATE_LIMITED and no key in the log", async (t) => {
  const w = await setup(t);
  const slow = makeClient({ base: w.fake.url, key: FAKE_KEY, sleep: async () => {} });
  w.fake.limitWrites(0);
  const r = await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) }), { anytype: slow });
  assert.equal(r.outcome, "failed");
  assert.equal(r.reason, RATE_LIMITED);
});

test("I2: a new line at the top of a 60-task file applies without braking", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  const r = await w.run(await w.github({ "a.md": file("A", ["Alpha new", ...titles("Alpha", 60)]) }));
  assert.equal(r.outcome, "applied");
  assert.equal(r.counts.creates, 1);
  assert.equal(r.counts.updates, 60);
});

test("I2: 51 rewordings still brake, and a move of 30 tasks to another heading applies", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 60)) }));
  const reworded = titles("Alpha", 60).map((x, i) => (i < 51 ? x + " v2" : x));
  assert.equal((await w.run(await w.github({ "a.md": file("A", reworded) }))).outcome, "braked");
  const moved = file("A", titles("Alpha", 30, 31)) + file("B", titles("Alpha", 30));
  const r = await w.run(await w.github({ "a.md": moved }));
  assert.equal(r.outcome, "applied");
  assert.ok(r.counts.updates >= 30);
});

test("S1: GitHub giving no tasks while the state holds tasks is a failed read", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 3)) }));
  const snap = w.snapshot();
  const stateText = fs.readFileSync(w.statePath, "utf8");
  const pushes = w.pushes;
  const r = await w.run(await w.github({ "a.md": "Nothing to see\n" }));
  assert.equal(r.outcome, "failed");
  assert.equal(r.reason, "GitHub gave no tasks");
  assert.match(w.pages()[0].markdown, /GitHub gave no tasks/);
  assert.equal(w.snapshot(), snap);
  assert.equal(fs.readFileSync(w.statePath, "utf8"), stateText);
  assert.equal(w.pushes, pushes);
});

test("S2: the status page says what GitHub holds", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": "## A\n- [x] Alpha 1\n- [ ] Alpha 2\n", "b.md": "## B\n- [ ] Alpha 3\n" }));
  assert.match(w.pages()[0].markdown, /In GitHub: 3 tasks in 2 files, 1 ticked/);
  w.settings = { ...w.settings, dryRun: true };
  await w.run(await w.github({ "a.md": "## A\n- [x] Alpha 1\n- [x] Alpha 2\n" }));
  assert.match(w.pages()[0].markdown, /In GitHub: 2 tasks in 1 files, 2 ticked/);
});

test("S3: a run that can't reach Anytype is tried again after 30 s, up to 4 times", async () => {
  const results = [{ outcome: "failed", reason: CANT_REACH }, { outcome: "failed", reason: CANT_REACH }, { outcome: "applied" }];
  const waits = [];
  const r = await runUntilReachable(async () => results.shift(), async (ms) => { waits.push(ms); });
  assert.equal(r.outcome, "applied");
  assert.deepEqual(waits, [30_000, 30_000]);
  let calls = 0;
  const waits2 = [];
  const last = await runUntilReachable(async () => { calls++; return { outcome: "failed", reason: CANT_REACH }; }, async (ms) => { waits2.push(ms); });
  assert.equal(last.outcome, "failed");
  assert.equal(calls, 5);
  assert.equal(waits2.length, 4);
  calls = 0;
  await runUntilReachable(async () => { calls++; return { outcome: "failed", reason: "other" }; }, async () => {});
  assert.equal(calls, 1);
});

test("S3: a missing secret file is named at start", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-secret-"));
  try {
    fs.writeFileSync(path.join(dir, "github-token"), "x");
    fs.writeFileSync(path.join(dir, "roadmap-repo"), "x");
    assert.throws(() => readSettings({}, dir), (e) => e instanceof SettingsError && e.message === `${path.join(dir, "anytype-key")} is missing`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("S4: a failure partway through the apply does not say nothing was changed", async (t) => {
  const w = await setup(t);
  await w.run(await w.github({ "a.md": file("A", titles("Alpha", 2)) })); // the page exists
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 10)) });
  w.fake.failCreateAfter(3);
  assert.equal((await w.run(gh)).outcome, "failed");
  const page = w.pages()[0].markdown;
  assert.match(page, /Stopped partway; the next run carries on\./);
  assert.doesNotMatch(page, /Nothing was changed/);
  // a read failure still says nothing was changed
  await w.run(await w.github({}, { status: 500 }));
  assert.match(w.pages()[0].markdown, /Nothing was changed/);
});

test("L1: each run that read Anytype refreshes the snapshot; a failed run leaves the old one, which goes stale", async (t) => {
  const w = await setup(t);
  const lists = makeSnapshotStore();
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 3)) });
  assert.equal((await w.run(gh, { lists })).outcome, "applied");
  const space = await w.space();
  const [first] = [...(await w.anytype.listTasks(space)).keys()];
  await w.anytype.updateTask(space, first, { List: "Today" });
  assert.deepEqual(lists.get().today, []); // not yet: the snapshot is from the run before

  const later = new Date(NOW.getTime() + 5 * 60_000);
  assert.equal((await w.run(gh, { lists, now: later })).outcome, "applied");
  assert.equal(lists.get().at, later.getTime());
  assert.equal(lists.get().today.length, 1);
  assert.equal(cardJson(lists.get(), "today", later).items.length, 2);

  // A failed run (GitHub is down) leaves the old snapshot.
  const down = await w.github({}, { status: 500 });
  const failedAt = new Date(later.getTime() + 20 * 60_000);
  assert.equal((await w.run(down, { lists, now: failedAt })).outcome, "failed");
  assert.equal(lists.get().at, later.getTime());
  assert.match(cardJson(lists.get(), "today", failedAt).items[0].name, /^The sync hasn't run for 20 minutes$/);
});

test("L3: a throwing snapshot refresh does not change the run's outcome", async (t) => {
  const w = await setup(t);
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 2)) });
  const lists = { set() { throw new Error("boom Alpha"); }, get: () => null };
  const r = await w.run(gh, { lists });
  assert.equal(r.outcome, "applied");
  assert.equal(w.tasks().length, 2);
});

test("L2: dry-run and no-state runs refresh the snapshot too, and no log line holds a title", async (t) => {
  const w = await setup(t, { dryRun: true });
  const lists = makeSnapshotStore();
  const gh = await w.github({ "a.md": file("A", titles("Alpha", 2)) });
  assert.equal((await w.run(gh, { lists })).outcome, "dry-run");
  assert.equal(lists.get().at, NOW.getTime());
  const w2 = await setup(t, { dryRun: false, importing: false });
  const lists2 = makeSnapshotStore();
  assert.equal((await w2.run(await w2.github({ "a.md": file("A", titles("Alpha", 2)) }), { lists: lists2 })).outcome, "no-state");
  assert.equal(lists2.get().at, NOW.getTime());
  // w.run already fails the test if a log line holds "Alpha", "Beta" or "Gamma".
});
