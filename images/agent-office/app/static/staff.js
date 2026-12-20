// Everybody who works here is always in the building. The server only lists who is working; this adds
// the agents of every team who have nothing to do, with the state "idle" (on a break).
//
// An agent keeps the same id whether they work or not, so the same figure gets up from their break
// and starts. A second helper with the same name ("builder 2") is a visitor with an id of their own.

const idOf = (machine, name) => `agent:${encodeURIComponent(machine)}:${encodeURIComponent(name)}`;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export class Staff {
  constructor() {
    this.jobs = new Map();       // agent id -> the id of the helper they are now
    this.visitors = new Set();   // ids of helpers who got a figure of their own
    this.memory = new Map();     // agent id -> { task, steps } of their last job
  }

  // { people, teams } from the server -> everyone in the building. Nothing that was given is changed.
  everyone({ people, teams }) {
    const live = new Map(people.map((p) => [p.id, p]));
    for (const id of this.visitors) if (!live.has(id)) this.visitors.delete(id);
    // the same order in every message, so that two helpers of one name are never swapped
    const helpers = people.filter((p) => p.parent !== null).sort(byId);
    const staff = [], taken = new Set(), known = new Set();
    for (const [machine, agents] of Object.entries(teams ?? {})) {
      for (const name of new Set(agents.map((a) => a.name))) {
        const id = idOf(machine, name);
        known.add(id);
        const old = live.get(this.jobs.get(id));
        const now = old && !taken.has(old.id) ? old : helpers.find((p) => p.machine === machine && p.role === name && !this.visitors.has(p.id) && !taken.has(p.id));
        if (now) {
          taken.add(now.id);
          this.jobs.set(id, now.id);
          this.memory.set(id, { task: now.task ?? '', steps: [...(now.steps ?? [])] });
          staff.push({ ...now, id });
        } else {
          this.jobs.delete(id);
          const last = this.memory.get(id);
          staff.push({ id, machine, parent: 'break', role: name, project: '', state: 'idle', task: '', steps: [], last: null, before: last ? { task: last.task, steps: [...last.steps] } : null });
        }
      }
    }
    for (const map of [this.jobs, this.memory]) for (const id of map.keys()) if (!known.has(id)) map.delete(id);   // left the team: forgotten
    // a helper who is not an agent's present job and whose name is in a team is the second of that name
    for (const p of helpers) {
      if (taken.has(p.id)) continue;
      const names = Object.hasOwn(teams ?? {}, p.machine) ? teams[p.machine].map((a) => a.name) : [];
      if (names.includes(p.role)) this.visitors.add(p.id);
    }
    return [...people.filter((p) => !taken.has(p.id)), ...staff];
  }
}

// Who is at work and who is not. Somebody who is resting (a session after `Stop`, up to two hours) or on a break is not at work.
const NOT_AT_WORK = new Set(['idle', 'resting', 'off']);
export const atWork = (state) => !NOT_AT_WORK.has(state);

// What the card shows as the job of a person: their present task and steps while they work; the last ones, with titles
// for something that is over, when they don't. Somebody on a break has them in `before` (maybe nothing); somebody resting still has their own.
export function jobOf(person) {
  if (atWork(person.state)) return { job: person, over: false };
  return { job: person.state === 'idle' ? person.before ?? null : person, over: true };
}
