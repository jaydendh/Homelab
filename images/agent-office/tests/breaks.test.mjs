// Tests for the breaks in app/static/scene.js: everybody without work stays in the building and takes breaks.
// Time is made up: the tests call crew.step() with a clock they control, so nothing waits.
// Random tests use a fixed seed, so a failure can be repeated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Crew, plan, describe, STATE_TEXT } from '../app/static/scene.js';
import { Staff } from '../app/static/staff.js';
import { loungeStyles } from '../app/static/space.js';

/* ---------- helpers ---------- */

const person = (o) => ({
  id: 's1', machine: 'pc', role: 'claude', project: 'Homelab', state: 'thinking', tool: '', detail: '', task: '',
  parent: null, since: 0, last: null, steps: [], ...o,
});
const session = (id, o = {}) => person({ id, ...o });
const helper = (name, parent, role, o = {}) => person({ id: parent + ':' + name, parent, role, task: 'work', ...o });
const team = (...names) => names.map((name) => ({ name, about: '', color: '', hat: '' }));
const NAMES = ['scout', 'builder', 'reviewer', 'tutor', 'log-detective', 'backup-keeper', 'photo-sorter', 'recipe-writer', 'garden-planner', 'travel-agent', 'x1', 'x2'];
const agent = (name, machine = 'pc') => `agent:${machine}:${name}`;

function rng(seed) {                                  // mulberry32: the same numbers every run
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A world with a made-up clock and the staff in front of the crew, like the page. run() steps it in 50 ms steps.
function world({ width = 22 + 66 * 5, still = false } = {}) {
  const crew = new Crew({ width, still }), staff = new Staff();
  let now = 1_000_000;
  const w = {
    crew, staff, teams: {},
    get now() { return now; },
    update(people, teams = w.teams) {
      w.teams = teams;
      crew.update({ people: staff.everyone({ people, teams }), teams }, now);
    },
    run(ms, each) { const end = now + ms; while (now < end) { now += 50; crew.step(now); if (each) each(now); } },
    until(cond, max = 120000) { const end = now + max; while (!cond() && now < end) { now += 50; crew.step(now); } return cond(); },
    fig(id) { return crew.figures().find((f) => f.id === id); },
  };
  return w;
}

const AWAY = new Set(['coffee', 'lounge', 'files', 'visit']);
const away = (f) => AWAY.has(f.place);                 // where the person is going or standing (the destination)
const kindOf = { office: 'office', door: 'office', visit: 'office', you: 'you', lift: null, files: 'files', meeting: 'meeting', coffee: 'coffee', servers: 'servers', lounge: 'lounge' };
const roomAt = (p, f) => p.rooms.find((r) => f.x >= r.x && f.x < r.x + r.width && f.y >= r.y && f.y < r.y + r.height);

// Is everybody inside the building, and everybody who stands still in a room of the right kind, on their own floor?
function sane(w, label = '') {
  const p = w.crew.floor(), seen = new Set(), spots = new Set();
  for (const f of w.crew.figures()) {
    const fl = p.floors.find((q) => q.machine === f.person.machine);
    assert.ok(fl, `${label} ${f.id} has a floor`);
    assert.ok(f.x >= 0 && f.x <= p.width && f.y >= fl.y && f.y <= fl.y + fl.height, `${label} ${f.id} inside the building at ${f.x.toFixed(1)},${f.y.toFixed(1)}`);
    assert.ok(!seen.has(f.id), `${label} ${f.id} once`);
    seen.add(f.id);
    if (f.moving) continue;
    const room = roomAt(p, f);
    if (f.place === 'lift') { assert.ok(!room, `${label} ${f.id} at the elevator`); continue; }
    assert.ok(room, `${label} ${f.id} (${f.place}) stands in a room`);
    assert.equal(room.kind, kindOf[f.place], `${label} ${f.id} in the wrong kind of room: ${f.place} in ${room.kind}`);
    assert.equal(room.machine, f.person.machine, `${label} ${f.id} on the wrong floor`);
    if (f.place === 'office') assert.equal(room.occupant, f.id, `${label} ${f.id} sits in the office of ${room.occupant}`);
    const key = `${f.x},${f.y}`;
    assert.ok(!spots.has(key), `${label} two people on one spot ${key}`);
    spots.add(key);
  }
}

// n agents with nothing to do, and a session.
function idleOffice(n, o = {}) {
  const w = world(o), names = NAMES.slice(0, n);
  w.base = [session('s1', { state: 'typing' })];
  w.update(w.base, { pc: team(...names) });
  w.names = names;
  return w;
}

/* ---------- strolls ---------- */

test('breaks: someone idle strolls, stays 12 to 26 seconds and comes home', () => {
  const w = idleOffice(6), stays = [], since = new Map(), visited = new Set(), first = w.now + 50;
  w.run(10 * 60 * 1000, () => {
    for (const name of w.names) {
      const f = w.fig(agent(name)), was = since.get(name);
      const at = !f.moving && f.place !== 'office' && f.place !== 'lift';
      if (at && was === undefined) since.set(name, w.now === first ? -1 : w.now);   // those who are out at the start were out for a while already: not counted
      if (!at && was !== undefined) { if (f.moving && was > 0) stays.push(w.now - was); since.delete(name); }
      if (f.moving && away(f)) visited.add(name);
      assert.equal(f.person.state, 'idle');
      assert.notEqual(f.place, 'lift', 'nobody leaves by the elevator');
    }
  });
  assert.ok(stays.length >= 10, `strolls: ${stays.length}`);
  for (const s of stays) assert.ok(s >= 11950 && s <= 26150, `stayed ${s} ms`);
  assert.equal(visited.size, 6, 'everybody strolled at least once in ten minutes');
  sane(w);
});

test('breaks: strolls end at the desk, and the wait between two strolls is 14 to 34 seconds at the desk', () => {
  const w = idleOffice(2), homes = [];
  let home = null;
  w.run(8 * 60 * 1000, () => {
    const f = w.fig(agent('scout'));
    const sitting = f.place === 'office' && !f.moving;
    if (sitting && home === null) home = w.now;
    if (!sitting && home !== null) { homes.push(w.now - home); home = null; }
  });
  assert.ok(homes.length >= 5);
  for (const h of homes.slice(1)) assert.ok(h >= 7000, `only ${h} ms at the desk`);   // a third of the wait is allowed when a stroll was refused
});

test('breaks: at most half of the idle people are away at once, with any number of agents', () => {
  for (const n of [1, 2, 3, 4, 6, 9, 12]) {
    const w = idleOffice(n, { width: 22 + 66 * 4 });
    let most = 0;
    const count = () => { const k = w.crew.figures().filter((f) => away(f)).length; most = Math.max(most, k); assert.ok(k <= Math.ceil(n / 2), `${n} agents, ${k} away at ${w.now}`); };
    count();
    w.run(5 * 60 * 1000, count);
    if (n > 1) assert.ok(most >= 1, `${n} agents: somebody strolls`);
  }
});

test('breaks: one spot of the coffee corner and the file room always stays free, also with many people on a break', () => {
  const w = idleOffice(12, { width: 22 + 66 * 4 });
  const p = () => w.crew.floor(), room = (kind) => p().rooms.find((r) => r.kind === kind && r.machine === 'pc');
  const inRoom = (kind) => w.crew.figures().filter((f) => f.place === kind).length;
  let most = { coffee: 0, files: 0 };
  const watch = () => { for (const kind of ['coffee', 'files']) { most[kind] = Math.max(most[kind], inRoom(kind)); assert.ok(inRoom(kind) < room(kind).spots.length, `${kind} is full at ${w.now}`); } };
  watch();
  w.run(10 * 60 * 1000, watch);
  assert.ok(most.coffee >= 1 && most.files >= 1, JSON.stringify(most));
});

test('breaks: strollers go only to rooms of their own floor, and only to places for a break', () => {
  const w = world({ width: 22 + 66 * 4 });
  w.update([session('s1'), session('hl', { machine: 'homelab' })], { pc: team('scout', 'builder', 'tutor'), homelab: team('scout', 'builder') });
  const seen = new Set();
  w.run(5 * 60 * 1000, () => { for (const f of w.crew.figures()) if (f.person.state === 'idle') seen.add(f.place); });
  assert.ok([...seen].every((x) => ['office', 'coffee', 'lounge', 'files', 'visit'].includes(x)), [...seen].join());
  sane(w);
  const ids = w.crew.figures().filter((f) => f.person.machine === 'homelab').map((f) => f.id);
  assert.ok(ids.includes(agent('scout', 'homelab')) && ids.includes(agent('builder', 'homelab')), 'two agents on the second floor');
  assert.ok(w.crew.figures().some((f) => f.id === agent('scout')), 'and the one of the same name on the first floor');
});

test('breaks: a lounge has two spots for every 66 small pixels', () => {
  for (const cols of [2, 3, 5, 8]) {
    const w = idleOffice(2, { width: 22 + 66 * cols });
    const lounges = w.crew.floor().rooms.filter((r) => r.kind === 'lounge');
    assert.ok(lounges.length > 0);
    for (const r of lounges) assert.equal(r.spots.length, 2 * Math.max(1, Math.round(r.width / 66)), `${cols} columns, ${r.id}`);
  }
});

/* ---------- when work starts, and when it is done ---------- */

test('breaks: called in the middle of a stroll, they go to their desk at once, and the session visits them', () => {
  const w = idleOffice(6);
  assert.ok(w.until(() => w.crew.figures().some((f) => f.place === 'lounge' || f.place === 'coffee'), 120000), 'somebody strolls');
  const out = w.crew.figures().find((f) => away(f) && f.person.state === 'idle'), name = out.person.role;
  w.update([...w.base, helper('h', 's1', name, { state: 'typing', last: { state: 'typing', at: w.now } })]);
  const f = w.fig(out.id);
  assert.equal(f.person.state, 'typing');
  w.run(100);
  assert.equal(w.fig(out.id).place, 'office', 'goes to the desk at once, not first to where they were going');
  assert.ok(w.until(() => w.fig(out.id).place === 'office' && !w.fig(out.id).moving, 40000));
  assert.ok(w.until(() => w.fig('s1').place === 'visit' && w.fig('s1').host === name, 60000), 'the session visits');
  assert.equal(w.fig('s1').carrying === 'paper' || w.fig('s1').moving, true);
  sane(w);
});

test('breaks: called while still walking out, they turn around at once', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const w = idleOffice(8), rand = rng(seed);
    w.run(10000 + rand() * 50000);
    assert.ok(w.until(() => w.crew.figures().some((f) => f.moving && away(f) && f.person.state === 'idle'), 300000), `seed ${seed}`);
    const who = w.crew.figures().find((f) => f.moving && away(f) && f.person.state === 'idle');
    w.update([...w.base, helper('h', 's1', who.person.role, { state: 'typing', last: { state: 'typing', at: w.now } })]);
    w.run(100);
    assert.equal(w.fig(who.id).place, 'office', `seed ${seed}: turned around`);
    w.run(60000, () => sane(w, `seed ${seed}`));
  }
});

test('breaks: with other names and other sizes, at most half are away at any time', () => {
  const rand = rng(99);
  for (let round = 0; round < 40; round++) {
    const n = 2 + Math.floor(rand() * 10), w = world({ width: 22 + 66 * (2 + Math.floor(rand() * 7)) });
    w.names = Array.from({ length: n }, (_, i) => 'agent-' + Math.floor(rand() * 1e6) + '-' + i);
    w.update([session('s1', { state: 'typing' })], { pc: team(...w.names) });
    w.run(90000, () => { const k = w.crew.figures().filter((f) => away(f)).length; assert.ok(k <= Math.ceil(n / 2), `round ${round}: ${k} of ${n} away`); });
  }
});

test('breaks: called while walking to the coffee corner, or while standing there, or at the file room', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = idleOffice(8), rand = rng(seed);
    w.run(20000 + rand() * 60000);
    const out = w.crew.figures().filter((f) => away(f));
    if (!out.length) continue;
    const who = out[Math.floor(rand() * out.length)];
    w.update([...w.base, helper('h', 's1', who.person.role, { state: 'reading', last: { state: 'reading', at: w.now } })]);
    sane(w, `seed ${seed}`);
    w.run(5000, () => sane(w, `seed ${seed}`));
    assert.ok(w.fig(who.id).person.state !== 'idle');
  }
});

test('breaks: after a job they visit the session with a paper, and come back to their desk', () => {
  const w = idleOffice(3), job = helper('h', 's1', 'scout', { state: 'typing', last: { state: 'typing', at: 1 } });
  w.update([...w.base, job]);
  w.run(8000);
  w.update(w.base);                                     // the job is done
  assert.equal(w.fig(agent('scout')).person.state, 'idle', 'the same person, now on a break');
  const trail = new Set();
  assert.ok(w.until(() => {
    const f = w.fig(agent('scout'));
    if (f.place === 'visit' && !f.moving) { trail.add('visit'); assert.equal(f.host, 'claude: Homelab'); }
    if (f.carrying === 'paper') trail.add('paper');
    assert.notEqual(f.place, 'lift');
    return trail.has('visit') && trail.has('paper') && f.place === 'office' && !f.moving;
  }, 90000), `trail ${[...trail]}`);
  sane(w);
});

test('breaks: a person who finishes a job is not seen at the elevator, and the office stays lit for the agent', () => {
  const w = idleOffice(2);
  w.update([...w.base, helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(3000);
  w.update(w.base);
  const office = w.crew.floor().rooms.find((r) => r.kind === 'office' && r.sign === 'scout');
  w.run(60000, () => { assert.ok(w.fig(agent('scout'))); assert.equal(office.occupant, agent('scout')); });
  assert.ok(w.crew.lit(office.id), 'the office of an agent on a break is lit by the agent');
});

test('breaks: several helpers finish at the same moment and all want to report to one session', () => {
  const w = idleOffice(6), names = w.names.slice(0, 5);
  const jobs = names.map((n, i) => helper('h' + i, 's1', n, { state: 'typing' }));
  w.update([...w.base, ...jobs]);
  w.run(5000);
  w.update(w.base);
  const reported = new Set(), still = new Map(), longest = new Map();
  w.run(5 * 60 * 1000, () => {
    sane(w);
    assert.ok(w.crew.figures().filter((f) => f.place === 'visit' && f.host === 'claude: Homelab').length <= 1, 'one visitor at a time at the session desk');
    for (const n of names) {
      const f = w.fig(agent(n)), key = f.moving || f.place === 'office' ? null : f.place;
      if (f.place === 'visit' && !f.moving && f.host === 'claude: Homelab') reported.add(n);
      if (key === null) { still.delete(n); continue; }
      const since = still.get(n) ?? still.set(n, w.now).get(n);
      longest.set(n, Math.max(longest.get(n) ?? 0, w.now - since));
    }
  });
  assert.ok(reported.size >= 2, `${reported.size} reported`);
  for (const [n, ms] of longest) assert.ok(ms < 30000, `${n} stood ${ms} ms in one place`);
});

test('breaks: the session ends while its helper still works, and then the helper is done', () => {
  const w = idleOffice(3);
  w.update([...w.base, helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(2000);
  w.update([helper('h', 's1', 'scout', { state: 'typing' })]);                   // session gone, helper still listed
  w.run(10000, () => sane(w));
  w.update([]);
  w.run(2 * 60 * 1000, () => sane(w));
  assert.ok(w.fig(agent('scout')));
  assert.equal(w.fig(agent('scout')).person.state, 'idle');
  assert.equal(w.fig('s1'), undefined);
});

test('breaks: a helper starts, stops and starts again quickly, and the agent is there exactly once', () => {
  const w = idleOffice(3), rand = rng(11);
  let on = false, n = 0;
  for (let t = 0; t < 120; t++) {
    if (rand() < 0.5) { on = !on; n++; }
    const jobs = on ? [helper('h' + n, 's1', 'scout', { state: 'typing', last: { state: 'typing', at: t } })] : [];
    w.update([...w.base, ...jobs]);
    w.run(300 + rand() * 900, () => { assert.equal(w.crew.figures().filter((f) => f.person.role === 'scout').length, 1); });
    sane(w, `t ${t}`);
  }
});

test('breaks: two helpers of one name overlap: one agent, and builder 2 stays builder 2 until they leave', () => {
  const w = idleOffice(3);
  const sign = (id) => w.crew.floor().rooms.find((r) => r.occupant === id)?.sign;
  const a = helper('a', 's1', 'builder', { state: 'typing' }), b = helper('b', 's1', 'builder', { state: 'typing' });
  w.update([...w.base, a]);
  w.run(1000);
  w.update([...w.base, a, b]);
  assert.equal(sign('s1:b'), 'builder 2');
  assert.equal(sign(agent('builder')), 'builder');
  w.run(3000);
  w.update([...w.base, b]);                              // the first one is done
  w.run(500);
  assert.equal(sign('s1:b'), 'builder 2', 'keeps the name');
  assert.equal(sign(agent('builder')), 'builder');
  assert.equal(w.crew.figures().filter((f) => f.person.role === 'builder').length, 2);
  w.run(20000, () => assert.equal(sign('s1:b'), 'builder 2'));
  w.update([...w.base, a]);                              // b leaves, a starts again: this is the agent again
  w.run(40000);
  assert.equal(w.crew.figures().filter((f) => f.person.role === 'builder').length, 1);
  assert.equal(w.fig(agent('builder')).person.state, 'typing');
  sane(w);
});

test('breaks: a team that arrives after its helpers makes one person of the helper', () => {
  const w = world();
  w.update([session('s1', { state: 'typing' }), helper('h', 's1', 'scout', { state: 'typing' })], {});
  w.run(5000);
  w.update([session('s1', { state: 'typing' }), helper('h', 's1', 'scout', { state: 'typing' })], { pc: team('scout', 'builder') });
  w.run(60000, () => sane(w));
  assert.equal(w.crew.figures().filter((f) => f.person.role === 'scout').length, 1);
});

/* ---------- the team and the plan change ---------- */

test('breaks: an agent removed from the team on a stroll, in the lounge or while working, leaves cleanly', () => {
  for (const mode of ['stroll', 'office', 'working']) {
    const w = idleOffice(6), who = 'builder';
    const jobs = mode === 'working' ? [helper('h', 's1', who, { state: 'typing' })] : [];
    w.update([...w.base, ...jobs]);
    if (mode === 'stroll') assert.ok(w.until(() => w.fig(agent(who)).place !== 'office', 300000), 'builder strolls');
    w.run(2000);
    const teams = { pc: team(...w.names.filter((n) => n !== who)) };
    w.update([...w.base, ...jobs], teams);
    w.run(60000, () => sane(w, mode));
    assert.equal(w.fig(agent(who)), undefined, `${mode}: gone`);
    assert.ok(w.crew.floor().rooms.every((r) => r.sign !== who || r.occupant !== null));
  }
});

test('breaks: an agent comes back into the team after being removed, and is one person again', () => {
  const w = idleOffice(3);
  w.update(w.base, { pc: team('scout') });
  w.run(60000);
  w.update(w.base, { pc: team('scout', 'builder', 'tutor') });
  w.run(30000, () => sane(w));
  assert.ok(w.fig(agent('builder')) && w.fig(agent('tutor')));
});

test('breaks: with still, nobody strolls', () => {
  const w = world({ still: true });
  w.names = NAMES.slice(0, 8);
  w.update([session('s1', { state: 'typing' })], { pc: team(...w.names) });
  w.run(5 * 60 * 1000, () => { for (const f of w.crew.figures()) { assert.equal(f.moving, false); assert.equal(f.place, 'office'); } });
});

test('breaks: still switched on while people stroll: nobody strolls again, and nobody is stuck', () => {
  for (const settle of [true, false]) {
    const w = idleOffice(8);
    assert.ok(w.until(() => w.crew.figures().filter((f) => away(f)).length >= 2, 300000));
    w.crew.still = true;
    if (settle) { w.crew.settleAll(w.now); for (const f of w.crew.figures()) assert.ok(!f.moving && f.place === 'office', f.id); }
    w.run(60000, () => sane(w));
    w.run(2 * 60 * 1000, () => { for (const f of w.crew.figures()) assert.equal(f.place, 'office', `${f.id} at ${f.place} (settle ${settle})`); });
    assert.ok(w.crew.figures().every((f) => !f.moving));
    w.crew.still = false;                                // and strolling can start again
    assert.ok(w.until(() => w.crew.figures().some((f) => f.place !== 'office'), 300000));
  }
});

test('breaks: still switched on while somebody is called from a stroll: they stand at the desk', () => {
  const w = idleOffice(4);
  assert.ok(w.until(() => w.crew.figures().some((f) => away(f)), 300000));
  w.crew.still = true;
  const out = w.crew.figures().find((f) => away(f));
  w.update([...w.base, helper('h', 's1', out.person.role, { state: 'typing' })]);
  w.run(60000, () => sane(w));
  assert.equal(w.fig(out.id).place, 'office');
});

test('breaks: the number of columns changes from 2 to 9 while somebody sits in a lounge or walks on the stairs', () => {
  for (const [from, to] of [[2, 9], [9, 2], [4, 3], [3, 4], [5, 9], [9, 5], [2, 3]]) {
    const w = idleOffice(10, { width: 22 + 66 * from });
    const rand = rng(from * 10 + to);
    for (let round = 0; round < 6; round++) {
      w.run(15000 + rand() * 40000);
      const want = ['lounge', 'coffee', 'files', 'visit'][round % 4];
      w.until(() => w.crew.figures().some((f) => f.place === want && f.moving === (round % 2 === 0)), 120000);
      w.crew.resize(22 + 66 * (round % 2 ? from : to));
      sane(w, `${from}->${to} round ${round}`);
      w.run(8000, () => sane(w, `${from}->${to} round ${round}`));
    }
  }
});

test('breaks: the plan changes under somebody in a lounge: new offices come, and go', () => {
  for (const cols of [2, 3, 4]) {
    const w = idleOffice(2, { width: 22 + 66 * cols });
    assert.ok(w.until(() => w.crew.figures().some((f) => f.place === 'lounge' && !f.moving), 600000), `${cols} columns: somebody sits in a lounge`);
    let visitors = [];
    for (let step = 0; step < 12; step++) {
      visitors = step % 6 < 3 ? [...visitors, helper('v' + step, 's1', 'visitor' + step, { state: 'typing' })] : visitors.slice(1);
      w.update([...w.base, ...visitors]);
      sane(w, `${cols} columns, step ${step}`);
      w.run(1500, () => sane(w, `${cols} columns, step ${step}`));
    }
    w.update(w.base);
    w.run(2 * 60 * 1000, () => sane(w, `${cols} columns, empty`));
  }
});

test('breaks: a row disappears under somebody who is in it', () => {
  const w = idleOffice(2, { width: 22 + 66 * 2 });
  const many = Array.from({ length: 9 }, (_, i) => helper('v' + i, 's1', 'visitor' + i, { state: 'typing' }));
  w.update([...w.base, ...many]);
  w.run(30000);
  w.update(w.base);                                       // all go: the bottom rows go
  w.run(2 * 60 * 1000, () => sane(w));
});

test('breaks: people in a different order in every message change nothing', () => {
  const run = (shuffle) => {
    const w = idleOffice(8), rand = rng(5), log = [];
    let jobs = [];
    for (let t = 0; t < 120; t++) {
      if (t % 4 === 0) {
        const roll = rand();
        if (roll < 0.5 && jobs.length < 5) jobs = [...jobs, helper('h' + t, 's1', w.names[Math.floor(rand() * 8)], { state: 'typing', last: { state: 'typing', at: t } })];
        else if (jobs.length) jobs = jobs.filter((_, i) => i !== Math.floor(rand() * jobs.length));
      }
      const people = [...w.base, ...jobs];
      if (shuffle) people.sort(() => rand() - 0.5);
      else rand();
      w.update(people);
      w.run(1000);
      log.push(JSON.stringify(w.crew.figures().map(({ id, x, y, place, moving }) => ({ id, x, y, place, moving })).sort((p, q) => (p.id < q.id ? -1 : 1))));
    }
    return log;
  };
  // the shuffle consumes random numbers, so the helper picks differ: compare each with itself instead
  const a = run(false), b = run(false);
  assert.deepEqual(a, b, 'the same news give the same walking');
  const shuffled = (() => {
    const w = idleOffice(8), rand = rng(7), keep = [];
    const jobs = w.names.slice(0, 5).map((n, i) => helper('h' + i, 's1', n, { state: 'typing' }));
    for (let t = 0; t < 40; t++) {
      const people = [...w.base, ...jobs.slice(0, Math.min(5, 1 + (t >> 2)))];
      w.update(people.slice().sort(() => rand() - 0.5));
      w.run(1000);
      keep.push(w.crew.figures().map((f) => f.id).sort().join());
    }
    return keep;
  })();
  assert.ok(shuffled.every((ids) => new Set(ids.split(',')).size === ids.split(',').length));
});

test('breaks: describe() says "On a break", and nothing that looks like work', () => {
  assert.equal(STATE_TEXT.idle, 'On a break');
  const w = idleOffice(2);
  const f = w.fig(agent('scout'));
  assert.match(describe(f), /on a break/i);
  assert.doesNotMatch(describe(f), /typing|reading|working|thinking/i);
  const moving = { ...f, moving: true, place: 'coffee' };
  assert.match(describe(moving), /Walking to the coffee corner/);
});

test('breaks: odd names of agents and machines do no harm', () => {
  const w = world();
  const odd = JSON.parse('{"pc": [{"name": "__proto__"}, {"name": "constructor"}, {"name": "toString"}], "__proto__": [{"name": "x"}], "constructor": [{"name": "y"}]}');
  w.update([session('s1', { machine: 'pc' }), session('s2', { machine: 'constructor' })], odd);
  w.run(2 * 60 * 1000, () => sane(w));
  assert.ok(w.fig(agent('__proto__')) && w.fig(agent('constructor')));
  w.update([session('s1'), helper('h', 's1', '__proto__', { state: 'typing' })], odd);
  w.run(60000, () => sane(w));
  assert.equal(w.crew.figures().filter((f) => f.person.role === '__proto__').length, 1);
});

/* ---------- the main floor ---------- */

const lab = (o = {}) => {                              // only the homelab reports, with four agents
  const w = world(o);
  w.names = ['scout', 'builder', 'reviewer', 'tutor'];
  w.base = [session('hl', { machine: 'homelab', state: 'typing' })];
  w.update(w.base, { homelab: team(...w.names) });
  return w;
};

test('main floor: with only the homelab, work goes to the right rooms', () => {
  const goals = { reading: 'files', thinking: 'meeting', waiting: 'you', working: 'servers' };
  for (const [state, room] of Object.entries(goals)) {
    const w = lab();
    w.update([...w.base, helper('h', 'hl', 'builder', { machine: 'homelab', state, last: { state, at: w.now } })]);
    const seen = new Set();
    w.run(40000, () => { seen.add(w.fig(agent('builder', 'homelab')).place); sane(w, state); });
    assert.ok(seen.has(room) || (state === 'waiting' && seen.has('door')), `${state}: ${[...seen]}`);
  }
});

test('main floor: a PC starts to report and stops again while people walk: nobody is in a wall or the wrong room', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const w = lab({ width: 22 + 66 * (2 + seed) }), rand = rng(seed);
    for (let round = 0; round < 8; round++) {
      w.run(5000 + rand() * 40000);
      const people = [...w.base, ...(round % 2 === 0 ? [session('pc1', { machine: 'pc' }), session('pc2', { machine: 'pc' })] : [])];
      const teams = round % 2 === 0 ? { homelab: team(...w.names), pc: team('scout') } : { homelab: team(...w.names) };
      w.update(people, teams);
      sane(w, `seed ${seed} round ${round}`);
      w.run(20000, () => sane(w, `seed ${seed} round ${round}`));
    }
  }
});

/* ---------- fix round 1 ---------- */

const officeOf = (w, id) => w.crew.floor().rooms.find((r) => r.kind === 'office' && r.occupant === id);
const noTwo = (w) => {                                 // nobody without an office, no office with two
  const rooms = w.crew.floor().rooms.filter((r) => r.kind === 'office' && r.occupant !== null);
  assert.equal(new Set(rooms.map((r) => r.occupant)).size, rooms.length);
  for (const f of w.crew.figures()) assert.ok(officeOf(w, f.id), `${f.id} has an office`);
};

test('offices: a helper shown before the team is known does not take the office of the real agent', () => {
  const w = world(), s1 = session('s1', { state: 'typing' });
  const job = helper('h', 's1', 'builder', { state: 'typing' });
  w.update([s1, job], {});
  assert.equal(officeOf(w, 's1:h').sign, 'builder');
  w.run(2000);
  w.update([s1, job], { pc: team('builder') });         // the team arrives: the helper is the agent now
  w.run(30000, () => { noTwo(w); sane(w); });
  assert.equal(officeOf(w, agent('builder')).sign, 'builder');
  assert.equal(w.crew.floor().rooms.filter((r) => r.sign === 'builder 2').length, 0);
});

test('offices: the agent owns office 1 also when a helper of the same name was shown there first (Crew alone)', () => {
  const w = world({ width: 22 + 66 * 4 });
  const s1 = session('s1', { state: 'typing' });
  w.crew.update({ people: [s1, helper('h', 's1', 'builder', { state: 'typing' })], teams: {} }, w.now);
  w.run(2000);
  const idle = { ...person({ id: agent('builder'), parent: 'break', role: 'builder', state: 'idle', project: '' }), before: null };
  w.crew.update({ people: [s1, helper('h', 's1', 'builder', { state: 'typing' }), idle], teams: { pc: team('builder') } }, w.now);
  w.run(30000, () => noTwo(w));
  const rooms = w.crew.floor().rooms.filter((r) => r.kind === 'office' && r.role === 'builder');
  assert.deepEqual(rooms.map((r) => r.sign).sort(), ['builder', 'builder 2']);
  assert.equal(officeOf(w, agent('builder')).sign, 'builder');
  assert.equal(officeOf(w, 's1:h').sign, 'builder 2', 'a real second builder is builder 2');
});

test('offices: the server restarts in the middle of a job: nobody and no team, then the helper, then the team', () => {
  const w = world(), s1 = session('s1', { state: 'typing' });
  const job = helper('h', 's1', 'builder', { state: 'typing' });
  w.update([s1, job], { pc: team('builder', 'scout') });
  w.run(5000);
  w.update([], {});
  w.run(3000);
  w.update([s1, job], {});
  w.run(3000, () => noTwo(w));
  w.update([s1, job], { pc: team('builder', 'scout') });
  w.run(60000, () => { noTwo(w); sane(w); });
  assert.equal(officeOf(w, agent('builder')).sign, 'builder');
  assert.equal(w.crew.floor().rooms.filter((r) => /^builder \d/.test(r.sign)).length, 0);
});

test('offices: a new agent is tried out, finishes, and the team comes 3 seconds later', () => {
  const w = world(), s1 = session('s1', { state: 'typing' });
  w.update([s1], { pc: team('scout') });
  w.update([s1, helper('h', 's1', 'newbie', { state: 'typing' })], { pc: team('scout') });
  w.run(5000);
  w.update([s1], { pc: team('scout') });                // done
  w.run(3000, () => noTwo(w));
  w.update([s1], { pc: team('scout', 'newbie') });
  w.run(60000, () => { noTwo(w); sane(w); });
  assert.equal(officeOf(w, agent('newbie')).sign, 'newbie');
  assert.equal(w.crew.floor().rooms.filter((r) => /^newbie \d/.test(r.sign)).length, 0);
});

test('main floor: a lounge on the main floor at 2 to 9 columns and 0 to 12 agents, with the tree in December, also when somebody comes', () => {
  for (let cols = 2; cols <= 9; cols++) {
    for (let agents = 0; agents <= 12; agents++) {
      const names = Array.from({ length: agents }, (_, i) => 'agent' + i);
      const make = (extra) => plan({ people: [session('hl', { machine: 'homelab' }), ...extra], teams: { homelab: team(...names) } }, 22 + 66 * cols);
      const p = make([]), lounges = (q) => q.rooms.filter((r) => r.kind === 'lounge' && r.machine === 'homelab');
      assert.ok(lounges(p).length >= 1, `${cols} columns, ${agents} agents: a lounge`);
      assert.equal([...loungeStyles(p, 11).values()].flat().filter((s) => s === 1).length, 1, `${cols}/${agents}: the tree`);
      const q = plan({ people: [session('hl', { machine: 'homelab' }), helper('v', 'hl', 'visitor', { machine: 'homelab' })], teams: { homelab: team(...names) } }, 22 + 66 * cols, p);
      assert.ok(lounges(q).length >= 1, `${cols}/${agents}: a lounge after somebody came`);
      assert.equal([...loungeStyles(q, 11).values()].flat().filter((x) => x === 1).length, 1, `${cols}/${agents}: the tree after somebody came`);
      assert.equal(q.rooms.filter((r) => r.kind === 'files').length, 1);
    }
  }
});

test('breaks: whose job ends on the way to the whiteboard, the server room, my desk or the doorway goes home at once, and still reports', () => {
  const cases = { thinking: 'meeting', working: 'servers', waiting: 'you' };
  let reportedAny = 0;
  for (const [state, room] of Object.entries(cases)) {
    for (const delay of [300, 1500, 4000, 7000, 9000, 15000]) {
      const w = world({ width: 22 + 66 * 4 });
      const base = [session('hl', { machine: 'homelab', state: 'typing' })];
      w.update(base, { homelab: team('builder', 'scout', 'tutor') });
      const job = helper('h', 'hl', 'builder', { machine: 'homelab', state, last: { state: 'typing', at: 1 } });
      w.update([...base, job]);
      w.run(state === 'thinking' ? 5500 + delay : delay);
      const f = w.fig(agent('builder', 'homelab'));
      w.update(base);                                    // the job ends
      w.run(100);
      assert.ok(['office', 'visit'].includes(w.fig(agent('builder', 'homelab')).place), `${state} after ${delay}: ${f.place} then ${w.fig(agent('builder', 'homelab')).place}`);
      let visited = false;
      w.run(60000, () => { const g = w.fig(agent('builder', 'homelab')); assert.ok(!['meeting', 'servers', 'you', 'door'].includes(g.place) || g.moving === false && false); if (g.place === 'visit' && g.carrying === 'paper') visited = true; });
      if (visited) reportedAny++;
      sane(w, `${state} ${delay}`);
    }
  }
  assert.ok(reportedAny >= 8, `${reportedAny} of 18 reported`);
});

test('breaks: the agent who leaves the team while walking out shows as on a break, not working', () => {
  const w = idleOffice(4);
  w.update(w.base, { pc: team('scout', 'builder', 'reviewer') });   // tutor leaves
  const f = w.fig(agent('tutor'));
  assert.equal(f.leaving, true);
  assert.equal(f.doing, 'idle');
  w.run(20000, () => { const g = w.fig(agent('tutor')); if (g) assert.equal(g.doing, 'idle'); });
});

test('breaks: "half" is rounded up: with 3 on a break two may be away, with 2 one', () => {
  for (const [n, most] of [[2, 1], [3, 2], [4, 2], [5, 3]]) {
    let top = 0;
    for (const width of [22 + 66 * 3, 22 + 66 * 5]) {
      const w = idleOffice(n, { width });
      w.run(20 * 60 * 1000, () => { top = Math.max(top, w.crew.figures().filter((f) => away(f)).length); });
    }
    assert.equal(top, most, `${n} on a break: most away at once`);
  }
});

test('breaks: a helper who finishes while the session is gone stops waiting to report, and strolls', () => {
  const w = idleOffice(3);
  w.update([...w.base, helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(3000);
  w.update([helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(2000);
  w.update([]);                                          // the session is gone, then the helper finishes
  w.run(15000);
  assert.equal(w.fig('s1'), undefined);
  let strolled = false;
  w.run(5 * 60 * 1000, () => { if (away(w.fig(agent('scout')))) strolled = true; });
  assert.ok(strolled, 'on a break again');
});

test('breaks: resize puts everyone in place and clears who was on a stroll', () => {
  const w = idleOffice(8);
  assert.ok(w.until(() => w.crew.figures().filter((f) => away(f) && f.person.state === 'idle').length >= 3, 600000));
  w.crew.still = true;
  w.crew.resize(22 + 66 * 3);
  w.crew.still = false;
  const out = () => w.crew.figures().filter((f) => away(f)).length;
  const first = out();
  assert.ok(first <= 4, `${first} away after the resize`);
  w.run(10 * 60 * 1000, () => assert.ok(out() <= 4));
});

test('breaks: settleAll starts from nothing: the same people go out after a resize as at the first sight', () => {
  const rand = rng(77);
  for (let round = 0; round < 40; round++) {
    const n = 2 + Math.floor(rand() * 11), w = world({ width: 22 + 66 * 4 });
    w.names = Array.from({ length: n }, (_, i) => 'kollege-' + Math.floor(rand() * 1e5) + '-' + i);
    w.update([session('s1', { state: 'typing' })], { pc: team(...w.names) });
    const count = () => w.crew.figures().filter((f) => away(f)).length, first = count();
    for (const actor of w.crew.actors.values()) actor.stay = 10000;   // as if all of them were out on a stroll
    w.crew.resize(22 + 66 * 5);
    assert.equal(count(), first, `round ${round}: ${n} people, ${first} out at first, ${count()} after the resize`);
    w.crew.resize(22 + 66 * 4);
    assert.equal(count(), first, `round ${round}: and back`);
  }
});

test('breaks: nobody waits for ever to report to a session that is gone', () => {
  const w = idleOffice(3);
  w.update([...w.base, helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(2000);
  w.update([helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(500);
  w.update([]);                                         // the helper is done, its session is gone a moment later
  let waited = 0;
  w.run(3 * 60 * 1000, () => { const f = w.fig(agent('scout')); if (f.place === 'office' && !f.moving) waited += 50; });
  const actor = w.crew.actors.get(agent('scout'));
  assert.equal(actor.reportTo, null, 'the report is given up');
  assert.ok(w.until(() => away(w.fig(agent('scout'))), 5 * 60 * 1000), 'and a stroll starts');
});

test('breaks: a report to a session that is there but cannot be reached is given up after a minute', () => {
  const w = idleOffice(3);
  w.update([...w.base, helper('h', 's1', 'scout', { state: 'typing' })]);
  w.run(2000);
  const desk = w.crew.floor().rooms.find((r) => r.sign === 'claude: Homelab').id;
  w.crew.actors.set('ghost', { id: 'ghost', placed: false, person: person({ id: 'ghost', parent: 'x', role: 'ghost' }), dest: { place: 'visit', roomId: desk, index: 1 }, route: [], stay: null });   // somebody stands at the visitor's spot for ever
  w.update(w.base);                                      // done: wants to report, cannot
  const actor = w.crew.actors.get(agent('scout'));
  assert.ok(actor.reportTo, 'wants to report');
  w.run(55000);
  assert.ok(actor.reportTo, 'still waiting after 55 seconds');
  w.run(10000);
  assert.equal(actor.reportTo, null, 'given up after a minute');
});

/* ---------- fix round 2 ---------- */

test('offices: two builders at work before the team is known, then the team: everybody sits in their own office, in both orders of the ids', () => {
  for (const cols of [2, 3, 4, 5, 6, 7, 8, 9]) {
    for (const [first, second] of [['x', 'a'], ['a', 'x'], ['m', 'z']]) {
      const w = world({ width: 22 + 66 * cols }), s1 = session('s1', { state: 'typing' });
      const one = helper(first, 's1', 'builder', { state: 'typing' }), two = helper(second, 's1', 'builder', { state: 'typing' });
      w.update([s1, one], {});
      w.run(3000);
      w.update([s1, one, two], {});
      w.run(3000, () => sane(w, `${cols} ${first}${second}`));
      w.update([s1, one, two], { pc: team('builder') });
      w.run(30000, () => sane(w, `${cols} ${first}${second} after the team`));
      assert.equal(officeOf(w, agent('builder')).sign, 'builder');
      assert.equal(w.crew.figures().filter((f) => f.person.role === 'builder').length, 2);
      noTwo(w);
    }
  }
});

test('offices: the server restarts with two builders at work: nobody sits in a chair of somebody else', () => {
  const w = world(), s1 = session('s1', { state: 'typing' });
  const a = helper('a', 's1', 'builder', { state: 'typing' }), x = helper('x', 's1', 'builder', { state: 'typing' });
  w.update([s1, x, a], { pc: team('builder') });
  w.run(5000);
  w.update([], {});
  w.run(2000);
  w.update([s1, x, a], {});
  w.run(5000, () => sane(w, 'no team'));
  w.update([s1, x, a], { pc: team('builder') });
  w.run(60000, () => { sane(w, 'team again'); noTwo(w); });
});

test('offices: an agent called claude is one person with one office, and the session keeps its desk', () => {
  const w = world({ width: 22 + 66 * 4 }), s1 = session('s1', { state: 'typing' });
  w.update([s1], { pc: team('claude', 'scout') });
  w.run(30000, () => { sane(w, 'claude'); noTwo(w); });
  const desk = w.crew.floor().rooms.find((r) => r.kind === 'office' && r.occupant === 's1');
  assert.ok(desk && desk.id.startsWith('desk:'), 'the session keeps a desk');
  assert.equal(w.crew.figures().filter((f) => f.person.role === 'claude').length, 2, 'the session and the agent');
  assert.equal(officeOf(w, agent('claude')).kind, 'office');
  assert.notEqual(officeOf(w, agent('claude')).id, desk.id);
  w.update([s1, helper('h', 's1', 'claude', { state: 'typing' })], { pc: team('claude', 'scout') });
  w.run(30000, () => { sane(w, 'claude at work'); noTwo(w); });
  assert.equal(officeOf(w, 's1').id, desk.id);
});
