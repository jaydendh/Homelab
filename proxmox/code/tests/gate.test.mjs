// Tests for gate.mjs, with fake upstreams (no network). Run: node --test "proxmox/code/tests/*.test.mjs"
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import { startGate } from "../files/gate.mjs";

const KEY = "owui-KEY-1234567890-secret";
const TOKEN = "office-TOKEN-0987654321-secret";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timed out waiting"); await wait(10); }
};

/** A fake upstream: keeps what it gets and answers with `handler`. */
async function fake(handler) {
  const seen = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { const r = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }; seen.push(r); handler(r, req, res); });
    req.on("error", () => {});
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise((d) => server.listen(0, "127.0.0.1", d));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: async () => { for (const s of sockets) s.destroy(); await new Promise((d) => server.close(d)); } };
}

async function setup({ ai, office, key = KEY, token = TOKEN, idleMs, upstreams } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-test-"));
  if (key !== null) fs.writeFileSync(path.join(dir, "openwebui-key"), key + "\n");
  if (token !== null) fs.writeFileSync(path.join(dir, "office-token"), token + "\n");
  const a = await fake(ai ?? ((r, q, s) => s.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}')));
  const o = await fake(office ?? ((r, q, s) => s.writeHead(200, { "content-type": "application/json" }).end("{}")));
  const log = [];
  const gate = await startGate({
    port: 0, host: "127.0.0.1", secrets: dir, idleMs: idleMs ?? 5000, log: (l) => log.push(l),
    upstreams: upstreams ?? { ai: new URL(a.url), office: new URL(o.url) },
  });
  return {
    dir, a, o, log, gate,
    done: async () => { await gate.close(); await a.close(); await o.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** One request with a normal client. Returns status, headers and the whole body. */
function call(t, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: t.gate.port, method, path: p, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
/** Raw bytes on a socket, for request lines that http.request would not send. Returns the status line. */
function raw(t, text) {
  return new Promise((resolve) => {
    const s = net.connect(t.gate.port, "127.0.0.1", () => s.write(text));
    let got = "";
    s.on("data", (d) => (got += d));
    s.on("close", () => resolve(got));
    s.on("error", () => resolve(got));
    setTimeout(() => s.destroy(), 1500);
  });
}

const CHAT = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] });
const JSONH = { "content-type": "application/json" };

test("a chat request goes to the model with the key added, and the client's own login is dropped", async () => {
  const t = await setup();
  const r = await call(t, "POST", "/ollama/v1/chat/completions", {
    headers: { ...JSONH, authorization: "Bearer CLIENT-MADE", cookie: "session=abc", "x-evil": "1", connection: "keep-alive", "content-length": Buffer.byteLength(CHAT) }, body: CHAT,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body, '{"ok":true}');
  const got = t.a.seen[0];
  assert.equal(got.method, "POST");
  assert.equal(got.url, "/ollama/v1/chat/completions");
  assert.equal(got.headers.authorization, `Bearer ${KEY}`);
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers["x-evil"], undefined);
  assert.equal(got.body, CHAT);
  assert.deepEqual(t.o.seen, []);
  await t.done();
});

test("the model list works, and a body on a GET is not passed on", async () => {
  const t = await setup();
  const r = await call(t, "GET", "/ollama/v1/models", { headers: { "content-length": "3" }, body: "abc" });
  assert.equal(r.status, 200);
  assert.equal(t.a.seen[0].method, "GET");
  assert.equal(t.a.seen[0].body, "");
  assert.equal(t.a.seen[0].headers.authorization, `Bearer ${KEY}`);
  await t.done();
});

test("office events and the team go to the office with its token, and machine is forced to code", async () => {
  const t = await setup();
  let r = await call(t, "POST", "/office/api/events", { headers: { ...JSONH, authorization: "Bearer mine" }, body: JSON.stringify({ machine: "homelab", session: "x", event: "Stop" }) });
  assert.equal(r.status, 200);
  assert.equal(t.o.seen[0].method, "POST");
  assert.equal(t.o.seen[0].url, "/api/events");
  assert.equal(t.o.seen[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(t.o.seen[0].body), { machine: "code", session: "x", event: "Stop" });
  r = await call(t, "PUT", "/office/api/team", { headers: JSONH, body: JSON.stringify({ agents: [] }) });
  assert.equal(r.status, 200);
  assert.equal(t.o.seen[1].url, "/api/team");
  assert.deepEqual(JSON.parse(t.o.seen[1].body), { agents: [], machine: "code" });
  await t.done();
});

test("office: bad json, not an object and a big body are refused before the office is asked", async () => {
  const t = await setup();
  assert.equal((await call(t, "POST", "/office/api/events", { headers: JSONH, body: "{nope" })).status, 400);
  assert.equal((await call(t, "POST", "/office/api/events", { headers: JSONH, body: "[1]" })).status, 400);
  const big = JSON.stringify({ x: "a".repeat(40_000) });
  assert.equal((await call(t, "POST", "/office/api/events", { headers: JSONH, body: big })).status, 413);
  // no content-length: chunked, so it is the running count that stops it
  const chunked = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: t.gate.port, method: "POST", path: "/office/api/events", headers: JSONH, agent: false }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", () => resolve("reset"));
    req.write('{"x":"' + "a".repeat(20_000));
    req.write("a".repeat(20_000));
    req.end('"}');
  });
  assert.ok(chunked === 413 || chunked === "reset", String(chunked));
  assert.deepEqual(t.o.seen, []);
  await t.done();
});

test("office: an office that does not answer in 2 seconds gives a 504", async () => {
  const t = await setup({ office: () => {} });
  const start = Date.now();
  const r = await call(t, "POST", "/office/api/events", { headers: JSONH, body: "{}" });
  assert.equal(r.status, 504);
  assert.ok(Date.now() - start < 3500);
  await t.done();
});

test("only exact paths and the right method: everything else is 404", async () => {
  const t = await setup();
  const paths = [
    "/", "/ollama", "/ollama/", "/ollama/v1", "/ollama/v1/chat/completions/", "/ollama/v1/chat/completions?x=1", "/ollama/v1/chat/completions#a",
    "//ollama/v1/chat/completions", "/ollama//v1/chat/completions", "/ollama/v1/../v1/chat/completions", "/ollama/v1/chat/completions/..", "/ollama/v1/%2e%2e/v1/chat/completions",
    "/%2e%2e/ollama/v1/chat/completions", "/ollama/v1/chat%2fcompletions", "/ollama/v1/%63hat/completions", "/OLLAMA/v1/chat/completions", "/ollama/v1/models?x=1",
    "/ollama/api/tags", "/ollama/v1/embeddings", "/office/api/events/", "/office/api/events?x", "/office/api/../api/events", "/office//api/events", "/office/api/session", "/api/events",
    "http://127.0.0.1/ollama/v1/chat/completions", "http://evil.example/office/api/events", "*",
  ];
  for (const p of paths) {
    for (const m of ["GET", "POST"]) {
      if (m === "GET" && p === "/ollama/v1/models") continue;
      const r = await call(t, m, p, { headers: JSONH, body: m === "POST" ? "{}" : undefined });
      assert.equal(r.status, 404, `${m} ${p}`);
    }
  }
  assert.equal((await call(t, "GET", "/ollama/v1/chat/completions")).status, 404);
  assert.equal((await call(t, "POST", "/ollama/v1/models", { body: "{}" })).status, 404);
  assert.equal((await call(t, "DELETE", "/office/api/team")).status, 404);
  assert.equal((await call(t, "POST", "/office/api/team", { body: "{}" })).status, 404);
  assert.equal((await call(t, "PUT", "/office/api/events", { body: "{}" })).status, 404);
  assert.deepEqual([t.a.seen, t.o.seen], [[], []]);
  await t.done();
});

test("absolute-form request targets and odd request lines never reach an upstream", async () => {
  const t = await setup();
  for (const line of [
    `POST http://127.0.0.1:${t.gate.port}/ollama/v1/chat/completions HTTP/1.1`,
    "POST http://ai.lab.crimsonbadger.org/ollama/v1/chat/completions HTTP/1.1",
    "GET http://x/ollama/v1/models HTTP/1.1",
    "POST //ollama/v1/chat/completions HTTP/1.1",
    "CONNECT ai.lab.crimsonbadger.org:443 HTTP/1.1",
    "POST /ollama/v1/chat/completions/../completions HTTP/1.1",
  ]) {
    const out = await raw(t, `${line}\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
    assert.doesNotMatch(out, /^HTTP\/1\.1 2/, line);
  }
  assert.deepEqual([t.a.seen, t.o.seen], [[], []]);
  await t.done();
});

test("streaming: the first part reaches the client while the model is still answering", async () => {
  let finish;
  const t = await setup({
    ai: (r, q, s) => { s.writeHead(200, { "content-type": "text/event-stream" }); s.write("data: one\n\n"); finish = () => { s.write("data: two\n\n"); s.end(); }; },
  });
  const first = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: t.gate.port, method: "POST", path: "/ollama/v1/chat/completions", headers: JSONH, agent: false }, (res) => {
      let all = "";
      res.on("data", (c) => {
        all += c;
        if (all.includes("one") && !all.includes("two")) { finish(); }
        if (all.includes("two")) resolve({ all, type: res.headers["content-type"] });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(CHAT);
  });
  assert.equal(first.type, "text/event-stream");
  assert.equal(first.all, "data: one\n\ndata: two\n\n");
  await t.done();
});

test("streaming: a big request body goes up as it is sent, byte for byte", async () => {
  const big = JSON.stringify({ x: "é".repeat(500_000) });
  const t = await setup({ ai: (r, q, s) => s.writeHead(200).end(String(r.body.length)) });
  const r = await call(t, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: big });
  assert.equal(r.status, 200);
  assert.equal(t.a.seen[0].body, big);
  await t.done();
});

test("the client goes away: the upstream is cut off at once", async () => {
  let upstreamClosed = false;
  const t = await setup({ ai: (r, q, s) => { s.writeHead(200, { "content-type": "text/event-stream" }); s.write("data: x\n\n"); q.on("close", () => (upstreamClosed = true)); s.on("close", () => (upstreamClosed = true)); } });
  await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: t.gate.port, method: "POST", path: "/ollama/v1/chat/completions", headers: JSONH, agent: false }, (res) => {
      res.once("data", () => { req.destroy(); resolve(); });
    });
    req.on("error", () => {});
    req.end(CHAT);
  });
  await until(() => upstreamClosed);
  await until(() => t.log.some((l) => l.endsWith("aborted")));
  await t.done();
});

test("the upstream breaks in the middle: the client sees a broken stream, not a clean end", async () => {
  const t = await setup({ ai: (r, q, s) => { s.writeHead(200, { "content-type": "text/event-stream" }); s.write("data: x\n\n"); setTimeout(() => s.destroy(), 50); } });
  const outcome = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: t.gate.port, method: "POST", path: "/ollama/v1/chat/completions", headers: JSONH, agent: false }, (res) => {
      res.on("data", () => {});
      res.on("end", () => resolve(res.complete ? "clean" : "cut"));
      res.on("error", () => resolve("broken"));
      res.on("close", () => resolve(res.complete ? "clean" : "broken"));
    });
    req.on("error", () => resolve("broken"));
    req.end(CHAT);
  });
  assert.equal(outcome, "broken");
  await t.done();
});

test("a model that thinks for a while is fine, but a silent one is dropped at the idle limit", async () => {
  const t = await setup({ idleMs: 400, ai: (r, q, s) => setTimeout(() => s.writeHead(200).end("late"), 250) });
  assert.equal((await call(t, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: CHAT })).body, "late");
  await t.done();
  const t2 = await setup({ idleMs: 300, ai: () => {} });
  const r = await call(t2, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: CHAT }).catch((e) => ({ status: "reset", e }));
  assert.ok(r.status === 502 || r.status === "reset", String(r.status));
  await t2.done();
});

test("no time limit on a long answer that keeps coming", async () => {
  const t = await setup({ idleMs: 300, ai: (r, q, s) => { s.writeHead(200); let n = 0; const i = setInterval(() => { s.write("x"); if (++n === 8) { clearInterval(i); s.end(); } }, 100); } });
  const r = await call(t, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: CHAT });
  assert.equal(r.body, "xxxxxxxx"); // 800 ms in all, longer than the 300 ms idle limit
  await t.done();
});

test("a missing or broken key gives a clear 503, and the upstream is not called", async () => {
  for (const key of [null, "", "two words", "a\u0000b"]) {
    const t = await setup({ key });
    const r = await call(t, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: CHAT });
    assert.equal(r.status, 503);
    assert.match(JSON.parse(r.body).error, /no Open WebUI key/);
    assert.equal(t.a.seen.length, 0);
    await t.done();
  }
  const t = await setup({ token: null });
  const r = await call(t, "POST", "/office/api/events", { headers: JSONH, body: "{}" });
  assert.equal(r.status, 503);
  assert.match(JSON.parse(r.body).error, /no office token/);
  assert.equal((await call(t, "GET", "/ollama/v1/models")).status, 200); // the other route still works
  await t.done();
});

test("a key changed on disk is used at the next request, with no restart", async () => {
  const t = await setup();
  await call(t, "GET", "/ollama/v1/models");
  fs.writeFileSync(path.join(t.dir, "openwebui-key"), "NEW-key-777\n");
  await call(t, "GET", "/ollama/v1/models");
  fs.rmSync(path.join(t.dir, "openwebui-key"));
  const r = await call(t, "GET", "/ollama/v1/models");
  assert.deepEqual(t.a.seen.map((s) => s.headers.authorization), [`Bearer ${KEY}`, "Bearer NEW-key-777"]);
  assert.equal(r.status, 503);
  await t.done();
});

test("redirects are refused and Location never comes back", async () => {
  const t = await setup({ ai: (r, q, s) => s.writeHead(302, { location: "http://evil.example/steal" }).end("moved") });
  const r = await call(t, "GET", "/ollama/v1/models");
  assert.equal(r.status, 502);
  assert.equal(r.headers.location, undefined);
  assert.doesNotMatch(r.body, /evil/);
  await t.done();
});

test("only a few upstream headers come back", async () => {
  const t = await setup({ ai: (r, q, s) => s.writeHead(200, { "content-type": "application/json", "set-cookie": "a=b", "x-secret-thing": "1", server: "x", "www-authenticate": "Bearer", "cache-control": "no-cache" }).end("{}") });
  const r = await call(t, "GET", "/ollama/v1/models");
  assert.equal(r.headers["set-cookie"], undefined);
  assert.equal(r.headers["x-secret-thing"], undefined);
  assert.equal(r.headers["www-authenticate"], undefined);
  assert.equal(r.headers["cache-control"], "no-cache");
  assert.equal(r.headers["content-type"], "application/json");
  await t.done();
});

test("an upstream error is passed on, but a key in it is taken out", async () => {
  const t = await setup({ ai: (r, q, s) => s.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ detail: `bad key ${r.headers.authorization}` })) });
  const r = await call(t, "GET", "/ollama/v1/models");
  assert.equal(r.status, 401);
  assert.doesNotMatch(r.body, new RegExp(KEY));
  assert.match(r.body, /\[hidden\]/);
  await t.done();
});

test("an upstream that is down gives a plain 502", async () => {
  const t = await setup();
  await t.a.close();
  const r = await call(t, "GET", "/ollama/v1/models");
  assert.equal(r.status, 502);
  assert.doesNotMatch(r.body, /127\.0\.0\.1|ECONN/);
  t.a.close = async () => {};
  await t.done();
});

test("secrets are never in the log or in any answer, in good cases and bad ones", async () => {
  const t = await setup({ ai: (r, q, s) => s.writeHead(500).end("boom") });
  const answers = [];
  for (const [m, p, b] of [
    ["POST", "/ollama/v1/chat/completions", CHAT], ["GET", "/ollama/v1/models"], ["POST", "/office/api/events", "{}"], ["POST", "/office/api/events", "{bad"],
    ["GET", "/nothing"], ["POST", "/ollama/v1/chat/completions?token=1", CHAT],
  ]) {
    const r = await call(t, m, p, { headers: { ...JSONH, authorization: "Bearer CLIENT-SECRET" }, body: b });
    answers.push(JSON.stringify(r));
  }
  const all = answers.join("\n") + t.log.join("\n");
  for (const s of [KEY, TOKEN, "CLIENT-SECRET"]) assert.ok(!all.includes(s), `${s} leaked`);
  // the log has method, route and status only
  for (const line of t.log) assert.match(line, /^(GET|POST|PUT) [a-z-]+ (\d{3}|aborted)$/);
  assert.ok(t.log.includes("POST ollama-chat 500"));
  assert.ok(t.log.includes("GET - 404"));
  assert.ok(!t.log.some((l) => l.includes("token=1")));
  await t.done();
});

test("it listens on the address it was given, and stops cleanly", async () => {
  const t = await setup();
  assert.equal(t.gate.server.address().address, "127.0.0.1");
  await t.gate.close();
  await new Promise((resolve) => { const s = net.connect(t.gate.port, "127.0.0.1"); s.on("error", () => resolve()); s.on("connect", () => { s.destroy(); resolve(); }); });
  t.gate.close = async () => {};
  await t.done();
});

test("many requests on one connection do not pile up listeners on its socket (no warning)", async () => {
  const t = await setup();
  const warnings = [];
  const on = (w) => warnings.push(w.name);
  process.on("warning", on);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  for (let i = 0; i < 25; i++) {
    await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: t.gate.port, path: "/ollama/v1/models", agent }, (res) => { res.resume(); res.on("end", resolve); }).on("error", reject);
    });
  }
  await wait(50);
  process.off("warning", on);
  agent.destroy();
  assert.deepEqual(warnings, []);
  await t.done();
});

test("clients that hang up while the gate waits for a key file: no crash, the count goes back to 0, both modes", async () => {
  const t = await setup();
  // A FIFO makes the read of the key wait until we let it go: the hang-up lands exactly in that wait
  const fifos = [
    ["openwebui-key", KEY, "POST", "/ollama/v1/chat/completions", CHAT],
    ["office-token", TOKEN, "POST", "/office/api/events", JSON.stringify({ event: "Stop" })],
    ["openwebui-key", KEY, "GET", "/ollama/v1/models", ""],
  ];
  for (const [file] of fifos) {
    fs.rmSync(path.join(t.dir, file), { force: true });
    assert.equal(spawnSync("mkfifo", [path.join(t.dir, file)]).status, 0);
  }
  for (let i = 0; i < 12; i++) {
    for (const [file, secret, method, p, body] of fifos) {
      const sock = net.connect(t.gate.port, "127.0.0.1");
      await new Promise((r) => sock.once("connect", r));
      sock.write(`${method} ${p} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${i % 2 ? body : body.slice(0, 5)}`);
      sock.on("error", () => {});
      await wait(20); // the gate is now waiting for the file
      sock.resetAndDestroy(); // hang up with a reset
      await wait(20);
      await fs.promises.writeFile(path.join(t.dir, file), secret + "\n"); // let the wait end
    }
  }
  for (const [file, secret] of fifos) { fs.rmSync(path.join(t.dir, file), { force: true }); fs.writeFileSync(path.join(t.dir, file), secret + "\n"); }
  await until(() => t.gate.active() === 0);
  // still alive and answering, in all modes
  assert.equal((await call(t, "GET", "/ollama/v1/models")).status, 200);
  assert.equal((await call(t, "POST", "/ollama/v1/chat/completions", { headers: JSONH, body: CHAT })).status, 200);
  assert.equal((await call(t, "POST", "/office/api/events", { headers: JSONH, body: "{}" })).status, 200);
  assert.equal(t.gate.active(), 0);
  assert.deepEqual([t.a.seen.length, t.o.seen.length], [2, 1]); // only the three real requests reached the upstreams
  await t.done();
});

// ---- starting the gate by hand, as systemd does ----

const GATE_FILE = new URL("../files/gate.mjs", import.meta.url).pathname;
function startByHand(env) {
  return new Promise((resolve) => {
    const child = spawn("node", [GATE_FILE], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
    setTimeout(() => child.kill("SIGKILL"), 8000);
  });
}

test("a gate that can not start says so with a fixed message and the error code, and exits 1 (port taken)", async () => {
  const taken = net.createServer();
  await new Promise((r) => taken.listen(0, "127.0.0.1", r));
  const r = await startByHand({ GATE_PORT: String(taken.address().port), GATE_SECRETS_DIR: "/nonexistent-secrets-SECRETDIR" });
  taken.close();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^The gate could not start \(EADDRINUSE\)\.\n$/);
  assert.ok(!r.out.includes("SECRETDIR"));
  assert.ok(!/at |node:|Error:/.test(r.out), "no stack trace");
});

test("a gate with a bad upstream address says so with the code only, and exits 1", async () => {
  for (const [name, value, code] of [["GATE_AI_URL", "not a url with SECRET-WORD", "ERR_INVALID_URL"], ["GATE_OFFICE_URL", "ftp://host.example/secret-path", "ERR_BAD_UPSTREAM"]]) {
    const r = await startByHand({ GATE_PORT: "0", [name]: value });
    assert.equal(r.code, 1, r.out);
    assert.equal(r.out, `The gate could not start (${code}).\n`);
    assert.ok(!/SECRET|secret-path|host\.example/.test(r.out));
  }
});

test("the safety net for one bad request is only there once the gate runs", () => {
  const text = fs.readFileSync(GATE_FILE, "utf8");
  assert.ok(text.indexOf('process.on("uncaughtException"') > text.indexOf("gate = await startGate()"));
  assert.equal(text.split('process.on("uncaughtException"').length, 2);
});
