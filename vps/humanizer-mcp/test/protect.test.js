import { test } from "node:test";
import assert from "node:assert/strict";
import { lock, unlock } from "../src/protect.js";

const text =
  "Under AC-2 and A.5.1, Blue Heron Ltd must review access by 31 December 2026 (see https://example.com/policy?v=2), not later than thirty days after a change.";

test("locking and unlocking returns the same text", () => {
  const { masked, locks } = lock(text, ["blue heron ltd"]);
  assert.equal(unlock(masked, locks), text);
});

test("nothing sensitive is left in the locked text", () => {
  const { masked } = lock(text, ["blue heron ltd"]);
  for (const s of ["AC-2", "A.5.1", "Blue Heron", "2026", "December", "example.com", "thirty", "days"]) {
    assert.ok(!masked.includes(s), `${s} is still there: ${masked}`);
  }
  assert.match(masked, /must review access by \[\[\d\]\]/);
});

test("a number keeps its unit, and acronyms and frequencies are locked", () => {
  const { locks } = lock("The MFA log is kept for 1,000 calendar days and checked quarterly by one person.", []);
  assert.deepEqual(locks, ["MFA", "1,000 calendar days", "quarterly"]);
});

test("a private term is found in any case, longest first, and only as a whole word", () => {
  const { masked, locks } = lock("ACME bank and Acme use the acmeist style.", ["Acme", "Acme Bank"]);
  assert.deepEqual(locks, ["ACME bank", "Acme"]);
  assert.ok(masked.includes("acmeist"));
});

test("a private term with odd white space is still found", () => {
  assert.deepEqual(lock("We trust Blue\u00a0 Heron here.", ["Blue Heron"]).locks, ["Blue\u00a0 Heron"]);
});

test("text that already has a placeholder is refused", () => {
  assert.throws(() => lock("See [[1]] for details.", []), /placeholder/);
});

test("unlock doesn't treat a dollar sign in a term as a pattern", () => {
  assert.equal(unlock("Pay [[1]] now", ["$&5"]), "Pay $&5 now");
});
