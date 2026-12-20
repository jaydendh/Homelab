// Tests for app/static/space.js: from the flat floor plan to places in the 3D building (metres).
import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from '../app/static/scene.js';
import { U, DEEP, STRIP, DROP, columns, rowsOf, terrace, terraces, corner, place, heading, sits, loungeStyles, bestColumns } from '../app/static/space.js';

const person = (o) => ({
  id: 's1', machine: 'pc', role: 'claude', project: 'x', state: 'thinking', tool: '', detail: '', task: '',
  parent: null, since: 0, last: null, steps: [], ...o,
});
const team = (...names) => names.map((name) => ({ name, about: '', color: '', hat: '' }));
const HALL = 22, ROOM = 68, WALK = 28, BAR = 13;

// A building with three rows or more on the first floor and a second floor under it.
const building = (cols = 3, agents = 12) => plan({
  people: [person({ id: 's1' }), person({ id: 'hl', machine: 'homelab' })],
  teams: { pc: team(...Array.from({ length: agents }, (_, i) => 'agent' + i)), homelab: team('scout') },
}, HALL + 66 * cols);
const near = (a, b, label, eps = 0.011) => assert.ok(Math.abs(a - b) < eps, `${label}: ${a} is not ${b}`);

test('space: each kind of spot lies inside its own room, whatever the number of columns', () => {
  for (const cols of [2, 3, 5, 9]) {
    const p = building(cols, cols * 3), kinds = new Set();
    for (const room of p.rooms) {
      const c = corner(p, room);
      for (const spot of room.spots) {
        kinds.add(room.kind);
        const at = place(p, spot.x, spot.y), label = `${cols} columns, ${room.kind} ${room.id}`;
        assert.ok(at.x >= c.x - 0.01 && at.x <= c.x + room.width * U + 0.01, `${label}: x ${at.x} in ${c.x}..${c.x + room.width * U}`);
        near(at.y, c.y, label + ' y');
        assert.ok(at.z >= c.z - 0.01 && at.z <= c.z + DEEP + 0.01, `${label}: z ${at.z} in ${c.z}..${c.z + DEEP}`);
      }
    }
    for (const kind of ['office', 'files', 'meeting', 'coffee', 'you', 'servers']) assert.ok(kinds.has(kind), `${cols} columns have a ${kind}`);
  }
});

test('space: lounges exist, and their spots lie inside them', () => {
  const p = plan({ people: [person({})], teams: { pc: team('a', 'b', 'c') } }, HALL + 66 * 4);
  const lounges = p.rooms.filter((r) => r.kind === 'lounge');
  assert.ok(lounges.length > 0);
  for (const room of lounges) for (const spot of room.spots) {
    const c = corner(p, room), at = place(p, spot.x, spot.y);
    assert.ok(at.x >= c.x && at.x <= c.x + room.width * U && at.z >= c.z && at.z <= c.z + DEEP, room.id);
  }
});

test('space: people in a lounge and the coffee corner sit, the others stand; nobody sits who walks', () => {
  const p = building(4);
  const at = (room, spot) => ({ x: room.spots[spot].x, y: room.spots[spot].y, moving: false, seated: false, place: room.kind, facing: 'down' });
  for (const room of p.rooms.filter((r) => r.kind === 'lounge')) {
    for (let i = 0; i < room.spots.length; i++) {
      const s = sits(p, at(room, i));
      assert.ok(s === null || Number.isFinite(s), `lounge ${i}`);
      assert.equal(sits(p, { ...at(room, i), moving: true }), null);
      assert.ok(Number.isFinite(heading(p, at(room, i))));
    }
  }
  const coffee = p.rooms.find((r) => r.kind === 'coffee' && r.machine === 'pc');
  assert.equal(typeof sits(p, at(coffee, 0)), 'number');
  const files = p.rooms.find((r) => r.kind === 'files');
  assert.equal(sits(p, at(files, 0)), null);
  assert.equal(sits(p, { x: 40, y: 60, moving: false, seated: true, place: 'office' }), 0);
});

test('space: the way from the corridor to the chair goes around the desk', () => {
  const p = building(3);
  for (const room of p.rooms.filter((r) => r.kind === 'office')) {
    const [seat] = room.spots, exitX = room.x + room.width - 9;
    const route = [];                                       // the same points as Crew: seat, sideways, down to the corridor
    for (let x = seat.x; x <= exitX; x += 0.5) route.push(place(p, x, seat.y));
    for (let y = seat.y; y <= room.y + ROOM + WALK - 1; y += 0.5) route.push(place(p, exitX, y));
    const c = corner(p, room);
    for (const at of route) assert.ok(at.z >= c.z + 1.6 && at.z <= c.z + STRIP + 0.01, `${room.id}: z ${at.z}`);
    for (let i = 1; i < route.length; i++) {
      const d = Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z);
      assert.ok(d < 0.35, `${room.id}: a step of ${d.toFixed(2)} m on the way out`);
    }
    const sideways = route.filter((at, i) => i && Math.abs(at.x - route[i - 1].x) > 0.001);
    const desk = c.z + 2.4;                                 // the desk fills the back of the room up to here
    const free = sideways.filter((at) => at.x > seat.x * U + 0.9);
    assert.ok(free.length > 0 && free.every((at) => at.z >= desk), `${room.id}: walks along the front of the desk, not through it`);
  }
});

test('space: the stairs start and end at the height of the corridors', () => {
  const p = building(3), floor = p.floors[0];
  assert.ok(rowsOf(floor) >= 3, 'the test needs three rows');
  for (let row = 1; row < rowsOf(floor); row++) {
    const top = floor.y + BAR + row * (ROOM + WALK), above = top - 0.001;
    const start = place(p, 11, top), end = place(p, 11, top + ROOM - 0.001);
    const corridorAbove = place(p, 40, above), corridorHere = place(p, 40, top + ROOM + 0.001);
    near(start.y, corridorAbove.y, `row ${row}: stairs start at the height of the corridor above (y)`, 0.03);
    near(start.z, corridorAbove.z, `row ${row}: (z)`, 0.15);
    near(end.y, corridorHere.y, `row ${row}: stairs end at the height of this corridor (y)`, 0.03);
    near(end.z, corridorHere.z, `row ${row}: (z)`, 0.15);
  }
  let last = null;                                          // and all the way down: no jump within a floor
  for (let y = floor.y + BAR; y < floor.y + floor.height; y += 0.5) {
    const at = place(p, 11, y);
    if (last) assert.ok(Math.hypot(at.y - last.y, at.z - last.z, at.x - last.x) < 0.35, `jump at y ${y}`);
    last = at;
  }
});

test('space: the second machine starts below the first, and every floor has its own terraces', () => {
  const p = building(3);
  assert.equal(p.floors.length, 2);
  const [a, b] = p.floors;
  const last = p.rooms.filter((r) => r.machine === a.machine).map((r) => corner(p, r));
  const first = corner(p, p.rooms.find((r) => r.machine === b.machine));
  assert.ok(first.y < Math.min(...last.map((c) => c.y)), 'lower');
  assert.ok(first.z > Math.max(...last.map((c) => c.z)), 'further to the front');
  assert.equal(terrace(p, b, 0), rowsOf(a));
  assert.equal(terraces(p), rowsOf(a) + rowsOf(b));
  const top = p.rooms.filter((r) => r.machine === a.machine).map((r) => corner(p, r));
  for (const c of top) assert.ok(c.y <= 0.001 && c.y >= -(terraces(p) - 1) * DROP - 0.001);
});

test('space: columns() is what plan() made, from 2 to 9', () => {
  for (let cols = 2; cols <= 9; cols++) {
    assert.equal(columns(building(cols)), cols, `66 pixels a column: ${cols}`);
    assert.equal(columns(plan({ people: [], teams: { pc: team('a') } }, HALL + 62 * cols)), cols, `62 pixels a column: ${cols}`);
  }
});

test('space: the last line of a floor is still on that floor', () => {
  const p = building(3), [a] = p.floors, end = a.y + a.height;
  for (const x of [11, 40, 150]) {
    const edge = place(p, x, end), inside = place(p, x, end - 0.01);
    assert.ok(Math.hypot(edge.x - inside.x, edge.y - inside.y, edge.z - inside.z) < 0.1, `x ${x}: ${JSON.stringify(edge)} against ${JSON.stringify(inside)}`);
  }
});

test('space: place() stays a number and inside the building for odd points', () => {
  const p = building(3);
  for (const [x, y] of [[0, 0], [0, -5], [-5, 0], [p.width, p.height], [p.width + 50, p.height + 50], [HALL, 0], [HALL - 0.01, 40], [11, p.floors[1].y], [11, p.floors[1].y - 0.01]]) {
    const at = place(p, x, y);
    for (const k of ['x', 'y', 'z']) assert.ok(Number.isFinite(at[k]), `${k} at ${x},${y}`);
  }
});

test('space: loungeStyles gives the tree only in December and only on the floor of my PC', () => {
  for (const cols of [2, 4, 7]) {
    for (const month of [0, 5, 10, 11]) {
      const p = plan({ people: [person({}), person({ id: 'hl', machine: 'homelab' }), person({ id: 'x', machine: 'laptop' })], teams: { pc: team('a'), homelab: team('b') } }, HALL + 66 * cols);
      const styles = loungeStyles(p, month);
      let trees = 0;
      for (const room of p.rooms.filter((r) => r.kind === 'lounge')) {
        const list = styles.get(room.id);
        assert.equal(list.length, Math.max(1, Math.round(room.width / 66)), 'one entry per 66 small pixels');
        for (const style of list) {
          assert.ok([0, 1, 2].includes(style));
          if (style === 1) { trees++; assert.equal(room.machine, 'pc', 'the tree is on my PC'); }
        }
      }
      assert.equal(trees, month === 11 ? 1 : 0, `${cols} columns, month ${month}`);
    }
  }
});

test('space: loungeStyles for one plan follows the month it is asked for', () => {
  const p = building(4);
  const count = (month) => [...loungeStyles(p, month).values()].flat().filter((s) => s === 1).length;
  assert.equal(count(11), 1);
  assert.equal(count(3), 0, 'after December, the same plan has no tree');
  assert.equal(count(11), 1);
});

test('space: bestColumns gives 2 to 9 for any stage, and wide stages get more columns than narrow ones', () => {
  const rowsFor = (cols) => Math.ceil(30 / cols) + 3;
  for (const width of [0, 1, 200, 340, 800, 1080, 1600, 4000, 1e6, -5, NaN]) {
    for (const height of [0, 1, 300, 700, 860, 2000, 1e6, NaN]) {
      const cols = bestColumns(width, height, rowsFor);
      assert.ok(Number.isInteger(cols) && cols >= 2 && cols <= 9, `${width}x${height}: ${cols}`);
    }
  }
  assert.ok(bestColumns(1800, 500, rowsFor) > bestColumns(400, 900, rowsFor), 'wide and low: more columns');
  assert.ok(bestColumns(300, 2000, rowsFor) <= 3, 'narrow and high: few columns');
  assert.ok(bestColumns(4000, 300, rowsFor) >= 7, 'very wide and low: many columns');
  assert.equal(new Set([300, 500, 800, 1200, 2000, 4000].map((w) => bestColumns(w, 3000, rowsFor))).size >= 3, true, 'it follows the width');
  assert.equal(bestColumns(1000, 800, () => 0), bestColumns(1000, 800, () => 0), 'rows of zero do no harm');
});

/* ---------- the main floor ---------- */

const KINDS = ['office', 'files', 'meeting', 'coffee', 'you', 'servers', 'vacant'];
const countKinds = (p, machine) => Object.fromEntries(KINDS.map((k) => [k, p.rooms.filter((r) => r.machine === machine && r.kind === k).length]));
const sharedAt = (p) => p.rooms.filter((r) => !['office', 'lounge'].includes(r.kind)).map((r) => `${r.id}@${r.x},${r.y - p.floors.find((f) => f.machine === r.machine).y}`).join(' ');

test('main floor: a building with only the homelab has every shared room once, at 2 to 9 columns', () => {
  for (let cols = 2; cols <= 9; cols++) {
    for (const agents of [0, 4, 11]) {
      const p = plan({ people: [person({ id: 'hl', machine: 'homelab' })], teams: { homelab: team(...Array.from({ length: agents }, (_, i) => 'agent' + i)) } }, HALL + 66 * cols);
      assert.equal(p.main, 'homelab');
      const k = countKinds(p, 'homelab');
      for (const kind of ['files', 'meeting', 'coffee', 'you', 'servers', 'vacant']) assert.equal(k[kind], 1, `${cols} columns, ${agents} agents: ${kind}`);
      assert.ok(k.office >= 1 + agents, 'an office for each');
    }
  }
});

test('main floor: it is pc if pc is there, else the first floor; the other floors stay as they were', () => {
  assert.equal(plan({ people: [], teams: {} }, 300).main, null);
  const both = plan({ people: [person({}), person({ id: 'hl', machine: 'homelab' })], teams: {} }, HALL + 66 * 4);
  assert.equal(both.main, 'pc');
  assert.deepEqual(countKinds(both, 'homelab'), { office: 1, files: 0, meeting: 0, coffee: 1, you: 0, servers: 1, vacant: 0 });
  assert.equal(countKinds(both, 'pc').servers, 0);
  const odd = plan({ people: [person({ id: 'a', machine: 'zeta' }), person({ id: 'b', machine: 'alpha' })], teams: {} }, HALL + 66 * 4);
  assert.equal(odd.main, 'alpha');
  assert.equal(countKinds(odd, 'alpha').files, 1);
  assert.equal(countKinds(odd, 'zeta').files, 0);
  const main = plan({ people: [person({ id: 'x', machine: 'main' }), person({ id: 'y', machine: 'zzz' })], teams: {} }, 400);
  assert.equal(countKinds(main, 'zzz').files, 0, 'a machine called main is nothing special');
});

test('main floor: no shared room moves when a person or an agent comes or goes', () => {
  for (const cols of [2, 4, 7]) {
    const width = HALL + 66 * cols;
    let people = [person({ id: 'hl', machine: 'homelab' })], names = ['scout', 'builder'];
    let before = plan({ people, teams: { homelab: team(...names) } }, width);
    const mark = sharedAt(before);
    for (let step = 0; step < 14; step++) {
      if (step % 3 === 0) names = [...names, 'new' + step]; else if (step % 3 === 1) people = [...people, person({ id: 'hl:v' + step, machine: 'homelab', parent: 'hl', role: 'visitor' + step })]; else people = people.slice(0, -1);
      before = plan({ people, teams: { homelab: team(...names) } }, width, before);
      assert.equal(sharedAt(before).split(' ').filter((q) => /^(files|meeting|coffee|you|vacant)/.test(q)).join(' '), mark.split(' ').filter((q) => /^(files|meeting|coffee|you|vacant)/.test(q)).join(' '), `${cols} columns, step ${step}`);
    }
  }
});

test('main floor: the December tree belongs to the main floor', () => {
  const p = plan({ people: [person({ id: 'hl', machine: 'homelab' })], teams: { homelab: team('scout') } }, HALL + 66 * 3);
  const trees = (month) => [...loungeStyles(p, month).values()].flat().filter((s) => s === 1).length;
  assert.equal(trees(11), 1);
  assert.equal(trees(4), 0);
  const both = plan({ people: [person({}), person({ id: 'hl', machine: 'homelab' })], teams: {} }, HALL + 66 * 3);
  for (const [id, list] of loungeStyles(both, 11)) if (list.includes(1)) assert.equal(both.rooms.find((r) => r.id === id).machine, 'pc');
});

test('main floor: the tree stands in one fixed lounge, however many agents and extra helpers there are', () => {
  const where = new Map();
  for (let cols = 2; cols <= 9; cols++) {
    for (let agents = 0; agents <= 12; agents++) {
      for (let extra = 0; extra <= 3; extra++) {
        const people = [person({ id: 'hl', machine: 'homelab' }), ...Array.from({ length: extra }, (_, i) => person({ id: 'hl:v' + i, machine: 'homelab', parent: 'hl', role: 'visitor' + i }))];
        const p = plan({ people, teams: { homelab: team(...Array.from({ length: agents }, (_, i) => 'agent' + i)) } }, HALL + 66 * cols);
        const trees = [...loungeStyles(p, 11)].flatMap(([id, list]) => list.map((s) => (s === 1 ? id : null)).filter(Boolean));
        assert.equal(trees.length, 1, `${cols} columns, ${agents} agents, ${extra} extra: ${trees}`);
        if (!where.has(cols)) where.set(cols, trees[0]);
        assert.equal(trees[0], where.get(cols), `${cols} columns, ${agents} agents, ${extra} extra: the tree moved`);
        assert.equal([...loungeStyles(p, 5).values()].flat().includes(1), false, 'no tree outside December');
      }
    }
  }
});
