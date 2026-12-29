// The one writer for check-offs: ticks or unticks task lines in the roadmap and adds a line to
// today's entry in log.md, in one commit on main. Against the fake GitHub, test data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeCheckOffs, flipLines, addToLog, WriteError, WriteConflict, CONFLICT, WRITE_REFUSED, WRITE_NOT_FOUND, PUSH_REFUSED, TOO_MANY, NOT_TEXT } from "../app/writer.mjs";
import { startFakeGitHub, REPO } from "./fake-github.mjs";

const TOKEN = "fake-write-token-456";
const DATE = "2026-12-28";
const LOG = "# Log\n\nNewest at the top.\n\nFormat:\n```\n## YYYY-MM-DD\n- Did:\n```\n\n---\n\n## 2026-12-27\n- Did: something older\n";

async function fake(t, files) {
  const gh = await startFakeGitHub(files);
  t.after(() => gh.close());
  return gh;
}

const write = (gh, changes, over = {}) =>
  writeCheckOffs({ api: gh.url, repo: REPO, token: TOKEN, date: DATE, source: "Anytype", changes, ...over });

const lines = (text) => text.split(/\r\n|\r|\n/);
// The indexes of the lines that differ (same number of lines on both sides).
function changedLines(before, after) {
  const a = lines(before);
  const b = lines(after);
  assert.equal(b.length, a.length, "no line is added or deleted");
  return a.flatMap((l, i) => (l === b[i] ? [] : [i]));
}

test("a tick turns exactly that line into - [x], in one commit on main, and logs it under today", async (t) => {
  const a = "## A\n- [ ] Alpha 1\n- [ ] Alpha 2\n  a note under Alpha 2\n- [ ] Alpha 3\n";
  const gh = await fake(t, { "a.md": a, "log.md": LOG });
  const before = gh.commits()[0].sha;
  const r = await write(gh, [{ file: "a.md", line: "Alpha 2", nth: 0, done: true, title: "Alpha 2" }]);
  assert.equal(r.outcome, "committed");
  assert.equal(r.applied.length, 1);
  assert.equal(gh.text("a.md"), "## A\n- [ ] Alpha 1\n- [x] Alpha 2\n  a note under Alpha 2\n- [ ] Alpha 3\n");
  assert.deepEqual(changedLines(a, gh.text("a.md")), [2]);
  assert.match(gh.text("log.md"), /## 2026-12-28\n- Did: Alpha 2 \(ticked in Anytype\)\n\n## 2026-12-27\n/);

  const commits = gh.commits();
  assert.equal(commits.length, 2, "one commit");
  assert.equal(commits[0].sha, r.commit);
  assert.deepEqual(commits[0].parents, [before]);
  const body = commits[0].body;
  assert.equal("author" in body, false, "GitHub fills in the key's owner as author");
  assert.equal("committer" in body, false, "and as committer");
  assert.doesNotMatch(body.message, /claude|bot|anthropic|co-authored/i);
  assert.match(body.message, /Anytype/);
  const ref = gh.writes.find((w) => w.method === "PATCH");
  assert.equal(ref.body.force, false, "never a force-push");
  // Only the task file and log.md go into the tree.
  const tree = gh.writes.find((w) => w.path.endsWith("/git/trees"));
  assert.deepEqual(tree.body.tree.map((e) => e.path).sort(), ["a.md", "log.md"]);
});

test("an untick turns - [x] back into - [ ], and the log says it was reopened", async (t) => {
  const gh = await fake(t, { "a.md": "## A\n- [x] Alpha 1\n  - [ ] a sub-task stays\n", "log.md": LOG });
  const r = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: false, title: "Alpha 1" }]);
  assert.equal(r.outcome, "committed");
  assert.equal(gh.text("a.md"), "## A\n- [ ] Alpha 1\n  - [ ] a sub-task stays\n");
  assert.match(gh.text("log.md"), /## 2026-12-28\n- Reopened: Alpha 1 \(unticked in Anytype\)\n/);
});

test("every request carries the write key, and the message counts ticks and unticks", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n- [x] Alpha 2\n- [ ] Alpha 3\n", "log.md": LOG });
  await write(gh, [
    { file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" },
    { file: "a.md", line: "Alpha 3", nth: 0, done: true, title: "Alpha 3" },
    { file: "a.md", line: "Alpha 2", nth: 0, done: false, title: "Alpha 2" },
  ]);
  assert.equal(gh.text("a.md"), "- [x] Alpha 1\n- [ ] Alpha 2\n- [x] Alpha 3\n");
  assert.ok(gh.reads.length > 0 && gh.writes.length === 3);
  for (const r of [...gh.reads, ...gh.writes]) assert.equal(r.auth, `Bearer ${TOKEN}`);
  assert.equal(gh.commits()[0].message, "Tick 2 tasks and untick 1 from Anytype");
});

test("the nth same line is the one changed, and a task-like line in a code block never counts", async (t) => {
  const a = "## A\n```\n- [ ] Same\n```\n- [ ] Same\n- [ ] Same\n";
  const gh = await fake(t, { "a.md": a, "log.md": LOG });
  await write(gh, [{ file: "a.md", line: "Same", nth: 1, done: true, title: "Same" }]);
  assert.equal(gh.text("a.md"), "## A\n```\n- [ ] Same\n```\n- [ ] Same\n- [x] Same\n");
});

test("Windows line ends, a byte order mark and other list styles are kept", async (t) => {
  const a = "\uFEFF## A\r\n* [ ] Star\r\n1. [X] Numbered\r\n\t- [ ] Tabbed\r\n";
  const gh = await fake(t, { "a.md": a, "log.md": LOG.replaceAll("\n", "\r\n") });
  await write(gh, [
    { file: "a.md", line: "Star", nth: 0, done: true, title: "Star" },
    { file: "a.md", line: "Numbered", nth: 0, done: false, title: "Numbered" },
    { file: "a.md", line: "Tabbed", nth: 0, done: true, title: "Tabbed" },
  ]);
  assert.equal(gh.text("a.md"), "\uFEFF## A\r\n* [x] Star\r\n1. [ ] Numbered\r\n\t- [x] Tabbed\r\n");
  assert.match(gh.text("log.md"), /\r\n## 2026-12-28\r\n- Did: Star \(ticked in Anytype\)\r\n/);
  assert.doesNotMatch(gh.text("log.md").replaceAll("\r\n", ""), /\n/, "no bare line end is added");
});

test("a line that is already in that state is skipped, and nothing left means no commit", async (t) => {
  const gh = await fake(t, { "a.md": "- [x] Alpha 1\n", "log.md": LOG });
  const r = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]);
  assert.equal(r.outcome, "nothing");
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /already/);
  assert.equal(gh.writes.length, 0);
});

test("a line that is not in the file is skipped with a reason, and the others go through", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  const r = await write(gh, [
    { file: "a.md", line: "Alpha 9", nth: 0, done: true, title: "Alpha 9" },
    { file: "z.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" },
    { file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" },
  ]);
  assert.equal(r.outcome, "committed");
  assert.equal(r.applied.length, 1);
  assert.deepEqual(r.skipped.map((s) => s.reason), ["the line is not in the file", "the file is not in the roadmap"]);
  assert.equal(gh.text("a.md"), "- [x] Alpha 1\n");
  assert.doesNotMatch(gh.text("log.md"), /Alpha 9/);
});

test("a file that changed since the caller read it is a conflict, and nothing is written", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  const r = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1", blob: "0".repeat(40) }])
    .catch((e) => e);
  assert.ok(r instanceof WriteConflict);
  assert.equal(r.reason, CONFLICT);
  assert.equal(gh.writes.length, 0);
});

test("a push at the same moment is a conflict: the commit is dropped, never forced, and the push stays", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n- [ ] Alpha 2\n", "log.md": LOG });
  gh.beforeRefUpdate(() => gh.push({ "a.md": "- [ ] Alpha 1\n- [ ] Alpha 2\n- [ ] Alpha 3\n" }));
  const e = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]).catch((x) => x);
  assert.ok(e instanceof WriteConflict);
  assert.equal(e.reason, CONFLICT);
  assert.equal(gh.text("a.md"), "- [ ] Alpha 1\n- [ ] Alpha 2\n- [ ] Alpha 3\n", "the owner's push is kept");
  assert.equal(gh.text("log.md"), LOG);
  assert.equal(gh.commits()[0].message, "the owner's push");
  assert.ok(gh.writes.filter((w) => w.method === "PATCH").every((w) => w.body.force === false));
});

test("a protected main is a refused push, not a conflict, so it is not retried quietly for ever", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  gh.protect();
  const e = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]).catch((x) => x);
  assert.ok(e instanceof WriteError);
  assert.equal(e instanceof WriteConflict, false);
  assert.equal(e.reason, PUSH_REFUSED);
  assert.equal(gh.text("a.md"), "- [ ] Alpha 1\n");
});

test("a lost answer to the ref update is checked: if main is our commit, it counts as committed", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  gh.loseRefAnswer();
  const r = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]);
  assert.equal(r.outcome, "committed");
  assert.equal(gh.commits()[0].sha, r.commit);
  assert.equal(gh.text("a.md"), "- [x] Alpha 1\n");
});

test("a byte order mark stays at the very start of log.md, and two marks read as the sync reads them", async (t) => {
  assert.equal(addToLog("\uFEFF## 2026-12-20\n- old\n", DATE, ["- Did: x"]), "\uFEFF## 2026-12-28\n- Did: x\n\n## 2026-12-20\n- old\n");
  assert.equal(addToLog("\uFEFF## 2026-12-28\n- old\n", DATE, ["- Did: x"]), "\uFEFF## 2026-12-28\n- old\n- Did: x\n");
  const gh = await fake(t, { "a.md": "\uFEFF\uFEFF- [ ] A\n- [ ] A\n", "log.md": "\uFEFF## 2026-12-20\n- old\n" });
  await write(gh, [{ file: "a.md", line: "A", nth: 0, done: true, title: "A" }]);
  assert.equal(gh.text("a.md"), "\uFEFF\uFEFF- [x] A\n- [ ] A\n", "the first line, as the sync's reader counts it");
  assert.equal(gh.text("log.md"), "\uFEFF## 2026-12-28\n- Did: A (ticked in Anytype)\n\n## 2026-12-20\n- old\n");
});

test("GitHub refusing the key, or not finding the roadmap, gives a fixed reason without the key or the repository", async (t) => {
  for (const [status, reason] of [[401, WRITE_REFUSED], [403, WRITE_REFUSED], [404, WRITE_NOT_FOUND]]) {
    const gh = await startFakeGitHub({}, { status });
    t.after(() => gh.close());
    const e = await write(gh, [{ file: "a.md", line: "x", nth: 0, done: true, title: "x" }]).catch((x) => x);
    assert.ok(e instanceof WriteError, String(status));
    assert.equal(e instanceof WriteConflict, false);
    assert.equal(e.reason, reason);
    assert.equal(e.message.includes(TOKEN) || e.message.includes(REPO), false);
  }
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  gh.failWrites(403);
  const e = await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]).catch((x) => x);
  assert.equal(e.reason, WRITE_REFUSED);
  assert.equal(gh.text("a.md"), "- [ ] Alpha 1\n");
});

test("more changes than the limit are refused before anything is read", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  const many = Array.from({ length: 3 }, (_, i) => ({ file: "a.md", line: `Alpha ${i}`, nth: 0, done: true, title: "x" }));
  const e = await write(gh, many, { max: 2 }).catch((x) => x);
  assert.equal(e.reason, TOO_MANY);
  assert.equal(gh.reads.length + gh.writes.length, 0);
});

test("two changes for the same line are refused", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  const c = { file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" };
  const e = await write(gh, [c, { ...c, done: false }]).catch((x) => x);
  assert.ok(e instanceof WriteError);
  assert.equal(gh.writes.length, 0);
});

test("a file that is not UTF-8 text is never rewritten", async (t) => {
  // "- [ ] Alpha 1 " and a byte that UTF-8 never uses.
  const gh = await fake(t, { "a.md": Buffer.concat([Buffer.from("- [ ] Alpha 1 "), Buffer.from([0xff, 0x0a])]), "log.md": LOG });
  const e = await write(gh, [{ file: "a.md", line: "Alpha 1 \uFFFD", nth: 0, done: true, title: "Alpha 1" }]).catch((x) => x);
  assert.ok(e instanceof WriteError);
  assert.equal(e.reason, NOT_TEXT);
  assert.equal(gh.writes.length, 0);
});

test("flipLines changes only the box of the targeted lines", () => {
  const text = "# T\n- [ ] One\n    notes `- [ ] not a task`\n- [ ] Two\n> - [ ] quoted is not a task\n";
  const r = flipLines(text, [{ line: "Two", nth: 0, done: true }]);
  assert.equal(r.text, "# T\n- [ ] One\n    notes `- [ ] not a task`\n- [x] Two\n> - [ ] quoted is not a task\n");
  assert.equal(r.applied.length, 1);
});

test("addToLog adds to today's entry, or makes one above the newest, or makes the file", () => {
  const today = "# Log\n\n---\n\n## 2026-12-28\n- Did: first\n  - a detail\n\n## 2026-12-27\n- Did: old\n";
  assert.equal(addToLog(today, DATE, ["- Did: second"]),
    "# Log\n\n---\n\n## 2026-12-28\n- Did: first\n  - a detail\n- Did: second\n\n## 2026-12-27\n- Did: old\n");
  assert.equal(addToLog(LOG, DATE, ["- Did: new"]), LOG.replace("## 2026-12-27", "## 2026-12-28\n- Did: new\n\n## 2026-12-27"));
  assert.equal(addToLog("# Log\n", DATE, ["- Did: x"]), "# Log\n\n## 2026-12-28\n- Did: x\n");
  assert.equal(addToLog("", DATE, ["- Did: x"]), "# Log\n\n## 2026-12-28\n- Did: x\n");
  // A date inside a code block is not an entry.
  const fenced = "# Log\n\n```\n## 2026-12-28\n```\n\n## 2026-12-20\n- Did: y\n";
  assert.equal(addToLog(fenced, DATE, ["- Did: x"]), "# Log\n\n```\n## 2026-12-28\n```\n\n## 2026-12-28\n- Did: x\n\n## 2026-12-20\n- Did: y\n");
  // Today's entry as the last one in the file, without a final line end.
  assert.equal(addToLog("## 2026-12-28\n- Did: a", DATE, ["- Did: b"]), "## 2026-12-28\n- Did: a\n- Did: b");
});

test("a missing log.md is made", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n" });
  await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha 1" }]);
  assert.equal(gh.text("log.md"), "# Log\n\n## 2026-12-28\n- Did: Alpha 1 (ticked in Anytype)\n");
});

test("a title is one line in the log, whatever it holds", async (t) => {
  const gh = await fake(t, { "a.md": "- [ ] Alpha 1\n", "log.md": LOG });
  await write(gh, [{ file: "a.md", line: "Alpha 1", nth: 0, done: true, title: "Alpha\n## 2027-01-01\r\n1" }]);
  assert.match(gh.text("log.md"), /\n- Did: Alpha ## 2027-01-01 1 \(ticked in Anytype\)\n/);
});
