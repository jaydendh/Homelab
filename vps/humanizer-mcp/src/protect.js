// Swaps everything that must not change for placeholders like [[1]].

const MONTH =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const DATE = `(?:${DAY}(?: of)? ${MONTH}(?:,? \\d{4})?|${MONTH} ${DAY}(?:,? \\d{4})?|${MONTH},? \\d{4})`;

const TENS = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const ONES =
  "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const NUMBER_WORD = `(?:(?:${TENS})(?:[-\\u2011 ](?:one|${ONES}))?|${ONES}|hundred|thousand|million|once|twice)`;
const FREQUENCY =
  "(?:hourly|daily|weekly|fortnightly|monthly|quarterly|yearly|annual|annually|biannually|biennially)";
const UNIT =
  "(?:(?:calendar|business|working)[- ])?(?:seconds?|minutes?|hours?|days?|weeks?|months?|quarters?|years?|percent|per cent)";

// A word with a digit in it: AC-2, A.5.1, 1,000, 99.9%, $5. A comma or a colon
// only counts between two digits.
const CHAR = "(?:[^\\s,;:()\\[\\]\"“”]|(?<=\\d)[,:](?=\\d))";
const WITH_DIGIT = `(?:${CHAR}{0,60}?\\d${CHAR}{0,60})`;
const WHOLE = (s) => `(?<![\\p{L}\\p{N}])(?:${s})(?![\\p{L}\\p{N}])`;

const LINK = "(?:https?://|www\\.)[^\\s<>\"“”]+|[^\\s<>()@]+@[^\\s<>()@]+\\.[\\p{L}]{2,}";
const ACRONYM = "[A-Z][A-Z0-9]*(?:[&/-][A-Z0-9]+)*[A-Z0-9]s?";

const FIXED = [
  WHOLE(DATE),
  WHOLE(`(?:an?|each|every|per|one|${NUMBER_WORD})(?: \\(\\d+\\))?[-\\u2011 ]${UNIT}`),
  `${WITH_DIGIT}[-\\u2011 ]${UNIT}(?![\\p{L}\\p{N}])`,
  WITH_DIGIT,
  WHOLE(`${NUMBER_WORD}|${FREQUENCY}`),
].join("|");

// Only with a capital. A month called May is left to the check, which counts every "may".
const NAMED =
  "(?:January|February|March|April|June|July|August|September|October|November|December|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?)";

const PLACEHOLDER = /\[\[\d+\]\]/;

/** A number, a number word or a frequency, for text that shouldn't have any. */
export const QUANTITY = new RegExp(`\\d|${WHOLE(`${NUMBER_WORD}|${FREQUENCY}`)}`, "iu");

/** One way to write each letter, and none of the invisible characters Word puts between them. */
export const clean = (text) => text.normalize("NFC").replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "");

const escape = (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

const APOSTROPHE = "['’‘ʼ]";

/** Finds a term also as "Acme-Corp", "AcmeCorp" or "Acme Corps", and with either apostrophe. */
function termPattern(term) {
  const words = clean(term).split(/[\s\p{Pd}]+/u).filter(Boolean);
  const text = words.map((w) => escape(w).replace(/['’‘ʼ]/g, APOSTROPHE)).join("[\\s\\p{Pd}]*");
  return new RegExp(WHOLE(`${text}s?`), "giu");
}

/** All places with a private term. Terms that overlap become one place, so no part of a name is left over. */
function splitTerms(text, patterns) {
  const found = patterns.flatMap((p) => [...text.matchAll(p)].map((m) => [m.index, m.index + m[0].length])).sort((a, b) => a[0] - b[0]);
  const parts = [];
  let end = 0;
  for (let i = 0; i < found.length; i++) {
    const [from, first] = found[i];
    let to = first;
    while (found[i + 1]?.[0] < to) to = Math.max(to, found[++i][1]);
    parts.push({ text: text.slice(end, from) }, { text: text.slice(from, to), locked: true });
    end = to;
  }
  parts.push({ text: text.slice(end) });
  return parts;
}

function split(text, pattern) {
  const parts = [];
  let end = 0;
  for (const { 0: found, index } of text.matchAll(pattern)) {
    // Punctuation at the end belongs to the sentence.
    const value = found.replace(/[.,;:!?'’)]+$/u, "") || found;
    parts.push({ text: text.slice(end, index) }, { text: value, locked: true });
    end = index + value.length;
  }
  parts.push({ text: text.slice(end) });
  return parts;
}

/** @returns {{masked: string, locks: string[]}} */
export function lock(original, terms) {
  const text = clean(original);
  if (PLACEHOLDER.test(text)) throw new Error("the text already contains a placeholder such as [[1]]");
  const names = terms.filter((t) => /[\p{L}\p{N}]/u.test(t)).map(termPattern);
  // One step after the other, each only on what is still open.
  const steps = [
    (t) => split(t, new RegExp(LINK, "giu")),
    (t) => splitTerms(t, names),
    (t) => split(t, new RegExp(FIXED, "giu")),
    (t) => split(t, new RegExp(`${WHOLE(NAMED)}|${WHOLE(ACRONYM)}`, "gu")),
  ];
  let parts = [{ text }];
  for (const step of steps) parts = parts.flatMap((p) => (p.locked ? [p] : step(p.text)));

  const locks = [];
  const masked = parts.map((p) => (p.locked ? `[[${locks.push(p.text)}]]` : p.text)).join("");
  return { masked, locks };
}

export function unlock(text, locks) {
  return text.replace(/\[\[(\d+)\]\]/g, (whole, n) => locks[n - 1] ?? whole);
}
