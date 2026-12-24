import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TYPE, SYNC_PROPS, CLAUDE_PROPS, STATUS } from "../app/schema.mjs";

const file = new URL("../coach/SKILL.md", import.meta.url);
const text = readFileSync(file, "utf8");
const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);

test("frontmatter has the name and a description", () => {
  assert.ok(match, "SKILL.md starts with frontmatter");
  assert.match(match[1], /^name: roadmap-coach$/m);
  assert.match(match[1], /^description: .{40,}/m);
});

test("every name from the schema appears in the body", () => {
  const body = match[2];
  const names = [TYPE.name, TYPE.plural, ...SYNC_PROPS.map((p) => p.name),
    ...CLAUDE_PROPS.map((p) => p.name), ...CLAUDE_PROPS.flatMap((p) => p.options ?? []),
    STATUS.name, STATUS.allow, "Ticked in GitHub", "Done on", "Allow this"];
  for (const n of names) assert.ok(body.includes(n), `missing: ${n}`);
});

test("the body is under 30,000 characters", () => {
  assert.ok(match[2].length < 30000, `length ${match[2].length}`);
});

test("the pin record and the Done on date rule are in the body", () => {
  assert.ok(match[2].includes("Your picks now on the lists"));
  assert.ok(match[2].includes("never convert it to another time zone"));
  assert.ok(match[2].includes("moves an object to the Bin"));
});

test("the week's first pick and the open-task sizes are in the body", () => {
  assert.ok(match[2].includes("The week's first pick"));
  assert.ok(match[2].includes("at most 10 open tasks"));
});

test("the week's first pick has one marker, and a chat never does its steps 1 and 2", () => {
  assert.ok(match[2].includes('the FIRST LINE of the note is exactly "Week\'s first pick"'));
  assert.ok(match[2].includes("A chat never does steps 1 and 2"));
});
