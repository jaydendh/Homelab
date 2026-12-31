import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { callMcp, signIn, start } from "./helpers.js";

const SECRET = "All staff at Blue Heron must keep the purple ledger safe and must not lend it, as AC-2 says.";
const policy = [{ id: "1", kind: "heading", text: "Purple ledger" }, { id: "2", kind: "body", text: SECRET }];

async function connect(options) {
  const s = await start(options);
  const { access_token } = await signIn(s.url);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
  const call = async (name, paragraphs) => client.callTool({ name, arguments: { paragraphs } });
  return { ...s, client, call, access_token, close: async () => (await client.close(), await s.close()) };
}

test("signed in, Claude previews and rewrites a policy, and the log holds none of it", async () => {
  const sent = [];
  const c = await connect({ terms: ["Blue Heron"], humanize: async (t) => (sent.push(t), t.replace("staff", "employees")) });
  try {
    assert.deepEqual((await c.client.listTools()).tools.map((t) => t.name), ["preview", "rewrite"]);
    assert.match(c.client.getInstructions(), /word for word/);
    const seen = JSON.parse((await c.call("preview", policy)).content[0].text);
    assert.equal(sent.length, 0);
    const { items } = JSON.parse((await c.call("rewrite", policy)).content[0].text);
    assert.deepEqual(sent, [seen.items[1].sends]);
    assert.equal(items[1].text, SECRET.replace("staff", "employees"));
    assert.deepEqual(items.map((i) => i.status), ["skipped", "rewritten"]);
    assert.equal(c.logs.length, 1);
    assert.match(c.logs[0], /^rewrite: 1 rewritten, 0 kept, 1 skipped, \d+ ms$/);
  } finally {
    await c.close();
  }
});

test("too many, too long or doubled paragraphs get an answer Claude can act on", async () => {
  const c = await connect();
  try {
    const many = (n, text = "x") => Array.from({ length: n }, (_, i) => ({ id: `${i}`, kind: "body", text }));
    const refused = async (paragraphs, words) => {
      const answer = await c.call("rewrite", paragraphs);
      assert.equal(answer.isError, true);
      assert.match(answer.content[0].text, words);
    };
    await refused(many(21), /at most 20 paragraphs/);
    await refused(many(1, "x".repeat(6001)), /at most 6000 characters/);
    await refused([...many(1), ...many(1)], /its own id/);
  } finally {
    await c.close();
  }
});

test("a huge request, broken JSON and other addresses are refused without details", async () => {
  const s = await start();
  try {
    const { access_token } = await signIn(s.url);
    const huge = await callMcp(s.url, access_token, { x: "x".repeat(1_100_000) });
    assert.equal(huge.status, 413);
    assert.match((await huge.json()).error.message, /fewer paragraphs/);
    const broken = await fetch(`${s.url}/mcp`, { method: "POST", headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" }, body: "{purple" });
    assert.equal(broken.status, 400);
    assert.ok(!(await broken.text()).includes("purple"));
    assert.equal((await fetch(`${s.url}/mcp`, { headers: { authorization: `Bearer ${access_token}` } })).status, 405);
    assert.equal((await fetch(`${s.url}/mcp`)).status, 401);
    assert.equal(await (await fetch(`${s.url}/healthz`)).text(), "ok");
    assert.equal((await fetch(`${s.url}/register`, { method: "POST" })).status, 404);
  } finally {
    await s.close();
  }
});

test("hanging up stops the call", async () => {
  let n = 0;
  const s = await start({ humanize: async (t) => (n++, await new Promise((r) => setTimeout(r, 50)), t) });
  try {
    const { access_token } = await signIn(s.url);
    const paragraphs = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, kind: "body", text: "Staff must keep every key safe and tell the manager about a loss." }));
    const stop = new AbortController();
    const call = fetch(`${s.url}/mcp`, {
      method: "POST", signal: stop.signal,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rewrite", arguments: { paragraphs } } }),
    }).catch(() => {});
    while (!n) await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    await call;
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(n <= 8, `${n} were sent`);
  } finally {
    await s.close();
  }
});
