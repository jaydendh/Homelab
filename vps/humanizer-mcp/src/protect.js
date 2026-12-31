// Swaps everything that must not change for placeholders like [[1]].

const MONTH =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const DATE = `(?:${DAY}(?: of)? ${MONTH}(?:,? \\d{4})?|${MONTH} ${DAY}(?:,? \\d{4})?|${MONTH},? \\d{4})`;

const TENS = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const ONES =
  "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const NUMBER_WORD = `(?:(?:${TENS})(?:[- ](?:one|${ONES}))?|${ONES}|hundred|thousand|million|once|twice)`;
const FREQUENCY =
  "(?:hourly|daily|weekly|fortnightly|monthly|quarterly|yearly|annual|annually|biannually|biennially)";
const UNIT =
  "(?:(?:calendar|business|working) )?(?:seconds?|minutes?|hours?|days?|weeks?|months?|quarters?|years?|percent|per cent)";

// A word with a digit in it: AC-2, A.5.1, 1,000, 99.9%, $5. A comma or a colon
// only counts between two digits.
const CHAR = "(?:[^\\s,;:()\\[\\]\"“”]|(?<=\\d)[,:](?=\\d))";
const WITH_DIGIT = `(?:${CHAR}{0,60}?\\d${CHAR}{0,60})`;
const WHOLE = (s) => `(?<![\\p{L}\\p{N}])(?:${s})(?![\\p{L}\\p{N}])`;

const LINK = "(?:https?://|www\\.)[^\\s<>\"“”]+|[^\\s<>()@]+@[^\\s<>()@]+\\.[\\p{L}]{2,}";
const ACRONYM = "[A-Z][A-Z0-9]*(?:[&/-][A-Z0-9]+)*[A-Z0-9]s?";

const FIXED = [
  WHOLE(DATE),
  WHOLE(`(?:one|${NUMBER_WORD})(?: \\(\\d+\\))? ${UNIT}`),
  `${WITH_DIGIT} ${UNIT}(?![\\p{L}\\p{N}])`,
  WITH_DIGIT,
  WHOLE(`${NUMBER_WORD}|${FREQUENCY}`),
].join("|");

const PLACEHOLDER = /\[\[\d+\]\]/;

/** A number, a number word or a frequency, for text that shouldn't have any. */
export const QUANTITY = new RegExp(`\\d|${WHOLE(`${NUMBER_WORD}|${FREQUENCY}`)}`, "iu");

const escape = (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

function termPattern(term) {
  return WHOLE(term.trim().split(/\s+/).map(escape).join("\\s+"));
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
export function lock(text, terms) {
  if (PLACEHOLDER.test(text)) throw new Error("the text already contains a placeholder such as [[1]]");
  const names = terms.filter((t) => t.trim()).sort((a, b) => b.length - a.length);
  // One pass after the other, each only on what is still open.
  const passes = [new RegExp(LINK, "giu")];
  if (names.length) passes.push(new RegExp(names.map(termPattern).join("|"), "giu"));
  passes.push(new RegExp(FIXED, "giu"), new RegExp(WHOLE(ACRONYM), "gu"));
  let parts = [{ text }];
  for (const pattern of passes) parts = parts.flatMap((p) => (p.locked ? [p] : split(p.text, pattern)));

  const locks = [];
  const masked = parts.map((p) => (p.locked ? `[[${locks.push(p.text)}]]` : p.text)).join("");
  return { masked, locks };
}

export function unlock(text, locks) {
  return text.replace(/\[\[(\d+)\]\]/g, (whole, n) => locks[n - 1] ?? whole);
}
