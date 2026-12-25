// A cheap check before Claude runs. Usage: node precheck.mjs YYYY-MM-DD (today in America/Chicago).
// Reads ANYTYPE_API_BASE_URL and ANYTYPE_API_KEY. Prints one fixed word and exits 0:
//   weekly  no pick note dated this Monday or later starts with the line "Week's first pick"
//   refill  the week's first pick has run, and This week has no open task
//   skip    anything else: nothing to pick today
// On any problem it prints "error" and exits 1, so the caller treats it as a failed run.
// It never prints a key, a URL, a page name or task text. Standard library only.
const MAX_PAGES = 50;
const MARKER = "Week's first pick";
const fail = () => { console.log("error"); process.exit(1); };
const date = process.argv[2];
const base = (process.env.ANYTYPE_API_BASE_URL ?? "").replace(/\/+$/, "");
const key = process.env.ANYTYPE_API_KEY ?? "";
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !base || !key) fail();

// This week's Monday, worked out on the calendar date alone, so no time zone is applied.
function mondayOf(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) fail();
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      "Anytype-Version": "2025-11-08",
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const e = new Error("status");
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// Reads every page of a list (or of a search, when `body` is given).
async function all(path, body) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await call(body === undefined ? "GET" : "POST", `${path}${sep}offset=${page * 100}&limit=100`, body);
    // An answer of another shape is an error, never an empty list: that would fail open.
    if (!Array.isArray(res.data)) throw new Error("bad answer");
    const data = res.data;
    out.push(...data);
    if (!(res.pagination?.has_more && data.length)) return out;
  }
  throw new Error("too many pages");
}

const prop = (o, name) => (o.properties ?? []).find((p) => p.name === name);

async function decide() {
  const monday = mondayOf(date);
  const spaces = await all("/v1/spaces");
  const space = spaces.find((s) => s.name === "Roadmap");
  if (!space) throw new Error("no space");
  const sp = `/v1/spaces/${encodeURIComponent(space.id)}`;

  // Is there a note from this Monday on whose first line is exactly the marker?
  const hits = await all(`${sp}/search`, { query: "Pick note" });
  const notes = hits.filter((o) => {
    const m = typeof o.name === "string" && o.name.match(/^Pick note (\d{4}-\d{2}-\d{2})/);
    return !o.archived && m && m[1] >= monday;
  });
  let marked = false;
  for (const n of notes) {
    let j;
    try {
      j = await call("GET", `${sp}/objects/${encodeURIComponent(n.id)}`);
    } catch (e) {
      if (e.status === 404 || e.status === 410) continue; // gone since the search: skip it
      throw e;
    }
    if (typeof j.object?.markdown !== "string") throw new Error("bad answer");
    // The first body line. An older server may leave the title in front as "# <name>".
    const lines = j.object.markdown.split("\n").map((l) => l.trim());
    if (lines[0] === `# ${n.name}`) lines.shift();
    if (lines[0] === MARKER) { marked = true; break; }
  }
  if (!marked) return "weekly";

  // Open tasks on This week (the old value Today counts as This week).
  const types = await all(`${sp}/types`);
  const type = types.find((t) => t.name === "Roadmap task");
  if (!type) throw new Error("no type");
  const tasks = await all(`${sp}/objects?type=${encodeURIComponent(type.key)}`);
  const open = tasks.some((o) => {
    if (o.archived === true) return false;
    const list = prop(o, "List")?.select;
    const name = typeof list === "string" ? list : list?.name;
    if (name !== "This week" && name !== "Today") return false;
    const done = (o.properties ?? []).find((p) => p.key === "done" || p.name === "Done");
    return done?.checkbox !== true && prop(o, "Ticked in GitHub")?.checkbox !== true;
  });
  return open ? "skip" : "refill";
}

try {
  console.log(await decide());
} catch {
  fail();
}
