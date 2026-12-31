import { test } from "node:test";
import assert from "node:assert/strict";
import { humanize } from "../src/humanize.js";

const answer = (status, body) => new Response(JSON.stringify(body ?? {}), { status });
const good = () => answer(200, { result: [{ text: "Better text." }] });

function setup(...answers) {
  const calls = [];
  const waits = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, waits, options: { apiKey: "test-key", fetch, sleep: async (ms) => void waits.push(ms) } };
}

test("sends the text with the key and returns the rewrite", async () => {
  const { calls, options } = setup(good());
  assert.equal(await humanize("Some text.", options), "Better text.");
  assert.equal(calls[0].url, "https://api.humanizeai.pro/v1/humanize");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].redirect, "error");
  assert.equal(calls[0].headers.Authorization, "Bearer test-key");
  assert.deepEqual(JSON.parse(calls[0].body), { text: "Some text.", style: "formal", mode: "quality" });
});

test("tries again after 2 and 8 seconds when the site is busy", async () => {
  const { waits, options } = setup(answer(429), answer(503), good());
  assert.equal(await humanize("Some text.", options), "Better text.");
  assert.deepEqual(waits, [2000, 8000]);
});

test("gives up after three tries, without stopping the other paragraphs", async () => {
  const { calls, options } = setup(answer(500), answer(500), answer(500), good());
  await assert.rejects(humanize("Some text.", options), (e) => e.stop === false && /500/.test(e.message));
  assert.equal(calls.length, 3);
});

for (const [status, words] of [[401, /token/], [402, /words/], [403, /refused/]]) {
  test(`${status} stops everything with a clear reason`, async () => {
    const { calls, options } = setup(answer(status, { message: "Some text. test-key" }));
    await assert.rejects(humanize("Some text.", options), (e) => {
      assert.equal(e.stop, true);
      assert.match(e.message, words);
      assert.ok(!e.message.includes("Some text") && !e.message.includes("test-key"));
      return true;
    });
    assert.equal(calls.length, 1);
  });
}

test("an answer in another shape is an error", async () => {
  await assert.rejects(humanize("Some text.", setup(answer(200, { text: "x" })).options), /understand/);
  await assert.rejects(humanize("Some text.", setup(new Response("<html>")).options), /understand/);
});

test("a network error never shows its details", async () => {
  const lost = () => new Error("connect to test-key failed");
  await assert.rejects(humanize("Some text.", setup(lost(), lost(), lost()).options), (e) => !e.message.includes("test-key"));
});

test("a slow answer isn't asked for again, because it may already count", async () => {
  let n = 0;
  const fetch = (_url, { signal }) => (n++, new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const awake = setTimeout(() => {}, 5000); // the limit alone doesn't keep Node.js running
  await assert.rejects(humanize("Some text.", { apiKey: "k", fetch, sleep: async () => {}, oneTry: 20 }), /too long/);
  clearTimeout(awake);
  assert.equal(n, 1);
});
