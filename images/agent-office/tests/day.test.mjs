// A long made-up day without a screen: is everybody always somewhere sensible?
// The news are random but start from a fixed number, so that a failure can be repeated:
//   DAY_SEED=1234 node --test tests/day.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Crew } from '../app/static/scene.js';
import { Staff } from '../app/static/staff.js';
import { place, heading, sits, terraces, STRIP, DROP, U } from '../app/static/space.js';

const SEED = Number(process.env.DAY_SEED ?? 20261219);
const HALL = 22;
const pcNames = ['scout', 'builder', 'reviewer', 'tutor', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6'], labNames = ['scout', 'builder', 'reviewer', 'tutor'];
const both = { pc: pcNames.map((name) => ({ name, color: '', hat: '' })), homelab: [{ name: 'scout' }] };
const labOnly = { homelab: ['scout', 'builder', 'reviewer', 'tutor'].map((name) => ({ name, color: '', hat: '' })) };
const kindOf = { office: 'office', door: 'office', visit: 'office', you: 'you', lift: null, files: 'files', meeting: 'meeting', coffee: 'coffee', servers: 'servers', lounge: 'lounge' };

for (const [cols, only] of [[2, false], [3, false], [5, false], [7, false], [3, true], [6, true]]) {
  test(`day: 45 minutes of random news with ${cols} columns${only ? ', only the homelab' : ''} (seed ${SEED})`, () => {
    const teams = only ? labOnly : both, names = only ? labNames : pcNames;
    let state = SEED + cols;
    const rnd = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
    const problems = [];
    const bad = (t, ...what) => { if (problems.length < 12) problems.push(`t ${t}: ${what.join(' ')}`); };

    const crew = new Crew({ width: HALL + 66 * cols }), staff = new Staff(), live = new Map();
    const add = (id, machine, parent, role) => live.set(id, { id, machine, parent, role, project: 'x', state: 'thinking', task: '', steps: [], last: null });
    if (only) add('s3', 'homelab', null, 'claude'); else { add('s1', 'pc', null, 'claude'); add('s2', 'pc', null, 'claude'); add('s3', 'homelab', null, 'claude'); }
    let now = 1e6, n = 0;
    let teamOff = 0, lastKnown = 0;                    // the office server restarts now and then: for a while nobody knows the teams
    const news = () => {                               // the people in another order every time, like the server may send them
      const people = [...live.values()].map((p) => ({ ...p })).sort(() => rnd(3) - 1);
      const known = now >= teamOff ? teams : {};
      crew.update({ people: staff.everyone({ people, teams: known }), teams: known }, now);
    };
    news();
    const last = new Map();
    for (let t = 0; t < 45 * 60 * 1000; t += 50) {
      now += 50;
      if (t % 1500 === 0) {
        const all = [...live.values()], p = all[rnd(all.length)], k = rnd(12);
        if (k < 7) { p.state = ['typing', 'reading', 'working', 'thinking', 'waiting', 'resting', 'typing'][k]; if (k < 3) p.last = { state: p.state, at: now }; }
        else if (k < 10 && live.size < 9) { const sessions = all.filter((q) => q.parent === null), boss = sessions[rnd(sessions.length)]; add('h' + ++n, boss.machine, boss.id, boss.machine === 'homelab' && !only ? 'scout' : rnd(3) === 0 ? names[rnd(2)] : names[rnd(names.length)]); }   // two helpers of one name happen often
        else if (p.parent !== null) live.delete(p.id);
        if (rnd(40) === 0) { teamOff = now + 3000 + rnd(15000); lastKnown = teamOff; }
        news();
      } else if (lastKnown && now >= lastKnown) { lastKnown = 0; news(); }
      crew.step(now);
      const figures = crew.figures(), floor = crew.floor(), spots = new Set(), ids = new Set();
      const home = only ? 'homelab' : 'pc';
      const settled = now > teamOff + 60000;            // after a restart the agents come back by the elevator, one by one
      if (settled) for (const name of names) if (!figures.some((f) => f.id === `agent:${home}:${name}`)) bad(t, 'missing', name);
      if (settled && !only && !figures.some((f) => f.id === 'agent:homelab:scout')) bad(t, 'missing homelab scout');
      for (const f of figures) {
        if (ids.has(f.id)) bad(t, 'twice', f.id);
        ids.add(f.id);
        const at = place(floor, f.x, f.y), angle = heading(floor, f), sat = sits(floor, f);
        if (![at.x, at.y, at.z, angle].every(Number.isFinite) || !(sat === null || Number.isFinite(sat))) bad(t, 'not a number', f.id, f.place, JSON.stringify(at), angle);
        if (at.x < 0 || at.x > HALL * U + cols * 3.6 + 0.2 || at.z < 0 || at.z > terraces(floor) * STRIP || at.y > DROP + 0.01 || at.y < -terraces(floor) * DROP) bad(t, 'outside', f.id, f.place, JSON.stringify(at));
        const before = last.get(f.id);
        if (before && before.plan === floor && f.moving) {
          const d = Math.hypot(at.x - before.x, at.y - before.y, at.z - before.z);
          if (d > 0.9) bad(t, 'jump', d.toFixed(2), f.id, f.place);
        }
        last.set(f.id, { ...at, plan: floor });
        if (!f.moving && f.place !== 'lift') {
          const key = `${at.x.toFixed(2)} ${at.z.toFixed(2)} ${at.y.toFixed(2)}`;
          if (spots.has(key)) bad(t, 'two at one spot', f.id, f.place);
          spots.add(key);
          const room = floor.rooms.find((r) => f.x >= r.x && f.x < r.x + r.width && f.y >= r.y && f.y < r.y + r.height);
          if (f.place === 'office' && room && room.occupant !== f.id) bad(t, 'in the chair of', room.occupant, f.id);
          if (!room || room.kind !== kindOf[f.place] || room.machine !== f.person.machine) bad(t, 'wrong room', f.id, f.place, room?.kind);
        }
        if (f.doing === 'idle' && f.person.state !== 'idle') bad(t, 'idle shown for work', f.id);
        if (f.person.state === 'idle' && f.doing !== 'idle') bad(t, 'work shown for a break', f.id, f.doing);
        if (f.seated && sits(floor, f) !== 0) bad(t, 'seat', f.id);
      }
      if (problems.length >= 12) break;
    }
    assert.deepEqual(problems, [], `seed ${SEED} (columns ${cols}); repeat with DAY_SEED=${SEED}`);
  });
}
