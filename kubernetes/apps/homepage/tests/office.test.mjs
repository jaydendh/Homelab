// The office without a browser: floors, ways, people. Run: node --test 'kubernetes/apps/homepage/tests/*.test.mjs'
import assert from "node:assert/strict";
import test from "node:test";
import { Crowd, doingWord, placeWord, stateWord } from "../page/crowd.js";
import { Building, FLOOR, LEFT, RIGHT, slide } from "../page/plan.js";
import { CHOICES, COLORS, Wardrobe, defaultLook } from "../page/looks.js";

const seeded = (n) => () => ((n = (n * 16807) % 2147483647) - 1) / 2147483646;
const agent = (key, state = "break", more = {}) => ({ key, title: key, state, doing: "", task: "", with: null, steps: [], ...more });
const many = (n, state) => Array.from({ length: n }, (_, i) => agent(`mac/a${i}`, state ?? ["break", "working", "quiet"][i % 3]));

// Runs the office and checks on every step that everybody is somewhere they can be.
function run(crowd, seconds, look = () => {}) {
  const moving = new Map();
  let longest = 0;
  for (let t = 0; t < seconds; t += 0.05) {
    crowd.step(0.05);
    for (const p of crowd.people) {
      assert.ok(Number.isFinite(p.x + p.y + p.z), `${p.key} is nowhere`);
      assert.ok(p.x > LEFT + 0.1 && p.x < RIGHT - 0.05 && p.z > 0.1 && p.z < 5.35, `${p.key} is outside: ${p.x} ${p.z}`);
      const level = Math.abs(p.y / FLOOR - Math.round(p.y / FLOOR)) < 0.01;
      const stairs = p.x > 8.4 && p.x < 11.95 && p.z < 3, cab = p.x > 6.3 && p.x < 8.3 && p.z < 3;
      assert.ok(level || stairs || cab, `${p.key} is in the air`);
      if (level) assert.ok(crowd.plan.solid(Math.round(p.y / FLOOR), p.x, p.z), `${p.key} walks off a platform: floor ${Math.round(p.y / FLOOR)}, ${p.x} ${p.z}`);
      if (p.ride === "on") assert.ok(Math.abs(p.y - crowd.lift.y) < 0.2, `${p.key} left the elevator`);
      moving.set(p, p.moving ? (moving.get(p) ?? 0) + 0.05 : 0);
      longest = Math.max(longest, moving.get(p));
    }
    look(t);
  }
  return longest;
}

test("every office and shared place can be reached, for 0 to 40 agents", () => {
  for (const n of [0, 1, 2, 3, 6, 7, 26, 40]) {
    const b = new Building();
    b.draft(n);
    assert.ok(b.off.length >= Math.max(n, 1), `${n} agents, ${b.off.length} offices`);
    const goals = [...b.off.keys()].map((i) => b.desk(i)).concat(Object.values(b.spots).flat());
    for (const g of goals) for (const by of ["lift", "stairs"]) {
      const way = b.trip({ x: 9.2, y: 0, z: 5, id: 0 }, g, by), last = way.at(-1);
      assert.deepEqual([last.x, last.y, last.z], [g.x, g.f * FLOOR, g.z]);
      const flat = way.at(-2);
      assert.ok(Math.hypot(flat.x - (g.ax ?? g.x), flat.z - (g.az ?? g.z)) < 0.9, `no way to ${JSON.stringify(g)}`);
    }
  }
});

test("the platforms of odd floors hang further out, and only the bridges lead to them", () => {
  const b = new Building();
  b.draft(8);
  assert.deepEqual([slide(2, 3), Math.round(slide(3, 3) * 10) / 10, slide(3, 9), slide(3, 15)], [3, -1.4, 9, 19.4]);
  assert.deepEqual([b.solid(3, 4, 2), b.solid(3, 4, 4.6), b.solid(3, 0, 2), b.solid(2, 4, 2), b.solid(2, -1, 4.6), b.solid(0, -3, 2)], [false, true, true, true, false, true]);
  for (const f of [1, 3]) for (const by of ["lift", "stairs"]) {
    const way = b.trip({ x: 9.2, y: 0, z: 5, id: 0 }, { f, x: slide(f, 1), z: 4.6, face: 0 }, by);
    assert.ok(way.filter((p) => !p.s && p.lift == null).every((p) => b.solid(Math.round(p.y / FLOOR), p.x, p.z)));
  }
});

test("nobody gets stuck or lost: 6, 12 and 40 agents", () => {
  for (const [n, minutes] of [[6, 20], [12, 15], [40, 8]]) {
    const c = new Crowd({ random: seeded(n + 1) });
    c.sync(many(n));
    const longest = run(c, minutes * 60);
    assert.ok(longest < 240, `${n} agents: somebody walked for ${longest.toFixed(0)} s`);
    assert.ok(c.people.some((p) => p.kind !== "desk"), "everybody just sits there");
  }
});

test("34 agents arrive at once, and some leave again on the stairs and in the elevator", () => {
  const c = new Crowd({ random: seeded(5) });
  c.sync(many(6));
  run(c, 20);
  const { came, grew } = c.sync(many(40));
  assert.equal(came.length, 34);
  assert.ok(grew);
  run(c, 48);
  const gone = c.people.filter((p) => p.ride || p.path[0]?.s).map((p) => p.key);
  assert.ok(gone.length > 2);
  c.sync(many(40).filter((a) => !gone.includes(a.key)));
  assert.equal(c.people.length, 40 - gone.length);
  run(c, 480);
  assert.ok(c.lift.riders.every((r) => !r || c.people.includes(r)));
  assert.equal(new Set(c.people.map((p) => p.office)).size, c.people.length);
  const free = Math.min(...[...Array(40).keys()].filter((i) => !c.people.some((p) => p.office === i)));
  c.sync([...many(40).filter((a) => !gone.includes(a.key)), agent("mac/new")]);
  assert.equal(c.people.at(-1).office, free, "a newcomer gets the first empty office");
  assert.equal(c.plan.floors, 13);
});

test("somebody who waits for Jayden goes to the desk and stays there", () => {
  const c = new Crowd({ random: seeded(3) });
  c.sync(many(6, "break"));
  run(c, 60);
  c.sync(many(6, "break").map((a, i) => (i === 2 ? { ...a, state: "waiting" } : a)));
  run(c, 120);
  const p = c.people[2], home = c.plan.desk(2);
  run(c, 300, () => assert.deepEqual([p.kind, p.x, p.moving], ["wait", home.x, false]));
  assert.equal(stateWord(p), "Waiting for you");
  c.sync(many(6, "break"));
  run(c, 200);
  assert.notEqual(p.kind, "wait");
});

test("working alone means: at the own desk, the whole time", () => {
  const c = new Crowd({ random: seeded(4) });
  c.sync(many(6, "working"));
  run(c, 900, () => c.people.forEach((p, i) => assert.deepEqual([p.kind, p.x, p.moving], ["desk", c.plan.desk(i).x, false])));
  assert.equal(placeWord(c.people[0]), "At the laptop in the office");
});

test("a helper and its caller take their laptops to the meeting room, and stay as long as they work together", () => {
  const c = new Crowd({ random: seeded(9) });
  const team = (more) => [agent("homelab/claude", "working"), agent("homelab/scout", "break"), agent("homelab/tutor", "break")].map((a) => ({ ...a, ...more[a.key] }));
  c.sync(team({}));
  run(c, 5);
  const calls = team({ "homelab/scout": { state: "working", with: "homelab/claude", task: "Find the share's path" } });
  const [claude, scout] = c.people, said = [];
  c.sync(calls);
  run(c, 90, () => {
    c.sync(calls); // the same news again changes nothing
    for (const p of c.people) if (p.say && said.at(-1) !== `${p.key}: ${p.say}`) said.push(`${p.key}: ${p.say}`);
    for (const p of [claude, scout]) if (p.moving && p.kind === "meet") assert.ok(p.bag, "somebody forgot the laptop");
  });
  assert.deepEqual(said, ["homelab/claude: Can you take this? Find the share's path", "homelab/scout: On it.", "homelab/claude: Good. I'll keep going here."]);
  run(c, 600, () => assert.deepEqual([claude, scout].map((p) => [p.kind, p.moving, p.bag]), [["meet", false, false], ["meet", false, false]]));
  assert.ok(Math.abs(claude.x - scout.x) < 1, "they sit side by side");
  assert.equal(stateWord(scout), "Working together");
  c.sync(team({}));
  run(c, 4);
  assert.equal(claude.kind, "meet", "a short pause does not send them away");
  let bags = 0;
  run(c, 90, () => { bags += claude.bag; });
  assert.ok(bags > 0);
  assert.deepEqual([claude.kind, claude.moving, claude.bag], ["desk", false, false]);
  assert.notEqual(scout.kind, "meet");
});

test("a team bigger than the table, two teams, and a helper who leaves", () => {
  const c = new Crowd({ random: seeded(11) });
  const helpers = (boss, n) => Array.from({ length: n }, (_, i) => agent(`${boss}-h${i}`, "working", { with: boss, task: "x" }));
  const big = [agent("m/a", "working"), ...helpers("m/a", 8), agent("n/b", "working"), ...helpers("n/b", 1)];
  c.sync(big);
  run(c, 200);
  const at = () => c.people.filter((p) => p.kind === "meet").map((p) => p.key);
  assert.deepEqual(at(), ["m/a", "m/a-h0", "m/a-h1", "m/a-h2", "m/a-h3", "m/a-h4"], "six seats, the others work at their desks");
  assert.equal(new Set(c.people.filter((p) => p.kind === "meet").map((p) => p.goal)).size, 6);
  c.sync([big[0], big[9], big[10]]);
  run(c, 200);
  assert.deepEqual(at(), ["n/b", "n/b-h0"], "the next team gets the room");
  c.sync([big[0], big[9]]);
  run(c, 60);
  assert.deepEqual(at(), []);
});

test("somebody at the table who needs Jayden goes to the desk with a hand up, and the other one goes back too", () => {
  const c = new Crowd({ random: seeded(12) });
  const news = (state) => [agent("m/a", state), agent("m/b", "working", { with: "m/a" })];
  c.sync(news("working"));
  run(c, 60);
  assert.deepEqual(c.people.map((p) => p.kind), ["meet", "meet"]);
  c.sync(news("waiting"));
  run(c, 90);
  assert.deepEqual(c.people.map((p) => [p.kind, p.moving]), [["wait", false], ["desk", false]]);
  c.sync(news("working"));
  run(c, 90);
  assert.deepEqual(c.people.map((p) => p.kind), ["meet", "meet"]);
});

test("with reduced motion people are just where they belong", () => {
  const c = new Crowd({ calm: true, random: seeded(2) });
  c.sync(many(6, "break"));
  c.sync([...many(6, "working"), agent("m/x", "waiting")]);
  assert.ok(c.people.every((p) => !p.moving && p.x === c.plan.desk(p.office).x));
  assert.equal(c.people[6].kind, "wait");
  c.sync([...many(6, "working"), agent("m/x", "working", { with: "mac/a0" })]);
  assert.deepEqual([c.people[0].kind, c.people[6].kind, c.people[1].kind], ["meet", "meet", "desk"]);
});

test("words", () => {
  const c = new Crowd();
  c.sync([agent("m/a", "quiet"), agent("m/b", "working", { doing: "Editing x" })]);
  assert.deepEqual(c.people.map((p) => [stateWord(p), doingWord(p), placeWord(p)]), [["No news", "No news from this agent", "In the office"], ["Working", "Editing x", "At the laptop in the office"]]);
});

test("a default look is valid and the same everywhere", () => {
  for (const key of ["homelab/claude", "mac/a", "mac/b", "x/ü"]) {
    const look = defaultLook(key, "A very long name for somebody");
    assert.deepEqual(look, defaultLook(key, "A very long name for somebody"));
    assert.ok(look.name.length <= 18);
    for (const [k, o] of Object.entries(CHOICES)) assert.ok(o.includes(look[k]), `${key} ${k}`);
    for (const k of Object.keys(COLORS)) assert.match(look[k], /^#[0-9a-f]{6}$/);
  }
  assert.notDeepEqual(defaultLook("mac/a", "x"), defaultLook("mac/b", "x"));
});

test("looks: the newest wins, and a restarted program gets them back", () => {
  const box = {}, store = { getItem: (k) => box[k] ?? null, setItem: (k, v) => { box[k] = v; } }, sent = [];
  const w = new Wardrobe(store, (c) => sent.push(c)), look = { ...defaultLook("m/a", "A"), name: "Zed" };
  w.set("m/a", look, 100);
  assert.equal(new Wardrobe(store, () => {}).get("m/a", "A").name, "Zed");
  assert.deepEqual(w.merge({ "m/a": { look: null, at: 50 } }), []);
  assert.deepEqual(sent, [{ key: "m/a", look, at: 100 }]);
  assert.deepEqual(w.merge({ "m/a": { look: null, at: 150 } }), ["m/a"]);
  assert.equal(w.get("m/a", "A").name, "A");
  assert.equal(sent.length, 1);
  box["office-looks-2"] = '{"m/a":{"at":1,"look":{"name":"<b>"}},"m/b":5}';
  assert.deepEqual(new Wardrobe(store, () => {}).saved, {});
});
