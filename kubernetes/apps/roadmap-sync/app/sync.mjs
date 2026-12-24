// One-way sync: the private GitHub roadmap -> the Roadmap space in Anytype, every 5 minutes.
// Standard library only. Logs carry counts and short reasons, never a key, the repository or task text.
// The status page (private, in Anytype) may show task titles.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ReadError, readRoadmap } from "./github.mjs";
import { AnytypeError, CANT_REACH, makeClient } from "./anytype.mjs";
import { BEFORE_IMPORT, localDate, planChanges, isBraked } from "./plan.mjs";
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
  return {
    spaceName: env.SPACE_NAME || "Roadmap",
    timezone: env.TIMEZONE || "America/Chicago",
    dryRun: env.DRY_RUN !== "0", // a real run only when DRY_RUN is exactly "0"
    importing: env.IMPORT === "1",
    maxArchives,
    maxChanges,
    anytypeUrl: env.ANYTYPE_URL || "http://127.0.0.1:31012",
    githubApi: env.GITHUB_API || "https://api.github.com",
    stateDir: env.STATE_DIR || "/data/sync",
    githubToken: secret(secretDir, "github-token"),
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

function pageText({ when, lastGood, outcome, problem, counts, gone, note, changes, github }) {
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
  return out.join("\n");
}

const ZERO = { creates: 0, updates: 0, archives: 0 };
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
    result = { outcome: "failed", counts: { ...ZERO }, reason };
    await reportFailure({ settings, now, anytype, statePath, reason, started: e?.applyStarted === true });
  }
  const c = result.counts;
  tell(office, "rest");
  log(`run ${result.outcome}: ${c.creates} create, ${c.updates} update, ${c.archives} archive${result.reason ? `, ${result.reason}` : ""}`);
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

  // 4. Plan.
  const plan = planChanges({ state, files, live, today, importing: noState });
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
  const counts = countsOf(plan);
  const oldById = new Map(state.tasks.map((t) => [t.id, t]));
  const titleOf = (id) => oldById.get(id)?.title ?? "(unknown)";
  const changes = describe(plan, titleOf);
  const goneCount = plan.nextState.gone.length;
  // The rest of an interrupted import is not a new change: leave it out of the brake's count.
  const braking = { ...plan, creates: plan.creates.filter((c) => !resuming.has(c.id)) };
  const braked = isBraked(braking, { maxArchives: settings.maxArchives, maxChanges: settings.maxChanges, importing: noState });

  // 5. Dry run: show the plan, change nothing else (not even the state or Allow this).
  if (settings.dryRun) {
    await write(status.allow, {
      github: found, when: iso, lastGood: iso, outcome: "dry-run", problem: null, counts, gone: goneCount, changes,
      note: `Dry run: nothing was changed.${braked ? " A real run would be braked until you tick Allow this." : ""}`,
    });
    await push();
    return { outcome: "dry-run", counts };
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
      await write(false, {
        github: found, when: iso, lastGood, outcome: "braked", problem: "too many changes at once", counts, gone: goneCount, changes,
        note: "Braked: nothing was changed. Tick Allow this to let exactly these changes through. "
          + "Tick it the same day: Done on dates are part of the change, so a change allowed after local midnight is held once more.",
      });
      state.statusId = statusId;
      saveState(statePath, state);
      return { outcome: "braked", counts };
    }
  }

  // 6. Apply: creates, then updates, then archives.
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
  });
  const writing = counts.creates + counts.updates + counts.archives;
  if (writing > 0) tell(office, "typing", writing);
  try {
    if (plan.creates.length > 0) saveState(statePath, partial()); // so an orphan can be adopted later
    for (const c of plan.creates) {
      created.set(c.id, await anytype.createTask(spaceId, c));
      saveState(statePath, partial());
    }
    for (const u of plan.updates) await anytype.updateTask(spaceId, u.objectId, u.fields);
    for (const a of plan.archives) await anytype.archiveTask(spaceId, a.objectId);
  } catch (e) {
    if (e && typeof e === "object") e.applyStarted = true; // the failure page must not say "nothing changed"
    throw e;
  }

  const final = {
    ...next,
    tasks: next.tasks.map((t) => (created.has(t.id) ? { ...t, objectId: created.get(t.id) } : t)),
    allowed: null,
    statusId,
    lastGood: iso,
  };
  saveState(statePath, final);
  const before = statusId;
  await write(false, {
    github: found, when: iso, lastGood: iso, outcome: "applied", problem: null, counts, gone: goneCount,
    note: allowedRun ? "These changes were allowed, and Allow this is cleared." : null,
  });
  if (statusId !== before) saveState(statePath, { ...final, statusId });
  await push();
  return { outcome: "applied", counts };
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
  const github = { read: () => readRoadmap({ api: settings.githubApi, repo: settings.repo, token: settings.githubToken }) };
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
