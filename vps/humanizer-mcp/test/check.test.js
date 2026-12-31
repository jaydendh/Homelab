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
test("much shorter", () => bad("Must not [[1]] and should within [[2]].", /length/));
test("much longer", () => bad(original + " really".repeat(30), /length/));

test("thirty days changed to a month", () => {
  const { masked } = lock("Keep every record for thirty days after the end of the project.", []);
  assert.equal(check(masked, "Keep every record for a month after the end of the project.").ok, false);
});
test("can't, can’t and cannot are the same", () => {
  assert.ok(check("You can't share the key with other people.", "You cannot share the key with other people.").ok);
  assert.ok(check("You can’t share the key with other people.", "You can not share the key with other people.").ok);
});

// Found in review: each of these says something else.
for (const [before, after] of [
  ["No employee shall share a password with other people.", "Every employee shall share a password with other people."],
  ["Staff shall never share a password with other people.", "Staff shall always share a password with other people."],
  ["Passwords need at least [[1]] characters to be accepted here.", "Passwords need at most [[1]] characters to be accepted here."],
  ["Keep the records for at least [[1]] after the project.", "Keep the records for up to [[1]] after the project."],
  ["Staff are required to encrypt files and prohibited from copying them.", "Staff are encouraged to encrypt files and allowed to copy them."],
  ["It is signed by the owner and the security officer before release.", "It is signed by the owner or the security officer before release."],
  ["It is signed by the owner and the security officer before release.", "It is signed by the owner and the security officer after release."],
  ["Data is deleted except where the law requires us to keep it.", "Data is deleted even where the law requires us to keep it."],
  ["Report a loss to the manager in the first few days.", "Report a loss to the manager in the first few weeks."],
  ["Logs must be kept for [[1]], and tickets must be kept for [[2]].", "Tickets must be kept for [[1]], and logs must be kept for [[2]]."],
]) {
  test(`kept: ${after}`, () => assert.equal(check(before, after).ok, false));
}

for (const [before, after] of [
  ["Staff must not share passwords with each other or with guests.", "Passwords must not be shared by staff with each other or with guests."],
  ["Prior to release, all changes must be reviewed by a second person.", "All changes must be reviewed by a second person before release."],
  ["Every user must lock the screen, and each manager should check it.", "Each user must lock their screen, and every manager should check this."],
]) {
  test(`fine: ${after}`, () => assert.deepEqual(check(before, after), { ok: true, reason: null }));
}
