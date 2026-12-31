import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/check.js";
import { lock } from "../src/protect.js";

const original = "Staff must not share the key with [[1]] and should report a loss within [[2]] of finding out.";
const bad = (rewritten, reason) => {
  const r = check(original, rewritten);
  assert.equal(r.ok, false);
  assert.match(r.reason, reason);
};

test("a careful rewrite passes", () => {
  assert.deepEqual(
    check(original, "Staff must not give the key to [[1]], and they should report any loss within [[2]] of noticing it."),
    { ok: true, reason: null },
  );
});
test("must changed to should", () => bad(original.replace("must", "should"), /requirement/));
test("a dropped not", () => bad(original.replace("not ", ""), /requirement/));
test("two swapped values", () => bad(original.replace("[[1]]", "[[x]]").replace("[[2]]", "[[1]]").replace("[[x]]", "[[2]]"), /locked/));
test("a missing value", () => bad(original.replace("[[2]]", "a day"), /locked/));
test("a repeated value", () => bad(original + " [[2]]", /locked/));
test("a new number", () => bad(original.replace("a loss", "a loss of 5 keys"), /number/));
test("a new number word", () => bad(original.replace("a loss", "a loss, reviewed quarterly,"), /number/));
test("empty", () => bad("  ", /empty/));
test("much shorter", () => bad("Staff must not share [[1]], should [[2]].", /length/));
test("much longer", () => bad(original + " really".repeat(30), /length/));

test("thirty days changed to a month", () => {
  const { masked } = lock("Keep every record for thirty days after the end of the project.", []);
  assert.equal(check(masked, "Keep every record for a month after the end of the project.").ok, false);
});
test("can't, can’t and cannot are the same", () => {
  assert.ok(check("You can't share the key with other people.", "You cannot share the key with other people.").ok);
  assert.ok(check("You can’t share the key with other people.", "You can not share the key with other people.").ok);
});
