// The one writer for check-offs (stage 2). Every tick or untick that goes back to the roadmap,
// from the roadmap sync now and from the Team workspace agent or the notes app later, goes
// through writeCheckOffs, so the rules hold for all of them:
//
// - It changes only the box of a task line ("[ ]" <-> "[x]") and adds lines to today's entry in
//   log.md. It never adds, moves or deletes a line, and never touches the notes under a task.
// - One commit per call, straight to main, built on the commit it read. The ref is moved without
//   force, so if anyone pushed in between, the commit is dropped (WriteConflict) and the caller
//   tries again later.
// - No author or committer is sent: GitHub fills in the owner of the key, with no bot in sight.
//
// A change: { file, line, nth, done, title, blob? }
//   file   a top-level roadmap file, such as "projects.md"
//   line   the task's text after its box, as tasks.mjs gives it (task.raw)
//   nth    0 for the first task line with that text in the file, 1 for the second, ...
//   done   true to tick, false to untick
//   title  the task's plain title, for log.md
//   blob   optional: the file's blob sha when the caller read it. If the file has changed since,
//          the whole call is a WriteConflict and nothing is written.
//
// Standard library only. Errors carry a fixed reason, never the key, the repository's name or
// task text.
import { SKIPPED, taskLines } from "./tasks.mjs";

export const WRITE_REFUSED = "GitHub refused the write key";
export const WRITE_NOT_FOUND = "the roadmap was not found with the write key";
export const CANT_WRITE = "GitHub can't be written";
export const CONFLICT = "GitHub changed during the run";
export const PUSH_REFUSED = "GitHub refused the push to main";
export const TOO_MANY = "too many check-offs for one commit";
export const DOUBLE = "two check-offs for the same line";
export const NOT_TEXT = "a roadmap file is not UTF-8 text";
export const BAD_CHANGE = "a check-off is not well formed";
export const UNSAFE = "the edit would change more than the boxes";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;
const SHA = /^[0-9a-f]{40,64}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9_.\/-]+$/;
const LOG_FILE = "log.md";
const FILE_MODES = new Set(["100644", "100755"]);
const LINE_SPLIT = /(\r\n|\r|\n)/;

export class WriteError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "WriteError";
    this.reason = reason;
  }
}

export class WriteConflict extends WriteError {
  constructor() {
    super(CONFLICT);
    this.name = "WriteConflict";
  }
}

async function request(method, url, token, { body, accept = "application/vnd.github+json", conflictOn = [] } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: "Bearer " + token,
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "roadmap-sync",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new WriteError(CANT_WRITE);
  }
  const drain = () => response.body?.cancel().catch(() => {});
  if (conflictOn.includes(response.status)) {
    // 422 also answers a protected branch: only "not a fast forward" means someone pushed first.
    let text = "";
    try { text = (await response.text()).slice(0, 2000); } catch { /* no reason given */ }
    if (response.status === 409 || /fast.?forward/i.test(text)) throw new WriteConflict();
    throw new WriteError(PUSH_REFUSED);
  }
  if (response.status === 401 || response.status === 403) {
    await drain();
    throw new WriteError(WRITE_REFUSED);
  }
  if (response.status === 404) {
    await drain();
    throw new WriteError(WRITE_NOT_FOUND);
  }
  if (response.status !== 200 && response.status !== 201) {
    await drain();
    throw new WriteError(CANT_WRITE);
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_BYTES) throw new Error("too big");
      chunks.push(chunk);
    }
  } catch {
    await drain();
    throw new WriteError(CANT_WRITE);
  }
  return Buffer.concat(chunks);
}

async function json(method, url, token, options) {
  const data = await request(method, url, token, options);
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    throw new WriteError(CANT_WRITE);
  }
}

function sha(value) {
  if (typeof value !== "string" || !SHA.test(value)) throw new WriteError(CANT_WRITE); // it goes into an address
  return value;
}

function decode(bytes) {
  try {
    // ignoreBOM keeps a byte order mark in the text, so it is written back as it was.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new WriteError(NOT_TEXT);
  }
}

/**
 * Flips the boxes of the given task lines in one file's text. Returns
 * { text, applied: [change], skipped: [{ change, reason }] }. Throws UNSAFE if the result
 * would differ from the input anywhere but in those boxes.
 */
export function flipLines(text, changes) {
  // The sync's reader drops up to two byte order marks before it counts the task lines (one in
  // its decoder, one by hand), so the writer counts them the same way. The marks stay in the file.
  const bom = /^\uFEFF{0,2}/.exec(text)[0];
  const parts = text.split(LINE_SPLIT); // lines at even places, their line ends at odd places
  const found = taskLines(text.slice(bom.length));
  const applied = [];
  const skipped = [];
  const flipped = new Set();
  for (const change of changes) {
    const same = found.filter((f) => f.task.raw === change.line);
    const hit = same[change.nth];
    if (!hit) {
      skipped.push({ change, reason: "the line is not in the file" });
      continue;
    }
    if (hit.task.done === change.done) {
      skipped.push({ change, reason: change.done ? "already ticked" : "already open" });
      continue;
    }
    const at = hit.index * 2;
    const line = parts[at];
    const box = line.indexOf("[");
    if (box < 0 || line[box + 2] !== "]" || !" xX".includes(line[box + 1])) throw new WriteError(UNSAFE);
    parts[at] = line.slice(0, box + 1) + (change.done ? "x" : " ") + line.slice(box + 2);
    flipped.add(at);
    applied.push(change);
  }
  const out = parts.join("");
  // Belt and braces: every line but the flipped ones is exactly as it was, and those differ by
  // one character, inside the box.
  const before = text.split(LINE_SPLIT);
  const after = out.split(LINE_SPLIT);
  if (before.length !== after.length) throw new WriteError(UNSAFE);
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue;
    if (!flipped.has(i) || before[i].length !== after[i].length) throw new WriteError(UNSAFE);
    let diff = 0;
    for (let j = 0; j < before[i].length; j++) if (before[i][j] !== after[i][j]) diff++;
    if (diff !== 1) throw new WriteError(UNSAFE);
  }
  return { text: out, applied, skipped };
}

const DATED = /^##[ \t]+(\d{4}-\d{2}-\d{2})(?![\d-])/;
const ENTRY_END = /^ {0,3}(?:#{1,2}(?:[ \t]|$)|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Adds `lines` to the entry `## <date>` in a log.md written newest first. If there is no such
 * entry, one is made above the newest older entry, or at the end. Only adds lines.
 */
export function addToLog(whole, date, lines) {
  // A byte order mark stays at the very start of the file, even when the new entry goes first.
  const bom = /^\uFEFF*/.exec(whole)[0];
  return bom + addToLogText(whole.slice(bom.length), date, lines);
}

function addToLogText(text, date, lines) {
  const eol = text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  if (text === "") return ["# Log", "", `## ${date}`, ...lines, ""].join(eol);
  const parts = text.split(LINE_SPLIT);
  const count = (parts.length + 1) / 2;
  const lineAt = (i) => parts[i * 2];
  // Where the entries are, outside code blocks.
  let fence = null;
  const dated = []; // [{ i, date }]
  const ends = new Set(); // lines that end an entry
  for (let i = 0; i < count; i++) {
    const line = lineAt(i);
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const d = DATED.exec(line);
    if (d) dated.push({ i, date: d[1] });
    if (ENTRY_END.test(line)) ends.add(i);
  }

  const insertAfter = (i, newLines) => {
    // After line i, before its own line end (which then follows the last new line).
    parts.splice(i * 2 + 1, 0, ...newLines.flatMap((l) => [eol, l]));
    return parts.join("");
  };
  const insertBefore = (i, newLines) => {
    parts.splice(i * 2, 0, ...newLines.flatMap((l) => [l, eol]));
    return parts.join("");
  };

  const today = dated.find((d) => d.date === date);
  if (today) {
    let last = today.i;
    for (let i = today.i + 1; i < count && !ends.has(i); i++) if (lineAt(i).trim() !== "") last = i;
    return insertAfter(last, lines);
  }
  const older = dated.find((d) => d.date < date);
  if (older) return insertBefore(older.i, [`## ${date}`, ...lines, ""]);
  let out = text;
  if (!/(\r\n|\r|\n)$/.test(out)) out += eol;
  if (!/(\r\n|\r|\n)(\r\n|\r|\n)$/.test(out) && out.trim() !== "") out += eol;
  return out + [`## ${date}`, ...lines, ""].join(eol);
}

// True when `after` is `before` with lines added and none changed or taken away, and the byte
// order marks at the start (if any) are the same.
function onlyAdds(whole, wholeAfter) {
  const bom = /^\uFEFF*/.exec(whole)[0];
  if (/^\uFEFF*/.exec(wholeAfter)[0] !== bom) return false;
  const before = whole.slice(bom.length);
  const a = before === "" ? [] : before.split(/\r\n|\r|\n/);
  const b = wholeAfter.slice(bom.length).split(/\r\n|\r|\n/);
  let i = 0;
  for (const line of b) if (i < a.length && line === a[i]) i++;
  return i === a.length && b.length > a.length;
}

const oneLine = (s) => String(s).split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean).join(" ");

function logLine(change, source) {
  return change.done
    ? `- Did: ${oneLine(change.title)} (ticked in ${source})`
    : `- Reopened: ${oneLine(change.title)} (unticked in ${source})`;
}

function message(applied, source) {
  const ticks = applied.filter((c) => c.done).length;
  const unticks = applied.length - ticks;
  const tasks = (n) => `${n} task${n === 1 ? "" : "s"}`;
  const parts = [];
  if (ticks) parts.push(`Tick ${tasks(ticks)}`);
  if (unticks) parts.push(parts.length ? `untick ${unticks}` : `Untick ${tasks(unticks)}`);
  return `${parts.join(" and ")} from ${source}`;
}

function check(changes, max) {
  if (!Array.isArray(changes)) throw new WriteError(BAD_CHANGE);
  if (changes.length > max) throw new WriteError(TOO_MANY);
  const seen = new Set();
  for (const c of changes) {
    const ok = c && typeof c.file === "string" && c.file !== "" && typeof c.line === "string"
      && Number.isInteger(c.nth) && c.nth >= 0 && typeof c.done === "boolean" && typeof c.title === "string"
      && (c.blob === undefined || typeof c.blob === "string");
    if (!ok) throw new WriteError(BAD_CHANGE);
    const key = `${c.file}\0${c.line}\0${c.nth}`;
    if (seen.has(key)) throw new WriteError(DOUBLE);
    seen.add(key);
  }
}

// A file the writer may change: a top-level Markdown file that the sync reads as part of the
// roadmap, never the README, log.md or the others the sync skips.
const writable = (entry) => entry && entry.type === "blob" && FILE_MODES.has(entry.mode)
  && !entry.path.includes("/") && entry.path.toLowerCase().endsWith(".md") && !SKIPPED.has(entry.path.toLowerCase());

/**
 * Ticks or unticks the given lines and logs them, in one commit on `branch`.
 * Returns { outcome: "committed", commit, applied, skipped } or { outcome: "nothing", applied: [], skipped }.
 * Throws WriteConflict when GitHub moved on (try again later), or WriteError with a fixed reason.
 */
export async function writeCheckOffs({ api, repo, token, branch = "main", date, source, changes, max = 50 }) {
  if (typeof repo !== "string" || !REPO.test(repo) || !BRANCH.test(branch)) throw new WriteError(CANT_WRITE);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || typeof source !== "string" || oneLine(source) === "") throw new WriteError(BAD_CHANGE);
  check(changes, max);
  if (changes.length === 0) return { outcome: "nothing", applied: [], skipped: [] };

  const base = `${api}/repos/${repo}`;
  const ref = await json("GET", `${base}/git/ref/heads/${branch}`, token);
  const parent = sha(ref?.object?.sha);
  const commit = await json("GET", `${base}/git/commits/${parent}`, token);
  const treeSha = sha(commit?.tree?.sha);
  const tree = await json("GET", `${base}/git/trees/${treeSha}`, token);
  if (!Array.isArray(tree?.tree)) throw new WriteError(CANT_WRITE);
  const entries = tree.tree.filter((e) => e && typeof e.path === "string");

  const readText = async (entry) => decode(await request("GET", `${base}/git/blobs/${sha(entry.sha)}`, token, { accept: "application/vnd.github.raw+json" }));

  // Group by file, in the order the files first appear.
  const byFile = new Map();
  changes.forEach((change, order) => {
    if (!byFile.has(change.file)) byFile.set(change.file, []);
    byFile.get(change.file).push({ change, order });
  });
  // Every file a caller read must still be as it read it, before anything is changed.
  for (const [file, list] of byFile) {
    const entry = entries.find((e) => e.path === file);
    if (list.some(({ change }) => change.blob !== undefined && change.blob !== entry?.sha)) throw new WriteConflict();
  }

  const applied = [];
  const skipped = [];
  const files = [];
  for (const [file, list] of byFile) {
    const entry = entries.find((e) => e.path === file);
    if (!writable(entry)) {
      for (const x of list) skipped.push({ ...x, reason: "the file is not in the roadmap" });
      continue;
    }
    const r = flipLines(await readText(entry), list.map((x) => x.change));
    for (const change of r.applied) applied.push({ change, order: list.find((x) => x.change === change).order });
    for (const s of r.skipped) skipped.push({ ...s, order: list.find((x) => x.change === s.change).order });
    if (r.applied.length > 0) files.push({ path: entry.path, mode: entry.mode, content: r.text });
  }
  const inOrder = (list) => list.sort((a, b) => a.order - b.order).map(({ order: _o, ...rest }) => rest);
  const done = inOrder(applied).map((x) => x.change);
  const notDone = inOrder(skipped);
  if (done.length === 0) return { outcome: "nothing", applied: [], skipped: notDone };

  const name = oneLine(source);
  const logEntry = entries.find((e) => e.path === LOG_FILE) ?? entries.find((e) => e.path.toLowerCase() === LOG_FILE);
  if (logEntry && (logEntry.type !== "blob" || !FILE_MODES.has(logEntry.mode))) throw new WriteError(UNSAFE);
  const logText = logEntry ? await readText(logEntry) : "";
  const newLog = addToLog(logText, date, done.map((c) => logLine(c, name)));
  if (!onlyAdds(logText, newLog)) throw new WriteError(UNSAFE);
  files.push({ path: logEntry?.path ?? LOG_FILE, mode: logEntry?.mode ?? "100644", content: newLog });

  const newTree = await json("POST", `${base}/git/trees`, token, {
    body: { base_tree: treeSha, tree: files.map((f) => ({ path: f.path, mode: f.mode, type: "blob", content: f.content })) },
  });
  const newCommit = await json("POST", `${base}/git/commits`, token, {
    body: { message: message(done, name), tree: sha(newTree?.sha), parents: [parent] },
  });
  const commitSha = sha(newCommit?.sha);
  // Never a force-push: if main moved since it was read, GitHub answers 422 and nothing changes.
  try {
    await json("PATCH", `${base}/git/refs/heads/${branch}`, token, { body: { sha: commitSha, force: false }, conflictOn: [409, 422] });
  } catch (e) {
    // No answer, or a bad one, does not prove that main did not move: look before saying so.
    // If main is this commit, it landed. If the look fails too, the first error stands.
    if (!(e instanceof WriteError) || e.reason !== CANT_WRITE) throw e;
    let tip = null;
    try {
      tip = (await json("GET", `${base}/git/ref/heads/${branch}`, token))?.object?.sha ?? null;
    } catch {
      // keep the first error
    }
    if (tip !== commitSha) throw e;
  }
  return { outcome: "committed", commit: commitSha, applied: done, skipped: notDone };
}
