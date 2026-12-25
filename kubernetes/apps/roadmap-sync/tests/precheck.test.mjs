import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const script = new URL("../pick/precheck.mjs", import.meta.url).pathname;
const KEY = "key-secret-456";

// A small fake Anytype: spaces, the type, the pick notes (search + GET) and the tasks.
// notes: [{ name, md, archived? }]; tasks: [{ list, done?, ticked?, archived? }]
async function fake({ notes = [], tasks = [], status = 200, noData = false, noMarkdown = false, goneNotes = false } = {}) {
  const objs = new Map();
  notes.forEach((n, i) => objs.set(`n${i}`, { id: `n${i}`, name: n.name, archived: !!n.archived, markdown: n.md }));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const url = new URL(req.url, "http://x");
    const page = (data) => res.end(JSON.stringify({ data, pagination: { has_more: false } }));
    if (status !== 200) { res.statusCode = status; return res.end("{}"); }
    if (req.headers.authorization !== `Bearer ${KEY}` || req.headers["anytype-version"] !== "2025-11-08") {
      res.statusCode = 401; return res.end("{}");
    }
    let m;
    if (url.pathname === "/v1/spaces") return page([{ id: "s1", name: "Roadmap" }]);
    if (url.pathname === "/v1/spaces/s1/types") return page([{ id: "t1", key: "roadmap_task", name: "Roadmap task" }]);
    if (noData && url.pathname === "/v1/spaces/s1/search") return res.end(JSON.stringify({ pagination: { has_more: false } }));
    if (url.pathname === "/v1/spaces/s1/search") return page([...objs.values()].map(({ markdown, ...o }) => o));
    if ((m = url.pathname.match(/^\/v1\/spaces\/s1\/objects\/(\w+)$/))) {
      if (goneNotes) { res.statusCode = 404; return res.end("{}"); }
      const { markdown, ...rest } = objs.get(m[1]);
      return res.end(JSON.stringify({ object: noMarkdown ? rest : { ...rest, markdown } }));
    }
    if (url.pathname === "/v1/spaces/s1/objects" && url.searchParams.get("type") === "roadmap_task") {
      return page(tasks.map((t, i) => ({
        id: `k${i}`, name: `Task ${i}`, archived: !!t.archived, type: { key: "roadmap_task" },
        properties: [
          { key: "list", name: "List", format: "select", select: t.list ? { name: t.list } : undefined },
          { key: "done", name: "Done", format: "checkbox", checkbox: !!t.done },
          { key: "ticked", name: "Ticked in GitHub", format: "checkbox", checkbox: !!t.ticked },
        ],
      })));
    }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function precheck(opts, date = "2026-12-23") { // a Wednesday; its Monday is 2026-12-21
  const f = await fake(opts);
  const child = spawn(process.execPath, [script, date], {
    env: { ANYTYPE_API_BASE_URL: f.base, ANYTYPE_API_KEY: KEY }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok));
  f.server.close();
  return { code, out: out.trim() };
}

const marked = { name: "Pick note 2026-12-21", md: "Week's first pick\n\nSomething" };

test("no marked note this week: weekly", async () => {
  assert.deepEqual(await precheck({}), { code: 0, out: "weekly" });
  // A marked note from last week, a note this week without the marker, and an archived marked note do not count.
  const r = await precheck({ notes: [
    { name: "Pick note 2026-12-14", md: "Week's first pick\n" },
    { name: "Pick note 2026-12-22", md: "Not the marker\nWeek's first pick" },
    { name: "Pick note 2026-12-21 (2)", md: "Week's first pick", archived: true },
    { name: "Pick note 2026-12-22 (2)", md: "Week's first pick (copy)" },
  ] });
  assert.deepEqual(r, { code: 0, out: "weekly" });
});

test("a Monday with no marked note: weekly", async () => {
  assert.deepEqual(await precheck({ notes: [{ name: "Pick note 2026-12-21", md: "Questions only" }] }, "2026-12-21"),
    { code: 0, out: "weekly" });
});

test("marked note this week and no open task: refill", async () => {
  const r = await precheck({ notes: [marked], tasks: [{ list: "This week", done: true }, { list: "This week", ticked: true }, { list: "Roadmap" }, { list: undefined }, { list: "This week", archived: true }] });
  assert.deepEqual(r, { code: 0, out: "refill" });
  assert.deepEqual(await precheck({ notes: [marked], tasks: [] }), { code: 0, out: "refill" });
});

test("a marked note on a Sunday still counts for that week's Monday", async () => {
  assert.equal((await precheck({ notes: [marked], tasks: [] }, "2026-12-27")).out, "refill");
  assert.equal((await precheck({ notes: [marked], tasks: [] }, "2026-12-28")).out, "weekly");
});

test("an open task on This week: skip, and an old Today value counts as open", async () => {
  assert.equal((await precheck({ notes: [marked], tasks: [{ list: "This week", done: true }, { list: "This week" }] })).out, "skip");
  assert.equal((await precheck({ notes: [marked], tasks: [{ list: "Today" }] })).out, "skip");
});

test("a ticked Today task does not count as open", async () => {
  assert.equal((await precheck({ notes: [marked], tasks: [{ list: "Today", ticked: true }] })).out, "refill");
});

test("errors print the word error, exit non-zero and show no secret", async () => {
  for (const status of [401, 403, 500]) {
    const r = await precheck({ status });
    assert.equal(r.code, 1);
    assert.equal(r.out, "error");
  }
  const noServer = spawn(process.execPath, [script, "2026-12-23"], {
    env: { ANYTYPE_API_BASE_URL: "http://127.0.0.1:1", ANYTYPE_API_KEY: KEY }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  noServer.stdout.on("data", (d) => (out += d));
  noServer.stderr.on("data", (d) => (out += d));
  assert.equal(await new Promise((ok) => noServer.on("close", ok)), 1);
  assert.equal(out.trim(), "error");
  assert.ok(!out.includes(KEY));
});

test("missing input fails closed", async () => {
  const child = spawn(process.execPath, [script], { env: {}, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  assert.equal(await new Promise((ok) => child.on("close", ok)), 1);
  assert.equal(out.trim(), "error");
});

test("an answer of the wrong shape is an error, never weekly or refill", async () => {
  const a = await precheck({ noData: true });
  assert.deepEqual(a, { code: 1, out: "error" });
  const b = await precheck({ notes: [marked], noMarkdown: true });
  assert.deepEqual(b, { code: 1, out: "error" });
});

test("a title line in front of the marker is accepted", async () => {
  const r = await precheck({ notes: [{ name: "Pick note 2026-12-21", md: "# Pick note 2026-12-21\nWeek's first pick\n" }], tasks: [] });
  assert.equal(r.out, "refill");
});

test("a note that is gone between the search and the read is skipped", async () => {
  assert.deepEqual(await precheck({ notes: [marked], goneNotes: true }), { code: 0, out: "weekly" });
});
