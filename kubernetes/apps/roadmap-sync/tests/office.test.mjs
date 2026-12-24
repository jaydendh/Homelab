// Tests for app/office.mjs: roadmap-bot in the agent office.
// Run: node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Staff } from "../../../../images/agent-office/app/static/staff.js";
import { Office as PortedOffice } from "./port-office.mjs";
import { makeOffice } from "../app/office.mjs";
import { runOnce } from "../app/sync.mjs";
import { makeClient } from "../app/anytype.mjs";
import { readRoadmap } from "../app/github.mjs";
import { startFakeGitHub, REPO } from "./fake-github.mjs";
import { startFakeAnytype, FAKE_KEY } from "./fake-anytype.mjs";

const TOKEN = "office-token-abcdefghijklmnopqrstuvwxyz-0123456789";
const SESSION = createHash("sha256").update("roadmap-bot").digest("hex").slice(0, 16);
const NOW = 1_766_000_000_000;
const AGENT = createHash("sha256").update("roadmap-bot:sync").digest("hex").slice(0, 16);
const FIXED = new Set(["syncing the roadmap", "GitHub and Anytype"]);

// The office's own field rules, copied from images/agent-office/app/office.py.
const EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "Notification", "Stop", "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd"];
const COLORS = ["", "red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"];
const HATS = ["", "none", "cap", "helmet", "glasses", "graduation", "beanie", "headphones", "crown", "chef", "bow"];
const len = (s, min, max) => typeof s === "string" && s.length >= min && s.length <= max;
function checkEvent(e) {
  assert.deepEqual(Object.keys(e).sort(), ["agent", "at", "detail", "event", "helper", "machine", "project", "role", "session", "task", "tool"]);
  assert.ok(len(e.machine, 1, 32));
  assert.match(e.session, /^[0-9a-f]{16}$/);
  assert.match(e.agent, /^([0-9a-f]{16})?$/);
  assert.ok(len(e.role, 1, 40) && len(e.project, 0, 60) && len(e.tool, 0, 80) && len(e.helper, 0, 40) && len(e.detail, 0, 120) && len(e.task, 0, 120));
  assert.ok(EVENTS.includes(e.event));
  assert.ok(Number.isInteger(e.at));
}
function checkTeam(t) {
  assert.deepEqual(Object.keys(t).sort(), ["agents", "machine"]);
  assert.ok(len(t.machine, 1, 32));
  assert.ok(Array.isArray(t.agents) && t.agents.length <= 40);
  for (const a of t.agents) {
    assert.deepEqual(Object.keys(a).sort(), ["about", "color", "hat", "name"]);
    assert.ok(len(a.name, 1, 40) && len(a.about, 0, 120));
    assert.ok(COLORS.includes(a.color) && HATS.includes(a.hat));
  }
}

async function fakeOffice({ status = 200, hang = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ method: req.method, path: req.url, auth: req.headers.authorization, body: JSON.parse(body || "null") });
      if (hang) return; // never answers
      res.writeHead(status, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

function tokenFile(t, content = TOKEN) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "OFFICE_TOKEN");
  if (content !== null) fs.writeFileSync(file, content + "\n");
  return file;
}

test("a run is: the team, SubagentStart, Read, Edit, SubagentStop, SessionEnd, as a helper of a fixed session", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  await office.start();
  await office.reading();
  await office.typing(7);
  await office.rest();

  const team = o.seen.filter((r) => r.method === "PUT");
  assert.equal(team.length, 2, "once at start and once at the start of the run");
  for (const r of team) {
    assert.equal(r.path, "/api/team");
    assert.deepEqual(r.body, {
      machine: "roadmap",
      agents: [{ name: "roadmap-bot", about: "Copies my roadmap from GitHub into Anytype every 5 minutes", color: "orange", hat: "helmet" }],
    });
    checkTeam(r.body);
  }
  for (const r of o.seen) assert.equal(r.auth, `Bearer ${TOKEN}`);
  const events = o.seen.filter((r) => r.method === "POST");
  for (const r of events) {
    assert.equal(r.path, "/api/events");
    checkEvent(r.body);
    assert.equal(r.body.machine, "roadmap");
    assert.equal(r.body.session, SESSION);
    assert.notEqual(AGENT, SESSION);
    assert.equal(r.body.role, "roadmap-bot");
    assert.ok(FIXED.has(r.body.task));
    assert.ok(r.body.detail === "" || FIXED.has(r.body.detail) || /^\d+ changes$/.test(r.body.detail));
  }
  assert.deepEqual(events.map((r) => [r.body.event, r.body.tool, r.body.detail]), [
    ["SubagentStart", "", ""],
    ["PreToolUse", "Read", "GitHub and Anytype"],
    ["PreToolUse", "Edit", "7 changes"],
    ["SubagentStop", "", ""],
    ["SessionEnd", "", ""],
  ]);
  const agents = events.map((r) => r.body.agent);
  assert.deepEqual(agents, [AGENT, AGENT, AGENT, AGENT, ""], "SessionEnd is the session's own goodbye, with no agent");
  const ats = events.map((r) => r.body.at);
  assert.deepEqual(ats, [...ats].sort((x, y) => x - y));
  assert.equal(new Set(ats).size, ats.length, "every event is newer than the one before, even with a frozen clock");
});

test("the next run's events are newer than the last goodbye, so the office accepts them", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  for (let i = 0; i < 2; i++) { await office.reading(); await office.rest(); }
  const ats = o.seen.filter((r) => r.method === "POST").map((r) => r.body.at);
  assert.ok(ats.every((x, i) => i === 0 || x > ats[i - 1]));
});

test("end says goodbye (helper, then session), and every call after it is ignored", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  await office.reading();
  await office.end();
  const before = o.seen.length;
  assert.deepEqual(o.seen.slice(-2).map((r) => r.body.event), ["SubagentStop", "SessionEnd"]);
  await office.typing(3);
  await office.reading();
  await office.rest();
  await office.start();
  await office.end();
  assert.equal(o.seen.length, before);
});

test("the team is sent again at the start of every run", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  for (let i = 0; i < 3; i++) { await office.reading(); await office.rest(); }
  assert.equal(o.seen.filter((r) => r.method === "PUT").length, 3);
});

test("the office draws roadmap-bot as the orange team member, and leaves nobody behind after a run", async (t) => {
  // The real office is replaced by a port of it (port-office.mjs), fed with what makeOffice sends.
  let clock = NOW;
  const ported = new PortedOffice(() => clock);
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const b = JSON.parse(body);
      if (req.method === "PUT") ported.setTeam(b); else ported.apply(b);
      res.writeHead(200).end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const office = makeOffice({ url: `http://127.0.0.1:${server.address().port}`, tokenFile: tokenFile(t), now: () => clock });
  const staff = new Staff();
  const look = () => staff.everyone({ people: ported.people(), teams: ported.teams_ });
  const bot = () => look().find((p) => p.id === "agent:roadmap:roadmap-bot");
  const noSession = () => assert.deepEqual(look().filter((p) => p.id === SESSION || p.role === "claude"), [], "no plain claude figure is left");

  await office.start();
  assert.equal(bot().state, "idle");
  for (let run = 1; run <= 2; run++) {
    await office.reading();
    assert.equal(bot().state, "reading", `run ${run}: roadmap-bot is at work`);
    assert.equal(look().filter((p) => p.role === "claude").length, 1, "the parent is a plain claude, for the run only");
    await office.typing(2);
    assert.equal(bot().state, "typing");
    assert.equal(bot().task, "syncing the roadmap");
    await office.rest();
    assert.equal(bot().state, "idle", `run ${run}: roadmap-bot is on a break`);
    noSession();
    clock += 5 * 60 * 1000;
  }
  await office.reading();
  assert.equal(bot().state, "reading");
  await office.end();
  assert.equal(bot().state, "idle");
  noSession();
  clock += 3 * 3600 * 1000;
  noSession();
  assert.equal(look().filter((p) => p.id !== "agent:roadmap:roadmap-bot").length, 0);
});

test("the change count is a whole number, never text", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  await office.typing("12; drop");
  await office.typing(3.9);
  assert.deepEqual(o.seen.map((r) => r.body.detail), ["0 changes", "3 changes"]);
});

test("with no token file, or an empty one, nothing is sent", async (t) => {
  const o = await fakeOffice();
  t.after(o.close);
  for (const file of [tokenFile(t, null), tokenFile(t, "  "), undefined, ""]) {
    const office = makeOffice({ url: o.url, tokenFile: file, now: () => NOW });
    await office.start();
    await office.reading();
    await office.typing(1);
    await office.rest();
    await office.end();
  }
  assert.equal(o.seen.length, 0);
});

test("an unreachable office or a 500 never throws and never takes more than 2 s", async (t) => {
  const down = await fakeOffice();
  const url = down.url;
  down.close();
  const bad = await fakeOffice({ status: 500 });
  t.after(bad.close);
  for (const u of [url, bad.url]) {
    const office = makeOffice({ url: u, tokenFile: tokenFile(t), now: () => NOW });
    const t0 = Date.now();
    await office.start();
    await office.reading();
    await office.typing(2);
    await office.rest();
    await office.end();
    assert.ok(Date.now() - t0 < 2500, "calls to a dead office are quick");
  }
});

test("an office that never answers is given up on after 2 s, for each call", async (t) => {
  const o = await fakeOffice({ hang: true });
  t.after(o.close);
  const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
  const t0 = Date.now();
  await office.start();
  const took = Date.now() - t0;
  assert.ok(took >= 1800 && took < 2600, `took ${took} ms`);
  assert.equal(o.seen.length, 1);
});

test("an office that answers with a redirect gets no second request", async (t) => {
  const target = await fakeOffice();
  t.after(target.close);
  const redirecting = http.createServer((req, res) => {
    req.resume();
    res.writeHead(307, { location: target.url + "/elsewhere" });
    res.end();
  });
  await new Promise((ok) => redirecting.listen(0, "127.0.0.1", ok));
  t.after(() => redirecting.close());
  const office = makeOffice({ url: `http://127.0.0.1:${redirecting.address().port}`, tokenFile: tokenFile(t), now: () => NOW });
  await office.reading();
  assert.equal(target.seen.length, 0);
});

test("nothing is logged, not even on a failure, and the token never leaves in a body", async (t) => {
  const o = await fakeOffice({ status: 500 });
  t.after(o.close);
  const lines = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => lines.push(a.join(" "));
  try {
    const office = makeOffice({ url: o.url, tokenFile: tokenFile(t), now: () => NOW });
    await office.start();
    await office.reading();
    await office.end();
    const dead = makeOffice({ url: "http://127.0.0.1:1", tokenFile: tokenFile(t), now: () => NOW });
    await dead.reading();
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(lines, []);
  assert.ok(!JSON.stringify(o.seen.map((r) => r.body)).includes(TOKEN));
});

// ---------- the sync's calls ----------

function recorder() {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); return Promise.resolve(); };
  return { calls, office: { start: rec("start"), reading: rec("reading"), typing: rec("typing"), rest: rec("rest"), end: rec("end") } };
}

async function runWith(t, { files, office, fail = false, settings = {} }) {
  const fake = await startFakeAnytype();
  t.after(() => fake.close());
  const gh = await startFakeGitHub(files);
  t.after(() => gh.close());
  const anytype = makeClient({ base: fake.url, key: FAKE_KEY, sleep: async () => fake.resetWindow() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-office-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const github = { read: fail ? async () => { throw new Error("boom"); } : () => readRoadmap({ api: gh.url, repo: REPO, token: "x" }) };
  return runOnce({
    settings: { spaceName: "Roadmap", timezone: "America/Chicago", dryRun: false, importing: true, maxArchives: 20, maxChanges: 50, ...settings },
    now: new Date("2026-12-21T18:00:00Z"), github, anytype, statePath: path.join(dir, "state.json"),
    log: () => {}, push: async () => {}, office,
  });
}

test("a run reads, then writes the number of changes, then rests", async (t) => {
  const { calls, office } = recorder();
  const r = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n- [ ] two\n- [ ] three\n" }, office });
  assert.equal(r.outcome, "applied");
  assert.deepEqual(calls, [["reading"], ["typing", 3], ["rest"]]);
});

test("a run with nothing to write does not type, and still rests", async (t) => {
  const { calls, office } = recorder();
  await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office: recorder().office });
  const r = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office, settings: { dryRun: true } });
  assert.equal(r.outcome, "dry-run");
  assert.deepEqual(calls, [["reading"], ["rest"]]);
});

test("a failed run still rests, and an office that throws does not fail the run", async (t) => {
  const { calls, office } = recorder();
  const r = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office, fail: true });
  assert.equal(r.outcome, "failed");
  assert.deepEqual(calls, [["reading"], ["rest"]]);
  const throwing = { reading() { throw new Error("x"); }, typing() { throw new Error("x"); }, rest() { return Promise.reject(new Error("x")); } };
  const ok = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office: throwing });
  assert.equal(ok.outcome, "applied");
});

test("a run never waits on the office, even one whose calls never finish", async (t) => {
  const stuck = () => new Promise(() => {});
  const { office } = { office: { start: stuck, reading: stuck, typing: stuck, rest: stuck, end: stuck } };
  const t0 = Date.now();
  const r = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office });
  assert.equal(r.outcome, "applied");
  assert.ok(Date.now() - t0 < 2000);
});

test("a run with no office at all works as before", async (t) => {
  const r = await runWith(t, { files: { "a.md": "## A\n- [ ] one\n" }, office: undefined });
  assert.equal(r.outcome, "applied");
});
