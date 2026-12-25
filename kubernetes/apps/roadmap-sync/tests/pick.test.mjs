import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = new URL("../pick/pick.sh", import.meta.url).pathname;
const checkScript = new URL("../pick/check.mjs", import.meta.url).pathname;
const mcpFile = new URL("../pick/mcp.json", import.meta.url);
const TOKEN = "sk-test-secret-token-123";
const KEY = "key-secret-456";
const RESULT_TEXT = "SECRET-TASK-TEXT";

// Runs pick.sh with fake claude, curl and check in front. They record their arguments.
function run(claudeExit, checkExit = 0, outcome = "weekly", precheckExit = 0) {
  const dir = mkdtempSync(join(tmpdir(), "pick-"));
  const claudeLog = join(dir, "claude.args");
  const curlLog = join(dir, "curl.args");
  const checkLog = join(dir, "check.args");
  const fake = (name, log, exit, extra = "") => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\nfor a in "$@"; do printf '[%s]\\n' "$a" >> "${log}"; done\n${extra}exit ${exit}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const json = JSON.stringify({ subtype: "success", is_error: false, num_turns: 7, result: RESULT_TEXT });
  fake("claude", claudeLog, claudeExit, `echo '${json}'\n`);
  fake("curl", curlLog, 0);
  const check = fake("check", checkLog, checkExit);
  const precheck = fake("precheck", join(dir, "precheck.args"), precheckExit, `echo ${outcome}\n`);
  const r = spawnSync("sh", [script], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      PICK_MODEL: "sonnet",
      PICK_DATE: "2026-12-22 03:00 UTC", // Monday evening in Chicago, already Tuesday in UTC
      PICK_CHECK: check,
      PICK_PRECHECK: precheck,
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
      ANYTYPE_API_KEY: KEY,
      KUMA_PUSH_URL: "http://kuma.invalid/api/push/tok",
    },
    encoding: "utf8",
  });
  const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return { r, claude: read(claudeLog), curl: read(curlLog), check: read(checkLog) };
}

test("sh -n pick.sh passes", () => {
  const r = spawnSync("sh", ["-n", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("claude gets exactly the flags, with --tools as an empty argument", () => {
  const { claude } = run(0);
  const args = claude.trim().split("\n");
  assert.equal(args[0], "[-p]");
  assert.deepEqual(args.slice(2), [
    "[--tools]", "[]", "[--strict-mcp-config]", "[--mcp-config]", "[/pick/mcp.json]",
    "[--allowedTools]", "[mcp__anytype]", "[--append-system-prompt-file]", "[/pick/SKILL.md]",
    "[--model]", "[sonnet]", "[--output-format]", "[json]",
  ]);
});

test("the prompt holds the weekday and the date", () => {
  const { claude } = run(0);
  const prompt = claude.trim().split("\n")[1];
  assert.equal(prompt,
    "[Do the week's first pick for Monday 2026-12-21 in America/Chicago. Follow the roadmap-coach instructions.]");
});

test("on refill the prompt asks for the next 10, with the same date", () => {
  const { claude } = run(0, 0, "refill");
  assert.equal(claude.trim().split("\n")[1],
    "[This week is all done: pull the next 10 for Monday 2026-12-21 in America/Chicago. Follow the roadmap-coach instructions.]");
});

test("on skip Claude and the note check do not run, and Uptime Kuma is told", () => {
  const { r, claude, check, curl } = run(0, 0, "skip");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /nothing to pick/);
  assert.equal(claude, "");
  assert.equal(check, "");
  assert.match(curl, /kuma\.invalid/);
});

test("a failed or unreadable pre-check is a failed run: no Claude, no push", () => {
  for (const [outcome, exit] of [["error", 1], ["weekly", 1], ["nonsense", 0]]) {
    const { r, claude, curl } = run(0, 0, outcome, exit);
    assert.notEqual(r.status, 0);
    assert.equal(claude, "");
    assert.equal(curl, "");
  }
});

test("the checker gets the same date as the prompt", () => {
  const { check } = run(0);
  assert.equal(check.trim(), "[2026-12-21]");
});

test("claude exit 0 and the checker passes: curl runs", () => {
  const { r, curl } = run(0, 0);
  assert.equal(r.status, 0);
  assert.match(curl, /\[http:\/\/kuma\.invalid\/api\/push\/tok\]/);
});

test("claude exit 0 but the checker fails: no push, and the script fails", () => {
  const { r, curl } = run(0, 1);
  assert.notEqual(r.status, 0);
  assert.equal(curl, "");
});

test("claude exit 1: no checker, no push, and the script fails", () => {
  const { r, curl, check } = run(1);
  assert.notEqual(r.status, 0);
  assert.equal(curl, "");
  assert.equal(check, "");
});

test("only the safe fields of Claude's answer are printed", () => {
  const { r } = run(0);
  assert.match(r.stdout, /claude: subtype=success is_error=false num_turns=7/);
  assert.ok(!r.stdout.includes(RESULT_TEXT));
  assert.ok(!r.stderr.includes(RESULT_TEXT));
});

test("no output or recorded argument contains the token or the key", () => {
  for (const [code, chk] of [[0, 0], [0, 1], [1, 0]]) {
    const { r, claude, curl, check } = run(code, chk);
    for (const text of [r.stdout, r.stderr, claude, curl, check]) {
      assert.ok(!text.includes(TOKEN));
      assert.ok(!text.includes(KEY));
    }
  }
});

test("mcp.json keeps the Claude token and the Kuma URL away from the MCP server", () => {
  const s = JSON.parse(readFileSync(mcpFile, "utf8")).mcpServers.anytype;
  assert.equal(s.command, "env");
  assert.deepEqual(s.args, ["-u", "CLAUDE_CODE_OAUTH_TOKEN", "-u", "KUMA_PUSH_URL",
    "npx", "-y", "@anyproto/anytype-mcp@2.0.3"]);
  assert.ok(s.env.OPENAPI_MCP_HEADERS.includes("${ANYTYPE_API_KEY}"));
});

// A small fake Anytype. `searches` is a list of answers for the successive searches: an array of
// pages, or a number for an error status. The last one repeats.
async function fakeAnytype({ searches = [[]], spaces = [{ id: "s1", name: "Roadmap" }], spaceStatus = 200 } = {}) {
  const seen = [];
  let nSearch = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization,
        ver: req.headers["anytype-version"], body });
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/v1/spaces?")) {
        res.statusCode = spaceStatus;
        res.end(JSON.stringify({ data: spaces, pagination: { has_more: false } }));
        return;
      }
      const a = searches[Math.min(nSearch++, searches.length - 1)];
      res.statusCode = typeof a === "number" ? a : 200;
      res.end(JSON.stringify({ data: typeof a === "number" ? [] : a, pagination: { has_more: false } }));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, seen, base: `http://127.0.0.1:${server.address().port}`,
    searches: () => seen.filter((s) => s.method === "POST").length };
}

async function check(opts) {
  const fake = await fakeAnytype(opts);
  const child = spawn(process.execPath, [checkScript, "2026-12-21"], {
    env: { ANYTYPE_API_BASE_URL: fake.base, ANYTYPE_API_KEY: KEY, PICK_CHECK_WAIT_MS: "10" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok));
  fake.server.close();
  return { code, out, seen: fake.seen, searches: fake.searches() };
}

const note = (name, archived = false) => ({ name, archived });

test("check.mjs passes when the note exists, with or without a suffix", async () => {
  for (const name of ["Pick note 2026-12-21", "Pick note 2026-12-21 (2)"]) {
    const r = await check({ searches: [[note(name)]] });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.seen.every((s) => s.auth === `Bearer ${KEY}` && s.ver === "2025-11-08"));
    assert.ok(r.seen.filter((s) => s.method === "POST").every((s) => !s.body.includes("types")));
  }
});

test("check.mjs waits out a search that lags: empty twice, then the note", async () => {
  const r = await check({ searches: [[], [], [note("Pick note 2026-12-21")]] });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.searches, 3);
});

test("check.mjs gives up after exactly 4 searches when the note never shows", async () => {
  for (const pages of [[[]], [[note("Pick note 2026-12-21", true)]], [[note("Pick note 2026-12-20")]]]) {
    const r = await check({ searches: pages });
    assert.equal(r.code, 1);
    assert.equal(r.searches, 4);
  }
});

test("check.mjs retries a brief Anytype error but stops at once on a refused key", async () => {
  const a = await check({ searches: [503, 429, [note("Pick note 2026-12-21")]] });
  assert.equal(a.code, 0, a.out);
  for (const status of [401, 403]) {
    const b = await check({ searches: [status] });
    assert.equal(b.code, 1);
    assert.equal(b.searches, 1);
  }
});

test("check.mjs fails with no Roadmap space, and prints no secret", async () => {
  const a = await check({ spaces: [{ id: "x", name: "Other" }] });
  assert.equal(a.code, 1);
  assert.equal(a.searches, 0);
  const b = await check({ spaceStatus: 401 });
  assert.equal(b.code, 1);
  for (const r of [a, b]) {
    assert.ok(!r.out.includes(KEY));
    assert.ok(!r.out.includes("127.0.0.1"));
  }
});

// The CronJob's environment, read from the file, so that the pieces cannot drift apart.
const cron = readFileSync(new URL("../cronjob.yaml", import.meta.url), "utf8");
const cronEnv = [...cron.matchAll(/^ {16}- name: (\w+)[^\n]*\n(?: {18}value: "?([^"\n]*)"?\n)?/gm)]
  .map((m) => ({ name: m[1], value: m[2] }));

test("the CronJob sets ANYTYPE_API_BASE_URL to the address in mcp.json", () => {
  const fromCron = cronEnv.find((e) => e.name === "ANYTYPE_API_BASE_URL");
  assert.ok(fromCron?.value, "ANYTYPE_API_BASE_URL is set in cronjob.yaml");
  const fromMcp = JSON.parse(readFileSync(mcpFile, "utf8")).mcpServers.anytype.env.ANYTYPE_API_BASE_URL;
  assert.equal(fromCron.value, fromMcp);
});

test("pick.sh with the real check.mjs works with only the CronJob's variable names", async () => {
  for (const [searches, expected] of [[[[note("Pick note 2026-12-21")]], 0], [[[]], 1]]) {
    const fake = await fakeAnytype({ searches });
    const dir = mkdtempSync(join(tmpdir(), "pick-"));
    const fakeBin = (name, body) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); };
    fakeBin("claude", `echo '{"subtype":"success","is_error":false,"num_turns":1}'`);
    fakeBin("curl", `echo pushed >> "${join(dir, "curl.log")}"`);
    // Only the names the CronJob sets. Secret-backed ones get a dummy value, the base URL is
    // pointed at the fake, and the first line of the check needs it to be there at all.
    const env = { PATH: `${dir}:${process.env.PATH}`, PICK_DATE: "2026-12-22 03:00 UTC", PICK_CHECK_WAIT_MS: "10" };
    for (const e of cronEnv) env[e.name] = e.value ?? "dummy";
    env.ANYTYPE_API_BASE_URL = cronEnv.some((e) => e.name === "ANYTYPE_API_BASE_URL") ? fake.base : "";
    env.KUMA_PUSH_URL = "http://kuma.invalid/api/push/tok";
    env.HOME = dir;
    fakeBin("precheck", "echo weekly");
    env.PICK_PRECHECK = join(dir, "precheck");
    env.PICK_CHECK = `node ${checkScript}`; // the real check.mjs; only its path differs (/pick does not exist here)
    const child = spawn("sh", [script], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    const status = await new Promise((ok) => child.on("close", ok));
    fake.server.close();
    assert.equal(status, expected, stdout);
    assert.equal(existsSync(join(dir, "curl.log")), expected === 0);
  }
});
