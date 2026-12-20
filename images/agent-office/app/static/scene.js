// The floor plan and the walking of the agent office. No drawing here: the page draws what
// plan() and Crew tell it. No document, no window, no canvas, so Node can test all of it.
//
// Distances are in the small pixels of the preview, times in milliseconds.
// `now` is always the browser's Date.now(). Crew counts every duration from the moment it
// first sees a change, never from the server's times.

/* ---------- sizes and timing ---------- */

const HALL = 22;      // width of the hall with the elevator, on the left
const ROOM = 68;      // height of a room
const WALK = 28;      // height of the corridor below a row of rooms
const BAR = 13;       // the floor's title bar
const SPEED = 0.06;   // 60 small pixels per second

const HOLD = 5000;          // a short tool is still shown for this long
const THINK = 5000;         // thinking longer than this goes to the whiteboard
const MIN_STAY = 4000;      // a trip stays at least this long
const COOLDOWN = 20000;     // a person starts at most one trip in this time
const LEAVE_LIMIT = 40000;  // whoever is not out this long after leaving is removed
const VISIT_WAIT = 60000;   // a session gives up on visiting a helper after this long
const GAP = 60000;          // a longer pause between two steps (a hidden tab) settles everyone
const SLICE = 100;          // a step is split into pieces of at most this long
const BREAK_GAP = [14000, 34000];   // on a break: this long at the own desk between two strolls
const BREAK_STAY = [12000, 26000];  // and this long at the coffee corner, in the lounge, ...

/* ---------- small helpers ---------- */

const hash = (text) => [...String(text)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const between = ([low, high], seed) => low + (hash(seed) % (high - low));   // always the same for the same seed
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

const COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
const HATS = ['cap', 'helmet', 'glasses', 'graduation', 'beanie', 'headphones', 'crown', 'chef', 'bow'];
const DEFAULT_LOOK = {
  scout: { color: 'blue', hat: 'cap' },
  builder: { color: 'orange', hat: 'helmet' },
  reviewer: { color: 'purple', hat: 'glasses' },
  tutor: { color: 'green', hat: 'graduation' },
};

/* ---------- look, describe, ago ---------- */

// Color, hat, hair and skin of a person (or of a team entry). The agent's own color and hat win.
// A helper looks like its name, so the same agent always looks the same. A session looks like its
// own id, so two sessions look different.
export function look(who, agent = null) {
  const isSession = who.parent === null;
  const name = who.role ?? who.name;
  const seed = isSession ? who.id : name;
  const own = agent ?? (who.name !== undefined ? who : null);
  const known = isSession ? { color: 'clay', hat: 'none' } : Object.hasOwn(DEFAULT_LOOK, name) ? DEFAULT_LOOK[name] : null;
  return {
    color: own?.color || known?.color || COLORS[hash(name) % COLORS.length],
    hat: own?.hat || known?.hat || HATS[hash(name + 'hat') % HATS.length],
    hair: hash('hair' + seed) % 6,
    skin: hash('skin' + seed) % 4,
  };
}

const THE = {
  office: 'their office', files: 'the file room', meeting: 'the meeting room', coffee: 'the coffee corner',
  you: 'your desk', servers: 'the server room', lounge: 'the lounge', lift: 'the elevator', door: 'their doorway',
};
export const STATE_TEXT = { typing: 'Typing', reading: 'Reading', working: 'Working', thinking: 'Thinking', waiting: 'Needs you', resting: 'Resting', idle: 'On a break' };

// "builder is reading: Reading main.py. Walking to the file room."
export function describe(figure) {
  const newest = figure.person.steps?.[0]?.text ?? STATE_TEXT[figure.doing] ?? figure.doing;
  const where = figure.place === 'visit' ? `${figure.host ?? 'another'}'s office` : THE[figure.place];
  const verb = figure.moving ? 'Walking to' : ['you', 'lift'].includes(figure.place) ? 'At' : 'In';
  if (figure.doing === 'idle') return `${figure.person.role} is on a break. ${verb} ${where}.`;
  return `${figure.person.role} is ${figure.doing}: ${newest}. ${verb} ${where}.`;
}

// "2 min ago"
export function ago(at, now) {
  const seconds = Math.max(0, (now - at) / 1000);
  if (seconds < 10) return 'now';
  if (seconds < 60) return Math.floor(seconds / 10) * 10 + ' sec ago';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  return Math.floor(seconds / 3600) + ' h ago';
}

/* ---------- plan: rooms ---------- */

const SHARED = {                 // the shared rooms of a floor, in order
  pc: ['files', 'meeting', 'coffee', 'you', 'vacant'],
  homelab: ['servers', 'coffee'],
  other: ['coffee'],
};
const MAIN = ['files', 'meeting', 'coffee', 'you', 'servers', 'vacant', 'lounge'];   // the main floor, when it is not the one of `pc`
const SIGN = { files: 'File room', meeting: 'Meeting room', coffee: 'Coffee corner', you: 'Your desk', servers: 'Server room', vacant: 'Add an agent', lounge: '' };

// Where people can stand in a room: feet, and which way they look.
// An office has three: [0] the own seat, [1] where a visitor stands, [2] the own doorway.
function spotsOf(kind, x, y, width) {
  const line = (count, from, gap, dy, facing) => Array.from({ length: count }, (_, i) => ({ x: x + from + i * gap, y: y + dy, facing }));
  if (kind === 'office') return [{ x: x + 18, y: y + 50, facing: 'down' }, { x: x + width - 9, y: y + 60, facing: 'left' }, { x: x + width - 9, y: y + 66, facing: 'down' }];
  if (kind === 'files') return line(2, 15, 20, 50, 'up');
  if (kind === 'meeting') return line(width > 110 ? 3 : 2, 14, 20, 46, 'up');
  if (kind === 'coffee') return line(3, 12, 18, 56, 'down');
  if (kind === 'lounge') return range(0, Math.max(1, Math.round(width / 66))).flatMap((unit) => line(2, unit * 66 + 22, 21, 52, 'down'));
  if (kind === 'you') return line(2, width - 12, -18, 58, 'down');
  if (kind === 'servers') return line(Math.max(1, Math.min(5, Math.floor((width - 8) / 20)) - 1), 14, 20, 54, 'up');
  return [];
}

/* ---------- plan: who has which office ---------- */

// Ids can't clash: names are encoded (no ':' left in them), a session's office starts with `desk:`.
const enc = encodeURIComponent;
const officeId = (machine, role, n, isSession) => (isSession ? `desk:${enc(machine)}:${n}` : `office:${enc(machine)}:${enc(role)}:${n}`);
const numberOf = (id) => Number(id.slice(id.lastIndexOf(':') + 1));

// The offices of one machine, as a list of slots. A slot holds an office or null (empty).
// Someone who has an office in `before` keeps it, so nobody moves when somebody else comes or goes.
function assignOffices(machine, people, agents, oldRooms) {
  const sessionCount = machine === 'pc' ? 2 : 1;
  const standing = [
    ...range(0, sessionCount).map((i) => ({ isSession: true, role: 'claude', n: i + 1 })),
    ...agents.map((name) => ({ isSession: false, role: name, n: 1 })),
  ].map((o) => ({ ...o, id: officeId(machine, o.role, o.n, o.isSession), occupant: null }));
  const standingIds = new Set(standing.map((o) => o.id));
  const here = new Map(people.map((p) => [p.id, p]));

  // 1. The old slots, in their old order. An office stays while its person is here or it belongs to the team.
  const slots = [];
  for (const r of oldRooms) {
    if (r.kind === 'lounge' && r.id.startsWith('empty:')) { slots.push(null); continue; }
    if (r.kind !== 'office') continue;
    const owner = `agent:${enc(machine)}:${enc(r.role)}`;                        // the agent of the team, also when a helper of that name sat here first
    const occupant = standingIds.has(r.id) && !r.id.startsWith('desk:') && here.has(owner) ? owner : r.occupant;
    const present = occupant !== null && here.has(occupant);
    const stays = present || standingIds.has(r.id);
    slots.push(stays ? { id: r.id, isSession: r.id.startsWith('desk:'), role: r.role, n: numberOf(r.id), occupant: present ? occupant : null } : null);
  }
  const put = (office) => {                       // the first empty slot, or a new one at the end
    const at = slots.indexOf(null);
    if (at >= 0) slots[at] = office; else slots.push(office);
  };

  // 2. Offices of the team (and the session offices) that have none yet.
  for (const o of standing) if (!slots.some((s) => s && s.id === o.id)) put(o);

  // 3. Everyone who has no office yet takes a free standing one, or gets a new office for a visitor.
  const seated = new Set(slots.filter(Boolean).map((o) => o.occupant));
  for (const p of people) {
    if (seated.has(p.id)) continue;
    const isSession = p.parent === null, role = isSession ? 'claude' : p.role;
    const free = slots.filter((o) => o && o.occupant === null && o.isSession === isSession && o.role === role).sort((a, b) => a.n - b.n)[0];
    if (free) { free.occupant = p.id; continue; }
    const used = new Set(slots.filter((o) => o && o.isSession === isSession && o.role === role).map((o) => o.n));
    let n = 1;
    while (used.has(n)) n++;                       // a second builder is "builder 2"
    put({ id: officeId(machine, role, n, isSession), isSession, role, n, occupant: p.id });
  }
  return slots;
}

const signOf = (office, peopleById) => {
  if (office.isSession) {
    const project = office.occupant && peopleById.get(office.occupant)?.project;
    return project ? `claude: ${project}` : 'claude';
  }
  return office.n === 1 ? office.role : `${office.role} ${office.n}`;
};

/* ---------- plan ---------- */

const titleOf = (machine) => (machine === 'pc' ? 'My PC' : machine === 'homelab' ? 'Homelab pod' : machine);
const byMachine = (a, b) => (a === 'pc' ? -1 : b === 'pc' ? 1 : a < b ? -1 : a > b ? 1 : 0);

// The rooms of every floor: { width, height, floors, rooms }.
export function plan({ people, teams }, width, before = null) {
  teams = teams ?? {};
  const machines = new Set(people.map((p) => p.machine));
  for (const [machine, agents] of Object.entries(teams)) if (agents.length) machines.add(machine);

  const cols = Math.max(2, Math.floor((width - HALL) / 62));
  const columnWidth = Math.floor((width - HALL) / cols);
  const floors = [], rooms = [];
  let y = 0;
  const order = [...machines].sort(byMachine), main = order[0] ?? null;     // the main floor has all the shared rooms: `pc` if it is there
  for (const machine of order) {
    const mine = people.filter((p) => p.machine === machine);
    const names = [...new Set((Object.hasOwn(teams, machine) ? teams[machine] : []).map((a) => a.name))];
    const old = before ? before.rooms.filter((r) => r.machine === machine) : [];
    const slots = assignOffices(machine, mine, names, old);
    const floor = layoutFloor(machine, slots, new Map(mine.map((p) => [p.id, p])), { cols, columnWidth, width, y, main: machine === main });
    floors.push(floor.floor);
    rooms.push(...floor.rooms);
    y += floor.floor.height;
  }
  return { width, height: y, main, floors, rooms };
}

// Puts the rooms of one floor in rows. On the main floor the first block of offices comes first,
// then the shared rooms, then the rest of the offices (the order of the approved preview). The
// first block always has all its places, empty ones included, so no shared room ever moves.
// On the other floors (the homelab's, when the PC is there) the shared rooms come first, for the same reason.
function layoutFloor(machine, slots, peopleById, { cols, columnWidth, width, y: top, main }) {
  const unit = (kind) => ((kind === 'meeting' || kind === 'servers') && cols >= 5 ? 2 : 1);
  const shared = (main && machine !== 'pc' ? MAIN : SHARED[Object.hasOwn(SHARED, machine) ? machine : 'other']).map((kind) => ({ kind, id: `${kind}:${enc(machine)}`, units: unit(kind) }));
  const cell = (i) => (slots[i]
    ? { kind: 'office', id: slots[i].id, units: 1, office: slots[i] }
    : { kind: 'lounge', id: `empty:${enc(machine)}:${i}`, units: 1 });
  let used = slots.length;
  while (used > 0 && !slots[used - 1]) used--;
  const firstBlock = cols >= 4 ? cols : cols * 2;
  const items = main
    ? [...range(0, firstBlock).map(cell), ...shared, ...range(firstBlock, used).map(cell)]
    : [...shared, ...range(0, used).map(cell)];

  const rooms = [];
  let column = 0, row = 0, fills = 0;
  const put = (item) => {
    const x = HALL + column * columnWidth;
    column += item.units;
    const w = column === cols ? width - x : item.units * columnWidth;   // the last room takes what is left
    const ry = top + BAR + row * (ROOM + WALK);
    const o = item.office;
    rooms.push({
      id: item.id, kind: item.kind, machine, x, y: ry, width: w, height: ROOM,
      sign: o ? signOf(o, peopleById) : SIGN[item.kind] ?? '',
      role: o ? o.role : '',
      occupant: o ? o.occupant : null,
      spots: spotsOf(item.kind, x, ry, w),
    });
    if (column === cols) { column = 0; row++; }
  };
  const fill = () => ({ kind: 'lounge', id: `fill:${enc(machine)}:${fills++}`, units: cols - column });
  for (const item of items) {
    if (column + item.units > cols) put(fill());   // it doesn't fit in this row: fill the row up
    put(item);
  }
  if (column) put(fill());

  const height = BAR + row * (ROOM + WALK);
  const floor = { machine, title: titleOf(machine), y: top, height, lift: { x: HALL / 2, y: top + BAR + 34, facing: 'down' } };
  return { floor, rooms };
}

/* ---------- Crew: places, spots and routes ---------- */

const HAND = new Set(['you', 'door']);                             // where a raised hand stands
const TRIP = new Set(['files', 'meeting', 'coffee', 'servers', 'lounge', 'visit']);   // places away from the desk
const DWELL = new Set(['meeting', 'servers', 'coffee']);           // trips that last as long as the state does
const HOLDABLE = new Set(['typing', 'reading', 'working']);        // tools that are shown for a while

// A node is a point on a route: { x, y, row, zone, exitX }.
//   zone 'room': inside a room, leaves it by walking to exitX and then down to the corridor
//   zone 'lane': in the corridor below a row of rooms
//   zone 'hall': in the hall next to the elevator
const node = (x, y, row, zone, exitX = x) => ({ x, y, row, zone, exitX });

export class Crew {
  constructor({ width, still = false }) {
    this.width = width;
    this.still = still;
    this.teams = {};
    this.actors = new Map();          // everyone with a figure, including those walking out
    this.plan = plan({ people: [], teams: {} }, width);
    this.started = false;
    this.clock = null;
  }

  /* --- what the page asks --- */

  floor() { return this.plan; }

  lit(roomId) {
    const room = this.plan.rooms.find((r) => r.id === roomId);
    return Boolean(room && room.occupant !== null && this.actors.has(room.occupant));
  }

  figures() {
    return [...this.actors.values()].filter((a) => a.placed).map((a) => ({
      id: a.id,
      person: a.person,
      x: a.pos.x,
      y: a.pos.y,
      facing: a.facing,
      moving: a.route.length > 0,
      seated: a.dest.place === 'office' && a.route.length === 0,
      place: a.dest.place,
      host: a.dest.place === 'visit' ? (this.plan.rooms.find((r) => r.id === a.dest.roomId)?.sign ?? null) : null,
      carrying: a.carrying,
      doing: this.doingOf(a, this.clock),
      leaving: Boolean(a.leaving),
    }));
  }

  /* --- news from the server --- */

  update({ people, teams }, now) {
    if (this.started) this.step(now);              // first catch up, so that nobody who should have left is still here
    const first = !this.started;
    this.started = true;
    if (this.clock === null) this.clock = now;
    this.teams = teams ?? {};

    const listed = new Set(people.map((p) => p.id));
    const arrivals = [];
    for (const p of people) {
      const actor = this.actors.get(p.id);
      if (!actor) arrivals.push(this.admit(p, now, first));
      else if (actor.leaving) actor.returning = p;      // finishes leaving first, then arrives again
      else this.observe(actor, p, now, false);
    }
    for (const actor of this.actors.values()) if (actor.leaving && !listed.has(actor.id)) actor.returning = null;
    const goers = [...this.actors.values()].filter((a) => a.placed && !a.leaving && !listed.has(a.id));

    this.replan(now);
    for (const actor of arrivals) this.place(actor, now, first);
    for (const actor of goers) this.startLeaving(actor, now);
    if (!first) for (const actor of arrivals) this.askForVisit(actor, now);
    for (const actor of this.actors.values()) if (actor.called) { actor.called = false; this.askForVisit(actor, now); }
  }

  resize(width) {
    if (width === this.width) return;              // phones send resize events all the time
    this.width = width;
    this.replan(this.clock ?? 0, false);
    this.settleAll(this.clock ?? 0);
  }

  step(now) {
    if (this.clock === null) { this.clock = now; return; }
    if (now - this.clock > GAP) { this.clock = now; this.settleAll(now); return; }
    while (this.clock < now) {
      const dt = Math.min(SLICE, now - this.clock);
      this.clock += dt;
      for (const actor of [...this.actors.values()]) this.tick(actor, this.clock, dt);
    }
  }

  /* --- people --- */

  admit(p, now, quiet) {
    const actor = {
      id: p.id, person: p, placed: false,
      pos: { x: 0, y: 0 }, facing: 'down', route: [], node: null, dest: null, carrying: null,
      stateSince: now, hold: null, lastKey: null, doingId: 0, shown: null,
      fileDone: -1, arrivedAt: now, lastExcursion: -Infinity, pendingVisit: null,
      leaving: null, returning: null, arriving: false, came: false,
      breaks: 0, breakAt: now + between([1500, BREAK_GAP[1]], p.id), stay: null, reportTo: null, called: false,
    };
    this.actors.set(p.id, actor);
    this.observe(actor, p, now, quiet);
    return actor;
  }

  // Takes in the newest data of a person. A new `last` starts the 5 seconds in which a short tool is shown.
  observe(actor, p, now, quiet) {
    if (p.state !== actor.person.state) actor.stateSince = now;
    if (actor.person.state === 'idle' && p.state !== 'idle') { actor.called = true; actor.reportTo = null; }     // the break is over
    if (actor.person.state !== 'idle' && p.state === 'idle') {                              // done: report first, then a break
      actor.reportTo = { boss: actor.person.parent, at: now };
      actor.breakAt = now + between(BREAK_GAP, actor.id + actor.breaks);
    }
    const key = p.last ? `${p.last.state}@${p.last.at}` : null;
    if (key && key !== actor.lastKey && !quiet) {
      actor.doingId++;
      if (HOLDABLE.has(p.last.state)) actor.hold = { state: p.last.state, until: now + HOLD };
    }
    actor.lastKey = key;
    actor.person = p;
  }

  // The state to draw. During the first 5 seconds of `thinking` it is the tool that was just used.
  doingOf(actor, now) {
    if (actor.leaving) return actor.person.state === 'idle' ? 'idle' : 'working';           // handing in the report
    if (actor.person.state === 'thinking' && actor.hold && now < actor.hold.until) return actor.hold.state;
    return actor.person.state;
  }

  askForVisit(helper, now) {
    if (helper.person.state === 'idle') return;
    const boss = helper.person.parent && this.actors.get(helper.person.parent);
    if (boss && boss.placed && !boss.leaving && !boss.pendingVisit) boss.pendingVisit = { helper: helper.id, at: now };
  }

  /* --- the plan under their feet --- */

  officeOf(actor) { return this.plan.rooms.find((r) => r.kind === 'office' && r.occupant === actor.id); }
  floorOf(actor) { return this.plan.floors.find((f) => f.machine === actor.person.machine); }

  // Builds the plan again from everyone who is here, walking out or not. Offices don't move
  // because the old plan is handed in. Whoever stands on a floor that changed is moved with it.
  replan(now, relocate = true) {
    const people = [...this.actors.values()].map((a) => a.person);
    const next = plan({ people, teams: this.teams }, this.width, this.plan);
    if (JSON.stringify(next) === JSON.stringify(this.plan)) return;
    const old = this.plan;
    this.plan = next;
    if (relocate) for (const actor of this.actors.values()) if (actor.placed) this.relocate(actor, old, now);
    // Whose office now belongs to somebody else (the team's agent came) walks over to the new one.
    if (relocate) for (const actor of this.actors.values()) if (actor.placed && !actor.leaving && actor.dest.place === 'office' && actor.dest.roomId !== this.officeOf(actor)?.id) this.send(actor, 'office', now);
  }

  // The floor of this machine is the same as before, only further down (or up)?
  sameFloor(old, machine) {
    const was = old.floors.find((f) => f.machine === machine), now = this.plan.floors.find((f) => f.machine === machine);
    if (!was || !now) return null;
    for (const r of old.rooms.filter((q) => q.machine === machine && q.kind !== 'lounge')) {   // fillers change size with every office
      const same = this.plan.rooms.find((q) => q.id === r.id);
      if (same && (same.x !== r.x || same.width !== r.width || same.y - now.y !== r.y - was.y)) return null;
    }
    return now.y - was.y;
  }

  relocate(actor, old, now) {
    const dy = this.sameFloor(old, actor.person.machine);
    const lounge = (plan) => { const r = plan.rooms.find((q) => q.id === actor.dest.roomId); return r?.kind === 'lounge' ? `${r.x} ${r.width} ${r.y - plan.floors.find((f) => f.machine === r.machine).y}` : ''; };
    if (dy !== null && this.spotInfo(actor, actor.dest) && lounge(old) === lounge(this.plan)) {     // a lounge moves when offices come or go
      if (dy !== 0) {                              // the same floor, moved: walk on, a little further down
        actor.pos.y += dy;
        if (actor.node) actor.node.y += dy;
        for (const n of actor.route) n.y += dy;
      }
      const floor = this.floorOf(actor), end = floor.y + floor.height;               // their row of rooms is gone: start again from where they belong
      if (actor.pos.y > end || actor.route.some((n) => n.y > end)) this.snap(actor, now);
    } else {
      this.snap(actor, now);                       // the old route may lead through walls now
    }
  }

  // Where a destination is in the plan: { x, y, facing, row, zone, exitX, seat }, or null.
  spotInfo(actor, dest) {
    const floor = this.floorOf(actor);
    if (!floor || !dest) return null;
    if (dest.place === 'lift') return { ...floor.lift, row: 0, zone: 'hall', exitX: floor.lift.x, seat: false };
    const room = this.plan.rooms.find((r) => r.id === dest.roomId);
    const spot = room && room.spots[dest.index];
    if (!spot) return null;
    const exitX = room.kind === 'office' ? room.x + room.width - 9 : spot.x;
    const row = Math.round((room.y - (floor.y + BAR)) / (ROOM + WALK));
    return { ...spot, row, zone: 'room', exitX, seat: room.kind === 'office' && dest.index === 0 };
  }

  taken(roomId, index, except) {
    for (const a of this.actors.values()) {
      if (a !== except && a.dest && a.dest.roomId === roomId && a.dest.index === index) return true;
    }
    return false;
  }

  // Picks a free spot for a kind of place, or null.
  pickDest(actor, place, hostId) {
    const machine = actor.person.machine;
    if (place === 'lift') return { place, roomId: null, index: 0 };
    if (place === 'office' || place === 'door') {
      const own = this.officeOf(actor);
      return own ? { place, roomId: own.id, index: place === 'office' ? 0 : 2 } : null;
    }
    if (place === 'visit') {
      const host = this.actors.get(hostId);
      const room = host && this.officeOf(host);
      return room && !this.taken(room.id, 1, actor) ? { place, roomId: room.id, index: 1 } : null;
    }
    for (const room of this.plan.rooms.filter((r) => r.kind === place && r.machine === machine)) {
      for (let index = 0; index < room.spots.length; index++) {
        if (!this.taken(room.id, index, actor)) return { place, roomId: room.id, index };
      }
    }
    return null;                                   // full, or this floor doesn't have it
  }

  /* --- placing and walking --- */

  // First sight of someone. `settled`: they are simply there. Otherwise they come in by the elevator.
  place(actor, now, settled) {
    actor.placed = true;
    this.refresh(actor, now);
    if (settled) { this.settle(actor, now); return; }
    const lift = this.floorOf(actor).lift;
    actor.pos = { x: lift.x, y: lift.y };
    actor.node = node(lift.x, lift.y, 0, 'hall');
    actor.dest = { place: 'lift', roomId: null, index: 0 };
    actor.facing = 'down';
    actor.arriving = true;
    this.send(actor, 'office', now);
  }

  // Puts someone where their state says, at once.
  settle(actor, now) {
    actor.route = [];
    actor.carrying = null;
    actor.pendingVisit = null;
    actor.came = true;
    actor.fileDone = actor.doingId;                // no trip for a short tool that was shown before
    const place = this.goalPlace(actor, now);
    const dest = (place === 'you' ? this.pickDest(actor, 'you') ?? this.pickDest(actor, 'door') : this.pickDest(actor, place))
      ?? this.pickDest(actor, 'office') ?? { place: 'lift', roomId: null, index: 0 };
    actor.dest = null;                             // so that its own old spot is not "taken"
    actor.reportTo = null;
    actor.stay = null;
    actor.dest = (actor.shown === 'idle' && !this.still && hash('out' + actor.id) % 3 === 0 && this.canStroll(actor) && this.pickBreak(actor)) || dest;
    if (actor.dest !== dest) actor.stay = between(BREAK_STAY, 'first' + actor.id) / 2;
    this.snapTo(actor, now);
    if (actor.dest.place === 'coffee') actor.carrying = 'mug';
  }

  settleAll(now) {
    for (const actor of [...this.actors.values()]) if (actor.leaving) this.finishLeaving(actor, now);
    for (const actor of this.actors.values()) { actor.dest = null; actor.route = []; actor.stay = null; }
    for (const actor of this.actors.values()) if (actor.placed) this.settle(actor, now);
  }

  // Stands on the destination now. If it is gone from the plan: at the desk, or at the elevator if walking out.
  snap(actor, now) {
    if (!this.spotInfo(actor, actor.dest)) {
      const leaving = Boolean(actor.leaving);
      actor.dest = (!leaving && this.pickDest(actor, 'office')) || { place: 'lift', roomId: null, index: 0 };
      if (leaving) actor.leaving.stage = 'out';
      actor.carrying = null;
    }
    actor.route = [];
    this.snapTo(actor, now);
  }

  snapTo(actor, now) {
    const spot = this.spotInfo(actor, actor.dest);
    actor.pos = { x: spot.x, y: spot.y };
    actor.node = node(spot.x, spot.y, spot.row, spot.zone, spot.exitX);
    actor.facing = spot.facing;
    actor.arrivedAt = now;
  }

  // Sets off for a kind of place. False if there is no free spot.
  send(actor, place, now, hostId = null) {
    let dest = this.pickDest(actor, place, hostId);
    if (!dest && place === 'you') dest = this.pickDest(actor, 'door');
    if (!dest) return false;
    this.startRoute(actor, dest, now);
    return true;
  }

  startRoute(actor, dest, now) {
    const to = this.spotInfo(actor, dest);
    const sameSpot = actor.dest && actor.dest.roomId === dest.roomId && actor.dest.index === dest.index && actor.dest.place === dest.place;
    if (sameSpot && !actor.route.length) return;
    actor.dest = dest;
    if (this.still) {
      actor.route = [];
      actor.pos = { x: to.x, y: to.y };
      actor.node = node(to.x, to.y, to.row, to.zone, to.exitX);
      this.arrive(actor, now);
      return;
    }
    // Someone already walking first reaches the next point of the old route, then goes on from there.
    // Inside a room they finish the stretch to its exit. In the corridor or the hall they turn at once.
    const next = actor.route[0];
    const free = next && actor.node && next.zone !== 'room' && actor.node.zone !== 'room';
    const keep = next && !free ? [next] : [];
    const from = free ? this.here(actor, next) : keep.length ? keep[0] : actor.node;
    actor.route = [...keep, ...this.path(actor, from, to)];
    if (!actor.route.length) this.arrive(actor, now);
  }

  // Where someone in the corridor or the hall is now, as a node.
  here(actor, next) {
    const { x, y } = actor.pos;
    return x < HALL ? node(x, y, next.row, 'hall') : node(x, y, next.row, 'lane');
  }

  // The points from one node to a spot: out of the room, along the corridor, through the hall to
  // another row if needed, along the corridor, and in again.
  path(actor, from, to) {
    const floor = this.floorOf(actor);
    const jitter = hash(actor.id) % 3;             // so that people don't walk exactly on top of each other
    const lane = (row, right) => floor.y + BAR + row * (ROOM + WALK) + ROOM + (right ? 23 : 15) + jitter;
    const mid = HALL / 2 + jitter - 1;
    const out = [];
    const add = (x, y, row, zone, exitX) => out.push(node(x, y, row, zone, exitX));
    const toLift = to.zone === 'hall';
    let x = from.x;

    if (from.zone === 'hall') {
      if (toLift) { add(to.x, to.y, 0, 'hall'); return out; }
      const y = lane(to.row, true);
      add(mid, y, to.row, 'hall');
      add(to.exitX, y, to.row, 'lane');
    } else {
      if (from.zone === 'room') {
        if (from.x !== from.exitX) add(from.exitX, from.y, from.row, 'room', from.exitX);
        x = from.exitX;
      }
      if (from.row === to.row) {
        const y = lane(to.row, to.exitX > x);
        add(x, y, to.row, 'lane');
        add(to.exitX, y, to.row, 'lane');
      } else {
        const y1 = lane(from.row, false), y2 = lane(to.row, true);
        add(x, y1, from.row, 'lane');
        add(mid, y1, from.row, 'lane');
        add(mid, y2, to.row, 'hall');
        add(to.exitX, y2, to.row, 'lane');
      }
    }
    if (to.seat) add(to.exitX, to.y, to.row, 'room', to.exitX);
    add(to.x, to.y, to.row, to.zone, to.exitX);
    return out;
  }

  walk(actor, dt, now) {
    let left = dt * SPEED;
    while (left > 0 && actor.route.length) {
      const next = actor.route[0];
      const dx = next.x - actor.pos.x, dy = next.y - actor.pos.y, distance = Math.hypot(dx, dy);
      if (distance > 0.01) actor.facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
      if (distance <= left) {
        actor.pos = { x: next.x, y: next.y };
        actor.node = next;
        actor.route.shift();
        left -= distance;
      } else {
        actor.pos = { x: actor.pos.x + (dx / distance) * left, y: actor.pos.y + (dy / distance) * left };
        left = 0;
      }
    }
    if (!actor.route.length) this.arrive(actor, now);
  }

  arrive(actor, now) {
    actor.arrivedAt = now;
    const spot = this.spotInfo(actor, actor.dest);
    if (spot) actor.facing = spot.facing;
    if (actor.dest.place === 'coffee') actor.carrying = 'mug';
    if (actor.dest.place === 'office') {
      actor.carrying = null;
      if (actor.arriving) { actor.arriving = false; actor.came = true; actor.stateSince = now; }   // thinking counts from sitting down
    }
  }

  /* --- deciding --- */

  // Notices when what is shown changes. Every change is a new chance for a trip.
  refresh(actor, now) {
    const doing = this.doingOf(actor, now);
    if (doing !== actor.shown) { actor.shown = doing; actor.doingId++; }
  }

  // Where this state belongs.
  goalPlace(actor, now) {
    this.refresh(actor, now);
    switch (actor.shown) {
      case 'reading': return actor.fileDone === actor.doingId ? 'office' : 'files';     // one trip per reading
      case 'thinking': return now - actor.stateSince > THINK ? 'meeting' : 'office';
      case 'working': return this.plan.rooms.some((r) => r.kind === 'servers' && r.machine === actor.person.machine) ? 'servers' : 'office';
      case 'resting': return actor.person.parent === null ? 'coffee' : 'office';        // a helper that is done goes home
      case 'waiting': return 'you';
      default: return 'office';
    }
  }

  tick(actor, now, dt) {
    if (!actor.placed) return;
    this.refresh(actor, now);
    if (actor.leaving && now - actor.leaving.since >= LEAVE_LIMIT) { this.finishLeaving(actor, now); return; }
    // The job ends on the way to the whiteboard, the server room or a desk: home at once, not a break there.
    if (!actor.leaving && actor.shown === 'idle' && actor.stay === null && ['meeting', 'servers', 'you', 'door'].includes(actor.dest.place)) this.send(actor, 'office', now);
    // Called away from a break, also from the middle of a stroll: no more walking to the coffee corner.
    if (!actor.leaving && actor.stay !== null && actor.shown !== 'idle') {
      actor.stay = null;
      actor.carrying = null;
      if (actor.shown !== 'waiting') this.send(actor, 'office', now);
    }
    // A raised hand goes to my desk at once, also from the middle of another walk.
    if (!actor.leaving && actor.shown === 'waiting' && !HAND.has(actor.dest.place)) this.send(actor, 'you', now);
    if (actor.route.length) this.walk(actor, dt, now);
    if (!actor.route.length) this.decide(actor, now);
  }

  // Someone who stands still: what next?
  decide(actor, now) {
    if (actor.leaving) { this.decideLeaving(actor, now); return; }
    const here = actor.dest.place;
    if (HAND.has(here)) {
      if (actor.shown !== 'waiting') {
        this.send(actor, 'office', now);                                       // the hand comes down: home at once
      } else if (here === 'door') {
        const desk = this.pickDest(actor, 'you');                              // a spot at my desk became free
        if (desk) this.startRoute(actor, desk, now);
      }
    } else if (TRIP.has(here)) {
      this.decideAway(actor, now, here);
    } else if (here === 'office') {
      this.decideHome(actor, now);
    }
  }

  decideAway(actor, now, here) {
    if (actor.stay !== null) {                     // on a break: until it has been long enough, or until there is work
      if (actor.shown === 'idle' && now - actor.arrivedAt < actor.stay) return;
      actor.stay = null;
      actor.carrying = here === 'files' ? 'book' : here === 'coffee' ? 'mug' : null;
      actor.breakAt = now + between(BREAK_GAP, actor.id + actor.breaks);
      this.send(actor, 'office', now);
      return;
    }
    if (now - actor.arrivedAt < MIN_STAY) return;
    // A trip that lasts as long as the state does ends sooner when a visit is waiting.
    if (DWELL.has(here) && !actor.pendingVisit && this.goalPlace(actor, now) === here) return;
    if (here === 'files') { actor.carrying = 'folder'; actor.fileDone = actor.doingId; }
    if (here === 'visit') actor.carrying = null;
    this.send(actor, 'office', now);
  }

  decideHome(actor, now) {
    const ready = now - actor.lastExcursion >= COOLDOWN;       // at most one trip per 20 seconds
    const visit = actor.pendingVisit;
    if (visit) {
      const helper = this.actors.get(visit.helper);
      if (!helper || helper.leaving || now - visit.at > VISIT_WAIT) {
        actor.pendingVisit = null;
      } else if (ready && helper.came && this.send(actor, 'visit', now, helper.id)) {
        actor.carrying = 'paper';
        actor.lastExcursion = now;
        actor.pendingVisit = null;
        return;
      }
      return;                                      // wait at the desk for the visit, no other trip meanwhile
    }
    if (actor.reportTo) {                          // hands in what they did, and comes back
      const boss = this.actors.get(actor.reportTo.boss);
      if (!boss || !boss.placed || boss.leaving || now - actor.reportTo.at > VISIT_WAIT) actor.reportTo = null;
      else if (this.send(actor, 'visit', now, boss.id)) { actor.carrying = 'paper'; actor.lastExcursion = now; actor.reportTo = null; }
      return;
    }
    if (actor.shown === 'idle') { this.stroll(actor, now); return; }
    const goal = this.goalPlace(actor, now);
    if (goal !== 'office' && ready && this.send(actor, goal, now)) actor.lastExcursion = now;
  }

  /* --- breaks --- */

  // Somewhere nice to go: the coffee corner, the lounge, the file room for a book, or a colleague who
  // is also on a break. One spot of the rooms that others need for their work always stays free.
  pickBreak(actor) {
    const all = ['coffee', 'lounge', 'visit', 'files', 'lounge'], first = hash(actor.id + 'break' + actor.breaks) % all.length;
    for (let k = 0; k < all.length; k++) {
      const place = all[(first + k) % all.length];
      if (place === 'visit') {
        const host = [...this.actors.values()].filter((a) => a !== actor && a.placed && a.person.machine === actor.person.machine && a.person.state === 'idle' && a.dest?.place === 'office' && !a.route.length)
          .sort((a, b) => hash(a.id + actor.breaks) - hash(b.id + actor.breaks))[0];
        const dest = host && this.pickDest(actor, 'visit', host.id);
        if (dest) return dest;
        continue;
      }
      const free = this.plan.rooms.filter((r) => r.kind === place && r.machine === actor.person.machine)
        .flatMap((room) => room.spots.map((_, index) => ({ place, roomId: room.id, index }))).filter((d) => !this.taken(d.roomId, d.index, actor));
      if (free.length > (place === 'lounge' ? 0 : 1)) return free[hash(actor.id + place + actor.breaks) % free.length];
    }
    return null;
  }

  // At most half of the people on a break of one floor are away at once (one alone may go).
  canStroll(actor) {
    const idle = [...this.actors.values()].filter((a) => a.person.state === 'idle' && a.person.machine === actor.person.machine);
    return idle.filter((a) => a !== actor && a.stay !== null).length < Math.ceil(idle.length / 2);
  }

  // Someone on a break at their own desk: time to stretch the legs? At most half of them are out at once.
  stroll(actor, now) {
    if (this.still || now < actor.breakAt) return;
    actor.breaks++;
    const dest = this.canStroll(actor) ? this.pickBreak(actor) : null;
    if (!dest) { actor.breakAt = now + between(BREAK_GAP, actor.id + actor.breaks) / 3; return; }
    actor.stay = between(BREAK_STAY, actor.id + 'stay' + actor.breaks);
    this.startRoute(actor, dest, now);
  }

  /* --- leaving --- */

  // Someone who is no longer listed hands in the report (a helper) and walks out by the elevator.
  startLeaving(actor, now) {
    actor.leaving = { since: now, stage: 'out' };
    actor.pendingVisit = null;
    actor.carrying = null;
    const boss = actor.person.parent && this.actors.get(actor.person.parent);
    if (boss && boss.placed && !boss.leaving && this.send(actor, 'visit', now, boss.id)) {
      actor.leaving.stage = 'report';
      actor.carrying = 'paper';
    } else {
      this.send(actor, 'lift', now);
    }
  }

  decideLeaving(actor, now) {
    const leaving = actor.leaving;
    if (leaving.stage === 'report') {
      if (now - actor.arrivedAt < MIN_STAY) return;
      actor.carrying = null;
      leaving.stage = 'out';
      this.send(actor, 'lift', now);
    } else if (actor.dest.place !== 'lift') {
      this.send(actor, 'lift', now);
    } else {
      this.finishLeaving(actor, now);
    }
  }

  finishLeaving(actor, now) {
    this.actors.delete(actor.id);
    const back = actor.returning ? this.admit(actor.returning, now, false) : null;
    this.replan(now);
    if (back) this.place(back, now, false);
  }
}
