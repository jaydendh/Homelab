import { createHash, randomUUID } from "node:crypto";
import { DONE_NAME, SYNC_PROPS } from "./schema.mjs";

const [ROADMAP_ID, FILE, HEADING, PLACE, TICKED, DONE_ON] = SYNC_PROPS.map((p) => p.name);

// YYYY-MM-DD in the given time zone.
export function localDate(now, zone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// Kept in the state for a task that was already ticked when the roadmap was first imported.
// It means "has no Done on date, and never gets one": the Done on property stays empty in Anytype.
export const BEFORE_IMPORT = "before-import";
const shown = (doneOn) => (doneOn === BEFORE_IMPORT ? null : doneOn);

const byPlace = (a, b) => a.place - b.place;

// Pair the leftovers that share a key, in order of place.
function pairBy(keyOf, oldLeft, newLeft, pairs) {
  const groups = new Map();
  for (const o of oldLeft) {
    const k = keyOf(o);
    if (!groups.has(k)) groups.set(k, { olds: [], news: [] });
    groups.get(k).olds.push(o);
  }
  for (const n of newLeft) {
    const g = groups.get(keyOf(n));
    if (g) g.news.push(n);
  }
  const usedOld = new Set();
  const usedNew = new Set();
  for (const { olds, news } of groups.values()) {
    olds.sort(byPlace);
    news.sort(byPlace);
    for (let i = 0; i < Math.min(olds.length, news.length); i++) {
      pairs.push([olds[i], news[i]]);
      usedOld.add(olds[i]);
      usedNew.add(news[i]);
    }
  }
  return [oldLeft.filter((o) => !usedOld.has(o)), newLeft.filter((n) => !usedNew.has(n))];
}

export function matchTasks(old, files) {
  const all = files.flatMap((f) => f.tasks.map((t) => ({ ...t, file: f.name })));
  const pairs = [];
  let oldLeft = [...old];
  let newLeft = all;
  // Key parts are joined with NUL, which cannot appear in a file name or a line.
  const steps = [
    (t) => `${t.file}\0${t.raw}`, // same file, same line (a move to another heading)
    (t) => t.raw, // same line in another file (a renamed file)
    (t) => `${t.file}\0${t.heading}`, // same file, same heading (a reword)
  ];
  for (const keyOf of steps) [oldLeft, newLeft] = pairBy(keyOf, oldLeft, newLeft, pairs);
  return { pairs, added: newLeft, removed: oldLeft };
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
  }
  return value;
}

// Stage 2 adds two lists of ids (both empty in stage 1):
//   followGitHub  tasks changed on both sides (planWriteBacks' `unsure`): Anytype's tick is set to
//                 GitHub's, as for a tick changed on GitHub. GitHub wins.
//   forceTicked   tasks whose tick a write-back commit put on GitHub in a run that then stopped
//                 before Anytype was told: Ticked in GitHub is set again, whatever the state says.
export function planChanges({ state, files, live, today, importing, followGitHub = new Set(), forceTicked = new Set() }) {
  const { pairs, added, removed } = matchTasks(state.tasks, files);
  const gone = new Set(state.gone);
  const creates = [];
  const updates = [];
  const archives = [];
  const next = [];

  for (const [s, t] of pairs) {
    const base = { ...s, file: t.file, heading: t.heading, raw: t.raw, title: t.title, done: t.done, place: t.place, notes: t.notes };
    if (gone.has(s.id)) {
      next.push({ ...base, doneOn: s.doneOn });
      continue;
    }
    if (s.objectId === null) {
      // Created in a run that stopped before Anytype answered: create it now.
      const doneOn = t.done ? s.doneOn ?? today : null;
      next.push({ ...base, doneOn });
      creates.push({ id: s.id, fields: createFields(s.id, t, doneOn) });
      continue;
    }
    const seen = live.get(s.objectId);
    if (!seen) {
      next.push(s); // Anytype did not report it: leave it alone
      continue;
    }
    const tickChanged = t.done !== s.done;
    const takeGitHub = tickChanged || followGitHub.has(s.id);
    const anytypeDone = takeGitHub ? t.done : seen.done;
    let doneOn = s.doneOn;
    if (!t.done && !anytypeDone) doneOn = null;
    else if (doneOn === null) doneOn = today;

    const fields = {};
    if (t.file !== s.file) fields[FILE] = t.file;
    if (t.heading !== s.heading) fields[HEADING] = t.heading;
    if (t.place !== s.place) fields[PLACE] = t.place;
    if (t.title !== s.title) fields.name = t.title;
    if (t.notes !== s.notes) fields.body = t.notes;
    if (t.done !== s.done || forceTicked.has(s.id)) fields[TICKED] = t.done;
    if (takeGitHub && seen.done !== t.done) fields[DONE_NAME] = t.done;
    if (shown(doneOn) !== shown(s.doneOn)) fields[DONE_ON] = shown(doneOn);
    if (Object.keys(fields).length) updates.push({ id: s.id, objectId: s.objectId, fields });
    next.push({ ...base, doneOn });
  }

  for (const t of added) {
    const id = randomUUID();
    const doneOn = t.done ? (importing ? BEFORE_IMPORT : today) : null;
    creates.push({ id, fields: createFields(id, t, doneOn) });
    next.push({ id, objectId: null, file: t.file, heading: t.heading, raw: t.raw, title: t.title, done: t.done, place: t.place, notes: t.notes, doneOn });
  }

  const stillGone = new Set(next.map((t) => t.id));
  for (const s of removed) {
    if (gone.has(s.id) || s.objectId === null) continue; // nothing in Anytype to archive
    // A ticked task that is removed still counts for its week: stamp Done on first.
    const doneSomewhere = s.done || live.get(s.objectId)?.done === true;
    if (doneSomewhere && s.doneOn === null) { // the before-import marker is not null: no stamp
      updates.push({ id: s.id, objectId: s.objectId, fields: { [DONE_ON]: today } });
    }
    archives.push({ id: s.id, objectId: s.objectId });
  }

  const hash = createHash("sha256")
    .update(JSON.stringify(stable({ creates: creates.map(hashable), updates, archives })))
    .digest("hex");
  return {
    creates,
    updates,
    archives,
    nextState: {
      version: 1,
      tasks: next,
      gone: state.gone.filter((id) => stillGone.has(id)),
      allowed: state.allowed,
    },
    hash,
  };
}

// New ids are random, so they are left out of the hash: the same input must hash the same.
function hashable({ fields }) {
  const { [ROADMAP_ID]: _id, ...rest } = fields;
  return { fields: rest };
}

function createFields(id, t, doneOn) {
  const fields = {
    [ROADMAP_ID]: id,
    name: t.title,
    body: t.notes,
    [FILE]: t.file,
    [HEADING]: t.heading,
    [PLACE]: t.place,
    [TICKED]: t.done,
    [DONE_ON]: shown(doneOn),
  };
  if (t.done) fields[DONE_NAME] = true;
  return fields;
}

// A task that only moved (Place, File, Heading) is not a change the owner made: it stays in the
// plan and the hash, but does not count toward the limit.
const MOVE_ONLY = new Set([FILE, HEADING, PLACE]);
const isMove = (u) => Object.keys(u.fields).every((k) => MOVE_ONLY.has(k));

// `writeIds`: the tasks whose tick goes back to GitHub this run (stage 2). A task counts once,
// even when Anytype also gets an update for it.
export function isBraked(plan, { maxArchives = 20, maxChanges = 50, importing, writeIds = [] }) {
  if (importing) return false;
  const counted = new Set(plan.updates.filter((u) => !isMove(u)).map((u) => u.id));
  const changes = plan.creates.length + counted.size + writeIds.filter((id) => !counted.has(id)).length;
  return plan.archives.length > maxArchives || changes > maxChanges;
}

// Stage 2: the ticks and unticks made in Anytype that GitHub does not have yet.
//
// Three versions: GitHub now (`files`), Anytype now (`live`), and how both looked after the last
// run (the state's `done`, which is GitHub's tick then; Anytype was set to it, unless I changed
// it in Anytype since). A tick is one of two values, so:
//
//   Anytype changed, GitHub did not   -> write Anytype's tick to GitHub (a write)
//   both changed the tick             -> they agree; nothing to write
//   GitHub changed, Anytype did not   -> stage 1 copies GitHub's tick to Anytype
//
// A write needs the line to be certainly the same line as last run: same file, same text, and,
// for a line that is in its file more than once, the file's task lines as they were (otherwise
// which copy is which is a guess). If GitHub changed the line in the same window, the task is
// held, and GitHub wins: it is never written, and with write-back on, stage 1 sets Anytype's
// tick back to GitHub's (`unsure`, passed to planChanges as followGitHub). The ids stay in
// `unsure` until both sides agree, so a run that stops partway cannot turn a guess into a write.
// A removed line is archived by stage 1, and nothing is written.
//
// Missing is not unticked: only an object that came back with its own Roadmap ID counts, so an
// answer without properties can never look like an untick. `skip` holds tasks that stage 1
// rewrites from GitHub this run (restored from the Bin).
export function planWriteBacks({ state, files, live, gone, skip = new Set(), unsure = new Set() }) {
  const { pairs, removed } = matchTasks(state.tasks, files);
  const byName = new Map(files.map((f) => [f.name, f]));
  const writes = [];
  const held = [];
  const stillUnsure = [];
  const anytypeTick = (s) => {
    if (s.objectId === null || gone.has(s.id) || skip.has(s.id)) return null;
    const seen = live.get(s.objectId);
    if (!seen || seen.archived || seen.rmId !== s.id || seen.done === s.done) return null;
    return seen.done;
  };
  const was = new Map(); // file -> its tasks after the last run
  for (const s of state.tasks) {
    if (!was.has(s.file)) was.set(s.file, []);
    was.get(s.file).push(s);
  }
  const linesOf = (list) => JSON.stringify([...list].sort(byPlace).map((x) => [x.heading, x.raw]));
  const guessed = (t) => {
    const before = was.get(t.file) ?? [];
    const now = byName.get(t.file).tasks;
    const twice = before.filter((x) => x.raw === t.raw).length > 1 || now.filter((x) => x.raw === t.raw).length > 1;
    return twice && linesOf(before) !== linesOf(now);
  };
  for (const [s, t] of pairs) {
    const done = anytypeTick(s);
    if (done === null || t.done !== s.done) continue;
    let why = null;
    if (unsure.has(s.id)) why = "changed on both sides in an earlier run";
    else if (t.file !== s.file || t.raw !== s.raw) why = "reworded or moved on GitHub";
    else if (guessed(t)) why = "the line is in the file more than once, and GitHub changed the file's task lines";
    if (why) {
      held.push({ id: s.id, file: t.file, place: t.place, title: t.title, done, why });
      stillUnsure.push(s.id);
      continue;
    }
    const f = byName.get(t.file);
    const nth = f.tasks.filter((x) => x.raw === t.raw && x.place < t.place).length;
    writes.push({ id: s.id, file: t.file, line: t.raw, nth, place: t.place, done, title: t.title, ...(f.sha ? { blob: f.sha } : {}) });
  }
  for (const s of removed) {
    const done = anytypeTick(s);
    if (done !== null) held.push({ id: s.id, file: s.file, title: s.title, done, why: "removed on GitHub" });
  }
  const order = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.place ?? 0) - (b.place ?? 0) || (a.title < b.title ? -1 : 1));
  return { writes: writes.sort(order), held: held.sort(order), unsure: stillUnsure.sort() };
}
