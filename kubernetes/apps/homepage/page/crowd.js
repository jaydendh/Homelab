// Who is where in the office. The agents' real state decides what they do: working alone they are at
// the laptop on their desk, waiting for Jayden they sit there with a hand up, and with nothing to do
// they take a break. A helper and the one who called it take their laptops to the meeting room and
// work there side by side for as long as they work together. Only the way there is for show.
import { Building, FLOOR } from "./plan.js";

const PI = Math.PI;
const LINES = [(task) => (task ? `Can you take this? ${task}` : "Can you help me with this?"), () => "On it.", () => "Good. I'll keep going here."];
const STAY = { printer: 7, server: 12, coffee: 10, sofa: 22, terrace: 16, train: 18, trophy: 9 };
const TOGETHER = 2.5, APART = 6; // seconds that must be true before they pack up, and before they go back

export class Crowd {
  constructor({ calm = false, random = Math.random } = {}) {
    this.calm = calm;       // no walking: people are just there
    this.random = random;
    this.plan = new Building();
    this.people = [];
    this.time = 0;
    this.next = 0;
    this.lift = { y: 0, f: 0, door: 0, open: false, to: null, dir: 1, hold: 0, v: 0, calls: new Set(), riders: Array(6).fill(null) };
  }

  pick(list) {
    return list[Math.floor(this.random() * list.length)];
  }

  // The newest agents. Returns { came: [...], left: [indexes, highest first], grew }.
  sync(agents) {
    const first = !this.people.length, left = [], came = [];
    for (let i = this.people.length - 1; i >= 0; i--) if (!agents.some((a) => a.key === this.people[i].key)) {
      this.leave(this.people[i]);
      left.push(i);
    }
    const taken = new Set(this.people.map((p) => p.office));
    const fresh = agents.filter((a) => !this.people.some((p) => p.key === a.key)).map((a) => {
      let office = 0;
      while (taken.has(office)) office++;
      taken.add(office);
      return { agent: a, office };
    });
    const grew = this.plan.draft(Math.max(0, ...taken) + 1);
    for (const { agent, office } of fresh) {
      const home = this.plan.desk(office), id = this.next++;
      const p = { id, key: agent.key, agent, office, path: [], kind: "desk", end: 0, say: "", moving: false, ride: "", by: "", carry: false, bag: false, wait: 0, joint: 0 };
      if (first || this.calm) Object.assign(p, { x: home.x, y: home.f * FLOOR, z: home.z, face: home.face, goal: home });
      else Object.assign(p, { x: 9.2 + (came.length % 3) * 0.5, y: 0, z: 5, face: PI });
      this.people.push(p);
      came.push(p);
      if (first || this.calm) p.end = this.time + 2 + this.random() * 25;
      else {
        this.go(p, "desk");
        p.wait = came.length * 0.8;
      }
    }
    if (grew) {
      for (const f of this.lift.calls) if (f >= this.plan.floors) this.lift.calls.delete(f);
      for (const p of this.people) if (p.kind === "terrace") this.go(p, "desk"); // the terrace moved up
    }
    for (const a of agents) this.hear(this.people.find((p) => p.key === a.key), a);
    if (this.calm) this.gather(TOGETHER + APART);
    return { came, left, grew };
  }

  leave(p) {
    this.lift.riders.forEach((r, i) => { if (r === p) this.lift.riders[i] = null; });
    this.people.splice(this.people.indexOf(p), 1);
  }

  // News about one agent
  hear(p, agent) {
    const before = p.agent.state, state = agent.state;
    p.agent = agent;
    if (state === "waiting") {
      if (p.kind !== "wait") this.go(p, "wait");
    } else if (p.kind === "wait") this.go(p, "desk");
    else if (state === "working" && before !== "working" && !["desk", "meet"].includes(p.kind)) this.go(p, "desk");
    else if (state !== "working" && before === "working" && p.kind === "desk") p.end = Math.min(p.end || Infinity, this.time + 3);
  }

  // Starts something: "desk", "wait", or one of the shared places. False when there is no room.
  go(p, kind) {
    const home = kind === "desk" || kind === "wait";
    const spot = home ? this.plan.desk(p.office) : this.plan.spots[kind].find((s) => !this.people.some((q) => q.goal === s));
    if (!spot) return false;
    p.carry = p.kind === "printer" && !p.moving; // back with a printout
    p.say = "";
    p.bag = kind === "meet" || p.kind === "meet" || (p.bag && p.moving); // the laptop comes along
    const there = home && (p.kind === "desk" || p.kind === "wait");
    p.kind = kind;
    p.end = 0; // the clock starts on arrival
    p.stay = home ? (p.agent.state === "working" ? 25 + this.random() * 50 : 12 + this.random() * 20) * Math.max(1, this.people.length / 10) : STAY[kind];
    if (!there) this.send(p, spot); // from the desk to the desk: just stay there
    return true;
  }

  // Everybody who works together: the one who called for help first, then the helpers.
  teams() {
    const busy = (p) => p?.agent.state === "working", out = [];
    for (const boss of this.people) {
      const helpers = busy(boss) ? this.people.filter((p) => p.agent.with === boss.key && p !== boss && busy(p)) : [];
      if (helpers.length) out.push([boss, ...helpers]);
    }
    return out;
  }

  // Takes teams to the meeting room, and back when the work together is over.
  gather(dt) {
    const teams = this.teams(), all = new Set(teams.flat());
    for (const p of this.people) {
      p.joint = all.has(p) ? Math.min(TOGETHER, Math.max(0, p.joint) + dt) : Math.max(-APART, Math.min(0, p.joint) - dt);
      if (p.kind === "meet" && p.joint <= -APART) this.go(p, "desk");
    }
    for (const team of teams) {
      const ready = team.filter((p) => p.joint >= TOGETHER || p.kind === "meet"), sit = ready.filter((p) => p.kind === "meet");
      const free = this.plan.spots.meet.filter((s) => !this.people.some((p) => p.goal === s)).length;
      if (ready.length < 2 || (sit.length < 2 && sit.length + free < 2)) continue; // nobody works "together" alone
      for (const p of ready) if (p.kind !== "meet" && this.go(p, "meet")) Object.assign(p, { met: 0, said: null, talksTo: null });
      for (const p of team) p.boss = team[0];
    }
    for (const p of this.people) if (p.talksTo && !(p.talksTo.kind === "meet" && p.talksTo.boss === p && this.people.includes(p.talksTo))) Object.assign(p, { talksTo: null, say: "" });
    for (const p of this.people) if (p.kind === "meet" && !this.people.some((q) => q !== p && q.kind === "meet" && (q.boss === p.boss))) this.go(p, "desk");
  }

  // The first words when a helper has sat down next to the one who called it: the real task.
  talk(p) {
    const boss = p.boss;
    if (!boss || boss === p || !this.people.includes(boss) || boss.kind !== "meet" || boss.path.length) return;
    if (boss.talksTo && boss.talksTo !== p) return;
    if (p.met >= LINES.length) return;
    boss.talksTo = p;
    p.said ??= this.time + 0.8;
    const n = Math.floor((this.time - p.said) / 4.2), { task } = p.agent, line = LINES[n];
    p.met = Math.max(0, n);
    boss.say = n >= 0 && line && n % 2 === 0 ? line(task.length > 90 ? task.slice(0, 88) + "…" : task) : "";
    p.say = n >= 0 && line && n % 2 === 1 ? line() : "";
    if (p.met >= LINES.length) boss.talksTo = p.said = null;
  }

  // What comes after a stay is over
  think(p) {
    const { state } = p.agent;
    if (state === "waiting") return void this.go(p, "wait");
    if (state === "working") return void this.go(p, "desk"); // at the laptop until the work is done
    if (p.kind !== "desk") return void this.go(p, "desk");
    const places = ["coffee", "sofa", "terrace", "coffee", "sofa", "terrace", "train", "train", "trophy", "printer", "server", "desk"];
    if (!this.go(p, this.pick(places))) this.go(p, "desk");
  }

  send(p, spot) {
    p.goal = spot;
    if (this.calm) return void Object.assign(p, { x: spot.x, y: spot.f * FLOOR, z: spot.z, face: spot.face, path: [], moving: false, ride: "", bag: false });
    // On the stairs or in the elevator the new plan starts at the next floor.
    const between = Math.abs(p.y / FLOOR - Math.round(p.y / FLOOR)) > 0.0005;
    if ((p.ride && p.ride !== "call") || (p.moving && p.path[0]?.s && between)) return void (p.turnTo = spot);
    p.ride = "";
    p.turnTo = null;
    const far = Math.abs(spot.f - Math.round(p.y / FLOOR)), queue = this.people.filter((q) => q.ride === "call").length;
    p.by = !far ? "" : this.random() < (far === 1 ? 0.4 : 0.72 + far * 0.03) - queue * (far < 4 ? 0.15 : 0.05) ? "lift" : "stairs";
    p.path = this.plan.trip(p, spot, p.by);
    p.wait = p.moving ? 0 : 0.35;
    p.moving = true;
  }

  step(dt) {
    this.time += dt;
    this.ride(dt);
    this.gather(dt);
    this.people.forEach((p, i) => (p.path.length ? this.walk(p, i, dt) : this.act(p)));
  }

  act(p) {
    if (p.kind === "wait") return;
    if (p.kind === "meet") return this.talk(p);
    if (!p.end) p.end = this.time + p.stay;
    if (this.time >= p.end) this.think(p);
  }

  walk(p, i, dt) {
    if (p.wait > 0) return void (p.wait -= dt);
    if (p.path[0].lift != null) return this.byLift(p, dt);
    let left = (p.path[0].s ? 1.0 : 1.35) * dt;
    const n = p.path[0]; // give way to somebody close in front
    if (this.people.some((q, j) => j < i && q.moving && !q.ride && Math.abs(q.y - p.y) < 0.6 && Math.hypot(q.x - p.x, q.z - p.z) < 0.7 && (q.x - p.x) * (n.x - p.x) + (q.z - p.z) * (n.z - p.z) > 0)) left *= 0.25;
    while (left > 0 && p.path.length && p.path[0].lift == null) {
      left = toward(p, p.path[0], left);
      if (left < 0) break;
      p.path.shift();
      if (p.turnTo && Math.abs(p.y / FLOOR - Math.round(p.y / FLOOR)) < 0.0005) return this.send(p, p.turnTo);
    }
    if (!p.path.length) Object.assign(p, { moving: false, face: p.goal.face, carry: false, bag: false });
  }

  // ---- the elevator: it keeps going one way while it can, and waits for people at the door ----

  ride(dt) {
    const L = this.lift, wanted = (p) => (p.turnTo ? p.turnTo.f : p.path[0].lift);
    if (L.to != null) {
      const y = L.to * FLOOR, d = Math.abs(y - L.y);
      L.v = Math.min(1.5 + this.plan.floors * 0.15, L.v + 1.5 * dt, Math.sqrt(2.6 * d) + 0.04);
      const m = Math.min(d, L.v * dt);
      L.y += Math.sign(y - L.y) * m;
      if (d - m < 0.002) {
        L.calls.delete(L.to);
        Object.assign(L, { y, f: L.to, to: null, v: 0, open: true, hold: 1.5 });
      }
      return;
    }
    if (L.open) {
      L.door = Math.min(1, L.door + dt / 0.65);
      if (this.people.some((p) => p.ride === "in" || p.ride === "out")) L.hold = Math.max(L.hold, 0.5);
      else if (L.door === 1) L.hold -= dt;
      if (L.hold <= 0) L.open = false;
      L.calls.delete(L.f);
      return;
    }
    L.door = Math.max(0, L.door - dt / 0.65);
    if (L.calls.delete(L.f)) return void Object.assign(L, { open: true, hold: 1.5 });
    if (L.door) return;
    // A full elevator only stops where somebody gets out.
    const out = L.riders.filter(Boolean).map(wanted).filter((f) => f !== L.f);
    const stops = L.riders.includes(null) ? [...new Set([...L.calls, ...out])] : out;
    if (!stops.length) return;
    const ahead = stops.filter((f) => (f - L.f) * L.dir > 0);
    L.to = (ahead.length ? ahead : stops).sort((a, b) => Math.abs(a - L.f) - Math.abs(b - L.f))[0];
    L.dir = Math.sign(L.to - L.f);
  }

  byLift(p, dt) {
    const L = this.lift, f = Math.round(p.y / FLOOR), to = p.turnTo ? p.turnTo.f : p.path[0].lift;
    const here = L.to == null && L.open && L.door > 0.9;
    if (!p.ride) Object.assign(p, { ride: "call", since: this.time });
    if (p.ride === "call") {
      p.face = PI;
      const goal = p.turnTo || p.goal;
      if (this.time - p.since > 30 && Math.abs(goal.f - f) <= 4) { // waited long enough: the stairs
        Object.assign(p, { turnTo: null, goal, ride: "", by: "stairs" });
        p.path = this.plan.trip(p, goal, "stairs");
        return;
      }
      const spare = L.riders.filter((q) => !q).length;
      const ahead = this.people.filter((q) => q.ride === "call" && q !== p && Math.abs(q.y - p.y) < 0.1 && (q.since < p.since || (q.since === p.since && q.id < p.id))).length;
      const seat = ahead < spare ? L.riders.indexOf(null) : -1;
      if (here && L.f === f && seat >= 0) {
        L.riders[seat] = p;
        Object.assign(p, { seat, ride: "in" });
      } else if (!(L.to == null && L.f === f && (L.open || seat < 0))) L.calls.add(f);
    } else if (p.ride === "in") {
      if (toward(p, { x: [7.3, 6.8, 7.8][p.seat % 3], y: f * FLOOR, z: p.seat < 3 ? 1.08 : 1.72 }, 1.2 * dt) >= 0) Object.assign(p, { ride: "on", face: 0 });
    } else if (p.ride === "on") {
      Object.assign(p, { y: L.y, face: 0 });
      if (here && L.f === to) p.ride = "out";
      else L.calls.add(to);
    } else if (toward(p, { x: [7.3, 6.95, 7.65][p.seat % 3], y: L.f * FLOOR, z: 3.1 }, 1.2 * dt) >= 0) {
      L.riders[p.seat] = null;
      p.ride = "";
      p.path.shift();
      if (p.turnTo) this.send(p, p.turnTo);
    }
  }
}

// Walks towards a point. Returns what is left of the way it could go, or -1 when it isn't there yet.
function toward(p, to, left) {
  const dx = to.x - p.x, dy = to.y - p.y, dz = to.z - p.z, d = Math.hypot(dx, dy, dz);
  if (d <= left) {
    Object.assign(p, { x: to.x, y: to.y, z: to.z });
    return left - d;
  }
  p.x += (dx / d) * left;
  p.y += (dy / d) * left;
  p.z += (dz / d) * left;
  return -1;
}

// ---- in words ----

export const stateWord = (p) =>
  ({ waiting: "Waiting for you", quiet: "No news" })[p.agent.state] ?? (p.kind === "meet" ? "Working together" : p.agent.state === "working" ? "Working" : "On a break");

const PLACE = { desk: "In the office", work: "At the laptop in the office", wait: "In the office", meet: "At the table in the meeting room, with the laptop", printer: "At the printer", server: "In the server room", coffee: "At the coffee machine", sofa: "On the sofa", terrace: "On the terrace", train: "At the training bag", trophy: "Looking at the trophies" };
const WAY = { desk: "Going to the office", wait: "Going to the office", meet: "On the way to the meeting room", printer: "On the way to the printer", server: "On the way to the server room", coffee: "On the way to the coffee machine", sofa: "On the way to the lounge", terrace: "On the way to the terrace", train: "On the way to the training corner", trophy: "On the way to the trophies" };
export const placeWord = (p) => (p.path.length ? WAY[p.kind] + ({ lift: ", by elevator", stairs: ", by the stairs" }[p.by] ?? "") : PLACE[p.kind === "desk" && p.agent.state === "working" ? "work" : p.kind]);

export const doingWord = (p) =>
  p.agent.doing || { waiting: "Needs an answer from you", working: "Working", break: "Nothing to do right now" }[p.agent.state] || "No news from this agent";
