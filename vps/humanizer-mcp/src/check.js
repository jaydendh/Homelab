// Decides whether a rewrite still says the same. Both texts are locked texts.
// Rather keeps an original too often than lets a changed rule through.
import { QUANTITY } from "./protect.js";

const PLACEHOLDERS = /\[\[\d+\]\]/g;

const placeholders = (text) => (text.match(PLACEHOLDERS) ?? []).join();
export const countWords = (text) => (text.match(/\S+/g) ?? []).length;

const SAME = [
  [/\bcan(?:not|'t)\b/g, "can not"],
  [/\bwon't\b/g, "will not"],
  [/\bshan't\b/g, "shall not"],
  [/n't\b/g, " not"],
  [/\b(?:prior to|ahead of)\b/g, "before"],
  [/\b(?:no one|nobody|none|neither|nor)\b/g, "no"],
  [/\b(?:excluding|excepting|other than|apart from)\b/g, "except"],
  [/\b(?:no|not) less than\b/g, "at least"],
  [/\b(?:no|not) more than\b/g, "at most"],
  [/\b(?:forbidden|banned|not (?:allowed|permitted))\b/g, "prohibited"],
  [/\bpermitted\b/g, "allowed"],
  [/\btill\b/g, "until"],
];
function plain(text) {
  let out = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  for (const [from, to] of SAME) out = out.replace(from, to);
  return out;
}

// These have to stay in the same order.
const RULES =
  /\b(?:shall|must|should|may|might|can|could|will|not|no|only|unless|never|always|required|mandatory|prohibited|allowed|recommended|encouraged|optional)\b/g;
// These can move in the sentence, but not come, go or change.
const LIMITS =
  /\b(?:at least|at most|up to|(?:more|less|fewer|greater|later|earlier|longer) than|or (?:more|less|fewer|later|earlier)|minimum|maximum|without|except|before|after|until|within|during|or|all|each|every|both|either|if|immediately|(?:second|minute|hour|day|week|month|quarter|year)s?)\b/g;

const inOrder = (text, words) => (text.match(words) ?? []).join();
const anyOrder = (text, words) => (text.match(words) ?? []).map((w) => (w === "every" ? "each" : w)).sort().join();

/** For each longer word that is there once: how many rules and locked values come before it. */
function places(text) {
  const found = new Map();
  const parts = text.split(/\[\[\d+\]\]|\b(?:shall|must|should|may|can|will)(?: not)?\b/);
  parts.forEach((part, place) => {
    for (const word of part.match(/\p{L}{4,}/gu) ?? []) found.set(word, found.has(word) ? null : place);
  });
  return found;
}
/** True if a word jumped over two of them: "logs ... [[1]], tickets ... [[2]]" with logs and tickets swapped. */
function jumped(before, after) {
  const now = places(after);
  for (const [word, place] of places(before)) {
    const other = now.get(word);
    if (place !== null && other != null && Math.abs(place - other) >= 2) return true;
  }
  return false;
}

const no = (reason) => ({ ok: false, reason });

/** @returns {{ok: boolean, reason: string | null}} */
export function check(masked, rewritten) {
  if (!rewritten.trim()) return no("the rewrite came back empty");
  if (placeholders(masked) !== placeholders(rewritten)) {
    return no("a locked value (number, date, ID, name or link) was lost, repeated or moved");
  }
  const before = plain(masked);
  const after = plain(rewritten);
  if (inOrder(before, RULES) !== inOrder(after, RULES)) return no("a requirement word (such as must, may, not or required) changed");
  if (anyOrder(before, LIMITS) !== anyOrder(after, LIMITS)) return no("a limit or a condition (such as at least, before, or, every) changed");
  if (QUANTITY.test(rewritten.replace(PLACEHOLDERS, " "))) return no("a new number or frequency appeared");
  if (jumped(before, after)) return no("the parts of the sentence moved, so a rule may now belong to something else");
  const ratio = countWords(rewritten) / countWords(masked);
  if (ratio < 0.6 || ratio > 1.8) return no("the length changed too much");
  return { ok: true, reason: null };
}
