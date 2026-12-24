// Checks that the morning pick left its note: a page named "Pick note <date>" (the coach may add a
// suffix such as "(2)") in the Roadmap space. Usage: node check.mjs YYYY-MM-DD
// Reads ANYTYPE_API_BASE_URL and ANYTYPE_API_KEY. Exits 0 when the note exists, 1 otherwise.
// Search can lag behind a write, so a missing note is looked for up to 4 times, PICK_CHECK_WAIT_MS
// apart (default 5000). A refused key (401, 403) stops at once.
// Prints one fixed reason and never a key, a URL or a page name. Standard library only.
const TRIES = 4;
const MAX_PAGES = 50;
const wait = Number(process.env.PICK_CHECK_WAIT_MS ?? 5000);
const fail = (why) => { console.log(`check failed: ${why}`); process.exit(1); };
const date = process.argv[2];
const base = (process.env.ANYTYPE_API_BASE_URL ?? "").replace(/\/+$/, "");
const key = process.env.ANYTYPE_API_KEY ?? "";
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !base || !key) fail("missing input");

// Problems carry a reason and whether another try could help.
class Problem extends Error {
  constructor(reason, retry) { super(reason); this.reason = reason; this.retry = retry; }
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        "Anytype-Version": "2025-11-08",
        Authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Problem("Anytype can't be reached", true);
  }
  if (!res.ok) {
    throw new Problem(`Anytype answered ${res.status}`, res.status === 429 || res.status >= 500);
  }
  try { return await res.json(); } catch { throw new Problem("unreadable answer", true); }
}

async function findNote() {
  let space;
  for (let page = 0; !space; page++) {
    if (page >= MAX_PAGES) throw new Problem("too many spaces", false);
    const res = await call("GET", `/v1/spaces?offset=${page * 100}&limit=100`);
    const data = res.data ?? [];
    space = data.find((s) => s.name === "Roadmap");
    if (!space && !(res.pagination?.has_more && data.length)) throw new Problem("the Roadmap space was not found", false);
  }
  const prefix = `Pick note ${date}`;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await call("POST", `/v1/spaces/${encodeURIComponent(space.id)}/search?offset=${page * 100}&limit=100`,
      { query: prefix });
    const data = res.data ?? [];
    if (data.some((o) => !o.archived && typeof o.name === "string" && o.name.startsWith(prefix))) return true;
    if (!(res.pagination?.has_more && data.length)) return false;
  }
  throw new Problem("too many search results", false);
}

let last = "no pick note for today";
for (let attempt = 1; attempt <= TRIES; attempt++) {
  try {
    if (await findNote()) process.exit(0);
    last = "no pick note for today";
  } catch (e) {
    if (!(e instanceof Problem)) fail("unexpected error");
    if (!e.retry) fail(e.reason);
    last = e.reason;
  }
  if (attempt < TRIES) await new Promise((ok) => setTimeout(ok, wait));
}
fail(last);
