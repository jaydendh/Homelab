// Tests for app/static/staff.js: the agents of every team are always in the building.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Staff } from '../app/static/staff.js';

const person = (o) => ({
  id: 's1', machine: 'pc', role: 'claude', project: 'Homelab', state: 'thinking', tool: '', detail: '', task: '',
  parent: null, since: 0, last: null, steps: [], ...o,
});
const session = (id, o = {}) => person({ id, ...o });
const helper = (name, parent, role, o = {}) => person({ id: parent + ':' + name, parent, role, task: 'job of ' + role, steps: [{ text: 'step of ' + name }], ...o });
const team = (...names) => names.map((name) => ({ name, about: '', color: '', hat: '' }));
const ids = (list) => list.map((p) => p.id).sort();
const idOf = (staff, input, id) => staff.everyone(input).find((p) => p.id === id);

function deepFreeze(x) { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(deepFreeze); } return x; }

test('staff: an agent has the same id before, during and after a job', () => {
  const staff = new Staff(), teams = { pc: team('scout', 'builder') }, s1 = session('s1');
  const before = staff.everyone({ people: [s1], teams });
  assert.deepEqual(ids(before), ['agent:pc:builder', 'agent:pc:scout', 's1']);
  const during = staff.everyone({ people: [s1, helper('h1', 's1', 'scout')], teams });
  assert.deepEqual(ids(during), ['agent:pc:builder', 'agent:pc:scout', 's1'], 'no second scout');
  const scout = during.find((p) => p.id === 'agent:pc:scout');
  assert.equal(scout.state, 'thinking');
  assert.equal(scout.parent, 's1');
  assert.equal(scout.role, 'scout');
  const after = staff.everyone({ people: [s1], teams });
  assert.deepEqual(ids(after), ['agent:pc:builder', 'agent:pc:scout', 's1']);
});

test('staff: an agent without work is idle, on a break, with nothing that looks like work', () => {
  const staff = new Staff();
  const agent = staff.everyone({ people: [], teams: { pc: team('scout') } })[0];
  assert.equal(agent.state, 'idle');
  assert.equal(agent.parent, 'break');
  assert.equal(agent.machine, 'pc');
  assert.equal(agent.role, 'scout');
  assert.equal(agent.task, '');
  assert.deepEqual(agent.steps, []);
  assert.equal(agent.last, null);
  assert.equal(agent.before, null);
});

test('staff: a second helper with the same name keeps an id of their own, also after the first has finished', () => {
  const staff = new Staff(), teams = { pc: team('builder') }, s1 = session('s1');
  const a = helper('a', 's1', 'builder'), b = helper('b', 's1', 'builder');
  staff.everyone({ people: [s1, a], teams });
  assert.deepEqual(ids(staff.everyone({ people: [s1, a, b], teams })), ['agent:pc:builder', 's1', 's1:b']);
  assert.equal(idOf(staff, { people: [s1, a, b], teams }, 'agent:pc:builder').task, 'job of builder');
  const later = staff.everyone({ people: [s1, b], teams });
  assert.deepEqual(ids(later), ['agent:pc:builder', 's1', 's1:b'], 'b is not taken over');
  assert.equal(later.find((p) => p.id === 'agent:pc:builder').state, 'idle');
  assert.equal(later.find((p) => p.id === 's1:b').state, 'thinking');
  assert.deepEqual(ids(staff.everyone({ people: [s1], teams })), ['agent:pc:builder', 's1']);
});

test('staff: two helpers at once, in a different order each time, always the same one is the agent', () => {
  const staff = new Staff(), teams = { pc: team('builder') }, s1 = session('s1');
  const a = helper('a', 's1', 'builder', { task: 'A' }), b = helper('b', 's1', 'builder', { task: 'B' });
  const tasks = [];
  for (const order of [[a, b], [b, a], [a, b], [b, a]]) tasks.push(idOf(staff, { people: [s1, ...order], teams }, 'agent:pc:builder').task);
  assert.deepEqual(new Set(tasks).size, 1, tasks.join());
  const again = new Staff();
  const first = idOf(again, { people: [s1, b, a], teams }, 'agent:pc:builder').task;
  assert.equal(first, tasks[0], 'the order of the first message does not matter either');
});

test('staff: a new helper with the same name takes over at once when the old one has finished in the same message', () => {
  const staff = new Staff(), teams = { pc: team('scout') }, s1 = session('s1');
  staff.everyone({ people: [s1, helper('a', 's1', 'scout')], teams });
  const out = staff.everyone({ people: [s1, helper('b', 's1', 'scout')], teams });
  assert.deepEqual(ids(out), ['agent:pc:scout', 's1']);
  assert.equal(out.find((p) => p.id === 'agent:pc:scout').state, 'thinking');
});

test('staff: `before` holds the last task and steps, and only while there is no job', () => {
  const staff = new Staff(), teams = { pc: team('scout') }, s1 = session('s1');
  const steps = [{ text: 'Reading a.py' }, { text: 'Reading b.py' }];
  staff.everyone({ people: [s1, helper('h', 's1', 'scout', { task: 'first', steps: [] })], teams });
  staff.everyone({ people: [s1, helper('h', 's1', 'scout', { task: 'find it', steps })], teams });
  const idle = idOf(staff, { people: [s1], teams }, 'agent:pc:scout');
  assert.deepEqual(idle.before, { task: 'find it', steps });
  assert.equal(idle.task, '');
  assert.deepEqual(idle.steps, []);
  assert.deepEqual(idOf(staff, { people: [s1], teams }, 'agent:pc:scout').before, { task: 'find it', steps }, 'stays');
  const busy = idOf(staff, { people: [s1, helper('h2', 's1', 'scout', { task: 'next', steps: [] })], teams }, 'agent:pc:scout');
  assert.equal(busy.task, 'next');
  assert.ok(!busy.before, 'no `before` while working');
});

test('staff: a helper whose steps, last or task are missing is no problem', () => {
  const staff = new Staff(), teams = { pc: team('scout') }, s1 = session('s1');
  const bare = { id: 's1:x', machine: 'pc', parent: 's1', role: 'scout', state: 'typing' };
  const agent = idOf(staff, { people: [s1, bare], teams }, 'agent:pc:scout');
  assert.equal(agent.state, 'typing');
  const idle = idOf(staff, { people: [s1], teams }, 'agent:pc:scout');
  assert.deepEqual(idle.before.steps, []);
  assert.ok(idle.before.task === '' || idle.before.task === undefined || idle.before.task === null, 'no made-up task');
  assert.equal(idle.state, 'idle');
});

test('staff: an agent who leaves the team is gone, and one who comes back has no old task', () => {
  const staff = new Staff(), s1 = session('s1');
  staff.everyone({ people: [s1, helper('h', 's1', 'scout')], teams: { pc: team('scout', 'tutor') } });
  assert.deepEqual(ids(staff.everyone({ people: [s1], teams: { pc: team('tutor') } })), ['agent:pc:tutor', 's1']);
  assert.deepEqual(ids(staff.everyone({ people: [s1], teams: {} })), ['s1']);
  assert.deepEqual(ids(staff.everyone({ people: [s1], teams: undefined })), ['s1'], 'no teams at all');
  const back = idOf(staff, { people: [s1], teams: { pc: team('scout') } }, 'agent:pc:scout');
  assert.equal(back.before, null);
});

test('staff: an agent removed from the team while working: the helper stays, under the own id', () => {
  const staff = new Staff(), s1 = session('s1'), h = helper('h', 's1', 'scout');
  assert.ok(idOf(staff, { people: [s1, h], teams: { pc: team('scout') } }, 'agent:pc:scout'));
  const out = staff.everyone({ people: [s1, h], teams: { pc: [] } });
  assert.deepEqual(ids(out), ['s1', 's1:h']);
});

test('staff: a team that arrives after its helpers: the helper becomes the agent, there is one scout', () => {
  const staff = new Staff(), s1 = session('s1'), h = helper('h', 's1', 'scout');
  assert.deepEqual(ids(staff.everyone({ people: [s1, h], teams: {} })), ['s1', 's1:h']);
  const out = staff.everyone({ people: [s1, h], teams: { pc: team('scout') } });
  assert.deepEqual(ids(out), ['agent:pc:scout', 's1'], 'not a visitor and an idle copy');
  assert.equal(out.find((p) => p.id === 'agent:pc:scout').state, 'thinking');
});

test('staff: a team that arrives with a second helper of the same name: the first is the agent, the second a visitor', () => {
  const staff = new Staff(), s1 = session('s1');
  const people = [s1, helper('a', 's1', 'scout'), helper('b', 's1', 'scout')];
  const out = staff.everyone({ people, teams: { pc: team('scout') } });
  assert.deepEqual(ids(out), ['agent:pc:scout', 's1', 's1:b']);
});

test('staff: the same name on two machines gives two agents, and helpers go to their own machine', () => {
  const staff = new Staff(), teams = { pc: team('scout'), homelab: team('scout') };
  const s1 = session('s1'), hl = session('hl', { machine: 'homelab' });
  const out = staff.everyone({ people: [s1, hl, helper('h', 'hl', 'scout', { machine: 'homelab', task: 'cluster' })], teams });
  assert.deepEqual(ids(out), ['agent:homelab:scout', 'agent:pc:scout', 'hl', 's1']);
  assert.equal(out.find((p) => p.id === 'agent:homelab:scout').task, 'cluster');
  assert.equal(out.find((p) => p.id === 'agent:pc:scout').state, 'idle');
  const other = staff.everyone({ people: [s1, hl], teams });
  assert.equal(other.find((p) => p.id === 'agent:homelab:scout').before.task, 'cluster');
  assert.equal(other.find((p) => p.id === 'agent:pc:scout').before, null, 'not the other machine\'s task');
});

test('staff: a session that ends while its helper still works: the helper keeps the agent', () => {
  const staff = new Staff(), teams = { pc: team('scout') }, s1 = session('s1'), h = helper('h', 's1', 'scout');
  staff.everyone({ people: [s1, h], teams });
  const out = staff.everyone({ people: [h], teams });
  assert.deepEqual(ids(out), ['agent:pc:scout']);
  assert.equal(out[0].state, 'thinking');
  assert.deepEqual(ids(staff.everyone({ people: [], teams })), ['agent:pc:scout']);
});

test('staff: people of a machine without a team come through unchanged', () => {
  const staff = new Staff(), s1 = session('s1'), hl = session('hl', { machine: 'homelab' }), h = helper('h', 'hl', 'scout', { machine: 'homelab' });
  const out = staff.everyone({ people: [s1, hl, h], teams: { pc: team('tutor') } });
  for (const p of [hl, h]) assert.deepEqual(out.find((q) => q.id === p.id), p);
  assert.deepEqual(out.find((q) => q.id === 's1'), s1);
});

test('staff: it does not change what it was given, also with deep freezing', () => {
  const staff = new Staff();
  const input = deepFreeze({ people: [session('s1'), helper('h', 's1', 'scout')], teams: { pc: team('scout', 'tutor') } });
  const copy = JSON.stringify(input);
  staff.everyone(input);
  staff.everyone({ people: input.people.slice(0, 1), teams: input.teams });
  staff.everyone(input);
  assert.equal(JSON.stringify(input), copy);
});

test('staff: names and machines from outside do no harm', () => {
  for (const odd of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'a:b', '', 'x y', '../..', '%']) {
    const staff = new Staff();
    const teams = JSON.parse(JSON.stringify({ pc: team(odd, 'scout') }).replace('"pc"', '"pc"'));
    const s1 = session('s1'), h = helper('h', 's1', odd);
    const out = staff.everyone({ people: [s1, h], teams });
    assert.equal(out.filter((p) => p.role === odd).length, 1, odd);
    assert.equal(out.find((p) => p.role === odd).state, 'thinking', odd);
    assert.equal(new Set(out.map((p) => p.id)).size, out.length, `ids are unique: ${odd}`);
    assert.equal(staff.everyone({ people: [s1], teams }).find((p) => p.role === odd).state, 'idle', odd);
    // a machine with that name, from JSON like the server sends it
    const wire = JSON.parse(`{"${odd.replace(/["\\]/g, '')}": [{"name": "scout"}]}`);
    const m = Object.keys(wire)[0];
    const out2 = new Staff().everyone({ people: [session('s9', { machine: m })], teams: wire });
    assert.equal(out2.filter((p) => p.role === 'scout').length, 1, 'machine ' + odd);
    assert.equal(Object.prototype.polluted, undefined);
  }
});

test('staff: two machines whose names look alike do not share ids', () => {
  const out = new Staff().everyone({ people: [], teams: { 'a:b': team('c'), a: team('b:c') } });
  assert.equal(new Set(out.map((p) => p.id)).size, 2);
});
