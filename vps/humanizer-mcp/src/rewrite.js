// Goes through the paragraphs: skip, lock, send, check, unlock.
import { check, countWords } from "./check.js";
import { ApiError } from "./humanize.js";
import { lock, unlock } from "./protect.js";

export const KINDS = ["body", "list", "heading", "table", "quote", "code"];
const SENT = ["body", "list"];
const FEWEST_WORDS = 8;

const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** What would be sent for a paragraph, or why nothing is. */
function prepare({ kind, text }, terms) {
  if (!SENT.includes(kind)) return { skip: `a ${kind} is never sent` };
  if (/[\n\r\t\v\f\u0085\u2028\u2029]/.test(text.trim())) return { skip: "it has a line break or a tab inside" };
  let locked;
  try {
    locked = lock(oneLine(text), terms);
  } catch (e) {
    return { skip: e.message };
  }
  if (countWords(locked.masked.replace(/\[\[\d+\]\]/g, "")) < FEWEST_WORDS) return { skip: "too short to rewrite" };
  return locked;
}

export function preview(paragraphs, terms) {
  const items = paragraphs.map((p) => {
    const { skip, masked } = prepare(p, terms);
    return skip ? { id: p.id, sends: null, reason: skip } : { id: p.id, sends: masked, reason: null };
  });
  return { items, words: items.reduce((sum, i) => sum + (i.sends ? countWords(i.sends) : 0), 0) };
}

/**
 * @param humanize (text, {signal}) => Promise<string>
 * @param options.signal stops the work when nobody waits for it any more
 * @returns [{id, status: "rewritten" | "kept" | "skipped", text, reason}], in the order of the paragraphs
 */
export async function rewrite(paragraphs, terms, humanize, { atOnce = 4, timeLimit = 90_000, signal } = {}) {
  const end = new AbortController();
  const timer = setTimeout(() => end.abort(), timeLimit);
  const hangUp = () => end.abort();
  signal?.addEventListener("abort", hangUp, { once: true });
  if (signal?.aborted) end.abort();
  const late = new Promise((_, reject) =>
    end.signal.addEventListener("abort", () => reject(new ApiError("there was no time left for it")), { once: true }),
  );
  late.catch(() => {});
  let stopped = null;

  async function one(p) {
    const result = (status, text, reason) => ({ id: p.id, status, text, reason });
    const { skip, masked, locks } = prepare(p, terms);
    if (skip) return result("skipped", p.text, skip);
    if (stopped) return result("kept", p.text, `not sent: ${stopped}`);
    try {
      if (end.signal.aborted) throw new ApiError("there was no time left for it");
      const rewritten = oneLine(await Promise.race([humanize(masked, { signal: end.signal }), late]));
      const { ok, reason } = check(masked, rewritten);
      return ok ? result("rewritten", unlock(rewritten, locks), null) : result("kept", p.text, reason);
    } catch (e) {
      if (e.stop) stopped = e.message;
      return result("kept", p.text, e instanceof ApiError ? e.message : "something went wrong in the connector");
    }
  }

  const results = [];
  let next = 0;
  async function worker() {
    while (next < paragraphs.length) {
      const i = next++;
      results[i] = await one(paragraphs[i]);
    }
  }
  try {
    await Promise.all(Array.from({ length: atOnce }, worker));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", hangUp);
    end.abort(); // nothing goes on in the background
  }
  return results;
}
