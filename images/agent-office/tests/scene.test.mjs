// Tests for app/static/scene.js: the floor plan and the walking.
// Time is made up: the tests call crew.step() with a clock they control, so nothing waits.
// Random tests use a fixed seed, so a failure can be repeated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, Crew, look, describe, ago } from '../app/static/scene.js';
import { CUTS, HAIR, SKIN } from '../app/static/looks.js';
import { Staff } from '../app/static/staff.js';

/* ---------- helpers ---------- */

// A person as GET /api/people sends it.
const person = (o) => ({
  id: 's1', machine: 'pc', role: 'claude', project: 'Homelab', state: 'thinking', tool: '', detail: '', task: '',
  parent: null, since: 0, last: null, steps: [], ...o,
});
const session = (id, o = {}) => person({ id, ...o });
const helper = (name, parent, role, o = {}) => person({ id: parent + ':' + name, parent, role, ...o });
const team = (...names) => names.map((name) => ({ name, about: '', color: '', hat: '' }));
const without = (people, ...ids) => people.filter((p) => !ids.includes(p.id));

function rng(seed) {                                  // mulberry32: the same numbers every run
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const geometry = (r) => [r.x, r.y, r.width, r.height].join(',');
const rooms = (p, kind) => p.rooms.filter((r) => r.kind === kind);
const offices = (p, machine = 'pc') => p.rooms.filter((r) => r.kind === 'office' && r.machine === machine);
const signs = (p, machine = 'pc') => offices(p, machine).map((r) => r.sign);

// A world with a made-up clock. run() steps it in 50 ms steps.
function world({ width = 640, still = false } = {}) {
  const crew = new Crew({ width, still });
  let now = 1_000_000;
  const w = {
    crew,
    get now() { return now; },
    update(people, teams = {}) { crew.update({ people, teams }, now); },
    run(ms, each) { const end = now + ms; while (now < end) { now += 50; crew.step(now); if (each) each(now); } },
    until(cond, max = 120000) { const end = now + max; while (!cond() && now < end) { now += 50; crew.step(now); } return cond(); },
    fig(id) { return crew.figures().find((f) => f.id === id); },
    room(id) { return crew.floor().rooms.find((r) => r.occupant === id); },
    floorOf(machine) { return crew.floor().floors.find((f) => f.machine === machine); },
  };
  return w;
}

const allSpots = (p) => [...p.rooms.flatMap((r) => r.spots), ...p.floors.map((f) => f.lift)];
const onSomeSpot = (p, f) => allSpots(p).some((s) => Math.abs(s.x - f.x) < 0.01 && Math.abs(s.y - f.y) < 0.01);
function inside(w, f) {                               // is this figure inside its floor?
  const fl = w.floorOf(f.person.machine);
  return fl && f.x >= 0 && f.x <= w.crew.floor().width && f.y >= fl.y && f.y <= fl.y + fl.height;
}

/* ---------- plan: shape ---------- */

test('plan: rooms never overlap, rooms and spots stay inside the width, no two spots are the same', () => {
  for (const width of [200, 228, 420, 640]) {
    for (const count of [1, 5, 20]) {
      for (const agents of [0, 10, 40]) {
        const roles = ['scout', 'builder', 'reviewer', 'tutor', 'x1', 'x2', 'x3'];
        const people = [session('s0')];
        for (let i = 1; i < count; i++) people.push(helper('h' + i, 's0', roles[i % roles.length]));
        people.push(session('hl', { machine: 'homelab' }));
        const names = Array.from({ length: agents }, (_, i) => 'agent' + i);
        const p = plan({ people, teams: { pc: team(...names) } }, width);
        const label = `width ${width}, ${count} people, ${agents} agents`;
        assert.equal(p.width, width, label);
        for (const r of p.rooms) {
          assert.ok(r.x >= 0 && r.x + r.width <= width, `room inside width: ${label} ${r.id}`);
          assert.ok(r.y >= 0 && r.y + r.height <= p.height, `room inside height: ${label} ${r.id}`);
          const fl = p.floors.find((f) => f.machine === r.machine);
          assert.ok(r.y >= fl.y && r.y + r.height <= fl.y + fl.height, `room inside its floor: ${label} ${r.id}`);
          for (const s of r.spots) {
            assert.ok(s.x >= r.x && s.x <= r.x + r.width && s.y >= r.y && s.y <= r.y + r.height, `spot inside its room: ${label} ${r.id}`);
            assert.ok(['up', 'down', 'left', 'right'].includes(s.facing), 'facing');
          }
        }
        for (let i = 0; i < p.rooms.length; i++) {
          for (let j = i + 1; j < p.rooms.length; j++) {
            const a = p.rooms[i], b = p.rooms[j];
            const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
            assert.ok(apart, `rooms overlap: ${label} ${a.id} ${b.id}`);
          }
        }
        assert.equal(new Set(p.rooms.map((r) => r.id)).size, p.rooms.length, `room ids are unique: ${label}`);
        const keys = allSpots(p).map((s) => s.x + ',' + s.y);
        assert.equal(new Set(keys).size, keys.length, `no two spots are the same: ${label}`);
        for (const f of p.floors) {
          assert.ok(f.lift.x >= 0 && f.lift.x <= width && f.lift.y >= f.y && f.lift.y <= f.y + f.height, 'lift inside its floor');
        }
        const last = p.floors[p.floors.length - 1];
        assert.equal(p.height, last.y + last.height, `height is the end of the last floor: ${label}`);
      }
    }
  }
});

test('plan: a floor for every machine with people or a team, pc first, then alphabetical, with titles', () => {
  const people = [session('a', { machine: 'zeta' }), session('b', { machine: 'homelab' }), session('c', { machine: 'pc' })];
  const p = plan({ people, teams: { laptop: team('x'), alpha: [], pc: [] } }, 420);
  assert.deepEqual(p.floors.map((f) => f.machine), ['pc', 'homelab', 'laptop', 'zeta']);
  assert.deepEqual(p.floors.map((f) => f.title), ['My PC', 'Homelab pod', 'laptop', 'zeta']);
  for (let i = 1; i < p.floors.length; i++) assert.equal(p.floors[i].y, p.floors[i - 1].y + p.floors[i - 1].height, 'floors are stacked');
  assert.deepEqual(plan({ people: [], teams: { pc: [] } }, 420).floors, [], 'nothing, no floors');
  assert.deepEqual(plan({ people: [], teams: {} }, 420).rooms, []);
});

/* ---------- plan: offices ---------- */

test('plan: at least two session offices on pc and one elsewhere', () => {
  const p = plan({ people: [], teams: { pc: team('scout'), laptop: team('x') } }, 640);
  const sessions = (m) => offices(p, m).filter((r) => r.role === 'claude');
  assert.equal(sessions('pc').length, 2);
  assert.equal(sessions('laptop').length, 1);
  for (const r of sessions('pc')) { assert.equal(r.sign, 'claude'); assert.equal(r.occupant, null); }
  const q = plan({ people: [session('hl', { machine: 'homelab', project: 'Cluster' })], teams: {} }, 640);
  assert.equal(offices(q, 'homelab').length, 1);
  assert.equal(offices(q, 'homelab')[0].sign, 'claude: Cluster');
  assert.equal(offices(q, 'homelab')[0].occupant, 'hl');
});

test('plan: one office per agent in team order, then visitors in order of arrival', () => {
  const people = [
    session('s1', { project: 'one' }), session('s2', { project: 'two' }), session('s3', { project: 'three' }),
    helper('ha', 's1', 'a'), helper('hz', 's1', 'zed'), helper('hb1', 's1', 'b'), helper('hb2', 's1', 'b'),
  ];
  const p = plan({ people, teams: { pc: team('a', 'b', 'c') } }, 640);
  assert.deepEqual(signs(p), ['claude: one', 'claude: two', 'a', 'b', 'c', 'claude: three', 'zed', 'b 2']);
  const by = (sign) => offices(p).find((r) => r.sign === sign);
  assert.equal(by('a').occupant, 's1:ha');
  assert.equal(by('a').role, 'a');
  assert.equal(by('b').occupant, 's1:hb1');
  assert.equal(by('b 2').occupant, 's1:hb2');
  assert.equal(by('b 2').role, 'b', 'role is the name without a number');
  assert.equal(by('c').occupant, null);
  assert.equal(by('claude: three').role, 'claude');
  assert.equal(by('claude: one').occupant, 's1');
});

test('plan: a session without a project is just claude', () => {
  const p = plan({ people: [session('s1', { project: '' })], teams: {} }, 420);
  assert.equal(offices(p)[0].sign, 'claude');
  assert.equal(offices(p)[0].occupant, 's1');
});

/* ---------- plan: keeping offices ---------- */

const same = (before, after, ids) => {
  for (const id of ids) {
    const a = before.rooms.find((r) => r.id === id), b = after.rooms.find((r) => r.id === id);
    assert.ok(a && b, `room ${id} exists in both plans`);
    assert.equal(geometry(b), geometry(a), `room ${id} did not move`);
  }
};

test('plan: when the first of two builders leaves, the second keeps its office and its sign', () => {
  for (const teams of [{ pc: team('builder') }, {}]) {
    const people = [session('s1'), helper('h1', 's1', 'builder'), helper('h2', 's1', 'builder')];
    const p1 = plan({ people, teams }, 420);
    const second = p1.rooms.find((r) => r.occupant === 's1:h2');
    assert.equal(second.sign, 'builder 2');
    const p2 = plan({ people: without(people, 's1:h1'), teams }, 420, p1);
    const kept = p2.rooms.find((r) => r.occupant === 's1:h2');
    assert.equal(kept.id, second.id);
    assert.equal(kept.sign, 'builder 2');
    assert.equal(geometry(kept), geometry(second));
    // a new builder now takes the free first office
    const p3 = plan({ people: [...without(people, 's1:h1'), helper('h3', 's1', 'builder')], teams }, 420, p2);
    assert.equal(p3.rooms.find((r) => r.occupant === 's1:h3').sign, 'builder');
  }
});

test('plan: when the first session leaves, the second keeps its office', () => {
  const people = [session('s1', { project: 'one' }), session('s2', { project: 'two' })];
  const p1 = plan({ people, teams: { pc: team('scout') } }, 420);
  const p2 = plan({ people: [people[1]], teams: { pc: team('scout') } }, 420, p1);
  const a = p1.rooms.find((r) => r.occupant === 's2'), b = p2.rooms.find((r) => r.occupant === 's2');
  assert.equal(b.id, a.id);
  assert.equal(b.sign, 'claude: two');
  assert.equal(geometry(b), geometry(a));
  assert.equal(p2.rooms.find((r) => r.id === p1.rooms.find((q) => q.occupant === 's1').id).occupant, null, 'the free office is empty');
});

test('plan: a third session, a visitor coming or going and a new agent move no other office or shared room', () => {
  for (const width of [200, 420, 640]) {
    const names = Array.from({ length: 12 }, (_, i) => 'agent' + i);
    const base = [session('s1'), session('s2'), helper('h1', 's1', 'agent0')];
    const p1 = plan({ people: base, teams: { pc: team(...names) } }, width);
    const stay = p1.rooms.filter((r) => r.kind !== 'lounge').map((r) => r.id);

    const more = [...base, session('s3'), helper('hz', 's1', 'visitor')];
    const p2 = plan({ people: more, teams: { pc: team(...names, 'newbie') } }, width, p1);
    same(p1, p2, stay);
    assert.ok(p2.rooms.some((r) => r.sign === 'newbie'), 'the new agent has an office');
    assert.ok(p2.rooms.some((r) => r.sign === 'visitor'), 'the visitor has an office');

    const p3 = plan({ people: [...base, helper('hz', 's1', 'visitor')], teams: { pc: team(...names, 'newbie') } }, width, p2);
    same(p2, p3, p2.rooms.filter((r) => r.kind !== 'lounge' && r.occupant !== 's3').map((r) => r.id));

    const p4 = plan({ people: [...base, helper('hq', 's1', 'other-visitor')], teams: { pc: team(...names, 'newbie') } }, width, p3);
    same(p3, p4, p3.rooms.filter((r) => r.kind !== 'lounge' && r.sign !== 'visitor').map((r) => r.id));
    assert.ok(p4.rooms.some((r) => r.sign === 'other-visitor'));
  }
});

test('plan: the same input and before give the same plan', () => {
  const people = [session('s1'), helper('h1', 's1', 'x')];
  const p1 = plan({ people, teams: { pc: team('a') } }, 420);
  assert.deepEqual(plan({ people, teams: { pc: team('a') } }, 420, p1), p1);
});

/* ---------- plan: shared rooms ---------- */

test('plan: shared rooms per floor, vacant only on pc', () => {
  const people = [session('a'), session('b', { machine: 'homelab' }), session('c', { machine: 'laptop' })];
  for (const width of [200, 420, 640]) {
    const p = plan({ people, teams: {} }, width);
    const kinds = (m) => p.rooms.filter((r) => r.machine === m && !['office', 'lounge'].includes(r.kind)).map((r) => r.kind).sort();
    assert.deepEqual(kinds('pc'), ['coffee', 'files', 'meeting', 'vacant', 'you'], `pc at ${width}`);
    assert.deepEqual(kinds('homelab'), ['coffee', 'servers'], `homelab at ${width}`);
    assert.deepEqual(kinds('laptop'), ['coffee'], `other at ${width}`);
    assert.equal(rooms(p, 'vacant').length, 1);
    for (const r of p.rooms) assert.ok(['office', 'files', 'meeting', 'coffee', 'you', 'servers', 'vacant', 'lounge'].includes(r.kind));
  }
});

/* ---------- Crew: arriving ---------- */

test('crew: everyone in the first update is in place, whoever comes later walks in from the elevator', () => {
  const w = world();
  w.update([session('s1'), helper('h1', 's1', 'builder')]);
  for (const f of w.crew.figures()) {
    const own = w.room(f.id);
    assert.equal(f.moving, false);
    assert.equal(f.place, 'office');
    assert.equal(f.seated, true);
    assert.deepEqual([f.x, f.y], [own.spots[0].x, own.spots[0].y]);
  }
  w.run(1000);
  w.update([session('s1'), helper('h1', 's1', 'builder'), session('s2')]);
  const lift = w.floorOf('pc').lift;
  const fresh = w.fig('s2');
  assert.deepEqual([fresh.x, fresh.y], [lift.x, lift.y], 'starts at the elevator');
  assert.equal(fresh.moving, true);
  assert.equal(fresh.place, 'office');
  assert.equal(fresh.seated, false);
  w.run(300);
  assert.ok(w.fig('s2').x !== lift.x || w.fig('s2').y !== lift.y, 'walks');
  assert.ok(w.until(() => !w.fig('s2').moving), 'arrives');
  const own = w.room('s2');
  assert.deepEqual([w.fig('s2').x, w.fig('s2').y], [own.spots[0].x, own.spots[0].y]);
  assert.equal(w.fig('s2').seated, true);
});

/* ---------- Crew: the "Goes to" table ---------- */

function twoPeople(w, extra = {}) {
  const people = [session('s1'), helper('h1', 's1', 'builder', { state: 'typing' })];
  w.update(people);
  return (patch) => { people[1] = { ...people[1], ...patch }; w.update(people); };
}

test('crew: typing stays at the own desk', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'thinking' });
  change({ state: 'typing', last: { state: 'typing', at: 5 } });
  w.run(30000);
  const f = w.fig('s1:h1');
  assert.equal(f.place, 'office');
  assert.equal(f.moving, false);
  assert.equal(f.carrying, null);
  assert.equal(f.host, null);
  assert.equal(f.doing, 'typing');
});

test('crew: working goes to the server room on the homelab floor and stays at the desk elsewhere', () => {
  const w = world();
  const people = [session('s1'), session('hl', { machine: 'homelab', state: 'typing' })];
  w.update(people);
  people[0] = { ...people[0], state: 'working' };
  people[1] = { ...people[1], state: 'working' };
  w.update(people);
  assert.ok(w.until(() => w.fig('hl').place === 'servers' && !w.fig('hl').moving), 'homelab works in the server room');
  w.run(20000);
  assert.equal(w.fig('s1').place, 'office');
  assert.equal(w.fig('hl').place, 'servers');
  const room = w.crew.floor().rooms.find((r) => r.kind === 'servers');
  assert.ok(room.spots.some((s) => s.x === w.fig('hl').x && s.y === w.fig('hl').y), 'stands on a server room spot');
});

test('crew: reading walks to the file room, then back to the desk with a folder', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'reading', last: { state: 'reading', at: 5 } });
  w.run(100);
  let f = w.fig('s1:h1');
  assert.equal(f.place, 'files');
  assert.equal(f.moving, true);
  assert.equal(f.carrying, null);
  assert.equal(f.doing, 'reading');
  assert.ok(w.until(() => !w.fig('s1:h1').moving), 'arrives in the file room');
  f = w.fig('s1:h1');
  assert.equal(f.place, 'files');
  assert.ok(w.crew.floor().rooms.find((r) => r.kind === 'files').spots.some((s) => s.x === f.x && s.y === f.y));
  const arrived = w.now;
  assert.ok(w.until(() => w.fig('s1:h1').moving), 'leaves again');
  assert.ok(w.now - arrived >= 3900, 'stays at least 4 seconds');
  f = w.fig('s1:h1');
  assert.equal(f.place, 'office');
  assert.equal(f.carrying, 'folder');
  assert.ok(w.until(() => !w.fig('s1:h1').moving), 'is back');
  f = w.fig('s1:h1');
  assert.equal(f.carrying, null);
  assert.equal(f.seated, true);
  w.run(60000);
  assert.equal(w.fig('s1:h1').place, 'office', 'one trip is enough while the state stays reading');
  assert.equal(w.fig('s1:h1').doing, 'reading');
});

test('crew: thinking for more than 5 seconds goes to the whiteboard in the meeting room', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'thinking' });
  w.run(4500);
  assert.equal(w.fig('s1:h1').place, 'office');
  w.run(1500);
  assert.equal(w.fig('s1:h1').place, 'meeting');
  assert.ok(w.until(() => !w.fig('s1:h1').moving));
  const f = w.fig('s1:h1');
  assert.ok(w.crew.floor().rooms.find((r) => r.kind === 'meeting').spots.some((s) => s.x === f.x && s.y === f.y));
  w.run(60000);
  assert.equal(w.fig('s1:h1').place, 'meeting', 'stays while thinking');
  change({ state: 'typing', last: { state: 'typing', at: 9 } });
  w.run(5500);
  assert.equal(w.fig('s1:h1').place, 'office', 'goes home once it types');
});

test('crew: a raised hand goes to my desk within a second', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'waiting' });
  w.run(1000);
  assert.equal(w.fig('s1:h1').place, 'you');
  assert.ok(w.until(() => !w.fig('s1:h1').moving));
  const f = w.fig('s1:h1');
  assert.ok(w.crew.floor().rooms.find((r) => r.kind === 'you').spots.some((s) => s.x === f.x && s.y === f.y));
  assert.equal(f.doing, 'waiting');
  change({ state: 'thinking' });
  w.run(1000);
  assert.equal(w.fig('s1:h1').place, 'office', 'the hand comes down and they go home at once');
});

test('crew: a raised hand also starts from the middle of another trip', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'reading', last: { state: 'reading', at: 5 } });
  w.run(500);
  assert.equal(w.fig('s1:h1').place, 'files');
  assert.equal(w.fig('s1:h1').moving, true);
  change({ state: 'waiting' });
  w.run(1000);
  assert.equal(w.fig('s1:h1').place, 'you');
  assert.ok(w.until(() => !w.fig('s1:h1').moving && w.fig('s1:h1').place === 'you'), 'gets there');
  assert.equal(w.fig('s1:h1').carrying, null);
});

test('crew: a session rests in the coffee corner with a mug, a helper that rests stays at the desk', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), helper('h1', 's1', 'builder', { state: 'typing' })];
  w.update(people);
  people[0] = { ...people[0], state: 'resting' };
  people[1] = { ...people[1], state: 'resting' };
  w.update(people);
  assert.ok(w.until(() => w.fig('s1').place === 'coffee' && !w.fig('s1').moving), 'the session goes for coffee');
  assert.equal(w.fig('s1').carrying, 'mug');
  assert.ok(w.crew.floor().rooms.find((r) => r.kind === 'coffee').spots.some((s) => s.x === w.fig('s1').x && s.y === w.fig('s1').y));
  w.run(60000);
  assert.equal(w.fig('s1:h1').place, 'office');
  assert.equal(w.fig('s1:h1').seated, true);
});

/* ---------- Crew: what is shown for a short tool ---------- */

test('crew: a new last of reading starts a trip and doing is reading for 5 seconds', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'thinking', last: { state: 'reading', at: 7 } });
  w.run(200);
  assert.equal(w.fig('s1:h1').place, 'files');
  assert.equal(w.fig('s1:h1').doing, 'reading');
  w.run(4000);
  assert.equal(w.fig('s1:h1').doing, 'reading', 'still reading after about 4 seconds');
  w.run(1500);
  assert.equal(w.fig('s1:h1').doing, 'thinking', 'thinking after the 5 seconds');
});

test('crew: a tool that takes a millisecond is still shown as typing', () => {
  const w = world();
  const change = twoPeople(w);
  change({ state: 'thinking', last: { state: 'typing', at: 7 } });
  w.run(1000);
  assert.equal(w.fig('s1:h1').doing, 'typing');
  w.run(4500);
  assert.equal(w.fig('s1:h1').doing, 'thinking');
});

/* ---------- Crew: visiting ---------- */

test('crew: a session visits a helper who has just arrived, with a paper, and walks back', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  w.update([s1]);
  w.run(1000);
  w.update([s1, helper('h1', 's1', 'builder')]);
  assert.ok(w.until(() => w.fig('s1').place === 'visit', 30000), 'goes to the helper');
  assert.equal(w.fig('s1').host, 'builder');
  assert.equal(w.fig('s1').carrying, 'paper');
  assert.ok(w.until(() => !w.fig('s1').moving), 'arrives');
  const room = w.room('s1:h1');
  const visitSpot = room.spots[1];
  assert.deepEqual([w.fig('s1').x, w.fig('s1').y], [visitSpot.x, visitSpot.y]);
  assert.ok(w.fig('s1:h1').seated, 'the helper is at its desk');
  assert.ok(w.until(() => w.fig('s1').place === 'office'), 'goes home');
  assert.equal(w.fig('s1').carrying, null);
  assert.ok(w.until(() => !w.fig('s1').moving));
  assert.equal(w.fig('s1').seated, true);
});

test('crew: no visit for helpers in the first update; with several at once, the first one is visited', () => {
  const w = world();
  w.update([session('s1', { state: 'typing' }), helper('h1', 's1', 'builder')]);
  w.run(40000);
  assert.equal(w.fig('s1').place, 'office', 'helpers of the first update are not visited');
  w.update([session('s1', { state: 'typing' }), helper('h1', 's1', 'builder'), helper('h2', 's1', 'reviewer'), helper('h3', 's1', 'scout')]);
  assert.ok(w.until(() => w.fig('s1').place === 'visit', 30000));
  assert.equal(w.fig('s1').host, 'reviewer');
  const seen = new Set();
  w.run(40000, () => seen.add(w.fig('s1').host));
  assert.deepEqual([...seen].filter(Boolean), ['reviewer'], 'only the first is visited');
});

/* ---------- Crew: rules about trips ---------- */

const EXCURSIONS = new Set(['files', 'meeting', 'coffee', 'servers', 'visit']);

test('crew: 200 random changes in 60 seconds, nobody starts trips faster than every 20 seconds, nobody gets stuck', () => {
  const w = world();
  const rand = rng(20261219);
  const people = [
    session('s1'), session('s2'),
    helper('h1', 's1', 'builder'), helper('h2', 's1', 'scout'), helper('h3', 's2', 'reviewer'), helper('h4', 's2', 'tutor'),
  ].map((p) => ({ ...p, state: 'typing' }));
  w.update(people);
  const states = ['typing', 'reading', 'working', 'thinking', 'waiting', 'resting'];
  const times = Array.from({ length: 200 }, () => Math.floor(rand() * 60000)).sort((a, b) => a - b);
  const start = w.now;
  const lastPlace = {}, starts = {};
  const watch = () => {
    const standing = new Map();
    for (const f of w.crew.figures()) {
      assert.ok(inside(w, f), `${f.id} stays inside its floor`);
      if (EXCURSIONS.has(f.place) && lastPlace[f.id] !== f.place) (starts[f.id] ||= []).push(w.now);
      lastPlace[f.id] = f.place;
      if (!f.moving) {
        const key = Math.round(f.x) + ',' + Math.round(f.y);
        assert.ok(!standing.has(key) || onSomeSpot(w.crew.floor(), { x: f.x, y: f.y }) && f.x === w.floorOf('pc').lift.x, `${f.id} and ${standing.get(key)} stand on the same spot at ${w.now - start}`);
        standing.set(key, f.id);
      }
    }
  };
  let next = 0;
  while (w.now - start < 61000) {
    while (next < times.length && times[next] <= w.now - start) {
      const p = people[Math.floor(rand() * people.length)];
      p.state = states[Math.floor(rand() * states.length)];
      if (['typing', 'reading', 'working'].includes(p.state)) p.last = { state: p.state, at: w.now };
      w.update(people.map((q) => ({ ...q })));
      next++;
    }
    w.run(50, watch);
  }
  assert.equal(next, 200);
  // now everyone gets a last state and nothing changes any more
  const final = { s1: 'resting', s2: 'waiting', 's1:h1': 'reading', 's1:h2': 'thinking', 's2:h3': 'working', 's2:h4': 'typing' };
  for (const p of people) {
    p.state = final[p.id];
    if (['typing', 'reading', 'working'].includes(p.state)) p.last = { state: p.state, at: w.now };
  }
  w.update(people.map((q) => ({ ...q })));
  w.run(120000, watch);
  const expected = { s1: 'coffee', s2: 'you', 's1:h1': 'office', 's1:h2': 'meeting', 's2:h3': 'office', 's2:h4': 'office' };
  for (const [id, place] of Object.entries(expected)) {
    assert.equal(w.fig(id).place, place, `${id} ends at ${place}`);
    assert.equal(w.fig(id).moving, false, `${id} stands still`);
  }
  for (const [id, list] of Object.entries(starts)) {
    for (let i = 1; i < list.length; i++) assert.ok(list[i] - list[i - 1] >= 20000, `${id} started trips ${list[i] - list[i - 1]} ms apart`);
  }
});

test('crew: someone who reads again and again still starts a trip only every 20 seconds', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), helper('h1', 's1', 'builder', { state: 'typing' })];
  w.update(people);
  const starts = [];
  let last = 'office';
  for (let round = 0; round < 20; round++) {              // every 6 seconds a new file is read
    people[1] = { ...people[1], state: 'reading', last: { state: 'reading', at: round } };
    w.update(people);
    w.run(3000, () => { const place = w.fig('s1:h1').place; if (place === 'files' && last !== 'files') starts.push(w.now); last = place; });
    people[1] = { ...people[1], state: 'typing' };
    w.update(people);
    w.run(3000, () => { last = w.fig('s1:h1').place; });
  }
  assert.ok(starts.length >= 4, 'it does go now and then: ' + starts.length);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 20000, `trips ${starts[i] - starts[i - 1]} ms apart`);
});

test('crew: two people never stand on the same spot, the fourth at the whiteboard stays at the desk', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), ...['a', 'b', 'c', 'd'].map((n) => helper(n, 's1', 'r' + n, { state: 'typing' }))];
  w.update(people);
  w.update(people.map((p) => ({ ...p, state: 'thinking' })));
  w.run(60000);
  const places = people.map((p) => w.fig(p.id).place);
  assert.equal(places.filter((p) => p === 'meeting').length, 3, 'three at the whiteboard');
  assert.equal(places.filter((p) => p === 'office').length, 2, 'the session and the fourth helper stay at their desks');
  assert.equal(w.fig('s1:d').place, 'office', 'the fourth one');
  const spots = new Set(w.crew.figures().filter((f) => f.place === 'meeting').map((f) => f.x + ',' + f.y));
  assert.equal(spots.size, 3);
});

test('crew: a raised hand without a free spot stands in the own doorway', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), ...['a', 'b', 'c'].map((n) => helper(n, 's1', 'r' + n, { state: 'typing' }))];
  w.update(people);
  w.update(people.map((p) => ({ ...p, state: 'waiting' })));
  w.run(60000);
  const places = people.map((p) => w.fig(p.id).place);
  assert.equal(places.filter((p) => p === 'you').length, 2, 'my desk has two spots');
  assert.equal(places.filter((p) => p === 'door').length, 2, 'the others wait in their doorways');
  for (const p of people) {
    const f = w.fig(p.id);
    if (f.place === 'door') assert.deepEqual([f.x, f.y], [w.room(p.id).spots[2].x, w.room(p.id).spots[2].y]);
  }
  const pos = new Set(w.crew.figures().map((f) => f.x + ',' + f.y));
  assert.equal(pos.size, 4);
});

/* ---------- Crew: leaving ---------- */

test('crew: a helper who is gone hands in the report, walks out, and the office goes dark', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  const h1 = helper('h1', 's1', 'visiting');
  w.update([s1, h1]);
  const roomId = w.room('s1:h1').id;
  assert.equal(w.crew.lit(roomId), true);
  w.run(2000);
  w.update([s1]);
  assert.equal(w.fig('s1:h1').leaving, true);
  assert.equal(w.crew.lit(roomId), true, 'the lights stay on until they are out');
  assert.ok(w.crew.floor().rooms.some((r) => r.id === roomId), 'the plan still has the office of someone who is walking out');
  assert.ok(w.until(() => w.fig('s1:h1').place === 'visit', 10000), 'goes to the session to hand in the report');
  assert.equal(w.fig('s1:h1').host, 'claude: Homelab');
  assert.equal(w.fig('s1:h1').carrying, 'paper');
  assert.equal(w.fig('s1:h1').doing, 'working');
  assert.ok(w.until(() => w.fig('s1:h1').place === 'lift', 30000), 'then goes home');
  assert.equal(w.fig('s1:h1').carrying, null);
  assert.ok(w.until(() => !w.fig('s1:h1'), 30000), 'and is gone');
  assert.equal(w.crew.lit(roomId), false);
});

test('crew: a helper goes straight out when the session is gone or already has a visitor', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  w.update([s1, helper('h1', 's1', 'a'), helper('h2', 's1', 'b'), session('s9', { state: 'typing' }), helper('h9', 's9', 'z')]);
  w.run(1000);
  w.update([s1, session('s9', { state: 'typing' })]);                    // h1, h2 and h9 leave together
  const places = new Map();
  w.run(40000, () => { for (const f of w.crew.figures()) if (f.leaving) { places.set(f.id, new Set([...(places.get(f.id) || []), f.place])); } });
  const visited = [...places].filter(([, set]) => set.has('visit')).map(([id]) => id);
  assert.ok(visited.includes('s1:h1'), 'the first goes to the session');
  assert.ok(!visited.includes('s1:h2'), 'the second finds the office taken and goes straight out');
  assert.ok(visited.includes('s9:h9'));
  assert.equal(w.fig('s1:h1'), undefined);
  assert.equal(w.fig('s1:h2'), undefined);
  // and when the session itself is gone
  const w2 = world();
  w2.update([s1, helper('h1', 's1', 'a')]);
  w2.update([]);
  const seen = new Set();
  w2.run(20000, () => { const f = w2.fig('s1:h1'); if (f) seen.add(f.place); });
  assert.ok(!seen.has('visit'));
  assert.equal(w2.fig('s1:h1'), undefined);
});

test('crew: whoever is not out 40 seconds after leaving is removed at once', () => {
  const w = world({ width: 200 });
  const s1 = session('s1', { state: 'typing' });
  const names = Array.from({ length: 40 }, (_, i) => 'agent' + i);
  const far = helper('far', 's1', 'agent39');
  w.update([s1, far], { pc: team(...names) });
  w.run(500);
  w.update([s1], { pc: team(...names) });
  w.run(39000);
  assert.ok(w.fig('s1:far'), 'still walking just before 40 seconds');
  assert.equal(w.fig('s1:far').leaving, true);
  assert.ok(inside(w, w.fig('s1:far')));
  w.run(1500);
  assert.equal(w.fig('s1:far'), undefined, 'removed at once');
});

test('crew: someone who comes back while walking out finishes leaving and then arrives again', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  const h1 = helper('h1', 's1', 'builder');
  w.update([s1, h1]);
  w.run(1000);
  w.update([s1]);
  w.run(1000);
  w.update([s1, h1]);
  assert.equal(w.fig('s1:h1').leaving, true, 'still leaving');
  assert.ok(w.until(() => !w.fig('s1:h1') || !w.fig('s1:h1').leaving, 60000), 'leaving ends');
  const again = w.fig('s1:h1');
  assert.ok(again, 'is back');
  const lift = w.floorOf('pc').lift;
  assert.ok(Math.abs(again.x - lift.x) < 8 && Math.abs(again.y - lift.y) < 8, 'comes in at the elevator');
  assert.equal(again.moving, true);
  assert.equal(again.place, 'office');
  assert.ok(w.until(() => w.fig('s1:h1').seated, 30000), 'sits down again');
  assert.equal(w.crew.lit(w.room('s1:h1').id), true);
});

/* ---------- Crew: the floor changes ---------- */

test('crew: resize puts everyone in place at once, inside the new floor', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), helper('h1', 's1', 'a', { state: 'typing' }), helper('h2', 's1', 'b', { state: 'typing' })];
  w.update(people);
  w.update([...people.map((p) => ({ ...p, state: 'reading', last: { state: 'reading', at: 3 } })), session('s2')]);
  w.run(700);
  assert.ok(w.crew.figures().some((f) => f.moving), 'somebody is walking');
  w.crew.resize(420);
  assert.equal(w.crew.floor().width, 420);
  for (const f of w.crew.figures()) {
    assert.equal(f.moving, false, `${f.id} does not walk any more`);
    assert.ok(inside(w, f), `${f.id} is inside the floor`);
    assert.ok(onSomeSpot(w.crew.floor(), f), `${f.id} is on a spot of the new plan`);
  }
  assert.ok(w.crew.floor().rooms.every((r) => r.x + r.width <= 420));
  w.run(60000);
  for (const f of w.crew.figures()) assert.ok(inside(w, f));
});

test('crew: a new floor plan in the middle of a walk leaves everyone inside the floor', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  const hl = session('hl', { machine: 'homelab', state: 'typing' });
  w.update([s1, hl]);
  w.run(500);
  w.update([s1, hl, helper('hh', 'hl', 'newcomer', { machine: 'homelab' })]);
  w.run(300);
  assert.equal(w.fig('hl:hh').moving, true);
  const before = w.floorOf('homelab').y;
  const names = Array.from({ length: 40 }, (_, i) => 'agent' + i);
  w.update([s1, hl, helper('hh', 'hl', 'newcomer', { machine: 'homelab' })], { pc: team(...names) });
  assert.ok(w.floorOf('homelab').y > before, 'the floor above grew, the homelab floor moved down');
  for (const f of w.crew.figures()) assert.ok(inside(w, f), `${f.id} inside right after the change`);
  w.run(20000, () => { for (const f of w.crew.figures()) assert.ok(inside(w, f), `${f.id} inside while walking`); });
  assert.equal(w.fig('hl:hh').seated, true);
  assert.equal(w.fig('hl:hh').y > w.floorOf('homelab').y, true);
});

test('crew: a gap of 10 minutes between two steps puts everyone in place at once', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), helper('h1', 's1', 'a', { state: 'typing' })];
  w.update(people);
  w.update([{ ...people[0], state: 'typing' }, { ...people[1], state: 'reading', last: { state: 'reading', at: 4 } }]);
  w.run(700);
  assert.equal(w.fig('s1:h1').moving, true);
  w.crew.step(w.now + 10 * 60 * 1000);
  for (const f of w.crew.figures()) {
    assert.equal(f.moving, false);
    assert.ok(onSomeSpot(w.crew.floor(), f));
  }
  assert.equal(w.fig('s1:h1').place, 'office');
  assert.equal(w.fig('s1:h1').carrying, null);
});

test('crew: with still, nobody is ever moving', () => {
  const w = world({ still: true });
  const s1 = session('s1', { state: 'typing' });
  w.update([s1, helper('h1', 's1', 'a')]);
  const watch = () => { for (const f of w.crew.figures()) { assert.equal(f.moving, false); assert.ok(inside(w, f)); } };
  w.update([s1, helper('h1', 's1', 'a', { state: 'reading', last: { state: 'reading', at: 1 } }), helper('h2', 's1', 'b')], {});
  watch();
  w.run(10000, watch);
  w.update([s1, helper('h1', 's1', 'a', { state: 'waiting' })]);
  w.run(10000, watch);
  assert.equal(w.fig('s1:h1').place, 'you');
  w.update([session('s1', { state: 'resting' })]);
  w.run(40000, watch);
  assert.equal(w.fig('s1:h1'), undefined);
  assert.equal(w.fig('s1').place, 'coffee');
  w.crew.resize(228);
  watch();
});

/* ---------- look, describe, ago ---------- */

test('look: the defaults from the spec', () => {
  const sk = (who, agent) => { const l = look(who, agent); return [l.color, l.hat]; };
  assert.deepEqual(sk({ role: 'scout', id: 's:a', parent: 's' }), ['blue', 'cap']);
  assert.deepEqual(sk({ role: 'builder', id: 's:a', parent: 's' }), ['orange', 'helmet']);
  assert.deepEqual(sk({ role: 'reviewer', id: 's:a', parent: 's' }), ['purple', 'glasses']);
  assert.deepEqual(sk({ role: 'tutor', id: 's:a', parent: 's' }), ['green', 'graduation']);
  assert.deepEqual(sk({ role: 'claude', id: 'abc', parent: null }), ['clay', 'none']);
  assert.deepEqual(sk({ name: 'scout' }), ['blue', 'cap'], 'also for a team entry');
  const COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
  const HATS = ['none', 'cap', 'helmet', 'glasses', 'graduation', 'beanie', 'headphones', 'crown', 'chef', 'bow'];
  for (const name of ['backup-keeper', 'x', 'photo-sorter', 'recipe-writer', 'zzz']) {
    const l = look({ role: name, id: 's:' + name, parent: 's' });
    assert.ok(COLORS.includes(l.color), 'a real color: ' + name);
    assert.ok(HATS.includes(l.hat), 'a real hat: ' + name);
    assert.ok(Object.hasOwn(HAIR, l.hair) && Object.hasOwn(SKIN, l.skin) && Object.hasOwn(CUTS, l.cut));
  }
});

test('look: the own color and hat of the agent win', () => {
  const who = { role: 'scout', id: 's:a', parent: 's' };
  assert.deepEqual([look(who, { name: 'scout', color: 'red', hat: 'crown' }).color, look(who, { name: 'scout', color: 'red', hat: 'crown' }).hat], ['red', 'crown']);
  assert.equal(look(who, { name: 'scout', color: 'pink', hat: '' }).hat, 'cap', 'an empty hat falls back to the default');
  assert.equal(look(who, { name: 'scout', color: '', hat: 'none' }).hat, 'none', 'none is a choice');
  assert.equal(look(who, { name: 'scout', color: '', hat: 'none' }).color, 'blue');
  assert.equal(look({ name: 'mine', color: 'cyan', hat: 'chef' }).color, 'cyan');
});

test('look: the same name always gives the same result, two sessions can differ', () => {
  const a = look({ role: 'log-detective', id: 's:1', parent: 's' }), b = look({ role: 'log-detective', id: 't:9', parent: 't' });
  assert.deepEqual(a, b, 'a helper follows its name');
  assert.deepEqual(look({ role: 'claude', id: 'abc', parent: null }), look({ role: 'claude', id: 'abc', parent: null }));
  const seen = new Set();
  for (let i = 0; i < 20; i++) { const l = look({ role: 'claude', id: 'session' + i, parent: null }); seen.add(l.hair + '/' + l.skin); assert.equal(l.color, 'clay'); }
  assert.ok(seen.size > 3, 'sessions with different ids differ in hair and skin');
  assert.equal(new Set([...Array(20).keys()].map((i) => look({ role: 'claude', id: 'session' + i, parent: null }).hair)).size > 1, true);
});

test('describe: says what the figure does and where', () => {
  const fig = (o) => ({ person: { role: 'builder', steps: [] }, doing: 'reading', moving: false, place: 'office', host: null, ...o });
  assert.equal(
    describe(fig({ person: { role: 'builder', steps: [{ at: 1, text: 'Reading main.py' }] }, doing: 'reading', moving: true, place: 'files' })),
    'builder is reading: Reading main.py. Walking to the file room.');
  assert.equal(
    describe(fig({ person: { role: 'builder', steps: [{ at: 1, text: 'Finished' }] }, doing: 'working', place: 'visit', host: 'claude: Homelab' })),
    "builder is working: Finished. In claude: Homelab's office.");
  assert.match(describe(fig({ place: 'you' })), /At your desk\.$/);
  assert.match(describe(fig({ place: 'office', moving: true })), /Walking to their office\.$/);
  assert.match(describe(fig({ place: 'lift' })), /At the elevator\.$/);
  assert.match(describe(fig({ place: 'door' })), /In their doorway\.$/);
  assert.match(describe(fig({ place: 'meeting' })), /In the meeting room\.$/);
  assert.match(describe(fig({ place: 'coffee' })), /In the coffee corner\.$/);
  assert.match(describe(fig({ place: 'servers' })), /In the server room\.$/);
  assert.match(describe(fig({})), /^builder is reading: .+\. In their office\.$/, 'a person without steps still gets a sentence');
});

test('ago: short, in the largest unit that fits', () => {
  const now = 10_000_000;
  assert.equal(ago(now - 2000, now), 'now');
  assert.equal(ago(now - 25000, now), '20 sec ago');
  assert.equal(ago(now - 119000, now), '1 min ago');
  assert.equal(ago(now - 120000, now), '2 min ago');
  assert.equal(ago(now - 59 * 60000, now), '59 min ago');
  assert.equal(ago(now - 3 * 3600000, now), '3 h ago');
  assert.equal(ago(now + 5000, now), 'now', 'a clock that is a little ahead');
});

/* ---------- fix round ---------- */

test('crew: a session visits its helper on both floors, in the foreground and in the background', () => {
  for (const machine of ['pc', 'homelab']) {
    for (const mode of ['foreground', 'background-tools', 'background-rests', 'helper-thinks']) {
      const w = world();
      const boss = (state) => session('s1', { machine, state, project: 'Boss' });
      const kid = (state) => helper('h1', 's1', 'builder', { machine, state });
      w.update([boss('typing')]);
      w.run(1000);
      w.update([boss('working')]);                      // the Agent call
      w.run(250);
      w.update([boss('working'), kid('thinking')]);     // the helper appears 250 ms later
      if (mode === 'background-tools') { w.run(2000); w.update([boss('typing'), kid('thinking')]); }
      if (mode === 'background-rests') { w.run(2000); w.update([boss('resting'), kid('thinking')]); }
      const label = `${machine}, ${mode}`;
      assert.ok(w.until(() => w.fig('s1').place === 'visit', 60000), 'visits the helper: ' + label);
      assert.equal(w.fig('s1').host, 'builder', label);
      assert.equal(w.fig('s1').carrying, 'paper', label);
      assert.ok(w.until(() => w.fig('s1').place !== 'visit', 30000), 'and goes away again: ' + label);
    }
  }
});

test('crew: in a hidden tab, update() keeps the clock moving so that nobody piles up', () => {
  const w = world();
  w.update([session('s1', { state: 'typing' })]);
  for (let i = 0; i < 60; i++) {                         // 60 builders one after the other, 10 seconds apart, no step() between
    w.crew.update({ people: [session('s1', { state: 'typing' }), helper('b' + i, 's1', 'builder')], teams: {} }, w.now + i * 10000);
  }
  const signs = w.crew.floor().rooms.filter((r) => r.kind === 'office').map((r) => r.sign);
  assert.ok(!signs.includes('builder 60') && !signs.includes('builder 10'), 'builders that left are gone: ' + signs.join());
  assert.ok(w.crew.floor().height < 500, 'the floor did not grow: ' + w.crew.floor().height);
  assert.ok(w.crew.figures().length < 10, 'few figures: ' + w.crew.figures().length);
});

test('crew: someone who leaves, comes back and leaves again is gone for good', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  const h = helper('h', 's1', 'builder');
  w.update([s1, h]);
  w.run(1000);
  w.update([s1]); w.run(1000);
  w.update([s1, h]); w.run(1000);
  w.update([s1]);
  w.run(120000);
  assert.equal(w.fig('s1:h'), undefined, 'no ghost');
});

test('crew: a walker does not jump when a visitor comes or goes', () => {
  for (const machine of ['pc', 'homelab']) {
    const w = world();
    const boss = session('s1', { machine, state: 'typing' });
    const names = Array.from({ length: 10 }, (_, i) => 'agent' + i);
    const teams = { [machine]: team(...names) };
    const v = (n) => helper(n, 's1', 'visitor' + n, { machine, state: 'typing' });
    w.update([boss], teams);
    w.run(1000);
    w.update([boss, v('1')], teams);
    w.run(500);
    let last = w.fig('s1:1');
    assert.equal(last.moving, true);
    const check = () => {
      const f = w.fig('s1:1');
      assert.ok(Math.hypot(f.x - last.x, f.y - last.y) < 3.2, `${machine}: no jump (${Math.hypot(f.x - last.x, f.y - last.y)})`);
      last = f;
    };
    w.update([boss, v('1'), v('2')], teams); check();           // a visitor comes
    w.run(300, check);
    w.update([boss, v('1')], teams); check();                   // and goes: while walking out, and when gone
    w.run(60000, () => { if (w.fig('s1:1').moving) check(); else last = w.fig('s1:1'); });
  }
});

test('crew: a raised hand at the elevator turns around at once', () => {
  const w = world({ width: 1240 });
  const names = Array.from({ length: 40 }, (_, i) => 'a' + i);
  const teams = { pc: team(...names) };
  const s1 = session('s1', { state: 'typing' });
  w.update([s1], teams);
  w.run(500);
  w.update([s1, helper('x', 's1', 'a15', { state: 'typing' })], teams);
  w.run(1000);
  w.update([s1, helper('x', 's1', 'a15', { state: 'waiting' })], teams);
  const from = w.now;
  assert.ok(w.until(() => w.fig('s1:x').place === 'you' && !w.fig('s1:x').moving, 90000));
  assert.ok(w.now - from < 12000, `took ${w.now - from} ms`);
});

test('crew: a raised hand in the doorway moves to my desk when a spot is free', () => {
  const w = world();
  const people = [session('s1', { state: 'typing' }), ...['a', 'b', 'c'].map((n) => helper(n, 's1', 'r' + n, { state: 'typing' }))];
  w.update(people);
  w.update(people.map((p) => ({ ...p, state: 'waiting' })));
  w.run(30000);
  const atDoor = people.map((p) => p.id).filter((id) => w.fig(id).place === 'door');
  assert.equal(atDoor.length, 2);
  const atDesk = people.map((p) => p.id).filter((id) => w.fig(id).place === 'you');
  w.update(people.map((p) => (atDesk.includes(p.id) ? { ...p, state: 'typing' } : { ...p, state: 'waiting' })));
  w.run(30000);
  const now = people.map((p) => p.id).filter((id) => w.fig(id).place === 'you');
  assert.equal(now.length, 2, 'two at my desk again');
  assert.ok(now.every((id) => atDoor.includes(id)), 'those who waited in the doorway');
});

test('plan and crew: odd names of machines and agents do no harm', () => {
  for (const machine of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'a:b']) {
    const teams = JSON.parse(`{${JSON.stringify(machine)}: [{"name": "x", "about": "", "color": "", "hat": ""}]}`);
    const people = [session('s1', { machine })];
    const p = plan({ people, teams }, 420);
    assert.equal(p.floors.length, 1, machine);
    assert.ok(p.rooms.some((r) => r.sign === 'x'), 'the team of ' + machine);
    const w = world();
    w.crew.update({ people, teams }, w.now);
    w.run(3000);
    assert.equal(w.crew.figures().length, 1);
  }
  const people = [session('s1'), session('s2'), helper('1', 's1', 'builder'), helper('2', 's1', 'builder'), helper('3', 's1', 'builder:2'),
    helper('4', 's1', 'session'), helper('5', 's1', 'session:reviewer')];
  for (const names of [[], ['session', 'session:reviewer', 'builder:2', 'builder']]) {
    const p = plan({ people, teams: { pc: team(...names) } }, 640);
    const own = offices(p);
    assert.equal(new Set(p.rooms.map((r) => r.id)).size, p.rooms.length, 'ids are unique');
    for (const id of ['s1', 's2', 's1:1', 's1:2', 's1:3', 's1:4', 's1:5']) assert.equal(own.filter((r) => r.occupant === id).length, 1, id);
    assert.equal(own.find((r) => r.occupant === 's1:3').role, 'builder:2');
    assert.equal(own.find((r) => r.occupant === 's1:3').sign, 'builder:2');
    assert.equal(own.find((r) => r.occupant === 's1:2').sign, 'builder 2');
    assert.equal(own.find((r) => r.occupant === 's1:4').sign, 'session');
    assert.equal(own.find((r) => r.occupant === 's1:5').sign, 'session:reviewer');
    assert.equal(own.find((r) => r.occupant === 's1:4').role, 'session');
    assert.equal(own.filter((r) => r.role === 'claude').length, 2, 'two session offices');
    const again = plan({ people: people.slice(0, 5), teams: { pc: team(...names) } }, 640, p);
    assert.equal(again.rooms.find((r) => r.occupant === 's1:3').id, own.find((r) => r.occupant === 's1:3').id);
  }
});

test('crew: resize with the width it already has does nothing', () => {
  const w = world();
  w.update([session('s1', { state: 'typing' })]);
  w.update([session('s1', { state: 'typing' }), session('s2')]);
  w.run(500);
  const before = JSON.stringify(w.crew.figures());
  w.crew.resize(640);
  assert.equal(JSON.stringify(w.crew.figures()), before);
  assert.equal(w.fig('s2').moving, true);
});

// Every wall: a room is entered or left only through its bottom side, at one of its spots' x.
function wallWatcher(w) {
  const last = new Map();
  return () => {
    const rooms = w.crew.floor().rooms;
    for (const f of w.crew.figures()) {
      const before = last.get(f.id);
      last.set(f.id, { x: f.x, y: f.y });
      if (!before) continue;
      for (const r of rooms) {
        const within = (p) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
        if (within(before) === within(f)) continue;
        const door = r.spots.some((s) => Math.abs(s.x - f.x) < 0.01 && Math.abs(s.x - before.x) < 0.01 || Math.abs(s.x - before.x) < 0.01 && Math.abs(s.x - f.x) < 3.2);
        const bottom = Math.max(before.y, f.y) >= r.y + r.height - 0.01;
        assert.ok(door && bottom, `${f.id} walks through the wall of ${r.id} at ${f.x.toFixed(1)},${f.y.toFixed(1)}`);
      }
    }
  };
}

test('crew: nobody walks through a wall, with many people and hands going up at any moment', () => {
  for (const [width, seed] of [[420, 7], [640, 8], [228, 9]]) {
    const w = world({ width });
    const rand = rng(seed);
    const names = Array.from({ length: 12 }, (_, i) => 'agent' + i);
    const teams = { pc: team(...names) };
    let people = [session('s1', { state: 'typing' }), session('s2', { state: 'typing' })];
    w.update(people, teams);
    const watch = wallWatcher(w);
    const states = ['typing', 'reading', 'working', 'thinking', 'waiting', 'resting'];
    for (let step = 0; step < 240; step++) {          // 2 minutes, a change about every half second
      if (step % 10 === 0) {
        const roll = rand();
        if (roll < 0.3 && people.length < 14) people = [...people, helper('h' + step, 's1', rand() < 0.5 ? 'agent' + Math.floor(rand() * 12) : 'v' + step, { state: 'typing' })];
        else if (roll < 0.45 && people.length > 3) people = people.filter((_, i) => i !== 2);
        else {
          const i = Math.floor(rand() * people.length), state = states[Math.floor(rand() * states.length)];
          people = people.map((p, j) => (j === i ? { ...p, state, last: ['typing', 'reading', 'working'].includes(state) ? { state, at: step } : p.last } : p));
        }
        w.update(people, teams);
      }
      w.run(500, watch);
    }
  }
});

test('crew: the report of a leaving helper lasts 4 seconds', () => {
  const w = world();
  const s1 = session('s1', { state: 'typing' });
  w.update([s1, helper('h', 's1', 'builder')]);
  w.run(1000);
  w.update([s1]);
  assert.ok(w.until(() => w.fig('s1:h').place === 'visit' && !w.fig('s1:h').moving, 30000));
  const arrived = w.now;
  assert.ok(w.until(() => w.fig('s1:h').place === 'lift', 30000));
  const stayed = w.now - arrived;
  assert.ok(stayed >= 3950 && stayed <= 4200, `stayed ${stayed} ms`);
});

/* ---------- one person, one office (with the staff in front of the crew, like the page) ---------- */

const officeOf = (crew) => new Map(crew.floor().rooms.filter((r) => r.kind === 'office' && r.occupant).map((r) => [r.occupant, r]));
const noTwoOffices = (crew, label) => {
  const seen = new Set();
  for (const r of crew.floor().rooms) if (r.kind === 'office' && r.occupant) {
    assert.ok(!seen.has(r.occupant), `${label}: ${r.occupant} has two offices`);
    seen.add(r.occupant);
  }
};

test('plan: a page opened while a builder and a helper of the same name work shows "builder" and "builder 2" in every round', () => {
  const teams = { homelab: team('builder', 'reviewer', 'scout', 'tutor') };
  const boss = session('s', { machine: 'homelab' });
  const b1 = helper('1', 's', 'builder', { machine: 'homelab', state: 'typing' }), b2 = helper('2', 's', 'builder', { machine: 'homelab', state: 'typing' });
  const staff = new Staff(), crew = new Crew({ width: 352 });
  let count = null;
  for (const [round, state] of ['working', 'working', 'reading', 'working'].entries()) {
    crew.update({ people: staff.everyone({ people: [{ ...boss, state }, b1, b2], teams }), teams }, 1_000_000 + round * 1000);
    const mine = [...officeOf(crew).values()].filter((r) => r.role === 'builder');
    assert.deepEqual(mine.map((r) => [r.occupant, r.sign]).sort(), [['agent:homelab:builder', 'builder'], ['s:2', 'builder 2']], `round ${round}`);
    noTwoOffices(crew, `round ${round}`);
    const n = crew.floor().rooms.filter((r) => r.kind === 'office').length;
    assert.equal(count ?? n, n, `round ${round}: the number of offices`);
    count = n;
  }
});

test('plan: with made-up news, nobody has two offices and nobody who stays changes their office', () => {
  const next = rng(20261220);
  const chance = (p) => next() < p, pick = (list) => list[Math.floor(next() * list.length)];
  const machines = ['pc', 'homelab'], roles = ['builder', 'scout', 'tutor'];
  const sessions = ['s1', 's2', 's3'].map((id) => ({ id, machine: pick(machines), project: 'P' + id }));
  const helpers = Array.from({ length: 9 }, (_, i) => ({ id: `${pick(sessions).id}:h${i}`, role: pick(roles) }));
  const teams = { pc: ['builder'], homelab: ['builder', 'scout'] };
  let staff = new Staff(), crew = new Crew({ width: 352 }), last = null;
  for (let round = 0; round < 400; round++) {
    for (const m of machines) {                                  // agents join and leave the team
      if (chance(0.15)) { const r = pick(roles); teams[m] = teams[m].includes(r) ? teams[m].filter((x) => x !== r) : [...teams[m], r]; }
    }
    const here = sessions.filter(() => chance(0.8));
    const people = [
      ...here.map((s) => person({ id: s.id, machine: s.machine, project: s.project, state: pick(['working', 'reading', 'thinking']) })),
      ...helpers.filter((h) => here.some((s) => h.id.startsWith(s.id + ':')) && chance(0.6)).map((h) => {
        const parent = sessions.find((s) => h.id.startsWith(s.id + ':'));
        return person({ id: h.id, parent: parent.id, machine: parent.machine, role: h.role, state: 'typing' });
      }),
    ];
    const news = Object.fromEntries(machines.filter((m) => teams[m].length || chance(0.5)).map((m) => [m, team(...teams[m])]));
    if (chance(0.05)) { staff = new Staff(); crew = new Crew({ width: 352 }); last = null; }   // a new page is opened
    const everyone = staff.everyone({ people, teams: news }), listed = new Set(everyone.map((p) => p.id));
    crew.update({ people: everyone, teams: news }, 1_000_000 + round * 1000);
    noTwoOffices(crew, `round ${round}`);
    const now = new Map([...officeOf(crew)].filter(([id]) => listed.has(id)));   // somebody who was not in the news may have left the building for good
    if (last) for (const [id, old] of last) {
      const room = now.get(id);
      if (!room || room.id === old.id) continue;
      const back = old.id.startsWith('office:') && old.id.endsWith(':1') && now.get(`agent:${old.machine}:${old.role}`)?.id === old.id;   // the agent of the team takes their own office back
      assert.ok(back, `round ${round}: ${id} moved from ${old.id} (${old.sign}) to ${room.id} (${room.sign})`);
    }
    last = now;
  }
});
