import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readSettings, readTerms } from "../src/settings.js";

const env = { PUBLIC_URL: "https://docs.example.com/", OAUTH_CLIENT_ID: "claude", OAUTH_CLIENT_SECRET: "s", ACCESS_TEAM: "t", ACCESS_AUD: "a", ACCESS_EMAIL: "me@example.com" };

test("every setting is needed, and the address has to be https without a path", () => {
  assert.equal(readSettings(env).publicUrl, "https://docs.example.com");
  for (const name of Object.keys(env)) assert.throws(() => readSettings({ ...env, [name]: " " }), new RegExp(name));
  for (const url of ["http://docs.example.com", "https://docs.example.com/mcp"]) assert.throws(() => readSettings({ ...env, PUBLIC_URL: url }), /PUBLIC_URL/);
});

test("private terms are one per line, and a missing list stops the start", () => {
  const file = join(mkdtempSync(join(tmpdir(), "terms-")), "terms.txt");
  writeFileSync(file, "# names\nBlue Heron\r\n\n  O'Neil & Sons \n");
  assert.deepEqual(readTerms(file), ["Blue Heron", "O'Neil & Sons"]);
  assert.throws(() => readTerms(`${file}.missing`), /private terms/);
});
