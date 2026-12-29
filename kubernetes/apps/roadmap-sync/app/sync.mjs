// The sync between the private GitHub roadmap and the Roadmap space in Anytype, every 5 minutes.
// Stage 1: GitHub -> Anytype. Stage 2 (write-back): a tick or untick made in Anytype goes back to
// GitHub through writer.mjs, behind its own setting, WRITE_BACK_DRY_RUN.
// Standard library only. Logs carry counts and short reasons, never a key, the repository or task text.
// The status page (private, in Anytype) may show task titles.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ReadError, readRoadmap } from "./github.mjs";
import { AnytypeError, CANT_REACH, makeClient } from "./anytype.mjs";
import { BEFORE_IMPORT, localDate, planChanges, planWriteBacks, isBraked } from "./plan.mjs";
import { WriteConflict, WriteError, writeCheckOffs } from "./writer.mjs";
import { DONE_NAME, SYNC_PROPS } from "./schema.mjs";
import { buildLists, makeListServer, makeSnapshotStore } from "./lists.mjs";
import { makeOffice } from "./office.mjs";

const [, FILE, HEADING, PLACE, TICKED, DONE_ON] = SYNC_PROPS.map((p) => p.name);

const INTERVAL_MS = 300_000;
const LISTS_PORT = 8080; // Today and This week for the homepage (read-only JSON)
const SHOWN = 20; // changes listed on the status page

export const STATE_UNREADABLE = "the state file can't be read";
export const UNEXPECTED = "unexpected error";
export const NO_TASKS = "GitHub gave no tasks";
const RETRY_MS = 30_000; // after "Anytype can't be reached" (it may still be starting)
const RETRIES = 4;

export class SettingsError extends Error {}

class StateError extends Error {
  constructor() {
    super(STATE_UNREADABLE);
    this.reason = STATE_UNREADABLE;
  }
}

function secret(dir, name, optional = false) {
  try {
    return fs.readFileSync(path.join(dir, name), "utf8").trim();
  } catch (e) {
    if (optional) return null;
    // The file name is not secret; its content is never shown.
    const file = path.join(dir, name);
    throw new SettingsError(e.code === "ENOENT" ? `${file} is missing` : `${file} can't be read`);
  }
}

// A whole number, 0 or more. Anything else is refused, so the brake can never be switched off by a typo.
function whole(env, name, fallback) {
  if (env[name] === undefined) return fallback;
  if (!/^\d{1,9}$/.test(env[name])) throw new SettingsError(`${name} must be a whole number, 0 or more`);
  return Number(env[name]);
}

export function readSettings(env, secretDir = "/secret") {
  const maxArchives = whole(env, "MAX_ARCHIVES", 20);
  const maxChanges = whole(env, "MAX_CHANGES", 50);
  const kuma = secret(secretDir, "kuma-push-url", true);
  // Stage 2 writes to GitHub only when this is exactly "0" (and DRY_RUN is "0"). Until then it
  // lists, on the Sync status page, the lines it would tick, and needs no write key.
  const writeBackDryRun = env.WRITE_BACK_DRY_RUN !== "0";
  return {
    spaceName: env.SPACE_NAME || "Roadmap",
    timezone: env.TIMEZONE || "America/Chicago",
    dryRun: env.DRY_RUN !== "0", // a real run only when DRY_RUN is exactly "0"
    writeBackDryRun,
    importing: env.IMPORT === "1",
    maxArchives,
    maxChanges,
    anytypeUrl: env.ANYTYPE_URL || "http://127.0.0.1:31012",
    githubApi: env.GITHUB_API || "https://api.github.com",
    stateDir: env.STATE_DIR || "/data/sync",
    githubToken: secret(secretDir, "github-token"), // read-only: every read uses this one
    // Contents read and write on the roadmap only: used only to write the check-offs.
    githubWriteToken: writeBackDryRun ? null : secret(secretDir, "github-write-token"),
    repo: secret(secretDir, "roadmap-repo"),
    anytypeKey: secret(secretDir, "anytype-key"),
    kumaUrl: kuma || null,
  };
}

function loadState(statePath) {
  let text;
  try {
    text = fs.readFileSync(statePath, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new StateError();
  }
  try {
    const s = JSON.parse(text);
    if (s.version !== 1 || !Array.isArray(s.tasks) || !Array.isArray(s.gone)) throw new Error();
    // Stage 2's marks (see run): kept only while they are needed, so most states have neither.
    if (s.unsure !== undefined && !Array.isArray(s.unsure)) throw new Error();
    if (s.written !== undefined && (s.written === null || typeof s.written !== "object" || Array.isArray(s.written))) throw new Error();
    return s;
  } catch {
    throw new StateError();
  }
}

// Write a temporary file, then rename it over the state file.
function saveState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, statePath);
}

function describe(plan, titleOf) {
  const lines = [];
  for (const c of plan.creates) lines.push(`- create: ${c.fields.name}`);
  for (const u of plan.updates) lines.push(`- update: ${titleOf(u.id)} (${Object.keys(u.fields).join(", ")})`);
  for (const a of plan.archives) lines.push(`- archive: ${titleOf(a.id)}`);
  return lines;
}

const ticksIn = (list) => list.filter((x) => x.done).length;
const toTick = (list) => `${ticksIn(list)} to tick, ${list.length - ticksIn(list)} to untick`;

// The write-back's part of the Sync status page, or null when there is nothing to say.
function writeBackText(wb) {
  if (!wb || (wb.writes.length === 0 && wb.held.length === 0)) return null;
  const out = [];
  const { outcome, writes, held } = wb;
  if (outcome === "dry-run") out.push(`- Write-back to GitHub: dry run, nothing was written: ${toTick(writes)}. It writes only when DRY_RUN and WRITE_BACK_DRY_RUN are both "0"`);
  if (outcome === "braked") out.push(`- Write-back to GitHub: braked with the rest, nothing was written: ${toTick(writes)}`);
  if (outcome === "committed") out.push(`- Write-back to GitHub: ticked ${ticksIn(wb.applied)}, unticked ${wb.applied.length - ticksIn(wb.applied)}, in one commit`);
  if (outcome === "conflict") out.push(`- Write-back to GitHub: ${wb.reason}, so nothing was written (${toTick(writes)}). It tries again next run`);
  if (outcome === "failed") out.push(`- Write-back to GitHub: ${wb.reason}. Nothing was written (${toTick(writes)})`);
  if (writes.length > 0 && outcome !== "committed") {
    const label = outcome === "dry-run" ? "Would tick in GitHub" : "To tick in GitHub";
    out.push("", `${label}, first ${Math.min(SHOWN, writes.length)} of ${writes.length}:`,
      ...writes.slice(0, SHOWN).map((x) => `- ${x.done ? "tick" : "untick"}: ${x.title} (${x.file})`));
  }
  if (held.length > 0) {
    const dry = outcome === "dry-run";
    const undone = (h) => `${dry ? "In a real run, GitHub wins" : "GitHub wins"}: the ${h.done ? "tick" : "untick"} in Anytype is undone and nothing is written${dry ? "; in this dry run it stays" : ""}`;
    out.push("", `Changed on both sides, so never written (GitHub wins), first ${Math.min(SHOWN, held.length)} of ${held.length}:`,
      ...held.slice(0, SHOWN).map((h) => `- ${h.title} (${h.file}): ${h.why}. ${h.why.startsWith("removed")
        ? "The task is archived and nothing is written"
        : undone(h)}`));
  }
  return out.join("\n");
}

function pageText({ when, lastGood, outcome, problem, counts, gone, note, changes, github, writeBack }) {
  const out = [
    `- Last good run: ${lastGood ?? "none yet"}`,
    `- This run (${when}): ${outcome}`,
    `- Problem: ${problem ?? "none"}`,
    `- Planned: ${counts.creates} to create, ${counts.updates} to update, ${counts.archives} to archive`,
    `- Deleted in Anytype: ${gone} (they stay deleted until you restore them from the Bin)`,
  ];
  if (github) out.push(`- In GitHub: ${github.tasks} tasks in ${github.files} files, ${github.ticked} ticked`);
  if (note) out.push("", note);
  if (changes?.length) {
    out.push("", `First ${Math.min(SHOWN, changes.length)} of ${changes.length} changes:`, ...changes.slice(0, SHOWN));
  }
  const wb = writeBackText(writeBack);
  if (wb) out.push("", wb);
  return out.join("\n");
}

const ZERO = { creates: 0, updates: 0, archives: 0 };
const NO_WRITE_BACK = { outcome: "none", ticks: 0, unticks: 0, held: 0 };

// The run's result for the write-back: counts and a fixed reason only, never a title.
function writeBackResult(wb) {
  const list = wb.outcome === "committed" ? wb.applied : wb.writes;
  const outcome = wb.writes.length === 0 ? "none" : wb.outcome;
  return { outcome, ticks: ticksIn(list), unticks: list.length - ticksIn(list), held: wb.held.length, ...(wb.reason ? { reason: wb.reason } : {}) };
}

function writeBackLog(r) {
  if (!r || (r.outcome === "none" && r.held === 0)) return null;
  const n = `${r.ticks} to tick, ${r.unticks} to untick, ${r.held} held`;
  if (r.outcome === "dry-run") return `write-back dry run: ${n}`;
  if (r.outcome === "braked") return `write-back braked: ${n}`;
  if (r.outcome === "committed") return `write-back committed: ${r.ticks} ticked, ${r.unticks} unticked, ${r.held} held`;
  if (r.outcome === "conflict") return `write-back conflict: ${r.reason}, trying again next run`;
  if (r.outcome === "failed") return `write-back failed: ${r.reason}`;
  return `write-back: ${r.held} held, changed on both sides`;
}
const countsOf = (plan) => ({ creates: plan.creates.length, updates: plan.updates.length, archives: plan.archives.length });

// The office is a courtesy: a call that throws, or answers late, never touches the run.
const tell = (office, what, ...args) => {
  try {
    Promise.resolve(office?.[what]?.(...args)).catch(() => {});
  } catch {
    // ignored
  }
};

export async function runOnce({ settings, now, github, anytype, statePath, log, push, lists, office }) {
  let result;
  tell(office, "reading");
  try {
    result = await run({ settings, now, github, anytype, statePath, push, lists, log, office });
  } catch (e) {
    const reason = e instanceof ReadError || e instanceof AnytypeError || e instanceof StateError ? e.reason : UNEXPECTED;
    result = { outcome: "failed", counts: { ...ZERO }, reason, writeBack: e?.writeBack ?? NO_WRITE_BACK };
    await reportFailure({ settings, now, anytype, statePath, reason, started: e?.applyStarted === true });
  }
  const c = result.counts;
  tell(office, "rest");
  log(`run ${result.outcome}: ${c.creates} create, ${c.updates} update, ${c.archives} archive${result.reason ? `, ${result.reason}` : ""}`);
  const wbLine = writeBackLog(result.writeBack);
  if (wbLine) log(wbLine);
  return result;
}

// Best effort: say on the status page that the run failed. Never touches the state, Allow this or Kuma.
async function reportFailure({ settings, now, anytype, statePath, reason, started }) {
  try {
    const spaceId = await anytype.findSpace(settings.spaceName);
    const status = await anytype.readStatus(spaceId);
    let state = null;
    try { state = loadState(statePath); } catch { /* shown as no last good run */ }
    const text = pageText({
      when: now.toISOString(), lastGood: state?.lastGood ?? null, outcome: "failed", problem: reason,
      counts: { ...ZERO }, gone: state?.gone.length ?? 0, note: started ? "Stopped partway; the next run carries on." : "Nothing was changed.",
    });
    await anytype.writeStatus(spaceId, text, status.allow, state?.statusId ?? status.objectId ?? undefined);
  } catch {
    // the page is a courtesy
  }
}

async function run({ settings, now, github, anytype, statePath, push, lists, log, office }) {
  const iso = now.toISOString();
  const today = localDate(now, settings.timezone);

  // 1. Read everything first. Any error here ends the run with no change.
  const { files } = await github.read();
  const found = {
    tasks: files.reduce((n, f) => n + f.tasks.length, 0),
    files: files.length,
    ticked: files.reduce((n, f) => n + f.tasks.filter((t) => t.done).length, 0),
  };
  const spaceId = await anytype.findSpace(settings.spaceName);
  const live = await anytype.listTasks(spaceId);
  // Anytype was read: refresh the homepage's snapshot, whatever the rest of this run does.
  // A run that fails before this point leaves the old snapshot, which turns stale after 15 minutes.
  // It must never fail the run: a problem here only costs the cards one refresh.
  try {
    lists?.set(buildLists(live, now, settings.timezone));
  } catch {
    log?.("lists snapshot failed");
  }
  const status = await anytype.readStatus(spaceId);
  const saved = loadState(statePath);
  const noState = saved === null;
  const state = saved ?? { version: 1, tasks: [], gone: [], allowed: null };
  let statusId = state.statusId ?? status.objectId ?? undefined;
  const lastGood = state.lastGood ?? null;
  // Missing is not deleted: no tasks at all, while tasks are held, is a bad read.
  if (found.tasks === 0 && state.tasks.length > 0) throw new ReadError(NO_TASKS);

  const write = async (allow, page) => {
    statusId = await anytype.writeStatus(spaceId, pageText(page), allow, statusId);
  };
  const empty = { ...ZERO };

  // 2. No state yet.
  // A lost state file must not turn IMPORT=1 into a second import: a first import saves its state
  // before its first create, so synced tasks without a state file mean the state was lost.
  const alreadySynced = [...live.values()].some((v) => v.rmId);
  if (noState && !settings.dryRun && (!settings.importing || alreadySynced)) {
    await write(status.allow, {
      when: iso, lastGood, github: found, outcome: "no-state", problem: alreadySynced ? "the state file is missing" : "no state file yet", counts: empty, gone: 0,
      note: alreadySynced
        ? "Nothing was changed. The space already holds synced tasks but the state file is missing, so importing again would duplicate them. Restore the state file."
        : "Nothing was changed. Set IMPORT=1 once to import the roadmap, then set it back to 0.",
    });
    return { outcome: "no-state", counts: empty };
  }

  // Adopt orphans: a create that Anytype saved but whose answer never reached the state.
  const byRoadmapId = new Map();
  for (const [objectId, v] of live) if (v.rmId) byRoadmapId.set(v.rmId, objectId);
  for (const t of state.tasks) {
    if (t.objectId === null && byRoadmapId.has(t.id)) t.objectId = byRoadmapId.get(t.id);
  }
  const resuming = new Set(state.tasks.filter((t) => t.objectId === null).map((t) => t.id));

  // 3. Gone tasks (deleted or in the Bin) and restored ones.
  const gone = new Set(state.gone);
  const restored = new Set();
  for (const t of state.tasks) {
    if (t.objectId === null) continue;
    const seen = live.get(t.objectId);
    const present = seen !== undefined && !seen.archived;
    if (gone.has(t.id)) {
      if (present) {
        gone.delete(t.id);
        restored.add(t.id);
      }
      continue;
    }
    if (present) continue;
    let isGone = seen !== undefined; // listed, but archived
    if (!isGone) {
      const g = await anytype.getTask(spaceId, t.objectId);
      isGone = !g.exists || g.archived;
    }
    if (isGone) gone.add(t.id);
  }
  state.gone = [...gone];

  // 4. Stage 2 first: the ticks made in Anytype that GitHub does not have yet, and the tasks
  // changed on both sides (`unsure`), which are never written. With write-back on, stage 1 sets
  // their tick in Anytype back to GitHub's (GitHub wins). In a dry run the write-backs are only
  // listed and left out of the brake and its fingerprint, so stage 1 runs exactly as before.
  const writeBackOn = !settings.dryRun && settings.writeBackDryRun === false;
  const wb = { outcome: writeBackOn ? "on" : "dry-run", writes: [], held: [], applied: [], reason: null };
  let unsure = [];
  if (!noState) {
    const r = planWriteBacks({ state, files, live, gone, skip: restored, unsure: new Set(state.unsure ?? []) });
    Object.assign(wb, { writes: r.writes, held: r.held });
    unsure = r.unsure;
  }
  const followGitHub = new Set(writeBackOn ? unsure : []);
  // Tasks a write-back commit ticked in a run that stopped before Anytype heard of it.
  const written = { ...(state.written ?? {}) };
  const forceTicked = new Set(Object.keys(written));

  // Plan. `from` is GitHub as read, or as it is after this run's write-back commit.
  const makePlan = (from) => {
    const plan = planChanges({ state, files: from, live, today, importing: noState, followGitHub, forceTicked });
    for (const id of restored) {
      // A restored task gets every sync-owned field from GitHub, even those that look unchanged.
      const nt = plan.nextState.tasks.find((t) => t.id === id);
      if (!nt || nt.objectId === null) continue;
      const fields = { [FILE]: nt.file, [HEADING]: nt.heading, [PLACE]: nt.place, name: nt.title, body: nt.notes, [TICKED]: nt.done, [DONE_ON]: nt.doneOn === BEFORE_IMPORT ? null : nt.doneOn };
      if (nt.done && !live.get(nt.objectId).done) fields[DONE_NAME] = true;
      const u = plan.updates.find((x) => x.id === id);
      if (u) u.fields = { ...fields, ...u.fields };
      else plan.updates.push({ id, objectId: nt.objectId, fields });
    }
    // Allow this counts for that exact change only: forced restore updates are part of the fingerprint.
    let hash = plan.hash;
    if (restored.size > 0) {
      const forced = plan.updates.filter((u) => restored.has(u.id)).map((u) => [u.id, u.objectId, u.fields]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      if (forced.length > 0) hash = createHash("sha256").update(plan.hash + JSON.stringify(forced)).digest("hex");
    }
    return { plan, hash };
  };
  let { plan, hash } = makePlan(files);
  const writingBack = writeBackOn && wb.writes.length > 0;
  if (writingBack) {
    const writes = wb.writes.map((x) => [x.id, x.file, x.line, x.nth, x.done]);
    hash = createHash("sha256").update(hash + JSON.stringify({ writes })).digest("hex");
  }
  let counts = countsOf(plan);
  const oldById = new Map(state.tasks.map((t) => [t.id, t]));
  const titleOf = (id) => oldById.get(id)?.title ?? "(unknown)";
  const changes = describe(plan, titleOf);
  const goneCount = plan.nextState.gone.length;
  // The rest of an interrupted import is not a new change: leave it out of the brake's count.
  const braking = { ...plan, creates: plan.creates.filter((c) => !resuming.has(c.id)) };
  const braked = isBraked(braking, {
    maxArchives: settings.maxArchives, maxChanges: settings.maxChanges, importing: noState,
    writeIds: writingBack ? wb.writes.map((x) => x.id) : [],
  });

  // 5. Dry run: show the plan, change nothing else (not even the state or Allow this).
  if (settings.dryRun) {
    await write(status.allow, {
      github: found, when: iso, lastGood: iso, outcome: "dry-run", problem: null, counts, gone: goneCount, changes, writeBack: wb,
      note: `Dry run: nothing was changed.${braked ? " A real run would be braked until you tick Allow this." : ""}`,
    });
    await push();
    return { outcome: "dry-run", counts, writeBack: writeBackResult(wb) };
  }

  // Brake.
  let allowedRun = false;
  if (braked) {
    if (status.allow && hash === state.allowed) {
      allowedRun = true;
    } else {
      // A tick on a different change is cleared: a tick never lets through a change I didn't see.
      state.allowed = hash;
      // A restored task is still waiting for its rewrite: keep it in gone until an apply.
      state.gone = [...new Set([...state.gone, ...restored])];
      if (writingBack) wb.outcome = "braked";
      await write(false, {
        github: found, when: iso, lastGood, outcome: "braked", problem: "too many changes at once", counts, gone: goneCount, changes, writeBack: wb,
        note: "Braked: nothing was changed. Tick Allow this to let exactly these changes through. "
          + "Tick it the same day: Done on dates are part of the change, so a change allowed after local midnight is held once more.",
      });
      state.statusId = statusId;
      saveState(statePath, state);
      return { outcome: "braked", counts, writeBack: writeBackResult(wb) };
    }
  }

  // 6. Apply. First the write-back, as one commit on GitHub. If it lands, the plan for Anytype is
  // made again from GitHub as it is now, so the tasks it ticked get Ticked in GitHub and Done on,
  // and the state records the tick as agreed on both sides. If it does not land (a push at the
  // same moment, or an error), nothing was written: stage 1 goes ahead with GitHub as read, the
  // tick stays in Anytype, and the next run tries again.
  const writing = counts.creates + counts.updates + counts.archives + (writingBack ? wb.writes.length : 0);
  if (writing > 0) tell(office, "typing", writing);
  if (writingBack) {
    try {
      const r = await github.write({
        changes: wb.writes, date: today, source: "Anytype",
        max: allowedRun ? wb.writes.length : settings.maxChanges,
      });
      // "nothing" means GitHub no longer matches what this run read: the same as a push in between.
      if (r.outcome !== "committed") throw new WriteConflict();
      wb.outcome = "committed";
      wb.applied = r.applied;
      if (r.applied.length > 0) {
        // The commit is on GitHub: record that before anything else can fail. Otherwise a run
        // that stops now would leave the old tick in the state, and an untick I then make on
        // GitHub would look like a tick still to write, so it would be written a second time.
        for (const x of r.applied) {
          written[x.id] = x.done;
          if (oldById.has(x.id)) oldById.set(x.id, { ...oldById.get(x.id), done: x.done });
        }
        saveState(statePath, {
          ...state,
          tasks: state.tasks.map((t) => oldById.get(t.id) ?? t),
          gone: [...new Set([...state.gone, ...restored])], // a restored task is not rewritten yet
          unsure: [...new Set([...(state.unsure ?? []), ...unsure])],
          written,
          statusId,
        });
        const flips = new Map(r.applied.map((x) => [`${x.file}\0${x.place}`, x.done]));
        const after = files.map((f) => ({
          ...f,
          tasks: f.tasks.map((t) => (flips.has(`${f.name}\0${t.place}`) ? { ...t, done: flips.get(`${f.name}\0${t.place}`) } : t)),
        }));
        ({ plan } = makePlan(after)); // the brake and its fingerprint were decided above
        counts = countsOf(plan);
      }
    } catch (e) {
      wb.outcome = e instanceof WriteConflict ? "conflict" : "failed";
      wb.reason = e instanceof WriteError ? e.reason : UNEXPECTED;
    }
  }
  // The marks the next run needs: `unsure` until both sides agree, `written` until Anytype has
  // been told (a run that applied everything has told it).
  const marks = (stopped) => ({
    ...(unsure.length > 0 ? { unsure } : {}),
    ...(stopped && Object.keys(written).length > 0 ? { written } : {}),
  });
  const created = new Map();
  const pendingUpdates = new Set(plan.updates.map((u) => u.id));
  const next = plan.nextState;
  const partial = () => ({
    ...next,
    tasks: [
      ...next.tasks.map((t) => {
        if (created.has(t.id)) return { ...t, objectId: created.get(t.id) };
        return pendingUpdates.has(t.id) && oldById.has(t.id) ? oldById.get(t.id) : t;
      }),
      ...plan.archives.map((a) => oldById.get(a.id)).filter(Boolean), // not archived yet
    ],
    gone: [...new Set([...next.gone, ...[...restored].filter((id) => pendingUpdates.has(id))])],
    allowed: state.allowed,
    statusId,
    lastGood,
    ...marks(true),
  });
  try {
    if (plan.creates.length > 0) saveState(statePath, partial()); // so an orphan can be adopted later
    for (const c of plan.creates) {
      created.set(c.id, await anytype.createTask(spaceId, c));
      saveState(statePath, partial());
    }
    for (const u of plan.updates) await anytype.updateTask(spaceId, u.objectId, u.fields);
    for (const a of plan.archives) await anytype.archiveTask(spaceId, a.objectId);
  } catch (e) {
    if (e && typeof e === "object") {
      e.applyStarted = true; // the failure page must not say "nothing changed"
      e.writeBack = writeBackResult(wb); // a commit that landed is still reported
    }
    throw e;
  }

  const final = {
    ...next,
    tasks: next.tasks.map((t) => (created.has(t.id) ? { ...t, objectId: created.get(t.id) } : t)),
    allowed: null,
    statusId,
    lastGood: iso,
    ...marks(false),
  };
  saveState(statePath, final);
  const before = statusId;
  await write(false, {
    github: found, when: iso, lastGood: iso, outcome: "applied", problem: null, counts, gone: goneCount, writeBack: wb,
    note: allowedRun ? "These changes were allowed, and Allow this is cleared." : null,
  });
  if (statusId !== before) saveState(statePath, { ...final, statusId });
  // A write-back that failed (not a conflict, which is retried and normal) skips the push, so
  // Uptime Kuma raises an alert: a refused or expired write key must not go unnoticed.
  if (wb.outcome !== "failed") await push();
  return { outcome: "applied", counts, writeBack: writeBackResult(wb) };
}

// Run, and when Anytype can't be reached (it may still be starting), try again after 30 s,
// up to 4 more times, before the caller waits its full interval.
export async function runUntilReachable(runFn, sleep, stillRunning = () => true) {
  let result = await runFn();
  for (let i = 0; i < RETRIES && stillRunning() && result.outcome === "failed" && result.reason === CANT_REACH; i++) {
    await sleep(RETRY_MS);
    if (!stillRunning()) break;
    result = await runFn();
  }
  return result;
}

function makePush(url) {
  return async () => {
    if (!url) return;
    try {
      const u = new URL(url);
      u.searchParams.set("status", "up");
      u.searchParams.set("msg", "OK");
      await fetch(u, { signal: AbortSignal.timeout(10_000) });
    } catch {
      // a push never fails a run
    }
  };
}

async function main() {
  const settings = readSettings(process.env);
  const anytype = makeClient({ base: settings.anytypeUrl, key: settings.anytypeKey });
  const github = {
    read: () => readRoadmap({ api: settings.githubApi, repo: settings.repo, token: settings.githubToken }),
    // Only called when WRITE_BACK_DRY_RUN is "0", and then the write key is there (readSettings).
    write: (req) => writeCheckOffs({ api: settings.githubApi, repo: settings.repo, token: settings.githubWriteToken, ...req }),
  };
  const statePath = path.join(settings.stateDir, "state.json");
  const push = makePush(settings.kumaUrl);
  const log = (line) => console.log(line);
  const office = makeOffice({ url: process.env.OFFICE_URL, tokenFile: process.env.OFFICE_TOKEN_FILE });
  tell(office, "start");
  const lists = makeSnapshotStore();
  const server = makeListServer(lists);
  server.on("error", () => log("lists server error")); // the sync itself carries on
  server.listen(LISTS_PORT, "0.0.0.0");

  let running = true;
  let goodbye = Promise.resolve();
  let wake = () => {};
  process.on("SIGTERM", () => {
    running = false;
    // Say goodbye (at most 2 s), then the program ends by itself when the loop and server are done.
    goodbye = Promise.race([Promise.resolve(office.end()).catch(() => {}), new Promise((r) => setTimeout(r, 2500).unref())]);
    server.close();
    server.closeAllConnections();
    wake();
  });
  // A wait that SIGTERM cuts short.
  const sleep = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  while (running) {
    await runUntilReachable(
      () => runOnce({ settings, now: new Date(), github, anytype, statePath, log, push, lists, office }),
      sleep,
      () => running,
    );
    if (!running) break;
    await sleep(INTERVAL_MS);
  }
  server.close();
  await goodbye;
  log("stopped");
}

// import.meta.main also holds when the file is reached through a symlink (a ConfigMap mount).
if (import.meta.main) {
  main().catch((e) => {
    console.log(e instanceof SettingsError ? `sync could not start: ${e.message}` : "sync could not start");
    process.exit(1);
  });
}
