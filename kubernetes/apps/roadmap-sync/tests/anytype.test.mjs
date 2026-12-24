import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { makeClient, AnytypeError, RATE_LIMITED } from "../app/anytype.mjs";
import { startFakeAnytype, FAKE_KEY } from "./fake-anytype.mjs";

async function setup(t, options) {
  const fake = await startFakeAnytype(options);
  t.after(() => fake.close());
  const client = makeClient({ base: fake.url, key: FAKE_KEY });
  const space = await client.findSpace("Roadmap");
  return { fake, client, space };
}

const keyOf = (fake, name) => [...fake.props.values()].find((p) => p.name === name).key;

const fields = (over = {}) => ({
  name: "Write tests", body: "Notes", "Roadmap ID": "a1", File: "f.md", Heading: "H",
  Place: 3, "Ticked in GitHub": false, Done: false, "Done on": null, ...over,
});

test("ensureSchema creates one type and nine properties, then nothing", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  assert.equal(fake.calls.createType, 1);
  assert.equal(fake.calls.createProperty, 9);
  assert.equal(fake.types.size, 1);
  await client.ensureSchema(space);
  assert.equal(fake.calls.createType, 1);
  assert.equal(fake.calls.createProperty, 9);
  assert.equal(fake.calls.updateType, 0);
  const list = [...fake.props.values()].find((p) => p.name === "List");
  assert.deepEqual(list.tags.map((x) => x.name), ["Today", "This week", "Roadmap"]);
});

test("ensureSchema links properties to an existing type that lacks them", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const type = [...fake.types.values()][0];
  type.properties = [];
  await client.ensureSchema(space);
  assert.equal(fake.calls.updateType, 1);
  assert.equal(fake.calls.createType, 1);
});

test("create, list, update, archive round-trip", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  let tasks = await client.listTasks(space);
  assert.deepEqual([...tasks], [[id, { done: false, archived: false, rmId: "a1", name: "Write tests", list: null, doneOn: null, file: "f.md", place: 3 }]]);
  assert.equal(fake.objects.get(id).markdown, "Notes");

  await client.updateTask(space, id, { Done: true, "Ticked in GitHub": true, "Done on": "2026-12-20", body: "New" });
  tasks = await client.listTasks(space);
  assert.equal(tasks.get(id).done, true);
  assert.equal(fake.objects.get(id).markdown, "New");
  const doneOn = keyOf(fake, "Done on");
  assert.equal(fake.objects.get(id).properties.find((p) => p.key === doneOn).date, "2026-12-20");

  await client.updateTask(space, id, { "Done on": null });
  assert.equal(fake.objects.get(id).properties.some((p) => p.key === doneOn), false);

  await client.archiveTask(space, id);
  assert.deepEqual(await client.getTask(space, id), { exists: true, archived: true, done: true });
  assert.equal((await client.listTasks(space)).get(id).archived, true);
});

test("listTasks returns name, list, doneOn, file and place", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields({ name: "Ship it", File: "work.md", Place: 7 }) });
  await client.updateTask(space, id, { List: "This week", "Done on": "2026-12-20" });
  let t1 = (await client.listTasks(space)).get(id);
  assert.deepEqual([t1.name, t1.list, t1.doneOn, t1.file, t1.place], ["Ship it", "This week", "2026-12-20", "work.md", 7]);
  // The real API gives the select as an option object, and the date as RFC 3339 (only the day is read).
  const o = fake.objects.get(id);
  o.properties.find((p) => p.key === keyOf(fake, "List")).select = { id: "tag1", name: "Today", color: "grey" };
  o.properties.find((p) => p.key === keyOf(fake, "Done on")).date = "2026-12-20T23:30:00Z";
  t1 = (await client.listTasks(space)).get(id);
  assert.deepEqual([t1.list, t1.doneOn], ["Today", "2026-12-20"]);
});

test("create sends the Markdown as body and update as markdown", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  await client.updateTask(space, id, { body: "x" });
  const post = fake.requests.find((r) => r.method === "POST" && r.path.endsWith("/objects"));
  const patch = fake.requests.find((r) => r.method === "PATCH");
  assert.equal(post.body.body, "Notes");
  assert.equal(post.body.type_key, "roadmap_task");
  assert.equal(patch.body.markdown, "x");
  assert.equal("body" in patch.body, false);
});

test("listTasks reads every page", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  for (let i = 0; i < 130; i++) await client.createTask(space, { id: `r${i}`, fields: fields({ "Roadmap ID": `r${i}` }) });
  assert.equal((await client.listTasks(space)).size, 130);
});

test("getTask on a deleted object says exists: false", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  fake.objects.delete(id);
  assert.deepEqual(await client.getTask(space, id), { exists: false, archived: false, done: false });
});

test("failCreateAfter makes later creates fail with API", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  fake.failCreateAfter(1);
  await client.createTask(space, { id: "a1", fields: fields() });
  await assert.rejects(client.createTask(space, { id: "a2", fields: fields() }),
    (e) => e instanceof AnytypeError && e.reason === AnytypeError.API);
});

test("status page: absent, then written, then read", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  assert.deepEqual(await client.readStatus(space), { objectId: null, allow: false });
  await client.writeStatus(space, "Last run fine", true);
  const s = await client.readStatus(space);
  assert.equal(s.allow, true);
  assert.equal(fake.objects.get(s.objectId).markdown, "Last run fine");
  await client.writeStatus(space, "Second", false);
  assert.deepEqual(await client.readStatus(space), { objectId: s.objectId, allow: false });
  assert.equal(fake.objects.size, 1);
});

test("status page: a known id is used without search, and a lost page is made again", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.writeStatus(space, "One", false);
  assert.equal(fake.objects.get(id).markdown, "One");
  const before = fake.requests.length;
  assert.equal(await client.writeStatus(space, "Two", true, id), id);
  assert.equal(fake.requests.slice(before).some((r) => r.path.endsWith("/search")), false);
  assert.equal(fake.objects.get(id).markdown, "Two");
  fake.objects.delete(id);
  const again = await client.writeStatus(space, "Three", false, id);
  assert.notEqual(again, id);
  assert.equal(fake.objects.get(again).markdown, "Three");
});

test("findSpace fails with NO_SPACE", async (t) => {
  const { client } = await setup(t);
  await assert.rejects(client.findSpace("Other"), (e) => e.reason === AnytypeError.NO_SPACE);
});

test("a wrong key gives KEY_REFUSED and the key is in no message", async (t) => {
  const fake = await startFakeAnytype();
  t.after(() => fake.close());
  const secret = "sk-test-secret-123";
  const client = makeClient({ base: fake.url, key: secret });
  await assert.rejects(client.findSpace("Roadmap"), (e) => {
    assert.equal(e.reason, AnytypeError.KEY_REFUSED);
    assert.ok(!e.message.includes(secret) && !String(e.stack).includes(secret));
    return true;
  });
});

test("a refused connection gives CANT_REACH", async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  const secret = "sk-test-secret-123";
  const client = makeClient({ base: `http://127.0.0.1:${port}`, key: secret });
  await assert.rejects(client.findSpace("Roadmap"), (e) => {
    assert.equal(e.reason, AnytypeError.CANT_REACH);
    assert.ok(!e.message.includes(secret) && !e.message.includes(String(port)));
    return true;
  });
});

test("every request carries both headers", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  await client.createTask(space, { id: "a1", fields: fields() });
  await client.listTasks(space);
  assert.ok(fake.requests.length > 5);
  for (const r of fake.requests) {
    assert.equal(r.headers.authorization, `Bearer ${FAKE_KEY}`);
    assert.equal(r.headers["anytype-version"], "2025-11-08");
  }
});

test("listTasks reads Roadmap ID through whatever key the server chose", async (t) => {
  const { fake, client, space } = await setup(t, { opaqueKeys: true });
  fake.props.set("6a1b2c3d", { object: "property", id: "p-pre", key: "6a1b2c3d", name: "Roadmap ID", format: "text" });
  await client.ensureSchema(space);
  assert.equal(fake.calls.createProperty, 8);
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  assert.equal((await client.listTasks(space)).get(id).rmId, "a1");
});

test("a create leaves out Done on when it is null; an update clears it", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields({ "Done on": null }) });
  const post = fake.requests.find((r) => r.method === "POST" && r.path.endsWith("/objects"));
  assert.equal(post.body.properties.some((p) => "date" in p), false);
  await client.updateTask(space, id, { "Done on": null });
  const patch = fake.requests.find((r) => r.method === "PATCH");
  assert.deepEqual(patch.body.properties, [{ key: keyOf(fake, "Done on"), date: null }]);
});

test("getTask: 404 and 410 mean gone; unreachable and 500 are errors, never exists:false", async (t) => {
  for (const goneStatus of [404, 410]) {
    const { client, space } = await setup(t, { goneStatus });
    assert.equal((await client.getTask(space, "nope")).exists, false);
  }
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  fake.failGets(500);
  await assert.rejects(client.getTask(space, id), (e) => e.reason === AnytypeError.API);
  const dead = makeClient({ base: "http://127.0.0.1:1", key: FAKE_KEY });
  await assert.rejects(dead.getTask(space, id), (e) => e.reason === AnytypeError.CANT_REACH);
});

test("ensureSchema keeps a property the owner linked by hand", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  fake.props.set("mine", { object: "property", id: "p-mine", key: "mine", name: "Mine", format: "text" });
  const type = [...fake.types.values()][0];
  type.properties = [fake.props.get("mine")]; // owner's link, ours missing
  await client.ensureSchema(space);
  assert.equal(fake.calls.updateType, 1);
  assert.ok(type.properties.some((p) => p.key === "mine"));
  assert.ok(type.properties.some((p) => p.name === "Roadmap ID"));
});

test("a 429 is waited out and retried, honouring Retry-After", async (t) => {
  const fake = await startFakeAnytype();
  t.after(() => fake.close());
  const waits = [];
  const client = makeClient({ base: fake.url, key: FAKE_KEY, sleep: async (ms) => { waits.push(ms); fake.limitWrites(Infinity); } });
  const space = await client.findSpace("Roadmap");
  await client.ensureSchema(space);
  fake.limitWrites(0, { retryAfterSeconds: 2 });
  const id = await client.createTask(space, { id: "a1", fields: fields() });
  assert.ok(id);
  assert.deepEqual(waits, [2000]);
  fake.limitWrites(0);
  waits.length = 0;
  await client.createTask(space, { id: "a2", fields: fields({ "Roadmap ID": "a2" }) });
  assert.deepEqual(waits, [1500]);
});

test("a persistent 429 gives RATE_LIMITED after a bounded number of tries, and never leaks the key", async (t) => {
  const fake = await startFakeAnytype();
  t.after(() => fake.close());
  let waits = 0;
  const client = makeClient({ base: fake.url, key: FAKE_KEY, sleep: async () => { waits++; } });
  const space = await client.findSpace("Roadmap");
  await client.ensureSchema(space);
  fake.limitWrites(0);
  await assert.rejects(client.createTask(space, { id: "a1", fields: fields() }), (e) => {
    assert.equal(e.reason, RATE_LIMITED);
    assert.equal(RATE_LIMITED, "Anytype asked to slow down");
    assert.ok(!e.message.includes(FAKE_KEY) && !String(e.stack).includes(FAKE_KEY));
    return true;
  });
  assert.ok(waits >= 1 && waits <= 10);
  assert.equal(fake.objects.size, 0);
});

test("status page: a page in the Bin is replaced, and the new id is returned", async (t) => {
  const { fake, client, space } = await setup(t);
  await client.ensureSchema(space);
  const id = await client.writeStatus(space, "One", false);
  fake.objects.get(id).archived = true;
  const again = await client.writeStatus(space, "Two", true, id);
  assert.notEqual(again, id);
  assert.equal(fake.objects.get(again).markdown, "Two");
  assert.equal((await client.readStatus(space)).objectId, again);
  assert.equal((await client.readStatus(space)).allow, true);
});
