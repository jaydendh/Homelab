// Tests for app/tasks.mjs. The first groups are ported case by case from
// kubernetes/apps/roadmap-progress/tests/test_progress.py (CountTasks, CountSections,
// HeadingText, HeadingLinks). All example text is made up.
// Run from the root of the repository: node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
import test from "node:test";
import assert from "node:assert/strict";
import { SKIPPED, NO_HEADING, headingText, parseTasks, countSections } from "../app/tasks.mjs";

// count_tasks in Python: the sums of countSections.
function countTasks(text) {
  const sections = countSections(text);
  return [sections.reduce((n, s) => n + s[1], 0), sections.reduce((n, s) => n + s[2], 0)];
}

// ---- CountTasks ----

test("count tasks: markers and states", () => {
  assert.deepEqual(countTasks("- [ ] a\n- [x] b\n* [X] c\n+ [ ] d\n"), [2, 4]);
});
test("count tasks: numbered lists", () => {
  assert.deepEqual(countTasks("1. [ ] a\n2. [x] b\n3) [X] c\n"), [2, 3]);
});
test("count tasks: indented and nested", () => {
  assert.deepEqual(countTasks("- [ ] a\n  - [x] b\n\t- [ ] c\n      * [x] d\n"), [2, 4]);
});
test("count tasks: windows line endings", () => {
  assert.deepEqual(countTasks("- [ ] a\r\n- [x] b\r\n- [X]\r\n"), [2, 3]);
});
test("count tasks: old mac line endings", () => {
  assert.deepEqual(countTasks("- [ ] a\r- [x] b\r"), [1, 2]);
});
test("count tasks: not tasks", () => {
  const text =
    "Remember to tick the [ ] box.\n" +
    "- [link](http://x)\n" +
    "- [x]no space\n" +
    "-[ ] no space before\n" +
    "- [] empty\n" +
    "- [y] other\n" +
    "> - [ ] quote\n";
  assert.deepEqual(countTasks(text), [0, 0]);
});
test("count tasks: backtick code block", () => {
  assert.deepEqual(countTasks("- [ ] a\n```\n- [x] example\n- [ ] example\n```\n- [x] b\n"), [1, 2]);
});
test("count tasks: tilde code block and language", () => {
  const text = "~~~md\n- [x] example\n~~~\n- [ ] a\n```markdown\n- [ ] example\n```\n";
  assert.deepEqual(countTasks(text), [0, 1]);
});
test("count tasks: other fence does not close", () => {
  assert.deepEqual(countTasks("```\n~~~\n- [x] example\n```\n- [ ] a\n"), [0, 1]);
});
test("count tasks: longer fence needs longer close", () => {
  assert.deepEqual(countTasks("````\n```\n- [x] example\n```\n````\n- [ ] a\n"), [0, 1]);
});
test("count tasks: unclosed fence hides the rest", () => {
  assert.deepEqual(countTasks("- [ ] a\n```\n- [x] b\n"), [0, 1]);
});
test("count tasks: fence inside a list", () => {
  assert.deepEqual(countTasks("- [ ] a\n  ```\n  - [x] example\n  ```\n- [x] b\r\n"), [1, 2]);
});
test("count tasks: block started on a bullet", () => {
  assert.deepEqual(countTasks("- ```bash\n  - [x] example\n  ```\n- [x] a\n- [ ] b\n"), [1, 2]);
  assert.deepEqual(countTasks("- ```bash\n  echo\n  ```\n- [x] a\n- [ ] b\n"), [1, 2]);
});
test("count tasks: block started on a number", () => {
  assert.deepEqual(countTasks("1. ```bash\n   echo\n   ```\n- [x] a\n- [ ] b\n"), [1, 2]);
});
test("count tasks: example task inside a block on a bullet", () => {
  assert.deepEqual(countTasks("- ```md\n  - [x] example\n  ```\n- [ ] a\n"), [0, 1]);
  assert.deepEqual(countTasks("1. ```md\n   - [x] example\n   ```\n- [ ] a\n"), [0, 1]);
});
test("count tasks: unclosed block ends with its list item", () => {
  assert.deepEqual(countTasks("- [x] a\n  ```\n  code\n- [ ] b\n- [ ] c\n"), [1, 3]);
});
test("count tasks: fence after a task box is not the start of a block", () => {
  assert.deepEqual(countTasks("- [ ] ```js\n  code\n  ```\n- [ ] b\n"), [0, 2]);
});
test("count tasks: a tab in a block is not one column", () => {
  assert.deepEqual(countTasks("- [x] a\n  ```\n\tcode\n  ```\n  - [ ] s1\n  - [ ] s2\n- [ ] b\n"), [1, 4]);
});
test("count tasks: block indent is measured from the text of the list item", () => {
  assert.deepEqual(countTasks("- text\n    ```\n  - [x] example\n    ```\n- [ ] a\n- [ ] b\n"), [0, 2]);
});
test("count tasks: block after an indent closes at its own indent", () => {
  assert.deepEqual(countTasks("  ```\n- [x] example\n  ```\n\n- [ ] a\n"), [0, 1]);
});
test("count tasks: blank lines do not end a block", () => {
  assert.deepEqual(countTasks("- [x] a\n  ```\n  one\n\n  - [ ] example\n  ```\n- [ ] b\n"), [1, 2]);
});
test("count tasks: closing fence cannot have a list marker", () => {
  assert.deepEqual(countTasks("```\n- ```\n- [x] example\n```\n- [ ] a\n"), [0, 1]);
});
test("count tasks: unclosed block at the left edge hides the rest", () => {
  assert.deepEqual(countTasks("```\n- [x] a\n- [ ] b\n"), [0, 0]);
});
test("count tasks: empty and odd text", () => {
  assert.deepEqual(countTasks(""), [0, 0]);
  assert.deepEqual(countTasks("\x00� \n- [x] a\n"), [1, 1]);
});

// ---- CountSections ----

test("sections in file order with their numbers", () => {
  const text = "# Soups\n- [x] a\n- [ ] b\n## Bread\n- [ ] c\n# Cakes\n- [x] d\n";
  assert.deepEqual(countSections(text), [["Soups", 1, 2], ["Bread", 0, 1], ["Cakes", 1, 1]]);
});
test("count tasks is the sum", () => {
  assert.deepEqual(countTasks("- [x] a\n# Soups\n- [x] b\n- [ ] c\n# Cakes\n- [ ] d\n"), [2, 4]);
});
test("headings without tasks are left out", () => {
  assert.deepEqual(countSections("# Empty\ntext\n# Soups\n- [ ] a\n# Also empty\n"), [["Soups", 0, 1]]);
});
test("tasks before the first heading", () => {
  assert.deepEqual(countSections("- [x] a\n- [ ] b\n# Soups\n- [ ] c\n"),
    [["Without a heading", 1, 2], ["Soups", 0, 1]]);
});
test("no heading at all", () => {
  assert.deepEqual(countSections("- [x] a\n"), [["Without a heading", 1, 1]]);
  assert.deepEqual(countSections(""), []);
});
test("two headings with the same text stay two sections", () => {
  const text = "# Soups\n- [x] a\n# Cakes\n- [ ] b\n# Soups\n- [ ] c\n";
  assert.deepEqual(countSections(text), [["Soups", 1, 1], ["Cakes", 0, 1], ["Soups", 0, 1]]);
});
test("two neighbouring headings with the same text stay two sections", () => {
  assert.deepEqual(countSections("# Soups\n- [x] a\n# Soups\n- [ ] b\n"),
    [["Soups", 1, 1], ["Soups", 0, 1]]);
});
test("heading marks", () => {
  const cases = [["#", "Without a heading"], ["# ", "Without a heading"],
    ["#    Soups", "Soups"], ["   ## Soups", "Soups"],
    ["###### Soups", "Soups"], ["# Soups ##", "Soups"],
    ["# **Soups**", "Soups"], ["\t# Soups", "Without a heading"]];
  for (const [line, name] of cases) {
    // the last one is a tab: indented code, no heading
    assert.equal(countSections(line + "\n- [ ] a\n")[0][0], name, JSON.stringify(line));
  }
});
test("not headings", () => {
  for (const line of ["#hashtag", "####### seven", "    # indented four", "\\# escaped"]) {
    assert.deepEqual(countSections(line + "\n- [ ] a\n"), [["Without a heading", 0, 1]], line);
  }
});
test("a heading line is not a task", () => {
  assert.deepEqual(countSections("# [ ] a\n- [ ] b\n"), [["[ ] a", 0, 1]]);
});
test("headings inside code blocks are not headings", () => {
  const text = "# Soups\n```\n# Cakes\n- [x] example\n```\n- [ ] a\n~~~\n# Pies\n~~~\n";
  assert.deepEqual(countSections(text), [["Soups", 0, 1]]);
});
test("a heading after a block in a list item counts", () => {
  const text = "- [x] a\n  ```\n  # Not one\n  ```\n# Soups\n- [ ] b\n";
  assert.deepEqual(countSections(text), [["Without a heading", 1, 1], ["Soups", 0, 1]]);
});
test("sections: windows line endings", () => {
  assert.deepEqual(countSections("# Soups\r\n- [x] a\r\n"), [["Soups", 1, 1]]);
});

// ---- HeadingText ----

test("heading text: marks are dropped", () => {
  assert.equal(headingText(" **Soups** and `bread` and ~~old~~ "), "Soups and bread and old");
});
test("heading text: closing hashes", () => {
  assert.equal(headingText("Soups ##"), "Soups");
  assert.equal(headingText("Soups #"), "Soups");
  assert.equal(headingText("C#"), "C#");
});
test("heading text: links and images keep their text", () => {
  assert.equal(headingText("[Soups](http://example.invalid/x?y=1)"), "Soups");
  assert.equal(headingText("![Soup bowl](a.png) and [more](b)"), "Soup bowl and more");
  assert.equal(headingText("[](http://example.invalid)"), "Without a heading");
});
test("heading text: white space is joined", () => {
  assert.equal(headingText("  Bird \t  watching  log "), "Bird watching log");
});
test("heading text: empty means without a heading", () => {
  for (const raw of ["", "   ", "**", "``", "##", "~~"]) {
    assert.equal(headingText(raw), "Without a heading", JSON.stringify(raw));
  }
});
test("heading text: long headings are cut after 80 characters", () => {
  assert.equal(headingText("a".repeat(80)), "a".repeat(80));
  assert.equal(headingText("a".repeat(81)), "a".repeat(80) + "…");
  assert.equal(headingText("word ".repeat(100)), "word ".repeat(16).trim() + "…");
});
test("heading text: html stays plain text", () => {
  assert.equal(headingText("<script>x()</script> <b>Soups</b>"), "<script>x()</script> <b>Soups</b>");
});
test("heading text: a link of 300 characters is just its text", () => {
  const raw = "[Soups](http://example.invalid/" + "p".repeat(300) + ")";
  assert.equal(headingText(raw), "Soups");
});

// ---- HeadingLinks ----

test("no address is ever shown", () => {
  const cases = [
    ["[a [b] c](https://secret.example/x)", "a [b] c"],
    ["[![badge](https://img.example/b.png)](https://secret.example/x)", "badge"],
    ["[t](https://secret.example/a_(b)/c)", "t"],
    ["[t](<https://secret.example/a b>)", "t"],
    ["[t](<https://secret.example/a)b>)", "t"],
    ["[ ] Buy x", "[ ] Buy x"],
    ["[[wiki]]", "[[wiki]]"],
  ];
  for (const [raw, shown] of cases) assert.equal(headingText(raw), shown, raw);
});
test("hostile lines stay fast and show no address", () => {
  const n = 100000;
  const lines = ["[".repeat(n), "(".repeat(n), "[](".repeat(Math.floor(n / 3)),
    "[a](".repeat(Math.floor(n / 4)), "[a](x) ".repeat(Math.floor(n / 6)),
    "[".repeat(20000) + "x" + "](https://secret.example/x)".repeat(20000),
    "[t](a(b(c".repeat(Math.floor(n / 9)), " ".repeat(n) + "x", "[a" + "[b]".repeat(Math.floor(n / 3)),
    "[t](https://secret.example/" + "p".repeat(5000),
    "Soups " + "[t](https://secret.example/" + "p".repeat(5000)];
  const started = Date.now();
  for (const raw of lines) assert.ok(!headingText(raw).includes("secret.example"));
  assert.ok(Date.now() - started < 5000, "took " + (Date.now() - started) + " ms");
});
test("a cut never shows a piece of an address", () => {
  const raw = "x".repeat(1990) + "[t](https://secret.example/" + "p".repeat(100) + ")";
  assert.ok(!headingText(raw).includes("]("));
  assert.ok(!headingText("[" + "t".repeat(1900) + "](https://secret.example/" + "p".repeat(300)).includes("secret"));
});

// ---- New cases for the sync ----

test("a task's title is plain text and its raw text is kept", () => {
  const [t] = parseTasks("## A\n- [ ] Read [the guide](https://x.test) **today**\n");
  assert.equal(t.raw, "Read [the guide](https://x.test) **today**");
  assert.equal(t.title, "Read the guide today");
  assert.equal(t.heading, "A");
  assert.equal(t.place, 0);
});
test("notes are the indented lines under a task, without nested tasks", () => {
  const ts = parseTasks("- [ ] One\n  first note\n  second note\n  - [x] Nested\n    nested note\n- [ ] Two\n");
  assert.deepEqual(ts.map((t) => [t.title, t.done, t.notes]), [
    ["One", false, "first note\nsecond note"], ["Nested", true, "nested note"], ["Two", false, ""],
  ]);
});
test("places count every task in file order", () => {
  assert.deepEqual(parseTasks("# A\n- [ ] a\n# B\n- [ ] b\n- [x] c\n").map((t) => t.place), [0, 1, 2]);
});
test("a task has exactly the six documented fields", () => {
  const [t] = parseTasks("- [x] a\n");
  assert.deepEqual(Object.keys(t).sort(), ["done", "heading", "notes", "place", "raw", "title"]);
  assert.equal(t.heading, NO_HEADING);
  assert.equal(t.done, true);
});
test("a line at the task's indent or less ends the notes", () => {
  const ts = parseTasks("- [ ] One\n  note\nplain text\n  not a note\n");
  assert.equal(ts[0].notes, "note");
  const ws = parseTasks("  - [ ] One\n    note\n  - plain bullet\n    not a note\n");
  assert.equal(ws[0].notes, "note");
});
test("a heading ends the notes", () => {
  assert.equal(parseTasks("- [ ] One\n  note\n# Next\n  not a note\n")[0].notes, "note");
});
test("notes keep deeper indentation relative to the task text", () => {
  assert.equal(parseTasks("- [ ] One\n  - sub\n    deeper\n")[0].notes, "- sub\n  deeper");
});
test("a code block under a task belongs to its notes, and its example tasks are not tasks", () => {
  const ts = parseTasks("- [ ] One\n  ```\n  - [x] example\n  ```\n- [ ] Two\n");
  assert.equal(ts.length, 2);
  assert.equal(ts[0].notes, "```\n- [x] example\n```");
});
test("raw is trimmed but otherwise as written", () => {
  const [t] = parseTasks("-   [x]   Spaced   *out*  \t\n");
  assert.equal(t.raw, "Spaced   *out*");
  assert.equal(t.title, "Spaced out");
});
test("a title is cut at 300 characters with an ellipsis", () => {
  const [t] = parseTasks("- [ ] " + "a".repeat(301) + "\n");
  assert.equal(t.title, "a".repeat(300) + "…");
  assert.equal(t.raw.length, 301);
});
test("a task without text has an empty title", () => {
  const [t] = parseTasks("- [ ]\n");
  assert.equal(t.title, "");
  assert.equal(t.raw, "");
});
test("skipped file names", () => {
  assert.deepEqual([...SKIPPED].sort(), ["focus.md", "inbox.md", "log.md", "readme.md", "roadmap.md"]);
  assert.equal(NO_HEADING, "Without a heading");
});
