// Stage 2: a tick or untick made in Anytype goes back to the roadmap on GitHub, through the one
// writer. Against the fake GitHub and the fake Anytype, test data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runOnce, readSettings } from "../app/sync.mjs";
import { makeClient, AnytypeError, API } from "../app/anytype.mjs";
import { readRoadmap } from "../app/github.mjs";
import { writeCheckOffs, WRITE_REFUSED } from "../app/writer.mjs";
import { startFakeGitHub, REPO } from "./fake-github.mjs";
import { startFakeAnytype, FAKE_KEY } from "./fake-anytype.mjs";

const READ_TOKEN = "ghp-read-token-123";
const WRITE_TOKEN = "ghp-write-token-456";
const NOW = new Date("2026-12-21T18:00:00Z"); // 2026-12-21 in America/Chicago
const LATER = new Date("2026-12-21T18:05:00Z");
const SETTINGS = { spaceName: "Roadmap", timezone: "America/Chicago", dryRun: false, importing: false, maxArchives: 20, maxChanges: 50 };
const ON = { writeBackDryRun: false }; // write-back for real
const LOG = "# Log\n\n---\n\n## 2026-12-20\n- Did: something older\n";

const titles = (prefix, n, from = 1) => Array.from({ length: n }, (_, i) => `${prefix} ${from + i}`);
const file = (heading, list) => `## ${heading}\n` + list.map((x) => `- [ ] ${x}\n`).join("");

async function setup(t, files, settings = {}) {
  const fake = await startFakeAnytype();
  t.after(() => fake.close());
  const gh = await startFakeGitHub(files);
  t.after(() => gh.close());
  const anytype = makeClient({ base: fake.url, key: FAKE_KEY, sleep: async () => fake.resetWindow() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-back-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, "state.json");
  const logs = [];
  const github = {
    read: () => readRoadmap({ api: gh.url, repo: REPO, token: READ_TOKEN }),
    write: (req) => writeCheckOffs({ api: gh.url, repo: REPO, token: WRITE_TOKEN, ...req }),
  };
  const w = {
    fake, gh, anytype, statePath, logs, pushes: 0, github,
    settings: { ...SETTINGS, ...settings },
    async run(over = {}) {
      const before = logs.length;
      const result = await runOnce({
        settings: w.settings, now: NOW, github: w.github, anytype, statePath,
        log: (line) => logs.push(line), push: async () => { w.pushes++; }, ...over,
      });
      for (const line of logs.slice(before)) {
        for (const secret of [READ_TOKEN, WRITE_TOKEN, FAKE_KEY, REPO, "Alpha", "Beta"]) {
          assert.equal(String(line).includes(secret), false, `log leaks ${secret}`);
        }
      }
      return result;
    },
    async import() {
      const keep = w.settings;
      w.settings = { ...keep, importing: true, dryRun: false };
      const r = await w.run();
      w.settings = keep;
      assert.equal(r.outcome, "applied");
      return r;
    },
    tasks: () => [...fake.objects.values()].filter((o) => o.type_key !== "page"),
    task: (name) => w.tasks().find((o) => o.name === name && !o.archived),
    page: () => [...fake.objects.values()].find((o) => o.type_key === "page")?.markdown ?? "",
    state: () => JSON.parse(fs.readFileSync(statePath, "utf8")),
    stateTask: (title) => w.state().tasks.find((x) => x.title === title),
    space: () => anytype.findSpace("Roadmap"),
    // The owner ticks or unticks a task on the phone.
    async tick(name, done = true) {
      await anytype.updateTask(await w.space(), w.task(name).id, { Done: done });
    },
    async allow() {
      await anytype.writeStatus(await w.space(), "ticked", true, w.state().statusId);
    },
  };
  return w;
}

const prop = (obj, key) => obj.properties.find((p) => p.key === key);
const ticked = (obj) => prop(obj, "done")?.checkbox === true;
const tickedInGitHub = (obj) => prop(obj, "ticked_in_github")?.checkbox === true;
const doneOn = (obj) => prop(obj, "done_on")?.date ?? null;
const commitsByUs = (w) => w.gh.commits().filter((c) => c.body !== null);

test("a tick in Anytype ticks its line on GitHub and logs it under today; the next run changes nothing", async (t) => {
  const a = "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n  a note under Alpha 2\n  - [ ] a sub-task under it\n- [ ] Alpha 3\n";
  const w = await setup(t, { "a.md": a, "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 2");

  const r = await w.run();
  assert.equal(r.outcome, "applied");
  assert.equal(r.writeBack.outcome, "committed");
  assert.equal(r.writeBack.ticks, 1);
  assert.equal(w.gh.text("a.md"), a.replace("- [ ] Alpha 2", "- [x] Alpha 2"), "only that box changes; the notes stay");
  assert.equal(w.gh.text("log.md"), "# Log\n\n---\n\n## 2026-12-21\n- Did: Alpha 2 (ticked in Anytype)\n\n## 2026-12-20\n- Did: something older\n");
  assert.equal(commitsByUs(w).length, 1, "one commit");

  // Both sides now agree, and the state says so.
  const obj = w.task("Alpha 2");
  assert.equal(ticked(obj), true);
  assert.equal(tickedInGitHub(obj), true, "it leaves the view Not ticked in GitHub yet");
  assert.equal(doneOn(obj), "2026-12-21");
  assert.equal(w.stateTask("Alpha 2").done, true);
  assert.match(w.page(), /ticked 1/i);

  // The read key reads and the write key writes.
  assert.ok(w.gh.reads.filter((q) => q.path.endsWith("/contents/")).every((q) => q.auth === `Bearer ${READ_TOKEN}`));
  assert.ok(w.gh.writes.length > 0 && w.gh.writes.every((q) => q.auth === `Bearer ${WRITE_TOKEN}`));

  const again = await w.run();
  assert.equal(again.writeBack.outcome, "none");
  assert.deepEqual([again.counts.creates, again.counts.updates, again.counts.archives], [0, 0, 0]);
  assert.equal(commitsByUs(w).length, 1, "no second commit");
});

test("an untick in Anytype unticks its line on GitHub, logs it, and clears Done on", async (t) => {
  const a = "## A\n- [x] Alpha 1\n    notes stay as they are\n- [ ] Alpha 2\n";
  const w = await setup(t, { "a.md": a, "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1", false);

  const r = await w.run();
  assert.equal(r.writeBack.outcome, "committed");
  assert.equal(r.writeBack.unticks, 1);
  assert.equal(w.gh.text("a.md"), "## A\n- [ ] Alpha 1\n    notes stay as they are\n- [ ] Alpha 2\n");
  assert.match(w.gh.text("log.md"), /## 2026-12-21\n- Reopened: Alpha 1 \(unticked in Anytype\)\n/);
  const obj = w.task("Alpha 1");
  assert.equal(ticked(obj), false);
  assert.equal(tickedInGitHub(obj), false);
  assert.equal(doneOn(obj), null);
  assert.equal(w.stateTask("Alpha 1").done, false);
});

test("write-back starts as a dry run: it lists the lines it would tick and writes nothing to GitHub", async (t) => {
  const a = "## A\n- [ ] Alpha 1\n- [x] Alpha 2\n- [ ] Alpha 3\n";
  for (const settings of [{}, { writeBackDryRun: true }, { writeBackDryRun: false, dryRun: true }]) {
    const w = await setup(t, { "a.md": a, "log.md": LOG }, settings);
    await w.import();
    await w.tick("Alpha 1");
    await w.tick("Alpha 2", false);
    const r = await w.run();
    assert.equal(r.writeBack.outcome, "dry-run", JSON.stringify(settings));
    assert.deepEqual([r.writeBack.ticks, r.writeBack.unticks], [1, 1]);
    assert.equal(w.gh.writes.length, 0, "nothing is written to GitHub");
    assert.equal(w.gh.text("a.md"), a);
    assert.match(w.page(), /would tick in GitHub/i);
    assert.match(w.page(), /- tick: Alpha 1 \(a\.md\)/);
    assert.match(w.page(), /- untick: Alpha 2 \(a\.md\)/);
    // Stage 1 as before: the Anytype ticks stay, GitHub's view of them does not change.
    assert.equal(ticked(w.task("Alpha 1")), true);
    assert.equal(tickedInGitHub(w.task("Alpha 1")), false);
    if (!settings.dryRun) assert.equal(w.stateTask("Alpha 1").done, false);
    assert.ok(w.logs.some((l) => /write-back dry run: 1 to tick, 1 to untick/.test(l)));
  }
});

test("changed on both sides: GitHub wins, nothing is written, and with write-back on the tick in Anytype is undone", async (t) => {
  const a = "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n- [ ] Alpha 3\n- [ ] Alpha 4\n";
  const w = await setup(t, { "a.md": a, "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 2"); // ticked on the phone...
  await w.tick("Alpha 3");
  await w.tick("Alpha 4");
  // ...while on GitHub the owner rewords Alpha 2, removes Alpha 3 and ticks Alpha 4 too.
  w.gh.push({ "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2, reworded\n- [x] Alpha 4\n" });

  const r = await w.run();
  assert.equal(r.outcome, "applied");
  assert.equal(r.writeBack.outcome, "none");
  assert.equal(r.writeBack.held, 2);
  assert.equal(commitsByUs(w).length, 0, "nothing is written while both sides changed the task");
  const reworded = w.task("Alpha 2, reworded");
  assert.ok(reworded, "GitHub's wording wins");
  assert.equal(ticked(reworded), false, "and so does GitHub's tick: the tick on the phone is undone");
  assert.equal(doneOn(reworded), null);
  assert.equal(w.tasks().find((o) => o.name === "Alpha 3").archived, true, "a removed line wins: archived");
  assert.equal(tickedInGitHub(w.task("Alpha 4")), true, "ticked on both sides: nothing to write");
  assert.match(w.page(), /changed on both sides/i);
  assert.match(w.page(), /Alpha 2, reworded \(a\.md\): reworded or moved on GitHub\. GitHub wins: the tick in Anytype is undone/);
  assert.match(w.page(), /Alpha 3 \(a\.md\): removed on GitHub/);

  // The next run has nothing left to write: an uncertain match is never written later either.
  const next = await w.run({ now: LATER });
  assert.equal(next.writeBack.outcome, "none");
  assert.equal(next.writeBack.held, 0);
  assert.equal(commitsByUs(w).length, 0);
  assert.equal(w.gh.text("log.md"), LOG);
});

test("changed on both sides during the dry run: listed, and stage 1 leaves the tick in Anytype as before", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n", "log.md": LOG });
  await w.import();
  await w.tick("Alpha 2");
  w.gh.push({ "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2, reworded\n" });
  const r = await w.run();
  assert.equal(r.writeBack.held, 1);
  assert.equal(ticked(w.task("Alpha 2, reworded")), true);
  assert.match(w.page(), /a real run, GitHub wins/);

  // It stays held in later dry runs: a guess is never listed as a tick to write...
  const later = await w.run({ now: LATER });
  assert.equal(later.writeBack.ticks, 0);
  assert.equal(later.writeBack.held, 1);
  assert.match(w.page(), /Alpha 2, reworded \(a\.md\): changed on both sides in an earlier run/);
  // ...and once write-back is on, GitHub wins: nothing is written, the tick in Anytype is undone.
  const on = await w.run({ now: LATER, settings: { ...w.settings, ...ON } });
  assert.equal(on.writeBack.outcome, "none");
  assert.equal(commitsByUs(w).length, 0);
  assert.equal(ticked(w.task("Alpha 2, reworded")), false);
  assert.deepEqual(w.state().unsure, [w.stateTask("Alpha 2, reworded").id], "kept until a run sees both sides agree");
  assert.equal((await w.run({ now: LATER, settings: { ...w.settings, ...ON } })).counts.updates, 0);
  assert.equal(w.state().unsure, undefined, "both sides agree now, so the mark is gone");
});

// The same line twice in one file: which copy is which is only certain while the file's task
// lines stay as they were.
const TWICE = "## Home\n- [ ] Review\n  home notes\n## Work\n- [ ] Review\n  work notes\n";
for (const [what, after] of [
  ["GitHub removes the ticked copy", "## Home\n  home notes\n## Work\n- [ ] Review\n  work notes\n"],
  ["GitHub moves the other copy above it", "## Work\n- [ ] Review\n  work notes\n## Home\n- [ ] Review\n  home notes\n"],
]) {
  test(`a line that is in the file twice is never ticked on the wrong copy: ${what}`, async (t) => {
    const w = await setup(t, { "a.md": TWICE, "log.md": LOG }, ON);
    await w.import();
    const home = w.tasks().find((o) => o.properties.some((p) => p.key === "heading" && p.text === "Home"));
    await w.anytype.updateTask(await w.space(), home.id, { Done: true });
    w.gh.push({ "a.md": after });
    const r = await w.run();
    assert.equal(r.writeBack.outcome, "none");
    assert.equal(r.writeBack.held, 1);
    assert.equal(w.gh.text("a.md"), after, "nothing is written");
    assert.equal(commitsByUs(w).length, 0);
    assert.ok(w.tasks().filter((o) => !o.archived).every((o) => !ticked(o)), "GitHub wins: no copy stays ticked in Anytype");
    assert.equal((await w.run({ now: LATER })).writeBack.outcome, "none", "and nothing is written later");
    assert.equal(commitsByUs(w).length, 0);
  });
}

test("a line that is in the file twice is written when the file's task lines are as they were", async (t) => {
  const w = await setup(t, { "a.md": TWICE, "log.md": LOG }, ON);
  await w.import();
  const work = w.tasks().find((o) => o.properties.some((p) => p.key === "heading" && p.text === "Work"));
  await w.anytype.updateTask(await w.space(), work.id, { Done: true });
  w.gh.push({ "a.md": TWICE + "\nmore text, no task\n" });
  const r = await w.run();
  assert.equal(r.writeBack.outcome, "committed");
  assert.equal(w.gh.text("a.md"), "## Home\n- [ ] Review\n  home notes\n## Work\n- [x] Review\n  work notes\n\nmore text, no task\n");
});

test("a commit that landed is saved at once: if Anytype then fails and I untick on GitHub, it is not written again", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1");
  const broken = { ...w.anytype, updateTask: async () => { throw new AnytypeError(API); } };
  const r = await w.run({ anytype: broken });
  assert.equal(r.outcome, "failed");
  assert.equal(r.writeBack.outcome, "committed", "the log and the result still say the commit landed");
  assert.equal(w.gh.text("a.md"), "## A\n- [x] Alpha 1\n");
  assert.equal(w.stateTask("Alpha 1").done, true, "the state already knows GitHub has the tick");

  w.gh.push({ "a.md": "## A\n- [ ] Alpha 1\n" }); // I untick it on GitHub
  const next = await w.run({ now: LATER });
  assert.equal(next.writeBack.outcome, "none", "an untick on GitHub is a GitHub change, not a tick to write again");
  assert.equal(commitsByUs(w).length, 1);
  assert.equal((w.gh.text("log.md").match(/- Did: Alpha 1/g) ?? []).length, 1);
  assert.equal(ticked(w.task("Alpha 1")), false, "Anytype follows GitHub's untick");
  assert.equal(tickedInGitHub(w.task("Alpha 1")), false);
});

test("a commit that landed before Anytype failed: the next run still sets Ticked in GitHub", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1");
  const broken = { ...w.anytype, updateTask: async () => { throw new AnytypeError(API); } };
  assert.equal((await w.run({ anytype: broken })).outcome, "failed");
  assert.equal(tickedInGitHub(w.task("Alpha 1")), false);
  const next = await w.run({ now: LATER });
  assert.equal(next.outcome, "applied");
  assert.equal(next.writeBack.outcome, "none");
  assert.equal(tickedInGitHub(w.task("Alpha 1")), true, "it leaves Not ticked in GitHub yet");
  assert.equal(doneOn(w.task("Alpha 1")), "2026-12-21");
  assert.equal(w.state().written, undefined, "and the mark is cleared");
  assert.equal((await w.run({ now: LATER })).counts.updates, 0);
});

test("the brake: 51 ticks in Anytype stop the run; Allow this lets exactly them through in one commit", async (t) => {
  const w = await setup(t, { "a.md": file("A", titles("Alpha", 60)), "log.md": LOG }, ON);
  await w.import();
  for (const name of titles("Alpha", 51)) await w.tick(name);
  const pushes = w.pushes;

  let r = await w.run();
  assert.equal(r.outcome, "braked");
  assert.equal(r.writeBack.outcome, "braked");
  assert.equal(r.writeBack.ticks, 51);
  assert.equal(w.gh.writes.length, 0, "nothing is written to GitHub");
  assert.equal(w.pushes, pushes);
  assert.ok(w.state().allowed);
  assert.match(w.page(), /Braked/);
  assert.match(w.page(), /- tick: Alpha 1 \(a\.md\)/);
  assert.equal(w.stateTask("Alpha 1").done, false);

  await w.allow();
  r = await w.run();
  assert.equal(r.outcome, "applied");
  assert.equal(r.writeBack.outcome, "committed");
  assert.equal(r.writeBack.ticks, 51);
  assert.equal(commitsByUs(w).length, 1, "51 ticks, one commit");
  assert.equal((w.gh.text("a.md").match(/- \[x\]/g) ?? []).length, 51);
  assert.equal((w.gh.text("log.md").match(/- Did: /g) ?? []).length, 51 + 1);
  assert.equal((await w.anytype.readStatus(await w.space())).allow, false, "Allow this is cleared");
});

// 6 ticks on the phone (their Done on stamps already landed), then 45 new lines on GitHub.
async function fortyFivePlusSix(t, writeBackDryRun) {
  const w = await setup(t, { "a.md": file("A", titles("Alpha", 10)), "log.md": LOG }, { writeBackDryRun: true });
  await w.import();
  for (const name of titles("Alpha", 6)) await w.tick(name);
  assert.equal((await w.run()).outcome, "applied");
  w.gh.push({ "a.md": file("A", titles("Alpha", 10)) + file("B", titles("Beta", 45)) });
  w.settings = { ...w.settings, writeBackDryRun };
  return { w, r: await w.run({ now: LATER }) };
}

test("the brake counts write-backs with the other changes, once per task, only when write-back is on", async (t) => {
  const dry = await fortyFivePlusSix(t, true);
  assert.equal(dry.r.outcome, "applied", "45 changes: the dry run's 6 do not count");
  assert.equal(dry.r.counts.creates, 45);
  const on = await fortyFivePlusSix(t, false);
  assert.equal(on.r.outcome, "braked", "45 + 6 = 51 changes");
  assert.equal(on.w.gh.writes.length, 0);
  // A tick whose Done on is stamped in the same run counts once, not twice.
  const w = await setup(t, { "a.md": file("A", titles("Alpha", 40)), "log.md": LOG }, ON);
  await w.import();
  for (const name of titles("Alpha", 30)) await w.tick(name);
  const r = await w.run();
  assert.equal(r.outcome, "applied", "30 tasks changed, not 60");
  assert.equal(r.writeBack.ticks, 30);
});

test("a write-back dry run leaves the brake as stage 1 had it: an Allow this tick still lets the held change through", async (t) => {
  const w = await setup(t, { "a.md": file("A", titles("Alpha", 3)), "log.md": LOG });
  await w.import();
  await w.tick("Alpha 1");
  assert.equal((await w.run()).outcome, "applied"); // stamps Done on; the tick waits for write-back
  w.gh.push({ "a.md": file("A", titles("Alpha", 3)) + file("B", titles("Beta", 60)) }); // 60 new lines
  assert.equal((await w.run()).outcome, "braked");
  await w.allow();
  const r = await w.run();
  assert.equal(r.outcome, "applied", "the pending write-back does not change the fingerprint");
  assert.equal(w.tasks().length, 63);
  assert.equal(r.writeBack.outcome, "dry-run");
  assert.equal(w.gh.writes.length, 0);
});

test("a push at the same moment: the commit is dropped, the tick stays in Anytype, and the next run writes it", async (t) => {
  const a = "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n";
  const w = await setup(t, { "a.md": a, "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 2");
  const owners = "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n- [ ] Alpha 3\n";
  w.gh.beforeRefUpdate(() => w.gh.push({ "a.md": owners }));
  const pushes = w.pushes;

  const r = await w.run();
  assert.equal(r.outcome, "applied", "stage 1 still applies");
  assert.equal(r.writeBack.outcome, "conflict");
  assert.equal(w.pushes, pushes + 1, "a conflict is normal: Uptime Kuma is told the run was good");
  assert.equal(w.gh.text("a.md"), owners, "the owner's push stays, and is never overwritten");
  assert.equal(w.gh.text("log.md"), LOG);
  assert.equal(commitsByUs(w).length, 0);
  assert.ok(w.gh.writes.filter((q) => q.method === "PATCH").every((q) => q.body.force === false));
  assert.equal(ticked(w.task("Alpha 2")), true, "the tick in Anytype stays");
  assert.equal(tickedInGitHub(w.task("Alpha 2")), false);
  assert.equal(w.stateTask("Alpha 2").done, false);
  assert.match(w.page(), /GitHub changed during the run/);
  assert.match(w.page(), /next run/);

  const next = await w.run({ now: LATER });
  assert.equal(next.writeBack.outcome, "committed");
  assert.equal(w.gh.text("a.md"), "## A\n- [ ] Alpha 1\n- [x] Alpha 2\n- [ ] Alpha 3\n");
  assert.ok(w.task("Alpha 3"), "the owner's new line came in too");
  assert.equal(tickedInGitHub(w.task("Alpha 2")), true);
});

test("a file changed between the sync's read and the write is a conflict too", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1");
  const read = w.github.read;
  w.github = { ...w.github, read: async () => {
    const r = await read();
    w.gh.push({ "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n" });
    return r;
  } };
  const r = await w.run();
  assert.equal(r.writeBack.outcome, "conflict");
  assert.equal(w.gh.writes.length, 0, "nothing was even tried");
  assert.equal(w.stateTask("Alpha 1").done, false);
});

test("a writer that finds nothing to change is treated as GitHub having moved, never as a commit", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1");
  w.github = { ...w.github, write: async () => ({ outcome: "nothing", applied: [], skipped: [] }) };
  const r = await w.run();
  assert.equal(r.writeBack.outcome, "conflict");
  assert.doesNotMatch(w.page(), /in one commit/);
  assert.equal(w.stateTask("Alpha 1").done, false);
});

test("a refused write key fails only the write-back: stage 1 applies, Uptime Kuma is not told, the page says why", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [ ] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  await w.tick("Alpha 1");
  w.gh.push({ "a.md": "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n" });
  w.gh.failWrites(403);
  const pushes = w.pushes;
  const r = await w.run();
  assert.equal(r.outcome, "applied");
  assert.equal(r.writeBack.outcome, "failed");
  assert.equal(r.writeBack.reason, WRITE_REFUSED);
  assert.ok(w.task("Alpha 2"), "stage 1 still copied the new line");
  assert.equal(w.pushes, pushes, "no push: the monitor goes down and I hear about it");
  assert.match(w.page(), new RegExp(WRITE_REFUSED));
  assert.equal(w.stateTask("Alpha 1").done, false);
  assert.ok(w.logs.some((l) => l.includes(WRITE_REFUSED)));
  w.gh.failWrites(null);
  assert.equal((await w.run({ now: LATER })).writeBack.outcome, "committed");
});

test("a task whose Anytype answer lacks its Roadmap ID is never written: missing is not unticked", async (t) => {
  const w = await setup(t, { "a.md": "## A\n- [x] Alpha 1\n", "log.md": LOG }, ON);
  await w.import();
  const obj = w.task("Alpha 1");
  // As if Anytype listed the object without its properties: no Roadmap ID, no Done.
  obj.properties = obj.properties.filter((p) => p.key !== "roadmap_id" && p.key !== "done");
  const r = await w.run();
  assert.equal(r.writeBack.outcome, "none");
  assert.equal(w.gh.writes.length, 0);
  assert.equal(w.gh.text("a.md"), "## A\n- [x] Alpha 1\n");
});

test("readSettings: write-back is a dry run unless WRITE_BACK_DRY_RUN is exactly 0, and then it needs its own key", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-back-secret-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const n of ["github-token", "roadmap-repo", "anytype-key"]) fs.writeFileSync(path.join(dir, n), "x");
  for (const v of [undefined, "", "1", "false", "no", " 0", "00"]) {
    const s = readSettings(v === undefined ? {} : { WRITE_BACK_DRY_RUN: v }, dir);
    assert.equal(s.writeBackDryRun, true, `WRITE_BACK_DRY_RUN=${v}`);
    assert.equal(s.githubWriteToken, null, "a dry run needs no write key");
  }
  assert.throws(() => readSettings({ WRITE_BACK_DRY_RUN: "0" }, dir), /github-write-token is missing/);
  fs.writeFileSync(path.join(dir, "github-write-token"), "w-tok\n");
  const s = readSettings({ WRITE_BACK_DRY_RUN: "0" }, dir);
  assert.equal(s.writeBackDryRun, false);
  assert.equal(s.githubWriteToken, "w-tok");
  assert.equal(s.githubToken, "x", "reads keep the read-only key");
  assert.equal(readSettings({}, dir).dryRun, true, "DRY_RUN is its own setting");
});

test("every app/*.mjs file, writer.mjs too, goes into the sync's ConfigMap, so the pod can start", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const k = fs.readFileSync(path.join(here, "..", "kustomization.yaml"), "utf8");
  const listed = k.slice(k.indexOf("name: roadmap-sync-code"), k.indexOf("name: roadmap-pick"));
  for (const f of fs.readdirSync(path.join(here, "..", "app")).filter((n) => n.endsWith(".mjs"))) {
    assert.ok(listed.includes(`- app/${f}`), `app/${f} is listed in the ConfigMap roadmap-sync-code`);
  }
});

test("the StatefulSet starts write-back as a dry run, and keeps it apart from DRY_RUN", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const sts = fs.readFileSync(path.join(here, "..", "statefulset.yaml"), "utf8");
  assert.match(sts, /- name: WRITE_BACK_DRY_RUN\n\s+value: "1"/);
  assert.doesNotMatch(sts, /github-write-token:/, "no key in Git");
});
