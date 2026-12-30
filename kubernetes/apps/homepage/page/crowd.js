// Who is where in the office. The agents' real state decides what they do: at work they are at their
// desk, waiting for Jayden they sit there with a hand up, with nothing to do they take a break, and a
// helper meets the one who called it. The way there (stairs, elevator, printer) is for show.
import { Building, FLOOR } from "./plan.js";

const PI = Math.PI;
const STAY = { printer: 7, server: 12, coffee: 10, sofa: 22, terrace: 16, meet: 20 };
const MEET_WAIT = 60; // seconds a pair waits for the meeting room

export class Crowd {
  constructor({ calm = false, random = Math.random } = {}) {
    this.calm = calm;       // no walking: people are just there
    this.random = random;
    this.plan = new Building();
    this.people = [];
    this.time = 0;
    this.next = 0;
    this.pairs = [];        // [caller, helper, until when they wait for the room]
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
      const p = { id, key: agent.key, agent, office, path: [], kind: "desk", end: 0, say: "", mate: null, moving: false, ride: "", by: "", carry: false, wait: 0, with: null };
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
    return { came, left, grew };
  }

  leave(p) {
    this.lift.riders.forEach((r, i) => { if (r === p) this.lift.riders[i] = null; });
    this.pairs = this.pairs.filter((x) => !x.includes(p));
    this.people.splice(this.people.indexOf(p), 1);
    if (p.mate) this.after(p.mate);
  }

  // News about one agent
  hear(p, agent) {
    const before = p.agent.state, state = agent.state;
    p.agent = agent;
    if (agent.with !== p.with) {
      p.with = agent.with;
      const caller = this.people.find((q) => q.key === agent.with);
      if (caller && !this.calm) this.pairs.push([caller, p, this.time + MEET_WAIT]);
    }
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
    const mate = p.mate;
    p.carry = p.kind === "printer" && !p.moving; // back with a printout
    p.say = "";
    p.mate = null;
    if (mate?.mate === p) this.after(mate);
    const there = home && (p.kind === "desk" || p.kind === "wait");
    p.kind = kind;
    p.end = 0; // the clock starts on arrival
    p.stay = home ? (p.agent.state === "working" ? 25 + this.random() * 50 : 12 + this.random() * 20) * Math.max(1, this.people.length / 10) : STAY[kind];
    if (!there) this.send(p, spot); // from the desk to the desk: just stay there
    return true;
  }

  // The other half of a meeting that ended
  after(p) {
    p.mate = null;
    if (p.kind === "meet") this.go(p, p.agent.state === "waiting" ? "wait" : "desk");
  }

  meet(caller, helper) {
    const seats = this.plan.spots.meet;
    if (this.people.some((p) => seats.includes(p.goal))) return false;
    const task = helper.agent.task, short = task.length > 90 ? task.slice(0, 88) + "…" : task;
    const lines = [short ? `Can you take this? ${short}` : "Can you help me with this?", "On it.", "Tell me when it's done.", "Will do."];
    const flip = caller.x < helper.x ? 0 : 1;
    [[caller, helper], [helper, caller]].forEach(([p, other], turn) => {
      if (p.mate) this.after(p.mate);
      Object.assign(p, { kind: "meet", mate: other, lines, turn, say: "", carry: false, end: 0, stay: STAY.meet });
      this.send(p, seats[(turn + flip) % 2]);
    });
    return true;
  }

  // What comes after a stay is over
  think(p) {
    const { state } = p.agent;
    if (state === "waiting") return void this.go(p, "wait");
    if (p.kind !== "desk") return void this.go(p, "desk");
    const places = state === "working" ? ["printer", "server", "desk", "desk"] : ["coffee", "sofa", "terrace", "coffee", "sofa", "terrace", "printer", "server", "desk"];
    if (!this.go(p, this.pick(places))) this.go(p, "desk");
  }

  send(p, spot) {
    p.goal = spot;
    if (this.calm) return void Object.assign(p, { x: spot.x, y: spot.f * FLOOR, z: spot.z, face: spot.face, path: [], moving: false, ride: "" });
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
    this.pairs = this.pairs.filter(([a, b, until]) => {
      if (this.time > until || a.agent.state === "waiting" || b.agent.state === "waiting") return false;
      return a.kind === "meet" || b.kind === "meet" || !this.meet(a, b);
    });
    this.people.forEach((p, i) => (p.path.length ? this.walk(p, i, dt) : this.act(p)));
  }

  act(p) {
    if (p.kind === "wait") return;
    if (p.kind === "meet") {
      const m = p.mate;
      if (!m || m.kind !== "meet") return void this.go(p, "desk");
      if (m.path.length) return void (p.say = "");
      if (!p.end) p.end = m.end || this.time + p.stay;
      const n = Math.floor((this.time - (p.end - p.stay) - 0.8) / 4.7);
      p.say = n >= 0 && n < 4 && n % 2 === p.turn ? p.lines[n] : "";
    } else if (!p.end) p.end = this.time + p.stay;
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
    if (!p.path.length) Object.assign(p, { moving: false, face: p.goal.face, carry: false });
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
  ({ waiting: "Waiting for you", quiet: "No news" })[p.agent.state] ?? (p.kind === "meet" ? "In a meeting" : p.agent.state === "working" ? "Working" : "On a break");

const PLACE = { desk: "In the office", wait: "In the office", meet: "In the meeting room", printer: "At the printer", server: "In the server room", coffee: "At the coffee machine", sofa: "On the sofa", terrace: "On the roof terrace" };
const WAY = { desk: "Going to the office", wait: "Going to the office", meet: "On the way to the meeting room", printer: "On the way to the printer", server: "On the way to the server room", coffee: "On the way to the coffee machine", sofa: "On the way to the lounge", terrace: "On the way to the terrace" };
export const placeWord = (p) => (p.path.length ? WAY[p.kind] + ({ lift: ", by elevator", stairs: ", by the stairs" }[p.by] ?? "") : PLACE[p.kind]);

export const doingWord = (p) =>
  p.agent.doing || { waiting: "Needs an answer from you", working: "Working", break: "Nothing to do right now" }[p.agent.state] || "No news from this agent";
