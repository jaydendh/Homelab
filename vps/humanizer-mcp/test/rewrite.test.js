import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/humanize.js";
import { preview, rewrite } from "../src/rewrite.js";

const body = (id, text) => ({ id, kind: "body", text });
const policy = [
  { id: "h", kind: "heading", text: "Access control and how the company looks after its keys" },
  body("a", "All staff at Blue Heron must keep their access keys safe and must not share them, as AC-2 says."),
  { id: "t", kind: "table", text: "Every key must be changed by the owner after a loss is found" },
  { id: "l", kind: "list", text: "Managers should review the list of people with access quarterly and record what they changed." },
  body("s", "This is short."),
];
const terms = ["Blue Heron"];
const swap = async (text) => text.replace("staff", "employees").replace("record", "write down");
const by = (items) => Object.fromEntries(items.map((i) => [i.id, i]));

test("rewrites body and list text, and puts the locked values back", async () => {
  const items = by(await rewrite(policy, terms, swap));
  assert.deepEqual(items.a, {
    id: "a", status: "rewritten", reason: null,
    text: "All employees at Blue Heron must keep their access keys safe and must not share them, as AC-2 says.",
  });
  assert.equal(items.l.status, "rewritten");
  for (const [id, n] of [["h", 0], ["t", 2], ["s", 4]]) {
    assert.equal(items[id].status, "skipped");
    assert.equal(items[id].text, policy[n].text);
  }
});

test("headings, tables, short text and private terms never leave", async () => {
  const sent = [];
  await rewrite(policy, terms, async (t) => (sent.push(t), t));
  assert.equal(sent.length, 2);
  assert.ok(!sent.join().includes("Blue Heron") && !sent.join().includes("AC-2") && !sent.join().includes("Every key"));
});

test("preview shows exactly what rewrite sends", async () => {
  const sent = [];
  await rewrite(policy, terms, async (t) => (sent.push(t), t));
  const { items, words } = preview(policy, terms);
  assert.deepEqual(items.filter((i) => i.sends).map((i) => i.sends).sort(), sent.sort());
  assert.equal(words, sent.join(" ").split(/\s+/).length);
  assert.match(by(items).h.reason, /heading/);
});

test("a rewrite that changes a rule keeps the original exactly, with the reason", async () => {
  const original = "  Staff must\u00a0keep every key safe and tell the manager about a loss.\n";
  const [item] = await rewrite([body("x", original)], [], async (t) => t.replace("must", "should"));
  assert.equal(item.status, "kept");
  assert.equal(item.text, original);
  assert.match(item.reason, /requirement/);
});

test("a paragraph the site split in two comes back as one", async () => {
  const [item] = await rewrite([body("x", "Staff must keep every key safe. They tell the manager about a loss.")], [], async (t) => t.replace(". ", ".\n\n"));
  assert.equal(item.text, "Staff must keep every key safe. They tell the manager about a loss.");
});

test("text with its own [[1]] is skipped", async () => {
  const [item] = await rewrite([body("x", "Staff must keep every key safe, see [[1]] for more of it.")], [], swap);
  assert.equal(item.status, "skipped");
  assert.match(item.reason, /placeholder/);
});

const many = Array.from({ length: 6 }, (_, i) => body(`p${i}`, "Staff must keep every key safe and tell the manager about a loss."));

test("running out of words keeps what is done and stops asking", async () => {
  let n = 0;
  const items = await rewrite(many, [], async (t) => {
    if (++n > 2) throw new ApiError("the plan has no words left", true);
    return t;
  }, { atOnce: 1 });
  assert.deepEqual(items.map((i) => i.status), ["rewritten", "rewritten", "kept", "kept", "kept", "kept"]);
  assert.match(items[5].reason, /not sent.*no words left/);
  assert.equal(n, 3);
});

test("never more than four at a time", async () => {
  let now = 0, most = 0;
  await rewrite(many, [], async (t) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    return t;
  });
  assert.equal(most, 4);
});

test("a site that never answers ends as kept, inside the time limit", async () => {
  const start = Date.now();
  const items = await rewrite(many, [], () => new Promise(() => {}), { timeLimit: 50 });
  assert.ok(Date.now() - start < 1000);
  assert.ok(items.every((i) => i.status === "kept" && /time/.test(i.reason)));
});

test("an unexpected error doesn't show its text", async () => {
  const [item] = await rewrite(many.slice(0, 1), [], async () => { throw new Error("secret detail"); });
  assert.equal(item.status, "kept");
  assert.ok(!item.reason.includes("secret"));
});

test("a line break or a tab inside a paragraph is not lost", async () => {
  for (const gap of ["\n", "\t", "\u2028"]) {
    const text = `At the end of the day you must do this:${gap}lock the screen and close the door.`;
    const [item] = await rewrite([body("x", text)], [], swap);
    assert.deepEqual([item.status, item.text], ["skipped", text]);
  }
});

test("nothing more is sent after Claude hangs up", async () => {
  const hangUp = new AbortController();
  let n = 0;
  const items = await rewrite(many, [], async (t) => (++n === 2 && hangUp.abort(), t), { atOnce: 1, signal: hangUp.signal });
  assert.equal(n, 2);
  assert.equal(items.at(-1).status, "kept");
});
