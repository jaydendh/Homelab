// Decides whether a rewrite still says the same. Both texts are locked texts.
import { QUANTITY } from "./protect.js";

const PLACEHOLDERS = /\[\[\d+\]\]/g;

const placeholders = (text) => (text.match(PLACEHOLDERS) ?? []).join();
export const countWords = (text) => (text.match(/\S+/g) ?? []).length;

function requirementWords(text) {
  const plain = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\bcannot\b/g, "can not")
    .replace(/n't\b/g, " not");
  return (plain.match(/\b(?:shall|must|should|may|not|only|unless)\b/g) ?? []).join();
}

const no = (reason) => ({ ok: false, reason });

/** @returns {{ok: boolean, reason: string | null}} */
export function check(masked, rewritten) {
  if (!rewritten.trim()) return no("the rewrite came back empty");
  if (placeholders(masked) !== placeholders(rewritten)) {
    return no("a locked value (number, date, ID, name or link) was lost, repeated or moved");
  }
  if (requirementWords(masked) !== requirementWords(rewritten)) {
    return no("a requirement word (shall, must, should, may, not, only, unless) changed");
  }
  if (QUANTITY.test(rewritten.replace(PLACEHOLDERS, " "))) return no("a new number or frequency appeared");
  const ratio = countWords(rewritten) / countWords(masked);
  if (ratio < 0.6 || ratio > 1.8) return no("the length changed too much");
  return { ok: true, reason: null };
}
