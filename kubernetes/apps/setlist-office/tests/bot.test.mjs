// Needs Node.js 24.2 or newer. Run: node --test 'kubernetes/apps/setlist-office/tests/*.test.mjs'
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { decide, fresh, makeOffice, MISSES, NAME, readStatus, STALE, TEAM, tick, VISIT_EVERY } from "../bot.mjs";

const NOW = 1_798_000_000_000;
const good = (saved = 3, readAt = NOW) => ({ ok: true, saved, readAt });

test("it walks in on the first answer, then every five minutes", () => {
  const first = decide(good(), fresh(), NOW);
  assert.equal(first.act, "visit");
  assert.equal(first.saved, 0); // old changes are not news
  assert.equal(decide(good(), first.next, NOW + 60_000).act, "none");
  assert.equal(decide(good(3, NOW + VISIT_EVERY), first.next, NOW + VISIT_EVERY).act, "visit");
});
test("it walks in at once when changes were saved, and counts them", () => {
  const { next } = decide(good(3), fresh(), NOW);
  const now = decide(good(5), next, NOW + 1000);
  assert.deepEqual([now.act, now.saved], ["visit", 2]);
  assert.equal(decide(good(0), next, NOW + 1000).saved ?? 0, 0); // a new database
});
test("it raises its hand when Setlist can't reach GitHub, or hasn't for a while", () => {
  assert.equal(decide({ ...good(), ok: false }, fresh(), NOW).act, "ask");
  assert.equal(decide(good(3, NOW - STALE - 1), fresh(), NOW).act, "ask");
  assert.equal(decide({ ok: true, saved: 0, readAt: null }, fresh(), NOW).act, "ask");
});
test("it raises its hand only after a few missed answers, keeps it up, and is fine again after one", () => {
  let memory = decide(good(), fresh(), NOW).next;
  for (let i = 1; i < MISSES; i++) {
    const d = decide(null, memory, NOW);
    assert.equal(d.act, "none");
    memory = d.next;
  }
  const asks = decide(null, memory, NOW);
  assert.deepEqual([asks.act, asks.detail], ["ask", "Setlist doesn't answer"]);
  assert.equal(decide(null, asks.next, NOW).act, "ask");
  const back = decide(good(), asks.next, NOW + 1000);
  assert.deepEqual([back.act, back.next.trouble], ["visit", null]); // it walks in, and then goes on its break
});
test("a hand that is up stays up through one missed answer", () => {
  const { next } = decide({ ...good(), ok: false }, fresh(), NOW);
  const missed = decide(null, next, NOW);
  assert.deepEqual([missed.act, missed.next.trouble], ["ask", "Setlist can't reach GitHub"]);
});
test("only a well-formed answer counts", () => {
  assert.deepEqual(readStatus({ ok: true, readAt: 5, saved: 1, waiting: 0, more: "x" }), { ok: true, readAt: 5, saved: 1 });
  for (const bad of [null, {}, [], "x", { ok: 1, saved: 1, readAt: 1 }, { ok: true, saved: -1, readAt: 1 }, { ok: true, saved: 1.5, readAt: 1 }, { ok: true, saved: 1 }]) assert.equal(readStatus(bad), null);
});

async function fake(t, answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body: body && JSON.parse(body) }); answer(res); });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}
function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setlist-office-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), `${text}\n`);
  return dir;
}
const pause = async () => {};

test("a minute from start to end: asks with the key, then arrives, reads, types and leaves", async (t) => {
  const setlist = await fake(t, (res) => res.end(JSON.stringify({ ok: true, readAt: Date.now(), waiting: 0, saved: 4 })));
  const office = await fake(t, (res) => { res.statusCode = 204; res.end(); });
  const dir = folder(t, { url: `${setlist.url}/`, "client-id": "id", "client-secret": "key" });
  const next = await tick({ dir, office: makeOffice({ url: office.url, tokenDir: folder(t, { OFFICE_TOKEN: "token" }) }), memory: { ...fresh(), saved: 3 }, pause });
  assert.equal(next.saved, 4);
  assert.deepEqual([setlist.seen[0].url, setlist.seen[0].headers["cf-access-client-id"], setlist.seen[0].headers["cf-access-client-secret"]], ["/api/sync", "id", "key"]);
  const [team, ...events] = office.seen;
  assert.deepEqual([team.method, team.url, team.body], ["PUT", "/api/team", { machine: "setlist", agents: TEAM }]);
  assert.deepEqual(events.map((e) => [e.body.event, e.body.tool, e.body.detail]), [
    ["SubagentStart", "", ""], ["PreToolUse", "Read", "the roadmap"], ["PreToolUse", "Edit", "1 change"], ["SubagentStop", "", ""], ["SessionEnd", "", ""],
  ]);
  for (const [i, { body, headers }] of events.entries()) {
    assert.equal(headers.authorization, "Bearer token");
    assert.equal(body.role, NAME);
    assert.ok(i === 0 || body.at > events[i - 1].body.at);
  }
});
test("without its Secret it only joins the team, and a sign-in page counts as no answer", async (t) => {
  const office = await fake(t, (res) => { res.statusCode = 204; res.end(); });
  const desk = makeOffice({ url: office.url, tokenDir: folder(t, { OFFICE_TOKEN: "token" }) });
  await tick({ dir: folder(t, {}), office: desk, memory: fresh(), pause });
  assert.deepEqual(office.seen.map((s) => s.url), ["/api/team"]);
  const page = await fake(t, (res) => { res.writeHead(302, { location: "/signin" }); res.end(); });
  const next = await tick({ dir: folder(t, { url: page.url, "client-id": "i", "client-secret": "k" }), office: desk, memory: fresh(), pause });
  assert.equal(next.missed, 1);
  assert.equal(page.seen.length, 1); // it didn't follow
});
test("the key never goes over plain HTTP", async (t) => {
  const desk = makeOffice({ url: "", tokenDir: folder(t, {}) });
  const next = await tick({ dir: folder(t, { url: "http://setlist.example.com", "client-id": "i", "client-secret": "k" }), office: desk, memory: fresh(), pause });
  assert.equal(next.missed, 1);
});
test("it starts through a link, as Kubernetes mounts it, and stops when asked", async (t) => {
  const dir = folder(t, {});
  fs.copyFileSync(new URL("../bot.mjs", import.meta.url), path.join(dir, "real.mjs"));
  fs.symlinkSync("real.mjs", path.join(dir, "bot.mjs"));
  const bot = spawn(process.execPath, [path.join(dir, "bot.mjs")], { env: { SECRET_DIR: dir, OFFICE_TOKEN_DIR: dir } });
  t.after(() => bot.kill("SIGKILL"));
  const ended = new Promise((done) => bot.on("exit", (code) => done(code ?? "killed")));
  const said = await Promise.race([new Promise((done) => bot.stdout.once("data", (d) => done(String(d)))), ended]);
  assert.equal(said, "setlist-bot is up\n");
  bot.kill("SIGTERM");
  assert.equal(await ended, 0);
});
