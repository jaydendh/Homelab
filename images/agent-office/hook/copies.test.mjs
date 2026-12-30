// Checks that the copies in the homelab pod's ConfigMaps match their originals.
// Run: node --test 'images/agent-office/hook/*.test.mjs'
//
//   office-hook.mjs          == the script in configmap-office-hook.yaml
//   settings-example.json    == 70-office.json in configmap-settings.yaml
//                               (same events, minus Interrupt, which the pod's
//                               Claude Code 2.1.332 doesn't know)
//
// To renew the script's copy after a change to office-hook.mjs:
//   node images/agent-office/hook/copies.test.mjs --renew
// No packages: a ConfigMap's text is read by its indentation, not by a YAML reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const SCRIPT = join(HERE, "office-hook.mjs");
const EXAMPLE = join(HERE, "settings-example.json");
const HOOK_MAP = join(ROOT, "kubernetes", "apps", "claude-code", "configmap-office-hook.yaml");
const SETTINGS_MAP = join(ROOT, "kubernetes", "apps", "claude-code", "configmap-settings.yaml");
const RENEW = "node images/agent-office/hook/copies.test.mjs --renew";
const NOT_IN_POD = ["Interrupt"];

const lf = (s) => s.replace(/\r\n/g, "\n");

// Finds `  <key>: |` (a block scalar under `data:`) and returns its lines with the
// indentation removed, plus where the block starts and ends in the file's lines.
function findBlock(yaml, key) {
  const lines = lf(yaml).split("\n");
  const start = lines.findIndex((l) => new RegExp(`^( +)${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: \\|[+-]?\\s*$`).test(l));
  if (start < 0) return null;
  const keyIndent = lines[start].match(/^ */)[0].length;
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === "" || lines[end].match(/^ */)[0].length > keyIndent)) end++;
  while (end > start + 1 && lines[end - 1].trim() === "") end--; // blank lines after the block are not part of it
  const body = lines.slice(start + 1, end);
  const first = body.find((l) => l.trim() !== "");
  if (first === undefined) return null;
  const indent = first.match(/^ */)[0].length;
  return { start, end, indent, lines, body: body.map((l) => (l.trim() === "" ? "" : l.slice(indent))) };
}

// A block scalar with the plain `|` keeps one final line break.
function blockText(yaml, key) {
  const b = findBlock(yaml, key);
  if (!b) return null;
  const text = b.body.join("\n").replace(/\n*$/, "");
  return text === "" ? null : text + "\n";
}

test("the script in configmap-office-hook.yaml is the same text as office-hook.mjs", () => {
  const original = lf(readFileSync(SCRIPT, "utf8"));
  const copy = blockText(readFileSync(HOOK_MAP, "utf8"), "office-hook.mjs");
  assert.notEqual(copy, null, "found no block 'office-hook.mjs: |' in configmap-office-hook.yaml");
  assert.ok(copy.length > 1000, "the block 'office-hook.mjs' in configmap-office-hook.yaml is almost empty");
  assert.ok(original === copy, `the copy in configmap-office-hook.yaml differs from office-hook.mjs. Renew it with:\n  ${RENEW}`);
});

test("70-office.json in configmap-settings.yaml is the example without Interrupt, with the pod's own values, and nothing else", () => {
  const text = blockText(readFileSync(SETTINGS_MAP, "utf8"), "70-office.json");
  assert.notEqual(text, null, "found no block '70-office.json: |' in configmap-settings.yaml");
  const actual = JSON.parse(text);
  // Expected: the example as it is, without the events the pod doesn't know,
  // and with the pod's values in each hook's arguments.
  const expected = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  const values = {
    "--url": "http://agent-office.agent-office.svc.cluster.local",
    "--screen-url": "http://homepage.homepage.svc.cluster.local",
    "--machine": "homelab",
    "--token-file": "/etc/agent-office/token/OFFICE_TOKEN",
  };
  for (const name of NOT_IN_POD) delete expected.hooks[name];
  for (const entries of Object.values(expected.hooks)) {
    for (const entry of entries) {
      for (const hook of entry.hooks) {
        hook.args = hook.args.map((arg, i, all) => (i === 0 ? "/etc/agent-office/hook/office-hook.mjs" : all[i - 1] in values ? values[all[i - 1]] : arg));
      }
    }
  }
  // One comparison of the whole object, so an added or changed field of any kind fails.
  assert.deepEqual(actual, expected, "70-office.json differs from settings-example.json (minus Interrupt, with the pod's values). Change one of them so they match again");
});

// `node copies.test.mjs --renew` rewrites the script's block in the ConfigMap.
if (process.argv.includes("--renew")) {
  const yaml = lf(readFileSync(HOOK_MAP, "utf8"));
  const b = findBlock(yaml, "office-hook.mjs");
  if (!b) {
    console.error("found no block 'office-hook.mjs: |' in configmap-office-hook.yaml");
    process.exit(1);
  }
  const pad = " ".repeat(b.indent);
  const script = lf(readFileSync(SCRIPT, "utf8")).replace(/\n$/, "").split("\n");
  const block = script.map((l) => (l === "" ? "" : pad + l));
  const out = [...b.lines.slice(0, b.start + 1), ...block, ...b.lines.slice(b.end)];
  writeFileSync(HOOK_MAP, out.join("\n"));
  console.log("renewed " + HOOK_MAP);
}
